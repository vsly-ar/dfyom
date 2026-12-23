// The part's real edges under the picker's candidates (DF1122, RE5), pure. An operation says how an
// edge is called and stored (`edge-pick.ts`), the runs read from the solid before the edge break say
// where it is: a candidate is drawn along its runs, at their height, and is not offered without one.
// What no chamfer can take is named with its reason: an edge too steep for the V-bit, one where two
// faces turned to the tool meet, the far edge of a cut that is bevelled from its own side only, a
// wall of an operation no chamfer goes with. Matching follows the core (`onWalls` in
// `geometry/edge-break-runs.ts`): the wall's owner and the direction, then the nearest loop or side.
// Doc: docs/conventions/ui.md#pick-edges-eb3, docs/architecture/geometry.md#edges-of-a-step
import { operationOfSurface } from '../../../../core/design/disabled'
import {
  adjacentStockFaces,
  faceFrame,
  oppositeDirection,
  type Direction,
} from '../../../../core/geometry/face'
import {
  applyPlacement,
  unapplyPlacement,
  type StockGeometry,
} from '../../../../core/geometry/model'
import type { PartEdge } from '../../../../core/geometry/part-edges'
import {
  faceSlope,
  vBitReaches,
  widestVBit,
  type StepEdge,
  type StepEdges,
} from '../../../../core/geometry/step-edges'
import type { Vec3 } from '../../viewport/mesh'

/** One run of an edge as a target names it (`at`): its face and the two surfaces that end it. */
export interface RunAt {
  readonly face: string
  readonly ends?: readonly [string, string]
}

/** A run as a record holds it. */
export interface RunLike {
  readonly face: string
  readonly ends?: readonly [string, string] | undefined
}

/** Whether two targets name the same run; a copy of it may run the other way. */
export const sameRun = (a: RunLike, b: RunLike): boolean =>
  a.face === b.face && [...(a.ends ?? [])].sort().join(' ') === [...(b.ends ?? [])].sort().join(' ')

const atOf = (r: PartEdge): RunAt =>
  r.ends === null ? { face: r.face } : { face: r.face, ends: [r.ends[0], r.ends[1]] }

/** The nominal line of a candidate, and which wall it stands for. */
export interface NominalEdge {
  readonly points: readonly Vec3[]
  readonly open: boolean
  /** The operation whose wall it is; `stock` for the stock's own edges. */
  readonly owner: string
  /** The direction it is bevelled from. */
  readonly direction: Direction
  /** One line of several on the operation: the runs nearest to it are its own. */
  readonly group: 'whole' | 'side' | 'wall'
  /** A stock face's side (0–3). */
  readonly stockSide?: number | undefined
  /** A side: the whole line it is a part of (an index of the same list). */
  readonly of?: number | undefined
}

/** Where a candidate really is. */
export interface EdgeOnPart {
  /** One polyline per stretch; a whole rim is one closed line. */
  readonly lines: readonly EdgeLine[]
  /** mm */
  readonly length: number
  readonly runs: readonly StepEdge[]
  /** The runs a target can name apart (`at`), each with its own lines; one when it is whole. */
  readonly parts: readonly { readonly at: RunAt; readonly runs: readonly StepEdge[] }[]
}

export interface EdgeLine {
  readonly points: readonly Vec3[]
  readonly open: boolean
}

/** A line is drawn this far over its edge, in front of the faces beside it (mm). */
const LIFT = 0.05
/** A groove's end is not its wall: a wall's runs lie on its line (mm; the line is sampled). */
const ON_WALL = 0.08
/** Two lines are the same edge within this (mm); they are drawn `LIFT` off it. */
const SAME = 0.15
/** Runs go on in each other within this (mm). */
const JOINED = 0.021

type Vec2 = readonly [number, number]

/** The place halfway along a run, in its face frame. */
function middle(r: PartEdge): Vec3 {
  const lengths = r.points
    .slice(1)
    .map((q, i) => Math.hypot(...([0, 1, 2] as const).map((k) => q[k] - r.points[i]![k])))
  let s = lengths.reduce((a, b) => a + b, 0) / 2
  let i = 0
  while (i + 1 < lengths.length && s > lengths[i]!) s -= lengths[i++]!
  const [a, b] = [r.points[i]!, r.points[i + 1]!]
  const f = lengths[i]! > 0 ? s / lengths[i]! : 0
  return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2])]
}

