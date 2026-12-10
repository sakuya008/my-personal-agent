/**
 * Shared configuration reader: lets the TUI bundle inherit model routes (`llm-pi-ai`), default
 * model selection (`agent-default-model`), MCP servers (`mcp-manager` and standalone
 * `@deepseek-ai/dsh-mcp-manager/server` rows), and Agent preset registry defaults
 * (`agent-preset-registry`) from `$DSH_HOME/profiles/web/cordis.patch.yml` so changes made in the
 * Web Settings UI automatically take effect in `cap` without duplicating config.
 * @module my-personal-agent-tui/web-config
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import yaml from 'js-yaml'

/** Sentinel wrapper for `!!js` scalar tags so raw JS expressions are never mistaken for data strings. */
class JsTagValue {
  constructor(readonly source: string) {}
}

/** Tolerate `!!js` scalar tags in sibling profile patches without executing arbitrary code. */
const SAFE_PATCH_SCHEMA = yaml.DEFAULT_SCHEMA.extend([
  new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    construct: (data: unknown) => new JsTagValue(typeof data === 'string' ? data : ''),
  }),
])

interface PatchRow {
  readonly id?: unknown
  readonly name?: unknown
  readonly disabled?: unknown
  readonly config?: unknown
  readonly insert?: unknown
}

function stripJsTags(value: unknown): unknown {
  if (value instanceof JsTagValue) return undefined
  if (Array.isArray(value)) return value.map(stripJsTags).filter(item => item !== undefined)
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      const cleaned = stripJsTags(v)
      if (cleaned !== undefined) out[k] = cleaned
    }
    return out
  }
  return value
}

function flattenPatchRows(entries: readonly unknown[]): PatchRow[] {
  const flat: PatchRow[] = []
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue
    const row = entry as PatchRow
    if (Array.isArray(row.insert)) {
      flat.push(...flattenPatchRows(row.insert))
    } else {
      flat.push(row)
    }
  }
  return flat
}

function readProfilePatchRows(dshHome: string, profileName: string): PatchRow[] {
  const file = join(dshHome, 'profiles', profileName, 'cordis.patch.yml')
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  try {
    const parsed = yaml.load(text, { schema: SAFE_PATCH_SCHEMA })
    if (!Array.isArray(parsed)) return []
    return flattenPatchRows(parsed)
  } catch {
    return []
  }
}

function readWebPatchRows(dshHome: string): PatchRow[] {
  return readProfilePatchRows(dshHome, 'web')
}

/**
 * Check whether `$DSH_HOME/profiles/<profileName>/cordis.patch.yml` explicitly configures `rowId`
 * (so live Web-to-TUI hot-sync never clobbers a TUI-specific override).
 * @param dshHome - active `$DSH_HOME` root directory.
 * @param profileName - profile directory name (e.g. `'tui'`).
 * @param rowId - Cordis loader row id.
 * @returns `true` when the profile patch has a non-disabled config entry for `rowId`.
 */
export function hasProfileRowOverride(dshHome: string, profileName: string, rowId: string): boolean {
  const rows = readProfilePatchRows(dshHome, profileName)
  let hasConfig = false
  let disabled = false
  for (const row of rows) {
    if (row.id !== rowId) continue
    if (row.disabled === true) {
      disabled = true
      continue
    }
    if (row.disabled === false) disabled = false
    if (row.config !== undefined) hasConfig = true
  }
  return !disabled && hasConfig
}

/**
 * Read the last effective `config` written for `rowId` in `$DSH_HOME/profiles/web/cordis.patch.yml`,
 * respecting `- insert:` blocks, `disabled: true`, and stripping unevaluated `!!js` expressions.
 * @param dshHome - active `$DSH_HOME` root directory.
 * @param rowId - Cordis loader row id (e.g. `'llm-pi-ai'`, `'agent-default-model'`, `'mcp-manager'`).
 * @param fallback - value returned when the Web profile has no active override for `rowId`.
 * @returns the inherited config object, or `fallback`.
 */
