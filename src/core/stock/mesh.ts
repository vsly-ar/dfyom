/**
 * The in-process stock's solid (cut-state C5, stock model SM-5, SM-6): the plan's toolpaths swept
 * into the truth (`simulateStock`), the as-cut stamps lowered in, meshed from the ±z height fields
 * (the Z family alone) or from the three families' interval ends (the tri-dexel). Here, not in `plan/`, so the compute worker's tasks import it without the plan modules.
 * Doc: docs/modes/cut-state.md#in-process-stock-display-c5, docs/architecture/stock-model.md#where-it-runs
 *
 * Pure, headless.
 */
import type { AppResult } from '../../shared/result'
import { faceToFace } from '../geometry/face'
import type { SimulateInput } from '../toolpath/simulate'
import type { Steps } from '../workers/steps'
import { CROSS_AXES } from './cross-sweep'
import { faceSetupFrame, type HeightField, type StockQuery } from './query'
import { simulateStock, type SnapshotCache } from './simulate-stock'
import type { ZStamp } from './z-dexel'

/** The in-process stock as a triangle mesh in the part frame (mm). */
export interface InProcessStockMesh {
  /** xyz per vertex. */
  readonly positions: Float32Array
  /** Three vertex indices per triangle, counter-clockwise seen from outside. */
  readonly indices: Uint32Array
}

const EMPTY = 1e-3

/**
 * The in-process stock's solid (C5, SM-5): `input`'s toolpaths swept into the truth at its cell
 * (`simulateStock`, resuming from `cache`'s snapshots), the stamps lowered in, then meshed.
 */
export function inProcessStock(
  input: SimulateInput,
  stamps: readonly ZStamp[],
  opts: { readonly cache?: SnapshotCache; readonly steps?: Steps } = {},
): AppResult<InProcessStockMesh> {
  return simulateStock(input, { ...opts, stamps }).map((s) => inProcessStockMesh(s.model))
}

/**
 * The solid the stock model leaves (read through `StockQuery`, the ±z face frames' height
 * fields): per cell the material from the bottom field's top
 * (part frame, the raw bottom without a cut) up to the top field's (the raw top without one); a
 * column with none left is empty. Vertices sit at the cell centres (the outermost on the stock's
 * sides), so the top and bottom surfaces are smooth height fields joined by four side walls; an
 * empty column drops its triangles (a through cut has no inner wall).
 */
export function inProcessStockMesh(q: StockQuery): InProcessStockMesh {
  if (q.families.length > 1) return triDexelMesh(q)
  const stock = q.stock
  const top = q.heightField(faceSetupFrame('+z', stock), { mode: 'sample' })
  const bottom = q.heightField(faceSetupFrame('-z', stock), { mode: 'sample' })
  const cell = q.cell
  const { length: L, width: W, thickness: T } = stock
  const nu = Math.max(2, Math.ceil(L / cell - 1e-9))
  const nv = Math.max(2, Math.ceil(W / cell - 1e-9))
  const xs = axis(nu, cell, L)
  const ys = axis(nv, cell, W)
  const n = nu * nv
  const zTop = new Float64Array(n)
  const zBottom = new Float64Array(n).fill(-T)
  if (top !== undefined && !top.raw)
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) zTop[j * nu + i] = read(top, i, j)
  if (bottom !== undefined && !bottom.raw) {
    // the bottom face frame is mirrored: read each column where the bottom map holds it
    const { m, t } = faceToFace('+z', '-z', stock)
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const x = xs[i]!
        const y = ys[j]!
        const u = m[0][0] * x + m[0][1] * y + t[0]
        const v = m[1][0] * x + m[1][1] * y + t[1]
        // SM-5: the bottom field's cells sit on the rays (its corner shifted on a width that is
        // not a whole number of cells), so a column reads its own ray from below
        const [ou, ov] = bottom.origin
        const bi = Math.min(bottom.nu - 1, Math.max(0, Math.floor((u - ou) / bottom.cell)))
        const bj = Math.min(bottom.nv - 1, Math.max(0, Math.floor((v - ov) / bottom.cell)))
        zBottom[j * nu + i] = -T - bottom.h[bj * bottom.nu + bi]!
      }
  }
  const filled = new Uint8Array(n)
  for (let k = 0; k < n; k++) filled[k] = zTop[k]! - zBottom[k]! > EMPTY ? 1 : 0
  const positions = new Float32Array(2 * n * 3)
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const k = j * nu + i
      positions.set([xs[i]!, ys[j]!, zTop[k]!], 3 * k)
      positions.set([xs[i]!, ys[j]!, zBottom[k]!], 3 * (n + k))
    }
  const tris: number[] = []
  const at = (i: number, j: number) => j * nu + i
  for (let j = 0; j + 1 < nv; j++)
    for (let i = 0; i + 1 < nu; i++) {
      const a = at(i, j)
      const b = at(i + 1, j)
      const c = at(i + 1, j + 1)
      const d = at(i, j + 1)
      if (!(filled[a] && filled[b] && filled[c] && filled[d])) continue
      tris.push(a, b, c, a, c, d) // top, seen from +z
      tris.push(n + a, n + c, n + b, n + a, n + d, n + c) // bottom, seen from −z
    }
  // the side walls, walking the border counter-clockwise seen from +z (outside on the right)
  const border: number[] = []
  for (let i = 0; i < nu; i++) border.push(at(i, 0))
  for (let j = 1; j < nv; j++) border.push(at(nu - 1, j))
  for (let i = nu - 2; i >= 0; i--) border.push(at(i, nv - 1))
  for (let j = nv - 2; j >= 0; j--) border.push(at(0, j))
  for (let s = 0; s + 1 < border.length; s++) {
    const a = border[s]!
    const b = border[s + 1]!
    if (!(filled[a] && filled[b])) continue
    tris.push(a, n + a, n + b, a, n + b, b)
  }
  return { positions, indices: Uint32Array.from(tris) }
}

