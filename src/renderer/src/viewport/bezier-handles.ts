// Shape Editor curve handles (shape curves DF456), pure and in the shape frame (mm, y up): the
// control points of a path's Curve (`bezier`) segments, which of them show with the selected
// segment, their tangent lines, smooth and corner points (SCQ2: derived from the geometry, the two
// tangents at a vertex collinear within 0.1°), a control drag that keeps a smooth vertex smooth
// (Ctrl/Cmd breaks it), the control points a dragged vertex carries, and "Make smooth".
// shape-handles.ts hooks these into the item's handles and drags.
// Doc: docs/modes/shape-curves.md#shape-editor, docs/conventions/ui.md#shape-editor
import type { ShapeItem } from '../../../core/design/shape.dto'
import type { Vec2 } from '../../../core/geometry/model'
import { segmentGeometry } from '../modes/design/segment-size'
import { clearCornerMark, isMarkedCorner } from './corner-marks'

type PathItem = Extract<ShapeItem<number>, { kind: 'path' }>
type Bezier = Extract<PathItem['segments'][number], { kind: 'bezier' }>

/** A vertex is smooth when its two tangents are collinear within this angle (SCQ2). */
export const SMOOTH_TOLERANCE_DEG = 0.1

export type ControlWhich = 'c1' | 'c2'

/** A control point of a Curve segment and the vertex its tangent line runs to. */
export interface ControlPoint {
  /** `seg.<k>.c1` or `seg.<k>.c2`: the handle id. */
  readonly id: string
  readonly segment: number
  readonly which: ControlWhich
  readonly at: Vec2
  /** `c1`: the segment's start; `c2`: its end. */
  readonly vertex: Vec2
}

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]]
const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]]
const mul = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k]
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1]
const len = (a: Vec2): number => Math.hypot(a[0], a[1])
const unit = (a: Vec2): Vec2 | undefined => {
  const l = len(a)
  return l > 1e-12 ? [a[0] / l, a[1] / l] : undefined
}
const pair = (v: Vec2): [number, number] => [v[0], v[1]]

/** The end of segment `k` (−1: the start). */
const vertexAt = (p: PathItem, k: number): Vec2 => (k < 0 ? p.start : p.segments[k]!.to)

/** Control handle id of segment `k`. */
export const controlId = (k: number, which: ControlWhich): string => `seg.${k}.${which}`

/** Parses `seg.<k>.c1|c2`; undefined for other handles. */
export function parseControlId(id: string): { segment: number; which: ControlWhich } | undefined {
  const m = /^seg\.(\d+)\.(c1|c2)$/.exec(id)
  return m ? { segment: Number(m[1]), which: m[2] as ControlWhich } : undefined
}

/** Every control point of the path's Curve segments. */
export function controlPoints(item: PathItem): ControlPoint[] {
  const out: ControlPoint[] = []
  item.segments.forEach((s, k) => {
    if (s.kind !== 'bezier') return
    out.push(
      { id: controlId(k, 'c1'), segment: k, which: 'c1', at: s.c1, vertex: vertexAt(item, k - 1) },
      { id: controlId(k, 'c2'), segment: k, which: 'c2', at: s.c2, vertex: s.to },
    )
  })
  return out
}

/** Whether the last segment ends on the start (no closing line). */
function closesAtStart(item: PathItem): boolean {
  const last = item.segments.at(-1)
  return (
    item.closed &&
    last !== undefined &&
    Math.hypot(last.to[0] - item.start[0], last.to[1] - item.start[1]) < 1e-6
  )
}

/** The segment before segment `k` across a closed path's start (undefined: none, or a closing line). */
function before(item: PathItem, k: number): number | undefined {
  if (k > 0) return k - 1
  return closesAtStart(item) ? item.segments.length - 1 : undefined
}

/** The segment after segment `k` across a closed path's start (undefined: none, or a closing line). */
function after(item: PathItem, k: number): number | undefined {
  if (k < item.segments.length - 1) return k + 1
  return closesAtStart(item) && item.segments.length > 1 ? 0 : undefined
}

/**
 * The control points shown with the selected segment (shape-curves.md § Shape Editor): its own
 * when it is a Curve, and the ones at its two ends that belong to its neighbours, so a smooth
 * join reads. None without a selected segment.
 */
