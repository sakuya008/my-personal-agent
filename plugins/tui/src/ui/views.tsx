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
  PresetChoice,
  SessionBrowserState,
  SessionPreview,
  SubagentPanelState,
  SubagentSummary,
} from '../engine.ts'
import { markCells, parseHex, type MarkCell } from '../mark.ts'
import { modeColor, theme } from '../theme.ts'
import type { PluginRow } from '../plugin-sync.ts'
import { displayWidth, Inline, Markdown } from './markdown.tsx'
import { clipCells as clipPlainCells, clipCellsStart, graphemeSpans, graphemeWidth } from './text.ts'

function isFenceLine(line: string): boolean {
  return /^\s*(`{3,}|~{3,})/.test(line)
}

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
  if (isFenceLine(line)) rows += 2
  if (line.includes('|')) rows += 1 + (line.match(/<br\s*\/?>/gi)?.length ?? 0)
  if (/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line)) rows += 3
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
    // Even the last single line exceeds the row budget: keep its grapheme-safe tail cells.
    const last = lines.at(-1) ?? ''
    const maxCells = Math.max(20, Math.floor(budget * cols * 0.75))
    return { text: clipCellsStart(last, maxCells), omittedLines: Math.max(1, lines.length - 1) }
  }
  const omitted = lines.slice(0, start)
  const kept = lines.slice(start)
  // If we cut inside an open fenced code block, reopen the fence so Markdown stays balanced.
  const openFences = omitted.filter(isFenceLine).length
  if (openFences % 2 === 1) {
    // Reopening a code block adds border overhead; drop an extra leading line when tight.
    const trimmedKept = kept.length > 1 && used + 2 > budget ? kept.slice(1) : kept
    return { text: `\`\`\`\n${trimmedKept.join('\n')}`, omittedLines: lines.length - trimmedKept.length }
  }
  return { text: kept.join('\n'), omittedLines: start }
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
  if (end === 0) {
    const first = lines[0] ?? ''
    const maxCells = Math.max(20, Math.floor(budget * cols * 0.75))
    return { text: clipPlainCells(first, maxCells), omittedLines: Math.max(1, lines.length - 1) }
  }
  const kept = lines.slice(0, end)
  const openFences = kept.filter(isFenceLine).length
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
export function Header({ model, effort, cwd, version, background, subagentsEnabled, agentPresetLabel = null, columns, sessionTitle = '' }: {
  model: string
  effort?: string | undefined
  cwd: string
  version: string
  /** Terminal background the mark's edges blend toward. */
  background: string
  subagentsEnabled: boolean
  agentPresetLabel?: string | null
  /** Terminal width in columns; stacks the metadata beneath the wider logo when narrow. */
  columns: number
  sessionTitle?: string
}): ReactNode {
  const mark = useMemo(() => markCells(background), [background])
  const markWidth = mark[0]?.length ?? 0
  const showLogo = columns >= markWidth + 2
  const sideBySide = showLogo && columns >= markWidth + 3 + 68
  const metaWidth = Math.max(20, sideBySide ? columns - markWidth - 3 - 2 : columns - 2)
  const brandPrefix = `Captura  v${version}`
  const titleBudget = Math.min(40, metaWidth - displayWidth(brandPrefix) - 4)
  const clippedTitle = sessionTitle !== '' && titleBudget >= 6 ? clipPlainCells(sessionTitle, titleBudget) : ''
  const modeSuffix = agentPresetLabel !== null && agentPresetLabel !== ''
    ? ` · ${agentPresetLabel}`
    : (subagentsEnabled ? ' · subagents' : ' · no-subagents')
  const modelLine = clipPlainCells(
    `${model}${effort === undefined ? '' : ` · ${effort}`}${modeSuffix}`,
    metaWidth,
  )
  const cwdLine = clipPlainCells(tildePath(cwd), metaWidth)
  const shortcutsLine = clipPlainCells('← sessions · /preset · /new · /help · ctrl+o details · shift+tab perm', metaWidth)
  return (
    <Box flexDirection={sideBySide ? 'row' : 'column'} marginTop={1} marginBottom={1}>
      {showLogo && (
        <Box flexDirection="column" width={markWidth} flexShrink={0} marginRight={sideBySide ? 3 : 0} marginBottom={sideBySide ? 0 : 1}>
          {mark.map((row, index) => (
            <Text key={index}>{row.map((cell, column) => <MarkGlyph key={column} cell={cell} />)}</Text>
          ))}
        </Box>
      )}
      <Box flexDirection="column" justifyContent="center" width={metaWidth} flexShrink={1}>
        <Text wrap="truncate-end">
          <Text bold color={theme.strong}>Captura</Text>
          <Text color={theme.dim}>  v{version}</Text>
          {clippedTitle !== '' && <Text color={theme.cell}>  · {clippedTitle}</Text>}
        </Text>
        <Text color={theme.dim} wrap="truncate-end">{modelLine}</Text>
        <Text color={theme.dim} wrap="truncate-end">{cwdLine}</Text>
        <Text> </Text>
        <Text color={theme.dim} wrap="truncate-end">{shortcutsLine}</Text>
      </Box>
    </Box>
  )
}

const TOOL_NAMES: Readonly<Record<string, string>> = {
  bash: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', glob: 'Glob', grep: 'Grep',
  web_fetch: 'Fetch', todo_write: 'Todo', subagent: 'Agent', subagent_fork: 'AgentFork',
  wait_agent: 'WaitAgent', list_agents: 'Agents', send_message: 'Message',
  list_subagent_models: 'AgentModels', apply_patch: 'Patch', ls: 'List',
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
    const timer = setInterval(() => { setFrame(value => (value + 1) % SPINNER.length) }, 100)
    return () => { clearInterval(timer) }
  }, [])
  return <Text color={color}>{SPINNER[frame]}</Text>
}

/** One tool transcript entry. */
export type ToolItem = Extract<Item, { kind: 'tool' }>
type ActivityItem = Extract<Item, { kind: 'tool' | 'thinking' }>

/** One committed entry rendered in Ink's `<Static>` transcript: either a normal item or a collapsed tool group. */
export type TranscriptEntry =
  | { readonly kind: 'item'; readonly id: string; readonly item: Item }
  | { readonly kind: 'activity'; readonly id: string; readonly tools: readonly ToolItem[] }

/** Transcript partitioned into append-only `<Static>` entries and an optional live updating tool group. */
export interface ProjectedTranscript {
  readonly committed: readonly TranscriptEntry[]
  readonly activeGroup: readonly ToolItem[] | null
}

function isActivityItem(item: Item): item is ActivityItem {
  return item.kind === 'tool' || item.kind === 'thinking'
}

/**
 * Collapse contiguous tool calls and thinking blocks into compact single-line groups.
 * Thinking-only runs are omitted from the main transcript (still viewable via Ctrl+O in `DetailPanel`).
 * While a turn is busy, its trailing activity run merges with `live` tools in the dynamic area so
 * Ink's `<Static>` list remains strictly append-only.
 */
export function projectTranscript(
  done: readonly Item[],
  live: readonly Item[],
  busy: boolean,
  currentTurn: number,
): ProjectedTranscript {
  const liveTools = live.filter((item): item is ToolItem => item.kind === 'tool')
  const committed: TranscriptEntry[] = []
  let trailingTools: ToolItem[] | null = null
  let i = 0

  while (i < done.length) {
    const item = done[i]!
    if (!isActivityItem(item)) {
      committed.push({ kind: 'item', id: item.id, item })
      i += 1
      continue
    }
    const runTurn = item.turn ?? 0
    const runStart = i
    const runTools: ToolItem[] = []
    while (i < done.length) {
      const candidate = done[i]!
      if (!isActivityItem(candidate) || (candidate.turn ?? 0) !== runTurn) break
      if (candidate.kind === 'tool') runTools.push(candidate)
      i += 1
    }
    const isTrailing = i === done.length
    if (isTrailing && busy && runTurn === currentTurn) {
      trailingTools = runTools
    } else if (runTools.length > 0) {
      committed.push({ kind: 'activity', id: `grp-${done[runStart]!.id}`, tools: runTools })
    }
  }

  const activeCombined = [...(trailingTools ?? []), ...liveTools]
  return {
    committed,
    activeGroup: activeCombined.length > 0 ? activeCombined : null,
  }
}

function firstNonEmptyLine(text: string): string {
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = raw.trim()
    if (trimmed !== '') return trimmed
  }
  return ''
}

function extractSubagentDisplayTag(tool: ToolItem): string {
  const summary = tool.summary.trim()
  if (summary === '' || summary === tool.name) return toolTitle(tool.name)
  const sep = summary.indexOf(' · ')
  return sep > 0 ? summary.slice(0, sep) : clipPlainCells(summary, 24)
}

