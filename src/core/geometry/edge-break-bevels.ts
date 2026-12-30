/**
 * How each chamfer and fillet is bevelled in the design, and whether its toolpath can follow yet
 * (DF1122, RE4). The design breaks the runs of the part as it is before the edge break: where the
 * operation's loops at the height read from the operations (`edge.top`, `onZ`) give the same bevel,
 * the solid is the one built from the loops, else it is built from the runs (`run-bevels.ts`). The
 * tool of a chamfer or fillet follows the runs (RE7, RE8, DF1168, DF1299); a stepped chamfer's end
 * mill does not, and one it would cut elsewhere is not cut at all.
 * Doc: docs/architecture/geometry.md#bevels-on-the-real-edges
 *
 * Pure, headless.
 */
import { chosenRuns, onWalls, type StaleReason } from './edge-break-runs'
import { EdgeTopIndex } from './edge-top'
import {
  isLoopChamfer,
  isWallChamfer,
  type ChamferGeometry,
  type EdgeBreakEdge,
  type PartGeometryInput,
  type Vec2,
  type Vec3,
} from './model'
import { runKey, wallsBeside } from './edge-walls'
import type { PartEdge } from './part-edges'
import { bevelOf, heightAt, runShapes, stationsOf } from './run-bevels'

/**
 * Why the toolpath cannot follow a bevel: the edge is at another height, it climbs, it steps, or the
 * toolpath would also cut a part of the edge that was left out (`on`, `at`).
 */
export type UncutReason = 'height' | 'slope' | 'step' | 'more'

/** What became of one chamfer or fillet. */
export interface EdgeBreakResult {
  readonly operation: string
  /** Its bevel in the design: from the operation's loops, from `runs`, or none. */
  readonly bevel: 'loops' | 'runs' | 'none'
  /** Why it has no bevel. */
  readonly none?: StaleReason | 'steep' | 'failed'
  /** Why the plan leaves it out although the design shows it. */
  readonly uncut?: UncutReason
  /** The length the toolpath passes over in the air (mm); absent = none. */
  readonly missed?: number
  /** The length no V-bit of this angle reaches (mm); absent = none. */
  readonly steep?: number
  /** The length whose bevel cannot be made: it stays sharp and is not in `runs` (mm); absent = none. */
  readonly failed?: number
  /**
   * DF1342: the length beside walls nearer than the bevel's width: its bevel ends at them (mm);
   * absent = none.
   */
  readonly beside?: number
  /** The runs it breaks; absent = no bevel, or the part's edges could not be read. */
  readonly runs?: readonly PartEdge[]
}

/** Whether the plan makes no toolpath for it. */
export const leftOutOfPlan = (r: EdgeBreakResult): boolean =>
  r.bevel === 'none' || r.uncut !== undefined

/** Two bevels are the same within this height (mm). */
const EQUAL = 0.002
/** The operations' heights are read this far beside the edge and between places (mm): on a slope they differ by that. */
const BESIDE = 0.03
/** The toolpath may be this far off a bevel on a slope (mm, RE-H's tolerance). */
export const FOLLOWS = 0.02
/** The operations' heights are read every 0.5 mm: beside a step they are not sharp. */
const BLUR = 0.55
/** Heights this far apart (mm) are a step, not a slope read a little beside its place. */
const STEP = 0.05

/** A toolpath may bevel this much of an edge that was left out (× the bevel's width). */
const RUN_OUT = 2

const NONE: ReadonlySet<string> = new Set()

const lengthOf = (runs: readonly PartEdge[]): number => runs.reduce((n, r) => n + r.length, 0)

/** Places along a run (its share from the start). */
const SHARES = [0.02, 0.25, 0.5, 0.75, 0.98]

/** Places on a run with its height: all along it, `clear` mm off its ends. */
function heightsOn(r: PartEdge, clear: number, shares = SHARES): { p: Vec2; z: number }[] {
  const lengths = r.points
    .slice(1)
    .map((q, i) => Math.hypot(q[0] - r.points[i]![0], q[1] - r.points[i]![1]))
  const total = lengths.reduce((a, b) => a + b, 0)
  const margin = Math.min(clear, total / 2 - 1e-6)
  return shares.map((share) => {
    let s = Math.max(0, margin) + share * (total - 2 * Math.max(0, margin))
    let i = 0
    while (i + 1 < lengths.length && s > lengths[i]!) s -= lengths[i++]!
    const [a, b] = [r.points[i]!, r.points[i + 1]!]
    const f = lengths[i]! > 0 ? Math.min(1, s / lengths[i]!) : 0
    return {
      p: [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])],
      z: a[2] + f * (b[2] - a[2]),
    }
  })
}

/**
 * DF1670: whether the operations' heights lie below the run near one of its ends, where no edge of
 * the part is as low: a step is blurred there, a height that no edge has is not of this edge.
 */
function lowersAlone(r: PartEdge, index: EdgeTopIndex, runs: readonly PartEdge[]): boolean {
  return heightsOn(r, 0, [0, ...SHARES, 1]).some(({ p, z }) => {
    const low = index.at(p) ?? z
    if (z - low <= STEP) return false
    return !runs.some(
      (o) =>
        o.direction === r.direction &&
        o.points.some((q, i) => {
          const a = o.points[Math.max(0, i - 1)]!
          return Math.min(a[2], q[2]) <= low + STEP && nearSegment(p, a, q) <= 2 * BLUR
        }),
    )
  })
}

