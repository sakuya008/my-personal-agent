/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * The prompt box: grapheme-safe multi-line editing with scrollable viewport, draft-preserving
 * history, slash-command completion, and async `@` workspace file completion.
 * @module my-personal-agent-tui/ui/input
 */
import { Box, Text, useInput, usePaste } from 'ink'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { extractDroppedFilePaths, formatBytes, type PendingAttachment } from '../attachments.ts'
import type { CommandChoice, SendDelivery } from '../engine.ts'
import { theme } from '../theme.ts'
import { matchWorkspaceFiles, subscribeWorkspaceFiles } from '../workspace.ts'
import {
  clipCells,
  graphemeAt,
  nextGraphemeOffset,
  offsetForVisualColumn,
  prevGraphemeOffset,
  visualColumnAt,
} from './text.ts'

/** Most commands shown at once in the completion menu. */
const MENU_ROWS = 8
/** Maximum visible lines inside the prompt box before vertical viewport scrolling kicks in. */
const MAX_VISIBLE_LINES = 8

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
  /** Notify parent whenever a completion dropdown opens or closes (for Esc arbitration). */
  readonly onMenuOpenChange?: (open: boolean) => void
  /** Notify parent whether the text buffer is currently empty (for Ctrl+D guard). */
  readonly onEmptyStateChange?: (empty: boolean) => void
}

