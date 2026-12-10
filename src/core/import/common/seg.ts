/**
 * Source segments of the drawing importers in mm (SVG path data, DXF entities): lines, cubic
 * Béziers and elliptical arcs in an affine-closed form, so transforms apply exactly before fitting.
 * Doc: docs/architecture/shapes.md#svg-import, docs/modes/import.md#dxf-import
 */
import { cubicCurve, ellipseCurve, lineCurve, type Curve } from '../../geometry/2d/curves'
import { apply, applyLinear, type Affine, type Pt } from './affine'

/**
 * Source segments. An ellipse is `c + u·cos θ + v·sin θ` for θ from `t0` over `dt` (signed);
 * `a` and `b` are its exact end points from the path data (the parameter form may miss them by
 * rounding).
 */
export type Seg =
  | { readonly kind: 'line'; readonly a: Pt; readonly b: Pt }
  | {
      readonly kind: 'cubic'
      readonly p0: Pt
      readonly c1: Pt
      readonly c2: Pt
      readonly p3: Pt
      /** Came from a quadratic Bézier (counted apart in the report). */
      readonly quad: boolean
    }
  | {
      readonly kind: 'ellipse'
      readonly c: Pt
      readonly u: Pt
      readonly v: Pt
      readonly t0: number
      readonly dt: number
      readonly a: Pt
      readonly b: Pt
    }

export interface Subpath {
  readonly closed: boolean
  readonly segs: readonly Seg[]
}

export const segStart = (s: Seg): Pt => (s.kind === 'cubic' ? s.p0 : s.a)
export const segEnd = (s: Seg): Pt => (s.kind === 'cubic' ? s.p3 : s.b)

export function transformSeg(m: Affine, s: Seg): Seg {
  switch (s.kind) {
    case 'line':
      return { kind: 'line', a: apply(m, s.a), b: apply(m, s.b) }
    case 'cubic':
      return {
        kind: 'cubic',
        p0: apply(m, s.p0),
        c1: apply(m, s.c1),
        c2: apply(m, s.c2),
        p3: apply(m, s.p3),
        quad: s.quad,
      }
    case 'ellipse':
      return {
        kind: 'ellipse',
        c: apply(m, s.c),
        u: applyLinear(m, s.u),
        v: applyLinear(m, s.v),
        t0: s.t0,
        dt: s.dt,
        a: apply(m, s.a),
        b: apply(m, s.b),
      }
  }
}

/** The segment travelled the other way (same points). */
export function reverseSeg(s: Seg): Seg {
  switch (s.kind) {
    case 'line':
      return { kind: 'line', a: s.b, b: s.a }
    case 'cubic':
      return { kind: 'cubic', p0: s.p3, c1: s.c2, c2: s.c1, p3: s.p0, quad: s.quad }
    case 'ellipse':
      return { ...s, t0: s.t0 + s.dt, dt: -s.dt, a: s.b, b: s.a }
  }
}

/** The curve of a segment (already in mm), for the fitter (geometry/2d/fit.ts). */
export function curveOf(s: Seg): Curve {
  switch (s.kind) {
    case 'line':
      return lineCurve(s.a, s.b)
    case 'cubic':
      return cubicCurve(s.p0, s.c1, s.c2, s.p3)
    case 'ellipse':
      return ellipseCurve(s.c, s.u, s.v, s.t0, s.dt)
  }
}
