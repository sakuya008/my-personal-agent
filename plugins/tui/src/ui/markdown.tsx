/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Minimal Markdown rendering for the terminal: headings, lists, quotes, rules, fenced code, and the
 * inline forms the models use most (bold, italic, strikethrough, code, links). Anything else renders
 * as plain text.
 * @module my-personal-agent-tui/ui/markdown
 */
import { Box, Text } from 'ink'
import type { ReactNode } from 'react'
import { theme } from '../theme.ts'
import { displayWidth, graphemeSpans, graphemeWidth } from './text.ts'

export { displayWidth }

export type Block =
  | { readonly kind: 'code'; readonly lang: string; readonly lines: readonly string[] }
  | { readonly kind: 'heading'; readonly level: number; readonly text: string }
  | { readonly kind: 'item'; readonly marker: string; readonly depth: number; readonly text: string }
  | { readonly kind: 'quote'; readonly text: string }
  | { readonly kind: 'rule' }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'blank' }
  | {
    readonly kind: 'table'
    readonly header: readonly string[]
    readonly align: readonly ('left' | 'right' | 'center')[]
    readonly rows: readonly (readonly string[])[]
  }

export type InlineToken =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'bold'; readonly text: string }
  | { readonly kind: 'italic'; readonly text: string }
  | { readonly kind: 'strike'; readonly text: string }
  | { readonly kind: 'link'; readonly label: string; readonly url: string }
  | { readonly kind: 'image'; readonly alt: string; readonly url: string }

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u

function isWordBoundaryBefore(text: string, index: number): boolean {
  if (index <= 0) return true
  return !WORD_CHAR_RE.test(text[index - 1]!)
}

function isWordBoundaryAfter(text: string, endIndex: number): boolean {
  if (endIndex >= text.length) return true
  return !WORD_CHAR_RE.test(text[endIndex]!)
}

/**
 * Tokenize one line of inline Markdown consistently for both rendering and visible-width math.
 * Underscore emphasis (`_italic_` / `__bold__`) requires word boundaries so `snake_case_vars` stay intact.
 */
