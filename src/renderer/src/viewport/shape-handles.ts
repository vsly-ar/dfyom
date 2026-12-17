// Shape Editor handle maths (task U1), pure and in the shape frame (mm, y up): the handles of one
// item (points, sizes and radii, centres), the item a drag of one of them gives (Shift: 15° steps),
// what the value chip and the handle's name read, and where an issue marks the outline red.
// Every handle edits quantities that are also inspector fields (ui.md § Shapes: numbers first).
// Doc: docs/conventions/ui.md#shape-editor, docs/modes/design-v0.3.md#shape-definition
import { isIncompletePath, itemChain } from '../../../core/design/shape-items'
import type { ShapeItem } from '../../../core/design/shape.dto'
import { arcRadius, arcSweep, line, type Element } from '../../../core/geometry/2d/model'
import type { Vec2 } from '../../../core/geometry/model'
import { placePoint, repeatPlacements } from '../../../core/design/shape-repeat'
import type { RepeatKind } from '../../../core/design/shape.dto'
import { carryControls, controlPoints, dragControlHandle, shownControlIds } from './bezier-handles'

type Item = ShapeItem<number>
type PathItem = Extract<Item, { kind: 'path' }>
type PathSegment = PathItem['segments'][number]
type ParamPath = readonly (string | number)[]

export type HandleKind = 'point' | 'size' | 'centre' | 'control'

/** What a handle edits, for its chip and name. */
export type HandleRole =
  | { readonly kind: 'centre' }
  | { readonly kind: 'start' }
  | { readonly kind: 'end'; readonly segment: number }
  | { readonly kind: 'radius'; readonly segment: number }
  /** A Curve's control point (DF456, bezier-handles.ts). */
  | { readonly kind: 'control'; readonly segment: number; readonly which: 'c1' | 'c2' }
  | { readonly kind: 'size'; readonly field: 'length' | 'width' | 'diameter' | 'cornerRadius' }
  /** A path fillet's radius at `vertex` (0: the start), on the fillet arc's midpoint (DF484). */
  | { readonly kind: 'fillet'; readonly vertex: number }
  /**
   * FR8: an item's repeat: on the second copy's reference point (linear step, polar angle) or on
   * the mirror line's point.
   */
  | { readonly kind: 'repeat'; readonly repeat: RepeatKind }

export interface ShapeHandle {
  /** Stable within the item: `center`, `start`, `seg.2.to`, `seg.2.radius`, `length`, … */
  readonly id: string
  readonly kind: HandleKind
  readonly role: HandleRole
  readonly at: Vec2
  /**
   * Where the mark is drawn when not at `at` (DF504: a smoothed arc's radius handle sits on the
   * smoothed curve's middle; `at`, the circular arc's, still drives the drag).
   */
  readonly shown?: Vec2
  /** The quantities it edits (a formula among them locks the handle). */
  readonly paths: readonly ParamPath[]
}

const DEG = Math.PI / 180
const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]]
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]]
const mul = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k]
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1]
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1])
const axes = (deg: number): { ux: Vec2; uy: Vec2 } => {
  const c = Math.cos(deg * DEG)
  const s = Math.sin(deg * DEG)
  return { ux: [c, s], uy: [-s, c] }
}
/**
 * The dead band about an arc's chord, as a fraction of the chord (shape-curves.md § 3, SCQ11): the
 * radius handle keeps its side until the pointer is this far past the chord.
 */
export const ARC_DEAD_BAND = 1e-3
/** Sizes never drag below this (an invalid size is shown red by the resolver, not reached here). */
const MIN_SIZE = 1e-3

/** Arc geometry of a path segment from `a`: centre, bulge direction, sagitta and midpoint. */
export function arcGeometry(
  a: Vec2,
  b: Vec2,
  radius: number,
  cw: boolean,
  large: boolean,
): { centre: Vec2; mid: Vec2; bulge: Vec2; chordMid: Vec2; chord: number } | undefined {
  const chord = dist(a, b)
  if (chord < 1e-9) return undefined
  const m: Vec2 = mul(add(a, b), 0.5)
  const n: Vec2 = [-(b[1] - a[1]) / chord, (b[0] - a[0]) / chord] // left normal of a → b
  const h = Math.sqrt(Math.max(0, radius * radius - (chord / 2) ** 2))
  const bulge: Vec2 = cw ? n : mul(n, -1) // a counter-clockwise arc bulges to the right
  const s = large ? radius + h : radius - h
  return {
    centre: add(m, mul(bulge, s - radius)),
    mid: add(m, mul(bulge, s)),
    bulge,
    chordMid: m,
    chord,
  }
}

