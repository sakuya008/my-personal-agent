import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createElement } from 'react'
import { render } from 'ink'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { TuiEngine, type PresetChoice, type TuiState } from '../engine.ts'
import { parseArgs } from '../index.ts'
import { hasOptionalPackage, readWebAgentPresetRegistryConfig, readWebDefaultPresetId } from '../web-config.ts'
import { buildStandaloneFallbackPresets, parseWebPresetDefinitions, resolvePresetDisplayMeta, resolveWebAppPackageJson } from '../web-presets.ts'
import { App } from '../ui/App.tsx'

function makeTempHome(webPatchYaml?: string): string {
  const root = mkdtempSync(join(tmpdir(), 'captura-tui-presets-'))
  if (webPatchYaml !== undefined) {
    const webDir = join(root, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })
    writeFileSync(join(webDir, 'cordis.patch.yml'), webPatchYaml, 'utf8')
  }
  return root
}

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function trackTemp(dir: string): string {
  tempDirs.push(dir)
  return dir
}

describe('web-config Agent preset defaults', () => {
  it('defaults to standard when Web profile patch does not configure agent-preset-registry', () => {
    const home = trackTemp(makeTempHome())
    expect(readWebAgentPresetRegistryConfig(home)).toEqual({ default: 'standard' })
    expect(readWebDefaultPresetId(home)).toBe('standard')
  })

  it('inherits selectedDefault over default from Web profile patch', () => {
    const home = trackTemp(makeTempHome(`
- id: agent-preset-registry
  name: "@deepseek-ai/dsh-agent-preset-registry"
  config:
    default: standard
    selectedDefault: ptc
`))
    expect(readWebAgentPresetRegistryConfig(home)).toEqual({ default: 'standard', selectedDefault: 'ptc' })
    expect(readWebDefaultPresetId(home)).toBe('ptc')
  })
})

describe('web-presets parser', () => {
  it('loads shipped Web presets, merges custom Web presets, and respects overrides and disables', () => {
    const webAppPkg = resolveWebAppPackageJson()
    expect(webAppPkg).toBeDefined()

    const home = trackTemp(makeTempHome(`
- insert:
    - id: preset-nosub
      name: "@deepseek-ai/dsh-agent-preset"
      config:
        id: nosub
        name: 标准模式（无子代理）
        plugins:
          - id: persona
            name: "@deepseek-ai/dsh-persona"
            config:
              prefix: "Test"
          - id: tool-bash
            name: "@deepseek-ai/dsh-tool-bash"
            disabled: !!js process.platform === 'win32'
- id: preset-minimal
  disabled: true
`))

    const entries = parseWebPresetDefinitions({ webAppPackageJson: webAppPkg, dshHome: home })
    const ids = entries.map(item => item.definition.id)
    expect(ids).toContain('standard')
    expect(ids).toContain('ptc')
    expect(ids).toContain('cordis')
    expect(ids).toContain('nosub')
    expect(ids).not.toContain('minimal')

    const nosub = entries.find(item => item.definition.id === 'nosub')!
    expect(nosub.definition.name).toBe('标准模式（无子代理）')
    const bashRow = nosub.definition.plugins.find(row => row.id === 'tool-bash')
    expect(bashRow?.disabled).toEqual({ __jsExpr: "process.platform === 'win32'" })
  })

  it('resolves localized display labels matching Web copy and custom names', () => {
    expect(resolvePresetDisplayMeta({ id: 'standard' }, 'zh').label).toBe('标准模式')
    expect(resolvePresetDisplayMeta({ id: 'ptc' }, 'zh').label).toBe('PTC 模式')
    expect(resolvePresetDisplayMeta({ id: 'minimal' }, 'zh').label).toBe('极简模式')
    expect(resolvePresetDisplayMeta({ id: 'cordis' }, 'zh').label).toBe('创造模式')
    expect(resolvePresetDisplayMeta({ id: 'nosub', name: '标准模式（无子代理）' }, 'zh').label).toBe('标准模式（无子代理）')
    expect(resolvePresetDisplayMeta({ id: 'cordis' }, 'en').label).toBe('Creator mode')
  })

  it('falls back to dsh-base-only standard & nosub presets when dsh-web-app and Web config are absent', () => {
    const emptyHome = trackTemp(makeTempHome())
    const entries = parseWebPresetDefinitions({ webAppPackageJson: undefined, dshHome: emptyHome })
    expect(entries.map(item => item.definition.id)).toEqual(['standard', 'nosub'])
    expect(entries).toHaveLength(buildStandaloneFallbackPresets().length)

    const standard = entries.find(item => item.definition.id === 'standard')!
    const nosub = entries.find(item => item.definition.id === 'nosub')!
    expect(standard.definition.plugins.some(row => row.id === 'delegation')).toBe(true)
    expect(nosub.definition.plugins.some(row => row.id === 'delegation')).toBe(false)
    // Pure dsh-base fallback must not reference web-only plugins.
    for (const entry of entries) {
      const names = entry.definition.plugins.map(row => row.name)
      expect(names).not.toContain('@deepseek-ai/dsh-persona')
      expect(names).not.toContain('@deepseek-ai/dsh-tool-cordis')
      expect(names).not.toContain('@deepseek-ai/dsh-tool-present')
      expect(names).not.toContain('@deepseek-ai/dsh-tool-schedule')
    }

    expect(hasOptionalPackage(import.meta.url, 'js-yaml')).toBe(true)
    expect(hasOptionalPackage(import.meta.url, '@deepseek-ai/definitely-does-not-exist')).toBe(false)
  })
})

