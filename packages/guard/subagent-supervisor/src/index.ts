/**
 * Subagent supervisor: holds back `wait_agent` while the parent has
 * independent work, wakes a waiting parent when a child runs long, and asks
 * the parent to verify a finished child's output. Every field except
 * `idleTools` is volatile, so the Plugins page edits apply without a reload.
 * Behavior and configuration live in the package README.
 * @module @deepseek-ai/dsh-subagent-supervisor
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-team'
import type {} from '@deepseek-ai/dsh-compaction/types'
import type {} from '@deepseek-ai/dsh-subagent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, ContextFormed } from '@deepseek-ai/dsh-llm'
import type { PostToolDecision, PreToolDecision, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { DEFAULT_IDLE_TOOLS, SUPERVISOR_DEFAULTS, type SupervisorSettings } from './fields.ts'
import { SupervisorCore, type BoardCapacity, type BoardTask, type SupervisorNotice } from './supervisor.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'subagent-supervisor': { kind: 'subagent-supervisor' } & ContextFormed
  }
}

export { SUPERVISOR_NAMESPACE, SUPERVISOR_DEFAULTS, DEFAULT_IDLE_TOOLS } from './fields.ts'
export type { SupervisorSettings } from './fields.ts'
export { SupervisorCore, formatDuration } from './supervisor.ts'
export type { BoardCapacity, BoardTask, ChildRun, ChildStart, SupervisorNotice, SupervisorPorts, WaitVerdict } from './supervisor.ts'

export const name = 'subagent-supervisor'

/** Plugin config; see {@link SupervisorSettings} for the meaning of each volatile field. */
export interface Config {
  enabled: Volatile<boolean>
  waitGuard: Volatile<boolean>
  maxNudgesPerChild: Volatile<number>
  maxBoardDenials: Volatile<number>
  watchdog: Volatile<boolean>
  childCheckIntervalMs: Volatile<number>
  maxChildStepsWarn: Volatile<number>
  maxChildCompactionsWarn: Volatile<number>
  maxWatchdogAlertsPerChild: Volatile<number>
  enableReviewReminder: Volatile<boolean>
  minOutputChars: Volatile<number>
  busyMode: Volatile<boolean>
  busyWaitSliceMs: Volatile<number>
  busyMaxHolds: Volatile<number>
  /** Tool-name `*` patterns whose calls do not count as the parent's own work. */
  idleTools: string[]
}

const count = (fallback: number) => z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).default(fallback).volatile()
const flag = (fallback: boolean) => z.boolean().default(fallback).volatile()

export const Config = z.object({
  enabled: flag(SUPERVISOR_DEFAULTS.enabled),
  waitGuard: flag(SUPERVISOR_DEFAULTS.waitGuard),
  maxNudgesPerChild: count(SUPERVISOR_DEFAULTS.maxNudgesPerChild),
  maxBoardDenials: count(SUPERVISOR_DEFAULTS.maxBoardDenials),
  watchdog: flag(SUPERVISOR_DEFAULTS.watchdog),
  childCheckIntervalMs: count(SUPERVISOR_DEFAULTS.childCheckIntervalMs),
  maxChildStepsWarn: count(SUPERVISOR_DEFAULTS.maxChildStepsWarn),
  maxChildCompactionsWarn: count(SUPERVISOR_DEFAULTS.maxChildCompactionsWarn),
  maxWatchdogAlertsPerChild: count(SUPERVISOR_DEFAULTS.maxWatchdogAlertsPerChild),
  enableReviewReminder: flag(SUPERVISOR_DEFAULTS.enableReviewReminder),
  minOutputChars: count(SUPERVISOR_DEFAULTS.minOutputChars),
  busyMode: flag(SUPERVISOR_DEFAULTS.busyMode),
  busyWaitSliceMs: count(SUPERVISOR_DEFAULTS.busyWaitSliceMs),
  busyMaxHolds: count(SUPERVISOR_DEFAULTS.busyMaxHolds),
  idleTools: z.array(z.string()).default([...DEFAULT_IDLE_TOOLS]),
})

/** Longest pause between watchdog checks. */
const MAX_TICK_MS = 15_000
/** Shortest pause between watchdog checks. */
const MIN_TICK_MS = 10

