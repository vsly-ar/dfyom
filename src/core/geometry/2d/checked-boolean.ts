/**
 * A loop boolean that does not trust the library where it is known to be wrong (hardening DF1461).
 * CavalierContours (0.9.0) merges points within its position epsilon (1e-5 mm). Where the
 * boundaries of two loops run about that near each other without being the same, some of their
 * intersections merge and others do not, and the slices are stitched into wrong loops: whole pieces
 * missing or extra, without an error.
 *
 * Loops that come that near (`nearlyTouch`) are checked by area against `overlapArea`, which is
 * measured without the library. A result that differs is taken again with the near points put onto
 * each other (`snapTo`), then with `b` moved by a few epsilons (`MOVES`): both far below the chord
 * tolerance. When no try is right the boolean fails with `resultInvalid`: a refusal, never a wrong
 * region. A result that is right is returned as it is.
 * Doc: docs/architecture/shapes.md#booleans-of-loops-that-nearly-touch-df1461
 */
import { Err, type AppResult } from '../../../shared/result'
import type { Vec2 } from '../model'
import { growBox } from './box-grid'
import { elementClosest } from './measure'
import {
  arcRadius,
  chainBounds,
  elementLength,
  POSITION_EPSILON,
  signedArea,
  type Bounds2,
  type Element,
  type Loop,
} from './model'
import { firstAbove, overlapArea, reaches } from './overlap-area'
import type { LoopBooleanOp, LoopBooleanResult } from './regions'
import { isRegion2dTrap } from './traps'
import { region2dError, type WireLoop } from './wire'

/** Boundaries nearer than this (mm), but not the same, are where the library goes wrong. */
export const NEAR_TOUCH = 3 * POSITION_EPSILON
/** Moves of `b` (mm) when putting the near points together did not help. */
const MOVES: readonly Vec2[] = [4, 9].flatMap((k): Vec2[] => {
  const [s, l] = [0.37 * k * POSITION_EPSILON, k * POSITION_EPSILON]
  return [
    [l, s],
    [-l, -s],
    [s, -l],
    [-s, l],
  ]
})

/** A boolean of the library on the wire format. */
export type WireBoolean = (
  a: WireLoop,
  b: WireLoop,
  op: LoopBooleanOp,
) => AppResult<LoopBooleanResult>

const near = (d: number): boolean => d > 0 && d < NEAR_TOUCH
const gap = (e: Element, p: Vec2): number => {
  const c = elementClosest(e, p)
  return Math.hypot(c[0] - p[0], c[1] - p[1])
}

/** A loop's elements with their boxes (grown by `NEAR_TOUCH`), by their low x. */
interface Boxed {
  readonly all: readonly { readonly e: Element; readonly box: Bounds2 }[]
  readonly reach: readonly number[]
}
/** Kept per loop: a region's loops take part in many booleans. */
const boxes = new WeakMap<Loop, Boxed>()
function boxed(l: Loop): Boxed {
  let b = boxes.get(l)
  if (b === undefined) {
    const all = l.elements
      .map((e) => ({ e, box: growBox(chainBounds([e])!, NEAR_TOUCH) }))
      .sort((p, q) => p.box.min[0] - q.box.min[0])
    boxes.set(l, (b = { all, reach: reaches(all.map((o) => o.box.max[0])) }))
  }
  return b
}

/**
 * Whether the boundaries of `a` and `b` come within `NEAR_TOUCH` of each other somewhere without
 * touching exactly: at a corner of one of them, or where an arc is nearly tangent.
 */
export function nearlyTouch(a: Loop, b: Loop): boolean {
  const [many, few] = a.elements.length > b.elements.length ? [a, b] : [b, a]
  const { all, reach } = boxed(many)
  for (const { e, box: at } of boxed(few).all) {
    for (let j = firstAbove(reach, at.min[0]); j < all.length; j++) {
      const { e: o, box } = all[j]!
      if (box.min[0] > at.max[0]) break
      if (box.max[0] < at.min[0] || box.min[1] > at.max[1] || box.max[1] < at.min[1]) continue
      if (near(gap(o, e.a)) || near(gap(e, o.a))) return true
      if (e.kind === 'arc' && near(Math.abs(gap(o, e.centre) - arcRadius(e)))) return true
      if (o.kind === 'arc' && near(Math.abs(gap(e, o.centre) - arcRadius(o)))) return true
    }
  }
  return false
}

