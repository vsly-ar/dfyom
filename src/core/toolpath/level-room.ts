/**
 * The room the levels of a bevel leave the body of the V-bit (DF1396). A bevel wider than the
 * cutting edge is cut in levels, and above its cone a deep level passes where the levels above cut.
 * Here the rings cut a field of the bevel's own metal in the order they run. Read as the material
 * check reads the stock, it tells whether the body would meet metal the levels above left. Read
 * finely, out to the tool's radius (`clear`), it says where such a bevel's rings must end. The check
 * itself is not asked and not changed: it judges the finished program against the whole stock.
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
import { RIM_INSET } from './rim-check'
import { segLength, segPoint, segSlice, type Seg3 } from './path'
import { feedPieces, STOCK_CELL, StockHeights } from './stock-heights'
import { arcSweep } from './stats'
import { reachSurface, toolProfile } from './tool-profile'

/** What the material check allows over the cone (mm). */
const SLACK = 0.05
/** Places along a ring are asked this far apart (mm). */
const STEP = 0.1
/** Cell of the field when the whole body is kept clear (mm), and the most cells it may have. */
const FINE_CELL = 0.1
const MOST_CELLS = 3e6
/** What the whole body may stand in metal by such a field (mm): its sampling. */
const FINE_SLACK = 0.02
/** Two cells beside each other differ by more than this at a step (mm), by less on a slope. */
const STEP_UP = 0.2
/** A step of a ramp by such a field (mm down). */
const RAMP_STEP = 0.02
/** The part stands this much over the bevel's bottom where it is the bevel's, not the floor beside. */
const OVER_FLOOR = 0.02

/** A stretch of a ring as it is cut: its ramps, its own way, and their heights along the edge. */
export interface RingWay {
  readonly pre: readonly Seg3[]
  readonly core: readonly Seg3[]
  readonly post: readonly Seg3[]
}

type Piece = Parameters<typeof feedPieces>[2][number]

/** What of the bevel's metal is still there. */
interface Metal {
  readonly cell: number
  copy(): Metal
  /** Cuts `m` from `at`. */
  cut(at: Vec3 | undefined, m: Move): void
  /** Whether metal stands higher than `z` within `radius` of the way a–b. */
  over(a: Vec3, b: Vec3, radius: number, z: number): boolean
}

/** As the material check holds it: a cell is as high as its farthest corner. */
class CheckedMetal implements Metal {
  readonly cell = STOCK_CELL
  constructor(
    private readonly tool: ToolpathTool,
    readonly field: StockHeights,
  ) {}
  copy(): Metal {
    return new CheckedMetal(this.tool, this.field.copy())
  }
  cut(at: Vec3 | undefined, m: Move): void {
    this.field.cut(this.tool, at, [m], -Infinity)
  }
  over(a: Vec3, b: Vec3, radius: number, z: number): boolean {
    return travelTop(this.field, { radius, under: () => 0 }, a, b, false) > z
  }
}

/** The cells of a field: where it starts, and how many there are. */
interface Grid {
  readonly cell: number
  readonly lo: Vec2
  readonly nx: number
  readonly ny: number
}

/** `moves` with their ramps in short steps: a piece of a ramp is read as deep as its lower end. */
function inSteps(moves: readonly Move[]): Move[] {
  let at: Vec3 | undefined
  return moves.flatMap((m): Move[] => {
    const from = at
    at = feedPieces(at, m, [])
    if (from === undefined || (m.kind !== 'line' && m.kind !== 'arc')) return [m]
    const [dx, dy, dz] = [m.to[0] - from[0], m.to[1] - from[1], m.to[2] - from[2]]
    const n = Math.ceil(Math.abs(dz) / RAMP_STEP - 1e-9)
    if (n <= 1 || (Math.hypot(dx, dy) < 1e-9 && m.kind === 'line')) return [m]
    const { feed, role } = m
    const place = (u: number): Vec2 => {
      if (m.kind === 'line') return [from[0] + dx * u, from[1] + dy * u]
      const [x, y] = [from[0] - m.center[0], from[1] - m.center[1]]
      const w = Math.atan2(y, x) + arcSweep(from, m) * u
      return [
        m.center[0] + Math.hypot(x, y) * Math.cos(w),
        m.center[1] + Math.hypot(x, y) * Math.sin(w),
      ]
    }
    return Array.from({ length: n }, (_, i): Move => {
      const u = (i + 1) / n
      return { kind: 'line', to: [...place(u), from[2] + dz * u], feed, role }
    })
  })
}