/** Locate the cursor's zero-based line and UTF-16 offset within that line. */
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
  onMenuOpenChange,
  onEmptyStateChange,
}: PromptInputProps): ReactNode {
  const [value, setValue] = useState('')
  const [cursor, setCursor] = useState(0)
  const [historyIndex, setHistoryIndex] = useState<number | null>(null)
  const [selected, setSelected] = useState(0)
  const [busyDelivery, setBusyDelivery] = useState<SendDelivery>('steer')
  const [dismissedAt, setDismissedAt] = useState<string | null>(null)
  const [dismissedSlash, setDismissedSlash] = useState<string | null>(null)
  const [reverseSearch, setReverseSearch] = useState<{ readonly query: string; readonly matchIndex: number } | null>(null)
  const [workspaceRev, setWorkspaceRev] = useState(0)

  const valueRef = useRef(value)
  const cursorRef = useRef(cursor)
  const draftRef = useRef('')
  valueRef.current = value
  cursorRef.current = cursor

  // Subscribe to background workspace file index refreshes so `@` completion never blocks render.
  useEffect(() => subscribeWorkspaceFiles(cwd, () => { setWorkspaceRev(rev => rev + 1) }), [cwd])

  const slash = /^\/\S*$/.test(value)
  const suggestions = slash && value !== dismissedSlash
    ? commands.filter(command => command.name.startsWith(value.slice(1).toLowerCase()))
    : []
  const choice = suggestions[Math.min(selected, suggestions.length - 1)]

  // `@query` workspace file completion right before the cursor (inactive when slash menu is open).
  const atMatch = !slash ? /(?:^|\s)@([^\s]*)$/.exec(value.slice(0, cursor)) : null
  const atQuery = atMatch !== null ? atMatch[1]! : null
  const atToken = atQuery !== null ? `@${atQuery}` : null
  const fileSuggestions = useMemo(
    () => (atQuery !== null && atToken !== dismissedAt ? matchWorkspaceFiles(cwd, atQuery, 24) : []),
    [atQuery, atToken, dismissedAt, cwd, workspaceRev],
  )
  const fileChoice = fileSuggestions[Math.min(selected, fileSuggestions.length - 1)]

  const reverseMatches = useMemo(() => {
    if (reverseSearch === null) return []
    const q = reverseSearch.query.toLowerCase()
    const matches: string[] = []
    for (let i = history.length - 1; i >= 0; i--) {
      const entry = history[i]!
      if (q === '' || entry.toLowerCase().includes(q)) matches.push(entry)
    }
    return matches
  }, [reverseSearch, history])
  const reverseHit = reverseSearch !== null && reverseMatches.length > 0
    ? reverseMatches[reverseSearch.matchIndex % reverseMatches.length]
    : undefined

  const menuLength = suggestions.length > 0 ? suggestions.length : fileSuggestions.length
  const menuOpen = active && (menuLength > 0 || reverseSearch !== null)

  useEffect(() => { onMenuOpenChange?.(menuOpen) }, [menuOpen, onMenuOpenChange])
  useEffect(() => { onEmptyStateChange?.(value === '' && attachments.length === 0) }, [value, attachments.length, onEmptyStateChange])

  // Keep the highlighted item centered smoothly inside the visible window of the active menu.
  const highlighted = Math.min(selected, Math.max(0, menuLength - 1))
  const windowStart = Math.max(0, Math.min(highlighted - Math.floor(MENU_ROWS / 2), Math.max(0, menuLength - MENU_ROWS)))

  const replace = (next: string, nextCursor = next.length): void => {
    const clamped = Math.max(0, Math.min(next.length, nextCursor))
    valueRef.current = next
    cursorRef.current = clamped
    setValue(next)
    setCursor(clamped)
    setSelected(0)
    setDismissedAt(null)
    setDismissedSlash(null)
  }

  const insertLatest = (text: string): void => {
    const currentValue = valueRef.current
    const currentCursor = cursorRef.current
    replace(currentValue.slice(0, currentCursor) + text + currentValue.slice(currentCursor), currentCursor + text.length)
  }

  const applyFileChoice = (filePath: string): void => {
    if (atQuery === null) return
    const replaceStart = cursor - atQuery.length - 1
    const formatted = /\s/.test(filePath) ? `@"${filePath}" ` : `@${filePath} `
    replace(value.slice(0, replaceStart) + formatted + value.slice(cursor), replaceStart + formatted.length)
  }

  const submit = (text: string): void => {
    replace('')
    setHistoryIndex(null)
    draftRef.current = ''
    onSubmit(text, busy ? busyDelivery : 'followup')
  }

  const handlePastedText = (raw: string): void => {
    const dropped = extractDroppedFilePaths(raw, cwd)
    if (dropped !== undefined) {
      const current = valueRef.current.trim()
      if (current === '/file' || current === '/attach') replace('')
      onAttachFiles(dropped)
      return
    }
    insertLatest(raw.replace(/\r\n?/g, '\n'))
  }

  usePaste((text) => {
    handlePastedText(text)
  }, { isActive: active })

  useInput((input, key) => {
    if (reverseSearch !== null) {
      if (key.escape || (key.ctrl && (input === 'c' || input === 'g'))) {
        setReverseSearch(null)
        return
      }
      if (key.ctrl && input === 'r') {
        if (reverseMatches.length > 0) {
          setReverseSearch(prev => prev === null ? null : { query: prev.query, matchIndex: (prev.matchIndex + 1) % reverseMatches.length })
        }
        return
      }
      if (key.return || key.tab || key.rightArrow) {
        if (reverseHit !== undefined) replace(reverseHit)
        setReverseSearch(null)
        return
      }
      if (key.backspace || key.delete) {
        if (reverseSearch.query.length > 0) {
          const prev = prevGraphemeOffset(reverseSearch.query, reverseSearch.query.length)
          setReverseSearch({ query: reverseSearch.query.slice(0, prev), matchIndex: 0 })
        }
        return
      }
      if (!key.ctrl && !key.meta && input !== '') {
        setReverseSearch({ query: reverseSearch.query + input.replace(/\r\n?/g, ' '), matchIndex: 0 })
      }
      return
    }
    if (key.ctrl && input === 'r') {
      setReverseSearch({ query: '', matchIndex: 0 })
      return
    }
    if (key.ctrl && input === 'c') {
      if (value !== '' || attachments.length > 0) {
        replace('')
        setHistoryIndex(null)
        draftRef.current = ''
        onClearAttachments()
      } else {
        onEmptyInterrupt()
      }
      return
    }
    if ((key.ctrl || key.meta) && input.toLowerCase() === 'v') {
      void onClipboardPaste().then((text) => {
        if (text !== undefined) insertLatest(text.replace(/\r\n?/g, '\n'))
      })
      return
    }
    if (key.escape) {
      if (suggestions.length > 0) {
        setDismissedSlash(value)
        return
      }
      if (fileSuggestions.length > 0 && atToken !== null) {
        setDismissedAt(atToken)
        return
      }
      return
    }
    if (key.ctrl && input === 'd') {
      // Standard readline: Ctrl+D forward-deletes when non-empty; App handles EOF when empty.
      if (cursor < value.length) {
        const next = nextGraphemeOffset(value, cursor)
        replace(value.slice(0, cursor) + value.slice(next), cursor)
      }
      return
    }
    if ((key.tab && key.shift) || (key.ctrl && input === 'o')) return
    if (key.return) {
      if (key.meta || key.shift) {
        insertLatest('\n')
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
        const visualCol = visualColumnAt(lines[line]!, column)
        const offset = lines.slice(0, moveLine).reduce((sum, text) => sum + text.length + 1, 0)
        const targetColOffset = offsetForVisualColumn(lines[moveLine]!, visualCol)
        setCursor(offset + targetColOffset)
        return
      }
      if (history.length === 0) return
      if (key.upArrow) {
        if (historyIndex === null) draftRef.current = value
        const next = historyIndex === null ? history.length - 1 : Math.max(0, historyIndex - 1)
        setHistoryIndex(next)
        replace(history[next]!)
      } else if (historyIndex !== null) {
        const next = historyIndex + 1
        if (next >= history.length) {
          setHistoryIndex(null)
          replace(draftRef.current)
        } else {
          setHistoryIndex(next)
          replace(history[next]!)
        }
      }
      return
    }
    if (key.leftArrow) {
      if (value === '' && attachments.length === 0 && !busy) onOpenSessions()
      else if (cursor > 0) setCursor(prevGraphemeOffset(value, cursor))
      return
    }
    if (key.rightArrow) {
      if (cursor < value.length) setCursor(nextGraphemeOffset(value, cursor))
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
      // Delete one word backwards within the current line only (do not cross newlines).
      const beforeInLine = value.slice(lineStart, cursor)
      const trimmedInLine = beforeInLine.replace(/\S+[ \t]*$/, '')
      const nextCursor = lineStart + trimmedInLine.length
      replace(value.slice(0, nextCursor) + value.slice(cursor), nextCursor)
      return
    }
    if (key.backspace) {
      if (cursor > 0) {
        const prev = prevGraphemeOffset(value, cursor)
        replace(value.slice(0, prev) + value.slice(cursor), prev)
      } else if (value === '' && attachments.length > 0) {
        onRemoveLastAttachment()
      }
      return
    }
    if (key.delete) {
      if (cursor < value.length) {
        const next = nextGraphemeOffset(value, cursor)
        replace(value.slice(0, cursor) + value.slice(next), cursor)
      }
      return
    }
    if (key.ctrl || key.meta || input === '') return
    if (input.length > 2) {
      handlePastedText(input)
      return
    }
    insertLatest(input.replace(/\r\n?/g, '\n'))
  }, { isActive: active })

  const { line: cursorLine, column: cursorColumn } = position(value, cursor)
  const shown = value === '' ? null : value.split('\n')
  const totalLines = shown?.length ?? 0
  const visibleStart = totalLines <= MAX_VISIBLE_LINES
    ? 0
    : Math.max(0, Math.min(cursorLine - Math.floor(MAX_VISIBLE_LINES / 2), totalLines - MAX_VISIBLE_LINES))
  const visibleEnd = Math.min(totalLines, visibleStart + MAX_VISIBLE_LINES)
  const hiddenAbove = visibleStart
  const hiddenBelow = Math.max(0, totalLines - visibleEnd)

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
        {hiddenAbove > 0 && (
          <Text color={theme.dim}>  ↑ {hiddenAbove} more {hiddenAbove === 1 ? 'line' : 'lines'}</Text>
        )}
        {shown === null
          ? (
            <Text>
              <Text color={theme.beam} bold>› </Text>
              {active && <Text inverse> </Text>}
              <Text color={theme.dim}>{placeholder}</Text>
            </Text>
          )
          : shown.slice(visibleStart, visibleEnd).map((text, offset) => {
            const index = visibleStart + offset
            const atCursor = index === cursorLine && active
            const cell = atCursor ? graphemeAt(text, cursorColumn) : undefined
            return (
              <Text key={index}>
                <Text color={theme.beam} bold>{index === 0 ? '› ' : '  '}</Text>
                {atCursor && cell !== undefined
                  ? (
                    <>
                      <Text color={theme.text}>{text.slice(0, cursorColumn)}</Text>
                      <Text inverse>{cell.segment}</Text>
                      <Text color={theme.text}>{text.slice(cell.end)}</Text>
                    </>
                  )
                  : <Text color={theme.text}>{text === '' ? ' ' : text}</Text>}
              </Text>
            )
          })}
        {hiddenBelow > 0 && (
          <Text color={theme.dim}>  ↓ {hiddenBelow} more {hiddenBelow === 1 ? 'line' : 'lines'}</Text>
        )}
        {reverseSearch !== null && (
          <Text wrap="truncate-end">
            <Text color={theme.cell} bold>(reverse-i-search) </Text>
            <Text color={theme.strong}>`{reverseSearch.query}`</Text>
            <Text color={theme.dim}>: </Text>
            {reverseHit !== undefined
              ? <Text color={theme.beam}>{clipCells(reverseHit.replace(/\s+/g, ' '), 60)}</Text>
              : <Text color={theme.error}>no match</Text>}
            <Text color={theme.dim}>
              {reverseMatches.length > 0
                ? `  (${(reverseSearch.matchIndex % reverseMatches.length) + 1}/${reverseMatches.length} · ctrl+r next · enter accept · esc cancel)`
                : '  (esc cancel)'}
            </Text>
          </Text>
        )}
      </Box>
      {suggestions.length > 0 && active && (
        <Box flexDirection="column" paddingX={2}>
          {windowStart > 0 && <Text color={theme.dim}>  ↑ {windowStart} more</Text>}
          {suggestions.slice(windowStart, windowStart + MENU_ROWS).map(command => (
            <Text key={command.name} wrap="truncate-end">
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
            <Text key={filePath} color={filePath === fileChoice ? theme.beam : theme.text} bold={filePath === fileChoice} wrap="truncate-end">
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
