import { describe, expect, it, onTestFinished } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { realHarness, ScriptedAdapter, textResponse } from './helpers/member-harness.ts'

function registerTool(ctx: Context, name: string): void {
  const dispose = ctx.tools.register(defineContentToolFixture({
    name,
    description: `${name} fixture`,
    parameters: {},
    execute: async () => [{ type: 'text', text: `${name} result` }],
  }))
  onTestFinished(() => { dispose() })
}

function useManagerToolGrants(ctx: Context, initial: () => unknown): (read: () => unknown) => void {
  const config = ctx.agentTeam.config as unknown as { managerToolGrants: { get(): unknown } }
  const original = config.managerToolGrants
  onTestFinished(() => { config.managerToolGrants = original })
  const set = (read: () => unknown): void => {
    config.managerToolGrants = { get: read }
  }
  set(initial)
  return set
}

function toolNames(ctx: Context, agent: Agent): readonly string[] {
  return ctx.tools.getAll(agent as never).map(tool => tool.name).sort()
}

async function execute(ctx: Context, agent: Agent, name: string, callId: string) {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal,
    agent,
    name,
    callId: callId as never,
    arguments: {},
  })
}

async function openManager(ctx: Context): Promise<Agent> {
  const opened = await ctx.agentTeam.openManagerSession({})
  if (opened.status !== 'ready') throw new Error(`expected a ready manager Session, got ${JSON.stringify(opened)}`)
  const agent = ctx.agents.get(opened.sessionId)
  if (agent === undefined) throw new Error('expected the manager Agent to be live')
  return agent
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise(resolve => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject !== agent || status !== 'idle') return
      dispose()
      resolve()
    })
  })
}

async function runTurn(ctx: Context, agent: Agent, text: string): Promise<void> {
  const idle = waitForIdle(ctx, agent)
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await idle
}