/** The end of segment `k` (−1: the start). */
const vertex = (p: PathItem, k: number): Vec2 => (k < 0 ? p.start : p.segments[k]!.to)

function polygonHandle(item: Extract<Item, { kind: 'polygon' }>): Vec2 {
  const n = Math.max(3, Math.round(item.sides))
  const rot = item.rotation ?? 0
  // flat side at the bottom at rotation 0: flats at −90° + k·360/n, corners half a step on
  const first = -90 + (item.across === 'flats' ? 0 : 180 / n) + rot
  const step = 360 / n
  // the corner (or flat) nearest the +x direction, so the handle sits on the right
  const k = Math.round((0 - first) / step)
  const a = (first + k * step) * DEG
  const r = item.diameter / 2
  return [item.center[0] + r * Math.cos(a), item.center[1] + r * Math.sin(a)]
}

/** The point a repeat's handle follows: an item's centre, a path's start (FR8). */
const repeatRef = (item: Item): Vec2 | undefined =>
  item.kind === 'offset' ? undefined : item.kind === 'path' ? item.start : item.center

/**
 * FR8: the handle of an item's repeat: the second copy's reference point (a linear step, a polar
 * angle) or a mirror line's point. None without a repeat, or on an offset item.
 */
export function repeatHandle(item: Item): ShapeHandle | undefined {
  const r = item.repeat
  const ref = repeatRef(item)
  if (r === undefined || ref === undefined) return undefined
  const role = { kind: 'repeat', repeat: r.kind } as const
  switch (r.kind) {
    case 'linear':
      return {
        id: 'repeat',
        kind: 'point',
        role,
        at: [ref[0] + r.step[0], ref[1] + r.step[1]],
        paths: [
          ['repeat', 'step', 0],
          ['repeat', 'step', 1],
        ],
      }
    case 'polar': {
      const second = repeatPlacements(r)[1]
      return {
        id: 'repeat',
        kind: 'size',
        role,
        at: second === undefined ? ref : placePoint(ref, second),
        paths: [['repeat', 'angle']],
      }
    }
    case 'mirror':
      return {
        id: 'repeat',
        kind: 'point',
        role,
        at: r.center,
        paths: [
          ['repeat', 'center', 0],
          ['repeat', 'center', 1],
        ],
      }
  }
}

/** The handles of an item (shown on the selected item only); a repeat's last (FR8). */
export function itemHandles(item: Item): ShapeHandle[] {
  const own = ownHandles(item)
  const repeat = repeatHandle(item)
  return repeat === undefined ? own : [...own, repeat]
}

function ownHandles(item: Item): ShapeHandle[] {
  const centre = (at: Vec2): ShapeHandle => ({
    id: 'center',
    kind: 'centre',
    role: { kind: 'centre' },
    at,
    paths: [
      ['center', 0],
      ['center', 1],
    ],
  })
  const size = (
    field: 'length' | 'width' | 'diameter' | 'cornerRadius',
    at: Vec2,
  ): ShapeHandle => ({
    id: field,
    kind: 'size',
    role: { kind: 'size', field },
    at,
    paths: [[field]],
  })
  switch (item.kind) {
    case 'rectangle': {
      const { ux, uy } = axes(item.rotation ?? 0)
      const c = item.center
      const r = item.cornerRadius
      const corner = add(add(c, mul(ux, item.length / 2 - r)), mul(uy, item.width / 2 - r))
      const diag = mul(add(ux, uy), Math.SQRT1_2)
      return [
        centre(c),
        size('length', add(c, mul(ux, item.length / 2))),
        size('width', add(c, mul(uy, item.width / 2))),
        size('cornerRadius', add(corner, mul(diag, r))),
      ]
    }
    case 'circle':
      return [centre(item.center), size('diameter', add(item.center, [item.diameter / 2, 0]))]
    case 'obround': {
      const { ux, uy } = axes(item.rotation ?? 0)
      return [
        centre(item.center),
        size('length', add(item.center, mul(ux, item.length / 2))),
        size('width', add(item.center, mul(uy, item.width / 2))),
      ]
    }
    case 'polygon':
      return [centre(item.center), size('diameter', polygonHandle(item))]
    case 'offset':
      // no handles: the item follows its source shape (design-llm-first.md § Offset item)
      return []
    case 'path': {
      // DF504: the resolved segments, only when an arc is smoothed (its handle sits on the curve)
      const smoothed = item.segments.some((s) => s.kind === 'arc' && (s.smooth ?? 0) > 0)
      const resolved = smoothed ? segmentElements(item) : null
      const out: ShapeHandle[] = [
        {
          id: 'start',
          kind: 'point',
          role: { kind: 'start' },
          at: item.start,
          paths: [
            ['start', 0],
            ['start', 1],
          ],
        },
      ]
      item.segments.forEach((s, k) => {
        out.push({
          id: `seg.${k}.to`,
          kind: 'point',
          role: { kind: 'end', segment: k },
          at: s.to,
          paths: [
            ['segments', k, 'to', 0],
            ['segments', k, 'to', 1],
          ],
        })
        if (s.kind !== 'arc') return
        const g = arcGeometry(vertex(item, k - 1), s.to, s.radius, s.cw, Boolean(s.large))
        const apex =
          g !== undefined && resolved !== null && (s.smooth ?? 0) > 0
            ? smoothArcMiddle(resolved[k] ?? [], g)
            : undefined
        if (g !== undefined)
          out.push({
            id: `seg.${k}.radius`,
            kind: 'size',
            role: { kind: 'radius', segment: k },
            at: g.mid,
            ...(apex !== undefined ? { shown: apex.at } : {}),
            paths: [['segments', k, 'radius']],
          })
      })
      // DF456: a Curve's control points (shown with the selected segment only, `shownHandles`)
      for (const c of controlPoints(item))
        out.push({
          id: c.id,
          kind: 'control',
          role: { kind: 'control', segment: c.segment, which: c.which },
          at: c.at,
          paths: [
            ['segments', c.segment, c.which, 0],
            ['segments', c.segment, c.which, 1],
          ],
        })
      return out
    }
  }
}

