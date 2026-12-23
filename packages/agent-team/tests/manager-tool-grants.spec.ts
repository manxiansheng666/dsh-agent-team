import z from '@deepseek-ai/schemastery'
import { describe, expect, it } from 'vitest'
import { AGENT_TEAM_TOOL_NAMES } from '../src/member-tool-policy.ts'
import {
  MANAGER_TOOL_GRANTS_FIELD, MANAGER_TOOL_NAMES, isManagerToolGrantCandidate,
  isManagerToolGrantPattern, managerToolGrantsFrom, matchesManagerToolGrant,
  sanitizeManagerToolGrants,
} from '../src/manager-tool-grants.ts'
import {
  HOST_ROW_FIELDS, MANAGER_TOOL_GRANTS_SETTINGS_SCHEMA, TEAM_HOST_ROW_SETTINGS_SCHEMA,
  planHostRowWrite, type Config,
} from '../src/host-row-settings.ts'

const DSH_TASK_BOARD_TOOL_NAMES = [
  'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
] as const

function row(input: unknown): Config {
  return TEAM_HOST_ROW_SETTINGS_SCHEMA(input as never) as unknown as Config
}

function serializedRow(input: unknown): Config {
  // The Host reconstructs a schema while deriving its editable form, then
  // serializes that copy for the Client; one JSON round trip misses this path.
  const hostSchema: z = TEAM_HOST_ROW_SETTINGS_SCHEMA
  const editable = new z(hostSchema.toJSON())
  const serialized = JSON.parse(JSON.stringify(editable.toJSON()))
  return new z(serialized)(input as never) as unknown as Config
}

describe('manager extra tool-name grants', () => {
  it('never admits Member, manager, task-board, or shared control tools', () => {
    const reserved = [
      ...AGENT_TEAM_TOOL_NAMES,
      ...MANAGER_TOOL_NAMES,
      ...DSH_TASK_BOARD_TOOL_NAMES,
      'working_directory',
      'run_code',
    ]
    for (const name of reserved) expect(isManagerToolGrantCandidate(name), name).toBe(false)
    for (const name of [
      'acp_cache', 'acp_read_original_image', 'acp_status', 'compress', 'decompress', 'search_context',
      'mcp__openviking__search', 'foreign_global', 'team_fixture', 'bash', 'read',
    ]) {
      expect(isManagerToolGrantCandidate(name), name).toBe(true)
    }
  })

  it('keeps exact case, trailing-star prefixes, and collapses duplicates into an immutable list', () => {
    const names = sanitizeManagerToolGrants([
      'acp_cache', 'mcp__openviking__*', 'acp_cache', 'mcp__openviking__*', 'team_*', '*',
    ])
    expect(names).toEqual(['acp_cache', 'mcp__openviking__*', 'team_*', '*'])
    expect(Object.isFrozen(names)).toBe(true)
    expect(managerToolGrantsFrom(['acp_cache', 'mcp__openviking__*'])).toEqual(['acp_cache', 'mcp__openviking__*'])
  })

  it('refuses malformed lists and wildcard placement', () => {
    for (const name of ['acp_cache', 'mcp__openviking__*', 'mcp__*__search', '**', '*prefix']) {
      expect(isManagerToolGrantPattern(name), name).toBe(name === 'acp_cache' || name === 'mcp__openviking__*')
    }
    for (const invalid of [
      [''], ['mcp__*__search'], ['**'], ['*prefix'], [7], 'acp_cache', null, undefined,
    ]) {
      expect(managerToolGrantsFrom(invalid)).toBeUndefined()
      if (Array.isArray(invalid)) expect(() => sanitizeManagerToolGrants(invalid as never)).toThrow()
    }
  })

  it('matches exact names case-sensitively and prefixes only when the grant ends in star', () => {
    expect(matchesManagerToolGrant('acp_cache', ['acp_cache'])).toBe(true)
    expect(matchesManagerToolGrant('acp_cache', ['ACP_CACHE'])).toBe(false)
    expect(matchesManagerToolGrant('acp_cache_v2', ['acp_cache'])).toBe(false)
    expect(matchesManagerToolGrant('mcp__openviking__search', ['mcp__openviking__*'])).toBe(true)
    expect(matchesManagerToolGrant('mcp__openviking__', ['mcp__openviking__*'])).toBe(true)
    expect(matchesManagerToolGrant('mcp__other__search', ['mcp__openviking__*'])).toBe(false)
    expect(matchesManagerToolGrant('mcp__x__y', ['mcp__*__y'])).toBe(false)
    expect(matchesManagerToolGrant('anything', ['*'])).toBe(true)
  })

  it('resolves an absent row field to an empty volatile list', () => {
    expect(row({}).managerToolGrants.get()).toEqual([])
    expect((TEAM_HOST_ROW_SETTINGS_SCHEMA.dict as Record<string, z>)[MANAGER_TOOL_GRANTS_FIELD]?.meta.volatile).toBe(true)
    expect((TEAM_HOST_ROW_SETTINGS_SCHEMA.dict as Record<string, z>)[MANAGER_TOOL_GRANTS_FIELD]?.meta.default).toEqual([])
    expect(MANAGER_TOOL_GRANTS_SETTINGS_SCHEMA.meta.volatile).toBe(true)
  })

  it('validates the settings write with the trailing-star grant rule', () => {
    const input = { managerToolGrants: ['acp_cache', 'mcp__openviking__*', 'acp_cache'] }
    expect(row(input).managerToolGrants.get()).toEqual(input.managerToolGrants)
    expect(serializedRow(input).managerToolGrants.get()).toEqual(input.managerToolGrants)
    expect(sanitizeManagerToolGrants(row(input).managerToolGrants.get())).toEqual(['acp_cache', 'mcp__openviking__*'])
    for (const managerToolGrants of [[''], ['mcp__*__search'], ['**'], 'acp_cache']) {
      expect(() => row({ managerToolGrants })).toThrow()
      expect(() => serializedRow({ managerToolGrants })).toThrow()
    }
  })

  it('carries only a valid legacy list into a current row gap', () => {
    expect(HOST_ROW_FIELDS).toContain(MANAGER_TOOL_GRANTS_FIELD)
    expect(planHostRowWrite({}, { managerToolGrants: ['acp_cache', 'mcp__openviking__*', 'acp_cache'] }))
      .toEqual({ managerToolGrants: ['acp_cache', 'mcp__openviking__*'] })
    expect(planHostRowWrite({}, { managerToolGrants: [] })).toEqual({ managerToolGrants: [] })
    expect(planHostRowWrite({ managerToolGrants: [] }, { managerToolGrants: ['acp_cache'] })).toBeUndefined()
    expect(planHostRowWrite({}, { managerToolGrants: ['mcp__*__search'] })).toBeUndefined()
    expect(planHostRowWrite({}, { managerToolGrants: [''] })).toBeUndefined()
  })
})
