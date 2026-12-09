import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { TuiEngine } from '../engine.ts'
import { DARK_THEME, isLightHex, LIGHT_THEME, paletteForBackground } from '../theme.ts'
import { formatOsc8Link } from '../ui/markdown.tsx'
import { displayWidth } from '../ui/text.ts'
import { readWebMcpConfig, readWebRowConfig } from '../web-config.ts'

const tempDirs: string[] = []
function makeTempDir(prefix = 'captura-trackc-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('theme.ts — adaptive Omarchy light/dark palette', () => {
  it('selects LIGHT_THEME for bright backgrounds and DARK_THEME for dark backgrounds', () => {
    expect(isLightHex('#eff1f5')).toBe(true)
    expect(isLightHex('#2e3440')).toBe(false)
    expect(paletteForBackground('#eff1f5')).toBe(LIGHT_THEME)
    expect(paletteForBackground('#2e3440')).toBe(DARK_THEME)
  })
})

describe('markdown.tsx — OSC-8 clickable hyperlinks', () => {
  it('wraps safe http(s)/file links in OSC-8 without adding visual column width, and refuses unsafe schemes', () => {
    const link = formatOsc8Link('Docs', 'https://example.com/docs')
    expect(link).toBe('\x1b]8;;https://example.com/docs\x07Docs\x1b]8;;\x07')
    expect(displayWidth(link)).toBe(4)
    expect(formatOsc8Link('XSS', 'javascript:alert(1)')).toBe('XSS')
  })
})

describe('web-config.ts — insert blocks, disabled rows, !!js tags, and standalone MCP servers', () => {
  it('flattens - insert blocks, respects disabled: true, strips !!js tags, and merges standalone MCP rows', () => {
    const home = makeTempDir()
    const webDir = join(home, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })
    writeFileSync(join(webDir, 'cordis.patch.yml'), [
      '- insert:',
      '    - id: custom-row',
      '      config:',
      '        ok: true',
      '        dyn: !!js process.cwd()',
      '    - id: github-mcp',
      '      name: "@deepseek-ai/dsh-mcp-manager/server"',
      '      config:',
      '        name: github',
      '        transport: stdio',
      '        command: npx',
      '- id: disabled-row',
      '  config:',
      '    value: 1',
      '- id: disabled-row',
      '  disabled: true',
      '- id: mcp-manager',
      '  config:',
      '    servers:',
      '      localfs:',
      '        transport: stdio',
      '        command: fs-mcp',
    ].join('\n'))

    expect(readWebRowConfig(home, 'custom-row', {})).toEqual({ ok: true })
    expect(readWebRowConfig(home, 'disabled-row', { fallback: true })).toEqual({ fallback: true })
    expect(readWebMcpConfig(home)).toEqual({
      servers: {
        localfs: { transport: 'stdio', command: 'fs-mcp' },
        github: { transport: 'stdio', command: 'npx' },
      },
    })
  })
})

