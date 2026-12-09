/**
 * Terminal text utilities: grapheme-cluster cursor math, ANSI/control sanitization, and accurate
 * terminal column width calculations for CJK, emoji, combining marks, and tabs.
 * @module my-personal-agent-tui/ui/text
 */

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Matches CSI, OSC, DCS/APC/PM/SOS, and 2-byte ESC sequences. */
const ANSI_ESCAPE_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g
const EXTENDED_PICTOGRAPHIC_RE = /\p{Extended_Pictographic}/u
const REGIONAL_INDICATOR_RE = /[\u{1F1E6}-\u{1F1FF}]/u
const ZERO_WIDTH_CLUSTER_RE = /^(?:[\p{Cc}\p{Cf}\p{Mn}\p{Me}]|\u200B|\u200C|\u200D|\uFE0E|\uFE0F|\uFEFF)+$/u

/**
 * Remove ANSI escape sequences from a string.
 * @param text - raw terminal text.
 * @returns plain text without ANSI escapes.
 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, '')
}

/**
 * Normalize raw tool/command output so control sequences or carriage-return progress bars cannot
 * corrupt Ink's cursor tracking or terminal screen state.
 * @param text - raw output text.
 * @returns sanitized multi-line text safe for `<Text>`.
 */
export function sanitizeTerminalText(text: string): string {
  const withoutAnsi = stripAnsi(text).replace(/\r\n/g, '\n')
  const lines = withoutAnsi.split('\n').map((line) => {
    // Emulate carriage-return overwrite for progress bars (e.g. "10%\r50%\r100%").
    if (line.includes('\r')) {
      const segments = line.split('\r')
      let resolved = ''
      for (const segment of segments) {
        if (segment.length >= resolved.length) resolved = segment
        else resolved = segment + resolved.slice(segment.length)
      }
      line = resolved
    }
    // Strip remaining C0/C1 control chars except horizontal tab.
    return line.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, '')
  })
  return lines.join('\n')
}

/** Whether a single Unicode code point occupies two terminal cells (East Asian Wide / Fullwidth). */
function isWideCodePoint(code: number): boolean {
  return code >= 0x1100 && (
    code <= 0x115F // Hangul Jamo
    || code === 0x2329
    || code === 0x232A
    || (code >= 0x231A && code <= 0x231B) // Watch, Hourglass
    || (code >= 0x23E9 && code <= 0x23F3) // Media/clock emoji
    || (code >= 0x25FD && code <= 0x25FE)
    || (code >= 0x2614 && code <= 0x2615)
    || (code >= 0x2648 && code <= 0x2653)
    || code === 0x267F
    || code === 0x2693
    || code === 0x26A1
    || (code >= 0x26AA && code <= 0x26AB)
    || (code >= 0x26BD && code <= 0x26BE)
    || (code >= 0x26C4 && code <= 0x26C5)
    || code === 0x26CE
    || code === 0x26D4
    || code === 0x26EA
    || (code >= 0x26F2 && code <= 0x26F3)
    || code === 0x26F5
    || code === 0x26FA
    || code === 0x26FD
    || code === 0x2705
    || (code >= 0x270A && code <= 0x270B)
    || code === 0x2728
    || code === 0x274C
    || code === 0x274E
    || (code >= 0x2753 && code <= 0x2755)
    || code === 0x2757
    || (code >= 0x2795 && code <= 0x2797)
    || code === 0x27B0
    || code === 0x27BF
    || (code >= 0x2B1B && code <= 0x2B1C)
    || code === 0x2B50
    || code === 0x2B55
    || (code >= 0x2E80 && code <= 0x303E) // CJK Radicals..Symbols
    || (code >= 0x3040 && code <= 0xA4CF) // Hiragana..Yi
    || (code >= 0xA960 && code <= 0xA97C) // Hangul Jamo Extended-A
    || (code >= 0xAC00 && code <= 0xD7A3) // Hangul Syllables
    || (code >= 0xF900 && code <= 0xFAFF) // CJK Compatibility Ideographs
    || (code >= 0xFE10 && code <= 0xFE19) // Vertical forms
    || (code >= 0xFE30 && code <= 0xFE6B) // CJK Compatibility Forms
    || (code >= 0xFF01 && code <= 0xFF60) // Fullwidth Forms
    || (code >= 0xFFE0 && code <= 0xFFE6)
    || (code >= 0x1B000 && code <= 0x1B122)
    || (code >= 0x1F004 && code <= 0x1F0CF)
    || (code >= 0x1F170 && code <= 0x1F2FF) // Enclosed Alphanumeric/Ideographic Supplement
    || (code >= 0x1F300 && code <= 0x1FAFF) // Emoji & Pictographs
    || (code >= 0x20000 && code <= 0x3FFFD) // CJK Ext B..G
  )
}