describe('CLI --preset parsing', () => {
  it('accepts --preset, -p, and --preset=id', () => {
    expect(parseArgs(['--preset', 'ptc'])).toEqual({ resume: undefined, continueLatest: false, preset: 'ptc' })
    expect(parseArgs(['-p', 'cordis'])).toEqual({ resume: undefined, continueLatest: false, preset: 'cordis' })
    expect(parseArgs(['--preset=minimal'])).toEqual({ resume: undefined, continueLatest: false, preset: 'minimal' })
  })
})

describe('TuiEngine Agent preset switching and Web default sync', () => {
  function createMockEngine(home: string, options?: { turnCount?: number }) {
    const mountedPresets: string[] = []
    const createdMeta: Record<string, unknown>[] = []
    const resumedPresets: string[] = []
    let turnCount = options?.turnCount ?? 0
    let currentPerm = 'workspace-write'
    let planActive = false

    const roster = [
      { id: 'standard', order: 1 },
      { id: 'ptc', order: 2 },
      { id: 'minimal', order: 3 },
      { id: 'cordis', order: 4 },
      { id: 'nosub', name: '标准模式（无子代理）', order: 5 },
    ]
    const sessionPresets = new Map<string, string>()

    const agentPresets = {
      get defaultId() { return readWebDefaultPresetId(home) },
      list: vi.fn(async () => roster),
      resolve: vi.fn(async (id?: string) => ({ id: id ?? readWebDefaultPresetId(home) })),
      mount: vi.fn(async (_agentCtx: unknown, id?: string) => {
        const resolved = id ?? readWebDefaultPresetId(home)
        mountedPresets.push(resolved)
        return { id: resolved }
      }),
      select: vi.fn(async (agent: { id: string; session: { id: string } }, id: string) => {
        sessionPresets.set(agent.id, id)
        return id
      }),
      presetForSession: vi.fn((session: { id: string; header?: { agentPreset?: string } }) =>
        sessionPresets.get(session.id) ?? session.header?.agentPreset ?? null),
      composedPreset: vi.fn(() => undefined),
      serviceFor: vi.fn((_agent: unknown, serviceName: string) =>
        serviceName === 'planMode' ? { get: () => ({ active: planActive, pending: false }) } : undefined),
    }

    const makeAgent = (id: string, preset?: string) => ({
      id,
      ctx: {},
      status: 'idle',
      session: {
        id,
        header: { id, cwd: '/tmp/work', ...(preset === undefined ? {} : { agentPreset: preset }) },
        snapshotEvents: () => (turnCount > 0 ? [{ type: 'turn/start', seq: 1 }] : []),
      },
      model: {
        current: () => ({ provider: 'local', model: 'qwen' }),
        select: vi.fn(),
      },
      inbox: { nextStep: [], nextTurn: [] },
      cancel: vi.fn(),
      submit: vi.fn(),
    })

    const agents = {
      get: vi.fn(() => undefined),
      turnBoundaryOf: vi.fn(() => ({ openTurnStartSeq: null, lastTurn: turnCount })),
      create: vi.fn(async (req: { sessionId: string; meta: Record<string, unknown>; setup?: (ctx: unknown, agent: unknown) => Promise<void> | void }) => {
        createdMeta.push(req.meta)
        const preset = typeof req.meta.agentPreset === 'string' ? req.meta.agentPreset : undefined
        const agent = makeAgent(req.sessionId, preset)
        await req.setup?.({ on: () => () => {} }, agent)
        if (preset !== undefined) sessionPresets.set(agent.id, preset)
        return { agent, dispose: vi.fn(async () => {}) }
      }),
      resume: vi.fn(async (req: { resumeSessionId: string; setup?: (ctx: unknown, agent: unknown) => Promise<void> | void }) => {
        const agent = makeAgent(req.resumeSessionId, 'cordis')
        await req.setup?.({ on: () => () => {} }, agent)
        if (mountedPresets.length > 0) resumedPresets.push(mountedPresets.at(-1)!)
        return { agent, dispose: vi.fn(async () => {}) }
      }),
    }

    const permissionPresets = {
      catalog: () => ({
        defaultPreset: 'workspace-write',
        options: [
          { name: 'read-only' },
          { name: 'workspace-write' },
          { name: 'danger-full-access' },
        ],
      }),
      current: () => currentPerm,
      set: (_session: unknown, next: string) => { currentPerm = next },
    }

    const sessionQuery = {
      observeSession: vi.fn(async (id: string) => ({
        header: { id, cwd: '/tmp/work', agentPreset: 'cordis' },
        projections: { values: { agentPreset: 'cordis' } },
        [Symbol.dispose]() {},
      })),
      readTitle: vi.fn(async () => ({ title: 'Web Creator Session' })),
    }

    const services: Record<string, unknown> = {
      profileContext: { home },
      agentDefaultModel: { currentSelection: () => ({ provider: 'local', model: 'qwen' }) },
      agentPresets,
      agents,
      permissionPresets,
      sessionQuery,
    }

    const ctx = {
      get: (name: string) => services[name],
      on: () => () => {},
    } as unknown as Context

    const engine = new TuiEngine(ctx, '/tmp/work', join(home, 'tui-commands.json'))
    return {
      engine,
      agentPresets,
      agents,
      mountedPresets,
      createdMeta,
      resumedPresets,
      setTurnCount: (n: number) => { turnCount = n },
      setPlanActive: (active: boolean) => { planActive = active },
    }
  }

  it('follows Web default preset on start and tracks Web default updates on /new', async () => {
    const home = trackTemp(makeTempHome(`
- id: locale
  name: "@deepseek-ai/dsh-client-locale"
  config:
    locale: zh-CN
- id: agent-preset-registry
  name: "@deepseek-ai/dsh-agent-preset-registry"
  config:
    default: standard
    selectedDefault: nosub
`))
    const { engine } = createMockEngine(home)
    await engine.start({})
    expect(engine.getState().agentPreset).toBe('nosub')
    expect(engine.getState().agentPresetLabel).toBe('标准模式（无子代理）')
    expect(engine.getState().subagentsEnabled).toBe(false)

    // User changes default in Web UI to `ptc`.
    writeFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), `
- id: locale
  name: "@deepseek-ai/dsh-client-locale"
  config:
    locale: zh-CN
- id: agent-preset-registry
  name: "@deepseek-ai/dsh-agent-preset-registry"
  config:
    default: standard
    selectedDefault: ptc
`, 'utf8')

    await engine.newSession(true)
    expect(engine.getState().agentPreset).toBe('ptc')
    expect(engine.getState().agentPresetLabel).toBe('PTC 模式')
    expect(engine.getState().subagentsEnabled).toBe(true)
  })

  it('switches Agent preset via /preset and /mode while keeping permission modes intact', async () => {
    const home = trackTemp(makeTempHome(`
- id: agent-preset-registry
  config:
    default: standard
    selectedDefault: nosub
`))
    const { engine } = createMockEngine(home)
    await engine.start({})

    // `/preset` with no args opens interactive picker with Web's default flagged.
    await engine.submit('/preset')
    expect(engine.getState().presetChoices).not.toBeNull()
    expect(engine.getState().presetChoices?.find(c => c.id === 'nosub')?.isDefault).toBe(true)

    // `/preset ptc` switches staged preset directly on blank session.
    await engine.submit('/preset ptc')
    expect(engine.getState().presetChoices).toBeNull()
    expect(engine.getState().agentPreset).toBe('ptc')

    // `/mode read-only` still switches permission mode.
    await engine.submit('/mode read-only')
    expect(engine.getState().mode).toBe('read-only')
    expect(engine.getState().agentPreset).toBe('ptc')

    // `/mode cordis` routes to Agent preset switching.
    await engine.submit('/mode cordis')
    expect(engine.getState().agentPreset).toBe('cordis')
  })

  it('resumes a Web session with its recorded preset and reads planMode from preset scope', async () => {
    const home = trackTemp(makeTempHome(`
- id: agent-preset-registry
  config:
    default: standard
    selectedDefault: nosub
`))
    const { engine, resumedPresets, setTurnCount, setPlanActive } = createMockEngine(home)
    setTurnCount(2)
    setPlanActive(true)
    await engine.start({ resume: 'session-web-cordis' })

    expect(resumedPresets).toEqual(['cordis'])
    expect(engine.getState().agentPreset).toBe('cordis')
    expect(engine.getState().agentPresetLocked).toBe(true)
    expect(engine.getState().planActive).toBe(true)

    // Switching preset on a started session opens a new blank conversation with the chosen preset.
    await engine.submit('/preset ptc')
    expect(engine.getState().sessionId).toBe('')
    expect(engine.getState().agentPreset).toBe('ptc')
    expect(engine.getState().agentPresetLocked).toBe(false)
  })

  it('replays <Static> header so the top preset name updates immediately on /preset and startup --preset', async () => {
    const home = trackTemp(makeTempHome(`
- id: locale
  name: "@deepseek-ai/dsh-client-locale"
  config:
    locale: zh-CN
- id: agent-preset-registry
  name: "@deepseek-ai/dsh-agent-preset-registry"
  config:
    default: standard
    selectedDefault: standard
`))
    const { engine, setTurnCount } = createMockEngine(home)
    const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: () => void; ref?: () => void; unref?: () => void }
    stdin.isTTY = true
    stdin.setRawMode = () => {}
    stdin.ref = () => {}
    stdin.unref = () => {}
    const chunks: string[] = []
    const stdout = new PassThrough() as PassThrough & { columns?: number; rows?: number; isTTY?: boolean }
    stdout.columns = 100
    stdout.rows = 30
    stdout.isTTY = true
    stdout.on('data', (buf: Buffer) => chunks.push(buf.toString('utf8')))

    const stripAnsi = (text: string): string => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')

    const inst = render(
      createElement(App, {
        engine,
        version: '1.4.5',
        background: '#2e3440',
        initialHistory: [],
        onPersistHistory: () => {},
        onExit: () => {},
      }),
      { stdin: stdin as never, stdout: stdout as never, patchConsole: false },
    )
    let clearCount = 0
    engine.setScreenClearer(() => {
      clearCount += 1
      inst.clear()
      chunks.length = 0
    })

    try {
      await engine.start({})
      await new Promise(resolve => setTimeout(resolve, 60))
      const initial = stripAnsi(chunks.join(''))
      expect(initial).toContain('qwen · 标准模式')
      expect(clearCount).toBe(0)

      // Switching via /preset on a blank session must clear & replay the header with the new mode name.
      await engine.submit('/preset nosub')
      await new Promise(resolve => setTimeout(resolve, 60))
      expect(clearCount).toBe(1)
      const afterBlankSwitch = stripAnsi(chunks.join(''))
      expect(afterBlankSwitch).toContain('qwen · 标准模式（无子代理）')
      expect(afterBlankSwitch).toContain('Mode set to 标准模式（无子代理） (nosub)')
      expect(afterBlankSwitch).not.toMatch(/qwen · 标准模式(?!（)/)

      // Resuming a started session updates the header to the resumed session's preset & title.
      setTurnCount(2)
      await engine.resume('session-web-cordis')
      await new Promise(resolve => setTimeout(resolve, 60))
      const afterResume = stripAnsi(chunks.join(''))
      expect(afterResume).toContain('qwen · 创造模式')
      expect(afterResume).toContain('Web Creator Session')

      // Switching preset on a started session opens a fresh conversation whose header shows the new preset, not the old one.
      await engine.submit('/preset ptc')
      await new Promise(resolve => setTimeout(resolve, 60))
      const afterStartedSwitch = stripAnsi(chunks.join(''))
      expect(afterStartedSwitch).toContain('qwen · PTC 模式')
      expect(afterStartedSwitch).not.toContain('qwen · 创造模式')
      expect(afterStartedSwitch).not.toContain('Web Creator Session')
    } finally {
      inst.unmount()
      engine.dispose()
    }
  })
})

