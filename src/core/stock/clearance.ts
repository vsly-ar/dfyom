/**
 * Holder and shank against the stock (stock model SM-9): the clearance of the parts of a tool's
 * collision envelope above its flutes – a shank wider than the cut, the collet nut, the spindle
 * body – from the material the truth holds, at a pose or along a move. The proposal's
 * `StockQuery.clearance`; read on a face's surface along the tool axis (the truth's `CutGrid`
 * of that face, or Run's column map), exact at the cell centres.
 * Doc: docs/architecture/stock-model.md#holder-and-shank-vs-stock-sm-9,
 * docs/modes/tool-holder.md#holder-against-the-stock
 *
 * Pure, headless.
 */
import type { Move, Vec3 } from '../toolpath/model'
import { Z_STEP, type CutGrid } from '../toolpath/simulate'
import type { ToolProfile } from '../toolpath/tool-profile'
import { arcSweep } from '../toolpath/stats'
import type { SetupFrame, StockQuery } from './query'

/** A part of the envelope above the flutes: a shank wider than the cut, the nut, the body. */
export type ClearancePart = 'shank' | 'nut' | 'body'

/**
 * One cylinder of the envelope checked against the stock: its radius and its Z band above the
 * tip (mm; `zTo` absent: to infinity). The cutting part (the flutes) is never one: it cuts.
 */
export interface ClearanceSegment {
  readonly part: ClearancePart
  readonly radius: number
  readonly zFrom: number
  readonly zTo?: number
}

/**
 * How far (mm) beside a part material counts as touching it: the truth is exact at cell centres
 * and a wall reads up to a cell's half diagonal off (0.18 mm at 0.25 mm), and a nut wobbles; the
 * value of the travel margin over material (`TRAVEL_MARGIN`).
 */
export const HOLDER_STOCK_MARGIN = 1

/**
 * A part touches material that rises above its bottom by more than this (mm): the truth is never
 * too deep and at most `Z_STEP` high (sloped shaped moves), so a nut level with a floor is clear.
 */
export const CLEARANCE_TOL = Z_STEP

/** Arcs are read as chords this close to them (mm); the chord's sagitta widens the parts. */
export const ARC_SAG = 0.05

/**
 * A surface along the tool axis (a `CutGrid`'s fields): per cell, centred at
 * `(ou + (i + ½)·cell, ov + (j + ½)·cell)`, the material's top `h[j·nu + i]`; the material spans
 * `[−opposite[k], h[k]]` with an opposite surface, else `[floor, h[k]]`.
 */
export interface ClearanceSurface {
  readonly h: ArrayLike<number>
  readonly nu: number
  readonly nv: number
  readonly cell: number
  readonly ou: number
  readonly ov: number
  readonly opposite?: ArrayLike<number> | undefined
}

/**
 * The highest material top among the cells whose centre lies within `r` of the segment a → b
 * (a capsule; a point when a = b); −∞ when none holds material. Each row's cells are found by
 * the capsule's exact extent along it, so the cost is the cells inside. It stops at the first
 * cell at `ceiling` or above (the face: no material is higher), so a part over uncut stock costs
 * a few rows.
 */
export function capsuleTop(
  s: ClearanceSurface,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: number,
  floor: number,
  ceiling = Number.POSITIVE_INFINITY,
): number {
  const { h, nu, nv, cell: c, ou, ov, opposite } = s
  let best = Number.NEGATIVE_INFINITY
  const dx = bx - ax
  const dy = by - ay
  const L2 = dx * dx + dy * dy
  const L = Math.sqrt(L2)
  const r2 = r * r
  const j0 = Math.max(0, Math.ceil((Math.min(ay, by) - r - ov) / c - 0.5))
  const j1 = Math.min(nv - 1, Math.floor((Math.max(ay, by) + r - ov) / c - 0.5))
  for (let j = j0; j <= j1; j++) {
    const y = ov + (j + 0.5) * c
    let lo = Number.POSITIVE_INFINITY
    let hi = Number.NEGATIVE_INFINITY
    const ea = y - ay
    if (ea * ea <= r2) {
      const w = Math.sqrt(r2 - ea * ea)
      lo = Math.min(lo, ax - w)
      hi = Math.max(hi, ax + w)
    }
    const eb = y - by
    if (eb * eb <= r2) {
      const w = Math.sqrt(r2 - eb * eb)
      lo = Math.min(lo, bx - w)
      hi = Math.max(hi, bx + w)
    }
    if (L2 > 0) {
      // the band: 0 ≤ t ≤ 1 along the segment and the distance across it ≤ r, both linear in x
      let blo = Number.NEGATIVE_INFINITY
      let bhi = Number.POSITIVE_INFINITY
      const along = ea * dy
      if (dx !== 0) {
        const p = ax + (0 - along) / dx
        const q = ax + (L2 - along) / dx
        blo = Math.max(blo, Math.min(p, q))
        bhi = Math.min(bhi, Math.max(p, q))
      } else if (along < 0 || along > L2) bhi = blo
      const across = ea * dx
      if (dy !== 0) {
        const p = ax + (across - r * L) / dy
        const q = ax + (across + r * L) / dy
        blo = Math.max(blo, Math.min(p, q))
        bhi = Math.min(bhi, Math.max(p, q))
      } else if (Math.abs(across) > r * L) bhi = blo
      if (blo < bhi) {
        lo = Math.min(lo, blo)
        hi = Math.max(hi, bhi)
      }
    }
    if (!(lo <= hi)) continue
    const i0 = Math.max(0, Math.ceil((lo - ou) / c - 0.5))
    const i1 = Math.min(nu - 1, Math.floor((hi - ou) / c - 0.5))
    const row = j * nu
    for (let i = i0; i <= i1; i++) {
      const k = row + i
      const v = h[k]!
      if (v <= best) continue
      if (v > (opposite === undefined ? floor : -opposite[k]!)) {
        best = v
        if (best >= ceiling) return best
      }
    }
  }
  return best
}

