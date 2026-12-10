/**
 * Live Web-to-TUI plugin sync. The Web profile is the single place where plugins are switched on,
 * installed, and tuned; this module keeps a running `cap` in step with it:
 *
 * - **Bundles.** The TUI profile's `dsh.profile.bundles` becomes its own bundles plus every Web
 *   bundle except Web-only ones and `exclude` entries in the sync state file. A bundle shipped with
 *   the installation is listed by name; a bundle installed into the Web profile (a third-party
 *   plugin) is also linked from `profiles/tui/node_modules` to the Web profile's copy and recorded
 *   as a `link:` dependency. The profile HMR plugin reconciles the TUI's Loader with the rewritten
 *   manifest, so bundles load and unload without restarting the terminal application.
 * - **Settings.** For every running TUI Loader entry whose id also has a Web patch row, volatile
 *   config fields take the Web values; other fields keep the TUI composition's values. Volatile
 *   updates are committed in place, so no plugin restarts. Rows the TUI profile patch configures
 *   itself keep their TUI values.
 *
 * Which bundles were added by sync is recorded in `profiles/tui/.captura-web-sync.json`, so bundles
 * the TUI profile lists on its own are never removed.
 * @module my-personal-agent-tui/plugin-sync
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { volatileEntries } from '@deepseek-ai/cosmokit'
import { hasProfileRowOverride, readPatchFileRowIds, readWebRowConfigs } from './web-config.ts'

/** Bundles that only make sense inside the Web server process. */
export const WEB_ONLY_BUNDLES: readonly string[] = ['@deepseek-ai/dsh-web-app']

/** Rows whose Web values another TUI watcher already applies with its own normalization. */
export const SEPARATELY_SYNCED_ROWS: readonly string[] = ['subagent', 'subagent-model-selection-settings', 'tui-app']

/** File in the TUI profile directory that records what sync manages. */
export const SYNC_STATE_FILE = '.captura-web-sync.json'

/** Sync bookkeeping persisted in {@link SYNC_STATE_FILE}. */
export interface SyncState {
  /** Bundles sync added to the TUI manifest; others in the manifest belong to the TUI profile. */
  readonly managedBundles: readonly string[]
  /** Third-party bundles sync linked, name to the Web profile directory the link points at. */
  readonly managedLinks: Readonly<Record<string, string>>
  /** Bundles the user keeps out of the TUI even when Web enables them. */
  readonly exclude: readonly string[]
}

/** Why a Web bundle is not loaded in the TUI. */
export type SkipReason = 'web-only' | 'excluded' | 'not-installed'

/** Inputs of {@link planBundles}, read from disk by the caller. */
export interface BundlePlanInput {
  readonly webBundles: readonly string[]
  readonly tuiBundles: readonly string[]
  readonly tuiDependencies: Readonly<Record<string, string>>
  readonly state: SyncState
  /** Whether the installation ships the package, so the TUI resolves it without a link. */
  readonly isShipped: (name: string) => boolean
  /** Real directory of the package inside the Web profile, when the Web profile installed it. */
  readonly webInstalledDir: (name: string) => string | undefined
}

/** The TUI manifest and links one sync pass should produce. */
export interface BundlePlan {
  readonly bundles: readonly string[]
  readonly dependencies: Readonly<Record<string, string>>
  readonly managedBundles: readonly string[]
  readonly managedLinks: Readonly<Record<string, string>>
  readonly added: readonly string[]
  readonly removed: readonly string[]
  readonly skipped: readonly { readonly name: string; readonly reason: SkipReason }[]
}

const EMPTY_STATE: SyncState = { managedBundles: [], managedLinks: {}, exclude: [] }

/**
 * Compute the TUI bundle list and link dependencies that mirror the Web profile.
 * @param input - both manifests, the previous sync state, and package lookups.
 * @returns the target manifest fields, the bookkeeping to persist, and what changed.
 */
