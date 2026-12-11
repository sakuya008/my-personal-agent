import { describe, expect, it } from 'vitest'
import { SUPERVISOR_DEFAULTS, SupervisorCore, formatDuration } from '@deepseek-ai/dsh-subagent-supervisor'
import type { BoardCapacity, BoardTask, SupervisorSettings } from '@deepseek-ai/dsh-subagent-supervisor'

/**
 * Decision suite for the supervisor's bookkeeping: held waits with and
 * without a task board, watchdog reports, and review reminders, driven
 * through fake runtime facts and a manual clock.
 */

interface Fixture {
  core: SupervisorCore
  clock: { now: number }
  settings: SupervisorSettings
  board: { tasks: BoardTask[] | undefined }
  capacity: { value: BoardCapacity | undefined }
  running: { value: boolean }
}

function fixture(overrides: Partial<SupervisorSettings> = {}): Fixture {
  const clock = { now: 1_000_000 }
  const settings = { ...SUPERVISOR_DEFAULTS, ...overrides }
  const board: Fixture['board'] = { tasks: undefined }
  const capacity: Fixture['capacity'] = { value: { running: 1, limit: 1 } }
  const running: Fixture['running'] = { value: true }
  const core = new SupervisorCore({
    now: () => clock.now,
    settings: () => settings,
    board: () => board.tasks,
    capacity: () => capacity.value,
    running: () => running.value,
  })
  return { core, clock, settings, board, capacity, running }
}

function start(core: SupervisorCore, runId = 'run-1', childId = 'child-1', label = 'researcher'): void {
  core.childStarted({ runId, childId, parentId: 'lead', label })
}

const task = (id: string, subject: string, extra: Partial<BoardTask> = {}): BoardTask =>
  ({ id, subject, status: 'pending', ready: true, ...extra })

describe('wait guard without a task board', () => {
  it('allows waits while no child runs', () => {
    const { core } = fixture()
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
  })

  it('holds the first idle wait per child, then lets the next one through', () => {
    const { core, clock } = fixture()
    start(core)
    clock.now += 65_000
    const first = core.evaluateWait('lead')
    expect(first.kind).toBe('deny')
    if (first.kind !== 'deny') return
    expect(first.mode).toBe('guard')
    expect(first.reason).toContain('wait_agent was held by the subagent supervisor')
    expect(first.reason).toContain('- researcher (1m 05s, 0 steps, 0 compactions)')
    expect(first.reason).toContain('Subagent slots in use: 1/1.')
    expect(first.reason).toContain('timeout_ms such as 300000')
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
  })

  it('allows the wait when the parent did its own work since the child started', () => {
    const { core } = fixture()
    start(core)
    core.workDone('lead')
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
  })

  it('holds again for a newly started child', () => {
    const { core } = fixture()
    start(core)
    expect(core.evaluateWait('lead').kind).toBe('deny')
    core.workDone('lead')
    start(core, 'run-2', 'child-2', 'writer')
    const verdict = core.evaluateWait('lead')
    expect(verdict.kind).toBe('deny')
    if (verdict.kind === 'deny') expect(verdict.reason).toContain('2 subagents are still running')
  })

  it('respects maxNudgesPerChild, including 0', () => {
    const two = fixture({ maxNudgesPerChild: 2 })
    start(two.core)
    expect(two.core.evaluateWait('lead').kind).toBe('deny')
    expect(two.core.evaluateWait('lead').kind).toBe('deny')
    expect(two.core.evaluateWait('lead').kind).toBe('allow')
    const none = fixture({ maxNudgesPerChild: 0 })
    start(none.core)
    expect(none.core.evaluateWait('lead').kind).toBe('allow')
  })

  it('passes every wait when the guard or the supervisor is off', () => {
    for (const off of [{ waitGuard: false }, { enabled: false }]) {
      const { core } = fixture(off)
      start(core)
      expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
    }
  })

  it('omits the capacity line when the runtime cannot report it', () => {
    const { core, capacity } = fixture()
    capacity.value = undefined
    start(core)
    const verdict = core.evaluateWait('lead')
    expect(verdict.kind === 'deny' && verdict.reason.includes('Subagent slots')).toBe(false)
  })
})