describe('Team manager tool grants', () => {
  it('admits an exact granted host tool and keeps unlisted host tools denied', async () => {
    const { ctx } = await realHarness()
    registerTool(ctx, 'acp_cache')
    registerTool(ctx, 'unlisted_host_tool')
    useManagerToolGrants(ctx, () => ['acp_cache'])
    const agent = await openManager(ctx)

    expect(toolNames(ctx, agent)).toContain('acp_cache')
    expect(toolNames(ctx, agent)).toContain('manager_fixture')
    expect(toolNames(ctx, agent)).not.toContain('unlisted_host_tool')
    expect(await execute(ctx, agent, 'acp_cache', 'grant-acp-cache')).toMatchObject({ isError: false })
    const unlisted = await execute(ctx, agent, 'unlisted_host_tool', 'grant-unlisted')
    expect(unlisted.isError).toBe(true)
    if (unlisted.isError) expect(unlisted.error.message).toContain('not declared')

    // Own-scope registrations stay visible to the restriction, so the exact
    // definition guard is what refuses a late replacement of a granted name.
    const replacement = defineContentToolFixture({
      name: 'acp_cache',
      description: 'replacement fixture',
      parameters: {},
      execute: async () => [{ type: 'text' as const, text: 'replacement' }],
    })
    const disposeReplacement = agent.ctx.tools.register(replacement)
    onTestFinished(() => { disposeReplacement() })
    const replaced = await execute(ctx, agent, 'acp_cache', 'grant-replaced')
    expect(replaced.isError).toBe(true)
    if (replaced.isError) expect(replaced.error.message).toContain('replaced')
  })

  it('admits trailing-star wildcard matches while leaving other namespaces denied', async () => {
    const { ctx } = await realHarness()
    registerTool(ctx, 'mcp__openviking__search')
    registerTool(ctx, 'mcp__openviking__read')
    registerTool(ctx, 'mcp__other__search')
    useManagerToolGrants(ctx, () => ['mcp__openviking__*'])
    const agent = await openManager(ctx)

    const names = toolNames(ctx, agent)
    expect(names).toContain('mcp__openviking__search')
    expect(names).toContain('mcp__openviking__read')
    expect(names).not.toContain('mcp__other__search')
    expect(await execute(ctx, agent, 'mcp__openviking__search', 'grant-mcp-search')).toMatchObject({ isError: false })
    expect(await execute(ctx, agent, 'mcp__openviking__read', 'grant-mcp-read')).toMatchObject({ isError: false })
    const other = await execute(ctx, agent, 'mcp__other__search', 'grant-mcp-other')
    expect(other.isError).toBe(true)
    if (other.isError) expect(other.error.message).toContain('not declared')
  })

  it('never reopens Member, manager, task-board, or shared control tools through a wildcard', async () => {
    const { ctx } = await realHarness()
    registerTool(ctx, 'team_fixture')
    registerTool(ctx, 'team_inbox')
    registerTool(ctx, 'team_task_list')
    registerTool(ctx, 'working_directory')
    useManagerToolGrants(ctx, () => ['*', 'team_*', 'working_directory'])
    const agent = await openManager(ctx)

    const names = toolNames(ctx, agent)
    expect(names).toContain('team_fixture')
    expect(names).toContain('manager_fixture')
    expect(names).toContain('team_overview')
    expect(names).not.toContain('team_inbox')
    expect(names).not.toContain('team_task_list')
    expect(names).not.toContain('working_directory')
    expect(await execute(ctx, agent, 'team_fixture', 'grant-team-fixture')).toMatchObject({ isError: false })
    for (const [name, callId] of [
      ['team_inbox', 'grant-team-inbox'],
      ['team_task_list', 'grant-team-task'],
      ['working_directory', 'grant-working-directory'],
    ] as const) {
      const result = await execute(ctx, agent, name, callId)
      expect(result.isError, name).toBe(true)
      if (result.isError) expect(result.error.message, name).toContain('not declared')
    }
  })

  it('refreshes grants at the next step when a matching tool registers after activation', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx } = await realHarness(adapter)
    useManagerToolGrants(ctx, () => ['mcp__openviking__*'])
    const agent = await openManager(ctx)
    expect(toolNames(ctx, agent)).not.toContain('mcp__openviking__search')

    registerTool(ctx, 'mcp__openviking__search')
    registerTool(ctx, 'mcp__other__search')
    expect(toolNames(ctx, agent)).not.toContain('mcp__openviking__search')

    adapter.enqueue(textResponse('Ready.'))
    await runTurn(ctx, agent, 'Check your tools.')
    expect(adapter.requests[0]?.tools?.map(tool => tool.name) ?? []).not.toContain('mcp__openviking__search')
    expect(toolNames(ctx, agent)).toContain('mcp__openviking__search')
    expect(toolNames(ctx, agent)).not.toContain('mcp__other__search')
    expect(await execute(ctx, agent, 'mcp__openviking__search', 'dynamic-granted')).toMatchObject({ isError: false })
    const other = await execute(ctx, agent, 'mcp__other__search', 'dynamic-other')
    expect(other.isError).toBe(true)

    adapter.enqueue(textResponse('Ready again.'))
    await runTurn(ctx, agent, 'Check your tools again.')
    expect(adapter.requests[1]?.tools?.map(tool => tool.name) ?? []).toContain('mcp__openviking__search')
  })

  it('keeps the manager baseline through absent, invalid, and unreadable grants and recovers later', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx } = await realHarness(adapter)
    registerTool(ctx, 'acp_cache')
    const setGrants = useManagerToolGrants(ctx, () => undefined)
    const agent = await openManager(ctx)

    expect(toolNames(ctx, agent)).toContain('manager_fixture')
    expect(toolNames(ctx, agent)).not.toContain('acp_cache')
    expect(await execute(ctx, agent, 'manager_fixture', 'grants-absent-baseline')).toMatchObject({ isError: false })

    setGrants(() => ['acp_cache', ''])
    adapter.enqueue(textResponse('Invalid grants ignored.'))
    await runTurn(ctx, agent, 'Still there?')
    expect(toolNames(ctx, agent)).toContain('manager_fixture')
    expect(toolNames(ctx, agent)).not.toContain('acp_cache')
    expect(await execute(ctx, agent, 'manager_fixture', 'grants-invalid-baseline')).toMatchObject({ isError: false })

    setGrants(() => { throw new Error('settings unavailable') })
    adapter.enqueue(textResponse('Unreadable grants ignored.'))
    await runTurn(ctx, agent, 'Still there?')
    expect(toolNames(ctx, agent)).toContain('manager_fixture')
    expect(toolNames(ctx, agent)).not.toContain('acp_cache')
    expect(await execute(ctx, agent, 'manager_fixture', 'grants-unreadable-baseline')).toMatchObject({ isError: false })

    setGrants(() => ['acp_cache'])
    adapter.enqueue(textResponse('Grants recovered.'))
    await runTurn(ctx, agent, 'Now?')
    expect(toolNames(ctx, agent)).toContain('acp_cache')
    expect(await execute(ctx, agent, 'acp_cache', 'grants-recovered')).toMatchObject({ isError: false })
  })
})
