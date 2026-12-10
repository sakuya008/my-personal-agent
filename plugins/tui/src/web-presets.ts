/**
 * Web Agent Preset bridge for Captura TUI: loads the shipped Web presets (`standard`, `ptc`,
 * `minimal`, `cordis`), any extra preset bundles installed in `$DSH_HOME/profiles/web`, and any
 * custom presets or overrides saved in `$DSH_HOME/profiles/web/cordis.patch.yml`, then registers
 * them into `agentPresets` so TUI offers the exact same mode roster and default as Web.
 * @module my-personal-agent-tui/web-presets
 */

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import yaml from 'js-yaml'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { readWebRowConfig } from './web-config.ts'

/** Cordis plugin name. */
export const name = 'tui-web-presets'

/** Core registry this bridge populates. */
export const inject = ['agentPresets'] as const

const SHIPPED_WEB_PRESET_FILES = [
  'presets/standard.patch.yml',
  'presets/ptc.patch.yml',
  'presets/minimal.patch.yml',
  'presets/cordis.patch.yml',
] as const

const WORKSPACE_HYGIENE_PROMPT =
  'When creating files, reports, scripts, caches, or artifacts for a new standalone task in a ' +
  'general workspace directory (such as ~/Work), create a single descriptive subfolder inside the ' +
  'current workspace (e.g., `./<task-slug>/`) and keep all outputs and temporary files for that ' +
  'task inside it. Do not scatter loose files at the workspace root or create task folders ' +
  'directly in the user\'s home directory (`~`) unless the user explicitly asks to. When working ' +
  'inside an existing project repository, follow that project\'s directory structure instead.'

interface RawPatchRow {
  readonly id?: unknown
  readonly name?: unknown
  readonly disabled?: unknown
  readonly config?: unknown
  readonly insert?: unknown
}

/** One resolved preset entry paired with the package base URL that resolves its child plugins. */
export interface LoadedPresetEntry {
  readonly rowId: string
  readonly definition: PresetDefinition
  readonly baseUrl: string | undefined
}

const BUILTIN_PRESET_COPY_ZH: Record<string, { readonly name: string; readonly description: string }> = {
  standard: {
    name: '标准模式',
    description: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
  },
  ptc: {
    name: 'PTC 模式',
    description: '包含标准模式的所有能力，更适合批量调用工具并对结果筛选、整理、统计或汇总。',
  },
  minimal: {
    name: '极简模式',
    description: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比基础表现。',
  },
  cordis: {
    name: '创造模式',
    description: '用对话定制 Captura：编写插件添加功能或界面，或组合工具和提示词创建自定义模式。',
  },
}

const BUILTIN_PRESET_COPY_EN: Record<string, { readonly name: string; readonly description: string }> = {
  standard: {
    name: 'Standard mode',
    description: 'Work with code, files, and information with search, editing, terminal, and subagent tools.',
  },
  ptc: {
    name: 'PTC mode',
    description: 'Standard capabilities plus programmatic tool calling for batch filtering, organization, and aggregation.',
  },
  minimal: {
    name: 'Minimal mode',
    description: 'Persistent terminal, image reading, and context compaction for baseline testing and comparison.',
  },
  cordis: {
    name: 'Creator mode',
    description: 'Customize Captura through conversation: build plugins or compose your own preset mode.',
  },
}

/**
 * Determine whether preset display names should prefer Simplified Chinese, inheriting the Web
 * profile's `locale` setting before falling back to system `LANG` / `LC_ALL`.
 * @param dshHome - active `$DSH_HOME` root directory.
 * @returns `'zh'` or `'en'`.
 */
