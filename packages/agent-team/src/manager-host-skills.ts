/**
 * Host skill bridge for the Team manager. The manager preset isolates its own
 * `skills` registry, so Host plugin providers never enter the manager catalog.
 * This module registers one bridge provider on that isolated registry: it
 * lists the configured Host providers' skills and loads their definitions from
 * the Host registry, without giving the manager a second registry or exposing
 * unconfigured Host skills.
 * @module @contexera/dsh-agent-team/manager-host-skills
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import {
  BUNDLED_SKILL_RANK,
  type SkillCandidate,
  type SkillDefinition,
  type SkillLookupOptions,
  type SkillProvider,
  type SkillProviderControl,
  type SkillProviderObservation,
  type SkillRegistry,
  type SkillSummary,
  type SkillViewOptions,
} from '@deepseek-ai/dsh-skill'

/** Provider name the manager registry records for every bridged Host candidate. */
export const MANAGER_HOST_SKILLS_PROVIDER = 'manager-host-skills'

/**
 * Rank assigned to bridged Host candidates. Ranks sort ascending, so this sits
 * below the manager's bundled (`BUNDLED_SKILL_RANK`) and private (custom, 300)
 * skills: a same-name manager skill keeps its body and the Host copy is dropped.
 */
export const MANAGER_HOST_SKILL_RANK = BUNDLED_SKILL_RANK + 100

/** Mount options supplied by the manager runtime. */
export interface ManagerHostSkillsOptions {
  /** Host context that owns the Host-global skill registry and its `skills/change` event. */
  readonly hostCtx: Context
  /**
   * Exact Host skill provider names the bridge may expose; the module never names one itself.
   * Empty or omitted mounts no bridge, keeping Host skills isolated by default.
   */
  readonly providers?: readonly string[]
}

/** One manager generation's handle to the shared bridge. */
export interface ManagerHostSkillsMount {
  /** Provider name registered in the manager's isolated registry. */
  readonly provider: string
  /** Release this generation's reference; the last release unregisters the bridge. */
  readonly dispose: () => void
}

/** Registry marker shared by every module graph that may mount the same preset registry. */
const bridgeEntryKey = Symbol.for('@contexera/dsh-agent-team/manager-host-skills')

interface ManagerHostSkillLocator {
  readonly name: string
  readonly provider: string
}

interface ManagerHostSkillsEntry {
  readonly registry: SkillRegistry
  readonly hostCtx: Context
  readonly bridge: ManagerHostSkillsBridge
  readonly disposeProvider: () => void
  readonly disposeListener: () => void
  refs: number
}

type BridgedSkillRegistry = SkillRegistry & { [bridgeEntryKey]?: ManagerHostSkillsEntry }

/**
 * Mount the Host skill bridge into the manager's isolated preset registry.
 * Calling this for another generation of the same shared preset registry
 * joins the existing registration by reference count, so a successor never
 * collides with a still-live predecessor and disposing one generation never
 * removes the bridge under the other.
 * @param agentCtx - the manager Agent's context, which resolves the isolated preset registry.
 * @param agentPresets - the Team preset registry that mounted the manager composition.
 * @param options - Host registry access and the exact Host provider names to expose.
 * @returns the shared mount handle, or `undefined` when the preset has no
 *   isolated skills registry or no provider is configured.
 */
export function mountManagerHostSkills(
  agentCtx: Context,
  agentPresets: Context['agentPresets'],
  options: ManagerHostSkillsOptions,
): ManagerHostSkillsMount | undefined {
  const registry = agentPresets.serviceFor({ ctx: agentCtx }, 'skills')
  if (registry === undefined) return undefined
  const providers = normalizeProviders(options.providers)
  if (providers.length === 0) return undefined
  const keyed = registry as BridgedSkillRegistry
  const existing = keyed[bridgeEntryKey]
  if (existing !== undefined) {
    if (existing.hostCtx !== options.hostCtx) {
      throw new Error('manager host skill bridge is already mounted against a different Host context')
    }
    existing.bridge.configure(providers)
    existing.refs += 1
    return bridgeHandle(existing)
  }
  let bridge!: ManagerHostSkillsBridge
  const disposeProvider = registry.registerProvider(control => {
    bridge = new ManagerHostSkillsBridge(options.hostCtx, control, providers)
    return bridge
  })
  let disposeListener: (() => void) | undefined
  try {
    disposeListener = options.hostCtx.on('skills/change', () => { bridge.invalidate() })
  } catch (error) {
    disposeProvider()
    throw error
  }
  const entry: ManagerHostSkillsEntry = {
    registry,
    hostCtx: options.hostCtx,
    bridge,
    disposeProvider,
    disposeListener,
    refs: 1,
  }
  Object.defineProperty(registry, bridgeEntryKey, { configurable: true, value: entry })
  return bridgeHandle(entry)
}

