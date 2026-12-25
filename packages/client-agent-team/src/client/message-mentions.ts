import type { AgentTeamClientMemberStatus, AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import { scanBodyHandles } from '@contexera/dsh-agent-team/mentions'

interface MentionSegment {
  readonly text: string
  readonly mention: boolean
  readonly name?: string
}

/**
 * The Human's durable Member id. It is the ledger's own identity for the
 * reader (`AGENT_TEAM_HUMAN_MEMBER_ID` on the Host), spelled here because a
 * client package must not import a Host package. The same literal is already
 * the reference for the historic handle below and for draft mention
 * resolution, so there is one spelling in this package, not three.
 */
export const HUMAN_MEMBER_ID = 'member:human' as AgentTeamMemberId

export const HUMAN_HISTORIC_HANDLE = 'human'

/** Every handle that addresses the Human reader, so the mention scan and chips agree on who the reader is. */
function humanMentionHandle(humanName: string): MentionHandle {
  return humanName.toLowerCase() === HUMAN_HISTORIC_HANDLE ? humanName : { name: humanName, also: [HUMAN_HISTORIC_HANDLE] }
}

/**
 * Whether the structured notify set includes the reader. Message body `@`
 * text is display-only, so the "Mentioned you" marker follows the structured
 * mention set, not prose.
 */
export function mentionsHuman(mentionNames: readonly MentionHandle[] | undefined, humanName: string | undefined): boolean {
  if (humanName === undefined) return false
  return (mentionNames ?? []).some(mention => mentionNameOf(mention) === humanName)
}

/**
 * One mentioned Member as a Message renders them: the display name the seat
 * prints, plus every older handle that still addresses the same person. A
 * rename must not orphan the mentions written before it — the bodies say
 * `@human`, the roster says the new name, and both are the Human.
 */
export type MentionHandle = string | { readonly name: string; readonly also: readonly string[] }

function mentionHandlesOf(mention: MentionHandle): { name: string; handles: readonly string[] } {
  return typeof mention === 'string' ? { name: mention, handles: [mention] } : { name: mention.name, handles: [mention.name, ...mention.also] }
}

export function mentionNameOf(mention: MentionHandle): string {
  return typeof mention === 'string' ? mention : mention.name
}

interface MarkedNameEntry {
  readonly name: string
  readonly handles: readonly string[]
}

interface MarkedNameMatch {
  readonly start: number
  readonly end: number
  readonly text: string
  readonly mention: boolean
  readonly name: string
}

function scanNameMatches(text: string, entries: readonly MarkedNameEntry[]): { matches: MarkedNameMatch[]; matched: Set<string> } {
  const matched = new Set<string>()
  const matches: MarkedNameMatch[] = []
  for (const match of scanBodyHandles(text, entries.flatMap(entry => entry.handles))) {
    const handle = match.handle.toLowerCase()
    const owner = entries.find(entry => entry.handles.some(candidate => candidate.toLowerCase() === handle))
    const printed = owner === undefined || owner.name.toLowerCase() === handle ? match.handle : owner.name
    if (owner !== undefined) matched.add(owner.name.toLowerCase())
    matches.push({ start: match.start, end: match.end, text: `@${printed}`, mention: true, name: printed })
  }
  return { matches, matched }
}

function buildNameSegments(text: string, matches: readonly MarkedNameMatch[]): MentionSegment[] {
  const segments: MentionSegment[] = []
  let cursor = 0
  for (const match of matches) {
    if (match.start > cursor) segments.push({ text: text.slice(cursor, match.start), mention: false })
    segments.push({ text: match.text, mention: true, name: match.name })
    cursor = match.end
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), mention: false })
  return segments
}

function unmatchedFor(entries: readonly MarkedNameEntry[], matched: ReadonlySet<string>): readonly string[] {
  return entries.map(entry => entry.name).filter(name => !matched.has(name.toLowerCase()))
}

/**
 * Locate the structured notify names inside a Message's literal body. Matching
 * is the shared body-handle scan — an authored `@`, case-insensitive on Unicode
 * word boundaries, longest handle first, code quoted rather than called. A chip
 * names the person by their current name, the way member refs do. A person whose
 * entry matched through any of their handles counts as matched, so the fallback
 * row never repeats someone already chipped inline; names absent from the body
 * come back unmatched so the consumer can append them as a fallback chip row.
 */
export function splitMentionNames(text: string, mentions: readonly MentionHandle[]): { segments: MentionSegment[]; unmatched: readonly string[] } {
  if (mentions.length === 0) return { segments: [{ text, mention: false }], unmatched: [] }
  const entries = mentions.map(mentionHandlesOf)
  const scan = scanNameMatches(text, entries)
  return { segments: buildNameSegments(text, scan.matches), unmatched: unmatchedFor(entries, scan.matched) }
}

/** Uses the shared body-handle scan for composer pick reconciliation. */
export function containsMention(body: string, handle: string): boolean {
  return scanBodyHandles(body, [handle]).length > 0
}

/**
 * Explicit @-picker selections that still appear in the draft. This is the
 * Human composer's notify source; raw body text alone never notifies.
 */
export function selectedNotifyIds(
  draft: string,
  selectedIds: readonly AgentTeamMemberId[],
  members: readonly AgentTeamClientMemberStatus[],
): readonly AgentTeamMemberId[] {
  const byId = new Map(members.map(status => [status.member.memberId, status.member]))
  return Object.freeze(selectedIds.filter(memberId => {
    const member = byId.get(memberId)
    return member !== undefined && containsMention(draft, member.handle)
  }))
}

/**
* Canonical chip handles for one Message's structured mention refs. The Human is not in
* `members()`, so the caller passes their profile name; the historic `human` alias keeps
* pre-rename bodies chipping inline.
*/
export function mentionNamesOf(
  mentions: readonly AgentTeamMemberId[],
  handles: ReadonlyMap<AgentTeamMemberId, string>,
  humanName: string,
): MentionHandle[] {
  return mentions
    .map((memberId): MentionHandle | undefined => memberId === HUMAN_MEMBER_ID
      ? humanMentionHandle(humanName)
      : handles.get(memberId))
    .filter((name): name is MentionHandle => name !== undefined)
}

/**
* Mention names still worth a trailing chip: not the reader (chipped in place or unnamed),
* and not an author the quote line already names. An unresolved quote names nobody.
*/
export function unshownMentionNames(
  names: readonly string[],
  readerName: string | undefined,
  quoteAuthor: string | undefined,
): readonly string[] {
  return names.filter(name => name !== readerName && name !== quoteAuthor)
}