/** Vertex coordinates along an axis: cell centres, the first and last on the stock's sides. */
function axis(count: number, cell: number, size: number): Float64Array {
  const out = new Float64Array(count)
  for (let i = 0; i < count; i++) out[i] = Math.min(size, (i + 0.5) * cell)
  out[0] = 0
  out[count - 1] = size
  return out
}

/** The top field's material top at display cell (i, j) (the same grid as the `+z` field). */
function read(map: HeightField, i: number, j: number): number {
  return map.h[Math.min(map.nv - 1, j) * map.nu + Math.min(map.nu - 1, i)]!
}

/** The volume a closed, outward-wound mesh encloses (mm³; the divergence theorem). Pure. */
export function meshVolume(mesh: InProcessStockMesh): number {
  const p = mesh.positions
  let v = 0
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = 3 * mesh.indices[t]!
    const b = 3 * mesh.indices[t + 1]!
    const c = 3 * mesh.indices[t + 2]!
    v +=
      p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) -
      p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) +
      p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!)
  }
  return v / 6
}

/**
 * The tri-dexel's surface (SM-6): every family draws the faces across its axis, a cell-sized
 * square at each end of each material interval, facing out of the material (the Z family the
 * floors and tops, X and Y the walls, each exactly where its rays meet them). Squares of one row
 * at the same end merge into one. Not a closed solid: the families' squares meet at cell edges.
 */
export function triDexelMesh(q: StockQuery): InProcessStockMesh {
  const { length: L, width: W, thickness: T } = q.stock
  const sizes = [L, W, T]
  const c = q.cell
  const positions: number[] = []
  const indices: number[] = []
  for (const fam of q.families) {
    const axis = fam.axis
    const a = ['x', 'y', 'z'].indexOf(axis)
    const [p, r] = CROSS_AXES[axis]
    const quad = (i0: number, i1: number, j: number, at: number, out: boolean) => {
      const p0 = i0 * c
      const p1 = Math.min(sizes[p]!, (i1 + 1) * c)
      const r0 = j * c
      const r1 = Math.min(sizes[r]!, (j + 1) * c)
      const base = positions.length / 3
      // (p, r, axis) is right-handed: counter-clockwise in (p, r) faces +axis
      const corners = out ? [p0, r0, p1, r0, p1, r1, p0, r1] : [p0, r0, p0, r1, p1, r1, p1, r0]
      for (let k = 0; k < 8; k += 2) {
        const xyz = [0, 0, 0]
        xyz[p] = corners[k]!
        xyz[r] = corners[k + 1]!
        xyz[a] = at
        positions.push(xyz[0]!, xyz[1]!, xyz[2]! - T)
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
    }
    for (let j = 0; j < fam.nv; j++) {
      // the runs open along i, by end (`out`) and level
      let open = new Map<string, Run>()
      for (let i = 0; i <= fam.nu; i++) {
        const next = new Map<string, Run>()
        if (i < fam.nu)
          for (const [enter, exit] of q.intervals(axis, i, j)) {
            const both = [
              [enter, false],
              [exit, true],
            ] as const
            for (const [at, out] of both) {
              const key = `${out ? 1 : 0}:${at}`
              next.set(key, open.get(key) ?? { i0: i, at, out })
            }
          }
        for (const [key, run] of open) if (!next.has(key)) quad(run.i0, i - 1, j, run.at, run.out)
        open = next
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }
}

/** A run of merged squares along a row: from ray `i0`, at `at` along the axis, facing out or in. */
interface Run {
  readonly i0: number
  readonly at: number
  readonly out: boolean
}