type Wire = { closed: boolean; v: number[] }
const copy = (w: WireLoop): Wire => ({ closed: w.closed, v: Array.from(w.v) })
const moved = (w: WireLoop, by: Vec2): WireLoop => ({
  closed: w.closed,
  v: Array.from(w.v, (x, i) => (i % 3 === 2 ? x : x + by[i % 3]!)),
})

/** Puts each vertex of `w` within `NEAR_TOUCH` of `at`'s nearest corner or element onto it. */
function snapTo(w: Wire, at: Loop): void {
  for (let i = 0; i < w.v.length; i += 3) {
    const p: Vec2 = [w.v[i]!, w.v[i + 1]!]
    let to: Vec2 | undefined
    let best = NEAR_TOUCH
    for (const e of at.elements) {
      const d = Math.hypot(e.a[0] - p[0], e.a[1] - p[1])
      if (d < best) [to, best] = [e.a, d]
    }
    if (to === undefined)
      for (const e of at.elements) {
        const c = elementClosest(e, p)
        const d = Math.hypot(c[0] - p[0], c[1] - p[1])
        if (d < best) [to, best] = [c, d]
      }
    if (to !== undefined) [w.v[i], w.v[i + 1]] = to
  }
}

const net = (r: LoopBooleanResult): number =>
  [...r.pos, ...r.neg].reduce((s, l) => s + signedArea(l), 0)

/**
 * `run` on `a` and `b` (as wires, with their loops), checked where they nearly touch. `toLoop`
 * reads a wire back.
 */
export function checkedBoolean(
  run: WireBoolean,
  a: { readonly loop: Loop; readonly wire: WireLoop },
  b: { readonly loop: Loop; readonly wire: WireLoop },
  op: LoopBooleanOp,
  toLoop: (w: WireLoop) => AppResult<Loop>,
  where: string,
): AppResult<LoopBooleanResult> {
  const first = run(a.wire, b.wire, op)
  if ((first.isErr() && isRegion2dTrap(first.unwrapErr())) || !nearlyTouch(a.loop, b.loop))
    return first
  if (isRight(first, a.loop, b.loop, op)) return first
  const [wa, wb] = [copy(a.wire), copy(b.wire)]
  snapTo(wb, a.loop)
  const onto = toLoop(wb)
  if (onto.isOk()) snapTo(wa, onto.unwrap())
  const tries: readonly (readonly [WireLoop, WireLoop])[] = [
    [wa, wb],
    ...MOVES.map((by) => [a.wire, moved(b.wire, by)] as const),
  ]
  for (const [ta, tb] of tries) {
    const [la, lb] = [toLoop(ta), toLoop(tb)]
    if (la.isErr() || lb.isErr()) continue
    const got = run(ta, tb, op)
    if (got.isErr() && isRegion2dTrap(got.unwrapErr())) return got
    if (isRight(got, la.unwrap(), lb.unwrap(), op)) return got
  }
  return Err(
    region2dError(
      'resultInvalid',
      'two outlines run almost on each other and the 2D library combined them wrongly',
      where,
    ),
  )
}

/** Whether a boolean of `a` and `b` has the area it must have. */
function isRight(got: AppResult<LoopBooleanResult>, a: Loop, b: Loop, op: LoopBooleanOp): boolean {
  if (got.isErr()) return false
  const [areaA, areaB] = [Math.abs(signedArea(a)), Math.abs(signedArea(b))]
  const both = overlapArea(a, b)
  const want = op === 'and' ? both : op === 'not' ? areaA - both : areaA + areaB - both
  // the library may be off by its epsilon along the boundaries that meet
  const slack =
    3 * POSITION_EPSILON * Math.min(perimeter(a), perimeter(b)) + 1e-9 * (areaA + areaB) + 1e-6
  return Math.abs(net(got.unwrap()) - want) <= slack
}

const perimeter = (l: Loop): number => l.elements.reduce((s, e) => s + elementLength(e), 0)
