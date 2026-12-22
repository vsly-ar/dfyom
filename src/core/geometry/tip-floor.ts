/**
 * The tip floor (DF1122, RE7): the lowest a tool's tip may stand over a point so that nothing of it
 * enters the finished part. One rule for walls, steps, slopes and corners, exact per triangle of the
 * part's mesh: over a triangle the height a tool needs is a plane less a convex profile, so its
 * highest place is in the triangle, on an edge or at a corner, each in closed form.
 * Doc: docs/modes/edge-chamfers.md#the-tip-floor
 *
 * Pure float64, headless: runs with the toolpath in the compute worker.
 */
import type { Vec2 } from './model'

/** A tool from below: a flat tip, a cone and a cylinder. A flat end mill is all tip. */
export interface TipProfile {
  /** Radius of the flat tip (mm). */
  readonly tip: number
  /** The tool's radius (mm). */
  readonly radius: number
  /** How far the cone rises per mm outwards (cot of half its angle); any number where tip = radius. */
  readonly rise: number
}

/** Triangles as x, y, z of their three corners, one after another (face frame, mm). */
export type Triangles = Float32Array

/** Two places are the same within this (mm). */
const SAME = 1e-9

export class TipFloor {
  private readonly cells = new Map<string, number[]>()
  private readonly top: Float64Array
  private readonly size: number

  constructor(
    private readonly part: Triangles,
    private readonly tool: TipProfile,
  ) {
    const n = part.length / 9
    this.top = new Float64Array(n)
    this.size = Math.max(1, tool.radius)
    const r = tool.radius
    for (let t = 0; t < n; t++) {
      const k = 9 * t
      this.top[t] = Math.max(part[k + 2]!, part[k + 5]!, part[k + 8]!)
      const xs = [part[k]!, part[k + 3]!, part[k + 6]!]
      const ys = [part[k + 1]!, part[k + 4]!, part[k + 7]!]
      const i1 = this.cell(Math.max(...xs) + r)
      const j1 = this.cell(Math.max(...ys) + r)
      for (let i = this.cell(Math.min(...xs) - r); i <= i1; i++)
        for (let j = this.cell(Math.min(...ys) - r); j <= j1; j++) {
          const key = `${i},${j}`
          const list = this.cells.get(key)
          if (list === undefined) this.cells.set(key, [t])
          else list.push(t)
        }
    }
    // the highest first: the search ends at the first that cannot raise the floor
    for (const list of this.cells.values()) list.sort((a, b) => this.top[b]! - this.top[a]!)
  }

  private cell(x: number): number {
    return Math.floor(x / this.size)
  }

  /** The lowest tip height over `p`; −∞ where the tool meets nothing. */
  at(p: Vec2): number {
    let best = -Infinity
    for (const t of this.cells.get(`${this.cell(p[0])},${this.cell(p[1])}`) ?? []) {
      if (this.top[t]! <= best) break
      best = Math.max(best, this.over(9 * t, p))
    }
    return best
  }

  /** The height one triangle asks for (the tool's axis over the origin). */
  private over(k: number, p: Vec2): number {
    const v = this.part
    const a: Corner = [v[k]! - p[0], v[k + 1]! - p[1], v[k + 2]!]
    const b: Corner = [v[k + 3]! - p[0], v[k + 4]! - p[1], v[k + 5]!]
    const c: Corner = [v[k + 6]! - p[0], v[k + 7]! - p[1], v[k + 8]!]
    return Math.max(this.within(a, b, c), this.along(a, b), this.along(b, c), this.along(c, a))
  }

  /** The profile's height at `d` from the axis (d ≤ radius). */
  private height(d: number): number {
    return d <= this.tool.tip ? 0 : (d - this.tool.tip) * this.tool.rise
  }

  /** The face of the triangle: the tool touches it where it stands steepest against its slope. */
  private within(a: Corner, b: Corner, c: Corner): number {
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const [wx, wy, wz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const area = ux * wy - uy * wx
    if (Math.abs(area) < SAME) return -Infinity
    const gx = (uz * wy - uy * wz) / area
    const gy = (ux * wz - uz * wx) / area
    const g = Math.hypot(gx, gy)
    const d = g < SAME ? 0 : g > this.tool.rise ? this.tool.radius : this.tool.tip
    const [x, y] = g < SAME ? [0, 0] : [(gx / g) * d, (gy / g) * d]
    const s = ((x - a[0]) * wy - (y - a[1]) * wx) / area
    const t = (ux * (y - a[1]) - uy * (x - a[0])) / area
    if (s < 0 || t < 0 || s + t > 1) return -Infinity
    return a[2] + s * uz + t * wz - this.height(d)
  }

  /** An edge of the triangle. */
  private along(a: Corner, b: Corner): number {
    const { tip, radius, rise } = this.tool
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
    const l = Math.hypot(dx, dy)
    if (l < SAME)
      return Math.hypot(a[0], a[1]) >= radius
        ? -Infinity
        : Math.max(a[2], b[2]) - this.height(Math.hypot(a[0], a[1]))
    // along the edge from the foot of the axis on it: `e` away, from x0 to x1
    const e = Math.abs(a[0] * dy - a[1] * dx) / l
    if (e >= radius) return -Infinity
    const x0 = (a[0] * dx + a[1] * dy) / l
    const half = Math.sqrt(radius * radius - e * e)
    const [lo, hi] = [Math.max(x0, -half), Math.min(x0 + l, half)]
    if (lo >= hi) return -Infinity
    const m = (b[2] - a[2]) / l
    const up = Math.abs(m)
    // the highest place of a line over the cone, or at the rim of the tip or the tool
    let x = up >= rise ? half : (up * e) / Math.sqrt(rise * rise - up * up)
    if (up > SAME && Math.hypot(x, e) < tip) x = Math.sqrt(tip * tip - e * e)
    x = Math.min(hi, Math.max(lo, m < 0 ? -x : x))
    return a[2] + m * (x - x0) - this.height(Math.hypot(x, e))
  }
}

type Corner = readonly [number, number, number]