/** The worst part of the envelope in material at a pose or along a move. */
export interface ClearanceHit {
  readonly part: ClearancePart
  /** How far the material rises above the part's bottom (mm, > `CLEARANCE_TOL`). */
  readonly depth: number
  /** The part's bottom (the surface's frame, mm): the tip's lowest Z + the part's `zFrom`. */
  readonly partZ: number
  /** The material's top under the part (mm). */
  readonly material: number
  /** The tip's lowest Z along the move (mm). */
  readonly tipZ: number
}

/** What a check reads: the surface, its face level (no material above it), its floor, the margin. */
export interface ClearanceContext {
  readonly surface: ClearanceSurface
  /** The face's level: material never rises above it, so a part above it is clear (the plane rule). */
  readonly face: number
  /** The far face (material's bottom without an opposite surface). */
  readonly floor: number
  readonly margin: number
}

/**
 * The worst part of `envelope` in material along the XY polyline `path` (flat x, y pairs; one
 * point is a pose) with the tip at its lowest `tipZ`: every part is taken at the move's lowest
 * point (as the workholding check takes a move), widened by the margin and `widen` (an arc's
 * sagitta). Undefined when every part clears it.
 */
export function pathHit(
  ctx: ClearanceContext,
  path: readonly number[],
  tipZ: number,
  envelope: readonly ClearanceSegment[],
  widen = 0,
): ClearanceHit | undefined {
  let worst: ClearanceHit | undefined
  for (const seg of envelope) {
    const partZ = tipZ + seg.zFrom
    // the plane rule: a part above the face meets no material
    if (partZ >= ctx.face - CLEARANCE_TOL) continue
    const r = seg.radius + ctx.margin + widen
    let top = Number.NEGATIVE_INFINITY
    if (path.length <= 2)
      top = capsuleTop(ctx.surface, path[0]!, path[1]!, path[0]!, path[1]!, r, ctx.floor, ctx.face)
    else
      for (let k = 2; k < path.length; k += 2) {
        const t = capsuleTop(
          ctx.surface,
          path[k - 2]!,
          path[k - 1]!,
          path[k]!,
          path[k + 1]!,
          r,
          ctx.floor,
          ctx.face,
        )
        if (t > top) top = t
        if (top >= ctx.face) break
      }
    const depth = top - partZ
    if (depth > CLEARANCE_TOL && (worst === undefined || depth > worst.depth))
      worst = { part: seg.part, depth, partZ, material: top, tipZ }
  }
  return worst
}

/**
 * The worst part of `envelope` in material along move `m` from `from` (the tip; undefined: the
 * move's end is a pose), in the surface's frame (tool axis +z). Arcs and helices are read as
 * chords within `ARC_SAG`; a drilling cycle at its bottom.
 */
export function moveHit(
  ctx: ClearanceContext,
  from: Vec3 | undefined,
  m: Move,
  envelope: readonly ClearanceSegment[],
): ClearanceHit | undefined {
  if (m.kind === 'drill') return pathHit(ctx, [m.at[0], m.at[1]], m.bottom, envelope)
  if (from === undefined) return pathHit(ctx, [m.to[0], m.to[1]], m.to[2], envelope)
  const tipZ = Math.min(from[2], m.to[2])
  if (m.kind !== 'arc') return pathHit(ctx, [from[0], from[1], m.to[0], m.to[1]], tipZ, envelope)
  return pathHit(ctx, arcPath(from, m), tipZ, envelope, ARC_SAG)
}

