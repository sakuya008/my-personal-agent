/**
 * Per-parent bookkeeping and decisions of the subagent supervisor. The class
 * holds no timers and subscribes to nothing: the plugin feeds it lifecycle
 * facts and delivers what it returns, so every decision is testable without a
 * runtime.
 * @module @deepseek-ai/dsh-subagent-supervisor/supervisor
 */

import type { SupervisorSettings } from './fields.ts'

/** One task of the parent's shared task board, as the supervisor reads it. */
export interface BoardTask {
  readonly id: string
  readonly subject: string
  readonly status: string
  readonly ready: boolean
  readonly ownerId?: string
}

/** Occupied and configured subagent slots of the parent's tree. */
export interface BoardCapacity {
  readonly running: number
  readonly limit: number
}

/** Runtime facts the supervisor reads when it decides. */
export interface SupervisorPorts {
  /** Current time in milliseconds. */
  now(): number
  /** Current resolved settings; read on every decision so live edits apply at once. */
  settings(): SupervisorSettings
  /**
   * Shared task board of a parent.
   * @param parentId - the parent agent's id.
   * @returns the non-deleted tasks, or undefined when the parent's tree has no enabled board.
   */
  board(parentId: string): readonly BoardTask[] | undefined
  /**
   * Subagent capacity of a parent's tree.
   * @param parentId - the parent agent's id.
   * @returns the slots, or undefined when the subagent runtime cannot report them.
   */
  capacity(parentId: string): BoardCapacity | undefined
  /**
   * Whether a parent is in the middle of a turn.
   * @param parentId - the parent agent's id.
   * @returns true while the agent runs, false when it is idle or gone.
   */
  running(parentId: string): boolean
}

/** A child run reported by `subagent/start`. */
export interface ChildStart {
  readonly runId: string
  readonly childId: string
  readonly parentId: string
  /** Model-facing name of the child, or its id when unnamed. */
  readonly label: string
}

/** Progress counters of one running child. */
export interface ChildRun extends ChildStart {
  readonly startedAt: number
  steps: number
  compactions: number
  /** Held waits charged to this run in task-board-less mode. */
  nudges: number
  /** Watchdog reports sent for this run. */
  alerts: number
  /** Multiples of the check interval already reported. */
  intervalsReported: number
  stepsReported: boolean
  compactionsReported: boolean
}

/** Verdict on one `wait_agent` call. */
export type WaitVerdict =
  | { readonly kind: 'allow' }
  | { readonly kind: 'deny'; readonly mode: 'board' | 'guard' | 'busy'; readonly reason: string }

/** One message the plugin delivers to a parent. */
export interface SupervisorNotice {
  readonly parentId: string
  readonly text: string
  /** One-line row label of the notice. */
  readonly summary: string
}

interface ParentState {
  readonly runs: Map<string, ChildRun>
  /** Calls of `wait_agent` currently executing. */
  waiting: number
  /** Sequence numbers ordering starts, finished waits, and the parent's own work. */
  lastStartSeq: number
  lastWaitEndSeq: number
  lastWorkSeq: number
  /** Consecutive held waits in task-board mode. */
  boardDenials: number
  /** Full-effort mode: consecutive held idle waits since the parent last worked or started a child. */
  busyHolds: number
  /** Full-effort mode: the parent used up its holds without working, so its waits pass unheld. */
  conceded: boolean
  /** Full-effort mode: "find work" notices since the parent last worked or started a child; each doubles the next slice. */
  idleSlices: number
  /** When the oldest in-flight wait began. */
  waitStartedAt: number
  /** Full-effort mode: the in-flight wait already received its "find work" notice. */
  sliced: boolean
}

/** Kinds of parallel work full-effort mode suggests, in priority order. */
const BUSY_WORK_IDEAS = 'Do real work now, without touching files a running subagent is writing: '
  + 'take over a brief you planned to hand to a later subagent (or a slice of it), '
  + 'verify and fix outputs that already finished, prepare the next phase (scripts, merge and build steps, the outline of the final deliverable), '
  + 'or research a separate sub-question. Do not invent busywork that does not move the task forward.'

/** Most claimable tasks listed in one held-wait reason. */
const LISTED_TASKS = 8