describe('wait guard with a task board', () => {
  it('holds the wait and lists ready unclaimed tasks', () => {
    const { core, board } = fixture()
    board.tasks = [
      task('task-1', 'Collect sources', { status: 'in_progress', ownerId: 'child-1' }),
      task('task-2', 'Write the summary', { ready: false }),
      task('task-3', 'Translate the glossary'),
      task('task-4', 'Check citations'),
    ]
    start(core)
    const verdict = core.evaluateWait('lead')
    expect(verdict.kind).toBe('deny')
    if (verdict.kind !== 'deny') return
    expect(verdict.mode).toBe('board')
    expect(verdict.reason).toContain('2 ready unclaimed tasks')
    expect(verdict.reason).toContain('- task-3: Translate the glossary')
    expect(verdict.reason).toContain('- task-4: Check citations')
    expect(verdict.reason).not.toContain('task-2')
    expect(verdict.reason).toContain('team_task_update (action "claim")')
  })

  it('allows the wait when every remaining task is blocked or owned', () => {
    const { core, board } = fixture()
    board.tasks = [
      task('task-1', 'Collect sources', { status: 'in_progress', ownerId: 'child-1' }),
      task('task-2', 'Write the summary', { ready: false }),
      task('task-3', 'Done already', { status: 'completed' }),
    ]
    start(core)
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
  })

  it('does not fall back to the guard heuristic when a board exists', () => {
    const { core, board } = fixture()
    board.tasks = []
    start(core)
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
  })

  it('caps consecutive holds, and other work resets the count', () => {
    const { core, board } = fixture({ maxBoardDenials: 2 })
    board.tasks = [task('task-3', 'Translate the glossary')]
    start(core)
    expect(core.evaluateWait('lead').kind).toBe('deny')
    const second = core.evaluateWait('lead')
    expect(second.kind === 'deny' && second.reason.includes('held 2/2 in a row')).toBe(true)
    expect(core.evaluateWait('lead').kind).toBe('allow')
    core.workDone('lead')
    expect(core.evaluateWait('lead').kind).toBe('deny')
  })

  it('truncates a long list of ready tasks', () => {
    const { core, board } = fixture()
    board.tasks = Array.from({ length: 11 }, (_, index) => task(`task-${index + 1}`, `Item ${index + 1}`))
    start(core)
    const verdict = core.evaluateWait('lead')
    expect(verdict.kind === 'deny' && verdict.reason.includes('… and 3 more')).toBe(true)
  })
})

describe('watchdog', () => {
  it('reports a long-running child only while the parent waits', () => {
    const { core, clock } = fixture({ childCheckIntervalMs: 120_000 })
    start(core)
    clock.now += 125_000
    expect(core.tick()).toEqual([])
    core.waitStarted('lead')
    const [notice, ...rest] = core.tick()
    expect(rest).toEqual([])
    expect(notice?.parentId).toBe('lead')
    expect(notice?.summary).toBe('check on researcher')
    expect(notice?.text).toContain('it has been running for 2m 05s')
    expect(notice?.text).toContain('(check-in 1/3 for this subagent)')
    expect(core.tick()).toEqual([])
    clock.now += 120_000
    expect(core.tick()[0]?.text).toContain('it has been running for 4m 05s')
  })

  it('reports step and compaction thresholds once each', () => {
    const { core } = fixture({ childCheckIntervalMs: 0, maxChildStepsWarn: 3, maxChildCompactionsWarn: 1 })
    start(core)
    core.waitStarted('lead')
    core.agentStepped('child-1')
    core.agentStepped('child-1')
    core.agentStepped('unrelated-agent')
    expect(core.tick()).toEqual([])
    core.agentStepped('child-1')
    core.sessionCompacted('child-1')
    const [notice] = core.tick()
    expect(notice?.text).toContain('it has taken 3 steps; its context was compacted 1 time')
    core.agentStepped('child-1')
    expect(core.tick()).toEqual([])
  })

  it('stops after maxWatchdogAlertsPerChild reports', () => {
    const { core, clock } = fixture({ childCheckIntervalMs: 1000, maxWatchdogAlertsPerChild: 2 })
    start(core)
    core.waitStarted('lead')
    for (let i = 0; i < 4; i += 1) {
      clock.now += 1000
      core.tick()
    }
    clock.now += 1000
    expect(core.tick()).toEqual([])
  })

  it('stays silent when the watchdog is off', () => {
    const { core, clock } = fixture({ watchdog: false })
    start(core)
    core.waitStarted('lead')
    clock.now += 10 * 60_000
    expect(core.tick()).toEqual([])
  })

  it('in full-effort mode, also reports to a parent working mid-turn, but not to an idle one', () => {
    const { core, clock, running } = fixture({ busyMode: true, childCheckIntervalMs: 120_000, maxChildCompactionsWarn: 1 })
    start(core)
    clock.now += 125_000
    const [notice, ...rest] = core.tick()
    expect(rest).toEqual([])
    expect(notice?.summary).toBe('check on researcher')
    expect(notice?.text).toContain('it has been running for 2m 05s')
    running.value = false
    core.sessionCompacted('child-1')
    expect(core.tick()).toEqual([])
    running.value = true
    expect(core.tick()[0]?.text).toContain('its context was compacted 1 time')
  })

  it('stops reporting once the wait ends or the parent goes idle', () => {
    const { core, clock } = fixture({ childCheckIntervalMs: 1000 })
    start(core)
    core.waitStarted('lead')
    core.waitEnded('lead')
    clock.now += 5000
    expect(core.tick()).toEqual([])
    core.waitStarted('lead')
    core.waitStarted('lead')
    core.agentIdle('lead')
    expect(core.isWaiting('lead')).toBe(false)
    expect(core.tick()).toEqual([])
  })
})