function toSegment(p: readonly number[], a: readonly number[], b: readonly number[]): number {
  const d = a.map((x, i) => b[i]! - x)
  const l2 = d.reduce((n, x) => n + x * x, 0)
  const along = d.reduce((n, x, i) => n + x * (p[i]! - a[i]!), 0)
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, along / l2))
  return Math.hypot(...a.map((x, i) => x + t * d[i]! - p[i]!))
}

/** The distance of a point from a polyline, in plan view or in space. */
function toLine(
  p: readonly number[],
  { points, open }: { readonly points: readonly (readonly number[])[]; readonly open: boolean },
): number {
  const n = points.length
  let least = Infinity
  for (let i = 0; i < (open ? n - 1 : n); i++)
    least = Math.min(least, toSegment(p, points[i]!, points[(i + 1) % n]!))
  return least
}

/** The runs as few polylines as they make (part frame), each lifted a hair off its faces. */
export function linesOf(runs: readonly PartEdge[], stock: StockGeometry): EdgeLine[] {
  const near = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= JOINED
  const chains: { d: Direction; points: Vec3[] }[] = []
  for (const r of runs) {
    let points: Vec3[] = [...r.points]
    for (let k = 0; k < chains.length;) {
      const c = chains[k]!
      const before = c.d === r.direction && near(c.points.at(-1)!, points[0]!)
      const after = c.d === r.direction && near(points.at(-1)!, c.points[0]!)
      // a line that closes on itself is not joined to another
      if ((!before && !after) || near(c.points[0]!, c.points.at(-1)!)) {
        k++
        continue
      }
      points = before ? [...c.points, ...points.slice(1)] : [...points, ...c.points.slice(1)]
      chains.splice(k, 1)
      k = 0
    }
    chains.push({ d: r.direction, points })
  }
  return chains.map(({ d, points }) => {
    const frame = faceFrame(d, stock)
    const closed = points.length > 3 && near(points[0]!, points.at(-1)!)
    const own = closed ? points.slice(0, -1) : points
    return {
      points: own.map((p, i) => {
        const [u, v] = airBeside(own, i, closed)
        return applyPlacement(frame, [p[0] + u * LIFT, p[1] + v * LIFT, p[2] + LIFT])
      }),
      open: !closed,
    }
  })
}

/** The unit direction into the air at a point of a line (runs have the air on their left). */
function airBeside(line: readonly Vec3[], i: number, closed: boolean): Vec2 {
  const n = line.length
  const left = (k: number): Vec2 => {
    if (!closed && (k < 0 || k >= n - 1)) return [0, 0]
    const [a, b] = [line[(k + n) % n]!, line[(k + 1) % n]!]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    return [(a[1] - b[1]) / l, (b[0] - a[0]) / l]
  }
  const [p, q] = [left(i - 1), left(i)]
  const [u, v] = [p[0] + q[0], p[1] + q[1]]
  const l = Math.hypot(u, v)
  return l < 1e-6 ? [0, 0] : [u / l, v / l]
}

const lengthOf = (runs: readonly PartEdge[]): number => runs.reduce((n, r) => n + r.length, 0)

/** A run belongs to the nearest of `lines` in plan view. */
function nearest(
  r: PartEdge,
  lines: readonly { readonly i: number; readonly flat: readonly Vec2[]; readonly open: boolean }[],
): { readonly i: number; readonly d: number } | undefined {
  const [u, v] = middle(r)
  return lines
    .map(({ i, flat, open }) => ({ i, d: toLine([u, v], { points: flat, open }) }))
    .reduce<{ i: number; d: number } | undefined>(
      (a, x) => (a === undefined || x.d < a.d ? x : a),
      undefined,
    )
}

