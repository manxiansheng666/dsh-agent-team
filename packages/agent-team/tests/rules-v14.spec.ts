import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { openTestTable } from './helpers/ledger-harness.ts'
import {
  AGENT_TEAM_HUMAN_MEMBER_ID, AgentTeamLedger, agentTeamHumanActor,
} from '../src/ledger.ts'
import type {
  AgentTeamAgentMember, AgentTeamMemberActor, AgentTeamMemberId,
  AgentTeamProjectRef, AgentTeamRequestId, AgentTeamTask,
} from '../src/types.ts'

const alpha = WorkspaceId('workspace:alpha')
const human = agentTeamHumanActor()
let counter = 0
const requestId = (label: string) => `v14:${label}:${++counter}` as AgentTeamRequestId

function committed<T extends { readonly kind: string }>(result: T): Extract<T, { readonly kind: 'committed' }> {
  if (result.kind !== 'committed') throw new Error(`expected committed result, received ${result.kind}`)
  return result as Extract<T, { readonly kind: 'committed' }>
}

async function seed(rulesVersion = 14) {
  const pool = new MemoryMediaPool()
  const table = (await openTestTable({ pool })).table
  const ledger = new AgentTeamLedger(table, { rulesVersion })
  await ledger.initialize()
  const projectRef = (await ledger.createProject({ requestId: requestId('project'), actor: human, workspaceId: alpha,
    name: 'alpha', description: '' })).value.project.projectRef
  const add = async (handle: string) => {
    const memberId = `member:${handle}` as AgentTeamMemberId
    const member: AgentTeamAgentMember = { memberId, sessionId: SessionId(`session:${handle}`), workspaceId: alpha, handle,
      description: '', presetId: 'team-member', model: { provider: 'mock', model: 'mock' },
      privateMemoryPath: `/tmp/v14-${handle}`, state: 'enabled' }
    await ledger.addMember({ requestId: requestId(`add-${handle}`), actor: human, member, handle, description: '',
      presetId: 'team-member', workspaceId: alpha, projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' } })
    return { memberId, actor: { kind: 'member', memberId, handle } as AgentTeamMemberActor }
  }
  const owner = await add('owner')
  const worker = await add('worker')
  await ledger.addProjectOwner({ requestId: requestId('owner-grant'), actor: human, workspaceId: alpha,
    projectRef, memberId: owner.memberId })
  return { pool, table, ledger, projectRef, owner, worker }
}

type Team = { readonly ledger: AgentTeamLedger; readonly projectRef: AgentTeamProjectRef }

async function startTask(team: Team, actor: typeof human | AgentTeamMemberActor, accountable?: AgentTeamMemberId) {
  return committed((await team.ledger.startThread({ requestId: requestId('start'), actor, workspaceId: alpha,
    projectRef: team.projectRef, kind: 'task', body: 'Ship the change',
    ...(accountable === undefined ? {} : { accountable }) })).value)
}

async function startDiscussion(team: Team, actor: typeof human | AgentTeamMemberActor) {
  return committed((await team.ledger.startThread({ requestId: requestId('discussion'), actor, workspaceId: alpha,
    projectRef: team.projectRef, kind: 'discussion', body: 'Should we ship this?' })).value)
}

async function readTask(team: Team, task: AgentTeamTask, actor: typeof human | AgentTeamMemberActor) {
  return (await team.ledger.readThread({ requestId: requestId('read'), actor, workspaceId: alpha, taskRef: task.taskRef })).value
}

async function transfer(team: Team, task: AgentTeamTask, actor: typeof human | AgentTeamMemberActor, target: AgentTeamMemberId) {
  const read = await readTask(team, task, actor)
  return (await team.ledger.transferTask({ requestId: requestId('transfer'), actor, workspaceId: alpha,
    taskRef: task.taskRef, target, baseRevision: read.thread.revision })).value
}

describe('rules version 14: creator transfer and creation-time naming', () => {
  it('lets the creator Agent transfer its Task once, then only the Human may move it', async () => {
    const team = await seed()
    const started = await startTask(team, team.owner.actor)
    expect(started.task?.accountable).toBe(team.owner.memberId)
    const task = started.task!
    const moved = committed(await transfer(team, task, team.owner.actor, team.worker.memberId))
    expect(moved.task.accountable).toBe(team.worker.memberId)

    // The new accountable is not the creator, so it cannot transfer.
    await expect(transfer(team, task, team.worker.actor, team.owner.memberId)).rejects.toThrow(/creator_transfer_once/)

    // The Human returns it to the creator, but the creator's one transfer is spent.
    const returned = committed(await transfer(team, task, human, team.owner.memberId))
    expect(returned.task.accountable).toBe(team.owner.memberId)
    await expect(transfer(team, task, team.owner.actor, team.worker.memberId)).rejects.toThrow(/creator_transfer_once/)

    // The Human may still transfer any number of times, including to the creator.
    const humanMoved = committed(await transfer(team, task, human, team.worker.memberId))
    expect(humanMoved.task.accountable).toBe(team.worker.memberId)
    const humanBack = committed(await transfer(team, task, human, team.owner.memberId))
    expect(humanBack.task.accountable).toBe(team.owner.memberId)
    expect(() => new AgentTeamLedger(team.table, { rulesVersion: 14 }).validate()).not.toThrow()
  })

  it('lets a start or promotion name another accountable without a transfer', async () => {
    const team = await seed()
    const started = await startTask(team, team.owner.actor, team.worker.memberId)
    expect(started.task?.accountable).toBe(team.worker.memberId)
    await expect(transfer(team, started.task!, team.worker.actor, team.owner.memberId))
      .rejects.toThrow(/creator_transfer_once/)

    const discussion = await startDiscussion(team, team.owner.actor)
    const promoted = committed((await team.ledger.promoteThread({ requestId: requestId('promote'), actor: team.owner.actor,
      workspaceId: alpha, threadRef: discussion.thread.threadRef, baseRevision: discussion.thread.revision,
      accountable: team.worker.memberId })).value)
    expect(promoted.task.accountable).toBe(team.worker.memberId)
    expect(() => new AgentTeamLedger(team.table, { rulesVersion: 14 }).validate()).not.toThrow()
  })

  it('lets the Human transfer repeatedly, including back to a Human creator', async () => {
    const team = await seed()
    const started = await startTask(team, human)
    const task = started.task!
    expect(task.accountable).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
    const toWorker = committed(await transfer(team, task, human, team.worker.memberId))
    expect(toWorker.task.accountable).toBe(team.worker.memberId)
    const backToHuman = committed(await transfer(team, task, human, AGENT_TEAM_HUMAN_MEMBER_ID))
    expect(backToHuman.task.accountable).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
    expect(() => new AgentTeamLedger(team.table, { rulesVersion: 14 }).validate()).not.toThrow()
  })

  it('keeps a version-13 creator-only Task and grants its one creator transfer after adopting version 14', async () => {
    const old = await seed(13)
    const started = await startTask(old, old.owner.actor)
    expect(started.task?.accountable).toBe(old.owner.memberId)
    await expect(startTask(old, old.owner.actor, old.worker.memberId)).rejects.toThrow(/accountable_creator_only/)

    const upgraded = new AgentTeamLedger(old.table, { rulesVersion: 14 })
    await upgraded.initialize()
    expect(upgraded.status().rulesVersion).toBe(14)
    const current: Team = { ledger: upgraded, projectRef: old.projectRef }

    // Naming another accountable is available on new Tasks after adoption.
    const named = await startTask(current, old.owner.actor, old.worker.memberId)
    expect(named.task?.accountable).toBe(old.worker.memberId)

    // The version-13 Task keeps its creator and may now use the one creator transfer.
    const moved = committed(await transfer(current, started.task!, old.owner.actor, old.worker.memberId))
    expect(moved.task.accountable).toBe(old.worker.memberId)
    expect(() => new AgentTeamLedger(old.table, { rulesVersion: 14 }).validate()).not.toThrow()
  })
})
