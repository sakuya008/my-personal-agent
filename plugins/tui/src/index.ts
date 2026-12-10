/**
 * my-personal-agent-tui — interactive terminal front end, installed into a dsh profile as a plugin
 * bundle (`dsh plugin --profile tui add <path>`, then `dsh tui`). It renders an Ink application on
 * the controlling terminal, drives one Agent at a time through the core registry, and answers that
 * Agent's approval requests in place. While mounted, console output is appended to
 * `$DSH_HOME/logs/tui.log` so log lines cannot tear the screen.
 *
 * Arguments after the launcher flags: `--resume <session-id>`, `--continue` (the newest
 * conversation recorded in the working directory), `--subagents`, `--no-subagents`, `--help`.
 * @module my-personal-agent-tui
 */

import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { format } from 'node:util'
import { createElement } from 'react'
import { render } from 'ink'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-cmdline'
import { TuiEngine, type StartOptions } from './engine.ts'
import { terminalBackground } from './theme.ts'
import { App } from './ui/App.tsx'

/** Stable Cordis plugin name. */
export const name = 'tui-app'

/** Core services required before the first Agent can be created. */
export const inject = ['agentDefaultModel', 'agents', 'sessions']

const USAGE = `Usage: cap [--continue | --resume <session-id>] [--preset <id>] [--subagents | --no-subagents]

Interactive terminal UI for Captura.

  -c, --continue        resume the newest conversation in this directory
  -r, --resume <id>     resume the conversation with this session id
  --preset <id>         start with a specific Agent preset (default follows Web)
  --subagents           prefer standard mode with subagent tools over nosub
  --no-subagents        prefer nosub mode without subagent tools
  -h, --help            show this help
`

/** Most prompt-history entries kept on disk. */
export const HISTORY_LIMIT = 500

/**
 * Parse this app's arguments.
 * @param args - arguments after the launcher flags.
 * @returns start options, or `'help'`.
 * @throws on an unknown flag or a missing value.
 */
export function parseArgs(args: readonly string[]): StartOptions | 'help' {
  let resume: string | undefined
  let preset: string | undefined
  let continueLatest = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '-h' || arg === '--help') return 'help'
    if (arg === '-c' || arg === '--continue') continueLatest = true
    else if (arg === '-r' || arg === '--resume') {
      resume = args[++i]
      if (resume === undefined || resume.startsWith('-')) throw new Error('--resume needs a session id')
    } else if (arg === '--preset' || arg === '-p') {
      preset = args[++i]
      if (preset === undefined || preset.startsWith('-')) throw new Error('--preset needs a preset id')
    } else if (arg.startsWith('--preset=')) {
      preset = arg.slice('--preset='.length)
      if (preset === '') throw new Error('--preset needs a preset id')
    } else if (arg === '--subagents' || arg === '--no-subagents') {
      // Handled at profile boot via CAP_SUBAGENTS; accepted here so direct `dsh tui --subagents` works too.
    } else throw new Error(`unknown argument "${arg}"\n\n${USAGE}`)
  }
  return { resume, continueLatest, ...(preset === undefined ? {} : { preset }) }
}

/**
 * Route console output to a log file for the lifetime of the screen.
 * @param file - log file path.
 * @returns the function restoring the original console methods.
 */
function redirectConsole(file: string): () => void {
  let writable = true
  try {
    mkdirSync(dirname(file), { recursive: true })
  } catch {
    writable = false
  }
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
  const saved = methods.map(method => console[method])
  for (const method of methods) {
    console[method] = (...values: unknown[]) => {
      if (!writable) return
      try {
        appendFileSync(file, `${new Date().toISOString()} [${method}] ${format(...values)}\n`)
      } catch {
        // A full or read-only disk must not crash the screen; the line is dropped.
      }
    }
  }
  return () => { methods.forEach((method, index) => { console[method] = saved[index]! }) }
}

/**
 * Read this plugin's version from its manifest.
 * @returns the version string.
 */
function pluginVersion(): string {
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'))
    const version = (manifest as { version?: unknown }).version
    return typeof version === 'string' ? version : '0.0.0'
  } catch {
    // Without a readable manifest the header shows a placeholder version.
    return '0.0.0'
  }
}

