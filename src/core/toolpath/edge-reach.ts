/**
 * How much of a chamfer's real edges a tool reaches (DF1122, RE7), and the stretches of its rings
 * that cut it. The edge's runs give the height at every place; where the tip floor of the finished
 * part lies above the tip the bevel needs, that stretch stays sharp and the rest is cut. One answer
 * per place on the edge for all rings of a chamfer, so no ring meets what another left out.
 * Doc: docs/modes/edge-chamfers.md#stretches
 */
import { closestOnChains } from '../geometry/2d/measure'
import type { Loop } from '../geometry/2d/model'
import { overlap, type Along } from '../geometry/cut-stretches'
import { EdgeTopIndex } from '../geometry/edge-top'
import type { FootSegment } from '../geometry/edge-walls'
import type { Vec2, Vec3 } from '../geometry/model'
import { FILLET_LIFT, filletToolParts, type FilletTool } from '../geometry/fillet-tool'
import { TipFloor, type TipProfile, type Triangles } from '../geometry/tip-floor'
import {
  BevelHeights,
  bevelReaches,
  climbs,
  type BevelShape,
  type RunFace,
  linesOf,
} from '../geometry/bevel-heights'
import { segClosest } from './region-rings'
import { segLength, segPoint, segReverse, segSlice, type Seg, type Seg3 } from './path'
import { maxOf, minOf, pushAll } from '../../shared/long-arrays'

/** The edges a chamfer breaks and what is around them, in its face frame (`chamferEdges`). */
export interface ChamferEdges {
  /** Its runs (`PartEdge.points`): the air on their left. */
  readonly runs: readonly (readonly Vec3[])[]
  /** Per run the face beside it (RE8). */
  readonly faces: readonly RunFace[]
  /** The finished part around them: nothing of the tool may enter it. */
  readonly part: Triangles
  /** Offcuts and slugs around them: the cutting edge may enter them, the shank may not. */
  readonly waste: Triangles
  /** DF1168, a fillet: what of `part` the tool is lifted off beside a slope; the rest is in its way. */
  readonly own?: OwnFaces
  /** DF1344: per run the feet of the walls beside it (`PartEdge.beside`); absent: none. */
  readonly beside?: readonly (readonly FootSegment[])[]
}

/** The surfaces beside a fillet's edges that belong to it: the faces it breaks and its round. */
export interface OwnFaces {
  /** Per triangle of the part the faces it goes with, a bit each. */
  readonly of: Uint32Array
  /** Per run the bit of its face. */
  readonly runs: readonly number[]
}

/** How far the tip may stand below its floor (mm): the mesh has up to 0.01 mm of its own. */
export const REACH_TOLERANCE = 0.02
/**
 * On a slope the tip is held at the floor (`held`): where that is this much of the bevel's depth higher
 * (beside a corner the tool is too wide for), the bevel is still cut, that much less deep.
 */
const SLOPED = 0.25
/** The held tip stays this far under the floor (mm): what the mesh has of its own. */
const HELD = 0.01
/** Places on the edge are this near each other (mm). */
const STEP = 0.25
/** A stretch between two sharp ones shorter than this is left sharp too (mm, RE-H). */
export const LEAST_STRETCH = 1
/** An edge that is this far off a loop is not that loop's (mm). */
const ON_EDGE = 0.05
/** DF1341: a stretch is searched this far back for room for the shank (× what it has to stand off). */
const BACK = 4
/** A gap in the edge that is no longer than this is passed at depth in the air (mm). */
const AIR_PASS = 30
/** A place out of reach that is shorter than this is the mesh's (mm). */
const NOISE = 0.02
/** Heights this near are one (mm). */
const LEVEL = 0.02

/**
 * RE8: how much wider than on level edges a cone must be to cut the bevel in one ring, its axis up to
 * `offset` into the air (`BevelHeights.stretch`).
 */
export function stretchOf(
  edges: ChamferEdges,
  shape: BevelShape,
  radius: number,
  offset: number,
): number {
  const lines = linesOf(edges.runs)
  return [...new Set(lines)].reduce((most, n) => {
    const of = <T>(all: readonly T[]) => all.filter((_, i) => lines[i] === n)
    const heights = new BevelHeights(of(edges.runs), of(edges.faces), shape, radius)
    return heights.sloped ? Math.max(most, heights.stretch(0), heights.stretch(offset)) : most
  }, 1)
}

/** Where a ring's tip runs from the edge: into the air by `offset`, `depth` below the edge. */
export interface TipStand {
  readonly offset: number
  readonly depth: number
  /** The ring's loops, and how far from its axis the tool cuts the edge itself (mm). */
  readonly rings: readonly (readonly Seg[])[]
  readonly reach: number
}

/** A tool of an edge chamfer: its flat tip, its radius, the cone's rise, and how high it cuts. */
export interface ReachTool extends TipProfile {
  readonly fluteLength: number
  /** DF1168: a fillet of `radius`, its tool, and what it leaves on the round (mm). */
  readonly fillet?: { readonly tool: FilletTool; readonly radius: number; readonly leave: number }
  /** DF1341: a V-bit that cuts in levels: its shank passes where the levels above cut. */
  readonly inLevels?: true
}

/** A stretch of a ring that is cut, with a ramp along the ring in before it and out after it. */
export interface Stretch {
  readonly segs: Seg[]
  readonly closed: boolean
  /** The connected edges it follows (`heightAt`). */
  readonly line: number
  /** Whether it starts and ends where the given run does. */
  readonly whole: readonly [boolean, boolean]
  readonly pre?: readonly Seg3[]
  readonly post?: readonly Seg3[]
}

