/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Presentational components: the brand header, transcript entries, the working indicator, the
 * footer, and the approval and resume pickers.
 * @module my-personal-agent-tui/ui/views
 */
import { Box, Text } from 'ink'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import type {
  ContextUsage,
  GoalBanner,
  ImageViewerState,
  InboxEntry,
  Item,
  JobSummary,
  ModelChoice,
  PendingApproval,
  SessionBrowserState,
  SessionPreview,
} from '../engine.ts'
import { markCells, parseHex, type MarkCell } from '../mark.ts'
import { modeColor, theme } from '../theme.ts'
import { displayWidth, Inline, Markdown } from './markdown.tsx'

/**
 * Estimate how many terminal rows one Markdown source line may occupy after wrapping and block
 * chrome (heading margin, code-block border, table rules). Slightly conservative so dynamic Ink
 * regions stay strictly below the terminal viewport height and never stamp duplicates into scrollback.
 */
function estimateLineRows(line: string, maxCols: number): number {
  // Reserve ~22% column slack for word-boundary wrapping (Latin/number tokens, quotes, list indents).
  const cols = Math.max(16, Math.floor(Math.max(20, maxCols) * 0.78))
  let rows = Math.max(1, Math.ceil(Math.max(1, displayWidth(line)) / cols))
  if (/^#{1,6}\s/.test(line)) rows += 1
  if (/^\s*```/.test(line)) rows += 2
  if (/^\s*\|.*\|\s*$/.test(line)) rows += 1
  if (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)) rows += 3
  return rows
}

/** Keep the trailing lines of `text` that fit within `maxRows` visual terminal rows. */
export function tailVisualLines(text: string, maxRows: number, maxCols: number): {
  readonly text: string
  readonly omittedLines: number
} {
  const budget = Math.max(2, maxRows)
  const cols = Math.max(20, maxCols)
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let used = 0
  let start = lines.length
  for (let i = lines.length - 1; i >= 0; i--) {
    const cost = estimateLineRows(lines[i]!, cols)
    if (used + cost > budget) break
    used += cost
    start = i
  }
  if (start === 0) return { text, omittedLines: 0 }
  if (start === lines.length) {
    // Even the last single line exceeds the row budget: keep its tail characters.
    const last = lines.at(-1) ?? ''
    const maxChars = Math.max(20, Math.floor((budget * cols) / 2))
    const slice = last.length > maxChars ? `…${last.slice(-(maxChars - 1))}` : last
    return { text: slice, omittedLines: Math.max(1, lines.length - 1) }
  }
  const omitted = lines.slice(0, start)
  const kept = lines.slice(start)
  // If we cut inside an open fenced code block, reopen the fence so Markdown stays balanced.
  const openFences = omitted.filter(line => /^\s*```/.test(line)).length
  const prefix = openFences % 2 === 1 ? '```\n' : ''
  return { text: `${prefix}${kept.join('\n')}`, omittedLines: start }
}

/** Keep the leading lines of `text` that fit within `maxRows` visual terminal rows. */
function headVisualLines(text: string, maxRows: number, maxCols: number): {
  readonly text: string
  readonly omittedLines: number
} {
  const budget = Math.max(2, maxRows)
  const cols = Math.max(20, maxCols)
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let used = 0
  let end = 0
  for (let i = 0; i < lines.length; i++) {
    const cost = estimateLineRows(lines[i]!, cols)
    if (used + cost > budget) break
    used += cost
    end = i + 1
  }
  if (end >= lines.length) return { text, omittedLines: 0 }
  const kept = lines.slice(0, Math.max(1, end))
  const openFences = kept.filter(line => /^\s*```/.test(line)).length
  const suffix = openFences % 2 === 1 ? '\n```' : ''
  return { text: `${kept.join('\n')}${suffix}`, omittedLines: lines.length - kept.length }
}


/**
 * Shorten a path under the home directory to `~`.
 * @param path - absolute path.
 * @returns the display path.
 */
function tildePath(path: string): string {
  const home = process.env.HOME
  return home !== undefined && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path
}

/**
 * One cell of the mark; colours are passed only when present.
 * @param props.cell - the mark cell.
 * @returns the coloured character.
 */
function MarkGlyph({ cell }: { cell: MarkCell }): ReactNode {
  return <Text {...(cell.fg === undefined ? {} : { color: cell.fg })}>{cell.char}</Text>
}

/** The brand mark beside (or above, on narrower terminals) the product name, model, and working directory. */
export function Header({ model, effort, cwd, version, background, subagentsEnabled, columns }: {
  model: string
  effort?: string | undefined
  cwd: string
  version: string
  /** Terminal background the mark's edges blend toward. */
  background: string
  subagentsEnabled: boolean
  /** Terminal width in columns; stacks the metadata beneath the wider logo when narrow. */
  columns: number
}): ReactNode {
  const mark = useMemo(() => markCells(background), [background])
  const markWidth = mark[0]?.length ?? 0
  const sideBySide = columns >= markWidth + 3 + 62
  return (
    <Box flexDirection={sideBySide ? 'row' : 'column'} marginTop={1} marginBottom={1}>
      <Box flexDirection="column" marginRight={sideBySide ? 3 : 0} marginBottom={sideBySide ? 0 : 1}>
        {mark.map((row, index) => (
          <Text key={index}>{row.map((cell, column) => <MarkGlyph key={column} cell={cell} />)}</Text>
        ))}
      </Box>
      <Box flexDirection="column" justifyContent="center">
        <Text>
          <Text bold color={theme.strong}>Captura</Text>
          <Text color={theme.dim}>  v{version}</Text>
        </Text>
        <Text color={theme.dim}>
          {model}
          {effort === undefined ? '' : ` · ${effort}`}
          {subagentsEnabled ? ' · subagents' : ' · no-subagents'}
        </Text>
        <Text color={theme.dim}>{tildePath(cwd)}</Text>
        <Text> </Text>
        <Text color={theme.dim}>← sessions · /new · /help · shift+tab mode · ctrl+v paste image/file</Text>
      </Box>
    </Box>
  )
}

const TOOL_NAMES: Readonly<Record<string, string>> = {
  bash: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', glob: 'Glob', grep: 'Grep',
  web_fetch: 'Fetch', todo_write: 'Todo', subagent: 'Agent', apply_patch: 'Patch', ls: 'List',
}

/**
 * Display name for a tool: known tools get their short title, others keep their own name.
 * @param name - model-facing tool name.
 * @returns the display name.
 */
function toolTitle(name: string): string {
  return TOOL_NAMES[name] ?? name
}

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

/**
 * A smooth Braille spinner that advances while mounted.
 * @param props.color - spinner colour.
 * @returns the current frame.
 */
export function Spinner({ color }: { color: string }): ReactNode {
  const [frame, setFrame] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => { setFrame(value => (value + 1) % SPINNER.length) }, 80)
    return () => { clearInterval(timer) }
  }, [])
  return <Text color={color}>{SPINNER[frame]}</Text>
}

