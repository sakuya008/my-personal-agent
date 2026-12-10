import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import { Loader } from '@deepseek-ai/cordis-plugin-loader'
import z from '@deepseek-ai/schemastery'
import {
  formatWebSubagentSyncToast,
  readNormalizedWebSubagentConfig,
  readNormalizedWebSubagentModelSelectionConfig,
  startWebSubagentConfigWatcher,
  type WebSubagentSyncOutcome,
} from '../web-sync.ts'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeHome(webYaml: string, tuiYaml?: string): string {
  const home = mkdtempSync(join(tmpdir(), 'captura-tui-websync-'))
  tempDirs.push(home)
  const webDir = join(home, 'profiles', 'web')
  mkdirSync(webDir, { recursive: true })
  writeFileSync(join(webDir, 'cordis.patch.yml'), webYaml, 'utf8')
  if (tuiYaml !== undefined) {
    const tuiDir = join(home, 'profiles', 'tui')
    mkdirSync(tuiDir, { recursive: true })
    writeFileSync(join(tuiDir, 'cordis.patch.yml'), tuiYaml, 'utf8')
  }
  return home
}

const RouteSchema = z.object({
  provider: z.string(),
  model: z.string(),
})

class MockSubagentService extends Service {
  static Config = z.object({
    maxDepth: z.number().step(1).min(0).default(1).volatile(),
    maxActiveSubagents: z.number().step(1).min(1).default(8).volatile(),
  })

  constructor(
    ctx: Context,
    readonly cfg: { readonly maxDepth: Volatile<number>; readonly maxActiveSubagents: Volatile<number> },
  ) {
    super(ctx, 'mockSubagents' as never)
  }
}

class MockModelSelectionService extends Service {
  static Config = z.object({
    enabled: z.boolean().default(false).volatile(),
    allowedModels: z.array(RouteSchema).default([]).volatile(),
    defaultModel: (RouteSchema as z<{ provider: string; model: string } | undefined>).default(undefined).volatile(),
  })

  constructor(
    ctx: Context,
    readonly cfg: {
      readonly enabled: Volatile<boolean>
      readonly allowedModels: Volatile<readonly { readonly provider: string; readonly model: string }[]>
      readonly defaultModel: Volatile<{ readonly provider: string; readonly model: string } | undefined>
    },
  ) {
    super(ctx, 'mockModelSelection' as never)
  }
}