/** Places the rings are told about beside the edges and the part. */
export interface ReachSpots {
  /** Where the edge is left on purpose (tabs, clamps): not said to be out of reach. */
  readonly left?: (p: Vec2) => boolean
  /** How much higher than the tool leaves it the design draws the part there (mm). */
  readonly slack?: (p: Vec2) => number
}

/** A part of a tool over triangles, `lift` above its tip. */
interface Floor {
  readonly floor: TipFloor
  readonly lift: number
}

/** The lowest the tip may stand over `p` for all of `floors`. */
const lowest = (floors: readonly Floor[], p: Vec2, only?: (triangle: number) => boolean): number =>
  floors.reduce((z, { floor, lift }) => floor.at(p, only, z + lift) - lift, -Infinity)

/** The heights along connected edges a ring is moved to, and whether a face beside them climbs. */
interface EdgeHeights {
  readonly sloped: boolean
  at(p: Vec2): number
}

type Reached = Along

export class EdgeReach {
  private readonly index: EdgeTopIndex
  /** The connected line of edges each run is of, and each line's heights. */
  private readonly lines: readonly number[]
  private readonly heights: ReadonlyMap<number, EdgeHeights>
  /** The tool's parts over the finished part, and its shank over offcuts. */
  private readonly solid: readonly Floor[]
  private readonly shank: Floor
  /**
   * DF1341: for the rings whose cone ends below the face (deeper than `cone`), over the finished part
   * a cone that goes on up to the face: what the levels above leave at the end of a stretch rises like
   * it, and the shank may not stand in it. DF1347: one per depth (`floors`), so that each level goes on
   * further than the one below it, which comes down where it cut. `off`: the deepest's more radius.
   */
  private readonly whole:
    | {
        readonly cone: number
        readonly off: number
        readonly deepest: number
        readonly floors: Map<number, Floor>
      }
    | undefined
  private reached: (readonly Reached[])[]
  private readonly tolerance: number
  /** The edge's highest point. */
  readonly top: number
  /** The length of the edges (mm). */
  readonly length: number
  /** How much of it stays sharp (mm). */
  sharp: number
  /** How much of `sharp` climbs too steeply for a V-bit of this angle (mm). */
  readonly steep: number

  constructor(
    private readonly edges: ChamferEdges,
    private readonly loops: readonly Loop[],
    private readonly shape: BevelShape,
    private readonly tool: ReachTool,
    private readonly stands: readonly TipStand[],
    private readonly spots: ReachSpots = {},
  ) {
    this.index = new EdgeTopIndex({ chains: edges.runs })
    this.lines = linesOf(edges.runs)
    this.heights = new Map(
      [...new Set(this.lines)].map((n) => {
        const of = <T>(all: readonly T[]) => all.filter((_, i) => this.lines[i] === n)
        const [runs, faces] = [of(edges.runs), of(edges.faces)]
        if (tool.fillet === undefined) return [n, new BevelHeights(runs, faces, shape, tool.radius)]
        // a fillet's round goes with the edge: its height is the edge's own
        const level = new EdgeTopIndex({ chains: runs })
        const sloped = faces.some((f) => climbs(f.gradient))
        return [n, { sloped, at: (p: Vec2) => level.at(p) ?? -Infinity }]
      }),
    )
    const disc = { tip: tool.radius, radius: tool.radius, rise: tool.rise }
    this.solid = this.over(edges.part)
    this.shank = { floor: new TipFloor(edges.waste, disc), lift: tool.fluteLength }
    const zs = edges.runs.flatMap((r) => r.map((p) => p[2]))
    this.top = maxOf(zs)
    this.tolerance =
      REACH_TOLERANCE +
      (tool.fillet === undefined && [...this.heights.values()].some((h) => h.sloped)
        ? SLOPED * shape.width * shape.cot
        : 0)
    const deep = maxOf(stands.map((s) => s.depth))
    const off = tool.tip + deep / tool.rise - tool.radius
    this.whole =
      tool.inLevels === true && off > 1e-6
        ? {
            cone: (tool.radius - tool.tip) * tool.rise,
            off,
            deepest: deep,
            floors: new Map(),
          }
        : undefined
    const own = this.withRoom(edges.runs.map((r, i) => this.stretchesOf(r, i, stands)))
    this.reached = withoutIslands(edges.runs, own)
    let [length, steep] = [0, 0]
    edges.runs.forEach((r, i) => {
      length += lengthOf(r).real
      steep +=
        tool.fillet === undefined ? this.steepOf(r, edges.faces[i]!) : this.tooHigh(r, i, stands)
    })
    this.length = length
    this.sharp = this.sharpNow()
    this.steep = Math.min(this.sharp, steep)
  }

  /** How much of the edges is not reached and not left on purpose (mm). */
  private sharpNow(): number {
    const { left } = this.spots
    const sharp = this.edges.runs.reduce((n, r, i) => {
      const { flat, real } = lengthOf(r)
      if (flat <= 0) return n
      const cut = this.reached[i]!.reduce((k, [a, b]) => k + b - a, 0)
      const spared = left === undefined || flat - cut < 1e-6 ? 0 : this.spared(r, i, left)
      return n + (real * Math.max(0, flat - cut - spared)) / flat
    }, 0)
    return sharp < 1e-6 ? 0 : sharp
  }