/** Terminal cell width of one grapheme cluster. */
export function graphemeWidth(segment: string, column = 0, tabWidth = 4): number {
  if (segment === '\t') return tabWidth - (column % tabWidth)
  if (ZERO_WIDTH_CLUSTER_RE.test(segment)) return 0
  // Text presentation selector (VS15) narrows emoji to 1 cell.
  if (segment.includes('\uFE0E')) return 1
  // Emoji presentation selector (VS16) or keycap/flag/ZWJ emoji sequence is 2 cells.
  if (segment.includes('\uFE0F') || segment.includes('\u20E3')) return 2
  if (REGIONAL_INDICATOR_RE.test(segment)) return 2
  if (EXTENDED_PICTOGRAPHIC_RE.test(segment)) {
    const first = segment.codePointAt(0)!
    return first >= 0x1F000 || isWideCodePoint(first) ? 2 : 1
  }
  const first = segment.codePointAt(0)!
  return isWideCodePoint(first) ? 2 : 1
}

/**
 * Display width of text in terminal columns, stripping ANSI escapes and accounting for CJK wide
 * characters, ZWJ emoji, combining marks, variation selectors, and tab stops.
 * @param text - text to measure.
 * @param tabWidth - tab stop size (default 4).
 * @returns column count.
 */
export function displayWidth(text: string, tabWidth = 4): number {
  if (text === '') return 0
  const plain = stripAnsi(text)
  let width = 0
  for (const { segment } of graphemeSegmenter.segment(plain)) {
    width += graphemeWidth(segment, width, tabWidth)
  }
  return width
}

/**
 * Clip plain text from the end so its terminal display width stays within `maxCols`, appending `…`.
 * @param text - plain text.
 * @param maxCols - maximum terminal columns.
 * @returns clipped text.
 */
export function clipCells(text: string, maxCols: number): string {
  if (maxCols <= 0) return ''
  if (displayWidth(text) <= maxCols) return text
  if (maxCols === 1) return '…'
  let out = ''
  let width = 0
  for (const { segment } of graphemeSegmenter.segment(text)) {
    const w = graphemeWidth(segment, width)
    if (width + w > maxCols - 1) break
    out += segment
    width += w
  }
  return `${out}…`
}

/**
 * Clip plain text from the start (keeping the trailing characters near the cursor), prepending `…`.
 * @param text - plain text.
 * @param maxCols - maximum terminal columns.
 * @returns clipped tail text.
 */
export function clipCellsStart(text: string, maxCols: number): string {
  if (maxCols <= 0) return ''
  if (displayWidth(text) <= maxCols) return text
  if (maxCols === 1) return '…'
  const segments = [...graphemeSegmenter.segment(text)].map(item => item.segment)
  let width = 0
  const kept: string[] = []
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i]!
    const w = graphemeWidth(seg)
    if (width + w > maxCols - 1) break
    kept.push(seg)
    width += w
  }
  kept.reverse()
  return `…${kept.join('')}`
}

/** Split text into an array of grapheme clusters with their UTF-16 start/end offsets. */
export function graphemeSpans(text: string): { readonly segment: string; readonly start: number; readonly end: number }[] {
  const spans: { readonly segment: string; readonly start: number; readonly end: number }[] = []
  for (const item of graphemeSegmenter.segment(text)) {
    spans.push({ segment: item.segment, start: item.index, end: item.index + item.segment.length })
  }
  return spans
}

/** Return the UTF-16 offset of the grapheme boundary strictly before `cursor` (or 0). */
export function prevGraphemeOffset(text: string, cursor: number): number {
  const clamped = Math.max(0, Math.min(text.length, cursor))
  if (clamped === 0) return 0
  let prev = 0
  for (const item of graphemeSegmenter.segment(text)) {
    if (item.index >= clamped) break
    prev = item.index
  }
  return prev
}

/** Return the UTF-16 offset of the grapheme boundary strictly after `cursor` (or `text.length`). */
export function nextGraphemeOffset(text: string, cursor: number): number {
  const clamped = Math.max(0, Math.min(text.length, cursor))
  if (clamped >= text.length) return text.length
  for (const item of graphemeSegmenter.segment(text)) {
    const end = item.index + item.segment.length
    if (end > clamped) return end
  }
  return text.length
}

/** Return the grapheme cluster starting at `cursor` (or a space when at end of line). */
export function graphemeAt(text: string, cursor: number): { readonly segment: string; readonly end: number } {
  const clamped = Math.max(0, Math.min(text.length, cursor))
  if (clamped >= text.length) return { segment: ' ', end: text.length }
  for (const item of graphemeSegmenter.segment(text)) {
    const end = item.index + item.segment.length
    if (clamped >= item.index && clamped < end) {
      return { segment: item.segment, end }
    }
  }
  return { segment: text.slice(clamped, clamped + 1) || ' ', end: Math.min(text.length, clamped + 1) }
}

/** Visual terminal column of a UTF-16 offset within a single line. */
export function visualColumnAt(line: string, offset: number): number {
  return displayWidth(line.slice(0, Math.max(0, Math.min(line.length, offset))))
}

/** Map a target visual terminal column to the closest grapheme-aligned UTF-16 offset on `line`. */
export function offsetForVisualColumn(line: string, targetCol: number): number {
  if (targetCol <= 0 || line === '') return 0
  let width = 0
  for (const item of graphemeSegmenter.segment(line)) {
    const w = graphemeWidth(item.segment, width)
    if (width + w > targetCol) return item.index
    width += w
    if (width === targetCol) return item.index + item.segment.length
  }
  return line.length
}