/**
 * Above this many segments a path shows only the handles of its selected segment (L3-7, D33): an
 * imported outline with a handle on every point is crowded. ui.md § Shape Editor.
 */
export const MANY_SEGMENTS = 20

/** Whether `item` is a path with more than `MANY_SEGMENTS` segments. */
export const hasManySegments = (item: Item | undefined): boolean =>
  item?.kind === 'path' && item.segments.length > MANY_SEGMENTS

/**
 * The handles shown for `item`: all of them, except on a path with many segments, where only the
 * selected segment's (its start and end points and an arc's radius) show, and none without one.
 */
export function shownHandles(
  item: Item,
  handles: readonly ShapeHandle[],
  segment: number | null,
): readonly ShapeHandle[] {
  // DF456: control points show with the selected segment and its neighbours' ends only
  const controls = item.kind === 'path' ? shownControlIds(item, segment) : new Set<string>()
  const visible = handles.filter((h) => h.kind !== 'control' || controls.has(h.id))
  if (!hasManySegments(item)) return visible
  if (segment === null) return []
  const ids = new Set([
    ...controls,
    segment === 0 ? 'start' : `seg.${segment - 1}.to`,
    `seg.${segment}.to`,
    `seg.${segment}.radius`,
  ])
  return visible.filter((h) => ids.has(h.id))
}

/**
 * The elements of each segment of a path, without fillets or the closing line (click targets and
 * the selected segment's highlight). A segment that does not resolve is its chord.
 */
export function segmentElements(item: PathItem): Element[][] {
  const chain = itemChain({ ...item, fillets: [], closed: false }, 0, [])
  const out: Element[][] = []
  let at = 0
  const elements = chain?.loop.elements ?? []
  item.segments.forEach((s, k) => {
    const mine: Element[] = []
    // pushArc may split one arc into several elements: take them until this segment's end
    while (at < elements.length) {
      const e = elements[at++]!
      mine.push(e)
      if (dist(e.b, s.to) < 1e-6) break
    }
    out.push(mine.length > 0 ? mine : [line(vertex(item, k - 1), s.to)])
  })
  return out
}

/**
 * DF504: the middle of a smoothed arc segment (shape-curves.md § 2: its ends and end tangents
 * stay, the middle tightens to "min R"): the point of its resolved `elements` farthest from the
 * chord on the bulge side (the symmetric curve's middle), and the centre and radius of the middle
 * arc there (min R). Undefined when no arc element holds the middle.
 */
