import { mkdtempSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createElement } from 'react'
import { render, renderToString } from 'ink'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { extractDroppedFilePaths, splitPathTokens } from '../attachments.ts'
import { TuiEngine, type Item } from '../engine.ts'
import { extractLocalImagePaths, imageCacheKey, parseMagickDimensions } from '../images.ts'
import { parseArgs } from '../index.ts'
import { App } from '../ui/App.tsx'
import { fitTableWidths, Markdown, parseBlocks, splitRow, tokenizeInline, visibleText, wrapTableCell } from '../ui/markdown.tsx'
import { ActivityGroupView, collectDetailGroups, DetailPanel, Header, projectTranscript } from '../ui/views.tsx'
import {
  clipCells,
  clipCellsStart,
  displayWidth,
  graphemeAt,
  nextGraphemeOffset,
  offsetForVisualColumn,
  prevGraphemeOffset,
  sanitizeTerminalText,
  stripAnsi,
  visualColumnAt,
} from '../ui/text.ts'
import { extractLastCodeBlock, matchWorkspaceFiles, refreshWorkspaceFiles } from '../workspace.ts'

const tempDirs: string[] = []
function makeTempDir(prefix = 'captura-tui-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('ui/text.ts — grapheme math, column width, and terminal sanitization', () => {
  it('measures ASCII, CJK, ANSI escapes, combining marks, and ZWJ emoji accurately', () => {
    expect(displayWidth('hello')).toBe(5)
    expect(displayWidth('你好')).toBe(4)
    expect(displayWidth('\x1b[31mred\x1b[0m')).toBe(3)
    expect(displayWidth('e\u0301')).toBe(1)
    expect(displayWidth('😀')).toBe(2)
    expect(displayWidth('👨‍👩‍👧‍👦')).toBe(2)
    expect(displayWidth('a\tb', 4)).toBe(5)
  })

  it('navigates and reads grapheme boundaries without splitting surrogate pairs', () => {
    const text = 'a😀b'
    expect(nextGraphemeOffset(text, 0)).toBe(1)
    expect(nextGraphemeOffset(text, 1)).toBe(3)
    expect(prevGraphemeOffset(text, 3)).toBe(1)
    expect(graphemeAt(text, 1)).toEqual({ segment: '😀', end: 3 })
  })

  it('maps visual columns cleanly between CJK and ASCII lines', () => {
    const cjk = '你好世界'
    expect(visualColumnAt(cjk, 2)).toBe(4)
    expect(offsetForVisualColumn('abcdef', 4)).toBe(4)
    expect(offsetForVisualColumn(cjk, 4)).toBe(2)
  })

  it('sanitizes ANSI cursor/screen escapes and carriage-return progress bars', () => {
    expect(sanitizeTerminalText('\x1b[2J\x1b[Hhello\x1b[32m world\x1b[0m')).toBe('hello world')
    expect(sanitizeTerminalText('10%   \r50%   \r100% done')).toBe('100% done')
  })

  it('clips both ends at grapheme boundaries', () => {
    expect(clipCells('你好世界abc', 5)).toBe('你好…')
    expect(clipCellsStart('abcdef1234', 6)).toBe('…f1234')
  })
})

