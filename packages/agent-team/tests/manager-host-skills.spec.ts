import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry, {
  BUNDLED_SKILL_RANK,
  type SkillCandidate,
  type SkillDefinition,
  type SkillInvocationPolicy,
  type SkillProvider,
  type SkillProviderControl,
  type SkillResourceBase,
  type SkillSource,
} from '@deepseek-ai/dsh-skill'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import {
  MANAGER_HOST_SKILL_RANK,
  MANAGER_HOST_SKILLS_PROVIDER,
  mountManagerHostSkills,
} from '../src/manager-host-skills.ts'

const SKILL_MD = (name: string, description: string, body: string): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`

interface HostSkillSeed {
  readonly name: string
  readonly description: string
  readonly content: string
  readonly whenToUse?: string
  readonly source?: SkillSource
  readonly path?: string
  readonly resourceBase?: SkillResourceBase
  readonly invocation?: SkillInvocationPolicy
  readonly metadata?: Readonly<Record<string, unknown>>
}

/** An in-memory Host plugin provider whose catalog can grow while the manager bridge is mounted. */
class MutableHostSkillProvider implements SkillProvider {
  private readonly entries = new Map<string, HostSkillSeed>()

  constructor(readonly name: string, seeds: readonly HostSkillSeed[] = []) {
    this.add(...seeds)
  }

  add(...seeds: readonly HostSkillSeed[]): void {
    for (const seed of seeds) this.entries.set(seed.name, seed)
  }

  async list(): Promise<readonly SkillCandidate[]> {
    return [...this.entries.values()].map(seed => this.candidateFor(seed))
  }

  async get(candidate: SkillCandidate): Promise<SkillDefinition | undefined> {
    const seed = this.entries.get(candidate.locator as string)
    return seed === undefined ? undefined : this.definitionFor(seed)
  }

  private definitionFor(seed: HostSkillSeed): SkillDefinition {
    return {
      name: seed.name,
      description: seed.description,
      content: seed.content,
      invocation: seed.invocation ?? { modelInvocable: true, userInvocable: true },
      source: seed.source ?? 'bundled',
      provider: this.name,
      ...(seed.whenToUse === undefined ? {} : { whenToUse: seed.whenToUse }),
      ...(seed.path === undefined ? {} : { path: seed.path }),
      ...(seed.resourceBase === undefined ? {} : { resourceBase: seed.resourceBase }),
      ...(seed.metadata === undefined ? {} : { metadata: seed.metadata }),
    }
  }

  private candidateFor(seed: HostSkillSeed): SkillCandidate {
    const definition = this.definitionFor(seed)
    return {
      name: definition.name,
      description: definition.description,
      invocation: definition.invocation,
      source: definition.source,
      provider: definition.provider,
      rank: BUNDLED_SKILL_RANK,
      locator: seed.name,
      ...(definition.whenToUse === undefined ? {} : { whenToUse: definition.whenToUse }),
      ...(definition.path === undefined ? {} : { path: definition.path }),
      ...(definition.resourceBase === undefined ? {} : { resourceBase: definition.resourceBase }),
      ...(definition.metadata === undefined ? {} : { metadata: definition.metadata }),
    }
  }
}

interface SkillsFixture {
  readonly root: string
  readonly hostCtx: Context
  readonly managerCtx: Context
  readonly managerRegistry: SkillRegistry
  readonly agentCtx: Context
  readonly agentPresets: Context['agentPresets']
}

/** A real Host skill registry and a real isolated manager skill registry sharing one event bus. */
async function skillsFixture(): Promise<SkillsFixture> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-manager-host-skills-'))
  const hostCtx = new Context()
  onTestFinished(async () => {
    await hostCtx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await hostCtx.plugin(SkillRegistry)
  const managerCtx = hostCtx.isolate('skills')
  await managerCtx.plugin(SkillRegistry)
  const agentCtx = managerCtx.extend()
  const managerRegistry = managerCtx.skills
  const agentPresets = {
    serviceFor: (agent: { ctx: Context }, name: keyof Context) =>
      name === 'skills' && agent.ctx === agentCtx ? managerRegistry : undefined,
  } as unknown as Context['agentPresets']
  return { root, hostCtx, managerCtx, managerRegistry, agentCtx, agentPresets }
}

function registerHostProvider(hostCtx: Context, provider: SkillProvider): { control: SkillProviderControl } {
  let control!: SkillProviderControl
  hostCtx.skills.registerProvider(subject => {
    control = subject
    return provider
  })
  return { control }
}

async function catalogNames(registry: SkillRegistry, agentCtx: Context): Promise<readonly string[]> {
  return (await registry.list({ scope: agentCtx })).map(skill => skill.name).sort()
}

describe('Team manager Host skill bridge', () => {
  it('lists only configured Host provider skills and loads their original definitions', async () => {
    const { hostCtx, managerRegistry, agentCtx, agentPresets } = await skillsFixture()
    const openviking = new MutableHostSkillProvider('openviking', [
      {
        name: 'openviking-memory',
        description: 'OpenViking persistent memory',
        content: 'Use the memory tools.',
        whenToUse: 'When prior context matters',
        source: 'bundled',
        path: '/opt/openviking/skills/openviking-memory/SKILL.md',
        resourceBase: { kind: 'directory', path: '/opt/openviking/skills/openviking-memory' },
        invocation: { modelInvocable: true, userInvocable: true },
      },
      {
        name: 'ov-experience-memory',
        description: 'OpenViking experience memory',
        content: 'Experience body.',
        invocation: { modelInvocable: true, userInvocable: false },
      },
    ])
    hostCtx.skills.registerProvider(() => openviking)
    hostCtx.skills.registerProvider(() => new MutableHostSkillProvider('filesystem', [{
      name: 'host-filesystem-skill',
      description: 'Host filesystem skill',
      content: 'Filesystem body.',
    }]))
    hostCtx.skills.register({
      name: 'office',
      description: 'Host runtime skill',
      source: 'runtime',
      content: 'Office body.',
    })

    const mount = mountManagerHostSkills(agentCtx, agentPresets, { hostCtx, providers: ['openviking'] })
    expect(mount?.provider).toBe(MANAGER_HOST_SKILLS_PROVIDER)
    onTestFinished(() => { mount?.dispose() })

    const skills = await managerRegistry.list({ scope: agentCtx })
    expect(skills.map(skill => skill.name)).toEqual(['openviking-memory', 'ov-experience-memory'])
    expect(skills.find(skill => skill.name === 'openviking-memory')).toMatchObject({
      name: 'openviking-memory',
      description: 'OpenViking persistent memory',
      whenToUse: 'When prior context matters',
      source: 'bundled',
      provider: MANAGER_HOST_SKILLS_PROVIDER,
      path: '/opt/openviking/skills/openviking-memory/SKILL.md',
      resourceBase: { kind: 'directory', path: '/opt/openviking/skills/openviking-memory' },
      invocation: { modelInvocable: true, userInvocable: true },
    })
    expect(await managerRegistry.get('host-filesystem-skill', { scope: agentCtx })).toBeUndefined()
    expect(await managerRegistry.get('office', { scope: agentCtx })).toBeUndefined()

    const loaded = await managerRegistry.get('openviking-memory', { scope: agentCtx })
    expect(loaded).toMatchObject({
      name: 'openviking-memory',
      description: 'OpenViking persistent memory',
      content: 'Use the memory tools.',
      whenToUse: 'When prior context matters',
      source: 'bundled',
      provider: 'openviking',
      path: '/opt/openviking/skills/openviking-memory/SKILL.md',
      resourceBase: { kind: 'directory', path: '/opt/openviking/skills/openviking-memory' },
      invocation: { modelInvocable: true, userInvocable: true },
    })
  })

  it('invalidates the manager catalog when a Host provider or skill arrives after an empty cache', async () => {
    const { hostCtx, managerRegistry, agentCtx, agentPresets } = await skillsFixture()
    const mount = mountManagerHostSkills(agentCtx, agentPresets, { hostCtx, providers: ['openviking'] })
    onTestFinished(() => { mount?.dispose() })

    // Prime the manager catalog cache before OpenViking registers on the Host.
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual([])
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual([])

    const openviking = new MutableHostSkillProvider('openviking', [{
      name: 'openviking-memory',
      description: 'OpenViking memory',
      content: 'Memory body.',
    }])
    const host = registerHostProvider(hostCtx, openviking)
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual(['openviking-memory'])

    openviking.add({ name: 'ov-memory-doctor', description: 'OpenViking doctor', content: 'Doctor body.' })
    host.control.invalidate()
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual(['openviking-memory', 'ov-memory-doctor'])
  })

  it('unregisters the bridge and stops Host invalidations after dispose, and can mount again', async () => {
    const { hostCtx, managerRegistry, agentCtx, agentPresets } = await skillsFixture()
    const openviking = new MutableHostSkillProvider('openviking', [{
      name: 'openviking-memory',
      description: 'OpenViking memory',
      content: 'Memory body.',
    }])
    const host = registerHostProvider(hostCtx, openviking)
    const mount = mountManagerHostSkills(agentCtx, agentPresets, { hostCtx, providers: ['openviking'] })
    if (mount === undefined) throw new Error('expected the manager host skill bridge to mount')
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual(['openviking-memory'])

    mount.dispose()
    mount.dispose()
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual([])
    expect(await managerRegistry.get('openviking-memory', { scope: agentCtx })).toBeUndefined()

    openviking.add({ name: 'ov-memory-doctor', description: 'OpenViking doctor', content: 'Doctor body.' })
    host.control.invalidate()
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual([])

    // The registry marker is released, so a successor generation mounts a fresh bridge.
    const remounted = mountManagerHostSkills(agentCtx, agentPresets, { hostCtx, providers: ['openviking'] })
    if (remounted === undefined) throw new Error('expected the manager host skill bridge to remount')
    onTestFinished(() => { remounted.dispose() })
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual(['openviking-memory', 'ov-memory-doctor'])
    expect((await managerRegistry.get('ov-memory-doctor', { scope: agentCtx }))?.content).toBe('Doctor body.')
  })

  it('keeps one bridge while sibling manager generations share the registry', async () => {
    const { hostCtx, managerRegistry, agentCtx, agentPresets } = await skillsFixture()
    const openviking = new MutableHostSkillProvider('openviking', [{
      name: 'openviking-memory',
      description: 'OpenViking memory',
      content: 'Memory body.',
    }])
    const host = registerHostProvider(hostCtx, openviking)

    const first = mountManagerHostSkills(agentCtx, agentPresets, { hostCtx, providers: ['openviking'] })
    const second = mountManagerHostSkills(agentCtx, agentPresets, { hostCtx, providers: ['openviking'] })
    if (first === undefined || second === undefined) throw new Error('expected both generations to share the bridge')
    onTestFinished(() => { first.dispose() })
    onTestFinished(() => { second.dispose() })
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual(['openviking-memory'])

    first.dispose()
    first.dispose()
    openviking.add({ name: 'ov-memory-doctor', description: 'OpenViking doctor', content: 'Doctor body.' })
    host.control.invalidate()
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual(['openviking-memory', 'ov-memory-doctor'])

    second.dispose()
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual([])
  })

  it('keeps manager bundled and private skills ahead of same-name Host skills', async () => {
    const { root, hostCtx, managerCtx, managerRegistry, agentCtx, agentPresets } = await skillsFixture()
    const bundledDir = join(root, 'manager-bundled')
    const privateDir = join(root, 'manager-private')
    await mkdir(join(bundledDir, 'shared-name'), { recursive: true })
    await writeFile(join(bundledDir, 'shared-name', 'SKILL.md'),
      SKILL_MD('shared-name', 'Manager bundled skill', 'Bundled manager body.'))
    await mkdir(privateDir, { recursive: true })
    await writeFile(join(privateDir, 'private-name.md'),
      SKILL_MD('private-name', 'Manager private skill', 'Private manager body.'))

    managerRegistry.registerProvider(control => new FileSystemSkillProvider(managerCtx, control, {
      providerName: 'manager-bundled:test',
      includeDefaultRoots: false,
      bundledSkillDir: bundledDir,
      watch: false,
    }))
    managerRegistry.registerProvider(control => new FileSystemSkillProvider(managerCtx, control, {
      providerName: 'manager-private:test',
      includeDefaultRoots: false,
      customSkillDirs: [privateDir],
      watch: false,
    }))

    const openviking = new MutableHostSkillProvider('openviking', [
      { name: 'shared-name', description: 'Host copy of the manager bundled skill', content: 'Host shared body.' },
      { name: 'private-name', description: 'Host copy of the manager private skill', content: 'Host private body.' },
      { name: 'ov-only', description: 'OpenViking only skill', content: 'OpenViking only body.' },
    ])
    registerHostProvider(hostCtx, openviking)
    const mount = mountManagerHostSkills(agentCtx, agentPresets, { hostCtx, providers: ['openviking'] })
    if (mount === undefined) throw new Error('expected the manager host skill bridge to mount')
    onTestFinished(() => { mount.dispose() })

    expect(MANAGER_HOST_SKILL_RANK).toBeGreaterThan(BUNDLED_SKILL_RANK)
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual(['ov-only', 'private-name', 'shared-name'])

    const bundled = await managerRegistry.get('shared-name', { scope: agentCtx })
    expect(bundled?.provider).toBe('manager-bundled:test')
    expect(bundled?.content).toContain('Bundled manager body.')
    expect(bundled?.content).not.toContain('Host shared body.')

    const priv = await managerRegistry.get('private-name', { scope: agentCtx })
    expect(priv?.provider).toBe('manager-private:test')
    expect(priv?.content).toContain('Private manager body.')
    expect(priv?.content).not.toContain('Host private body.')

    const hostOnly = await managerRegistry.get('ov-only', { scope: agentCtx })
    expect(hostOnly?.provider).toBe('openviking')
    expect(hostOnly?.content).toBe('OpenViking only body.')
  })

  it('mounts nothing when no Host provider is configured or the preset has no isolated registry', async () => {
    const { hostCtx, managerRegistry, agentCtx, agentPresets } = await skillsFixture()
    hostCtx.skills.registerProvider(() => new MutableHostSkillProvider('openviking', [{
      name: 'openviking-memory',
      description: 'OpenViking memory',
      content: 'Memory body.',
    }]))

    expect(mountManagerHostSkills(agentCtx, agentPresets, { hostCtx })).toBeUndefined()
    expect(mountManagerHostSkills(agentCtx, agentPresets, { hostCtx, providers: [] })).toBeUndefined()
    expect(await catalogNames(managerRegistry, agentCtx)).toEqual([])

    const noRegistryPresets = { serviceFor: () => undefined } as unknown as Context['agentPresets']
    expect(mountManagerHostSkills(agentCtx, noRegistryPresets, { hostCtx, providers: ['openviking'] })).toBeUndefined()
  })
})
