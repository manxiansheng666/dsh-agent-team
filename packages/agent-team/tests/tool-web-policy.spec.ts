import { describe, expect, it } from 'vitest'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mountTeamMemberHost, provideQuietTokenMeter, TEAM_SKILLS_PRESET_ROW } from './helpers/team-host-fixture.ts'

class EmptyAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 } })
  }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> { yield* [] }
}

describe('Team member web tools', () => {
  it('keeps tool-web tools available to a Member', async () => {
    const { ctx, workspaceId } = await mountTeamMemberHost({
      prepare: context => {
        provideQuietTokenMeter(context)
        context.provide('web', {
          searchReady: async () => true,
          fetchReady: async () => true,
        } as never)
      },
      presetPlugins: [
        { id: 'member-context', name: '@contexera/dsh-agent-team/member-context' },
        { id: 'team-tools', name: pathToFileURL(join(import.meta.dirname, 'helpers', 'team-tools-fixture.mjs')).href },
        TEAM_SKILLS_PRESET_ROW,
        { id: 'tool-web', name: '@deepseek-ai/dsh-tool-web', config: { fetch: true, searchTimeoutMs: 60000 } },
      ],
    })
    ctx.llm.registerAdapter(['mock'], new EmptyAdapter())
    const added = await ctx.agentTeam.addMember({
      requestId: 'test:tool-web:add' as never, workspaceId, handle: 'web-member', description: 'Web policy member',
      presetId: 'team-member', projectRefs: [], model: { provider: 'mock', model: 'mock' },
    })
    expect(added.status.availability).toBe('active')
    const agent = ctx.agents.get(added.status.member.sessionId)
    expect(agent).toBeDefined()
    const names = ctx.tools.getAll(agent as never).map(tool => tool.name)
    expect(names).toEqual(expect.arrayContaining(['web_search', 'web_fetch']))
  })
})