  /**
   * DF1396: the edge beside `ways` stays sharp after all: stretches of rings, as places along them,
   * that a level could not take. Told before anything is read from the stretches.
   */
  leaveSharp(ways: readonly (readonly Vec2[])[]): void {
    const off = this.edges.runs.map((): [number, number][] => [])
    for (const way of ways) {
      const own = new Map<number, { from: number; to: number; at: number }>()
      for (const p of way) {
        const at = this.index.place(p)
        if (at === undefined) continue
        const { chain, s } = at
        const last = own.get(chain)
        // past the seam of a closed edge the way goes on at its other end
        if (
          last === undefined ||
          Math.abs(s - last.at) > lengthOf(this.edges.runs[chain]!).flat / 2
        ) {
          if (last !== undefined) off[chain]!.push([last.from, last.to])
          own.set(chain, { from: s, to: s, at: s })
        } else own.set(chain, { from: Math.min(last.from, s), to: Math.max(last.to, s), at: s })
      }
      for (const [chain, x] of own) off[chain]!.push([x.from, x.to])
    }
    const kept = this.reached.map((r, i) =>
      off[i]!.reduce<readonly Reached[]>(
        (all, [from, to]) =>
          all.flatMap(([a, b]): Reached[] =>
            [[a, Math.min(b, from)] as const, [Math.max(a, to), b] as const].filter(
              ([x, y]) => y - x > NOISE,
            ),
          ),
        r,
      ),
    )
    this.reached = withoutIslands(this.edges.runs, kept)
    this.sharp = this.sharpNow()
  }

  /**
   * DF1407: the ends of each stretch the tool does not reach, and the places of `more`, from the
   * edges' lowest X and Y.
   */
  sharpPlaces(more: readonly (readonly Vec2[])[]): number[][] {
    const { runs } = this.edges
    const all = runs.flat()
    const [x0, y0] = [minOf(all.map((p) => p[0])), minOf(all.map((p) => p[1]))]
    const gaps = runs.flatMap((r, i): Vec2[][] => {
      const { flat } = lengthOf(r)
      const out: Vec2[][] = []
      let from = 0
      for (const [a, b] of [...this.reached[i]!, [flat, flat] as const]) {
        if (a - from >= LEAST_STRETCH)
          out.push([this.placeOn(r, from).q, this.placeOn(r, Math.min(a, flat)).q])
        from = Math.max(from, b)
      }
      return out
    })
    return [...gaps, ...more].map((ps) => ps.flatMap((p) => [p[0] - x0, p[1] - y0]))
  }

  /** The height beside `p` a ring of a level bevel is moved to along the edges of line `line`. */
  heightAt(p: Vec2, line: number): number {
    return this.heights.get(line)?.at(p) ?? this.top
  }

  /** The edge's own height nearest `p`, and how far off it is. */
  beside(p: Vec2): { readonly z: number; readonly d: number } | undefined {
    return this.index.place(p)
  }

  /**
   * DF1418: the height of the uncut face over `p`, beside the nearest edge, how far off that is, and how
   * much deeper than on a level face its bevel may lie there.
   */
  faceBeside(
    p: Vec2,
  ): { readonly z: number; readonly d: number; readonly deeper: number } | undefined {
    const at = this.index.place(p)
    if (at === undefined) return undefined
    const { gradient } = this.edges.faces[at.chain]!
    if (!climbs(gradient)) return { z: at.z, d: at.d, deeper: 0 }
    const { q } = this.placeOn(this.edges.runs[at.chain]!, at.s)
    const up = gradient[0] * (p[0] - q[0]) + gradient[1] * (p[1] - q[1])
    return { z: at.z + up, d: at.d, deeper: Math.hypot(...gradient) * this.shape.width }
  }

  /** The connected edges run `i` is of. */
  lineOf(i: number): number {
    return this.lines[i]!
  }

  /** RE8: whether the face beside line `line` climbs. */
  sloped(line: number): boolean {
    return this.heights.get(line)?.sloped === true
  }

  /** The parts of the tool over `triangles`. */
  private over(triangles: Triangles): Floor[] {
    const { fillet } = this.tool
    const parts =
      fillet === undefined
        ? [{ profile: this.tool, lift: 0 }]
        : filletToolParts(fillet.tool, fillet.radius)
    const first = new TipFloor(triangles, parts[0]!.profile)
    return parts.map(({ profile, lift }, i) => ({
      floor: i === 0 ? first : new TipFloor(triangles, profile, first),
      lift,
    }))
  }

  /** RE8: the tip over `p` no lower than the part allows; offcuts do not hold it. */
  held(p: Vec2, z: number): number {
    const { fillet } = this.tool
    // a fillet's profiles have the mesh's own in them
    const under = fillet === undefined ? HELD : -fillet.leave
    return Math.max(z, lowest(this.solid, p) - under - (this.spots.slack?.(p) ?? 0))
  }

  /** RE8: how deep the tool goes into an offcut with its tip over `p` at `z` (mm). */
  intoWaste(p: Vec2, z: number): number {
    if (this.edges.waste.length === 0) return 0
    this.offcut ??= this.over(this.edges.waste)
    return Math.max(0, lowest(this.offcut, p) - z)
  }

  private offcut: Floor[] | undefined

  /**
   * RE8: how far the tool may run out past a corner along `way` (from the corner on), `depth` below
   * the edge, until it goes into an offcut, or deeper than at the corner (mm).
   */
  runOut(way: Seg, depth: number): number {
    const length = segLength(way)
    if (this.edges.waste.length === 0) return length
    const place = this.index.place(segPoint(way, 0))
    if (place === undefined) return length
    const line = this.lines[place.chain]!
    const n = Math.max(1, Math.ceil(length / STEP))
    const into = (p: Vec2) => this.intoWaste(p, this.heightAt(p, line) - depth)
    const most = into(segPoint(way, 0)) + REACH_TOLERANCE
    for (let k = 1; k <= n; k++) {
      if (into(segPoint(way, k / n)) > most) return (length * (k - 1)) / n
    }
    return length
  }

