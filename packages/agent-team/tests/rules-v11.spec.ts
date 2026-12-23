import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { openTestTable } from './helpers/ledger-harness.ts'
import {
  AGENT_TEAM_HUMAN_MEMBER_ID, AGENT_TEAM_RULES_VERSION, AgentTeamLedger, agentTeamHumanActor,
} from '../src/ledger.ts'
import type {
  AgentTeamAgentMember, AgentTeamMemberActor, AgentTeamMemberId, AgentTeamProjectRef,
  AgentTeamRequestId, AgentTeamTaskRef, AgentTeamThreadRef,
} from '../src/types.ts'

const alpha = WorkspaceId('workspace:alpha')
const human = agentTeamHumanActor()
let counter = 0
const requestId = (label: string) => `v11:${label}:${++counter}` as AgentTeamRequestId

type Actor = ReturnType<typeof agentTeamHumanActor> | AgentTeamMemberActor
type TaskRef = AgentTeamTaskRef
type ThreadRef = AgentTeamThreadRef

interface AgentRef {
  readonly memberId: AgentTeamMemberId
  readonly member: AgentTeamAgentMember
  readonly actor: AgentTeamMemberActor
}

interface Seeded {
  readonly pool: MemoryMediaPool
  readonly table: Awaited<ReturnType<typeof openTestTable>>['table']
  readonly ledger: AgentTeamLedger
  readonly projectRef: AgentTeamProjectRef
  readonly owner: AgentRef
  readonly builder: AgentRef
  readonly reviewer: AgentRef
}

function committed<T extends { readonly kind: string }>(result: T): Extract<T, { readonly kind: 'committed' }> {
  if (result.kind !== 'committed') throw new Error(`expected committed result, received ${result.kind}`)
  return result as Extract<T, { readonly kind: 'committed' }>
}

async function addAgent(ledger: AgentTeamLedger, handle: string, projectRef: AgentTeamProjectRef): Promise<AgentRef> {
  const memberId = `member:${handle}` as AgentTeamMemberId
  const member: AgentTeamAgentMember = {
    memberId, sessionId: SessionId(`session:${handle}`), workspaceId: alpha, handle, description: '',
    presetId: 'team-member', model: { provider: 'mock', model: 'mock' }, privateMemoryPath: `/tmp/v11-${handle}`, state: 'enabled',
  }
  await ledger.addMember({
    requestId: requestId(`add-${handle}`), actor: human, member, handle, description: '', presetId: 'team-member',
    workspaceId: alpha, projectRefs: [projectRef], model: { provider: 'mock', model: 'mock' },
  })
  return { memberId, member, actor: { kind: 'member', memberId, handle } }
}

async function seed(rulesVersion = AGENT_TEAM_RULES_VERSION): Promise<Seeded> {
  const pool = new MemoryMediaPool()
  const table = (await openTestTable({ pool })).table
  const ledger = new AgentTeamLedger(table, { rulesVersion })
  await ledger.initialize()
  const projectRef = (await ledger.createProject({
    requestId: requestId('project'), actor: human, workspaceId: alpha, name: 'alpha', description: '',
  })).value.project.projectRef
  const owner = await addAgent(ledger, 'owner', projectRef)
  const builder = await addAgent(ledger, 'builder', projectRef)
  const reviewer = await addAgent(ledger, 'reviewer', projectRef)
  await ledger.addProjectOwner({ requestId: requestId('owner-grant'), actor: human, workspaceId: alpha, projectRef, memberId: owner.memberId })
  return { pool, table, ledger, projectRef, owner, builder, reviewer }
}

