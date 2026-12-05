/**
 * The header logo: "CAPTURA" in ANSI Shadow block letters. Solid blocks take a refined
 * left-to-right gradient from platinum silver to steel blue; the box-drawing shadow takes the same
 * hue blended toward the terminal background.
 * @module my-personal-agent-tui/mark
 */

/** One terminal cell of the logo; absent colour means a blank cell. */
export interface MarkCell {
  readonly char: string
  readonly fg?: string
}

type Rgb = readonly [number, number, number]

const LETTERS: Readonly<Record<string, readonly string[]>> = {
  C: [' ██████╗', '██╔════╝', '██║     ', '██║     ', '╚██████╗', ' ╚═════╝'],
  A: [' █████╗ ', '██╔══██╗', '███████║', '██╔══██║', '██║  ██║', '╚═╝  ╚═╝'],
  P: ['██████╗ ', '██╔══██╗', '██████╔╝', '██╔═══╝ ', '██║     ', '╚═╝     '],
  T: ['████████╗', '╚══██╔══╝', '   ██║   ', '   ██║   ', '   ██║   ', '   ╚═╝   '],
  U: ['██╗   ██╗', '██║   ██║', '██║   ██║', '██║   ██║', '╚██████╔╝', ' ╚═════╝ '],
  R: ['██████╗ ', '██╔══██╗', '██████╔╝', '██╔══██╗', '██║  ██║', '╚═╝  ╚═╝'],
}
const WORD = 'CAPTURA'
const FROM = '#e5e9f0'
const TO = '#7b9bc4'
/** How far shadow strokes move toward the background. */
const SHADOW_FADE = 0.52

/**
 * Parse `#rrggbb`.
 * @param hex - colour text.
 * @returns the channels, or undefined for anything else.
 */
export function parseHex(hex: string): Rgb | undefined {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  return match === null ? undefined : [parseInt(match[1]!, 16), parseInt(match[2]!, 16), parseInt(match[3]!, 16)]
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

function hex(color: Rgb): string {
  return `#${color.map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')}`
}

/**
 * Build the logo rows.
 * @param background - terminal background colour as `#rrggbb`, used to darken the shadow.
 * @returns six rows of coloured cells.
 */
export function markCells(background: string): MarkCell[][] {
  const bg = parseHex(background) ?? [30, 32, 48]
  const from = parseHex(FROM)!
  const to = parseHex(TO)!
  const lines = LETTERS[WORD[0]!]!.map((_, row) => [...WORD].map(letter => LETTERS[letter]![row]).join(''))
  const width = Math.max(...lines.map(line => [...line].length))
  return lines.map(line => [...line].map((char, column): MarkCell => {
    if (char === ' ') return { char }
    const color = mix(from, to, width > 1 ? column / (width - 1) : 0)
    return { char, fg: hex(char === '█' ? color : mix(color, bg, SHADOW_FADE)) }
  }))
}