/** 1 for the cells that may be within `reach` of `runs`: only those are worth a closer look. */
function nearRuns(
  { cell, lo, nx, ny }: Grid,
  runs: readonly (readonly Vec3[])[],
  reach: number,
): Uint8Array {
  const near = new Uint8Array(nx * ny)
  const from = (v: number, k: 0 | 1) => Math.max(0, Math.floor((v - reach - lo[k]) / cell))
  const to = (v: number, k: 0 | 1, n: number) =>
    Math.min(n, Math.ceil((v + reach - lo[k]) / cell) + 1)
  for (const run of runs)
    for (let n = 0; n + 1 < run.length; n++) {
      const [a, b] = [run[n]!, run[n + 1]!]
      const [i0, i1] = [from(Math.min(a[0], b[0]), 0), to(Math.max(a[0], b[0]), 0, nx)]
      const j1 = to(Math.max(a[1], b[1]), 1, ny)
      for (let j = from(Math.min(a[1], b[1]), 1); j < j1; j++)
        near.fill(1, j * nx + i0, j * nx + i1)
    }
  return near
}

/**
 * `top` with every cell beside a step as high as the step's higher side: half a cell of that side may
 * lie in it, and the V-bit's body would pass there unseen.
 */
function stepsWhole({ nx, ny }: Grid, top: Float64Array): Float64Array {
  const out = Float64Array.from(top)
  for (let j = 1; j + 1 < ny; j++)
    for (let i = 1; i + 1 < nx; i++) {
      const k = j * nx + i
      const own = top[k]!
      if (own === -Infinity) continue
      for (let dj = -nx; dj <= nx; dj += nx)
        for (let di = -1; di <= 1; di++) {
          const z = top[k + dj + di]!
          if (z > own + STEP_UP && z > out[k]!) out[k] = z
        }
    }
  return out
}

/** The metal's height at the middle of each small cell. */
class FineMetal implements Metal {
  readonly cell: number
  private readonly surface: (rho: number) => number
  constructor(
    private readonly tool: ToolpathTool,
    private readonly grid: Grid,
    private readonly top: Float64Array,
  ) {
    this.cell = grid.cell
    this.surface = reachSurface(toolProfile(tool))
  }
  copy(): Metal {
    return new FineMetal(this.tool, this.grid, Float64Array.from(this.top))
  }
  cut(at: Vec3 | undefined, m: Move): void {
    const R = this.tool.diameter / 2
    for (const p of piecesOf(at, m))
      this.near([p.ax, p.ay], [p.bx, p.by], R, p.z, (k, d) => {
        const z = p.z + this.surface(d)
        if (z < this.top[k]!) this.top[k] = z
        return false
      })
  }
  over(a: Vec3, b: Vec3, radius: number, z: number): boolean {
    return this.near([a[0], a[1]], [b[0], b[1]], radius, z, () => true)
  }

