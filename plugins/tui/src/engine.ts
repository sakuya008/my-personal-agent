/**
 * TUI engine: owns the driven Agent and projects its committed Session events and live Assistant
 * frames into an immutable view state that the Ink components subscribe to. It also answers
 * approval requests for its own Agent, switches permission presets, runs slash commands, and
 * resumes stored Sessions.
 * @module @deepseek-ai/dsh-tui/engine
 */

import { randomUUID } from 'node:crypto'
import { createReadStream, readFileSync, writeFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { installModelSelection, type Agent, type AgentOptions } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-fs'
import { createUserMessage, type ContentBlock } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { UserQuestionError, type AskUserQuestionAnswerItem, type AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import {
  formatBytes,
  readClipboard,
  resolvePathToken,
  splitPathTokens,
  stageLocalFile,
  type PendingAttachment,
} from './attachments.ts'

/** One compact attachment badge shown on a committed user message. */
export interface UserAttachmentBadge {
  readonly kind: 'image' | 'file'
  readonly label: string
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
  readonly question: PendingQuestion | null
  readonly pendingAttachments: readonly PendingAttachment[]
  readonly mode: string | null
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
  { name: 'file', description: 'Attach file(s) or paste clipboard image (/file <path>)' },
  { name: 'new', description: 'Start a new conversation' },
  { name: 'resume', description: 'Resume a conversation from this directory' },
  { name: 'mode', description: 'Show or set the permission mode' },
  { name: 'model', description: 'Show the current model' },
  { name: 'exit', description: 'Quit' },
]

/** Longest tool output tail kept in a transcript entry. */
const OUTPUT_LINES = 3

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

/** Drives one Agent at a time and publishes the view state. */
export class TuiEngine {
  private state: TuiState
  private readonly listeners = new Set<() => void>()
  private agent: Agent | undefined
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
    this.state = {
      done: [{ kind: 'header', id: 'header' }],
      live: [],
      stream: null,
      busy: false,
      turnStartedAt: null,
      outputTokens: 0,
      approval: null,
      resumeChoices: null,
      question: null,
      pendingAttachments: [],
      mode: null,
      model: selection?.model ?? 'no model',
      effort: selection?.reasoningEffort,
      sessionId: '',
      cwd,
    }
    this.disposers.push(
      ctx.on('session/event', (session, event) => {
        if (this.agent !== undefined && session === this.agent.session) this.onEvent(event, false)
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
    this.set({ sessionId: '', busy: false, live: [], stream: null, pendingAttachments: [], mode: this.state.mode ?? this.defaultMode() })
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

  /**
   * Submit one prompt line: a slash command or a user message (with any staged attachments).
   * @param text - submitted text.
   * @returns `'exit'` when the user asked to quit.
   */
  async submit(text: string): Promise<'exit' | undefined> {
    const trimmed = text.trim()
    if (trimmed.startsWith('/')) return await this.command(trimmed)
    const pending = this.state.pendingAttachments
    if (trimmed === '' && pending.length === 0) return undefined
    const agent = await this.ensureAgent()
    if (pending.length === 0) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: trimmed }], source: { kind: 'user' } }))
      return undefined
    }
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
    const content: ContentBlock[] = []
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
    agent.followup(createUserMessage({ content, source: { kind: 'user' } }))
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
    const selection = this.ctx.get('agentDefaultModel')?.currentSelection()
    if (selection === undefined) throw new Error('no default model is configured')
    return { ...selection }
  }

  private adopt(agent: Agent): void {
    this.agent = agent
    const current = agent.model.current()
    const presets = this.ctx.get('permissionPresets')
    this.set({
      sessionId: agent.id,
      model: current?.model ?? this.state.model,
      effort: current?.reasoningEffort ?? this.state.effort,
      mode: presets?.current(agent.session) ?? null,
      busy: agent.status === 'running',
      live: [],
      stream: null,
    })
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
          'Attach: ctrl+v / alt+v paste clipboard image or file · drag & drop files into terminal',
          '        /file <path...> attach file(s) · /file clear remove all · backspace on empty removes last',
          'Keys:   enter send · \\ + enter newline · ↑/↓ history · esc interrupt',
          '        shift+tab permission mode · ctrl+c clear / quit',
        ].join('\n'))
        return undefined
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
      case 'model':
        this.notice('info', `Model: ${this.state.model}${this.state.effort === undefined ? '' : ` · ${this.state.effort}`}\nChange the default in the web UI settings (Models).`)
        return undefined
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
    return undefined
  }

  private onEvent(event: SessionEvent, replay: boolean): void {
    switch (event.type) {
      case 'turn/start':
        if (!replay) this.set({ busy: true, turnStartedAt: Date.now(), outputTokens: 0 })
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
          }],
        })
        return
      case 'tool/result': {
        if (event.surfaceOp !== 'append') return
        const message = event.data.message
        const call = this.state.live.find(item => item.id === message.toolCallId)
        if (call === undefined || call.kind !== 'tool') return
        const finished: Item = {
          ...call,
          status: message.isError === true ? 'error' : 'ok',
          output: outputTail(textOf(message.content)),
        }
        this.set({
          done: [...this.state.done, finished],
          live: this.state.live.filter(item => item.id !== call.id),
        })
        return
      }
      case 'turn/end': {
        if (replay) return
        const reason = event.data.reason
        this.set({ busy: false, turnStartedAt: null, stream: null })
        if (reason.kind === 'error') this.notice('error', `${reason.error.code}: ${reason.error.message}`)
        else if (reason.kind !== 'completed') this.notice('warn', 'Interrupted')
        return
      }
      default:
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
    }, 33)
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}