export function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = []
  let plain = ''
  const flushPlain = (): void => {
    if (plain !== '') {
      tokens.push({ kind: 'text', text: plain })
      plain = ''
    }
  }
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    // Backslash escape for punctuation.
    if (ch === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!|~]/.test(text[i + 1]!)) {
      plain += text[i + 1]!
      i += 2
      continue
    }
    // Inline code span supporting multi-backtick delimiters (``code with ` tick``).
    if (ch === '`') {
      let ticks = 1
      while (i + ticks < text.length && text[i + ticks] === '`') ticks++
      const closeDelim = '`'.repeat(ticks)
      const closeIdx = text.indexOf(closeDelim, i + ticks)
      if (closeIdx !== -1) {
        flushPlain()
        let content = text.slice(i + ticks, closeIdx)
        if (content.length >= 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '') {
          content = content.slice(1, -1)
        }
        tokens.push({ kind: 'code', text: content })
        i = closeIdx + ticks
        continue
      }
    }
    // Markdown image: ![alt](url) or link: [label](url) (allows one level of balanced parentheses in URL).
    if ((ch === '!' && text[i + 1] === '[') || ch === '[') {
      const isImage = ch === '!'
      const labelStart = isImage ? i + 2 : i + 1
      const labelEnd = text.indexOf(']', labelStart)
      if (labelEnd !== -1 && text[labelEnd + 1] === '(') {
        let depth = 1
        let j = labelEnd + 2
        while (j < text.length && depth > 0) {
          if (text[j] === '\\' && j + 1 < text.length) {
            j += 2
            continue
          }
          if (text[j] === '(') depth++
          else if (text[j] === ')') depth--
          j++
        }
        if (depth === 0) {
          const label = text.slice(labelStart, labelEnd)
          const url = text.slice(labelEnd + 2, j - 1).trim()
          flushPlain()
          if (isImage) tokens.push({ kind: 'image', alt: label || 'image', url })
          else tokens.push({ kind: 'link', label, url })
          i = j
          continue
        }
      }
    }
    // Strikethrough: ~~text~~
    if (ch === '~' && text[i + 1] === '~' && text[i + 2] !== undefined && !/\s/.test(text[i + 2]!)) {
      const closeIdx = text.indexOf('~~', i + 2)
      if (closeIdx > i + 2 && !/\s/.test(text[closeIdx - 1]!)) {
        flushPlain()
        tokens.push({ kind: 'strike', text: text.slice(i + 2, closeIdx) })
        i = closeIdx + 2
        continue
      }
    }
    // Bold: **text** or __text__ (word-boundary checked for __).
    if ((ch === '*' && text[i + 1] === '*') || (ch === '_' && text[i + 1] === '_' && isWordBoundaryBefore(text, i))) {
      const delim = ch + ch
      if (text[i + 2] !== undefined && !/\s/.test(text[i + 2]!)) {
        const closeIdx = text.indexOf(delim, i + 2)
        if (closeIdx > i + 2 && !/\s/.test(text[closeIdx - 1]!)
          && (ch === '*' || isWordBoundaryAfter(text, closeIdx + 2))) {
          flushPlain()
          tokens.push({ kind: 'bold', text: text.slice(i + 2, closeIdx) })
          i = closeIdx + 2
          continue
        }
      }
    }
    // Italic: *text* or _text_ (word-boundary checked for _ so snake_case stays intact).
    if ((ch === '*' && text[i + 1] !== '*') || (ch === '_' && text[i + 1] !== '_' && isWordBoundaryBefore(text, i))) {
      if (text[i + 1] !== undefined && !/\s/.test(text[i + 1]!)) {
        let closeIdx = text.indexOf(ch, i + 1)
        while (closeIdx !== -1) {
          if (closeIdx > i + 1 && !/\s/.test(text[closeIdx - 1]!)
            && text[closeIdx + 1] !== ch
            && (ch === '*' || isWordBoundaryAfter(text, closeIdx + 1))) {
            break
          }
          closeIdx = text.indexOf(ch, closeIdx + 1)
        }
        if (closeIdx > i + 1) {
          flushPlain()
          tokens.push({ kind: 'italic', text: text.slice(i + 1, closeIdx) })
          i = closeIdx + 1
          continue
        }
      }
    }
    plain += ch
    i++
  }
  flushPlain()
  return tokens
}

/**
 * Split one pipe-table row into trimmed cells, respecting escaped `\|` and pipes inside inline code.
 * @param line - table row text.
 * @returns cell texts without outer pipes.
 */
export function splitRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1)
  const cells: string[] = []
  let current = ''
  let codeTicks = 0
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|'
      i++
      continue
    }
    if (ch === '`') {
      let ticks = 1
      while (i + ticks < trimmed.length && trimmed[i + ticks] === '`') ticks++
      if (codeTicks === 0) codeTicks = ticks
      else if (codeTicks === ticks) codeTicks = 0
      current += '`'.repeat(ticks)
      i += ticks - 1
      continue
    }
    if (ch === '|' && codeTicks === 0) {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells
}

/**
 * Remove inline Markdown markers so cell widths match exactly what `Inline` displays.
 * @param text - cell text.
 * @returns the visible text.
 */
export function visibleText(text: string): string {
  return tokenizeInline(text).map((token) => {
    switch (token.kind) {
      case 'link': return token.label
      case 'image': return `[${token.alt}]`
      default: return token.text
    }
  }).join('')
}

export interface StyledSpan {
  readonly kind: 'text' | 'code' | 'bold' | 'italic' | 'strike' | 'link' | 'dim'
  readonly text: string
  readonly url?: string | undefined
}

export interface WrappedCellLine {
  readonly spans: readonly StyledSpan[]
  readonly width: number
}