describe('review reminder', () => {
  it('asks for a substance check and flags warning signs', () => {
    const { core, clock } = fixture({ minOutputChars: 50 })
    start(core)
    core.agentStepped('child-1')
    core.sessionCompacted('child-1')
    clock.now += 42_000
    const run = core.childEnded('run-1', 'lead')
    expect(run).toBeDefined()
    if (run === undefined) return
    const notice = core.reviewReminder(run, 'max-tokens', 'Done.')
    expect(notice?.parentId).toBe('lead')
    expect(notice?.summary).toBe('review researcher (warnings)')
    expect(notice?.text).toContain('researcher finished (42s, 1 step, 1 compaction)')
    expect(notice?.text).toContain('it stopped with "max-tokens" instead of completing')
    expect(notice?.text).toContain('its final reply is only 5 characters')
    expect(notice?.text).toContain('its context was compacted 1 time')
    expect(notice?.text).toContain('instead of copying or truncating the source material')
    expect(core.active).toBe(false)
  })

  it('keeps the reminder to one line when a short reply is the only warning sign', () => {
    const { core } = fixture()
    start(core)
    const run = core.childEnded('run-1', 'lead')
    if (run === undefined) throw new Error('run missing')
    const notice = core.reviewReminder(run, 'completed', 'DONE batch_03 350')
    expect(notice?.summary).toBe('review researcher (warnings)')
    expect(notice?.text).toContain('its final reply is only 17 characters')
    expect(notice?.text).toContain('Verify what it produced')
    expect(notice?.text).not.toContain('\n')
  })

  it('flags an empty reply and omits warnings for a clean run', () => {
    const { core } = fixture()
    start(core)
    const run = core.childEnded('run-1', 'lead')
    if (run === undefined) throw new Error('run missing')
    expect(core.reviewReminder(run, 'completed', '  ')?.text).toContain('it returned no final text')
    const clean = core.reviewReminder(run, 'completed', 'x'.repeat(300))
    expect(clean?.summary).toBe('review researcher')
    expect(clean?.text).not.toContain('Warning signs')
    expect(clean?.text).toBe('Subagent supervisor review gate: researcher finished (0s, 0 steps, 0 compactions). '
      + 'Verify what it produced (open its files, check they are complete and in the required form) before you mark its task completed or use its result.')
  })

  it('returns nothing when reminders are off', () => {
    const { core } = fixture({ enableReviewReminder: false })
    start(core)
    const run = core.childEnded('run-1', 'lead')
    if (run === undefined) throw new Error('run missing')
    expect(core.reviewReminder(run, 'completed', 'ok')).toBeUndefined()
  })

  it('ignores an end for a run it never saw', () => {
    const { core } = fixture()
    expect(core.childEnded('run-x', 'lead')).toBeUndefined()
  })
})