export function readWebRowConfig<T>(dshHome: string, rowId: string, fallback: T): T {
  const rows = readWebPatchRows(dshHome)
  let found: unknown = undefined
  let disabled = false
  for (const row of rows) {
    if (row.id !== rowId) continue
    if (row.disabled === true) {
      disabled = true
      continue
    }
    if (row.disabled === false) disabled = false
    if (row.config !== undefined) {
      const cleaned = stripJsTags(row.config)
      if (cleaned !== undefined) found = cleaned
    }
  }
  if (disabled || found === undefined) return fallback
  return found as T
}

/**
 * Read the last effective `config` of every row in `$DSH_HOME/profiles/web/cordis.patch.yml`, with the
 * same rules as {@link readWebRowConfig}: `- insert:` blocks are flattened, a `disabled: true` row
 * drops its config, and unevaluated `!!js` expressions are stripped.
 * @param dshHome - active `$DSH_HOME` root directory.
 * @returns row id to plain config object; rows without an object config are omitted.
 */
export function readWebRowConfigs(dshHome: string): Map<string, Record<string, unknown>> {
  const found = new Map<string, Record<string, unknown>>()
  const disabled = new Set<string>()
  for (const row of readWebPatchRows(dshHome)) {
    if (typeof row.id !== 'string') continue
    if (row.disabled === true) {
      disabled.add(row.id)
      continue
    }
    if (row.disabled === false) disabled.delete(row.id)
    if (row.config === undefined) continue
    const cleaned = stripJsTags(row.config)
    if (typeof cleaned === 'object' && cleaned !== null && !Array.isArray(cleaned)) {
      found.set(row.id, cleaned as Record<string, unknown>)
    }
  }
  for (const id of disabled) found.delete(id)
  return found
}

/**
 * Read the row ids a bundle patch file declares, including rows inside `- insert:` blocks.
 * @param file - absolute path of a bundle's `cordis.patch.yml`.
 * @returns the declared row ids in file order; empty when the file is missing or unreadable.
 */
export function readPatchFileRowIds(file: string): string[] {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  try {
    const parsed = yaml.load(text, { schema: SAFE_PATCH_SCHEMA })
    if (!Array.isArray(parsed)) return []
    return flattenPatchRows(parsed).flatMap(row => typeof row.id === 'string' ? [row.id] : [])
  } catch {
    return []
  }
}

/**
 * Read MCP manager configuration from `$DSH_HOME/profiles/web/cordis.patch.yml`, merging both
 * `mcp-manager.config.servers` and standalone `@deepseek-ai/dsh-mcp-manager/server` rows.
 * @param dshHome - active `$DSH_HOME` root directory.
 * @returns merged `{ servers }` object suitable for `mcp-manager` config.
 */
export function readWebMcpConfig(dshHome: string): { readonly servers?: Record<string, unknown> } {
  const base = readWebRowConfig<{ readonly servers?: Record<string, unknown> }>(dshHome, 'mcp-manager', {})
  const servers: Record<string, unknown> = { ...(base.servers ?? {}) }
  const rows = readWebPatchRows(dshHome)
  const standalone = new Map<string, { config?: Record<string, unknown> | undefined; disabled: boolean }>()
  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id : undefined
    if (row.name === '@deepseek-ai/dsh-mcp-manager/server' && id !== undefined) {
      const cleaned = stripJsTags(row.config)
      standalone.set(id, {
        config: typeof cleaned === 'object' && cleaned !== null && !Array.isArray(cleaned)
          ? cleaned as Record<string, unknown>
          : undefined,
        disabled: row.disabled === true,
      })
    } else if (id !== undefined && standalone.has(id)) {
      const prev = standalone.get(id)!
      if (row.disabled === true) prev.disabled = true
      else if (row.disabled === false) prev.disabled = false
      if (row.config !== undefined) {
        const cleaned = stripJsTags(row.config)
        if (typeof cleaned === 'object' && cleaned !== null && !Array.isArray(cleaned)) {
          prev.config = cleaned as Record<string, unknown>
        }
      }
    }
  }
  for (const [id, entry] of standalone) {
    if (entry.disabled || entry.config === undefined) continue
    const serverName = typeof entry.config.name === 'string' && entry.config.name !== '' ? entry.config.name : id
    if (servers[serverName] === undefined) {
      const { name: _ignored, ...rest } = entry.config
      servers[serverName] = rest
    }
  }
  return Object.keys(servers).length > 0 ? { servers } : {}
}

