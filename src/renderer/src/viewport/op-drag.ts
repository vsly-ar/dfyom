// Moving and resizing the selected operation's shape in the 3D view (DF1190): the new shape of a
// drag in the face frame, snapped, with the values a formula gives left alone. Pure.
// Doc: docs/conventions/ui.md#move-and-resize-in-the-view-df1190
import type { FrameGrip } from './frame-drag'

type Vec2 = readonly [number, number]

/** Where the anchor is on the placed bounding box along `u` or `v`: low end, middle, high end. */
export type AnchorSide = -1 | 0 | 1

/** A placed shape (face frame, mm). A named shape has no size here: it only moves. */
export interface DragShape {
  readonly kind: 'rectangle' | 'circle' | 'named'
  /** The anchor point: the operation's X and Y. */
  readonly at: Vec2
  readonly anchor: readonly [AnchorSide, AnchorSide]
  /** A circle's are both its diameter; a named shape's 0. */
  readonly length: number
  readonly width: number
  readonly cornerRadius: number
  /** A Round rectangle: its radius is half the shorter side, whatever its size. */
  readonly round?: boolean
  /** Counter-clockwise about the anchor point (degrees). */
  readonly rotation: number
}

/** The values a formula gives, which a drag never changes. */
export interface HeldValues {
  readonly x: boolean
  readonly y: boolean
  readonly length: boolean
  readonly width: boolean
}

/** A line across the face: at this `u` or `v`. */
export interface SnapLine {
  readonly axis: 'u' | 'v'
  readonly at: number
}

export interface DragOptions {
  readonly held: HeldValues
  readonly lines: readonly SnapLine[]
  /** How near a line pulls (mm); 0: free. */
  readonly snap: number
  /** The grid off the lines (mm). */
  readonly step: number
  /** The smallest side (mm). */
  readonly min: number
}

export interface OperationDrag {
  readonly shape: DragShape
  /** The lines it snapped to. */
  readonly on: readonly SnapLine[]
}

const EPS = 1e-9
const round = (v: number, step: number) => Number((Math.round(v / step) * step).toFixed(9))

/** The shape's own axes in the face frame (exact at quarter turns). */
export function axesOf(shape: Pick<DragShape, 'rotation'>): readonly [Vec2, Vec2] {
  const a = (shape.rotation * Math.PI) / 180
  const clean = (x: number) =>
    Math.abs(x) < 1e-12 ? 0 : Math.abs(x) > 1 - 1e-12 ? Math.sign(x) : x
  const [c, s] = [clean(Math.cos(a)), clean(Math.sin(a))]
  return [
    [c, s],
    [-s || 0, c],
  ]
}

const radiusOf = (s: DragShape): number =>
  s.round === true || s.kind === 'circle'
    ? Math.min(s.length, s.width) / 2
    : Math.max(0, Math.min(s.cornerRadius, s.length / 2, s.width / 2))

/** The centre: the anchor is a point of the placed bounding box (core `placement.ts`). */
function centreOf(s: DragShape): Vec2 {
  const r = radiusOf(s)
  const [x, y] = axesOf(s)
  const half = (i: 0 | 1) =>
    Math.abs(x[i]) * (s.length / 2 - r) + Math.abs(y[i]) * (s.width / 2 - r) + r
  return [s.at[0] - s.anchor[0] * half(0), s.at[1] - s.anchor[1] * half(1)]
}

/** A point of the shape: `(0, 0)` its centre, `±1` its sides. */
export function pointOf(shape: DragShape, fx: number, fy: number): Vec2 {
  const [x, y] = axesOf(shape)
  const c = centreOf(shape)
  const [a, b] = [(fx * shape.length) / 2, (fy * shape.width) / 2]
  return [c[0] + a * x[0] + b * y[0], c[1] + a * x[1] + b * y[1]]
}

/** Which face axis a shape axis runs along; undefined for a turned shape. */
const along = (axis: Vec2): 'u' | 'v' | undefined =>
  axis[1] === 0 ? 'u' : axis[0] === 0 ? 'v' : undefined

/** The lines a shape gives others to snap to: its centre, and its sides along the face's axes. */
export function snapLinesOf(shape: DragShape): SnapLine[] {
  const [cu, cv] = pointOf(shape, 0, 0)
  const out: SnapLine[] = [
    { axis: 'u', at: cu },
    { axis: 'v', at: cv },
  ]
  if (shape.length === 0) return out
  const square = along(axesOf(shape)[0]) !== undefined
  if (!square) return out
  for (const f of [-1, 1]) {
    const [u, v] = pointOf(shape, f, f)
    out.push({ axis: 'u', at: u }, { axis: 'v', at: v })
  }
  return out
}

