/**
 * The real height of a chamfered edge where it is not level (hardening DF668): the material's top
 * along the edge, sampled as chains of `[u, v, z]` in the chamfer's face frame (a pocket's rim
 * crossing a sloped facing, a region facing's step, another pocket's floor). The bevel's removal
 * solid (`chamfer-solids.ts`) and toolpath (`edge-chamfer.ts`) are built at the edge's highest
 * point (`onZ`) and shifted down by `edgeTopAt(top, p) − onZ` at every point `p`, so the bevel
 * keeps its width and depth along the whole edge. A level edge has no `top`: its height is `onZ`.
 * Doc: docs/modes/edge-chamfers.md#edge-height-df668
 *
 * Pure float64 helpers, headless.
 */
import type { LabelledMesh } from './loft'
import type { Vec2, Vec3 } from './model'

/** The material's top along a chamfered edge: polylines of `[u, v, z]` (face frame, mm). */
export interface EdgeTop {
  readonly chains: readonly (readonly (readonly [number, number, number])[])[]
}

/** An edge whose heights differ by no more than this (mm) is level. */
export const EDGE_LEVEL_TOLERANCE = 1e-3

/** The lowest and highest z of an edge top. */
export function edgeTopRange(top: EdgeTop): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (const c of top.chains)
    for (const p of c) {
      lo = Math.min(lo, p[2])
      hi = Math.max(hi, p[2])
    }
  return [lo, hi]
}

interface Segment {
  readonly a: readonly [number, number, number]
  readonly b: readonly [number, number, number]
  /** Its chain, and how far along that it starts (plan view, mm). */
  readonly chain: number
  readonly from: number
}

/** The nearest place of an edge top: its chain, how far along it, its height, how far off it is. */
export interface EdgePlace {
  readonly chain: number
  readonly s: number
  readonly z: number
  readonly d: number
}

/**
 * Nearest-segment lookup of an edge top: a bucket grid of its segments, searched ring by ring
 * outwards until no nearer segment can be left. `at(p)` is the z of the point of the nearest
 * segment closest to `p`, interpolated along it; `place(p)` says where on the edge that is.
 */
export class EdgeTopIndex {
  private readonly segs: Segment[] = []
  private readonly cells = new Map<string, number[]>()
  private readonly size: number
  private readonly lo: [number, number] = [Infinity, Infinity]
  private readonly hi: [number, number] = [-Infinity, -Infinity]

  constructor(top: EdgeTop) {
    for (const [chain, c] of top.chains.entries()) {
      if (c.length === 1) this.segs.push({ a: c[0]!, b: c[0]!, chain, from: 0 })
      let from = 0
      for (let i = 0; i + 1 < c.length; i++) {
        const [a, b] = [c[i]!, c[i + 1]!]
        this.segs.push({ a, b, chain, from })
        from += Math.hypot(b[0] - a[0], b[1] - a[1])
      }
    }
    let total = 0
    for (const s of this.segs) {
      total += Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1])
      for (const p of [s.a, s.b]) {
        this.lo[0] = Math.min(this.lo[0], p[0])
        this.lo[1] = Math.min(this.lo[1], p[1])
        this.hi[0] = Math.max(this.hi[0], p[0])
        this.hi[1] = Math.max(this.hi[1], p[1])
      }
    }
    this.size = Math.max(1, (4 * total) / Math.max(1, this.segs.length))
    this.segs.forEach((s, i) => {
      const i0 = this.cell(Math.min(s.a[0], s.b[0]))
      const i1 = this.cell(Math.max(s.a[0], s.b[0]))
      const j0 = this.cell(Math.min(s.a[1], s.b[1]))
      const j1 = this.cell(Math.max(s.a[1], s.b[1]))
      for (let i2 = i0; i2 <= i1; i2++)
        for (let j2 = j0; j2 <= j1; j2++) {
          const k = `${i2},${j2}`
          const list = this.cells.get(k)
          if (list === undefined) this.cells.set(k, [i])
          else list.push(i)
        }
    })
  }

  private cell(x: number): number {
    return Math.floor(x / this.size)
  }

  /** The edge's height nearest `p`; undefined for an empty top. */
  at(p: Vec2): number | undefined {
    return this.place(p)?.z
  }

  /** The nearest place of the edge to `p`; undefined for an empty top. */
  place(p: Vec2): EdgePlace | undefined {
    if (this.segs.length === 0) return undefined
    const ci = this.cell(p[0])
    const cj = this.cell(p[1])
    // rings outwards: past the grid's extent every segment has been seen
    const span = Math.max(
      Math.abs(ci - this.cell(this.lo[0])),
      Math.abs(ci - this.cell(this.hi[0])),
      Math.abs(cj - this.cell(this.lo[1])),
      Math.abs(cj - this.cell(this.hi[1])),
    )
    let best = Infinity
    let found: EdgePlace | undefined
    const seen = new Set<number>()
    for (let r = 0; r <= span; r++) {
      // a segment in ring r is at least (r − 1) cells away
      if (r > 0 && (r - 1) * this.size > best) break
      for (let i = ci - r; i <= ci + r; i++)
        for (let j = cj - r; j <= cj + r; j++) {
          if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== r) continue
          for (const k of this.cells.get(`${i},${j}`) ?? []) {
            if (seen.has(k)) continue
            seen.add(k)
            const s = this.segs[k]!
            const dx = s.b[0] - s.a[0]
            const dy = s.b[1] - s.a[1]
            const l2 = dx * dx + dy * dy
            const t =
              l2 === 0
                ? 0
                : Math.max(0, Math.min(1, ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / l2))
            const d = Math.hypot(s.a[0] + dx * t - p[0], s.a[1] + dy * t - p[1])
            if (d < best - 1e-12) {
              best = d
              found = {
                chain: s.chain,
                s: s.from + Math.sqrt(l2) * t,
                z: s.a[2] + (s.b[2] - s.a[2]) * t,
                d,
              }
            }
          }
        }
    }
    return found
  }
}

/** The edge's height nearest `p` (one-off; build an `EdgeTopIndex` for many points). */
export const edgeTopAt = (top: EdgeTop, p: Vec2): number | undefined => new EdgeTopIndex(top).at(p)

/**
 * A mesh in a local frame (`at` its origin in the face frame) with every vertex moved down to
 * the edge's height beside it: z + (height − `onZ`). A vertical shift keeps the mesh a valid
 * solid (each column moves as one); between vertices the shift is linear, exact on a slope.
 */
export function shiftMesh(
  mesh: LabelledMesh,
  at: Vec3,
  index: EdgeTopIndex,
  onZ: number,
): LabelledMesh {
  const positions = new Float64Array(mesh.positions)
  for (let i = 0; i < positions.length; i += 3) {
    const z = index.at([positions[i]! + at[0], positions[i + 1]! + at[1]])
    if (z !== undefined) positions[i + 2] = positions[i + 2]! + (z - onZ)
  }
  return { ...mesh, positions }
}
