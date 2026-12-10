// Segment type changes to and from a Curve (shape curves DF456, shape-curves.md § Shape Editor),
// pure: the end point stays and the geometry is the closest the new type has. Line → Curve: the
// control points at 1/3 and 2/3 (the same line); Arc or Tangent arc → Curve: one cubic with its
// handles along the arc's end tangents, `4/3 · tan(sweep / 4) · r` long; Curve → Arc: the arc
// through the curve's midpoint (three points); Curve → Line or Tangent arc: the handles go.
// A fillet cannot sit beside a Curve (SCQ3, `filletBezier`): a change to a Curve drops the fillets
// at its two ends in the same edit (one undo step) rather than being refused.
// Doc: docs/modes/shape-curves.md#shape-editor, docs/conventions/ui.md#shape-editor
import { bezierPoint } from '../../../../core/geometry/2d/bezier'
import type { ShapeSegment } from '../../../../core/design/shape.dto'
import type { UnitSystem } from '../../../../core/project/document'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { segmentGeometry } from './segment-size'
import { dragSource, endVertex, retypeSegment, type ItemNumbers } from './shape-model'

type Path = Extract<ItemNumbers, { kind: 'path' }>
type P2 = readonly [number, number]
type Kind = ShapeSegment<string>['kind']

/** Control points are written to 1 µm (in the end point's unit). */
const CONTROL_STEP_MM = 1e-3

/** The control points (mm) of the closest Curve to segment `k`: thirds of a line, an arc's handles. */
export function curveControls(path: Path, k: number): { c1: P2; c2: P2 } {
  const g = segmentGeometry(path)[k]!
  const { from, to } = g
  if (g.circle !== undefined) {
    const h = (4 / 3) * Math.tan(g.circle.sweep / 4) * g.circle.radius
    return {
      c1: [from[0] + h * Math.cos(g.startDir), from[1] + h * Math.sin(g.startDir)],
      c2: [to[0] - h * Math.cos(g.endDir), to[1] - h * Math.sin(g.endDir)],
    }
  }
  const d: P2 = [to[0] - from[0], to[1] - from[1]]
  return {
    c1: [from[0] + d[0] / 3, from[1] + d[1] / 3],
    c2: [from[0] + (2 * d[0]) / 3, from[1] + (2 * d[1]) / 3],
  }
}

/**
 * The arc through a Curve's ends and its midpoint (radius mm, direction, large), or undefined when
 * the three points are on a line.
 */
export function arcThroughCurve(
  from: P2,
  seg: { c1: P2; c2: P2; to: P2 },
): { radius: number; cw: boolean; large: boolean } | undefined {
  const m = bezierPoint({ p0: from, c1: seg.c1, c2: seg.c2, p3: seg.to }, 0.5)
  const [ax, ay] = from
  const [bx, by] = m
  const [cx, cy] = seg.to
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
  const chord = Math.hypot(cx - ax, cy - ay)
  if (Math.abs(d) < 1e-9 * Math.max(1, chord * chord)) return undefined
  const a2 = ax * ax + ay * ay
  const b2 = bx * bx + by * by
  const c2 = cx * cx + cy * cy
  const centre: P2 = [
    (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d,
    (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d,
  ]
  const radius = Math.hypot(ax - centre[0], ay - centre[1])
  // the side of the chord the curve bulges to: left of travel means clockwise (shape-handles)
  const nl: P2 = [-(cy - ay), cx - ax]
  const side = (p: P2) => (p[0] - ax) * nl[0] + (p[1] - ay) * nl[1]
  const bulgeLeft = side(m) > 0
  // the long arc has its centre on the bulge side
  const large = side(centre) > 0 === bulgeLeft && Math.abs(side(centre)) > 1e-12
  return { radius, cw: bulgeLeft, large }
}

/** The vertices at segment `k`'s start and end (vertex 0 the start; the fillets beside it). */
export function segmentVertices(path: Path, k: number): [number, number] {
  return [k, endVertex(path, k)]
}

/**
 * Segment `k` of `dto` as `kind` with the same end point (sources in the end point's unit), and
 * whether the fillets beside it go (a Curve takes none).
 */
export function retypeWithCurves(
  path: Path,
  sources: readonly ShapeSegment<string>[],
  dtoSegments: readonly ShapeSegment<QuantityDTO>[],
  k: number,
  kind: Kind,
  units: UnitSystem,
): { segment: ShapeSegment<string>; dropFillets: boolean } {
  const s = sources[k]!
  const n = path.segments[k]!
  const from: P2 = k === 0 ? path.start : path.segments[k - 1]!.to
  const toDto = dtoSegments[k]!.to
  const src = (axis: 0 | 1, mm: number, up = false) =>
    dragSource(toDto[axis], mm, CONTROL_STEP_MM, up)
  const chord = Math.hypot(n.to[0] - from[0], n.to[1] - from[1])
  if (kind === 'bezier') {
    if (s.kind === 'bezier') return { segment: s, dropFillets: false }
    const c = curveControls(path, k)
    return {
      segment: {
        kind: 'bezier',
        c1: [src(0, c.c1[0]), src(1, c.c1[1])],
        c2: [src(0, c.c2[0]), src(1, c.c2[1])],
        to: s.to,
      },
      dropFillets: true,
    }
  }
  if (s.kind === 'bezier' && kind === 'arc' && n.kind === 'bezier') {
    const a = arcThroughCurve(from, n)
    if (a !== undefined)
      return {
        segment: {
          kind: 'arc',
          to: s.to,
          // never below half the chord once written (rounded up, as a drag's half circle)
          radius: dragSource(toDto[0], Math.max(a.radius, chord / 2), CONTROL_STEP_MM, true),
          cw: a.cw,
          ...(a.large ? { large: true } : {}),
        },
        dropFillets: false,
      }
  }
  return { segment: retypeSegment(s, kind, chord, units), dropFillets: false }
}