  /** The length of a run that climbs too steeply for the V-bit. */
  private steepOf(run: readonly Vec3[], face: RunFace): number {
    return run.slice(1).reduce((n, b, k) => {
      const a = run[k]!
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (
        l < 1e-9 ||
        bevelReaches(face.gradient, [(b[0] - a[0]) / l, (b[1] - a[1]) / l], this.shape.cot)
      )
        return n
      return n + Math.hypot(l, b[2] - a[2])
    }, 0)
  }

  /**
   * Whether the tip may stand over `p` at `z`, beside line `line` of edges, on a ring `depth` below
   * them. DF1168: a fillet's tool is lifted off the slope itself, and a ball off anything where that
   * leaves next to nothing on the round (its lowest rings over a floor).
   */
  private allowed(p: Vec2, z: number, line: number | undefined, depth?: number): boolean {
    const floor = this.floorAt(p)
    const room = this.tolerance + (this.spots.slack?.(p) ?? 0)
    if (floor <= z + room) return true
    const { fillet } = this.tool
    if (fillet === undefined || line === undefined) return false
    const up = this.sloped(line) ? this.liftedTo(p, line) : z
    if (up > z + this.mostLift + room) return false
    const over = floor - Math.max(z, up)
    if (over <= room) return true
    if (fillet.tool.shape !== 'ball' || depth === undefined) return false
    // the ball's centre is `rho` from the round's; straight up from there it goes away from it
    const rho = fillet.radius + fillet.tool.diameter / 2
    return rho ** 2 + over ** 2 + 2 * over * (rho - depth) <= (rho + FILLET_LIFT) ** 2
  }

  /** DF1168: whether the way over `at` (tip places) has to be lifted off something. */
  lifts(at: () => readonly Vec3[]): boolean {
    return (
      this.tool.fillet?.tool.shape === 'ball' &&
      at().some((p) => this.held([p[0], p[1]], p[2]) > p[2] + this.tolerance)
    )
  }

  /** How much higher than on a level face a fillet's tool may stand (mm). */
  private get mostLift(): number {
    return this.tool.fillet?.tool.shape === 'rounding' ? FILLET_LIFT : Infinity
  }

  /** The lowest a fillet's tip may stand over `p` for the faces that line `line` breaks. */
  private liftedTo(p: Vec2, line: number): number {
    const { own } = this.edges
    if (own === undefined) return -Infinity
    const mask = own.runs.reduce((m, bit, i) => (this.lines[i] === line ? m | bit : m), 0)
    return lowest(this.solid, p, (t) => (own.of[t]! & mask) !== 0)
  }

