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
  watchdogHint: 'Wakes the waiting lead with a progress report so it can spot-check or stop a subagent. In full-effort mode the report also reaches a lead that is busy working.',
  childCheckIntervalMs: 'Check interval (ms)',
  childCheckIntervalMsHint: 'Report a subagent after it has run this long, and again at each multiple. 0 turns time-based reports off.',
  maxChildStepsWarn: 'Step warning',
  maxChildStepsWarnHint: 'Report a subagent once when it reaches this many model steps. 0 turns it off.',
  maxChildCompactionsWarn: 'Compaction warning',
  maxChildCompactionsWarnHint: 'Report a subagent once when its context has been compacted this many times. 0 turns it off.',
  maxWatchdogAlertsPerChild: 'Reports per subagent',
  maxWatchdogAlertsPerChildHint: 'Most watchdog reports for one subagent run.',
  enableReviewReminder: 'Ask for a review when a subagent finishes',
  enableReviewReminderHint: 'The lead is reminded to check the output before accepting it. The full checklist is added only when the subagent stopped abnormally, returned nothing, or had its context compacted.',
  minOutputChars: 'Short reply warning (characters)',
  minOutputCharsHint: 'Flag a final reply shorter than this in the review reminder. 0 turns it off.',
  busyMode: 'Keep the lead busy while subagents work',
  busyModeHint: 'While subagents run: (1) if the lead calls wait_agent without doing any work of its own since its last wait, the call is refused and it is asked to work first; (2) a wait that runs too long is interrupted with a reminder to find work it can do in parallel; (3) when every subagent slot is taken and a new brief cannot start, the lead is asked to start on it itself instead of waiting for a slot. The lead model makes more calls as a result.',
  busyWaitSliceMs: 'Interrupt a wait after (ms)',
  busyWaitSliceMsHint: 'A wait that lasts this long is interrupted with a reminder to find work. Each reminder doubles the next interval until the lead works again. 120000 ms = 2 minutes. 0 never interrupts.',
  busyMaxHolds: 'Most refused waits in a row',
  busyMaxHoldsHint: 'How many idle waits in a row are refused. After that the lead is taken to have nothing left to do: its waits are allowed, and only the doubling reminders interrupt them. A working tool call or a new subagent resets the count. 0 never refuses.',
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
  watchdogHint: '唤醒正在等待的主智能体并汇报进度，让它抽查或中止子智能体。全力模式下，主智能体在干活时也会收到。',
  childCheckIntervalMs: '巡检间隔（毫秒）',
  childCheckIntervalMsHint: '子智能体运行超过这么久就汇报一次，之后每过一个间隔再汇报。0 表示不按时间汇报。',
  maxChildStepsWarn: '步数警戒线',
  maxChildStepsWarnHint: '子智能体的模型步数达到这个值时汇报一次。0 表示关闭。',
  maxChildCompactionsWarn: '压缩次数警戒线',
  maxChildCompactionsWarnHint: '子智能体的上下文被压缩达到这么多次时汇报一次。0 表示关闭。',
  maxWatchdogAlertsPerChild: '每个子智能体最多汇报次数',
  maxWatchdogAlertsPerChildHint: '单次子智能体运行最多发出的巡检汇报数。',
  enableReviewReminder: '子智能体完成后提醒验收',
  enableReviewReminderHint: '提醒主智能体先检查产出，再标记完成或进入汇总。只有子智能体异常停止、没有输出或上下文被压缩过时，才附完整检查清单。',
  minOutputChars: '过短回复警告（字符数）',
  minOutputCharsHint: '最终回复短于这个长度时在验收提醒里标出。0 表示关闭。',
  busyMode: '子智能体干活时，主智能体也不闲着',
  busyModeHint: '开启后，在子智能体运行期间：① 主智能体想调用 wait_agent 干等时，如果自上次等待以来没做过自己的工作，会被拒绝并要求先干活；② 一次等待太久会被打断，提醒它找可以同时做的事；③ 子智能体名额已满、新任务派不出去时，提示主智能体自己先动手做，不要等名额。主模型的调用次数会因此增加。',
  busyWaitSliceMs: '等待多久后打断（毫秒）',
  busyWaitSliceMsHint: '主智能体一次等待超过这个时长，就打断它并提醒找活干；每提醒一次，下次间隔翻倍，直到它再次干活。120000 毫秒 = 2 分钟。填 0 表示从不打断。',
  busyMaxHolds: '最多连续拒绝几次等待',
  busyMaxHoldsHint: '主智能体没干活就要等待时，最多连续拒绝这么多次；超过后视为确实没活可干，允许它等，只按翻倍的间隔打断提醒。主智能体调用了干活的工具或派出新子智能体后重新计数。填 0 表示从不拒绝。',
}

/**
 * Collect the shared settings form copy.
 * @param t - Translator bound to {@link NS}.
 * @returns Labels for the form shell.
 */
export function formLabels(t: (key: SupervisorLocaleKey) => string): SettingsFormLabels {
  return { unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }
}
