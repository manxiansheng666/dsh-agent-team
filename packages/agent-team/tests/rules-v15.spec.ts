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
const requestId = (label: string) => `v15:${label}:${++counter}` as AgentTeamRequestId

function committed<T extends { readonly kind: string }>(result: T): Extract<T, { readonly kind: 'committed' }> {
  if (result.kind !== 'committed') throw new Error(`expected committed result, received ${result.kind}`)
  return result as Extract<T, { readonly kind: 'committed' }>
}

async function seed(rulesVersion = 15) {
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
      privateMemoryPath: `/tmp/v15-${handle}`, state: 'enabled' }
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

describe('rules version 15: an Agent creator must name another accountable', () => {
  it('refuses an Agent Task start that omits the accountable or names the creator', async () => {
    const team = await seed()
    await expect(startTask(team, team.owner.actor)).rejects.toThrow(/accountable_other_required/)
    await expect(startTask(team, team.owner.actor, team.owner.memberId)).rejects.toThrow(/accountable_other_required/)
    const started = await startTask(team, team.owner.actor, team.worker.memberId)
    expect(started.task?.accountable).toBe(team.worker.memberId)
    expect(() => new AgentTeamLedger(team.table, { rulesVersion: 15 }).validate()).not.toThrow()
  })

  it('refuses an Agent promotion that omits the accountable or names the promoter', async () => {
    const team = await seed()
    const discussion = await startDiscussion(team, team.owner.actor)
    await expect(team.ledger.promoteThread({ requestId: requestId('promote-missing'), actor: team.owner.actor,
      workspaceId: alpha, threadRef: discussion.thread.threadRef, baseRevision: discussion.thread.revision }))
      .rejects.toThrow(/accountable_other_required/)
    const discussion2 = await startDiscussion(team, team.owner.actor)
    await expect(team.ledger.promoteThread({ requestId: requestId('promote-self'), actor: team.owner.actor,
      workspaceId: alpha, threadRef: discussion2.thread.threadRef, baseRevision: discussion2.thread.revision,
      accountable: team.owner.memberId })).rejects.toThrow(/accountable_other_required/)
    const promoted = committed((await team.ledger.promoteThread({ requestId: requestId('promote-worker'),
      actor: team.owner.actor, workspaceId: alpha, threadRef: discussion2.thread.threadRef,
      baseRevision: discussion2.thread.revision, accountable: team.worker.memberId })).value)
    expect(promoted.task.accountable).toBe(team.worker.memberId)
    expect(() => new AgentTeamLedger(team.table, { rulesVersion: 15 }).validate()).not.toThrow()
  })

  it('keeps the Human creator free to default to itself', async () => {
    const team = await seed()
    const started = await startTask(team, human)
    expect(started.task?.accountable).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
    const discussion = await startDiscussion(team, human)
    const promoted = committed((await team.ledger.promoteThread({ requestId: requestId('human-promote'), actor: human,
      workspaceId: alpha, threadRef: discussion.thread.threadRef, baseRevision: discussion.thread.revision })).value)
    expect(promoted.task.accountable).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
    expect(() => new AgentTeamLedger(team.table, { rulesVersion: 15 }).validate()).not.toThrow()
  })

  it('keeps a version-14 creator-accountable Task and its creator transfer after adopting version 15', async () => {
    const old = await seed(14)
    const started = await startTask(old, old.owner.actor)
    expect(started.task?.accountable).toBe(old.owner.memberId)

    const upgraded = new AgentTeamLedger(old.table, { rulesVersion: 15 })
    await upgraded.initialize()
    expect(upgraded.status().rulesVersion).toBe(15)
    const current: Team = { ledger: upgraded, projectRef: old.projectRef }
    await expect(startTask(current, old.owner.actor)).rejects.toThrow(/accountable_other_required/)

    const read = await readTask(current, started.task!, old.owner.actor)
    const moved = committed((await upgraded.transferTask({ requestId: requestId('creator-transfer'), actor: old.owner.actor,
      workspaceId: alpha, taskRef: started.task!.taskRef, target: old.worker.memberId,
      baseRevision: read.thread.revision })).value)
    expect(moved.task.accountable).toBe(old.worker.memberId)
    expect(() => new AgentTeamLedger(old.table, { rulesVersion: 15 }).validate()).not.toThrow()
  })
})