export function planBundles(input: BundlePlanInput): BundlePlan {
  const previous = new Set(input.state.managedBundles)
  const own = input.tuiBundles.filter(name => !previous.has(name))
  const managed: string[] = []
  const links: Record<string, string> = {}
  const skipped: { name: string; reason: SkipReason }[] = []
  for (const name of input.webBundles) {
    if (own.includes(name) || managed.includes(name)) continue
    if (WEB_ONLY_BUNDLES.includes(name)) {
      skipped.push({ name, reason: 'web-only' })
      continue
    }
    if (input.state.exclude.includes(name)) {
      skipped.push({ name, reason: 'excluded' })
      continue
    }
    if (input.isShipped(name)) {
      managed.push(name)
      continue
    }
    const dir = input.webInstalledDir(name)
    if (dir === undefined) {
      skipped.push({ name, reason: 'not-installed' })
      continue
    }
    managed.push(name)
    links[name] = dir
  }
  const dependencies: Record<string, string> = { ...input.tuiDependencies }
  for (const [name, dir] of Object.entries(input.state.managedLinks)) {
    if (links[name] === undefined && dependencies[name] === `link:${dir}`) delete dependencies[name]
  }
  for (const [name, dir] of Object.entries(links)) dependencies[name] = `link:${dir}`
  const bundles = [...own, ...managed]
  return {
    bundles,
    dependencies,
    managedBundles: managed,
    managedLinks: links,
    added: bundles.filter(name => !input.tuiBundles.includes(name)),
    removed: input.tuiBundles.filter(name => !bundles.includes(name)),
    skipped,
  }
}

interface ProfileManifest {
  dependencies?: Record<string, string>
  dsh?: { profile?: { bundles?: string[] } & Record<string, unknown> } & Record<string, unknown>
  [key: string]: unknown
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return undefined
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.tmp.${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter((pair): pair is [string, string] => typeof pair[1] === 'string'))
}

/**
 * Read the sync state file, tolerating a missing or malformed file.
 * @param tuiDir - the TUI profile directory.
 * @returns the recorded state, or an empty state.
 */
export function readSyncState(tuiDir: string): SyncState {
  const raw = readJson<Record<string, unknown>>(join(tuiDir, SYNC_STATE_FILE))
  if (raw === undefined) return EMPTY_STATE
  return {
    managedBundles: stringArray(raw.managedBundles),
    managedLinks: stringRecord(raw.managedLinks),
    exclude: stringArray(raw.exclude),
  }
}

/**
 * Whether the installation running this process ships a package.
 * @param name - package name.
 * @returns true when the CLI entry point resolves the package's manifest.
 */
export function isShippedPackage(name: string): boolean {
  const base = process.argv[1]
  if (typeof base !== 'string' || base === '') return false
  try {
    createRequire(base).resolve(`${name}/package.json`)
    return true
  } catch {
    return false
  }
}

/**
 * Real directory of a package the Web profile installed.
 * @param webDir - the Web profile directory.
 * @param name - package name.
 * @returns the resolved directory, or undefined when the Web profile has no such package.
 */
export function webInstalledDir(webDir: string, name: string): string | undefined {
  const dir = join(webDir, 'node_modules', name)
  if (!existsSync(join(dir, 'package.json'))) return undefined
  try {
    return realpathSync(dir)
  } catch {
    return undefined
  }
}

function ensureLink(tuiDir: string, name: string, target: string): void {
  const link = join(tuiDir, 'node_modules', name)
  mkdirSync(dirname(link), { recursive: true })
  try {
    if (lstatSync(link).isSymbolicLink() && resolve(dirname(link), readlinkSync(link)) === target) return
    // A different link or a stale entry is replaced; a real directory is left for the user.
    if (!lstatSync(link).isSymbolicLink()) return
    rmSync(link, { force: true })
  } catch {
    // No entry yet.
  }
  symlinkSync(target, link, 'dir')
}

