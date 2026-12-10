// The Shape Editor's pen (Draw mode, hardening DF498), pure and in the shape frame (mm, y up): what
// the pen draws on, the path a placed point gives (a click: a Line; a drag: a Curve with a smooth
// point), closing on the start, dropping a smooth point's control (a click on the last point), and
// the preview segment under the pointer, and whether a new path lies in the material (a hole). The view keeps only the
// item being drawn and the last smooth point's outgoing control; everything else is the stored
// path, so undo needs nothing from here.
// Doc: docs/conventions/ui.md#shape-editor (Draw (pen tool))
import type { ShapeItem } from '../../../core/design/shape.dto'
import { bezierPoint } from '../../../core/geometry/2d/bezier'
import { windingNumber } from '../../../core/geometry/2d/measure'
import type { Loop } from '../../../core/geometry/2d/model'
import type { Vec2 } from '../../../core/geometry/model'
import { arcGeometry } from './shape-handles'

type Item = ShapeItem<number>
export type PenPath = Extract<Item, { kind: 'path' }>
type Segment = PenPath['segments'][number]

/** A click on the start within this (px) closes the path. */
export const PEN_CLOSE_PX = 8

/** Where the first click goes: on a path that is there, or a new path item. */
export type PenTarget =
  | { readonly kind: 'path'; readonly index: number }
  | { readonly kind: 'new'; readonly closed: boolean }

/**
 * What the pen draws on: the selected path when it has no segments yet or is open (an open path is
 * the shape's only item); else a new path item, closed when the shape has other items (an open
 * path must be alone).
 */
export function penTarget(
  items: readonly (Item | undefined)[],
  selected: number | null,
): PenTarget {
  const it = selected === null ? undefined : items[selected]
  if (it?.kind === 'path' && (it.segments.length === 0 || !it.closed))
    return { kind: 'path', index: selected! }
  return { kind: 'new', closed: items.length > 0 }
}

/** A new path item starting at `p` (no segments yet). */
export function penNewPath(p: Vec2, closed: boolean): PenPath {
  return { kind: 'path', op: 'add', start: [p[0], p[1]], segments: [], closed }
}

/** The path's last point: where the next segment starts. */
export function penEnd(path: PenPath): Vec2 {
  return path.segments.at(-1)?.to ?? path.start
}

const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
]
const mirror = (p: Vec2, q: Vec2): Vec2 => [2 * p[0] - q[0], 2 * p[1] - q[1]]

/**
 * The segment from `from` to `p`: a Line for a click after a corner; a Curve when the press dragged
 * (`pull`: the outgoing control the pointer pulled; the incoming one mirrors it, a smooth point) or
 * when the point before was smooth (`handle`: its outgoing control, so the join stays smooth). An
 * end with no pull arrives from the side of the curve's first control, a third of the way.
 */
export function penSegment(from: Vec2, p: Vec2, pull: Vec2 | null, handle: Vec2 | null): Segment {
  const to: [number, number] = [p[0], p[1]]
  if (pull === null && handle === null) return { kind: 'line', to }
  const c2 = pull !== null ? mirror(p, pull) : lerp(p, handle!, 1 / 3)
  const c1 = handle ?? lerp(from, c2, 1 / 3)
  return { kind: 'bezier', c1: [c1[0], c1[1]], c2: [c2[0], c2[1]], to }
}

export interface PenPlaced {
  readonly path: PenPath
  /** The placed point's outgoing control (a smooth point), or null (a corner). */
  readonly handle: Vec2 | null
}

/**
 * Path `path` with a point placed at `p`. The pen's first point on a path with no segments is its
 * start (`first`; drawn open when `open`: the shape's only item); else one segment is appended.
 */
export function penPlace(
  path: PenPath,
  p: Vec2,
  pull: Vec2 | null,
  handle: Vec2 | null,
  o: { readonly first: boolean; readonly open: boolean },
): PenPlaced {
  const open = o.open
  if (o.first && path.segments.length === 0)
    return {
      path: { ...path, start: [p[0], p[1]], ...(open ? { closed: false } : {}) },
      handle: pull,
    }
  const seg = penSegment(penEnd(path), p, pull, handle)
  return { path: { ...path, segments: [...path.segments, seg] }, handle: pull }
}

/** Whether a click there (px from the start) closes the path: from the second segment on. */
export function penClosesAt(path: PenPath, px: number, curve: boolean): boolean {
  const n = path.segments.length
  return px <= PEN_CLOSE_PX && (n >= 2 || (n >= 1 && curve))
}

/**
 * Whether a press there (px from the path's last point) acts on the last point's outgoing control
 * (DF505, the drawing programs' convention): a click drops it, so the next segment (or the close)
 * leaves the point straight; a drag pulls a new one. Only while the last point has one.
 */
export function penCornersAt(handle: Vec2 | null, px: number): boolean {
  return handle !== null && px <= PEN_CLOSE_PX
}

/**
 * The path closed on its start: a Curve back to it first when the press dragged or the last point
 * was smooth, else the closing line it implies.
 */
export function penClose(path: PenPath, pull: Vec2 | null, handle: Vec2 | null): PenPath {
  const segments =
    pull === null && handle === null
      ? path.segments
      : [...path.segments, penSegment(penEnd(path), path.start, pull, handle)]
  return { ...path, segments, closed: true }
}

/** Length (mm) and angle (degrees counter-clockwise from +X) of the chord from `a` to `b`. */
export function penReadout(a: Vec2, b: Vec2): { length: number; angle: number } {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI
  return { length: Math.hypot(dx, dy), angle: Math.abs(deg) < 1e-9 ? 0 : deg }
}

/** Whether `p` lies in the region the closed `loops` bound (even-odd: a hole's inside is out). */
function inRegion(p: Vec2, loops: readonly Loop[]): boolean {
  let n = 0
  for (const l of loops) if (windingNumber(l, p) !== 0) n++
  return n % 2 === 1
}

/** Points along path `path`: its vertices, each segment's middle and the closing line's. */
function penSamples(path: PenPath): Vec2[] {
  const out: Vec2[] = [path.start]
  let from: Vec2 = path.start
  for (const s of path.segments) {
    if (s.kind === 'bezier')
      for (const t of [0.25, 0.5, 0.75])
        out.push(bezierPoint({ p0: from, c1: s.c1, c2: s.c2, p3: s.to }, t))
    else if (s.kind === 'arc') {
      const g = arcGeometry(from, s.to, s.radius, s.cw, Boolean(s.large))
      if (g !== undefined) out.push(g.mid)
    } else if (s.kind === 'line') out.push(lerp(from, s.to, 0.5))
    out.push(s.to)
    from = s.to
  }
  if (path.segments.length > 1) out.push(lerp(from, path.start, 0.5))
  return out
}

/**
 * The operation of a new path the pen draws beside other items (DF501, decision D-se-4): Subtract
 * while all of it (its points, each segment's middle, the closing line's) lies in `material`, the
 * region the other items made when the path was started, so a cut-out drawn inside a part reads
 * as a hole; else Add.
 */
export function penOp(path: PenPath, material: readonly Loop[]): 'add' | 'subtract' {
  if (material.length === 0) return 'add'
  return penSamples(path).every((p) => inRegion(p, material)) ? 'subtract' : 'add'
}