export function smoothArcMiddle(
  elements: readonly Element[],
  g: { readonly chordMid: Vec2; readonly bulge: Vec2 },
): { at: Vec2; centre: Vec2; radius: number } | undefined {
  let best: { at: Vec2; centre: Vec2; radius: number } | undefined
  let far = -Infinity
  for (const e of elements) {
    if (e.kind !== 'arc') continue
    const r = arcRadius(e)
    // the arc's farthest point along the bulge, if its sweep holds it
    const top: Vec2 = add(e.centre, mul(g.bulge, r))
    const a0 = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
    const at = Math.atan2(top[1] - e.centre[1], top[0] - e.centre[0])
    const sweep = arcSweep(e)
    let t = (at - a0) / sweep
    // the angle from the start, the arc's way round, as a fraction of the sweep
    const turn = (2 * Math.PI) / Math.abs(sweep)
    t = ((t % turn) + turn) % turn
    if (t > 1 + 1e-9) continue
    const d = dot(sub(top, g.chordMid), g.bulge)
    if (d > far) {
      far = d
      best = { at: top, centre: e.centre, radius: r }
    }
  }
  return best
}

/** `p` constrained to 15° steps around `origin` (Shift), keeping its distance. */
export function constrain15(origin: Vec2, p: Vec2): Vec2 {
  const d = sub(p, origin)
  const r = Math.hypot(d[0], d[1])
  if (r < 1e-12) return p
  const a = Math.round(Math.atan2(d[1], d[0]) / (15 * DEG)) * 15 * DEG
  return [origin[0] + r * Math.cos(a), origin[1] + r * Math.sin(a)]
}

/**
 * Where path `item`'s fillet at `vertex` (0: the start) is drawn: its arc's midpoint, the sharp
 * corner it rounds, the unit direction from the corner to the midpoint and that distance per mm of
 * radius (exact between two lines; near enough beside arcs). Undefined without a fillet there or
 * when the path does not resolve (DF484).
 */
export interface FilletGeometry {
  readonly mid: Vec2
  readonly corner: Vec2
  readonly dir: Vec2
  readonly perRadius: number
}

export function filletGeometry(item: PathItem, v: number): FilletGeometry | undefined {
  const f = item.fillets?.find((x) => x.vertex === v)
  const corner = v === 0 ? item.start : item.segments[v - 1]?.to
  if (f === undefined || !(f.radius > 0) || corner === undefined) return undefined
  const chain = itemChain(item, 0, [])
  if (chain === undefined) return undefined
  // the fillet arc: of its radius, the one whose midpoint is nearest the corner
  let mid: Vec2 | undefined
  let best = Infinity
  for (const e of chain.loop.elements) {
    if (e.kind !== 'arc' || Math.abs(arcRadius(e) - f.radius) > 1e-6 * Math.max(1, f.radius))
      continue
    const a = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0]) + arcSweep(e) / 2
    const r = arcRadius(e)
    const m: Vec2 = [e.centre[0] + r * Math.cos(a), e.centre[1] + r * Math.sin(a)]
    const d = dist(m, corner)
    if (d < best) {
      best = d
      mid = m
    }
  }
  if (mid === undefined || best < 1e-9) return undefined
  const off = sub(mid, corner)
  return { mid, corner, dir: mul(off, 1 / best), perRadius: best / f.radius }
}

/**
 * DF506: the sharp corner of path `item` at `vertex` (0: the start) as a fillet there would round
 * it: the corner, the unit bisector into the corner (where the fillet arc's midpoint goes) and
 * that midpoint's distance per mm of radius (`1/sin(θ/2) − 1`, exact between two lines; near
 * enough beside arcs). Undefined without a sharp corner there (an open path's end, a straight
 * join, a fillet already there, a path that does not resolve).
 */
export function cornerGeometry(item: PathItem, vertex: number): FilletGeometry | undefined {
  const corner = vertex === 0 ? item.start : item.segments[vertex - 1]?.to
  if (corner === undefined) return undefined
  const chain = itemChain(item, 0, [])
  if (chain === undefined) return undefined
  const els = chain.loop.elements
  const arriving = els.find((e) => dist(e.b, corner) < 1e-6)
  const leaving = els.find((e) => dist(e.a, corner) < 1e-6)
  if (arriving === undefined || leaving === undefined) return undefined
  // unit directions leaving the corner along each side
  const u1 = mul(tangentAt(arriving, arriving.b), -1)
  const u2 = tangentAt(leaving, leaving.a)
  const bis = add(u1, u2)
  const l = Math.hypot(bis[0], bis[1])
  const cos = Math.max(-1, Math.min(1, dot(u1, u2)))
  if (l < 1e-9 || cos < -1 + 1e-9) return undefined
  const half = Math.acos(cos) / 2
  const dir = mul(bis, 1 / l)
  return { mid: corner, corner, dir, perRadius: 1 / Math.sin(half) - 1 }
}

