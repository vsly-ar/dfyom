/**
 * Keep curves (shape curves DF457, SCQ4): a subpath's source segments as the steps of a shape
 * path, so the imported shape stores each cubic Bézier exactly (a `bezier` segment) instead of
 * its fitted arcs. Lines stay lines; elliptical arcs stay their fitted arcs (an ellipse is not a
 * segment kind). Kept only when the chain was built without repairs, so the steps resolve to the
 * same outline within the chord tolerance.
 * Doc: docs/modes/shape-curves.md#imports
 */
import {
  bezierDegenerate,
  controlPolygonLength,
  fittedElements,
  type Cubic,
} from '../../geometry/2d/bezier'
import { fitCurve } from '../../geometry/2d/fit'
import { arc, line, MIN_ELEMENT_LENGTH, type Element } from '../../geometry/2d/model'
import type { Vec2 } from '../../geometry/model'
import type { Pt } from '../common/affine'
import type { Chain } from '../common/chain'
import { curveOf, segEnd, type Seg } from '../common/seg'

/** One step of a kept path: a fitted element (line, arc) or a cubic Bézier from the previous point. */
export type CurveStep =
  | { readonly kind: 'element'; readonly element: Element }
  | { readonly kind: 'bezier'; readonly c1: Vec2; readonly c2: Vec2; readonly to: Vec2 }

/** A subpath kept with its curves: from `start` through `steps`; a loop's last step ends at `start`. */
export interface KeptCurves {
  readonly start: Vec2
  readonly steps: readonly CurveStep[]
  /** Cubic Béziers among the steps. */
  readonly beziers: number
}

const v = (p: Pt): Vec2 => [p.x, p.y]
const stepEnd = (s: CurveStep): Vec2 => (s.kind === 'bezier' ? s.to : s.element.b)

/**
 * The steps of a subpath built into `chain` (which starts and, closed, ends where the steps do),
 * or undefined when there is no cubic to keep or one would not resolve (a control polygon
 * shorter than `MIN_ELEMENT_LENGTH`, a straight cubic running back over itself): the caller
 * keeps the fitted chain then.
 */
export function keptCurves(segs: readonly Seg[], chain: Chain): KeptCurves | undefined {
  if (!segs.some((s) => s.kind === 'cubic')) return undefined
  const first = chain.elements[0]
  if (first === undefined) return undefined
  const start = first.a
  const steps: CurveStep[] = []
  let at = start
  let beziers = 0
  for (const [i, s] of segs.entries()) {
    // the loop's closing point is its start exactly (the chain snapped a gap ≤ 0.01 mm)
    const end = chain.closed && i === segs.length - 1 ? start : v(segEnd(s))
    if (s.kind === 'line') {
      const length = Math.hypot(end[0] - at[0], end[1] - at[1])
      // a closing `Z` onto the start point draws nothing (the fitter drops it too)
      if (length === 0) continue
      if (length < MIN_ELEMENT_LENGTH) return undefined
      steps.push({ kind: 'element', element: line(at, end) })
    } else if (s.kind === 'cubic') {
      const b: Cubic = { p0: at, c1: v(s.c1), c2: v(s.c2), p3: end }
      if (controlPolygonLength(b) < MIN_ELEMENT_LENGTH || bezierDegenerate(b)) return undefined
      steps.push({ kind: 'bezier', c1: b.c1, c2: b.c2, to: end })
      beziers++
    } else {
      const els = fittedElements(fitCurve(curveOf(s)), at, end)
      if (els.some((e) => Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]) < MIN_ELEMENT_LENGTH))
        return undefined
      for (const element of els) steps.push({ kind: 'element', element })
    }
    at = end
  }
  return { start, steps, beziers }
}

/** The same path travelled the other way (a loop the fill turned round). */
export function reverseCurves(c: KeptCurves): KeptCurves {
  const starts: Vec2[] = [c.start]
  for (const s of c.steps) starts.push(stepEnd(s))
  const steps: CurveStep[] = []
  for (let i = c.steps.length - 1; i >= 0; i--) {
    const s = c.steps[i]!
    const from = starts[i]!
    if (s.kind === 'bezier') steps.push({ kind: 'bezier', c1: s.c2, c2: s.c1, to: from })
    else {
      const e = s.element
      steps.push({
        kind: 'element',
        element: e.kind === 'line' ? line(e.b, e.a) : arc(e.b, e.a, e.centre, !e.ccw),
      })
    }
  }
  return { start: starts[starts.length - 1]!, steps, beziers: c.beziers }
}