describe('ui/markdown.tsx — inline lexer, tables, and code fences', () => {
  it('preserves snake_case identifiers instead of turning them italic', () => {
    expect(visibleText('Call ask_user_question and my_var_name now')).toBe('Call ask_user_question and my_var_name now')
    const tokens = tokenizeInline('ask_user_question _real italic_ ~~gone~~ [wiki](https://en.wikipedia.org/wiki/Foo_(bar))')
    expect(tokens.some(t => t.kind === 'italic' && t.text === 'real italic')).toBe(true)
    expect(tokens.some(t => t.kind === 'italic' && t.text === 'user')).toBe(false)
    expect(tokens.some(t => t.kind === 'strike' && t.text === 'gone')).toBe(true)
    expect(tokens.some(t => t.kind === 'link' && t.label === 'wiki' && t.url.endsWith('(bar)'))).toBe(true)
  })

  it('splits pipe tables respecting escaped pipes and pipes inside inline code', () => {
    expect(splitRow('| `a | b` | c \\| d | normal |')).toEqual(['`a | b`', 'c | d', 'normal'])
  })

  it('parses tilde fences, 4-backtick nested fences, and outer-pipe-optional tables', () => {
    const md = [
      '````markdown',
      '```ts',
      'const x = 1',
      '```',
      '````',
      '',
      '~~~c#',
      'Console.WriteLine("hi");',
      '~~~',
      '',
      'ColA | ColB',
      '-|-',
      'foo | bar',
    ].join('\n')
    const blocks = parseBlocks(md)
    const codes = blocks.filter(b => b.kind === 'code')
    expect(codes).toHaveLength(2)
    expect(codes[0]).toMatchObject({ kind: 'code', lang: 'markdown', lines: ['```ts', 'const x = 1', '```'] })
    expect(codes[1]).toMatchObject({ kind: 'code', lang: 'c#', lines: ['Console.WriteLine("hi");'] })
    const tables = blocks.filter(b => b.kind === 'table')
    expect(tables).toHaveLength(1)
    expect(tables[0]).toMatchObject({ header: ['ColA', 'ColB'], rows: [['foo', 'bar']] })
  })

  it('clamps table column widths to stay inside maxCols', () => {
    const fitted = fitTableWidths([40, 40, 20], 60)
    const totalRenderedWidth = fitted.reduce((s, w) => s + w, 0) + fitted.length * 3 + 1
    expect(totalRenderedWidth).toBeLessThanOrEqual(60)
  })

  it('wraps wide CJK/Latin table cells without truncation and preserves inline styles across line breaks', () => {
    const lines = wrapTableCell('Christopher Rodriguez；**二级谋杀+非预谋杀人**，详见 [文档](https://example.com/a)', 20)
    expect(lines.length).toBeGreaterThan(2)
    for (const line of lines) {
      expect(line.width).toBeLessThanOrEqual(20)
    }
    // No content is dropped or ellipsized, and bold + link spans survive wrapping.
    const joined = lines.map(l => l.spans.map(s => s.text).join('')).join('')
    expect(joined).toBe('ChristopherRodriguez；二级谋杀+非预谋杀人，详见 文档')
    expect(joined).not.toContain('…')
    const boldText = lines.flatMap(l => l.spans).filter(s => s.kind === 'bold').map(s => s.text).join('')
    expect(boldText).toBe('二级谋杀+非预谋杀人')
    const linkSpans = lines.flatMap(l => l.spans).filter(s => s.kind === 'link')
    expect(linkSpans.map(s => s.text).join('')).toBe('文档')
    expect(linkSpans.every(s => s.url === 'https://example.com/a')).toBe(true)

    // Explicit <br> splits plain text but stays literal inside inline code.
    const brLines = wrapTableCell('第一行<br/>第二行 `<br>`', 40)
    expect(brLines).toHaveLength(2)
    expect(brLines[0]!.spans.map(s => s.text).join('')).toBe('第一行')
    expect(brLines[1]!.spans.map(s => s.text).join('')).toBe('第二行 <br>')
  })

  it('renders wide Markdown tables wrapped inside maxCols with aligned borders and zero ellipsis truncation', () => {
    const md = [
      '| 嫌疑人 | 年龄 | 身份 | 指控与命运 |',
      '|---|---|---|---|',
      '| 男，主犯 | 17岁 | 与15岁少女系情侣 | 大陪审团正式起诉，**按成人程序**受审；最高 **25年至终身监禁** |',
      '| 男，踩头者 | 12岁（12月3日刚满13） | Christopher Rodriguez；长期无人监管：近期涉另两起未结案件（打女同学、袭无家可归者） | 12月7日指控升级为**二级谋杀+非预谋杀人**；现被安置在**非封闭式**设施 |',
    ].join('\n')
    const rendered = renderToString(createElement(Markdown, { text: md, maxCols: 96 }), { columns: 96 })
    const plain = stripAnsi(rendered)
    const rows = plain.split('\n')

    // Every visual row aligns to the exact same rendered table width (<= 96).
    const rowWidths = new Set(rows.map(row => displayWidth(row)))
    expect(rowWidths.size).toBe(1)
    expect([...rowWidths][0]).toBeLessThanOrEqual(96)

    // Zero truncation: reconstruct each column across wrapped lines and verify full text survives.
    expect(plain).not.toContain('…')
    const dataRows = rows.filter(r => r.startsWith('│'))
    const colText = (colIdx: number): string =>
      dataRows.map(r => r.split('│')[colIdx + 1]!.trim()).join('')
    expect(colText(2)).toContain('袭无家可归者）')
    expect(colText(3)).toContain('25年至终身监禁')
    expect(colText(3)).toContain('非封闭式设施')
    // Wrapped body rows are separated by horizontal rules (top header rule + inter-row divider).
    expect(rows.filter(r => r.startsWith('├')).length).toBe(2)

    // Compact tables that fit on single lines omit extra inter-row dividers.
    const compact = renderToString(createElement(Markdown, { text: '| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |', maxCols: 80 }), { columns: 80 })
    expect(stripAnsi(compact).split('\n').filter(r => r.startsWith('├')).length).toBe(1)
  })
})

