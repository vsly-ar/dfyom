// A path segment entered by its size instead of its end point (hardening DF472, DF473), pure: a
// line's length and angle (from +X, or turned from the previous segment's end direction), an
// arc's sweep and length at its radius, a tangent arc's radius and sweep. The stored segment keeps
// only its end point (and an arc's radius and Large arc): a size is read from the end point and a
// typed size writes a new end point. Later segments keep their own end points (absolute
// coordinates, as stored): only this segment and the one after it change shape.
// Fillets are ignored here (they round corners after the segments are built).
// Doc: docs/conventions/ui.md#shape-editor, docs/modes/design-v0.3.md#shape-definition
import type { ShapeSegment } from '../../../../core/design/shape.dto'

type P2 = readonly [number, number]
type Path = { readonly start: P2; readonly segments: readonly ShapeSegment<number>[] }

/** How a row takes its end: coordinates (End X, End Y) or its size. */
export type SegmentEntryMode = 'coords' | 'size'
/** A line's angle: from +X (`absolute`) or turned from the previous segment's end (`relative`). */
export type AngleReference = 'absolute' | 'relative'

/** A segment's shape as built from its start (radians; a circular segment's centre and turn). */
export interface SegmentGeometry {
  readonly from: P2
  readonly to: P2
  /** Direction of travel at the start and at the end (radians from +X). */
  readonly startDir: number
  readonly endDir: number
  /** An arc or a tangent arc that is not straight: its centre, radius, turn and sweep (0, 2π). */
  readonly circle?: { centre: P2; radius: number; ccw: boolean; sweep: number }
}

const TAU = 2 * Math.PI
const wrap = (a: number): number => ((a % TAU) + TAU) % TAU

/** Centre of an arc from `p` to `q` (core `arcCentre`, shape-items.ts): CCW up to 180° on the chord's left. */
export function arcCentre(p: P2, q: P2, radius: number, cw: boolean, large: boolean): P2 {
  const c = Math.hypot(q[0] - p[0], q[1] - p[1])
  const m: P2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
  const h = Math.sqrt(Math.max(0, radius * radius - (c / 2) * (c / 2)))
  const nl: P2 = [-(q[1] - p[1]) / c, (q[0] - p[0]) / c]
  const s = cw === large ? 1 : -1
  return [m[0] + nl[0] * h * s, m[1] + nl[1] * h * s]
}

/** The direction of travel on a circle at `p` (radians). */
const tangentAt = (centre: P2, p: P2, ccw: boolean): number =>
  Math.atan2(p[1] - centre[1], p[0] - centre[0]) + (ccw ? Math.PI / 2 : -Math.PI / 2)

/** The sweep from `a` to `b` round `centre` in the turn's sense, in (0, 2π]. */
function sweepOf(centre: P2, a: P2, b: P2, ccw: boolean): number {
  const ta = Math.atan2(a[1] - centre[1], a[0] - centre[0])
  const tb = Math.atan2(b[1] - centre[1], b[0] - centre[0])
  const s = wrap(ccw ? tb - ta : ta - tb)
  return s < 1e-12 ? TAU : s
}

function circular(from: P2, to: P2, centre: P2, radius: number, ccw: boolean): SegmentGeometry {
  return {
    from,
    to,
    startDir: tangentAt(centre, from, ccw),
    endDir: tangentAt(centre, to, ccw),
    circle: { centre, radius, ccw, sweep: sweepOf(centre, from, to, ccw) },
  }
}

/**
 * Every segment's geometry, in order (a tangent arc with no segment before it reads as a line; a
 * Bézier: its end directions, no size of its own).
 */
