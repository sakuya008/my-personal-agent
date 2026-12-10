import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import { Loader } from '@deepseek-ai/cordis-plugin-loader'
import z from '@deepseek-ai/schemastery'
import {
  SYNC_STATE_FILE,
  formatPluginSyncToast,
  planBundles,
  readSyncState,
  startWebPluginSync,
  syncBundles,
  syncSettings,
  type BundlePlanInput,
  type PluginSyncEvent,
  type SettingsBaselines,
  type SyncEntry,
} from '../plugin-sync.ts'
import { readWebRowConfigs } from '../web-config.ts'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

const SHIPPED = new Set(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-subagent-supervisor', '@deepseek-ai/dsh-timeline'])

function input(overrides: Partial<BundlePlanInput> = {}): BundlePlanInput {
  return {
    webBundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-subagent-supervisor'],
    tuiBundles: ['@deepseek-ai/dsh-base', 'my-personal-agent-tui'],
    tuiDependencies: { 'my-personal-agent-tui': 'link:/repo/plugins/tui' },
    state: { managedBundles: [], managedLinks: {}, exclude: [] },
    isShipped: name => SHIPPED.has(name),
    webInstalledDir: name => name === 'acme-dsh-plugin' ? '/home/u/.dsh/profiles/web/node_modules/.pnpm/acme/node_modules/acme-dsh-plugin' : undefined,
    ...overrides,
  }
}

describe('planBundles', () => {
  it('adds shipped Web bundles after the TUI profile’s own bundles and skips Web-only ones', () => {
    const plan = planBundles(input())
    expect(plan.bundles).toEqual(['@deepseek-ai/dsh-base', 'my-personal-agent-tui', '@deepseek-ai/dsh-subagent-supervisor'])
    expect(plan.added).toEqual(['@deepseek-ai/dsh-subagent-supervisor'])
    expect(plan.managedBundles).toEqual(['@deepseek-ai/dsh-subagent-supervisor'])
    expect(plan.skipped).toEqual([{ name: '@deepseek-ai/dsh-web-app', reason: 'web-only' }])
    expect(plan.dependencies).toEqual({ 'my-personal-agent-tui': 'link:/repo/plugins/tui' })
  })

  it('links a third-party bundle installed in the Web profile and reports one nobody installed', () => {
    const plan = planBundles(input({ webBundles: ['acme-dsh-plugin', 'ghost-plugin'] }))
    const dir = '/home/u/.dsh/profiles/web/node_modules/.pnpm/acme/node_modules/acme-dsh-plugin'
    expect(plan.bundles).toContain('acme-dsh-plugin')
    expect(plan.managedLinks).toEqual({ 'acme-dsh-plugin': dir })
    expect(plan.dependencies['acme-dsh-plugin']).toBe(`link:${dir}`)
    expect(plan.skipped).toEqual([{ name: 'ghost-plugin', reason: 'not-installed' }])
  })

  it('removes a bundle Web switched off only when sync added it', () => {
    const plan = planBundles(input({
      webBundles: ['@deepseek-ai/dsh-base'],
      tuiBundles: ['@deepseek-ai/dsh-base', 'my-personal-agent-tui', '@deepseek-ai/dsh-subagent-supervisor', '@deepseek-ai/dsh-timeline'],
      state: { managedBundles: ['@deepseek-ai/dsh-subagent-supervisor'], managedLinks: {}, exclude: [] },
    }))
    // dsh-timeline was listed by the TUI profile itself, so it stays.
    expect(plan.bundles).toEqual(['@deepseek-ai/dsh-base', 'my-personal-agent-tui', '@deepseek-ai/dsh-timeline'])
    expect(plan.removed).toEqual(['@deepseek-ai/dsh-subagent-supervisor'])
  })

  it('drops the link dependency of a removed third-party bundle and honours exclusions', () => {
    const dir = '/old/acme-dsh-plugin'
    const plan = planBundles(input({
      webBundles: ['@deepseek-ai/dsh-subagent-supervisor'],
      tuiBundles: ['my-personal-agent-tui', 'acme-dsh-plugin'],
      tuiDependencies: { 'my-personal-agent-tui': 'link:/repo/plugins/tui', 'acme-dsh-plugin': `link:${dir}` },
      state: { managedBundles: ['acme-dsh-plugin'], managedLinks: { 'acme-dsh-plugin': dir }, exclude: ['@deepseek-ai/dsh-subagent-supervisor'] },
    }))
    expect(plan.bundles).toEqual(['my-personal-agent-tui'])
    expect(plan.dependencies).toEqual({ 'my-personal-agent-tui': 'link:/repo/plugins/tui' })
    expect(plan.skipped).toEqual([{ name: '@deepseek-ai/dsh-subagent-supervisor', reason: 'excluded' }])
  })
})

function makeHome(): { home: string; webDir: string; tuiDir: string } {
  const home = mkdtempSync(join(tmpdir(), 'captura-plugin-sync-'))
  tempDirs.push(home)
  const webDir = join(home, 'profiles', 'web')
  const tuiDir = join(home, 'profiles', 'tui')
  mkdirSync(webDir, { recursive: true })
  mkdirSync(tuiDir, { recursive: true })
  return { home, webDir, tuiDir }
}

function writeManifest(dir: string, bundles: string[], dependencies: Record<string, string> = {}): void {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'p', private: true, dependencies, dsh: { profile: { bundles } } }))
}