const EMPTY_CELL_LINE: WrappedCellLine = { spans: [], width: 0 }
const CELL_BR_RE = /<br\s*\/?>/gi

function tokenToStyledSpan(token: InlineToken): StyledSpan {
  switch (token.kind) {
    case 'link': return { kind: 'link', text: token.label, url: token.url }
    case 'image': return { kind: 'dim', text: `[${token.alt}]` }
    default: return { kind: token.kind, text: token.text }
  }
}

/** Split inline tokens into logical lines on explicit `<br>` tags (outside inline code/links/images). */
function splitCellLogicalLines(raw: string): StyledSpan[][] {
  const logicalLines: StyledSpan[][] = [[]]
  for (const token of tokenizeInline(raw)) {
    const span = tokenToStyledSpan(token)
    if (span.kind === 'code' || span.kind === 'link' || span.kind === 'dim') {
      logicalLines[logicalLines.length - 1]!.push(span)
      continue
    }
    const parts = span.text.split(CELL_BR_RE)
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) logicalLines.push([])
      if (parts[i] !== '') {
        logicalLines[logicalLines.length - 1]!.push({ kind: span.kind, text: parts[i]! })
      }
    }
  }
  return logicalLines
}

/** Natural single-line width of a table cell (widest logical line across explicit `<br>` breaks). */
function cellNaturalWidth(raw: string): number {
  let max = 0
  for (const line of splitCellLogicalLines(raw)) {
    let w = 0
    for (const span of line) {
      w += displayWidth(span.text.replace(/\t/g, ' '))
    }
    if (w > max) max = w
  }
  return max
}

interface StyledAtom {
  readonly kind: StyledSpan['kind']
  readonly url?: string | undefined
  readonly segment: string
  readonly width: number
  readonly isSpace: boolean
}

function mergeAtoms(atoms: readonly StyledAtom[]): StyledSpan[] {
  const spans: StyledSpan[] = []
  for (const atom of atoms) {
    const prev = spans[spans.length - 1]
    if (prev !== undefined && prev.kind === atom.kind && prev.url === atom.url) {
      spans[spans.length - 1] = atom.url === undefined
        ? { kind: prev.kind, text: prev.text + atom.segment }
        : { kind: prev.kind, text: prev.text + atom.segment, url: prev.url }
    } else {
      spans.push(atom.url === undefined
        ? { kind: atom.kind, text: atom.segment }
        : { kind: atom.kind, text: atom.segment, url: atom.url })
    }
  }
  return spans
}

/**
 * Wrap one Markdown table cell to fit within `maxWidth` terminal columns while preserving inline
 * formatting (`**bold**`, `` `code` ``, `_italic_`, `~~strike~~`, `[links](url)`), CJK double-width
 * boundaries, Latin word boundaries, and explicit `<br>` breaks — never truncating content.
 */