function removeLink(tuiDir: string, name: string, target: string): void {
  const link = join(tuiDir, 'node_modules', name)
  try {
    if (lstatSync(link).isSymbolicLink() && resolve(dirname(link), readlinkSync(link)) === target) rmSync(link, { force: true })
  } catch {
    // Already gone.
  }
}

/** What one bundle sync pass did. */
export interface BundleSyncResult {
  readonly changed: boolean
  readonly plan: BundlePlan
}

/**
 * Mirror the Web profile's bundles into the TUI profile manifest. Links are created before the
 * manifest names their packages; links of dropped bundles are removed only by a pass that runs
 * before the Loader could have loaded them (`removeStaleLinks`), so a running disposal never loses
 * its package files.
 * @param dshHome - active `$DSH_HOME`.
 * @param options - package lookups (defaults read the installation and the Web profile) and link cleanup.
 * @returns the plan and whether the manifest changed; unchanged when either manifest is unreadable.
 */
export function syncBundles(dshHome: string, options: {
  readonly isShipped?: (name: string) => boolean
  readonly removeStaleLinks?: boolean
} = {}): BundleSyncResult | undefined {
  const webDir = join(dshHome, 'profiles', 'web')
  const tuiDir = join(dshHome, 'profiles', 'tui')
  const web = readJson<ProfileManifest>(join(webDir, 'package.json'))
  const tui = readJson<ProfileManifest>(join(tuiDir, 'package.json'))
  if (web === undefined || tui === undefined) return undefined
  const state = readSyncState(tuiDir)
  const tuiBundles = stringArray(tui.dsh?.profile?.bundles)
  const plan = planBundles({
    webBundles: stringArray(web.dsh?.profile?.bundles),
    tuiBundles,
    tuiDependencies: stringRecord(tui.dependencies),
    state,
    isShipped: options.isShipped ?? isShippedPackage,
    webInstalledDir: name => webInstalledDir(webDir, name),
  })
  for (const [name, dir] of Object.entries(plan.managedLinks)) ensureLink(tuiDir, name, dir)
  const changed = JSON.stringify(tuiBundles) !== JSON.stringify(plan.bundles)
    || JSON.stringify(stringRecord(tui.dependencies)) !== JSON.stringify(plan.dependencies)
  if (changed) {
    const next: ProfileManifest = {
      ...tui,
      dependencies: { ...plan.dependencies },
      dsh: { ...tui.dsh, profile: { ...tui.dsh?.profile, bundles: [...plan.bundles] } },
    }
    writeJsonAtomic(join(tuiDir, 'package.json'), next)
  }
  // A dropped link is removed only once the manifest the Loader started from no longer named its
  // bundle; until then a running disposal may still read the package.
  const stale = Object.entries(state.managedLinks).filter(([name, dir]) => plan.managedLinks[name] !== dir)
  const removable = options.removeStaleLinks === true ? stale.filter(([name]) => !tuiBundles.includes(name)) : []
  for (const [name, dir] of removable) removeLink(tuiDir, name, dir)
  const keptStale = Object.fromEntries(stale.filter(pair => !removable.includes(pair)))
  const nextState: SyncState = {
    managedBundles: plan.managedBundles,
    managedLinks: { ...keptStale, ...plan.managedLinks },
    exclude: state.exclude,
  }
  if (JSON.stringify(nextState) !== JSON.stringify(state) || !existsSync(join(tuiDir, SYNC_STATE_FILE))) {
    writeJsonAtomic(join(tuiDir, SYNC_STATE_FILE), nextState)
  }
  return { changed, plan }
}

// ── Settings ───────────────────────────────────────────────────────────────────

/** The parts of a Loader entry the settings sync reads and writes. */
export interface SyncEntry {
  readonly options: { readonly id?: string; readonly config?: unknown; readonly disabled?: unknown }
  readonly fiber?: { readonly state?: number; readonly effectiveConfig?: unknown } | undefined
  update(options: { readonly config: Record<string, unknown> }): Promise<void>
}