export function shownControlIds(item: PathItem, segment: number | null): Set<string> {
  const ids = new Set<string>()
  if (segment === null || item.segments[segment] === undefined) return ids
  const isCurve = (k: number | undefined) => k !== undefined && item.segments[k]?.kind === 'bezier'
  if (isCurve(segment)) {
    ids.add(controlId(segment, 'c1'))
    ids.add(controlId(segment, 'c2'))
  }
  const b = before(item, segment)
  if (isCurve(b)) ids.add(controlId(b!, 'c2'))
  const a = after(item, segment)
  if (isCurve(a)) ids.add(controlId(a!, 'c1'))
  return ids
}

// ── joins ─────────────────────────────────────────────────────────────────────────────────

/** One side of a vertex: a Curve's control point, or a direction the side fixes. */
type Side =
  | { readonly kind: 'control'; readonly segment: number; readonly which: ControlWhich }
  /** A line, arc or the closing line: its tangent at the vertex is fixed (unit, travel direction). */
  | { readonly kind: 'fixed'; readonly dir: Vec2 }
  /** A tangent arc after the vertex: it follows whatever arrives, always smooth. */
  | { readonly kind: 'follows' }

/** The vertex at the end of segment `k` (−1: the start) and its two sides; undefined: an open end. */
export interface Join {
  readonly at: Vec2
  /** Unit direction of travel arriving and leaving (undefined: a zero-length side). */
  readonly arriving: Vec2 | undefined
  readonly leaving: Vec2 | undefined
  readonly in: Side
  readonly out: Side
}

const dirOf = (rad: number): Vec2 => [Math.cos(rad), Math.sin(rad)]

/** The join at the end of segment `k` (−1: the start of a closed path with a closing line). */
export function joinAt(item: PathItem, k: number): Join | undefined {
  const n = item.segments.length
  if (n === 0 || k < -1 || k >= n) return undefined
  const geo = segmentGeometry(item)
  const at = vertexAt(item, k)
  const closing = sub(item.start, item.segments[n - 1]!.to)
  const closingDir = unit(closing)
  // the segment arriving here (or the closing line at the start) and the one leaving
  const inSeg = k >= 0 ? k : undefined
  const closingIn = k < 0 && item.closed && !closesAtStart(item) && closingDir !== undefined
  const outSeg = k < 0 ? 0 : after(item, k)
  const closingOut = k === n - 1 && item.closed && !closesAtStart(item) && closingDir !== undefined
  if ((inSeg === undefined && !closingIn) || (outSeg === undefined && !closingOut)) return undefined
  const sideOf = (s: number, which: ControlWhich): Side => {
    const seg = item.segments[s]!
    if (seg.kind === 'bezier') return { kind: 'control', segment: s, which }
    // a tangent arc leaving the vertex starts along what arrives (segment 0 has nothing before)
    if (seg.kind === 'tangentArc' && which === 'c1' && s > 0) return { kind: 'follows' }
    return {
      kind: 'fixed',
      dir: dirOf(which === 'c1' ? geo[s]!.startDir : geo[s]!.endDir),
    }
  }
  const arriving = inSeg !== undefined ? legDir(item, inSeg, 'end', geo) : closingDir
  const leaving = outSeg !== undefined ? legDir(item, outSeg, 'start', geo) : closingDir
  return {
    at,
    arriving,
    leaving,
    in: inSeg !== undefined ? sideOf(inSeg, 'c2') : { kind: 'fixed', dir: closingDir! },
    out: outSeg !== undefined ? sideOf(outSeg, 'c1') : { kind: 'fixed', dir: closingDir! },
  }
}

/** A segment's unit travel direction at its start or end (a zero-length one: undefined). */
function legDir(
  item: PathItem,
  k: number,
  end: 'start' | 'end',
  geo: ReturnType<typeof segmentGeometry>,
): Vec2 | undefined {
  const g = geo[k]!
  if (Math.hypot(g.to[0] - g.from[0], g.to[1] - g.from[1]) < 1e-12) {
    const s = item.segments[k]!
    if (s.kind !== 'bezier') return undefined
  }
  return dirOf(end === 'start' ? g.startDir : g.endDir)
}

/** Whether two unit directions are the same within `SMOOTH_TOLERANCE_DEG`. */
export function sameDirection(a: Vec2 | undefined, b: Vec2 | undefined): boolean {
  if (a === undefined || b === undefined) return false
  const cross = a[0] * b[1] - a[1] * b[0]
  return (
    dot(a, b) > 0 &&
    Math.abs(Math.atan2(cross, dot(a, b))) <= (SMOOTH_TOLERANCE_DEG * Math.PI) / 180
  )
}

