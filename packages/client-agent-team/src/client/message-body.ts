import { splitBrandedRefs } from './branded-refs.ts'
import { splitMentionNames, type MentionHandle } from './message-mentions.ts'

const MARKDOWN_BLOCK_CONSTRUCT = /(^|\n)[ \t]{0,3}(?:#{1,6}[ \t]|>[ \t]|[-*+][ \t]|\d+[.)][ \t])|^[ \t]*\|.+\|/m
const MARKDOWN_INLINE_CONSTRUCT = /[`*_[\]!]|~~~|```/

/**
* Whether an Agent body survives literal rendering unchanged. Only such bodies may use inline
* mention chips; richer Markdown cannot interleave them and keeps the trailing chip row.
*/
export function isPlainTextBody(text: string): boolean {
  return !(MARKDOWN_BLOCK_CONSTRUCT.test(text) || MARKDOWN_INLINE_CONSTRUCT.test(text))
}

function stripAttachmentLines(body: string): string {
  return body.replaceAll(/^\[attachment\] .*$(\n)?/gm, '').replace(/\n+$/, '')
}

/** Bodies past this length render clamped; derived from the body alone so every surface agrees. */
const MESSAGE_COLLAPSE_CHARS = 600

export function shouldClampMessage(displayBody: string): boolean {
  return displayBody.length > MESSAGE_COLLAPSE_CHARS
}

type MessageBodyRender = 'inline' | 'literal' | 'markdown'

export interface PlannedMessageBody {
  readonly displayBody: string
  /** Rich Agent Markdown: only such bodies get the post-render chipify pass. */
  readonly richAgentBody: boolean
  readonly render: MessageBodyRender
  readonly inline?: ReturnType<typeof splitMentionNames>
  /** Every branded ref in the body, in authored order and deduplicated, for resolution and inline rendering. */
  readonly refs: readonly string[]
}

/**
* Decide how one Message body renders. Rich Agent Markdown paints its refs after the
* Markdown pass when navigation is available; the metadata row reads the full ref list.
*/
export function planMessageBody(body: string, options: {
  readonly human: boolean
  readonly mentionNames?: readonly MentionHandle[]
  readonly canOpenRefs: boolean
}): PlannedMessageBody {
  const stripped = stripAttachmentLines(body)
  const displayBody = stripped === '' ? body : stripped
  const richAgentBody = !options.human && !isPlainTextBody(displayBody)
  const hasInlineNames = (options.mentionNames?.length ?? 0) > 0
  const inline = (options.human || isPlainTextBody(displayBody)) && hasInlineNames
    ? splitMentionNames(displayBody, options.mentionNames ?? [])
    : undefined
  const refs = [...new Set(splitBrandedRefs(displayBody).flatMap(segment => segment.ref === undefined ? [] : [segment.ref]))]
  const render: MessageBodyRender = inline !== undefined ? 'inline'
    : options.human || (options.canOpenRefs && !richAgentBody && refs.length > 0) ? 'literal'
    : 'markdown'
  return {
    displayBody,
    richAgentBody,
    render,
    ...(inline === undefined ? {} : { inline }),
    refs,
  }
}
