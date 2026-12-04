/**
 * Terminal palette for the TUI: Cherenkov blue for the beam and interactive accents, coral for the
 * cell and the agent's voice. Hex colours render as truecolor where the terminal supports it; Ink
 * downsamples them otherwise.
 * @module my-personal-agent-tui/theme
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Named colours used by every component; one home for the visual identity. */
export const theme = {
  /** The beam: prompts, the spinner, links, and the active border. */
  beam: '#46c8ff',
  /** The cell: assistant bullets, list markers, and headings. */
  cell: '#ff7a6b',
  /** Primary text. */
  text: '#dfe5ee',
  /** Secondary text: hints, metadata, tool output. */
  dim: '#7f8899',
  /** Borders and separators. */
  border: '#4a5265',
  /** Completed tool calls and success notices. */
  ok: '#8fd6a5',
  /** Failed tool calls and errors. */
  error: '#ff5d73',
  /** Approvals and warnings. */
  warn: '#ffc46b',
  /** Inline code and code blocks. */
  code: '#ffd19a',
  /** User prompt marker. */
  user: '#7fb4ff',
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
