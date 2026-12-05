/**
 * TUI engine: owns the driven Agent and projects its committed Session events and live Assistant
 * frames into an immutable view state that the Ink components subscribe to. It also answers
 * approval requests for its own Agent, switches permission presets, runs slash commands, and
 * resumes stored Sessions.
 * @module @deepseek-ai/dsh-tui/engine
 */

import { randomUUID } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { installModelSelection, type Agent, type AgentOptions } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-goal'
import type {} from '@deepseek-ai/dsh-jobs'
import { createUserMessage, type ContentBlock, type ReasoningEffortId, type UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-plan-mode'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-token-meter'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { UserQuestionError, type AskUserQuestionAnswerItem, type AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import type { WorkspaceChangedFile } from '@deepseek-ai/dsh-workspace-changes'
import {
  formatBytes,
  readClipboard,
  resolvePathToken,
  splitPathTokens,
  stageLocalFile,
  type PendingAttachment,
} from './attachments.ts'
import { isSubagentsDisabled } from './web-config.ts'
import { extractLastCodeBlock, writeClipboard } from './workspace.ts'
import {
  extractLocalImagePaths,
  openImageExternally,
  renderHalfBlockImage,
  type ConversationImage,
  type ImageSource,
  type RenderedHalfBlock,
} from './images.ts'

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
  | { readonly kind: 'thinking'; readonly id: string; readonly text: string }
  | {
    readonly kind: 'tool'
    readonly id: string
    readonly name: string
    readonly summary: string
    readonly status: 'running' | 'ok' | 'error' | 'interrupted'
    readonly output: string
    readonly fullOutput: string
  }
  | {
    readonly kind: 'changes'
    readonly id: string
    readonly files: readonly WorkspaceChangedFile[]
    readonly total: number
    readonly added: number
    readonly deleted: number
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
  readonly approval: PendingApproval | null
  readonly sessionBrowser: SessionBrowserState | null
  readonly imageViewer: ImageViewerState | null
  readonly images: readonly ConversationImage[]
  readonly modelChoices: readonly ModelChoice[] | null
  readonly question: PendingQuestion | null
  readonly pendingAttachments: readonly PendingAttachment[]
  readonly inbox: readonly InboxEntry[]
  readonly contextUsage: ContextUsage | null
  readonly planActive: boolean
  readonly goal: GoalBanner | null
  readonly todos: readonly TodoItem[]
  readonly jobs: readonly JobSummary[]
  readonly verbose: boolean
  readonly subagentsEnabled: boolean
  readonly mode: string | null
  readonly provider: string
  readonly model: string
  readonly effort: string | undefined
  readonly sessionId: string
  readonly cwd: string
}

/** Options for the first Agent of this process. */
export interface StartOptions {
  /** Exact Session id to resume. */
  readonly resume?: string | undefined
  /** Resume the most recent Session recorded in the working directory. */
  readonly continueLatest?: boolean | undefined
}

const BUILTIN_COMMANDS: readonly CommandChoice[] = [
  { name: 'new', description: 'Open a new conversation session (clears screen)' },
  { name: 'sessions', description: 'Browse, preview, and switch historical sessions (← on empty prompt)' },
  { name: 'prev', description: 'Switch back to the previous conversation' },
  { name: 'model', description: 'Switch model and reasoning effort (/model)' },
  { name: 'mode', description: 'Show or set the permission mode' },
  { name: 'file', description: 'Attach file(s) or paste clipboard image (/file <path>)' },
  { name: 'view', description: 'Preview images in terminal or open in omaview (/view [#|path])' },
  { name: 'copy', description: 'Copy latest reply or code block (/copy [code])' },
  { name: 'help', description: 'Show commands and keys' },
  { name: 'export', description: 'Export conversation to Markdown (/export [path])' },
  { name: 'skills', description: 'List installed skills available to the agent' },
  { name: 'jobs', description: 'Show background jobs for this session' },
  { name: 'steer', description: 'Steer the running agent immediately (/steer <msg>)' },
  { name: 'queue', description: 'Queue a follow-up or clear queued items (/queue clear)' },
  { name: 'resume', description: 'Browse or resume a session (/resume [id])' },
  { name: 'exit', description: 'Quit' },
]

/** Longest tool output tail kept in compact transcript mode. */
const OUTPUT_LINES = 3
/** Cap on full tool output retained for expanded (Ctrl+O) inspection. */
const FULL_OUTPUT_LINES = 120
const FULL_OUTPUT_CHARS = 12_000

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
 * Keep the last few non-empty lines of tool output.
 * @param text - full output.
 * @returns a compact tail with an omitted-line count.
 */
function outputTail(text: string): string {
  const lines = text.replace(/\s+$/, '').split('\n').filter(line => line.trim() !== '')
  if (lines.length <= OUTPUT_LINES) return lines.join('\n')
  return `${lines.slice(0, OUTPUT_LINES).join('\n')}\n… +${lines.length - OUTPUT_LINES} lines`
}

/** Bound full tool output retained for Ctrl+O detail inspection so huge logs stay snappy. */
function fullOutputBounded(text: string): string {
  const trimmed = text.replace(/\s+$/, '')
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
        if (body !== '') parts.push('', '```', body, '```')
        parts.push('')
        break
      }
      case 'changes': {
        const list = item.files.map(file => `\`${file.display}\` (+${file.added}/-${file.deleted})`).join(', ')
        parts.push(`> **Changed ${item.total} file(s)** (+${item.added} / -${item.deleted}): ${list}`, '')
        break
      }
    }
  }
  return `${parts.join('\n').trimEnd()}\n`
}

