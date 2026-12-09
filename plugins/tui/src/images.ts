/**
 * Terminal image preview (24-bit TrueColor Unicode half-block `▀`) and external viewer launcher
 * (`xdg-open`). Works in every terminal emulator (Alacritty, Foot, Kitty, Ghostty, tmux) without
 * graphics-protocol conflicts against Ink's incremental renderer.
 * @module my-personal-agent-tui/images
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'

/** One rendered half-block terminal graphic: each string is a pre-styled ANSI row of `width` cells. */
export interface RenderedHalfBlock {
  readonly lines: readonly string[]
  readonly width: number
  readonly height: number
  readonly pixelWidth: number
  readonly pixelHeight: number
}

/** Source of an image that can be previewed in-terminal or opened externally. */
export type ImageSource =
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'bytes'; readonly key: string; readonly data: Uint8Array; readonly mediaType: string }

/** One image entry tracked in the current conversation for inline preview and `/view`. */
export interface ConversationImage {
  /** 1-based display index within the current conversation (`/view 1`). */
  readonly index: number
  readonly id: string
  readonly name: string
  readonly origin: 'user' | 'assistant' | 'tool' | 'staged'
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly bytes?: number | undefined
  readonly mediaType?: string | undefined
  readonly source: ImageSource
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tiff', '.tif', '.svg', '.avif'])

const MEDIA_EXT: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
}

const MAGICK_TIMEOUT_MS = 8000
const MAX_MAGICK_INPUT_BYTES = 64 * 1024 * 1024
const DIM_MARKER = 'CAPTURA_DIM:'

/** In-memory cache of rendered half-block previews keyed by `<source>:<mtime>:<cols>x<rows>:<bg>`. */
const renderCache = new Map<string, RenderedHalfBlock>()
const RENDER_CACHE_MAX = 80
/** Temporary materialized image files written by this process, cleaned up on exit. */
const tempImageFiles = new Set<string>()

/** Compute a cache key that invalidates automatically when a path-backed image is overwritten on disk. */
export function imageCacheKey(source: ImageSource, maxCols: number, maxRows: number, background: string): string {
  if (source.kind === 'path') {
    let stamp = 'missing'
    try {
      const stats = statSync(source.path)
      stamp = `${stats.mtimeMs}:${stats.size}`
    } catch {
      // Unreadable path: let decode surface the real error.
    }
    return `p:${source.path}:${stamp}:${maxCols}x${maxRows}:${background}`
  }
  return `b:${source.key}:${maxCols}x${maxRows}:${background}`
}

/** Parse our explicit ImageMagick dimension marker from stderr, ignoring libpng/magick warnings. */
export function parseMagickDimensions(stderr: string): { readonly width: number; readonly height: number } | undefined {
  const match = /CAPTURA_DIM:(\d+)\s+(\d+)/.exec(stderr)
  if (match === null) return undefined
  const width = parseInt(match[1]!, 10)
  const height = parseInt(match[2]!, 10)
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return undefined
  return { width, height }
}

/** Convert raw 8-bit RGB buffer into compact 24-bit ANSI `▀` half-block lines. */
function encodeHalfBlocks(
  rgb: Uint8Array,
  pixelWidth: number,
  pixelHeight: number,
  bgRgb: readonly [number, number, number],
): RenderedHalfBlock {
  const lines: string[] = []
  for (let y = 0; y < pixelHeight; y += 2) {
    let row = ''
    let prevFg = ''
    let prevBg = ''
    const hasBottom = y + 1 < pixelHeight
    for (let x = 0; x < pixelWidth; x++) {
      const topIdx = (y * pixelWidth + x) * 3
      const tr = rgb[topIdx] ?? bgRgb[0]
      const tg = rgb[topIdx + 1] ?? bgRgb[1]
      const tb = rgb[topIdx + 2] ?? bgRgb[2]
      let br = bgRgb[0]
      let bg = bgRgb[1]
      let bb = bgRgb[2]
      if (hasBottom) {
        const botIdx = ((y + 1) * pixelWidth + x) * 3
        br = rgb[botIdx] ?? bgRgb[0]
        bg = rgb[botIdx + 1] ?? bgRgb[1]
        bb = rgb[botIdx + 2] ?? bgRgb[2]
      }
      const fgSeq = `${tr};${tg};${tb}`
      const bgSeq = `${br};${bg};${bb}`
      if (fgSeq !== prevFg) {
        row += `\x1b[38;2;${fgSeq}m`
        prevFg = fgSeq
      }
      if (bgSeq !== prevBg) {
        row += `\x1b[48;2;${bgSeq}m`
        prevBg = bgSeq
      }
      row += '▀'
    }
    row += '\x1b[0m'
    lines.push(row)
  }
  return { lines, width: pixelWidth, height: lines.length, pixelWidth, pixelHeight }
}