async function startTask(ledger: AgentTeamLedger, projectRef: AgentTeamProjectRef, actor: Actor,
  options: { readonly body?: string; readonly accountable?: AgentTeamMemberId } = {}) {
  const result = await ledger.startThread({
    requestId: requestId('start-task'), actor, workspaceId: alpha, projectRef, kind: 'task',
    body: options.body ?? 'Ship the change',
    ...(options.accountable === undefined ? {} : { accountable: options.accountable }),
  })
  const value = committed(result.value)
  if (value.task === undefined) throw new Error('start did not produce a Task')
  return { ...value, task: value.task }
}

async function startDiscussion(ledger: AgentTeamLedger, projectRef: AgentTeamProjectRef, actor: Actor, body = 'Plan the work') {
  const result = await ledger.startThread({
    requestId: requestId('start-discussion'), actor, workspaceId: alpha, projectRef, kind: 'discussion', body,
  })
  return committed(result.value)
}

async function readAs(ledger: AgentTeamLedger, actor: Actor, ref: { readonly taskRef?: TaskRef; readonly threadRef?: ThreadRef }) {
  return (await ledger.readThread({ requestId: requestId('read'), actor, workspaceId: alpha, ...ref })).value
}

async function replyAs(ledger: AgentTeamLedger, actor: Actor, ref: { readonly taskRef?: TaskRef; readonly threadRef?: ThreadRef }, body: string) {
  const read = await readAs(ledger, actor, ref)
  return committed((await ledger.reply({
    requestId: requestId('reply'), actor, workspaceId: alpha, ...ref, body, baseRevision: read.thread.revision,
  })).value)
}

async function promoteAs(ledger: AgentTeamLedger, actor: Actor, thread: ThreadRef, baseRevision: number,
  accountable?: AgentTeamMemberId) {
  return committed((await ledger.promoteThread({
    requestId: requestId('promote'), actor, workspaceId: alpha, threadRef: thread, baseRevision,
    ...(accountable === undefined ? {} : { accountable }),
  })).value)
}

async function claimAs(ledger: AgentTeamLedger, actor: Actor, taskRef: TaskRef) {
  const read = await readAs(ledger, actor, { taskRef })
  return committed((await ledger.changeClaim({
    requestId: requestId('claim'), actor, workspaceId: alpha, taskRef, action: 'claim', direction: 'take it',
    baseRevision: read.thread.revision,
  })).value)
}

async function finishClaimAs(ledger: AgentTeamLedger, actor: Actor, taskRef: TaskRef, action: 'done' | 'release') {
  const read = await readAs(ledger, actor, { taskRef })
  const claim = ledger.listClaims(actor, { workspaceId: alpha, taskRef }).claims
    .find(candidate => candidate.owner === actor.memberId && candidate.state === 'active')
  if (claim === undefined) throw new Error('expected an active Claim')
  return committed((await ledger.changeClaim({
    requestId: requestId(`claim-${action}`), actor, workspaceId: alpha, taskRef, action, claimRef: claim.claimRef,
    baseRevision: read.thread.revision,
  })).value)
}

async function changeTaskAs(ledger: AgentTeamLedger, actor: Actor, taskRef: TaskRef, action: 'accept' | 'close' | 'reopen') {
  const read = await readAs(ledger, actor, { taskRef })
  return committed((await ledger.changeTask({
    requestId: requestId(`task-${action}`), actor, workspaceId: alpha, taskRef, action, baseRevision: read.thread.revision,
  })).value)
}

async function transferAs(ledger: AgentTeamLedger, actor: Actor, taskRef: TaskRef, target: AgentTeamMemberId) {
  const read = await readAs(ledger, actor, { taskRef })
  return committed((await ledger.transferTask({
    requestId: requestId('transfer'), actor, workspaceId: alpha, taskRef, target, baseRevision: read.thread.revision,
  })).value)
}

type AttentionRef = { readonly taskRef?: TaskRef; readonly threadRef?: ThreadRef; readonly projectRef?: AgentTeamProjectRef }

async function follow(ledger: AgentTeamLedger, actor: Actor, ref: AttentionRef) {
  return ledger.changeAttention({ requestId: requestId('follow'), actor, workspaceId: alpha, ...ref, action: 'follow' })
}

