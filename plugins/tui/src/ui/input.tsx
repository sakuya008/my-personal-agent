/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * The prompt box: multi-line editing, history, and slash-command completion.
 * @module my-personal-agent-tui/ui/input
 */
import { Box, Text, useInput, usePaste } from 'ink'
import { useMemo, useState, type ReactNode } from 'react'
import { extractDroppedFilePaths, formatBytes, type PendingAttachment } from '../attachments.ts'
import type { CommandChoice, SendDelivery } from '../engine.ts'
import { theme } from '../theme.ts'
import { matchWorkspaceFiles } from '../workspace.ts'

/** Most commands shown at once in the completion menu. */
const MENU_ROWS = 8

interface PromptInputProps {
  /** Whether keystrokes reach the box (false while a picker or approval owns the keyboard). */
  readonly active: boolean
  readonly busy: boolean
  readonly cwd: string
  readonly commands: readonly CommandChoice[]
  /** Earlier submissions, oldest first. */
  readonly history: readonly string[]
  /** Staged images and files waiting to be sent with the next prompt. */
  readonly attachments: readonly PendingAttachment[]
  readonly onSubmit: (text: string, delivery: SendDelivery) => void
  readonly onAttachFiles: (paths: readonly string[]) => void
  readonly onClipboardPaste: () => Promise<string | undefined>
  readonly onRemoveLastAttachment: () => boolean
  readonly onClearAttachments: () => void
  /** Left arrow on an empty box: slide into the historical sessions browser. */
  readonly onOpenSessions: () => void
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
export function PromptInput({
  active,
  busy,
  cwd,
  commands,
  history,
  attachments,
  onSubmit,
  onAttachFiles,
  onClipboardPaste,
  onRemoveLastAttachment,
  onClearAttachments,
  onOpenSessions,
  onEmptyInterrupt,
}: PromptInputProps): ReactNode {
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)
  const [historyIndex, setHistoryIndex] = useState<number | null>(null)
  const [selected, setSelected] = useState(0)
  const [busyDelivery, setBusyDelivery] = useState<SendDelivery>('steer')
  const [dismissedAt, setDismissedAt] = useState<string | null>(null)

  const slash = /^\/\S*$/.test(value)
  const suggestions = slash ? commands.filter(command => command.name.startsWith(value.slice(1).toLowerCase())) : []
  const choice = suggestions[Math.min(selected, suggestions.length - 1)]

  // `@query` workspace file completion right before the cursor (inactive when slash menu is open).
  const atMatch = !slash ? /(?:^|\s)@([^\s]*)$/.exec(value.slice(0, cursor)) : null
  const atQuery = atMatch !== null ? atMatch[1]! : null
  const atToken = atQuery !== null ? `@${atQuery}` : null
  const fileSuggestions = useMemo(
    () => (atQuery !== null && atToken !== dismissedAt ? matchWorkspaceFiles(cwd, atQuery, 24) : []),
    [atQuery, atToken, dismissedAt, cwd],
  )
  const fileChoice = fileSuggestions[Math.min(selected, fileSuggestions.length - 1)]

  const menuLength = suggestions.length > 0 ? suggestions.length : fileSuggestions.length
  // Keep the highlighted item inside the visible window of the active menu.
  const highlighted = Math.min(selected, Math.max(0, menuLength - 1))
  const windowStart = Math.max(0, Math.min(highlighted - MENU_ROWS + 1, menuLength - MENU_ROWS))

  const replace = (next: string, nextCursor = next.length): void => {
    setValue(next)
    setCursor(nextCursor)
    setSelected(0)
    setDismissedAt(null)
  }
  const applyFileChoice = (filePath: string): void => {
    if (atQuery === null) return
    const replaceStart = cursor - atQuery.length - 1
    const inserted = `@${filePath} `
    replace(value.slice(0, replaceStart) + inserted + value.slice(cursor), replaceStart + inserted.length)
  }
  const insert = (text: string): void => {
    replace(value.slice(0, cursor) + text + value.slice(cursor), cursor + text.length)
  }
  const submit = (text: string): void => {
    replace('')
    setHistoryIndex(null)
    onSubmit(text, busy ? busyDelivery : 'followup')
  }

  const handlePastedText = (raw: string): void => {
    const dropped = extractDroppedFilePaths(raw, cwd)
    if (dropped !== undefined) {
      if (value.trim() === '/file' || value.trim() === '/attach') replace('')
      onAttachFiles(dropped)
      return
    }
    insert(raw.replace(/\r\n?/g, '\n'))
  }

