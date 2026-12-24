/**
 * Test-only: the stock model's independent oracle (SM-6, SM-10a; the proposal's Manifold mesh
 * booleans). It shares only the tool profile with the production kernel: each straight feed move's
 * swept tool is the convex hull of the tool's surface at both ends (arcs and helices in 2°
 * chords), placed by the move's setup frame (any rigid frame) and subtracted from the stock box in
 * the stock frame.
 * Doc: docs/architecture/stock-model.md#the-tri-dexel-sm-6, #the-stock-truth-in-any-frame-sm-10a
 */
import type { Manifold, ManifoldToplevel } from 'manifold-3d/manifold.js'
import type { Move, ToolpathTool, Vec3 } from '../../toolpath/model'
import { arcSweep } from '../../toolpath/stats'
import { toolProfile } from '../../toolpath/tool-profile'
import { CROSS_AXES } from '../cross-sweep'
import type { RayAxis, SetupFrame, StockBox } from '../query'

/** A point as Manifold takes it (a mutable tuple). */
type Pt = [number, number, number]

/** One operation of the oracle: its setup frame, tool and moves (frame coordinates). */
export interface OracleOp {
  readonly frame: SetupFrame
  readonly tool: ToolpathTool
  readonly moves: readonly Move[]
}

const SEGMENTS = 96
/** Above the stock in every frame: the tool's shank reaches past it. */
const SHANK = 60

/** The tool's surface points at tip `p` (stock frame) along axis n, sideways u, v. */
function toolPoints(tool: ToolpathTool, p: Vec3, u: Vec3, v: Vec3, n: Vec3, out: Pt[]): void {
  const prof = toolProfile(tool)
  const R = prof.radius
  // the profile at radii R·sin θ (dense where a corner or a ball turns up), the shank's ring above
  const at = (rho: number, c: number, s: number, z: number): Pt => [
    p[0] + rho * (c * u[0] + s * v[0]) + z * n[0],
    p[1] + rho * (c * u[1] + s * v[1]) + z * n[1],
    p[2] + rho * (c * u[2] + s * v[2]) + z * n[2],
  ]
  for (let a = 0; a < SEGMENTS; a++) {
    const t = (2 * Math.PI * a) / SEGMENTS
    const c = Math.cos(t)
    const s = Math.sin(t)
    for (let k = 0; k <= 40; k++) {
      const rho = R * Math.sin((Math.PI / 2) * (k / 40))
      out.push(at(rho, c, s, prof.surface(rho)))
    }
    out.push(at(R, c, s, SHANK))
  }
}

/** The stock left by the ops (Manifold, the caller deletes it), the removed volume and its box. */
export function oracleSolid(
  wasm: ManifoldToplevel,
  stock: StockBox,
  ops: readonly OracleOp[],
  /** Arc chords (degrees): 2° by default (within 1.2e-3 mm of an 8 mm arc). */
  chordDeg = 2,
): { solid: Manifold; removed: number; lo: Vec3; hi: Vec3 } {
  const swept: Manifold[] = []
  for (const op of ops) {
    const f = op.frame
    const toStock = (q: Vec3): Vec3 => [
      f.origin[0] + q[0] * f.u[0] + q[1] * f.v[0] + q[2] * f.n[0],
      f.origin[1] + q[0] * f.u[1] + q[1] * f.v[1] + q[2] * f.n[1],
      f.origin[2] + q[0] * f.u[2] + q[1] * f.v[2] + q[2] * f.n[2],
    ]
    const hull = (a: Vec3, b: Vec3) => {
      const pts: Pt[] = []
      toolPoints(op.tool, toStock(a), f.u, f.v, f.n, pts)
      toolPoints(op.tool, toStock(b), f.u, f.v, f.n, pts)
      swept.push(wasm.Manifold.hull(pts))
    }
    let at: Vec3 | undefined
    for (const m of op.moves) {
      if (m.kind === 'drill') throw new Error('no drill cycles in the oracle fixtures')
      if (m.kind === 'rapid' || m.kind === 'dwell' || at === undefined) {
        at = m.to
        continue
      }
      if (m.kind === 'line') hull(at, m.to)
      else {
        const sweep = arcSweep(at, m)
        const r = Math.hypot(at[0] - m.center[0], at[1] - m.center[1])
        const a0 = Math.atan2(at[1] - m.center[1], at[0] - m.center[0])
        const n = Math.ceil(Math.abs(sweep) / ((chordDeg * Math.PI) / 180))
        let prev = at
        for (let k = 1; k <= n; k++) {
          const t = k / n
          const q: Vec3 =
            k === n
              ? m.to
              : [
                  m.center[0] + r * Math.cos(a0 + sweep * t),
                  m.center[1] + r * Math.sin(a0 + sweep * t),
                  at[2] + (m.to[2] - at[2]) * t,
                ]
          hull(prev, q)
          prev = q
        }
      }
      at = m.to
    }
  }
  const box = wasm.Manifold.cube([stock.length, stock.width, stock.thickness])
  const cut = wasm.Manifold.union(swept)
  const solid = box.subtract(cut)
  const removed = box.volume() - solid.volume()
  const gone = box.intersect(cut)
  const bb = gone.boundingBox()
  for (const s of swept) s.delete()
  box.delete()
  cut.delete()
  gone.delete()
  return { solid, removed, lo: [...bb.min] as Vec3, hi: [...bb.max] as Vec3 }
}

/** The oracle's material along an axis ray: its length (prism volume / area) and extent. */
export function oracleRay(
  wasm: ManifoldToplevel,
  stock: StockBox,
  solid: Manifold,
  axis: RayAxis,
  centre: readonly [number, number],
): { length: number; lo: number; hi: number } {
  const e = 0.002
  const a = ['x', 'y', 'z'].indexOf(axis)
  const [p, q] = CROSS_AXES[axis]
  const size: Pt = [e, e, e]
  const sizes = [stock.length, stock.width, stock.thickness]
  size[a] = sizes[a]! + 2
  const corner: Pt = [0, 0, 0]
  corner[a] = -1
  corner[p] = centre[0] - e / 2
  corner[q] = centre[1] - e / 2
  const prism = wasm.Manifold.cube(size).translate(corner)
  const part = solid.intersect(prism)
  const length = part.volume() / (e * e)
  const bb = part.boundingBox()
  const out = { length, lo: bb.min[a]!, hi: bb.max[a]! }
  prism.delete()
  part.delete()
  return out
}

/** The share of a cube of side `side` centred at `p` that the solid fills (0 air, 1 material). */
export function oracleFill(wasm: ManifoldToplevel, solid: Manifold, p: Vec3, side: number): number {
  const cube = wasm.Manifold.cube([side, side, side]).translate([
    p[0] - side / 2,
    p[1] - side / 2,
    p[2] - side / 2,
  ])
  const part = solid.intersect(cube)
  const fill = part.volume() / cube.volume()
  cube.delete()
  part.delete()
  return fill
}

/** A small deterministic generator (no Math.random: same samples every run). */
export function lcg(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}
