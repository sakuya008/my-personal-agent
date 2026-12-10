/**
 * TUI engine: owns the driven Agent and projects its committed Session events and live Assistant
 * frames into an immutable view state that the Ink components subscribe to. It also answers
 * approval requests for its own Agent, switches permission presets, runs slash commands, and
 * resumes stored Sessions.
 * @module @deepseek-ai/dsh-tui/engine
 */

import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { installModelSelection, type Agent, type AgentOptions, type AgentSetup } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { CommandSubmitAttachment } from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-goal'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { createUserMessage, type ContentBlock, type ReasoningEffortId, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { McpManagedServerStatus, McpManagedServerView } from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-plan-mode'
import { buildForkSeed, type Session, type SessionEvent, type SessionId, type SessionLogOffset, type SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-token-meter'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { UserQuestionError, type AskUserQuestionAnswerItem, type AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import type { WorkspaceChangedFile, WorkspaceDiffHunk } from '@deepseek-ai/dsh-workspace-changes'
import {
  formatBytes,
  readClipboard,
  resolvePathToken,
  splitPathTokens,
  stageLocalFile,
  type PendingAttachment,
} from './attachments.ts'
import { isSubagentsDisabled, readWebDefaultPresetId } from './web-config.ts'
import { resolvePreferredLocale, resolvePresetDisplayMeta } from './web-presets.ts'
import { formatWebSubagentSyncToast, startWebSubagentConfigWatcher, type WebSubagentConfigWatcher } from './web-sync.ts'
import {
  describePlugins, formatPluginSyncToast, retryTuiBundle, setTuiExcluded, setWebBundleEnabled, startWebPluginSync,
  type PluginRow, type SyncEntry, type WebPluginSync,
} from './plugin-sync.ts'
import { DESKTOP_ONLY_BUNDLES, HIDDEN_BUNDLES, OPTIONAL_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { extractLastCodeBlock, writeClipboard } from './workspace.ts'
import {
  cleanupTempImages,
  extractLocalImagePaths,
  openImageExternally,
  renderHalfBlockImage,
  type ConversationImage,
  type ImageSource,
  type RenderedHalfBlock,
} from './images.ts'
import { sanitizeTerminalText } from './ui/text.ts'

/** One compact attachment badge shown on a committed user message. */
export interface UserAttachmentBadge {
  readonly kind: 'image' | 'file'
  readonly label: string
}

/** Live context-window usage reported by `token-meter`. */
export interface ContextUsage {
  readonly used: number
  readonly limit: number
}

/** One pending user message waiting in the Agent's live inbox. */
export interface InboxEntry {
  readonly id: string
  readonly target: 'steer' | 'queue'
  readonly preview: string
}

/** Delivery boundary for a prompt submitted while the Agent is busy. */
export type SendDelivery = 'followup' | 'steer'

/** One selectable model route offered by `/model`. */
export interface ModelChoice {
  readonly provider: string
  readonly providerLabel: string
  readonly model: string
  readonly label: string
  readonly efforts: readonly ReasoningEffortId[]
}

/** One selectable Agent preset mode offered by `/preset`. */
export interface PresetChoice {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly isDefault: boolean
  readonly broken?: string
}

/** Active long-running goal summary displayed in the work panel and footer. */
export interface GoalBanner {
  readonly objective: string
  readonly phase: string
  readonly rounds: number
  readonly maxRounds: number
}

/** One active background job summary. */
export interface JobSummary {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly status: string
}

/** Execution status of one subagent managed by the active session. */
export type SubagentStatus = 'running' | 'completed' | 'failed' | 'interrupted'

/** Live or completed subagent summary displayed in WorkPanel, Footer, and `/agents`. */
export interface SubagentSummary {
  readonly id: string
  readonly runId?: string | undefined
  readonly name: string
  readonly label: string
  readonly status: SubagentStatus
  readonly stopReason?: string | undefined
  readonly provider?: string | undefined
  readonly model?: string | undefined
  readonly startedAt: number
  readonly endedAt?: number | undefined
  readonly activeTool?: string | undefined
  readonly outputPreview?: string | undefined
}

/** State for the interactive `/agents` subagent inspector & interrupt panel. */
export interface SubagentPanelState {
  readonly loading: boolean
  readonly previewId: string | null
  readonly preview: SessionPreview | null
}

/** One committed transcript entry. */
export type Item =
  | { readonly kind: 'header'; readonly id: string }
  | {
    readonly kind: 'user'
    readonly id: string
    readonly text: string
    readonly attachments?: readonly UserAttachmentBadge[] | undefined
  }
  | { readonly kind: 'assistant'; readonly id: string; readonly text: string }
  | { readonly kind: 'thinking'; readonly id: string; readonly text: string; readonly turn?: number | undefined }
  | {
    readonly kind: 'tool'
    readonly id: string
    readonly name: string
    readonly summary: string
    readonly status: 'running' | 'ok' | 'error' | 'interrupted'
    readonly output: string
    readonly fullOutput: string
    readonly turn?: number | undefined
  }
  | {
    readonly kind: 'changes'
    readonly id: string
    readonly seq: number
    readonly files: readonly WorkspaceChangedFile[]
    readonly total: number
    readonly added: number
    readonly deleted: number
  }
  | {
    readonly kind: 'diff'
    readonly id: string
    readonly display: string
    readonly added: number
    readonly deleted: number
    readonly hunks: readonly WorkspaceDiffHunk[]
    readonly coarse?: boolean | undefined
    readonly note?: string | undefined
  }
  | { readonly kind: 'notice'; readonly id: string; readonly tone: 'info' | 'error' | 'warn' | 'ok'; readonly text: string }
  | {
    readonly kind: 'image'
    readonly id: string
    readonly imageIndex: number
    readonly name: string
    readonly meta: string
    readonly lines: readonly string[]
  }

/** A pending approval question shown in place of the input box. */
export interface PendingApproval {
  readonly toolName: string
  readonly reason: string | undefined
  readonly callId?: string | undefined
  readonly callDetail?: string | undefined
}

/** Questions from the agent (plan review, ask_user_question) shown in place of the input box. */
export interface PendingQuestion {
  readonly items: readonly AskUserQuestionItem[]
}

/** Scope filter for the interactive historical session browser. */
export type SessionBrowserScope = 'all' | 'cwd'

/** A stored or live Session offered by the session browser / resume picker. */
export interface ResumeChoice {
  readonly id: string
  readonly title: string
  readonly cwd: string | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly live: boolean
  readonly isCurrent: boolean
  readonly snippet?: string | undefined
}

/** One compact message entry displayed inside the read-only session preview pane. */
export interface SessionPreviewEntry {
  readonly role: 'user' | 'assistant' | 'tool'
  readonly text: string
}

/** Read-only snapshot preview for the highlighted historical session. */
export interface SessionPreview {
  readonly id: string
  readonly loading: boolean
  readonly error?: string | undefined
  readonly cwd: string | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly turns: number
  readonly messages: readonly SessionPreviewEntry[]
}

/** State for the interactive session browser opened via `←` or `/sessions`. */
export interface SessionBrowserState {
  readonly scope: SessionBrowserScope
  readonly query: string
  readonly loading: boolean
  readonly choices: readonly ResumeChoice[]
  readonly preview: SessionPreview | null
}

/** Command offered by the slash completion menu. */
export interface CommandChoice {
  readonly name: string
  readonly description: string
}

/** State for the interactive image gallery opened via `/view` or `/img`. */
export interface ImageViewerState {
  readonly images: readonly ConversationImage[]
  readonly loading: boolean
  readonly rendered: RenderedHalfBlock | null
  readonly renderedId: string | null
  readonly error?: string | undefined
}

/** Everything the components render. Replaced, never mutated. */
export interface TuiState {
  /** Committed entries, rendered once in order. */
  readonly done: readonly Item[]
  /** Tool calls of the current step that have not returned yet. */
  readonly live: readonly Item[]
  /** Text and reasoning streaming in for the current Assistant attempt. */
  readonly stream: { readonly text: string; readonly reasoning: string } | null
  readonly busy: boolean
  readonly turnStartedAt: number | null
  readonly outputTokens: number
  /** Monotonic counter bumped whenever the transcript is cleanly replaced (session switch / new). */
  readonly viewEpoch: number
  /** Monotonic turn counter so collapsed tool/thinking groups never merge across turn boundaries. */
  readonly currentTurn: number
  readonly approval: PendingApproval | null
  readonly sessionBrowser: SessionBrowserState | null
  readonly imageViewer: ImageViewerState | null
  readonly images: readonly ConversationImage[]
  readonly modelChoices: readonly ModelChoice[] | null
  readonly presetChoices: readonly PresetChoice[] | null
  /** Rows of the `/plugins` panel while it is open. */
  readonly pluginPanel: { readonly rows: readonly PluginRow[] } | null
  readonly question: PendingQuestion | null
  readonly pendingAttachments: readonly PendingAttachment[]
  readonly inbox: readonly InboxEntry[]
  readonly contextUsage: ContextUsage | null
  readonly planActive: boolean
  readonly goal: GoalBanner | null
  readonly todos: readonly TodoItem[]
  readonly jobs: readonly JobSummary[]
  readonly subagents: readonly SubagentSummary[]
  readonly subagentLimit: number | null
  readonly subagentPanel: SubagentPanelState | null
  readonly mcpIssueCount: number
  readonly verbose: boolean
  readonly subagentsEnabled: boolean
  readonly agentPreset: string | null
  readonly agentPresetLabel: string | null
  readonly agentPresetLocked: boolean
  readonly mode: string | null
  readonly provider: string
  readonly model: string
  readonly effort: string | undefined
  readonly sessionId: string
  readonly sessionTitle: string
  readonly cwd: string
}

/** Options for the first Agent of this process. */
export interface StartOptions {
  /** Exact Session id to resume. */
  readonly resume?: string | undefined
  /** Resume the most recent Session recorded in the working directory. */
  readonly continueLatest?: boolean | undefined
  /** Explicit Agent preset ID requested via `--preset`. */
  readonly preset?: string | undefined
}

const BUILTIN_COMMANDS: readonly CommandChoice[] = [
  { name: 'new', description: 'Open a new conversation session (clears screen)' },
  { name: 'sessions', description: 'Browse, preview, and switch historical sessions (← on empty prompt)' },
  { name: 'prev', description: 'Switch back to the previous conversation' },
  { name: 'rename', description: 'Rename the current conversation (/rename <title>)' },
  { name: 'fork', description: 'Fork the current conversation into a new session' },
  { name: 'preset', description: 'Switch Agent preset mode matching Web (/preset [id|name])' },
  { name: 'model', description: 'Switch model and reasoning effort (/model)' },
  { name: 'mode', description: 'Show or set permission mode or Agent preset (/mode [name])' },
  { name: 'mcp', description: 'Inspect, probe, or restart MCP servers (/mcp [probe|restart <name>])' },
  { name: 'diff', description: 'Show colored unified diff of recent file changes (/diff [index|file])' },
  { name: 'usage', description: 'Show cumulative token and cache usage for this session' },
  { name: 'context', description: 'Show context window breakdown (system / tools / messages)' },
  { name: 'file', description: 'Attach file(s) or paste clipboard image (/file <path>)' },
  { name: 'view', description: 'Preview images in terminal or open in system viewer (/view [#|path])' },
  { name: 'copy', description: 'Copy latest reply or code block (/copy [code])' },
  { name: 'help', description: 'Show commands and keys' },
  { name: 'export', description: 'Export conversation to Markdown (/export [path])' },
  { name: 'skills', description: 'List installed skills available to the agent' },
  { name: 'agents', description: 'Inspect subagents, models, output, or interrupt (/agents [stop <name|id>])' },
  { name: 'plugins', description: 'Plugins synced from Web: status, switch on/off, keep out of TUI, retry (/plugins)' },
  { name: 'jobs', description: 'List, tail, or kill background jobs (/jobs [tail|kill <id>])' },
  { name: 'steer', description: 'Steer the running agent immediately (/steer <msg>)' },
  { name: 'queue', description: 'Queue a follow-up or clear queued items (/queue clear)' },
  { name: 'resume', description: 'Browse or resume a session (/resume [id])' },
  { name: 'exit', description: 'Quit' },
]

const BUILTIN_COMMAND_NAMES = new Set(BUILTIN_COMMANDS.map(command => command.name))
/** Standard dsh-base registry commands recognized even before the first Agent or command cache exists. */
const KNOWN_REGISTRY_COMMANDS = new Set(['plan', 'goal', 'compact', 'permission'])

/** Longest tool output tail kept in compact transcript mode. */
const OUTPUT_LINES = 3
/** Cap on full tool output retained for expanded (Ctrl+O) inspection. */
const FULL_OUTPUT_LINES = 120
const FULL_OUTPUT_CHARS = 12_000

function canonicalPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function safeCodeFence(body: string): string {
  let longest = 2
  for (const match of body.matchAll(/`+/g)) {
    if (match[0].length > longest) longest = match[0].length
  }
  return '`'.repeat(longest + 1)
}

/**
 * Pick the most telling argument of a tool call for its one-line summary.
 * @param name - tool name.
 * @param raw - JSON argument text from the model.
 * @returns a short human summary.
 */
function summarizeCall(name: string, raw: string): string {
  let args: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) args = parsed as Record<string, unknown>
  } catch {
    // The model streamed malformed JSON; show the raw text instead.
    return raw.slice(0, 80)
  }
  if (name === 'subagent' || name === 'subagent_fork') {
    const agentName = typeof args.name === 'string' && args.name.trim() !== '' ? args.name.trim() : ''
    const desc = typeof args.description === 'string' && args.description.trim() !== ''
      ? args.description.trim().split('\n')[0]!
      : (typeof args.prompt === 'string' && args.prompt.trim() !== '' ? args.prompt.trim().split('\n')[0]! : '')
    const explicitModel = typeof args.model === 'string' && args.model.trim() !== '' ? args.model.trim() : ''
    const head = agentName !== '' && desc !== ''
      ? `${agentName} · ${desc}`
      : (agentName !== '' ? agentName : desc)
    const withModel = explicitModel !== '' ? `${head !== '' ? `${head} ` : ''}[${explicitModel}]` : head
    if (withModel !== '') return withModel.slice(0, 120)
  }
  const preferred = ['command', 'cmd', 'file_path', 'path', 'pattern', 'query', 'url', 'description', 'prompt', 'name']
  for (const key of preferred) {
    const value = args[key]
    if (typeof value === 'string' && value !== '') return value.split('\n')[0]!.slice(0, 120)
  }
  const first = Object.values(args).find(value => typeof value === 'string')
  return typeof first === 'string' ? first.split('\n')[0]!.slice(0, 120) : name
}

/**
 * Collect the text blocks of a message content array.
 * @param content - message content blocks.
 * @param type - block type to keep.
 * @returns the joined text.
 */
function textOf(content: readonly unknown[], type: 'text' | 'reasoning' = 'text'): string {
  return content
    .filter((block): block is { type: string; text: string } =>
      typeof block === 'object' && block !== null
      && (block as { type?: unknown }).type === type && typeof (block as { text?: unknown }).text === 'string')
    .map(block => block.text)
    .join('')
}

/** Collect compact display badges for image and file blocks in a user message. */
function attachmentBadgesOf(content: readonly unknown[]): UserAttachmentBadge[] {
  const badges: UserAttachmentBadge[] = []
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const type = (block as { type?: unknown }).type
    const attachment = (block as { attachment?: unknown }).attachment
    if (typeof attachment !== 'object' || attachment === null) continue
    if (type === 'image') {
      const ref = attachment as Partial<ImageAttachmentRef>
      const name = typeof ref.name === 'string' && ref.name !== '' ? ref.name : 'image'
      const dims = typeof ref.width === 'number' && typeof ref.height === 'number' ? `${ref.width}×${ref.height}` : undefined
      const size = typeof ref.bytes === 'number' ? formatBytes(ref.bytes) : undefined
      const meta = [dims, size].filter((part): part is string => part !== undefined).join(', ')
      badges.push({ kind: 'image', label: meta === '' ? name : `${name} (${meta})` })
    } else if (type === 'file') {
      const ref = attachment as Partial<FileAttachmentRef>
      const name = typeof ref.name === 'string' && ref.name !== '' ? ref.name : 'file'
      const size = typeof ref.bytes === 'number' ? formatBytes(ref.bytes) : undefined
      badges.push({ kind: 'file', label: size === undefined ? name : `${name} (${size})` })
    }
  }
  return badges
}

/**
 * Keep the last few non-empty lines of sanitized tool output so build/test errors at the end stay visible.
 * @param text - full output.
 * @returns a compact tail with an omitted-line count.
 */
function outputTail(text: string): string {
  const sanitized = sanitizeTerminalText(text)
  const lines = sanitized.replace(/\s+$/, '').split('\n').filter(line => line.trim() !== '')
  if (lines.length <= OUTPUT_LINES) return lines.join('\n')
  return `… +${lines.length - OUTPUT_LINES} earlier lines\n${lines.slice(-OUTPUT_LINES).join('\n')}`
}

/** Bound full tool output retained for Ctrl+O detail inspection so huge logs stay snappy. */
function fullOutputBounded(text: string): string {
  const trimmed = sanitizeTerminalText(text).replace(/\s+$/, '')
  if (trimmed === '') return ''
  const clipped = trimmed.length > FULL_OUTPUT_CHARS ? `${trimmed.slice(0, FULL_OUTPUT_CHARS)}\n… (truncated)` : trimmed
  const lines = clipped.split('\n')
  if (lines.length <= FULL_OUTPUT_LINES) return clipped
  return `${lines.slice(0, FULL_OUTPUT_LINES).join('\n')}\n… +${lines.length - FULL_OUTPUT_LINES} more lines`
}

/** Format the committed transcript into a clean Markdown document for `/export`. */
function formatTranscriptMarkdown(state: TuiState): string {
  const parts: string[] = [
    `# Conversation Export`,
    '',
    `- **Model**: ${state.model}${state.effort === undefined ? '' : ` (${state.effort})`}`,
    `- **Directory**: \`${state.cwd}\``,
    ...(state.sessionId === '' ? [] : [`- **Session**: \`${state.sessionId}\``]),
    `- **Exported**: ${new Date().toISOString()}`,
    '',
  ]
  for (const item of state.done) {
    switch (item.kind) {
      case 'header':
      case 'notice':
      case 'image':
        break
      case 'user': {
        parts.push('---', '', '## User', '')
        if (item.attachments !== undefined && item.attachments.length > 0) {
          parts.push(`*Attachments*: ${item.attachments.map(badge => `[${badge.kind}] ${badge.label}`).join(', ')}`, '')
        }
        if (item.text !== '') parts.push(item.text, '')
        break
      }
      case 'thinking':
        parts.push('<details>', '<summary>Thinking</summary>', '', item.text.trim(), '', '</details>', '')
        break
      case 'assistant':
        parts.push('## Assistant', '', item.text, '')
        break
      case 'tool': {
        parts.push(`> **Tool** \`${item.name}\` (${item.summary}) — *${item.status}*`)
        const body = item.fullOutput || item.output
        if (body !== '') {
          const fence = safeCodeFence(body)
          parts.push('', fence, body, fence)
        }
        parts.push('')
        break
      }
      case 'changes': {
        const list = item.files.map(file => `\`${file.display}\` (+${file.added}/-${file.deleted})`).join(', ')
        parts.push(`> **Changed ${item.total} file(s)** (+${item.added} / -${item.deleted}): ${list}`, '')
        break
      }
      case 'diff': {
        const body = item.hunks.map(hunk =>
          `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n${hunk.lines.join('\n')}`).join('\n')
        parts.push(`> **Diff** \`${item.display}\` (+${item.added}/-${item.deleted})`)
        if (body !== '') {
          const fence = safeCodeFence(body)
          parts.push('', `${fence}diff`, body, fence)
        }
        parts.push('')
        break
      }
    }
  }
  return `${parts.join('\n').trimEnd()}\n`
}

/** Fast CJK-aware live output-token estimator for streaming deltas before provider `usage` arrives. */
function estimateDeltaTokens(text: string): number {
  let score = 0
  for (let i = 0; i < text.length; i++) {
    score += text.charCodeAt(i) > 0x7f ? 0.65 : 0.26
  }
  return score
}

function defaultExportFilename(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `cap-export-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.md`
}

/** Summarize one queued or steering UserMessage into a compact single-line preview. */
function previewInboxMessage(message: UserMessage): string {
  const badges = attachmentBadgesOf(message.content)
  const text = textOf(message.content).replace(/\s+/g, ' ').trim()
  const prefix = badges.length > 0 ? `[${badges.map(badge => badge.kind === 'image' ? 'Image' : 'File').join(', ')}] ` : ''
  const combined = `${prefix}${text}`.trim() || '(attachment)'
  return combined.length > 88 ? `${combined.slice(0, 87)}…` : combined
}

interface SessionTitleLike {
  get?(session: Session): { readonly title: string } | undefined
  rename?(session: Session, title: string): { readonly title: string }
}

interface SessionProjectionsLike {
  snapshot?(session: Session, keys?: readonly string[]): { readonly values: Record<string, unknown> }
  stateOf?(session: Session, key: string): unknown
}

interface SubagentRunInfoLike {
  readonly runId: string
  readonly provider: string
  readonly parentSessionId: string
  readonly id: string
  readonly local: boolean
}

interface SubagentRunEndInfoLike extends SubagentRunInfoLike {
  readonly stopReason: string
  readonly lastAssistantMessage?: readonly unknown[] | undefined
}

interface SubagentServiceLike {
  readonly maxActiveSubagents?: number
  capacityOf?(caller: Agent): { readonly active: number; readonly limit: number }
  namesOf?(agent: Agent): { readonly name: string; readonly creatorName?: string }
  rootOf?(caller: Agent): Agent
  interrupt?(targetSessionId: SessionId, authority: { readonly kind: 'user' }): void
}

const SUBAGENT_TOOL_LABELS: Readonly<Record<string, string>> = {
  bash: 'Bash',
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  glob: 'Glob',
  grep: 'Grep',
  web_fetch: 'Fetch',
  todo_write: 'Todo',
  subagent: 'Agent',
  subagent_fork: 'AgentFork',
  apply_patch: 'Patch',
  ls: 'List',
  wait_agent: 'WaitAgent',
  send_message: 'Message',
  list_agents: 'Agents',
}

function formatSubagentToolName(name: string): string {
  return SUBAGENT_TOOL_LABELS[name] ?? name
}

function mapSubagentStopReason(stopReason: string): SubagentStatus {
  if (stopReason === 'completed') return 'completed'
  if (stopReason === 'cancelled' || stopReason === 'interrupted' || stopReason === 'aborted') return 'interrupted'
  return 'failed'
}

function extractModelFromSessionEvents(
  events: readonly { readonly type: string; readonly data?: unknown }[],
): { readonly provider?: string; readonly model?: string } {
  let provider: string | undefined
  let model: string | undefined
  for (const event of events) {
    if (event.type === 'model/selection' && typeof event.data === 'object' && event.data !== null) {
      const data = event.data as { provider?: unknown; model?: unknown }
      if (typeof data.provider === 'string' && data.provider !== '') provider = data.provider
      if (typeof data.model === 'string' && data.model !== '') model = data.model
    } else if (event.type === 'request/header' && typeof event.data === 'object' && event.data !== null) {
      const cfg = (event.data as { header?: { config?: { provider?: unknown; model?: unknown } } }).header?.config
      if (typeof cfg?.provider === 'string' && cfg.provider !== '') provider = cfg.provider
      if (typeof cfg?.model === 'string' && cfg.model !== '') model = cfg.model
    }
  }
  return { ...(provider === undefined ? {} : { provider }), ...(model === undefined ? {} : { model }) }
}

function extractDescriptorLabelFromEvents(
  events: readonly { readonly type: string; readonly data?: unknown }[],
): string | undefined {
  let label: string | undefined
  for (const event of events) {
    if (event.type === 'subagent/descriptor' && typeof event.data === 'object' && event.data !== null) {
      const raw = (event.data as { label?: unknown }).label
      if (typeof raw === 'string' && raw.trim() !== '') label = raw.trim()
    }
  }
  return label
}

function buildPreviewEntriesFromEvents(
  events: readonly { readonly type: string; readonly time?: number; readonly data?: unknown }[],
  includeAllUserSources: boolean,
): { readonly messages: SessionPreviewEntry[]; readonly turns: number; readonly updatedAt: number; readonly lastAssistantText?: string } {
  const messages: SessionPreviewEntry[] = []
  let turns = 0
  let updatedAt = 0
  let lastAssistantText: string | undefined
  for (const event of events) {
    if (typeof event.time === 'number' && event.time > updatedAt) updatedAt = event.time
    if (event.type === 'user/message' && typeof event.data === 'object' && event.data !== null) {
      const data = event.data as { source?: { kind?: unknown }; content?: readonly unknown[] }
      if (!includeAllUserSources && data.source?.kind !== 'user') continue
      turns += 1
      const content = Array.isArray(data.content) ? data.content : []
      const text = textOf(content).trim()
      const badges = attachmentBadgesOf(content)
      const prefix = badges.length > 0 ? `[${badges.map(badge => badge.label).join(', ')}] ` : ''
      const combined = `${prefix}${text}`.trim()
      if (combined !== '') {
        messages.push({ role: 'user', text: combined.length > 500 ? `${combined.slice(0, 499)}…` : combined })
      }
    } else if (event.type === 'assistant/message' && typeof event.data === 'object' && event.data !== null) {
      const msg = (event.data as { message?: { content?: readonly unknown[] } }).message
      const content = Array.isArray(msg?.content) ? msg.content : []
      const text = textOf(content).trim()
      if (text !== '') {
        lastAssistantText = text
        messages.push({ role: 'assistant', text: text.length > 700 ? `${text.slice(0, 699)}…` : text })
      }
    } else if (event.type === 'tool/call' && typeof event.data === 'object' && event.data !== null) {
      const data = event.data as { name?: unknown; arguments?: unknown }
      if (typeof data.name === 'string') {
        const summary = summarizeCall(data.name, typeof data.arguments === 'string' ? data.arguments : '')
        messages.push({ role: 'tool', text: `${data.name}(${summary})` })
      }
    }
  }
  return {
    messages: messages.slice(-40),
    turns,
    updatedAt,
    ...(lastAssistantText === undefined ? {} : { lastAssistantText }),
  }
}

interface TokenUsageSummary {
  readonly uncachedInputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

interface ContextBreakdownSummary {
  readonly systemTokens: number
  readonly toolsTokens: number
  readonly messageTokens: number
}

function isMcpIssueStatus(status: McpManagedServerStatus): boolean {
  return status.state === 'failed'
    || status.state === 'waiting-credentials'
    || status.state === 'waiting-authorization'
    || status.state === 'reconnecting'
}

function formatMcpServerLine(server: McpManagedServerView): string {
  const s = server.status
  let stateText: string
  switch (s.state) {
    case 'connected':
      stateText = `connected (${s.toolCount} ${s.toolCount === 1 ? 'tool' : 'tools'})`
      break
    case 'connecting':
      stateText = `connecting (attempt ${s.attempt + 1})`
      break
    case 'reconnecting':
      stateText = `reconnecting (${s.attempt}/${s.maxAttempts}): ${s.lastError}`
      break
    case 'waiting-credentials':
      stateText = `waiting-credentials: ${s.lastError}`
      break
    case 'waiting-authorization':
      stateText = `waiting-oauth: ${s.lastError}`
      break
    case 'disabled':
      stateText = 'disabled'
      break
    case 'closed':
      stateText = 'closed'
      break
    case 'failed':
      stateText = s.reason === 'cleanup'
        ? `failed (cleanup)`
        : `failed (${s.reason}): ${'lastError' in s ? s.lastError : ''}`
      break
  }
  const oauthNote = server.authorization !== undefined
    ? ` [oauth: ${server.authorization.phase}${server.authorization.authorizationUrl !== undefined ? ` · ${server.authorization.authorizationUrl}` : ''}]`
    : ''
  return `  ${server.name.padEnd(20)} ${stateText}${oauthNote}`
}

function extractCallDetail(agent: Agent, callId: string | undefined): string | undefined {
  if (callId === undefined) return undefined
  const events = agent.session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type !== 'tool/call' || event.data.callId !== callId) continue
    const raw = event.data.arguments
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>
        const primaryKeys = ['command', 'cmd', 'file_path', 'path', 'url', 'pattern', 'query']
        for (const key of primaryKeys) {
          const val = obj[key]
          if (typeof val === 'string' && val.trim() !== '') {
            const clean = sanitizeTerminalText(val).trim()
            return clean.length > 260 ? `${clean.slice(0, 259)}…` : clean
          }
        }
      }
    } catch {
      // Fall back to raw JSON string.
    }
    const clean = sanitizeTerminalText(raw).trim()
    if (clean === '' || clean === '{}') return undefined
    return clean.length > 260 ? `${clean.slice(0, 259)}…` : clean
  }
  return undefined
}

