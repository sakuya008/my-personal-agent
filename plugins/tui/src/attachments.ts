/**
 * Attachment helpers for the TUI: magic-byte image detection, shell/URI path parsing for
 * drag-and-drop and `/file`, and Wayland/X11 clipboard reading for screenshots and files.
 * @module my-personal-agent-tui/attachments
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { ImageMediaType } from '@deepseek-ai/dsh-attachment'

const execFileAsync = promisify(execFile)

/** Timeout for clipboard helper commands so a wedged clipboard owner cannot freeze the TUI. */
const CLIPBOARD_TIMEOUT_MS = 4000
/** Maximum raw bytes read from the clipboard for one image. */
const MAX_CLIPBOARD_BYTES = 60 * 1024 * 1024
/** Maximum raw bytes read from the clipboard for text or URI lists. */
const MAX_CLIPBOARD_TEXT_BYTES = 16 * 1024 * 1024
/** Maximum image file size read eagerly into memory when staging; larger files fall back to verbatim file streaming. */
const MAX_EAGER_IMAGE_BYTES = 50 * 1024 * 1024

/** One staged attachment waiting to be sent with the next prompt. */
export type PendingAttachment =
  | {
    readonly id: string
    readonly kind: 'image'
    readonly name: string
    readonly mediaType: ImageMediaType
    readonly bytes: number
    readonly data: Uint8Array
  }
  | {
    readonly id: string
    readonly kind: 'file'
    readonly name: string
    readonly path: string
    readonly bytes: number
  }

/** Result of inspecting the system clipboard. */
export type ClipboardResult =
  | { readonly kind: 'image'; readonly data: Uint8Array; readonly mediaType: ImageMediaType; readonly name: string }
  | { readonly kind: 'files'; readonly paths: readonly string[] }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'empty'; readonly reason: string }

/** Format a byte length compactly for UI badges. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

/**
 * Identify one of the four raster image formats accepted by `dsh-attachment` from its header bytes.
 * @param bytes - at least the first 12 bytes of the payload.
 * @returns the verified media type, or undefined for other binary/text content.
 */
export function detectImageMediaType(bytes: Uint8Array): ImageMediaType | undefined {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47
    && bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6
    && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return 'image/gif'
  }
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  return undefined
}

function extensionForMediaType(mediaType: ImageMediaType): string {
  switch (mediaType) {
    case 'image/png': return '.png'
    case 'image/jpeg': return '.jpg'
    case 'image/webp': return '.webp'
    case 'image/gif': return '.gif'
  }
}

/**
 * Split a command argument or dragged-file paste into path tokens, respecting single quotes,
 * double quotes, and backslash escapes produced by terminal emulators.
 * @param raw - raw pasted or typed path list.
 * @returns unescaped path tokens.
 */
export function splitPathTokens(raw: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  let hasToken = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (quote === "'") {
      if (ch === "'") quote = null
      else current += ch
      continue
    }
    if (quote === '"') {
      if (ch === '"') quote = null
      else if (ch === '\\' && i + 1 < raw.length) current += raw[++i]!
      else current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === '\\' && i + 1 < raw.length) {
      current += raw[++i]!
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (hasToken) tokens.push(current)
  return tokens
}

/**
 * Expand `file://`, `~/`, and relative paths into an absolute filesystem path.
 * Preserves intentional leading/trailing spaces inside already-unescaped tokens.
 * @param token - one unescaped path token.
 * @param cwd - working directory for relative paths.
 * @returns an absolute path, or undefined when empty or a `file://` URI is malformed.
 */
export function resolvePathToken(token: string, cwd: string): string | undefined {
  if (token === '' || token.trim() === '') return undefined
  if (token.startsWith('file://')) {
    try {
      return fileURLToPath(token.trim())
    } catch {
      return undefined
    }
  }
  if (token === '~') return homedir()
  if (token.startsWith('~/')) return resolve(homedir(), token.slice(2))
  return isAbsolute(token) ? token : resolve(cwd, token)
}

function stripMatchingQuotes(raw: string): string {
  if (raw.length >= 2 && ((raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith('"') && raw.endsWith('"')))) {
    return raw.slice(1, -1)
  }
  return raw
}

function looksLikeExplicitPath(token: string): boolean {
  return token.startsWith('/')
    || token.startsWith('~/')
    || token.startsWith('./')
    || token.startsWith('../')
    || token.startsWith('file://')
}

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * Detect whether a pasted/dropped string consists solely of one or more existing local file paths.
 * Plain words (even if they match a filename in `cwd`) are ignored so normal text pastes are never
 * hijacked; tokens must look like explicit paths (`/…`, `~/…`, `./…`, `../…`, `file://…`).
 * @param raw - pasted text from the terminal.
 * @param cwd - current working directory.
 * @returns resolved absolute file paths when every token is an existing regular file, else undefined.
 */
export function extractDroppedFilePaths(raw: string, cwd: string): string[] | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  // First check whether the whole paste is a single unescaped file path (e.g. copied path with spaces).
  const single = stripMatchingQuotes(trimmed)
  if (!single.includes('\n') && looksLikeExplicitPath(single)) {
    const resolved = resolvePathToken(single, cwd)
    if (resolved !== undefined && isRegularFile(resolved)) return [resolved]
  }
  const tokens = splitPathTokens(trimmed)
  if (tokens.length === 0) return undefined
  const paths: string[] = []
  for (const token of tokens) {
    if (!looksLikeExplicitPath(token)) return undefined
    const resolved = resolvePathToken(token, cwd)
    if (resolved === undefined || !isRegularFile(resolved)) return undefined
    paths.push(resolved)
  }
  return paths
}