/**
 * One provider on the manager's isolated registry, forwarding only the
 * configured Host providers. It preserves each Host summary's catalog metadata
 * and returns the Host definition from `get`; `provider` on the candidate is
 * the bridge name because the registry rejects a candidate whose provider
 * differs from the registered provider name, while the Host provider is kept in
 * the locator and in the loaded definition.
 */
class ManagerHostSkillsBridge implements SkillProvider {
  readonly name = MANAGER_HOST_SKILLS_PROVIDER
  private allowed: ReadonlySet<string>
  private invalidating = false

  constructor(
    private readonly hostCtx: Context,
    private readonly control: SkillProviderControl,
    providers: readonly string[],
  ) {
    this.allowed = new Set(providers)
  }

  /** Adopt a newer generation's configured provider set, invalidating only when it changed. */
  configure(providers: readonly string[]): void {
    if (sameProviders(providers, this.allowed)) return
    this.allowed = new Set(providers)
    this.invalidate()
  }

  /**
   * Clear the manager catalog after a Host change. `skills/change` is a shared,
   * unfiltered event that also hears the manager registry's own invalidation;
   * the guard stops that echo from recursing.
   */
  invalidate(): void {
    if (this.invalidating || this.control.signal.aborted) return
    this.invalidating = true
    try {
      this.control.invalidate()
    } finally {
      this.invalidating = false
    }
  }

  async list(options: SkillLookupOptions): Promise<readonly SkillCandidate[] | SkillProviderObservation> {
    if (this.control.signal.aborted || this.allowed.size === 0) return { candidates: [], complete: true }
    const snapshot = await this.hostCtx.skills.snapshot(options as SkillViewOptions)
    const candidates = snapshot.skills
      .filter(skill => this.allowed.has(skill.provider))
      .map(skill => this.candidateFor(skill))
    return { candidates, complete: snapshot.complete }
  }

  async get(candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    if (this.control.signal.aborted) return undefined
    const locator = managerHostSkillLocator(candidate, this.name)
    if (locator === undefined || !this.allowed.has(locator.provider)) return undefined
    const definition = await this.hostCtx.skills.get(locator.name, options as SkillViewOptions)
    if (definition === undefined || definition.name !== locator.name) return undefined
    // The winning Host skill can change between list and get; never load a
    // provider the manager was not granted.
    if (!this.allowed.has(definition.provider)) return undefined
    return definition
  }

  private candidateFor(skill: SkillSummary): SkillCandidate {
    return {
      name: skill.name,
      description: skill.description,
      ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
      invocation: skill.invocation,
      source: skill.source,
      // The registry rejects a candidate whose provider differs from the registered provider name.
      provider: this.name,
      ...(skill.path === undefined ? {} : { path: skill.path }),
      ...(skill.resourceBase === undefined ? {} : { resourceBase: skill.resourceBase }),
      rank: MANAGER_HOST_SKILL_RANK,
      locator: { name: skill.name, provider: skill.provider } satisfies ManagerHostSkillLocator,
    }
  }
}

function bridgeHandle(entry: ManagerHostSkillsEntry): ManagerHostSkillsMount {
  let disposed = false
  return {
    provider: MANAGER_HOST_SKILLS_PROVIDER,
    dispose: () => {
      if (disposed) return
      disposed = true
      releaseBridge(entry)
    },
  }
}

function releaseBridge(entry: ManagerHostSkillsEntry): void {
  if (entry.refs <= 0) return
  entry.refs -= 1
  if (entry.refs > 0) return
  const keyed = entry.registry as BridgedSkillRegistry
  if (keyed[bridgeEntryKey] === entry) Reflect.deleteProperty(entry.registry, bridgeEntryKey)
  try {
    entry.disposeListener()
  } finally {
    entry.disposeProvider()
  }
}

function managerHostSkillLocator(
  candidate: SkillCandidate,
  providerName: string,
): ManagerHostSkillLocator | undefined {
  if (candidate.provider !== providerName) return undefined
  const locator = candidate.locator as Partial<ManagerHostSkillLocator> | null | undefined
  if (locator === null || locator === undefined || typeof locator !== 'object') return undefined
  if (locator.name !== candidate.name || typeof locator.provider !== 'string') return undefined
  return { name: locator.name, provider: locator.provider }
}

function normalizeProviders(providers: readonly string[] | undefined): readonly string[] {
  if (providers === undefined) return []
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const provider of providers) {
    if (typeof provider !== 'string') continue
    const name = provider.trim()
    if (name.length === 0 || seen.has(name)) continue
    seen.add(name)
    normalized.push(name)
  }
  return normalized
}

function sameProviders(providers: readonly string[], allowed: ReadonlySet<string>): boolean {
  return providers.length === allowed.size && providers.every(provider => allowed.has(provider))
}