/** Compile one `*`-wildcard pattern to an anchored RegExp; other characters match literally. */
function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[|\\{}()[\]^$+?.]/g, String.raw`\$&`)
  return new RegExp(`^${escaped.replaceAll('*', '.*')}$`)
}

/** Read the current snapshot of every volatile field. */
function readSettings(config: Config): SupervisorSettings {
  return {
    enabled: config.enabled.get(),
    waitGuard: config.waitGuard.get(),
    maxNudgesPerChild: config.maxNudgesPerChild.get(),
    maxBoardDenials: config.maxBoardDenials.get(),
    watchdog: config.watchdog.get(),
    childCheckIntervalMs: config.childCheckIntervalMs.get(),
    maxChildStepsWarn: config.maxChildStepsWarn.get(),
    maxChildCompactionsWarn: config.maxChildCompactionsWarn.get(),
    maxWatchdogAlertsPerChild: config.maxWatchdogAlertsPerChild.get(),
    enableReviewReminder: config.enableReviewReminder.get(),
    minOutputChars: config.minOutputChars.get(),
    busyMode: config.busyMode.get(),
    busyWaitSliceMs: config.busyWaitSliceMs.get(),
    busyMaxHolds: config.busyMaxHolds.get(),
  }
}

/** Join the text blocks of a child's final assistant output. */
function outputText(blocks: readonly ContentBlock[] | undefined): string {
  return (blocks ?? []).map(block => block.type === 'text' ? block.text : '').join('\n')
}

/** Pause between timer checks: a quarter of the shortest active interval, bounded. */
function tickMs(settings: SupervisorSettings): number {
  const intervals = [
    settings.watchdog ? settings.childCheckIntervalMs : 0,
    settings.busyMode ? settings.busyWaitSliceMs : 0,
  ].filter(interval => interval > 0)
  if (intervals.length === 0) return MAX_TICK_MS
  return Math.min(MAX_TICK_MS, Math.max(MIN_TICK_MS, Math.floor(Math.min(...intervals) / 4)))
}

/** Whether a spawn result is the subagent runtime refusing for lack of free slots. */
function isCapacityRefusal(result: Readonly<ToolExecutionResult>): boolean {
  if (!result.isError) return false
  return result.content.some(block => block.type === 'text' && block.text.includes('subagent limit reached'))
}

/** Spawning tools whose capacity refusals full-effort mode annotates. */
const SPAWN_TOOLS = new Set(['subagent', 'subagent_fork'])

