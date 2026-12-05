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
import type { ContextUsage, GoalBanner, InboxEntry, Item, JobSummary, ModelChoice, PendingApproval, ResumeChoice } from '../engine.ts'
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
        <Text color={theme.dim}>/help for commands · shift+tab mode · ctrl+v paste image/file</Text>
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
      const icon = item.tone === 'error' ? '✗' : item.tone === 'warn' ? '⚠' : item.tone === 'ok' ? '✓' : '·'
      const color = item.tone === 'error' ? theme.error : item.tone === 'warn' ? theme.warn : item.tone === 'ok' ? theme.ok : theme.dim
      return (
        <Box marginTop={1}>
          <Text color={color}>{icon} </Text>
          <Box flexGrow={1}><Text color={color}>{item.text}</Text></Box>
        </Box>
      )
    }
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

const SHIMMER_BASE = parseHex(theme.cell) ?? [129, 161, 193]
const SHIMMER_PEAK = parseHex(theme.strong) ?? [236, 239, 244]

function shimmerHex(intensity: number): string {
  const t = Math.max(0, Math.min(1, intensity))
  const r = Math.round(SHIMMER_BASE[0] + (SHIMMER_PEAK[0] - SHIMMER_BASE[0]) * t)
  const g = Math.round(SHIMMER_BASE[1] + (SHIMMER_PEAK[1] - SHIMMER_BASE[1]) * t)
  const b = Math.round(SHIMMER_BASE[2] + (SHIMMER_PEAK[2] - SHIMMER_BASE[2]) * t)
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
}