/** The unit tangent of element `e` at its point `p`, in its own direction. */
function tangentAt(e: Element, p: Vec2): Vec2 {
  if (e.kind === 'line') {
    const d = sub(e.b, e.a)
    return mul(d, 1 / Math.hypot(d[0], d[1]))
  }
  const r = sub(p, e.centre)
  const t: Vec2 = e.ccw ? [-r[1], r[0]] : [r[1], -r[0]]
  return mul(t, 1 / Math.hypot(t[0], t[1]))
}

/**
 * DF506: the "add fillet" handle at a sharp corner of path `item`: a fillet handle whose drag
 * starts at radius 0 (`at` is the corner; the mark is drawn inside the corner, `ShapeView`).
 */
export function addFilletHandle(item: Item, vertex: number): ShapeHandle | undefined {
  if (item.kind !== 'path' || item.fillets?.some((f) => f.vertex === vertex)) return undefined
  const g = cornerGeometry(item, vertex)
  if (g === undefined) return undefined
  return {
    id: `fillet.${vertex}`,
    kind: 'size',
    role: { kind: 'fillet', vertex },
    at: g.corner,
    paths: [['fillets', item.fillets?.length ?? 0, 'radius']],
  }
}

/**
 * The fillet handles of path `item` at `vertices` (the selected segment's, DF484): a size handle
 * on each fillet arc's midpoint, editing its radius.
 */
export function filletHandles(item: Item, vertices: readonly number[]): ShapeHandle[] {
  if (item.kind !== 'path') return []
  return vertices.flatMap((v) => {
    const g = filletGeometry(item, v)
    const i = item.fillets?.findIndex((f) => f.vertex === v) ?? -1
    if (g === undefined || i < 0) return []
    return [
      {
        id: `fillet.${v}`,
        kind: 'size' as const,
        role: { kind: 'fillet' as const, vertex: v },
        at: g.mid,
        paths: [['fillets', i, 'radius']],
      },
    ]
  })
}

export interface DragOptions {
  /** Shift: points move in 15° steps (from the previous vertex, or from where the drag began). */
  readonly shift?: boolean
  /** Where the handle was when the drag began (the origin of a constrained centre move). */
  readonly from?: Vec2
  /**
   * Ctrl/Cmd: a moved point keeps the radius of its arcs (clamped at the half circle, SCQ12); a
   * dragged control point breaks its smooth vertex (SCQ2, DF456).
   */
  readonly keepRadius?: boolean
  /** A fillet handle's largest radius (the corner's, below the written rounding; DF484). */
  readonly filletMax?: number
}

/**
 * Arc `seg`, once running from `a0` to `b0`, refitted to run from `a` to `b` (shape-curves.md § 3,
 * SCQ12): it keeps its sweep, so the radius scales with the chord and the arc keeps its shape and
 * never becomes invalid (at least the half circle); `keepRadius` (Ctrl/Cmd) keeps the radius
 * instead, clamped at the half circle. Other segments only take the new end.
 */
function refitSegment(
  seg: PathSegment,
  a0: Vec2,
  b0: Vec2,
  a: Vec2,
  b: Vec2,
  keepRadius: boolean,
): PathSegment {
  const to: [number, number] = [b[0], b[1]]
  if (seg.kind !== 'arc') return { ...seg, to }
  // Ctrl/Cmd: the radius stays, clamped at the half circle rather than invalid
  if (keepRadius) return { ...seg, to, radius: Math.max(seg.radius, dist(a, b) / 2) }
  const c0 = dist(a0, b0)
  const c = dist(a, b)
  if (c0 < 1e-9) return { ...seg, to }
  return { ...seg, to, radius: Math.max(seg.radius * (c / c0), c / 2) }
}

/** Path `item` with vertex `k` (−1: the start) at `p`; every arc touching it keeps its sweep. */
function moveVertex(item: PathItem, k: number, p: Vec2, keepRadius = false): PathItem {
  const old = vertex(item, k)
  const segments = [...item.segments]
  const ending = segments[k]
  if (ending !== undefined)
    segments[k] = refitSegment(ending, vertex(item, k - 1), old, vertex(item, k - 1), p, keepRadius)
  const starting = segments[k + 1]
  if (starting !== undefined)
    segments[k + 1] = refitSegment(starting, old, starting.to, p, starting.to, keepRadius)
  // DF456: the control points attached to the vertex move with it
  carryControls(segments, k, sub(p, old))
  // the closing segment (last end → start) is a line: it only follows
  return k < 0 ? { ...item, start: [p[0], p[1]], segments } : { ...item, segments }
}

