import type { AgentTeamClientMemberStatus, AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import { resolveBodyMentions, scanBodyHandles, scanBodyReferenceHandles } from '@contexera/dsh-agent-team/mentions'

interface MentionSegment {
  readonly text: string
  readonly mention: boolean
  /** A `#Handle` reference: display-only, never a delivery. */
  readonly reference?: boolean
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
 * Whether one Message's body itself spells a handle of the reader: the same
 * shared scan the mention chips render by, so the card's "mentioned you" says
 * what the words say. This is deliberately not the delivery set — a Thread
 * delivers to its Human without ever naming them, and a delivery is not a
 * mention, so a delivery-based answer would light the card on Messages that
 * never addressed the reader.
 *
 * The question is about the reader and nobody else, so the scan runs over the
 * reader's own handles rather than over the Message's mentioned Members: naming
 * someone else is the one thing that must never raise this. An unknown reader
 * is named by nothing.
 */
export function bodyMentionsHuman(body: string, humanName: string | undefined): boolean {
  if (humanName === undefined) return false
  return scanBodyHandles(body, mentionHandlesOf(humanMentionHandle(humanName)).handles).length > 0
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

type MarkedNameKind = 'mention' | 'reference'

interface MarkedNameEntry {
  readonly name: string
  readonly handles: readonly string[]
}

interface MarkedNameMatch {
  readonly start: number
  readonly end: number
  readonly text: string
  readonly mention: boolean
  readonly reference?: boolean
  readonly name: string
}

function scanNameMatches(text: string, entries: readonly MarkedNameEntry[], marker: '@' | '#', kind: MarkedNameKind): { matches: MarkedNameMatch[]; matched: Set<string> } {
  const scan = marker === '@' ? scanBodyHandles : scanBodyReferenceHandles
  const matched = new Set<string>()
  const matches: MarkedNameMatch[] = []
  for (const match of scan(text, entries.flatMap(entry => entry.handles))) {
    const handle = match.handle.toLowerCase()
    const owner = entries.find(entry => entry.handles.some(candidate => candidate.toLowerCase() === handle))
    const printed = owner === undefined || owner.name.toLowerCase() === handle ? match.handle : owner.name
    if (owner !== undefined) matched.add(owner.name.toLowerCase())
    matches.push(kind === 'mention'
      ? { start: match.start, end: match.end, text: `@${printed}`, mention: true, name: printed }
      : { start: match.start, end: match.end, text: `#${printed}`, mention: false, reference: true, name: printed })
  }
  return { matches, matched }
}

function buildNameSegments(text: string, matches: readonly MarkedNameMatch[]): MentionSegment[] {
  const segments: MentionSegment[] = []
  let cursor = 0
  for (const match of matches) {
    if (match.start > cursor) segments.push({ text: text.slice(cursor, match.start), mention: false })
    segments.push(match.reference === true
      ? { text: match.text, mention: false, reference: true, name: match.name }
      : { text: match.text, mention: true, name: match.name })
    cursor = match.end
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), mention: false })
  return segments
}

function unmatchedFor(entries: readonly MarkedNameEntry[], matched: ReadonlySet<string>): readonly string[] {
  return entries.map(entry => entry.name).filter(name => !matched.has(name.toLowerCase()))
}

/**
 * Locate one Message's delivered mention names inside its literal body. Matching
 * is the shared Host delivery scan — an authored `@`, case-insensitive on Unicode
 * word boundaries, longest handle first, code quoted rather than called — so a chip
 * never lands where delivery would not reach. A chip names the person by their
 * current name, the way member refs do: a body that wrote an older handle of a
 * renamed Human chips as the name they answer to today. A person whose entry
 * matched through any of their handles counts as matched, so the fallback row
 * never repeats someone already chipped inline; names absent from the body come
 * back unmatched so the consumer can append them as a fallback chip row.
 */
export function splitMentionNames(text: string, mentions: readonly MentionHandle[]): { segments: MentionSegment[]; unmatched: readonly string[] } {
  if (mentions.length === 0) return { segments: [{ text, mention: false }], unmatched: [] }
  const entries = mentions.map(mentionHandlesOf)
  const scan = scanNameMatches(text, entries, '@', 'mention')
  return { segments: buildNameSegments(text, scan.matches), unmatched: unmatchedFor(entries, scan.matched) }
}

/** Locate `#Handle` references for display; they are not mentions and carry no fallback row. */
export function splitReferenceNames(text: string, references: readonly MentionHandle[]): { segments: MentionSegment[]; unmatched: readonly string[] } {
  if (references.length === 0) return { segments: [{ text, mention: false }], unmatched: [] }
  const entries = references.map(mentionHandlesOf)
  const scan = scanNameMatches(text, entries, '#', 'reference')
  return { segments: buildNameSegments(text, scan.matches), unmatched: [] }
}

/** Locate both authored `@` mentions and `#` references in one body, preserving body order. */
export function splitMentionAndReferenceNames(text: string, mentions: readonly MentionHandle[], references: readonly MentionHandle[]): { segments: MentionSegment[]; unmatched: readonly string[] } {
  if (mentions.length === 0 && references.length === 0) return { segments: [{ text, mention: false }], unmatched: [] }
  const mentionEntries = mentions.map(mentionHandlesOf)
  const referenceEntries = references.map(mentionHandlesOf)
  const mentionScan = scanNameMatches(text, mentionEntries, '@', 'mention')
  const referenceScan = scanNameMatches(text, referenceEntries, '#', 'reference')
  const matches = [...mentionScan.matches, ...referenceScan.matches].sort((left, right) => left.start - right.start)
  return {
    segments: buildNameSegments(text, matches),
    unmatched: unmatchedFor(mentionEntries, mentionScan.matched),
  }
}

/** Uses the shared delivery scan so the composer agrees with the Host on what a draft mentions. */
export function containsMention(body: string, handle: string): boolean {
  return scanBodyHandles(body, [handle]).length > 0
}

/**
* Member ids a draft notifies by text alone, previewing the Host's body mention resolution.
* A written handle counts whenever its Member can still take a Message (offline included).
* Preview-only: the body is the sole delivery authority, so this is exactly what the Host derives.
*/
export function mentionedMemberIds(body: string, members: readonly AgentTeamClientMemberStatus[]): readonly AgentTeamMemberId[] {
  const candidates = members
    .filter(status => status.member.state !== 'inactive' && status.member.state !== 'archived')
    .map(status => ({ memberId: status.member.memberId, handle: status.member.handle }))
  // The draft's author is the Human reader, and a Message never mentions its
  // own author: resolving with that sender drops a self-call exactly where
  // delivery would.
  return resolveBodyMentions(body, candidates, HUMAN_MEMBER_ID).memberIds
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

/** Every known Agent handle plus the Human, for rendering display-only `#References`. */
export function referenceNamesOf(members: readonly AgentTeamClientMemberStatus[], humanName: string): readonly MentionHandle[] {
  const byKey = new Map<string, MentionHandle>()
  for (const status of members) {
    const handle = status.member.handle.replace(/^@/, '')
    if (handle.trim() === '') continue
    const key = handle.toLowerCase()
    if (!byKey.has(key)) byKey.set(key, handle)
  }
  if (humanName.trim() !== '') {
    const human = humanMentionHandle(humanName)
    const key = mentionNameOf(human).toLowerCase()
    if (!byKey.has(key)) byKey.set(key, human)
  }
  return [...byKey.values()]
}

/** Keep the reference-name array identity stable across roster refreshes with the same handles. */
const referenceNamesCache = new Map<string, readonly MentionHandle[]>()

export function stableReferenceNames(members: readonly AgentTeamClientMemberStatus[], humanName: string): readonly MentionHandle[] {
  const key = `${humanName}\u0000${members.map(status => status.member.handle).join('\u0000')}`
  const cached = referenceNamesCache.get(key)
  if (cached !== undefined) return cached
  const names = referenceNamesOf(members, humanName)
  referenceNamesCache.set(key, names)
  return names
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