  /**
   * Every cell higher than `z` whose middle is within `radius` of a–b, and how far off it is, until
   * `each` says true; whether it did. The height is asked first: on a slope a ring is thousands of
   * short steps, and most cells under the body are lower.
   */
  private near(
    a: Vec2,
    b: Vec2,
    radius: number,
    z: number,
    each: (k: number, d: number) => boolean,
  ): boolean {
    const { cell: c, lo, nx, ny } = this.grid
    const from = (v: number, k: 0 | 1) => Math.max(0, Math.floor((v - radius - lo[k]) / c))
    const to = (v: number, k: 0 | 1, n: number) =>
      Math.min(n - 1, Math.floor((v + radius - lo[k]) / c))
    const [i0, i1] = [from(Math.min(a[0], b[0]), 0), to(Math.max(a[0], b[0]), 0, nx)]
    const [j0, j1] = [from(Math.min(a[1], b[1]), 1), to(Math.max(a[1], b[1]), 1, ny)]
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
    const l2 = dx * dx + dy * dy
    for (let j = j0; j <= j1; j++) {
      const py = lo[1] + (j + 0.5) * c - a[1]
      for (let i = i0; i <= i1; i++) {
        if (!(this.top[j * nx + i]! > z)) continue
        const px = lo[0] + (i + 0.5) * c - a[0]
        const t = l2 > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy) / l2)) : 0
        const d2 = (px - t * dx) ** 2 + (py - t * dy) ** 2
        if (d2 <= radius * radius && each(j * nx + i, Math.sqrt(d2))) return true
      }
    }
    return false
  }
}

function piecesOf(at: Vec3 | undefined, m: Move): Piece[] {
  const out: Piece[] = []
  feedPieces(at, m, out)
  return out
}

export class LevelRoom {
  private metal: Metal
  private readonly height: number
  private readonly radius: number
  private readonly slack: number

  /**
   * `depth`, `width`: the bevel's; `edgeZ`: the metal's height beside the edge at a place, how far off
   * the edge is, and how much `deeper` than `depth` its bevel may lie there (on a slope, DF1418).
   * `clear`: the whole body is kept clear, not only what the material check reads; `gone`: how deep an
   * earlier bevel took the metal off, `d` from the edge (read with `clear` only).
   */
  constructor(
    private readonly tool: ToolpathTool,
    edges: ChamferEdges,
    { width, depth }: { readonly width: number; readonly depth: number },
    edgeZ: (
      p: Vec2,
    ) => { readonly z: number; readonly d: number; readonly deeper?: number } | undefined,
    private readonly clear: boolean,
    gone: (p: Vec2, d: number) => number = () => 0,
  ) {
    this.height = cuttingHeight(tool)
    this.radius = tool.diameter / 2 - (clear ? 0 : FOOTPRINT_INSET)
    this.slack = clear ? FINE_SLACK : SLACK
    const ps = edges.runs.flat()
    const grow = width + tool.diameter
    const lo: Vec2 = [minOf(ps.map((p) => p[0])) - grow, minOf(ps.map((p) => p[1])) - grow]
    const hi: Vec2 = [maxOf(ps.map((p) => p[0])) + grow, maxOf(ps.map((p) => p[1])) + grow]
    // the metal before the bevel: the finished part, up to the edge where the bevel takes it off
    const part = new TipFloor(edges.part, { tip: 0, radius: 1e-6, rise: 1e6 })
    if (clear) {
      const size = [hi[0] - lo[0], hi[1] - lo[1]] as const
      // a very long edge takes larger cells
      const cell = Math.max(FINE_CELL, Math.sqrt((size[0] * size[1]) / MOST_CELLS))
      const grid = { cell, lo, nx: Math.ceil(size[0] / cell), ny: Math.ceil(size[1] / cell) }
      const top = new Float64Array(grid.nx * grid.ny).fill(-Infinity)
      const near = nearRuns(grid, edges.runs, width + 2 * cell)
      for (let j = 0; j < grid.ny; j++)
        for (let i = 0; i < grid.nx; i++) {
          if (near[j * grid.nx + i] === 0) continue
          const p: Vec2 = [lo[0] + (i + 0.5) * cell, lo[1] + (j + 0.5) * cell]
          const beside = edgeZ(p)
          if (beside !== undefined && beside.d <= width + cell)
            if (part.at(p) > beside.z - depth - (beside.deeper ?? 0) + OVER_FLOOR)
              top[j * grid.nx + i] = beside.z - gone(p, beside.d)
        }
      this.metal = new FineMetal(tool, grid, stepsWhole(grid, top))
      return
    }
    const extent = { minX: lo[0], minY: lo[1], maxX: hi[0], maxY: hi[1] }
    const f = new StockHeights([hi[0] - lo[0], hi[1] - lo[1]], extent, STOCK_CELL, lo)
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
    this.metal = new CheckedMetal(tool, f)
  }