const nearSegment = (p: Vec2, a: Vec3, b: Vec3): number => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const l2 = dx * dx + dy * dy
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
  return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1])
}

/**
 * What to make of chamfer `op` on the part's `runs` before it. `failed`: its solid from the loops
 * could not be made; `lost`: the runs whose bevel cannot be made either (`runKey`).
 */
export function edgeBreakResult(
  op: ChamferGeometry,
  edge: Pick<EdgeBreakEdge, 'level' | 'at'>,
  runs: readonly PartEdge[],
  input: PartGeometryInput,
  failed: boolean,
  lost: ReadonlySet<string> = NONE,
): EdgeBreakResult {
  const operation = op.id
  const all = chosenRuns(op, edge, runs, input)
  if (all.why !== undefined) return { operation, bevel: 'none', none: all.why }
  const chosen = lost.size === 0 ? all : { runs: all.runs.filter((r) => !lost.has(runKey(r))) }
  if (chosen.runs.length === 0) return { operation, bevel: 'none', none: 'failed' }
  const gone = lengthOf(all.runs) - lengthOf(chosen.runs)
  const { width, cot, radius } = bevelOf(op)
  const walls = wallsBeside(chosen.runs, width)
  const shapes = runShapes(input)
  // the shape on slopes: how far the level bevel moved down with the edge is off it, and what is
  // out of reach
  let off = 0
  let steep = 0
  for (const r of chosen.runs) {
    const at = stationsOf(r, shapes.face(r), cot, radius !== undefined)
    steep += (r.length * at.filter((s) => !s.reach).length) / at.length
    // a fillet's tool is lifted off the round on a slope (DF714): its shape is the level one
    if (radius === undefined)
      for (const s of at) off = Math.max(off, Math.abs(width * (cot - s.g + s.across)))
  }
  // the solid of the loops has places at the ends of a side only: it cannot follow an edge that
  // changes height within one (DF1330)
  const first = shapes.face(chosen.runs[0]!)
  const steps = chosen.runs.some((r) =>
    r.points.some((p) => Math.abs(heightAt(first, [p[0], p[1]]) - p[2]) > EQUAL),
  )
  const total = lengthOf(chosen.runs)
  if (steep >= total - 1e-6) return { operation, bevel: 'none', none: 'steep' }

  const top = isLoopChamfer(op) ? op.edge.top : undefined
  const index = top === undefined ? undefined : new EdgeTopIndex(top)
  const depth = radius ?? width * cot
  const above = (r: PartEdge) =>
    heightsOn(r, index === undefined ? 0 : BLUR).map(({ p, z }) => (index?.at(p) ?? op.onZ) - z)
  let missed = 0
  let wrong = false
  for (const r of chosen.runs) {
    const h = above(r)
    const same = EQUAL + BESIDE * Math.hypot(...shapes.face(r).gradient)
    if (index !== undefined && lowersAlone(r, index, runs)) wrong = true
    if (h.every((x) => Math.abs(x) <= same)) continue
    // the bevel's lowest point stays above the edge: the tool passes in the air
    if (h.every((x) => x >= depth - EQUAL)) missed += r.length
    else wrong = true
  }
  const taken = new Set(chosen.runs.map(runKey))
  // where an edge left out falls away from a chosen one, the toolpath runs out over it a little
  const more = onWalls(op, runs).some((r) => {
    if (taken.has(runKey(r))) return false
    const n = Math.min(400, Math.ceil(r.length / 0.1))
    const shares = Array.from({ length: n }, (_, i) => (i + 0.5) / n)
    const over = heightsOn(r, 0, shares).filter(
      ({ p, z }) => (index?.at(p) ?? op.onZ) - z < depth - EQUAL,
    )
    return (over.length * r.length) / n > RUN_OUT * width
  })
  const differs: UncutReason | undefined = failed
    ? 'step'
    : wrong || missed >= total - 1e-6
      ? 'height'
      : off > FOLLOWS || steep > 0
        ? 'slope'
        : more || walls !== undefined
          ? 'more'
          : undefined
  if (differs === undefined && missed === 0 && off <= EQUAL && !steps)
    return { operation, bevel: 'loops', runs: chosen.runs }
  // RE7, DF1168, DF1299: along a general edge, a round mouth and a groove the tool follows the runs themselves, at
  // their heights
  const follows = isLoopChamfer(op) || isWallChamfer(op) || op.stepdown === undefined
  const uncut = follows ? undefined : differs
  return {
    operation,
    bevel: 'runs',
    runs: chosen.runs,
    ...(uncut === undefined ? {} : { uncut }),
    ...(missed === 0 || uncut !== undefined || follows ? {} : { missed }),
    ...(steep === 0 ? {} : { steep }),
    ...(chosen.runs.length === all.runs.length ? {} : { failed: gone }),
    ...(walls === undefined ? {} : { beside: walls.length }),
  }
}