/** `FiberState.ACTIVE` and `FiberState.FAILED`; a const enum cannot be imported across packages. */
const FIBER_ACTIVE = 2
const FIBER_FAILED = 3

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  if ('__jsExpr' in value) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function getPath(value: unknown, path: readonly (string | number)[]): unknown {
  let current = value
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined
    current = (current as Record<string | number, unknown>)[key]
  }
  return current
}

function setPath(target: Record<string, unknown>, path: readonly (string | number)[], value: unknown): void {
  let current: Record<string | number, unknown> = target
  for (const key of path.slice(0, -1)) {
    const next = current[key]
    if (!isPlainRecord(next)) current[key] = {}
    current = current[key] as Record<string | number, unknown>
  }
  current[path[path.length - 1]!] = value
}

/** Baseline raw configs captured before sync first wrote an entry, keyed by row id. */
export type SettingsBaselines = Map<string, Record<string, unknown>>

/**
 * Apply Web volatile values to matching running entries.
 * @param entries - the TUI Loader's entries.
 * @param webConfigs - Web row id to plain config.
 * @param baselines - TUI composition configs from before the first sync write; filled on first use.
 * @param skip - row ids left alone (TUI overrides and separately synced rows).
 * @returns ids of the entries that were updated.
 */
export async function syncSettings(
  entries: Iterable<SyncEntry>,
  webConfigs: ReadonlyMap<string, Record<string, unknown>>,
  baselines: SettingsBaselines,
  skip: (id: string) => boolean,
): Promise<string[]> {
  const updated: string[] = []
  for (const entry of entries) {
    const id = entry.options.id
    if (id === undefined || entry.options.disabled === true || skip(id)) continue
    if (!webConfigs.has(id) && !baselines.has(id)) continue
    const fiber = entry.fiber
    if (fiber?.state !== FIBER_ACTIVE) continue
    const raw = entry.options.config
    // A root `!!js` config is composed as a whole; replacing it field by field would drop the expression.
    if (raw !== undefined && !isPlainRecord(raw)) continue
    const paths = volatileEntries(fiber.effectiveConfig).map(({ path }) => path)
    if (paths.length === 0) continue
    let baseline = baselines.get(id)
    if (baseline === undefined) {
      baseline = structuredClone(raw ?? {})
      baselines.set(id, baseline)
    }
    const web = webConfigs.get(id) ?? {}
    const next = structuredClone(baseline)
    for (const path of paths) {
      const value = getPath(web, path)
      if (value !== undefined) setPath(next, path, structuredClone(value))
    }
    if (JSON.stringify(next) === JSON.stringify(raw ?? {})) continue
    await entry.update({ config: next })
    updated.push(id)
  }
  return updated
}

// ── Watcher ────────────────────────────────────────────────────────────────────

/** One reportable sync event for the TUI footer. */
export type PluginSyncEvent =
  | { readonly kind: 'bundles'; readonly added: readonly string[]; readonly removed: readonly string[] }
  | { readonly kind: 'settings'; readonly ids: readonly string[] }
  | { readonly kind: 'load-failed'; readonly names: readonly string[] }
  | { readonly kind: 'skipped'; readonly names: readonly string[] }

/** Short display name of a package for footer text. */
export function displayName(name: string): string {
  return name.replace(/^@deepseek-ai\/dsh-(experimental-)?/, '')
}

/**
 * Format one sync event as a footer toast.
 * @param event - the event.
 * @returns one line of text.
 */
export function formatPluginSyncToast(event: PluginSyncEvent): string {
  const list = (names: readonly string[]): string => {
    const shown = names.slice(0, 3).map(displayName).join(', ')
    return names.length > 3 ? `${shown} +${names.length - 3}` : shown
  }
  switch (event.kind) {
    case 'bundles': {
      const parts = [...event.added.length > 0 ? [`+${list(event.added)}`] : [], ...event.removed.length > 0 ? [`−${list(event.removed)}`] : []]
      return `Synced Web plugins (${parts.join(' · ')})`
    }
    case 'settings':
      return `Synced Web settings (${list(event.ids)})`
    case 'load-failed':
      return `Web plugin could not load in TUI: ${list(event.names)}`
    case 'skipped':
      return `Web plugin not available in TUI (not installed): ${list(event.names)}`
  }
}

