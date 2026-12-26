/**
 * Manager-only tool policy. Unlike Member policy, this path has no Member id,
 * ledger lookup, profile grants, Worker switch, Member context, or rollover
 * authority. It captures the isolated preset's definitions and admits those
 * exact definitions plus registered inherited tools matched by the Host row's
 * manager-only grants, while the execution belongs to the exact current
 * manager Agent.
 * @module @contexera/dsh-agent-team/manager-tool-policy
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { presetDefinitions, presetDynamicToolNames } from './preset-tools.ts'
import {
  isManagerToolGrantCandidate,
  matchesManagerToolGrant,
  sanitizeManagerToolGrants,
} from './manager-tool-grants.ts'
import { failureMessage } from './recovery.ts'

export { MANAGER_TOOL_NAMES } from './manager-tool-grants.ts'

/** The isolated preset mounted for the Host-managed manager Session. */
export const MANAGER_SESSION_PRESET_ID = 'team-manager'

/**
 * The one preset a Member may compose. The Host's Member-creation guard and the
 * manager's model list both read this, so "which presets can a Member use" has
 * exactly one answer. The manager's own preset is deliberately absent from it:
 * it is Host-owned, never member-selectable.
 */
export const MEMBER_SESSION_PRESET_ID = 'team-member'

/** The default manager Session title. It is cosmetic and only set when no title exists. */
export const MANAGER_SESSION_TITLE = '团队管理'

/** What the guard resolves at execution time from the owning runtime. */
export interface ManagerToolPolicyDeps {
  readonly ctx: Context
  readonly isCurrentAgent: (agent: Agent) => boolean
  readonly pointerSessionId: () => SessionId | undefined
  readonly isArchived: (sessionId: SessionId) => boolean
  /** Manager-only extra grants, read at install and each step; absent means none. */
  readonly managerToolGrants?: (() => readonly string[]) | undefined
}

/** The installed restriction and its exact-definition guard. */
export interface ManagerToolPolicy {
  /** Lift the restriction, guard, and per-step grant refresh. */
  dispose(): void
}

/** A grant read that either produced a usable list or failed before deciding anything. */
type ManagerGrantRead =
  | { readonly ok: true; readonly grants: readonly string[] }
  | { readonly ok: false }

/**
 * Install the manager restriction and guard on one Agent scope. Names the
 * preset contributes at its ancestor scope become the inherited baseline.
 * Registered inherited tools matched by the manager grants are admitted at
 * their exact definition identities; everything else is denied, including
 * tools registered later only in the Agent's own scope.
 */