export function wrapTableCell(raw: string, maxWidth: number): WrappedCellLine[] {
  const limit = Math.max(1, maxWidth)
  const logicalLines = splitCellLogicalLines(raw)
  const out: WrappedCellLine[] = []

  for (const logicalSpans of logicalLines) {
    const atoms: StyledAtom[] = []
    for (const span of logicalSpans) {
      const normalized = span.text.replace(/\t/g, ' ')
      for (const { segment } of graphemeSpans(normalized)) {
        const isSpace = /^\s+$/.test(segment)
        const width = isSpace ? 1 : graphemeWidth(segment)
        atoms.push(span.url === undefined
          ? { kind: span.kind, segment: isSpace ? ' ' : segment, width, isSpace }
          : { kind: span.kind, url: span.url, segment: isSpace ? ' ' : segment, width, isSpace })
      }
    }

    if (atoms.length === 0) {
      out.push(EMPTY_CELL_LINE)
      continue
    }

    // Group contiguous width-1 non-space graphemes into Latin/number word units so words wrap intact
    // when they fit on the next line, while CJK/emoji and spaces break cleanly at grapheme boundaries.
    const groups: { readonly kind: 'space' | 'word' | 'wide'; readonly atoms: StyledAtom[]; readonly width: number }[] = []
    for (let i = 0; i < atoms.length;) {
      const atom = atoms[i]!
      if (atom.isSpace) {
        groups.push({ kind: 'space', atoms: [atom], width: atom.width })
        i++
      } else if (atom.width !== 1) {
        groups.push({ kind: 'wide', atoms: [atom], width: atom.width })
        i++
      } else {
        const wordAtoms: StyledAtom[] = [atom]
        let wordWidth = atom.width
        i++
        while (i < atoms.length && !atoms[i]!.isSpace && atoms[i]!.width === 1) {
          wordAtoms.push(atoms[i]!)
          wordWidth += atoms[i]!.width
          i++
        }
        groups.push({ kind: 'word', atoms: wordAtoms, width: wordWidth })
      }
    }

    let currentAtoms: StyledAtom[] = []
    let currentWidth = 0
    let justWrapped = false

    const flushLine = (trimTrailingSpaces: boolean): void => {
      let end = currentAtoms.length
      let width = currentWidth
      if (trimTrailingSpaces) {
        while (end > 0 && currentAtoms[end - 1]!.isSpace) {
          end--
          width -= currentAtoms[end]!.width
        }
      }
      out.push({ spans: mergeAtoms(currentAtoms.slice(0, end)), width })
      currentAtoms = []
      currentWidth = 0
    }

    for (const group of groups) {
      if (group.kind === 'space') {
        if (justWrapped) continue
        if (currentWidth + group.width <= limit) {
          currentAtoms.push(...group.atoms)
          currentWidth += group.width
        } else {
          flushLine(true)
          justWrapped = true
        }
        continue
      }

      justWrapped = false
      if (group.kind === 'wide') {
        if (currentWidth > 0 && currentWidth + group.width > limit) {
          flushLine(true)
        }
        currentAtoms.push(...group.atoms)
        currentWidth += group.width
        continue
      }

      // Word group (width-1 non-space run).
      if (currentWidth + group.width <= limit) {
        currentAtoms.push(...group.atoms)
        currentWidth += group.width
      } else if (group.width <= limit) {
        if (currentWidth > 0) flushLine(true)
        currentAtoms.push(...group.atoms)
        currentWidth += group.width
      } else {
        // Word is wider than the entire column: break at grapheme boundaries without dropping chars.
        for (const atom of group.atoms) {
          if (currentWidth > 0 && currentWidth + atom.width > limit) {
            flushLine(true)
          }
          currentAtoms.push(atom)
          currentWidth += atom.width
        }
      }
    }

    if (currentAtoms.length > 0 || !justWrapped) {
      flushLine(false)
    }
  }

  return out.length > 0 ? out : [EMPTY_CELL_LINE]
}

/** Constrain table column widths so the full box-drawn table stays within `maxCols`. */
export function fitTableWidths(naturalWidths: readonly number[], maxCols?: number): number[] {
  const widths = naturalWidths.map(w => Math.max(1, w))
  if (maxCols === undefined || widths.length === 0) return widths
  // Border overhead: `│ ` + (columns - 1) * ` │ ` + ` │` = 3 * columns + 1
  const overhead = widths.length * 3 + 1
  const budget = maxCols - overhead
  if (budget <= widths.length) return widths.map(() => 1)
  // Keep columns at least 2 cells wide (for double-width CJK chars) whenever budget allows.
  const minWidth = budget >= widths.length * 2 ? 2 : 1
  let total = widths.reduce((sum, w) => sum + w, 0)
  while (total > budget) {
    let widestIdx = -1
    for (let i = 0; i < widths.length; i++) {
      if (widths[i]! > minWidth && (widestIdx === -1 || widths[i]! > widths[widestIdx]!)) {
        widestIdx = i
      }
    }
    if (widestIdx === -1) {
      for (let i = 0; i < widths.length; i++) {
        if (widths[i]! > 1 && (widestIdx === -1 || widths[i]! > widths[widestIdx]!)) {
          widestIdx = i
        }
      }
    }
    if (widestIdx === -1) break
    widths[widestIdx] = widths[widestIdx]! - 1
    total -= 1
  }
  return widths
}