/**
 * The item with handle `id` dragged to `p` (shape frame). Sizes follow the pointer's projection on
 * their axis (symmetric about the centre); an arc's radius follows its sagitta, flipping to the
 * large arc past a half circle and to the other direction past the chord (SCQ11); a moved point
 * keeps the sweep of every arc touching it (SCQ12). Unknown ids
 * leave the item unchanged. Doc: docs/modes/shape-curves.md#3-flexible-arc-editing
 */
export function dragHandle(item: Item, id: string, p: Vec2, opts: DragOptions = {}): Item {
  const shift = opts.shift ?? false
  const keepRadius = opts.keepRadius ?? false
  if (id === 'repeat') return dragRepeat(item, p, shift)
  if (item.kind === 'offset') return item
  if (id === 'center' && item.kind !== 'path') {
    const to = shift && opts.from ? constrain15(opts.from, p) : p
    return { ...item, center: [to[0], to[1]] }
  }
  switch (item.kind) {
    case 'rectangle':
    case 'obround': {
      const { ux, uy } = axes(item.rotation ?? 0)
      const d = sub(p, item.center)
      if (id === 'length') return { ...item, length: Math.max(MIN_SIZE, 2 * dot(d, ux)) }
      if (id === 'width') return { ...item, width: Math.max(MIN_SIZE, 2 * dot(d, uy)) }
      if (id === 'cornerRadius' && item.kind === 'rectangle') {
        const k = add(add(item.center, mul(ux, item.length / 2)), mul(uy, item.width / 2))
        const diag = mul(add(ux, uy), Math.SQRT1_2)
        const along = dot(sub(k, p), diag) // distance of the arc's midpoint from the sharp corner
        const max = Math.min(item.length, item.width) / 2
        return { ...item, cornerRadius: Math.min(max, Math.max(0, along / (Math.SQRT2 - 1))) }
      }
      return item
    }
    case 'circle':
    case 'polygon':
      return id === 'diameter'
        ? { ...item, diameter: Math.max(MIN_SIZE, 2 * dist(p, item.center)) }
        : item
    case 'path': {
      // DF456: a Curve's control point (smooth joins, bezier-handles.ts)
      const control = dragControlHandle(item, id, p, { shift, corner: keepRadius })
      if (control !== undefined) return control
      if (id === 'start') {
        const to = shift && item.segments[0] ? constrain15(item.segments[0].to, p) : p
        return moveVertex(item, -1, [to[0], to[1]], keepRadius)
      }
      // DF484: a fillet's radius follows the pointer's distance from the corner along the
      // corner–midpoint line, between a hair and the largest the corner takes
      const fm = /^fillet\.(\d+)$/.exec(id)
      if (fm) {
        const v = Number(fm[1])
        const g = filletGeometry(item, v)
        const max = opts.filletMax ?? Infinity
        if (g === undefined) {
          // DF506: a sharp corner's "add fillet" handle: the fillet starts at 0 and is appended
          const c = cornerGeometry(item, v)
          if (c === undefined) return item
          const r = Math.min(max, Math.max(MIN_SIZE, dot(sub(p, c.corner), c.dir) / c.perRadius))
          return { ...item, fillets: [...(item.fillets ?? []), { vertex: v, radius: r }] }
        }
        const r = Math.min(max, Math.max(MIN_SIZE, dot(sub(p, g.corner), g.dir) / g.perRadius))
        const fillets = (item.fillets ?? []).map((f) => (f.vertex === v ? { ...f, radius: r } : f))
        return { ...item, fillets }
      }
      const m = /^seg\.(\d+)\.(to|radius)$/.exec(id)
      const k = m ? Number(m[1]) : -1
      const seg = item.segments[k]
      if (!m || seg === undefined) return item
      const segments = [...item.segments]
      if (m[2] === 'to') {
        const to = shift ? constrain15(vertex(item, k - 1), p) : p
        return moveVertex(item, k, [to[0], to[1]], keepRadius)
      }
      if (seg.kind !== 'arc') return item
      const g = arcGeometry(vertex(item, k - 1), seg.to, seg.radius, seg.cw, Boolean(seg.large))
      if (g === undefined) return item
      // SCQ11: the signed sagitta against the bulge side at drag start; past the chord (and its
      // dead band) the arc turns the other way and bulges to the pointer's side, never a line
      const band = g.chord * ARC_DEAD_BAND
      const t = dot(sub(p, g.chordMid), g.bulge)
      const flip = t < -band
      const s = flip ? -t : Math.max(band, t)
      const half = g.chord / 2
      const radius = (s * s + half * half) / (2 * s)
      segments[k] = { ...seg, radius, cw: flip ? !seg.cw : seg.cw, large: s > half }
      return { ...item, segments }
    }
  }
}