/**
 * Install the supervisor's listeners and watchdog timer.
 * @param ctx - plugin context; listeners and the timer are disposed with it.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const idlePatterns = config.idleTools.map(wildcardToRegExp)
  const settings = (): SupervisorSettings => readSettings(config)

  const liveAgent = (id: string) => ctx.get('agents')?.get(id as never)

  const core = new SupervisorCore({
    now: () => Date.now(),
    settings,
    board: (parentId): readonly BoardTask[] | undefined => {
      const teams = ctx.get('agentTeams')
      const agent = liveAgent(parentId)
      if (teams === undefined || agent === undefined) return undefined
      try {
        if (!teams.isEnabled(agent)) return undefined
        return teams.listTasks(agent).filter(task => task.status !== 'deleted')
      } catch (error: unknown) {
        ctx.logger.debug(`subagent-supervisor: task board unreadable for ${parentId}: ${String(error)}`)
        return undefined
      }
    },
    running: parentId => liveAgent(parentId)?.status === 'running',
    capacity: (parentId): BoardCapacity | undefined => {
      const subagents = ctx.get('subagents')
      const agent = liveAgent(parentId)
      if (subagents === undefined || agent === undefined) return undefined
      try {
        return subagents.capacityOf(agent)
      } catch (error: unknown) {
        ctx.logger.debug(`subagent-supervisor: capacity unreadable for ${parentId}: ${String(error)}`)
        return undefined
      }
    },
  })

  const labelOf = (childId: string): string => {
    const subagents = ctx.get('subagents')
    const child = liveAgent(childId)
    if (subagents === undefined || child === undefined) return childId
    try {
      return subagents.namesOf(child).self
    } catch (error: unknown) {
      ctx.logger.debug(`subagent-supervisor: no name for ${childId}: ${String(error)}`)
      return childId
    }
  }

  // inject() inserts into the next step without starting a turn; the insertion
  // still ends an executing wait_agent, which listens for agent/inbox/inserted.
  const deliver = (notice: SupervisorNotice): void => {
    const agent = liveAgent(notice.parentId)
    if (agent === undefined) return
    try {
      agent.inject(createUserMessage({
        content: [{ type: 'text', text: notice.text }],
        source: { kind: 'subagent-supervisor', form: 'notice', summary: notice.summary },
      }))
    } catch (error: unknown) {
      ctx.logger.warn(`subagent-supervisor: notice not delivered to ${notice.parentId}: ${String(error)}`)
    }
  }

  let timer: ReturnType<typeof setInterval> | undefined
  let timerPeriod = 0
  const stopTimer = (): void => {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
  }
  const syncTimer = (): void => {
    const current = settings()
    if (!core.active || !current.enabled || !(current.watchdog || current.busyMode)) {
      stopTimer()
      return
    }
    const period = tickMs(current)
    if (timer !== undefined && period === timerPeriod) return
    stopTimer()
    timerPeriod = period
    timer = setInterval(() => {
      for (const notice of core.tick()) deliver(notice)
      syncTimer()
    }, period)
    timer.unref()
  }
  ctx.effect(() => stopTimer, 'subagent-supervisor: watchdog timer')

  ctx.on('subagent/start', (info) => {
    core.childStarted({ runId: info.runId, childId: info.id, parentId: info.parentSessionId, label: labelOf(info.id) })
    syncTimer()
  })

  ctx.on('subagent/end', (info) => {
    const run = core.childEnded(info.runId, info.parentSessionId)
    syncTimer()
    if (run === undefined) return
    const reminder = core.reviewReminder(run, info.stopReason, outputText(info.lastAssistantMessage))
    if (reminder !== undefined) deliver(reminder)
  })

  ctx.on('agent/pre-step', ({ agent }, next): Promise<PreStepDecision> => {
    core.agentStepped(agent.id)
    return next()
  })

  ctx.on('session/event', (session, event) => {
    if (event.type === 'compaction/end' && event.data.error === undefined) core.sessionCompacted(session.id)
  })

  // Admitted wait call ids per agent, so a denied call's post-execute does not
  // end a wait that never began; an idle agent has no wait left in flight.
  const admitted = new Map<string, Set<string>>()

  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return
    admitted.delete(agent.id)
    core.agentIdle(agent.id)
  })

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    if (exec.agent === undefined || exec.name !== 'wait_agent') return next()
    const verdict = core.evaluateWait(exec.agent.id)
    if (verdict.kind === 'deny') return { kind: 'deny', reason: verdict.reason }
    const decision = await next()
    if (decision.kind === 'allow') {
      const calls = admitted.get(exec.agent.id) ?? new Set<string>()
      calls.add(exec.callId)
      admitted.set(exec.agent.id, calls)
      core.waitStarted(exec.agent.id)
    }
    return decision
  })

  ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    if (exec.agent !== undefined && SPAWN_TOOLS.has(exec.name) && isCapacityRefusal(result)) {
      const note = core.capacityRefusalNote(exec.agent.id)
      if (note !== undefined) {
        const decision = await next()
        // Leave another policy's block or replacement alone.
        if (decision.kind !== 'accept' || decision.content !== undefined || Object.hasOwn(decision, 'value')) return decision
        const content: ContentBlock[] = [...result.content, { type: 'text', text: note }]
        return decision.additionalContexts === undefined
          ? { kind: 'accept', content }
          : { kind: 'accept', content, additionalContexts: decision.additionalContexts }
      }
    }
    if (exec.agent !== undefined) {
      if (exec.name === 'wait_agent') {
        const calls = admitted.get(exec.agent.id)
        if (calls?.delete(exec.callId) === true) {
          if (calls.size === 0) admitted.delete(exec.agent.id)
          core.waitEnded(exec.agent.id)
        }
      } else if (!idlePatterns.some(pattern => pattern.test(exec.name))) {
        core.workDone(exec.agent.id)
      }
    }
    return next()
  })
}
