/** Locale bundles for the subagent supervisor settings page. */

import type { SettingsFormLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BooleanField, NumberField } from './controller.ts'

/** Dictionary namespace owned by this page. */
export const NS = 'settings.subagentSupervisor'

/** Locale keys the page renders. */
export type SupervisorLocaleKey =
  | 'overridden' | 'reset' | 'readOnly' | 'unavailable' | 'save' | 'saving' | 'saveFailed'
  | 'description' | 'invalidCount'
  | 'sectionGeneral' | 'sectionWait' | 'sectionWatchdog' | 'sectionReview' | 'sectionBusy'
  | BooleanField | `${BooleanField}Hint`
  | NumberField | `${NumberField}Hint`

/** English copy. */
export const en: Record<SupervisorLocaleKey, string> = {
  overridden: 'Overridden',
  reset: 'Reset to default',
  readOnly: 'This deployment stores settings read-only.',
  unavailable: 'The subagent supervisor is not loaded, so it cannot be configured right now.',
  save: 'Save',
  saving: 'Saving…',
  saveFailed: 'The deployment did not accept these values. They are kept here so you can correct them.',
  description: 'Keep the lead agent working while subagents run, check on long-running subagents, and review finished subagent output.',
  invalidCount: 'Enter a whole number of 0 or more.',
  sectionGeneral: 'General',
  sectionWait: 'Wait guard',
  sectionWatchdog: 'Watchdog',
  sectionReview: 'Review reminder',
  sectionBusy: 'Full-effort mode',
  enabled: 'Supervisor on',
  enabledHint: 'Off turns every supervisor check off.',
  waitGuard: 'Hold back idle waits',
  waitGuardHint: 'While subagents run, wait_agent is refused once and the lead is asked to do independent work first.',
  maxNudgesPerChild: 'Held waits per subagent',
  maxNudgesPerChildHint: 'Without a task board: how many waits are held for each running subagent before waits pass. 0 holds none.',
  maxBoardDenials: 'Held waits in a row with a task board',
  maxBoardDenialsHint: 'With a task board: waits are held while a ready task is unclaimed, up to this many in a row. Any other tool call resets the count.',
  watchdog: 'Check on long-running subagents',
  watchdogHint: 'Wakes the waiting lead with a progress report so it can spot-check or stop a subagent.',
  childCheckIntervalMs: 'Check interval (ms)',
  childCheckIntervalMsHint: 'Report a subagent after it has run this long, and again at each multiple. 0 turns time-based reports off.',
  maxChildStepsWarn: 'Step warning',
  maxChildStepsWarnHint: 'Report a subagent once when it reaches this many model steps. 0 turns it off.',
  maxChildCompactionsWarn: 'Compaction warning',
  maxChildCompactionsWarnHint: 'Report a subagent once when its context has been compacted this many times. 0 turns it off.',
  maxWatchdogAlertsPerChild: 'Reports per subagent',
  maxWatchdogAlertsPerChildHint: 'Most watchdog reports for one subagent run.',
  enableReviewReminder: 'Ask for a review when a subagent finishes',
  enableReviewReminderHint: 'The lead is reminded to check the substance of the output before accepting it.',
  minOutputChars: 'Short reply warning (characters)',
  minOutputCharsHint: 'Flag a final reply shorter than this in the review reminder. 0 turns it off.',
  busyMode: 'Keep the lead working instead of waiting',
  busyModeHint: 'While subagents run, the lead must work between waits, long waits are cut short with a request to find work, and a spawn refused for lack of slots asks the lead to take the brief over. Costs more lead model steps.',
  busyWaitSliceMs: 'Wait slice (ms)',
  busyWaitSliceMsHint: 'End a wait that lasts this long and ask the lead to look for work. 0 turns slicing off.',
  busyMaxHolds: 'Held waits in a row',
  busyMaxHoldsHint: 'How many idle waits in a row are refused before the lead may wait without working. Any working tool call or new subagent resets the count.',
}