function defaultExportFilename(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `zzx-export-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.md`
}

/** Summarize one queued or steering UserMessage into a compact single-line preview. */
function previewInboxMessage(message: UserMessage): string {
  const badges = attachmentBadgesOf(message.content)
  const text = textOf(message.content).replace(/\s+/g, ' ').trim()
  const prefix = badges.length > 0 ? `[${badges.map(badge => badge.kind === 'image' ? 'Image' : 'File').join(', ')}] ` : ''
  const combined = `${prefix}${text}`.trim() || '(attachment)'
  return combined.length > 88 ? `${combined.slice(0, 87)}…` : combined
}

/** Drives one Agent at a time and publishes the view state. */
export class TuiEngine {
  private state: TuiState
  private readonly listeners = new Set<() => void>()
  private agent: Agent | undefined
  private selectedModel: { readonly provider: string; readonly model: string; readonly reasoningEffort?: ReasoningEffortId } | undefined
  private modelContextWindow: number | undefined
  private approvalAnswer: ((outcome: ApprovalOutcome) => void) | undefined
  private questionAnswer: ((answers: AskUserQuestionAnswerItem[] | 'cancelled') => void) | undefined
  private notifyScheduled = false
  private viewEpoch = 0
  private previousSessionId: string | null = null
  private screenClearer: (() => void) | undefined
  private sessionCatalog: readonly ResumeChoice[] = []
  private readonly previewCache = new Map<string, SessionPreview>()
  private searchTimer: ReturnType<typeof setTimeout> | undefined
  private searchToken = 0
  private previewToken = 0
  private imagePreviewToken = 0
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
    this.state = {
      done: [{ kind: 'header', id: 'header-0' }],
      live: [],
      stream: null,
      busy: false,
      turnStartedAt: null,
      outputTokens: 0,
      viewEpoch: 0,
      approval: null,
      sessionBrowser: null,
      imageViewer: null,
      images: [],
      modelChoices: null,
      question: null,
      pendingAttachments: [],
      inbox: [],
      contextUsage: null,
      planActive: false,
      goal: null,
      todos: [],
      jobs: [],
      verbose: false,
      subagentsEnabled: !isSubagentsDisabled(dshHome),
      mode: null,
      provider: selection?.provider ?? '',
      model: selection?.model ?? 'no model',
      effort: selection?.reasoningEffort,
      sessionId: '',
      cwd,
    }
    this.disposers.push(
      ctx.on('session/event', (session, event) => {
        if (this.agent !== undefined && session === this.agent.session) this.onEvent(event, false)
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
      ctx.on('agent/assistant-stream', ({ agent, frame }) => {
        if (agent !== this.agent) return
        if (frame.type === 'start') {
          this.set({ stream: { text: '', reasoning: '' } }, true)
          return
        }
        if (frame.type === 'end') return
        const chunk = frame.chunk
        const stream = this.state.stream ?? { text: '', reasoning: '' }
        if (chunk.type === 'text-delta') this.set({ stream: { ...stream, text: stream.text + chunk.text } }, true)
        else if (chunk.type === 'reasoning-delta') this.set({ stream: { ...stream, reasoning: stream.reasoning + chunk.text } }, true)
        else if (chunk.type === 'usage') this.set({ outputTokens: this.state.outputTokens + chunk.usage.outputTokens }, true)
      }),
      ctx.on('user-questions/request', async (req, next) => {
        if (req.agent !== undefined && req.agent !== this.agent) return next()
        return await new Promise((resolve, reject) => {
          const finish = (answers: AskUserQuestionAnswerItem[] | 'cancelled' | 'aborted'): void => {
            req.signal?.removeEventListener('abort', onAbort)
            this.questionAnswer = undefined
            this.set({ question: null })
            if (answers === 'cancelled') reject(new UserQuestionError('the user dismissed the question to reply in their own words', 'ASK_CANCELLED'))
            else if (answers === 'aborted') reject(new UserQuestionError('the question was withdrawn before the user answered', 'ASK_ABORTED'))
            else resolve({ answers })
          }
          const onAbort = (): void => { finish('aborted') }
          req.signal?.addEventListener('abort', onAbort, { once: true })
          this.questionAnswer = finish
          this.set({ question: { items: req.questions } })
        })
      }),
      ctx.on('approval/request', async (req, next) => {
        if (req.agent !== this.agent) return next()
        return await new Promise<ApprovalOutcome>((resolve) => {
          const finish = (outcome: ApprovalOutcome): void => {
            req.signal?.removeEventListener('abort', onAbort)
            this.approvalAnswer = undefined
            this.set({ approval: null })
            resolve(outcome)
          }
          const onAbort = (): void => { finish('cancelled') }
          req.signal?.addEventListener('abort', onAbort, { once: true })
          this.approvalAnswer = finish
          this.set({ approval: { toolName: req.toolName, reason: req.displayReason?.en ?? req.reason } })
        })
      }),
    )
  }

  /** Register a terminal screen clearer invoked before cleanly switching or resetting transcripts. */
  setScreenClearer(clearer: (() => void) | undefined): void {
    this.screenClearer = clearer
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

  /** Commands for the completion menu: built-ins first, then the agent's registered commands. */
  commands(): readonly CommandChoice[] {
    const registry = this.ctx.get('commands')
    let extra: CommandChoice[] = []
    if (this.agent !== undefined && registry !== undefined) {
      extra = registry.list(this.agent)
        .filter(command => !BUILTIN_COMMANDS.some(builtin => builtin.name === command.name))
        .map(command => ({ name: command.name, description: command.description }))
      const text = JSON.stringify(extra)
      if (text !== this.cachedCommandsText) {
        this.cachedCommandsText = text
        try {
          writeFileSync(this.commandCache, text)
        } catch {
          // The cache only fills menus shown before a Session exists; a failed write costs nothing else.
        }
      }
    } else {
      // The registry lists commands per Agent; before the first one exists, show the last known list.
      try {
        const parsed: unknown = JSON.parse(readFileSync(this.commandCache, 'utf8'))
        if (Array.isArray(parsed)) {
          extra = parsed.filter((entry): entry is CommandChoice =>
            typeof entry === 'object' && entry !== null
            && typeof (entry as { name?: unknown }).name === 'string'
            && typeof (entry as { description?: unknown }).description === 'string')
        }
      } catch {
        // No cache yet: the menu shows the built-in commands only.
      }
    }
    return [...BUILTIN_COMMANDS, ...extra]
  }

  private cachedCommandsText = ''

  /**
   * Answer the pending questions.
   * @param answers - one entry per question.
   */
  answerQuestion(answers: AskUserQuestionAnswerItem[]): void {
    this.questionAnswer?.(answers)
  }

  /** Dismiss the pending questions so the user can reply in their own words. */
  dismissQuestion(): void {
    this.questionAnswer?.('cancelled')
  }

  /**
   * Create or resume the first Agent.
   * @param options - resume selection from the command line.
   */
  async start(options: StartOptions): Promise<void> {
    await this.ctx.get('loader')?.await()
    let resumeId = options.resume
    if (resumeId === undefined && options.continueLatest === true) {
      resumeId = (await this.listResumable())[0]?.id
      if (resumeId === undefined) this.notice('info', 'No earlier conversation in this directory; starting a new one.')
    }
    if (resumeId === undefined) await this.newSession(false)
    else await this.resume(resumeId, { clearScreen: false })
  }

  /** Clear the terminal scrollback and reset `<Static>` transcript state for a clean view switch. */
  private resetTranscript(): void {
    this.viewEpoch += 1
    this.screenClearer?.()
    this.set({
      viewEpoch: this.viewEpoch,
      done: [{ kind: 'header', id: `header-${this.viewEpoch}` }],
      live: [],
      stream: null,
      todos: [],
      planActive: false,
      goal: null,
      jobs: [],
      contextUsage: null,
      images: [],
      imageViewer: null,
    })
  }

  /**
   * Start a fresh Session.
   * @param announce - whether to clear the previous transcript and announce a new conversation.
   */
  async newSession(announce = true): Promise<void> {
    if (this.agent !== undefined) {
      if (this.agent.id !== '') this.previousSessionId = this.agent.id
      if (this.agent.status === 'running') this.agent.cancel({ kind: 'user' })
    }
    // The Session is created with the first message, so an unused screen leaves no empty conversation.
    this.agent = undefined
    if (announce && (this.state.done.length > 1 || this.state.sessionId !== '')) {
      this.resetTranscript()
    }
    this.set({
      sessionId: '',
      busy: false,
      live: [],
      stream: null,
      pendingAttachments: [],
      inbox: [],
      contextUsage: null,
      planActive: false,
      goal: null,
      todos: [],
      jobs: [],
      mode: this.state.mode ?? this.defaultMode(),
    })
    if (announce) this.notice('info', 'New conversation')
  }

  /** The Agent for the next message, creating its Session on first use. */
  private async ensureAgent(): Promise<Agent> {
    if (this.agent !== undefined) return this.agent
    const agents = this.ctx.get('agents')
    if (agents === undefined) throw new Error('the agents service is not available')
    const { agent } = await agents.create({
      sessionId: brandString<SessionId>(`session-${randomUUID()}`),
      meta: { cwd: this.state.cwd },
      agentOptions: this.agentOptions(),
      setup: (agentCtx) => { installModelSelection(agentCtx) },
    })
    const presets = this.ctx.get('permissionPresets')
    const chosen = this.state.mode
    if (presets !== undefined && chosen !== null && presets.current(agent.session) !== chosen) presets.set(agent.session, chosen)
    this.adopt(agent)
    return agent
  }

  /** The preset new Sessions start with, before any Session exists. */
  private defaultMode(): string | null {
    const presets = this.ctx.get('permissionPresets')
    if (presets === undefined) return null
    const catalog = presets.catalog()
    return catalog.defaultPreset ?? catalog.options[0]?.name ?? null
  }

  /**
   * Resume a stored Session and cleanly replay its transcript.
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
    const prevId = this.agent?.id ?? (this.state.sessionId !== '' ? this.state.sessionId : null)
    if (this.agent !== undefined && this.agent.status === 'running') {
      this.agent.cancel({ kind: 'user' })
    }
    const sessionId = brandString<SessionId>(id)
    const live = agents.get(sessionId)
    const agent = live ?? (await agents.resume({
      resumeSessionId: sessionId,
      agentOptions: this.agentOptions(),
      setup: (agentCtx) => { installModelSelection(agentCtx) },
    })).agent
    if (prevId !== null && prevId !== agent.id) this.previousSessionId = prevId
    const shouldClear = options.clearScreen ?? (this.state.done.length > 1 || prevId !== null)
    if (shouldClear) this.resetTranscript()
    this.adopt(agent)
    const title = await this.ctx.get('sessionQuery')?.readTitle(sessionId).catch(() => undefined)
    const label = title?.title !== undefined && title.title !== '' ? `${title.title} (${id.slice(0, 16)})` : id
    this.notice('info', `Switched to ${label}`)
    for (const event of agent.session.snapshotEvents()) this.onEvent(event, true)
    // Calls whose results never arrived belonged to an interrupted turn.
    const open = this.state.live.map(item => item.kind === 'tool' ? { ...item, status: 'interrupted' as const } : item)
    this.set({ done: [...this.state.done, ...open], live: [], stream: null, busy: agent.status === 'running' })
    this.syncInbox()
    this.refreshContextUsage()
    this.refreshWorkState()
  }

  /** Stored Sessions recorded in the working directory (or all directories), newest first. */
  async listResumable(scope: SessionBrowserScope = 'cwd'): Promise<ResumeChoice[]> {
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) return []
    const sessions = this.ctx.get('sessions')
    const records = await query.listSessions()
    const currentId = this.agent?.id ?? this.state.sessionId
    const candidates = records
      .filter((record) => {
        if (record.header.origin === 'subagent') return false
        if (scope === 'cwd' && record.header.cwd !== this.state.cwd) return false
        return true
      })
      .sort((a, b) => b.header.createdAt - a.header.createdAt)
      .slice(0, 120)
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
    return items.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** Filter the cached session catalog locally by scope and search query. */
  private filterCatalog(scope: SessionBrowserScope, query: string): ResumeChoice[] {
    const q = query.trim().toLowerCase()
    return this.sessionCatalog.filter((item) => {
      if (scope === 'cwd' && item.cwd !== this.state.cwd) return false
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
    try {
      const page = await query.searchSessions({
        query: queryText,
        ...(scope === 'cwd' ? { sessionFilters: [{ kind: 'cwd', values: [this.state.cwd] }] } : {}),
        limit: 40,
      })
      if (token !== this.searchToken || this.state.sessionBrowser === null) return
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
        const titles = await query.readTitleSnapshots(missingIds)
        if (token !== this.searchToken || this.state.sessionBrowser === null) return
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
      if (token !== this.searchToken || this.state.sessionBrowser === null) return
      this.set({
        sessionBrowser: {
          ...this.state.sessionBrowser,
          choices: combined,
        },
      })
    } catch {
      // Full-text search is an enhancement over local title/path filtering.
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
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) return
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

  /** Open a tracked image in the system image viewer (`omaview` via `xdg-open`). */
  openImageInViewer(entry: ConversationImage): string {
    const path = openImageExternally(entry.source, entry.name)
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
    this.set({ modelChoices: null })
    if (choice === undefined) return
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
    this.set({
      provider: choice.provider,
      model: choice.model,
      effort: nextEffort,
    })
    this.notice('ok', `Model set to ${choice.model}${nextEffort === undefined ? '' : ` · ${nextEffort}`}`)
    void this.ctx.get('llm')?.resolveModelInfo(choice.provider, choice.model).then((info) => {
      const windowSize = info.context?.contextWindow
      if (typeof windowSize === 'number' && windowSize > 0) {
        this.modelContextWindow = windowSize
        this.refreshContextUsage()
      }
    }, () => {})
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
    if (trimmed.startsWith('/')) return await this.command(trimmed)
    return await this.sendPrompt(trimmed, delivery)
  }

  private async sendPrompt(trimmed: string, delivery: SendDelivery): Promise<undefined> {
    const pending = this.state.pendingAttachments
    if (trimmed === '' && pending.length === 0) return undefined
    const agent = await this.ensureAgent()
    let content: ContentBlock[]
    if (pending.length === 0) {
      content = [{ type: 'text', text: trimmed }]
    } else {
      const store = this.ctx.get('attachments')
      if (store === undefined) throw new Error('Attachment storage service is not available.')
      const images = pending.filter((item): item is Extract<PendingAttachment, { kind: 'image' }> => item.kind === 'image')
      if (images.length > 0) {
        const current = agent.model.current()
        const llm = this.ctx.get('llm')
        if (current !== undefined && llm !== undefined) {
          const model = await llm.resolveModelInfo(current.provider, current.model)
          if (model.inputModalities !== undefined && !model.inputModalities.includes('image')) {
            throw new Error(`Model "${current.model}" does not support image input.`)
          }
        }
      }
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
      const sentIds = new Set(pending.map(item => item.id))
      this.set({ pendingAttachments: this.state.pendingAttachments.filter(item => !sentIds.has(item.id)) })
    }
    const message = createUserMessage({ content, source: { kind: 'user' } })
    if (delivery === 'steer' && this.state.busy) agent.steer(message)
    else agent.followup(message)
    this.syncInbox()
    return undefined
  }

  /** Interrupt the running turn. */
  cancel(): void {
    if (this.agent?.status === 'running') this.agent.cancel({ kind: 'user' })
  }

  /**
   * Answer the pending approval.
   * @param outcome - the user's decision.
   */
  answerApproval(outcome: ApprovalOutcome): void {
    this.approvalAnswer?.(outcome)
  }

  /** Switch to the next permission preset. */
  cycleMode(): void {
    const presets = this.ctx.get('permissionPresets')
    if (presets === undefined) return
    const names = presets.catalog().options.map(option => option.name)
    if (names.length === 0) return
    const current = this.agent === undefined ? this.state.mode : presets.current(this.agent.session)
    const next = names[(names.indexOf(current ?? '') + 1) % names.length]!
    // Without a Session yet, the choice is applied when the first message creates one.
    if (this.agent !== undefined) presets.set(this.agent.session, next)
    this.set({ mode: next })
  }

  /**
   * Show a failure in the transcript.
   * @param error - the thrown value.
   */
  reportError(error: unknown): void {
    this.notice('error', error instanceof Error ? error.message : String(error))
  }

  /** Release listeners and pending questions. */
  dispose(): void {
    if (this.searchTimer !== undefined) {
      clearTimeout(this.searchTimer)
      this.searchTimer = undefined
    }
    this.approvalAnswer?.('cancelled')
    this.questionAnswer?.('cancelled')
    for (const dispose of this.disposers.splice(0)) dispose()
    this.listeners.clear()
  }

  private agentOptions(): AgentOptions {
    const selection = this.selectedModel ?? this.ctx.get('agentDefaultModel')?.currentSelection()
    if (selection === undefined) throw new Error('no default model is configured')
    return { ...selection }
  }

  private adopt(agent: Agent): void {
    this.agent = agent
    const current = agent.model.current()
    const presets = this.ctx.get('permissionPresets')
    this.set({
      sessionId: agent.id,
      provider: current?.provider ?? this.state.provider,
      model: current?.model ?? this.state.model,
      effort: current?.reasoningEffort ?? this.state.effort,
      mode: presets?.current(agent.session) ?? null,
      busy: agent.status === 'running',
      live: [],
      stream: null,
    })
    this.syncInbox()
    this.refreshContextUsage()
    this.refreshWorkState()
    if (current !== undefined) {
      void this.ctx.get('llm')?.resolveModelInfo(current.provider, current.model).then((info) => {
        if (this.agent !== agent) return
        const windowSize = info.context?.contextWindow
        if (typeof windowSize === 'number' && windowSize > 0) {
          this.modelContextWindow = windowSize
          this.refreshContextUsage()
        }
      }, () => {})
    }
  }

  private refreshWorkState(): void {
    const agent = this.agent
    if (agent === undefined) return
    let planActive = this.state.planActive
    try {
      const plan = this.ctx.get('planMode')?.get(agent)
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
    const goalChanged = JSON.stringify(goal) !== JSON.stringify(this.state.goal)
    const jobsChanged = JSON.stringify(jobs) !== JSON.stringify(this.state.jobs)
    if (planActive !== this.state.planActive || goalChanged || jobsChanged) {
      this.set({ planActive, goal, jobs })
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
      const limit = pressure.contextWindow ?? this.modelContextWindow
      let used = pressure.pressureTokens
      if (used === undefined && limit !== undefined && limit > 0) {
        const measured = meter.measure(agent.session).totalTokens
        if (measured > 0) used = measured
      }
      if (used !== undefined && limit !== undefined && limit > 0) {
        const prev = this.state.contextUsage
        if (prev?.used !== used || prev.limit !== limit) this.set({ contextUsage: { used, limit } })
      }
    } catch {
      // Context meter is informational; transient replay errors never disrupt the conversation.
    }
  }

  private async command(line: string): Promise<'exit' | undefined> {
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
          '        ctrl+o expand/collapse details · shift+tab permission mode · ctrl+c clear / quit',
          `Mode:   subagents ${this.state.subagentsEnabled ? 'enabled' : 'disabled (launch with zzx --subagents to enable)'}`,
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
      case 'skills': {
        const registry = this.ctx.get('skills')
        if (registry === undefined) {
          this.notice('info', 'Skill registry is not available.')
          return undefined
        }
        const list = await registry.list(this.agent === undefined ? {} : { scope: this.agent.ctx })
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
      case 'jobs': {
        const registry = this.ctx.get('jobs')
        if (registry === undefined || this.agent === undefined) {
          this.notice('info', 'No background jobs for this session.')
          return undefined
        }
        const list = registry.list(this.agent.session.id)
        if (list.length === 0) {
          this.notice('info', 'No background jobs for this session.')
          return undefined
        }
        const lines = list.map(job => `  [${job.status}] ${String(job.id)}  (${job.kind}) ${job.label}`)
        this.notice('info', `Background jobs (${list.length}):\n${lines.join('\n')}`)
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
      case 'mode': {
        const presets = this.ctx.get('permissionPresets')
        if (presets === undefined) return undefined
        const names = presets.catalog().options.map(option => option.name)
        if (rest[0] === undefined) {
          this.notice('info', `Mode: ${this.state.mode ?? 'unknown'}  (available: ${names.join(', ')})`)
        } else if (names.includes(rest[0])) {
          if (this.agent !== undefined) presets.set(this.agent.session, rest[0])
          this.set({ mode: rest[0] })
        } else {
          this.notice('error', `Unknown mode "${rest[0]}". Available: ${names.join(', ')}`)
        }
        return undefined
      }
      default:
        break
    }
    const registry = this.ctx.get('commands')
    if (registry === undefined) {
      this.notice('error', `Unknown command /${name}`)
      return undefined
    }
    // Commands such as /goal and /plan change the conversation's state, so they start one when needed.
    const agent = await this.ensureAgent()
    const execution = await registry.execute(agent, line, [], new AbortController().signal)
    if (execution === undefined) this.notice('error', `Unknown command /${name}`)
    else if (execution.result.kind === 'error') this.notice('error', execution.result.text)
    else if (execution.result.text !== undefined && execution.result.text !== '') this.notice('ok', execution.result.text)
    this.refreshWorkState()
    return undefined
  }

  private onEvent(event: SessionEvent, replay: boolean): void {
    switch (event.type) {
      case 'turn/start':
        if (!replay) {
          this.set({ busy: true, turnStartedAt: Date.now(), outputTokens: 0 })
          this.refreshWorkState()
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
        if (reasoning.trim() !== '') items.push({ kind: 'thinking', id: `e${this.viewEpoch}-r${event.seq}`, text: reasoning })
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
          this.push({
            kind: 'changes',
            id: `e${this.viewEpoch}-c${event.seq}`,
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
        this.set({ busy: false, turnStartedAt: null, stream: null })
        this.syncInbox()
        this.refreshContextUsage()
        this.refreshWorkState()
        if (reason.kind === 'error') this.notice('error', `${reason.error.code}: ${reason.error.message}`)
        else if (reason.kind !== 'completed') this.notice('warn', 'Interrupted')
        return
      }
      default:
        if (!replay && (event.type.startsWith('compaction/') || event.type.startsWith('surface/'))) {
          this.refreshContextUsage()
        }
        if (!replay && (event.type.startsWith('plan/') || event.type.startsWith('goal/'))) {
          this.refreshWorkState()
        }
        return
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
      this.emit()
      return
    }
    if (this.notifyScheduled) return
    this.notifyScheduled = true
    setTimeout(() => {
      this.notifyScheduled = false
      this.emit()
    }, 16)
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}