  /** The length of a run where the slope would lift a corner rounding end mill too far (mm). */
  private tooHigh(run: readonly Vec3[], i0: number, stands: readonly TipStand[]): number {
    const line = this.lines[i0]!
    if (this.mostLift === Infinity || !this.sloped(line)) return 0
    let out = 0
    for (let i = 0; i + 1 < run.length; i++) {
      const [a, b] = [run[i]!, run[i + 1]!]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (l < 1e-9) continue
      const n = Math.max(1, Math.ceil(l / STEP))
      for (let k = 0; k < n; k++) {
        const u = (k + 0.5) / n
        const [x, y] = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]
        const z = a[2] + (b[2] - a[2]) * u
        const high = stands.some(({ offset, depth }) => {
          const p: Vec2 = [x - ((b[1] - a[1]) / l) * offset, y + ((b[0] - a[0]) / l) * offset]
          return this.liftedTo(p, line) > z - depth + this.mostLift + this.tolerance
        })
        if (high) out += Math.hypot(l, b[2] - a[2]) / n
      }
    }
    return out
  }

  /** The lowest the tip may stand over `p`. */
  floorAt(p: Vec2): number {
    return Math.max(lowest(this.solid, p), lowest([this.shank], p))
  }

  /** DF1341: the lowest the tip of a ring `depth` deep may stand over `p` for its shank. */
  private shankFloor(p: Vec2, depth: number): number {
    const { whole, tool } = this
    if (whole === undefined || depth <= whole.cone + 1e-6) return -Infinity
    let floor = whole.floors.get(depth)
    if (floor === undefined) {
      const profile = { ...tool, radius: tool.tip + depth / tool.rise }
      floor = { floor: new TipFloor(this.edges.part, profile), lift: 0 }
      whole.floors.set(depth, floor)
    }
    return lowest([floor], p)
  }

  /**
   * DF1341: `own` ended so far before a sharp stretch that the shank of the deep rings stands clear
   * of what the levels above leave there.
   */
  private withRoom(own: readonly Reached[][]): Reached[][] {
    const { whole } = this
    if (whole === undefined) return [...own]
    const { runs } = this.edges
    const flats = runs.map((r) => lengthOf(r).flat)
    const deep = this.stands.filter((s) => s.depth > whole.cone + 1e-6)
    return own.map((all, i) => {
      const blocked = (s: number): boolean => {
        const at = this.placeOn(runs[i]!, s)
        return deep.some((x) => {
          const free = (p: Vec2) => this.shankFloor(p, x.depth) <= at.z - x.depth + this.tolerance
          if (free([at.q[0] + at.air[0] * x.offset, at.q[1] + at.air[1] * x.offset])) return false
          const near = nearestOf(x.rings, at.q)
          return near === undefined || near.d > x.reach || !free(near.p)
        })
      }
      const room = (from: number, way: 1 | -1, most: number): number => {
        const last = Math.min(BACK * whole.off, most)
        let back = 0
        while (back < last && blocked(from + way * back)) back = Math.min(last, back + FADE_STEP)
        return back
      }
      return all.flatMap(([a, b]): Reached[] => {
        const first = a < 1e-6 && this.goesOn(own, i, 0) ? a : a + room(a, 1, b - a)
        const last = b > flats[i]! - 1e-6 && this.goesOn(own, i, 1) ? b : b - room(b, -1, b - a)
        return last - first > 1e-6 ? [[first, last]] : []
      })
    })
  }

  /** Whether a stretch that reaches the end `end` of run `i` goes on into another run there. */
  private goesOn(own: readonly (readonly Reached[])[], i: number, end: 0 | 1): boolean {
    const { runs } = this.edges
    const p = runs[i]!.at(end === 0 ? 0 : -1)!
    return runs.some((r, j) => {
      const x = own[j]!
      return end === 1
        ? meet(p, r[0]!) && x[0] !== undefined && x[0][0] < 1e-6
        : meet(r.at(-1)!, p) && x.length > 0 && x.at(-1)![1] > lengthOf(r).flat - 1e-6
    })
  }

  /** DF1341: where the stretches end (plan view), when a shank needs the room the levels cut there. */
  ends(): Vec2[] {
    if (this.whole === undefined) return []
    return this.edges.runs.flatMap((r, i) => {
      const { flat } = lengthOf(r)
      return this.reached[i]!.flatMap(([a, b]) => [
        ...(a < 1e-6 && this.goesOn(this.reached, i, 0) ? [] : [this.placeOn(r, a).q]),
        ...(b > flat - 1e-6 && this.goesOn(this.reached, i, 1) ? [] : [this.placeOn(r, b).q]),
      ])
    })
  }

  /** The place `s` along a run (plan view): on its loop, the way into the air, its height. */
  private placeOn(run: readonly Vec3[], s: number): { q: Vec2; air: Vec2; z: number } {
    let left = s
    for (let i = 0; ; i++) {
      const [a, b] = [run[i]!, run[i + 1]!]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (i + 2 < run.length && (l < 1e-9 || left > l)) {
        left -= l
        continue
      }
      const u = l < 1e-9 ? 0 : Math.min(1, left / l)
      const c: Vec2 = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]
      const on = closestOnChains(this.loops, c)
      return {
        q: on !== undefined && on.distance < ON_EDGE ? on.point : c,
        air: l < 1e-9 ? [0, 0] : [-(b[1] - a[1]) / l, (b[0] - a[0]) / l],
        z: a[2] + (b[2] - a[2]) * u,
      }
    }
  }

  /** DF1167: per run the stretches the tool reaches; none beside a slope with `level`. */
  stretches(level = false): (readonly Along[])[] {
    return this.reached.map((r, i) => (level && this.sloped(this.lines[i]!) ? [] : r))
  }

  /**
   * DF1167: per run the stretches that were cut: where the tool stood beside the edge on every ring
   * (`done`: whether it cut the `k`th at `p`), but not at the places `left`. None beside a slope.
   */
  cutAlong(done: (k: number, p: Vec2) => boolean, left: (p: Vec2) => boolean): Along[][] {
    return this.stretches(true).map((reached, i) => {
      const run = this.edges.runs[i]!
      const out: [number, number][] = []
      let from = 0
      for (let j = 0; reached.length > 0 && j + 1 < run.length; j++) {
        const [a, b] = [run[j]!, run[j + 1]!]
        const l = Math.hypot(b[0] - a[0], b[1] - a[1])
        if (l < 1e-9) continue
        const air: Vec2 = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]
        const cut = (s: number): boolean => {
          const u = (s - from) / l
          const c: Vec2 = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]
          const on = closestOnChains(this.loops, c)
          const q = on !== undefined && on.distance < ON_EDGE ? on.point : c
          if (left(q)) return false
          return this.stands.every((x, k) => {
            if (done(k, [q[0] + air[0] * x.offset, q[1] + air[1] * x.offset])) return true
            const near = nearestOf(x.rings, q)
            return near !== undefined && near.d <= x.reach && done(k, near.p)
          })
        }
        for (const [p, q] of overlap(reached, [[from, from + l]])) {
          const n = Math.max(1, Math.ceil((q - p) / STEP))
          let before = cut(p)
          for (let k = 1; k <= n; k++) {
            const now = cut(p + ((q - p) * k) / n)
            if (before && now) {
              const [x, y] = [p + ((q - p) * (k - 1)) / n, p + ((q - p) * k) / n]
              const last = out.at(-1)
              if (last !== undefined && x - last[1] < 1e-6) last[1] = y
              else out.push([x, y])
            }
            before = now
          }
        }
        from += l
      }
      return out
    })
  }

  /** How much of run `i` is out of reach where it is left on purpose (plan view, mm). */
  private spared(run: readonly Vec3[], i: number, left: (p: Vec2) => boolean): number {
    let [from, out] = [0, 0]
    for (let k = 0; k + 1 < run.length; k++) {
      const [a, b] = [run[k]!, run[k + 1]!]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      const n = Math.max(1, Math.ceil(l / FADE_STEP))
      for (let j = 0; j < n; j++) {
        const u = (j + 0.5) / n
        const s = from + l * u
        if (this.reached[i]!.some(([x, y]) => s >= x && s <= y)) continue
        if (left([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u])) out += l / n
      }
      from += l
    }
    return out
  }

  /** The reached stretches of a run, by the length along it. */
  private stretchesOf(run: readonly Vec3[], i0: number, stands: readonly TipStand[]): Reached[] {
    const out: [number, number][] = []
    const line = this.lines[i0]!
    const sloped = this.sloped(line)
    let from = 0
    let open: number | undefined
    for (let i = 0; i + 1 < run.length; i++) {
      const [a, b] = [run[i]!, run[i + 1]!]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (l < 1e-9) continue
      const air: Vec2 = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]
      const along: Vec2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
      const steep =
        this.tool.fillet === undefined &&
        !bevelReaches(this.edges.faces[i0]!.gradient, along, this.shape.cot)
      const ok = (u: number): boolean => {
        if (steep) return false
        const c: Vec2 = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]
        // an arc's points are on it, its chords are not
        const on = closestOnChains(this.loops, c)
        const q = on !== undefined && on.distance < ON_EDGE ? on.point : c
        const z = a[2] + (b[2] - a[2]) * u
        return stands.every((s) => {
          const free = (p: Vec2) =>
            this.allowed(p, (sloped ? this.heightAt(p, line) : z) - s.depth, line, s.depth)
          if (free([q[0] + air[0] * s.offset, q[1] + air[1] * s.offset])) return true
          // in an inside corner the ring turns before it is beside the edge, and still cuts it
          const near = nearestOf(s.rings, q)
          return (
            near !== undefined &&
            near.d <= s.reach + (this.tool.fillet === undefined ? 0 : REACH_TOLERANCE) &&
            free(near.p)
          )
        })
      }
      const n = Math.max(1, Math.ceil(l / STEP))
      let before = ok(0)
      if (before) open ??= from
      else if (open !== undefined) {
        out.push([open, from])
        open = undefined
      }
      for (let k = 1; k <= n; k++) {
        const now = ok(k / n)
        if (now === before) continue
        const at = from + l * changeOf(ok, (k - 1) / n, k / n, before)
        if (now) open = at
        else {
          out.push([open!, at])
          open = undefined
        }
        before = now
      }
      from += l
    }
    if (open !== undefined) out.push([open, from])
    return out.reduce<[number, number][]>((all, [a, b]) => {
      const last = all.at(-1)
      const end = from - b < NOISE ? from : b
      if (last !== undefined && a - last[1] < NOISE) last[1] = end
      else all.push([a < NOISE ? 0 : a, end])
      return all
    }, [])
  }

  /** Whether the loop is one of the edges (of line `line`) at the place nearest `p`. */
  private besideEdge(p: Vec2, line?: number): boolean {
    const on = closestOnChains(this.loops, p)
    const there = on === undefined ? undefined : this.index.place(on.point)
    if (there === undefined) return true
    return there.d <= ON_EDGE && (line === undefined || this.lines[there.chain] === line)
  }

  /** What a ring's tip does over `p`, `depth` below the edge: cut it, pass in the air, or keep off. */
  private stateAt(p: Vec2, depth: number): State {
    const place = this.index.place(p)
    if (place === undefined) return 'off'
    const line = this.lines[place.chain]!
    if (
      !this.allowed(p, (this.sloped(line) ? this.heightAt(p, line) : place.z) - depth, line, depth)
    )
      return 'off'
    if (!this.besideEdge(p)) return `air ${line}`
    return this.reached[place.chain]!.some(([a, b]) => place.s >= a - 1e-6 && place.s <= b + 1e-6)
      ? `cut ${line}`
      : 'off'
  }

  /**
   * Whether the tip may go straight from `a` to `b`, `depth` below the edges of line `line`. Beside a
   * slope it is held at the floor on its way: only what stands over the edge is in its way.
   */
  clear(a: Vec2, b: Vec2, depth: number, line: number): boolean {
    const sloped = this.sloped(line)
    const z = this.heightAt(b, line) - depth
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP))
    for (let i = 0; i <= n; i++) {
      const p: Vec2 = [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]
      if (!this.allowed(p, sloped ? this.heightAt(p, line) : z, line, depth)) return false
    }
    return true
  }

  /** Whether the lift in a corner from `crease`, `depth` below the edge, up to `top` keeps off. */
  liftClear(crease: Vec2, top: Vec2, depth: number): boolean {
    const place = this.index.place(crease)
    const line = place === undefined ? undefined : this.lines[place.chain]!
    const z =
      line === undefined ? this.top : this.sloped(line) ? this.heightAt(crease, line) : place!.z
    const n = Math.max(1, Math.ceil(Math.hypot(top[0] - crease[0], top[1] - crease[1]) / FADE_STEP))
    return Array.from({ length: n + 1 }, (_, i) => i / n).every((u) =>
      this.allowed(
        [crease[0] + (top[0] - crease[0]) * u, crease[1] + (top[1] - crease[1]) * u],
        z - depth * (1 - u),
        line,
      ),
    )
  }

  /**
   * Whether a ramp beside line `line` (its heights from an edge at `onZ`) keeps off the part. The
   * design draws the ramps of single sides in steps, `slack` mm off the smooth one.
   */
  rampClear(ramp: readonly Seg3[], onZ: number, line: number, slack: number): boolean {
    return ramp.every((x) => {
      const n = Math.max(1, Math.ceil(segLength(x.seg) / STEP))
      return Array.from({ length: n + 1 }, (_, i) => i / n).every((u) => {
        const p = segPoint(x.seg, u)
        const z = x.z0 + (x.z1 - x.z0) * u + this.heightAt(p, line) - onZ
        return this.allowed(p, z + slack, line)
      })
    })
  }

  /**
   * The stretches of the run `segs` that are cut, `depth` below the edge. `fade`: where one ends at
   * something it may not enter, the tool goes on along the ring as high as the tip floor asks, up to
   * the face, so the bevel fades out. `airEnds`: whether the run starts and ends with a run-out past a
   * convex corner, which is kept though the nearest edge there is the next side's (DF1343).
   */
  split(
    segs: readonly Seg[],
    closed: boolean,
    depth: number,
    fade: boolean,
    onZ: number,
    airEnds: readonly [boolean, boolean] = [false, false],
  ): Stretch[] {
    type Piece = { readonly seg: Seg; readonly state: State }
    const pieces: Piece[] = segs.flatMap((s) => {
      const state = (u: number) => this.stateAt(segPoint(s, u), depth)
      const n = Math.max(2, Math.ceil(segLength(s) / STEP))
      const us = [0]
      const states: Piece['state'][] = [state(0)]
      for (let k = 1; k <= n; k++) {
        const before = states.at(-1)!
        const now = state(k / n)
        if (now === before) continue
        // the place itself on the side that is not off: a hair further the tool may meet a whole wall
        us.push(
          before === 'off'
            ? changeOf((u) => state(u) !== 'off', (k - 1) / n, k / n, false)
            : changeOf((u) => state(u) === before, (k - 1) / n, k / n, true),
        )
        states.push(now)
      }
      us.push(1)
      return states.flatMap((x, i): Piece[] =>
        us[i + 1]! - us[i]! < 1e-9
          ? []
          : [{ seg: states.length === 1 ? s : segSlice(s, us[i]!, us[i + 1]!), state: x }],
      )
    })
    const only = pieces[0]?.state
    if (only === undefined) return []
    if (isCut(only) && pieces.every((p) => p.state === only))
      return [{ segs: [...segs], closed, line: lineOf(only), whole: [true, true] }]
    // one group per state; a closed ring from a change, so none goes round its start
    const first = pieces.findIndex((p, i) => p.state !== pieces.at(i - 1)!.state)
    const order = closed && first > 0 ? [...pieces.slice(first), ...pieces.slice(0, first)] : pieces
    const groups: { state: Piece['state']; segs: Seg[] }[] = []
    for (const p of order) {
      const last = groups.at(-1)
      if (last?.state === p.state) last.segs.push(p.seg)
      else groups.push({ state: p.state, segs: [p.seg] })
    }
    const n = groups.length
    const beside = (i: number, k: 1 | -1) => (closed ? groups[(i + k + n) % n] : groups[i + k])
    groups.forEach((g, i) => {
      const x = beside(i, -1)?.state
      if (g.state !== 'off' || x === undefined || !isCut(x)) return
      if (!isCut(beside(i, 1)?.state ?? 'off')) return
      if (g.segs.reduce((l, q) => l + segLength(q), 0) < NOISE) g.state = x
    })
    // a short gap in the edge at one height is passed at depth: no lift
    const kept = groups.map((g, i): number | undefined => {
      if (isCut(g.state)) return lineOf(g.state)
      if (g.state === 'off' || n === 1) return undefined
      const inner = [i === 0 && airEnds[0] ? 1 : 0, i === n - 1 && airEnds[1] ? -1 : 0]
        .map((k) => (k === 0 || closed ? undefined : groups[i + k]!.state))
        .find((s) => s !== undefined && isCut(s))
      if (inner !== undefined) return lineOf(inner)
      const [x, y] = [beside(i, -1)?.state, beside(i, 1)?.state]
      if (x === undefined || y === undefined || !isCut(x) || !isCut(y)) return undefined
      if (g.segs.reduce((l, q) => l + segLength(q), 0) > AIR_PASS) return undefined
      const [from, to] = [segPoint(g.segs[0]!, 0), segPoint(g.segs.at(-1)!, 1)]
      const [z0, z1] = [this.heightAt(from, lineOf(x)), this.heightAt(to, lineOf(y))]
      return Math.abs(z0 - z1) <= LEVEL ? lineOf(x) : undefined
    })
    // whether the tool goes on at depth from group `i` to the next
    const goesOn = (i: number): boolean => {
      const [x, y] = [kept[i], kept[(i + 1) % n]]
      if (x === undefined || y === undefined) return false
      if (x === y) return true
      const p = segPoint(groups[i]!.segs.at(-1)!, 1)
      return Math.abs(this.heightAt(p, x) - this.heightAt(p, y)) <= LEVEL
    }
    const breaks = closed ? groups.findIndex((_, i) => !goesOn(i)) : n - 1
    if (breaks < 0) return [{ segs: [...segs], closed, line: kept[0]!, whole: [true, true] }]
    const out: { first: number; last: number; line: number; segs: Seg[] }[] = []
    for (let k = 0; k < n; k++) {
      const i = (breaks + 1 + k) % n
      const line = kept[i]
      if (line === undefined) continue
      const last = out.at(-1)
      if (last !== undefined && k > 0 && last.last === (i - 1 + n) % n && goesOn(last.last)) {
        pushAll(last.segs, groups[i]!.segs)
        last.last = i
      } else out.push({ first: i, last: i, line, segs: [...groups[i]!.segs] })
    }
    return out.map((r) => {
      const before = beside(r.first, -1)
      const after = beside(r.last, 1)
      const post = fade && after?.state === 'off' ? this.fade(after.segs, depth, onZ, r.line) : []
      const back = [...(before?.segs ?? [])].reverse().map(segReverse)
      const pre = fade && before?.state === 'off' ? this.fade(back, depth, onZ, r.line) : []
      return {
        segs: r.segs,
        closed: false,
        line: r.line,
        whole: [!closed && r.first === 0, !closed && r.last === n - 1],
        ...(pre.length === 0
          ? {}
          : { pre: pre.reverse().map((x) => ({ seg: segReverse(x.seg), z0: x.z1, z1: x.z0 })) }),
        ...(post.length === 0 ? {} : { post }),
      }
    })
  }

  /** The way out along `segs` at the tip floor, until the tip is at the edge. */
  private fade(segs: readonly Seg[], depth: number, onZ: number, line: number): Seg3[] {
    const out: Seg3[] = []
    let z = onZ - depth
    let went = 0
    // DF1347: a level goes on further than the one below it, whose shank comes down there
    const { whole } = this
    const most =
      whole === undefined
        ? FADE_MOST * depth
        : FADE_MOST * whole.deepest + FADE_AHEAD * (whole.deepest - depth)
    // the last piece: where on its segment it starts
    let from = 0
    for (const s of segs) {
      const l = segLength(s)
      const n = Math.max(1, Math.ceil(l / FADE_STEP))
      for (let k = 1; k <= n; k++) {
        const p = segPoint(s, k / n)
        const least = Math.max(this.floorAt(p), this.shankFloor(p, depth))
        const up = Math.max(z, least - this.heightAt(p, line) + onZ)
        // past the end of the edge there is nothing to fade beside. In levels the tool goes on at
        // depth beside it as far as it may: a deeper ring's shank passes there next (DF1341)
        if (z <= onZ - depth && up <= z && !(this.tool.inLevels && this.besideEdge(p, line)))
          return out
        went += l / n
        // a wall over the cone: nothing more to cut beside it
        if (up > onZ || (up - z) * n > 2 * l || went > most) return out
        const last = out.at(-1)
        const steady =
          k > 1 && last !== undefined && Math.abs(last.z1 - last.z0) < 1e-6 && up - z < 1e-6
        if (steady) out.pop()
        else from = (k - 1) / n
        out.push({ seg: segSlice(s, from, k / n), z0: steady ? last.z0 : z, z1: up })
        z = up
      }
    }
    return out
  }
}