/** Simplified Chinese copy. */
export const zh: Record<SupervisorLocaleKey, string> = {
  overridden: '已覆盖',
  reset: '恢复默认',
  readOnly: '当前部署以只读方式保存设置。',
  unavailable: '子智能体监工未加载，暂时无法配置。',
  save: '保存',
  saving: '保存中…',
  saveFailed: '部署未接受这些值，已保留以便修改。',
  description: '子智能体运行时让主智能体继续干活，巡检长时间运行的子智能体，并在子智能体完成后提醒验收产出。',
  invalidCount: '请输入 0 或更大的整数。',
  sectionGeneral: '总开关',
  sectionWait: '防摸鱼（拦截空等）',
  sectionWatchdog: '空转巡检',
  sectionReview: '完成验收提醒',
  sectionBusy: '全力模式',
  enabled: '启用监工',
  enabledHint: '关闭后所有监工检查都不生效。',
  waitGuard: '拦截空等',
  waitGuardHint: '子智能体运行期间，主智能体没干活就调用 wait_agent 时先拒绝，要求它先做可并行的独立工作。',
  maxNudgesPerChild: '每个子智能体的拦截次数',
  maxNudgesPerChildHint: '未启用任务板时：每个运行中的子智能体最多拦截几次空等，之后放行。0 表示不拦截。',
  maxBoardDenials: '任务板模式连续拦截上限',
  maxBoardDenialsHint: '启用任务板时：有就绪且未认领的任务就拦截空等，最多连续这么多次。主智能体调用其他工具后重新计数。',
  watchdog: '巡检长时间运行的子智能体',
  watchdogHint: '唤醒正在等待的主智能体并汇报进度，让它抽查或中止子智能体。',
  childCheckIntervalMs: '巡检间隔（毫秒）',
  childCheckIntervalMsHint: '子智能体运行超过这么久就汇报一次，之后每过一个间隔再汇报。0 表示不按时间汇报。',
  maxChildStepsWarn: '步数警戒线',
  maxChildStepsWarnHint: '子智能体的模型步数达到这个值时汇报一次。0 表示关闭。',
  maxChildCompactionsWarn: '压缩次数警戒线',
  maxChildCompactionsWarnHint: '子智能体的上下文被压缩达到这么多次时汇报一次。0 表示关闭。',
  maxWatchdogAlertsPerChild: '每个子智能体最多汇报次数',
  maxWatchdogAlertsPerChildHint: '单次子智能体运行最多发出的巡检汇报数。',
  enableReviewReminder: '子智能体完成后提醒验收',
  enableReviewReminderHint: '提醒主智能体先检查产出的实际内容，再标记完成或进入汇总。',
  minOutputChars: '过短回复警告（字符数）',
  minOutputCharsHint: '最终回复短于这个长度时在验收提醒里标出。0 表示关闭。',
  busyMode: '尽量不让主智能体空等',
  busyModeHint: '子智能体运行期间：每次等待之间主智能体都必须先干活；等待过久会被打断并要求找活干；子智能体名额已满派不出去时，要求主智能体自己接手这份任务。会多消耗主模型的步数。',
  busyWaitSliceMs: '单次等待上限（毫秒）',
  busyWaitSliceMsHint: '一次 wait_agent 持续这么久就打断，要求主智能体找可并行的工作。0 表示不打断。',
  busyMaxHolds: '连续拦截上限',
  busyMaxHoldsHint: '主智能体没干活就等待时最多连续拒绝几次，之后放行（并不再打断这次等待）。调用干活的工具或派出新子智能体后重新计数。',
}

/**
 * Collect the shared settings form copy.
 * @param t - Translator bound to {@link NS}.
 * @returns Labels for the form shell.
 */
export function formLabels(t: (key: SupervisorLocaleKey) => string): SettingsFormLabels {
  return { unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }
}