/** A join with a Curve on either side: `smooth` (collinear tangents) or `corner`; else undefined. */
export function joinState(item: PathItem, k: number): 'smooth' | 'corner' | undefined {
  const j = joinAt(item, k)
  if (j === undefined || (j.in.kind !== 'control' && j.out.kind !== 'control')) return undefined
  return joinStateOf(j)
}

// ── drags ─────────────────────────────────────────────────────────────────────────────────

const withControl = (
  segments: PathItem['segments'][number][],
  k: number,
  which: ControlWhich,
  p: Vec2,
): void => {
  const s = segments[k] as Bezier
  segments[k] = { ...s, [which]: pair(p) }
}

/** The join a control point sits at: `c1` at its segment's start, `c2` at its end. */
const joinOfControl = (item: PathItem, k: number, which: ControlWhich): Join | undefined =>
  which === 'c2'
    ? joinAt(item, k)
    : k > 0
      ? joinAt(item, k - 1)
      : joinAt(item, closesAtStart(item) ? item.segments.length - 1 : -1)

/**
 * Path `item` with control point `which` of Curve `k` at `p` (SCQ2). At a vertex that is smooth
 * (judged on `item`, the drag's start) the join stays smooth: the opposite Curve's control turns
 * with it (its length kept); against a line, arc or closing line the control slides along the
 * fixed tangent (its length only); a tangent arc after it follows by itself. `corner` (Ctrl/Cmd,
 * or a vertex made a corner) moves this control alone.
 */
export function dragControl(
  item: PathItem,
  k: number,
  which: ControlWhich,
  p: Vec2,
  corner = false,
): PathItem {
  const seg = item.segments[k]
  if (seg?.kind !== 'bezier') return item
  const segments = [...item.segments]
  const j = joinOfControl(item, k, which)
  const smooth = j !== undefined && !corner && joinStateOf(j) === 'smooth'
  if (!smooth || j === undefined) {
    withControl(segments, k, which, p)
    return { ...item, segments }
  }
  const v = j.at
  // the side across the vertex from this control
  const other = which === 'c2' ? j.out : j.in
  if (other.kind === 'fixed') {
    // slide along the fixed tangent: c2 before the vertex, c1 after it
    const d =
      which === 'c2'
        ? Math.max(0, dot(sub(v, p), other.dir))
        : Math.max(0, dot(sub(p, v), other.dir))
    withControl(
      segments,
      k,
      which,
      which === 'c2' ? sub(v, mul(other.dir, d)) : add(v, mul(other.dir, d)),
    )
    return { ...item, segments }
  }
  withControl(segments, k, which, p)
  if (other.kind === 'control') {
    const away = unit(sub(v, p))
    const o = segments[other.segment] as Bezier
    const l = len(sub(o[other.which], v))
    // the pointer on the vertex has no direction: the opposite control stays
    if (away !== undefined) withControl(segments, other.segment, other.which, add(v, mul(away, l)))
  }
  return { ...item, segments }
}

/**
 * The drag of control handle `id` (`seg.<k>.c1|c2`) to `p`, or undefined for another handle:
 * `shift` turns it in 15° steps about its vertex; `corner` (Ctrl/Cmd) breaks a smooth join, as
 * does a vertex made a corner ("Make corner"), whose mark ends once the vertex is not smooth.
 */
export function dragControlHandle(
  item: PathItem,
  id: string,
  p: Vec2,
  opts: { readonly shift?: boolean; readonly corner?: boolean } = {},
): PathItem | undefined {
  const c = parseControlId(id)
  if (c === undefined) return undefined
  const seg = item.segments[c.segment]
  if (seg?.kind !== 'bezier') return item
  const v = c.which === 'c1' ? vertexAt(item, c.segment - 1) : seg.to
  const q = opts.shift === true ? steps15(v, p) : p
  const j = joinOfControl(item, c.segment, c.which)
  let corner = opts.corner === true
  if (j !== undefined) {
    if (joinStateOf(j) !== 'smooth') clearCornerMark(j.at)
    else if (isMarkedCorner(j.at)) corner = true
  }
  return withoutSmoothFillet(item, dragControl(item, c.segment, c.which, q, corner), c, corner)
}

/**
 * DF526: a control drag that leaves its join smooth drops the join's fillet in the same step, as
 * "Make smooth" does (a smooth join has no corner to round: `filletNoCorner` refused the drag),
 * the controls brought exactly onto one line; Ctrl/Cmd (`corner`) leaves the fillet. The fillet
 * comes back while the drag turns the join into a corner again (each step starts from `before`).
 */
