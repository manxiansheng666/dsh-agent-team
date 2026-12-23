import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { RenderedDirectMessage } from './inbox-notice.ts'
import { AGENT_TEAM_HUMAN_MEMBER_ID } from './ledger.ts'
import type { AgentTeamMemberId, AgentTeamMessageRef, AgentTeamProjectRef, AgentTeamThreadRef } from './types.ts'

/** One Thread or Main stream address a Host relay can answer after a Member turn. */
export interface ReplyRelayTarget {
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly threadRef?: AgentTeamThreadRef | undefined
  readonly messageRef: AgentTeamMessageRef
}

/** The final model answer a Member produced in one turn, reduced to what a relay needs. */
export interface MemberTurnAnswer {
  readonly text: string
  readonly hasToolCalls: boolean
  readonly interrupted: boolean
}

/**
 * Pick one unambiguous direct Human Message to answer after a Team Inbox turn.
 * A Member-authored direct mention is left to the model: a reply reaches its
 * author the way a mention does, so auto-answering a Member could bounce
 * between two Members. Multiple Threads or a mixed Thread/Main notice are also
 * left to the model: one fallback body cannot safely choose among them.
 */
export function replyRelayTargetFor(memberId: AgentTeamMemberId, messages: readonly RenderedDirectMessage[]): ReplyRelayTarget | undefined {
  if (messages.length === 0) return undefined
  if (messages.some(message => message.sender !== AGENT_TEAM_HUMAN_MEMBER_ID)) return undefined
  const addresses = new Set(messages.map(message => `${message.workspaceId}\u0000${message.threadRef ?? message.projectRef}`))
  if (addresses.size !== 1) return undefined
  const eligible = messages.filter(message => message.sender !== memberId)
  if (eligible.length === 0) return undefined
  const newest = eligible.reduce((latest, message) => message.sequence > latest.sequence ? message : latest)
  return Object.freeze({ workspaceId: newest.workspaceId, projectRef: newest.projectRef,
    ...(newest.threadRef === undefined ? {} : { threadRef: newest.threadRef }), messageRef: newest.messageRef })
}

/** Reduce one assistant Message to its visible text and whether it is still calling tools. */
export function memberTurnAnswer(content: readonly { readonly type: string; readonly text?: string | undefined }[],
  interrupted = false): MemberTurnAnswer {
  const text = content.flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n').trim()
  return { text, hasToolCalls: content.some(block => block.type === 'tool-call'), interrupted }
}

/** The text a Host may relay: a completed, plain final answer with no pending tool call. */
export function relayableMemberAnswer(answer: MemberTurnAnswer | undefined): string | undefined {
  if (answer === undefined || answer.interrupted || answer.hasToolCalls || answer.text === '') return undefined
  return answer.text
}
