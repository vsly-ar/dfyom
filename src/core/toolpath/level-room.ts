/**
 * The room the levels of a bevel leave the body of the V-bit (DF1396). A bevel wider than the
 * cutting edge is cut in levels, and above its cone a deep level passes where the levels above cut.
 * Here the rings cut a field of the bevel's own metal in the order they run, read as the material
 * check reads the stock, so a ring that would put the body into metal the levels above left is found
 * while the path is made, and ends sooner. The check itself is not asked and not changed: it judges
 * the finished program against the whole stock.
 * Doc: docs/modes/edge-chamfers.md#room-in-levels
 *
 * Pure, headless, float64.
 */
import { TipFloor } from '../geometry/tip-floor'
import type { Vec2, Vec3 } from '../geometry/model'
import { maxOf, minOf } from '../../shared/long-arrays'
import type { ChamferEdges } from './edge-reach'
import { cuttingHeight, FOOTPRINT_INSET, travelTop } from './material-check'
import type { Move, ToolpathTool } from './model'
import { segLength, segPoint, segSlice, type Seg3 } from './path'
import { feedPieces, STOCK_CELL, StockHeights } from './stock-heights'

/** What the material check allows over the cone (mm). */
const SLACK = 0.05
/** Places along a ring are asked this far apart (mm). */
const STEP = 0.1
/** A ring that ends sooner keeps its body this much nearer its radius clear than the check asks. */
const TIGHTER = STOCK_CELL
/** The part stands this much over the bevel's bottom where it is the bevel's, not the floor beside. */
const OVER_FLOOR = 0.02

/** A stretch of a ring as it is cut: its ramps, its own way, and their heights along the edge. */
export interface RingWay {
  readonly pre: readonly Seg3[]
  readonly core: readonly Seg3[]
  readonly post: readonly Seg3[]
}

export class LevelRoom {
  private field: StockHeights
  private readonly height: number
  private readonly radius: number
  /** A ring met metal: the ones after it are read as those that end sooner. */
  private short = false

  /** `depth`, `width`: the bevel's; `edgeZ`: the edge's height beside a place, and how far it is. */
  constructor(
    private readonly tool: ToolpathTool,
    edges: ChamferEdges,
    { width, depth }: { readonly width: number; readonly depth: number },
    edgeZ: (p: Vec2) => { readonly z: number; readonly d: number } | undefined,
  ) {
    this.height = cuttingHeight(tool)
    this.radius = tool.diameter / 2 - FOOTPRINT_INSET
    const ps = edges.runs.flat()
    const grow = width + tool.diameter
    const lo: Vec2 = [minOf(ps.map((p) => p[0])) - grow, minOf(ps.map((p) => p[1])) - grow]
    const hi: Vec2 = [maxOf(ps.map((p) => p[0])) + grow, maxOf(ps.map((p) => p[1])) + grow]
    const extent = { minX: lo[0], minY: lo[1], maxX: hi[0], maxY: hi[1] }
    const f = new StockHeights([hi[0] - lo[0], hi[1] - lo[1]], extent, STOCK_CELL, lo)
    // the metal before the bevel: the finished part, up to the edge where the bevel takes it off
    const part = new TipFloor(edges.part, { tip: 0, radius: 1e-6, rise: 1e6 })
    const c = f.cell
    f.top.fill(-Infinity)
    for (let j = 0; j < f.ny; j++)
      for (let i = 0; i < f.nx; i++) {
        const [x, y] = [(f.i0 + i) * c, (f.j0 + j) * c]
        const beside = edgeZ([x + c / 2, y + c / 2])
        if (beside === undefined || beside.d > width + c) continue
        // a cell half over the edge keeps its metal, one over a step its higher side's, as in the
        // check's field
        for (const u of [x, x + c])
          for (const v of [y, y + c]) {
            const z = edgeZ([u, v])?.z ?? beside.z
            if (z > f.top[j * f.nx + i]! && part.at([u, v]) > z - depth + OVER_FLOOR)
              f.top[j * f.nx + i] = z
          }
      }
    this.field = f
  }

  /** Cuts `moves`; false, and nothing cut, when the body would meet metal on them. */
  cut(moves: readonly Move[]): boolean {
    const before = this.field
    if (this.meets(before, moves, false)) {
      // what the ring's own moves clear for the next ones counts, as in the check
      const after = before.copy()
      if (this.meets(after, moves, true)) {
        this.short = true
        return false
      }
      this.field = after
      return true
    }
    before.cut(this.tool, undefined, moves, -Infinity)
    return true
  }