/**
 * Render a duration for model-facing text.
 * @param ms - elapsed milliseconds.
 * @returns `1h 02m`, `3m 07s`, or `42s`.
 */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`
  return `${seconds}s`
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

/** Tracks running children per parent and decides waits, watchdog reports, and review reminders. */
export class SupervisorCore {
  private readonly parents = new Map<string, ParentState>()
  private readonly runsByChild = new Map<string, ChildRun>()
  private seq = 0

  /** @param ports - runtime facts read at decision time. */
  constructor(private readonly ports: SupervisorPorts) {}

  /** Whether any child run is being tracked. */
  get active(): boolean {
    return this.runsByChild.size > 0
  }

  /**
   * Record a started child run.
   * @param start - run identity and its parent.
   */
  childStarted(start: ChildStart): void {
    const state = this.ensure(start.parentId)
    const run: ChildRun = {
      ...start,
      startedAt: this.ports.now(),
      steps: 0,
      compactions: 0,
      nudges: 0,
      alerts: 0,
      intervalsReported: 0,
      stepsReported: false,
      compactionsReported: false,
    }
    state.runs.set(start.runId, run)
    this.runsByChild.set(start.childId, run)
    state.lastStartSeq = ++this.seq
    state.boardDenials = 0
    state.busyHolds = 0
    state.conceded = false
    state.idleSlices = 0
  }

  /**
   * Forget a settled child run.
   * @param runId - the run's id from `subagent/end`.
   * @param parentId - the run's direct parent.
   * @returns the run's final counters, or undefined for a run never seen starting.
   */
  childEnded(runId: string, parentId: string): ChildRun | undefined {
    const state = this.parents.get(parentId)
    const run = state?.runs.get(runId)
    if (state === undefined || run === undefined) return undefined
    state.runs.delete(runId)
    if (this.runsByChild.get(run.childId) === run) this.runsByChild.delete(run.childId)
    this.prune(parentId, state)
    return run
  }

  /**
   * Count one model step of an agent; agents that are not tracked children are ignored.
   * @param agentId - the stepping agent's id.
   */
  agentStepped(agentId: string): void {
    const run = this.runsByChild.get(agentId)
    if (run !== undefined) run.steps += 1
  }

  /**
   * Count one finished context compaction of an agent's session.
   * @param sessionId - the compacted session's id.
   */
  sessionCompacted(sessionId: string): void {
    const run = this.runsByChild.get(sessionId)
    if (run !== undefined) run.compactions += 1
  }

  /**
   * Record that a parent finished a tool call that counts as its own work.
   * @param parentId - the calling agent's id.
   */
  workDone(parentId: string): void {
    const state = this.parents.get(parentId)
    if (state === undefined) return
    state.lastWorkSeq = ++this.seq
    state.boardDenials = 0
    state.busyHolds = 0
    state.conceded = false
    state.idleSlices = 0
  }

  /**
   * Record that an admitted `wait_agent` call began executing.
   * @param parentId - the waiting agent's id.
   */
  waitStarted(parentId: string): void {
    const state = this.ensure(parentId)
    if (state.waiting === 0) {
      state.waitStartedAt = this.ports.now()
      state.sliced = false
    }
    state.waiting += 1
  }

  /**
   * Record that a `wait_agent` call settled.
   * @param parentId - the waiting agent's id.
   */
  waitEnded(parentId: string): void {
    const state = this.parents.get(parentId)
    if (state === undefined || state.waiting === 0) return
    state.waiting -= 1
    state.lastWaitEndSeq = ++this.seq
    this.prune(parentId, state)
  }

  /**
   * Clear every in-flight wait of an agent that went idle.
   * @param parentId - the idle agent's id.
   */
  agentIdle(parentId: string): void {
    const state = this.parents.get(parentId)
    if (state === undefined || state.waiting === 0) return
    state.waiting = 0
    state.lastWaitEndSeq = ++this.seq
    this.prune(parentId, state)
  }

  /**
   * Whether a parent has a `wait_agent` call executing.
   * @param parentId - the agent's id.
   * @returns true while at least one wait is in flight.
   */
  isWaiting(parentId: string): boolean {
    return (this.parents.get(parentId)?.waiting ?? 0) > 0
  }

  /**
   * Decide one `wait_agent` call and charge a held wait to the counters.
   * With an enabled task board the call is held while an unowned ready
   * pending task exists, up to `maxBoardDenials` holds in a row; without one
   * it is held when the parent did no work since its children started or its
   * last wait, up to `maxNudgesPerChild` holds per running child. In
   * full-effort mode that per-child budget is replaced by `busyMaxHolds`
   * holds in a row, renewed by every start and every finished wait; once
   * they are used up, waits pass until the parent works or starts a child.
   * A task board with nothing claimable falls through to the same check.
   * @param parentId - the calling agent's id.
   * @returns allow, or deny with the model-facing reason.
   */
  evaluateWait(parentId: string): WaitVerdict {
    const settings = this.ports.settings()
    const state = this.parents.get(parentId)
    if (!settings.enabled || !(settings.waitGuard || settings.busyMode) || state === undefined || state.runs.size === 0) return { kind: 'allow' }
    const runs = [...state.runs.values()]
    const tasks = this.ports.board(parentId)
    if (tasks !== undefined) {
      const claimable = tasks.filter(task => task.status === 'pending' && task.ready && task.ownerId === undefined)
      if (claimable.length > 0 && state.boardDenials < settings.maxBoardDenials) {
        state.boardDenials += 1
        return { kind: 'deny', mode: 'board', reason: this.boardReason(parentId, claimable, runs, state.boardDenials, settings.maxBoardDenials) }
      }
      if (!settings.busyMode) return { kind: 'allow' }
    }
    if (state.lastWorkSeq > Math.max(state.lastStartSeq, state.lastWaitEndSeq)) return { kind: 'allow' }
    if (settings.busyMode) {
      if (state.busyHolds >= settings.busyMaxHolds) {
        state.conceded = true
        return { kind: 'allow' }
      }
      state.busyHolds += 1
      return { kind: 'deny', mode: 'busy', reason: this.busyReason(parentId, runs, state.busyHolds, settings.busyMaxHolds) }
    }
    const eligible = runs.filter(run => run.nudges < settings.maxNudgesPerChild)
    if (eligible.length === 0) return { kind: 'allow' }
    for (const run of eligible) run.nudges += 1
    return { kind: 'deny', mode: 'guard', reason: this.guardReason(parentId, runs) }
  }

  /**
   * Collect watchdog reports for children of waiting parents (in full-effort
   * mode, of every parent in the middle of a turn, since that mode keeps the
   * parent out of waits) and, in full-effort mode, "find work" notices for
   * waits that ran one slice, and mark them sent. The slice doubles with every notice since the parent
   * last worked or started a child, so a parent with nothing left to do is
   * checked at growing intervals instead of being left alone.
   * @returns one notice per reported child or sliced wait.
   */
  tick(): SupervisorNotice[] {
    const settings = this.ports.settings()
    if (!settings.enabled) return []
    const now = this.ports.now()
    const notices: SupervisorNotice[] = []
    for (const [parentId, state] of this.parents) {
      const waiting = state.waiting > 0
      if (!waiting && !(settings.busyMode && this.ports.running(parentId))) continue
      const slice = waiting ? this.busySlice(parentId, state, settings, now) : undefined
      if (slice !== undefined) notices.push(slice)
      if (!settings.watchdog) continue
      for (const run of state.runs.values()) {
        if (run.alerts >= settings.maxWatchdogAlertsPerChild) continue
        const reasons: string[] = []
        const elapsed = now - run.startedAt
        if (settings.childCheckIntervalMs > 0) {
          const intervals = Math.floor(elapsed / settings.childCheckIntervalMs)
          if (intervals > run.intervalsReported) {
            run.intervalsReported = intervals
            reasons.push(`it has been running for ${formatDuration(elapsed)}`)
          }
        }
        if (settings.maxChildStepsWarn > 0 && !run.stepsReported && run.steps >= settings.maxChildStepsWarn) {
          run.stepsReported = true
          reasons.push(`it has taken ${plural(run.steps, 'step')}`)
        }
        if (settings.maxChildCompactionsWarn > 0 && !run.compactionsReported && run.compactions >= settings.maxChildCompactionsWarn) {
          run.compactionsReported = true
          reasons.push(`its context was compacted ${plural(run.compactions, 'time')}`)
        }
        if (reasons.length === 0) continue
        run.alerts += 1
        notices.push({
          parentId,
          summary: `check on ${run.label}`,
          text: `Subagent supervisor check-in for ${run.label}: ${reasons.join('; ')} `
            + `(${this.progress(run, now)}). It may be looping or stuck. Before you wait again, spot-check its progress: `
            + 'inspect the files it should be producing, or ask it for a status with send_message. '
            + 'If it is spinning, stop it with interrupt_agent and take the work over or re-delegate with a narrower brief. '
            + `(check-in ${run.alerts}/${settings.maxWatchdogAlertsPerChild} for this subagent)`,
        })
      }
    }
    return notices
  }

  /**
   * Build the acceptance reminder for a settled child.
   * @param run - the child's final counters from {@link childEnded}.
   * @param stopReason - the terminal stop reason from `subagent/end`.
   * @param output - the child's final assistant text, empty when it produced none.
   * @returns the notice, or undefined when review reminders are off.
   */
  reviewReminder(run: ChildRun, stopReason: string, output: string): SupervisorNotice | undefined {
    const settings = this.ports.settings()
    if (!settings.enabled || !settings.enableReviewReminder) return undefined
    // Strong signs earn the full checklist; a short reply alone is often the status line a brief asked for.
    const strong: string[] = []
    const weak: string[] = []
    if (stopReason !== 'completed') strong.push(`it stopped with "${stopReason}" instead of completing`)
    const length = output.trim().length
    if (length === 0) strong.push('it returned no final text')
    else if (settings.minOutputChars > 0 && length < settings.minOutputChars) weak.push(`its final reply is only ${plural(length, 'character')}`)
    if (run.compactions > 0) strong.push(`its context was compacted ${plural(run.compactions, 'time')}, so it may have lost early instructions`)
    const flags = [...strong, ...weak]
    const head = `Subagent supervisor review gate: ${run.label} finished (${this.progress(run, this.ports.now())}). `
      + (flags.length > 0 ? `Warning signs: ${flags.join('; ')}. ` : '')
    const summary = `review ${run.label}${flags.length > 0 ? ' (warnings)' : ''}`
    if (strong.length === 0) {
      return {
        parentId: run.parentId,
        summary,
        text: `${head}Verify what it produced (open its files, check they are complete and in the required form) before you mark its task completed or use its result.`,
      }
    }
    return {
      parentId: run.parentId,
      summary,
      text: head
        + 'Before you mark its task completed or use its result in your answer, verify the substance of what it actually produced, not only that the output exists or parses:\n'
        + '- open the files it wrote or claims to have written; check they are non-empty and complete, with no truncation, "..." placeholders, or stub sections\n'
        + '- check the language and every section or field the brief required\n'
        + '- check it did the work instead of copying or truncating the source material\n'
        + 'If it falls short, send it back with specific corrections via send_message, or fix the gaps yourself.',
    }
  }

  /**
   * Model-facing addition to a spawn refused because every subagent slot is taken.
   * @param parentId - the spawning agent's id.
   * @returns the text to append in full-effort mode, otherwise undefined.
   */
  capacityRefusalNote(parentId: string): string | undefined {
    const settings = this.ports.settings()
    if (!settings.enabled || !settings.busyMode) return undefined
    const runs = [...(this.parents.get(parentId)?.runs.values() ?? [])]
    return 'Subagent supervisor (full-effort mode): every subagent slot is taken, so this brief did not start. '
      + 'Do not wait for a slot to free up: start on this brief yourself now, or on the part of it you can finish quickly, '
      + 'and hand the remainder to a subagent once a slot is free. Stay clear of files a running subagent is writing.'
      + (runs.length > 0 ? `\nRunning subagents:\n${this.runningLines(runs)}` : '')
  }

  private busySlice(parentId: string, state: ParentState, settings: SupervisorSettings, now: number): SupervisorNotice | undefined {
    if (!settings.busyMode || settings.busyWaitSliceMs <= 0 || state.runs.size === 0) return undefined
    if (state.sliced || now - state.waitStartedAt < settings.busyWaitSliceMs * 2 ** state.idleSlices) return undefined
    state.sliced = true
    state.idleSlices += 1
    const runs = [...state.runs.values()]
    return {
      parentId,
      summary: 'full-effort: find work',
      text: `Subagent supervisor (full-effort mode): you have been waiting for ${formatDuration(now - state.waitStartedAt)} `
        + `while ${plural(runs.length, 'subagent')} ${runs.length === 1 ? 'runs' : 'run'}.\n`
        + `Running subagents:\n${this.runningLines(runs)}\n`
        + this.capacityLine(parentId)
        + `${BUSY_WORK_IDEAS} `
        + (settings.busyMaxHolds > 0 && !state.conceded
          ? `A wait_agent call made before you do work of your own is held, up to ${plural(settings.busyMaxHolds, 'time')} in a row, so find work before you wait again.`
          : `If nothing independent is left, wait again: the next check comes after ${formatDuration(settings.busyWaitSliceMs * 2 ** state.idleSlices)}, `
            + 'and a subagent completion wakes you immediately.'),
    }
  }

  private busyReason(parentId: string, runs: readonly ChildRun[], held: number, limit: number): string {
    return `wait_agent was held by the subagent supervisor (full-effort mode): ${plural(runs.length, 'subagent')} ${runs.length === 1 ? 'is' : 'are'} still running `
      + 'and you have done no work of your own since your last wait or spawn. Full-effort mode keeps you working in parallel instead of waiting.\n'
      + `Running subagents:\n${this.runningLines(runs)}\n`
      + this.capacityLine(parentId)
      + `${BUSY_WORK_IDEAS} `
      + `If nothing independent is left, call wait_agent again (held ${held}/${limit} in a row; after that waits pass, with check-ins at growing intervals, until you work again).`
  }

  private progress(run: ChildRun, now: number): string {
    return `${formatDuration(now - run.startedAt)}, ${plural(run.steps, 'step')}, ${plural(run.compactions, 'compaction')}`
  }

  private runningLines(runs: readonly ChildRun[]): string {
    const now = this.ports.now()
    return runs.map(run => `- ${run.label} (${this.progress(run, now)})`).join('\n')
  }

  private capacityLine(parentId: string): string {
    const capacity = this.ports.capacity(parentId)
    return capacity === undefined ? '' : `Subagent slots in use: ${capacity.running}/${capacity.limit}.\n`
  }

  private boardReason(parentId: string, claimable: readonly BoardTask[], runs: readonly ChildRun[], held: number, limit: number): string {
    const listed = claimable.slice(0, LISTED_TASKS).map(task => `- ${task.id}: ${task.subject}`).join('\n')
    const more = claimable.length > LISTED_TASKS ? `\n- … and ${claimable.length - LISTED_TASKS} more` : ''
    return `wait_agent was held by the subagent supervisor: the shared task board has ${plural(claimable.length, 'ready unclaimed task')} while subagents are running.\n`
      + `Ready tasks:\n${listed}${more}\n`
      + `Running subagents:\n${this.runningLines(runs)}\n`
      + this.capacityLine(parentId)
      + 'Claim one of the ready tasks with team_task_update (action "claim") and work on it yourself now, without touching files a running subagent is writing. '
      + `wait_agent is allowed again once every remaining task is blocked by or assigned to running work (held ${held}/${limit} in a row).`
  }

  private guardReason(parentId: string, runs: readonly ChildRun[]): string {
    return `wait_agent was held by the subagent supervisor: ${plural(runs.length, 'subagent')} ${runs.length === 1 ? 'is' : 'are'} still running and you have done no work of your own since ${runs.length === 1 ? 'it' : 'they'} started.\n`
      + `Running subagents:\n${this.runningLines(runs)}\n`
      + this.capacityLine(parentId)
      + 'Before waiting, look for independent work you can do in parallel without touching files a subagent is writing: '
      + 'the next step of the plan, checking outputs that are already finished, drafting the outline of the final answer, or a separate sub-question. '
      + 'If there is nothing independent to do, call wait_agent again with a long timeout_ms such as 300000: it will be allowed, and a subagent completion wakes you immediately.'
  }

  private ensure(parentId: string): ParentState {
    let state = this.parents.get(parentId)
    if (state === undefined) {
      state = {
        runs: new Map(), waiting: 0, lastStartSeq: 0, lastWaitEndSeq: 0, lastWorkSeq: 0, boardDenials: 0,
        busyHolds: 0, conceded: false, idleSlices: 0, waitStartedAt: 0, sliced: false,
      }
      this.parents.set(parentId, state)
    }
    return state
  }

  private prune(parentId: string, state: ParentState): void {
    if (state.runs.size === 0 && state.waiting === 0) this.parents.delete(parentId)
  }
}
