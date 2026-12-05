// Hardening DF198 BH3: what the setup inspector's On the machine group needs of the plan machine's
// bed hole pattern (the holes inside the travel, their columns and rows, the pitch per axis, the
// default stand-off, the usable ranges) and the setup's own stock holes, plus the match readout's
// inputs (the remembered pick first). Pure.
// Doc: docs/modes/bed-hole-pattern.md#3-pick-the-placement-from-the-holes
import {
  bedLineLabels,
  bedPatternMm,
  bedPitch,
  type BedHole,
  type BedLine,
} from '../../../../core/library/bed'
import type { Machine } from '../../../../core/library/machine'
import type { PlacementAxis } from '../../../../core/plan/placement'
import { bedMatch, defaultStandOff, type BedMatch } from '../../../../core/plan/placement-pick'
import type { Option } from '../../../../shared/result'
import type { BedPickMemory } from './plan-store'

const EPS = 1e-6

/** A hole of the stock a pick may use (an earlier setup's hole; setup frame, mm). */
export interface StockHole {
  readonly name: string
  readonly at: readonly [number, number]
}

/** The plan machine's pattern as the pick panel and the steppers use it (mm). */
export interface PlacementBed {
  /** The holes inside the travel, front row first. */
  readonly holes: readonly BedHole[]
  readonly columns: readonly BedLine[]
  readonly rows: readonly BedLine[]
  /** The pitch per axis (`bedPitch`); absent: no grid repeats along it (no steppers). */
  readonly pitch: Partial<Record<PlacementAxis, number>>
  /** The bolt head's radius. */
  readonly standOff: number
  readonly holeDiameter: number
  readonly thread: string | undefined
  /** `Machine.usableRange` per axis (from the travel's min end). */
  readonly ranges: Record<PlacementAxis, readonly [number, number]>
  readonly stockHoles: readonly StockHole[]
}

/** The pattern of `machine` for the pick; undefined without a machine, a pattern or a hole in the travel. */
export function placementBed(
  machine: Option<Machine>,
  stockHoles: readonly StockHole[] = [],
): PlacementBed | undefined {
  if (machine.isNone() || machine.unwrap().bed.isNone()) return undefined
  const m = machine.unwrap()
  const bed = m.bed.unwrap()
  const tx = m.travel.x.canonical
  const ty = m.travel.y.canonical
  const inside = (v: number, t: number) => v >= -EPS && v <= t + EPS
  const holes = m.bedHoles().filter((h) => inside(h.x, tx) && inside(h.y, ty))
  if (holes.length === 0) return undefined
  const pattern = bedPatternMm(bed)
  const px = bedPitch(pattern, 0)
  const py = bedPitch(pattern, 1)
  const { columns, rows } = bedLineLabels(holes)
  return {
    holes,
    columns,
    rows,
    pitch: { ...(px === undefined ? {} : { x: px }), ...(py === undefined ? {} : { y: py }) },
    standOff: defaultStandOff({ headDiameter: bed.bolt.headDiameter.canonical }),
    holeDiameter: bed.holeDiameter.canonical,
    thread: bed.thread.isSome() ? bed.thread.unwrap() : undefined,
    ranges: { x: m.usableRange('x'), y: m.usableRange('y') },
    stockHoles,
  }
}

/**
 * The readout's match for `placement` (bed-hole-pattern.md § 3): the remembered pick's stock
 * point and stand-off first, then the stock's holes and the default stand-off.
 */
export function placementMatch(
  bed: PlacementBed,
  placement: { readonly x?: number | undefined; readonly y?: number | undefined } | undefined,
  stock: readonly [number, number],
  memory: BedPickMemory | undefined,
): BedMatch | undefined {
  if (placement === undefined) return undefined
  return bedMatch({
    holes: bed.holes,
    placement,
    stock,
    standOffs: [
      bed.standOff,
      ...(memory?.standOff === undefined || Math.abs(memory.standOff - bed.standOff) < EPS
        ? []
        : [memory.standOff]),
    ],
    points: [
      ...(memory?.point === undefined ? [] : [memory.point]),
      ...bed.stockHoles.map((h) => h.at),
    ],
  })
}

/** The hole nearest `(x, y)` (mm). */
export function nearestHole(holes: readonly BedHole[], x: number, y: number): BedHole | undefined {
  let best: BedHole | undefined
  let d = Infinity
  for (const h of holes) {
    const e = Math.hypot(h.x - x, h.y - y)
    if (e < d - EPS) {
      best = h
      d = e
    }
  }
  return best
}

/**
 * The holes the placement matches, to mark in the Plan view (placement frame, mm): with a stock
 * hole match, every bed hole under a known stock point (the remembered one and the stock's holes);
 * with an edge match, the holes of that column (row) along the stock's edge. Both axes placed
 * only (the view draws holes then); none without a match.
 */
export function bedMarks(
  bed: PlacementBed,
  placement: { readonly x?: number | undefined; readonly y?: number | undefined } | undefined,
  stock: readonly [number, number],
  memory: BedPickMemory | undefined,
): BedHole[] {
  const px = placement?.x
  const py = placement?.y
  if (px === undefined || py === undefined) return []
  const match = placementMatch(bed, { x: px, y: py }, stock, memory)
  if (match === undefined) return []
  const tol = 0.05 + 1e-9
  if (match.hole !== undefined) {
    const points = [
      ...(memory?.point === undefined ? [] : [memory.point]),
      ...bed.stockHoles.map((h) => h.at),
    ]
    return bed.holes.filter((h) =>
      points.some(([u, v]) => Math.abs(h.x - px - u) <= tol && Math.abs(h.y - py - v) <= tol),
    )
  }
  const column = match.x?.line
  const row = match.y?.line
  const label = (h: BedHole) => /^([A-Z]+)(\d+)$/.exec(h.label)
  return bed.holes.filter((h) => {
    const m = label(h)
    if (m === null) return false
    const alongY = h.y >= py - tol && h.y <= py + stock[1] + tol
    const alongX = h.x >= px - tol && h.x <= px + stock[0] + tol
    return (m[1] === column && alongY) || (m[2] === row && alongX)
  })
}