describe('App PresetPicker interaction', () => {
  it('renders PresetPicker and navigates with ↑/↓ and Enter', async () => {
    const choices: PresetChoice[] = [
      { id: 'standard', label: '标准模式', description: '日常开发任务', isDefault: false },
      { id: 'nosub', label: '标准模式（无子代理）', description: '单代理执行', isDefault: true },
      { id: 'ptc', label: 'PTC 模式', description: '批量编程式调用工具', isDefault: false },
    ]
    const selectPreset = vi.fn(async () => {})
    const state: TuiState = {
      done: [{ kind: 'header', id: 'header-0' }],
      live: [],
      stream: null,
      busy: false,
      turnStartedAt: null,
      outputTokens: 0,
      viewEpoch: 0,
      currentTurn: 0,
      approval: null,
      sessionBrowser: null,
      imageViewer: null,
      images: [],
      modelChoices: null,
      presetChoices: choices,
      pluginPanel: null,
      question: null,
      pendingAttachments: [],
      inbox: [],
      contextUsage: null,
      planActive: false,
      goal: null,
      todos: [],
      jobs: [],
      subagents: [],
      subagentLimit: null,
      subagentPanel: null,
      mcpIssueCount: 0,
      verbose: false,
      subagentsEnabled: false,
      agentPreset: 'nosub',
      agentPresetLabel: '标准模式（无子代理）',
      agentPresetLocked: false,
      mode: 'workspace-write',
      provider: 'local',
      model: 'qwen',
      effort: undefined,
      sessionId: '',
      sessionTitle: '',
      cwd: '/tmp/work',
    }
    const fakeEngine = {
      subscribe: () => () => {},
      getState: () => state,
      commands: () => [],
      toggleVerbose: () => false,
      cycleMode: vi.fn(),
      selectPreset,
      cancel: vi.fn(),
      submit: vi.fn(async () => undefined),
      reportError: vi.fn(),
      attachFiles: vi.fn(() => 0),
      pasteFromClipboard: vi.fn(async () => ({})),
      removeLastAttachment: vi.fn(() => false),
      clearAttachments: vi.fn(),
      openSessionBrowser: vi.fn(async () => {}),
    } as unknown as TuiEngine

    const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: () => void; ref?: () => void; unref?: () => void }
    stdin.isTTY = true
    stdin.setRawMode = () => {}
    stdin.ref = () => {}
    stdin.unref = () => {}
    const chunks: string[] = []
    const stdout = new PassThrough() as PassThrough & { columns?: number; rows?: number; isTTY?: boolean }
    stdout.columns = 100
    stdout.rows = 30
    stdout.isTTY = true
    stdout.on('data', (buf: Buffer) => chunks.push(buf.toString('utf8')))

    const inst = render(
      createElement(App, {
        engine: fakeEngine,
        version: '1.4.4',
        background: '#2e3440',
        initialHistory: [],
        onPersistHistory: () => {},
        onExit: () => {},
      }),
      { stdin: stdin as never, stdout: stdout as never, patchConsole: false },
    )
    try {
      await new Promise(resolve => setTimeout(resolve, 60))
      const rendered = chunks.join('')
      expect(rendered).toContain('Select Agent preset mode')
      expect(rendered).toContain('标准模式（无子代理）')
      expect(rendered).toContain('PTC 模式')

      // Initial highlight is on `nosub` (index 1); press ↓ to move to `ptc` (index 2), then Enter.
      stdin.write('\x1b[B')
      await new Promise(resolve => setTimeout(resolve, 40))
      stdin.write('\r')
      await new Promise(resolve => setTimeout(resolve, 40))

      expect(selectPreset).toHaveBeenCalledTimes(1)
      expect(selectPreset).toHaveBeenCalledWith(choices[2])
    } finally {
      inst.unmount()
    }
  })
})
