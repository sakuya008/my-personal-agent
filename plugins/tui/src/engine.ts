/**
 * TUI engine: owns the driven Agent and projects its committed Session events and live Assistant
 * frames into an immutable view state that the Ink components subscribe to. It also answers
 * approval requests for its own Agent, switches permission presets, runs slash commands, and
 * resumes stored Sessions.
 * @module @deepseek-ai/dsh-tui/engine
 */

import { randomUUID } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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

/** A pending approval question shown in place of the input box. */
export interface PendingApproval {
  readonly toolName: string
  readonly reason: string | undefined
}

/** Questions from the agent (plan review, ask_user_question) shown in place of the input box. */
export interface PendingQuestion {
  readonly items: readonly AskUserQuestionItem[]
}

/** A stored Session offered by the resume picker. */
export interface ResumeChoice {
  readonly id: string
  readonly title: string
  readonly createdAt: number
}

/** Command offered by the slash completion menu. */
export interface CommandChoice {
  readonly name: string
  readonly description: string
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
  readonly approval: PendingApproval | null
  readonly resumeChoices: readonly ResumeChoice[] | null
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
  { name: 'help', description: 'Show commands and keys' },
  { name: 'model', description: 'Switch model and reasoning effort (/model)' },
  { name: 'file', description: 'Attach file(s) or paste clipboard image (/file <path>)' },
  { name: 'copy', description: 'Copy latest reply or code block (/copy [code])' },
  { name: 'export', description: 'Export conversation to Markdown (/export [path])' },
  { name: 'skills', description: 'List installed skills available to the agent' },
  { name: 'jobs', description: 'Show background jobs for this session' },
  { name: 'steer', description: 'Steer the running agent immediately (/steer <msg>)' },
  { name: 'queue', description: 'Queue a follow-up or clear queued items (/queue clear)' },
  { name: 'new', description: 'Start a new conversation' },
  { name: 'resume', description: 'Resume a conversation from this directory' },
  { name: 'mode', description: 'Show or set the permission mode' },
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
  private readonly disposers: (() => void)[] = []

  /**
   * @param ctx - plugin context carrying the core services.
   * @param cwd - working directory recorded for new Sessions.
   * @param commandCache - file remembering the registry's commands for menus shown before a Session exists.
   */
  constructor(private readonly ctx: Context, cwd: string, private readonly commandCache: string) {
    const selection = ctx.get('agentDefaultModel')?.currentSelection()
    const dshHome = ctx.get('profileContext')?.home ?? dirname(commandCache)
    this.state = {
      done: [{ kind: 'header', id: 'header' }],
      live: [],
      stream: null,
      busy: false,
      turnStartedAt: null,
      outputTokens: 0,
      approval: null,
      resumeChoices: null,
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
    else await this.resume(resumeId)
  }

  /**
   * Start a fresh Session.
   * @param announce - whether to print a divider in the transcript.
   */
  async newSession(announce = true): Promise<void> {
    if (this.agent !== undefined && this.agent.status === 'running') this.agent.cancel({ kind: 'user' })
    // The Session is created with the first message, so an unused screen leaves no empty conversation.
    this.agent = undefined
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
   * Resume a stored Session and replay its transcript.
   * @param id - Session id.
   */
  async resume(id: string): Promise<void> {
    const agents = this.ctx.get('agents')
    if (agents === undefined) throw new Error('the agents service is not available')
    const sessionId = brandString<SessionId>(id)
    const live = agents.get(sessionId)
    const agent = live ?? (await agents.resume({
      resumeSessionId: sessionId,
      agentOptions: this.agentOptions(),
      setup: (agentCtx) => { installModelSelection(agentCtx) },
    })).agent
    this.adopt(agent)
    this.notice('info', `Resumed ${id}`)
    for (const event of agent.session.snapshotEvents()) this.onEvent(event, true)
    // Calls whose results never arrived belonged to an interrupted turn.
    const open = this.state.live.map(item => item.kind === 'tool' ? { ...item, status: 'interrupted' as const } : item)
    this.set({ done: [...this.state.done, ...open], live: [], stream: null, busy: agent.status === 'running' })
    this.syncInbox()
    this.refreshContextUsage()
    this.refreshWorkState()
  }

  /** Stored Sessions recorded in the working directory, newest first. */
  async listResumable(): Promise<ResumeChoice[]> {
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) return []
    const records = await query.listSessions()
    const own = records
      .filter(record => record.header.cwd === this.state.cwd && record.header.origin !== 'subagent'
        && record.header.id !== this.agent?.id)
      .sort((a, b) => b.header.createdAt - a.header.createdAt)
      .slice(0, 20)
    const titled = await Promise.all(own.map(async record => ({
      id: record.header.id,
      createdAt: record.header.createdAt,
      title: (await query.readTitle(record.header.id).catch(() => undefined))?.title,
    })))
    // A Session gets its title from the first prompt; untitled ones never held a conversation.
    return titled
      .flatMap((choice): ResumeChoice[] => choice.title === undefined || choice.title === ''
        ? []
        : [{ id: choice.id, createdAt: choice.createdAt, title: choice.title }])
      .slice(0, 12)
  }

  /** Open the resume picker. */
  async openResumePicker(): Promise<void> {
    const choices = await this.listResumable()
    if (choices.length === 0) {
      this.notice('info', 'No earlier conversation in this directory.')
      return
    }
    this.set({ resumeChoices: choices })
  }

  /**
   * Close the resume picker, optionally resuming the chosen Session.
   * @param id - chosen Session id, or undefined to dismiss.
   */
  async pickResume(id: string | undefined): Promise<void> {
    this.set({ resumeChoices: null })
    if (id !== undefined) await this.resume(id)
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
          'Keys:   enter send · \\ + enter newline · ↑/↓ history · esc interrupt · ctrl+o expand/collapse details',
          '        shift+tab permission mode · ctrl+c clear / quit',
          `Mode:   subagents ${this.state.subagentsEnabled ? 'enabled' : 'disabled (launch with zzx --subagents to enable)'}`,
        ].join('\n'))
        return undefined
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
      case 'resume':
        if (rest[0] !== undefined) await this.resume(rest[0])
        else await this.openResumePicker()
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
          this.push({ kind: 'user', id: `u${event.seq}`, text, ...(attachments.length > 0 ? { attachments } : {}) })
        }
        return
      }
      case 'assistant/message': {
        const content = event.data.message.content
        const reasoning = textOf(content, 'reasoning')
        const text = textOf(content)
        const items: Item[] = []
        if (reasoning.trim() !== '') items.push({ kind: 'thinking', id: `r${event.seq}`, text: reasoning })
        if (text.trim() !== '') items.push({ kind: 'assistant', id: `a${event.seq}`, text })
        this.set({ done: [...this.state.done, ...items], stream: null })
        if (!replay) this.refreshContextUsage()
        return
      }
      case 'tool/call':
        this.set({
          live: [...this.state.live, {
            kind: 'tool',
            id: event.data.callId,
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
        const call = this.state.live.find(item => item.id === message.toolCallId)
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
            id: `c${event.seq}`,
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
