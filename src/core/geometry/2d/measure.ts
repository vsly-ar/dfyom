/**
 * Measures on the analytic elements, exact for lines and arcs (no library involved): lengths,
 * points at a distance along a chain, closest points and point containment.
 * Doc: docs/architecture/shapes.md#2d-port
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import type { Vec2 } from '../model'
import { nearIn } from './box-grid'
import {
  arcRadius,
  arcSweep,
  elementLength,
  onSweep,
  chainBounds,
  POSITION_EPSILON,
  type Bounds2,
  type Element,
  type Loop,
  type Region,
  type RegionPiece,
} from './model'
import { region2dError } from './wire'

/** Total length of a chain (loop or path). */
export function chainLength(c: Loop): number {
  let s = 0
  for (const e of c.elements) s += elementLength(e)
  return s
}

/** A point on a chain with its unit tangent (direction of travel) and element index. */
export interface ChainPoint {
  readonly point: Vec2
  readonly tangent: Vec2
  readonly element: number
}

/** The point at parameter `t` ∈ [0, 1] of an element, with its unit tangent. */
export function elementPointAt(e: Element, t: number): { point: Vec2; tangent: Vec2 } {
  if (e.kind === 'line') {
    const dx = e.b[0] - e.a[0]
    const dy = e.b[1] - e.a[1]
    const len = Math.hypot(dx, dy)
    return {
      point: [e.a[0] + dx * t, e.a[1] + dy * t],
      tangent: len > 0 ? [dx / len, dy / len] : [1, 0],
    }
  }
  const r = arcRadius(e)
  const sweep = arcSweep(e)
  const ang = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0]) + sweep * t
  const s = sweep >= 0 ? 1 : -1
  return {
    point: [e.centre[0] + r * Math.cos(ang), e.centre[1] + r * Math.sin(ang)],
    tangent: [-Math.sin(ang) * s, Math.cos(ang) * s],
  }
}

/**
 * The point at distance `s` along a chain from its start. A loop wraps (`s` modulo its length);
 * a path refuses `s` outside [0, length] (rule `outOfRange`).
 */
export function chainPointAt(c: Loop, s: number, closed: boolean): AppResult<ChainPoint> {
  const where = 'region2d.pointAt'
  if (c.elements.length === 0)
    return Err(region2dError('empty', 'the chain has no elements', where))
  if (!Number.isFinite(s))
    return Err(region2dError('notFinite', 'the distance is not finite', where))
  const total = chainLength(c)
  let rest = s
  if (closed) rest = total > 0 ? ((s % total) + total) % total : 0
  else if (s < -POSITION_EPSILON || s > total + POSITION_EPSILON)
    return Err(
      region2dError('outOfRange', 'the distance lies outside the path', where, {
        s,
        length: total,
      }),
    )
  rest = Math.min(Math.max(rest, 0), total)
  for (let i = 0; i < c.elements.length; i++) {
    const e = c.elements[i]!
    const len = elementLength(e)
    if (rest <= len || i === c.elements.length - 1) {
      const p = elementPointAt(e, len > 0 ? Math.min(rest / len, 1) : 0)
      return Ok({ ...p, element: i })
    }
    rest -= len
  }
  return Err(region2dError('empty', 'the chain has no elements', where))
}

/**
 * `chainPointAt` for many distances along one chain (the tab hold test samples a loop every
 * 0.25 mm): the element lengths and their running sums are taken once and each point is found by
 * a binary search, O(log n) instead of O(n) per point (hardening P5). Same rules and errors; a
 * point may differ from `chainPointAt`'s in the last bits (sums instead of a running difference).
 */