  private meets(f: StockHeights, moves: readonly Move[], cutting: boolean): boolean {
    let at: Vec3 | undefined
    for (const m of moves) {
      const pieces: Parameters<typeof feedPieces>[2] = []
      const to = feedPieces(at, m, pieces)
      const hit = pieces.some((p) => {
        const [a, b]: Vec3[] = [
          [p.ax, p.ay, p.zMin],
          [p.bx, p.by, p.zMin],
        ]
        return this.short
          ? this.over(f, a!, b!, this.radius + TIGHTER, 0)
          : this.over(f, a!, b!, this.radius, SLACK)
      })
      if (hit) return true
      if (cutting) f.cut(this.tool, at, [m], -Infinity)
      at = to
    }
    return false
  }

  /** Whether metal stands over the cone within `radius` of the way a–b. */
  private over(f: StockHeights, a: Vec3, b: Vec3, radius: number, slack: number): boolean {
    const top = travelTop(f, { radius, under: () => 0 }, a, b, false)
    return top > a[2] + this.height + slack
  }

  private stands(a: Vec3, b: Vec3): boolean {
    return !this.over(this.field, a, b, this.radius + TIGHTER, 0)
  }

  /**
   * The longest stretch of `way` the body may take, `left` what is lost of its core; undefined when
   * no core is left. `up`: how much higher the edge is beside a place; `entry`: where the ring's
   * start `p` is stepped in from (none: plunged there); `reversed`: it is cut from its end.
   */
  fit(
    way: RingWay,
    up: (p: Vec2) => number,
    entry: (p: Vec2) => Vec2 | undefined,
    reversed: boolean,
  ): { readonly way: RingWay | undefined; readonly left: Vec2[][] } {
    const parts = [way.pre, way.core, way.post] as const
    const pieces = parts.flatMap((all, part) => all.map((s) => ({ s, part })))
    const places = pieces.flatMap(({ s, part }, k) => {
      const n = Math.max(1, Math.ceil(segLength(s.seg) / STEP))
      return Array.from({ length: n + 1 }, (_, i) => {
        const u = i / n
        const p = segPoint(s.seg, u)
        const at: Vec3 = [p[0], p[1], s.z0 + (s.z1 - s.z0) * u + up(p)]
        return { k, u, part, at, free: this.stands(at, at) }
      })
    })
    const enters = (i: number): boolean => {
      const { at } = places[i]!
      const from = entry([at[0], at[1]])
      return from === undefined || this.stands([from[0], from[1], at[2]], at)
    }
    let best: readonly [number, number] | undefined
    for (let i = 0; i < places.length; i++) {
      if (!places[i]!.free) continue
      let j = i
      while (j + 1 < places.length && places[j + 1]!.free) j++
      let [a, b] = [i, j]
      if (reversed) while (b >= a && !enters(b)) b--
      else while (a <= b && !enters(a)) a++
      if (b > a && (best === undefined || b - a > best[1] - best[0])) best = [a, b]
      i = j
    }
    const xy = (i: number): Vec2 => [places[i]!.at[0], places[i]!.at[1]]
    const lost = (from: number, to: number): Vec2[] =>
      places.flatMap((x, i) => (x.part === 1 && i >= from && i <= to ? [xy(i)] : []))
    const all = lost(0, places.length)
    if (best === undefined) return { way: undefined, left: [all] }
    const [a, b] = best
    const [first, last] = [places[a]!, places[b]!]
    const kept = (part: number): Seg3[] =>
      pieces.flatMap(({ s, part: own }, k): Seg3[] => {
        if (own !== part || k < first.k || k > last.k) return []
        const [u0, u1] = [k === first.k ? first.u : 0, k === last.k ? last.u : 1]
        if ((u1 - u0) * segLength(s.seg) < 1e-6) return []
        if (u0 === 0 && u1 === 1) return [s]
        const z = (u: number) => s.z0 + (s.z1 - s.z0) * u
        return [{ seg: segSlice(s.seg, u0, u1), z0: z(u0), z1: z(u1) }]
      })
    const core = kept(1)
    if (core.length === 0) return { way: undefined, left: [all] }
    return {
      way: { pre: kept(0), core, post: kept(2) },
      left: [lost(0, a), lost(b, places.length)].filter((x) => x.length > 1),
    }
  }
}