/** Where each nominal edge is on the part, index by index; undefined where it has no edge. */
export function edgesOnPart(
  nominal: readonly NominalEdge[],
  runs: readonly StepEdge[],
  stock: StockGeometry,
): (EdgeOnPart | undefined)[] {
  const own: StepEdge[][] = nominal.map(() => [])
  const flat = nominal.map(({ points, direction }) => {
    const frame = faceFrame(direction, stock)
    return points.map((p): Vec2 => {
      const q = unapplyPlacement(frame, p)
      return [q[0], q[1]]
    })
  })
  const wholes = new Map<string, number[]>()
  const sides = new Map<number, number[]>()
  nominal.forEach((c, i) => {
    if (c.group === 'side' && c.of !== undefined) sides.set(c.of, [...(sides.get(c.of) ?? []), i])
    else if (c.group !== 'side') {
      const key = `${c.owner}|${c.direction}`
      wholes.set(key, [...(wholes.get(key) ?? []), i])
    }
  })
  const lines = (list: readonly number[]) =>
    list.map((i) => ({ i, flat: flat[i]!, open: nominal[i]!.open }))
  for (const r of runs) {
    const list = wholes.get(`${operationOfSurface(r.wall)}|${r.direction}`)
    if (list === undefined) continue
    if (nominal[list[0]!]!.stockSide !== undefined) {
      const k = adjacentStockFaces(r.direction).indexOf(r.wall)
      const i = list.find((x) => nominal[x]!.stockSide === k)
      if (i !== undefined) own[i]!.push(r)
      continue
    }
    const at = nearest(r, lines(list))
    if (at === undefined || (nominal[at.i]!.group === 'wall' && at.d > ON_WALL)) continue
    own[at.i]!.push(r)
    const side = nearest(r, lines(sides.get(at.i) ?? []))
    if (side !== undefined) own[side.i]!.push(r)
  }
  return own.map((list) => (list.length === 0 ? undefined : onPart(list, stock)))
}

export function onPart(runs: readonly StepEdge[], stock: StockGeometry): EdgeOnPart {
  const parts: { at: RunAt; runs: StepEdge[] }[] = []
  for (const r of runs) {
    const at = atOf(r)
    // runs a target cannot tell apart are picked together
    const known = parts.find((p) => sameRun(p.at, at))
    if (known === undefined) parts.push({ at, runs: [r] })
    else known.runs.push(r)
  }
  return { lines: linesOf(runs, stock), length: lengthOf(runs), runs, parts }
}

/** Why no V-bit of the included angle `angle` bevels any of the runs; undefined: it does. */
export function tooSteep(
  runs: readonly StepEdge[],
  angle: number,
): { readonly slope: number; readonly widest: number | undefined } | undefined {
  if (runs.length === 0 || runs.some((r) => vBitReaches(r, angle))) return undefined
  const widest = runs.map(widestVBit).filter((x) => x !== undefined)
  return {
    slope: Math.round(Math.min(...runs.map(faceSlope))),
    widest: widest.length === 0 ? undefined : Math.max(...widest),
  }
}

/** An edge the part has and no chamfer takes, with the reason. */
export interface RefusedEdge {
  readonly key: string
  readonly line: EdgeLine
  /** The operation whose wall it is; of a ridge the two whose faces meet there. */
  readonly owners: readonly string[]
  /**
   * `ridge`: two faces turned to the tool meet, no V-bit's side fits. `farSide`: the far edge of a
   * cut bevelled from its own side only. `noChamfer`: a wall of an operation chamfers do not go with.
   */
  readonly reason: 'ridge' | 'farSide' | 'noChamfer'
}

/**
 * The edges of the part that no candidate stands for. Edges along the tool that cut them (vertical
 * corners) are left out: they are no edges for a chamfer mill.
 * `cutFrom`: the direction each operation is cut from; undefined for one on a plane of its own.
 */
export function refusedEdges(
  edges: StepEdges,
  offered: readonly EdgeLine[],
  cutFrom: (operation: string) => Direction | undefined,
  takesChamfer: (operation: string) => boolean,
  stock: StockGeometry,
): RefusedEdge[] {
  const out: RefusedEdge[] = []
  const known: EdgeLine[] = [...offered]
  const place = (r: PartEdge): Vec3 => applyPlacement(faceFrame(r.direction, stock), middle(r))
  const add = (r: PartEdge, owners: readonly string[], reason: RefusedEdge['reason']) => {
    const p = place(r)
    if (known.some((l) => toLine(p, l) <= SAME)) return
    const [line] = linesOf([r], stock)
    known.push(line!)
    out.push({ key: `${reason}|${r.wall}|${r.face}|${out.length}`, line: line!, owners, reason })
  }
  for (const r of edges.runs) {
    const owner = operationOfSurface(r.wall)
    const from = owner === 'stock' ? undefined : cutFrom(owner)
    if (from === undefined) continue
    if (from !== r.direction && oppositeDirection(from) !== r.direction) continue
    if (!takesChamfer(owner)) add(r, [owner], 'noChamfer')
    else if (from !== r.direction) add(r, [owner], 'farSide')
  }
  for (const r of edges.ridges)
    add(r, [...new Set([operationOfSurface(r.wall), operationOfSurface(r.face)])], 'ridge')
  return out
}
