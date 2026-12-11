/**
 * Settings shape shared by the Host plugin and its browser settings page. This
 * file imports nothing so both build faces can include it.
 * @module @deepseek-ai/dsh-subagent-supervisor/fields
 */

/** Profile entry id of the supervisor row, which is also its settings namespace. */
export const SUPERVISOR_NAMESPACE = 'subagent-supervisor'

/** Resolved values the supervisor reads on every decision. */
export interface SupervisorSettings {
  /** Master switch; off makes every hook a pass-through. */
  enabled: boolean
  /** Hold back `wait_agent` while independent work is available. */
  waitGuard: boolean
  /** Without a task board: held waits allowed per running child before waits pass. */
  maxNudgesPerChild: number
  /** With a task board: consecutive held waits before a wait passes anyway. */
  maxBoardDenials: number
  /** Wake a waiting parent when a child runs long, steps a lot, or compacts. */
  watchdog: boolean
  /** Running time after which, and at each multiple of which, the watchdog reports a child; 0 disables. */
  childCheckIntervalMs: number
  /** Step count at which the watchdog reports a child once; 0 disables. */
  maxChildStepsWarn: number
  /** Context compactions at which the watchdog reports a child once; 0 disables. */
  maxChildCompactionsWarn: number
  /** Watchdog reports per child run. */
  maxWatchdogAlertsPerChild: number
  /** Ask the parent to verify a finished child's output before accepting it. */
  enableReviewReminder: boolean
  /** A final reply shorter than this is flagged in the review reminder; 0 disables. */
  minOutputChars: number
  /**
   * Full-effort mode: keep the parent working instead of waiting. Idle waits are
   * held after every start and every finished wait (not once per child), long
   * waits are cut into slices that end with a "find work" notice, and a spawn
   * refused for lack of slots asks the parent to take the brief over itself.
   */
  busyMode: boolean
  /**
   * Full-effort mode: a wait lasting this long is ended with a "find work" notice; each notice since the
   * parent last worked or started a child doubles the next one; 0 disables slicing.
   */
  busyWaitSliceMs: number
  /** Full-effort mode: consecutive held idle waits before the parent's waits pass until it works again; 0 holds none. */
  busyMaxHolds: number
}

/** Boolean fields, in settings-page order. */
export const BOOLEAN_FIELDS = ['enabled', 'waitGuard', 'watchdog', 'enableReviewReminder', 'busyMode'] as const

/** Numeric fields with their smallest accepted value, in settings-page order. */
export const NUMBER_FIELDS = {
  maxNudgesPerChild: 0,
  maxBoardDenials: 0,
  childCheckIntervalMs: 0,
  maxChildStepsWarn: 0,
  maxChildCompactionsWarn: 0,
  maxWatchdogAlertsPerChild: 0,
  minOutputChars: 0,
  busyWaitSliceMs: 0,
  busyMaxHolds: 0,
} as const satisfies Partial<Record<keyof SupervisorSettings, number>>

/** Defaults applied when the profile sets nothing. */
export const SUPERVISOR_DEFAULTS: SupervisorSettings = {
  enabled: true,
  waitGuard: true,
  maxNudgesPerChild: 1,
  maxBoardDenials: 3,
  watchdog: true,
  childCheckIntervalMs: 600_000,
  maxChildStepsWarn: 60,
  maxChildCompactionsWarn: 1,
  maxWatchdogAlertsPerChild: 3,
  enableReviewReminder: true,
  minOutputChars: 30,
  busyMode: false,
  busyWaitSliceMs: 120_000,
  busyMaxHolds: 2,
}

/**
 * Tools whose calls do not count as the parent doing work of its own. The
 * spawning tools are listed because their call settles after `subagent/start`,
 * so counting them would excuse every wait that follows a spawn.
 */
export const DEFAULT_IDLE_TOOLS: readonly string[] = [
  'subagent',
  'subagent_fork',
  'wait_agent',
  'list_agents',
  'send_message',
  'list_subagent_models',
  'team_task_list',
  'team_task_get',
  'todo_write',
]