export function installManagerToolPolicy(
  agentCtx: Context,
  agent: Agent,
  deps: ManagerToolPolicyDeps,
): ManagerToolPolicy {
  const scope = scopeOf(agentCtx)
  if (scope === undefined) throw new Error('Manager tool policy requires a scoped Agent context')
  const presetScope = scopeParentOf(scope)
  if (presetScope === undefined) throw new Error('Manager tool policy requires a mounted preset scope')
  const baseline = new Map(presetDefinitions(deps.ctx, presetScope))
  const dynamicNames = new Set(presetDynamicToolNames(deps.ctx, presetScope, baseline.keys()))
  for (const name of dynamicNames) {
    const definition = deps.ctx.tools.get(name, scope)
    if (definition === undefined) continue
    baseline.set(name, definition)
    dynamicNames.delete(name)
  }
  const baselineNames = [...baseline.keys(), ...dynamicNames]

  const authorize = (subject: Agent): boolean => {
    if (subject !== agent || !deps.isCurrentAgent(agent)) return false
    try {
      if (deps.pointerSessionId() !== agent.id || deps.isArchived(agent.id)) return false
    } catch {
      return false
    }
    try {
      return deps.ctx.agentPresets.composedPreset(agent.ctx) === MANAGER_SESSION_PRESET_ID
    } catch {
      return false
    }
  }

  let granted: ReadonlyMap<string, ToolDefinition> = new Map()
  let disposeRestriction: (() => void) | undefined
  let disposed = false

  const readGrants = (): ManagerGrantRead => {
    if (deps.managerToolGrants === undefined) return { ok: true, grants: [] }
    let raw: unknown
    try {
      raw = deps.managerToolGrants()
    } catch (error) {
      deps.ctx.logger.warn(`agent-team: manager tool grants could not be read; the previous manager surface stays in place: ${failureMessage(error)}`)
      return { ok: false }
    }
    if (raw === undefined) return { ok: true, grants: [] }
    try {
      return { ok: true, grants: sanitizeManagerToolGrants(raw as readonly string[]) }
    } catch (error) {
      deps.ctx.logger.warn(`agent-team: invalid manager tool grants were ignored: ${failureMessage(error)}`)
      return { ok: true, grants: [] }
    }
  }

  /**
   * Resolve the granted definitions from the same inherited surface
   * `tools.restrict()` masks. Querying the preset scope keeps the Agent's
   * own-scope registrations out, and the baseline preset definitions stay
   * captured at their original identities instead of being refreshed here.
   */
  const grantedFor = (grants: readonly string[]): ReadonlyMap<string, ToolDefinition> => {
    const matched = new Map<string, ToolDefinition>()
    if (grants.length === 0) return matched
    for (const tool of deps.ctx.tools.getAll(presetScope)) {
      if (baseline.has(tool.name) || !isManagerToolGrantCandidate(tool.name)) continue
      if (matchesManagerToolGrant(tool.name, grants)) matched.set(tool.name, tool)
    }
    return matched
  }

  const sameDefinitions = (
    left: ReadonlyMap<string, ToolDefinition>,
    right: ReadonlyMap<string, ToolDefinition>,
  ): boolean => {
    if (left.size !== right.size) return false
    for (const [name, definition] of left) {
      if (right.get(name) !== definition) return false
    }
    return true
  }

  const replaceRestriction = (allow: readonly string[]): void => {
    const next = agentCtx.tools.restrict({ allow })
    const previous = disposeRestriction
    disposeRestriction = next
    previous?.()
  }

  // Activation always leaves the manager baseline usable. A failed grant read
  // or an un-restrictable grant set tightens to the preset surface instead of
  // failing the Session; only the baseline install itself may reject activation.
  const initialRead = readGrants()
  let initialGranted: ReadonlyMap<string, ToolDefinition> = new Map()
  if (initialRead.ok && initialRead.grants.length > 0) {
    try {
      initialGranted = grantedFor(initialRead.grants)
    } catch (error) {
      deps.ctx.logger.warn(`agent-team: manager tool grants could not be resolved and were ignored: ${failureMessage(error)}`)
    }
  }
  try {
    disposeRestriction = agentCtx.tools.restrict({ allow: [...baselineNames, ...initialGranted.keys()] })
  } catch (error) {
    if (initialGranted.size === 0) throw error
    deps.ctx.logger.warn(`agent-team: manager tool grants could not be installed and were tightened to the manager baseline: ${failureMessage(error)}`)
    initialGranted = new Map()
    disposeRestriction = agentCtx.tools.restrict({ allow: baselineNames })
  }
  granted = initialGranted

  const disposeGuard = agentCtx.tools.guard(execution => {
    if (execution.agent !== agent) return undefined
    if (!authorize(agent)) return 'Team manager Session is not authorized'
    const name = execution.name
    const captured = baseline.get(name)
    if (captured !== undefined) {
      if (deps.ctx.tools.get(name, scope) !== captured) return `Team manager tool replaced: ${name}`
      return undefined
    }
    // A preset-owned dynamic tool (for example tool-web's per-Agent tools) has
    // no static definition at the preset scope; its inclusion gates visibility.
    if (dynamicNames.has(name)) return undefined
    const grantedDefinition = granted.get(name)
    if (grantedDefinition !== undefined) {
      if (deps.ctx.tools.get(name, scope) !== grantedDefinition) return `Team manager tool replaced: ${name}`
      return undefined
    }
    return `Tool "${name}" is not declared for the Team manager`
  })

  const refresh = (): void => {
    if (disposed) return
    const read = readGrants()
    if (!read.ok) return
    let nextGranted: ReadonlyMap<string, ToolDefinition>
    try {
      nextGranted = grantedFor(read.grants)
    } catch (error) {
      deps.ctx.logger.warn(`agent-team: manager tool grant refresh failed; the previous manager surface stays in place: ${failureMessage(error)}`)
      return
    }
    if (sameDefinitions(granted, nextGranted)) return
    try {
      replaceRestriction([...baselineNames, ...nextGranted.keys()])
      granted = nextGranted
    } catch (error) {
      deps.ctx.logger.warn(`agent-team: manager tool grant refresh could not be applied; the previous manager surface stays in place: ${failureMessage(error)}`)
    }
  }

  // The Harness resolves this step's tools before `agent/pre-step`; a late
  // registration (such as an asynchronously synced MCP server) reaches the next
  // step's resolution while this step keeps its declared assembly.
  const disposePreStep = agentCtx.on('agent/pre-step', async ({ agent: subject }, next) => {
    if (subject === agent) refresh()
    return next()
  })

  return {
    dispose: () => {
      if (disposed) return
      disposed = true
      disposePreStep()
      disposeGuard()
      disposeRestriction?.()
      disposeRestriction = undefined
    },
  }
}