describe('engine.ts — Track C commands (/mcp, /diff, /usage, /context, /rename, /fork, /jobs, compaction)', () => {
  type EventHandler = (...args: unknown[]) => unknown

  function createTrackCEnv() {
    const dir = makeTempDir()
    const handlers = new Map<string, EventHandler[]>()
    const jobListeners: ((event: unknown) => void)[] = []
    let mcpServers: any[] = [
      { name: 'localfs', configured: true, status: { state: 'connected', toolCount: 4, connectedAt: Date.now() } },
      { name: 'github', configured: true, status: { state: 'waiting-credentials', lastError: 'missing token' } },
    ]
    let currentJobs: any[] = [
      { id: 'job-1', kind: 'bash', label: 'pnpm build', status: 'running' },
    ]
    let sessionTitle = 'Initial Title'
    const createdAgents: any[] = []

    const makeAgent = (id: string, seedEvents: any[] = []) => {
      const events = [...seedEvents]
      return {
        id,
        status: 'idle',
        session: {
          id,
          header: { id, cwd: dir, createdAt: Date.now() },
          snapshotEvents: () => events,
        },
        inbox: { nextStep: [], nextTurn: [], clear: vi.fn() },
        model: {
          current: () => ({ provider: 'local', model: 'qwen', reasoningEffort: 'high' }),
          select: vi.fn(),
        },
        followup: vi.fn(),
        steer: vi.fn(),
        cancel: vi.fn(),
        _pushEvent: (ev: any) => { events.push(ev) },
      }
    }

    const mcpRestart = vi.fn(async () => {})
    const mcpProbe = vi.fn(async () => ({ ok: true, toolNames: ['read_file', 'search'] }))
    const jobsKill = vi.fn(() => 'requested' as const)
    const jobsReadAt = vi.fn(() => ({ chunks: [{ offset: 0, text: 'build line 1\nbuild ok\n' }], next: 22, lossy: false }))
    const titleRename = vi.fn((_session: unknown, title: string) => {
      sessionTitle = title
      return { title }
    })
    const diffFn = vi.fn(async () => ({
      kind: 'text',
      path: 'src/app.ts',
      display: 'src/app.ts',
      before: true,
      after: true,
      coarse: false,
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-const a = 1', '+const a = 2'] }],
    }))

    const services: Record<string, unknown> = {
      agents: {
        get: () => undefined,
        create: vi.fn(async ({ sessionId, seed }: any) => {
          const agent = makeAgent(sessionId, seed ?? [
            { seq: 0, time: Date.now(), type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } },
          ])
          createdAgents.push(agent)
          return { agent, dispose: vi.fn(async () => {}) }
        }),
      },
      agentDefaultModel: { currentSelection: () => ({ provider: 'local', model: 'qwen' }) },
      mcpManager: {
        list: () => mcpServers,
        restart: mcpRestart,
        probe: mcpProbe,
      },
      workspaceChanges: {
        summary: () => ({
          turn: 1,
          cwd: dir,
          total: 1,
          added: 1,
          deleted: 1,
          files: [{ path: 'src/app.ts', display: 'src/app.ts', added: 1, deleted: 1 }],
        }),
        diff: diffFn,
      },
      tokenMeter: {
        contextPressure: () => ({ pressureTokens: 4000, contextWindow: 100_000 }),
        measure: () => ({ baseline: { kind: 'usage', tokens: 4000 }, totalTokens: 4000 }),
      },
      sessionProjections: {
        snapshot: (_session: unknown, keys?: readonly string[]) => {
          const values: Record<string, unknown> = {}
          if (keys === undefined || keys.includes('tokenUsage')) {
            values.tokenUsage = { uncachedInputTokens: 2000, outputTokens: 500, cacheReadTokens: 8000, cacheWriteTokens: 0 }
          }
          if (keys === undefined || keys.includes('contextBreakdown')) {
            values.contextBreakdown = { systemTokens: 1000, toolsTokens: 500, messageTokens: 2500 }
          }
          return { values }
        },
        stateOf: (_session: unknown, key: string) => {
          // Simulate raw internal state shape to ensure fallback unwrapping also works safely.
          if (key === 'tokenUsage') {
            return { totals: { uncachedInputTokens: 2000, outputTokens: 500, cacheReadTokens: 8000, cacheWriteTokens: 0 }, last: null }
          }
          if (key === 'contextBreakdown') {
            return { systems: [], surfaceTokens: 4000, breakdown: { systemTokens: 1000, toolsTokens: 500, messageTokens: 2500 } }
          }
          return undefined
        },
      },
      sessionTitle: {
        get: () => ({ title: sessionTitle }),
        rename: titleRename,
      },
      jobs: {
        list: () => currentJobs,
        readAt: jobsReadAt,
        kill: jobsKill,
        events: {
          subscribe: (_filter: unknown, listener: (event: unknown) => void) => {
            jobListeners.push(listener)
            return () => {}
          },
        },
      },
    }

    const ctx = {
      get: (name: string) => services[name],
      on: (event: string, fn: EventHandler) => {
        const list = handlers.get(event) ?? []
        list.push(fn)
        handlers.set(event, list)
        return () => {}
      },
    } as unknown as Context

    const engine = new TuiEngine(ctx, dir, join(dir, 'tui-commands.json'))
    return {
      engine,
      handlers,
      createdAgents,
      mcpRestart,
      mcpProbe,
      jobsKill,
      jobsReadAt,
      titleRename,
      diffFn,
      setMcpServers: (next: any[]) => { mcpServers = next },
      setJobs: (next: any[]) => { currentJobs = next },
      emitJobEvent: (ev: unknown) => { for (const fn of jobListeners) fn(ev) },
    }
  }

  it('tracks MCP issue count live and supports /mcp list, probe, and restart', async () => {
    const env = createTrackCEnv()
    expect(env.engine.getState().mcpIssueCount).toBe(1)

    await env.engine.submit('/mcp')
    const listNotice = env.engine.getState().done.at(-1)
    expect(listNotice).toMatchObject({ kind: 'notice', tone: 'info' })
    expect((listNotice as { text: string }).text).toContain('localfs')
    expect((listNotice as { text: string }).text).toContain('waiting-credentials')

    await env.engine.submit('/mcp probe localfs')
    expect(env.mcpProbe).toHaveBeenCalledWith('localfs', expect.any(Object))
    expect((env.engine.getState().done.at(-1) as { text: string }).text).toContain('read_file')

    env.setMcpServers([{ name: 'localfs', configured: true, status: { state: 'connected', toolCount: 4, connectedAt: Date.now() } }])
    await env.engine.submit('/mcp restart github')
    expect(env.mcpRestart).toHaveBeenCalledWith('github')
    expect(env.engine.getState().mcpIssueCount).toBe(0)
    env.engine.dispose()
  })

  it('renders /diff item from workspaceChanges.diff() and attaches tool callDetail to approvals', async () => {
    const env = createTrackCEnv()
    await env.engine.submit('edit app.ts')
    const agent = env.createdAgents[0]

    // Simulate a tool/call followed by approval/request referencing callId
    agent._pushEvent({ seq: 2, type: 'tool/call', data: { callId: 'call-99', name: 'bash', arguments: '{"command":"rm -rf dist"}' } })
    const approvalHandler = env.handlers.get('approval/request')![0]!
    const approvalPromise = approvalHandler({ agent, toolName: 'bash', callId: 'call-99', reason: 'Needs permission' }, () => 'rejected') as Promise<string>
    expect(env.engine.getState().approval).toMatchObject({
      toolName: 'bash',
      callId: 'call-99',
      callDetail: 'rm -rf dist',
    })
    env.engine.answerApproval('allowed-once')
    expect(await approvalPromise).toBe('allowed-once')

    // Emit workspace/changes then run /diff
    const sessionEventHandler = env.handlers.get('session/event')![0]!
    sessionEventHandler(agent.session, { seq: 5, type: 'workspace/changes', data: {} })
    await env.engine.submit('/diff')
    expect(env.diffFn).toHaveBeenCalledWith(agent.session.id, 5, 0, expect.any(AbortSignal))
    expect(env.engine.getState().done.at(-1)).toMatchObject({
      kind: 'diff',
      display: 'src/app.ts',
      added: 1,
      deleted: 1,
    })
    env.engine.dispose()
  })

  it('supports /usage, /context, /rename, /fork, /jobs tail|kill, live job updates, and compaction notices', async () => {
    const env = createTrackCEnv()
    await env.engine.submit('start')
    const agent = env.createdAgents[0]
    expect(env.engine.getState().sessionTitle).toBe('Initial Title')
    expect(env.engine.getState().jobs).toHaveLength(1)

    await env.engine.submit('/usage')
    expect((env.engine.getState().done.at(-1) as { text: string }).text).toContain('80% cache hit')

    await env.engine.submit('/context')
    const ctxText = (env.engine.getState().done.at(-1) as { text: string }).text
    expect(ctxText).toContain('System')
    expect(ctxText).toContain('Tools')
    expect(ctxText).toContain('Messages')

    await env.engine.submit('/rename My Custom Title')
    expect(env.titleRename).toHaveBeenCalled()
    expect(env.engine.getState().sessionTitle).toBe('My Custom Title')

    await env.engine.submit('/jobs tail job-1')
    expect(env.jobsReadAt).toHaveBeenCalled()
    expect((env.engine.getState().done.at(-1) as { text: string }).text).toContain('build ok')

    env.setJobs([])
    await env.engine.submit('/jobs kill job-1')
    expect(env.jobsKill).toHaveBeenCalled()
    env.emitJobEvent({ type: 'settled', job: { id: 'job-1', status: 'killed' } })
    expect(env.engine.getState().jobs).toHaveLength(0)

    const sessionEventHandler = env.handlers.get('session/event')![0]!
    sessionEventHandler(agent.session, { seq: 9, type: 'compaction/end', data: {} })
    expect((env.engine.getState().done.at(-1) as { text: string }).text).toContain('Context compacted')

    await env.engine.submit('/fork')
    expect(env.createdAgents).toHaveLength(2)
    expect((env.engine.getState().done.find(i => i.kind === 'notice' && i.text.includes('Forked')) as { text: string } | undefined)?.text).toContain('Forked')
    env.engine.dispose()
  })
})