/** One transcript entry. */
export function ItemView({ item, verbose = false }: { item: Item; verbose?: boolean }): ReactNode {
  switch (item.kind) {
    case 'header':
      return null
    case 'user':
      return (
        <Box marginTop={1} paddingX={1} backgroundColor={theme.userBg}>
          <Text color={theme.user} bold>› </Text>
          <Box flexGrow={1} flexDirection="column">
            {item.attachments !== undefined && item.attachments.length > 0 && (
              <Box flexDirection="row" flexWrap="wrap">
                <Text color={theme.cell}>📎 </Text>
                {item.attachments.map((badge, index) => (
                  <Text key={`${badge.kind}-${index}`}>
                    {index > 0 && <Text color={theme.dim}>  ·  </Text>}
                    <Text color={badge.kind === 'image' ? theme.beam : theme.ok}>[{badge.kind === 'image' ? 'Image' : 'File'}]</Text>
                    <Text color={theme.dim}> {badge.label}</Text>
                  </Text>
                ))}
              </Box>
            )}
            {item.text !== '' && <Text color={theme.strong}>{item.text}</Text>}
          </Box>
        </Box>
      )
    case 'assistant':
      return (
        <Box marginTop={1}>
          <Text color={theme.cell}>● </Text>
          <Box flexGrow={1} flexDirection="column"><Markdown text={item.text} /></Box>
        </Box>
      )
    case 'thinking': {
      const trimmed = item.text.trim()
      if (verbose) {
        return (
          <Box marginTop={1} flexDirection="column">
            <Text color={theme.dim} italic>✻ thinking</Text>
            <Box marginLeft={2}><Text color={theme.dim} italic>{trimmed}</Text></Box>
          </Box>
        )
      }
      const first = trimmed.split('\n')[0] ?? ''
      return (
        <Box marginTop={1}>
          <Text color={theme.dim} italic>✻ {first.length > 90 ? `${first.slice(0, 90)}…` : first}</Text>
        </Box>
      )
    }
    case 'tool': {
      const dot = item.status === 'running'
        ? <Spinner color={theme.beam} />
        : <Text color={item.status === 'ok' ? theme.ok : item.status === 'error' ? theme.error : theme.warn}>●</Text>
      const shownOutput = verbose ? (item.fullOutput || item.output) : item.output
      return (
        <Box marginTop={1} flexDirection="column">
          <Text>
            {dot}
            <Text> </Text>
            <Text bold color={theme.text}>{toolTitle(item.name)}</Text>
            <Text color={theme.dim}>(</Text>
            <Text color={theme.text}>{item.summary}</Text>
            <Text color={theme.dim}>)</Text>
          </Text>
          {shownOutput !== '' && (
            <Box marginLeft={2}>
              <Text color={theme.dim}>⎿  </Text>
              <Box flexGrow={1}><Text color={item.status === 'error' ? theme.error : theme.dim}>{shownOutput}</Text></Box>
            </Box>
          )}
          {item.status === 'interrupted' && <Box marginLeft={2}><Text color={theme.warn}>⎿  interrupted</Text></Box>}
        </Box>
      )
    }
    case 'changes': {
      const shown = item.files.slice(0, 5)
      const hidden = item.total - shown.length
      return (
        <Box marginTop={1} flexDirection="column">
          <Text>
            <Text color={theme.cell}>Δ </Text>
            <Text color={theme.text}>Changed {item.total} {item.total === 1 ? 'file' : 'files'}</Text>
            <Text color={theme.dim}> (</Text>
            <Text color={theme.ok}>+{item.added}</Text>
            <Text color={theme.dim}> </Text>
            <Text color={theme.error}>-{item.deleted}</Text>
            <Text color={theme.dim}>)</Text>
          </Text>
          <Box marginLeft={2} flexDirection="row" flexWrap="wrap">
            {shown.map((file, index) => (
              <Text key={file.path}>
                {index > 0 && <Text color={theme.dim}>  ·  </Text>}
                <Text color={theme.dim}>{file.display}</Text>
                {file.binary === true
                  ? <Text color={theme.dim}> (bin)</Text>
                  : file.oversized === true
                    ? <Text color={theme.dim}> (large)</Text>
                    : (
                      <>
                        <Text color={theme.dim}> </Text>
                        <Text color={theme.ok}>+{file.added}</Text>
                        <Text color={theme.dim}>/</Text>
                        <Text color={theme.error}>-{file.deleted}</Text>
                      </>
                    )}
              </Text>
            ))}
            {hidden > 0 && <Text color={theme.dim}>  … +{hidden} more</Text>}
          </Box>
        </Box>
      )
    }
    case 'notice': {
      const icon = item.tone === 'error' ? '✗' : item.tone === 'warn' ? '\u26a0\ufe0e' : item.tone === 'ok' ? '✓' : '·'
      const color = item.tone === 'error' ? theme.error : item.tone === 'warn' ? theme.cell : item.tone === 'ok' ? theme.ok : theme.dim
      return (
        <Box marginTop={1}>
          <Text color={color}>{icon} </Text>
          <Box flexGrow={1}><Text color={color}>{item.text}</Text></Box>
        </Box>
      )
    }
    case 'image':
      return (
        <Box marginTop={1} marginLeft={2} flexDirection="column">
          <Text>
            <Text color={theme.cell}>📎 </Text>
            <Text color={theme.beam} bold>[Image #{item.imageIndex}]</Text>
            <Text color={theme.text}> {item.name}</Text>
            {item.meta !== '' && <Text color={theme.dim}> ({item.meta})</Text>}
            <Text color={theme.dim}> · /view {item.imageIndex}</Text>
          </Text>
          <Box flexDirection="column" marginTop={0}>
            {item.lines.map((line, index) => <Text key={index}>{line}</Text>)}
          </Box>
        </Box>
      )
  }
}

/**
 * Format a token count compactly.
 * @param count - tokens.
 * @returns e.g. `812` or `1.4k`.
 */
function tokens(count: number): string {
  return count < 1000 ? String(count) : `${(count / 1000).toFixed(1)}k`
}

/** Format elapsed seconds cleanly (`12s`, `2m 07s`). */
function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}m ${String(secs).padStart(2, '0')}s`
}

/** Resolve a concise, formal status label for the current agent activity. */
export function statusLabel(
  live: readonly Item[],
  stream: { readonly text: string; readonly reasoning: string } | null,
): string {
  const runningTools = live.filter((item): item is Extract<Item, { kind: 'tool' }> => item.kind === 'tool')
  if (runningTools.length === 1) return `Running ${toolTitle(runningTools[0]!.name)}…`
  if (runningTools.length > 1) return `Running ${runningTools.length} tools…`
  if (stream !== null && stream.text.trim() !== '') return 'Responding…'
  if (stream !== null && stream.reasoning.trim() !== '') return 'Thinking…'
  return 'Working…'
}

const SHIMMER_BASE = parseHex(theme.shimmerBase) ?? [82, 113, 152]
const SHIMMER_PEAK = parseHex(theme.shimmerPeak) ?? [136, 204, 242]

function shimmerHex(intensity: number): string {
  const t = Math.max(0, Math.min(1, intensity))
  const r = Math.round(SHIMMER_BASE[0] + (SHIMMER_PEAK[0] - SHIMMER_BASE[0]) * t)
  const g = Math.round(SHIMMER_BASE[1] + (SHIMMER_PEAK[1] - SHIMMER_BASE[1]) * t)
  const b = Math.round(SHIMMER_BASE[2] + (SHIMMER_PEAK[2] - SHIMMER_BASE[2]) * t)
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
}

/** The working status line shown while a turn runs: smooth Braille spinner + calm dark-to-bright blue shimmer. */
export function Status({ startedAt, outputTokens, label = 'Working…' }: {
  startedAt: number | null
  outputTokens: number
  label?: string
}): ReactNode {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, 30)
    return () => { clearInterval(timer) }
  }, [])
  const baseTime = startedAt ?? now
  const elapsedMs = Math.max(0, now - baseTime)
  const elapsed = Math.floor(elapsedMs / 1000)
  const chars = [...label]
  // Gentle wall-clock sweep (~1.5s across the label, ~0.55s calm pause) with wide raised-cosine falloff.
  const sweepMs = 1500
  const pauseMs = 550
  const phase = (elapsedMs % (sweepMs + pauseMs)) / sweepMs
  const halfWidth = 3.2
  const pos = phase <= 1 ? -halfWidth + phase * (chars.length + halfWidth * 2) : -10
  return (
    <Box marginTop={1}>
      <Text color={theme.cell}>{SPINNER[Math.floor(elapsedMs / 80) % SPINNER.length]} </Text>
      <Text>
        {chars.map((char, index) => {
          const d = (index - pos) / halfWidth
          const intensity = Math.abs(d) < 1 ? 0.5 * (1 + Math.cos(Math.PI * d)) : 0
          return <Text key={index} color={intensity > 0.02 ? shimmerHex(intensity) : theme.shimmerBase}>{char}</Text>
        })}
      </Text>
      <Text color={theme.dim}>
        {'  '}
        {formatElapsed(elapsed)}
        {outputTokens > 0 ? ` · ↓ ${tokens(outputTokens)} tokens` : ''}
        {' · esc to cancel'}
      </Text>
    </Box>
  )
}

/** Reasoning or text that is still streaming for the current attempt, bounded to the viewport. */
export function StreamView({ text, reasoning, verbose = false, maxRows = 12, maxCols = 80 }: {
  text: string
  reasoning: string
  verbose?: boolean
  /** Visual row budget so the dynamic Ink frame never overflows the terminal viewport. */
  maxRows?: number
  maxCols?: number
}): ReactNode {
  const hardRows = Math.max(3, maxRows)
  if (text.trim() !== '') {
    const { text: visible, omittedLines } = tailVisualLines(text, Math.max(2, hardRows - 2), maxCols - 6)
    const bodyMaxRows = Math.max(1, hardRows - (omittedLines > 0 ? 1 : 0))
    return (
      <Box marginTop={1} flexDirection="column" flexShrink={0} width={Math.max(20, maxCols)} maxHeight={hardRows} overflowX="hidden" overflowY="hidden">
        {omittedLines > 0 && (
          <Box flexShrink={0}>
            <Text color={theme.dim} wrap="truncate-end">
              {'  ↑ '}{omittedLines} earlier {omittedLines === 1 ? 'line' : 'lines'} streaming (full reply prints on completion)
            </Text>
          </Box>
        )}
        <Box width={Math.max(20, maxCols)} maxHeight={bodyMaxRows} overflowY="hidden" flexShrink={0}>
          <Box flexShrink={0}><Text color={theme.cell}>● </Text></Box>
          <Box flexGrow={1} flexShrink={1} width={Math.max(16, maxCols - 4)} flexDirection="column"><Markdown text={visible} /></Box>
        </Box>
      </Box>
    )
  }
  if (reasoning.trim() === '') return null
  const reasoningBudget = Math.min(verbose ? 14 : 3, Math.max(2, hardRows - 1))
  const { text: tail } = tailVisualLines(reasoning.trim(), reasoningBudget, maxCols - 6)
  return (
    <Box marginTop={1} flexDirection="column" flexShrink={0} width={Math.max(20, maxCols)} maxHeight={hardRows} overflowX="hidden" overflowY="hidden">
      <Box flexShrink={0}><Text color={theme.dim} italic>✻ thinking{verbose ? ' (expanded)' : ''}</Text></Box>
      <Box marginLeft={2} maxHeight={Math.max(1, hardRows - 1)} overflowY="hidden" flexShrink={0}>
        <Box flexShrink={0}><Text color={theme.dim} italic>{tail}</Text></Box>
      </Box>
    </Box>
  )
}

/** Expandable panel shown on Ctrl+O revealing full thinking and tool output of the latest turn. */
export function DetailPanel({ items, maxRows = 12, maxCols = 80 }: {
  items: readonly Item[]
  maxRows?: number
  maxCols?: number
}): ReactNode {
  let start = 0
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]!.kind === 'user') {
      start = i + 1
      break
    }
  }
  const details = items.slice(start).filter((item): item is Extract<Item, { kind: 'thinking' | 'tool' }> =>
    item.kind === 'thinking' || (item.kind === 'tool' && (item.fullOutput !== '' || item.output !== '')))
  if (details.length === 0) return null
  const hardRows = Math.max(4, maxRows)
  const combined = details.map(item => item.kind === 'thinking'
    ? `✻ thinking\n${item.text.trim()}`
    : `● ${toolTitle(item.name)}(${item.summary})\n${item.fullOutput || item.output}`).join('\n\n')
  const { text: bounded, omittedLines } = tailVisualLines(combined, Math.max(2, hardRows - 4), maxCols - 6)
  return (
    <Box marginTop={1} flexDirection="column" flexShrink={0} borderStyle="single" borderColor={theme.border} paddingX={1} maxHeight={hardRows} overflowY="hidden">
      <Box flexShrink={0}>
        <Text wrap="truncate-end">
          <Text color={theme.beam} bold>◆ Expanded details</Text>
          <Text color={theme.dim}>
            {'  (latest turn · ctrl+o to collapse'}
            {omittedLines > 0 ? ` · ↑ ${omittedLines} earlier lines` : ''}
            {')'}
          </Text>
        </Text>
      </Box>
      <Box flexDirection="column" maxHeight={Math.max(1, hardRows - 3)} overflowY="hidden" flexShrink={0}>
        <Box flexShrink={0}><Text color={theme.dim}>{bounded}</Text></Box>
      </Box>
    </Box>
  )
}

/** Compact live work strip for active Goal, Todo progress, and running background jobs. */
export function WorkPanel({ goal, todos, jobs }: {
  goal: GoalBanner | null
  todos: readonly TodoItem[]
  jobs: readonly JobSummary[]
}): ReactNode {
  const showTodos = todos.length > 0 && todos.some(item => item.status !== 'completed')
  if (goal === null && !showTodos && jobs.length === 0) return null
  const doneCount = todos.filter(item => item.status === 'completed').length
  const visibleTodos = todos.slice(0, 6)
  return (
    <Box flexDirection="column" paddingX={1} marginBottom={0}>
      {goal !== null && (
        <Text>
          <Text color={theme.beam} bold>◎ Goal</Text>
          <Text color={theme.dim}> ({goal.phase} · round {goal.rounds}/{goal.maxRounds}): </Text>
          <Text color={theme.text}>{goal.objective.length > 80 ? `${goal.objective.slice(0, 79)}…` : goal.objective}</Text>
        </Text>
      )}
      {showTodos && (
        <Box flexDirection="column">
          <Text color={theme.cell}>☐ Tasks ({doneCount}/{todos.length})</Text>
          {visibleTodos.map((todo, index) => (
            <Text key={`${index}-${todo.content}`}>
              <Text color={todo.status === 'completed' ? theme.ok : todo.status === 'in_progress' ? theme.beam : theme.dim}>
                {todo.status === 'completed' ? '  ✓ ' : todo.status === 'in_progress' ? '  ▸ ' : '  ○ '}
              </Text>
              <Text color={todo.status === 'completed' ? theme.dim : theme.text}>{todo.content}</Text>
            </Text>
          ))}
          {todos.length > visibleTodos.length && (
            <Text color={theme.dim}>  … +{todos.length - visibleTodos.length} more tasks</Text>
          )}
        </Box>
      )}
      {jobs.length > 0 && (
        <Text>
          <Text color={theme.warn} bold>◈ Jobs ({jobs.length}): </Text>
          <Text color={theme.dim}>{jobs.slice(0, 3).map(job => job.label).join(' · ')}</Text>
        </Text>
      )}
    </Box>
  )
}

/** Pending steering and queued follow-up messages shown above the input box. */
export function InboxDock({ items }: { items: readonly InboxEntry[] }): ReactNode {
  if (items.length === 0) return null
  return (
    <Box flexDirection="column" paddingX={1} marginBottom={0}>
      {items.map((entry, index) => (
        <Text key={`${entry.id}-${index}`}>
          <Text color={entry.target === 'steer' ? theme.warn : theme.beam} bold>
            {entry.target === 'steer' ? '» Steer: ' : '◦ Queue: '}
          </Text>
          <Text color={theme.text}>{entry.preview}</Text>
          {index === items.length - 1 && <Text color={theme.dim}>  (/queue clear)</Text>}
        </Text>
      ))}
    </Box>
  )
}

/** Format context usage compactly with threshold colour. */
function contextColor(ratio: number): string {
  if (ratio >= 0.88) return theme.error
  if (ratio >= 0.7) return theme.warn
  return theme.dim
}

/** Mode badge and status flags on the left, context meter and model/hint on the right. */
export function Footer({ mode, hint, model, contextUsage, planActive, goal, activeJobs, imageCount = 0, verbose }: {
  mode: string | null
  hint: string | null
  model: string
  contextUsage: ContextUsage | null
  planActive: boolean
  goal: GoalBanner | null
  activeJobs: number
  imageCount?: number
  verbose: boolean
}): ReactNode {
  const ratio = contextUsage === null ? 0 : Math.min(1, contextUsage.used / contextUsage.limit)
  const pct = Math.round(ratio * 100)
  return (
    <Box justifyContent="space-between" paddingX={1} flexShrink={0}>
      <Text>
        {mode !== null && (
          <>
            <Text color={modeColor(mode)}>⏵⏵ {mode}</Text>
            <Text color={theme.dim}> (shift+tab)</Text>
          </>
        )}
        {planActive && <Text color={theme.cell} bold>  [PLAN]</Text>}
        {goal !== null && <Text color={theme.beam}>  [GOAL {goal.rounds}/{goal.maxRounds}]</Text>}
        {activeJobs > 0 && <Text color={theme.warn}>  [{activeJobs} {activeJobs === 1 ? 'job' : 'jobs'}]</Text>}
        {imageCount > 0 && <Text color={theme.cell}>  [{imageCount} {imageCount === 1 ? 'img' : 'imgs'} · /view]</Text>}
        {verbose && <Text color={theme.user}>  [verbose]</Text>}
      </Text>
      <Text>
        {hint !== null
          ? <Text color={theme.warn}>{hint}</Text>
          : (
            <>
              {contextUsage !== null && (
                <>
                  <Text color={contextColor(ratio)}>ctx {tokens(contextUsage.used)}/{tokens(contextUsage.limit)} ({pct}%)</Text>
                  <Text color={theme.dim}> · </Text>
                </>
              )}
              <Text color={theme.dim}>{model}</Text>
            </>
          )}
      </Text>
    </Box>
  )
}

/** Interactive model and reasoning-effort selector opened by `/model`. */
export function ModelPicker({ choices, selected, effortIndex, currentProvider, currentModel }: {
  choices: readonly ModelChoice[]
  selected: number
  effortIndex: number
  currentProvider: string
  currentModel: string
}): ReactNode {
  const active = choices[selected]
  return (
    <Box marginTop={1} flexDirection="column" flexShrink={0} borderStyle="round" borderColor={theme.beam} paddingX={1}>
      <Text bold color={theme.beam}>Select model & reasoning effort</Text>
      <Text> </Text>
      {choices.map((item, index) => {
        const isSelected = index === selected
        const isCurrent = item.provider === currentProvider && item.model === currentModel
        const effortLabel = isSelected && item.efforts.length > 0
          ? item.efforts[Math.min(effortIndex, item.efforts.length - 1)]
          : undefined
        return (
          <Text key={`${item.provider}/${item.model}`} color={isSelected ? theme.beam : theme.text}>
            {isSelected ? '❯ ' : '  '}
            {item.label}
            <Text color={theme.dim}> ({item.providerLabel})</Text>
            {isCurrent && <Text color={theme.ok}> ✓</Text>}
            {effortLabel !== undefined && <Text color={theme.cell}>  effort: [{effortLabel}]</Text>}
          </Text>
        )
      })}
      <Text> </Text>
      <Text color={theme.dim}>
        ↑/↓ select model{active !== undefined && active.efforts.length > 0 ? ' · ←/→ effort' : ''} · enter apply · esc cancel
      </Text>
    </Box>
  )
}

/** The approval question that replaces the input box. */
export function ApprovalPrompt({ approval, selected }: { approval: PendingApproval; selected: number }): ReactNode {
  const options = ['Yes, allow once', 'No, and tell the agent what to do instead']
  return (
    <Box marginTop={1} flexDirection="column" flexShrink={0} borderStyle="round" borderColor={theme.cell} paddingX={1}>
      <Text>
        <Text color={theme.cell} bold>{'\u26a0\ufe0e'} Allow </Text>
        <Text bold color={theme.text}>{toolTitle(approval.toolName)}</Text>
        <Text color={theme.cell} bold>?</Text>
      </Text>
      {approval.reason !== undefined && <Inline text={approval.reason} color={theme.dim} />}
      <Text> </Text>
      {options.map((label, index) => (
        <Text key={label} color={index === selected ? theme.beam : theme.text}>
          {index === selected ? '❯ ' : '  '}{index + 1}. {label}
        </Text>
      ))}
      <Text color={theme.dim}>↑/↓ select · enter confirm · esc reject</Text>
    </Box>
  )
}

/** Truncate `text` to at most `maxCells` terminal display columns (CJK-safe). */
function clipCells(text: string, maxCells: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (maxCells <= 1) return flat.slice(0, Math.max(0, maxCells))
  if (displayWidth(flat) <= maxCells) return flat
  let out = ''
  let width = 0
  for (const ch of flat) {
    const w = displayWidth(ch)
    if (width + w > maxCells - 1) break
    out += ch
    width += w
  }
  return `${out}…`
}

/** Word/cell-safe wrap of a paragraph into visual lines bounded by `maxCells` (CJK-safe). */
function wrapCells(text: string, maxCells: number): string[] {
  const limit = Math.max(12, maxCells)
  const out: string[] = []
  for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
    if (rawLine === '') {
      out.push('')
      continue
    }
    let current = ''
    let width = 0
    for (const ch of rawLine) {
      const w = displayWidth(ch)
      if (width + w > limit && current !== '') {
        out.push(current)
        current = ch
        width = w
      } else {
        current += ch
        width += w
      }
    }
    if (current !== '') out.push(current)
  }
  return out
}

/** Format a Unix timestamp into a compact relative age (`now`, `5m`, `3h`, `2d`, `12/03`). */
function relativeAge(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (diffSec < 60) return 'now'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour}h`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 14) return `${diffDay}d`
  const d = new Date(timestamp)
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
}

