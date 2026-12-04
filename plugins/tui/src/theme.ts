/**
 * Terminal palette for the TUI. Hex colours render as truecolor where the terminal supports it;
 * Ink downsamples them otherwise.
 * @module @deepseek-ai/dsh-tui/theme
 */

/** Named colours used by every component; one home for the visual identity. */
export const theme = {
  /** The beam: brand accent for the mark rays, prompts, and the active spinner. */
  beam: '#7dcfff',
  /** The cell: brand body colour for the mark disc and assistant bullets. */
  cell: '#bb9af7',
  /** Primary text. */
  text: '#c0caf5',
  /** Secondary text: hints, metadata, tool output. */
  dim: '#737aa2',
  /** Borders and separators. */
  border: '#3b4261',
  /** Completed tool calls and success notices. */
  ok: '#9ece6a',
  /** Failed tool calls and errors. */
  error: '#f7768e',
  /** Approvals and warnings. */
  warn: '#e0af68',
  /** Inline code and code blocks. */
  code: '#ff9e64',
  /** User prompt marker. */
  user: '#7aa2f7',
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
