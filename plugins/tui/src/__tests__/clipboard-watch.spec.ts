import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  ensureUtf8LocaleEnv,
  formatClipboardCopyHint,
  startClipboardWatcher,
  type ClipboardCopyEvent,
} from '../clipboard-watch.ts'

function createFakeChild() {
  const emitter = new EventEmitter()
  const stdout = new PassThrough()
  const kill = vi.fn()
  return {
    stdout,
    kill,
    emitError(err: Error) {
      emitter.emit('error', err)
    },
    on: emitter.on.bind(emitter),
  }
}

describe('clipboard-watch.ts — Wayland copy-on-select footer toast', () => {
  it('formats singular, plural, and comma-separated character counts', () => {
    expect(formatClipboardCopyHint(1)).toBe('Copied 1 char to clipboard')
    expect(formatClipboardCopyHint(453)).toBe('Copied 453 chars to clipboard')
    expect(formatClipboardCopyHint(1234)).toBe('Copied 1,234 chars to clipboard')
  })

  it('adds LC_CTYPE=C.UTF-8 only when no UTF-8 locale is already active', () => {
    expect(ensureUtf8LocaleEnv({ LANG: 'zh_CN.UTF-8' })).toEqual({ LANG: 'zh_CN.UTF-8' })
    expect(ensureUtf8LocaleEnv({ LANG: 'C' })).toEqual({ LANG: 'C', LC_CTYPE: 'C.UTF-8' })
  })

  it('no-ops without WAYLAND_DISPLAY or when CAP_NO_CLIPBOARD_WATCH=1', () => {
    const spawnImpl = vi.fn()
    const h1 = startClipboardWatcher({ onCopy: vi.fn(), env: {}, spawnImpl })
    const h2 = startClipboardWatcher({
      onCopy: vi.fn(),
      env: { WAYLAND_DISPLAY: 'wayland-1', CAP_NO_CLIPBOARD_WATCH: '1' },
      spawnImpl,
    })
    h1.stop()
    h2.stop()
    expect(spawnImpl).not.toHaveBeenCalled()
  })

  it('suppresses the initial startup snapshot, ignores zeros, dedupes bursts, and stops cleanly', () => {
    const child = createFakeChild()
    const events: ClipboardCopyEvent[] = []
    let clock = 1000

    const handle = startClipboardWatcher({
      onCopy: (event) => { events.push(event) },
      env: { WAYLAND_DISPLAY: 'wayland-1', LANG: 'en_US.UTF-8' },
      now: () => clock,
      spawnImpl: () => child as never,
    })

    // Initial snapshot right after startup is suppressed.
    clock = 1040
    child.stdout.write('21\n')
    expect(events).toEqual([])

    // Subsequent copy emits immediately.
    clock = 2500
    child.stdout.write('453\n')
    expect(events).toEqual([{ chars: 453 }])

    // Duplicate burst within dedupe window is ignored.
    clock = 2560
    child.stdout.write('453\n')
    expect(events).toEqual([{ chars: 453 }])

    // Same count after dedupe window is accepted (user selected another snippet of equal length).
    clock = 3200
    child.stdout.write('453\n')
    expect(events).toEqual([{ chars: 453 }, { chars: 453 }])

    // Empty / sensitive / nil (0) is silently ignored.
    clock = 3500
    child.stdout.write('0\n')
    expect(events).toEqual([{ chars: 453 }, { chars: 453 }])

    // Partial chunks are buffered until newline.
    clock = 4000
    child.stdout.write('12')
    child.stdout.write('8\n')
    expect(events).toEqual([{ chars: 453 }, { chars: 453 }, { chars: 128 }])

    handle.stop()
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')

    // Trailing output after stop does not fire.
    clock = 5000
    child.stdout.write('99\n')
    expect(events).toHaveLength(3)
  })

  it('does not swallow the first copy when no startup event arrived within the grace window', () => {
    const child = createFakeChild()
    const events: ClipboardCopyEvent[] = []
    let clock = 1000

    const handle = startClipboardWatcher({
      onCopy: (event) => { events.push(event) },
      env: { WAYLAND_DISPLAY: 'wayland-1' },
      now: () => clock,
      spawnImpl: () => child as never,
    })

    // E.g. clipboard held an image at startup, then user selects text 3 seconds later.
    clock = 4000
    child.stdout.write('42\n')
    expect(events).toEqual([{ chars: 42 }])

    handle.stop()
  })

  it('swallows ENOENT spawn errors without crashing', () => {
    const child = createFakeChild()
    const onCopy = vi.fn()
    const handle = startClipboardWatcher({
      onCopy,
      env: { WAYLAND_DISPLAY: 'wayland-1' },
      spawnImpl: () => child as never,
    })

    child.emitError(Object.assign(new Error('spawn wl-paste ENOENT'), { code: 'ENOENT' }))
    child.stdout.write('10\n')
    expect(onCopy).not.toHaveBeenCalled()
    handle.stop()
  })
})