/** Compact directory display (`~/Work`, `~`, or last two path segments). */
function shortDir(cwd: string | null): string {
  if (cwd === null || cwd === '') return 'web'
  const t = tildePath(cwd)
  const parts = t.split('/').filter(Boolean)
  if (parts.length <= 2) return t
  return `${parts[0] === '~' ? '~/' : '…/'}${parts.slice(-2).join('/')}`
}

interface PreviewLine {
  readonly color: string
  readonly bold?: boolean
  readonly text: string
}

/** Flatten a SessionPreview into wrapped, cell-bounded visual lines for scrolling. */
function buildPreviewLines(preview: SessionPreview, width: number): PreviewLine[] {
  const lines: PreviewLine[] = []
  const bodyWidth = Math.max(14, width - 2)
  for (const entry of preview.messages) {
    if (entry.role === 'user') {
      const wrapped = wrapCells(entry.text, bodyWidth)
      wrapped.forEach((line, idx) => {
        lines.push({
          color: theme.user,
          bold: idx === 0,
          text: `${idx === 0 ? '› ' : '  '}${line}`,
        })
      })
      lines.push({ color: theme.dim, text: '' })
    } else if (entry.role === 'assistant') {
      const wrapped = wrapCells(entry.text, bodyWidth)
      wrapped.forEach((line, idx) => {
        lines.push({
          color: theme.text,
          text: `${idx === 0 ? '● ' : '  '}${line}`,
        })
      })
      lines.push({ color: theme.dim, text: '' })
    } else {
      lines.push({
        color: theme.dim,
        text: clipCells(`  · ${entry.text}`, width),
      })
    }
  }
  while (lines.length > 0 && lines.at(-1)!.text === '') lines.pop()
  return lines
}