/**
 * Inspect one local file and build a staged attachment: supported raster images are sniffed and
 * read into memory so temporary screenshots survive until send; all other files stay path-backed
 * and stream verbatim on send.
 * @param path - absolute path to an existing regular file.
 * @returns the staged attachment.
 */
export function stageLocalFile(path: string): PendingAttachment {
  const name = basename(path) || 'attachment'
  const fd = openSync(path, 'r')
  try {
    const stats = fstatSync(fd)
    if (!stats.isFile()) throw new Error(`Not a regular file: ${path}`)
    const header = Buffer.alloc(16)
    const read = readSync(fd, header, 0, header.length, 0)
    const mediaType = detectImageMediaType(header.subarray(0, read))
    if (mediaType !== undefined && stats.size <= MAX_EAGER_IMAGE_BYTES) {
      const data = new Uint8Array(readFileSync(fd))
      return { id: randomUUID(), kind: 'image', name, mediaType, bytes: data.byteLength, data }
    }
    return { id: randomUUID(), kind: 'file', name, path, bytes: stats.size }
  } finally {
    closeSync(fd)
  }
}

function parseUriList(raw: string, cwd: string): string[] {
  const paths: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const resolved = resolvePathToken(trimmed, cwd)
    if (resolved !== undefined && isRegularFile(resolved)) paths.push(resolved)
  }
  return paths
}

let clipboardCounter = 0

function nextClipboardImageName(mediaType: ImageMediaType): string {
  clipboardCounter += 1
  return `clipboard-${clipboardCounter}${extensionForMediaType(mediaType)}`
}

const IMAGE_MIME_ORDER: readonly ImageMediaType[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

async function readWaylandClipboard(cwd: string): Promise<{ readonly missingBinary?: boolean; readonly result: ClipboardResult }> {
  let typesRaw: string
  try {
    const result = await execFileAsync('wl-paste', ['--list-types'], {
      timeout: CLIPBOARD_TIMEOUT_MS,
      encoding: 'utf8',
      maxBuffer: MAX_CLIPBOARD_TEXT_BYTES,
    })
    typesRaw = result.stdout
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return { missingBinary: true, result: { kind: 'empty', reason: 'wl-paste not found (install wl-clipboard)' } }
    }
    return { result: { kind: 'empty', reason: 'Clipboard is empty' } }
  }
  const types = new Set(typesRaw.split(/\r?\n/).map(line => line.trim()).filter(Boolean))
  for (const mime of IMAGE_MIME_ORDER) {
    if (!types.has(mime)) continue
    try {
      const { stdout } = await execFileAsync('wl-paste', ['--no-newline', '--type', mime], {
        timeout: CLIPBOARD_TIMEOUT_MS,
        encoding: 'buffer',
        maxBuffer: MAX_CLIPBOARD_BYTES,
      })
      const data = new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.byteLength)
      if (data.byteLength === 0) continue
      const mediaType = detectImageMediaType(data)
      if (mediaType === undefined) continue
      return { result: { kind: 'image', data, mediaType, name: nextClipboardImageName(mediaType) } }
    } catch {
      continue
    }
  }
  if (types.has('text/uri-list')) {
    try {
      const { stdout } = await execFileAsync('wl-paste', ['--no-newline', '--type', 'text/uri-list'], {
        timeout: CLIPBOARD_TIMEOUT_MS,
        encoding: 'utf8',
        maxBuffer: MAX_CLIPBOARD_TEXT_BYTES,
      })
      const paths = parseUriList(stdout, cwd)
      if (paths.length > 0) return { result: { kind: 'files', paths } }
    } catch {
      // Fall through to plain text.
    }
  }
  const textType = types.has('text/plain;charset=utf-8')
    ? 'text/plain;charset=utf-8'
    : (types.has('UTF8_STRING') ? 'UTF8_STRING' : (types.has('text/plain') ? 'text/plain' : undefined))
  if (textType !== undefined) {
    try {
      const { stdout } = await execFileAsync('wl-paste', ['--no-newline', '--type', textType], {
        timeout: CLIPBOARD_TIMEOUT_MS,
        encoding: 'utf8',
        maxBuffer: MAX_CLIPBOARD_TEXT_BYTES,
      })
      if (stdout !== '') {
        const dropped = extractDroppedFilePaths(stdout, cwd)
        if (dropped !== undefined) return { result: { kind: 'files', paths: dropped } }
        return { result: { kind: 'text', text: stdout } }
      }
    } catch {
      // Fall through to empty.
    }
  }
  return { result: { kind: 'empty', reason: 'Clipboard has no image, file, or text' } }
}