export function segmentGeometry(path: Path): SegmentGeometry[] {
  const out: SegmentGeometry[] = []
  let p: P2 = path.start
  for (const seg of path.segments) {
    const to: P2 = [seg.to[0], seg.to[1]]
    const line = (): SegmentGeometry => {
      const dir = Math.atan2(to[1] - p[1], to[0] - p[0])
      return { from: p, to, startDir: dir, endDir: dir }
    }
    const chord = Math.hypot(to[0] - p[0], to[1] - p[1])
    const prev = out.at(-1)
    if (seg.kind === 'arc' && chord > 1e-12 && seg.radius >= (chord / 2) * (1 - 1e-9)) {
      const centre = arcCentre(p, to, seg.radius, seg.cw, seg.large === true)
      out.push(circular(p, to, centre, seg.radius, !seg.cw))
    } else if (seg.kind === 'tangentArc' && prev !== undefined && chord > 1e-12) {
      const t: P2 = [Math.cos(prev.endDir), Math.sin(prev.endDir)]
      const d: P2 = [to[0] - p[0], to[1] - p[1]]
      const nl: P2 = [-t[1], t[0]]
      const dn = d[0] * nl[0] + d[1] * nl[1]
      if (Math.abs(dn) <= 1e-12 * chord * chord) out.push(line())
      else {
        const rs = (chord * chord) / (2 * dn)
        out.push(circular(p, to, [p[0] + nl[0] * rs, p[1] + nl[1] * rs], Math.abs(rs), rs > 0))
      }
    } else if (seg.kind === 'bezier') {
      // a cubic (DF455): its end directions are its control legs (a zero leg: the next point)
      const other = (a: P2, pts: readonly P2[]): P2 =>
        pts.find((q) => Math.hypot(q[0] - a[0], q[1] - a[1]) > 1e-12) ?? a
      const c1: P2 = [seg.c1[0], seg.c1[1]]
      const c2: P2 = [seg.c2[0], seg.c2[1]]
      const a = other(p, [c1, c2, to])
      const b = other(to, [c2, c1, p])
      const startDir = Math.atan2(a[1] - p[1], a[0] - p[0])
      out.push({ from: p, to, startDir, endDir: Math.atan2(to[1] - b[1], to[0] - b[0]) })
    } else out.push(line())
    p = to
  }
  return out
}

/** Degrees in (−180, 180]. */
export function signedDegrees(rad: number): number {
  let d = (rad * 180) / Math.PI
  d = ((d % 360) + 360) % 360
  return d > 180 + 1e-9 ? d - 360 : d
}

/** A line's length and angle (degrees; `relative`: turned from the segment before, if any). */
export function lineSize(
  geometry: readonly SegmentGeometry[],
  k: number,
  angle: AngleReference,
): { length: number; angle: number } {
  const g = geometry[k]!
  const length = Math.hypot(g.to[0] - g.from[0], g.to[1] - g.from[1])
  const prev = angle === 'relative' && k > 0 ? geometry[k - 1]!.endDir : 0
  return { length, angle: signedDegrees(g.startDir - prev) }
}

/** The end of a line of `length` at `angleDeg` (absolute, or turned from the segment before). */
export function lineEnd(
  geometry: readonly SegmentGeometry[],
  k: number,
  length: number,
  angleDeg: number,
  angle: AngleReference,
): P2 {
  const g = geometry[k]!
  const base = angle === 'relative' && k > 0 ? geometry[k - 1]!.endDir : 0
  const a = base + (angleDeg * Math.PI) / 180
  return [g.from[0] + length * Math.cos(a), g.from[1] + length * Math.sin(a)]
}

/** The end of a circular segment from `from` round `centre` by `sweep` (radians) in its turn. */
export function circleEnd(from: P2, centre: P2, sweep: number, ccw: boolean): P2 {
  const a = Math.atan2(from[1] - centre[1], from[0] - centre[0]) + (ccw ? sweep : -sweep)
  const r = Math.hypot(from[0] - centre[0], from[1] - centre[1])
  return [centre[0] + r * Math.cos(a), centre[1] + r * Math.sin(a)]
}

/**
 * An arc of `radius` sweeping `sweep` (radians) from the segment's start, leaving it in the same
 * direction as now (the start tangent stays): its new end and whether it is the large arc.
 */
export function arcBySize(
  g: SegmentGeometry,
  radius: number,
  sweep: number,
  ccw: boolean,
): { to: P2; large: boolean } {
  const n = ccw ? g.startDir + Math.PI / 2 : g.startDir - Math.PI / 2
  const centre: P2 = [g.from[0] + radius * Math.cos(n), g.from[1] + radius * Math.sin(n)]
  return { to: circleEnd(g.from, centre, sweep, ccw), large: sweep > Math.PI + 1e-12 }
}

/** A typed sweep must leave a segment: more than 0° and less than 360°. */
export const sweepInRange = (deg: number): boolean => deg > 1e-6 && deg < 360 - 1e-6