function formatProgressBar(ratio: number, width = 18): string {
  const clamped = Math.max(0, Math.min(1, ratio))
  const filled = Math.round(clamped * width)
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`
}

function formatTokenCount(count: number | undefined): string {
  return typeof count === 'number' && Number.isFinite(count) ? count.toLocaleString('en-US') : '0'
}

function readTokenUsageView(ctx: Context, session: Session): TokenUsageSummary | undefined {
  const projections = (ctx as unknown as { get(name: string): unknown }).get('sessionProjections') as SessionProjectionsLike | undefined
  const raw = projections?.snapshot?.(session, ['tokenUsage'])?.values?.tokenUsage
    ?? projections?.stateOf?.(session, 'tokenUsage')
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as {
      totals?: Partial<TokenUsageSummary>
      uncachedInputTokens?: unknown
      outputTokens?: unknown
      cacheReadTokens?: unknown
      cacheWriteTokens?: unknown
    }
    const src = obj.totals !== undefined && typeof obj.totals === 'object' ? obj.totals : obj
    if (typeof src.uncachedInputTokens === 'number' || typeof src.outputTokens === 'number') {
      return {
        uncachedInputTokens: typeof src.uncachedInputTokens === 'number' ? src.uncachedInputTokens : 0,
        outputTokens: typeof src.outputTokens === 'number' ? src.outputTokens : 0,
        cacheReadTokens: typeof src.cacheReadTokens === 'number' ? src.cacheReadTokens : 0,
        cacheWriteTokens: typeof src.cacheWriteTokens === 'number' ? src.cacheWriteTokens : 0,
      }
    }
  }
  return undefined
}

function readContextBreakdownView(ctx: Context, session: Session): ContextBreakdownSummary | undefined {
  const projections = (ctx as unknown as { get(name: string): unknown }).get('sessionProjections') as SessionProjectionsLike | undefined
  const raw = projections?.snapshot?.(session, ['contextBreakdown'])?.values?.contextBreakdown
    ?? projections?.stateOf?.(session, 'contextBreakdown')
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as {
      breakdown?: Partial<ContextBreakdownSummary>
      systemTokens?: unknown
      toolsTokens?: unknown
      messageTokens?: unknown
    }
    const src = obj.breakdown !== undefined && typeof obj.breakdown === 'object' ? obj.breakdown : obj
    if (typeof src.systemTokens === 'number' || typeof src.toolsTokens === 'number' || typeof src.messageTokens === 'number') {
      return {
        systemTokens: typeof src.systemTokens === 'number' ? src.systemTokens : 0,
        toolsTokens: typeof src.toolsTokens === 'number' ? src.toolsTokens : 0,
        messageTokens: typeof src.messageTokens === 'number' ? src.messageTokens : 0,
      }
    }
  }
  return undefined
}

interface QueuedApproval {
  readonly pending: PendingApproval
  readonly finish: (outcome: ApprovalOutcome) => void
}

interface QueuedQuestion {
  readonly pending: PendingQuestion
  readonly finish: (answers: AskUserQuestionAnswerItem[] | 'cancelled' | 'aborted') => void
}

/** Drives one Agent at a time and publishes the view state. */
export class TuiEngine {
  private state: TuiState
  private readonly listeners = new Set<() => void>()
  private agent: Agent | undefined
  private agentDispose: (() => Promise<void>) | undefined
  private creatingAgent: Promise<Agent> | undefined
  private resumeToken = 0
  private modelInfoToken = 0
  private selectedModel: { readonly provider: string; readonly model: string; readonly reasoningEffort?: ReasoningEffortId } | undefined
  private modelContextWindow: number | undefined
  private readonly approvalQueue: QueuedApproval[] = []
  private readonly questionQueue: QueuedQuestion[] = []
  private notifyScheduled = false
  private notifyTimer: ReturnType<typeof setTimeout> | undefined
  private turnCompletedOutputTokens = 0
  private attemptOutputTokens = 0
  private attemptEstimatedTokens = 0
  private attemptHasUsage = false
  private viewEpoch = 0
  private turnSeq = 0
  private previousSessionId: string | null = null
  private screenClearer: (() => void) | undefined
  private toastListener: ((text: string) => void) | undefined
  private webSyncWatcher: WebSubagentConfigWatcher | undefined
  private webPluginSync: WebPluginSync | undefined
  private sessionCatalog: readonly ResumeChoice[] = []
  private readonly previewCache = new Map<string, SessionPreview>()
  private searchTimer: ReturnType<typeof setTimeout> | undefined
  private searchAbort: AbortController | undefined
  private commandAbort: AbortController | undefined
  private searchToken = 0
  private previewToken = 0
  private imagePreviewToken = 0
  private subagentPreviewToken = 0
  private subagentHydrateToken = 0
  private readonly subagentsById = new Map<string, SubagentSummary>()
  private diskCachedCommands: readonly CommandChoice[] | undefined
  private cachedCommandsResult: readonly CommandChoice[] | undefined
  private cachedCommandsAgent: Agent | undefined
  private jobEventsUnsub: (() => void) | undefined
  private lastChanges: { readonly seq: number; readonly files: readonly WorkspaceChangedFile[] } | null = null
  private readonly dshHome: string
  private readonly displayLocale: 'zh' | 'en'
  private cliPresetOverride: string | undefined
  private stagedPreset: string | undefined
  private presetRosterCache: readonly PresetChoice[] = []
  private readonly disposers: (() => void)[] = []

  /**
   * @param ctx - plugin context carrying the core services.
   * @param cwd - working directory recorded for new Sessions.
   * @param commandCache - file remembering the registry's commands for menus shown before a Session exists.
   * @param background - terminal background hex colour used when flattening transparent images.
   */
  constructor(
    private readonly ctx: Context,
    cwd: string,
    private readonly commandCache: string,
    private readonly background = '#2e3440',
  ) {
    const selection = ctx.get('agentDefaultModel')?.currentSelection()
    const dshHome = ctx.get('profileContext')?.home ?? dirname(commandCache)
    this.dshHome = dshHome
    this.displayLocale = resolvePreferredLocale(dshHome)
    const initialPreset = ctx.get('agentPresets')?.defaultId ?? readWebDefaultPresetId(dshHome)
    const initialPresetMeta = resolvePresetDisplayMeta({ id: initialPreset }, this.displayLocale)
    this.state = {
      done: [{ kind: 'header', id: 'header-0' }],
      live: [],
      stream: null,
      busy: false,
      turnStartedAt: null,
      outputTokens: 0,
      viewEpoch: 0,
      currentTurn: 0,
      approval: null,
      sessionBrowser: null,
      imageViewer: null,
      images: [],
      modelChoices: null,
      presetChoices: null,
      pluginPanel: null,
      question: null,
      pendingAttachments: [],
      inbox: [],
      contextUsage: null,
      planActive: false,
      goal: null,
      todos: [],
      jobs: [],
      subagents: [],
      subagentLimit: this.readSubagentLimit(),
      subagentPanel: null,
      mcpIssueCount: 0,
      verbose: false,
      subagentsEnabled: !isSubagentsDisabled(dshHome),
      agentPreset: initialPreset,
      agentPresetLabel: initialPresetMeta.label,
      agentPresetLocked: false,
      mode: null,
      provider: selection?.provider ?? '',
      model: selection?.model ?? 'no model',
      effort: selection?.reasoningEffort,
      sessionId: '',
      sessionTitle: '',
      cwd,
    }
    this.refreshMcpIssues()
    this.disposers.push(
      ctx.on('mcp-manager/status', () => {
        this.refreshMcpIssues()
      }),
      ctx.on('session/event', (session, event) => {
        if (this.agent !== undefined && session === this.agent.session) {
          this.onEvent(event, false)
        } else if (this.subagentsById.has(session.id)) {
          this.onSubagentSessionEvent(session, event as { type: string; data: unknown; time?: number })
        }
      }),
      (ctx as unknown as { on(event: string, listener: (info: SubagentRunInfoLike) => void): () => void })
        .on('subagent/start', (info) => {
          this.onSubagentStart(info)
        }),
      (ctx as unknown as { on(event: string, listener: (info: SubagentRunEndInfoLike) => void): () => void })
        .on('subagent/end', (info) => {
          this.onSubagentEnd(info)
        }),
      ctx.on('agent/inbox/inserted', ({ agent }) => {
        if (agent === this.agent) this.syncInbox()
      }),
      ctx.on('agent/inbox/claimed', ({ agent }) => {
        if (agent === this.agent) this.syncInbox()
      }),
      ctx.on('agent/inbox/discarded', ({ agent }) => {
        if (agent === this.agent) this.syncInbox()
      }),
      ctx.on('agent/status', ({ agent, status }) => {
        if (agent !== this.agent) return
        const busy = status === 'running'
        if (busy !== this.state.busy) {
          this.set({ busy, ...(busy ? {} : { turnStartedAt: null, stream: null }) })
        }
      }),
      ctx.on('agent/error', ({ agent, error }) => {
        if (agent !== this.agent) return
        // Turn-scoped errors are already announced by `turn/end`; surface out-of-turn failures here.
        if (!this.state.busy) this.reportError(error)
      }),
      ctx.on('agent/assistant-stream', ({ agent, frame }) => {
        if (agent !== this.agent) return
        if (frame.type === 'start') {
          this.attemptOutputTokens = 0
          this.attemptEstimatedTokens = 0
          this.attemptHasUsage = false
          this.set({ stream: { text: '', reasoning: '' } }, true)
          return
        }
        if (frame.type === 'end') {
          if (frame.outcome.kind === 'abandoned') {
            this.attemptOutputTokens = 0
            this.attemptEstimatedTokens = 0
            this.attemptHasUsage = false
            this.set({ stream: null, outputTokens: this.turnCompletedOutputTokens }, true)
          } else {
            const finalized = this.attemptHasUsage
              ? this.attemptOutputTokens
              : Math.max(this.attemptOutputTokens, Math.round(this.attemptEstimatedTokens))
            this.turnCompletedOutputTokens += finalized
            this.attemptOutputTokens = 0
            this.attemptEstimatedTokens = 0
            this.attemptHasUsage = false
            this.set({ outputTokens: this.turnCompletedOutputTokens }, true)
          }
          return
        }
        const chunk = frame.chunk
        const stream = this.state.stream ?? { text: '', reasoning: '' }
        const liveOutputTokens = (): number => {
          const attempt = this.attemptHasUsage
            ? this.attemptOutputTokens
            : Math.max(this.attemptOutputTokens, Math.round(this.attemptEstimatedTokens))
          return this.turnCompletedOutputTokens + attempt
        }
        if (chunk.type === 'text-delta') {
          this.attemptEstimatedTokens += estimateDeltaTokens(chunk.text)
          this.set({ stream: { ...stream, text: stream.text + chunk.text }, outputTokens: liveOutputTokens() }, true)
        } else if (chunk.type === 'reasoning-delta') {
          this.attemptEstimatedTokens += estimateDeltaTokens(chunk.text)
          this.set({ stream: { ...stream, reasoning: stream.reasoning + chunk.text }, outputTokens: liveOutputTokens() }, true)
        } else if (chunk.type === 'tool-call-delta') {
          this.attemptEstimatedTokens += estimateDeltaTokens(chunk.argumentsDelta)
          this.set({ outputTokens: liveOutputTokens() }, true)
        } else if (chunk.type === 'usage') {
          this.attemptOutputTokens = chunk.usage.outputTokens
          this.attemptHasUsage = true
          this.set({ outputTokens: this.turnCompletedOutputTokens + this.attemptOutputTokens }, true)
        }
      }),
      ctx.on('user-questions/request', async (req, next) => {
        if (req.agent !== undefined && req.agent !== this.agent) return next()
        if (req.signal?.aborted === true) {
          throw new UserQuestionError('the question was withdrawn before the user answered', 'ASK_ABORTED')
        }
        return await new Promise((resolve, reject) => {
          let settled = false
          const entry: QueuedQuestion = {
            pending: { items: req.questions },
            finish: (answers) => {
              if (settled) return
              settled = true
              req.signal?.removeEventListener('abort', onAbort)
              const idx = this.questionQueue.indexOf(entry)
              if (idx !== -1) this.questionQueue.splice(idx, 1)
              this.syncQuestionQueue()
              if (answers === 'cancelled') reject(new UserQuestionError('the user dismissed the question to reply in their own words', 'ASK_CANCELLED'))
              else if (answers === 'aborted') reject(new UserQuestionError('the question was withdrawn before the user answered', 'ASK_ABORTED'))
              else resolve({ answers })
            },
          }
          const onAbort = (): void => { entry.finish('aborted') }
          req.signal?.addEventListener('abort', onAbort, { once: true })
          this.questionQueue.push(entry)
          this.syncQuestionQueue()
        })
      }),
      ctx.on('approval/request', async (req, next) => {
        if (req.agent !== this.agent) return next()
        if (req.signal?.aborted === true) return 'cancelled'
        return await new Promise<ApprovalOutcome>((resolve) => {
          let settled = false
          const localizedReason = req.displayReason?.zh ?? req.displayReason?.en ?? req.reason
          const callId = typeof req.callId === 'string' ? req.callId : undefined
          const callDetail = extractCallDetail(req.agent, callId)
          const entry: QueuedApproval = {
            pending: { toolName: req.toolName, reason: localizedReason, callId, callDetail },
            finish: (outcome) => {
              if (settled) return
              settled = true
              req.signal?.removeEventListener('abort', onAbort)
              const idx = this.approvalQueue.indexOf(entry)
              if (idx !== -1) this.approvalQueue.splice(idx, 1)
              this.syncApprovalQueue()
              resolve(outcome)
            },
          }
          const onAbort = (): void => { entry.finish('cancelled') }
          req.signal?.addEventListener('abort', onAbort, { once: true })
          this.approvalQueue.push(entry)
          this.syncApprovalQueue()
        })
      }),
    )
  }

  /** Register a terminal screen clearer invoked before cleanly switching or resetting transcripts. */
  setScreenClearer(clearer: (() => void) | undefined): void {
    this.screenClearer = clearer
  }

  /** Register a quiet footer toast callback for background live sync confirmations. */
  setToastListener(listener: ((text: string) => void) | undefined): void {
    this.toastListener = listener
  }

  /** Current view state. */
  getState = (): TuiState => this.state

  /**
   * Subscribe to state changes.
   * @param listener - called after each published change.
   * @returns the unsubscribe function.
   */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private syncApprovalQueue(): void {
    const next = this.approvalQueue[0]?.pending ?? null
    if (next !== this.state.approval) this.set({ approval: next })
  }

  private syncQuestionQueue(): void {
    const next = this.questionQueue[0]?.pending ?? null
    if (next !== this.state.question) this.set({ question: next })
  }

  private readDiskCachedCommands(): readonly CommandChoice[] {
    if (this.diskCachedCommands !== undefined) return this.diskCachedCommands
    let extra: CommandChoice[] = []
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.commandCache, 'utf8'))
      if (Array.isArray(parsed)) {
        extra = parsed.filter((entry): entry is CommandChoice =>
          typeof entry === 'object' && entry !== null
          && typeof (entry as { name?: unknown }).name === 'string'
          && typeof (entry as { description?: unknown }).description === 'string'
          && !BUILTIN_COMMAND_NAMES.has((entry as { name: string }).name))
      }
    } catch {
      // No cache yet: the menu shows the built-in commands only.
    }
    this.diskCachedCommands = extra
    return extra
  }

  /** Commands for the completion menu: built-ins first, then the agent's registered commands (cached). */
  commands(): readonly CommandChoice[] {
    const registry = this.ctx.get('commands')
    if (this.agent !== undefined && registry !== undefined) {
      if (this.cachedCommandsResult !== undefined && this.cachedCommandsAgent === this.agent) {
        return this.cachedCommandsResult
      }
      const extra = registry.list(this.agent)
        .filter(command => !BUILTIN_COMMAND_NAMES.has(command.name))
        .map(command => ({ name: command.name, description: command.description }))
      const text = JSON.stringify(extra)
      if (text !== this.cachedCommandsText) {
        this.cachedCommandsText = text
        this.diskCachedCommands = extra
        try {
          mkdirSync(dirname(this.commandCache), { recursive: true })
          writeFileSync(this.commandCache, text)
        } catch {
          // The cache only fills menus shown before a Session exists; a failed write costs nothing else.
        }
      }
      this.cachedCommandsAgent = this.agent
      this.cachedCommandsResult = [...BUILTIN_COMMANDS, ...extra]
      return this.cachedCommandsResult
    }
    if (this.cachedCommandsResult !== undefined && this.cachedCommandsAgent === undefined) {
      return this.cachedCommandsResult
    }
    const extra = this.readDiskCachedCommands()
    this.cachedCommandsAgent = undefined
    this.cachedCommandsResult = [...BUILTIN_COMMANDS, ...extra]
    return this.cachedCommandsResult
  }

  private cachedCommandsText = ''

  /**
   * Answer the pending questions.
   * @param answers - one entry per question.
   */
  answerQuestion(answers: AskUserQuestionAnswerItem[]): void {
    this.questionQueue[0]?.finish(answers)
  }

  /** Dismiss the pending questions so the user can reply in their own words. */
  dismissQuestion(): void {
    this.questionQueue[0]?.finish('cancelled')
  }

  /**
   * Create or resume the first Agent.
   * @param options - resume selection from the command line.
   */
  async start(options: StartOptions): Promise<void> {
    await this.ctx.get('loader')?.await()
    this.webSyncWatcher?.stop()
    this.webSyncWatcher = startWebSubagentConfigWatcher({
      ctx: this.ctx,
      dshHome: this.dshHome,
      onSync: (outcome) => {
        const nextLimit = this.readSubagentLimit()
        if (nextLimit !== this.state.subagentLimit) {
          this.set({ subagentLimit: nextLimit })
        }
        this.refreshWorkState()
        this.toastListener?.(formatWebSubagentSyncToast(outcome))
      },
    })
    this.webPluginSync?.stop()
    this.webPluginSync = startWebPluginSync({
      ctx: this.ctx,
      dshHome: this.dshHome,
      onEvent: (event) => {
        this.toastListener?.(formatPluginSyncToast(event))
        this.refreshPluginPanel()
      },
    })
    this.cliPresetOverride = options.preset
    await this.refreshPresetRoster()
    let resumeId = options.resume
    if (resumeId === undefined && options.continueLatest === true) {
      resumeId = (await this.listResumable())[0]?.id
      if (resumeId === undefined) this.notice('info', 'No earlier conversation in this directory; starting a new one.')
    }
    if (resumeId === undefined) await this.newSession(false, options.preset)
    else await this.resume(resumeId, { clearScreen: false })
  }

  /** Clear the terminal scrollback and reset `<Static>` transcript state for a clean view switch. */
  private resetTranscript(patch: Partial<TuiState> = {}): void {
    this.viewEpoch += 1
    this.turnSeq = 0
    this.screenClearer?.()
    const baseDone: Item[] = [{ kind: 'header', id: `header-${this.viewEpoch}` }]
    const extraDone = patch.done === undefined ? [] : patch.done.filter(item => item.kind !== 'header')
    this.set({
      currentTurn: 0,
      live: [],
      stream: null,
      todos: [],
      planActive: false,
      goal: null,
      jobs: [],
      subagents: [],
      subagentLimit: this.readSubagentLimit(),
      subagentPanel: null,
      contextUsage: null,
      images: [],
      imageViewer: null,
      ...patch,
      viewEpoch: this.viewEpoch,
      done: [...baseDone, ...extraDone],
    })
    this.lastChanges = null
  }

  /** Clear the terminal scrollback and replay `<Static>` with the current transcript so `<Header>` reflects updated metadata. */
  private replayTranscript(patch: Partial<TuiState> = {}): void {
    this.viewEpoch += 1
    this.screenClearer?.()
    const baseDone = patch.done ?? this.state.done
    const done = baseDone.map(item =>
      item.kind === 'header' ? { kind: 'header' as const, id: `header-${this.viewEpoch}` } : item,
    )
    this.set({
      ...patch,
      viewEpoch: this.viewEpoch,
      done,
    })
  }

  /** Refresh live count of MCP servers with errors or pending credentials/authorization. */
  private refreshMcpIssues(): void {
    const manager = this.ctx.get('mcpManager')
    if (manager === undefined) return
    try {
      const count = manager.list().filter(server => isMcpIssueStatus(server.status)).length
      if (count !== this.state.mcpIssueCount) this.set({ mcpIssueCount: count })
    } catch {
      // Optional service.
    }
  }

  /** Dispose any Agent handle owned by this TUI so persistence write locks are released promptly. */
  private async releaseAgent(): Promise<void> {
    this.commandAbort?.abort()
    this.commandAbort = undefined
    this.jobEventsUnsub?.()
    this.jobEventsUnsub = undefined
    this.subagentsById.clear()
    this.subagentPreviewToken += 1
    this.subagentHydrateToken += 1
    const previousAgent = this.agent
    const dispose = this.agentDispose
    this.agent = undefined
    this.agentDispose = undefined
    this.cachedCommandsResult = undefined
    this.cachedCommandsAgent = undefined
    for (const item of [...this.approvalQueue]) item.finish('cancelled')
    for (const item of [...this.questionQueue]) item.finish('aborted')
    if (previousAgent !== undefined && previousAgent.status === 'running') {
      previousAgent.cancel({ kind: 'user' })
    }
    if (dispose !== undefined) {
      await dispose().catch(() => {})
    }
  }

  /**
   * Start a fresh Session.
   * @param announce - whether to clear the previous transcript and announce a new conversation.
   * @param presetOverride - optional explicit Agent preset to stage for the new session.
   */
  async newSession(announce = true, presetOverride?: string): Promise<void> {
    this.resumeToken += 1
    if (this.agent !== undefined && this.agent.id !== '') {
      this.previousSessionId = this.agent.id
    }
    // The Session is created with the first message, so an unused screen leaves no empty conversation.
    await this.releaseAgent()
    this.turnCompletedOutputTokens = 0
    this.attemptOutputTokens = 0
    this.attemptEstimatedTokens = 0
    this.attemptHasUsage = false
    const selection = this.selectedModel ?? this.ctx.get('agentDefaultModel')?.currentSelection()
    const resolvedPreset = await this.resolvePresetForNewSession(presetOverride)
    this.stagedPreset = resolvedPreset?.id
    const nextModel = selection?.model ?? this.state.model
    const nextEffort = selection?.reasoningEffort
    const nextPresetId = resolvedPreset?.id ?? null
    const nextPresetLabel = resolvedPreset?.label ?? null
    const nextSubagents = resolvedPreset === null ? this.state.subagentsEnabled : this.presetSupportsSubagents(resolvedPreset.id)
    const shouldReset = announce && (this.state.done.length > 1 || this.state.sessionId !== '')
    const headerChanged = nextModel !== this.state.model
      || nextEffort !== this.state.effort
      || nextPresetLabel !== this.state.agentPresetLabel
      || nextSubagents !== this.state.subagentsEnabled
      || this.state.sessionTitle !== ''
    const announceNotice: Item | undefined = announce
      ? {
          kind: 'notice',
          id: `n${randomUUID()}`,
          tone: 'info',
          text: `New conversation${resolvedPreset === null ? '' : ` · ${resolvedPreset.label}`}`,
        }
      : undefined
    const patch: Partial<TuiState> = {
      sessionId: '',
      sessionTitle: '',
      busy: false,
      turnStartedAt: null,
      outputTokens: 0,
      live: [],
      stream: null,
      approval: null,
      question: null,
      modelChoices: null,
      presetChoices: null,
      pluginPanel: null,
      pendingAttachments: [],
      inbox: [],
      contextUsage: null,
      planActive: false,
      goal: null,
      todos: [],
      jobs: [],
      subagents: [],
      subagentLimit: this.readSubagentLimit(),
      subagentPanel: null,
      provider: selection?.provider ?? this.state.provider,
      model: nextModel,
      effort: nextEffort,
      mode: this.state.mode ?? this.defaultMode(),
      agentPreset: nextPresetId,
      agentPresetLabel: nextPresetLabel,
      agentPresetLocked: false,
      subagentsEnabled: nextSubagents,
    }
    if (shouldReset) {
      this.resetTranscript({
        ...patch,
        ...(announceNotice === undefined ? {} : { done: [announceNotice] }),
      })
    } else if (headerChanged) {
      this.replayTranscript({
        ...patch,
        ...(announceNotice === undefined ? {} : { done: [...this.state.done, announceNotice] }),
      })
    } else {
      this.set({
        ...patch,
        ...(announceNotice === undefined ? {} : { done: [...this.state.done, announceNotice] }),
      })
    }
  }

  /** The Agent for the next message, creating its Session on first use (deduplicated across concurrent callers). */
  private async ensureAgent(): Promise<Agent> {
    if (this.agent !== undefined) return this.agent
    if (this.creatingAgent !== undefined) return await this.creatingAgent
    const agents = this.ctx.get('agents')
    if (agents === undefined) throw new Error('the agents service is not available')
    const promise = (async (): Promise<Agent> => {
      const composition = await this.composePresetSetup(this.stagedPreset ?? this.state.agentPreset ?? undefined)
      const handle = await agents.create({
        sessionId: brandString<SessionId>(`session-${randomUUID()}`),
        meta: {
          cwd: this.state.cwd,
          ...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
        },
        agentOptions: this.agentOptions(),
        setup: composition.setup,
      })
      const presets = this.ctx.get('permissionPresets')
      const chosen = this.state.mode
      if (presets !== undefined && chosen !== null && presets.current(handle.agent.session) !== chosen) {
        try {
          presets.set(handle.agent.session, chosen)
        } catch {
          // Keep default preset if chosen preset is currently unavailable.
        }
      }
      this.agentDispose = handle.dispose
      this.adopt(handle.agent)
      return handle.agent
    })()
    this.creatingAgent = promise
    try {
      return await promise
    } finally {
      if (this.creatingAgent === promise) this.creatingAgent = undefined
    }
  }

  /** The preset new Sessions start with, before any Session exists. */
  private defaultMode(): string | null {
    const presets = this.ctx.get('permissionPresets')
    if (presets === undefined) return null
    const catalog = presets.catalog()
    return catalog.defaultPreset ?? catalog.options[0]?.name ?? null
  }

  /**
   * Resume a stored Session and cleanly replay its transcript before attaching live event updates.
   * @param id - Session id.
   * @param options - whether to clear the previous screen before replaying.
   */
  async resume(id: string, options: { readonly clearScreen?: boolean } = {}): Promise<void> {
    const agents = this.ctx.get('agents')
    if (agents === undefined) throw new Error('the agents service is not available')
    if (this.agent !== undefined && this.agent.id === id) {
      this.notice('info', 'Already viewing this conversation.')
      return
    }
    const token = ++this.resumeToken
    const prevId = this.agent?.id ?? (this.state.sessionId !== '' ? this.state.sessionId : null)
    await this.releaseAgent()
    if (token !== this.resumeToken) return
    const sessionId = brandString<SessionId>(id)
    const existingLive = agents.get(sessionId)
    let agent: Agent
    let handleDispose: (() => Promise<void>) | undefined
    let fallbackNotice: string | undefined
    if (existingLive !== undefined) {
      agent = existingLive
    } else {
      const recordedPreset = await this.readRecordedPresetForSession(sessionId)
      const composition = await this.composePresetSetup(recordedPreset, { allowFallback: true })
      if (token !== this.resumeToken) return
      const handle = await agents.resume({
        resumeSessionId: sessionId,
        agentOptions: this.agentOptions(),
        setup: composition.setup,
      })
      if (token !== this.resumeToken) {
        await handle.dispose().catch(() => {})
        return
      }
      agent = handle.agent
      handleDispose = handle.dispose
      fallbackNotice = composition.fallbackNotice
    }
    const title = await this.ctx.get('sessionQuery')?.readTitle(sessionId).catch(() => undefined)
    if (token !== this.resumeToken) {
      if (handleDispose !== undefined) await handleDispose().catch(() => {})
      return
    }
    if (prevId !== null && prevId !== agent.id) this.previousSessionId = prevId
    const targetCwd = agent.session.header.cwd ?? this.state.cwd
    const currentModel = agent.model.current()
    const nextModel = currentModel?.model ?? this.state.model
    const nextEffort = currentModel?.reasoningEffort
    const nextPresetId = this.activePresetIdFor(agent)
    const nextPresetLabel = this.labelForPreset(nextPresetId)
    const nextSubagents = nextPresetId === null ? this.state.subagentsEnabled : this.presetSupportsSubagents(nextPresetId)
    const titleService = (this.ctx as unknown as { get(name: string): unknown }).get('sessionTitle') as SessionTitleLike | undefined
    const serviceTitle = titleService?.get?.(agent.session)?.title
    const nextTitle = serviceTitle !== undefined && serviceTitle !== '' ? serviceTitle : (title?.title ?? '')
    const headerChanged = targetCwd !== this.state.cwd
      || nextModel !== this.state.model
      || nextEffort !== this.state.effort
      || nextPresetLabel !== this.state.agentPresetLabel
      || nextSubagents !== this.state.subagentsEnabled
      || nextTitle !== this.state.sessionTitle
    const shouldClear = options.clearScreen ?? (this.state.done.length > 1 || prevId !== null)
    const shouldRemountStatic = shouldClear || headerChanged
    const nextEpoch = shouldRemountStatic ? this.viewEpoch + 1 : this.viewEpoch
    this.viewEpoch = nextEpoch
    if (shouldClear) {
      this.turnSeq = 0
      this.lastChanges = null
      this.state = { ...this.state, images: [], imageViewer: null }
    }
    if (targetCwd !== this.state.cwd) {
      this.state = { ...this.state, cwd: targetCwd }
    }

    // Replay committed history in one batch BEFORE calling `adopt(agent)` so live `session/event`
    // emissions cannot interleave and duplicate transcript items.
    const baseDone: Item[] = shouldClear
      ? [{ kind: 'header', id: `header-${nextEpoch}` }]
      : shouldRemountStatic
        ? this.state.done.map(item => item.kind === 'header' ? { kind: 'header' as const, id: `header-${nextEpoch}` } : item)
        : [...this.state.done]
    const label = title?.title !== undefined && title.title !== '' ? `${title.title} (${id.slice(0, 16)})` : id
    const replayedDone: Item[] = [
      ...baseDone,
      ...(fallbackNotice === undefined ? [] : [{ kind: 'notice' as const, id: `n${randomUUID()}`, tone: 'warn' as const, text: fallbackNotice }]),
      { kind: 'notice', id: `n${randomUUID()}`, tone: 'info', text: `Switched to ${label}` },
    ]
    let replayedLive: Item[] = []
    let replayedTodos: readonly TodoItem[] = []
    for (const event of agent.session.snapshotEvents()) {
      switch (event.type) {
        case 'turn/start':
          this.turnSeq += 1
          break
        case 'user/message': {
          if (event.data.source.kind !== 'user') break
          this.turnSeq += 1
          const text = textOf(event.data.content)
          const attachments = attachmentBadgesOf(event.data.content)
          if (text !== '' || attachments.length > 0) {
            replayedDone.push({ kind: 'user', id: `e${this.viewEpoch}-u${event.seq}`, text, ...(attachments.length > 0 ? { attachments } : {}) })
          }
          this.collectContentImages(event.data.content, 'user', true)
          break
        }
        case 'assistant/message': {
          const content = event.data.message.content
          const reasoning = textOf(content, 'reasoning')
          const text = textOf(content)
          if (reasoning.trim() !== '') replayedDone.push({ kind: 'thinking', id: `e${this.viewEpoch}-r${event.seq}`, text: reasoning, turn: this.turnSeq })
          if (text.trim() !== '') replayedDone.push({ kind: 'assistant', id: `e${this.viewEpoch}-a${event.seq}`, text })
          this.collectContentImages(content, 'assistant', true)
          this.collectTextImages(text, 'assistant', true)
          break
        }
        case 'tool/call': {
          replayedLive.push({
            kind: 'tool',
            id: `e${this.viewEpoch}-t${event.data.callId}`,
            name: event.data.name,
            summary: summarizeCall(event.data.name, event.data.arguments),
            status: 'running',
            output: '',
            fullOutput: '',
            turn: this.turnSeq,
          })
          break
        }
        case 'tool/result': {
          if (event.surfaceOp !== 'append') break
          const message = event.data.message
          const liveId = `e${this.viewEpoch}-t${message.toolCallId}`
          const call = replayedLive.find(item => item.id === liveId)
          if (call === undefined || call.kind !== 'tool') break
          const rawText = textOf(message.content)
          replayedDone.push({
            ...call,
            status: message.isError === true ? 'error' : 'ok',
            output: outputTail(rawText),
            fullOutput: fullOutputBounded(rawText),
          })
          replayedLive = replayedLive.filter(item => item.id !== call.id)
          this.collectContentImages(message.content, 'tool', true)
          this.collectTextImages(rawText, 'tool', true)
          break
        }
        case 'todo/write':
          replayedTodos = event.data.todos
          break
        default:
          break
      }
    }
    const isRunning = agent.status === 'running'
    if (!isRunning && replayedLive.length > 0) {
      for (const item of replayedLive) {
        replayedDone.push(item.kind === 'tool' ? { ...item, status: 'interrupted' } : item)
      }
      replayedLive = []
    }
    if (shouldRemountStatic) this.screenClearer?.()
    this.agentDispose = handleDispose
    this.adopt(agent, {
      done: replayedDone,
      live: replayedLive,
      todos: replayedTodos,
      currentTurn: this.turnSeq,
      ...(shouldRemountStatic ? { viewEpoch: nextEpoch } : {}),
      sessionTitle: nextTitle,
      resetWork: shouldClear,
    })
  }

  /** Stored Sessions recorded in the working directory (or all directories), newest first. */
  async listResumable(scope: SessionBrowserScope = 'cwd'): Promise<ResumeChoice[]> {
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) return []
    const sessions = this.ctx.get('sessions')
    const records = await query.listSessions()
    const currentId = this.agent?.id ?? this.state.sessionId
    const canonicalCwd = canonicalPath(this.state.cwd)
    const candidates = records
      .filter((record) => {
        if (record.header.origin === 'subagent') return false
        if (scope === 'cwd') {
          const recCwd = record.header.cwd
          if (recCwd === undefined || canonicalPath(recCwd) !== canonicalCwd) return false
        }
        return true
      })
      .sort((a, b) => b.header.createdAt - a.header.createdAt)
    if (candidates.length === 0) return []
    const snapshots = await query.readTitleSnapshots(candidates.map(record => record.header.id))
    const byId = new Map<string, string>()
    for (const result of snapshots) {
      if (result.status === 'fulfilled' && result.value.title?.title !== undefined && result.value.title.title !== '') {
        byId.set(result.sessionId, result.value.title.title)
      }
    }
    const items: ResumeChoice[] = []
    for (const record of candidates) {
      const id = record.header.id
      const isCurrent = currentId !== '' && id === currentId
      const title = byId.get(id)
      // Untracked/blank sessions without a title are skipped unless currently attached.
      if ((title === undefined || title === '') && !isCurrent) continue
      let updatedAt = record.header.createdAt
      const liveSession = sessions?.get(id)
      if (liveSession !== undefined) {
        try {
          const meta = query.getListMetadata(liveSession)
          if (meta.lastPromptAt !== null && meta.lastPromptAt > updatedAt) updatedAt = meta.lastPromptAt
        } catch {
          // Projection metadata is best-effort.
        }
      }
      items.push({
        id,
        title: title && title !== '' ? title : '(Current conversation)',
        cwd: record.header.cwd ?? null,
        createdAt: record.header.createdAt,
        updatedAt,
        live: record.live,
        isCurrent,
      })
    }
    return items.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200)
  }

  /** Filter the cached session catalog locally by scope and search query. */
  private filterCatalog(scope: SessionBrowserScope, query: string): ResumeChoice[] {
    const q = query.trim().toLowerCase()
    const canonicalCwd = scope === 'cwd' ? canonicalPath(this.state.cwd) : ''
    return this.sessionCatalog.filter((item) => {
      if (scope === 'cwd' && (item.cwd === null || canonicalPath(item.cwd) !== canonicalCwd)) return false
      if (q === '') return true
      return item.title.toLowerCase().includes(q)
        || (item.cwd?.toLowerCase().includes(q) ?? false)
        || item.id.toLowerCase().includes(q)
    })
  }

  /** Open the interactive historical session browser (triggered by `←` on empty prompt or `/sessions`). */
  async openSessionBrowser(initialScope: SessionBrowserScope = 'all'): Promise<void> {
    this.previewCache.clear()
    this.searchToken += 1
    this.previewToken += 1
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer)
      this.searchTimer = undefined
    }
    this.set({
      sessionBrowser: {
        scope: initialScope,
        query: '',
        loading: true,
        choices: [],
        preview: null,
      },
    })
    const catalog = await this.listResumable('all')
    this.sessionCatalog = catalog
    // Guard in case the user dismissed the browser while the catalog was loading.
    if (this.state.sessionBrowser === null) return
    const activeScope = this.state.sessionBrowser.scope
    const choices = this.filterCatalog(activeScope, this.state.sessionBrowser.query)
    this.set({
      sessionBrowser: {
        ...this.state.sessionBrowser,
        loading: false,
        choices,
      },
    })
    if (choices[0] !== undefined) void this.loadSessionPreview(choices[0].id)
  }

  /** Update the search query inside the session browser (instant local filter + debounced FTS). */
  setSessionBrowserQuery(query: string): void {
    const browser = this.state.sessionBrowser
    if (browser === null) return
    const localChoices = this.filterCatalog(browser.scope, query)
    this.set({
      sessionBrowser: {
        ...browser,
        query,
        choices: localChoices,
        preview: localChoices.length === 0 ? null : browser.preview,
      },
    })
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer)
      this.searchTimer = undefined
    }
    const trimmed = query.trim()
    const token = ++this.searchToken
    if (trimmed.length < 2) return
    this.searchTimer = setTimeout(() => {
      void this.runSessionFullTextSearch(trimmed, browser.scope, token)
    }, 180)
  }

  private async runSessionFullTextSearch(queryText: string, scope: SessionBrowserScope, token: number): Promise<void> {
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) return
    this.searchAbort?.abort()
    const abort = new AbortController()
    this.searchAbort = abort
    try {
      const page = await query.searchSessions(
        {
          query: queryText,
          ...(scope === 'cwd' ? { sessionFilters: [{ kind: 'cwd', values: [this.state.cwd] }] } : {}),
          limit: 40,
        },
        { signal: abort.signal },
      )
      if (abort.signal.aborted || token !== this.searchToken || this.state.sessionBrowser === null) return
      const local = this.filterCatalog(scope, queryText)
      const catalogById = new Map(this.sessionCatalog.map(item => [item.id, item]))
      const merged = new Map<string, ResumeChoice>()
      for (const item of local) merged.set(item.id, item)
      const missingIds: SessionId[] = []
      for (const hit of page.items) {
        if (hit.header.origin === 'subagent') continue
        const existing = merged.get(hit.header.id) ?? catalogById.get(hit.header.id)
        const snippet = hit.bestMatch.snippet.replace(/\s+/g, ' ').trim()
        if (existing !== undefined) {
          merged.set(hit.header.id, { ...existing, snippet })
        } else {
          missingIds.push(hit.header.id)
        }
      }
      if (missingIds.length > 0) {
        const titles = await query.readTitleSnapshots(missingIds, abort.signal)
        if (abort.signal.aborted || token !== this.searchToken || this.state.sessionBrowser === null) return
        const titleById = new Map<string, string>()
        for (const entry of titles) {
          if (entry.status === 'fulfilled' && entry.value.title?.title !== undefined) {
            titleById.set(entry.sessionId, entry.value.title.title)
          }
        }
        const currentId = this.agent?.id ?? this.state.sessionId
        for (const hit of page.items) {
          if (merged.has(hit.header.id) || hit.header.origin === 'subagent') continue
          const title = titleById.get(hit.header.id)
          if (title === undefined || title === '') continue
          merged.set(hit.header.id, {
            id: hit.header.id,
            title,
            cwd: hit.header.cwd ?? null,
            createdAt: hit.header.createdAt,
            updatedAt: Math.max(hit.header.createdAt, hit.bestMatch.time),
            live: hit.live,
            isCurrent: currentId !== '' && hit.header.id === currentId,
            snippet: hit.bestMatch.snippet.replace(/\s+/g, ' ').trim(),
          })
        }
      }
      const combined = [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt)
      if (abort.signal.aborted || token !== this.searchToken || this.state.sessionBrowser === null) return
      this.set({
        sessionBrowser: {
          ...this.state.sessionBrowser,
          choices: combined,
        },
      })
    } catch {
      // Full-text search is an enhancement over local title/path filtering.
    } finally {
      if (this.searchAbort === abort) this.searchAbort = undefined
    }
  }

  /** Toggle the session browser between all directories and the current directory. */
  toggleSessionBrowserScope(): void {
    const browser = this.state.sessionBrowser
    if (browser === null) return
    const nextScope: SessionBrowserScope = browser.scope === 'all' ? 'cwd' : 'all'
    const nextChoices = this.filterCatalog(nextScope, browser.query)
    this.set({
      sessionBrowser: {
        ...browser,
        scope: nextScope,
        choices: nextChoices,
        preview: nextChoices.length === 0 ? null : browser.preview,
      },
    })
    if (browser.query.trim().length >= 2) {
      const token = ++this.searchToken
      void this.runSessionFullTextSearch(browser.query.trim(), nextScope, token)
    }
  }

  /** Read a lightweight, read-only transcript preview for the highlighted session without activating it. */
  async loadSessionPreview(id: string): Promise<void> {
    const browser = this.state.sessionBrowser
    if (browser === null) return
    const cached = this.previewCache.get(id)
    if (cached !== undefined && id !== this.agent?.id) {
      if (browser.preview?.id !== id || browser.preview.loading) {
        this.set({ sessionBrowser: { ...browser, preview: cached } })
      }
      return
    }
    const meta = browser.choices.find(item => item.id === id)
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) {
      this.set({
        sessionBrowser: {
          ...browser,
          preview: {
            id,
            loading: false,
            error: 'Session query service is unavailable.',
            cwd: meta?.cwd ?? null,
            createdAt: meta?.createdAt ?? Date.now(),
            updatedAt: meta?.updatedAt ?? Date.now(),
            turns: 0,
            messages: [],
          },
        },
      })
      return
    }
    const token = ++this.previewToken
    this.set({
      sessionBrowser: {
        ...browser,
        preview: {
          id,
          loading: true,
          cwd: meta?.cwd ?? null,
          createdAt: meta?.createdAt ?? Date.now(),
          updatedAt: meta?.updatedAt ?? Date.now(),
          turns: 0,
          messages: [],
        },
      },
    })
    try {
      const snapshot = await query.readSession(brandString<SessionId>(id))
      if (token !== this.previewToken || this.state.sessionBrowser === null) return
      const messages: SessionPreviewEntry[] = []
      let turns = 0
      let updatedAt = snapshot.session.createdAt
      for (const event of snapshot.events) {
        if (event.time > updatedAt) updatedAt = event.time
        if (event.type === 'user/message' && event.data.source.kind === 'user') {
          turns += 1
          const text = textOf(event.data.content).trim()
          const badges = attachmentBadgesOf(event.data.content)
          const prefix = badges.length > 0 ? `[${badges.map(badge => badge.label).join(', ')}] ` : ''
          const combined = `${prefix}${text}`.trim()
          if (combined !== '') {
            messages.push({ role: 'user', text: combined.length > 500 ? `${combined.slice(0, 499)}…` : combined })
          }
        } else if (event.type === 'assistant/message') {
          const text = textOf(event.data.message.content).trim()
          if (text !== '') {
            messages.push({ role: 'assistant', text: text.length > 700 ? `${text.slice(0, 699)}…` : text })
          }
        } else if (event.type === 'tool/call') {
          const summary = summarizeCall(event.data.name, event.data.arguments)
          messages.push({ role: 'tool', text: `${event.data.name}(${summary})` })
        }
      }
      const preview: SessionPreview = {
        id,
        loading: false,
        cwd: snapshot.session.cwd ?? null,
        createdAt: snapshot.session.createdAt,
        updatedAt,
        turns,
        messages: messages.slice(-40),
      }
      this.previewCache.set(id, preview)
      if (token !== this.previewToken || this.state.sessionBrowser === null) return
      this.set({ sessionBrowser: { ...this.state.sessionBrowser, preview } })
    } catch (error: unknown) {
      if (token !== this.previewToken || this.state.sessionBrowser === null) return
      this.set({
        sessionBrowser: {
          ...this.state.sessionBrowser,
          preview: {
            id,
            loading: false,
            error: error instanceof Error ? error.message : String(error),
            cwd: meta?.cwd ?? null,
            createdAt: meta?.createdAt ?? Date.now(),
            updatedAt: meta?.updatedAt ?? Date.now(),
            turns: 0,
            messages: [],
          },
        },
      })
    }
  }

  /** Close the session browser without switching. */
  closeSessionBrowser(): void {
    this.searchToken += 1
    this.previewToken += 1
    this.searchAbort?.abort()
    this.searchAbort = undefined
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer)
      this.searchTimer = undefined
    }
    if (this.state.sessionBrowser !== null) this.set({ sessionBrowser: null })
  }

  /** Close the session browser and switch to the chosen session (or stay if undefined / current). */
  async pickResume(id: string | undefined): Promise<void> {
    this.closeSessionBrowser()
    if (id === undefined) return
    if (this.agent !== undefined && this.agent.id === id) return
    await this.resume(id)
  }

  /** Switch back to the previous session (MRU toggle). */
  async switchPreviousSession(): Promise<void> {
    const target = this.previousSessionId
    if (target === null || target === this.agent?.id) {
      this.notice('info', 'No previous conversation to switch back to.')
      return
    }
    await this.resume(target)
  }

  /** Build the complete list of viewable images: committed conversation images plus staged pastes. */
  private allViewableImages(): ConversationImage[] {
    const list: ConversationImage[] = [...this.state.images]
    for (const staged of this.state.pendingAttachments) {
      if (staged.kind !== 'image') continue
      list.push({
        index: list.length + 1,
        id: `staged-${staged.id}`,
        name: staged.name,
        origin: 'staged',
        bytes: staged.bytes,
        mediaType: staged.mediaType,
        source: { kind: 'bytes', key: staged.id, data: staged.data, mediaType: staged.mediaType },
      })
    }
    return list
  }

  /** Register one image in the current conversation (deduplicated by source key) and return it. */
  private registerImage(input: {
    readonly id: string
    readonly name: string
    readonly origin: 'user' | 'assistant' | 'tool'
    readonly width?: number | undefined
    readonly height?: number | undefined
    readonly bytes?: number | undefined
    readonly mediaType?: string | undefined
    readonly source: ImageSource
  }): { readonly entry: ConversationImage; readonly isNew: boolean } {
    const existing = this.state.images.find(item =>
      item.id === input.id
      || (item.source.kind === 'path' && input.source.kind === 'path' && item.source.path === input.source.path))
    if (existing !== undefined) return { entry: existing, isNew: false }
    const entry: ConversationImage = {
      index: this.state.images.length + 1,
      id: input.id,
      name: input.name,
      origin: input.origin,
      width: input.width,
      height: input.height,
      bytes: input.bytes,
      mediaType: input.mediaType,
      source: input.source,
    }
    this.set({ images: [...this.state.images, entry] })
    return { entry, isNew: true }
  }

  /** Register image blocks from a message content array and optionally render compact inline previews. */
  private collectContentImages(content: readonly unknown[], origin: 'user' | 'assistant' | 'tool', replay: boolean): void {
    const store = this.ctx.get('attachments')
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue
      if ((block as { type?: unknown }).type !== 'image') continue
      const attachment = (block as { attachment?: unknown }).attachment
      if (typeof attachment !== 'object' || attachment === null) continue
      const ref = attachment as Partial<ImageAttachmentRef>
      if (typeof ref.attachmentId !== 'string' || ref.attachmentId === '') continue
      let hostPath: string | undefined
      try {
        hostPath = store?.imageHostPath(ref as ImageAttachmentRef)
      } catch {
        hostPath = undefined
      }
      if (hostPath === undefined) continue
      const name = typeof ref.name === 'string' && ref.name !== '' ? ref.name : basename(hostPath)
      const { entry, isNew } = this.registerImage({
        id: `att-${ref.attachmentId}`,
        name,
        origin,
        width: typeof ref.width === 'number' ? ref.width : undefined,
        height: typeof ref.height === 'number' ? ref.height : undefined,
        bytes: typeof ref.bytes === 'number' ? ref.bytes : undefined,
        mediaType: typeof ref.mediaType === 'string' ? ref.mediaType : undefined,
        source: { kind: 'path', path: hostPath },
      })
      if (!replay && isNew) void this.pushInlineImage(entry)
    }
  }

  /** Register existing local image file paths referenced in assistant/tool text. */
  private collectTextImages(text: string, origin: 'assistant' | 'tool', replay: boolean): void {
    if (text === '') return
    const paths = extractLocalImagePaths(text, this.state.cwd)
    for (const filePath of paths) {
      const { entry, isNew } = this.registerImage({
        id: `path-${filePath}`,
        name: basename(filePath),
        origin,
        source: { kind: 'path', path: filePath },
      })
      if (!replay && isNew) void this.pushInlineImage(entry)
    }
  }

  /** Decode a compact TrueColor half-block thumbnail and append it into the committed transcript. */
  private async pushInlineImage(entry: ConversationImage): Promise<void> {
    const epoch = this.viewEpoch
    try {
      const rendered = await renderHalfBlockImage(entry.source, 38, 10, this.background)
      if (epoch !== this.viewEpoch) return
      const dims = entry.width !== undefined && entry.height !== undefined ? `${entry.width}×${entry.height}` : undefined
      const size = entry.bytes !== undefined ? formatBytes(entry.bytes) : undefined
      const meta = [dims, size].filter((part): part is string => part !== undefined).join(', ')
      this.push({
        kind: 'image',
        id: `e${epoch}-img-${entry.index}-${randomUUID()}`,
        imageIndex: entry.index,
        name: entry.name,
        meta,
        lines: rendered.lines,
      })
    } catch {
      // Inline preview is best-effort; `/view` still lets the user open the original externally.
    }
  }

  /** Open the interactive image gallery (`/view` or `/img`). */
  openImageViewer(): void {
    const images = this.allViewableImages()
    if (images.length === 0) {
      this.notice('info', 'No images in this conversation yet. Paste with ctrl+v, attach with /file, or pass a path: /view <path>.')
      return
    }
    this.imagePreviewToken += 1
    this.set({
      imageViewer: {
        images,
        loading: true,
        rendered: null,
        renderedId: null,
      },
    })
  }

  /** Render the half-block terminal preview for one image inside the open gallery. */
  async renderGalleryPreview(imageId: string, maxCols: number, maxRows: number): Promise<void> {
    const viewer = this.state.imageViewer
    if (viewer === null) return
    const entry = viewer.images.find(item => item.id === imageId)
    if (entry === undefined) return
    const token = ++this.imagePreviewToken
    this.set({
      imageViewer: {
        ...viewer,
        loading: true,
        error: undefined,
      },
    })
    try {
      const rendered = await renderHalfBlockImage(entry.source, maxCols, maxRows, this.background)
      if (token !== this.imagePreviewToken || this.state.imageViewer === null) return
      this.set({
        imageViewer: {
          ...this.state.imageViewer,
          loading: false,
          rendered,
          renderedId: imageId,
          error: undefined,
        },
      })
    } catch (error: unknown) {
      if (token !== this.imagePreviewToken || this.state.imageViewer === null) return
      this.set({
        imageViewer: {
          ...this.state.imageViewer,
          loading: false,
          rendered: null,
          renderedId: imageId,
          error: error instanceof Error ? error.message : String(error),
        },
      })
    }
  }

  /** Close the interactive image gallery. */
  closeImageViewer(): void {
    this.imagePreviewToken += 1
    if (this.state.imageViewer !== null) this.set({ imageViewer: null })
  }

  /** Open a tracked image in the system image viewer (`xdg-open`). */
  openImageInViewer(entry: ConversationImage): string {
    const path = openImageExternally(entry.source, entry.name, (error) => {
      this.reportError(error)
    })
    this.notice('ok', `Opened Image #${entry.index} (${entry.name}) in system viewer`)
    return path
  }

  /** Enumerate every configured provider/model route and its supported reasoning efforts. */
  async listModels(): Promise<ModelChoice[]> {
    const llm = this.ctx.get('llm')
    if (llm === undefined) return []
    const providers = llm.listProviders()
    const choices: ModelChoice[] = []
    for (const provider of providers) {
      let models
      try {
        models = await llm.listModels(provider.id)
      } catch {
        continue
      }
      for (const model of models) {
        let efforts: readonly ReasoningEffortId[] = []
        try {
          const info = await llm.resolveModelInfo(provider.id, model.id)
          efforts = info.reasoning?.efforts.map(entry => entry.id) ?? []
        } catch {
          efforts = []
        }
        choices.push({
          provider: provider.id,
          providerLabel: provider.name || provider.id,
          model: model.id,
          label: model.name ?? model.id,
          efforts,
        })
      }
    }
    return choices
  }

  /** Open the interactive model and reasoning-effort picker. */
  async openModelPicker(): Promise<void> {
    const choices = await this.listModels()
    if (choices.length === 0) {
      this.notice('error', 'No configured models found.')
      return
    }
    this.set({ modelChoices: choices })
  }

  /**
   * Apply a model & optional reasoning effort selection, or dismiss the picker when undefined.
   * @param choice - selected model route, or undefined to cancel.
   * @param effort - chosen reasoning effort id.
   */
  selectModel(choice: ModelChoice | undefined, effort?: ReasoningEffortId): void {
    if (choice === undefined) {
      this.set({ modelChoices: null })
      return
    }
    const nextEffort = effort !== undefined && choice.efforts.includes(effort)
      ? effort
      : (choice.efforts.length === 0 ? undefined : (this.state.effort !== undefined && choice.efforts.includes(this.state.effort as ReasoningEffortId) ? this.state.effort as ReasoningEffortId : choice.efforts.at(-1)))
    const selection = {
      provider: choice.provider,
      model: choice.model,
      ...(nextEffort === undefined ? {} : { reasoningEffort: nextEffort }),
    }
    this.selectedModel = selection
    if (this.agent !== undefined) this.agent.model.select(selection)
    const headerChanged = choice.model !== this.state.model || nextEffort !== this.state.effort
    const isBlank = this.agent === undefined || this.isAgentBlank(this.agent)
    const notice: Item = {
      kind: 'notice',
      id: `n${randomUUID()}`,
      tone: 'ok',
      text: `Model set to ${choice.model}${nextEffort === undefined ? '' : ` · ${nextEffort}`}`,
    }
    const patch: Partial<TuiState> = {
      modelChoices: null,
      provider: choice.provider,
      model: choice.model,
      effort: nextEffort,
      done: [...this.state.done, notice],
    }
    if (headerChanged && isBlank) this.replayTranscript(patch)
    else this.set(patch)
    const token = ++this.modelInfoToken
    this.modelContextWindow = undefined
    void this.ctx.get('llm')?.resolveModelInfo(choice.provider, choice.model).then((info) => {
      if (token !== this.modelInfoToken) return
      const windowSize = info.context?.contextWindow
      this.modelContextWindow = typeof windowSize === 'number' && windowSize > 0 ? windowSize : undefined
      this.refreshContextUsage()
    }, () => {})
  }

  /** Whether an Agent preset is expected to expose subagent delegation tools. */
  private presetSupportsSubagents(presetId: string): boolean {
    return presetId !== 'nosub' && presetId !== 'minimal'
  }

  /** Whether no turn has started on `agent`, matching `agentPresets.select()` blank-session rules. */
  private isAgentBlank(agent: Agent): boolean {
    const agents = this.ctx.get('agents')
    if (agents !== undefined && typeof agents.turnBoundaryOf === 'function') {
      const boundary = agents.turnBoundaryOf(agent.session)
      return boundary.openTurnStartSeq === null && boundary.lastTurn === 0
    }
    return !agent.session.snapshotEvents().some(event => event.type === 'turn/start')
  }

  /** Resolve a friendly display label for `presetId` from cached roster metadata or built-in copy. */
  private labelForPreset(presetId: string | null): string | null {
    if (presetId === null) return null
    const cached = this.presetRosterCache.find(item => item.id === presetId)
    if (cached !== undefined) return cached.label
    return resolvePresetDisplayMeta({ id: presetId }, this.displayLocale).label
  }

  /** Read all available Agent presets from `agentPresets` and mark Web's current effective default. */
  async refreshPresetRoster(): Promise<readonly PresetChoice[]> {
    const registry = this.ctx.get('agentPresets')
    if (registry === undefined) {
      this.presetRosterCache = []
      return []
    }
    const raw = await registry.list()
    const webDefault = readWebDefaultPresetId(this.dshHome)
    const effectiveDefault = raw.some(item => item.id === webDefault)
      ? webDefault
      : (registry.defaultId ?? raw[0]?.id)
    const choices: PresetChoice[] = raw.map((item) => {
      const display = resolvePresetDisplayMeta(item, this.displayLocale)
      return {
        id: item.id,
        label: display.label,
        description: display.description,
        isDefault: item.id === effectiveDefault,
        ...(item.broken === undefined ? {} : { broken: item.broken }),
      }
    })
    this.presetRosterCache = choices
    return choices
  }

  /** Choose the Agent preset for a fresh conversation, following Web's latest default unless overridden. */
  private async resolvePresetForNewSession(explicit?: string): Promise<PresetChoice | null> {
    const choices = await this.refreshPresetRoster()
    if (choices.length === 0) return null
    const usable = (id: string | undefined): PresetChoice | undefined =>
      id === undefined ? undefined : choices.find(item => item.id === id && item.broken === undefined)
    if (explicit !== undefined) {
      const direct = usable(explicit)
      if (direct !== undefined) return direct
      const broken = choices.find(item => item.id === explicit)
      if (broken !== undefined) {
        this.notice('warn', `Preset "${broken.label}" (${broken.id}) failed to load: ${broken.broken ?? 'unavailable'}`)
      } else {
        this.notice('warn', `Unknown Agent preset "${explicit}"; falling back to default.`)
      }
    }
    if (this.cliPresetOverride !== undefined && explicit === undefined) {
      const cliPick = usable(this.cliPresetOverride)
      if (cliPick !== undefined) return cliPick
    }
    const subOverride = process.env.CAP_SUBAGENTS
    const webDefault = readWebDefaultPresetId(this.dshHome)
    if (subOverride === '1' && webDefault === 'nosub') {
      const std = usable('standard')
      if (std !== undefined) return std
    } else if (subOverride === '0') {
      const nosub = usable('nosub')
      if (nosub !== undefined) return nosub
    }
    return usable(webDefault)
      ?? usable(this.ctx.get('agentPresets')?.defaultId)
      ?? choices.find(item => item.broken === undefined)
      ?? choices[0]
      ?? null
  }

  /** Read the committed Agent preset ID recorded in a stored Session before resuming it. */
  private async readRecordedPresetForSession(sessionId: SessionId): Promise<string | undefined> {
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) return undefined
    try {
      using observation = await query.observeSession(sessionId)
      const projected = observation.projections?.values?.agentPreset
      if (typeof projected === 'string' && projected !== '') return projected
      const headerPreset = observation.header.agentPreset
      return typeof headerPreset === 'string' && headerPreset !== '' ? headerPreset : undefined
    } catch {
      return undefined
    }
  }

  /** Build the Agent `setup` callback and header `agentPreset` for create, resume, or fork. */
  private async composePresetSetup(
    requestedId: string | undefined,
    options: { readonly allowFallback?: boolean } = {},
  ): Promise<{ readonly agentPreset?: string; readonly setup: AgentSetup; readonly fallbackNotice?: string }> {
    const presets = this.ctx.get('agentPresets')
    if (presets === undefined) {
      return { setup: (agentCtx) => { installModelSelection(agentCtx) } }
    }
    const choices = await this.refreshPresetRoster()
    if (choices.length === 0) {
      return { setup: (agentCtx) => { installModelSelection(agentCtx) } }
    }
    let targetId = requestedId
    let fallbackNotice: string | undefined
    if (targetId !== undefined) {
      const match = choices.find(item => item.id === targetId && item.broken === undefined)
      if (match === undefined) {
        if (options.allowFallback !== true) {
          const broken = choices.find(item => item.id === targetId)
          if (broken !== undefined) {
            throw new Error(`Agent preset "${broken.label}" (${broken.id}) failed to load: ${broken.broken ?? 'unavailable'}`)
          }
          throw new Error(`Unknown Agent preset "${targetId}"`)
        }
        const fallback = await this.resolvePresetForNewSession()
        if (fallback === null) return { setup: (agentCtx) => { installModelSelection(agentCtx) } }
        fallbackNotice = `Session preset "${targetId}" is unavailable; resumed with ${fallback.label} (${fallback.id}).`
        targetId = fallback.id
      }
    } else {
      const fallback = await this.resolvePresetForNewSession()
      targetId = fallback?.id
    }
    if (targetId === undefined) {
      return { setup: (agentCtx) => { installModelSelection(agentCtx) } }
    }
    const resolvedId = (await presets.resolve(targetId)).id
    return {
      agentPreset: resolvedId,
      setup: async (agentCtx) => {
        installModelSelection(agentCtx)
        await presets.mount(agentCtx, resolvedId)
      },
      ...(fallbackNotice === undefined ? {} : { fallbackNotice }),
    }
  }

  /** Open the `/plugins` panel listing Web and TUI plugins with their TUI state. */
  openPluginPanel(): void {
    this.set({ pluginPanel: { rows: this.pluginRows() } })
  }

  /** Close the `/plugins` panel. */
  closePluginPanel(): void {
    if (this.state.pluginPanel !== null) this.set({ pluginPanel: null })
  }

  /**
   * Apply one panel action to a plugin, then re-sync and refresh the panel as the Loader settles.
   * @param row - the selected panel row.
   * @param action - `toggle-web` switches the bundle in the Web profile; `exclude` keeps it out of
   *   (or lets it into) the TUI; `retry` forgets a remembered load failure.
   */
  pluginPanelAction(row: PluginRow, action: 'toggle-web' | 'exclude' | 'retry'): void {
    const home = this.dshHome
    if (action === 'toggle-web') {
      if (!row.canToggleWeb) {
        this.toastListener?.(`${row.title} is listed by the TUI profile and cannot be switched from here`)
        return
      }
      const enable = row.source === 'available'
      setWebBundleEnabled(home, row.name, enable)
      this.toastListener?.(`${enable ? 'Enabled' : 'Disabled'} ${row.title} for Web and TUI`)
    } else if (action === 'exclude') {
      if (row.source !== 'web') return
      const exclude = row.status !== 'excluded'
      setTuiExcluded(home, row.name, exclude)
      this.toastListener?.(exclude ? `${row.title} stays out of the TUI` : `${row.title} loads in the TUI again`)
    } else {
      if (row.status !== 'failed') return
      retryTuiBundle(home, row.name)
      this.toastListener?.(`Retrying ${row.title}`)
    }
    void this.webPluginSync?.syncNow().then(() => { this.refreshPluginPanel() })
    for (const ms of [1500, 4000, 8000]) {
      const timer = setTimeout(() => { this.refreshPluginPanel() }, ms)
      timer.unref?.()
    }
  }

  private refreshPluginPanel(): void {
    if (this.state.pluginPanel === null) return
    this.set({ pluginPanel: { rows: this.pluginRows() } })
  }

  private pluginRows(): PluginRow[] {
    const entries = (this.ctx.get('loader')?.entries() ?? []) as Iterable<unknown> as Iterable<SyncEntry>
    return describePlugins(this.dshHome, entries, {
      optional: OPTIONAL_BUNDLES,
      hidden: HIDDEN_BUNDLES,
      desktopOnly: DESKTOP_ONLY_BUNDLES,
    })
  }

  /** Open the interactive Agent preset picker (`/preset`). */
  async openPresetPicker(): Promise<void> {
    const choices = await this.refreshPresetRoster()
    if (choices.length === 0) {
      this.notice('error', 'No Agent presets are configured.')
      return
    }
    this.set({ presetChoices: choices })
  }

  /**
   * Apply a selected Agent preset, or dismiss the picker when `choice` is undefined.
   * On a blank session, switches immediately (matching Web); once a session has started turns,
   * opens a new conversation under the chosen preset so existing history stays consistent.
   * @param choice - chosen preset entry, or undefined to cancel.
   */
  async selectPreset(choice: PresetChoice | undefined): Promise<void> {
    if (choice === undefined) {
      this.set({ presetChoices: null })
      return
    }
    if (choice.broken !== undefined) {
      this.set({ presetChoices: null })
      this.notice('error', `Cannot switch to ${choice.label} (${choice.id}): ${choice.broken}`)
      return
    }
    if (this.state.busy) {
      this.set({ presetChoices: null })
      this.notice('warn', 'Wait for the current turn to finish before switching Agent modes.')
      return
    }
    if (this.agent === undefined) {
      const nextSubagents = this.presetSupportsSubagents(choice.id)
      const headerChanged = choice.label !== this.state.agentPresetLabel || nextSubagents !== this.state.subagentsEnabled
      this.stagedPreset = choice.id
      const notice: Item = { kind: 'notice', id: `n${randomUUID()}`, tone: 'ok', text: `Mode set to ${choice.label} (${choice.id})` }
      const patch: Partial<TuiState> = {
        presetChoices: null,
        agentPreset: choice.id,
        agentPresetLabel: choice.label,
        agentPresetLocked: false,
        subagentsEnabled: nextSubagents,
        done: [...this.state.done, notice],
      }
      if (headerChanged) this.replayTranscript(patch)
      else this.set(patch)
      return
    }
    if (this.isAgentBlank(this.agent)) {
      this.set({ presetChoices: null })
      const presets = this.ctx.get('agentPresets')
      if (presets === undefined) {
        this.notice('error', 'Agent preset registry is not available.')
        return
      }
      try {
        await presets.select(this.agent, choice.id)
        const nextSubagents = this.presetSupportsSubagents(choice.id)
        const headerChanged = choice.label !== this.state.agentPresetLabel || nextSubagents !== this.state.subagentsEnabled
        this.stagedPreset = choice.id
        this.cachedCommandsResult = undefined
        this.cachedCommandsAgent = undefined
        const notice: Item = { kind: 'notice', id: `n${randomUUID()}`, tone: 'ok', text: `Mode set to ${choice.label} (${choice.id})` }
        const patch: Partial<TuiState> = {
          agentPreset: choice.id,
          agentPresetLabel: choice.label,
          agentPresetLocked: false,
          subagentsEnabled: nextSubagents,
          done: [...this.state.done, notice],
        }
        if (headerChanged) this.replayTranscript(patch)
        else this.set(patch)
      } catch (error: unknown) {
        this.reportError(error)
      }
      return
    }
    this.set({ presetChoices: null })
    if (choice.id === this.state.agentPreset) {
      this.notice('info', `Already in ${choice.label} (${choice.id}).`)
      return
    }
    await this.newSession(true, choice.id)
  }

  /** Match a user query against available Agent presets by id or display label and switch. */
  private async switchPresetByQuery(query: string): Promise<boolean> {
    const choices = await this.refreshPresetRoster()
    if (choices.length === 0) return false
    const needle = query.trim().toLowerCase()
    const matched = choices.find(choice => choice.id.toLowerCase() === needle)
      ?? choices.find(choice => choice.label.toLowerCase() === needle)
      ?? choices.find(choice => choice.id.toLowerCase().includes(needle) || choice.label.toLowerCase().includes(needle))
    if (matched === undefined) return false
    await this.selectPreset(matched)
    return true
  }

  /** List skills visible to the active Agent or the currently staged Agent preset. */
  private async listSkillsForCurrentScope() {
    const registry = this.ctx.get('skills')
    if (registry === undefined) return []
    if (this.agent !== undefined) {
      return await registry.list({ scope: this.agent, cwd: this.state.cwd })
    }
    const presets = this.ctx.get('agentPresets')
    const stagedId = this.stagedPreset ?? this.state.agentPreset ?? undefined
    if (presets !== undefined && stagedId !== undefined) {
      try {
        await using scope = await presets.acquireScope(stagedId)
        return await registry.list({ scope: scope.key, cwd: this.state.cwd })
      } catch {
        // Fall back to unscoped listing if the preset cannot be acquired.
      }
    }
    return await registry.list({ cwd: this.state.cwd })
  }

  /** Toggle expanded detail view (Ctrl+O) for thinking blocks and full tool outputs. */
  toggleVerbose(): boolean {
    const next = !this.state.verbose
    this.set({ verbose: next })
    return next
  }

  /**
   * Stage one or more local files (images or arbitrary files) to send with the next prompt.
   * @param paths - absolute paths to local files.
   * @returns number of files staged.
   */
  attachFiles(paths: readonly string[]): number {
    const staged: PendingAttachment[] = []
    const errors: string[] = []
    for (const path of paths) {
      try {
        staged.push(stageLocalFile(path))
      } catch (error: unknown) {
        errors.push(error instanceof Error ? error.message : String(error))
      }
    }
    if (staged.length > 0) {
      this.set({ pendingAttachments: [...this.state.pendingAttachments, ...staged] })
    }
    if (errors.length > 0) this.notice('error', errors.join('\n'))
    return staged.length
  }

  /** Remove the most recently staged attachment. */
  removeLastAttachment(): boolean {
    if (this.state.pendingAttachments.length === 0) return false
    this.set({ pendingAttachments: this.state.pendingAttachments.slice(0, -1) })
    return true
  }

  /** Clear all staged attachments. */
  clearAttachments(): void {
    if (this.state.pendingAttachments.length === 0) return
    this.set({ pendingAttachments: [] })
  }

  /**
   * Paste from the system clipboard: stages screenshots or copied files, or returns plain text
   * for the prompt box to insert at the cursor.
   * @returns pasted text (if text) and/or a short feedback hint.
   */
  async pasteFromClipboard(): Promise<{ readonly text?: string; readonly hint?: string }> {
    const result = await readClipboard(this.state.cwd)
    switch (result.kind) {
      case 'image': {
        const attachment: PendingAttachment = {
          id: randomUUID(),
          kind: 'image',
          name: result.name,
          mediaType: result.mediaType,
          bytes: result.data.byteLength,
          data: result.data,
        }
        this.set({ pendingAttachments: [...this.state.pendingAttachments, attachment] })
        return { hint: `Attached ${result.name} (${formatBytes(result.data.byteLength)})` }
      }
      case 'files': {
        const count = this.attachFiles(result.paths)
        return count > 0 ? { hint: `Attached ${count} ${count === 1 ? 'file' : 'files'}` } : {}
      }
      case 'text':
        return { text: result.text }
      case 'empty':
        return { hint: result.reason }
    }
  }

  /** Clear all pending queued and steering messages from the live Agent inbox. */
  clearInbox(): boolean {
    if (this.agent === undefined) return false
    if (this.agent.inbox.nextStep.length === 0 && this.agent.inbox.nextTurn.length === 0) return false
    this.agent.inbox.clear()
    this.syncInbox()
    return true
  }

  /**
   * Submit one prompt line: a slash command or a user message (with any staged attachments).
   * @param text - submitted text.
   * @param delivery - whether a prompt submitted while busy steers immediately or queues for the next turn.
   * @returns `'exit'` when the user asked to quit.
   */
  async submit(text: string, delivery: SendDelivery = 'followup'): Promise<'exit' | undefined> {
    const trimmed = text.trim()
    if (trimmed.startsWith('/')) return await this.command(trimmed, delivery)
    return await this.sendPrompt(trimmed, delivery)
  }

  private async sendPrompt(trimmed: string, delivery: SendDelivery): Promise<undefined> {
    const pending = this.state.pendingAttachments
    if (trimmed === '' && pending.length === 0) return undefined
    const images = pending.filter((item): item is Extract<PendingAttachment, { kind: 'image' }> => item.kind === 'image')
    if (pending.length > 0) {
      const store = this.ctx.get('attachments')
      if (store === undefined) throw new Error('Attachment storage service is not available.')
      if (images.length > 0) {
        const llm = this.ctx.get('llm')
        const activeModel = this.agent?.model.current() ?? this.selectedModel ?? this.ctx.get('agentDefaultModel')?.currentSelection()
        if (activeModel !== undefined && llm !== undefined) {
          const model = await llm.resolveModelInfo(activeModel.provider, activeModel.model)
          if (model.inputModalities !== undefined && !model.inputModalities.includes('image')) {
            throw new Error(`Model "${activeModel.model}" does not support image input.`)
          }
        }
      }
    }
    const claimedIds = new Set(pending.map(item => item.id))
    if (pending.length > 0) {
      // Atomically claim pending attachments before async upload so rapid double-submit cannot duplicate them.
      this.set({ pendingAttachments: this.state.pendingAttachments.filter(item => !claimedIds.has(item.id)) })
    }
    try {
      const agent = await this.ensureAgent()
      let content: ContentBlock[]
      if (pending.length === 0) {
        content = [{ type: 'text', text: trimmed }]
      } else {
        const store = this.ctx.get('attachments')!
        const savedImages = images.length === 0
          ? []
          : await store.saveImages(images.map(image => ({ data: image.data, mediaType: image.mediaType, name: image.name })))
        content = []
        let imageIndex = 0
        for (const item of pending) {
          if (item.kind === 'image') {
            content.push({ type: 'image', attachment: savedImages[imageIndex++]! })
          } else {
            const ref = await store.saveFileStream({ data: createReadStream(item.path), name: item.name })
            content.push({ type: 'file', attachment: ref })
          }
        }
        if (trimmed !== '') content.push({ type: 'text', text: trimmed })
      }
      // Guard against session switch during async attachment upload.
      if (this.agent !== agent) return undefined
      const message = createUserMessage({ content, source: { kind: 'user' } })
      if (delivery === 'steer' && this.state.busy) agent.steer(message)
      else agent.followup(message)
      this.syncInbox()
      return undefined
    } catch (error: unknown) {
      // Restore claimed attachments if validation/upload failed so the user can retry without re-attaching.
      if (pending.length > 0) {
        const currentIds = new Set(this.state.pendingAttachments.map(item => item.id))
        const restore = pending.filter(item => !currentIds.has(item.id))
        if (restore.length > 0) {
          this.set({ pendingAttachments: [...restore, ...this.state.pendingAttachments] })
        }
      }
      throw error
    }
  }

  /** Interrupt the running turn or in-flight slash command. */
  cancel(): void {
    this.commandAbort?.abort()
    if (this.agent?.status === 'running') this.agent.cancel({ kind: 'user' })
  }

  /**
   * Answer the pending approval.
   * @param outcome - the user's decision.
   */
  answerApproval(outcome: ApprovalOutcome): void {
    this.approvalQueue[0]?.finish(outcome)
  }

  /** Switch to a named permission preset, notifying the live model via `/permission` when possible. */
  private applyPermissionPreset(next: string): void {
    const presets = this.ctx.get('permissionPresets')
    if (presets === undefined) return
    if (this.agent === undefined) {
      this.set({ mode: next })
      return
    }
    const agent = this.agent
    const registry = this.ctx.get('commands')
    if (registry !== undefined && registry.find(agent, 'permission') !== undefined) {
      this.set({ mode: next })
      void registry.execute(agent, `/permission ${next}`, [], new AbortController().signal)
        .then((execution) => {
          if (this.agent !== agent) return
          const synced = presets.current(agent.session)
          if (synced !== this.state.mode) this.set({ mode: synced })
          if (execution?.result.kind === 'error') this.notice('error', execution.result.text)
        }, (error: unknown) => {
          if (this.agent !== agent) return
          this.set({ mode: presets.current(agent.session) })
          this.reportError(error)
        })
      return
    }
    try {
      presets.set(agent.session, next)
      this.set({ mode: presets.current(agent.session) })
    } catch (error: unknown) {
      this.reportError(error)
    }
  }

  /** Switch to the next permission preset. */
  cycleMode(): void {
    const presets = this.ctx.get('permissionPresets')
    if (presets === undefined) return
    const names = presets.catalog().options.map(option => option.name)
    if (names.length === 0) return
    const current = this.agent === undefined ? this.state.mode : presets.current(this.agent.session)
    const next = names[(names.indexOf(current ?? '') + 1) % names.length]!
    this.applyPermissionPreset(next)
  }

  /**
   * Show a failure in the transcript.
   * @param error - the thrown value.
   */
  reportError(error: unknown): void {
    this.notice('error', error instanceof Error ? error.message : String(error))
  }

  /** Release listeners, timers, temp files, pending prompts, and owned Agent handles. */
  dispose(): void {
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer)
      this.searchTimer = undefined
    }
    if (this.notifyTimer !== undefined) {
      clearTimeout(this.notifyTimer)
      this.notifyTimer = undefined
      this.notifyScheduled = false
    }
    this.webSyncWatcher?.stop()
    this.webSyncWatcher = undefined
    this.webPluginSync?.stop()
    this.webPluginSync = undefined
    this.toastListener = undefined
    this.searchAbort?.abort()
    this.searchAbort = undefined
    this.commandAbort?.abort()
    this.commandAbort = undefined
    void this.releaseAgent()
    cleanupTempImages()
    for (const dispose of this.disposers.splice(0)) dispose()
    this.listeners.clear()
  }

  private agentOptions(): AgentOptions {
    const selection = this.selectedModel ?? this.ctx.get('agentDefaultModel')?.currentSelection()
    if (selection === undefined) throw new Error('no default model is configured')
    return { ...selection }
  }

  private activePresetIdFor(agent: Agent): string | null {
    const agentPresets = this.ctx.get('agentPresets')
    return agentPresets?.presetForSession(agent.session)
      ?? agentPresets?.composedPreset(agent.ctx)
      ?? this.stagedPreset
      ?? this.state.agentPreset
      ?? null
  }

  private adopt(
    agent: Agent,
    override?: {
      readonly done?: readonly Item[]
      readonly live?: readonly Item[]
      readonly todos?: readonly TodoItem[]
      readonly currentTurn?: number
      readonly viewEpoch?: number
      readonly sessionTitle?: string
      readonly resetWork?: boolean
    },
  ): void {
    this.agent = agent
    this.cachedCommandsResult = undefined
    this.cachedCommandsAgent = undefined
    const current = agent.model.current()
    const presets = this.ctx.get('permissionPresets')
    const activePresetId = this.activePresetIdFor(agent)
    const presetLocked = !this.isAgentBlank(agent)
    const token = ++this.modelInfoToken
    this.modelContextWindow = undefined
    const titleService = (this.ctx as unknown as { get(name: string): unknown }).get('sessionTitle') as SessionTitleLike | undefined
    const serviceTitle = titleService?.get?.(agent.session)?.title
    const initialTitle = serviceTitle !== undefined && serviceTitle !== '' ? serviceTitle : (override?.sessionTitle ?? '')
    this.jobEventsUnsub?.()
    this.jobEventsUnsub = this.ctx.get('jobs')?.events.subscribe({ owner: agent.session.id }, (jobEvent) => {
      if (this.agent !== agent) return
      if (jobEvent.type !== 'output') this.refreshWorkState()
    })
    this.set({
      ...(override?.resetWork === true ? { planActive: false, goal: null, jobs: [], contextUsage: null } : {}),
      sessionId: agent.id,
      sessionTitle: initialTitle,
      cwd: agent.session.header.cwd ?? this.state.cwd,
      provider: current?.provider ?? this.state.provider,
      model: current?.model ?? this.state.model,
      effort: current?.reasoningEffort,
      mode: presets?.current(agent.session) ?? null,
      agentPreset: activePresetId,
      agentPresetLabel: this.labelForPreset(activePresetId),
      agentPresetLocked: presetLocked,
      subagentsEnabled: activePresetId === null ? this.state.subagentsEnabled : this.presetSupportsSubagents(activePresetId),
      busy: agent.status === 'running',
      live: override?.live ?? [],
      ...(override?.viewEpoch !== undefined ? { viewEpoch: override.viewEpoch } : {}),
      ...(override?.done !== undefined ? { done: override.done } : {}),
      ...(override?.todos !== undefined ? { todos: override.todos } : {}),
      ...(override?.currentTurn !== undefined ? { currentTurn: override.currentTurn } : {}),
      stream: null,
    })
    this.syncInbox()
    this.syncSubagentsForAgent(agent)
    this.refreshContextUsage()
    this.refreshWorkState()
    if (current !== undefined) {
      void this.ctx.get('llm')?.resolveModelInfo(current.provider, current.model).then((info) => {
        if (this.agent !== agent || token !== this.modelInfoToken) return
        const windowSize = info.context?.contextWindow
        this.modelContextWindow = typeof windowSize === 'number' && windowSize > 0 ? windowSize : undefined
        this.refreshContextUsage()
      }, () => {})
    }
  }

  private refreshWorkState(): void {
    const agent = this.agent
    if (agent === undefined) return
    let planActive = this.state.planActive
    try {
      const planService = this.ctx.get('agentPresets')?.serviceFor(agent, 'planMode') ?? this.ctx.get('planMode')
      const plan = planService?.get(agent)
      planActive = plan !== undefined && (plan.active || plan.pending === true)
    } catch {
      // Optional service.
    }
    let goal: GoalBanner | null = null
    try {
      const view = this.ctx.get('goals')?.get(agent)
      if (view !== undefined && view.phase !== 'complete') {
        goal = {
          objective: view.objective,
          phase: view.phase,
          rounds: view.roundsStarted,
          maxRounds: view.maxGoalRounds,
        }
      }
    } catch {
      // Optional service.
    }
    let jobs: JobSummary[] = []
    try {
      const list = this.ctx.get('jobs')?.list(agent.session.id) ?? []
      jobs = list
        .filter(job => job.status === 'running' || job.status === 'stopping')
        .map(job => ({ id: String(job.id), kind: job.kind, label: job.label, status: job.status }))
    } catch {
      // Optional service.
    }
    const subagentLimit = this.readSubagentLimit()
    const goalChanged = JSON.stringify(goal) !== JSON.stringify(this.state.goal)
    const jobsChanged = JSON.stringify(jobs) !== JSON.stringify(this.state.jobs)
    if (planActive !== this.state.planActive || goalChanged || jobsChanged || subagentLimit !== this.state.subagentLimit) {
      this.set({ planActive, goal, jobs, subagentLimit })
    }
  }

  private getSubagentService(): SubagentServiceLike | undefined {
    return (this.ctx as unknown as { get(name: string): unknown }).get('subagents') as SubagentServiceLike | undefined
  }

  private readSubagentLimit(): number | null {
    const svc = this.getSubagentService()
    if (svc === undefined) return null
    try {
      if (this.agent !== undefined && typeof svc.capacityOf === 'function') {
        const limit = svc.capacityOf(this.agent).limit
        if (typeof limit === 'number' && Number.isFinite(limit)) return limit
      }
    } catch {
      // Fall back to static configured limit when agent is not a registered root.
    }
    return typeof svc.maxActiveSubagents === 'number' && Number.isFinite(svc.maxActiveSubagents)
      ? svc.maxActiveSubagents
      : null
  }

  private isSubagentOfCurrentAgent(childId: string, parentSessionId: string): boolean {
    if (this.agent === undefined) return false
    if (parentSessionId === this.agent.id || this.subagentsById.has(parentSessionId) || this.subagentsById.has(childId)) {
      return true
    }
    const child = this.ctx.get('agents')?.get(brandString<SessionId>(childId))
    if (child === undefined) return false
    try {
      const root = this.getSubagentService()?.rootOf?.(child)
      return root?.id === this.agent.id
    } catch {
      return false
    }
  }

  private publishSubagents(coalesce = false): void {
    const items = [...this.subagentsById.values()]
    const subagentLimit = this.readSubagentLimit()
    this.set({ subagents: items, subagentLimit }, coalesce)
  }

  private resolveLiveSubagentModel(childId: string): { readonly provider?: string; readonly model?: string } {
    const child = this.ctx.get('agents')?.get(brandString<SessionId>(childId))
    if (child === undefined) return {}
    const current = child.model.current()
    if (current !== undefined && current.model !== '') {
      return { provider: current.provider, model: current.model }
    }
    return extractModelFromSessionEvents(child.session.snapshotEvents() as readonly { type: string; data?: unknown }[])
  }

  private onSubagentStart(info: SubagentRunInfoLike): void {
    if (!this.isSubagentOfCurrentAgent(info.id, info.parentSessionId)) return
    const existing = this.subagentsById.get(info.id)
    const child = this.ctx.get('agents')?.get(brandString<SessionId>(info.id))
    let resolvedName = existing?.name
    if (child !== undefined) {
      try {
        const memberName = this.getSubagentService()?.namesOf?.(child)?.name
        if (typeof memberName === 'string' && memberName !== '') resolvedName = memberName
      } catch {
        // Optional name resolution.
      }
    }
    const modelInfo = this.resolveLiveSubagentModel(info.id)
    const descriptorLabel = child !== undefined
      ? extractDescriptorLabelFromEvents(child.session.snapshotEvents() as readonly { type: string; data?: unknown }[])
      : undefined
    const entry: SubagentSummary = {
      id: info.id,
      runId: info.runId,
      name: resolvedName ?? info.id.slice(0, 12),
      label: existing?.label !== undefined && existing.label !== '' ? existing.label : (descriptorLabel ?? ''),
      status: 'running',
      provider: modelInfo.provider ?? existing?.provider,
      model: modelInfo.model ?? existing?.model,
      startedAt: existing?.startedAt ?? Date.now(),
      endedAt: undefined,
      stopReason: undefined,
      activeTool: undefined,
      outputPreview: existing?.outputPreview,
    }
    this.subagentsById.set(info.id, entry)
    this.publishSubagents(false)
  }

  private onSubagentEnd(info: SubagentRunEndInfoLike): void {
    if (!this.isSubagentOfCurrentAgent(info.id, info.parentSessionId)) return
    const existing = this.subagentsById.get(info.id)
    const modelInfo = this.resolveLiveSubagentModel(info.id)
    const finalOutput = Array.isArray(info.lastAssistantMessage)
      ? textOf(info.lastAssistantMessage).trim()
      : ''
    const outputPreview = finalOutput !== ''
      ? (finalOutput.length > 320 ? `${finalOutput.slice(0, 319)}…` : finalOutput)
      : existing?.outputPreview
    const entry: SubagentSummary = {
      id: info.id,
      runId: info.runId,
      name: existing?.name ?? info.id.slice(0, 12),
      label: existing?.label ?? '',
      status: mapSubagentStopReason(info.stopReason),
      stopReason: info.stopReason,
      provider: modelInfo.provider ?? existing?.provider,
      model: modelInfo.model ?? existing?.model,
      startedAt: existing?.startedAt ?? Date.now(),
      endedAt: Date.now(),
      activeTool: undefined,
      outputPreview,
    }
    this.subagentsById.set(info.id, entry)
    this.publishSubagents(false)
    if (this.state.subagentPanel?.previewId === info.id) {
      void this.loadSubagentPreview(info.id, true)
    }
  }

  private onSubagentCatalogEvent(data: Record<string, unknown>, replay: boolean): void {
    const childId = typeof data.childId === 'string' && data.childId !== '' ? data.childId : undefined
    if (childId === undefined) return
    const existing = this.subagentsById.get(childId)
    const name = typeof data.name === 'string' && data.name.trim() !== ''
      ? data.name.trim()
      : (existing?.name ?? childId.slice(0, 12))
    const label = typeof data.label === 'string' && data.label.trim() !== ''
      ? data.label.trim()
      : (existing?.label ?? '')
    const createdAt = typeof data.childCreatedAt === 'number' && Number.isFinite(data.childCreatedAt)
      ? data.childCreatedAt
      : (existing?.startedAt ?? Date.now())
    const child = this.ctx.get('agents')?.get(brandString<SessionId>(childId))
    const modelInfo = this.resolveLiveSubagentModel(childId)
    const status: SubagentStatus = existing?.status
      ?? (child !== undefined ? (child.status === 'running' ? 'running' : 'completed') : (replay ? 'completed' : 'running'))
    const entry: SubagentSummary = {
      id: childId,
      runId: existing?.runId,
      name,
      label,
      status,
      stopReason: existing?.stopReason,
      provider: modelInfo.provider ?? existing?.provider,
      model: modelInfo.model ?? existing?.model,
      startedAt: createdAt,
      endedAt: existing?.endedAt,
      activeTool: existing?.activeTool,
      outputPreview: existing?.outputPreview,
    }
    this.subagentsById.set(childId, entry)
    if (!replay) this.publishSubagents(false)
  }

  private onSubagentSessionEvent(session: Session, event: { type: string; data: unknown; time?: number }): void {
    const existing = this.subagentsById.get(session.id)
    if (existing === undefined) return
    let next: SubagentSummary | undefined
    if (event.type === 'tool/call' && typeof event.data === 'object' && event.data !== null) {
      const toolName = (event.data as { name?: unknown }).name
      if (typeof toolName === 'string' && toolName !== '') {
        const display = formatSubagentToolName(toolName)
        if (display !== existing.activeTool) next = { ...existing, activeTool: display }
      }
    } else if (event.type === 'model/selection' && typeof event.data === 'object' && event.data !== null) {
      const data = event.data as { provider?: unknown; model?: unknown }
      const provider = typeof data.provider === 'string' && data.provider !== '' ? data.provider : existing.provider
      const model = typeof data.model === 'string' && data.model !== '' ? data.model : existing.model
      if (provider !== existing.provider || model !== existing.model) {
        next = { ...existing, provider, model }
      }
    } else if (event.type === 'request/header' && typeof event.data === 'object' && event.data !== null) {
      const cfg = (event.data as { header?: { config?: { provider?: unknown; model?: unknown } } }).header?.config
      const provider = typeof cfg?.provider === 'string' && cfg.provider !== '' ? cfg.provider : existing.provider
      const model = typeof cfg?.model === 'string' && cfg.model !== '' ? cfg.model : existing.model
      if (provider !== existing.provider || model !== existing.model) {
        next = { ...existing, provider, model }
      }
    } else if (event.type === 'assistant/message' && typeof event.data === 'object' && event.data !== null) {
      const msg = (event.data as { message?: { content?: readonly unknown[] } }).message
      const text = Array.isArray(msg?.content) ? textOf(msg.content).trim() : ''
      if (text !== '') {
        const preview = text.length > 320 ? `${text.slice(0, 319)}…` : text
        if (preview !== existing.outputPreview) next = { ...existing, outputPreview: preview }
      }
    } else if (event.type === 'turn/end') {
      if (existing.activeTool !== undefined) next = { ...existing, activeTool: undefined }
    }
    if (next !== undefined) {
      this.subagentsById.set(session.id, next)
      this.publishSubagents(true)
    }
  }

  private syncSubagentsForAgent(agent: Agent): void {
    this.subagentsById.clear()
    const token = ++this.subagentHydrateToken
    for (const event of agent.session.snapshotEvents()) {
      if ((event.type as string) === 'subagent/catalog' && typeof event.data === 'object' && event.data !== null) {
        this.onSubagentCatalogEvent(event.data as Record<string, unknown>, true)
      }
    }
    this.publishSubagents(false)
    const missingModelIds = [...this.subagentsById.values()]
      .filter(item => item.model === undefined)
      .map(item => item.id)
    if (missingModelIds.length === 0) return
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) return
    void (async () => {
      for (const childId of missingModelIds) {
        if (token !== this.subagentHydrateToken || this.agent !== agent) return
        try {
          const snapshot = await query.readSession(brandString<SessionId>(childId))
          if (token !== this.subagentHydrateToken || this.agent !== agent) return
          const existing = this.subagentsById.get(childId)
          if (existing === undefined) continue
          const events = snapshot.events as readonly { type: string; time?: number; data?: unknown }[]
          const modelInfo = extractModelFromSessionEvents(events)
          const parsed = buildPreviewEntriesFromEvents(events, true)
          const outputPreview = parsed.lastAssistantText !== undefined
            ? (parsed.lastAssistantText.length > 320 ? `${parsed.lastAssistantText.slice(0, 319)}…` : parsed.lastAssistantText)
            : existing.outputPreview
          const endedAt = existing.status !== 'running' && existing.endedAt === undefined && parsed.updatedAt > 0
            ? parsed.updatedAt
            : existing.endedAt
          this.subagentsById.set(childId, {
            ...existing,
            provider: modelInfo.provider ?? existing.provider,
            model: modelInfo.model ?? existing.model,
            endedAt,
            outputPreview,
          })
          this.publishSubagents(false)
        } catch {
          // Best-effort hydration for cold child sessions.
        }
      }
    })()
  }

  /** Open the interactive `/agents` subagent inspector and interrupt panel. */
  openSubagentPanel(): void {
    if (this.state.subagents.length === 0) {
      this.notice('info', 'No subagents have been launched in this conversation yet.')
      return
    }
    this.set({
      subagentPanel: {
        loading: false,
        previewId: null,
        preview: null,
      },
    })
  }

  /** Close the interactive `/agents` panel. */
  closeSubagentPanel(): void {
    this.subagentPreviewToken += 1
    if (this.state.subagentPanel !== null) this.set({ subagentPanel: null })
  }

  /** Load live or stored transcript messages for the highlighted subagent inside `/agents`. */
  async loadSubagentPreview(childId: string, force = false): Promise<void> {
    const panel = this.state.subagentPanel
    if (panel === null) return
    if (!force && panel.previewId === childId && panel.preview !== null && !panel.loading) return
    const item = this.subagentsById.get(childId) ?? this.state.subagents.find(entry => entry.id === childId)
    const liveAgent = this.ctx.get('agents')?.get(brandString<SessionId>(childId))
    if (liveAgent !== undefined) {
      const events = liveAgent.session.snapshotEvents() as readonly { type: string; time?: number; data?: unknown }[]
      const parsed = buildPreviewEntriesFromEvents(events, true)
      const modelInfo = this.resolveLiveSubagentModel(childId)
      if (item !== undefined && (modelInfo.model !== undefined && modelInfo.model !== item.model)) {
        this.subagentsById.set(childId, { ...item, provider: modelInfo.provider ?? item.provider, model: modelInfo.model })
        this.publishSubagents(false)
      }
      const preview: SessionPreview = {
        id: childId,
        loading: false,
        cwd: liveAgent.session.header.cwd ?? this.state.cwd,
        createdAt: item?.startedAt ?? Date.now(),
        updatedAt: parsed.updatedAt > 0 ? parsed.updatedAt : Date.now(),
        turns: parsed.turns,
        messages: parsed.messages,
      }
      if (this.state.subagentPanel === null) return
      this.set({
        subagentPanel: {
          loading: false,
          previewId: childId,
          preview,
        },
      })
      return
    }
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) {
      this.set({
        subagentPanel: {
          loading: false,
          previewId: childId,
          preview: {
            id: childId,
            loading: false,
            cwd: this.state.cwd,
            createdAt: item?.startedAt ?? Date.now(),
            updatedAt: item?.endedAt ?? Date.now(),
            turns: 0,
            messages: item?.outputPreview !== undefined ? [{ role: 'assistant', text: item.outputPreview }] : [],
          },
        },
      })
      return
    }
    const token = ++this.subagentPreviewToken
    this.set({
      subagentPanel: {
        loading: true,
        previewId: childId,
        preview: {
          id: childId,
          loading: true,
          cwd: this.state.cwd,
          createdAt: item?.startedAt ?? Date.now(),
          updatedAt: item?.endedAt ?? Date.now(),
          turns: 0,
          messages: [],
        },
      },
    })
    try {
      const snapshot = await query.readSession(brandString<SessionId>(childId))
      if (token !== this.subagentPreviewToken || this.state.subagentPanel === null) return
      const events = snapshot.events as readonly { type: string; time?: number; data?: unknown }[]
      const parsed = buildPreviewEntriesFromEvents(events, true)
      const modelInfo = extractModelFromSessionEvents(events)
      if (item !== undefined && modelInfo.model !== undefined && modelInfo.model !== item.model) {
        this.subagentsById.set(childId, { ...item, provider: modelInfo.provider ?? item.provider, model: modelInfo.model })
        this.publishSubagents(false)
      }
      const preview: SessionPreview = {
        id: childId,
        loading: false,
        cwd: snapshot.session.cwd ?? this.state.cwd,
        createdAt: snapshot.session.createdAt,
        updatedAt: parsed.updatedAt > 0 ? parsed.updatedAt : snapshot.session.createdAt,
        turns: parsed.turns,
        messages: parsed.messages,
      }
      if (token !== this.subagentPreviewToken || this.state.subagentPanel === null) return
      this.set({
        subagentPanel: {
          loading: false,
          previewId: childId,
          preview,
        },
      })
    } catch (error: unknown) {
      if (token !== this.subagentPreviewToken || this.state.subagentPanel === null) return
      this.set({
        subagentPanel: {
          loading: false,
          previewId: childId,
          preview: {
            id: childId,
            loading: false,
            error: error instanceof Error ? error.message : String(error),
            cwd: this.state.cwd,
            createdAt: item?.startedAt ?? Date.now(),
            updatedAt: item?.endedAt ?? Date.now(),
            turns: 0,
            messages: [],
          },
        },
      })
    }
  }

  /** Interrupt one running subagent by session id or short name. */
  interruptSubagent(idOrName: string): boolean {
    const needle = idOrName.trim()
    if (needle === '') return false
    const target = this.state.subagents.find(item => item.id === needle || item.name === needle)
      ?? this.state.subagents.find(item => item.id.startsWith(needle) || item.name.toLowerCase() === needle.toLowerCase())
    if (target === undefined) {
      this.notice('error', `Subagent "${needle}" not found in this conversation.`)
      return false
    }
    if (target.status !== 'running') {
      this.notice('info', `Subagent "${target.name}" is already ${target.status}.`)
      return false
    }
    const svc = this.getSubagentService()
    if (svc?.interrupt === undefined) {
      this.notice('error', 'Subagent service is not available to interrupt this child.')
      return false
    }
    try {
      svc.interrupt(brandString<SessionId>(target.id), { kind: 'user' })
      this.notice('warn', `Requested interrupt for subagent ${target.name} (${target.id.slice(0, 12)}).`)
      return true
    } catch (error: unknown) {
      this.reportError(error)
      return false
    }
  }

  private syncInbox(): void {
    const agent = this.agent
    if (agent === undefined) {
      if (this.state.inbox.length > 0) this.set({ inbox: [] })
      return
    }
    const entries: InboxEntry[] = []
    for (const message of agent.inbox.nextStep) {
      if (message.source.kind === 'user') {
        entries.push({ id: String(message.id), target: 'steer', preview: previewInboxMessage(message) })
      }
    }
    for (const message of agent.inbox.nextTurn) {
      if (message.source.kind === 'user') {
        entries.push({ id: String(message.id), target: 'queue', preview: previewInboxMessage(message) })
      }
    }
    this.set({ inbox: entries })
  }

  private refreshContextUsage(): void {
    const agent = this.agent
    if (agent === undefined) {
      if (this.state.contextUsage !== null) this.set({ contextUsage: null })
      return
    }
    const meter = this.ctx.get('tokenMeter')
    if (meter === undefined) return
    try {
      const pressure = meter.contextPressure(agent.session)
      const limit = this.modelContextWindow ?? pressure.contextWindow
      const measurement = meter.measure(agent.session)
      const used = measurement.baseline.kind !== 'none'
        ? measurement.totalTokens
        : pressure.pressureTokens
      if (used !== undefined && limit !== undefined && limit > 0) {
        const prev = this.state.contextUsage
        if (prev === null || prev.used !== used || prev.limit !== limit) this.set({ contextUsage: { used, limit } })
      }
    } catch {
      // Context meter is informational; transient replay errors never disrupt the conversation.
    }
  }

  private async command(line: string, delivery: SendDelivery = 'followup'): Promise<'exit' | undefined> {
    const [head = '', ...rest] = line.slice(1).split(/\s+/)
    const name = head.toLowerCase()
    const rawArgs = line.slice(1 + head.length).trim()
    switch (name) {
      case 'exit':
      case 'quit':
        return 'exit'
      case 'help':
        this.notice('info', [
          'Commands:',
          ...this.commands().map(command => `  /${command.name.padEnd(12)} ${command.description}`),
          '',
          'Attach: ctrl+v / alt+v paste clipboard image or file · drag & drop files · @ fuzzy-find workspace files',
          '        /file <path...> attach file(s) · /file clear remove all · backspace on empty removes last',
          'Busy:   enter steers or queues (tab switches mode while running) · /steer <msg> · /queue <msg|clear>',
          'Keys:   enter send · \\ + enter newline · ← sessions (on empty box) · ↑/↓ history · esc interrupt',
          '        ctrl+o expand/collapse details · shift+tab permission mode · /preset Agent mode · ctrl+c clear / quit',
          `Preset: ${this.state.agentPresetLabel ?? this.state.agentPreset ?? 'default'}${this.state.agentPreset === null ? '' : ` (${this.state.agentPreset})`}${this.state.agentPresetLocked ? ' · locked on active session' : ''}`,
        ].join('\n'))
        return undefined
      case 'view':
      case 'img':
      case 'image':
      case 'open': {
        if (rawArgs === '') {
          this.openImageViewer()
          return undefined
        }
        const images = this.allViewableImages()
        const numeric = /^#?(\d+)$/.exec(rawArgs)
        if (numeric !== null) {
          const idx = Number(numeric[1])
          const target = images.find(item => item.index === idx)
          if (target === undefined) {
            this.notice('error', `Image #${idx} not found (${images.length} available). Run /view to browse.`)
            return undefined
          }
          this.openImageInViewer(target)
          return undefined
        }
        if (rawArgs.toLowerCase() === 'latest' || rawArgs.toLowerCase() === 'last') {
          const latest = images.at(-1)
          if (latest === undefined) {
            this.notice('info', 'No images in this conversation yet.')
            return undefined
          }
          this.openImageInViewer(latest)
          return undefined
        }
        const token = splitPathTokens(rawArgs)[0] ?? rawArgs
        const resolved = resolvePathToken(token, this.state.cwd)
        if (resolved === undefined) {
          this.notice('error', `Invalid image path: ${rawArgs}`)
          return undefined
        }
        try {
          if (!statSync(resolved).isFile()) {
            this.notice('error', `Not a regular file: ${resolved}`)
            return undefined
          }
        } catch {
          this.notice('error', `Image file not found: ${resolved}`)
          return undefined
        }
        const { entry } = this.registerImage({
          id: `path-${resolved}`,
          name: basename(resolved),
          origin: 'user',
          source: { kind: 'path', path: resolved },
        })
        void this.pushInlineImage(entry)
        this.openImageInViewer(entry)
        return undefined
      }
      case 'copy': {
        const wantCode = rawArgs.toLowerCase() === 'code'
        let payload: string | undefined
        for (let i = this.state.done.length - 1; i >= 0; i--) {
          const item = this.state.done[i]!
          if (item.kind !== 'assistant') continue
          if (wantCode) {
            const block = extractLastCodeBlock(item.text)
            if (block !== undefined) {
              payload = block
              break
            }
          } else {
            payload = item.text
            break
          }
        }
        if (payload === undefined) {
          this.notice('info', wantCode ? 'No fenced code block found in earlier replies.' : 'No assistant reply to copy yet.')
          return undefined
        }
        await writeClipboard(payload)
        const lines = payload.split('\n').length
        this.notice('ok', `Copied ${wantCode ? 'latest code block' : 'latest reply'} to clipboard (${lines} ${lines === 1 ? 'line' : 'lines'}, ${payload.length} chars).`)
        return undefined
      }
      case 'export': {
        const target = rawArgs === ''
          ? join(this.state.cwd, defaultExportFilename())
          : resolvePathToken(splitPathTokens(rawArgs)[0] ?? '', this.state.cwd)
        if (target === undefined) {
          this.notice('error', `Invalid export path: ${rawArgs}`)
          return undefined
        }
        const markdown = formatTranscriptMarkdown(this.state)
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, markdown, 'utf8')
        this.notice('ok', `Exported conversation to ${target}`)
        return undefined
      }
      case 'plugins': {
        this.openPluginPanel()
        return undefined
      }
      case 'skills': {
        const registry = this.ctx.get('skills')
        if (registry === undefined) {
          this.notice('info', 'Skill registry is not available.')
          return undefined
        }
        const list = await this.listSkillsForCurrentScope()
        if (list.length === 0) {
          this.notice('info', 'No skills installed.')
          return undefined
        }
        const lines = list
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((skill) => {
            const summary = (skill.description.split('\n')[0] ?? '').trim()
            const short = summary.length > 76 ? `${summary.slice(0, 75)}…` : summary
            return `  ${skill.name.padEnd(22)} ${short}`
          })
        this.notice('info', `Installed skills (${list.length}):\n${lines.join('\n')}`)
        return undefined
      }
      case 'agents':
      case 'subagents': {
        const sub = (rest[0] ?? '').toLowerCase()
        if (sub === 'stop' || sub === 'kill' || sub === 'interrupt' || sub === 'cancel') {
          const target = rest[1]
          if (target === undefined || target === '') {
            this.notice('info', 'Usage: /agents stop <name|id>')
            return undefined
          }
          this.interruptSubagent(target)
          return undefined
        }
        this.openSubagentPanel()
        return undefined
      }
      case 'jobs': {
        const registry = this.ctx.get('jobs')
        if (registry === undefined || this.agent === undefined) {
          this.notice('info', 'No background jobs for this session.')
          return undefined
        }
        const sub = (rest[0] ?? '').toLowerCase()
        if (sub === 'tail' || sub === 'log' || sub === 'output') {
          const idArg = rest[1]
          if (idArg === undefined || idArg === '') {
            this.notice('info', 'Usage: /jobs tail <job-id>')
            return undefined
          }
          try {
            const read = registry.readAt(brandString<JobId>(idArg), 0, this.agent.session.id)
            const combined = read.chunks.map(chunk => chunk.text).join('')
            const clean = sanitizeTerminalText(combined).trimEnd()
            if (clean === '') {
              this.notice('info', `Job ${idArg} has no captured output yet.`)
            } else {
              const lines = clean.split('\n')
              const tail = lines.length > 40 ? `… +${lines.length - 40} earlier lines\n${lines.slice(-40).join('\n')}` : clean
              this.notice('info', `Output of job ${idArg}${read.lossy ? ' (trimmed)' : ''}:\n${tail}`)
            }
          } catch (error: unknown) {
            this.reportError(error)
          }
          return undefined
        }
        if (sub === 'kill' || sub === 'stop' || sub === 'cancel') {
          const idArg = rest[1]
          if (idArg === undefined || idArg === '') {
            this.notice('info', 'Usage: /jobs kill <job-id>')
            return undefined
          }
          try {
            const outcome = registry.kill(brandString<JobId>(idArg), this.agent.session.id, 'stopped by user via /jobs kill')
            this.refreshWorkState()
            this.notice(outcome === 'requested' ? 'ok' : 'info', outcome === 'requested'
              ? `Requested stop for job ${idArg}.`
              : `Job ${idArg} had already finished.`)
          } catch (error: unknown) {
            this.reportError(error)
          }
          return undefined
        }
        const list = registry.list(this.agent.session.id)
        if (list.length === 0) {
          this.notice('info', 'No background jobs for this session.')
          return undefined
        }
        const lines = list.map(job => `  [${job.status}] ${String(job.id)}  (${job.kind}) ${job.label}`)
        this.notice('info', `Background jobs (${list.length}):\n${lines.join('\n')}\nTip: /jobs tail <id> · /jobs kill <id>`)
        return undefined
      }
      case 'mcp': {
        const manager = this.ctx.get('mcpManager')
        if (manager === undefined) {
          this.notice('info', 'MCP manager service is not available.')
          return undefined
        }
        const sub = (rest[0] ?? '').toLowerCase()
        const targetName = rest.slice(1).join(' ').trim()
        if (sub === 'restart') {
          if (targetName === '') {
            this.notice('info', 'Usage: /mcp restart <server-name>')
            return undefined
          }
          await manager.restart(targetName)
          this.refreshMcpIssues()
          this.notice('ok', `Restarted MCP server "${targetName}".`)
          return undefined
        }
        if (sub === 'probe') {
          if (targetName === '') {
            this.notice('info', 'Usage: /mcp probe <server-name>')
            return undefined
          }
          const controller = new AbortController()
          this.commandAbort = controller
          try {
            const result = await manager.probe(targetName, { signal: controller.signal })
            if (result.ok) {
              const tools = result.toolNames.length > 0 ? result.toolNames.slice(0, 12).join(', ') : '(none)'
              this.notice('ok', `Probe "${targetName}" OK (${result.toolNames.length} tools): ${tools}${result.toolNames.length > 12 ? '…' : ''}`)
            } else {
              this.notice('error', `Probe "${targetName}" failed (${result.stage}): ${result.message}`)
            }
          } finally {
            if (this.commandAbort === controller) this.commandAbort = undefined
          }
          return undefined
        }
        const servers = manager.list()
        if (servers.length === 0) {
          this.notice('info', 'No MCP servers configured. Add servers in Web Settings → MCP and restart cap.')
          return undefined
        }
        const lines = servers.map(formatMcpServerLine)
        this.notice('info', `MCP servers (${servers.length}):\n${lines.join('\n')}\nTip: /mcp probe <name> · /mcp restart <name>`)
        return undefined
      }
      case 'diff': {
        const service = this.ctx.get('workspaceChanges')
        if (service === undefined || this.agent === undefined || this.lastChanges === null || this.lastChanges.files.length === 0) {
          this.notice('info', 'No recorded workspace file changes in this session yet.')
          return undefined
        }
        const { seq, files } = this.lastChanges
        let targetIndex: number | undefined
        if (rawArgs === '') {
          if (files.length === 1) {
            targetIndex = 0
          } else {
            const list = files.map((file, idx) => `  ${idx + 1}. ${file.display} (+${file.added}/-${file.deleted})`)
            this.notice('info', `Changed files from latest turn (${files.length}):\n${list.join('\n')}\nRun /diff <number|path> to inspect a colored diff.`)
            return undefined
          }
        } else if (/^#?\d+$/.test(rawArgs)) {
          const parsed = Number(rawArgs.replace(/^#/, '')) - 1
          if (parsed >= 0 && parsed < files.length) targetIndex = parsed
        } else {
          const q = rawArgs.toLowerCase()
          const exact = files.findIndex(file => file.display.toLowerCase() === q || file.path.toLowerCase() === q)
          targetIndex = exact !== -1 ? exact : files.findIndex(file => file.display.toLowerCase().includes(q))
        }
        if (targetIndex === undefined || targetIndex < 0 || files[targetIndex] === undefined) {
          this.notice('error', `No changed file matching "${rawArgs}". Run /diff to list changed files.`)
          return undefined
        }
        const fileMeta = files[targetIndex]!
        const controller = new AbortController()
        this.commandAbort = controller
        try {
          const diff = await service.diff(this.agent.session.id, seq, targetIndex, controller.signal)
          if (diff === undefined) {
            this.notice('info', `Diff for ${fileMeta.display} is no longer available.`)
            return undefined
          }
          if (diff.kind === 'binary') {
            this.notice('info', `${diff.display}: binary file changed (+${fileMeta.added}/-${fileMeta.deleted}).`)
          } else if (diff.kind === 'oversized') {
            this.notice('info', `${diff.display}: file exceeds diff size limit.`)
          } else {
            this.push({
              kind: 'diff',
              id: `e${this.viewEpoch}-d${randomUUID()}`,
              display: diff.display,
              added: fileMeta.added,
              deleted: fileMeta.deleted,
              hunks: diff.hunks,
              coarse: diff.coarse,
              note: !diff.before ? 'new file' : (!diff.after ? 'deleted file' : undefined),
            })
          }
        } finally {
          if (this.commandAbort === controller) this.commandAbort = undefined
        }
        return undefined
      }
      case 'usage': {
        if (this.agent === undefined) {
          this.notice('info', 'No active session yet; send a message first.')
          return undefined
        }
        let usage = readTokenUsageView(this.ctx, this.agent.session)
        if (usage === undefined) {
          let uncachedInputTokens = 0
          let outputTokens = 0
          let cacheReadTokens = 0
          let cacheWriteTokens = 0
          for (const event of this.agent.session.snapshotEvents()) {
            if (event.type !== 'assistant/message') continue
            const u = (event.data.message as { usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } }).usage
            if (u === undefined) continue
            uncachedInputTokens += u.inputTokens ?? 0
            outputTokens += u.outputTokens ?? 0
            cacheReadTokens += u.cacheReadTokens ?? 0
            cacheWriteTokens += u.cacheWriteTokens ?? 0
          }
          usage = { uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
        }
        const totalInput = usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
        const hitRate = totalInput > 0 ? Math.round((usage.cacheReadTokens / totalInput) * 100) : 0
        const grandTotal = totalInput + usage.outputTokens
        this.notice('info', [
          `Session token usage (${this.state.model}):`,
          `  Input (uncached) : ${formatTokenCount(usage.uncachedInputTokens)}`,
          `  Cache read       : ${formatTokenCount(usage.cacheReadTokens)} (${hitRate}% cache hit)`,
          `  Cache write      : ${formatTokenCount(usage.cacheWriteTokens)}`,
          `  Output           : ${formatTokenCount(usage.outputTokens)}`,
          `  Total            : ${formatTokenCount(grandTotal)}`,
        ].join('\n'))
        return undefined
      }
      case 'context': {
        if (this.agent === undefined) {
          this.notice('info', 'No active session yet; send a message first.')
          return undefined
        }
        const breakdown = readContextBreakdownView(this.ctx, this.agent.session)
        const ctxUsage = this.state.contextUsage
        const lines: string[] = ['Context window breakdown:']
        if (ctxUsage !== null && ctxUsage.limit > 0) {
          const ratio = ctxUsage.used / ctxUsage.limit
          lines.push(`  Occupancy : [${formatProgressBar(ratio, 20)}] ${Math.round(ratio * 100)}% (${formatTokenCount(ctxUsage.used)} / ${formatTokenCount(ctxUsage.limit)})`)
        }
        if (breakdown !== undefined) {
          const total = Math.max(1, breakdown.systemTokens + breakdown.toolsTokens + breakdown.messageTokens)
          const row = (label: string, value: number): string => {
            const pct = Math.round((value / total) * 100)
            return `  ${label.padEnd(10)}: [${formatProgressBar(value / total, 16)}] ${String(pct).padStart(3)}%  (~${formatTokenCount(value)})`
          }
          lines.push(
            row('System', breakdown.systemTokens),
            row('Tools', breakdown.toolsTokens),
            row('Messages', breakdown.messageTokens),
          )
        } else if (ctxUsage === null) {
          lines.push('  No token measurements recorded yet.')
        }
        this.notice('info', lines.join('\n'))
        return undefined
      }
      case 'rename': {
        if (this.agent === undefined) {
          this.notice('info', 'Start a conversation before renaming it.')
          return undefined
        }
        if (rawArgs === '') {
          this.notice('info', this.state.sessionTitle !== ''
            ? `Current title: ${this.state.sessionTitle}  (Usage: /rename <new title>)`
            : 'Usage: /rename <new title>')
          return undefined
        }
        const titleService = (this.ctx as unknown as { get(name: string): unknown }).get('sessionTitle') as SessionTitleLike | undefined
        if (titleService?.rename === undefined) {
          this.notice('error', 'Session title service is not available.')
          return undefined
        }
        const updated = titleService.rename(this.agent.session, rawArgs)
        this.set({ sessionTitle: updated.title })
        this.notice('ok', `Renamed conversation to "${updated.title}"`)
        return undefined
      }
      case 'fork': {
        if (this.agent === undefined) {
          this.notice('info', 'No active conversation to fork yet.')
          return undefined
        }
        const agents = this.ctx.get('agents')
        if (agents === undefined) {
          this.notice('error', 'Agents service is not available.')
          return undefined
        }
        const sourceAgent = this.agent
        const events = sourceAgent.session.snapshotEvents()
        if (events.length === 0) {
          this.notice('info', 'Nothing in this conversation to fork yet.')
          return undefined
        }
        const boundary = events.at(-1)!.seq as SessionSeq
        const seed = buildForkSeed(events, boundary)
        const inheritedEventCount = events.length as SessionLogOffset
        const parentId = sourceAgent.id
        const cwd = sourceAgent.session.header.cwd ?? this.state.cwd
        const sourcePreset = this.ctx.get('agentPresets')?.presetForSession(sourceAgent.session) ?? this.state.agentPreset ?? undefined
        const composition = await this.composePresetSetup(sourcePreset, { allowFallback: true })
        const handle = await agents.create({
          sessionId: brandString<SessionId>(`session-${randomUUID()}`),
          meta: {
            cwd,
            isSeeded: true,
            ...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
          },
          seed,
          inheritedEventCount,
          agentOptions: this.agentOptions(),
          setup: composition.setup,
        })
        await this.releaseAgent()
        this.previousSessionId = parentId
        this.resetTranscript()
        this.agentDispose = handle.dispose
        this.adopt(handle.agent)
        this.notice('ok', `Forked from ${parentId.slice(0, 16)} into new session ${handle.agent.id.slice(0, 16)}`)
        for (const event of handle.agent.session.snapshotEvents()) this.onEvent(event, true)
        this.refreshContextUsage()
        this.refreshWorkState()
        return undefined
      }
      case 'steer': {
        if (rawArgs === '' && this.state.pendingAttachments.length === 0) {
          this.notice('info', 'Usage: /steer <message>  (sends immediately at the next step boundary while running)')
          return undefined
        }
        return await this.sendPrompt(rawArgs, 'steer')
      }
      case 'queue': {
        if (rawArgs === '') {
          if (this.state.inbox.length === 0) this.notice('info', 'No pending queued or steering messages.')
          else {
            const lines = this.state.inbox.map((item, i) => `  ${i + 1}. [${item.target}] ${item.preview}`)
            this.notice('info', `Pending inbox (${this.state.inbox.length}):\n${lines.join('\n')}\nUse /queue clear to discard.`)
          }
          return undefined
        }
        if (rawArgs.toLowerCase() === 'clear') {
          const cleared = this.clearInbox()
          this.notice('info', cleared ? 'Cleared pending queued/steering messages.' : 'No pending messages to clear.')
          return undefined
        }
        return await this.sendPrompt(rawArgs, 'followup')
      }
      case 'file':
      case 'attach':
      case 'paste': {
        if (name === 'paste' || rawArgs === '') {
          const result = await this.pasteFromClipboard()
          if (result.text !== undefined) {
            this.notice('info', 'Clipboard has text rather than an image or file. Press Ctrl+V to paste text, or pass a path: /file <path>.')
          } else if (result.hint !== undefined) {
            this.notice('info', result.hint)
          }
          return undefined
        }
        if (rawArgs.toLowerCase() === 'clear') {
          this.clearAttachments()
          this.notice('info', 'Cleared pending attachments.')
          return undefined
        }
        const tokens = splitPathTokens(rawArgs)
        const paths: string[] = []
        for (const token of tokens) {
          const resolved = resolvePathToken(token, this.state.cwd)
          if (resolved === undefined) this.notice('error', `Invalid path: ${token}`)
          else paths.push(resolved)
        }
        if (paths.length > 0) this.attachFiles(paths)
        return undefined
      }
      case 'new':
      case 'clear':
        await this.newSession()
        return undefined
      case 'sessions':
      case 'history':
        await this.openSessionBrowser('all')
        return undefined
      case 'resume':
        if (rest[0] !== undefined) await this.resume(rest[0])
        else await this.openSessionBrowser('all')
        return undefined
      case 'prev':
        await this.switchPreviousSession()
        return undefined
      case 'model': {
        if (rawArgs === '') {
          await this.openModelPicker()
          return undefined
        }
        const choices = await this.listModels()
        const query = rawArgs.toLowerCase()
        // Allow quick effort switch like `/model high` or `/model off` on the current model.
        const current = choices.find(choice => choice.provider === this.state.provider && choice.model === this.state.model)
        if (current !== undefined && current.efforts.some(level => String(level).toLowerCase() === query)) {
          const effort = current.efforts.find(level => String(level).toLowerCase() === query)!
          this.selectModel(current, effort)
          return undefined
        }
        const matched = choices.find(choice => choice.model.toLowerCase() === query)
          ?? choices.find(choice => choice.model.toLowerCase().includes(query) || choice.label.toLowerCase().includes(query))
        if (matched === undefined) {
          this.notice('error', `No model matching "${rawArgs}". Run /model to pick interactively.`)
          return undefined
        }
        this.selectModel(matched)
        return undefined
      }
      case 'preset':
      case 'presets':
      case 'agent-mode': {
        if (rawArgs === '') {
          await this.openPresetPicker()
          return undefined
        }
        const switched = await this.switchPresetByQuery(rawArgs)
        if (!switched) {
          const choices = await this.refreshPresetRoster()
          const available = choices.map(c => `${c.id} (${c.label})`).join(', ')
          this.notice('error', `Unknown Agent preset "${rawArgs}".${available === '' ? '' : ` Available: ${available}`}`)
        }
        return undefined
      }
      case 'mode': {
        const presets = this.ctx.get('permissionPresets')
        const permNames = presets?.catalog().options.map(option => option.name) ?? []
        const agentChoices = await this.refreshPresetRoster()
        if (rest[0] === undefined) {
          const parts: string[] = []
          if (presets !== undefined) {
            parts.push(`Permission: ${this.state.mode ?? 'unknown'} (${permNames.join(', ')}; Shift+Tab to cycle)`)
          }
          if (agentChoices.length > 0) {
            const currentLabel = this.state.agentPresetLabel ?? this.state.agentPreset ?? 'default'
            const presetNames = agentChoices.map(c => c.id).join(', ')
            parts.push(`Agent preset: ${currentLabel} (${presetNames}; /preset to switch)`)
          }
          if (parts.length > 0) this.notice('info', parts.join('\n'))
          return undefined
        }
        if (presets !== undefined && permNames.includes(rest[0])) {
          this.applyPermissionPreset(rest[0])
          return undefined
        }
        if (await this.switchPresetByQuery(rawArgs)) {
          return undefined
        }
        const availParts: string[] = []
        if (permNames.length > 0) availParts.push(`permission: ${permNames.join(', ')}`)
        if (agentChoices.length > 0) availParts.push(`preset: ${agentChoices.map(c => c.id).join(', ')}`)
        this.notice('error', `Unknown mode "${rawArgs}". Available: ${availParts.join(' | ')}`)
        return undefined
      }
      default:
        break
    }

    // Leading POSIX paths such as `/etc/hosts ...` are user messages, not slash commands.
    if (head.includes('/') || (line.startsWith('/') && existsSync(`/${head}`))) {
      return await this.sendPrompt(line, delivery)
    }

    const registry = this.ctx.get('commands')
    const isKnownRegistryCommand = (): boolean => {
      if (registry === undefined || name === '') return false
      if (this.agent !== undefined) return registry.find(this.agent, name) !== undefined
      if (KNOWN_REGISTRY_COMMANDS.has(name)) return true
      return this.readDiskCachedCommands().some(cmd => cmd.name === name)
    }

    // If not a registered command, check whether `/<name>` refers to an installed skill (`tool-skill`).
    if (!isKnownRegistryCommand()) {
      const skillRegistry = this.ctx.get('skills')
      if (skillRegistry !== undefined && name !== '') {
        try {
          const skills = await this.listSkillsForCurrentScope()
          if (skills.some(skill => skill.name.toLowerCase() === name)) {
            return await this.sendPrompt(line, delivery)
          }
        } catch {
          // Skill lookup is best-effort.
        }
      }
      this.notice('error', `Unknown command /${name}`)
      return undefined
    }

    // Commands such as /goal, /plan, and /compact change conversation state, so ensure an Agent exists.
    const agent = await this.ensureAgent()
    const normalizedLine = rawArgs === '' ? `/${name}` : `/${name} ${rawArgs}`
    const pending = this.state.pendingAttachments
    const submittedAttachments: CommandSubmitAttachment[] = []
    let skippedFiles = 0
    for (const item of pending) {
      if (item.kind === 'image') {
        submittedAttachments.push({
          type: 'image',
          data: Buffer.from(item.data).toString('base64'),
          mediaType: item.mediaType,
          name: item.name,
        })
      } else {
        skippedFiles += 1
      }
    }
    if (skippedFiles > 0) {
      this.notice('warn', `/${name} does not accept staged local files directly; only staged images were forwarded.`)
    }
    const controller = new AbortController()
    this.commandAbort = controller
    try {
      const execution = await registry!.execute(agent, normalizedLine, submittedAttachments, controller.signal)
      if (execution === undefined) {
        this.notice('error', `Unknown command /${name}`)
      } else if (execution.result.kind === 'error') {
        this.notice('error', execution.result.text)
      } else {
        if (submittedAttachments.length > 0) {
          const sentImageIds = new Set(pending.filter(item => item.kind === 'image').map(item => item.id))
          this.set({ pendingAttachments: this.state.pendingAttachments.filter(item => !sentImageIds.has(item.id)) })
        }
        if (execution.result.text !== undefined && execution.result.text !== '') {
          this.notice('ok', execution.result.text)
        }
      }
    } finally {
      if (this.commandAbort === controller) this.commandAbort = undefined
    }
    const presets = this.ctx.get('permissionPresets')
    if (presets !== undefined && this.agent === agent) {
      const mode = presets.current(agent.session)
      if (mode !== this.state.mode) this.set({ mode })
    }
    this.refreshContextUsage()
    this.refreshWorkState()
    return undefined
  }

  private onEvent(event: SessionEvent, replay: boolean): void {
    switch (event.type) {
      case 'turn/start':
        if (!replay) {
          this.turnSeq += 1
          this.turnCompletedOutputTokens = 0
          this.attemptOutputTokens = 0
          this.attemptEstimatedTokens = 0
          this.attemptHasUsage = false
          this.set({ busy: true, turnStartedAt: Date.now(), outputTokens: 0, currentTurn: this.turnSeq, agentPresetLocked: true })
          this.refreshWorkState()
        }
        return
      case 'assistant/attempt':
        if (!replay && this.state.stream !== null) {
          this.set({ stream: null })
        }
        return
      case 'user/message': {
        if (event.data.source.kind !== 'user') return
        const text = textOf(event.data.content)
        const attachments = attachmentBadgesOf(event.data.content)
        if (text !== '' || attachments.length > 0) {
          this.push({ kind: 'user', id: `e${this.viewEpoch}-u${event.seq}`, text, ...(attachments.length > 0 ? { attachments } : {}) })
        }
        this.collectContentImages(event.data.content, 'user', replay)
        return
      }
      case 'assistant/message': {
        const content = event.data.message.content
        const reasoning = textOf(content, 'reasoning')
        const text = textOf(content)
        const items: Item[] = []
        if (reasoning.trim() !== '') items.push({ kind: 'thinking', id: `e${this.viewEpoch}-r${event.seq}`, text: reasoning, turn: this.turnSeq })
        if (text.trim() !== '') items.push({ kind: 'assistant', id: `e${this.viewEpoch}-a${event.seq}`, text })
        this.set({ done: [...this.state.done, ...items], stream: null })
        this.collectContentImages(content, 'assistant', replay)
        this.collectTextImages(text, 'assistant', replay)
        if (!replay) this.refreshContextUsage()
        return
      }
      case 'tool/call':
        this.set({
          live: [...this.state.live, {
            kind: 'tool',
            id: `e${this.viewEpoch}-t${event.data.callId}`,
            name: event.data.name,
            summary: summarizeCall(event.data.name, event.data.arguments),
            status: 'running',
            output: '',
            fullOutput: '',
            turn: this.turnSeq,
          }],
        })
        if (!replay) this.refreshWorkState()
        return
      case 'tool/result': {
        if (event.surfaceOp !== 'append') return
        const message = event.data.message
        const liveId = `e${this.viewEpoch}-t${message.toolCallId}`
        const call = this.state.live.find(item => item.id === liveId)
        if (call === undefined || call.kind !== 'tool') return
        const rawText = textOf(message.content)
        const finished: Item = {
          ...call,
          status: message.isError === true ? 'error' : 'ok',
          output: outputTail(rawText),
          fullOutput: fullOutputBounded(rawText),
        }
        this.set({
          done: [...this.state.done, finished],
          live: this.state.live.filter(item => item.id !== call.id),
        })
        this.collectContentImages(message.content, 'tool', replay)
        this.collectTextImages(rawText, 'tool', replay)
        if (!replay) this.refreshWorkState()
        return
      }
      case 'todo/write':
        this.set({ todos: event.data.todos })
        return
      case 'workspace/changes': {
        if (replay || this.agent === undefined) return
        const summary = this.ctx.get('workspaceChanges')?.summary(this.agent.session.id, event.seq)
        if (summary !== undefined && summary.total > 0) {
          this.lastChanges = { seq: event.seq, files: summary.files }
          this.push({
            kind: 'changes',
            id: `e${this.viewEpoch}-c${event.seq}`,
            seq: event.seq,
            files: summary.files,
            total: summary.total,
            added: summary.added,
            deleted: summary.deleted,
          })
        }
        return
      }
      case 'turn/end': {
        if (replay) return
        const reason = event.data.reason
        const trailingLive = this.state.live.length > 0
          ? this.state.live.map(item => item.kind === 'tool' ? { ...item, status: 'interrupted' as const } : item)
          : []
        this.set({
          ...(trailingLive.length > 0 ? { done: [...this.state.done, ...trailingLive], live: [] } : {}),
          busy: false,
          turnStartedAt: null,
          stream: null,
        })
        this.syncInbox()
        this.refreshContextUsage()
        this.refreshWorkState()
        if (reason.kind === 'error') this.notice('error', `${reason.error.code}: ${reason.error.message}`)
        else if (reason.kind !== 'completed') this.notice('warn', 'Interrupted')
        return
      }
      default: {
        const evType: string = event.type
        if (evType === 'subagent/catalog' && typeof event.data === 'object' && event.data !== null) {
          this.onSubagentCatalogEvent(event.data as Record<string, unknown>, replay)
          return
        }
        if (evType === 'agent-preset/selected') {
          const nextId = (event.data as { agentPreset?: unknown }).agentPreset
          if (typeof nextId === 'string' && nextId !== '') {
            this.stagedPreset = nextId
            this.set({
              agentPreset: nextId,
              agentPresetLabel: this.labelForPreset(nextId),
              subagentsEnabled: this.presetSupportsSubagents(nextId),
            })
          }
          return
        }
        if (evType === 'session/title') {
          const title = (event.data as { title?: unknown }).title
          if (typeof title === 'string' && title !== this.state.sessionTitle) {
            this.set({ sessionTitle: title })
          }
          return
        }
        if (!replay && evType === 'compaction/end') {
          const err = (event.data as { error?: unknown }).error
          if (typeof err === 'string' && err !== '') {
            this.notice('warn', `Context compaction failed: ${err}`)
          } else {
            this.notice('info', '── Context compacted to free window space ──')
          }
          this.refreshContextUsage()
          return
        }
        if (!replay && evType === 'compaction/prune') {
          this.notice('info', '── Pruned older tool outputs to free context ──')
          this.refreshContextUsage()
          return
        }
        if (!replay && (evType.startsWith('compaction/') || evType.startsWith('surface/'))) {
          this.refreshContextUsage()
        }
        if (!replay && (evType.startsWith('plan/') || evType.startsWith('goal/'))) {
          this.refreshWorkState()
        }
        return
      }
    }
  }

  private notice(tone: 'info' | 'error' | 'warn' | 'ok', text: string): void {
    this.push({ kind: 'notice', id: `n${randomUUID()}`, tone, text })
  }

  private push(item: Item): void {
    this.set({ done: [...this.state.done, item] })
  }

  /**
   * Publish a state change; streaming updates are coalesced to one notification per frame.
   * @param patch - replaced fields.
   * @param coalesce - whether the change may wait for the next frame.
   */
  private set(patch: Partial<TuiState>, coalesce = false): void {
    this.state = { ...this.state, ...patch }
    if (!coalesce) {
      if (this.notifyTimer !== undefined) {
        clearTimeout(this.notifyTimer)
        this.notifyTimer = undefined
        this.notifyScheduled = false
      }
      this.emit()
      return
    }
    if (this.notifyScheduled) return
    this.notifyScheduled = true
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = undefined
      this.notifyScheduled = false
      this.emit()
    }, 16)
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}
