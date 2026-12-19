// The part frame's viewport drag (stock and part PF2): a move or a resize of the frame from a
// handle, each moving side snapped to the stock's edges and centre lines (and, PF5, to the edges of
// the other parts on a shared stock), else to the grid. Pure.
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf2, #implementation-pf5

/** A part frame in stock coordinates (mm): its front-left corner and its size. */
export interface FrameRect {
  readonly x: number
  readonly y: number
  readonly length: number
  readonly width: number
}

/** What a handle drags: the whole frame, or one or two of its sides. */
export type FrameGrip = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export const FRAME_GRIPS: readonly FrameGrip[] = [
  'move',
  'n',
  's',
  'e',
  'w',
  'ne',
  'nw',
  'se',
  'sw',
]

/** The smallest frame side a drag leaves (mm). */
export const MIN_FRAME_MM = 1

/** The drag's result: the rectangle, and whether it is centred in the stock (snapped there). */
export interface FrameDrag extends FrameRect {
  readonly centred: boolean
}

/** `v` to the nearest `step` (to 1e-9 mm: no float dust such as 10.122999…). */
const round = (v: number, step: number) => Number((Math.round(v / step) * step).toFixed(9))

/**
 * The frame dragged by `grip` by `(dx, dy)` (mm, stock coordinates) from `start`, in a stock of
 * `L` × `W`: moved or resized, each moving side snapped to the stock's edges and centre lines
 * within `snap` mm, else rounded to `step`. A move also snaps the frame's centre to the stock's
 * (then it is `centred`, so it stays centred when the stock changes). Sides never cross: a side
 * stays `MIN_FRAME_MM` from the other. PF5: `lines` are more X and Y lines to snap to (the
 * neighbours' edges on a shared stock); a move snaps either side of the frame to them.
 */
export function dragFrame(
  grip: FrameGrip,
  start: FrameRect,
  dx: number,
  dy: number,
  L: number,
  W: number,
  snap: number,
  step: number,
  lines: { readonly xs: readonly number[]; readonly ys: readonly number[] } = { xs: [], ys: [] },
): FrameDrag {
  const snapTo = (v: number, targets: readonly number[]): number => {
    let best = v
    let d = snap
    for (const t of targets) {
      const e = Math.abs(v - t)
      if (e <= d) {
        best = t
        d = e
      }
    }
    return best === v ? round(v, step) : best
  }
  if (grip === 'move') {
    const cx = start.x + start.length / 2 + dx
    const cy = start.y + start.width / 2 + dy
    // the frame's edges and centre against the stock's edges and centre: its corner
    const axis = (c: number, size: number, S: number, more: readonly number[]): number => {
      const lo = c - size / 2
      const options = [
        { at: (S - size) / 2, by: Math.abs(c - S / 2) },
        { at: 0, by: Math.abs(lo) },
        { at: S - size, by: Math.abs(lo + size - S) },
        ...more.flatMap((t) => [
          { at: t, by: Math.abs(lo - t) },
          { at: t - size, by: Math.abs(lo + size - t) },
        ]),
      ].filter((o) => o.by <= snap)
      options.sort((a, b) => a.by - b.by)
      return options[0]?.at ?? round(lo, step)
    }
    const x = axis(cx, start.length, L, lines.xs)
    const y = axis(cy, start.width, W, lines.ys)
    const eps = 1e-9
    return {
      x,
      y,
      length: start.length,
      width: start.width,
      centred:
        Math.abs(x - (L - start.length) / 2) < eps && Math.abs(y - (W - start.width) / 2) < eps,
    }
  }
  let x0 = start.x
  let x1 = start.x + start.length
  let y0 = start.y
  let y1 = start.y + start.width
  const xs = [0, L / 2, L, ...lines.xs]
  const ys = [0, W / 2, W, ...lines.ys]
  if (grip.includes('w')) x0 = Math.min(snapTo(x0 + dx, xs), x1 - MIN_FRAME_MM)
  if (grip.includes('e')) x1 = Math.max(snapTo(x1 + dx, xs), x0 + MIN_FRAME_MM)
  if (grip.includes('s')) y0 = Math.min(snapTo(y0 + dy, ys), y1 - MIN_FRAME_MM)
  if (grip.includes('n')) y1 = Math.max(snapTo(y1 + dy, ys), y0 + MIN_FRAME_MM)
  return { x: x0, y: y0, length: x1 - x0, width: y1 - y0, centred: false }
}
