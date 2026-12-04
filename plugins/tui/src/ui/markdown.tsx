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
    else if (token.startsWith('**') || token.startsWith('__')) parts.push(<Text key={key++} bold>{token.slice(2, -2)}</Text>)
    else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)!
      parts.push(<Text key={key++} color={theme.beam} underline>{link[1]}</Text>)
    } else parts.push(<Text key={key++} italic>{token.slice(1, -1)}</Text>)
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
    <Box flexDirection="column">
      {parseBlocks(text).map((block, index) => {
        switch (block.kind) {
          case 'code':
            return (
              <Box key={index} flexDirection="column" borderStyle="round" borderColor={theme.border} paddingX={1} marginY={0}>
                {block.lang !== '' && <Text color={theme.dim}>{block.lang}</Text>}
                {block.lines.map((line, row) => <Text key={row} color={theme.code}>{line === '' ? ' ' : line}</Text>)}
              </Box>
            )
          case 'heading':
            return <Text key={index} bold color={block.level <= 2 ? theme.beam : theme.cell}>{block.text}</Text>
          case 'item':
            return (
              <Box key={index} marginLeft={block.depth * 2}>
                <Text color={theme.cell}>{block.marker} </Text>
                <Box flexGrow={1}><Inline text={block.text} /></Box>
              </Box>
            )
          case 'quote':
            return (
              <Box key={index}>
                <Text color={theme.border}>▎ </Text>
                <Inline text={block.text} color={theme.dim} />
              </Box>
            )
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
