import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createElement } from 'react'
import { render } from 'ink'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { TuiEngine } from '../engine.ts'
import { App } from '../ui/App.tsx'
import { ActivityGroupView, type ToolItem } from '../ui/views.tsx'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

function createHarness() {
  const home = mkdtempSync(join(tmpdir(), 'captura-tui-subagents-'))
  tempDirs.push(home)

  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const emit = (event: string, ...args: unknown[]) => {
    for (const fn of listeners.get(event) ?? []) fn(...args)
  }

  const liveAgents = new Map<string, Record<string, unknown>>()
  const interrupt = vi.fn()

  const makeAgent = (id: string, provider: string, model: string, initialEvents: unknown[] = []) => {
    const events = [...initialEvents]
    const session = {
      id,
      header: { id, cwd: '/tmp/work' },
      snapshotEvents: () => events,
    }
    const agent = {
      id,
      ctx: {},
      status: 'running',
      session,
      model: {
        current: () => ({ provider, model }),
        select: vi.fn(),
      },
      inbox: { nextStep: [], nextTurn: [] },
      cancel: vi.fn(),
      submit: vi.fn(),
    }
    liveAgents.set(id, agent)
    return { agent, events, session }
  }

  const parent = makeAgent('session-root-1', 'strata', 'qwen3.8-flash-next-unsloth-ud-q3_k_xl')
  parent.agent.status = 'idle'

  const child1 = makeAgent('child-intl-001', 'strata-local', 'qwen4-35b-a3b-ud-iq3_xxs', [
    { type: 'user/message', time: Date.now(), data: { source: { kind: 'subagent' }, content: [{ type: 'text', text: 'Fetch international headlines' }] } },
    { type: 'tool/call', time: Date.now(), data: { callId: 'c1', name: 'bash', arguments: JSON.stringify({ command: 'curl https://news.google.com/rss' }) } },
    { type: 'assistant/message', time: Date.now(), data: { message: { content: [{ type: 'text', text: 'Collected 52 international headlines.' }] } } },
  ])
  const child2 = makeAgent('child-cn-002', 'strata-local', 'qwen4-35b-a3b-ud-iq3_xxs', [
    { type: 'user/message', time: Date.now(), data: { source: { kind: 'subagent' }, content: [{ type: 'text', text: 'Fetch Chinese vertical news' }] } },
    { type: 'assistant/message', time: Date.now(), data: { message: { content: [{ type: 'text', text: 'Collected 60 Chinese vertical items.' }] } } },
  ])

  const subagentNames: Record<string, string> = {
    'child-intl-001': 'intl-agent',
    'child-cn-002': 'cn-agent',
  }

  const subagents = {
    maxActiveSubagents: 2,
    capacityOf: vi.fn(() => ({
      active: [...liveAgents.values()].filter(a => a.id !== parent.agent.id && a.status === 'running').length,
      limit: 2,
    })),
    namesOf: vi.fn((a: { id: string }) => ({ name: subagentNames[a.id] ?? a.id })),
    rootOf: vi.fn(() => parent.agent),
    interrupt,
  }

  const agents = {
    get: vi.fn((id: string) => liveAgents.get(id)),
    create: vi.fn(async () => ({ agent: parent.agent, dispose: vi.fn(async () => {}) })),
    resume: vi.fn(async () => ({ agent: parent.agent, dispose: vi.fn(async () => {}) })),
  }

  const services: Record<string, unknown> = {
    profileContext: { home },
    agentDefaultModel: { currentSelection: () => ({ provider: 'strata', model: 'qwen3.8-flash-next-unsloth-ud-q3_k_xl' }) },
    agents,
    subagents,
    sessionQuery: {
      readTitle: vi.fn(async () => undefined),
      readSession: vi.fn(async (id: string) => {
        const entry = liveAgents.get(id) as { session: { header: { cwd: string }; snapshotEvents: () => unknown[] } } | undefined
        return {
          session: { id, cwd: entry?.session.header.cwd ?? '/tmp/work', createdAt: Date.now() },
          events: entry?.session.snapshotEvents() ?? [],
        }
      }),
    },
  }

  const ctx = {
    get: (name: string) => services[name],
    on: (event: string, fn: (...args: unknown[]) => void) => {
      let set = listeners.get(event)
      if (set === undefined) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(fn)
      return () => { set?.delete(fn) }
    },
  } as unknown as Context

  const engine = new TuiEngine(ctx, '/tmp/work', join(home, 'tui-commands.json'))
  return { engine, emit, parent, child1, child2, interrupt }
}