describe('workspace.ts, attachments.ts, images.ts, and index.ts', () => {
  it('extracts the last code block across nested 4-backtick and tilde fences', () => {
    const md = 'Inline ```tick``` text\n\n````md\n```js\n1\n```\n````\n\n~~~py\nprint(42)\n~~~'
    expect(extractLastCodeBlock(md)).toBe('print(42)')
  })

  it('scans workspace files asynchronously, honoring .gitignore and skipping directory symlinks', async () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, '.gitignore'), 'ignored_dir/\n')
    mkdirSync(join(dir, 'ignored_dir'))
    writeFileSync(join(dir, 'ignored_dir', 'secret.txt'), 'x')
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'app.ts'), 'export {}')
    symlinkSync(join(dir, 'src'), join(dir, 'src-link'))

    const files = await refreshWorkspaceFiles(dir)
    expect(files).toContain('src/app.ts')
    expect(files).not.toContain('ignored_dir/secret.txt')
    expect(files).not.toContain('src-link')
    expect(matchWorkspaceFiles(dir, 'app')).toContain('src/app.ts')
  })

  it('parses paths with spaces, matching quotes, and CJK characters', () => {
    const dir = makeTempDir()
    const file = join(dir, '报告 01.txt')
    writeFileSync(file, 'ok')
    expect(splitPathTokens(`'${file}'`)).toEqual([file])
    expect(extractDroppedFilePaths(`"${file}"`, dir)).toEqual([file])
    // Mismatched quotes should not silently strip.
    expect(extractDroppedFilePaths(`"${file}'`, dir)).toBeUndefined()
  })

  it('extracts CJK and spaced local image paths while ignoring HTTP URLs', () => {
    const dir = makeTempDir()
    const cjkImg = join(dir, '架构图.png')
    const spacedImg = join(dir, 'my chart.png')
    writeFileSync(cjkImg, 'png')
    writeFileSync(spacedImg, 'png')

    const text = [
      `See ![diagram](<${spacedImg}>) and ./架构图.png`,
      `Remote https://example.com${cjkImg} must not match twice or falsely.`,
    ].join('\n')
    const found = extractLocalImagePaths(text, dir)
    expect(found).toContain(spacedImg)
    expect(found).toContain(cjkImg)

    const remoteOnly = extractLocalImagePaths(`Visit https://example.com${cjkImg} now`, dir)
    expect(remoteOnly).toEqual([])
  })

  it('parses ImageMagick dimension marker even after libpng warnings and invalidates cache on mtime change', () => {
    const stderr = 'libpng warning: iCCP: known incorrect sRGB profile 12 34\nCAPTURA_DIM:38 20\n'
    expect(parseMagickDimensions(stderr)).toEqual({ width: 38, height: 20 })

    const dir = makeTempDir()
    const img = join(dir, 'plot.png')
    writeFileSync(img, 'v1')
    const k1 = imageCacheKey({ kind: 'path', path: img }, 38, 10, '#2e3440')
    writeFileSync(img, 'v2-updated')
    utimesSync(img, new Date(Date.now() + 2000), new Date(Date.now() + 2000))
    const k2 = imageCacheKey({ kind: 'path', path: img }, 38, 10, '#2e3440')
    expect(k2).not.toBe(k1)
  })

  it('accepts --subagents and --no-subagents in parseArgs', () => {
    expect(parseArgs(['--subagents', '--continue'])).toEqual({ resume: undefined, continueLatest: true })
    expect(parseArgs(['--no-subagents', '-r', 'session-1'])).toEqual({ resume: 'session-1', continueLatest: false })
    expect(parseArgs(['--help'])).toBe('help')
    expect(() => parseArgs(['--bogus'])).toThrow(/unknown argument/)
  })
})