/**
 * Read the Web profile's `agent-preset-registry` configuration (`default` and `selectedDefault`).
 * Always returns a config object with a valid `default` fallback (`'standard'`).
 * @param dshHome - active `$DSH_HOME` root directory.
 * @returns config object suitable for `agent-preset-registry`.
 */
export function readWebAgentPresetRegistryConfig(
  dshHome: string,
): { readonly default: string; readonly selectedDefault?: string } {
  const raw = readWebRowConfig<{ default?: unknown; selectedDefault?: unknown }>(
    dshHome,
    'agent-preset-registry',
    {},
  )
  const baseDefault = typeof raw.default === 'string' && raw.default.trim() !== ''
    ? raw.default.trim()
    : 'standard'
  const selectedDefault = typeof raw.selectedDefault === 'string' && raw.selectedDefault.trim() !== ''
    ? raw.selectedDefault.trim()
    : undefined
  return selectedDefault === undefined
    ? { default: baseDefault }
    : { default: baseDefault, selectedDefault }
}

/**
 * Resolve the Web profile's effective default Agent preset ID (`selectedDefault` > `default` > `'standard'`).
 * @param dshHome - active `$DSH_HOME` root directory.
 * @returns effective default Agent preset ID.
 */
export function readWebDefaultPresetId(dshHome: string): string {
  const cfg = readWebAgentPresetRegistryConfig(dshHome)
  return cfg.selectedDefault ?? cfg.default
}

/**
 * Check whether an optional plugin package can be resolved from `baseUrl` or the CLI entry point.
 * Used by `cordis.patch.yml` so standalone TUI installs cleanly skip optional host plugins absent
 * from a minimal `dsh-base` installation.
 * @param baseUrl - Cordis patch resolution base URL.
 * @param specifier - package specifier to probe (e.g. `'@deepseek-ai/dsh-cordis-host-runner'`).
 * @returns `true` when the package can be resolved.
 */
export function hasOptionalPackage(baseUrl: string | undefined, specifier: string): boolean {
  const bases: string[] = []
  if (typeof baseUrl === 'string' && baseUrl !== '') bases.push(baseUrl)
  if (typeof process.argv[1] === 'string' && process.argv[1] !== '') bases.push(process.argv[1])
  bases.push(import.meta.url)
  for (const base of bases) {
    try {
      createRequire(base).resolve(specifier)
      return true
    } catch {
      // Try next base.
    }
  }
  return false
}

/**
 * Determine whether subagent/delegation tools should be disabled in the TUI.
 * Priority: explicit `CAP_SUBAGENTS` env var (`'1'` enables, `'0'` disables) > Web profile's
 * `agent-preset-registry.selectedDefault === 'nosub'` > disabled by default (`nosub`).
 * @param dshHome - active `$DSH_HOME` root directory.
 * @returns `true` when subagent & workflow delegation tools should be disabled.
 */
export function isSubagentsDisabled(dshHome: string): boolean {
  const override = process.env.CAP_SUBAGENTS
  if (override === '1') return false
  if (override === '0') return true
  const preset = readWebRowConfig<{ selectedDefault?: unknown; default?: unknown }>(dshHome, 'agent-preset-registry', {})
  const selected = typeof preset.selectedDefault === 'string'
    ? preset.selectedDefault
    : (typeof preset.default === 'string' ? preset.default : undefined)
  if (selected === undefined) return true
  return selected === 'nosub'
}