/** An arc's XY chords within `ARC_SAG` of it, as flat x, y pairs from `from` to its end. */
export function arcPath(from: Vec3, m: Extract<Move, { kind: 'arc' }>): number[] {
  const [cx, cy] = m.center
  const R = Math.hypot(from[0] - cx, from[1] - cy)
  const sweep = arcSweep(from, m)
  const step = R <= ARC_SAG ? Math.PI : 2 * Math.acos(1 - ARC_SAG / R)
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / step))
  const a0 = Math.atan2(from[1] - cy, from[0] - cx)
  const path = [from[0], from[1]]
  for (let k = 1; k < n; k++)
    path.push(cx + R * Math.cos(a0 + (sweep * k) / n), cy + R * Math.sin(a0 + (sweep * k) / n))
  path.push(m.to[0], m.to[1])
  return path
}

/** The lowest bottom of the envelope's parts above the tip (mm); ∞ without parts. */
export function lowestPart(envelope: readonly ClearanceSegment[]): number {
  return Math.min(...envelope.map((s) => s.zFrom))
}

/**
 * The proposal's `clearance(frame, tip, envelope)` read through any `StockQuery`: the least
 * vertical room (mm) between a part of `envelope` and the material under it (within its radius +
 * `margin`) with the tip at `tip` (the frame's coordinates: z 0 at the face, negative into the
 * stock); negative: the part is that deep in material; +∞ where nothing lies under any part.
 * Undefined for a frame whose height field the query does not hold.
 */
export function clearance(
  truth: StockQuery,
  frame: SetupFrame,
  tip: Vec3,
  envelope: readonly ClearanceSegment[],
  margin = 0,
): number | undefined {
  const f = truth.heightField(frame, { mode: 'sample' })
  if (f === undefined) return undefined
  const surface = { h: f.h, nu: f.nu, nv: f.nv, cell: f.cell, ou: f.origin[0], ov: f.origin[1] }
  // the field is clamped at the far face: an emptied column reads it
  const floor = -thicknessAlong(truth, frame)
  let least = Number.POSITIVE_INFINITY
  for (const seg of envelope) {
    const top = capsuleTop(surface, tip[0], tip[1], tip[0], tip[1], seg.radius + margin, floor)
    if (top === Number.NEGATIVE_INFINITY) continue
    least = Math.min(least, tip[2] + seg.zFrom - top)
  }
  return least
}

/** The stock's extent along a face frame's tool axis (mm). */
function thicknessAlong(truth: StockQuery, frame: SetupFrame): number {
  const { length: L, width: W, thickness: T } = truth.stock
  const n = frame.n
  return Math.abs(n[0]) * L + Math.abs(n[1]) * W + Math.abs(n[2]) * T
}

/** A move of a checked sweep in material: its index among the moves and the worst part. */
export interface IndexedHit {
  readonly index: number
  readonly hit: ClearanceHit
}

/**
 * Sweeps `moves` (from `from`, the tip) into `grid` one move at a time and checks each against
 * the material before it (`moveHit`): the truth the parts meet is what the earlier moves left, so
 * a nut may follow the cut down into the cavity the same operation clears. A move whose lowest
 * part stays above the face is not read (the plane rule clears it). Returns the tip's end and the
 * hits by move index. `before` sees each move over the same material (the laser module's check).
 */
export function sweepChecked(
  grid: CutGrid,
  profile: ToolProfile,
  from: Vec3 | undefined,
  moves: readonly Move[],
  envelope: readonly ClearanceSegment[],
  ctx: Omit<ClearanceContext, 'surface'>,
  first = 0,
  before?: (from: Vec3 | undefined, move: Move, k: number) => void,
): { readonly at: Vec3 | undefined; readonly hits: IndexedHit[] } {
  const hits: IndexedHit[] = []
  const lowest = lowestPart(envelope)
  const context: ClearanceContext = { ...ctx, surface: grid }
  let at = from
  for (let k = 0; k < moves.length; k++) {
    const m = moves[k]!
    const low = m.kind === 'drill' ? m.bottom : Math.min(m.to[2], at?.[2] ?? m.to[2])
    if (low + lowest < ctx.face - CLEARANCE_TOL) {
      const hit = moveHit(context, at, m, envelope)
      if (hit !== undefined) hits.push({ index: first + k, hit })
    }
    before?.(at, m, k)
    at = grid.cut(profile, at, [m])
  }
  return { at, hits }
}