// Captured at module evaluation, outside any HMR transaction, so later calls never count as nested.
const outsideTransactions = AsyncLocalStorage.snapshot()

interface HmrLike {
  runExclusive<T>(operation: () => Promise<T>): Promise<T>
}

interface LoaderLike {
  entries(): Iterable<SyncEntry>
  await?(): Promise<void>
}

/** Handle returned by {@link startWebPluginSync}. */
export interface WebPluginSync {
  /** Run one bundle pass and one settings pass now. */
  syncNow(): Promise<void>
  /** Stop watching and cancel scheduled passes. */
  stop(): void
}

function bundlePackageDir(name: string, links: Readonly<Record<string, string>>): string | undefined {
  if (links[name] !== undefined) return links[name]
  const base = process.argv[1]
  if (typeof base !== 'string' || base === '') return undefined
  try {
    return dirname(createRequire(base).resolve(`${name}/package.json`))
  } catch {
    return undefined
  }
}

/**
 * Row ids a bundle declares in its patch.
 * @param dir - the bundle package directory.
 * @returns declared row ids; empty when the package declares no bundle patch.
 */
export function bundleRowIds(dir: string): string[] {
  const manifest = readJson<{ dsh?: { bundle?: { patch?: unknown } } }>(join(dir, 'package.json'))
  const patch = manifest?.dsh?.bundle?.patch
  return typeof patch === 'string' ? readPatchFileRowIds(join(dir, patch)) : []
}

/**
 * Watch the Web profile and keep the running TUI's bundles and settings in step with it.
 * @param options - context, `$DSH_HOME`, report callback, and timing for tests.
 * @returns the sync handle; the first pass runs immediately.
 */
