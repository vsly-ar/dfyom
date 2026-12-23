/**
 * The bevel a run already cut, for the material check of a chamfer cut again for the difference
 * (DF1314): the mark's cut stretches (DF1167) as heights per field cell, once what is surely gone
 * and once what may be.
 * Doc: docs/modes/safe-links.md#material-check-df224 (Recut units)
 */
import { placedRuns, recutUnits } from '../design/already-cut'
import type { PartDTO } from '../design/part.dto'
import type { CutStretches } from '../geometry/cut-stretches'
import type { Vec3 } from '../geometry/model'
import { REWORK_MARGIN } from '../geometry/through-depth'
import type { HeightClaim } from '../toolpath/material-check'
import { STOCK_CELL } from '../toolpath/stock-heights'
import { toWcs, zeroZ, type SetupWcs } from '../toolpath/wcs'
import { Quantity } from '../quantity/quantity'
import type { LoadedPlan } from './plan'
import { edgesCutBefore } from './cut-edges'
import type { PlanOperationInput } from './inputs'

/**
 * What a run took of a cut made again: surely gone, and perhaps; `unknown`: nothing says (a chamfer
 * whose mark has no cut edges).
 */
export type OldCut = { readonly sure: HeightClaim; readonly perhaps: HeightClaim } | 'unknown'

/** A bevel's width on its face (mm) and tan(angle / 2). */
export interface Bevel {
  readonly width: number
  readonly slope: number
}

/** From a cell's centre to its farthest corner (mm). */
export const HALF = (STOCK_CELL * Math.SQRT2) / 2
/** Two stretches that end this near each other go on in one another (mm). */
const JOINED = 0.03

/**
 * What of `input`'s chamfers a run already cut; undefined when nothing is counted as gone (a new
 * chamfer, or one cut in full again).
 */
export function recutBevel(
  plan: LoadedPlan,
  input: PlanOperationInput,
  wcs: SetupWcs,
): OldCut | undefined {
  if (input.kind !== 'chamfer') return undefined
  const credited = input.operations.filter((o) => input.materials?.has(o.id) === true)
  if (credited.length === 0) return undefined
  const part = plan.dto.design.part
  const frame = { wcs, z0: zeroZ(input.setup.zero) }
  const old: { readonly cut: CutStretches; readonly bevel: Bevel }[] = []
  for (const o of credited) {
    const known = edgesCutBefore(part, o.id)
    const bevel = bevelBefore(part, o.id)
    if (known === undefined || known === null || bevel === undefined) return 'unknown'
    old.push({ cut: known, bevel })
  }
  return bevelClaims(old, frame)
}

/** `old` bevels as cells of the field of a setup (`wcs`, its zero's Z `z0`). */
export function bevelClaims(
  old: readonly { readonly cut: CutStretches; readonly bevel: Bevel }[],
  frame: { readonly wcs: SetupWcs; readonly z0: number },
): { readonly sure: HeightClaim; readonly perhaps: HeightClaim } {
  const sure = new Cells()
  const perhaps = new Cells()
  for (const { cut, bevel } of old) stampBevel(cut, bevel, frame, sure, perhaps)
  return { sure: sure.claim(), perhaps: perhaps.claim() }
}

/** The width (mm) of chamfer `id` as the latest run cut it, and tan(angle / 2). */
function bevelBefore(part: PartDTO, id: string): Bevel | undefined {
  for (const unit of recutUnits(part)) {
    const twin = placedRuns(part.alreadyCutMarks?.[unit])[0]?.asCut.find((o) => o.id === id)
    if (twin?.kind !== 'chamfer') continue
    const width = Quantity.fromDTO(twin.width).mapOr(0, (q) => q.canonical)
    const angle = Quantity.fromDTO(twin.angle).mapOr(0, (q) => q.canonical)
    return width > 0 && angle > 0 && angle < 180
      ? { width, slope: Math.tan((angle * Math.PI) / 360) }
      : undefined
  }
  return undefined
}

