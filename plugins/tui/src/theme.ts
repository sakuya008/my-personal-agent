/**
 * Terminal palette for the TUI: automatically adapts between a Nord-aligned dark slate palette and
 * a high-contrast light palette based on the active Omarchy theme background luminance (or
 * `TUI_BACKGROUND`). Hex colours render as truecolor where supported; Ink downsamples otherwise.
 * @module my-personal-agent-tui/theme
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Shape of the TUI colour tokens. */
export interface ThemePalette {
  readonly isLight: boolean
  readonly beam: string
  readonly cell: string
  readonly strong: string
  readonly text: string
  readonly userBg: string
  readonly dim: string
  readonly border: string
  readonly ok: string
  readonly error: string
  readonly warn: string
  readonly code: string
  readonly codeBlock: string
  readonly user: string
  readonly assistantDot: string
  readonly toolDot: string
  readonly shimmerBase: string
  readonly shimmerPeak: string
}

/** Dark palette (aligned directly to the CAPTURA platinum-silver `#e5e9f0` → steel-blue `#7b9bc4` logo gradient). */
export const DARK_THEME: ThemePalette = {
  isLight: false,
  beam: '#9db6d4',
  cell: '#7b9bc4',
  strong: '#eceff4',
  text: '#d8dee9',
  userBg: '#3b4252',
  dim: '#7b88a1',
  border: '#4c566a',
  ok: '#a3be8c',
  error: '#bf616a',
  warn: '#ebcb8b',
  code: '#b7c7dc',
  codeBlock: '#d8dee9',
  user: '#b7c7dc',
  assistantDot: '#e5e9f0',
  toolDot: '#7b9bc4',
  shimmerBase: '#5b7394',
  shimmerPeak: '#d4dfed',
}

/** Light palette (deep slate ink & CAPTURA steel-blue accents on light Omarchy themes). */
export const LIGHT_THEME: ThemePalette = {
  isLight: true,
  beam: '#2f5685',
  cell: '#466c99',
  strong: '#1b2230',
  text: '#2e3440',
  userBg: '#e5e9f0',
  dim: '#5c677d',
  border: '#9aa5b8',
  ok: '#2e7d32',
  error: '#b71c1c',
  warn: '#9c5a00',
  code: '#2f5685',
  codeBlock: '#2e3440',
  user: '#3a5b84',
  assistantDot: '#1b2230',
  toolDot: '#5d7ea6',
  shimmerBase: '#6d85a6',
  shimmerPeak: '#234670',
}

/** Background assumed when the terminal's own cannot be read. */
const FALLBACK_BACKGROUND = '#1e2030'

/**
 * Determine whether a `#rrggbb` background hex colour is visually light (relative luminance > 145).
 * @param hex - hex colour string.
 * @returns true when a dark-on-light palette should be selected.
 */
export function isLightHex(hex: string): boolean {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (match === null) return false
  const r = parseInt(match[1]!, 16)
  const g = parseInt(match[2]!, 16)
  const b = parseInt(match[3]!, 16)
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return luminance > 145
}

/** Select the light or dark palette matching a background colour. */
export function paletteForBackground(background: string): ThemePalette {
  return isLightHex(background) ? LIGHT_THEME : DARK_THEME
}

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

/** Active colour tokens adapted to the current terminal/Omarchy theme background. */
export const theme: ThemePalette = paletteForBackground(terminalBackground())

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