export function resolvePreferredLocale(dshHome: string): 'zh' | 'en' {
  const webLocale = readWebRowConfig<{ locale?: unknown; language?: unknown }>(dshHome, 'locale', {})
  const candidate = typeof webLocale.locale === 'string'
    ? webLocale.locale
    : (typeof webLocale.language === 'string' ? webLocale.language : (process.env.LC_ALL ?? process.env.LANG ?? ''))
  return candidate.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

/**
 * Resolve human-readable display name and description for a preset, matching Web's precedence:
 * explicit `preset.name` / `preset.description` first, then localized built-in copy, then `preset.id`.
 * @param preset - preset metadata from `agentPresets.list()`.
 * @param locale - preferred display language (`'zh'` or `'en'`).
 * @returns `{ label, description }`.
 */
export function resolvePresetDisplayMeta(
  preset: { readonly id: string; readonly name?: string; readonly description?: string },
  locale: 'zh' | 'en' = 'zh',
): { readonly label: string; readonly description: string } {
  const table = locale === 'zh' ? BUILTIN_PRESET_COPY_ZH : BUILTIN_PRESET_COPY_EN
  const builtin = table[preset.id]
  const label = typeof preset.name === 'string' && preset.name.trim() !== ''
    ? preset.name.trim()
    : (builtin?.name ?? preset.id)
  const description = typeof preset.description === 'string' && preset.description.trim() !== ''
    ? preset.description.trim()
    : (builtin?.description ?? '')
  return { label, description }
}

/**
 * Locate `@deepseek-ai/dsh-web-app/package.json` across both monorepo development and packaged
 * Linux releases without pulling Web UI packages into TUI's own dependency graph.
 * @param ctx - optional Cordis context whose `baseUrl` may sit in the CLI runtime.
 * @returns absolute filesystem path to `@deepseek-ai/dsh-web-app/package.json`, or `undefined`.
 */
export function resolveWebAppPackageJson(ctx?: Context): string | undefined {
  const bases: string[] = []
  if (typeof process.argv[1] === 'string' && process.argv[1] !== '') bases.push(process.argv[1])
  bases.push(import.meta.url)
  if (ctx?.baseUrl !== undefined && ctx.baseUrl.startsWith('file:')) bases.push(ctx.baseUrl)
  for (const base of bases) {
    try {
      return createRequire(base).resolve('@deepseek-ai/dsh-web-app/package.json')
    } catch {
      // Try next resolution base.
    }
  }
  const monorepoCandidate = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    '..',
    'packages',
    'bundle',
    'web-app',
    'package.json',
  )
  return existsSync(monorepoCandidate) ? monorepoCandidate : undefined
}

function flattenEntries(entries: readonly unknown[]): RawPatchRow[] {
  const flat: RawPatchRow[] = []
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue
    const row = entry as RawPatchRow
    if (Array.isArray(row.insert)) flat.push(...flattenEntries(row.insert))
    else flat.push(row)
  }
  return flat
}

function isPresetDefinition(value: unknown): value is PresetDefinition {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record.id === 'string' && record.id.trim() !== '' && Array.isArray(record.plugins)
}

/** YAML schema preserving Cordis `!!js` scalars as `{ __jsExpr }` without extra workspace deps. */
const JS_EXPR_YAML_SCHEMA = yaml.DEFAULT_SCHEMA.extend([
  new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    construct: (data: unknown) => ({ __jsExpr: typeof data === 'string' ? data : '' }),
  }),
])

function parsePatchFile(filePath: string): RawPatchRow[] {
  if (!existsSync(filePath)) return []
  const text = readFileSync(filePath, 'utf8')
  const parsed = yaml.load(text, { schema: JS_EXPR_YAML_SCHEMA })
  return Array.isArray(parsed) ? flattenEntries(parsed) : []
}

/**
 * Build standalone fallback presets (`standard` and `nosub`) composed exclusively of `@deepseek-ai/dsh-base`
 * plugins, used only when neither `@deepseek-ai/dsh-web-app` nor Web profile presets are present.
 * @returns fallback preset definitions that work on a pure `dsh-base` installation.
 */