/**
 * FR8: the item with its repeat's handle dragged to `p`: a linear step from the item's reference
 * point (Shift: 15° steps), a polar angle between copies (Shift: whole 15°), a mirror line's point.
 */
function dragRepeat(item: Item, p: Vec2, shift: boolean): Item {
  const r = item.repeat
  const ref = repeatRef(item)
  if (r === undefined || ref === undefined) return item
  switch (r.kind) {
    case 'linear': {
      const to = shift ? constrain15(ref, p) : p
      return { ...item, repeat: { ...r, step: [to[0] - ref[0], to[1] - ref[1]] } }
    }
    case 'polar': {
      const c = r.center
      const a0 = Math.atan2(ref[1] - c[1], ref[0] - c[0])
      const a1 = Math.atan2(p[1] - c[1], p[0] - c[0])
      let deg = ((((a1 - a0) / DEG) % 360) + 360) % 360
      if (shift) deg = Math.round(deg / 15) * 15
      // never 0: every copy would lie on the first
      if (deg < 0.1) deg = 360 / r.count
      return { ...item, repeat: { ...r, angle: deg } }
    }
    case 'mirror':
      return { ...item, repeat: { ...r, center: [p[0], p[1]] } }
  }
}

/** What the value chip and the handle's name read: a point's coordinates or one size in mm. */
export type HandleReadout =
  | {
      readonly kind: 'point'
      readonly x: number
      readonly y: number
      /** A path point's arc (the one ending there, else starting there): its radius (SCQ12). */
      readonly arcRadius?: number
    }
  | {
      readonly kind: 'length'
      readonly field: 'length' | 'width' | 'diameter' | 'cornerRadius' | 'radius'
      readonly mm: number
    }
  /** FR8: a polar repeat's angle between copies. */
  | { readonly kind: 'angle'; readonly deg: number }

export function handleReadout(item: Item, handle: ShapeHandle): HandleReadout {
  const role = handle.role
  // FR8: a linear repeat reads its step, a polar one its angle, a mirror its line's point
  if (role.kind === 'repeat') {
    const r = item.repeat
    if (r?.kind === 'linear') return { kind: 'point', x: r.step[0], y: r.step[1] }
    if (r?.kind === 'polar') return { kind: 'angle', deg: r.angle ?? 360 / r.count }
    if (r?.kind === 'mirror') return { kind: 'point', x: r.center[0], y: r.center[1] }
  }
  if (role.kind === 'size') {
    const v = (item as unknown as Record<string, unknown>)[role.field]
    return { kind: 'length', field: role.field, mm: typeof v === 'number' ? v : 0 }
  }
  if (role.kind === 'fillet') {
    const f = item.kind === 'path' ? item.fillets?.find((x) => x.vertex === role.vertex) : undefined
    return { kind: 'length', field: 'radius', mm: f?.radius ?? 0 }
  }
  if (role.kind === 'radius' && item.kind === 'path') {
    const s = item.segments[role.segment]
    return { kind: 'length', field: 'radius', mm: s?.kind === 'arc' ? s.radius : 0 }
  }
  // DF321: the point where `item` has it now (the dragged position, valid or not), not where the
  // handle was when the drag started
  const at = itemHandles(item).find((h) => h.id === handle.id)?.at ?? handle.at
  if (item.kind === 'path' && (role.kind === 'start' || role.kind === 'end')) {
    const k = role.kind === 'start' ? -1 : role.segment
    const arc = [item.segments[k], item.segments[k + 1]].find((s) => s?.kind === 'arc')
    if (arc?.kind === 'arc') return { kind: 'point', x: at[0], y: at[1], arcRadius: arc.radius }
  }
  return { kind: 'point', x: at[0], y: at[1] }
}

/**
 * Where an issue of item `n` marks the outline: one segment of a path (its `segments.<k>` or its
 * fillet's vertex), the closing line (`closed`), or the whole item.
 */
export type BadMark =
  | { readonly kind: 'segment'; readonly segment: number }
  | { readonly kind: 'closing' }
  | { readonly kind: 'item' }