async function unfollow(ledger: AgentTeamLedger, actor: Actor, ref: AttentionRef) {
  return ledger.changeAttention({ requestId: requestId('unfollow'), actor, workspaceId: alpha, ...ref, action: 'unfollow' })
}

function attentionOf(ledger: AgentTeamLedger, actor: Actor, threadRef: ThreadRef) {
  return ledger.attentionStatus(actor, { workspaceId: alpha, threadRef }).attention
}

function followersOf(ledger: AgentTeamLedger, ref: { readonly taskRef?: TaskRef; readonly threadRef?: ThreadRef }) {
  return [...ledger.threadObservations(human, { workspaceId: alpha, ...ref }).followers].sort()
}

function notificationFactsOf(ledger: AgentTeamLedger, memberId: AgentTeamMemberId, threadRef: ThreadRef) {
  return ledger.notificationFacts(memberId).find(entry => entry.item.thread.threadRef === threadRef)?.facts ?? []
}

describe('rules version 11: a Task Thread is accountable-only', () => {
  it('starts a Task with Attention only for its accountable, keeping mentions and the responsibility wake', async () => {
    const team = await seed()
    const started = await startTask(team.ledger, team.projectRef, human, {
      accountable: team.builder.memberId, body: '@builder please take this',
    })
    expect(started.task.accountable).toBe(team.builder.memberId)
    expect(attentionOf(team.ledger, team.builder.actor, started.thread.threadRef)).toMatchObject({ source: 'accountable' })
    expect(attentionOf(team.ledger, human, started.thread.threadRef)).toBeUndefined()
    expect(followersOf(team.ledger, { taskRef: started.task.taskRef })).toEqual([team.builder.memberId])
    const facts = notificationFactsOf(team.ledger, team.builder.memberId, started.thread.threadRef)
    expect(facts.some(entry => entry.direct && entry.fact.kind === 'message'
      && entry.fact.message.body.includes('@builder'))).toBe(true)
    expect(facts.some(entry => entry.direct && entry.fact.kind === 'activity' && entry.fact.activity.kind === 'promote')).toBe(true)

    const humanOwned = await startTask(team.ledger, team.projectRef, human)
    expect(humanOwned.task.accountable).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
    expect(attentionOf(team.ledger, human, humanOwned.thread.threadRef)).toMatchObject({ source: 'accountable' })
    expect(attentionOf(team.ledger, team.builder.actor, humanOwned.thread.threadRef)).toBeUndefined()

    const ownerOwned = await startTask(team.ledger, team.projectRef, team.owner.actor)
    expect(ownerOwned.task.accountable).toBe(team.owner.memberId)
    expect(attentionOf(team.ledger, team.owner.actor, ownerOwned.thread.threadRef)).toMatchObject({ source: 'accountable' })
    expect(attentionOf(team.ledger, human, ownerOwned.thread.threadRef)).toBeUndefined()
  })

  it('promotes a discussion by removing every non-accountable follow and keeping the accountable row', async () => {
    const team = await seed()
    const discussion = await startDiscussion(team.ledger, team.projectRef, human)
    expect(attentionOf(team.ledger, human, discussion.thread.threadRef)).toMatchObject({ source: 'thread-author' })
    expect((await follow(team.ledger, team.builder.actor, { threadRef: discussion.thread.threadRef })).committed).toBe(true)

    const promoted = await promoteAs(team.ledger, human, discussion.thread.threadRef, discussion.thread.revision, team.reviewer.memberId)
    expect(promoted.task.accountable).toBe(team.reviewer.memberId)
    expect(followersOf(team.ledger, { taskRef: promoted.task.taskRef })).toEqual([team.reviewer.memberId])
    expect(attentionOf(team.ledger, human, promoted.thread.threadRef)).toBeUndefined()
    expect(attentionOf(team.ledger, team.builder.actor, promoted.thread.threadRef)).toBeUndefined()
    expect(attentionOf(team.ledger, team.reviewer.actor, promoted.thread.threadRef)).toMatchObject({ source: 'accountable' })

    // An author who is also the named accountable keeps the row they already
    // held; its source remains the historical author cause.
    const ownerDiscussion = await startDiscussion(team.ledger, team.projectRef, team.owner.actor)
    const authorRow = attentionOf(team.ledger, team.owner.actor, ownerDiscussion.thread.threadRef)
    expect(authorRow).toMatchObject({ source: 'thread-author' })
    expect((await follow(team.ledger, team.builder.actor, { threadRef: ownerDiscussion.thread.threadRef })).committed).toBe(true)
    const ownerPromoted = await promoteAs(team.ledger, human, ownerDiscussion.thread.threadRef, ownerDiscussion.thread.revision, team.owner.memberId)
    expect(followersOf(team.ledger, { taskRef: ownerPromoted.task.taskRef })).toEqual([team.owner.memberId])
    expect(attentionOf(team.ledger, team.owner.actor, ownerPromoted.thread.threadRef)).toMatchObject({
      source: authorRow?.source, startSequence: authorRow?.startSequence,
    })
    expect(attentionOf(team.ledger, team.builder.actor, ownerPromoted.thread.threadRef)).toBeUndefined()
  })

  it('creates no Attention on a Claim, lets an active Claim unfollow, and keeps the accountable follower', async () => {
    const team = await seed()
    const task = await startTask(team.ledger, team.projectRef, human)
    const claimed = await claimAs(team.ledger, team.builder.actor, task.task.taskRef)
    expect(claimed.kind).toBe('committed')
    expect(attentionOf(team.ledger, team.builder.actor, task.thread.threadRef)).toBeUndefined()
    expect(followersOf(team.ledger, { taskRef: task.task.taskRef })).toEqual([AGENT_TEAM_HUMAN_MEMBER_ID])

    // The accountable keeps their row while holding a Claim; an active Claim
    // no longer blocks unfollow or a later explicit follow.
    const owned = await startTask(team.ledger, team.projectRef, team.owner.actor)
    await claimAs(team.ledger, team.owner.actor, owned.task.taskRef)
    expect(attentionOf(team.ledger, team.owner.actor, owned.thread.threadRef)).toMatchObject({ source: 'accountable' })
    expect((await unfollow(team.ledger, team.owner.actor, { taskRef: owned.task.taskRef })).committed).toBe(true)
    expect(attentionOf(team.ledger, team.owner.actor, owned.thread.threadRef)).toBeUndefined()
    expect((await follow(team.ledger, team.owner.actor, { taskRef: owned.task.taskRef })).committed).toBe(true)
    expect(attentionOf(team.ledger, team.owner.actor, owned.thread.threadRef)).toMatchObject({ source: 'self' })
    await finishClaimAs(team.ledger, team.owner.actor, owned.task.taskRef, 'release')
    expect(attentionOf(team.ledger, team.owner.actor, owned.thread.threadRef)).toMatchObject({ source: 'self' })

    const accountableDone = await startTask(team.ledger, team.projectRef, team.owner.actor)
    await claimAs(team.ledger, team.owner.actor, accountableDone.task.taskRef)
    await finishClaimAs(team.ledger, team.owner.actor, accountableDone.task.taskRef, 'done')
    expect(attentionOf(team.ledger, team.owner.actor, accountableDone.thread.threadRef)).toMatchObject({ source: 'accountable' })
    expect(() => team.ledger.validate()).not.toThrow()
  })

  it('transfers responsibility by ending the previous accountable Attention and following the new one', async () => {
    const team = await seed()
    const humanTask = await startTask(team.ledger, team.projectRef, human)
    await transferAs(team.ledger, human, humanTask.task.taskRef, team.reviewer.memberId)
    expect(attentionOf(team.ledger, human, humanTask.thread.threadRef)).toBeUndefined()
    expect(attentionOf(team.ledger, team.reviewer.actor, humanTask.thread.threadRef)).toMatchObject({ source: 'accountable' })
    expect(followersOf(team.ledger, { taskRef: humanTask.task.taskRef })).toEqual([team.reviewer.memberId])

    await transferAs(team.ledger, human, humanTask.task.taskRef, AGENT_TEAM_HUMAN_MEMBER_ID)
    expect(attentionOf(team.ledger, team.reviewer.actor, humanTask.thread.threadRef)).toBeUndefined()
    expect(attentionOf(team.ledger, human, humanTask.thread.threadRef)).toMatchObject({ source: 'accountable' })

    // A Member accountable's own `self` row ends on transfer even with an
    // active Claim on the Task.
    const memberTask = await startTask(team.ledger, team.projectRef, team.owner.actor)
    await claimAs(team.ledger, team.owner.actor, memberTask.task.taskRef)
    await unfollow(team.ledger, team.owner.actor, { taskRef: memberTask.task.taskRef })
    await follow(team.ledger, team.owner.actor, { taskRef: memberTask.task.taskRef })
    expect(attentionOf(team.ledger, team.owner.actor, memberTask.thread.threadRef)).toMatchObject({ source: 'self' })
    await transferAs(team.ledger, team.owner.actor, memberTask.task.taskRef, team.reviewer.memberId)
    expect(attentionOf(team.ledger, team.owner.actor, memberTask.thread.threadRef)).toBeUndefined()
    expect(attentionOf(team.ledger, team.reviewer.actor, memberTask.thread.threadRef)).toMatchObject({ source: 'accountable' })
    expect(() => team.ledger.validate()).not.toThrow()
  })

  it('refuses a non-accountable follow, while non-Task follows and the Main stream stay unchanged', async () => {
    const team = await seed()
    const task = await startTask(team.ledger, team.projectRef, human)
    await expect(follow(team.ledger, team.builder.actor, { taskRef: task.task.taskRef }))
      .rejects.toThrow(/accountable_follow_required/)
    await expect(follow(team.ledger, team.reviewer.actor, { taskRef: task.task.taskRef }))
      .rejects.toThrow(/Only the Task's accountable follows its Thread/)

    await transferAs(team.ledger, human, task.task.taskRef, team.builder.memberId)
    await expect(follow(team.ledger, human, { taskRef: task.task.taskRef }))
      .rejects.toThrow(/accountable_follow_required/)
    await expect(follow(team.ledger, team.reviewer.actor, { taskRef: task.task.taskRef }))
      .rejects.toThrow(/accountable_follow_required/)
    await unfollow(team.ledger, team.builder.actor, { taskRef: task.task.taskRef })
    expect((await follow(team.ledger, team.builder.actor, { taskRef: task.task.taskRef })).committed).toBe(true)
    expect(attentionOf(team.ledger, team.builder.actor, task.thread.threadRef)).toMatchObject({ source: 'self' })

    const closed = await startTask(team.ledger, team.projectRef, human, { accountable: team.builder.memberId })
    await changeTaskAs(team.ledger, human, closed.task.taskRef, 'close')
    await expect(follow(team.ledger, team.owner.actor, { taskRef: closed.task.taskRef }))
      .rejects.toThrow(/accountable_follow_required/)
    expect((await follow(team.ledger, team.builder.actor, { taskRef: closed.task.taskRef })).committed).toBe(true)

    const discussion = await startDiscussion(team.ledger, team.projectRef, human)
    expect((await follow(team.ledger, team.reviewer.actor, { threadRef: discussion.thread.threadRef })).committed).toBe(true)
    expect(attentionOf(team.ledger, team.reviewer.actor, discussion.thread.threadRef)).toMatchObject({ source: 'self' })
    expect((await follow(team.ledger, team.reviewer.actor, { projectRef: team.projectRef })).committed).toBe(true)
    expect(team.ledger.mainAttentionStatus(team.reviewer.actor, { workspaceId: alpha, projectRef: team.projectRef }).attention)
      .toBeDefined()
    expect(() => team.ledger.validate()).not.toThrow()
  })

  it('closes every Attention and reopens only the accountable follow, even when the accountable is the actor', async () => {
    const team = await seed()
    const humanTask = await startTask(team.ledger, team.projectRef, human)
    const closedHuman = await changeTaskAs(team.ledger, human, humanTask.task.taskRef, 'close')
    expect(closedHuman.activity.refollowedMembers).toBeUndefined()
    expect(followersOf(team.ledger, { taskRef: humanTask.task.taskRef })).toEqual([])
    const reopenedHuman = await changeTaskAs(team.ledger, human, humanTask.task.taskRef, 'reopen')
    expect(reopenedHuman.activity.refollowedMembers).toEqual([AGENT_TEAM_HUMAN_MEMBER_ID])
    expect(attentionOf(team.ledger, human, humanTask.thread.threadRef)).toMatchObject({ source: 'accountable' })

    const memberTask = await startTask(team.ledger, team.projectRef, human, { accountable: team.reviewer.memberId })
    await changeTaskAs(team.ledger, human, memberTask.task.taskRef, 'close')
    expect(followersOf(team.ledger, { taskRef: memberTask.task.taskRef })).toEqual([])
    const reopenedMember = await changeTaskAs(team.ledger, team.reviewer.actor, memberTask.task.taskRef, 'reopen')
    expect(reopenedMember.activity.refollowedMembers).toEqual([team.reviewer.memberId])
    expect(attentionOf(team.ledger, team.reviewer.actor, memberTask.thread.threadRef)).toMatchObject({ source: 'accountable' })
    expect(attentionOf(team.ledger, human, memberTask.thread.threadRef)).toBeUndefined()
  })

  it('upgrades a version-10 ledger by pruning non-accountable Task Attention and replaying it exactly', async () => {
    const team = await seed(10)
    const { ledger } = team
    const first = await startTask(ledger, team.projectRef, human)
    expect(attentionOf(ledger, human, first.thread.threadRef)).toMatchObject({ source: 'thread-author' })
    await follow(ledger, team.builder.actor, { taskRef: first.task.taskRef })
    await claimAs(ledger, team.reviewer.actor, first.task.taskRef)
    expect(attentionOf(ledger, team.builder.actor, first.thread.threadRef)).toMatchObject({ source: 'self' })
    expect(attentionOf(ledger, team.reviewer.actor, first.thread.threadRef)).toMatchObject({ source: 'claim' })

    const second = await startTask(ledger, team.projectRef, human, { accountable: team.owner.memberId })
    expect(attentionOf(ledger, human, second.thread.threadRef)).toMatchObject({ source: 'thread-author' })
    expect(attentionOf(ledger, team.owner.actor, second.thread.threadRef)).toMatchObject({ source: 'accountable' })

    const third = await startTask(ledger, team.projectRef, human)
    await follow(ledger, team.builder.actor, { taskRef: third.task.taskRef })
    await changeTaskAs(ledger, human, third.task.taskRef, 'close')
    expect(followersOf(ledger, { taskRef: third.task.taskRef })).toEqual([])

    const discussion = await startDiscussion(ledger, team.projectRef, human)
    await follow(ledger, team.builder.actor, { threadRef: discussion.thread.threadRef })
    await follow(ledger, team.reviewer.actor, { projectRef: team.projectRef })
    expect(attentionOf(ledger, human, discussion.thread.threadRef)).toMatchObject({ source: 'thread-author' })
    expect(attentionOf(ledger, team.builder.actor, discussion.thread.threadRef)).toMatchObject({ source: 'self' })
    expect(ledger.mainAttentionStatus(team.reviewer.actor, { workspaceId: alpha, projectRef: team.projectRef }).attention).toBeDefined()
    expect(() => ledger.validate()).not.toThrow()

    const upgraded = new AgentTeamLedger(team.table)
    await upgraded.initialize()
    expect(upgraded.status().rulesVersion).toBe(AGENT_TEAM_RULES_VERSION)
    expect(() => upgraded.validate()).not.toThrow()

    // Only the accountable keeps their Task row; the retained row keeps its
    // historical cause, and every non-accountable Task row has ended.
    expect(attentionOf(upgraded, human, first.thread.threadRef)).toMatchObject({ source: 'thread-author' })
    expect(attentionOf(upgraded, team.builder.actor, first.thread.threadRef)).toBeUndefined()
    expect(attentionOf(upgraded, team.reviewer.actor, first.thread.threadRef)).toBeUndefined()
    expect(followersOf(upgraded, { taskRef: first.task.taskRef })).toEqual([AGENT_TEAM_HUMAN_MEMBER_ID])
    expect(attentionOf(upgraded, human, second.thread.threadRef)).toBeUndefined()
    expect(attentionOf(upgraded, team.owner.actor, second.thread.threadRef)).toMatchObject({ source: 'accountable' })
    expect(followersOf(upgraded, { taskRef: second.task.taskRef })).toEqual([team.owner.memberId])
    expect(followersOf(upgraded, { taskRef: third.task.taskRef })).toEqual([])
    // Non-Task Attention and Main stream Attention are untouched.
    expect(attentionOf(upgraded, human, discussion.thread.threadRef)).toMatchObject({ source: 'thread-author' })
    expect(attentionOf(upgraded, team.builder.actor, discussion.thread.threadRef)).toMatchObject({ source: 'self' })
    expect(upgraded.mainAttentionStatus(team.reviewer.actor, { workspaceId: alpha, projectRef: team.projectRef }).attention).toBeDefined()

    // The former claim follow is gone, and finishing the legacy active Claim
    // under version 11 leaves no Attention behind.
    expect(attentionOf(upgraded, team.reviewer.actor, first.thread.threadRef)).toBeUndefined()
    await finishClaimAs(upgraded, team.reviewer.actor, first.task.taskRef, 'done')
    expect(attentionOf(upgraded, team.reviewer.actor, first.thread.threadRef)).toBeUndefined()
    expect(() => upgraded.validate()).not.toThrow()

    // A source-`thread-author` accountable row ends on transfer too.
    await transferAs(upgraded, human, first.task.taskRef, team.builder.memberId)
    expect(attentionOf(upgraded, human, first.thread.threadRef)).toBeUndefined()
    expect(attentionOf(upgraded, team.builder.actor, first.thread.threadRef)).toMatchObject({ source: 'accountable' })

    // Cold replay derives the same rows, observations and indexes.
    const cold = new AgentTeamLedger(team.table)
    await cold.initialize()
    expect(cold.status().rulesVersion).toBe(AGENT_TEAM_RULES_VERSION)
    expect(() => cold.validate()).not.toThrow()
    expect(followersOf(cold, { taskRef: first.task.taskRef })).toEqual([team.builder.memberId])
    expect(followersOf(cold, { taskRef: second.task.taskRef })).toEqual([team.owner.memberId])
    expect(followersOf(cold, { taskRef: third.task.taskRef })).toEqual([])
    expect(attentionOf(cold, human, discussion.thread.threadRef)).toMatchObject({ source: 'thread-author' })
    expect(attentionOf(cold, team.builder.actor, discussion.thread.threadRef)).toMatchObject({ source: 'self' })
    expect(cold.mainAttentionStatus(team.reviewer.actor, { workspaceId: alpha, projectRef: team.projectRef }).attention).toBeDefined()
  })
})
