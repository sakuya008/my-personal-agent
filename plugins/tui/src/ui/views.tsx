/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Presentational components: the brand header, transcript entries, the working indicator, the
 * footer, and the approval and resume pickers.
 * @module my-personal-agent-tui/ui/views
 */
import { Box, Text } from 'ink'
import { useEffect, useState, type ReactNode } from 'react'
import type { Item, PendingApproval, ResumeChoice } from '../engine.ts'
import { markRows } from '../mark.ts'
import { modeColor, theme } from '../theme.ts'
import { Inline, Markdown } from './markdown.tsx'

const MARK = markRows()

/**
 * Shorten a path under the home directory to `~`.
 * @param path - absolute path.
 * @returns the display path.
 */
function tildePath(path: string): string {
  const home = process.env.HOME
  return home !== undefined && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path
}

/** The brand mark beside the product name, model, and working directory. */
export function Header({ model, effort, cwd, version }: { model: string; effort?: string | undefined; cwd: string; version: string }): ReactNode {
  return (
    <Box flexDirection="row" marginTop={1} marginBottom={1}>
      <Box flexDirection="column" marginRight={3}>
        {MARK.map((row, index) => (
          <Text key={index}>
            {row.map((run, part) => (
              <Text key={part} color={run.part === 'ray' ? theme.beam : run.part === 'cell' ? theme.cell : theme.text}>{run.text}</Text>
            ))}
          </Text>
        ))}
      </Box>
      <Box flexDirection="column" justifyContent="center">
        <Text>
          <Text bold color={theme.text}>my personal agent</Text>
          <Text color={theme.dim}>  v{version}</Text>
        </Text>
        <Text color={theme.dim}>{model}{effort === undefined ? '' : ` · ${effort}`}</Text>
        <Text color={theme.dim}>{tildePath(cwd)}</Text>
        <Text> </Text>
        <Text color={theme.border}>/help for commands · shift+tab switches mode</Text>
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

const SPINNER = ['◜', '◠', '◝', '◞', '◡', '◟']

/**
 * A rotating arc that advances while mounted.
 * @param props.color - arc colour.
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

/** One transcript entry. */
export function ItemView({ item }: { item: Item }): ReactNode {
  switch (item.kind) {
    case 'header':
      return null
    case 'user':
      return (
        <Box marginTop={1}>
          <Text color={theme.user} bold>› </Text>
          <Box flexGrow={1}><Text color={theme.text}>{item.text}</Text></Box>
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
      const first = item.text.trim().split('\n')[0] ?? ''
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
          {item.output !== '' && (
            <Box marginLeft={2}>
              <Text color={theme.dim}>⎿  </Text>
              <Box flexGrow={1}><Text color={item.status === 'error' ? theme.error : theme.dim}>{item.output}</Text></Box>
            </Box>
          )}
          {item.status === 'interrupted' && <Box marginLeft={2}><Text color={theme.warn}>⎿  interrupted</Text></Box>}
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

const VERBS = ['Irradiating', 'Capturing neutrons', 'Splitting nuclei', 'Tracing the beam', 'Thinking', 'Scattering', 'Focusing']

/**
 * Format a token count compactly.
 * @param count - tokens.
 * @returns e.g. `812` or `1.4k`.
 */
function tokens(count: number): string {
  return count < 1000 ? String(count) : `${(count / 1000).toFixed(1)}k`
}

/** The working line shown while a turn runs. */
export function Status({ startedAt, outputTokens }: { startedAt: number | null; outputTokens: number }): ReactNode {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [])
  const elapsed = startedAt === null ? 0 : Math.max(0, Math.floor((now - startedAt) / 1000))
  const verb = VERBS[Math.floor(elapsed / 6) % VERBS.length]
  return (
    <Box marginTop={1}>
      <Spinner color={theme.beam} />
      <Text color={theme.beam}> {verb}…</Text>
      <Text color={theme.dim}>  ({elapsed}s{outputTokens > 0 ? ` · ↓ ${tokens(outputTokens)} tokens` : ''} · esc to interrupt)</Text>
    </Box>
  )
}

/** Reasoning or text that is still streaming for the current attempt. */
export function StreamView({ text, reasoning }: { text: string; reasoning: string }): ReactNode {
  if (text.trim() !== '') {
    return (
      <Box marginTop={1}>
        <Text color={theme.cell}>● </Text>
        <Box flexGrow={1} flexDirection="column"><Markdown text={text} /></Box>
      </Box>
    )
  }
  if (reasoning.trim() === '') return null
  const lines = reasoning.trim().split('\n')
  const tail = lines.slice(-3).join('\n')
  return (
    <Box marginTop={1} flexDirection="column">
      <Text color={theme.dim} italic>✻ thinking</Text>
      <Box marginLeft={2}><Text color={theme.dim} italic>{tail}</Text></Box>
    </Box>
  )
}

/** Mode badge on the left, key hints on the right. */
export function Footer({ mode, hint, model }: { mode: string | null; hint: string | null; model: string }): ReactNode {
  return (
    <Box justifyContent="space-between" paddingX={1}>
      <Text>
        {mode !== null && (
          <>
            <Text color={modeColor(mode)}>⏵⏵ {mode}</Text>
            <Text color={theme.dim}> (shift+tab to cycle)</Text>
          </>
        )}
      </Text>
      <Text color={hint === null ? theme.dim : theme.warn}>{hint ?? model}</Text>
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
