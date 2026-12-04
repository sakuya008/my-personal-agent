/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * The prompt box: multi-line editing, history, and slash-command completion.
 * @module my-personal-agent-tui/ui/input
 */
import { Box, Text, useInput } from 'ink'
import { useState, type ReactNode } from 'react'
import type { CommandChoice } from '../engine.ts'
import { theme } from '../theme.ts'

interface PromptInputProps {
  /** Whether keystrokes reach the box (false while a picker or approval owns the keyboard). */
  readonly active: boolean
  readonly busy: boolean
  readonly commands: readonly CommandChoice[]
  /** Earlier submissions, oldest first. */
  readonly history: readonly string[]
  readonly onSubmit: (text: string) => void
  /** Ctrl+C on an empty box: the parent interrupts or exits. */
  readonly onEmptyInterrupt: () => void
}

/**
 * Locate the cursor's line and column.
 * @param value - box text.
 * @param cursor - cursor offset.
 * @returns zero-based line and column.
 */
function position(value: string, cursor: number): { line: number; column: number } {
  const before = value.slice(0, cursor).split('\n')
  return { line: before.length - 1, column: before.at(-1)!.length }
}

/** The bordered prompt with its completion menu. */
export function PromptInput({ active, busy, commands, history, onSubmit, onEmptyInterrupt }: PromptInputProps): ReactNode {
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)
  const [historyIndex, setHistoryIndex] = useState<number | null>(null)
  const [selected, setSelected] = useState(0)

  const slash = /^\/\S*$/.test(value)
  const suggestions = slash ? commands.filter(command => command.name.startsWith(value.slice(1).toLowerCase())).slice(0, 7) : []
  const choice = suggestions[Math.min(selected, suggestions.length - 1)]

  const replace = (next: string, nextCursor = next.length): void => {
    setValue(next)
    setCursor(nextCursor)
    setSelected(0)
  }
  const insert = (text: string): void => {
    replace(value.slice(0, cursor) + text + value.slice(cursor), cursor + text.length)
  }
  const submit = (text: string): void => {
    replace('')
    setHistoryIndex(null)
    onSubmit(text)
  }

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      if (value !== '') replace('')
      else onEmptyInterrupt()
      return
    }
    if ((key.tab && key.shift) || key.escape || (key.ctrl && input === 'd')) return
    if (key.return) {
      if (key.meta) {
        insert('\n')
      } else if (choice !== undefined && suggestions.length > 0) {
        submit(`/${choice.name}`)
      } else if (value.endsWith('\\') && cursor === value.length) {
        replace(`${value.slice(0, -1)}\n`)
      } else if (value.trim() !== '') {
        submit(value)
      }
      return
    }
    if (key.tab) {
      if (choice !== undefined) replace(`/${choice.name} `)
      return
    }
    const { line, column } = position(value, cursor)
    const lines = value.split('\n')
    if (key.upArrow || key.downArrow) {
      if (suggestions.length > 0) {
        setSelected(index => (index + (key.upArrow ? suggestions.length - 1 : 1)) % suggestions.length)
        return
      }
      const moveLine = key.upArrow ? line - 1 : line + 1
      if (moveLine >= 0 && moveLine < lines.length) {
        const offset = lines.slice(0, moveLine).reduce((sum, text) => sum + text.length + 1, 0)
        setCursor(offset + Math.min(column, lines[moveLine]!.length))
        return
      }
      if (history.length === 0) return
      if (key.upArrow) {
        const next = historyIndex === null ? history.length - 1 : Math.max(0, historyIndex - 1)
        setHistoryIndex(next)
        replace(history[next]!)
      } else if (historyIndex !== null) {
        const next = historyIndex + 1
        if (next >= history.length) {
          setHistoryIndex(null)
          replace('')
        } else {
          setHistoryIndex(next)
          replace(history[next]!)
        }
      }
      return
    }
    if (key.leftArrow) {
      setCursor(Math.max(0, cursor - 1))
      return
    }
    if (key.rightArrow) {
      setCursor(Math.min(value.length, cursor + 1))
      return
    }
    const lineStart = cursor - column
    const lineEnd = lineStart + lines[line]!.length
    if (key.home || (key.ctrl && input === 'a')) {
      setCursor(lineStart)
      return
    }
    if (key.end || (key.ctrl && input === 'e')) {
      setCursor(lineEnd)
      return
    }
    if (key.ctrl && input === 'u') {
      replace(value.slice(0, lineStart) + value.slice(cursor), lineStart)
      return
    }
    if (key.ctrl && input === 'k') {
      replace(value.slice(0, cursor) + value.slice(lineEnd), cursor)
      return
    }
    if (key.ctrl && input === 'w') {
      const start = value.slice(0, cursor).replace(/\S+\s*$/, '').length
      replace(value.slice(0, start) + value.slice(cursor), start)
      return
    }
    if (key.backspace || key.delete) {
      if (cursor > 0) replace(value.slice(0, cursor - 1) + value.slice(cursor), cursor - 1)
      return
    }
    if (key.ctrl || key.meta || input === '') return
    insert(input.replace(/\r\n?/g, '\n'))
  }, { isActive: active })

  const { line: cursorLine, column: cursorColumn } = position(value, cursor)
  const shown = value === '' ? null : value.split('\n')
  return (
    <Box flexDirection="column">
      <Box borderStyle="round" borderColor={active ? (busy ? theme.border : theme.beam) : theme.border} paddingX={1} flexDirection="column">
        {shown === null
          ? (
            <Text>
              <Text color={theme.beam} bold>› </Text>
              <Text inverse> </Text>
              <Text color={theme.dim}>{busy ? 'Queue a follow-up message…' : 'Ask anything, / for commands'}</Text>
            </Text>
          )
          : shown.map((text, index) => (
            <Text key={index}>
              <Text color={theme.beam} bold>{index === 0 ? '› ' : '  '}</Text>
              {index === cursorLine && active
                ? (
                  <>
                    <Text color={theme.text}>{text.slice(0, cursorColumn)}</Text>
                    <Text inverse>{text[cursorColumn] ?? ' '}</Text>
                    <Text color={theme.text}>{text.slice(cursorColumn + 1)}</Text>
                  </>
                )
                : <Text color={theme.text}>{text === '' ? ' ' : text}</Text>}
            </Text>
          ))}
      </Box>
      {suggestions.length > 0 && active && (
        <Box flexDirection="column" paddingX={2}>
          {suggestions.map(command => (
            <Text key={command.name}>
              <Text color={command === choice ? theme.beam : theme.text} bold={command === choice}>/{command.name.padEnd(14)}</Text>
              <Text color={theme.dim}>{command.description}</Text>
            </Text>
          ))}
        </Box>
      )}
    </Box>
  )
}