export function chainSampler(c: Loop, closed: boolean): (s: number) => AppResult<ChainPoint> {
  const where = 'region2d.pointAt'
  const n = c.elements.length
  const lengths = c.elements.map(elementLength)
  // starts[i]: the distance at which element i starts, summed in order as chainLength sums
  const starts = new Float64Array(n)
  let total = 0
  for (let i = 0; i < n; i++) {
    starts[i] = total
    total += lengths[i]!
  }
  return (s) => {
    if (n === 0) return Err(region2dError('empty', 'the chain has no elements', where))
    if (!Number.isFinite(s))
      return Err(region2dError('notFinite', 'the distance is not finite', where))
    let rest = s
    if (closed) rest = total > 0 ? ((s % total) + total) % total : 0
    else if (s < -POSITION_EPSILON || s > total + POSITION_EPSILON)
      return Err(
        region2dError('outOfRange', 'the distance lies outside the path', where, {
          s,
          length: total,
        }),
      )
    rest = Math.min(Math.max(rest, 0), total)
    // the first element that ends at or beyond `rest` (else the last one), as chainPointAt walks
    let lo = 0
    let hi = n - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (rest - starts[mid]! <= lengths[mid]!) hi = mid
      else lo = mid + 1
    }
    const len = lengths[lo]!
    const t = len > 0 ? Math.min(Math.max((rest - starts[lo]!) / len, 0), 1) : 0
    return Ok({ ...elementPointAt(c.elements[lo]!, t), element: lo })
  }
}

/** Closest point of an element to `p`. */
export function elementClosest(e: Element, p: Vec2): Vec2 {
  if (e.kind === 'line') {
    const dx = e.b[0] - e.a[0]
    const dy = e.b[1] - e.a[1]
    const len2 = dx * dx + dy * dy
    const t =
      len2 === 0
        ? 0
        : Math.max(0, Math.min(1, ((p[0] - e.a[0]) * dx + (p[1] - e.a[1]) * dy) / len2))
    return [e.a[0] + dx * t, e.a[1] + dy * t]
  }
  const r = arcRadius(e)
  const ang = Math.atan2(p[1] - e.centre[1], p[0] - e.centre[0])
  const start = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
  if (onSweep(start, arcSweep(e), ang))
    return [e.centre[0] + r * Math.cos(ang), e.centre[1] + r * Math.sin(ang)]
  const da = Math.hypot(p[0] - e.a[0], p[1] - e.a[1])
  const db = Math.hypot(p[0] - e.b[0], p[1] - e.b[1])
  return da <= db ? e.a : e.b
}

/** The closest boundary point of some chains to `p`. */
export interface Closest {
  readonly distance: number
  readonly point: Vec2
  /** Index of the chain in the list given, and of the element in it. */
  readonly chain: number
  readonly element: number
}

// ── bounding-box prefilters (patterns P1, S8 finding 3) ─────────────────────────────────────

/**
 * Exact bounds of each loop, cached per loop object (loops are immutable values): the
 * containment and closest-point queries skip a loop whose box is out of reach, which keeps them
 * linear in the loops near the point on regions of many pieces (a pattern's cells). Skipping
 * changes no result: a point outside a loop's box (by more than `BOX_MARGIN`) is neither on
 * nor in it, and a loop whose box is farther than the best distance found cannot be closer.
 */
const loopBoxes = new WeakMap<Loop, Bounds2 | null>()

function loopBox(l: Loop): Bounds2 | undefined {
  let b = loopBoxes.get(l)
  if (b === undefined) {
    b = chainBounds(l.elements) ?? null
    loopBoxes.set(l, b)
  }
  return b ?? undefined
}

/**
 * The same per element, as `[x0, y0, x1, y1]` one after the other: on an outline of hundreds of
 * arcs nearly every element is out of reach, and an arc's exact answer takes several arctangents.
 */
const elementBoxes = new WeakMap<Loop, Float64Array>()

function boxesOf(l: Loop): Float64Array {
  let out = elementBoxes.get(l)
  if (out === undefined) {
    out = new Float64Array(4 * l.elements.length)
    for (const [i, e] of l.elements.entries()) {
      const b = chainBounds([e])!
      out.set([b.min[0], b.min[1], b.max[0], b.max[1]], 4 * i)
    }
    elementBoxes.set(l, out)
  }
  return out
}

