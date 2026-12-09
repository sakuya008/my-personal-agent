/**
 * Workspace file discovery & fuzzy matching for `@` references, plus clipboard write (`wl-copy` /
 * `xclip` / `pbcopy`) for `/copy`.
 * @module my-personal-agent-tui/workspace
 */

import { spawn } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'

const IGNORED_DIRS = new Set([
  '.git',
  '.dsh',
  '.dsh-build',
  '.vscode',
  '.idea',
  'node_modules',
  'dist',
  'dist-release',
  'lib',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  '.gradle',
  'coverage',
])

const MAX_FILES = 3000
const MAX_DEPTH = 6
const CACHE_TTL_MS = 10_000
const CLIPBOARD_WRITE_TIMEOUT_MS = 4000

interface CacheEntry {
  readonly at: number
  readonly files: readonly string[]
}

const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<readonly string[]>>()
const listeners = new Map<string, Set<() => void>>()

/** Parse simple literal directory/file ignore names from a root `.gitignore`. */
async function readSimpleGitignore(cwd: string): Promise<Set<string>> {
  const extra = new Set<string>()
  try {
    const raw = await readFile(join(cwd, '.gitignore'), 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('!')) continue
      // Skip glob patterns / nested paths; keep simple top-level or segment literal names.
      if (/[*?[\]]/.test(trimmed)) continue
      const normalized = trimmed.replace(/^\/+|\/+$/g, '')
      if (normalized !== '' && !normalized.includes('/')) extra.add(normalized)
    }
  } catch {
    // No .gitignore or unreadable: fall back to default IGNORED_DIRS.
  }
  return extra
}

/**
 * Asynchronously scan relative file paths below `cwd` (skipping ignored dirs & directory symlinks)
 * and update the in-memory cache so UI rendering never blocks on `readdirSync`.
 * @param cwd - workspace root directory.
 * @returns slash-separated relative paths.
 */
export async function refreshWorkspaceFiles(cwd: string): Promise<readonly string[]> {
  const pending = inFlight.get(cwd)
  if (pending !== undefined) return await pending

  const promise = (async (): Promise<readonly string[]> => {
    const gitignored = await readSimpleGitignore(cwd)
    const files: string[] = []
    const queue: { readonly dir: string; readonly depth: number }[] = [{ dir: cwd, depth: 0 }]
    while (queue.length > 0 && files.length < MAX_FILES) {
      const { dir, depth } = queue.shift()!
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        continue
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (files.length >= MAX_FILES) break
        if (IGNORED_DIRS.has(entry.name) || gitignored.has(entry.name)) continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (depth < MAX_DEPTH) queue.push({ dir: full, depth: depth + 1 })
        } else if (entry.isFile()) {
          const rel = relative(cwd, full).replace(/\\/g, '/')
          if (rel !== '') files.push(rel)
        } else if (entry.isSymbolicLink()) {
          try {
            if ((await stat(full)).isFile()) {
              const rel = relative(cwd, full).replace(/\\/g, '/')
              if (rel !== '') files.push(rel)
            }
          } catch {
            // Broken symlink: skip.
          }
        }
      }
    }
    cache.set(cwd, { at: Date.now(), files })
    const subs = listeners.get(cwd)
    if (subs !== undefined) {
      for (const notify of subs) notify()
    }
    return files
  })()

  inFlight.set(cwd, promise)
  try {
    return await promise
  } finally {
    if (inFlight.get(cwd) === promise) inFlight.delete(cwd)
  }
}

/**
 * Subscribe to background workspace file index refreshes for `cwd` and trigger a scan if stale.
 * @param cwd - workspace root directory.
 * @param onUpdate - called when a scan finishes.
 * @returns unsubscribe function.
 */
export function subscribeWorkspaceFiles(cwd: string, onUpdate: () => void): () => void {
  let set = listeners.get(cwd)
  if (set === undefined) {
    set = new Set()
    listeners.set(cwd, set)
  }
  set.add(onUpdate)
  const hit = cache.get(cwd)
  if (hit === undefined || Date.now() - hit.at >= CACHE_TTL_MS) {
    void refreshWorkspaceFiles(cwd)
  }
  return () => {
    set.delete(onUpdate)
    if (set.size === 0) listeners.delete(cwd)
  }
}

/**
 * Return cached relative file paths below `cwd` without blocking the event loop; triggers an async
 * background refresh when cold or stale.
 * @param cwd - workspace root directory.
 * @returns cached slash-separated relative paths.
 */
export function listWorkspaceFiles(cwd: string): readonly string[] {
  const hit = cache.get(cwd)
  if (hit !== undefined) {
    if (Date.now() - hit.at >= CACHE_TTL_MS) void refreshWorkspaceFiles(cwd)
    return hit.files
  }
  void refreshWorkspaceFiles(cwd)
  return []
}

