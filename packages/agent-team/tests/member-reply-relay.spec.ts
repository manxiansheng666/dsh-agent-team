import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { memberTurnAnswer, relayableMemberAnswer, replyRelayTargetFor } from '../src/member-reply-relay.ts'
import type { RenderedDirectMessage } from '../src/inbox-notice.ts'
import { AGENT_TEAM_HUMAN_MEMBER_ID } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamMessageRef, AgentTeamProjectRef, AgentTeamThreadRef } from '../src/types.ts'
import { ScriptedAdapter, realHarness, requestId, textResponse, toolCallResponse } from './helpers/member-harness.ts'

describe('Member reply relay', () => {
  it('relays a direct Thread answer when the turn never called team_message', async () => {
    const adapter = new ScriptedAdapter()
    const h = await realHarness(adapter)
    const project = await h.human.createProject('relay-thread', { description: '' })
    const builder = await h.human.addMember('builder', { description: 'Builds changes', projects: [project] })
    adapter.enqueue(textResponse('The answer is 42.'))
    const started = await h.ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId('relay-start'),
      workspaceId: h.workspaceId, projectRef: project.projectRef, body: '@builder what is the answer?' })
    if (started.kind !== 'committed') throw new Error(`expected a committed start, received ${started.kind}`)
    await vi.waitFor(() => { expect(adapter.requests.length).toBeGreaterThan(0) }, { timeout: 10_000 })
    await builder.waitForIdle()
    const history = await vi.waitFor(() => {
      const value = h.ctx.agentTeam.threadHistory({ workspaceId: h.workspaceId, threadRef: started.thread.threadRef })
      const replied = value.facts.find(fact => fact.kind === 'message' && fact.message.sender === builder.memberId)
      if (replied === undefined) throw new Error('the Host has not relayed the final answer')
      return value
    }, { timeout: 10_000 })
    const replies = history.facts.filter(fact => fact.kind === 'message' && fact.message.sender === builder.memberId)
    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({ kind: 'message', message: { body: 'The answer is 42.',
      replyToMessageRef: started.message.messageRef } })
    expect(h.ctx.agentTeam['pendingReplyRelays'].size).toBe(0)
    h.ctx.agentTeam.validateLedger()
  })

  it('does not relay when the turn already called team_message', async () => {
    const adapter = new ScriptedAdapter()
    const h = await realHarness(adapter)
    const project = await h.human.createProject('relay-tool', { description: '' })
    const builder = await h.human.addMember('builder', { description: 'Builds changes', projects: [project] })
    const started = await h.ctx.agentTeam.startThread({ kind: 'discussion', requestId: requestId('relay-tool-start'),
      workspaceId: h.workspaceId, projectRef: project.projectRef, body: '@builder answer this' })
    if (started.kind !== 'committed') throw new Error(`expected a committed start, received ${started.kind}`)
    adapter.enqueue(toolCallResponse('relay-tool-call', 'team_message', { action: 'reply', threadRef: started.thread.threadRef,
      baseRevision: started.thread.revision, replyToMessageRef: started.message.messageRef, body: 'Tool reply' }))
    adapter.enqueue(textResponse('Done.'))
    await vi.waitFor(() => { expect(adapter.requests.length).toBeGreaterThan(0) }, { timeout: 10_000 })
    await builder.waitForIdle()
    const history = await vi.waitFor(() => {
      const value = h.ctx.agentTeam.threadHistory({ workspaceId: h.workspaceId, threadRef: started.thread.threadRef })
      const replies = value.facts.filter(fact => fact.kind === 'message' && fact.message.sender === builder.memberId)
      if (replies.length === 0) throw new Error('the tool reply has not committed')
      return value
    }, { timeout: 10_000 })
    const replies = history.facts.filter(fact => fact.kind === 'message' && fact.message.sender === builder.memberId)
    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({ kind: 'message', message: { body: 'Tool reply' } })
    expect(h.ctx.agentTeam['pendingReplyRelays'].size).toBe(0)
    h.ctx.agentTeam.validateLedger()
  })

  it('relays a direct Main stream answer to the Main stream', async () => {
    const adapter = new ScriptedAdapter()
    const h = await realHarness(adapter)
    const project = await h.human.createProject('relay-main', { description: '' })
    const builder = await h.human.addMember('builder', { description: 'Builds changes', projects: [project] })
    adapter.enqueue(textResponse('The Main stream answer.'))
    const posted = await h.ctx.agentTeam.postMainMessage({ requestId: requestId('relay-main-post'), workspaceId: h.workspaceId,
      projectRef: project.projectRef, body: '@builder please answer in Main' })
    if (posted.kind !== 'committed') throw new Error(`expected a committed Main post, received ${posted.kind}`)
    await vi.waitFor(() => { expect(adapter.requests.length).toBeGreaterThan(0) }, { timeout: 10_000 })
    await builder.waitForIdle()
    const history = await vi.waitFor(() => {
      const value = h.ctx.agentTeam.mainStreamHistory({ workspaceId: h.workspaceId, projectRef: project.projectRef })
      const replied = value.entries.find(entry => entry.kind === 'message' && entry.message.sender === builder.memberId)
      if (replied === undefined) throw new Error('the Host has not relayed the Main stream answer')
      return value
    }, { timeout: 10_000 })
    const replies = history.entries.filter(entry => entry.kind === 'message' && entry.message.sender === builder.memberId)
    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({ kind: 'message', message: { body: 'The Main stream answer.',
      replyToMessageRef: posted.message.messageRef } })
    expect(h.ctx.agentTeam['pendingReplyRelays'].size).toBe(0)
    h.ctx.agentTeam.validateLedger()
  })

  it('picks one unambiguous direct Human target and rejects Member-authored or mixed targets', () => {
    const workspaceId = 'workspace:relay' as WorkspaceId
    const projectRef = 'project:relay' as AgentTeamProjectRef
    const threadRef = 'thread:relay' as AgentTeamThreadRef
    const message = (sequence: number, sender: AgentTeamMemberId, targetThreadRef: AgentTeamThreadRef | undefined = threadRef): RenderedDirectMessage => ({
      workspaceId, projectRef, ...(targetThreadRef === undefined ? {} : { threadRef: targetThreadRef }),
      messageRef: `message:${sequence}` as AgentTeamMessageRef, sender, sequence,
    })
    const mainMessage = (sequence: number, sender: AgentTeamMemberId): RenderedDirectMessage => ({
      workspaceId, projectRef, messageRef: `message:${sequence}` as AgentTeamMessageRef, sender, sequence,
    })
    const reader = 'member:reader' as AgentTeamMemberId
    const peer = 'member:peer' as AgentTeamMemberId
    expect(replyRelayTargetFor(reader, [message(1, AGENT_TEAM_HUMAN_MEMBER_ID), message(2, AGENT_TEAM_HUMAN_MEMBER_ID)]))
      .toMatchObject({ messageRef: 'message:2' })
    expect(replyRelayTargetFor(reader, [message(1, AGENT_TEAM_HUMAN_MEMBER_ID), message(2, AGENT_TEAM_HUMAN_MEMBER_ID,
      'thread:other' as AgentTeamThreadRef)])).toBeUndefined()
    expect(replyRelayTargetFor(reader, [message(1, peer)])).toBeUndefined()
    expect(replyRelayTargetFor(reader, [message(1, AGENT_TEAM_HUMAN_MEMBER_ID), message(2, peer)])).toBeUndefined()
    expect(replyRelayTargetFor(reader, [message(1, reader)])).toBeUndefined()
    expect(replyRelayTargetFor(reader, [message(1, AGENT_TEAM_HUMAN_MEMBER_ID), mainMessage(2, AGENT_TEAM_HUMAN_MEMBER_ID)]))
      .toBeUndefined()
  })

  it('relays only a completed plain final answer', () => {
    expect(relayableMemberAnswer(memberTurnAnswer([{ type: 'text', text: '  answer  ' }]))).toBe('answer')
    expect(relayableMemberAnswer(memberTurnAnswer([{ type: 'text', text: 'answer' }, { type: 'tool-call' }]))).toBeUndefined()
    expect(relayableMemberAnswer(memberTurnAnswer([{ type: 'text', text: 'answer' }], true))).toBeUndefined()
    expect(relayableMemberAnswer(memberTurnAnswer([{ type: 'reasoning', text: 'thinking' }]))).toBeUndefined()
  })
})
