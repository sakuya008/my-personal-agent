/**
 * Workspace file discovery & fuzzy matching for `@` references, plus clipboard write (`wl-copy` /
 * `xclip`) for `/copy`.
 * @module my-personal-agent-tui/workspace
 */

import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'lib',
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

const MAX_FILES = 1500
const MAX_DEPTH = 6
const CACHE_TTL_MS = 5000

const cache = new Map<string, { readonly at: number; readonly files: readonly string[] }>()

/**
 * List relative file paths below `cwd`, skipping heavy build/VCS directories and caching briefly
 * so interactive `@` filtering stays instantaneous.
 * @param cwd - workspace root directory.
 * @returns slash-separated relative paths.
 */
export function listWorkspaceFiles(cwd: string): readonly string[] {
  const now = Date.now()
  const hit = cache.get(cwd)
  if (hit !== undefined && now - hit.at < CACHE_TTL_MS) return hit.files
  const files: string[] = []
  const queue: { readonly dir: string; readonly depth: number }[] = [{ dir: cwd, depth: 0 }]
  while (queue.length > 0 && files.length < MAX_FILES) {
    const { dir, depth } = queue.shift()!
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (files.length >= MAX_FILES) break
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !IGNORED_DIRS.has(entry.name)) {
          queue.push({ dir: join(dir, entry.name), depth: depth + 1 })
        }
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        const rel = relative(cwd, join(dir, entry.name)).replace(/\\/g, '/')
        if (rel !== '') files.push(rel)
      }
    }
  }
  cache.set(cwd, { at: now, files })
  return files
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
 * Extract the last fenced code block from Markdown text, or undefined if none exists.
 * @param markdown - assistant reply text.
 * @returns inner code text without the surrounding fences.
 */
export function extractLastCodeBlock(markdown: string): string | undefined {
  const matches = [...markdown.matchAll(/```[^\n]*\n([\s\S]*?)```/g)]
  const last = matches.at(-1)
  return last === undefined ? undefined : last[1]!.replace(/\n$/, '')
}

/**
 * Write UTF-8 text to the system clipboard (Wayland `wl-copy`, fallback X11 `xclip`).
 * @param text - text to copy.
 */
export async function writeClipboard(text: string): Promise<void> {
  const useWayland = process.env.WAYLAND_DISPLAY !== undefined && process.env.WAYLAND_DISPLAY !== ''
  const useX11 = process.env.DISPLAY !== undefined && process.env.DISPLAY !== ''
  if (!useWayland && !useX11) {
    throw new Error('No Wayland or X11 display detected for clipboard copy.')
  }
  const cmd = useWayland ? 'wl-copy' : 'xclip'
  const args = useWayland ? [] : ['-selection', 'clipboard', '-in']
  await new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') reject(new Error(`${cmd} not found (install ${useWayland ? 'wl-clipboard' : 'xclip'})`))
      else reject(error)
    })
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || `${cmd} exited with status ${String(code)}`))
    })
    child.stdin.end(text)
  })
}
