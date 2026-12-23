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

/** A tool from below: a flat tip, a cone and a cylinder. A flat end mill is all tip, a ball round. */
export interface TipProfile {
  /** Radius of the flat tip (mm). */
  readonly tip: number
  /** The tool's radius (mm). */
  readonly radius: number
  /** How far the cone rises per mm outwards (cot of half its angle); any number where tip = radius. */
  readonly rise: number
  /** A ball of `radius` in place of the tip and cone (a fillet's ball end mill). */
  readonly ball?: true
}

/** Triangles as x, y, z of their three corners, one after another (face frame, mm). */
export type Triangles = Float32Array

/** Two places are the same within this (mm). */
const SAME = 1e-9

export class TipFloor {
  private readonly cells: Map<string, number[]>
  private readonly top: Float64Array
  /** Each triangle's box from above: x and y from, to. */
  private readonly boxes: Float64Array
  private readonly size: number

  /** `beside`: a floor over the same triangles for a tool at least as wide, whose lookup it shares. */
  constructor(
    private readonly part: Triangles,
    private readonly tool: TipProfile,
    beside?: TipFloor,
  ) {
    if (beside !== undefined) {
      this.cells = beside.cells
      this.top = beside.top
      this.boxes = beside.boxes
      this.size = beside.size
      return
    }
    this.cells = new Map()
    const n = part.length / 9
    this.top = new Float64Array(n)
    this.boxes = new Float64Array(4 * n)
    this.size = Math.max(1, tool.radius)
    const r = tool.radius
    for (let t = 0; t < n; t++) {
      const k = 9 * t
      this.top[t] = Math.max(part[k + 2]!, part[k + 5]!, part[k + 8]!)
      const xs = [part[k]!, part[k + 3]!, part[k + 6]!]
      const ys = [part[k + 1]!, part[k + 4]!, part[k + 7]!]
      const box = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] as const
      this.boxes.set(box, 4 * t)
      const i1 = this.cell(box[1] + r)
      const j1 = this.cell(box[3] + r)
      for (let i = this.cell(box[0] - r); i <= i1; i++)
        for (let j = this.cell(box[2] - r); j <= j1; j++) {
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

  /**
   * The lowest tip height over `p` (of the triangles `only` names), at least `best`; −∞ where the tool
   * meets nothing.
   */
  at(p: Vec2, only?: (triangle: number) => boolean, best = -Infinity): number {
    for (const t of this.cells.get(`${this.cell(p[0])},${this.cell(p[1])}`) ?? []) {
      if (this.top[t]! <= best) break
      const near = this.apart(4 * t, p)
      // no place of it asks for more than its top less the profile at its box
      if (near >= this.tool.radius || this.top[t]! - this.height(near) < best - SAME) continue
      if (only?.(t) === false) continue
      best = Math.max(best, this.over(9 * t, p))
    }
    return best
  }

  /** How far the box at `k` lies from `p`, from above. */
  private apart(k: number, p: Vec2): number {
    const b = this.boxes
    const dx = Math.max(0, b[k]! - p[0], p[0] - b[k + 1]!)
    const dy = Math.max(0, b[k + 2]! - p[1], p[1] - b[k + 3]!)
    return Math.sqrt(dx * dx + dy * dy)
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
    const { radius: R } = this.tool
    if (this.tool.ball === true) return R - Math.sqrt(Math.max(0, R * R - d * d))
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
    const { tip, radius, rise, ball } = this.tool
    const steepest = ball === true ? (radius * g) / Math.hypot(1, g) : g > rise ? radius : tip
    const d = g < SAME ? 0 : steepest
    const [x, y] = g < SAME ? [0, 0] : [(gx / g) * d, (gy / g) * d]
    const s = ((x - a[0]) * wy - (y - a[1]) * wx) / area
    const t = (ux * (y - a[1]) - uy * (x - a[0])) / area
    if (s < 0 || t < 0 || s + t > 1) return -Infinity
    return a[2] + s * uz + t * wz - this.height(d)
  }

  /** An edge of the triangle. */
  private along(a: Corner, b: Corner): number {
    const { tip, radius, rise, ball } = this.tool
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
    let x: number
    if (ball === true) x = (up * half) / Math.hypot(1, up)
    else {
      x = up >= rise ? half : (up * e) / Math.sqrt(rise * rise - up * up)
      if (up > SAME && Math.hypot(x, e) < tip) x = Math.sqrt(tip * tip - e * e)
    }
    x = Math.min(hi, Math.max(lo, m < 0 ? -x : x))
    return a[2] + m * (x - x0) - this.height(Math.hypot(x, e))
  }
}

type Corner = readonly [number, number, number]