describe('web-sync live volatile hot-sync for Web subagent settings', () => {
  it('parses and normalizes subagent and model-selection settings cleanly', () => {
    const home = makeHome(`
- id: subagent
  config:
    maxDepth: 2
    maxActiveSubagents: 4
- id: subagent-model-selection-settings
  config:
    enabled: true
    allowedModels:
      - provider: strata
        model: qwen3.8
      - provider: strata-local
        model: qwen4-35b
    defaultModel:
      provider: strata-local
      model: qwen4-35b
`)
    expect(readNormalizedWebSubagentConfig(home)).toEqual({ maxDepth: 2, maxActiveSubagents: 4 })
    expect(readNormalizedWebSubagentModelSelectionConfig(home)).toEqual({
      enabled: true,
      allowedModels: [
        { provider: 'strata', model: 'qwen3.8' },
        { provider: 'strata-local', model: 'qwen4-35b' },
      ],
      defaultModel: { provider: 'strata-local', model: 'qwen4-35b' },
    })
  })

  it('hot-updates volatile Cordis entries in place on atomic Web patch writes without restarting fibers', async () => {
    const home = makeHome(`
- id: subagent
  config:
    maxDepth: 1
    maxActiveSubagents: 2
- id: subagent-model-selection-settings
  config:
    enabled: true
    allowedModels:
      - provider: strata-local
        model: qwen4-35b
    defaultModel:
      provider: strata-local
      model: qwen4-35b
`)

    const ctx = new Context()
    await ctx.plugin(Loader)
    const loader = ctx.get('loader')!
    let subagentMounts = 0
    let modelSelectionMounts = 0

    class TrackedSubagent extends MockSubagentService {
      constructor(c: Context, cfg: { readonly maxDepth: Volatile<number>; readonly maxActiveSubagents: Volatile<number> }) {
        super(c, cfg)
        subagentMounts += 1
      }
    }
    class TrackedModelSel extends MockModelSelectionService {
      constructor(
        c: Context,
        cfg: {
          readonly enabled: Volatile<boolean>
          readonly allowedModels: Volatile<readonly { readonly provider: string; readonly model: string }[]>
          readonly defaultModel: Volatile<{ readonly provider: string; readonly model: string } | undefined>
        },
      ) {
        super(c, cfg)
        modelSelectionMounts += 1
      }
    }

    loader.builtins.mockSubagent = TrackedSubagent as never
    loader.builtins.mockModelSelection = TrackedModelSel as never

    await loader.root.update([
      {
        id: 'subagent',
        name: 'cordis:mockSubagent',
        config: {
          maxDepth: { __jsExpr: '1' },
          maxActiveSubagents: { __jsExpr: '2' },
        },
      },
      {
        id: 'subagent-model-selection-settings',
        name: 'cordis:mockModelSelection',
        config: {
          enabled: { __jsExpr: 'true' },
          allowedModels: { __jsExpr: '[{ provider: "strata-local", model: "qwen4-35b" }]' },
          defaultModel: { __jsExpr: '({ provider: "strata-local", model: "qwen4-35b" })' },
        },
      },
    ])
    await loader.await()

    const subSvc = ctx.get('mockSubagents' as never) as unknown as TrackedSubagent
    const selSvc = ctx.get('mockModelSelection' as never) as unknown as TrackedModelSel
    expect(subSvc.cfg.maxActiveSubagents.get()).toBe(2)
    expect(selSvc.cfg.defaultModel.get()).toEqual({ provider: 'strata-local', model: 'qwen4-35b' })
    expect(subagentMounts).toBe(1)
    expect(modelSelectionMounts).toBe(1)

    const outcomes: WebSubagentSyncOutcome[] = []
    const watcher = startWebSubagentConfigWatcher({
      ctx,
      dshHome: home,
      debounceMs: 30,
      onSync: outcome => { outcomes.push(outcome) },
    })

    try {
      // Simulate Web Settings saving via atomic write + rename.
      const webDir = join(home, 'profiles', 'web')
      const tmpFile = join(webDir, '.cordis.patch.yml.tmp')
      writeFileSync(tmpFile, `
- id: subagent
  config:
    maxDepth: 2
    maxActiveSubagents: 5
- id: subagent-model-selection-settings
  config:
    enabled: true
    allowedModels:
      - provider: strata
        model: qwen3.8-flash
      - provider: strata-local
        model: qwen4-35b
    defaultModel:
      provider: strata
      model: qwen3.8-flash
`, 'utf8')
      renameSync(tmpFile, join(webDir, 'cordis.patch.yml'))

      await vi.waitFor(() => {
        expect(outcomes).toHaveLength(1)
      }, { timeout: 1500 })

      // Same plugin instances (volatile-only update, zero remounts!).
      expect(subagentMounts).toBe(1)
      expect(modelSelectionMounts).toBe(1)
      expect(subSvc.cfg.maxDepth.get()).toBe(2)
      expect(subSvc.cfg.maxActiveSubagents.get()).toBe(5)
      expect(selSvc.cfg.defaultModel.get()).toEqual({ provider: 'strata', model: 'qwen3.8-flash' })
      expect(selSvc.cfg.allowedModels.get()).toHaveLength(2)
      expect(formatWebSubagentSyncToast(outcomes[0]!)).toBe(
        'Synced Web subagent settings (limit 5, depth 2 · default qwen3.8-flash)',
      )
    } finally {
      watcher.stop()
      await ctx.fiber.dispose()
    }
  })

  it('respects explicit TUI profile overrides and skips clobbering them', async () => {
    const home = makeHome(
      `- id: subagent\n  config:\n    maxActiveSubagents: 2\n`,
      `- id: subagent\n  config:\n    maxActiveSubagents: 9\n`,
    )
    const update = vi.fn(async () => {})
    const fakeCtx = {
      get: (name: string) => name === 'loader'
        ? { entries: () => [{ options: { id: 'subagent', config: { maxActiveSubagents: 9 } }, update }] }
        : undefined,
    } as unknown as Context

    const watcher = startWebSubagentConfigWatcher({ ctx: fakeCtx, dshHome: home })
    try {
      writeFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), `- id: subagent\n  config:\n    maxActiveSubagents: 4\n`, 'utf8')
      const outcome = await watcher.syncNow()
      expect(outcome.changed).toBe(false)
      expect(update).not.toHaveBeenCalled()
    } finally {
      watcher.stop()
    }
  })
})