/** Interactive split historical session browser with live search and read-only preview. */
export function SessionBrowser({
  browser,
  selected,
  previewScroll,
  currentCwd,
  maxRows = 18,
  maxCols = 100,
}: {
  browser: SessionBrowserState
  selected: number
  /** Visual lines scrolled upward from the bottom of the preview pane. */
  previewScroll: number
  currentCwd: string
  maxRows?: number
  maxCols?: number
}): ReactNode {
  const outerHeight = Math.max(10, maxRows)
  const innerWidth = Math.max(30, maxCols - 4)
  const split = innerWidth >= 88 && outerHeight >= 12
  const choices = browser.choices
  const showNewRow = browser.query === ''
  const totalRows = choices.length + (showNewRow ? 1 : 0)
  const safeSelected = totalRows === 0 ? 0 : Math.min(selected, totalRows - 1)
  const isNewSelected = showNewRow && safeSelected === 0
  const activeChoice = isNewSelected ? undefined : choices[showNewRow ? safeSelected - 1 : safeSelected]
  // Reserve rows for border (2), title (1), search (1), divider (1), footer (1).
  const bodyRows = Math.max(4, outerHeight - 6)

  const leftWidth = split ? Math.max(32, Math.floor(innerWidth * 0.45)) : innerWidth
  const rightWidth = split ? Math.max(30, innerWidth - leftWidth - 3) : innerWidth
  const listRows = split ? bodyRows : (outerHeight >= 16 ? Math.max(4, Math.floor(bodyRows * 0.55)) : bodyRows)
  const narrowPreviewRows = split ? 0 : (outerHeight >= 16 ? Math.max(3, bodyRows - listRows - 1) : 0)

  const showSnippetRow = activeChoice?.snippet !== undefined && activeChoice.snippet !== ''
  const visibleCount = Math.max(1, listRows - (showSnippetRow ? 1 : 0))
  const windowStart = Math.max(0, Math.min(safeSelected - Math.floor(visibleCount / 2), Math.max(0, totalRows - visibleCount)))
  const visibleRowIndices = Array.from({ length: Math.min(visibleCount, Math.max(0, totalRows - windowStart)) }, (_, i) => windowStart + i)

  const previewRows = split ? bodyRows : narrowPreviewRows
  const preview = browser.preview
  const previewLines = useMemo(
    () => (preview !== null && !preview.loading && preview.error === undefined && previewRows > 0
      ? buildPreviewLines(preview, rightWidth)
      : []),
    [preview, rightWidth, previewRows],
  )
  const previewBodyRows = Math.max(1, previewRows - 3)
  const maxScroll = Math.max(0, previewLines.length - previewBodyRows)
  const clampedScroll = Math.min(previewScroll, maxScroll)
  const endIdx = Math.max(0, previewLines.length - clampedScroll)
  const startIdx = Math.max(0, endIdx - previewBodyRows)
  const shownPreviewLines = previewLines.slice(startIdx, endIdx)

  const renderPreview = (paneWidth: number, paneHeight: number): ReactNode => {
    if (isNewSelected) {
      return (
        <Box flexDirection="column" width={paneWidth} height={paneHeight} overflowX="hidden" overflowY="hidden">
          <Text color={theme.ok} bold wrap="truncate-end">+ New conversation</Text>
          <Text color={theme.dim} wrap="truncate-end">{clipCells(`${shortDir(currentCwd)} · fresh session`, paneWidth)}</Text>
          <Text color={theme.border} wrap="truncate-end">{'─'.repeat(Math.min(paneWidth, 120))}</Text>
          <Text color={theme.text} wrap="truncate-end">{clipCells('Press Enter to clear the screen and open a fresh session.', paneWidth)}</Text>
          <Text color={theme.dim} wrap="truncate-end">{clipCells('Tip: you can also run /new anytime, or /prev to jump back.', paneWidth)}</Text>
        </Box>
      )
    }
    if (activeChoice === undefined) {
      return (
        <Box flexDirection="column" width={paneWidth} height={paneHeight} overflowX="hidden" overflowY="hidden">
          <Text color={theme.dim}>No session selected.</Text>
        </Box>
      )
    }
    const headerTitle = clipCells(activeChoice.title, paneWidth)
    const dirLabel = shortDir(preview?.cwd ?? activeChoice.cwd)
    const metaText = preview === null || preview.loading
      ? `${dirLabel} · ${relativeAge(activeChoice.updatedAt)}`
      : `${dirLabel} · ${preview.turns} ${preview.turns === 1 ? 'turn' : 'turns'} · ${new Date(preview.updatedAt).toLocaleString()}`
    return (
      <Box flexDirection="column" width={paneWidth} height={paneHeight} overflowX="hidden" overflowY="hidden">
        <Text color={theme.strong} bold wrap="truncate-end">{headerTitle}</Text>
        <Text color={theme.dim} wrap="truncate-end">{clipCells(metaText, paneWidth)}</Text>
        <Text color={theme.border} wrap="truncate-end">{'─'.repeat(Math.min(paneWidth, 120))}</Text>
        {preview === null || preview.loading
          ? <Text color={theme.dim}>Loading preview…</Text>
          : preview.error !== undefined
            ? <Text color={theme.error} wrap="truncate-end">{clipCells(preview.error, paneWidth)}</Text>
            : shownPreviewLines.length === 0
              ? <Text color={theme.dim}>No messages recorded yet.</Text>
              : shownPreviewLines.map((line, index) => (
                <Text key={`${startIdx + index}`} color={line.color} bold={line.bold === true} wrap="truncate-end">
                  {line.text === '' ? ' ' : line.text}
                </Text>
              ))}
      </Box>
    )
  }

  return (
    <Box
      marginTop={1}
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.beam}
      paddingX={1}
      width={Math.max(34, maxCols)}
      height={outerHeight}
      overflowX="hidden"
      overflowY="hidden"
    >
      <Box justifyContent="space-between" width={innerWidth}>
        <Text wrap="truncate-end">
          <Text bold color={theme.beam}>◀ Historical Sessions</Text>
          <Text color={theme.dim}> ({choices.length})</Text>
          {browser.loading && <Text color={theme.cell}>  loading…</Text>}
        </Text>
        <Text wrap="truncate-end">
          <Text color={browser.scope === 'all' ? theme.beam : theme.dim} bold={browser.scope === 'all'}>[All]</Text>
          <Text color={theme.dim}> </Text>
          <Text color={browser.scope === 'cwd' ? theme.beam : theme.dim} bold={browser.scope === 'cwd'}>[This dir]</Text>
          <Text color={theme.dim}> (tab)</Text>
        </Text>
      </Box>
      <Box width={innerWidth}>
        <Text color={theme.cell} bold>⌕ </Text>
        {browser.query === ''
          ? (
            <Text wrap="truncate-end">
              <Text inverse> </Text>
              <Text color={theme.dim}>{clipCells('Type to search titles, paths, or message content…', innerWidth - 4)}</Text>
            </Text>
          )
          : (
            <Text wrap="truncate-end">
              <Text color={theme.strong}>{clipCells(browser.query, innerWidth - 4)}</Text>
              <Text inverse> </Text>
            </Text>
          )}
      </Box>
      <Text color={theme.border} wrap="truncate-end">{'─'.repeat(Math.min(innerWidth, 200))}</Text>

      <Box flexDirection={split ? 'row' : 'column'} height={bodyRows} width={innerWidth} overflowX="hidden" overflowY="hidden">
        <Box flexDirection="column" width={leftWidth} height={listRows} overflowX="hidden" overflowY="hidden">
          {!browser.loading && totalRows === 0
            ? (
              <Text color={theme.dim} wrap="truncate-end">
                {browser.query !== ''
                  ? `No sessions matching "${browser.query}"`
                  : browser.scope === 'cwd'
                    ? 'No sessions in this directory. Press Tab for All.'
                    : 'No historical sessions recorded yet.'}
              </Text>
            )
            : visibleRowIndices.map((index) => {
              const isSelected = index === safeSelected
              if (showNewRow && index === 0) {
                return (
                  <Box key="__new__" flexDirection="column" width={leftWidth}>
                    <Text wrap="truncate-end">
                      <Text color={isSelected ? theme.ok : theme.cell} bold={isSelected}>
                        {isSelected ? '❯ ' : '  '}+ New conversation
                      </Text>
                      <Text color={theme.dim}>  /new · ctrl+n</Text>
                    </Text>
                  </Box>
                )
              }
              const choice = choices[showNewRow ? index - 1 : index]!
              const age = relativeAge(choice.updatedAt)
              const dirTag = browser.scope === 'all' && choice.cwd !== currentCwd
                ? ` · ${shortDir(choice.cwd)}`
                : ''
              const badge = choice.isCurrent ? ' ✓' : choice.live ? ' ●' : ''
              const suffix = `${badge} ${age}${dirTag}`
              const suffixWidth = displayWidth(suffix)
              const titleBudget = Math.max(8, leftWidth - 2 - suffixWidth - 1)
              const titleText = clipCells(choice.title, titleBudget)
              return (
                <Box key={choice.id} flexDirection="column" width={leftWidth}>
                  <Text wrap="truncate-end">
                    <Text color={isSelected ? theme.beam : theme.text} bold={isSelected}>
                      {isSelected ? '❯ ' : '  '}{titleText}
                    </Text>
                    {choice.isCurrent && <Text color={theme.ok}> ✓</Text>}
                    {!choice.isCurrent && choice.live && <Text color={theme.cell}> ●</Text>}
                    <Text color={theme.dim}> {age}{dirTag}</Text>
                  </Text>
                  {isSelected && choice.snippet !== undefined && choice.snippet !== '' && (
                    <Text color={theme.cell} wrap="truncate-end">
                      {'  '}{clipCells(`↳ ${choice.snippet}`, leftWidth - 2)}
                    </Text>
                  )}
                </Box>
              )
            })}
        </Box>

        {split && (
          <Box flexDirection="column" marginX={1} width={1} height={bodyRows} overflowY="hidden">
            {Array.from({ length: bodyRows }, (_, idx) => (
              <Text key={idx} color={theme.border}>│</Text>
            ))}
          </Box>
        )}

        {split && renderPreview(rightWidth, bodyRows)}

        {!split && narrowPreviewRows > 0 && (
          <Box flexDirection="column" marginTop={1} width={innerWidth} height={narrowPreviewRows} overflowX="hidden" overflowY="hidden">
            {renderPreview(innerWidth, narrowPreviewRows)}
          </Box>
        )}
      </Box>

      <Text color={theme.dim} wrap="truncate-end">
        {clipCells(
          `↑/↓ select · enter switch · tab scope${maxScroll > 0 ? ' · pgup/pgdn scroll preview' : ''} · ctrl+n new · → / esc back`,
          innerWidth,
        )}
      </Text>
    </Box>
  )
}