  usePaste((text) => {
    handlePastedText(text)
  }, { isActive: active })

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      if (value !== '' || attachments.length > 0) {
        replace('')
        onClearAttachments()
      } else {
        onEmptyInterrupt()
      }
      return
    }
    if ((key.ctrl || key.meta) && input.toLowerCase() === 'v') {
      void onClipboardPaste().then((text) => {
        if (text !== undefined) insert(text.replace(/\r\n?/g, '\n'))
      })
      return
    }
    if (key.escape && fileSuggestions.length > 0 && atToken !== null) {
      setDismissedAt(atToken)
      return
    }
    if ((key.tab && key.shift) || key.escape || (key.ctrl && (input === 'd' || input === 'o'))) return
    if (key.return) {
      if (key.meta) {
        insert('\n')
      } else if (choice !== undefined && suggestions.length > 0) {
        submit(`/${choice.name}`)
      } else if (fileChoice !== undefined && fileSuggestions.length > 0) {
        applyFileChoice(fileChoice)
      } else if (value.endsWith('\\') && cursor === value.length) {
        replace(`${value.slice(0, -1)}\n`)
      } else if (value.trim() !== '' || attachments.length > 0) {
        submit(value)
      }
      return
    }
    if (key.tab) {
      if (choice !== undefined) replace(`/${choice.name} `)
      else if (fileChoice !== undefined && fileSuggestions.length > 0) applyFileChoice(fileChoice)
      else if (busy) setBusyDelivery(mode => mode === 'steer' ? 'followup' : 'steer')
      return
    }
    const { line, column } = position(value, cursor)
    const lines = value.split('\n')
    if (key.upArrow || key.downArrow) {
      if (menuLength > 0) {
        setSelected(index => (index + (key.upArrow ? menuLength - 1 : 1)) % menuLength)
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
      if (value === '') onOpenSessions()
      else setCursor(Math.max(0, cursor - 1))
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
      else if (value === '' && attachments.length > 0) onRemoveLastAttachment()
      return
    }
    if (key.ctrl || key.meta || input === '') return
    if (input.length > 2) {
      handlePastedText(input)
      return
    }
    insert(input.replace(/\r\n?/g, '\n'))
  }, { isActive: active })

  const { line: cursorLine, column: cursorColumn } = position(value, cursor)
  const shown = value === '' ? null : value.split('\n')
  const placeholder = busy
    ? (busyDelivery === 'steer'
      ? '» Steer next step immediately… (tab switches to queue)'
      : '◦ Queue for next turn… (tab switches to steer)')
    : attachments.length > 0
      ? 'Add a note, or enter to send attachments'
      : 'Ask anything · ← sessions · / commands · @ files · ctrl+v paste'
  const borderColor = !active
    ? theme.border
    : busy
      ? (busyDelivery === 'steer' ? theme.cell : theme.border)
      : theme.beam
  return (
    <Box flexDirection="column" flexShrink={0}>
      <Box borderStyle="round" borderColor={borderColor} paddingX={1} flexDirection="column">
        {busy && value !== '' && (
          <Text color={busyDelivery === 'steer' ? theme.warn : theme.beam}>
            {busyDelivery === 'steer' ? '» Steer (tab → queue)' : '◦ Queue (tab → steer)'}
          </Text>
        )}
        {attachments.length > 0 && (
          <Box flexDirection="row" flexWrap="wrap" marginBottom={0}>
            <Text color={theme.cell} bold>📎 </Text>
            {attachments.map((attachment, index) => (
              <Text key={attachment.id}>
                {index > 0 && <Text color={theme.dim}>  ·  </Text>}
                <Text color={attachment.kind === 'image' ? theme.beam : theme.ok}>
                  [{attachment.kind === 'image' ? 'Image' : 'File'} #{index + 1}]
                </Text>
                <Text color={theme.text}> {attachment.name}</Text>
                <Text color={theme.dim}> ({formatBytes(attachment.bytes)})</Text>
              </Text>
            ))}
          </Box>
        )}
        {shown === null
          ? (
            <Text>
              <Text color={theme.beam} bold>› </Text>
              {active && <Text inverse> </Text>}
              <Text color={theme.dim}>{placeholder}</Text>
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
          {windowStart > 0 && <Text color={theme.dim}>  ↑ {windowStart} more</Text>}
          {suggestions.slice(windowStart, windowStart + MENU_ROWS).map(command => (
            <Text key={command.name}>
              <Text color={command === choice ? theme.beam : theme.text} bold={command === choice}>/{command.name.padEnd(14)}</Text>
              <Text color={theme.dim}>{command.description}</Text>
            </Text>
          ))}
          {suggestions.length > windowStart + MENU_ROWS && (
            <Text color={theme.dim}>  ↓ {suggestions.length - windowStart - MENU_ROWS} more</Text>
          )}
        </Box>
      )}
      {suggestions.length === 0 && fileSuggestions.length > 0 && active && (
        <Box flexDirection="column" paddingX={2}>
          {windowStart > 0 && <Text color={theme.dim}>  ↑ {windowStart} more</Text>}
          {fileSuggestions.slice(windowStart, windowStart + MENU_ROWS).map(filePath => (
            <Text key={filePath} color={filePath === fileChoice ? theme.beam : theme.text} bold={filePath === fileChoice}>
              {filePath === fileChoice ? '❯ ' : '  '}@{filePath}
            </Text>
          ))}
          {fileSuggestions.length > windowStart + MENU_ROWS && (
            <Text color={theme.dim}>  ↓ {fileSuggestions.length - windowStart - MENU_ROWS} more</Text>
          )}
        </Box>
      )}
    </Box>
  )
}