describe('full-effort mode', () => {
  it('stays off by default', () => {
    expect(SUPERVISOR_DEFAULTS.busyMode).toBe(false)
    const { core } = fixture()
    start(core)
    expect(core.evaluateWait('lead').kind).toBe('deny')
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
    expect(core.capacityRefusalNote('lead')).toBeUndefined()
  })

  it('holds idle waits after every finished wait, not once per child', () => {
    const { core } = fixture({ busyMode: true, busyMaxHolds: 2 })
    start(core)
    for (let round = 0; round < 3; round += 1) {
      const held = core.evaluateWait('lead')
      expect(held.kind).toBe('deny')
      if (held.kind === 'deny') {
        expect(held.mode).toBe('busy')
        expect(held.reason).toContain('full-effort mode')
        expect(held.reason).toContain('take over a brief')
      }
      core.workDone('lead')
      expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
      core.waitStarted('lead')
      core.waitEnded('lead')
    }
  })

  it('lets the wait through after busyMaxHolds holds in a row, and works without waitGuard', () => {
    const { core } = fixture({ busyMode: true, busyMaxHolds: 2, waitGuard: false })
    start(core)
    expect(core.evaluateWait('lead').kind).toBe('deny')
    const second = core.evaluateWait('lead')
    expect(second.kind === 'deny' && second.reason).toContain('held 2/2 in a row')
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
  })

  it('holds no waits with busyMaxHolds 0', () => {
    const { core } = fixture({ busyMode: true, busyMaxHolds: 0 })
    start(core)
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
  })

  it('falls through to the idle check when the task board has nothing claimable', () => {
    const { core, board } = fixture({ busyMode: true })
    board.tasks = [task('t1', 'Blocked work', { ready: false })]
    start(core)
    const verdict = core.evaluateWait('lead')
    expect(verdict.kind === 'deny' && verdict.mode).toBe('busy')
  })

  it('ends a long wait once with a find-work notice', () => {
    const { core, clock } = fixture({ busyMode: true, busyWaitSliceMs: 120_000, watchdog: false })
    start(core)
    core.workDone('lead')
    core.waitStarted('lead')
    clock.now += 119_000
    expect(core.tick()).toEqual([])
    clock.now += 2_000
    const [notice, ...rest] = core.tick()
    expect(rest).toEqual([])
    expect(notice?.summary).toBe('full-effort: find work')
    expect(notice?.text).toContain('you have been waiting for 2m 01s while 1 subagent runs')
    expect(notice?.text).toContain('Subagent slots in use: 1/1.')
    expect(notice?.text).toContain('A wait_agent call made before you do work of your own is held, up to 2 times in a row')
    expect(notice?.text).not.toContain('wait again; a subagent completion')
    clock.now += 200_000
    expect(core.tick()).toEqual([])
  })

  it('keeps checking a parent that conceded, doubling the slice each time until it works', () => {
    const { core, clock } = fixture({ busyMode: true, busyMaxHolds: 1, busyWaitSliceMs: 120_000, watchdog: false })
    start(core)
    expect(core.evaluateWait('lead').kind).toBe('deny')
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
    const sliceAfter = (ms: number): string | undefined => {
      core.waitStarted('lead')
      clock.now += ms - 1_000
      expect(core.tick()).toEqual([])
      clock.now += 1_000
      const [notice, ...rest] = core.tick()
      expect(rest).toEqual([])
      core.waitEnded('lead')
      return notice?.text
    }
    expect(sliceAfter(120_000)).toContain('wait again: the next check comes after 4m 00s')
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
    expect(sliceAfter(240_000)).toContain('the next check comes after 8m 00s')
    expect(core.evaluateWait('lead')).toEqual({ kind: 'allow' })
    expect(sliceAfter(480_000)).toContain('the next check comes after 16m 00s')
    core.workDone('lead')
    expect(sliceAfter(120_000)).toContain('is held, up to 1 time in a row')
    expect(core.evaluateWait('lead').kind).toBe('deny')
  })

  it('restarts the slice at its base length when a new child starts', () => {
    const { core, clock } = fixture({ busyMode: true, busyMaxHolds: 0, busyWaitSliceMs: 120_000, watchdog: false })
    start(core)
    core.waitStarted('lead')
    clock.now += 120_000
    expect(core.tick()).toHaveLength(1)
    core.waitEnded('lead')
    start(core, 'run-2', 'child-2', 'writer')
    core.waitStarted('lead')
    clock.now += 120_000
    expect(core.tick().map(notice => notice.summary)).toEqual(['full-effort: find work'])
  })

  it('asks the parent to take over a brief refused for lack of slots', () => {
    const { core } = fixture({ busyMode: true })
    start(core)
    const note = core.capacityRefusalNote('lead')
    expect(note).toContain('every subagent slot is taken')
    expect(note).toContain('- researcher (')
  })
})

describe('formatDuration', () => {
  it.each([[0, '0s'], [42_000, '42s'], [187_000, '3m 07s'], [3_720_000, '1h 02m']])('%d ms renders %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text)
  })
})

describe('defaults', () => {
  it('match the bundle patch and the tuned thresholds', async () => {
    const { readFile } = await import('node:fs/promises')
    const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
    expect(SUPERVISOR_DEFAULTS).toMatchObject({ childCheckIntervalMs: 600_000, maxChildStepsWarn: 60, minOutputChars: 30 })
    for (const [field, value] of Object.entries(SUPERVISOR_DEFAULTS)) expect(patch).toContain(`${field}: ${String(value)}`)
  })

  it('flags a one-word reply but not a short summary at the default threshold', () => {
    const { core } = fixture()
    start(core)
    const run = core.childEnded('run-1', 'lead')
    if (run === undefined) throw new Error('run missing')
    expect(core.reviewReminder(run, 'completed', 'Done.')?.text).toContain('its final reply is only 5 characters')
    expect(core.reviewReminder(run, 'completed', 'Wrote report.md with 12 sections and 40 cited sources.')?.text).not.toContain('Warning signs')
  })
})