describe('TUI subagent indicators & /agents panel', () => {
  it('tracks live subagents with always-visible models, renders WorkPanel/Footer indicators, and opens/interrupts via /agents', async () => {
    const { engine, emit, parent, child1, child2, interrupt } = createHarness()

    const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: () => void; ref?: () => void; unref?: () => void }
    stdin.isTTY = true
    stdin.setRawMode = () => {}
    stdin.ref = () => {}
    stdin.unref = () => {}
    const chunks: string[] = []
    const stdout = new PassThrough() as PassThrough & { columns?: number; rows?: number; isTTY?: boolean }
    stdout.columns = 120
    stdout.rows = 32
    stdout.isTTY = true
    stdout.on('data', (buf: Buffer) => chunks.push(buf.toString('utf8')))

    const inst = render(
      createElement(App, {
        engine,
        version: '1.4.5',
        background: '#2e3440',
        initialHistory: [],
        onPersistHistory: () => {},
        onExit: () => {},
      }),
      { stdin: stdin as never, stdout: stdout as never, patchConsole: false },
    )

    try {
      await engine.resume(parent.agent.id, { clearScreen: false })
      await new Promise(resolve => setTimeout(resolve, 40))

      // Simulate parent emitting subagent/catalog + subagent/start for both children.
      emit('session/event', parent.session, {
        type: 'subagent/catalog',
        seq: 10,
        data: { childId: child1.agent.id, name: 'intl-agent', label: '抓取国际/英文板块热点', childCreatedAt: Date.now() },
      })
      emit('session/event', parent.session, {
        type: 'subagent/catalog',
        seq: 11,
        data: { childId: child2.agent.id, name: 'cn-agent', label: '抓取中文各垂直板块热点', childCreatedAt: Date.now() },
      })
      emit('subagent/start', { runId: 'run-1', provider: 'spawn', parentSessionId: parent.agent.id, id: child1.agent.id, local: true })
      emit('subagent/start', { runId: 'run-2', provider: 'spawn', parentSessionId: parent.agent.id, id: child2.agent.id, local: true })
      emit('session/event', child1.session, { type: 'tool/call', data: { callId: 'c1', name: 'bash', arguments: '{"command":"curl"}' } })
      emit('session/event', child2.session, { type: 'tool/call', data: { callId: 'c2', name: 'read', arguments: '{"file_path":"a.txt"}' } })

      await new Promise(resolve => setTimeout(resolve, 80))
      const liveRendered = stripAnsi(chunks.join(''))
      expect(liveRendered).toContain('❖ Subagents (2/2 running · /agents)')
      expect(liveRendered).toContain('intl-agent')
      expect(liveRendered).toContain('cn-agent')
      expect(liveRendered).toContain('[qwen4-35b-a3b-ud-iq3_xxs]')
      expect(liveRendered).toContain('Bash')
      expect(liveRendered).toContain('Read')
      expect(liveRendered).toContain('[2/2 agents]')

      // Open /agents panel, verify model & preview are rendered, press `x` to interrupt selected running child.
      chunks.length = 0
      await engine.submit('/agents')
      await new Promise(resolve => setTimeout(resolve, 80))
      const panelRendered = stripAnsi(chunks.join(''))
      expect(panelRendered).toContain('❖ Subagents')
      expect(panelRendered).toContain('[qwen4-35b-a3b-ud-iq3_xxs]')
      expect(panelRendered).toContain('Collected 52 international headlines.')
      expect(panelRendered).toContain('x interrupt')

      stdin.write('x')
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(interrupt).toHaveBeenCalledWith(child1.agent.id, { kind: 'user' })

      // Close panel with Escape.
      stdin.write('\x1b')
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(engine.getState().subagentPanel).toBeNull()

      // Direct CLI shortcut `/agents stop cn-agent`.
      await engine.submit('/agents stop cn-agent')
      expect(interrupt).toHaveBeenCalledWith(child2.agent.id, { kind: 'user' })

      // Settle both children and verify WorkPanel collapses to done summary still showing models.
      chunks.length = 0
      child1.agent.status = 'idle'
      child2.agent.status = 'idle'
      emit('subagent/end', {
        runId: 'run-1',
        provider: 'spawn',
        parentSessionId: parent.agent.id,
        id: child1.agent.id,
        local: true,
        stopReason: 'completed',
      })
      emit('subagent/end', {
        runId: 'run-2',
        provider: 'spawn',
        parentSessionId: parent.agent.id,
        id: child2.agent.id,
        local: true,
        stopReason: 'cancelled',
      })
      await new Promise(resolve => setTimeout(resolve, 80))
      const settledRendered = stripAnsi(chunks.join(''))
      expect(settledRendered).toContain('❖ Subagents (2 done · /agents):')
      expect(settledRendered).toContain('✓ intl-agent [qwen4-35b-a3b-ud-iq3_xxs]')
      expect(settledRendered).toContain('✗ cn-agent [qwen4-35b-a3b-ud-iq3_xxs]')
      expect(settledRendered).toContain('[2 agents]')
    } finally {
      inst.unmount()
      engine.dispose()
    }
  })

  it('switches /agents focus between list and transcript with right/left arrows and scrolls transcript with up/down', async () => {
    const { engine, emit, parent, child1, child2 } = createHarness()
    // Populate child1 with enough messages so the transcript overflows the preview pane.
    child1.events.length = 0
    for (let i = 1; i <= 25; i++) {
      child1.events.push({
        type: 'assistant/message',
        time: Date.now() + i,
        data: { message: { content: [{ type: 'text', text: `Transcript line #${String(i).padStart(2, '0')} from intl-agent` }] } },
      })
    }

    const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: () => void; ref?: () => void; unref?: () => void }
    stdin.isTTY = true
    stdin.setRawMode = () => {}
    stdin.ref = () => {}
    stdin.unref = () => {}
    const chunks: string[] = []
    const stdout = new PassThrough() as PassThrough & { columns?: number; rows?: number; isTTY?: boolean }
    stdout.columns = 120
    stdout.rows = 24
    stdout.isTTY = true
    stdout.on('data', (buf: Buffer) => chunks.push(buf.toString('utf8')))

    const inst = render(
      createElement(App, {
        engine,
        version: '1.4.6',
        background: '#2e3440',
        initialHistory: [],
        onPersistHistory: () => {},
        onExit: () => {},
      }),
      { stdin: stdin as never, stdout: stdout as never, patchConsole: false },
    )

    try {
      await engine.resume(parent.agent.id, { clearScreen: false })
      await new Promise(resolve => setTimeout(resolve, 40))

      emit('session/event', parent.session, {
        type: 'subagent/catalog',
        seq: 10,
        data: { childId: child1.agent.id, name: 'intl-agent', label: '抓取国际/英文板块热点', childCreatedAt: Date.now() },
      })
      emit('session/event', parent.session, {
        type: 'subagent/catalog',
        seq: 11,
        data: { childId: child2.agent.id, name: 'cn-agent', label: '抓取中文各垂直板块热点', childCreatedAt: Date.now() },
      })
      emit('subagent/start', { runId: 'run-1', provider: 'spawn', parentSessionId: parent.agent.id, id: child1.agent.id, local: true })
      emit('subagent/start', { runId: 'run-2', provider: 'spawn', parentSessionId: parent.agent.id, id: child2.agent.id, local: true })
      await new Promise(resolve => setTimeout(resolve, 60))

      chunks.length = 0
      await engine.submit('/agents')
      await new Promise(resolve => setTimeout(resolve, 80))
      const initialPanel = stripAnsi(chunks.join(''))
      expect(initialPanel).toContain('▸ Agents (↑/↓)')
      expect(initialPanel).toContain('→/enter scroll')
      expect(initialPanel).toContain('Transcript line #25 from intl-agent')
      expect(initialPanel).not.toContain('Transcript line #01 from intl-agent')

      // Press right arrow to move focus into the transcript pane.
      chunks.length = 0
      stdin.write('\x1b[C')
      await new Promise(resolve => setTimeout(resolve, 50))
      const contentFocused = stripAnsi(chunks.join(''))
      expect(contentFocused).toContain('  Agents (←)')
      expect(contentFocused).toContain('▸ intl-agent')
      expect(contentFocused).toContain('↑/↓ scroll · ← list')

      // Press `g` to jump to the top, then `↓` to scroll down without changing the selected subagent.
      chunks.length = 0
      stdin.write('g')
      await new Promise(resolve => setTimeout(resolve, 50))
      const atTop = stripAnsi(chunks.join(''))
      expect(atTop).toContain('Transcript line #01 from intl-agent')
      expect(atTop).toContain('▸ intl-agent')

      chunks.length = 0
      stdin.write('\x1b[B')
      await new Promise(resolve => setTimeout(resolve, 50))
      const scrolledDown = stripAnsi(chunks.join(''))
      expect(scrolledDown).toContain('▸ intl-agent')
      expect(scrolledDown).not.toContain('Transcript line #01 from intl-agent')

      // Press left arrow to return focus to the list, then down arrow to select cn-agent.
      chunks.length = 0
      stdin.write('\x1b[D')
      await new Promise(resolve => setTimeout(resolve, 50))
      const backToList = stripAnsi(chunks.join(''))
      expect(backToList).toContain('▸ Agents (↑/↓)')

      chunks.length = 0
      stdin.write('\x1b[B')
      await new Promise(resolve => setTimeout(resolve, 80))
      const switchedAgent = stripAnsi(chunks.join(''))
      expect(switchedAgent).toContain('Collected 60 Chinese vertical items.')
    } finally {
      inst.unmount()
      engine.dispose()
    }
  })

  it('surfaces subagent calls prominently in ActivityGroupView instead of hiding them under +N', async () => {
    const tools: ToolItem[] = [
      { kind: 'tool', id: 't1', name: 'subagent', summary: 'intl-agent · 抓取国际/英文板块热点', status: 'ok', output: '', fullOutput: '' },
      { kind: 'tool', id: 't2', name: 'subagent', summary: 'cn-agent · 抓取中文各垂直板块热点', status: 'ok', output: '', fullOutput: '' },
      { kind: 'tool', id: 't3', name: 'bash', summary: 'cd /home/sakuya007/Work', status: 'ok', output: '', fullOutput: '' },
    ]
    const chunks: string[] = []
    const stdout = new PassThrough() as PassThrough & { columns?: number; rows?: number; isTTY?: boolean }
    stdout.columns = 120
    stdout.rows = 10
    stdout.isTTY = true
    stdout.on('data', (buf: Buffer) => chunks.push(buf.toString('utf8')))

    const inst = render(createElement(ActivityGroupView, { tools, live: false, maxCols: 118 }), {
      stdout: stdout as never,
      patchConsole: false,
    })
    try {
      await new Promise(resolve => setTimeout(resolve, 40))
      const rendered = stripAnsi(chunks.join(''))
      expect(rendered).toContain('Ran 3 tools')
      expect(rendered).toContain('2 subagents: intl-agent, cn-agent')
      expect(rendered).toContain('Bash: cd /home/sakuya007/Work')
    } finally {
      inst.unmount()
    }
  })
})
