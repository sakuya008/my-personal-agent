/**
 * Shared configuration reader: lets the TUI bundle inherit model routes (`llm-pi-ai`), default
 * model selection (`agent-default-model`), MCP servers (`mcp-manager`), and the no-subagent
 * preference from `$DSH_HOME/profiles/web/cordis.patch.yml` so changes made in the Web Settings
 * UI automatically take effect in `zzx` without duplicating config.
 * @module my-personal-agent-tui/web-config
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import yaml from 'js-yaml'

/** Tolerate `!!js` scalar tags in sibling profile patches without executing arbitrary code. */
const SAFE_PATCH_SCHEMA = yaml.DEFAULT_SCHEMA.extend([
  new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    construct: (data: unknown) => data,
  }),
])

interface PatchRow {
  readonly id?: unknown
  readonly disabled?: unknown
  readonly config?: unknown
}

function readWebPatchRows(dshHome: string): PatchRow[] {
  const file = join(dshHome, 'profiles', 'web', 'cordis.patch.yml')
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  try {
    const parsed = yaml.load(text, { schema: SAFE_PATCH_SCHEMA })
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is PatchRow => typeof entry === 'object' && entry !== null)
  } catch {
    return []
  }
}

/**
 * Read the last effective `config` written for `rowId` in `$DSH_HOME/profiles/web/cordis.patch.yml`.
 * @param dshHome - active `$DSH_HOME` root directory.
 * @param rowId - Cordis loader row id (e.g. `'llm-pi-ai'`, `'agent-default-model'`, `'mcp-manager'`).
 * @param fallback - value returned when the Web profile has no override for `rowId`.
 * @returns the inherited config object, or `fallback`.
 */
export function readWebRowConfig<T>(dshHome: string, rowId: string, fallback: T): T {
  const rows = readWebPatchRows(dshHome)
  let found: unknown = undefined
  for (const row of rows) {
    if (row.id === rowId && row.config !== undefined) found = row.config
  }
  return found === undefined ? fallback : found as T
}

/**
 * Determine whether subagent/delegation tools should be disabled in the TUI.
 * Priority: explicit `ZZX_SUBAGENTS` env var (`'1'` enables, `'0'` disables) > Web profile's
 * `agent-preset-registry.selectedDefault === 'nosub'` > disabled by default (`nosub`).
 * @param dshHome - active `$DSH_HOME` root directory.
 * @returns `true` when subagent & workflow delegation tools should be disabled.
 */
export function isSubagentsDisabled(dshHome: string): boolean {
  if (process.env.ZZX_SUBAGENTS === '1') return false
  if (process.env.ZZX_SUBAGENTS === '0') return true
  const preset = readWebRowConfig<{ selectedDefault?: unknown; default?: unknown }>(dshHome, 'agent-preset-registry', {})
  const selected = typeof preset.selectedDefault === 'string'
    ? preset.selectedDefault
    : (typeof preset.default === 'string' ? preset.default : undefined)
  if (selected === undefined) return true
  return selected === 'nosub'
}