/** `off`, or `cut` or `air` with the line of edges beside it. */
type State = 'off' | `${'cut' | 'air'} ${number}`
const isCut = (s: State): boolean => s.startsWith('cut')
const lineOf = (s: State): number => Number(s.slice(4))

/** The point of `rings` nearest `p`. */
function nearestOf(
  rings: readonly (readonly Seg[])[],
  p: Vec2,
): { readonly p: Vec2; readonly d: number } | undefined {
  let best: { p: Vec2; d: number } | undefined
  for (const s of rings.flat()) {
    const q = segPoint(s, segClosest(s, p))
    const d = Math.hypot(q[0] - p[0], q[1] - p[1])
    if (best === undefined || d < best.d) best = { p: q, d }
  }
  return best
}

/** Whether two ends of runs are one point. */
const meet = (a: Vec3, b: Vec3): boolean =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= LEVEL

/** The steps of a fade, and its longest way (× the bevel's depth). */
const FADE_STEP = 0.1
const FADE_MOST = 4
/** In levels, how much longer per mm a level lies above the deepest. */
const FADE_AHEAD = 2

/** Where in `lo`…`hi` `ok` stops being `now`. */
function changeOf(ok: (u: number) => boolean, lo: number, hi: number, now: boolean): number {
  let [a, b] = [lo, hi]
  for (let i = 0; i < 24 && b - a > 1e-6; i++) {
    const m = (a + b) / 2
    if (ok(m) === now) a = m
    else b = m
  }
  return now ? a : b
}

