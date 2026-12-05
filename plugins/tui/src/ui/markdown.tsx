/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Minimal Markdown rendering for the terminal: headings, lists, quotes, rules, fenced code, and the
 * inline forms the models use most (bold, italic, code, links). Anything else renders as plain text.
 * @module my-personal-agent-tui/ui/markdown
 */
import { Box, Text } from 'ink'
import type { ReactNode } from 'react'
import { theme } from '../theme.ts'

type Block =
  | { kind: 'code'; lang: string; lines: string[] }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'item'; marker: string; depth: number; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'rule' }
  | { kind: 'text'; text: string }
  | { kind: 'blank' }
  | { kind: 'table'; header: string[]; align: ('left' | 'right' | 'center')[]; rows: string[][] }

/**
 * Split one pipe-table row into trimmed cells.
 * @param line - table row text.
 * @returns cell texts without the outer pipes.
 */
function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

/**
 * Display width of text in terminal columns: wide East Asian characters take two.
 * @param text - plain text.
 * @returns column count.
 */
export function displayWidth(text: string): number {
  let width = 0
  for (const char of text) {
    const code = char.codePointAt(0)!
    width += (code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3)
      || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60)
      || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f300 && code <= 0x1faff) || (code >= 0x20000 && code <= 0x3fffd))) ? 2 : 1
  }
  return width
}

/**
 * Remove inline Markdown markers so cell widths match what is displayed.
 * @param text - cell text.
 * @returns the visible text.
 */
function visibleText(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1').replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/(^|\W)[*_]([^*_\s][^*_]*)[*_]/g, '$1$2')
}

/**
 * Pad a cell to its column width.
 * @param text - cell text.
 * @param width - column width.
 * @param align - column alignment.
 * @returns the padded text.
 */
function pad(text: string, width: number, align: 'left' | 'right' | 'center'): string {
  const gap = Math.max(0, width - displayWidth(visibleText(text)))
  if (align === 'right') return ' '.repeat(gap) + text
  if (align === 'center') return ' '.repeat(Math.floor(gap / 2)) + text + ' '.repeat(Math.ceil(gap / 2))
  return text + ' '.repeat(gap)
}

/** A pipe table with aligned columns and a rule under the header. */
function Table({ header, align, rows }: { header: string[]; align: ('left' | 'right' | 'center')[]; rows: string[][] }): ReactNode {
  const columns = Math.max(header.length, ...rows.map(row => row.length))
  const widths = Array.from({ length: columns }, (_, column) =>
    Math.max(...[header, ...rows].map(row => displayWidth(visibleText(row[column] ?? '')))))
  const line = (row: string[], bold: boolean): ReactNode => (
    <Text>
      {widths.map((width, column) => (
        <Text key={column}>
          <Text color={theme.border}>{column === 0 ? '│ ' : ' │ '}</Text>
          {bold
            ? <Text bold color={theme.strong}>{pad(visibleText(row[column] ?? ''), width, align[column] ?? 'left')}</Text>
            : <Inline text={pad(row[column] ?? '', width, align[column] ?? 'left')} />}
        </Text>
      ))}
      <Text color={theme.border}> │</Text>
    </Text>
  )
  const rule = (left: string, middle: string, right: string): ReactNode => (
    <Text color={theme.border}>{left}{widths.map(width => '─'.repeat(width + 2)).join(middle)}{right}</Text>
  )
  return (
    <Box flexDirection="column" flexShrink={0}>
      {rule('┌', '┬', '┐')}
      {line(header, true)}
      {rule('├', '┼', '┤')}
      {rows.map((row, index) => <Box key={index}>{line(row, false)}</Box>)}
      {rule('└', '┴', '┘')}
    </Box>
  )
}

/**
 * Split Markdown source into line-level blocks.
 * @param source - Markdown text; an unclosed fence (still streaming) is treated as code to the end.
 * @returns blocks in source order.
 */
function parseBlocks(source: string): Block[] {
  const blocks: Block[] = []
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fence = /^\s*```\s*([\w+-]*)/.exec(line)
    if (fence !== null) {
      const code: string[] = []
      i++
      while (i < lines.length && !/^\s*```/.test(lines[i]!)) code.push(lines[i++]!)
      blocks.push({ kind: 'code', lang: fence[1] ?? '', lines: code })
      continue
    }
    // A pipe table: header row, then a delimiter row such as |---|:--:|---:|.
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      const header = splitRow(line)
      const align = splitRow(lines[i + 1]!).map(cell => cell.startsWith(':') && cell.endsWith(':')
        ? 'center' as const
        : cell.endsWith(':') ? 'right' as const : 'left' as const)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) rows.push(splitRow(lines[i++]!))
      i--
      blocks.push({ kind: 'table', header, align, rows })
      continue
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

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*\s][^*]*\*)|(_[^_\s][^_]*_)|(\[[^\]]+\]\([^)]+\))/g

/**
 * Render inline Markdown spans inside one line.
 * @param text - line text.
 * @returns Ink text nodes.
 */
export function Inline({ text, color }: { text: string; color?: string }): ReactNode {
  const parts: ReactNode[] = []
  let last = 0
  let key = 0
  for (const match of text.matchAll(INLINE)) {
    const index = match.index
    if (index > last) parts.push(text.slice(last, index))
    const token = match[0]
    if (token.startsWith('`')) parts.push(<Text key={key++} color={theme.code}>{token.slice(1, -1)}</Text>)
    else if (token.startsWith('**') || token.startsWith('__')) parts.push(<Text key={key++} bold color={theme.strong}>{token.slice(2, -2)}</Text>)
    else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)!
      parts.push(<Text key={key++} color={theme.cell} underline>{link[1]}</Text>)
    } else parts.push(<Text key={key++} italic color={theme.text}>{token.slice(1, -1)}</Text>)
    last = index + token.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <Text color={color ?? theme.text}>{parts}</Text>
}

/**
 * Render a Markdown document.
 * @param props.text - Markdown source.
 * @returns a column of block elements.
 */
export function Markdown({ text }: { text: string }): ReactNode {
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
                <Text bold color={block.level <= 2 ? theme.strong : theme.cell}>{block.text}</Text>
              </Box>
            )
          case 'item':
            return (
              <Box key={index} marginLeft={block.depth * 2} flexShrink={0}>
                <Text color={theme.dim}>{block.marker} </Text>
                <Box flexGrow={1}><Inline text={block.text} /></Box>
              </Box>
            )
          case 'quote':
            return (
              <Box key={index} flexShrink={0}>
                <Text color={theme.border}>▎ </Text>
                <Inline text={block.text} color={theme.dim} />
              </Box>
            )
          case 'table':
            return <Table key={index} header={block.header} align={block.align} rows={block.rows} />
          case 'rule':
            return <Text key={index} color={theme.border}>{'─'.repeat(40)}</Text>
          case 'blank':
            return <Text key={index}> </Text>
          case 'text':
            return <Inline key={index} text={block.text} />
        }
      })}
    </Box>
  )
}