/** The outline as points of the face frame (closed: the last does not repeat the first). */
export function outlineOf(shape: DragShape): Vec2[] {
  if (shape.kind === 'named') return []
  const r = radiusOf(shape)
  const [x, y] = axesOf(shape)
  const c = pointOf(shape, 0, 0)
  const [hx, hy] = [shape.length / 2 - r, shape.width / 2 - r]
  const n = r === 0 ? 0 : 16
  return [
    [1, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
  ].flatMap(([sx, sy], q) =>
    Array.from({ length: n + 1 }, (_, i): Vec2 => {
      const t = (q - 1 + (n === 0 ? 0 : i / n)) * (Math.PI / 2)
      const a = sx! * hx + r * Math.cos(t)
      const b = sy! * hy + r * Math.sin(t)
      return [c[0] + a * x[0] + b * y[0], c[1] + a * x[1] + b * y[1]]
    }),
  )
}

/** The nearest line within reach of one of `offsets` from `value`: the value that puts it there. */
function toLine(
  axis: 'u' | 'v',
  value: number,
  offsets: readonly number[],
  { lines, snap }: DragOptions,
): { value: number; line: SnapLine } | undefined {
  let best: { value: number; line: SnapLine } | undefined
  let d = snap
  for (const line of lines)
    for (const o of offsets) {
      const e = Math.abs(value + o - line.at)
      if (line.axis !== axis || e > d || (e === d && best !== undefined) || snap === 0) continue
      d = e
      best = { value: line.at - o, line }
    }
  return best
}

function move(start: DragShape, d: Vec2, o: DragOptions): OperationDrag {
  const on: SnapLine[] = []
  const square = start.length > 0 && along(axesOf(start)[0]) !== undefined
  const places = [
    [0, 0],
    ...(square
      ? [
          [-1, -1],
          [1, 1],
        ]
      : []),
  ].map(([x, y]) => pointOf(start, x!, y!))
  const at = ([0, 1] as const).map((i) => {
    if (i === 0 ? o.held.x : o.held.y) return start.at[i]
    const v = start.at[i] + d[i]
    const s = toLine(
      i === 0 ? 'u' : 'v',
      v,
      places.map((p) => p[i] - start.at[i]),
      o,
    )
    if (s === undefined) return round(v, o.step)
    on.push(s.line)
    return s.value
  })
  return { shape: { ...start, at: [at[0]!, at[1]!] }, on }
}

/** One side moved outward to a new size; `undefined`: it cannot. */
function resize(
  shape: DragShape,
  k: 0 | 1,
  g: AnchorSide,
  d: Vec2,
  o: DragOptions,
): { shape: DragShape; line?: SnapLine } | undefined {
  const circle = shape.kind === 'circle'
  if (k === 0 || circle ? o.held.length : o.held.width) return undefined
  const size = k === 0 ? shape.length : shape.width
  const dir = axesOf(shape)[k]
  const sized = (s: number): DragShape => {
    const next = {
      ...shape,
      ...(circle ? { length: s, width: s } : k === 0 ? { length: s } : { width: s }),
    }
    // what must stay: a circle's centre, a rectangle's opposite side
    const stay: Vec2 = circle ? [0, 0] : k === 0 ? [-g, 0] : [0, -g]
    const was = pointOf(shape, ...stay)
    const is = pointOf(next, ...stay)
    const shift = [was[0] - is[0], was[1] - is[1]] as const
    const stuck = (o.held.x && Math.abs(shift[0]) > EPS) || (o.held.y && Math.abs(shift[1]) > EPS)
    return stuck ? next : { ...next, at: [shape.at[0] + shift[0], shape.at[1] + shift[1]] }
  }
  const side = (s: DragShape) => pointOf(s, k === 0 ? g : 0, k === 1 ? g : 0)
  // how far the dragged side goes per mm of size: 1, a half about a held or a circle's centre, 0
  const [p0, p1] = [side(shape), side(sized(size + 1))]
  const rate = g * ((p1[0] - p0[0]) * dir[0] + (p1[1] - p0[1]) * dir[1])
  if (rate < EPS) return undefined
  const out = g * (d[0] * dir[0] + d[1] * dir[1])
  const axis = along(dir)
  if (axis !== undefined) {
    const i = axis === 'u' ? 0 : 1
    // the dragged side's place on that axis, and what its outward way is there
    const sign = g * dir[i]
    const place = p0[i] + sign * out
    const s = toLine(axis, place, [0], o)
    const to = s?.value ?? round(place, o.step)
    const next = size + (sign * (to - p0[i])) / rate
    if (next < o.min) return { shape: sized(o.min) }
    return { shape: sized(Number(next.toFixed(9))), ...(s === undefined ? {} : { line: s.line }) }
  }
  return { shape: sized(Math.max(o.min, round(size + out / rate, o.step))) }
}

/** The shape after `grip` was dragged by `d` (mm, face frame) from `start`. */
export function dragOperation(
  grip: FrameGrip,
  start: DragShape,
  d: Vec2,
  options: DragOptions,
): OperationDrag {
  if (grip === 'move') return move(start, d, options)
  if (start.kind === 'named') return { shape: start, on: [] }
  let shape = start
  const on: SnapLine[] = []
  const gx = grip.includes('e') ? 1 : grip.includes('w') ? -1 : 0
  const gy = grip.includes('n') ? 1 : grip.includes('s') ? -1 : 0
  for (const [k, g] of [
    [0, gx],
    [1, gy],
  ] as const) {
    if (g === 0) continue
    const r = resize(shape, k, g, d, options)
    if (r === undefined) continue
    shape = r.shape
    if (r.line !== undefined) on.push(r.line)
  }
  return { shape, on }
}

/** The grips a shape has. */
export const gripsOf = (kind: DragShape['kind']): readonly FrameGrip[] =>
  kind === 'named'
    ? ['move']
    : kind === 'circle'
      ? ['move', 'n', 's', 'e', 'w']
      : ['move', 'n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

/** Whether a point lies inside closed loops (even-odd: not on an island). */
export function insideLoops(p: Vec2, loops: readonly (readonly Vec2[])[]): boolean {
  let inside = false
  for (const l of loops)
    for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
      const [a, b] = [l[i]!, l[j]!]
      if (
        a[1] > p[1] !== b[1] > p[1] &&
        p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
      )
        inside = !inside
    }
  return inside
}

export const sameShape = (a: DragShape, b: DragShape): boolean =>
  Math.abs(a.at[0] - b.at[0]) < 1e-7 &&
  Math.abs(a.at[1] - b.at[1]) < 1e-7 &&
  Math.abs(a.length - b.length) < 1e-7 &&
  Math.abs(a.width - b.width) < 1e-7
