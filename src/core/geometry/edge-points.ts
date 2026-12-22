/**
 * The points of an edge worth reading (DF1188): its ends and middle, an arc's centre and quadrants.
 * Pure, headless. Doc: docs/conventions/ui.md#points-of-an-edge-df1188
 */
import type { Vec3 } from './model'
import type { SolidEdge } from './part-edges'
import { dot } from './surface-shape'

export interface EdgePoint {
  readonly kind: 'end' | 'midpoint' | 'centre' | 'quadrant'
  readonly at: Vec3
}

/** Two points this near are one (mm). */
const SAME = 1e-3

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

/** The point halfway along a run of points. */
function halfway(points: readonly Vec3[]): Vec3 {
  const steps = points.slice(1).map((q, i) => distance(q, points[i]!))
  let left = steps.reduce((a, b) => a + b, 0) / 2
  for (const [i, l] of steps.entries()) {
    if (left <= l && l > 0) {
      const [p, q] = [points[i]!, points[i + 1]!]
      const t = left / l
      return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), p[2] + t * (q[2] - p[2])]
    }
    left -= l
  }
  return points[0]!
}

/** A point moved out onto the circle of an arc (a chord's points lie inside it). */
export function onRound({ points: _, round }: SolidEdge, p: Vec3): Vec3 {
  if (round === undefined) return p
  const { centre: c, radius } = round
  const l = distance(p, c)
  if (l === 0) return p
  const k = radius / l
  return [c[0] + k * (p[0] - c[0]), c[1] + k * (p[1] - c[1]), c[2] + k * (p[2] - c[2])]
}

/**
 * Quadrants lie along the part's axes: X and Y on a level circle, on any other the level direction
 * in its plane and the one square to it.
 */
function quadrants(edge: SolidEdge): Vec3[] {
  const { round, points, closed } = edge
  if (round === undefined) return []
  const { centre: c, radius: r, normal: n } = round
  const level = Math.hypot(n[0], n[1])
  const u: Vec3 = level < 1e-4 ? [1, 0, 0] : [-n[1] / level, n[0] / level, 0]
  const v = cross(n, u)
  const angle = (p: Vec3): number => {
    const d: Vec3 = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]
    return Math.atan2(dot(d, v), dot(d, u))
  }
  const turn = (from: number, to: number) => {
    const d = (to - from) % (2 * Math.PI)
    return d < 0 ? d + 2 * Math.PI : d
  }
  const a = angle(points[0]!)
  const b = angle(points.at(-1)!)
  const m = angle(points[Math.floor(points.length / 2)]!)
  const ccw = turn(a, m) < turn(a, b)
  const inside = (t: number) => closed || (ccw ? turn(a, t) < turn(a, b) : turn(b, t) < turn(b, a))
  return [0, 1, 2, 3]
    .map((k) => (k * Math.PI) / 2)
    .filter(inside)
    .map((t): Vec3 => {
      const [x, y] = [r * Math.cos(t), r * Math.sin(t)]
      return [0, 1, 2].map((i) => c[i]! + x * u[i]! + y * v[i]!) as unknown as Vec3
    })
}

/** An edge's points: ends, middle, an arc's centre and the quadrants it passes. */
export function edgePoints(edge: SolidEdge): EdgePoint[] {
  const out: EdgePoint[] = []
  const add = (kind: EdgePoint['kind'], at: Vec3) => {
    if (!out.some((p) => distance(p.at, at) < SAME)) out.push({ kind, at })
  }
  if (!edge.closed) {
    add('end', edge.points[0]!)
    add('end', edge.points.at(-1)!)
  }
  if (edge.round !== undefined) add('centre', edge.round.centre)
  for (const q of quadrants(edge)) add('quadrant', q)
  if (!edge.closed) add('midpoint', onRound(edge, halfway(edge.points)))
  return out
}
