/**
 * Terminal palette for the TUI: crisp white/ivory typography with Nord-aligned frost cyan and steel
 * blue accents, harmonised with the platinum-to-steel-blue CAPTURA mark and `#2e3440` dark slate
 * terminals. Hex colours render as truecolor where supported; Ink downsamples them otherwise.
 * @module my-personal-agent-tui/theme
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Named colours used by every component; one home for the visual identity. */
export const theme = {
  /** Primary accent: active prompt border, spinner, selected items, and frost highlights. */
  beam: '#88c0d0',
  /** Secondary structural accent: assistant bullet, links, subheadings, and plan badges. */
  cell: '#81a1c1',
  /** Bright foreground for headings, bold emphasis, table headers, and user prompts. */
  strong: '#eceff4',
  /** Primary prose text (Nord native snow foreground, gentle on thin CJK strokes). */
  text: '#d8dee9',
  /** Subtle surface tint for user message bars (Nord lighter_background). */
  userBg: '#3b4252',
  /** Secondary text: hints, metadata, list markers, thinking, and tool output. */
  dim: '#7b88a1',
  /** Borders, table rules, blockquotes, and separators. */
  border: '#4c566a',
  /** Completed tool calls, additions, and success notices. */
  ok: '#a3be8c',
  /** Failed tool calls, deletions, and errors. */
  error: '#bf616a',
  /** Approvals, warnings, and mid-turn steering accents. */
  warn: '#ebcb8b',
  /** Inline code highlight (crisp frost cyan). */
  code: '#88c0d0',
  /** Multi-line code block foreground (calm bright silver). */
  codeBlock: '#d8dee9',
  /** User prompt marker and calm mode badges. */
  user: '#88c0d0',
  /** Status shimmer resting colour (calm deep steel blue, low glare). */
  shimmerBase: '#527198',
  /** Status shimmer crest colour (soft luminous bright blue, never harsh white). */
  shimmerPeak: '#88ccf2',
} as const

/**
 * Colour for a permission preset badge: read-only is calm, workspace writes are normal, full access is loud.
 * @param mode - permission preset name.
 * @returns the badge colour.
 */
export function modeColor(mode: string): string {
  if (mode.includes('read')) return theme.user
  if (mode.includes('danger') || mode.includes('full')) return theme.error
  if (mode === 'auto') return theme.warn
  return theme.ok
}

/** Background assumed when the terminal's own cannot be read. */
const FALLBACK_BACKGROUND = '#1e2030'

/**
 * The terminal background the mark's edges blend toward: `TUI_BACKGROUND` when set, else the
 * current Omarchy theme's `background`, else a dark default.
 * @returns a `#rrggbb` colour.
 */
export function terminalBackground(): string {
  const override = process.env.TUI_BACKGROUND
  if (override !== undefined && /^#[0-9a-f]{6}$/i.test(override)) return override
  try {
    const colors = readFileSync(join(homedir(), '.local', 'state', 'omarchy', 'current', 'theme', 'colors.toml'), 'utf8')
    const match = /^\s*background\s*=\s*"(#[0-9a-f]{6})"/im.exec(colors)
    if (match !== null) return match[1]!
  } catch {
    // Not an Omarchy system (or no theme yet): use the default.
  }
  return FALLBACK_BACKGROUND
}