function describeActivityGroup(tools: readonly ToolItem[]): {
  readonly verb: string
  readonly subject: string
  readonly detail: string
  readonly otherCount: number
} {
  const running = tools.filter(tool => tool.status === 'running')
  const isRunning = running.length > 0
  const latest = (running.at(-1) ?? tools.at(-1))!
  const count = tools.length
  const otherCount = count - 1
  const names = new Set(tools.map(tool => tool.name))
  const subagentTools = tools.filter(tool => tool.name === 'subagent' || tool.name === 'subagent_fork')
  const allWriteLike = [...names].every(name => name === 'write' || name === 'edit' || name === 'apply_patch')
  const allSearchLike = [...names].every(name => name === 'grep' || name === 'glob')

  if (subagentTools.length === count) {
    const tags = subagentTools.map(extractSubagentDisplayTag).join(', ')
    return {
      verb: isRunning ? 'Delegating' : 'Delegated',
      subject: count === 1 ? '1 subagent' : `${count} subagents`,
      detail: tags,
      otherCount: 0,
    }
  }
  if (subagentTools.length > 0) {
    const tags = subagentTools.map(extractSubagentDisplayTag).join(', ')
    const subLabel = `${subagentTools.length} ${subagentTools.length === 1 ? 'subagent' : 'subagents'}: ${tags}`
    const otherTools = tools.filter(tool => tool.name !== 'subagent' && tool.name !== 'subagent_fork')
    const latestOther = (otherTools.filter(tool => tool.status === 'running').at(-1) ?? otherTools.at(-1))
    const otherDetail = latestOther === undefined
      ? ''
      : (latestOther.summary === latestOther.name || latestOther.summary === ''
        ? toolTitle(latestOther.name)
        : `${toolTitle(latestOther.name)}: ${latestOther.summary}`)
    return {
      verb: isRunning ? 'Running' : 'Ran',
      subject: `${count} ${count === 1 ? 'tool' : 'tools'}`,
      detail: otherDetail === '' ? subLabel : `${subLabel} · ${otherDetail}`,
      otherCount: Math.max(0, otherTools.length - (latestOther === undefined ? 0 : 1)),
    }
  }

  if (names.size === 1 && latest.name === 'bash') {
    return {
      verb: isRunning ? 'Running' : 'Ran',
      subject: `${count} ${count === 1 ? 'command' : 'commands'}`,
      detail: latest.summary,
      otherCount,
    }
  }
  if (names.size === 1 && latest.name === 'read') {
    return {
      verb: isRunning ? 'Reading' : 'Read',
      subject: `${count} ${count === 1 ? 'file' : 'files'}`,
      detail: latest.summary,
      otherCount,
    }
  }
  if (allWriteLike) {
    return {
      verb: isRunning ? 'Editing' : 'Edited',
      subject: `${count} ${count === 1 ? 'file' : 'files'}`,
      detail: latest.summary,
      otherCount,
    }
  }
  if (allSearchLike) {
    return {
      verb: isRunning ? 'Searching' : 'Searched',
      subject: `${count} ${count === 1 ? 'pattern' : 'patterns'}`,
      detail: latest.summary,
      otherCount,
    }
  }
  if (names.size === 1) {
    const title = toolTitle(latest.name)
    return {
      verb: isRunning ? 'Running' : 'Ran',
      subject: count === 1 ? title : `${count} ${title} calls`,
      detail: latest.summary === latest.name ? '' : latest.summary,
      otherCount,
    }
  }
  const latestTitle = toolTitle(latest.name)
  const latestDetail = latest.summary === latest.name || latest.summary === ''
    ? latestTitle
    : `${latestTitle}: ${latest.summary}`
  return {
    verb: isRunning ? 'Running' : 'Ran',
    subject: `${count} ${count === 1 ? 'tool' : 'tools'}`,
    detail: latestDetail,
    otherCount,
  }
}

function liveTailLines(tool: ToolItem, maxLines: number): readonly string[] {
  const source = tool.fullOutput || tool.output
  if (source === '') return []
  const cleaned = source
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim() !== '' && !/^… \+\d+ earlier lines$/.test(line.trim()))
  return cleaned.slice(-maxLines)
}

/** Estimate exact rows occupied by `ActivityGroupView` so dynamic viewport budgets stay exact. */
export function activityGroupHeight(tools: readonly ToolItem[], live: boolean, maxTailLines = 3): number {
  if (tools.length === 0) return 0
  if (!live) {
    return 2 + Math.min(2, tools.filter(tool => tool.status === 'error').length)
  }
  const recent = tools.slice(-3)
  let latestCompleted: ToolItem | undefined
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i]!.status !== 'running') {
      latestCompleted = recent[i]
      break
    }
  }
  const tailCount = latestCompleted === undefined ? 0 : liveTailLines(latestCompleted, maxTailLines).length
  return 2 + recent.length + tailCount
}

/**
 * Compact single-line summary for a collapsed group of tool calls (`live=false`, used in committed
 * history) or a live scrolling ticker window (`live=true`, used at the bottom while a turn runs).
 */
export function ActivityGroupView({
  tools,
  live = false,
  maxTailLines = 3,
  maxCols,
}: {
  tools: readonly ToolItem[]
  live?: boolean
  maxTailLines?: number
  maxCols?: number
}): ReactNode {
  if (tools.length === 0) return null
  const isRunning = tools.some(tool => tool.status === 'running')
  const failed = tools.filter(tool => tool.status === 'error')
  const interrupted = tools.filter(tool => tool.status === 'interrupted')
  const { verb, subject, detail, otherCount } = describeActivityGroup(tools)

  const dot = isRunning
    ? <Spinner color={theme.shimmerPeak} />
    : <Text color={failed.length > 0 ? theme.error : interrupted.length > 0 ? theme.warn : theme.toolDot}>●</Text>
  const verbColor = isRunning ? theme.shimmerPeak : failed.length > 0 ? theme.error : theme.beam
  const failSuffix = failed.length > 0 ? ` · ${failed.length} failed` : ''
  const interruptedSuffix = !isRunning && failed.length === 0 && interrupted.length > 0 ? ' · interrupted' : ''
  const hintSuffix = ' (ctrl+o to expand)'
  const otherPrefix = otherCount > 0 ? `+${otherCount} · ` : ''
  const width = maxCols ?? 100
  const baseWidth = displayWidth(`● ${verb} ${subject}`)
    + displayWidth(failSuffix)
    + displayWidth(interruptedSuffix)
    + displayWidth(hintSuffix)
    + (detail !== '' ? 3 + displayWidth(otherPrefix) : (otherCount > 0 ? 3 + displayWidth(`+${otherCount}`) : 0))
  const detailBudget = Math.max(12, width - baseWidth)
  const clippedDetail = detail !== '' ? clipCells(detail, detailBudget) : ''

  const recent = live ? tools.slice(-3) : []
  let latestCompletedId: string | undefined
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i]!.status !== 'running') {
      latestCompletedId = recent[i]!.id
      break
    }
  }
  const railLineBudget = Math.max(20, width - 8)

  return (
    <Box marginTop={1} flexDirection="column" flexShrink={0}>
      <Text wrap="truncate-end">
        {dot}
        <Text> </Text>
        <Text bold color={verbColor}>{verb}</Text>
        <Text color={theme.text}> {subject}</Text>
        {clippedDetail !== '' && (
          <>
            <Text color={theme.dim}> (</Text>
            {otherCount > 0 && <Text color={theme.dim}>{otherPrefix}</Text>}
            <Text color={theme.text}>{clippedDetail}</Text>
            <Text color={theme.dim}>)</Text>
          </>
        )}
        {clippedDetail === '' && otherCount > 0 && <Text color={theme.dim}> (+{otherCount})</Text>}
        {failSuffix !== '' && <Text color={theme.error}>{failSuffix}</Text>}
        {interruptedSuffix !== '' && <Text color={theme.warn}>{interruptedSuffix}</Text>}
        <Text color={theme.dim}>{hintSuffix}</Text>
      </Text>
      {live
        ? (
          <Box marginLeft={2} flexDirection="column" flexShrink={0}>
            {recent.map((tool) => {
              const isLatestCompleted = tool.id === latestCompletedId
              const tail = isLatestCompleted ? liveTailLines(tool, maxTailLines) : []
              const title = toolTitle(tool.name)
              const labelText = tool.summary !== '' && tool.summary !== tool.name
                ? `${title}(${tool.summary})`
                : title
              const glyph = tool.status === 'running'
                ? <Spinner color={theme.shimmerPeak} />
                : tool.status === 'error'
                  ? <Text color={theme.error}>✗</Text>
                  : tool.status === 'interrupted'
                    ? <Text color={theme.warn}>!</Text>
                    : <Text color={isLatestCompleted ? theme.toolDot : theme.dim}>·</Text>
              const labelColor = tool.status === 'running'
                ? theme.shimmerPeak
                : tool.status === 'error'
                  ? theme.error
                  : isLatestCompleted
                    ? theme.text
                    : theme.dim
              return (
                <Box key={tool.id} flexDirection="column" flexShrink={0}>
                  <Text wrap="truncate-end">
                    <Text color={theme.border}>│ </Text>
                    {glyph}
                    <Text> </Text>
                    <Text color={labelColor}>{clipCells(labelText, railLineBudget)}</Text>
                  </Text>
                  {tail.map((line, idx) => (
                    <Text key={`${tool.id}-l${idx}`} wrap="truncate-end">
                      <Text color={theme.border}>│   </Text>
                      <Text color={tool.status === 'error' ? theme.error : theme.dim}>
                        {clipCells(line, Math.max(16, railLineBudget - 2))}
                      </Text>
                    </Text>
                  ))}
                </Box>
              )
            })}
          </Box>
        )
        : failed.slice(-2).map((errTool) => {
          const preview = firstNonEmptyLine(errTool.output || errTool.fullOutput || 'failed')
          return (
            <Box key={errTool.id} marginLeft={2}>
              <Text color={theme.error} wrap="truncate-end">
                ⎿  {toolTitle(errTool.name)}: {clipCells(preview, Math.max(20, width - 12))}
              </Text>
            </Box>
          )
        })}
    </Box>
  )
}

