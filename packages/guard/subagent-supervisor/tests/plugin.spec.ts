import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentRunEndInfo, SubagentRunId, SubagentRunInfo } from '@deepseek-ai/dsh-subagent'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import * as Supervisor from '@deepseek-ai/dsh-subagent-supervisor'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'

/**
 * Wiring suite: the plugin mounted behind the Loader on a real agent runtime,
 * driven by lifecycle events and tool executions, asserting what the parent
 * agent sees: refused waits, inbox notices, and nothing after unload.
 */

const signal = new AbortController().signal
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

interface Harness {
  ctx: Context
  parent: Agent
  config: Awaited<ReturnType<typeof liveConfig>>
}

async function harness(config: Record<string, unknown> = {}, waitMs = 50): Promise<Harness> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  // wait_agent stand-in: ends on the caller's next inbox insertion or after waitMs.
  ctx.tools.register(defineContentToolFixture({
    name: 'wait_agent',
    description: 'w',
    parameters: {},
    async execute(_args, exec) {
      const woke = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => { off(); resolve(false) }, waitMs)
        const off = ctx.on('agent/inbox/inserted', ({ agent }) => {
          if (agent === exec.agent) { clearTimeout(timer); off(); resolve(true) }
        })
      })
      return [{ type: 'text', text: woke ? 'woke' : 'timed out' }]
    },
  }))
  ctx.tools.register(defineContentToolFixture({ name: 'bash', description: 'b', parameters: {}, async execute() { return [{ type: 'text', text: 'ok' }] } }))
  // subagent stand-in: publishes the child start before its own call settles, as the real tool does.
  ctx.tools.register(defineContentToolFixture({ name: 'subagent', description: 's', parameters: {}, async execute() {
    startChild(ctx)
    return [{ type: 'text', text: 'started subagent child-1' }]
  } }))
  const live = await liveConfig(ctx, Supervisor, config)
  const parent = await ctx.agentLoop.create(brandString<SessionId>('lead'), { provider: 'mock', model: 'mock' })
  cleanups.push(async () => { await ctx.fiber.dispose() })
  return { ctx, parent, config: live }
}

let calls = 0
function call(ctx: Context, agent: Agent, name: string): Promise<ToolExecutionResult> {
  calls += 1
  return executeToolFixture(ctx, { signal, callId: brandString<ToolCallId>(`c${calls}`), name, arguments: {}, agent })
}

function runInfo(run: string, child: string): SubagentRunInfo {
  return {
    runId: brandString<SubagentRunId>(run),
    provider: 'spawn',
    parentSessionId: brandString<SessionId>('lead'),
    id: brandString<SessionId>(child),
    local: true,
  }
}

function startChild(ctx: Context, run = 'run-1', child = 'child-1'): void {
  ctx.emit('subagent/start', runInfo(run, child))
}

function endChild(ctx: Context, extra: Partial<SubagentRunEndInfo> = {}): void {
  ctx.emit('subagent/end', { ...runInfo('run-1', 'child-1'), stopReason: 'completed', ...extra })
}

function resultText(result: ToolExecutionResult): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('')
}

function notices(agent: Agent): { text: string; summary: string | undefined }[] {
  return agent.inbox.nextStep
    .filter(message => message.source.kind === 'subagent-supervisor')
    .map(message => ({
      text: message.content.map(block => block.type === 'text' ? block.text : '').join(''),
      summary: 'summary' in message.source ? message.source.summary : undefined,
    }))
}

describe('wait guard wiring', () => {
  it('refuses an idle wait once while a child runs, then lets it through', async () => {
    const { ctx, parent } = await harness({ watchdog: false })
    startChild(ctx)
    const refused = await call(ctx, parent, 'wait_agent')
    expect(refused.isError).toBe(true)
    expect(resultText(refused)).toContain('wait_agent was held by the subagent supervisor')
    expect(resultText(refused)).toContain('- child-1 (')
    const allowed = await call(ctx, parent, 'wait_agent')
    expect(allowed.isError).toBe(false)
  })

  it('holds the wait that follows a spawn, since spawning is not work of the parent', async () => {
    const { ctx, parent } = await harness({ watchdog: false })
    expect((await call(ctx, parent, 'bash')).isError).toBe(false)
    expect(resultText(await call(ctx, parent, 'subagent'))).toBe('started subagent child-1')
    const refused = await call(ctx, parent, 'wait_agent')
    expect(refused.isError).toBe(true)
    expect(resultText(refused)).toContain('you have done no work of your own since it started')
  })

  it('lets the wait through after the parent ran a working tool', async () => {
    const { ctx, parent } = await harness({ watchdog: false })
    startChild(ctx)
    expect((await call(ctx, parent, 'bash')).isError).toBe(false)
    expect((await call(ctx, parent, 'wait_agent')).isError).toBe(false)
  })

  it('never interferes when no child runs', async () => {
    const { ctx, parent } = await harness({ watchdog: false })
    expect((await call(ctx, parent, 'wait_agent')).isError).toBe(false)
  })

  it('holds waits while the task board has ready tasks and releases them once all are blocked', async () => {
    const { ctx, parent } = await harness({ watchdog: false })
    const tasks: { id: string; subject: string; status: string; ready: boolean; ownerId?: string; blockedBy: string[] }[] = [
      { id: 'task-1', subject: 'Collect sources', status: 'in_progress', ready: true, ownerId: 'child-1', blockedBy: [] },
      { id: 'task-2', subject: 'Translate the glossary', status: 'pending', ready: true, blockedBy: [] },
      { id: 'task-3', subject: 'Write the summary', status: 'pending', ready: false, blockedBy: ['task-1'] },
    ]
    ctx.provide('agentTeams', { isEnabled: () => true, listTasks: () => tasks } as never)
    startChild(ctx)
    const refused = await call(ctx, parent, 'wait_agent')
    expect(refused.isError).toBe(true)
    expect(resultText(refused)).toContain('- task-2: Translate the glossary')
    expect(resultText(refused)).not.toContain('task-3:')
    tasks[1] = { ...tasks[1]!, status: 'in_progress', ownerId: 'lead' }
    expect((await call(ctx, parent, 'wait_agent')).isError).toBe(false)
  })

  it('applies a live configuration change without a reload', async () => {
    const { ctx, parent, config } = await harness({ watchdog: false })
    await config.update({ waitGuard: false })
    startChild(ctx)
    expect((await call(ctx, parent, 'wait_agent')).isError).toBe(false)
  })
})

