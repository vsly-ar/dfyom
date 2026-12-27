// The operation drawing's path texts (v0.7 PW9; alpha PF2): the segments of a pass as one SVG path,
// each line on the screen written a few times at most. A pass repeats its lines level after level and its helices
// turn after turn: at 41 copies a drilling pass has 160 000 chords on 1700 different lines, and
// most of a selection's time went into the text and the browser's drawing of the rest.
// Doc: docs/plans/proposal-plan-workbench.md#large-operations-alpha-pf2. No DOM, no React.
import type { DrawingView, DrawSegment } from './drawing-model'

/** Paper px per mm along the view's two axes (the second one points up in the model). */
export interface PathScale {
  readonly x: number
  readonly y: number
}

/** The path's resolution: a tenth of a px. */
const PER_PX = 10
/**
 * How often one line is written. Each stroke over a smoothed edge darkens it, so a line cut on many
 * levels has always looked firmer than a single one: after the third stroke the difference is hard to see.
 */
const STROKES = 3

/**
 * One path of the segments `keep` accepts (plan: X, Y; section: X, Z), its origin at the model's
 * zero: the caller moves it into place, so a pan makes no new text. `every`: a dashed line is
 * written as it runs, its dashes would shift.
 */
export function segmentsPath(
  segments: readonly DrawSegment[],
  keep: (s: DrawSegment) => boolean,
  view: DrawingView,
  scale: PathScale,
  every = false,
): string {
  const seen = every ? undefined : new Lines()
  const up = view === 'plan' ? 1 : 2
  const sx = scale.x * PER_PX
  const sy = -scale.y * PER_PX
  const parts: string[] = []
  let x = NaN
  let y = NaN
  for (const s of segments) {
    if (!keep(s)) continue
    const ax = Math.round(s.a[0] * sx)
    const ay = Math.round(s.a[up] * sy)
    const bx = Math.round(s.b[0] * sx)
    const by = Math.round(s.b[up] * sy)
    if (seen?.add(ax, ay, bx, by) === false) continue
    if (ax !== x || ay !== y) parts.push(`M${ax / PER_PX} ${ay / PER_PX}`)
    parts.push(`L${bx / PER_PX} ${by / PER_PX}`)
    x = bx
    y = by
  }
  return parts.join('')
}

/** The strokes of lines between whole points, either way round (open addressing: no object per line). */
class Lines {
  private size = 1024
  private count = 0
  private at = new Int32Array(4 * this.size)
  private used = new Uint8Array(this.size)

  /** False: it is there `STROKES` times already. */
  add(ax: number, ay: number, bx: number, by: number): boolean {
    const turned = bx < ax || (bx === ax && by < ay)
    const times = turned ? this.put(bx, by, ax, ay, 1) : this.put(ax, ay, bx, by, 1)
    if (times === 1 && 2 * ++this.count > this.size) this.grow()
    return times <= STROKES
  }

  /** Adds `n` strokes of the line; how many it has then. */
  private put(ax: number, ay: number, bx: number, by: number, n: number): number {
    const { at, used, size } = this
    let h = Math.imul(ax, 0x9e3779b1) ^ Math.imul(ay, 0x85ebca6b)
    h =
      Math.imul(h ^ (h >>> 15), 0xc2b2ae35) ^ Math.imul(bx, 0x27d4eb2f) ^ Math.imul(by, 0x165667b1)
    h = Math.imul(h ^ (h >>> 13), 0x9e3779b1)
    for (let i = (h ^ (h >>> 16)) & (size - 1); ; i = (i + 1) & (size - 1)) {
      const k = 4 * i
      if (used[i] === 0) {
        used[i] = n
        at[k] = ax
        at[k + 1] = ay
        at[k + 2] = bx
        at[k + 3] = by
        return n
      }
      if (at[k] === ax && at[k + 1] === ay && at[k + 2] === bx && at[k + 3] === by)
        return (used[i] = Math.min(STROKES + 1, used[i]! + n))
    }
  }

  private grow(): void {
    const { at, used, size } = this
    this.size = 2 * size
    this.at = new Int32Array(4 * this.size)
    this.used = new Uint8Array(this.size)
    for (let i = 0; i < size; i++)
      if (used[i] !== 0)
        this.put(at[4 * i]!, at[4 * i + 1]!, at[4 * i + 2]!, at[4 * i + 3]!, used[i]!)
  }
}