/** Slack of the box tests (mm): `POSITION_EPSILON` (on-loop tolerance) plus float noise. */
const BOX_MARGIN = POSITION_EPSILON + 1e-6

/** Distance from `p` to the box (0 inside). */
function boxDistance(b: Bounds2, p: Vec2): number {
  const dx = Math.max(b.min[0] - p[0], 0, p[0] - b.max[0])
  const dy = Math.max(b.min[1] - p[1], 0, p[1] - b.max[1])
  return Math.hypot(dx, dy)
}

/** Whether `p` lies farther than `BOX_MARGIN` outside the loop's box (then not on or in it). */
function outsideLoopBox(l: Loop, p: Vec2): boolean {
  const b = loopBox(l)
  return (
    b !== undefined &&
    (p[0] < b.min[0] - BOX_MARGIN ||
      p[0] > b.max[0] + BOX_MARGIN ||
      p[1] < b.min[1] - BOX_MARGIN ||
      p[1] > b.max[1] + BOX_MARGIN)
  )
}

/**
 * Closest point on any of `chains`; undefined when they have no elements. Chains whose box lies
 * farther than the best distance so far are skipped (same result, ties included).
 */
export function closestOnChains(chains: readonly Loop[], p: Vec2): Closest | undefined {
  let best: Closest | undefined
  chains.forEach((c, ci) => {
    if (best !== undefined) {
      const b = loopBox(c)
      if (b !== undefined && boxDistance(b, p) > best.distance + BOX_MARGIN) return
    }
    const boxes = boxesOf(c)
    c.elements.forEach((e, ei) => {
      if (best !== undefined) {
        const k = 4 * ei
        const dx = Math.max(boxes[k]! - p[0], 0, p[0] - boxes[k + 2]!)
        const dy = Math.max(boxes[k + 1]! - p[1], 0, p[1] - boxes[k + 3]!)
        const far = best.distance + BOX_MARGIN
        if (dx * dx + dy * dy > far * far) return
        // no point of an arc is closer than its circle: most arcs need no arctangents
        if (e.kind === 'arc') {
          const toCentre = Math.hypot(p[0] - e.centre[0], p[1] - e.centre[1])
          if (Math.abs(toCentre - arcRadius(e)) > far) return
        }
      }
      const q = elementClosest(e, p)
      const d = Math.hypot(p[0] - q[0], p[1] - q[1])
      if (best === undefined || d < best.distance)
        best = { distance: d, point: q, chain: ci, element: ei }
    })
  })
  return best
}

/**
 * The distance from `p` to `chain` when it is below `within`, else `within`: `closestOnChains`
 * for a search that already knows how far it need look (DF1463).
 */
export function distanceWithin(chain: Loop, p: Vec2, within: number): number {
  const b = loopBox(chain)
  if (b !== undefined && boxDistance(b, p) > within + BOX_MARGIN) return within
  const boxes = boxesOf(chain)
  let best = within
  for (let i = 0; i < chain.elements.length; i++) {
    const k = 4 * i
    const dx = Math.max(boxes[k]! - p[0], 0, p[0] - boxes[k + 2]!)
    const dy = Math.max(boxes[k + 1]! - p[1], 0, p[1] - boxes[k + 3]!)
    const far = best + BOX_MARGIN
    if (dx * dx + dy * dy > far * far) continue
    const e = chain.elements[i]!
    if (e.kind === 'arc') {
      const toCentre = Math.hypot(p[0] - e.centre[0], p[1] - e.centre[1])
      if (Math.abs(toCentre - arcRadius(e)) > far) continue
    }
    const q = elementClosest(e, p)
    best = Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1]))
  }
  return best
}

/**
 * Winding number of a closed loop around `p` (counter-clockwise positive), exact for arcs: the
 * signed angle each element sweeps as seen from `p`. Undefined for points on the loop.
 */