/** Score one relative path against a lowercased query; lower is better, undefined means no match. */
function scorePath(path: string, query: string): number | undefined {
  if (query === '') return path.split('/').length
  const lower = path.toLowerCase()
  const slash = lower.lastIndexOf('/')
  const base = slash === -1 ? lower : lower.slice(slash + 1)
  if (base === query) return 0
  if (base.startsWith(query)) return 10 + base.length
  const baseIdx = base.indexOf(query)
  if (baseIdx !== -1) return 30 + baseIdx + base.length * 0.1
  if (lower.startsWith(query)) return 50 + lower.length * 0.1
  const idx = lower.indexOf(query)
  if (idx !== -1) return 80 + idx + lower.length * 0.1
  // Subsequence fuzzy match
  let qi = 0
  let gaps = 0
  let last = -1
  for (let i = 0; i < lower.length && qi < query.length; i++) {
    if (lower[i] === query[qi]) {
      if (last !== -1) gaps += i - last - 1
      last = i
      qi += 1
    }
  }
  if (qi < query.length) return undefined
  return 150 + gaps + lower.length * 0.1
}

/**
 * Filter and rank workspace files matching the text typed after `@`.
 * @param cwd - workspace root directory.
 * @param query - text after `@`.
 * @param limit - maximum results to return.
 * @returns ranked relative paths.
 */
export function matchWorkspaceFiles(cwd: string, query: string, limit = 24): string[] {
  const normalized = query.trim().toLowerCase()
  const files = listWorkspaceFiles(cwd)
  const scored: { readonly path: string; readonly score: number }[] = []
  for (const path of files) {
    const score = scorePath(path, normalized)
    if (score !== undefined) scored.push({ path, score })
  }
  scored.sort((a, b) => a.score - b.score || a.path.localeCompare(b.path))
  return scored.slice(0, limit).map(entry => entry.path)
}

/**
 * Extract the last fenced code block from Markdown text, supporting `~~~` and 4+ backtick fences
 * without mis-matching inline code or nested inner fences.
 * @param markdown - assistant reply text.
 * @returns inner code text without the surrounding fences.
 */
export function extractLastCodeBlock(markdown: string): string | undefined {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  let lastBlock: string | undefined
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*(`{3,}|~{3,})/.exec(lines[i]!)
    if (open === null) continue
    const marker = open[1]!
    const ch = marker[0]!
    const len = marker.length
    const closeRe = new RegExp(`^\\s*${ch === '`' ? '`' : '~'}{${len},}\\s*$`)
    const body: string[] = []
    i++
    while (i < lines.length && !closeRe.test(lines[i]!)) {
      body.push(lines[i++]!)
    }
    if (i < lines.length) {
      lastBlock = body.join('\n')
    }
  }
  return lastBlock
}

function runClipboardWriter(cmd: string, args: readonly string[], text: string, ignoreStderr: boolean): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', ignoreStderr ? 'ignore' : 'pipe'] })
    let stderr = ''
    let settled = false
    const finish = (err?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err !== undefined) reject(err)
      else resolve()
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      finish(new Error(`${cmd} timed out after ${CLIPBOARD_WRITE_TIMEOUT_MS}ms`))
    }, CLIPBOARD_WRITE_TIMEOUT_MS)
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.stdin?.on('error', () => {
      // Handled via child error/close; prevents uncaught EPIPE if process exits immediately.
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish(error)
    })
    child.on('close', (code) => {
      if (code === 0) finish()
      else finish(new Error(stderr.trim() || `${cmd} exited with status ${String(code)}`))
    })
    child.stdin?.end(text)
  })
}

/**
 * Write UTF-8 text to the system clipboard (Wayland `wl-copy`, fallback X11 `xclip`, macOS `pbcopy`).
 * @param text - text to copy.
 */
export async function writeClipboard(text: string): Promise<void> {
  if (process.platform === 'darwin') {
    await runClipboardWriter('pbcopy', [], text, false)
    return
  }
  const useWayland = process.env.WAYLAND_DISPLAY !== undefined && process.env.WAYLAND_DISPLAY !== ''
  const useX11 = process.env.DISPLAY !== undefined && process.env.DISPLAY !== ''
  if (!useWayland && !useX11) {
    throw new Error('No Wayland or X11 display detected for clipboard copy.')
  }
  if (useWayland) {
    try {
      await runClipboardWriter('wl-copy', [], text, false)
      return
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' && useX11) {
        // Fall back to X11 xclip when wl-copy is not installed.
      } else if (code === 'ENOENT') {
        throw new Error('wl-copy not found (install wl-clipboard)')
      } else {
        throw error
      }
    }
  }
  try {
    // xclip forks a background selection holder; ignoring stderr prevents inherited pipes from hanging `close`.
    await runClipboardWriter('xclip', ['-selection', 'clipboard', '-in'], text, true)
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new Error('xclip not found (install xclip or wl-clipboard)')
    throw error
  }
}