function bundlesOf(dir: string): unknown {
  return (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dsh: { profile: { bundles: unknown } } }).dsh.profile.bundles
}

function installThirdParty(webDir: string, name: string): string {
  const real = join(webDir, 'node_modules', '.pnpm', `${name}@1.0.0`, 'node_modules', name)
  mkdirSync(real, { recursive: true })
  writeFileSync(join(real, 'package.json'), JSON.stringify({ name, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(real, 'cordis.patch.yml'), `- insert:\n    - id: ${name}-row\n      name: '${name}'\n`)
  mkdirSync(join(webDir, 'node_modules'), { recursive: true })
  renameSync(real, join(webDir, 'node_modules', name))
  return realpathSync(join(webDir, 'node_modules', name))
}

describe('syncBundles', () => {
  it('rewrites the TUI manifest, links third-party packages, and records what it manages', () => {
    const { home, webDir, tuiDir } = makeHome()
    const dir = installThirdParty(webDir, 'acme-dsh-plugin')
    writeManifest(webDir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-subagent-supervisor', 'acme-dsh-plugin'], { 'acme-dsh-plugin': '^1.0.0' })
    writeManifest(tuiDir, ['@deepseek-ai/dsh-base', 'my-personal-agent-tui'], { 'my-personal-agent-tui': 'link:/repo/plugins/tui' })

    const first = syncBundles(home, { isShipped: name => SHIPPED.has(name) })
    expect(first?.changed).toBe(true)
    expect(bundlesOf(tuiDir)).toEqual(['@deepseek-ai/dsh-base', 'my-personal-agent-tui', '@deepseek-ai/dsh-subagent-supervisor', 'acme-dsh-plugin'])
    const link = join(tuiDir, 'node_modules', 'acme-dsh-plugin')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readlinkSync(link)).toBe(dir)
    expect(readSyncState(tuiDir)).toEqual({
      managedBundles: ['@deepseek-ai/dsh-subagent-supervisor', 'acme-dsh-plugin'],
      managedLinks: { 'acme-dsh-plugin': dir },
      exclude: [],
    })

    const again = syncBundles(home, { isShipped: name => SHIPPED.has(name) })
    expect(again?.changed).toBe(false)
  })

  it('keeps a dropped link until a pass whose starting manifest no longer named the bundle', () => {
    const { home, webDir, tuiDir } = makeHome()
    installThirdParty(webDir, 'acme-dsh-plugin')
    writeManifest(webDir, ['acme-dsh-plugin'])
    writeManifest(tuiDir, ['my-personal-agent-tui'])
    syncBundles(home, { isShipped: () => false })
    const link = join(tuiDir, 'node_modules', 'acme-dsh-plugin')

    writeManifest(webDir, [])
    syncBundles(home, { isShipped: () => false, removeStaleLinks: true })
    expect(bundlesOf(tuiDir)).toEqual(['my-personal-agent-tui'])
    // The Loader may still be disposing the bundle it started from the link.
    expect(existsSync(link)).toBe(true)

    syncBundles(home, { isShipped: () => false, removeStaleLinks: true })
    expect(existsSync(link)).toBe(false)
    expect(readSyncState(tuiDir).managedLinks).toEqual({})
  })

  it('leaves an excluded bundle out and keeps the user’s exclusion list', () => {
    const { home, webDir, tuiDir } = makeHome()
    writeManifest(webDir, ['@deepseek-ai/dsh-subagent-supervisor'])
    writeManifest(tuiDir, ['my-personal-agent-tui'])
    writeFileSync(join(tuiDir, SYNC_STATE_FILE), JSON.stringify({ exclude: ['@deepseek-ai/dsh-subagent-supervisor'] }))
    expect(syncBundles(home, { isShipped: name => SHIPPED.has(name) })?.changed).toBe(false)
    expect(readSyncState(tuiDir).exclude).toEqual(['@deepseek-ai/dsh-subagent-supervisor'])
  })

  it('does nothing when either profile manifest is missing', () => {
    const { home, webDir } = makeHome()
    writeManifest(webDir, ['@deepseek-ai/dsh-base'])
    expect(syncBundles(home)).toBeUndefined()
  })
})

class MockSupervisor extends Service {
  static mounts = 0
  static Config = z.object({
    enabled: z.boolean().default(true).volatile(),
    childCheckIntervalMs: z.number().default(600_000).volatile(),
    idleTools: z.array(z.string()).default(['wait_agent']),
  })

  constructor(ctx: Context, readonly cfg: { enabled: Volatile<boolean>; childCheckIntervalMs: Volatile<number>; idleTools: string[] }) {
    super(ctx, 'mockSupervisor' as never)
    MockSupervisor.mounts += 1
  }
}

async function mountSupervisor(config: Record<string, unknown> = {}, id = 'subagent-supervisor'): Promise<{ ctx: Context; service: () => MockSupervisor }> {
  const ctx = new Context()
  await ctx.plugin(Loader)
  const loader = ctx.get('loader')!
  loader.builtins.mockSupervisor = MockSupervisor as never
  await loader.root.update([{ id, name: 'cordis:mockSupervisor', config }])
  await loader.await()
  return { ctx, service: () => ctx.get('mockSupervisor' as never) as unknown as MockSupervisor }
}

function entriesOf(ctx: Context): SyncEntry[] {
  return [...ctx.get('loader')!.entries()] as unknown as SyncEntry[]
}

describe('syncSettings', () => {
  it('applies Web volatile values in place, leaves ordinary fields, and restores the TUI baseline on reset', async () => {
    MockSupervisor.mounts = 0
    const { ctx, service } = await mountSupervisor({ childCheckIntervalMs: 600_000 })
    const baselines: SettingsBaselines = new Map()
    const web = new Map([['subagent-supervisor', { enabled: false, childCheckIntervalMs: 60_000, idleTools: ['bash'] }]])

    expect(await syncSettings(entriesOf(ctx), web, baselines, () => false)).toEqual(['subagent-supervisor'])
    expect(service().cfg.enabled.get()).toBe(false)
    expect(service().cfg.childCheckIntervalMs.get()).toBe(60_000)
    expect(service().cfg.idleTools).toEqual(['wait_agent'])
    expect(MockSupervisor.mounts).toBe(1)

    // A second pass with the same values writes nothing.
    expect(await syncSettings(entriesOf(ctx), web, baselines, () => false)).toEqual([])

    expect(await syncSettings(entriesOf(ctx), new Map(), baselines, () => false)).toEqual(['subagent-supervisor'])
    expect(service().cfg.enabled.get()).toBe(true)
    expect(service().cfg.childCheckIntervalMs.get()).toBe(600_000)
    expect(MockSupervisor.mounts).toBe(1)
    await ctx.fiber.dispose()
  })

  it('skips rows the caller excludes, rows without Web config, and root expression configs', async () => {
    const { ctx, service } = await mountSupervisor({ childCheckIntervalMs: 600_000 })
    const web = new Map([['subagent-supervisor', { childCheckIntervalMs: 1 }]])
    expect(await syncSettings(entriesOf(ctx), web, new Map(), id => id === 'subagent-supervisor')).toEqual([])
    expect(await syncSettings(entriesOf(ctx), new Map([['other', { x: 1 }]]), new Map(), () => false)).toEqual([])
    expect(service().cfg.childCheckIntervalMs.get()).toBe(600_000)
    await ctx.fiber.dispose()

    const expression = await mountSupervisor({ __jsExpr: '({ childCheckIntervalMs: 5 })' } as never)
    expect(await syncSettings(entriesOf(expression.ctx), web, new Map(), () => false)).toEqual([])
    await expression.ctx.fiber.dispose()
  })
})

describe('readWebRowConfigs', () => {
  it('flattens inserts, keeps the last config, drops disabled rows, and strips expressions', () => {
    const { home, webDir } = makeHome()
    writeFileSync(join(webDir, 'cordis.patch.yml'), `
- insert:
    - id: subagent-supervisor
      name: '@deepseek-ai/dsh-subagent-supervisor'
      config:
        childCheckIntervalMs: 1
- id: subagent-supervisor
  config:
    childCheckIntervalMs: 60000
    enabled: !!js "true"
- id: gone
  config: { a: 1 }
- id: gone
  disabled: true
`)
    const configs = readWebRowConfigs(home)
    expect(configs.get('subagent-supervisor')).toEqual({ childCheckIntervalMs: 60000 })
    expect(configs.has('gone')).toBe(false)
  })
})

describe('startWebPluginSync', () => {
  it('follows Web settings edits live and reports them, then stops cleanly', async () => {
    MockSupervisor.mounts = 0
    const { home, webDir, tuiDir } = makeHome()
    writeManifest(webDir, ['@deepseek-ai/dsh-base'])
    writeManifest(tuiDir, ['@deepseek-ai/dsh-base', 'my-personal-agent-tui'])
    writeFileSync(join(webDir, 'cordis.patch.yml'), '[]\n')
    const { ctx, service } = await mountSupervisor({ childCheckIntervalMs: 600_000 })
    const events: PluginSyncEvent[] = []
    const sync = startWebPluginSync({ ctx, dshHome: home, debounceMs: 20, settleMs: [30], sweepMs: 60_000, isShipped: name => SHIPPED.has(name), onEvent: (event) => { events.push(event) } })
    try {
      await sync.syncNow()
      const tmp = join(webDir, '.cordis.patch.yml.tmp')
      writeFileSync(tmp, '- id: subagent-supervisor\n  config:\n    childCheckIntervalMs: 45000\n')
      renameSync(tmp, join(webDir, 'cordis.patch.yml'))
      await expect.poll(() => service().cfg.childCheckIntervalMs.get(), { timeout: 3000 }).toBe(45_000)
      expect(events).toContainEqual({ kind: 'settings', ids: ['subagent-supervisor'] })

      writeManifest(webDir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-subagent-supervisor'])
      await expect.poll(() => bundlesOf(tuiDir), { timeout: 3000 }).toEqual(['@deepseek-ai/dsh-base', 'my-personal-agent-tui', '@deepseek-ai/dsh-subagent-supervisor'])
      await expect.poll(() => events.some(event => event.kind === 'bundles'), { timeout: 3000 }).toBe(true)
      expect(MockSupervisor.mounts).toBe(1)
    } finally {
      sync.stop()
    }
    writeManifest(webDir, ['@deepseek-ai/dsh-base'])
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(bundlesOf(tuiDir)).toEqual(['@deepseek-ai/dsh-base', 'my-personal-agent-tui', '@deepseek-ai/dsh-subagent-supervisor'])
    await ctx.fiber.dispose()
  })
})

describe('formatPluginSyncToast', () => {
  it('names packages briefly and caps long lists', () => {
    expect(formatPluginSyncToast({ kind: 'bundles', added: ['@deepseek-ai/dsh-subagent-supervisor'], removed: ['@deepseek-ai/dsh-experimental-ralph-bundle'] }))
      .toBe('Synced Web plugins (+subagent-supervisor · −ralph-bundle)')
    expect(formatPluginSyncToast({ kind: 'settings', ids: ['a', 'b', 'c', 'd', 'e'] })).toBe('Synced Web settings (a, b, c +2)')
    expect(formatPluginSyncToast({ kind: 'load-failed', names: ['acme-dsh-plugin'] })).toBe('Web plugin could not load in TUI: acme-dsh-plugin')
    expect(formatPluginSyncToast({ kind: 'skipped', names: ['ghost'] })).toBe('Web plugin not available in TUI (not installed): ghost')
  })
})