/** Per cell of the field's grid the lowest height, and the surface it was cut from. */
export class Cells {
  private readonly at = new Map<number, [i: number, j: number, z: number, on: number]>()

  add(i: number, j: number, z: number, on: number): void {
    // one number per cell, for fields within 2²⁰ cells (0.5 km) of the zero
    const key = (i + 2 ** 20) * 2 ** 21 + j
    const old = this.at.get(key)
    if (old === undefined || z < old[2]) this.at.set(key, [i, j, z, on])
  }

  claim(): HeightClaim {
    const all = [...this.at.values()]
    return {
      cells: Int32Array.from(all.flatMap(([i, j]) => [i, j])),
      heights: Float64Array.from(all, (c) => c[2]),
      on: Float64Array.from(all, (c) => c[3] + REWORK_MARGIN),
    }
  }
}

/** The place of the stretches nearest a cell's centre. */
interface Nearest {
  readonly i: number
  readonly j: number
  readonly d: number
  readonly z: number
  /** The part's side of the edge (its air is on the left). */
  readonly solid: boolean
  /** Within a cell of where a stretch ends. */
  readonly atEnd: boolean
}

function stampBevel(
  cut: CutStretches,
  { width, slope }: Bevel,
  { wcs, z0 }: { readonly wcs: SetupWcs; readonly z0: number },
  sure: Cells,
  perhaps: Cells,
): void {
  const c = STOCK_CELL
  // the WCS turns the face, it never mirrors it: the air stays on the left
  const runs = cut.runs.map((r) =>
    r.map((p): Vec3 => {
      const [x, y] = toWcs([p[0], p[1]], wcs)
      return [x, y, p[2] - z0]
    }),
  )
  const ends = openEnds(runs)
  const reach = width + HALF
  const nearest = new Map<string, Nearest>()
  for (const run of runs)
    for (let k = 0; k + 1 < run.length; k++) {
      const [a, b] = [run[k]!, run[k + 1]!]
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
      const l2 = dx * dx + dy * dy
      if (l2 < 1e-18) continue
      const i1 = Math.floor((Math.max(a[0], b[0]) + reach) / c)
      const j1 = Math.floor((Math.max(a[1], b[1]) + reach) / c)
      for (let j = Math.floor((Math.min(a[1], b[1]) - reach) / c); j <= j1; j++)
        for (let i = Math.floor((Math.min(a[0], b[0]) - reach) / c); i <= i1; i++) {
          const [px, py] = [(i + 0.5) * c - a[0], (j + 0.5) * c - a[1]]
          const t = Math.max(0, Math.min(1, (px * dx + py * dy) / l2))
          const [qx, qy] = [t * dx, t * dy]
          const d = Math.hypot(px - qx, py - qy)
          if (d >= reach) continue
          const key = `${i},${j}`
          const old = nearest.get(key)
          if (old !== undefined && old.d <= d) continue
          nearest.set(key, {
            i,
            j,
            d,
            z: a[2] + t * (b[2] - a[2]),
            solid: dx * py - dy * px <= 0,
            atEnd: ends.some((e) => Math.hypot(e[0] - a[0] - qx, e[1] - a[1] - qy) < HALF),
          })
        }
    }
  for (const n of nearest.values()) {
    const height = (d: number) => n.z - (width - d) / slope
    const near = Math.max(0, n.d - HALF)
    if (near < width) perhaps.add(n.i, n.j, height(near), n.z)
    const far = n.d + HALF
    if (far < width && !n.atEnd && (n.solid || n.d <= HALF)) sure.add(n.i, n.j, height(far), n.z)
  }
}

/** The ends of `runs` that no other one goes on from. */
function openEnds(runs: readonly (readonly Vec3[])[]): Vec3[] {
  const all = runs.flatMap((r) => (r.length < 2 ? [] : [r[0]!, r.at(-1)!]))
  return all.filter(
    (p, k) =>
      !all.some((q, n) => n !== k && Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= JOINED),
  )
}