/** One transcript entry. */
export function ItemView({ item, verbose = false, maxCols }: { item: Item; verbose?: boolean; maxCols?: number }): ReactNode {
  switch (item.kind) {
    case 'header':
      return null
    case 'user':
      return (
        <Box marginTop={1} paddingX={1} backgroundColor={theme.userBg}>
          <Box flexShrink={0}><Text color={theme.user} bold>› </Text></Box>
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
          <Box flexShrink={0}><Text color={theme.assistantDot}>● </Text></Box>
          <Box flexGrow={1} flexDirection="column"><Markdown text={item.text} maxCols={maxCols === undefined ? undefined : Math.max(20, maxCols - 4)} /></Box>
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
          <Text color={theme.dim} italic>✻ {clipPlainCells(first, Math.min(90, maxCols === undefined ? 90 : Math.max(20, maxCols - 4)))}</Text>
        </Box>
      )
    }
    case 'tool': {
      const dot = item.status === 'running'
        ? <Spinner color={theme.shimmerPeak} />
        : <Text color={item.status === 'ok' ? theme.toolDot : item.status === 'error' ? theme.error : theme.warn}>●</Text>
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
              <Box flexShrink={0}><Text color={theme.dim}>⎿  </Text></Box>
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
            <Text color={theme.dim}>) · /diff</Text>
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
    case 'diff': {
      const maxDiffLines = verbose ? 240 : 100
      const renderedRows: { readonly key: string; readonly color: string; readonly text: string }[] = []
      for (let hIdx = 0; hIdx < item.hunks.length; hIdx++) {
        const hunk = item.hunks[hIdx]!
        renderedRows.push({
          key: `h-${hIdx}`,
          color: theme.cell,
          text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
        })
        let oldLine = hunk.oldStart
        let newLine = hunk.newStart
        for (let lIdx = 0; lIdx < hunk.lines.length; lIdx++) {
          const raw = hunk.lines[lIdx]!
          const prefix = raw[0] ?? ' '
          const body = raw.slice(1)
          let gutter = ''
          let color = theme.dim
          if (prefix === '+') {
            gutter = `     ${String(newLine).padStart(4)} + `
            newLine += 1
            color = theme.ok
          } else if (prefix === '-') {
            gutter = `${String(oldLine).padStart(4)}      - `
            oldLine += 1
            color = theme.error
          } else {
            gutter = `${String(oldLine).padStart(4)} ${String(newLine).padStart(4)}   `
            oldLine += 1
            newLine += 1
          }
          renderedRows.push({ key: `h-${hIdx}-l-${lIdx}`, color, text: `${gutter}${body}` })
        }
      }
      const shownRows = renderedRows.slice(0, maxDiffLines)
      const omitted = renderedRows.length - shownRows.length
      return (
        <Box marginTop={1} flexDirection="column" borderStyle="round" borderColor={theme.border} paddingX={1}>
          <Text wrap="truncate-end">
            <Text color={theme.beam} bold>Δ {item.display}</Text>
            <Text color={theme.dim}> (</Text>
            <Text color={theme.ok}>+{item.added}</Text>
            <Text color={theme.dim}> </Text>
            <Text color={theme.error}>-{item.deleted}</Text>
            <Text color={theme.dim}>)</Text>
            {item.note !== undefined && <Text color={theme.cell}> · {item.note}</Text>}
            {item.coarse === true && <Text color={theme.warn}> · coarse</Text>}
          </Text>
          {shownRows.length === 0
            ? <Text color={theme.dim}>No line differences.</Text>
            : shownRows.map(row => (
              <Text key={row.key} color={row.color} wrap="truncate-end">
                {row.text}
              </Text>
            ))}
          {omitted > 0 && (
            <Text color={theme.dim}>… +{omitted} more diff lines (press ctrl+o for expanded limit)</Text>
          )}
        </Box>
      )
    }
    case 'notice': {
      const icon = item.tone === 'error' ? '✗' : item.tone === 'warn' ? '\u26a0\ufe0e' : item.tone === 'ok' ? '✓' : '·'
      const color = item.tone === 'error' ? theme.error : item.tone === 'warn' ? theme.cell : item.tone === 'ok' ? theme.ok : theme.dim
      return (
        <Box marginTop={1}>
          <Box flexShrink={0}><Text color={color}>{icon} </Text></Box>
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

/** Format a live streaming output token count with fine-grained ticking digits (`1,542`). */
function liveTokens(count: number): string {
  return count < 100_000 ? count.toLocaleString('en-US') : `${(count / 1000).toFixed(1)}k`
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
    const timer = setInterval(() => { setNow(Date.now()) }, 60)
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
        {outputTokens > 0 ? ` · ↓ ${liveTokens(outputTokens)} tokens` : ''}
        {' · esc to cancel'}
      </Text>
    </Box>
  )
}

/** Reasoning or text that is still streaming for the current attempt, bounded to the viewport. */
export function StreamView({ text, reasoning, verbose = false, showReasoning = true, maxRows = 12, maxCols = 80 }: {
  text: string
  reasoning: string
  verbose?: boolean
  showReasoning?: boolean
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
          <Box flexShrink={0}><Text color={theme.assistantDot}>● </Text></Box>
          <Box flexGrow={1} flexShrink={1} width={Math.max(16, maxCols - 4)} flexDirection="column"><Markdown text={visible} maxCols={Math.max(16, maxCols - 4)} /></Box>
        </Box>
      </Box>
    )
  }
  if (reasoning.trim() === '' || !showReasoning) return null
  const reasoningBudget = Math.min(verbose ? 10 : 4, Math.max(2, hardRows - 1))
  const reasoningWidth = Math.max(20, maxCols - 4)
  const wrapped = wrapCells(reasoning.trim(), reasoningWidth)
  const tailLines = wrapped.slice(-reasoningBudget)
  return (
    <Box marginTop={1} flexDirection="column" flexShrink={0} width={Math.max(20, maxCols)} maxHeight={hardRows} overflowX="hidden" overflowY="hidden">
      <Box flexShrink={0}><Text color={theme.dim} italic>✻ thinking</Text></Box>
      <Box marginLeft={2} flexDirection="column" maxHeight={Math.max(1, hardRows - 1)} overflowY="hidden" flexShrink={0}>
        {tailLines.map((line, idx) => (
          <Text key={idx} color={theme.dim} italic wrap="truncate-end">
            {line === '' ? ' ' : line}
          </Text>
        ))}
      </Box>
    </Box>
  )
}

/** Focus target inside the Ctrl+O detail browser (`list` picks groups, `content` scrolls output). */
export type DetailFocus = 'list' | 'content'

/** One browsable collapsed group of tool calls and/or thinking blocks for the Ctrl+O detail popup. */
export interface DetailGroup {
  readonly id: string
  readonly label: string
  readonly status: 'running' | 'ok' | 'error' | 'interrupted' | 'thinking'
  readonly items: readonly ActivityItem[]
  readonly toolCount: number
}

/**
 * Collect all collapsed activity groups across the entire conversation (plus any live tools)
 * in chronological order so Ctrl+O lets the user switch between any collapsed item.
 */
export function collectDetailGroups(items: readonly Item[], live: readonly Item[] = []): readonly DetailGroup[] {
  const liveTools = live.filter((item): item is ToolItem => item.kind === 'tool')
  const rawRuns: { id: string; turn: number; items: ActivityItem[]; trailing: boolean }[] = []
  let i = 0
  while (i < items.length) {
    const item = items[i]!
    if (!isActivityItem(item)) {
      i += 1
      continue
    }
    const runTurn = item.turn ?? 0
    const runId = `grp-${item.id}`
    const runItems: ActivityItem[] = []
    while (i < items.length) {
      const candidate = items[i]!
      if (!isActivityItem(candidate) || (candidate.turn ?? 0) !== runTurn) break
      runItems.push(candidate)
      i += 1
    }
    rawRuns.push({ id: runId, turn: runTurn, items: runItems, trailing: i === items.length })
  }

  if (liveTools.length > 0) {
    const lastRun = rawRuns.at(-1)
    const liveTurn = liveTools[0]!.turn ?? 0
    if (lastRun !== undefined && lastRun.trailing && lastRun.turn === liveTurn) {
      lastRun.items.push(...liveTools)
    } else {
      rawRuns.push({ id: `grp-${liveTools[0]!.id}`, turn: liveTurn, items: [...liveTools], trailing: true })
    }
  }

  return rawRuns.map((run) => {
    const tools = run.items.filter((entry): entry is ToolItem => entry.kind === 'tool')
    if (tools.length > 0) {
      const { verb, subject, detail, otherCount } = describeActivityGroup(tools)
      const detailPart = detail !== ''
        ? ` (${otherCount > 0 ? `+${otherCount} · ` : ''}${detail})`
        : (otherCount > 0 ? ` (+${otherCount})` : '')
      const status: DetailGroup['status'] = tools.some(t => t.status === 'running')
        ? 'running'
        : tools.some(t => t.status === 'error')
          ? 'error'
          : tools.some(t => t.status === 'interrupted')
            ? 'interrupted'
            : 'ok'
      return {
        id: run.id,
        label: `${verb} ${subject}${detailPart}`,
        status,
        items: run.items,
        toolCount: tools.length,
      }
    }
    const firstThought = run.items[0]
    const snippet = firstThought !== undefined && firstThought.kind === 'thinking'
      ? clipCells(firstNonEmptyLine(firstThought.text), 48)
      : ''
    return {
      id: run.id,
      label: snippet !== '' ? `Thinking (${snippet})` : 'Thinking',
      status: 'thinking',
      items: run.items,
      toolCount: 0,
    }
  })
}

function formatDetailActivityItem(item: ActivityItem): string {
  if (item.kind === 'thinking') return `✻ thinking\n${item.text.trim()}`
  const icon = item.status === 'error' ? '✗' : item.status === 'running' ? '⠋' : item.status === 'interrupted' ? '!' : '●'
  const body = item.fullOutput || item.output
  const tail = item.status === 'running'
    ? (body !== '' ? `${body}\n(running…)` : '(running…)')
    : item.status === 'interrupted'
      ? (body !== '' ? `${body}\n(interrupted)` : '(interrupted)')
      : (body !== '' ? body : '(no output)')
  return `${icon} ${toolTitle(item.name)}(${item.summary})\n${tail}`
}

/** Shared geometry for `DetailPanel` so `App` scroll clamping matches rendered pane dimensions exactly. */
export function detailPanelLayout(maxRows: number, maxCols: number, groupCount: number, showAll: boolean): {
  readonly outerHeight: number
  readonly outerWidth: number
  readonly innerWidth: number
  readonly split: boolean
  readonly leftWidth: number
  readonly contentWidth: number
  readonly bodyRows: number
  readonly contentRows: number
} {
  const outerHeight = Math.max(8, maxRows)
  const outerWidth = Math.max(20, maxCols)
  const innerWidth = Math.max(16, outerWidth - 4)
  // Reserve border (2), title row (1), help row (1), divider (1).
  const bodyRows = Math.max(3, outerHeight - 5)
  const split = !showAll && groupCount > 1 && innerWidth >= 76 && bodyRows >= 4
  const leftWidth = split ? Math.max(26, Math.min(44, Math.floor(innerWidth * 0.36))) : innerWidth
  const contentWidth = split ? Math.max(20, innerWidth - leftWidth - 3) : innerWidth
  // Inside split right pane, reserve 1 row for the pane header (`▸ Output ...`).
  const contentRows = split ? Math.max(1, bodyRows - 1) : bodyRows
  return { outerHeight, outerWidth, innerWidth, split, leftWidth, contentWidth, bodyRows, contentRows }
}

/** Build wrapped visual lines for the currently selected detail group (or all groups). */
export function buildDetailLines(
  groups: readonly DetailGroup[],
  selectedIndex: number,
  showAll: boolean,
  bodyWidth: number,
): readonly string[] {
  if (groups.length === 0) {
    return wrapCells('No tool calls or thinking recorded in this conversation yet.', Math.max(16, bodyWidth))
  }
  const combined = showAll
    ? groups.map((group, idx) =>
      `── [${idx + 1}/${groups.length}] ${group.label} ──\n\n${group.items.map(formatDetailActivityItem).join('\n\n')}`,
    ).join('\n\n')
    : groups[Math.max(0, Math.min(selectedIndex, groups.length - 1))]!.items.map(formatDetailActivityItem).join('\n\n')
  return wrapCells(combined, Math.max(16, bodyWidth))
}

function detailStatusGlyph(status: DetailGroup['status']): { readonly icon: string; readonly color: string } {
  switch (status) {
    case 'running': return { icon: '⠋', color: theme.shimmerPeak }
    case 'error': return { icon: '✗', color: theme.error }
    case 'interrupted': return { icon: '!', color: theme.warn }
    case 'thinking': return { icon: '✻', color: theme.dim }
    case 'ok': return { icon: '●', color: theme.toolDot }
  }
}

/** Expandable bottom panel shown on Ctrl+O with a split group list and scrollable detail output. */
export function DetailPanel({
  groups,
  selectedIndex,
  focus = 'list',
  showAll = false,
  maxRows = 16,
  maxCols = 96,
  scroll = 0,
}: {
  groups: readonly DetailGroup[]
  selectedIndex: number
  focus?: DetailFocus
  showAll?: boolean
  maxRows?: number
  maxCols?: number
  /** Visual lines scrolled downward from the top of the detail output (0 = line 1). */
  scroll?: number
}): ReactNode {
  const layout = detailPanelLayout(maxRows, maxCols, groups.length, showAll)
  const safeIndex = groups.length === 0 ? 0 : Math.max(0, Math.min(selectedIndex, groups.length - 1))
  const activeGroup = groups[safeIndex]
  const wrappedLines = useMemo(
    () => buildDetailLines(groups, safeIndex, showAll, layout.contentWidth),
    [groups, safeIndex, showAll, layout.contentWidth],
  )
  const maxScroll = Math.max(0, wrappedLines.length - layout.contentRows)
  const startIdx = Math.max(0, Math.min(scroll, maxScroll))
  const endIdx = Math.min(wrappedLines.length, startIdx + layout.contentRows)
  const visible = wrappedLines.slice(startIdx, endIdx)

  const listRows = Math.max(1, layout.bodyRows - 1)
  const listWindowStart = Math.max(0, Math.min(safeIndex - Math.floor(listRows / 2), Math.max(0, groups.length - listRows)))
  const visibleGroupIndices = Array.from(
    { length: Math.min(listRows, Math.max(0, groups.length - listWindowStart)) },
    (_, offset) => listWindowStart + offset,
  )

  const renderContentLines = (): ReactNode => (
    visible.map((line, idx) => {
      const lineColor = line.startsWith('── [')
        ? theme.cell
        : line.startsWith('✗ ')
          ? theme.error
          : line.startsWith('● ') || line.startsWith('⠋ ')
            ? theme.text
            : line.startsWith('! ')
              ? theme.warn
              : theme.dim
      return (
        <Text key={`${startIdx + idx}`} color={lineColor} wrap="truncate-end">
          {line === '' ? ' ' : line}
        </Text>
      )
    })
  )

  const lineBadge = `lines ${wrappedLines.length === 0 ? 0 : startIdx + 1}-${endIdx}/${wrappedLines.length}`
  const helpText = layout.split
    ? (focus === 'list'
      ? `↑/↓ select group · →/enter focus output · pgup/pgdn scroll · tab all · ctrl+o/esc close`
      : `↑/↓ scroll output · ← back to list · pgup/pgdn page · tab all · ctrl+o/esc close`)
    : `${groups.length > 1 ? '←/→ group · ' : ''}↑/↓ pgup/pgdn scroll${groups.length > 1 ? (showAll ? ' · tab split' : ' · tab all') : ''} · ctrl+o/esc close`

  return (
    <Box
      marginTop={1}
      flexDirection="column"
      flexShrink={0}
      borderStyle="round"
      borderColor={theme.beam}
      paddingX={1}
      width={layout.outerWidth}
      height={layout.outerHeight}
      overflowX="hidden"
      overflowY="hidden"
    >
      <Box justifyContent="space-between" width={layout.innerWidth} flexShrink={0}>
        <Text wrap="truncate-end">
          <Text color={theme.beam} bold>◆ Expanded details</Text>
          {groups.length > 0 && (
            <Text color={theme.cell} bold>
              {showAll ? `  [All · ${groups.length}]` : `  [${safeIndex + 1}/${groups.length}]`}
            </Text>
          )}
          {!layout.split && !showAll && activeGroup !== undefined && (
            <Text color={theme.text}>  {clipCells(activeGroup.label, Math.max(16, layout.innerWidth - 36))}</Text>
          )}
        </Text>
        <Text color={theme.dim}>{lineBadge}</Text>
      </Box>
      <Box flexShrink={0}>
        <Text color={theme.dim} wrap="truncate-end">{clipCells(helpText, layout.innerWidth)}</Text>
      </Box>
      <Box flexShrink={0}>
        <Text color={theme.border} wrap="truncate-end">{'─'.repeat(layout.innerWidth)}</Text>
      </Box>
      {layout.split
        ? (
          <Box flexDirection="row" width={layout.innerWidth} height={layout.bodyRows} overflowX="hidden" overflowY="hidden">
            <Box flexDirection="column" width={layout.leftWidth} height={layout.bodyRows} overflowX="hidden" overflowY="hidden">
              <Text color={focus === 'list' ? theme.beam : theme.dim} bold={focus === 'list'} wrap="truncate-end">
                {focus === 'list' ? '▸ Groups (↑/↓)' : '  Groups (←)'}
              </Text>
              {visibleGroupIndices.map((idx) => {
                const group = groups[idx]!
                const isSelected = idx === safeIndex
                const glyph = detailStatusGlyph(group.status)
                const prefix = `${isSelected ? '❯ ' : '  '}${idx + 1}. `
                const textBudget = Math.max(8, layout.leftWidth - displayWidth(prefix) - 2)
                return (
                  <Text key={group.id} wrap="truncate-end">
                    <Text color={isSelected ? theme.beam : theme.dim} bold={isSelected}>{prefix}</Text>
                    <Text color={glyph.color}>{glyph.icon} </Text>
                    <Text color={isSelected ? theme.strong : theme.text} bold={isSelected}>
                      {clipCells(group.label, textBudget)}
                    </Text>
                  </Text>
                )
              })}
            </Box>
            <Box flexDirection="column" width={3} height={layout.bodyRows} alignItems="center">
              {Array.from({ length: layout.bodyRows }, (_, idx) => (
                <Text key={idx} color={theme.border}>│</Text>
              ))}
            </Box>
            <Box flexDirection="column" width={layout.contentWidth} height={layout.bodyRows} overflowX="hidden" overflowY="hidden">
              <Text color={focus === 'content' ? theme.beam : theme.dim} bold={focus === 'content'} wrap="truncate-end">
                {focus === 'content'
                  ? `▸ Output (↑/↓ scroll · ${lineBadge})`
                  : `  Output (→/enter or pgup/pgdn · ${lineBadge})`}
              </Text>
              <Box flexDirection="column" height={layout.contentRows} overflowY="hidden">
                {renderContentLines()}
              </Box>
            </Box>
          </Box>
        )
        : (
          <Box flexDirection="column" width={layout.innerWidth} height={layout.contentRows} overflowX="hidden" overflowY="hidden">
            {renderContentLines()}
          </Box>
        )}
    </Box>
  )
}

/** Deterministic display order for subagents: running first (oldest first), then settled newest first. */
export function sortSubagentsForDisplay(items: readonly SubagentSummary[]): readonly SubagentSummary[] {
  if (items.length <= 1) return items
  return [...items].sort((a, b) => {
    const aRunning = a.status === 'running' ? 0 : 1
    const bRunning = b.status === 'running' ? 0 : 1
    if (aRunning !== bRunning) return aRunning - bRunning
    if (aRunning === 0) return a.startedAt - b.startedAt
    return (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)
  })
}

function subagentElapsedText(item: SubagentSummary, now: number): string {
  const end = item.status === 'running' ? now : (item.endedAt ?? now)
  const seconds = Math.max(0, Math.floor((end - item.startedAt) / 1000))
  return formatElapsed(seconds)
}

function subagentModelLabel(item: SubagentSummary): string {
  if (item.model !== undefined && item.model !== '') return item.model
  return 'inherited'
}

/** Exact terminal rows occupied by `WorkPanel` for dynamic viewport height budgets. */
export function workPanelHeight(
  goal: GoalBanner | null,
  todos: readonly TodoItem[],
  jobs: readonly JobSummary[],
  subagents: readonly SubagentSummary[] = [],
): number {
  let rows = 0
  if (goal !== null) rows += 1
  if (todos.some(item => item.status !== 'completed')) {
    rows += 1 + Math.min(todos.length, 6) + (todos.length > 6 ? 1 : 0)
  }
  if (jobs.length > 0) rows += 1
  if (subagents.length > 0) {
    const runningCount = subagents.filter(item => item.status === 'running').length
    if (runningCount > 0) {
      const visible = Math.min(subagents.length, 4)
      rows += 1 + visible + (subagents.length > 4 ? 1 : 0)
    } else {
      rows += 1
    }
  }
  return rows
}

/** Compact live work strip for active Goal, Todo progress, subagents, and background jobs. */
export function WorkPanel({
  goal,
  todos,
  jobs,
  subagents = [],
  subagentLimit = null,
  mainModel = '',
  maxCols = 100,
}: {
  goal: GoalBanner | null
  todos: readonly TodoItem[]
  jobs: readonly JobSummary[]
  subagents?: readonly SubagentSummary[]
  subagentLimit?: number | null
  mainModel?: string
  maxCols?: number
}): ReactNode {
  const showTodos = todos.length > 0 && todos.some(item => item.status !== 'completed')
  const runningSubagents = subagents.filter(item => item.status === 'running')
  const hasRunningSubagents = runningSubagents.length > 0
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!hasRunningSubagents) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [hasRunningSubagents])

  if (goal === null && !showTodos && jobs.length === 0 && subagents.length === 0) return null
  const doneCount = todos.filter(item => item.status === 'completed').length
  const visibleTodos = todos.slice(0, 6)
  const orderedSubagents = sortSubagentsForDisplay(subagents)
  const visibleSubagents = orderedSubagents.slice(0, 4)
  const lineBudget = Math.max(32, maxCols - 2)

  return (
    <Box flexDirection="column" paddingX={1} marginBottom={0}>
      {goal !== null && (
        <Text wrap="truncate-end">
          <Text color={theme.beam} bold>◎ Goal</Text>
          <Text color={theme.dim}> ({goal.phase} · round {goal.rounds}/{goal.maxRounds}): </Text>
          <Text color={theme.text}>{clipCells(goal.objective, Math.max(24, lineBudget - 32))}</Text>
        </Text>
      )}
      {subagents.length > 0 && (
        hasRunningSubagents
          ? (
            <Box flexDirection="column">
              <Text wrap="truncate-end">
                <Text color={theme.cell} bold>❖ Subagents</Text>
                <Text color={theme.dim}>
                  {' '}({subagentLimit !== null ? `${runningSubagents.length}/${subagentLimit}` : runningSubagents.length} running
                  {subagents.length > runningSubagents.length ? ` · ${subagents.length} total` : ''} · /agents)
                </Text>
              </Text>
              {visibleSubagents.map((item) => {
                const modelText = subagentModelLabel(item)
                const isCustomModel = mainModel !== '' && item.model !== undefined && item.model !== '' && item.model !== mainModel
                const elapsed = subagentElapsedText(item, now)
                const toolSuffix = item.status === 'running' && item.activeTool !== undefined && item.activeTool !== ''
                  ? ` · ${item.activeTool}`
                  : (item.status !== 'running' ? ` · ${item.status}` : '')
                const tailText = ` [${modelText}] · ${elapsed}${toolSuffix}`
                const nameText = clipPlainCells(item.name, 22)
                const prefixWidth = 4 + displayWidth(nameText)
                const labelBudget = Math.max(0, lineBudget - prefixWidth - displayWidth(tailText) - 3)
                const clippedLabel = item.label !== '' && labelBudget >= 6
                  ? ` · ${clipCells(item.label, labelBudget)}`
                  : ''
                return (
                  <Text key={item.id} wrap="truncate-end">
                    <Text>  </Text>
                    {item.status === 'running'
                      ? <Spinner color={theme.cell} />
                      : <Text color={item.status === 'completed' ? theme.ok : theme.error}>{item.status === 'completed' ? '✓' : '✗'}</Text>}
                    <Text> </Text>
                    <Text color={item.status === 'running' ? theme.strong : theme.dim} bold={item.status === 'running'}>{nameText}</Text>
                    {clippedLabel !== '' && <Text color={theme.dim}>{clippedLabel}</Text>}
                    <Text color={isCustomModel ? theme.cell : theme.dim}> [{modelText}]</Text>
                    <Text color={theme.dim}> · {elapsed}</Text>
                    {item.status === 'running' && item.activeTool !== undefined && item.activeTool !== '' && (
                      <Text color={theme.beam}> · {item.activeTool}</Text>
                    )}
                    {item.status !== 'running' && (
                      <Text color={item.status === 'completed' ? theme.ok : theme.error}> · {item.status}</Text>
                    )}
                  </Text>
                )
              })}
              {orderedSubagents.length > visibleSubagents.length && (
                <Text color={theme.dim}>  … +{orderedSubagents.length - visibleSubagents.length} more subagents (/agents)</Text>
              )}
            </Box>
          )
          : (
            <Text wrap="truncate-end">
              <Text color={theme.cell} bold>❖ Subagents</Text>
              <Text color={theme.dim}> ({subagents.length} done · /agents): </Text>
              <Text color={theme.dim}>
                {clipPlainCells(
                  orderedSubagents.map((item) => {
                    const icon = item.status === 'completed' ? '✓' : '✗'
                    return `${icon} ${item.name} [${subagentModelLabel(item)}]`
                  }).join(' · '),
                  Math.max(20, lineBudget - 30),
                )}
              </Text>
            </Text>
          )
      )}
      {showTodos && (
        <Box flexDirection="column">
          <Text color={theme.cell}>☐ Tasks ({doneCount}/{todos.length})</Text>
          {visibleTodos.map((todo, index) => (
            <Text key={`${index}-${todo.content}`} wrap="truncate-end">
              <Text color={todo.status === 'completed' ? theme.ok : todo.status === 'in_progress' ? theme.beam : theme.dim}>
                {todo.status === 'completed' ? '  ✓ ' : todo.status === 'in_progress' ? '  ▸ ' : '  ○ '}
              </Text>
              <Text color={todo.status === 'completed' ? theme.dim : theme.text}>{clipCells(todo.content, Math.max(16, lineBudget - 4))}</Text>
            </Text>
          ))}
          {todos.length > visibleTodos.length && (
            <Text color={theme.dim}>  … +{todos.length - visibleTodos.length} more tasks</Text>
          )}
        </Box>
      )}
      {jobs.length > 0 && (
        <Text wrap="truncate-end">
          <Text color={theme.warn} bold>◈ Jobs ({jobs.length}): </Text>
          <Text color={theme.dim}>{clipCells(jobs.slice(0, 3).map(job => clipCells(job.label, 60)).join(' · '), Math.max(16, lineBudget - 14))}</Text>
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
        <Text key={`${entry.id}-${index}`} wrap="truncate-end">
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

/** Tone for temporary footer hints (warn for alerts/exit arming, info for quiet confirmations). */
export type FooterHintTone = 'warn' | 'info'

/** Mode badge and status flags on the left, context meter and model/hint on the right. */
export function Footer({
  mode,
  agentPreset = null,
  agentPresetLabel = null,
  hint,
  hintTone = 'warn',
  model,
  contextUsage,
  planActive,
  goal,
  activeSubagents = 0,
  totalSubagents = 0,
  subagentLimit = null,
  activeJobs,
  imageCount = 0,
  mcpIssueCount = 0,
  sessionTitle = '',
  maxCols = 100,
  verbose,
}: {
  mode: string | null
  agentPreset?: string | null
  agentPresetLabel?: string | null
  hint: string | null
  hintTone?: FooterHintTone
  model: string
  contextUsage: ContextUsage | null
  planActive: boolean
  goal: GoalBanner | null
  activeSubagents?: number
  totalSubagents?: number
  subagentLimit?: number | null
  activeJobs: number
  imageCount?: number
  mcpIssueCount?: number
  sessionTitle?: string
  maxCols?: number
  verbose: boolean
}): ReactNode {
  const validContext = contextUsage !== null && contextUsage.limit > 0 ? contextUsage : null
  const ratio = validContext === null ? 0 : Math.min(1, validContext.used / validContext.limit)
  const pct = Math.round(ratio * 100)
  const showTitleInFooter = sessionTitle !== '' && maxCols >= 112
  const presetBadge = agentPresetLabel !== null && agentPresetLabel !== ''
    ? clipPlainCells(agentPresetLabel, maxCols >= 100 ? 22 : 14)
    : (agentPreset !== null && agentPreset !== '' ? clipPlainCells(agentPreset, 14) : '')
  const activeSubagentLabel = subagentLimit !== null
    ? `${activeSubagents}/${subagentLimit} agents`
    : `${activeSubagents} ${activeSubagents === 1 ? 'agent' : 'agents'}`
  return (
    <Box justifyContent="space-between" gap={2} paddingX={1} flexShrink={0}>
      <Box flexShrink={1}>
        <Text wrap="truncate-end">
          {mode !== null && (
            <>
              <Text color={modeColor(mode)}>⏵⏵ {mode}</Text>
              <Text color={theme.dim}> (shift+tab)</Text>
            </>
          )}
          {presetBadge !== '' && <Text color={theme.beam}>  [{presetBadge}]</Text>}
          {activeSubagents > 0
            ? <Text color={theme.cell} bold>  [{activeSubagentLabel}]</Text>
            : totalSubagents > 0 && <Text color={theme.dim}>  [{totalSubagents} {totalSubagents === 1 ? 'agent' : 'agents'}]</Text>}
          {planActive && <Text color={theme.cell} bold>  [PLAN]</Text>}
          {goal !== null && <Text color={theme.beam}>  [GOAL {goal.rounds}/{goal.maxRounds}]</Text>}
          {activeJobs > 0 && <Text color={theme.warn}>  [{activeJobs} {activeJobs === 1 ? 'job' : 'jobs'}]</Text>}
          {mcpIssueCount > 0 && <Text color={theme.error} bold>  [mcp! {mcpIssueCount}]</Text>}
          {imageCount > 0 && <Text color={theme.cell}>  [{imageCount} {imageCount === 1 ? 'img' : 'imgs'} · /view]</Text>}
          {verbose && <Text color={theme.user}>  [verbose]</Text>}
        </Text>
      </Box>
      <Box flexShrink={1}>
        <Text wrap="truncate-end">
          {hint !== null
            ? <Text color={hintTone === 'info' ? theme.cell : theme.warn}>{hint}</Text>
            : (
              <>
                {showTitleInFooter && (
                  <>
                    <Text color={theme.cell}>{clipPlainCells(sessionTitle, 24)}</Text>
                    <Text color={theme.dim}> · </Text>
                  </>
                )}
                {validContext !== null && (
                  <>
                    <Text color={contextColor(ratio)}>ctx {tokens(validContext.used)}/{tokens(validContext.limit)} ({pct}%)</Text>
                    <Text color={theme.dim}> · </Text>
                  </>
                )}
                <Text color={theme.dim}>{model}</Text>
              </>
            )}
        </Text>
      </Box>
    </Box>
  )
}

/** Pad text with spaces to a terminal cell width, counting wide characters as two cells. */
function padCells(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - displayWidth(text)))
}

const PLUGIN_STATUS_LABEL: Record<PluginRow['status'], string> = {
  'running': 'running',
  'starting': 'starting…',
  'failed': 'failed · skipped',
  'excluded': 'kept out of TUI',
  'unsupported': 'not for TUI',
  'not-installed': 'not installed',
  'web-only': 'Web only',
  'off': 'off',
}

function pluginStatusColor(status: PluginRow['status']): string {
  switch (status) {
    case 'running': return theme.ok
    case 'failed': return theme.error
    case 'starting': return theme.cell
    default: return theme.dim
  }
}

/** Plugin list opened by `/plugins`: Web-enabled, TUI-only, and available shipped plugins with their TUI state. */
export function PluginPanel({ rows, selected, maxCols = 100 }: {
  rows: readonly PluginRow[]
  selected: number
  maxCols?: number
}): ReactNode {
  const active = rows[selected]
  const titleWidth = Math.max(12, Math.min(28, Math.floor(maxCols * 0.35)))
  const groups: { source: PluginRow['source']; label: string }[] = [
    { source: 'web', label: 'Enabled in Web (synced to TUI)' },
    { source: 'tui', label: 'TUI profile only' },
    { source: 'available', label: 'Available (off)' },
  ]
  const hints: string[] = ['↑/↓ select']
  if (active?.canToggleWeb === true) hints.push(`enter ${active.source === 'available' ? 'enable' : 'disable'} in Web`)
  if (active?.source === 'web') hints.push(`x ${active.status === 'excluded' ? 'allow in' : 'keep out of'} TUI`)
  if (active?.status === 'failed') hints.push('r retry')
  hints.push('esc close')
  return (
    <Box marginTop={1} flexDirection="column" flexShrink={0} borderStyle="round" borderColor={theme.beam} paddingX={1}>
      <Text bold color={theme.beam}>Plugins <Text color={theme.dim}>(managed in Web · changes apply to TUI live)</Text></Text>
      {rows.length === 0 && <Text color={theme.dim}>No plugin information: the Web or TUI profile manifest is unreadable.</Text>}
      {groups.map(({ source, label }) => {
        const members = rows.map((row, index) => ({ row, index })).filter(item => item.row.source === source)
        if (members.length === 0) return null
        return (
          <Box key={source} flexDirection="column">
            <Text> </Text>
            <Text color={theme.dim}>{label}</Text>
            {members.map(({ row, index }) => {
              const isSelected = index === selected
              return (
                <Text key={row.name} color={isSelected ? theme.beam : theme.text} wrap="truncate-end">
                  {isSelected ? '❯ ' : '  '}
                  {padCells(clipPlainCells(row.title, titleWidth), titleWidth)}
                  <Text color={pluginStatusColor(row.status)}> {PLUGIN_STATUS_LABEL[row.status]}</Text>
                </Text>
              )
            })}
          </Box>
        )
      })}
      {active !== undefined && (
        <>
          <Text> </Text>
          <Text color={theme.dim} wrap="truncate-end">{clipPlainCells(`${active.name}${active.detail === undefined ? '' : ` — ${active.detail}`}`, Math.max(24, maxCols - 6))}</Text>
        </>
      )}
      <Text> </Text>
      <Text color={theme.dim}>{hints.join(' · ')}</Text>
    </Box>
  )
}

/** Interactive Agent preset selector opened by `/preset`. */
export function PresetPicker({ choices, selected, currentPreset, locked, maxCols = 100 }: {
  choices: readonly PresetChoice[]
  selected: number
  currentPreset: string | null
  locked: boolean
  maxCols?: number
}): ReactNode {
  const active = choices[selected]
  const descWidth = Math.max(24, maxCols - 6)
  return (
    <Box marginTop={1} flexDirection="column" flexShrink={0} borderStyle="round" borderColor={theme.beam} paddingX={1}>
      <Text bold color={theme.beam}>
        Select Agent preset mode
        {locked && <Text color={theme.dim}> (current session locked · enter starts a new conversation)</Text>}
      </Text>
      <Text> </Text>
      {choices.map((item, index) => {
        const isSelected = index === selected
        const isCurrent = item.id === currentPreset
        const broken = item.broken !== undefined
        return (
          <Text key={item.id} color={broken ? theme.error : (isSelected ? theme.beam : theme.text)}>
            {isSelected ? '❯ ' : '  '}
            {item.label}
            <Text color={theme.dim}> ({item.id})</Text>
            {item.isDefault && <Text color={theme.cell}> [default]</Text>}
            {isCurrent && <Text color={theme.ok}> ✓</Text>}
            {broken && <Text color={theme.error}> [unavailable]</Text>}
          </Text>
        )
      })}
      {active !== undefined && (active.broken !== undefined || active.description !== '') && (
        <>
          <Text> </Text>
          <Text color={active.broken !== undefined ? theme.error : theme.dim} wrap="truncate-end">
            {clipPlainCells(active.broken ?? active.description, descWidth)}
          </Text>
        </>
      )}
      <Text> </Text>
      <Text color={theme.dim}>
        ↑/↓ select preset · enter {locked ? 'switch (new conversation)' : 'apply'} · esc cancel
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
      {approval.callDetail !== undefined && (
        <Box marginTop={0} paddingX={1} borderStyle="single" borderColor={theme.border}>
          <Text color={theme.code} wrap="truncate-end">{approval.callDetail}</Text>
        </Box>
      )}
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

/** Truncate `text` to at most `maxCells` terminal display columns (grapheme & CJK-safe). */
function clipCells(text: string, maxCells: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return clipPlainCells(flat, maxCells)
}

/** Word/cell-safe wrap of a paragraph into visual lines bounded by `maxCells` (grapheme & CJK-safe). */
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
    for (const { segment } of graphemeSpans(rawLine)) {
      const w = graphemeWidth(segment, width)
      if (width + w > limit && current !== '') {
        // Prefer breaking at the last space inside the current line when wrapping Latin words.
        const lastSpace = current.lastIndexOf(' ')
        if (lastSpace > Math.floor(current.length * 0.4) && segment !== ' ') {
          out.push(current.slice(0, lastSpace))
          const carry = current.slice(lastSpace + 1) + segment
          current = carry
          width = displayWidth(carry)
        } else {
          out.push(current)
          current = segment === ' ' ? '' : segment
          width = segment === ' ' ? 0 : w
        }
      } else {
        current += segment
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
export function buildPreviewLines(preview: SessionPreview, width: number): PreviewLine[] {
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
  const outerHeight = Math.max(8, maxRows)
  const outerWidth = Math.max(20, maxCols)
  const innerWidth = Math.max(16, outerWidth - 4)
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
          <Text color={theme.border} wrap="truncate-end">{'─'.repeat(paneWidth)}</Text>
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
        <Text color={theme.border} wrap="truncate-end">{'─'.repeat(paneWidth)}</Text>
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
      width={outerWidth}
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
              <Text color={theme.strong}>{clipCellsStart(browser.query, Math.max(8, innerWidth - 4))}</Text>
              <Text inverse> </Text>
            </Text>
          )}
      </Box>
      <Text color={theme.border} wrap="truncate-end">{'─'.repeat(innerWidth)}</Text>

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
              const rawDirTag = browser.scope === 'all' && choice.cwd !== currentCwd
                ? ` · ${shortDir(choice.cwd)}`
                : ''
              const maxDirCols = Math.max(0, Math.floor(leftWidth * 0.35))
              const dirTag = rawDirTag === '' || maxDirCols < 6 ? '' : clipCells(rawDirTag, maxDirCols)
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
  const outerHeight = Math.max(8, maxRows)
  const outerWidth = Math.max(20, maxCols)
  const innerWidth = Math.max(16, outerWidth - 4)
  const split = innerWidth >= 80
  const bodyRows = Math.max(4, outerHeight - 5)
  const leftWidth = split ? Math.max(26, Math.floor(innerWidth * 0.36)) : innerWidth
  const rightWidth = split ? Math.max(24, innerWidth - leftWidth - 3) : innerWidth
  // Narrow mode uses up to 4 list rows + 1 gap row + 3 preview header rows = 8 rows of overhead.
  const previewRows = split ? Math.max(3, bodyRows - 3) : Math.max(3, bodyRows - 8)
  return { cols: Math.max(10, rightWidth - 2), rows: previewRows }
}

/** Interactive image gallery with TrueColor half-block terminal preview and system viewer launch. */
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
  const outerHeight = Math.max(8, maxRows)
  const outerWidth = Math.max(20, maxCols)
  const innerWidth = Math.max(16, outerWidth - 4)
  const split = innerWidth >= 80
  const bodyRows = Math.max(4, outerHeight - 5)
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
      width={outerWidth}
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
        <Text color={theme.dim} wrap="truncate-end">TrueColor preview · system viewer</Text>
      </Box>
      <Text color={theme.border} wrap="truncate-end">{'─'.repeat(innerWidth)}</Text>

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
              <Text color={theme.border} wrap="truncate-end">{'─'.repeat(rightWidth)}</Text>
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
        {clipCells('↑/↓ select · enter / o open full image in viewer · esc close', innerWidth)}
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
            <Markdown text={detailView.text} maxCols={Math.max(16, maxCols - 8)} />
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
            <Box key={`${index}-${label}`} flexDirection="column" flexShrink={0}>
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

/** Focus target inside the `/agents` split panel (`list` picks subagents, `content` scrolls transcript). */
export type SubagentPanelFocus = 'list' | 'content'

/** Shared geometry for `SubagentPanel` so `App` scroll clamping matches rendered pane dimensions exactly. */
export function subagentPanelLayout(maxRows: number, maxCols: number): {
  readonly outerHeight: number
  readonly outerWidth: number
  readonly innerWidth: number
  readonly split: boolean
  readonly bodyRows: number
  readonly leftWidth: number
  readonly rightWidth: number
  readonly listRows: number
  readonly listItemRows: number
  readonly previewRows: number
  readonly previewBodyRows: number
} {
  const outerHeight = Math.max(10, maxRows)
  const outerWidth = Math.max(24, maxCols)
  const innerWidth = Math.max(20, outerWidth - 4)
  const split = innerWidth >= 88 && outerHeight >= 12
  // Reserve border (2), title (1), divider (1), footer (1) = 5 rows.
  const bodyRows = Math.max(4, outerHeight - 5)
  const leftWidth = split ? Math.max(34, Math.floor(innerWidth * 0.46)) : innerWidth
  const rightWidth = split ? Math.max(30, innerWidth - leftWidth - 3) : innerWidth
  const listRows = split ? bodyRows : (outerHeight >= 15 ? Math.max(4, Math.floor(bodyRows * 0.45)) : bodyRows)
  const previewRows = split ? bodyRows : (outerHeight >= 15 ? Math.max(3, bodyRows - listRows - 1) : 0)
  // Reserve 1 header row in the list pane when both panes are visible so focus state is explicit.
  const listItemRows = previewRows > 0 ? Math.max(2, listRows - 1) : listRows
  const previewBodyRows = previewRows > 0 ? Math.max(1, previewRows - 3) : 0
  return {
    outerHeight,
    outerWidth,
    innerWidth,
    split,
    bodyRows,
    leftWidth,
    rightWidth,
    listRows,
    listItemRows,
    previewRows,
    previewBodyRows,
  }
}

/** Interactive `/agents` subagent inspector & interrupt panel. */
export function SubagentPanel({
  subagents,
  subagentLimit,
  panel,
  selected,
  focus = 'list',
  previewScroll,
  mainModel = '',
  maxRows = 20,
  maxCols = 100,
}: {
  subagents: readonly SubagentSummary[]
  subagentLimit: number | null
  panel: SubagentPanelState
  selected: number
  focus?: SubagentPanelFocus
  previewScroll: number
  mainModel?: string
  maxRows?: number
  maxCols?: number
}): ReactNode {
  const ordered = useMemo(() => sortSubagentsForDisplay(subagents), [subagents])
  const runningCount = ordered.filter(item => item.status === 'running').length
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (runningCount === 0) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [runningCount])

  const layout = subagentPanelLayout(maxRows, maxCols)
  const {
    outerHeight,
    outerWidth,
    innerWidth,
    split,
    bodyRows,
    leftWidth,
    rightWidth,
    listRows,
    listItemRows,
    previewRows,
    previewBodyRows,
  } = layout
  const safeSelected = ordered.length === 0 ? 0 : Math.min(selected, ordered.length - 1)
  const active = ordered[safeSelected]
  const canFocusContent = previewRows > 0 && active !== undefined
  const effectiveFocus: SubagentPanelFocus = canFocusContent ? focus : 'list'

  // Each subagent list entry uses 2 rows (name+status+elapsed, then model+label/tool).
  const maxVisibleItems = Math.max(1, Math.floor(listItemRows / 2))
  const windowStart = Math.max(0, Math.min(safeSelected - Math.floor(maxVisibleItems / 2), Math.max(0, ordered.length - maxVisibleItems)))
  const visibleItems = ordered.slice(windowStart, windowStart + maxVisibleItems)

  const preview = panel.preview
  const previewLines = useMemo(
    () => (preview !== null && !preview.loading && preview.error === undefined && previewRows > 0
      ? buildPreviewLines(preview, rightWidth)
      : []),
    [preview, rightWidth, previewRows],
  )
  const maxScroll = Math.max(0, previewLines.length - previewBodyRows)
  const clampedScroll = Math.min(previewScroll, maxScroll)
  const endIdx = Math.max(0, previewLines.length - clampedScroll)
  const startIdx = Math.max(0, endIdx - previewBodyRows)
  const shownPreviewLines = previewLines.slice(startIdx, endIdx)

  const renderDetail = (paneWidth: number, paneHeight: number): ReactNode => {
    if (active === undefined) {
      return (
        <Box flexDirection="column" width={paneWidth} height={paneHeight} overflowX="hidden" overflowY="hidden">
          <Text color={theme.dim}>No subagent selected.</Text>
        </Box>
      )
    }
    const fullRoute = active.provider !== undefined && active.provider !== '' && active.model !== undefined && active.model !== ''
      ? `${active.provider}/${active.model}`
      : subagentModelLabel(active)
    const modelOnly = subagentModelLabel(active)
    const elapsed = subagentElapsedText(active, now)
    const statusText = active.status === 'running'
      ? (active.activeTool !== undefined ? `running · ${active.activeTool}` : 'running')
      : (active.stopReason !== undefined && active.stopReason !== active.status ? `${active.status} (${active.stopReason})` : active.status)
    const modelBudget = Math.max(12, paneWidth - displayWidth(statusText) - displayWidth(elapsed) - 8)
    const displayedModel = displayWidth(fullRoute) <= modelBudget
      ? fullRoute
      : (displayWidth(modelOnly) <= modelBudget ? modelOnly : clipPlainCells(modelOnly, modelBudget))
    const titleText = active.label !== '' ? `${active.name} · ${active.label}` : active.name
    const contentFocused = effectiveFocus === 'content'
    const lineBadge = previewLines.length > 0 ? `lines ${startIdx + 1}-${endIdx}/${previewLines.length}` : ''
    const focusPrefix = contentFocused ? '▸ ' : '  '
    const titleBudget = Math.max(10, paneWidth - displayWidth(focusPrefix) - (lineBadge !== '' ? displayWidth(lineBadge) + 2 : 0))
    return (
      <Box flexDirection="column" width={paneWidth} height={paneHeight} overflowX="hidden" overflowY="hidden">
        <Box justifyContent="space-between" width={paneWidth} flexShrink={0}>
          <Text color={contentFocused ? theme.cell : theme.strong} bold wrap="truncate-end">
            {focusPrefix}{clipPlainCells(titleText, titleBudget)}
          </Text>
          {lineBadge !== '' && (
            <Text color={contentFocused ? theme.cell : theme.dim}>{lineBadge}</Text>
          )}
        </Box>
        <Text wrap="truncate-end">
          <Text color={active.status === 'running' ? theme.cell : active.status === 'completed' ? theme.ok : theme.error}>{statusText}</Text>
          <Text color={theme.dim}> · </Text>
          <Text color={theme.cell}>[{displayedModel}]</Text>
          <Text color={theme.dim}> · {elapsed}</Text>
        </Text>
        <Text color={theme.border} wrap="truncate-end">{'─'.repeat(paneWidth)}</Text>
        {panel.loading || preview === null || preview.loading
          ? <Text color={theme.dim}>Loading subagent transcript…</Text>
          : preview.error !== undefined
            ? <Text color={theme.error} wrap="truncate-end">{clipPlainCells(preview.error, paneWidth)}</Text>
            : shownPreviewLines.length === 0
              ? (
                active.outputPreview !== undefined && active.outputPreview !== ''
                  ? <Text color={theme.text} wrap="truncate-end">{clipPlainCells(active.outputPreview, paneWidth)}</Text>
                  : <Text color={theme.dim}>No messages recorded yet.</Text>
              )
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
      borderColor={theme.cell}
      paddingX={1}
      width={outerWidth}
      height={outerHeight}
      overflowX="hidden"
      overflowY="hidden"
    >
      <Box justifyContent="space-between" width={innerWidth}>
        <Text wrap="truncate-end">
          <Text bold color={theme.cell}>❖ Subagents</Text>
          <Text color={theme.dim}>
            {' '}({subagentLimit !== null ? `${runningCount}/${subagentLimit}` : runningCount} running · {ordered.length} total)
          </Text>
        </Text>
        <Text color={theme.dim} wrap="truncate-end">
          {active !== undefined ? active.id.slice(0, 12) : ''}
        </Text>
      </Box>
      <Text color={theme.border} wrap="truncate-end">{'─'.repeat(innerWidth)}</Text>

      <Box flexDirection={split ? 'row' : 'column'} height={bodyRows} width={innerWidth} overflowX="hidden" overflowY="hidden">
        <Box flexDirection="column" width={leftWidth} height={listRows} overflowX="hidden" overflowY="hidden">
          {previewRows > 0 && (
            <Text color={effectiveFocus === 'list' ? theme.cell : theme.dim} bold={effectiveFocus === 'list'} wrap="truncate-end">
              {clipPlainCells(effectiveFocus === 'list' ? '▸ Agents (↑/↓)' : '  Agents (←)', leftWidth)}
            </Text>
          )}
          {visibleItems.map((item, idx) => {
            const actualIndex = windowStart + idx
            const isSelected = actualIndex === safeSelected
            const modelText = subagentModelLabel(item)
            const isCustomModel = mainModel !== '' && item.model !== undefined && item.model !== '' && item.model !== mainModel
            const elapsed = subagentElapsedText(item, now)
            const statusSuffix = item.status === 'running' && item.activeTool !== undefined
              ? `${elapsed} · ${item.activeTool}`
              : `${elapsed} · ${item.status}`
            const row1Budget = Math.max(10, leftWidth - 6 - displayWidth(statusSuffix))
            const row2Label = item.label !== '' ? ` · ${item.label}` : ''
            return (
              <Box key={item.id} flexDirection="column" width={leftWidth}>
                <Text wrap="truncate-end">
                  <Text color={isSelected ? theme.cell : theme.text}>{isSelected ? '❯ ' : '  '}</Text>
                  {item.status === 'running'
                    ? <Spinner color={theme.cell} />
                    : <Text color={item.status === 'completed' ? theme.ok : theme.error}>{item.status === 'completed' ? '✓' : '✗'}</Text>}
                  <Text> </Text>
                  <Text color={isSelected ? theme.strong : theme.text} bold={isSelected}>
                    {clipPlainCells(item.name, row1Budget)}
                  </Text>
                  <Text color={theme.dim}> · {statusSuffix}</Text>
                </Text>
                <Text wrap="truncate-end">
                  <Text color={isCustomModel ? theme.cell : theme.dim}>    [{clipPlainCells(modelText, Math.max(12, leftWidth - 8))}]</Text>
                  {row2Label !== '' && (
                    <Text color={theme.dim}>
                      {clipPlainCells(row2Label, Math.max(0, leftWidth - 6 - displayWidth(modelText) - 2))}
                    </Text>
                  )}
                </Text>
              </Box>
            )
          })}
        </Box>
        {split && (
          <Box flexDirection="column" width={3} height={bodyRows} alignItems="center" overflowY="hidden">
            {Array.from({ length: bodyRows }, (_, idx) => (
              <Text key={idx} color={theme.border}>│</Text>
            ))}
          </Box>
        )}
        {!split && previewRows > 0 && (
          <Text color={theme.border} wrap="truncate-end">{'─'.repeat(innerWidth)}</Text>
        )}
        {previewRows > 0 && renderDetail(rightWidth, previewRows)}
      </Box>

      <Text color={theme.dim} wrap="truncate-end">
        {effectiveFocus === 'content'
          ? '↑/↓ scroll · ← list · g/G top/end · '
          : (canFocusContent ? '↑/↓ select · →/enter scroll · PgUp/PgDn page · ' : '↑/↓ select · ')}
        <Text color={active?.status === 'running' ? theme.warn : theme.dim}>x interrupt</Text>
        {' '}· r refresh · esc close
      </Text>
    </Box>
  )
}