export function buildStandaloneFallbackPresets(): LoadedPresetEntry[] {
  const planModeSection =
    'You are in plan mode. Explore first using non-mutating reads and searches. Do not edit or write files ' +
    'or carry out changes until the user approves your plan through exit_plan_mode or switches modes.'

  const corePlugins: PresetDefinition['plugins'] = [
    { id: 'agent-instructions', name: '@deepseek-ai/dsh-agent-instructions', config: { maxBytes: 65536 } },
    { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: { __jsExpr: "process.platform === 'win32'" } },
    { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: { __jsExpr: "process.platform !== 'win32'" } },
    { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' },
    { id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } },
    { id: 'tool-jobs', name: '@deepseek-ai/dsh-tool-jobs' },
    { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' },
    { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
    { id: 'command-goal', name: '@deepseek-ai/dsh-command-goal' },
    { id: 'tool-goal', name: '@deepseek-ai/dsh-tool-goal' },
    {
      id: 'planning',
      name: 'cordis:group',
      group: true,
      isolate: { planMode: true },
      config: [
        { id: 'plan-mode', name: '@deepseek-ai/dsh-plan-mode', config: { section: planModeSection } },
      ],
    },
    {
      id: 'compaction',
      name: 'cordis:group',
      group: true,
      isolate: { compaction: true, toolResultPruner: true },
      config: [
        { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
        { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
        {
          id: 'tool-result-pruner',
          name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
          config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
        },
      ],
    },
    { id: 'tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: true } },
    {
      id: 'tool-plugin-manager',
      name: '@deepseek-ai/dsh-plugin-manager/tools',
      disabled: { __jsExpr: "!ctx.get('profileContext')" },
    },
  ]

  const delegationGroup: PresetDefinition['plugins'][number] = {
    id: 'delegation',
    name: 'cordis:group',
    group: true,
    isolate: { workflowEngine: true },
    config: [
      { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control', config: { interrupt: false } },
      {
        id: 'tool-subagent',
        name: '@deepseek-ai/dsh-tool-subagent',
        config: { provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: true },
      },
      {
        id: 'tool-subagent-fork',
        name: '@deepseek-ai/dsh-tool-subagent',
        config: { provider: 'fork', toolName: 'subagent_fork' },
      },
      { id: 'workflow-ptc', name: '@deepseek-ai/dsh-workflow-ptc', config: { provider: 'spawn' } },
      { id: 'tool-workflow', name: '@deepseek-ai/dsh-tool-workflow' },
    ],
  }

  return [
    {
      rowId: 'preset-standard',
      baseUrl: undefined,
      definition: {
        id: 'standard',
        order: 1,
        plugins: [...corePlugins, delegationGroup],
      },
    },
    {
      rowId: 'preset-nosub',
      baseUrl: undefined,
      definition: {
        id: 'nosub',
        name: '标准模式（无子代理）',
        description: '处理代码、文件和资料，不启用子代理与工作流委派工具。',
        order: 2,
        plugins: [...corePlugins],
      },
    },
  ]
}

function extraWebBundlePatches(dshHome: string): { readonly filePath: string; readonly baseUrl: string }[] {
  const profilePkgPath = join(dshHome, 'profiles', 'web', 'package.json')
  if (!existsSync(profilePkgPath)) return []
  let bundles: unknown
  try {
    const pkg = JSON.parse(readFileSync(profilePkgPath, 'utf8')) as { dsh?: { profile?: { bundles?: unknown } } }
    bundles = pkg.dsh?.profile?.bundles
  } catch {
    return []
  }
  if (!Array.isArray(bundles)) return []
  const req = createRequire(profilePkgPath)
  const out: { readonly filePath: string; readonly baseUrl: string }[] = []
  for (const bundleName of bundles) {
    if (typeof bundleName !== 'string' || bundleName === '@deepseek-ai/dsh-base' || bundleName === '@deepseek-ai/dsh-web-app') {
      continue
    }
    try {
      const pkgPath = req.resolve(`${bundleName}/package.json`)
      const manifest = JSON.parse(readFileSync(pkgPath, 'utf8')) as { dsh?: { bundle?: { patch?: unknown } } }
      const rawPatch = manifest.dsh?.bundle?.patch
      const patches = typeof rawPatch === 'string'
        ? [rawPatch]
        : (Array.isArray(rawPatch) ? rawPatch.filter((item): item is string => typeof item === 'string') : [])
      const pkgDir = dirname(pkgPath)
      const baseUrl = pathToFileURL(pkgPath).href
      for (const rel of patches) {
        out.push({ filePath: resolve(pkgDir, rel), baseUrl })
      }
    } catch {
      // Uninstalled or unreadable third-party bundle: skip without blocking TUI startup.
    }
  }
  return out
}

/**
 * Parse every effective `@deepseek-ai/dsh-agent-preset` declaration from the shipped Web bundle,
 * any extra Web profile bundles, and `$DSH_HOME/profiles/web/cordis.patch.yml` in Cordis patch order.
 * @param options - resolved Web app package.json path and `$DSH_HOME` directory.
 * @returns active preset definitions with their resolution `baseUrl`.
 */
export function parseWebPresetDefinitions(options: {
  readonly webAppPackageJson?: string | undefined
  readonly dshHome: string
}): LoadedPresetEntry[] {
  const byRowId = new Map<string, { definition: PresetDefinition; disabled: boolean; baseUrl: string | undefined }>()
  const webBaseUrl = options.webAppPackageJson !== undefined
    ? pathToFileURL(options.webAppPackageJson).href
    : undefined

  const applyRows = (rows: readonly RawPatchRow[], sourceBaseUrl: string | undefined): void => {
    for (const row of rows) {
      const rowId = typeof row.id === 'string' && row.id !== '' ? row.id : undefined
      if (row.name === '@deepseek-ai/dsh-agent-preset' && rowId !== undefined) {
        if (isPresetDefinition(row.config)) {
          byRowId.set(rowId, {
            definition: row.config,
            disabled: row.disabled === true,
            baseUrl: sourceBaseUrl,
          })
        }
        continue
      }
      if (rowId !== undefined && byRowId.has(rowId)) {
        const existing = byRowId.get(rowId)!
        if (row.disabled === true) existing.disabled = true
        else if (row.disabled === false) existing.disabled = false
        if (typeof row.config === 'object' && row.config !== null && !Array.isArray(row.config)) {
          const merged = { ...existing.definition, ...(row.config as Record<string, unknown>) }
          if (isPresetDefinition(merged)) {
            existing.definition = merged
            if (sourceBaseUrl !== undefined) existing.baseUrl = sourceBaseUrl
          }
        }
      }
    }
  }

  // 1. Shipped built-in Web presets (`standard`, `ptc`, `minimal`, `cordis`).
  if (options.webAppPackageJson !== undefined) {
    const webAppDir = dirname(options.webAppPackageJson)
    for (const rel of SHIPPED_WEB_PRESET_FILES) {
      try {
        applyRows(parsePatchFile(join(webAppDir, rel)), webBaseUrl)
      } catch {
        // Ignore unreadable preset file so remaining presets still load.
      }
    }
  }

  // 2. Any additional preset bundles installed in `$DSH_HOME/profiles/web/package.json`.
  for (const extra of extraWebBundlePatches(options.dshHome)) {
    try {
      applyRows(parsePatchFile(extra.filePath), extra.baseUrl)
    } catch {
      // Ignore unreadable custom bundle patch.
    }
  }

  // 3. User customizations and overrides saved in `$DSH_HOME/profiles/web/cordis.patch.yml`.
  const webPatchPath = join(options.dshHome, 'profiles', 'web', 'cordis.patch.yml')
  try {
    applyRows(parsePatchFile(webPatchPath), webBaseUrl)
  } catch {
    // Malformed user patch: keep shipped presets available.
  }

  const result: LoadedPresetEntry[] = []
  const seenIds = new Set<string>()
  for (const [rowId, entry] of byRowId) {
    if (entry.disabled) continue
    if (seenIds.has(entry.definition.id)) continue
    seenIds.add(entry.definition.id)
    result.push({ rowId, definition: entry.definition, baseUrl: entry.baseUrl })
  }
  return result.length > 0 ? result : buildStandaloneFallbackPresets()
}

/**
 * Mount every Web-defined Agent preset into `ctx.agentPresets` and keep the TUI's workspace
 * hygiene note attached for non-`complete` personas.
 * @param ctx - Cordis plugin context with `agentPresets` available.
 */
export async function apply(ctx: Context): Promise<void> {
  ctx.inject(['systemPrompt'], (child) => {
    child.systemPrompt.section({
      name: 'tui:workspace-hygiene',
      order: child.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') + 1,
      text: WORKSPACE_HYGIENE_PROMPT,
    })
  })

  const dshHome = ctx.get('profileContext')?.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const webAppPackageJson = resolveWebAppPackageJson(ctx)
  const entries = parseWebPresetDefinitions({ webAppPackageJson, dshHome })
  const disposers: (() => Promise<void>)[] = []

  ctx.effect(() => async () => {
    for (const dispose of disposers.splice(0).reverse()) {
      await dispose().catch(() => {})
    }
  }, 'tui-web-presets.register')

  for (const entry of entries) {
    try {
      const registerCtx = entry.baseUrl !== undefined ? ctx.extend({ baseUrl: entry.baseUrl }) : ctx
      const unregister = await registerCtx.agentPresets.register(entry.definition)
      disposers.push(unregister)
    } catch (error: unknown) {
      ctx.logger.warn(`tui-web-presets: failed to register preset "${entry.definition.id}": ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