/** The working status line shown while a turn runs: smooth Braille spinner + continuous RGB shimmer. */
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
  // Continuous wall-clock sweep (~1.2s across the label, ~0.45s calm pause) with raised-cosine falloff.
  const sweepMs = 1200
  const pauseMs = 450
  const phase = (elapsedMs % (sweepMs + pauseMs)) / sweepMs
  const pos = phase <= 1 ? -2.8 + phase * (chars.length + 5.6) : -10
  const halfWidth = 2.8
  return (
    <Box marginTop={1}>
      <Text color={theme.beam}>{SPINNER[Math.floor(elapsedMs / 80) % SPINNER.length]} </Text>
      <Text>
        {chars.map((char, index) => {
          const d = (index - pos) / halfWidth
          const intensity = Math.abs(d) < 1 ? 0.5 * (1 + Math.cos(Math.PI * d)) : 0
          return <Text key={index} color={intensity > 0.02 ? shimmerHex(intensity) : theme.cell}>{char}</Text>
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
    return (
      <Box marginTop={1} flexDirection="column" width={Math.max(20, maxCols)} maxHeight={hardRows} overflowX="hidden" overflowY="hidden">
        {omittedLines > 0 && (
          <Text color={theme.dim} wrap="truncate-end">
            {'  ↑ '}{omittedLines} earlier {omittedLines === 1 ? 'line' : 'lines'} streaming (full reply prints on completion)
          </Text>
        )}
        <Box width={Math.max(20, maxCols)}>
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
    <Box marginTop={1} flexDirection="column" width={Math.max(20, maxCols)} maxHeight={hardRows} overflowX="hidden" overflowY="hidden">
      <Text color={theme.dim} italic>✻ thinking{verbose ? ' (expanded)' : ''}</Text>
      <Box marginLeft={2}><Text color={theme.dim} italic>{tail}</Text></Box>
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
    <Box marginTop={1} flexDirection="column" borderStyle="single" borderColor={theme.border} paddingX={1} maxHeight={hardRows} overflowY="hidden">
      <Text wrap="truncate-end">
        <Text color={theme.beam} bold>◆ Expanded details</Text>
        <Text color={theme.dim}>
          {'  (latest turn · ctrl+o to collapse'}
          {omittedLines > 0 ? ` · ↑ ${omittedLines} earlier lines` : ''}
          {')'}
        </Text>
      </Text>
      <Text color={theme.dim}>{bounded}</Text>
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
          <Text color={theme.warn} bold>⚙ Jobs ({jobs.length}): </Text>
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
            {entry.target === 'steer' ? '⚡ Steer: ' : '⏳ Queue: '}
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
export function Footer({ mode, hint, model, contextUsage, planActive, goal, activeJobs, verbose }: {
  mode: string | null
  hint: string | null
  model: string
  contextUsage: ContextUsage | null
  planActive: boolean
  goal: GoalBanner | null
  activeJobs: number
  verbose: boolean
}): ReactNode {
  const ratio = contextUsage === null ? 0 : Math.min(1, contextUsage.used / contextUsage.limit)
  const pct = Math.round(ratio * 100)
  return (
    <Box justifyContent="space-between" paddingX={1}>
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
    <Box marginTop={1} flexDirection="column" borderStyle="round" borderColor={theme.beam} paddingX={1}>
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
    <Box marginTop={1} flexDirection="column" borderStyle="round" borderColor={theme.warn} paddingX={1}>
      <Text>
        <Text color={theme.warn} bold>⚠ Allow </Text>
        <Text bold color={theme.text}>{toolTitle(approval.toolName)}</Text>
        <Text color={theme.warn} bold>?</Text>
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

/** Picker for an earlier conversation in this directory. */
export function ResumePicker({ choices, selected }: { choices: readonly ResumeChoice[]; selected: number }): ReactNode {
  return (
    <Box marginTop={1} flexDirection="column" borderStyle="round" borderColor={theme.beam} paddingX={1}>
      <Text bold color={theme.beam}>Resume a conversation</Text>
      <Text> </Text>
      {choices.map((choice, index) => (
        <Text key={choice.id} color={index === selected ? theme.beam : theme.text}>
          {index === selected ? '❯ ' : '  '}
          {new Date(choice.createdAt).toLocaleString()}
          <Text color={theme.dim}>  </Text>
          {choice.title}
        </Text>
      ))}
      <Text color={theme.dim}>↑/↓ select · enter resume · esc cancel</Text>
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
  const detailView = item.detail !== undefined && item.detail.trim() !== ''
    ? headVisualLines(item.detail, maxDetailRows, maxCols - 6)
    : null
  return (
    <Box marginTop={1} flexDirection="column" borderStyle="round" borderColor={review ? theme.cell : theme.beam} paddingX={1}>
      <Text>
        <Text bold color={review ? theme.cell : theme.beam}>{review ? '◆ ' : '? '}{item.header ?? 'Question'}</Text>
        {total > 1 && <Text color={theme.dim}>  ({position + 1}/{total})</Text>}
      </Text>
      <Inline text={item.question} />
      {detailView !== null && (
        <Box marginTop={1} flexDirection="column" borderStyle="single" borderColor={theme.border} paddingX={1} maxHeight={Math.max(4, maxDetailRows)} overflowY="hidden">
          <Markdown text={detailView.text} />
          {detailView.omittedLines > 0 && (
            <Text color={theme.dim}>… ({detailView.omittedLines} more lines omitted to fit terminal)</Text>
          )}
        </Box>
      )}
      <Text> </Text>
      {rows.map((label, index) => {
        const isCustom = index === rows.length - 1
        const marker = item.multiSelect === true && !isCustom ? (checked.has(index) ? '◉ ' : '○ ') : ''
        const description = isCustom ? undefined : options[index]?.description
        return (
          <Box key={label} flexDirection="column">
            <Text color={index === selected ? theme.beam : theme.text}>
              {index === selected ? '❯ ' : '  '}{marker}{isCustom ? label : `${index + 1}. ${label}`}
            </Text>
            {description !== undefined && <Text color={theme.dim}>      {description}</Text>}
          </Box>
        )
      })}
      {custom !== null && (
        <Box marginTop={1}>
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
  )
}