describe('engine.ts — lifecycle, lock disposal, approval queues, skills, and context meter', () => {
  type EventHandler = (...args: unknown[]) => unknown

  function createMockEnv(opts?: {
    readonly skills?: readonly { readonly name: string; readonly description: string }[]
    readonly initialCwd?: string
  }) {
    const dir = makeTempDir('captura-engine-')
    const handlers = new Map<string, EventHandler[]>()
    const disposers: ReturnType<typeof vi.fn>[] = []
    const createdAgents: any[] = []
    const resumedAgents: any[] = []
    let measuredTokens = 10_000
    let pressureTokens = 10_000
    let contextWindow = 128_000

    const makeAgent = (id: string, cwd: string, status: 'idle' | 'running' = 'idle', events: any[] = []) => {
      const agent = {
        id,
        status,
        session: {
          id,
          header: { id, cwd, createdAt: Date.now() },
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
      }
      return agent
    }

    const agentsService = {
      get: vi.fn(() => undefined),
      create: vi.fn(async ({ sessionId, meta }: any) => {
        const agent = makeAgent(sessionId, meta.cwd)
        const dispose = vi.fn(async () => {})
        createdAgents.push(agent)
        disposers.push(dispose)
        return { agent, dispose }
      }),
      resume: vi.fn(async ({ resumeSessionId }: any) => {
        const agent = makeAgent(resumeSessionId, '/other/project', 'running', [
          { seq: 1, type: 'tool/call', data: { callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' } },
        ])
        const dispose = vi.fn(async () => {})
        resumedAgents.push(agent)
        disposers.push(dispose)
        return { agent, dispose }
      }),
    }

    const skillsList = vi.fn(async () => opts?.skills ?? [{ name: 'pdf', description: 'PDF helper' }])
    const commandsExecute = vi.fn(async () => ({ commandId: 'cmd-1', result: { kind: 'success', text: 'ok' } }))
    const commandsService = {
      list: vi.fn(() => [{ name: 'compact', description: 'Compact' }, { name: 'plan', description: 'Plan' }]),
      find: vi.fn((_agent: unknown, name: string) => (name === 'compact' || name === 'plan' ? {} : undefined)),
      execute: commandsExecute,
    }

    const services: Record<string, unknown> = {
      agents: agentsService,
      agentDefaultModel: { currentSelection: () => ({ provider: 'local', model: 'qwen' }) },
      skills: { list: skillsList },
      commands: commandsService,
      tokenMeter: {
        contextPressure: () => ({ pressureTokens, contextWindow }),
        measure: () => ({ baseline: { kind: 'usage', tokens: measuredTokens }, totalTokens: measuredTokens }),
      },
      sessionQuery: {
        readTitle: async () => ({ title: 'Other Project Session' }),
      },
    }

    const ctx = {
      get: (name: string) => services[name],
      on: (event: string, fn: EventHandler) => {
        const list = handlers.get(event) ?? []
        list.push(fn)
        handlers.set(event, list)
        return () => {
          const idx = list.indexOf(fn)
          if (idx !== -1) list.splice(idx, 1)
        }
      },
    } as unknown as Context

    const engine = new TuiEngine(ctx, opts?.initialCwd ?? dir, join(dir, 'tui-commands.json'))
    return {
      engine,
      handlers,
      agentsService,
      disposers,
      createdAgents,
      resumedAgents,
      skillsList,
      commandsExecute,
      setTokens: (m: number, p: number) => { measuredTokens = m; pressureTokens = p },
    }
  }

  it('disposes owned AgentHandle on newSession, resume, and engine.dispose (no write-lock leaks)', async () => {
    const env = createMockEnv()
    await env.engine.submit('hello world')
    expect(env.agentsService.create).toHaveBeenCalledTimes(1)
    expect(env.disposers[0]).not.toHaveBeenCalled()

    await env.engine.newSession(false)
    expect(env.disposers[0]).toHaveBeenCalledTimes(1)

    await env.engine.resume('session-remote')
    expect(env.engine.getState().cwd).toBe('/other/project')
    // Running live tool is preserved when resuming an active agent.
    expect(env.engine.getState().live).toHaveLength(1)
    expect(env.engine.getState().live[0]).toMatchObject({ kind: 'tool', status: 'running' })

    env.engine.dispose()
    expect(env.disposers[1]).toHaveBeenCalledTimes(1)
  })

  it('queues concurrent approval requests in FIFO order without deadlocking', async () => {
    const env = createMockEnv()
    await env.engine.submit('run tools')
    const agent = env.createdAgents[0]
    const approvalHandler = env.handlers.get('approval/request')![0]!

    const p1 = approvalHandler({ agent, toolName: 'bash', reason: 'first' }, () => 'rejected') as Promise<string>
    const p2 = approvalHandler({ agent, toolName: 'write', reason: 'second' }, () => 'rejected') as Promise<string>

    expect(env.engine.getState().approval).toMatchObject({ toolName: 'bash', reason: 'first' })
    env.engine.answerApproval('allowed-once')
    expect(await p1).toBe('allowed-once')

    expect(env.engine.getState().approval).toMatchObject({ toolName: 'write', reason: 'second' })
    env.engine.answerApproval('rejected')
    expect(await p2).toBe('rejected')
    expect(env.engine.getState().approval).toBeNull()
    env.engine.dispose()
  })

  it('does not create an empty session on unknown /typo, routes /<skill> to sendPrompt, and passes scope+cwd to /skills', async () => {
    const env = createMockEnv()
    await env.engine.submit('/halp')
    expect(env.agentsService.create).not.toHaveBeenCalled()
    expect(env.engine.getState().done.at(-1)).toMatchObject({ kind: 'notice', tone: 'error', text: 'Unknown command /halp' })

    // `/pdf` matches installed skill -> falls back to sendPrompt
    await env.engine.submit('/pdf extract tables')
    expect(env.agentsService.create).toHaveBeenCalledTimes(1)
    expect(env.createdAgents[0].followup).toHaveBeenCalledTimes(1)

    // `/skills` passes `{ scope: agent, cwd }` (not `agent.ctx`)
    await env.engine.submit('/skills')
    const lastSkillsCall = env.skillsList.mock.calls.at(-1) as unknown[]
    expect(lastSkillsCall[0]).toMatchObject({ scope: env.createdAgents[0], cwd: env.engine.getState().cwd })
    env.engine.dispose()
  })

  it('reflects post-compaction token drop via tokenMeter.measure()', async () => {
    const env = createMockEnv()
    await env.engine.submit('hi')
    expect(env.engine.getState().contextUsage).toEqual({ used: 10_000, limit: 128_000 })

    // Compaction reduces measured surface tokens while pressureTokens stays at previous request prompt size.
    env.setTokens(2500, 10_000)
    await env.engine.submit('/compact')
    expect(env.engine.getState().contextUsage).toEqual({ used: 2500, limit: 128_000 })
    env.engine.dispose()
  })

  it('ticks outputTokens live during reasoning/text/tool-call deltas and snaps to authoritative usage', async () => {
    const env = createMockEnv()
    await env.engine.submit('stream test')
    const agent = env.createdAgents[0]
    const streamHandler = env.handlers.get('agent/assistant-stream')![0]!

    streamHandler({ agent, frame: { type: 'start' } })
    expect(env.engine.getState().outputTokens).toBe(0)

    streamHandler({ agent, frame: { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: '正在分析新闻来源并交叉核验关键细节' } } })
    const afterReasoning = env.engine.getState().outputTokens
    expect(afterReasoning).toBeGreaterThan(0)

    streamHandler({ agent, frame: { type: 'chunk', chunk: { type: 'text-delta', index: 1, text: 'Here is a detailed summary of the findings.' } } })
    const afterText = env.engine.getState().outputTokens
    expect(afterText).toBeGreaterThan(afterReasoning)

    streamHandler({ agent, frame: { type: 'chunk', chunk: { type: 'tool-call-delta', index: 2, id: 'c1', argumentsDelta: '{"command":"ls -la /tmp/test"}' } } })
    const afterTool = env.engine.getState().outputTokens
    expect(afterTool).toBeGreaterThan(afterText)

    // Authoritative usage chunk snaps cleanly to exact provider count.
    streamHandler({ agent, frame: { type: 'chunk', chunk: { type: 'usage', usage: { outputTokens: 128 } } } })
    expect(env.engine.getState().outputTokens).toBe(128)
    streamHandler({ agent, frame: { type: 'end', outcome: { kind: 'completed' } } })
    expect(env.engine.getState().outputTokens).toBe(128)
    env.engine.dispose()
  })
})

describe('ui/views.tsx — collapsed tool/thinking activity groups and DetailPanel', () => {
  const makeTool = (
    id: string,
    name: string,
    summary: string,
    opts?: { status?: 'running' | 'ok' | 'error' | 'interrupted'; output?: string; fullOutput?: string; turn?: number },
  ): Extract<Item, { kind: 'tool' }> => ({
    kind: 'tool',
    id,
    name,
    summary,
    status: opts?.status ?? 'ok',
    output: opts?.output ?? 'ok',
    fullOutput: opts?.fullOutput ?? opts?.output ?? 'ok',
    turn: opts?.turn ?? 1,
  })

  it('collapses contiguous tool/thinking runs per turn and keeps active current-turn tools in activeGroup', () => {
    const done: Item[] = [
      { kind: 'header', id: 'header-0' },
      { kind: 'user', id: 'u1', text: 'compare news' },
      { kind: 'thinking', id: 'r1', text: 'first thought', turn: 1 },
      makeTool('t1', 'bash', 'cd ~/Work/deep', { turn: 1 }),
      { kind: 'thinking', id: 'r2', text: 'second thought', turn: 1 },
      makeTool('t2', 'bash', 'curl https://example.com', { turn: 1 }),
      { kind: 'assistant', id: 'a1', text: 'First update.' },
      { kind: 'thinking', id: 'r3', text: 'pure thought only', turn: 1 },
      { kind: 'assistant', id: 'a2', text: 'Second update.' },
      makeTool('t3', 'write', 'report.md', { turn: 1 }),
    ]
    const live: Item[] = [makeTool('t4', 'bash', 'ls -la', { status: 'running', output: '', fullOutput: '', turn: 1 })]

    // While turn 1 is still busy, trailing tool t3 merges with live tool t4 in activeGroup.
    const busyView = projectTranscript(done, live, true, 1)
    expect(busyView.committed.map(entry => entry.kind)).toEqual(['item', 'item', 'activity', 'item', 'item'])
    const firstGroup = busyView.committed[2]!
    expect(firstGroup.kind).toBe('activity')
    if (firstGroup.kind === 'activity') expect(firstGroup.tools.map(t => t.id)).toEqual(['t1', 't2'])
    expect(busyView.activeGroup?.map(t => t.id)).toEqual(['t3', 't4'])

    // Once turn 1 finishes (busy=false), trailing tools commit into Static.
    const idleView = projectTranscript(done, [], false, 1)
    expect(idleView.committed.map(entry => entry.kind)).toEqual(['item', 'item', 'activity', 'item', 'item', 'activity'])
    expect(idleView.activeGroup).toBeNull()

    // When turn 2 starts without a user message (e.g. /goal round 2), turn 1 stays committed!
    const nextTurnView = projectTranscript(done, [], true, 2)
    expect(nextTurnView.committed).toHaveLength(6)
    expect(nextTurnView.activeGroup).toBeNull()
  })

  it('renders compact single-line ActivityGroupView and shows error previews on failed tools', () => {
    const bashGroup = [
      makeTool('t1', 'bash', 'ls -la'),
      makeTool('t2', 'bash', "git config --global --get-regexp '^user\\.'"),
    ]
    const renderedBash = stripAnsi(renderToString(createElement(ActivityGroupView, { tools: bashGroup, maxCols: 100 }), { columns: 100 }))
    expect(renderedBash).toContain('Ran 2 commands')
    expect(renderedBash).toContain('+1 ·')
    expect(renderedBash).toContain('(ctrl+o to expand)')

    const mixedWithError = [
      makeTool('t1', 'get_goal', 'get_goal'),
      makeTool('t2', 'bash', 'curl https://bad.invalid', { status: 'error', output: 'curl: (6) Could not resolve host' }),
    ]
    const renderedErr = stripAnsi(renderToString(createElement(ActivityGroupView, { tools: mixedWithError, maxCols: 100 }), { columns: 100 }))
    expect(renderedErr).toContain('Ran 2 tools')
    expect(renderedErr).toContain('1 failed')
    expect(renderedErr).toContain('Could not resolve host')

    // Live ticker mode renders the latest 3 steps and trailing live output lines while running.
    const liveTools = [
      makeTool('t1', 'bash', 'step-1', { output: 'old', fullOutput: 'old' }),
      makeTool('t2', 'bash', 'step-2', { output: 'mid', fullOutput: 'mid' }),
      makeTool('t3', 'job_output', 'bash-job-1', {
        output: '… +10 earlier lines\nline-a\nline-b\nline-c',
        fullOutput: 'line-0\nline-a\nline-b\nline-c',
      }),
      makeTool('t4', 'job_output', 'bash-job-1', { status: 'running', output: '', fullOutput: '' }),
    ]
    const renderedLive = stripAnsi(renderToString(
      createElement(ActivityGroupView, { tools: liveTools, live: true, maxTailLines: 3, maxCols: 100 }),
      { columns: 100 },
    ))
    expect(renderedLive).toContain('Running 4 tools')
    expect(renderedLive).not.toContain('step-1')
    expect(renderedLive).toContain('│ · Bash(step-2)')
    expect(renderedLive).toContain('│ · job_output(bash-job-1)')
    expect(renderedLive).toContain('│   line-a')
    expect(renderedLive).toContain('│   line-b')
    expect(renderedLive).toContain('│   line-c')
  })

  it('collects all collapsed groups across turns and lets DetailPanel browse any group or all groups', () => {
    const items: Item[] = [
      { kind: 'user', id: 'u1', text: 'first turn' },
      makeTool('t0', 'bash', 'echo earlier-turn', { output: 'earlier-turn', turn: 1 }),
      { kind: 'assistant', id: 'a0', text: 'Done turn 1' },
      { kind: 'user', id: 'u2', text: 'check repo' },
      { kind: 'thinking', id: 'r1', text: 'Inspecting workspace state carefully', turn: 2 },
      makeTool('t1', 'bash', 'mkdir -p out', { output: '', fullOutput: '', turn: 2 }),
      { kind: 'assistant', id: 'a1', text: 'Next step' },
      makeTool('t2', 'bash', 'curl https://arxiv.org', { output: 'arxiv result', turn: 2 }),
    ]
    const live: Item[] = [
      makeTool('t3', 'bash', 'pnpm test', { status: 'running', output: '', fullOutput: '', turn: 2 }),
    ]
    const groups = collectDetailGroups(items, live)
    expect(groups).toHaveLength(3)
    expect(groups[0]!.label).toContain('Ran 1 command')
    expect(groups[1]!.label).toContain('Ran 1 command')
    expect(groups[2]!.label).toContain('Running 2 commands')

    // Inspecting group 1 (earlier turn) in split view shows left list + right output from line 1.
    const renderedFirst = stripAnsi(renderToString(
      createElement(DetailPanel, { groups, selectedIndex: 0, focus: 'list', maxRows: 14, maxCols: 100, scroll: 0 }),
      { columns: 100 },
    ))
    expect(renderedFirst).toContain('[1/3]')
    expect(renderedFirst).toContain('▸ Groups (↑/↓)')
    expect(renderedFirst).toContain('Bash(echo earlier-turn)')
    expect(renderedFirst).not.toContain('Bash(pnpm test)')

    // Inspecting group 2 reveals thinking + empty-output tool.
    const renderedSecond = stripAnsi(renderToString(
      createElement(DetailPanel, { groups, selectedIndex: 1, focus: 'list', maxRows: 14, maxCols: 100, scroll: 0 }),
      { columns: 100 },
    ))
    expect(renderedSecond).toContain('[2/3]')
    expect(renderedSecond).toContain('Inspecting workspace state carefully')
    expect(renderedSecond).toContain('Bash(mkdir -p out)')
    expect(renderedSecond).toContain('(no output)')

    // Inspecting group 3 in content focus reveals both completed and running live tools.
    const renderedThird = stripAnsi(renderToString(
      createElement(DetailPanel, { groups, selectedIndex: 2, focus: 'content', maxRows: 14, maxCols: 100, scroll: 0 }),
      { columns: 100 },
    ))
    expect(renderedThird).toContain('[3/3]')
    expect(renderedThird).toContain('▸ Output (↑/↓ scroll')
    expect(renderedThird).toContain('Bash(curl https://arxiv.org)')
    expect(renderedThird).toContain('Bash(pnpm test)')
    expect(renderedThird).toContain('(running…)')

    // All-groups mode shows group dividers across the entire conversation.
    const renderedAll = stripAnsi(renderToString(
      createElement(DetailPanel, { groups, selectedIndex: 2, showAll: true, maxRows: 24, maxCols: 100, scroll: 0 }),
      { columns: 100 },
    ))
    expect(renderedAll).toContain('[All · 3]')
    expect(renderedAll).toContain('── [1/3]')
    expect(renderedAll).toContain('── [2/3]')
  })

  it('handles Ctrl+O, ↑/↓ group selection, → focus output, and ↑/↓ output scrolling in mounted App', async () => {
    const longOutput = Array.from({ length: 40 }, (_, idx) => `output-line-${idx + 1}`).join('\n')
    let state = {
      done: [
        { kind: 'header', id: 'header-0' },
        { kind: 'user', id: 'u1', text: 'run' },
        makeTool('t1', 'bash', 'first-cmd', { output: 'first-out', fullOutput: 'first-out', turn: 1 }),
        { kind: 'assistant', id: 'a1', text: 'mid' },
        makeTool('t2', 'bash', 'second-cmd', { output: longOutput, fullOutput: longOutput, turn: 1 }),
      ] as readonly Item[],
      live: [] as readonly Item[],
      stream: null,
      busy: false,
      turnStartedAt: null,
      outputTokens: 0,
      viewEpoch: 0,
      currentTurn: 1,
      approval: null,
      sessionBrowser: null,
      imageViewer: null,
      images: [],
      modelChoices: null,
      presetChoices: null,
      pluginPanel: null,
      question: null,
      pendingAttachments: [],
      inbox: [],
      contextUsage: null,
      planActive: false,
      goal: null,
      todos: [],
      jobs: [],
      subagents: [],
      subagentLimit: null,
      subagentPanel: null,
      mcpIssueCount: 0,
      verbose: false,
      subagentsEnabled: false,
      agentPreset: 'nosub',
      agentPresetLabel: '标准模式（无子代理）',
      agentPresetLocked: false,
      mode: 'workspace-write',
      provider: 'local',
      model: 'qwen',
      effort: undefined,
      sessionId: 's1',
      sessionTitle: '',
      cwd: '/tmp',
    }
    const listeners = new Set<() => void>()
    const fakeEngine = {
      subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
      getState: () => state,
      commands: () => [],
      toggleVerbose: () => {
        state = { ...state, verbose: !state.verbose }
        for (const fn of listeners) fn()
        return state.verbose
      },
      cycleMode: vi.fn(),
      cancel: vi.fn(),
      submit: vi.fn(async () => undefined),
      reportError: vi.fn(),
      attachFiles: vi.fn(() => 0),
      pasteFromClipboard: vi.fn(async () => ({})),
      removeLastAttachment: vi.fn(() => false),
      clearAttachments: vi.fn(),
      openSessionBrowser: vi.fn(async () => {}),
    } as unknown as TuiEngine

    const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: () => void; ref?: () => void; unref?: () => void }
    stdin.isTTY = true
    stdin.setRawMode = () => {}
    stdin.ref = () => {}
    stdin.unref = () => {}

    const chunks: string[] = []
    const stdout = new PassThrough() as PassThrough & { isTTY?: boolean; columns?: number; rows?: number }
    stdout.isTTY = true
    stdout.columns = 110
    stdout.rows = 30
    stdout.on('data', (chunk: Buffer) => { chunks.push(chunk.toString('utf8')) })

    const waitFrame = () => new Promise(resolve => setTimeout(resolve, 60))
    const lastOutput = () => stripAnsi(chunks.join(''))

    const instance = render(
      createElement(App, {
        engine: fakeEngine,
        version: '1.4.4',
        background: '#2e3440',
        initialHistory: [],
        onPersistHistory: () => {},
        onExit: () => {},
      }),
      {
        stdin: stdin as unknown as NodeJS.ReadStream,
        stdout: stdout as unknown as NodeJS.WriteStream,
        exitOnCtrlC: false,
        patchConsole: false,
      },
    )

    try {
      await waitFrame()
      // Open DetailPanel with Ctrl+O -> focuses group list on [2/2].
      stdin.write('\x0f')
      await waitFrame()
      expect(lastOutput()).toContain('[2/2]')
      expect(lastOutput()).toContain('output-line-1')

      // Press Up arrow -> switches to [1/2] (first-cmd)!
      chunks.length = 0
      stdin.write('\x1b[A')
      await waitFrame()
      expect(lastOutput()).toContain('[1/2]')
      expect(lastOutput()).toContain('first-out')

      // Press Down arrow -> switches back to [2/2] (second-cmd)!
      chunks.length = 0
      stdin.write('\x1b[B')
      await waitFrame()
      expect(lastOutput()).toContain('[2/2]')

      // Press Right arrow -> focuses output pane, then Down arrow scrolls lines!
      chunks.length = 0
      stdin.write('\x1b[C')
      await waitFrame()
      expect(lastOutput()).toContain('▸ Output (↑/↓ scroll')

      chunks.length = 0
      stdin.write('\x1b[B')
      await waitFrame()
      expect(lastOutput()).toContain('lines 3-')
    } finally {
      instance.unmount()
    }
  })

  it('clamps Header metadata to terminal width so long model/title lines never wrap into CAPTURA logo', () => {
    const props = {
      model: 'example-long-model-name-quantized-super-long-variant-suffix',
      effort: 'xhigh',
      cwd: '/tmp/work/very/deeply/nested/project/directory/with/long/name',
      version: '1.4.4',
      background: '#2e3440',
      subagentsEnabled: false,
      sessionTitle: '中文长会话标题示例与多列宽截断回归验证测试标题',
    }
    for (const columns of [130, 97, 62]) {
      const rendered = stripAnsi(renderToString(
        createElement(Header, { ...props, columns }),
        { columns },
      ))
      const lines = rendered.split('\n')
      for (const line of lines) {
        expect(displayWidth(line)).toBeLessThanOrEqual(columns - 2)
      }
      // Every logo row stays unbroken (all 6 shadow-block rows present).
      expect(lines.filter(line => line.includes('██')).length).toBe(5)
      expect(lines.some(line => line.includes('╚═════╝'))).toBe(true)
    }
  })

  it('clears scrollback before replaying <Static> on terminal resize to prevent duplicate banners', async () => {
    const state = {
      done: [
        { kind: 'header', id: 'header-0' },
        { kind: 'notice', id: 'n1', tone: 'info', text: 'Switched to 示例中文会话 (session-demo-001)' },
      ] as readonly Item[],
      live: [] as readonly Item[],
      stream: null,
      busy: false,
      turnStartedAt: null,
      outputTokens: 0,
      viewEpoch: 0,
      currentTurn: 0,
      approval: null,
      sessionBrowser: null,
      imageViewer: null,
      images: [],
      modelChoices: null,
      presetChoices: null,
      pluginPanel: null,
      question: null,
      pendingAttachments: [],
      inbox: [],
      contextUsage: null,
      planActive: false,
      goal: null,
      todos: [],
      jobs: [],
      subagents: [],
      subagentLimit: null,
      subagentPanel: null,
      mcpIssueCount: 0,
      verbose: false,
      subagentsEnabled: false,
      agentPreset: 'nosub',
      agentPresetLabel: '标准模式（无子代理）',
      agentPresetLocked: false,
      mode: 'workspace-write',
      provider: 'local',
      model: 'example-long-model-name-quantized-v1',
      effort: 'xhigh',
      sessionId: 'session-demo-001',
      sessionTitle: '示例中文会话',
      cwd: '/tmp/work',
    }
    const fakeEngine = {
      subscribe: () => () => {},
      getState: () => state,
      commands: () => [],
      toggleVerbose: () => false,
      cycleMode: vi.fn(),
      cancel: vi.fn(),
      submit: vi.fn(async () => undefined),
      reportError: vi.fn(),
      attachFiles: vi.fn(() => 0),
      pasteFromClipboard: vi.fn(async () => ({})),
      removeLastAttachment: vi.fn(() => false),
      clearAttachments: vi.fn(),
      openSessionBrowser: vi.fn(async () => {}),
    } as unknown as TuiEngine

    const stdin = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: () => void; ref?: () => void; unref?: () => void }
    stdin.isTTY = true
    stdin.setRawMode = () => {}
    stdin.ref = () => {}
    stdin.unref = () => {}

    const chunks: string[] = []
    const stdout = new PassThrough() as PassThrough & { isTTY?: boolean; columns?: number; rows?: number }
    stdout.isTTY = true
    stdout.columns = 160
    stdout.rows = 30
    stdout.on('data', (chunk: Buffer) => { chunks.push(chunk.toString('utf8')) })

    const clearCalls: (boolean | undefined)[] = []
    const instance = render(
      createElement(App, {
        engine: fakeEngine,
        version: '1.4.4',
        background: '#2e3440',
        initialHistory: [],
        onPersistHistory: () => {},
        onClearScreen: (preserveScrollback) => {
          clearCalls.push(preserveScrollback)
          chunks.length = 0
        },
        onExit: () => {},
      }),
      {
        stdin: stdin as unknown as NodeJS.ReadStream,
        stdout: stdout as unknown as NodeJS.WriteStream,
        exitOnCtrlC: false,
        patchConsole: false,
      },
    )

    try {
      await new Promise(resolve => setTimeout(resolve, 60))
      expect(clearCalls).toEqual([])

      // Narrowing from 160 -> 97 must clear scrollback (preserveScrollback = false) before replaying <Static>.
      stdout.columns = 97
      stdout.emit('resize')
      await new Promise(resolve => setTimeout(resolve, 220))

      expect(clearCalls).toEqual([false])
      const replayed = stripAnsi(chunks.join(''))
      expect(replayed).toContain('Captura')
      expect(replayed).toContain('Switched to 示例中文会话')
      // Replayed header at 97 cols uses stacked layout, so no line exceeds 95 cols.
      for (const line of replayed.split('\n')) {
        if (line.includes('example-long-model-name-quantized-v1')) {
          expect(displayWidth(line)).toBeLessThanOrEqual(95)
        }
      }
    } finally {
      instance.unmount()
    }
  })
})
