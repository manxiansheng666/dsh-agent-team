import z from '@deepseek-ai/schemastery'
import { describe, expect, it } from 'vitest'
import {
  HOST_ROW_FIELDS, MANAGER_HOST_SKILL_PROVIDERS_FIELD, MANAGER_HOST_SKILL_PROVIDERS_SETTINGS_SCHEMA,
  TEAM_HOST_ROW_SETTINGS_SCHEMA, managerHostSkillProvidersFrom, planHostRowWrite,
  sanitizeManagerHostSkillProviders, type Config,
} from '../src/host-row-settings.ts'

function row(input: unknown): Config {
  return TEAM_HOST_ROW_SETTINGS_SCHEMA(input as never) as unknown as Config
}

function serializedRow(input: unknown): Config {
  const hostSchema: z = TEAM_HOST_ROW_SETTINGS_SCHEMA
  const editable = new z(hostSchema.toJSON())
  const serialized = JSON.parse(JSON.stringify(editable.toJSON()))
  return new z(serialized)(input as never) as unknown as Config
}

describe('Team Host row settings', () => {
  it('defaults manager-only tool grants and host skill providers to empty volatile lists', () => {
    const parsed = row({})
    expect(parsed.managerToolGrants.get()).toEqual([])
    expect(parsed.managerHostSkillProviders.get()).toEqual([])
    expect(TEAM_HOST_ROW_SETTINGS_SCHEMA.dict?.managerToolGrants?.meta.volatile).toBe(true)
    expect(TEAM_HOST_ROW_SETTINGS_SCHEMA.dict?.managerToolGrants?.meta.default).toEqual([])
    expect(TEAM_HOST_ROW_SETTINGS_SCHEMA.dict?.managerHostSkillProviders?.meta.volatile).toBe(true)
    expect(TEAM_HOST_ROW_SETTINGS_SCHEMA.dict?.managerHostSkillProviders?.meta.default).toEqual([])
    expect(MANAGER_HOST_SKILL_PROVIDERS_SETTINGS_SCHEMA.meta.volatile).toBe(true)
  })

  it('validates and preserves host skill providers across serialized settings rows', () => {
    const input = {
      managerToolGrants: ['acp_cache', 'mcp__openviking__*'],
      managerHostSkillProviders: ['openviking', 'feishu', 'openviking'],
    }
    const parsed = row(input)
    expect(parsed.managerToolGrants.get()).toEqual(['acp_cache', 'mcp__openviking__*'])
    expect(parsed.managerHostSkillProviders.get()).toEqual(['openviking', 'feishu', 'openviking'])
    expect(serializedRow(input).managerToolGrants.get()).toEqual(['acp_cache', 'mcp__openviking__*'])
    expect(serializedRow(input).managerHostSkillProviders.get()).toEqual(['openviking', 'feishu', 'openviking'])
    for (const managerHostSkillProviders of [[''], [7], 'openviking']) {
      expect(() => row({ managerHostSkillProviders })).toThrow()
      expect(() => serializedRow({ managerHostSkillProviders })).toThrow()
    }
  })

  it('sanitizes host skill providers without folding case or inventing a list', () => {
    const providers = sanitizeManagerHostSkillProviders(['OpenViking', 'openviking', 'OpenViking'])
    expect(providers).toEqual(['OpenViking', 'openviking'])
    expect(Object.isFrozen(providers)).toBe(true)
    expect(managerHostSkillProvidersFrom(['openviking', 'feishu'])).toEqual(['openviking', 'feishu'])
    for (const invalid of [undefined, null, 'openviking', ['', 'openviking'], ['openviking', 7]]) {
      expect(managerHostSkillProvidersFrom(invalid)).toBeUndefined()
    }
  })

  it('declares every new field in row order and carries valid legacy values only', () => {
    expect(HOST_ROW_FIELDS).toContain(MANAGER_HOST_SKILL_PROVIDERS_FIELD)
    expect(HOST_ROW_FIELDS).toContain('managerToolGrants')
    expect(HOST_ROW_FIELDS.indexOf('managerToolGrants')).toBeLessThan(HOST_ROW_FIELDS.indexOf('managerHostSkillProviders'))
    expect(planHostRowWrite({}, {
      managerToolGrants: ['mcp__openviking__*', 'mcp__openviking__*'],
      managerHostSkillProviders: ['openviking', 'openviking'],
    })).toEqual({
      managerToolGrants: ['mcp__openviking__*'],
      managerHostSkillProviders: ['openviking'],
    })
    expect(planHostRowWrite({}, { managerHostSkillProviders: ['openviking'] }))
      .toEqual({ managerHostSkillProviders: ['openviking'] })
    expect(planHostRowWrite({ managerHostSkillProviders: [] }, { managerHostSkillProviders: ['openviking'] })).toBeUndefined()
    expect(planHostRowWrite({}, { managerHostSkillProviders: [''] })).toBeUndefined()
    expect(planHostRowWrite({}, { managerHostSkillProviders: [7] })).toBeUndefined()
  })
})