/** Compute preview canvas dimensions (cols x rows) inside ImageViewer for a given terminal box. */
export function imageViewerPreviewBounds(maxCols: number, maxRows: number): { readonly cols: number; readonly rows: number } {
  const outerHeight = Math.max(12, maxRows)
  const innerWidth = Math.max(34, maxCols - 4)
  const split = innerWidth >= 80
  const bodyRows = Math.max(6, outerHeight - 5)
  const leftWidth = split ? Math.max(26, Math.floor(innerWidth * 0.36)) : innerWidth
  const rightWidth = split ? Math.max(24, innerWidth - leftWidth - 3) : innerWidth
  const previewRows = split ? Math.max(4, bodyRows - 3) : Math.max(4, bodyRows - 7)
  return { cols: Math.max(12, rightWidth - 2), rows: previewRows }
}

/** Interactive image gallery with TrueColor half-block terminal preview and one-key `omaview` launch. */
export function ImageViewer({
  viewer,
  selected,
  maxRows = 20,
  maxCols = 100,
}: {
  viewer: ImageViewerState
  selected: number
  maxRows?: number
  maxCols?: number
}): ReactNode {
  const outerHeight = Math.max(12, maxRows)
  const innerWidth = Math.max(34, maxCols - 4)
  const split = innerWidth >= 80
  const bodyRows = Math.max(6, outerHeight - 5)
  const leftWidth = split ? Math.max(26, Math.floor(innerWidth * 0.36)) : innerWidth
  const rightWidth = split ? Math.max(24, innerWidth - leftWidth - 3) : innerWidth
  const listRows = split ? bodyRows : Math.min(4, Math.max(2, viewer.images.length))
  const previewPaneRows = split ? bodyRows : Math.max(4, bodyRows - listRows - 1)
  const safeSelected = viewer.images.length === 0 ? 0 : Math.min(selected, viewer.images.length - 1)
  const active = viewer.images[safeSelected]
  const windowStart = Math.max(0, Math.min(safeSelected - Math.floor(listRows / 2), Math.max(0, viewer.images.length - listRows)))
  const visibleImages = viewer.images.slice(windowStart, windowStart + listRows)

  const originLabel = (origin: 'user' | 'assistant' | 'tool' | 'staged'): string =>
    origin === 'user' ? 'You' : origin === 'assistant' ? 'AI' : origin === 'tool' ? 'Tool' : 'Staged'

  const metaLine = active === undefined
    ? ''
    : [
      originLabel(active.origin),
      active.width !== undefined && active.height !== undefined ? `${active.width}×${active.height}` : undefined,
      active.source.kind === 'path' ? tildePath(active.source.path) : 'clipboard buffer',
    ].filter((part): part is string => part !== undefined).join(' · ')

  return (
    <Box
      marginTop={1}
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.beam}
      paddingX={1}
      width={Math.max(38, maxCols)}
      height={outerHeight}
      overflowX="hidden"
      overflowY="hidden"
    >
      <Box justifyContent="space-between" width={innerWidth}>
        <Text wrap="truncate-end">
          <Text color={theme.cell}>📎 </Text>
          <Text bold color={theme.beam}>Images</Text>
          <Text color={theme.dim}> ({viewer.images.length})</Text>
        </Text>
        <Text color={theme.dim} wrap="truncate-end">TrueColor preview · omaview</Text>
      </Box>
      <Text color={theme.border} wrap="truncate-end">{'─'.repeat(Math.min(innerWidth, 200))}</Text>

      <Box flexDirection={split ? 'row' : 'column'} height={bodyRows} width={innerWidth} overflowX="hidden" overflowY="hidden">
        <Box flexDirection="column" width={leftWidth} height={listRows} overflowX="hidden" overflowY="hidden">
          {visibleImages.map((img, offset) => {
            const idx = windowStart + offset
            const isSelected = idx === safeSelected
            const tag = ` [${originLabel(img.origin)}]`
            const prefix = `${isSelected ? '❯ ' : '  '}#${img.index} `
            const nameBudget = Math.max(8, leftWidth - displayWidth(prefix) - displayWidth(tag) - 1)
            return (
              <Text key={img.id} wrap="truncate-end">
                <Text color={isSelected ? theme.beam : theme.text} bold={isSelected}>
                  {prefix}{clipCells(img.name, nameBudget)}
                </Text>
                <Text color={theme.dim}>{tag}</Text>
              </Text>
            )
          })}
        </Box>

        {split && (
          <Box flexDirection="column" marginX={1} width={1} height={bodyRows} overflowY="hidden">
            {Array.from({ length: bodyRows }, (_, idx) => (
              <Text key={idx} color={theme.border}>│</Text>
            ))}
          </Box>
        )}

        <Box flexDirection="column" width={rightWidth} height={previewPaneRows} marginTop={split ? 0 : 1} overflowX="hidden" overflowY="hidden">
          {active !== undefined && (
            <>
              <Text color={theme.strong} bold wrap="truncate-end">{clipCells(`#${active.index} ${active.name}`, rightWidth)}</Text>
              <Text color={theme.dim} wrap="truncate-end">{clipCells(metaLine, rightWidth)}</Text>
              <Text color={theme.border} wrap="truncate-end">{'─'.repeat(Math.min(rightWidth, 120))}</Text>
            </>
          )}
          {viewer.loading
            ? <Text color={theme.dim}>Rendering preview…</Text>
            : viewer.error !== undefined
              ? <Text color={theme.error} wrap="truncate-end">{clipCells(viewer.error, rightWidth)}</Text>
              : viewer.rendered !== null
                ? viewer.rendered.lines.map((line, index) => <Text key={index}>{line}</Text>)
                : <Text color={theme.dim}>No preview available.</Text>}
        </Box>
      </Box>

      <Text color={theme.dim} wrap="truncate-end">
        {clipCells('↑/↓ select · enter / o open full image in omaview · esc close', innerWidth)}
      </Text>
    </Box>
  )
}