export function startWebPluginSync(options: {
  readonly ctx: Context
  readonly dshHome: string
  readonly onEvent?: (event: PluginSyncEvent) => void
  readonly debounceMs?: number
  /** Delays after a bundle change at which settings are re-applied and loading is checked. */
  readonly settleMs?: readonly number[]
  /** Period of the settings pass that restores values a profile reconciliation reset. */
  readonly sweepMs?: number
  readonly isShipped?: (name: string) => boolean
}): WebPluginSync {
  const { ctx, dshHome, onEvent, debounceMs = 150, settleMs = [2500, 6000], sweepMs = 15_000 } = options
  const webDir = join(dshHome, 'profiles', 'web')
  const baselines: SettingsBaselines = new Map()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let stopped = false
  let watcher: FSWatcher | undefined
  let running: Promise<void> | undefined
  let rerun = false
  let lastSkipped = ''
  let firstPass = true

  const report = (event: PluginSyncEvent): void => {
    if (!stopped) onEvent?.(event)
  }
  const loader = (): LoaderLike | undefined => (ctx as unknown as { get(name: string): unknown }).get('loader') as LoaderLike | undefined
  const hmr = (): HmrLike | undefined => {
    const direct = (ctx as unknown as { get(name: string): unknown }).get('hmr') as HmrLike | undefined
    if (direct !== undefined) return direct
    // The service may be scoped to the HMR row's own context.
    for (const entry of loader()?.entries() ?? []) {
      if (entry.options.id !== 'hmr') continue
      const fiberCtx = (entry.fiber as { ctx?: { get?(name: string): unknown } } | undefined)?.ctx
      return fiberCtx?.get?.('hmr') as HmrLike | undefined
    }
    return undefined
  }

  const later = (ms: number, run: () => void): void => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      if (!stopped) run()
    }, ms)
    timer.unref?.()
    timers.add(timer)
  }

  const settingsPass = async (): Promise<void> => {
    const current = loader()
    if (current === undefined) return
    const webConfigs = readWebRowConfigs(dshHome)
    const overrides = new Map<string, boolean>()
    const skip = (id: string): boolean => {
      if (SEPARATELY_SYNCED_ROWS.includes(id)) return true
      let value = overrides.get(id)
      if (value === undefined) {
        value = hasProfileRowOverride(dshHome, 'tui', id)
        overrides.set(id, value)
      }
      return value
    }
    const apply = (): Promise<string[]> => syncSettings([...current.entries()], webConfigs, baselines, skip)
    const service = hmr()
    // Settings writes queue behind profile reconciliation so both never update one entry at once.
    const ids = service === undefined
      ? await apply()
      : await outsideTransactions(() => service.runExclusive(apply))
    if (ids.length > 0) report({ kind: 'settings', ids })
  }

  const checkLoaded = (names: readonly string[], links: Readonly<Record<string, string>>): void => {
    const byId = new Map([...loader()?.entries() ?? []].flatMap(entry => entry.options.id === undefined ? [] : [[entry.options.id, entry] as const]))
    const failed = names.filter((name) => {
      const dir = bundlePackageDir(name, links)
      const ids = dir === undefined ? [] : bundleRowIds(dir)
      return ids.some((id) => {
        const entry = byId.get(id)
        return entry === undefined || entry.fiber?.state === FIBER_FAILED
      })
    })
    if (failed.length > 0) report({ kind: 'load-failed', names: failed })
  }

  const pass = async (): Promise<void> => {
    const result = syncBundles(dshHome, { ...options.isShipped === undefined ? {} : { isShipped: options.isShipped }, removeStaleLinks: firstPass })
    firstPass = false
    if (result !== undefined) {
      const missing = result.plan.skipped.filter(item => item.reason === 'not-installed').map(item => item.name)
      const key = missing.join('\n')
      if (key !== lastSkipped && missing.length > 0) report({ kind: 'skipped', names: missing })
      lastSkipped = key
      if (result.changed) {
        report({ kind: 'bundles', added: result.plan.added, removed: result.plan.removed })
        // The HMR watcher applies the manifest; settings of newly loaded rows follow once it settles.
        for (const ms of settleMs) later(ms, () => { void settingsPass().catch(() => {}) })
        const added = result.plan.added
        if (added.length > 0) later(settleMs[settleMs.length - 1] ?? 0, () => { checkLoaded(added, result.plan.managedLinks) })
      }
    }
    await settingsPass()
  }

  const syncNow = async (): Promise<void> => {
    if (stopped) return
    if (running !== undefined) {
      rerun = true
      return await running
    }
    running = (async () => {
      do {
        rerun = false
        try {
          await pass()
        } catch {
          // A half-written file is retried on the next change or sweep.
        }
      } while (rerun && !stopped)
    })()
    try {
      await running
    } finally {
      running = undefined
    }
  }

  let debounce: ReturnType<typeof setTimeout> | undefined
  const schedule = (): void => {
    if (stopped) return
    if (debounce !== undefined) clearTimeout(debounce)
    debounce = setTimeout(() => {
      debounce = undefined
      void syncNow()
    }, debounceMs)
  }

  if (existsSync(webDir)) {
    try {
      watcher = watch(webDir, (_event, filename) => {
        const name = filename === null || filename === undefined ? '' : String(filename)
        if (name === '' || name.includes('package.json') || name.includes('cordis.patch.yml')) schedule()
      })
      watcher.on('error', () => {
        // Directory replacement; the sweep keeps settings in step until the next start.
      })
    } catch {
      // Watching unavailable; the sweep still applies settings.
    }
  }
  const sweep = setInterval(() => { void settingsPass().catch(() => {}) }, sweepMs)
  sweep.unref?.()
  void syncNow()

  return {
    syncNow,
    stop(): void {
      stopped = true
      clearInterval(sweep)
      if (debounce !== undefined) clearTimeout(debounce)
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      watcher?.close()
      watcher = undefined
    },
  }
}
