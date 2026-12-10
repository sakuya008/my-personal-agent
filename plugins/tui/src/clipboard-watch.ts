/**
 * Zero-polling clipboard change watcher for the Captura TUI footer toast.
 *
 * On Wayland (`WAYLAND_DISPLAY` set), spawns `wl-paste --no-newline --type text --watch` so that
 * native terminal copy-on-select (e.g. `foot` with `selection-target=both`) triggers an immediate
 * `Copied N chars to clipboard` hint in the bottom-right footer without hijacking terminal mouse
 * events or scrollback. Gracefully no-ops when `wl-paste` is absent or outside Wayland.
 * @module my-personal-agent-tui/clipboard-watch
 */

import { spawn, type ChildProcess } from 'node:child_process'

/** Minimum time after watcher startup during which the first snapshot event is ignored. */
export const INITIAL_SNAPSHOT_GRACE_MS = 500

/** Window for suppressing back-to-back duplicate notifications from clipboard managers. */
export const DUPLICATE_BURST_MS = 150

/** Parsed clipboard copy event emitted by {@link startClipboardWatcher}. */
export interface ClipboardCopyEvent {
  readonly chars: number
}

/** Handle returned by {@link startClipboardWatcher} to tear down the background process. */
export interface ClipboardWatcherHandle {
  stop(): void
}

/** Injectable options for {@link startClipboardWatcher}. */
export interface ClipboardWatcherOptions {
  readonly onCopy: (event: ClipboardCopyEvent) => void
  readonly env?: NodeJS.ProcessEnv
  readonly now?: () => number
  readonly initialGraceMs?: number
  readonly dedupeMs?: number
  readonly spawnImpl?: (
    command: string,
    args: readonly string[],
    options: { readonly stdio: ['ignore', 'pipe', 'ignore']; readonly env: NodeJS.ProcessEnv },
  ) => Pick<ChildProcess, 'stdout' | 'on' | 'kill'>
}

const WATCH_SCRIPT = 'if [ "${CLIPBOARD_STATE:-data}" = "data" ]; then wc -m; else printf "0\\n"; fi'

/**
 * Format a compact footer toast matching Captura's quiet bottom-right style.
 * @param chars - number of Unicode characters copied to the clipboard.
 * @returns formatted footer message.
 */
export function formatClipboardCopyHint(chars: number): string {
  const safe = Math.max(0, Math.floor(chars))
  return `Copied ${safe.toLocaleString('en-US')} ${safe === 1 ? 'char' : 'chars'} to clipboard`
}

/**
 * Ensure `wc -m` runs under a UTF-8 locale so CJK and emoji characters count as 1 char each.
 * @param baseEnv - inherited environment variables.
 * @returns environment guaranteed to carry a UTF-8 `LC_CTYPE` when none is already set.
 */
export function ensureUtf8LocaleEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const active = baseEnv.LC_ALL || baseEnv.LC_CTYPE || baseEnv.LANG || ''
  if (/utf-?8/i.test(active)) return baseEnv
  return { ...baseEnv, LC_CTYPE: 'C.UTF-8' }
}

/**
 * Watch the Wayland system clipboard for new text copies and report character counts.
 * @param options - callback and optional test/runtime overrides.
 * @returns a handle whose `stop()` terminates the watcher process.
 */
export function startClipboardWatcher(options: ClipboardWatcherOptions): ClipboardWatcherHandle {
  const env = options.env ?? process.env
  const now = options.now ?? (() => Date.now())
  const initialGraceMs = options.initialGraceMs ?? INITIAL_SNAPSHOT_GRACE_MS
  const dedupeMs = options.dedupeMs ?? DUPLICATE_BURST_MS

  if (!env.WAYLAND_DISPLAY || env.CAP_NO_CLIPBOARD_WATCH === '1') {
    return { stop() {} }
  }

  let stopped = false
  let seenInitial = false
  let lastEmitAt = -Infinity
  let lastEmitChars = -1
  const startedAt = now()
  let buffer = ''

  const spawnFn = options.spawnImpl ?? ((cmd, args, opts) => spawn(cmd, args, opts))
  let child: Pick<ChildProcess, 'stdout' | 'on' | 'kill'>
  try {
    child = spawnFn(
      'wl-paste',
      ['--no-newline', '--type', 'text', '--watch', 'sh', '-c', WATCH_SCRIPT],
      {
        stdio: ['ignore', 'pipe', 'ignore'],
        env: ensureUtf8LocaleEnv(env),
      },
    )
  } catch {
    return { stop() {} }
  }

  // Missing `wl-paste` binary or compositor disconnect must never crash the TUI.
  child.on('error', () => {
    stopped = true
  })

  const handleLine = (rawLine: string): void => {
    if (stopped) return
    const trimmed = rawLine.trim()
    if (trimmed === '') return
    const count = Number.parseInt(trimmed, 10)
    if (!Number.isFinite(count) || count < 0) return

    const timestamp = now()
    if (!seenInitial) {
      seenInitial = true
      if (timestamp - startedAt < initialGraceMs) return
    }
    if (count === 0) return
    if (count === lastEmitChars && timestamp - lastEmitAt < dedupeMs) return

    lastEmitAt = timestamp
    lastEmitChars = count
    options.onCopy({ chars: count })
  }

  child.stdout?.on('data', (chunk: Buffer | string) => {
    if (stopped) return
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let newlineIndex = buffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex)
      buffer = buffer.slice(newlineIndex + 1)
      handleLine(line)
      newlineIndex = buffer.indexOf('\n')
    }
  })

  return {
    stop() {
      if (stopped) return
      stopped = true
      try {
        child.kill('SIGTERM')
      } catch {
        // Process already exited.
      }
    },
  }
}