/** Label of the extra row that lets the user type their own reply. */
export const CUSTOM_REPLY = 'Type something else…'

/** One question from the agent: a plan review or an ask_user_question item. */
export function QuestionPrompt({ item, position, total, selected, checked, custom, maxDetailRows = 12, maxCols = 80 }: {
  item: AskUserQuestionItem
  /** Zero-based index of this question among the pending ones. */
  position: number
  total: number
  /** Highlighted row; the last row is the free-text reply. */
  selected: number
  /** Checked option indexes for multi-select questions. */
  checked: ReadonlySet<number>
  /** Free-text reply being typed, or null while choosing. */
  custom: string | null
  maxDetailRows?: number
  maxCols?: number
}): ReactNode {
  const options = item.options ?? []
  const review = item.intent?.kind === 'plan-review'
  const rows = [...options.map(option => option.label), CUSTOM_REPLY]
  const detailBoxRows = Math.max(4, maxDetailRows)
  // Top + bottom border consume 2 rows; reserve 1 more row for the omission notice whenever truncated.
  const detailInnerRows = Math.max(1, detailBoxRows - 2)
  const rawDetail = item.detail !== undefined && item.detail.trim() !== '' ? item.detail : null
  const firstFit = rawDetail !== null ? headVisualLines(rawDetail, detailInnerRows, maxCols - 6) : null
  const detailView = firstFit === null
    ? null
    : firstFit.omittedLines > 0 && detailInnerRows > 1
      ? headVisualLines(rawDetail!, detailInnerRows - 1, maxCols - 6)
      : firstFit
  const detailMarkdownRows = detailView === null
    ? 0
    : Math.max(1, detailInnerRows - (detailView.omittedLines > 0 ? 1 : 0))
  return (
    <Box marginTop={1} flexDirection="column" flexShrink={0} borderStyle="round" borderColor={review ? theme.cell : theme.beam} paddingX={1}>
      <Box flexDirection="column" flexShrink={0}>
        <Text>
          <Text bold color={review ? theme.cell : theme.beam}>{review ? '◆ ' : '? '}{item.header ?? 'Question'}</Text>
          {total > 1 && <Text color={theme.dim}>  ({position + 1}/{total})</Text>}
        </Text>
        <Inline text={item.question} />
      </Box>
      {detailView !== null && (
        <Box marginTop={1} flexDirection="column" flexShrink={0} borderStyle="single" borderColor={theme.border} paddingX={1} maxHeight={detailBoxRows} overflowY="hidden">
          <Box flexDirection="column" maxHeight={detailMarkdownRows} overflowX="hidden" overflowY="hidden" flexShrink={0}>
            <Markdown text={detailView.text} />
          </Box>
          {detailView.omittedLines > 0 && (
            <Box flexShrink={0}>
              <Text color={theme.dim} wrap="truncate-end">… ({detailView.omittedLines} more lines omitted to fit terminal)</Text>
            </Box>
          )}
        </Box>
      )}
      <Box flexDirection="column" flexShrink={0}>
        <Text> </Text>
        {rows.map((label, index) => {
          const isCustom = index === rows.length - 1
          const marker = item.multiSelect === true && !isCustom ? (checked.has(index) ? '◉ ' : '○ ') : ''
          const description = isCustom ? undefined : options[index]?.description
          return (
            <Box key={label} flexDirection="column" flexShrink={0}>
              <Text color={index === selected ? theme.beam : theme.text}>
                {index === selected ? '❯ ' : '  '}{marker}{isCustom ? label : `${index + 1}. ${label}`}
              </Text>
              {description !== undefined && <Text color={theme.dim}>      {description}</Text>}
            </Box>
          )
        })}
        {custom !== null && (
          <Box marginTop={1} flexShrink={0}>
            <Text color={theme.beam} bold>› </Text>
            <Text color={theme.text}>{custom}</Text>
            <Text inverse> </Text>
          </Box>
        )}
        <Text color={theme.dim}>
          {custom !== null
            ? 'enter send · esc back'
            : `↑/↓ select · ${item.multiSelect === true ? 'space toggle · ' : ''}enter confirm · esc reply in your own words`}
        </Text>
      </Box>
    </Box>
  )
}