export function badMark(path: ParamPath, item: Item | undefined): BadMark {
  if (item?.kind === 'path') {
    if (path[0] === 'segments' && typeof path[1] === 'number')
      return { kind: 'segment', segment: path[1] }
    if (path[0] === 'closed') return { kind: 'closing' }
    if (path[0] === 'fillets' && typeof path[1] === 'number') {
      const v = item.fillets?.[path[1]]?.vertex
      if (v !== undefined && v > 0 && v <= item.segments.length)
        return { kind: 'segment', segment: v - 1 }
    }
  }
  return { kind: 'item' }
}

/** The two ends of a path segment (a closing line: last end → start). */
export function segmentEnds(item: PathItem, mark: BadMark): readonly [Vec2, Vec2] | undefined {
  if (mark.kind === 'closing')
    return item.segments.length > 0 ? [item.segments.at(-1)!.to, item.start] : undefined
  if (mark.kind !== 'segment' || item.segments[mark.segment] === undefined) return undefined
  return [vertex(item, mark.segment - 1), item.segments[mark.segment]!.to]
}

/**
 * The implied closing line of a closed path (DF493): last end → start, when the last segment does
 * not end at the start and the path has an outline (not one line closed back on itself).
 */
export function closingLine(
  item: ShapeItem<number> | undefined,
): readonly [Vec2, Vec2] | undefined {
  if (item?.kind !== 'path' || !item.closed || item.segments.length === 0) return undefined
  if (isIncompletePath(item)) return undefined
  const last = item.segments.at(-1)!.to
  const gap = Math.hypot(last[0] - item.start[0], last[1] - item.start[1])
  return gap > 1e-9 ? [last, item.start] : undefined
}

/**
 * The drawn segments of a closed path without its closing line, as an open chain (DF493): the
 * fillets at its ends (vertex 0 and the last end) belong to the closing corners and are left out.
 * Undefined when the path has no closing line or the open chain does not resolve.
 */
export function openChain(item: ShapeItem<number> | undefined, n: number): Element[] | undefined {
  if (item?.kind !== 'path' || closingLine(item) === undefined) return undefined
  const last = item.segments.length
  const fillets = (item.fillets ?? []).filter((f) => f.vertex > 0 && f.vertex < last)
  const chain = itemChain({ ...item, closed: false, fillets }, n, [])
  return chain === undefined ? undefined : [...chain.loop.elements]
}

/** A key that changes a handle drag, or acts on the handle's segment (DF494's hover hints). */
export type HandleKey = 'angle' | 'free' | 'keepRadius' | 'breakJoin' | 'remove'

/**
 * The keys that do something on handle `h` of `item` (DF494, UX report B19: they worked unseen):
 * Shift steps a point or control 15°, Alt places it without snapping (`snap`: snapping is on and
 * the handle takes snaps), Ctrl/Cmd keeps the radius of a point's arcs (SCQ12) or breaks a smooth
 * join at a control (SCQ2), Delete removes the selected segment its end point belongs to. A
 * radius, fillet or size handle takes none of the angle keys (no point snaps on the radii).
 */
export function handleKeys(
  item: ShapeItem<number>,
  h: ShapeHandle,
  o: { readonly snap: boolean; readonly segment: number | null },
): HandleKey[] {
  const r = h.role
  const free: HandleKey[] = o.snap ? ['free'] : []
  switch (r.kind) {
    case 'centre':
      return ['angle', ...free]
    case 'start':
    case 'end': {
      if (item.kind !== 'path') return ['angle', ...free]
      const v = r.kind === 'start' ? 0 : r.segment + 1
      const n = item.segments.length
      const touching = [item.segments[v - 1], item.segments[v]]
      if (v === 0 && item.closed) touching.push(item.segments[n - 1])
      if (v === n && item.closed) touching.push(item.segments[0])
      const arc = touching.some((s) => s?.kind === 'arc')
      const remove = r.kind === 'end' && o.segment === r.segment
      return [
        'angle',
        ...free,
        ...(arc ? (['keepRadius'] as const) : []),
        ...(remove ? (['remove'] as const) : []),
      ]
    }
    case 'control':
      return ['angle', ...free, 'breakJoin']
    case 'size':
      return free
    case 'repeat':
      return r.repeat === 'polar' ? ['angle'] : ['angle', ...free]
    case 'radius':
    case 'fillet':
      return []
  }
}

/** A keyboard nudge (arrows): 1 mm, 0.1 mm with Alt, 10 mm with Shift (ui.md § Accessibility). */
export function nudgeStep(e: { altKey: boolean; shiftKey: boolean }): number {
  return e.altKey ? 0.1 : e.shiftKey ? 10 : 1
}
