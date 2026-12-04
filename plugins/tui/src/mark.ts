/**
 * The product mark as terminal pixel art: three parallel neutron rays entering from the upper left,
 * a solid cell split by the channel the beam punches along the diagonal, a hollow nucleus, and the
 * exit stub. Pixels are square because each terminal cell carries two of them (upper and lower half
 * block). The geometry follows local/icon/gen-mark.py at a 15 x 12 pixel scale.
 * @module @deepseek-ai/dsh-tui/mark
 */

/** Which part of the mark a terminal cell draws, so each part takes its own colour. */
export type MarkPart = 'ray' | 'cell' | 'blank'

/** One run of identical-part characters within a row. */
export interface MarkRun {
  readonly part: MarkPart
  readonly text: string
}

const WIDTH = 15
const HEIGHT = 12
const CENTER = { x: 9, y: 7 }
const OUTER = 5
const INNER = 1.7
const HALF_GAP = 0.8
/** Ray lines x - y = k drawn for x in [from, to]: the core (k = 2) and two flanks three pixels away. */
const RAYS: readonly { readonly k: number; readonly from: number; readonly to: number }[] = [
  { k: 2, from: 0, to: 4 },
  { k: 5, from: 4, to: 6 },
  { k: -1, from: 0, to: 2 },
  { k: 2, from: 13, to: 14 },
]

/**
 * Classify one pixel of the mark.
 * @param x - pixel column.
 * @param y - pixel row.
 * @returns the part the pixel belongs to.
 */
function pixel(x: number, y: number): MarkPart {
  if (RAYS.some(ray => x >= ray.from && x <= ray.to && x - y === ray.k)) return 'ray'
  const dx = x + 0.5 - CENTER.x
  const dy = y + 0.5 - CENTER.y
  const radius = Math.hypot(dx, dy)
  const across = (dx - dy) / Math.SQRT2
  return radius > INNER && radius <= OUTER && Math.abs(across) > HALF_GAP ? 'cell' : 'blank'
}

/**
 * Build the mark rows: each terminal row covers two pixel rows with half-block characters.
 * @returns rows of coloured runs, six rows of fifteen columns.
 */
export function markRows(): MarkRun[][] {
  const rows: MarkRun[][] = []
  for (let y = 0; y < HEIGHT; y += 2) {
    const runs: MarkRun[] = []
    for (let x = 0; x < WIDTH; x++) {
      const top = pixel(x, y)
      const bottom = pixel(x, y + 1)
      const char = top !== 'blank' && bottom !== 'blank' ? '█' : top !== 'blank' ? '▀' : bottom !== 'blank' ? '▄' : ' '
      const part: MarkPart = top === 'ray' || bottom === 'ray' ? 'ray' : top === 'cell' || bottom === 'cell' ? 'cell' : 'blank'
      const last = runs.at(-1)
      if (last !== undefined && last.part === part) runs[runs.length - 1] = { part, text: last.text + char }
      else runs.push({ part, text: char })
    }
    rows.push(runs)
  }
  return rows
}
