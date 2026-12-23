/**
 * The manager's extra tool-name grants: exact registered names or trailing-`*`
 * prefixes from the Host row's `managerToolGrants`. Team-owned tools, the DSH
 * task board, and shared directory/program controls are never grant candidates,
 * so a prefix cannot reopen a Member tool or any other reserved surface.
 * @module @contexera/dsh-agent-team/manager-tool-grants
 */

import z from '@deepseek-ai/schemastery'

/** Team tools declared only by the manager preset; they are never Member grant candidates. */
export const MANAGER_TOOL_NAMES = Object.freeze([
  'team_overview',
  'team_models',
  'member_create',
  'project_create',
  'project_owner',
  'project_update',
  'member_update',
  'member_state',
  'member_workspace',
] as const)

/**
 * Mirrors `AGENT_TEAM_TOOL_NAMES` in `member-tool-policy.ts`. That module
 * imports `MANAGER_TOOL_NAMES` through `manager-tool-policy.ts`, so importing it
 * here would close an evaluation cycle; the spec below keeps the two lists in
 * step.
 */
const MEMBER_TEAM_TOOL_NAMES = Object.freeze([
  'team_inbox',
  'team_thread',
  'team_attention',
  'team_message',
  'team_dm',
  'team_task',
  'team_view',
  'team_subscription',
  'team_reminder',
  'team_worker',
  'team_switch_workspace',
] as const)

/** DSH's tree-local task board overlaps Team's ledger-owned Tasks and is not a manager grant surface. */
const DSH_TASK_BOARD_TOOL_NAMES = Object.freeze([
  'team_task_create',
  'team_task_get',
  'team_task_list',
  'team_task_update',
] as const)

/** Team-owned tools and shared directory/program controls are never extra grants. */
const RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...MEMBER_TEAM_TOOL_NAMES,
  ...MANAGER_TOOL_NAMES,
  ...DSH_TASK_BOARD_TOOL_NAMES,
  'working_directory',
  'run_code',
])

/** The row field holding the manager-only exact names and trailing-`*` prefixes. */
export const MANAGER_TOOL_GRANTS_FIELD = 'managerToolGrants'

/** One exact name, or a non-empty name prefix plus its trailing `*`. */
const MANAGER_TOOL_GRANT_PATTERN = /^(?:[^*]+|[^*]*\*)$/

/** Structural only: settings reconstructs and serializes this schema before the browser reads it. */
export const MANAGER_TOOL_GRANTS_VALUE_SCHEMA = /* @__PURE__ */ z.array(
  /* @__PURE__ */ z.string().min(1).pattern(MANAGER_TOOL_GRANT_PATTERN),
)

/** Whether one registered tool name may be admitted by a manager grant at all. */
export function isManagerToolGrantCandidate(name: string): boolean {
  return !RESERVED_TOOL_NAMES.has(name)
}

/**
 * Whether one grant entry is an exact name or a trailing-`*` prefix. A bare `*`
 * is a prefix with an empty prefix and matches every non-reserved name; a `*`
 * anywhere else is rejected instead of being treated as a literal character.
 */
export function isManagerToolGrantPattern(entry: string): boolean {
  if (typeof entry !== 'string' || entry.length === 0) return false
  const star = entry.indexOf('*')
  return star === -1 || star === entry.length - 1
}

/**
 * Validate and copy one stored or submitted grant list. Duplicates collapse in
 * first-occurrence order; case is never folded because DSH resolves tool names
 * exactly.
 * @param names - the candidate list.
 * @returns one owned list of grant entries.
 */
export function sanitizeManagerToolGrants(names: readonly string[]): readonly string[] {
  if (!Array.isArray(names)) throw new TypeError('managerToolGrants must be an array of non-empty strings')
  const seen = new Set<string>()
  for (const name of names) {
    if (typeof name !== 'string' || name.length === 0) {
      throw new TypeError('managerToolGrants entries must be non-empty strings')
    }
    if (!isManagerToolGrantPattern(name)) {
      throw new TypeError(`managerToolGrants entry "${name}" places "*" outside a trailing prefix wildcard`)
    }
    seen.add(name)
  }
  return Object.freeze([...seen])
}

/**
 * Read an untrusted settings value without inventing an empty list. `undefined`
 * means the value is absent or invalid, which a caller must treat as an
 * unusable grant configuration rather than permission to write one.
 * @param value - the settings layer value.
 * @returns the sanitized list, or `undefined` when the value is not a usable list.
 */
export function managerToolGrantsFrom(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  try {
    return sanitizeManagerToolGrants(value)
  } catch {
    return undefined
  }
}

/** Whether one registered tool name matches any exact grant or trailing-`*` prefix. */
export function matchesManagerToolGrant(name: string, grants: readonly string[]): boolean {
  for (const grant of grants) {
    if (grant.endsWith('*')) {
      if (name.startsWith(grant.slice(0, -1))) return true
    } else if (name === grant) {
      return true
    }
  }
  return false
}