describe('watchdog wiring', () => {
  it('wakes a waiting parent with a check-in notice for a long-running child', async () => {
    const { ctx, parent } = await harness({ waitGuard: false, childCheckIntervalMs: 60 }, 3000)
    startChild(ctx)
    const started = Date.now()
    const result = await call(ctx, parent, 'wait_agent')
    expect(resultText(result)).toBe('woke')
    expect(Date.now() - started).toBeLessThan(4000)
    const [notice] = notices(parent)
    expect(notice?.summary).toBe('check on child-1')
    expect(notice?.text).toContain('Subagent supervisor check-in for child-1: it has been running for')
  })

  it('stops checking after the plugin unloads', async () => {
    const { ctx, parent, config } = await harness({ waitGuard: false, childCheckIntervalMs: 60 }, 400)
    startChild(ctx)
    await config.fiber.dispose()
    expect(resultText(await call(ctx, parent, 'wait_agent'))).toBe('timed out')
    expect(notices(parent)).toEqual([])
  })
})

describe('full-effort mode wiring', () => {
  it('cuts a long wait short with a find-work notice even with the watchdog off', async () => {
    const { ctx, parent } = await harness({ watchdog: false, busyMode: true, busyWaitSliceMs: 60 }, 3000)
    startChild(ctx)
    expect((await call(ctx, parent, 'bash')).isError).toBe(false)
    const result = await call(ctx, parent, 'wait_agent')
    expect(resultText(result)).toBe('woke')
    const [notice] = notices(parent)
    expect(notice?.summary).toBe('full-effort: find work')
    const held = await call(ctx, parent, 'wait_agent')
    expect(held.isError).toBe(true)
    expect(resultText(held)).toContain('full-effort mode')
  })

  it('sends watchdog check-ins to a lead working mid-turn, never to an idle one', async () => {
    const { ctx, parent } = await harness({ busyMode: true, busyWaitSliceMs: 0, childCheckIntervalMs: 60 })
    startChild(ctx)
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(notices(parent)).toEqual([])
    // The lead's turn is simulated: only the status the supervisor reads changes.
    Object.defineProperty(parent, 'status', { value: 'running', configurable: true })
    await expect.poll(() => notices(parent).length, { timeout: 2000 }).toBeGreaterThan(0)
    expect(notices(parent)[0]?.summary).toBe('check on child-1')
  })

  it('appends a take-over request to a spawn refused for lack of slots', async () => {
    const { ctx, parent } = await harness({ watchdog: false, busyMode: true })
    ctx.tools.register(defineContentToolFixture({ name: 'subagent_fork', description: 'f', parameters: {}, async execute() {
      throw new Error('subagent limit reached (active child limit: 1); wait for an existing child to finish or complete this work with the current agents')
    } }))
    startChild(ctx)
    const refused = await call(ctx, parent, 'subagent_fork')
    expect(refused.isError).toBe(true)
    expect(resultText(refused)).toContain('subagent limit reached')
    expect(resultText(refused)).toContain('start on this brief yourself now')
  })

  it('leaves a refused spawn untouched when the mode is off', async () => {
    const { ctx, parent } = await harness({ watchdog: false })
    ctx.tools.register(defineContentToolFixture({ name: 'subagent_fork', description: 'f', parameters: {}, async execute() {
      throw new Error('subagent limit reached (active child limit: 1)')
    } }))
    startChild(ctx)
    expect(resultText(await call(ctx, parent, 'subagent_fork'))).not.toContain('full-effort')
  })
})

describe('review reminder wiring', () => {
  it('puts a review notice in the parent inbox when a child ends', async () => {
    const { ctx, parent } = await harness({ watchdog: false })
    startChild(ctx)
    endChild(ctx, { stopReason: 'error', lastAssistantMessage: [{ type: 'text', text: 'partial' }] })
    const [notice] = notices(parent)
    expect(notice?.summary).toBe('review child-1 (warnings)')
    expect(notice?.text).toContain('Subagent supervisor review gate: child-1 finished')
    expect(notice?.text).toContain('it stopped with "error" instead of completing')
  })

  it('sends nothing when review reminders are off', async () => {
    const { ctx, parent } = await harness({ watchdog: false, enableReviewReminder: false })
    startChild(ctx)
    endChild(ctx)
    expect(notices(parent)).toEqual([])
  })
})

describe('unload', () => {
  it('removes every listener with the plugin fiber', async () => {
    const { ctx, parent, config } = await harness({ watchdog: false })
    await config.fiber.dispose()
    startChild(ctx)
    expect((await call(ctx, parent, 'wait_agent')).isError).toBe(false)
    endChild(ctx)
    expect(notices(parent)).toEqual([])
  })
})
