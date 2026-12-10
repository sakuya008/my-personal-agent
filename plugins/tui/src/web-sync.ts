/**
 * Live hot-sync watcher for Web subagent settings (`subagent` concurrency/depth limits and
 * `subagent-model-selection-settings` model routing policy). Watches `$DSH_HOME/profiles/web`
 * (directory-level so atomic renames are always observed) and applies volatile-only Cordis
 * config updates in place without restarting plugins or interrupting active conversations.
 * @module my-personal-agent-tui/web-sync
 */

import { existsSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { hasProfileRowOverride, readWebRowConfig } from './web-config.ts'

interface LoaderEntryLike {
  readonly options: {
    readonly id?: string
    readonly config?: unknown
  }
  update(options: { readonly config: Record<string, unknown> }): Promise<void>
}

interface LoaderLike {
  entries(): Iterable<LoaderEntryLike>
}

/** Normalized volatile-only config for `@deepseek-ai/dsh-subagent`. */
export interface SubagentVolatileConfig {
  readonly maxDepth?: number
  readonly maxActiveSubagents?: number
}

/** One normalized `{ provider, model }` route entry. */
export interface SubagentModelRouteConfig {
  readonly provider: string
  readonly model: string
}

/** Normalized volatile-only config for `@deepseek-ai/dsh-tool-subagent/model-selection-settings`. */
export interface SubagentModelSelectionVolatileConfig {
  readonly enabled: boolean
  readonly allowedModels: readonly SubagentModelRouteConfig[]
  readonly defaultModel?: SubagentModelRouteConfig
}

/** Result of one sync pass reporting which settings changed. */
export interface WebSubagentSyncOutcome {
  readonly changed: boolean
  readonly subagentChanged: boolean
  readonly modelSelectionChanged: boolean
  readonly subagentConfig?: SubagentVolatileConfig
  readonly modelSelectionConfig?: SubagentModelSelectionVolatileConfig
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  if ('__jsExpr' in value) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function parseRoute(value: unknown): SubagentModelRouteConfig | undefined {
  if (!isPlainRecord(value)) return undefined
  if (typeof value.provider !== 'string' || value.provider.trim() === '') return undefined
  if (typeof value.model !== 'string' || value.model.trim() === '') return undefined
  return { provider: value.provider.trim(), model: value.model.trim() }
}

/** Read and normalize Web's `subagent` volatile fields (`maxDepth`, `maxActiveSubagents`). */
export function readNormalizedWebSubagentConfig(dshHome: string): SubagentVolatileConfig {
  const raw = readWebRowConfig<Record<string, unknown>>(dshHome, 'subagent', {})
  const out: { maxDepth?: number; maxActiveSubagents?: number } = {}
  if (typeof raw.maxDepth === 'number' && Number.isInteger(raw.maxDepth) && raw.maxDepth >= 0) {
    out.maxDepth = raw.maxDepth
  }
  if (typeof raw.maxActiveSubagents === 'number' && Number.isInteger(raw.maxActiveSubagents) && raw.maxActiveSubagents >= 1) {
    out.maxActiveSubagents = raw.maxActiveSubagents
  }
  return out
}

/** Read and normalize Web's `subagent-model-selection-settings` volatile fields. */
export function readNormalizedWebSubagentModelSelectionConfig(dshHome: string): SubagentModelSelectionVolatileConfig {
  const raw = readWebRowConfig<Record<string, unknown>>(dshHome, 'subagent-model-selection-settings', {})
  const enabled = raw.enabled === true
  const allowedModels: SubagentModelRouteConfig[] = []
  if (Array.isArray(raw.allowedModels)) {
    for (const item of raw.allowedModels) {
      const route = parseRoute(item)
      if (route !== undefined) allowedModels.push(route)
    }
  }
  const defaultModel = parseRoute(raw.defaultModel)
  return {
    enabled,
    allowedModels,
    ...(defaultModel === undefined ? {} : { defaultModel }),
  }
}

function findEntry(ctx: Context, rowId: string): LoaderEntryLike | undefined {
  const loader = (ctx as unknown as { get(name: string): unknown }).get('loader') as LoaderLike | undefined
  if (loader === undefined) return undefined
  for (const entry of loader.entries()) {
    if (entry.options.id === rowId) return entry
  }
  return undefined
}

async function applyVolatileEntryConfig(entry: LoaderEntryLike | undefined, nextConfig: Record<string, unknown>): Promise<boolean> {
  if (entry === undefined) return false
  // Guard against remounting entries whose root `config` is a raw `!!js` expression rather than per-field expressions.
  if (entry.options.config !== undefined && !isPlainRecord(entry.options.config)) return false
  await entry.update({ config: nextConfig })
  return true
}

/** Format a compact footer toast summarizing hot-synced Web subagent settings. */
export function formatWebSubagentSyncToast(outcome: WebSubagentSyncOutcome): string {
  const parts: string[] = []
  if (outcome.subagentChanged && outcome.subagentConfig !== undefined) {
    const limit = outcome.subagentConfig.maxActiveSubagents
    const depth = outcome.subagentConfig.maxDepth
    const details: string[] = []
    if (limit !== undefined) details.push(`limit ${limit}`)
    if (depth !== undefined) details.push(`depth ${depth}`)
    parts.push(details.length > 0 ? details.join(', ') : 'limits reset')
  }
  if (outcome.modelSelectionChanged && outcome.modelSelectionConfig !== undefined) {
    const def = outcome.modelSelectionConfig.defaultModel
    if (def !== undefined) parts.push(`default ${def.model}`)
    else parts.push(outcome.modelSelectionConfig.enabled ? 'model selection on' : 'inherit parent model')
  }
  return parts.length > 0
    ? `Synced Web subagent settings (${parts.join(' · ')})`
    : 'Synced Web subagent settings'
}

/** Handle returned by {@link startWebSubagentConfigWatcher}. */
export interface WebSubagentConfigWatcher {
  /** Manually trigger one sync pass (useful in tests). */
  syncNow(): Promise<WebSubagentSyncOutcome>
  /** Stop watching and clear pending debounce timers. */
  stop(): void
}

/**
 * Watch `$DSH_HOME/profiles/web/cordis.patch.yml` and hot-apply changes to `subagent` and
 * `subagent-model-selection-settings` into the running Cordis tree without restarting plugins.
 */
export function startWebSubagentConfigWatcher(options: {
  readonly ctx: Context
  readonly dshHome: string
  readonly debounceMs?: number
  readonly onSync?: (outcome: WebSubagentSyncOutcome) => void
}): WebSubagentConfigWatcher {
  const { ctx, dshHome, debounceMs = 120, onSync } = options
  const webDir = join(dshHome, 'profiles', 'web')

  let lastSubagentJson = JSON.stringify(readNormalizedWebSubagentConfig(dshHome))
  let lastModelSelJson = JSON.stringify(readNormalizedWebSubagentModelSelectionConfig(dshHome))
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let watcher: FSWatcher | undefined
  let inFlight: Promise<WebSubagentSyncOutcome> | undefined

  const syncNow = async (): Promise<WebSubagentSyncOutcome> => {
    if (stopped) return { changed: false, subagentChanged: false, modelSelectionChanged: false }
    if (inFlight !== undefined) return await inFlight
    const task = (async (): Promise<WebSubagentSyncOutcome> => {
      let subagentChanged = false
      let modelSelectionChanged = false
      let subagentConfig: SubagentVolatileConfig | undefined
      let modelSelectionConfig: SubagentModelSelectionVolatileConfig | undefined

      if (!hasProfileRowOverride(dshHome, 'tui', 'subagent')) {
        const nextSub = readNormalizedWebSubagentConfig(dshHome)
        const nextJson = JSON.stringify(nextSub)
        if (nextJson !== lastSubagentJson) {
          const applied = await applyVolatileEntryConfig(findEntry(ctx, 'subagent'), {
            maxDepth: nextSub.maxDepth,
            maxActiveSubagents: nextSub.maxActiveSubagents,
          })
          if (applied) {
            lastSubagentJson = nextJson
            subagentChanged = true
            subagentConfig = nextSub
          }
        }
      }

      if (!hasProfileRowOverride(dshHome, 'tui', 'subagent-model-selection-settings')) {
        const nextSel = readNormalizedWebSubagentModelSelectionConfig(dshHome)
        const nextJson = JSON.stringify(nextSel)
        if (nextJson !== lastModelSelJson) {
          const applied = await applyVolatileEntryConfig(findEntry(ctx, 'subagent-model-selection-settings'), {
            enabled: nextSel.enabled,
            allowedModels: nextSel.allowedModels,
            defaultModel: nextSel.defaultModel,
          })
          if (applied) {
            lastModelSelJson = nextJson
            modelSelectionChanged = true
            modelSelectionConfig = nextSel
          }
        }
      }

      const outcome: WebSubagentSyncOutcome = {
        changed: subagentChanged || modelSelectionChanged,
        subagentChanged,
        modelSelectionChanged,
        ...(subagentConfig === undefined ? {} : { subagentConfig }),
        ...(modelSelectionConfig === undefined ? {} : { modelSelectionConfig }),
      }
      if (outcome.changed && !stopped) onSync?.(outcome)
      return outcome
    })()
    inFlight = task
    try {
      return await task
    } finally {
      if (inFlight === task) inFlight = undefined
    }
  }

  const scheduleSync = (): void => {
    if (stopped) return
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void syncNow().catch(() => {
        // Best-effort hot-sync; transient partial YAML writes are retried on the next fs event.
      })
    }, debounceMs)
  }

  if (existsSync(webDir)) {
    try {
      watcher = watch(webDir, (_eventType, filename) => {
        if (filename !== null && filename !== undefined && !String(filename).includes('cordis.patch.yml')) return
        scheduleSync()
      })
      watcher.on('error', () => {
        // Ignore transient watcher errors on directory replacement.
      })
    } catch {
      // Directory watching unavailable; startup values still apply.
    }
  }

  return {
    syncNow,
    stop(): void {
      stopped = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      watcher?.close()
      watcher = undefined
    },
  }
}