function parseHexRgb(hex: string): [number, number, number] {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (match === null) return [46, 52, 64]
  return [parseInt(match[1]!, 16), parseInt(match[2]!, 16), parseInt(match[3]!, 16)]
}

/** Decode and resize an image to raw 8-bit RGB via ImageMagick (`magick`), streaming input via stdin. */
function decodeWithMagick(
  source: ImageSource,
  maxCols: number,
  maxPixelRows: number,
  background: string,
): Promise<{ readonly rgb: Uint8Array; readonly width: number; readonly height: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    let inputArg = '-[0]'
    if (source.kind === 'path') {
      try {
        const stats = statSync(source.path)
        if (!stats.isFile()) {
          rejectPromise(new Error(`Not a regular image file: ${source.path}`))
          return
        }
        if (stats.size > MAX_MAGICK_INPUT_BYTES) {
          rejectPromise(new Error(`Image file exceeds ${Math.round(MAX_MAGICK_INPUT_BYTES / (1024 * 1024))}MB preview limit.`))
          return
        }
      } catch (error: unknown) {
        rejectPromise(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (extname(source.path).toLowerCase() === '.svg') inputArg = 'svg:-[0]'
    } else if (source.mediaType === 'image/svg+xml') {
      inputArg = 'svg:-[0]'
    }

    const args = [
      '-limit', 'memory', '256MiB',
      '-limit', 'map', '512MiB',
      '-limit', 'time', '8',
      inputArg,
      '-auto-orient',
      '-background', background,
      '-alpha', 'remove',
      '-alpha', 'off',
      '-resize', `${maxCols}x${maxPixelRows}>`,
      '-format', `${DIM_MARKER}%w %h\n`,
      '-write', 'info:fd:2',
      '-depth', '8',
      'rgb:-',
    ]
    const child = spawn('magick', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const outChunks: Buffer[] = []
    const maxOutputBytes = maxCols * maxPixelRows * 3 + 65_536
    let outBytes = 0
    let errText = ''
    let settled = false
    const settle = (err?: Error, value?: { readonly rgb: Uint8Array; readonly width: number; readonly height: number }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err !== undefined) rejectPromise(err)
      else resolvePromise(value!)
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      settle(new Error(`ImageMagick decode timed out after ${MAGICK_TIMEOUT_MS}ms`))
    }, MAGICK_TIMEOUT_MS)

    child.stdout.on('data', (chunk: Buffer) => {
      outBytes += chunk.byteLength
      if (outBytes > maxOutputBytes) {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        settle(new Error('Decoded RGB output exceeded size limit.'))
        return
      }
      outChunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (errText.length < 32_768) errText += chunk.toString('utf8')
    })
    child.stdin.on('error', () => {
      // Ignore EPIPE when magick exits early.
    })
    child.on('error', (error) => { settle(error) })
    child.on('close', (code) => {
      if (code !== 0) {
        settle(new Error(errText.trim() || `magick exited with code ${code ?? -1}`))
        return
      }
      const dims = parseMagickDimensions(errText)
      if (dims === undefined) {
        settle(new Error(`Unable to determine decoded image size (${errText.trim()})`))
        return
      }
      const rgb = Buffer.concat(outChunks)
      if (rgb.byteLength < dims.width * dims.height * 3) {
        settle(new Error('Decoded RGB buffer is truncated.'))
        return
      }
      settle(undefined, { rgb, width: dims.width, height: dims.height })
    })
    if (source.kind === 'bytes') {
      child.stdin.end(source.data)
    } else {
      const stream = createReadStream(source.path)
      stream.on('error', (error) => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        settle(error)
      })
      stream.pipe(child.stdin)
    }
  })
}

/**
 * Render an image file or buffer as a 24-bit TrueColor half-block (`▀`) terminal preview.
 * Results are cached in memory for instant re-display across renders.
 */
export async function renderHalfBlockImage(
  source: ImageSource,
  maxCols: number,
  maxRows: number,
  background = '#2e3440',
): Promise<RenderedHalfBlock> {
  const safeCols = Math.max(8, Math.min(120, Math.floor(maxCols)))
  const safeRows = Math.max(4, Math.min(48, Math.floor(maxRows)))
  const key = imageCacheKey(source, safeCols, safeRows, background)
  const cached = renderCache.get(key)
  if (cached !== undefined) return cached
  const decoded = await decodeWithMagick(source, safeCols, safeRows * 2, background)
  const rendered = encodeHalfBlocks(decoded.rgb, decoded.width, decoded.height, parseHexRgb(background))
  if (renderCache.size >= RENDER_CACHE_MAX) {
    const oldest = renderCache.keys().next().value
    if (oldest !== undefined) renderCache.delete(oldest)
  }
  renderCache.set(key, rendered)
  return rendered
}