/** Persist prompt history atomically so concurrent terminals cannot corrupt `tui-history.json`. */
function persistHistoryAtomic(historyFile: string, entries: readonly string[]): void {
  try {
    mkdirSync(dirname(historyFile), { recursive: true })
    const tmp = `${historyFile}.tmp.${process.pid}`
    writeFileSync(tmp, JSON.stringify(entries), 'utf8')
    renameSync(tmp, historyFile)
  } catch {
    // History is a convenience; a failed write leaves this run's in-memory history intact.
  }
}

/**
 * Mount the terminal application.
 * @param ctx - plugin context carrying core services and the launcher-provided exit request.
 */
export function apply(ctx: Context): void {
  const exit = ctx.get('appExit')
  if (exit === undefined) throw new Error('tui-app: the launcher must provide ctx.appExit before the tree mounts')

  let options: StartOptions | 'help'
  try {
    options = parseArgs(ctx.get('cmdlineArgs')?.get() ?? [])
  } catch (error: unknown) {
    process.stderr.write(`cap: ${error instanceof Error ? error.message : String(error)}\n`)
    exit(2)
    return
  }
  if (options === 'help') {
    process.stdout.write(USAGE)
    exit(0)
    return
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write('cap: needs an interactive terminal; use `cap --profile headless "<task>"` for scripts\n')
    exit(1)
    return
  }

  const home = ctx.get('profileContext')?.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const historyFile = join(home, 'tui-history.json')
  let initialHistory: string[] = []
  try {
    const parsed: unknown = JSON.parse(readFileSync(historyFile, 'utf8'))
    if (Array.isArray(parsed)) initialHistory = parsed.filter((entry): entry is string => typeof entry === 'string').slice(-HISTORY_LIMIT)
  } catch {
    // No history yet (or an unreadable file): start empty.
  }
  const persistHistory = (nextHistory: readonly string[]): void => {
    persistHistoryAtomic(historyFile, nextHistory)
  }

  const restoreConsole = redirectConsole(join(home, 'logs', 'tui.log'))
  const bg = terminalBackground()
  const engine = new TuiEngine(ctx, process.cwd(), join(home, 'tui-commands.json'), bg)
  let exiting = false
  let unmounted = false
  let clearScreenImpl: ((preserveScrollback?: boolean) => void) | undefined
  const clearScreen = (preserveScrollback = false): void => {
    if (exiting) return
    clearScreenImpl?.(preserveScrollback)
  }
  const unmountOnce = (): void => {
    if (unmounted) return
    unmounted = true
    instance.unmount()
  }
  const quit = (): void => {
    if (exiting) return
    exiting = true
    // Leave the transcript on screen but drop the prompt and footer, then say how to come back.
    instance.clear()
    unmountOnce()
    const sessionId = engine.getState().sessionId
    engine.dispose()
    restoreConsole()
    if (sessionId !== '') process.stdout.write(`\n  Resume this conversation with: cap --resume ${sessionId}\n\n`)
    exit(0)
  }
  const instance = render(
    createElement(App, {
      engine,
      version: pluginVersion(),
      background: bg,
      initialHistory,
      onPersistHistory: persistHistory,
      onClearScreen: clearScreen,
      watchClipboard: true,
      onExit: quit,
    }),
    {
      exitOnCtrlC: false,
      patchConsole: false,
      incrementalRendering: true,
      maxFps: 60,
    },
  )
  clearScreenImpl = (preserveScrollback = false) => {
    instance.clear()
    // When preserving scrollback, use cursor-home + erase-down (`\x1b[H\x1b[0J`) instead of
    // `\x1b[2J`, which pushes the current viewport into scrollback on Ghostty/Kitty/Alacritty/WT.
    process.stdout.write(preserveScrollback ? '\x1b[H\x1b[0J' : '\x1b[2J\x1b[3J\x1b[H')
  }
  engine.setScreenClearer(() => { clearScreen(false) })
  ctx.effect(() => () => {
    clearScreenImpl = undefined
    engine.setScreenClearer(undefined)
    unmountOnce()
    engine.dispose()
    restoreConsole()
  })
  void engine.start(options).catch((error: unknown) => {
    console.error(error)
    engine.reportError(error)
  })
}