  /** The same metal once more, cut on its own. */
  copy(): LevelRoom {
    const out = Object.create(LevelRoom.prototype) as LevelRoom
    return Object.assign(out, this, { metal: this.metal.copy() })
  }

  /**
   * Cuts the moves; false, and nothing cut, when the body would meet metal on them. `flutes`: for
   * passes as they are, so high over the cone the listed flutes cut (mm), and a sliver at the very
   * rim is none.
   */
  cut(all: readonly Move[], flutes?: number): boolean {
    const moves = this.clear ? inSteps(all) : all
    let after = this.metal
    if (this.meets(after, moves, false, flutes)) {
      // what the ring's own moves clear for the next ones counts, as in the check
      after = after.copy()
      if (this.meets(after, moves, true, flutes)) return false
      this.metal = after
      return true
    }
    let at: Vec3 | undefined
    for (const m of moves) {
      after.cut(at, m)
      at = feedPieces(at, m, [])
    }
    return true
  }

  private meets(metal: Metal, moves: readonly Move[], cutting: boolean, flutes?: number): boolean {
    let at: Vec3 | undefined
    for (const m of moves) {
      for (const p of piecesOf(at, m))
        if (this.over(metal, [p.ax, p.ay, p.zMin], [p.bx, p.by, p.zMin], flutes)) return true
      if (cutting) metal.cut(at, m)
      at = feedPieces(at, m, [])
    }
    return false
  }

  /** Whether metal stands higher than `flutes` over the cone beside the way a–b. */
  private over(metal: Metal, a: Vec3, b: Vec3, flutes?: number): boolean {
    const radius = this.radius - (flutes === undefined ? 0 : RIM_INSET)
    return metal.over(a, b, radius, a[2] + this.height + (flutes ?? 0) + this.slack)
  }

  /** DF1418: the first of `places` where the body has no room. */
  blockedAt(places: readonly Vec3[], flutes?: number): number {
    return places.findIndex((p) => !this.stands(p, p, flutes))
  }

  private stands(a: Vec3, b: Vec3, flutes?: number): boolean {
    return !this.over(this.metal, a, b, flutes)
  }

  /**
   * The longest stretch of `way` the body may take, `left` what is lost of its core; undefined when
   * no core is left. `up`: how much higher the edge is beside a place; `entry`: where the ring's
   * start `p` is stepped in from (none: plunged there); `reversed`: it is cut from its end; `spare`:
   * how much sooner than it must it ends (mm); `flutes`: as for `cut`.
   */
  fit(
    way: RingWay,
    up: (p: Vec2) => number,
    entry: (p: Vec2) => Vec2 | undefined,
    reversed: boolean,
    spare: number,
    flutes?: number,
  ): { readonly way: RingWay | undefined; readonly left: Vec2[][] } {
    const parts = [way.pre, way.core, way.post] as const
    const pieces = parts.flatMap((all, part) => all.map((s) => ({ s, part })))
    const places = pieces.flatMap(({ s, part }, k) => {
      const n = Math.max(1, Math.ceil(segLength(s.seg) / STEP))
      return Array.from({ length: n + 1 }, (_, i) => {
        const u = i / n
        const p = segPoint(s.seg, u)
        const at: Vec3 = [p[0], p[1], s.z0 + (s.z1 - s.z0) * u + up(p)]
        return { k, u, part, at, free: this.stands(at, at, flutes) }
      })
    })
    const enters = (i: number): boolean => {
      const { at } = places[i]!
      const from = entry([at[0], at[1]])
      return from === undefined || this.stands([from[0], from[1], at[2]], at, flutes)
    }
    let best: readonly [number, number] | undefined
    for (let i = 0; i < places.length; i++) {
      if (!places[i]!.free) continue
      let j = i
      while (j + 1 < places.length && places[j + 1]!.free) j++
      const sooner = Math.ceil(spare / STEP)
      let [a, b] = [i + sooner, j - sooner]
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