/** A run's length in plan view and along its slope. */
function lengthOf(run: readonly Vec3[]): { flat: number; real: number } {
  let [flat, real] = [0, 0]
  for (let i = 0; i + 1 < run.length; i++) {
    const [a, b] = [run[i]!, run[i + 1]!]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1])
    flat += l
    real += Math.hypot(l, b[2] - a[2])
  }
  return { flat, real }
}

/**
 * `own` without the reached stretches under `LEAST_STRETCH` that lie between sharp ones, across the
 * ends of runs that go on into each other.
 */
function withoutIslands(
  runs: readonly (readonly Vec3[])[],
  own: readonly (readonly Reached[])[],
): (readonly Reached[])[] {
  const flats = runs.map((r) => lengthOf(r).flat)
  if (own.every((x, i) => x.length === 1 && x[0]![1] - x[0]![0] >= flats[i]! - 1e-6))
    return [...own]
  const next = runs.map((r) => runs.findIndex((x) => meet(r.at(-1)!, x[0]!)))
  const at = (i: number, end: 0 | 1): number => {
    const x = own[i]!
    const edge = end === 0 ? x[0] : x.at(-1)
    return edge !== undefined && Math.abs(edge[end] - (end === 0 ? 0 : flats[i]!)) < 1e-6
      ? edge[1] - edge[0]
      : 0
  }
  /** How far the reach goes on from the end of run `i` through whole runs (at most the least). */
  const on = (i: number, way: 1 | -1): number => {
    let total = 0
    let k = i
    for (let n = 0; n < runs.length && total < LEAST_STRETCH; n++) {
      const j = way === 1 ? next[k]! : next.indexOf(k)
      if (j < 0) return total
      const l = at(j, way === 1 ? 0 : 1)
      total += l
      if (l < flats[j]! - 1e-6) return total
      k = j
    }
    return total
  }
  return own.map((x, i) =>
    x.filter(([a, b]) => {
      const before = a < 1e-6 ? on(i, -1) : 0
      const after = b > flats[i]! - 1e-6 ? on(i, 1) : 0
      return b - a + before + after >= LEAST_STRETCH
    }),
  )
}