export function windingNumber(l: Loop, p: Vec2): number {
  let total = 0
  const boxes = boxesOf(l)
  for (const [i, e] of l.elements.entries()) {
    // off an arc's box `p` is not between it and its chord: it sweeps what the chord does
    const k = 4 * i
    const off =
      e.kind === 'arc' &&
      (p[0] < boxes[k]! - BOX_MARGIN ||
        p[0] > boxes[k + 2]! + BOX_MARGIN ||
        p[1] < boxes[k + 1]! - BOX_MARGIN ||
        p[1] > boxes[k + 3]! + BOX_MARGIN)
    total += off ? angleBetween(p, e.a, e.b) : sweptAngle(e, p)
  }
  return Math.round(total / (2 * Math.PI))
}

function angleBetween(p: Vec2, a: Vec2, b: Vec2): number {
  const ax = a[0] - p[0]
  const ay = a[1] - p[1]
  const bx = b[0] - p[0]
  const by = b[1] - p[1]
  return Math.atan2(ax * by - ay * bx, ax * bx + ay * by)
}

/** The angle the element sweeps as seen from `p`. */
function sweptAngle(e: Element, p: Vec2): number {
  if (e.kind === 'line') return angleBetween(p, e.a, e.b)
  // pieces of at most a quarter turn. Outside the circle each sweeps its chord's angle; inside,
  // the direction to a point running along the circle turns one way only, so each sweeps its
  // chord's angle taken the arc's way round, in (0, 2π) or (−2π, 0): a point on a chord (the
  // chord's angle ±π by the sign of a zero) sees half a turn the arc's way
  const sweep = arcSweep(e)
  const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)))
  const r = arcRadius(e)
  const inCircle = Math.hypot(p[0] - e.centre[0], p[1] - e.centre[1]) < r
  let s = 0
  let prev = e.a
  for (let k = 1; k <= pieces; k++) {
    const q = k === pieces ? e.b : elementPointAt(e, k / pieces).point
    const c = angleBetween(p, prev, q)
    s += !inCircle ? c : sweep > 0 ? (c > 0 ? c : c + 2 * Math.PI) : c < 0 ? c : c - 2 * Math.PI
    prev = q
  }
  return s
}

/** Whether `p` lies within `eps` of the loop. */
export function onLoop(l: Loop, p: Vec2, eps = POSITION_EPSILON): boolean {
  const boxes = boxesOf(l)
  const reach = eps + BOX_MARGIN
  return l.elements.some((e, i) => {
    const k = 4 * i
    if (
      p[0] < boxes[k]! - reach ||
      p[0] > boxes[k + 2]! + reach ||
      p[1] < boxes[k + 1]! - reach ||
      p[1] > boxes[k + 3]! + reach
    )
      return false
    const q = elementClosest(e, p)
    return Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps
  })
}

const outerBox = (piece: RegionPiece): Bounds2 | undefined => loopBox(piece.outer)

/** Whether `p` lies in the region; points on its boundary (within `POSITION_EPSILON`) count. */
export function regionContains(r: Region, p: Vec2): boolean {
  const at: Bounds2 = {
    min: [p[0] - 2 * BOX_MARGIN, p[1] - 2 * BOX_MARGIN],
    max: [p[0] + 2 * BOX_MARGIN, p[1] + 2 * BOX_MARGIN],
  }
  for (const piece of nearIn(r.pieces, outerBox, at)) {
    // pieces and holes whose box is out of reach: neither on nor around `p` (patterns P1)
    if (outsideLoopBox(piece.outer, p)) continue
    if (onLoop(piece.outer, p)) return true
    if (windingNumber(piece.outer, p) === 0) continue
    let inHole = false
    for (const h of nearIn(piece.holes, loopBox, at)) {
      if (outsideLoopBox(h, p)) continue
      if (onLoop(h, p)) return true
      if (windingNumber(h, p) !== 0) inHole = true
    }
    if (!inHole) return true
  }
  return false
}