function withoutSmoothFillet(
  before: PathItem,
  after: PathItem,
  c: { readonly segment: number; readonly which: ControlWhich },
  corner: boolean,
): PathItem {
  if (corner || (before.fillets ?? []).length === 0) return after
  const n = after.segments.length
  const closes = closesAtStart(after)
  const k = c.segment
  // the join's segment index (−1: a closed path's start) and its vertex number
  const at = c.which === 'c2' ? k : k > 0 ? k - 1 : closes ? n - 1 : -1
  const vertex = c.which === 'c2' ? (k === n - 1 && closes ? 0 : k + 1) : k
  if (!(before.fillets ?? []).some((f) => f.vertex === vertex)) return after
  const j = joinAt(after, at)
  if (j === undefined || joinStateOf(j) !== 'smooth') return after
  const aligned = makeSmooth(after, at) ?? after
  return { ...aligned, fillets: (before.fillets ?? []).filter((f) => f.vertex !== vertex) }
}

/** `p` turned to the nearest 15° step about `origin`, its distance kept. */
function steps15(origin: Vec2, p: Vec2): Vec2 {
  const d = sub(p, origin)
  const r = len(d)
  if (r < 1e-12) return p
  const step = Math.PI / 12
  const a = Math.round(Math.atan2(d[1], d[0]) / step) * step
  return [origin[0] + r * Math.cos(a), origin[1] + r * Math.sin(a)]
}

function joinStateOf(j: Join): 'smooth' | 'corner' {
  if (j.out.kind === 'follows') return 'smooth'
  return sameDirection(j.arriving, j.leaving) ? 'smooth' : 'corner'
}

/**
 * The control points a moved vertex carries (shape-curves.md § Shape Editor: "as every vector
 * editor does"): `c2` of the Curve ending at vertex `k` (−1: the start) and `c1` of the one
 * starting there move by the vertex's own move.
 */
export function carryControls(
  segments: PathItem['segments'][number][],
  k: number,
  delta: Vec2,
): void {
  if (delta[0] === 0 && delta[1] === 0) return
  const ending = k >= 0 ? segments[k] : undefined
  if (ending?.kind === 'bezier') segments[k] = { ...ending, c2: pair(add(ending.c2, delta)) }
  const starting = segments[k + 1]
  if (starting?.kind === 'bezier')
    segments[k + 1] = { ...starting, c1: pair(add(starting.c1, delta)) }
}

/**
 * "Make smooth" at the join at the end of segment `k` (SCQ2): two Curve controls turn onto the
 * bisector of the two tangents (lengths kept); one Curve control beside a fixed tangent turns onto
 * it (length kept). Undefined: nothing to align (no Curve there, a zero-length control, an open end).
 */
export function makeSmooth(item: PathItem, k: number): PathItem | undefined {
  const j = joinAt(item, k)
  if (j === undefined || j.out.kind === 'follows') return undefined
  const segments = [...item.segments]
  const v = j.at
  const lengthOf = (s: Side) =>
    s.kind === 'control' ? len(sub((segments[s.segment] as Bezier)[s.which], v)) : 0
  let dir: Vec2 | undefined
  if (j.in.kind === 'control' && j.out.kind === 'control')
    dir = j.arriving && j.leaving ? unit(add(j.arriving, j.leaving)) : (j.arriving ?? j.leaving)
  else if (j.in.kind === 'fixed') dir = j.in.dir
  else if (j.out.kind === 'fixed') dir = j.out.dir
  if (dir === undefined) return undefined
  let changed = false
  if (j.in.kind === 'control' && lengthOf(j.in) > 1e-9) {
    withControl(segments, j.in.segment, j.in.which, sub(v, mul(dir, lengthOf(j.in))))
    changed = true
  }
  if (j.out.kind === 'control' && lengthOf(j.out) > 1e-9) {
    withControl(segments, j.out.segment, j.out.which, add(v, mul(dir, lengthOf(j.out))))
    changed = true
  }
  return changed ? { ...item, segments } : undefined
}

/** The tangent lines of the shown control points: from each to its vertex. */
export function tangentLines(
  item: PathItem,
  shown: ReadonlySet<string>,
): readonly (readonly [Vec2, Vec2])[] {
  return controlPoints(item)
    .filter((c) => shown.has(c.id))
    .map((c) => [c.at, c.vertex] as const)
}
