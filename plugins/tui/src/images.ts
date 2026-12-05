/**
 * Terminal image preview (24-bit TrueColor Unicode half-block `▀`) and external viewer launcher
 * (`xdg-open` -> `omaview` on Omarchy). Works in every terminal emulator (Alacritty, Foot, Kitty,
 * Ghostty, tmux) without graphics-protocol conflicts against Ink's incremental renderer.
 * @module my-personal-agent-tui/images
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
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

/** In-memory cache of rendered half-block previews keyed by `<source>:<cols>x<rows>:<bg>`. */
const renderCache = new Map<string, RenderedHalfBlock>()
const RENDER_CACHE_MAX = 80

function cacheKey(source: ImageSource, maxCols: number, maxRows: number, background: string): string {
  const id = source.kind === 'path' ? `p:${source.path}` : `b:${source.key}`
  return `${id}:${maxCols}x${maxRows}:${background}`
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

/** Decode and resize an image to raw 8-bit RGB via ImageMagick (`magick`). */
function decodeWithMagick(
  source: ImageSource,
  maxCols: number,
  maxPixelRows: number,
  background: string,
): Promise<{ readonly rgb: Uint8Array; readonly width: number; readonly height: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const inputArg = source.kind === 'path' ? `${source.path}[0]` : '-[0]'
    const args = [
      inputArg,
      '-auto-orient',
      '-background',
      background,
      '-alpha',
      'remove',
      '-alpha',
      'off',
      '-resize',
      `${maxCols}x${maxPixelRows}>`,
      '-format',
      '%w %h',
      '-write',
      'info:fd:2',
      '-depth',
      '8',
      'rgb:-',
    ]
    const child = spawn('magick', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const outChunks: Buffer[] = []
    let errText = ''
    child.stdout.on('data', (chunk: Buffer) => { outChunks.push(chunk) })
    child.stderr.on('data', (chunk: Buffer) => { errText += chunk.toString('utf8') })
    child.on('error', rejectPromise)
    child.on('close', (code) => {
      if (code !== 0) {
        rejectPromise(new Error(errText.trim() || `magick exited with code ${code ?? -1}`))
        return
      }
      const match = /(\d+)\s+(\d+)/.exec(errText.trim())
      if (match === null) {
        rejectPromise(new Error(`Unable to determine decoded image size (${errText.trim()})`))
        return
      }
      const width = parseInt(match[1]!, 10)
      const height = parseInt(match[2]!, 10)
      const rgb = Buffer.concat(outChunks)
      if (width <= 0 || height <= 0 || rgb.byteLength < width * height * 3) {
        rejectPromise(new Error('Decoded RGB buffer is truncated.'))
        return
      }
      resolvePromise({ rgb, width, height })
    })
    if (source.kind === 'bytes') {
      child.stdin.on('error', () => {})
      child.stdin.end(source.data)
    } else {
      child.stdin.end()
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
  const key = cacheKey(source, safeCols, safeRows, background)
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

/** Materialize an `ImageSource` to a readable file path on disk (writing temp files for raw bytes). */
export function ensureImageFilePath(source: ImageSource, preferredName?: string): string {
  if (source.kind === 'path') return source.path
  const dir = join(tmpdir(), 'captura-images')
  mkdirSync(dir, { recursive: true })
  const hash = createHash('sha256').update(source.data).digest('hex').slice(0, 12)
  const fallbackExt = preferredName !== undefined ? extname(preferredName) : ''
  const ext = MEDIA_EXT[source.mediaType] ?? (fallbackExt !== '' ? fallbackExt : '.png')
  const base = preferredName !== undefined
    ? basename(preferredName, extname(preferredName)).replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 32)
    : 'image'
  const target = join(dir, `${base || 'image'}-${hash}${ext}`)
  if (!existsSync(target)) writeFileSync(target, source.data)
  return target
}

/**
 * Open an image in the user's default desktop image viewer (`xdg-open` -> `omaview` on Omarchy)
 * without blocking or printing to the terminal.
 */
export function openImageExternally(source: ImageSource, preferredName?: string): string {
  const filePath = ensureImageFilePath(source, preferredName)
  const child = spawn('xdg-open', [filePath], { detached: true, stdio: 'ignore' })
  child.on('error', () => {})
  child.unref()
  return filePath
}

function resolveCandidatePath(raw: string, cwd: string): string | null {
  let token = raw.trim().replace(/^<|>$/g, '').replace(/^['"`]|['"`]$/g, '')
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
 * Scan Markdown or plain text for existing local image file paths (`![alt](path)` or bare paths).
 * Only returns paths that currently exist as regular files on disk.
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
  // 1. Markdown images and links: `![alt](target)` or `[label](target)`
  for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    if (match[1] !== undefined) add(match[1])
  }
  // 2. Standalone file paths ending in a known image extension (absolute, `~/`, `./`, `../`, or relative).
  const extPattern = '(?:png|jpe?g|webp|gif|bmp|tiff?|svg|avif)'
  const pathRegex = new RegExp(`(?:file://|~/|\\.{1,2}/|/|[A-Za-z0-9._-]+/)[A-Za-z0-9._/@%+-]+\\.${extPattern}\\b`, 'gi')
  for (const match of text.matchAll(pathRegex)) {
    add(match[0])
  }
  return found
}