async function readX11Clipboard(cwd: string): Promise<ClipboardResult> {
  let targetsRaw: string
  try {
    const result = await execFileAsync('xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o'], {
      timeout: CLIPBOARD_TIMEOUT_MS,
      encoding: 'utf8',
      maxBuffer: MAX_CLIPBOARD_TEXT_BYTES,
    })
    targetsRaw = result.stdout
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { kind: 'empty', reason: 'xclip not found (install xclip or wl-clipboard)' }
    return { kind: 'empty', reason: 'Clipboard is empty' }
  }
  const types = new Set(targetsRaw.split(/\r?\n/).map(line => line.trim()).filter(Boolean))
  for (const mime of IMAGE_MIME_ORDER) {
    if (!types.has(mime)) continue
    try {
      const { stdout } = await execFileAsync('xclip', ['-selection', 'clipboard', '-t', mime, '-o'], {
        timeout: CLIPBOARD_TIMEOUT_MS,
        encoding: 'buffer',
        maxBuffer: MAX_CLIPBOARD_BYTES,
      })
      const data = new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.byteLength)
      if (data.byteLength === 0) continue
      const mediaType = detectImageMediaType(data)
      if (mediaType === undefined) continue
      return { kind: 'image', data, mediaType, name: nextClipboardImageName(mediaType) }
    } catch {
      continue
    }
  }
  if (types.has('text/uri-list')) {
    try {
      const { stdout } = await execFileAsync('xclip', ['-selection', 'clipboard', '-t', 'text/uri-list', '-o'], {
        timeout: CLIPBOARD_TIMEOUT_MS,
        encoding: 'utf8',
        maxBuffer: MAX_CLIPBOARD_TEXT_BYTES,
      })
      const paths = parseUriList(stdout, cwd)
      if (paths.length > 0) return { kind: 'files', paths }
    } catch {
      // Fall through to plain text.
    }
  }
  const textTarget = types.has('UTF8_STRING')
    ? 'UTF8_STRING'
    : (types.has('text/plain;charset=utf-8')
      ? 'text/plain;charset=utf-8'
      : (types.has('text/plain') ? 'text/plain' : undefined))
  if (textTarget !== undefined) {
    try {
      const { stdout } = await execFileAsync('xclip', ['-selection', 'clipboard', '-t', textTarget, '-o'], {
        timeout: CLIPBOARD_TIMEOUT_MS,
        encoding: 'utf8',
        maxBuffer: MAX_CLIPBOARD_TEXT_BYTES,
      })
      if (stdout !== '') {
        const dropped = extractDroppedFilePaths(stdout, cwd)
        if (dropped !== undefined) return { kind: 'files', paths: dropped }
        return { kind: 'text', text: stdout }
      }
    } catch {
      // Fall through to empty.
    }
  }
  return { kind: 'empty', reason: 'Clipboard has no image, file, or text' }
}

/**
 * Read an image, copied file list, or text from the system clipboard (Wayland with X11 fallback).
 * @param cwd - working directory for resolving path pastes.
 * @returns the detected clipboard payload.
 */
export async function readClipboard(cwd: string): Promise<ClipboardResult> {
  const hasWayland = process.env.WAYLAND_DISPLAY !== undefined && process.env.WAYLAND_DISPLAY !== ''
  const hasX11 = process.env.DISPLAY !== undefined && process.env.DISPLAY !== ''
  if (hasWayland) {
    const wayland = await readWaylandClipboard(cwd)
    if (wayland.missingBinary === true && hasX11) {
      return await readX11Clipboard(cwd)
    }
    return wayland.result
  }
  if (hasX11) {
    return await readX11Clipboard(cwd)
  }
  return { kind: 'empty', reason: 'No Wayland or X11 display detected for clipboard access' }
}