/** Materialize an `ImageSource` to a readable file path on disk (writing user-private temp files for raw bytes). */
export function ensureImageFilePath(source: ImageSource, preferredName?: string): string {
  if (source.kind === 'path') return source.path
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user'
  const dir = join(tmpdir(), `captura-images-${uid}`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const hash = createHash('sha256').update(source.data).digest('hex').slice(0, 12)
  const fallbackExt = preferredName !== undefined ? extname(preferredName) : ''
  const ext = MEDIA_EXT[source.mediaType] ?? (fallbackExt !== '' ? fallbackExt : '.png')
  const base = preferredName !== undefined
    ? basename(preferredName, extname(preferredName)).replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 32)
    : 'image'
  const target = join(dir, `${base || 'image'}-${hash}${ext}`)
  if (!existsSync(target)) writeFileSync(target, source.data, { mode: 0o600 })
  tempImageFiles.add(target)
  return target
}

/** Delete temporary image files materialized during this TUI process. */
export function cleanupTempImages(): void {
  for (const file of tempImageFiles) {
    try { unlinkSync(file) } catch { /* ignore */ }
  }
  tempImageFiles.clear()
}

/**
 * Open an image in the user's default desktop image viewer (`xdg-open`) without blocking the TUI.
 */
export function openImageExternally(
  source: ImageSource,
  preferredName?: string,
  onError?: (error: Error) => void,
): string {
  const filePath = ensureImageFilePath(source, preferredName)
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
  const child = spawn(opener, [filePath], { detached: true, stdio: 'ignore' })
  child.on('error', (error: NodeJS.ErrnoException) => {
    const err = error.code === 'ENOENT'
      ? new Error(`${opener} not found on PATH`)
      : error
    onError?.(err)
  })
  child.unref()
  return filePath
}

function resolveCandidatePath(raw: string, cwd: string): string | null {
  let token = raw.trim()
  if (token.startsWith('<') && token.endsWith('>')) token = token.slice(1, -1).trim()
  if (token.length >= 2 && (
    (token.startsWith("'") && token.endsWith("'"))
    || (token.startsWith('"') && token.endsWith('"'))
    || (token.startsWith('`') && token.endsWith('`'))
  )) {
    token = token.slice(1, -1)
  }
  if (token === '' || /^(?:https?|data|mailto):/i.test(token)) return null
  if (token.startsWith('file://')) {
    try {
      token = decodeURIComponent(new URL(token).pathname)
    } catch {
      return null
    }
  }
  if (token.startsWith('~/')) token = join(homedir(), token.slice(2))
  const ext = extname(token).toLowerCase()
  if (!IMAGE_EXTENSIONS.has(ext)) return null
  const full = isAbsolute(token) ? token : resolve(cwd, token)
  try {
    return statSync(full).isFile() ? full : null
  } catch {
    return null
  }
}

/**
 * Scan Markdown or plain text for existing local image file paths (`![alt](path)` or bare paths),
 * supporting Unicode/CJK filenames and spaces while ignoring remote `http(s)://` URLs.
 */
export function extractLocalImagePaths(text: string, cwd: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const add = (candidate: string): void => {
    const resolved = resolveCandidatePath(candidate, cwd)
    if (resolved !== null && !seen.has(resolved)) {
      seen.add(resolved)
      found.push(resolved)
    }
  }
  // 1. Markdown images and links: `![alt](<path with spaces.png>)` or `![alt](target "title")`
  for (const match of text.matchAll(/!?\[[^\]]*\]\((?:<([^>]+)>|([^)\s]+))(?:\s+"[^"]*")?\)/g)) {
    const target = match[1] ?? match[2]
    if (target !== undefined) add(target)
  }
  // 2. Strip remote URLs before scanning bare paths so `https://host/tmp/a.png` never matches `/tmp/a.png`.
  const withoutUrls = text.replace(/https?:\/\/[^\s<>'")\]]+/gi, ' ')
  // 3. Standalone file paths ending in a known image extension (supports CJK/Unicode path segments).
  const extPattern = '(?:png|jpe?g|webp|gif|bmp|tiff?|svg|avif)'
  const pathRegex = new RegExp(
    `(?:file://|~/|\\.{1,2}/|/|[^\\s<>\`"'()\\[\\]]+/)[^\\s<>\`"'()\\[\\]]+\\.${extPattern}(?=$|[\\s,;:!?)"'\`\\]])`,
    'giu',
  )
  for (const match of withoutUrls.matchAll(pathRegex)) {
    add(match[0])
  }
  return found
}
