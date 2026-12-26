import type { Context } from '@deepseek-ai/cordis'
import { createScope, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

const views = new WeakMap<Context, NativeToolRegistry>()

/** The Host's PTC entry hides the individual registrations even before a Member exists. */
export function teamRegistrations(ctx: Context): NativeToolRegistry {
  let view = views.get(ctx)
  if (view === undefined) {
    view = new NativeToolRegistry()
    const tools = createScope(ctx, {}).ctx.get('tools')
    if (tools === undefined) throw new Error('Team tool registry is unavailable')
    tools.setRoot(view)
    views.set(ctx, view)
  }
  return view
}

export function presetDefinitions(ctx: Context, scope: ScopeKey): ReadonlyMap<string, ToolDefinition> {
  const view = teamRegistrations(ctx)
  return new Map(view.getAll(scope)
    .filter(tool => tool !== view.get(tool.name))
    .map(tool => [tool.name, tool]))
}

/**
 * Names an inherited preset scope contributes itself, beyond the static
 * definitions visible at that scope. Dynamic registries such as tool-web's
 * AgentToolRegistry keep their definitions per Agent, so they are absent from
 * `getAll(presetScope)` even though `names(presetScope)` knows they are offered
 * to Agents. The tool registry's public type omits this probe method; the host
 * has no other public query for names an inclusion may add to Agents later.
 */
export function presetDynamicToolNames(ctx: Context, scope: ScopeKey, staticNames: Iterable<string> = []): ReadonlySet<string> {
  const probe = ctx.tools as unknown as { names?: (scope: ScopeKey) => { known: ReadonlySet<string>; restrictable: ReadonlySet<string> } }
  if (typeof probe.names !== 'function') return new Set()
  const { known, restrictable } = probe.names(scope)
  const fixed = new Set(staticNames)
  return new Set([...known].filter(name => !restrictable.has(name) && !fixed.has(name)))
}