function renderStyledSpans(spans: readonly StyledSpan[], baseColor?: string): ReactNode {
  return spans.map((span, key) => {
    switch (span.kind) {
      case 'text':
        return span.text
      case 'code':
        return <Text key={key} color={theme.code}>{span.text}</Text>
      case 'bold':
        return <Text key={key} bold color={theme.strong}>{span.text}</Text>
      case 'italic':
        return <Text key={key} italic color={baseColor ?? theme.text}>{span.text}</Text>
      case 'strike':
        return <Text key={key} strikethrough color={theme.dim}>{span.text}</Text>
      case 'link':
        return <Text key={key} color={theme.cell} underline>{formatOsc8Link(span.text, span.url ?? '')}</Text>
      case 'dim':
        return <Text key={key} color={theme.dim}>{span.text}</Text>
    }
  })
}

/** A pipe table with aligned columns, multi-line cell wrapping, and terminal width clamping. */
function Table({
  header,
  align,
  rows,
  maxCols,
}: {
  readonly header: readonly string[]
  readonly align: readonly ('left' | 'right' | 'center')[]
  readonly rows: readonly (readonly string[])[]
  readonly maxCols?: number | undefined
}): ReactNode {
  const columns = Math.max(header.length, ...rows.map(row => row.length))
  const naturalWidths = Array.from({ length: columns }, (_, column) =>
    Math.max(1, ...[header, ...rows].map(row => cellNaturalWidth(row[column] ?? ''))))
  const widths = fitTableWidths(naturalWidths, maxCols)
  const wrappedHeader = Array.from({ length: columns }, (_, col) => wrapTableCell(header[col] ?? '', widths[col]!))
  const wrappedRows = rows.map(row =>
    Array.from({ length: columns }, (_, col) => wrapTableCell(row[col] ?? '', widths[col]!)))
  const hasMultiLineBodyRow = wrappedRows.some(row => row.some(cell => cell.length > 1))

  const renderCellLine = (
    cellLine: WrappedCellLine,
    width: number,
    alignment: 'left' | 'right' | 'center',
    bold: boolean,
  ): ReactNode => {
    const gap = Math.max(0, width - cellLine.width)
    const padLeft = alignment === 'right'
      ? ' '.repeat(gap)
      : alignment === 'center'
        ? ' '.repeat(Math.floor(gap / 2))
        : ''
    const padRight = alignment === 'left'
      ? ' '.repeat(gap)
      : alignment === 'center'
        ? ' '.repeat(Math.ceil(gap / 2))
        : ''
    const color = bold ? theme.strong : theme.text
    return (
      <Text color={color} {...(bold ? { bold: true } : {})}>
        {padLeft}
        {renderStyledSpans(cellLine.spans, color)}
        {padRight}
      </Text>
    )
  }

  const renderRow = (wrappedCells: readonly (readonly WrappedCellLine[])[], bold: boolean): ReactNode => {
    const rowHeight = Math.max(1, ...wrappedCells.map(cell => cell.length))
    return (
      <Box flexDirection="column" flexShrink={0}>
        {Array.from({ length: rowHeight }, (_, lineIdx) => (
          <Text key={lineIdx}>
            {widths.map((width, column) => (
              <Text key={column}>
                <Text color={theme.border}>{column === 0 ? '│ ' : ' │ '}</Text>
                {renderCellLine(wrappedCells[column]?.[lineIdx] ?? EMPTY_CELL_LINE, width, align[column] ?? 'left', bold)}
              </Text>
            ))}
            <Text color={theme.border}> │</Text>
          </Text>
        ))}
      </Box>
    )
  }

  const rule = (left: string, middle: string, right: string): ReactNode => (
    <Text color={theme.border}>{left}{widths.map(width => '─'.repeat(width + 2)).join(middle)}{right}</Text>
  )
  return (
    <Box flexDirection="column" flexShrink={0}>
      {rule('┌', '┬', '┐')}
      {renderRow(wrappedHeader, true)}
      {rule('├', '┼', '┤')}
      {wrappedRows.map((row, index) => (
        <Box key={index} flexDirection="column" flexShrink={0}>
          {index > 0 && hasMultiLineBodyRow && rule('├', '┼', '┤')}
          {renderRow(row, false)}
        </Box>
      ))}
      {rule('└', '┴', '┘')}
    </Box>
  )
}

function isTableDelimiterLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('-')) return false
  if (!trimmed.includes('|') && !/^:?-+:?$/.test(trimmed)) return false
  const cells = splitRow(trimmed)
  return cells.length > 0 && cells.every(cell => /^:?-+:?$/.test(cell))
}

function isTableRowLine(line: string): boolean {
  const trimmed = line.trim()
  return trimmed !== '' && trimmed.includes('|')
}

/**
 * Split Markdown source into line-level blocks.
 * @param source - Markdown text; an unclosed fence (still streaming) is treated as code to the end.
 * @returns blocks in source order.
 */
export function parseBlocks(source: string): Block[] {
  const blocks: Block[] = []
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fence = /^\s*(`{3,}|~{3,})\s*([^\s`~]*)/.exec(line)
    if (fence !== null) {
      const marker = fence[1]!
      const markerChar = marker[0]!
      const markerLen = marker.length
      const closeRe = new RegExp(`^\\s*${markerChar === '`' ? '`' : '~'}{${markerLen},}\\s*$`)
      const code: string[] = []
      i++
      while (i < lines.length && !closeRe.test(lines[i]!)) code.push(lines[i++]!)
      blocks.push({ kind: 'code', lang: fence[2] ?? '', lines: code })
      continue
    }
    // A GFM pipe table: header row containing `|`, followed by a delimiter row such as |---|:--:|---:|.
    const nextLine = lines[i + 1] ?? ''
    if (isTableRowLine(line) && isTableDelimiterLine(nextLine)) {
      const header = splitRow(line)
      const delimCells = splitRow(nextLine)
      if (header.length === delimCells.length || (line.trim().startsWith('|') && nextLine.trim().startsWith('|'))) {
        const align = delimCells.map(cell => cell.startsWith(':') && cell.endsWith(':')
          ? 'center' as const
          : cell.endsWith(':') ? 'right' as const : 'left' as const)
        const rows: string[][] = []
        i += 2
        while (i < lines.length && isTableRowLine(lines[i]!) && !/^\s*(`{3,}|~{3,})/.test(lines[i]!)) {
          rows.push(splitRow(lines[i++]!))
        }
        i--
        blocks.push({ kind: 'table', header, align, rows })
        continue
      }
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading !== null) {
      blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]! })
      continue
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (item !== null) {
      const marker = /^\d/.test(item[2]!) ? item[2]! : '•'
      blocks.push({ kind: 'item', marker, depth: Math.floor(item[1]!.length / 2), text: item[3]! })
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      blocks.push({ kind: 'quote', text: line.replace(/^\s*>\s?/, '') })
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ kind: 'rule' })
      continue
    }
    blocks.push(line.trim() === '' ? { kind: 'blank' } : { kind: 'text', text: line })
  }
  // Collapse runs of blank lines and trim them from both ends.
  return blocks.filter((block, index) => block.kind !== 'blank'
    || (index > 0 && index < blocks.length - 1 && blocks[index - 1]!.kind !== 'blank'))
}

/** Wrap a label in an OSC-8 terminal hyperlink escape for safe http(s)/file URLs. */
export function formatOsc8Link(label: string, url: string): string {
  const safeUrl = url.replace(/[\x00-\x1F\x7F]/g, '').trim()
  if (!/^(?:https?|file):\/\//i.test(safeUrl)) return label
  return `\x1b]8;;${safeUrl}\x07${label}\x1b]8;;\x07`
}

/**
 * Render inline Markdown spans inside one line.
 * @param props.text - line text.
 * @param props.color - base foreground color.
 * @param props.bold - whether base spans inherit bold weight (e.g. headings).
 * @returns Ink text nodes.
 */
export function Inline({ text, color, bold }: { readonly text: string; readonly color?: string; readonly bold?: boolean }): ReactNode {
  const tokens = tokenizeInline(text)
  return (
    <Text color={color ?? theme.text} {...(bold === true ? { bold: true } : {})}>
      {tokens.map((token, key) => {
        switch (token.kind) {
          case 'text':
            return token.text
          case 'code':
            return <Text key={key} color={theme.code}>{token.text}</Text>
          case 'bold':
            return <Text key={key} bold color={theme.strong}>{token.text}</Text>
          case 'italic':
            return <Text key={key} italic color={color ?? theme.text}>{token.text}</Text>
          case 'strike':
            return <Text key={key} strikethrough color={theme.dim}>{token.text}</Text>
          case 'link':
            return <Text key={key} color={theme.cell} underline>{formatOsc8Link(token.label, token.url)}</Text>
          case 'image':
            return <Text key={key} color={theme.dim}>[{token.alt}]</Text>
        }
      })}
    </Text>
  )
}

/**
 * Render a Markdown document.
 * @param props.text - Markdown source.
 * @param props.maxCols - optional terminal width constraint for tables and horizontal rules.
 * @returns a column of block elements.
 */
export function Markdown({ text, maxCols }: { readonly text: string; readonly maxCols?: number | undefined }): ReactNode {
  const ruleWidth = maxCols === undefined ? 40 : Math.max(8, Math.min(48, maxCols - 2))
  return (
    <Box flexDirection="column" flexShrink={0}>
      {parseBlocks(text).map((block, index) => {
        switch (block.kind) {
          case 'code':
            return (
              <Box key={index} flexDirection="column" flexShrink={0} borderStyle="round" borderColor={theme.border} paddingX={1} marginY={0}>
                {block.lang !== '' && <Text color={theme.dim}>{block.lang}</Text>}
                {block.lines.map((line, row) => <Text key={row} color={theme.codeBlock}>{line === '' ? ' ' : line}</Text>)}
              </Box>
            )
          case 'heading':
            return (
              <Box key={index} marginTop={index > 0 ? 1 : 0} flexShrink={0}>
                <Inline text={block.text} color={block.level <= 2 ? theme.strong : theme.cell} bold />
              </Box>
            )
          case 'item':
            return (
              <Box key={index} marginLeft={block.depth * 2} flexShrink={0}>
                <Box flexShrink={0}><Text color={theme.dim}>{block.marker} </Text></Box>
                <Box flexGrow={1}><Inline text={block.text} /></Box>
              </Box>
            )
          case 'quote':
            return (
              <Box key={index} flexShrink={0}>
                <Box flexShrink={0}><Text color={theme.border}>▎ </Text></Box>
                <Box flexGrow={1}><Inline text={block.text} color={theme.dim} /></Box>
              </Box>
            )
          case 'table':
            return <Table key={index} header={block.header} align={block.align} rows={block.rows} maxCols={maxCols} />
          case 'rule':
            return <Text key={index} color={theme.border}>{'─'.repeat(ruleWidth)}</Text>
          case 'blank':
            return <Text key={index}> </Text>
          case 'text':
            return <Inline key={index} text={block.text} />
        }
      })}
    </Box>
  )
}
