import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { openTestTable } from './helpers/ledger-harness.ts'
import {
  AGENT_TEAM_HUMAN_MEMBER_ID, AgentTeamLedger, agentTeamHumanActor,
} from '../src/ledger.ts'
import type {
  AgentTeamAgentMember, AgentTeamMemberActor, AgentTeamMemberId, AgentTeamOperation,
  AgentTeamOperationId, AgentTeamProjectRef, AgentTeamRequestId,
} from '../src/types.ts'

const alpha = WorkspaceId('workspace:alpha')
const human = agentTeamHumanActor()
let counter = 0
const requestId = (label: string) => `v13:${label}:${++counter}` as AgentTeamRequestId
type Table = Awaited<ReturnType<typeof openTestTable>>['table']

function committed<T extends { readonly kind: string }>(result: T): Extract<T, { readonly kind: 'committed' }> {
  if (result.kind !== 'committed') throw new Error(`expected committed result, received ${result.kind}`)
  return result as Extract<T, { readonly kind: 'committed' }>
}

async function seed(rulesVersion = 13) {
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
      privateMemoryPath: `/tmp/v13-${handle}`, state: 'enabled' }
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

type Seeded = Awaited<ReturnType<typeof seed>>

async function startTask(team: { ledger: AgentTeamLedger; projectRef: AgentTeamProjectRef }, actor: typeof human | AgentTeamMemberActor,
  accountable?: AgentTeamMemberId) {
  return committed((await team.ledger.startThread({ requestId: requestId('start'), actor, workspaceId: alpha,
    projectRef: team.projectRef, kind: 'task', body: 'Ship the change',
    ...(accountable === undefined ? {} : { accountable }) })).value)
}

async function startDiscussion(team: { ledger: AgentTeamLedger; projectRef: AgentTeamProjectRef }, actor: typeof human | AgentTeamMemberActor) {
  return committed((await team.ledger.startThread({ requestId: requestId('discussion'), actor, workspaceId: alpha,
    projectRef: team.projectRef, kind: 'discussion', body: 'Should we ship this?' })).value)
}

async function records(table: Table): Promise<AgentTeamOperation[]> {
  const out: AgentTeamOperation[] = []
  for await (const [, operation] of await table.entries()) out.push(operation as AgentTeamOperation)
  return out
}

describe('rules version 13: a new Task is accountable to its creator', () => {
  it('fixes the Agent creator as accountable and refuses another name', async () => {
    const team = await seed()
    const started = await startTask(team, team.owner.actor)
    expect(started.task?.accountable).toBe(team.owner.memberId)
    await expect(startTask(team, team.owner.actor, team.worker.memberId)).rejects.toThrow(/accountable_creator_only/)
  })

  it('fixes the Human creator as accountable and refuses another name', async () => {
    const team = await seed()
    const started = await startTask(team, human)
    expect(started.task?.accountable).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
    await expect(startTask(team, human, team.owner.memberId)).rejects.toThrow(/accountable_creator_only/)
  })

  it('records the promoter as accountable on promotion and refuses a different name', async () => {
    const team = await seed()
    const ownerDiscussion = await startDiscussion(team, team.owner.actor)
    await expect(team.ledger.promoteThread({ requestId: requestId('bad-promote'), actor: team.owner.actor, workspaceId: alpha,
      threadRef: ownerDiscussion.thread.threadRef, baseRevision: ownerDiscussion.thread.revision,
      accountable: team.worker.memberId })).rejects.toThrow(/accountable_creator_only/)
    const promoted = committed((await team.ledger.promoteThread({ requestId: requestId('promote'), actor: team.owner.actor,
      workspaceId: alpha, threadRef: ownerDiscussion.thread.threadRef, baseRevision: ownerDiscussion.thread.revision })).value)
    expect(promoted.task.accountable).toBe(team.owner.memberId)

    const humanDiscussion = await startDiscussion(team, human)
    const humanPromoted = committed((await team.ledger.promoteThread({ requestId: requestId('human-promote'), actor: human,
      workspaceId: alpha, threadRef: humanDiscussion.thread.threadRef, baseRevision: humanDiscussion.thread.revision })).value)
    expect(humanPromoted.task.accountable).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
  })

  it('lets only the Human transfer, even from an Agent creator', async () => {
    const team = await seed()
    const started = await startTask(team, team.owner.actor)
    const taskRef = started.task!.taskRef
    const agentRead = await team.ledger.readThread({ requestId: requestId('agent-read'), actor: team.owner.actor,
      workspaceId: alpha, taskRef })
    await expect(team.ledger.transferTask({ requestId: requestId('agent-transfer'), actor: team.owner.actor,
      workspaceId: alpha, taskRef, target: team.worker.memberId, baseRevision: agentRead.value.thread.revision }))
      .rejects.toThrow(/human_transfer_only/)
    const humanRead = await team.ledger.readThread({ requestId: requestId('human-read'), actor: human,
      workspaceId: alpha, taskRef })
    const transferred = committed((await team.ledger.transferTask({ requestId: requestId('human-transfer'), actor: human,
      workspaceId: alpha, taskRef, target: team.worker.memberId, baseRevision: humanRead.value.thread.revision })).value)
    expect(transferred.task.accountable).toBe(team.worker.memberId)
  })

  it('keeps a version-12 Task and its named accountable across the version-13 adoption', async () => {
    const team = await seed(12)
    const legacy = await startTask(team, human, team.worker.memberId)
    expect(legacy.task?.accountable).toBe(team.worker.memberId)
    const before = await records(team.table)

    const upgraded = new AgentTeamLedger(team.table, { rulesVersion: 13 })
    await upgraded.initialize()
    expect(upgraded.status().rulesVersion).toBe(13)
    expect(upgraded.getTask(legacy.task!.taskRef)?.accountable).toBe(team.worker.memberId)
    expect(await records(team.table)).toEqual([...before, expect.objectContaining({ kind: 'team/rules-version-adopted' })])

    const current = { ledger: upgraded, projectRef: team.projectRef }
    await expect(startTask(current, human, team.owner.memberId)).rejects.toThrow(/accountable_creator_only/)
    const next = await startTask(current, human)
    const read = await upgraded.readThread({ requestId: requestId('upgrade-read'), actor: human, workspaceId: alpha,
      taskRef: next.task!.taskRef })
    const moved = committed((await upgraded.transferTask({ requestId: requestId('upgrade-transfer'), actor: human,
      workspaceId: alpha, taskRef: next.task!.taskRef, target: team.owner.memberId, baseRevision: read.value.thread.revision })).value)
    expect(moved.task.accountable).toBe(team.owner.memberId)
  })
})
