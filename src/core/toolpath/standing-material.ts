/**
 * Material a pass leaves standing (hardening DF1115): after a clearing or slope finish the setup's
 * in-process stock (`StockHeights`, lowered by the program's own moves) is read against the
 * designed floor, never against what the generator says it cut. Pure, headless, float64.
 * Doc: docs/modes/safe-links.md#standing-material-df1115
 *
 * A cell counts only where the tool could have cut lower: over a tool position where nothing but
 * material of the operation's own region is in the way (`reach`), so corners, necks, the foot of a
 * slope at a closed wall and what workholding covers are no findings. The field is an upper bound
 * of the material and a cell is read only when it lies wholly in the region, both of which err
 * towards no finding at a wall.
 */
import type { ToolpathTool, Vec2 } from './model'
import type { StockHeights } from './stock-heights'
import { toolProfile } from './tool-profile'
import { finish, type Stepped } from '../workers/steps'
import type { Valley } from './valley'

/** Height slack (mm): the field's and a tool deflection's worth, below which nothing stands. */
export const STANDING_SLACK = 0.2
/** Standing over an area at least this large (mm²) is a fault by itself. */
export const STANDING_AREA = 10
/** The least area (mm²) that counts where a later pass of the operation cuts into it. */
export const STANDING_AREA_CUT = 3

/** The designed floor of an operation as a pass should leave it (setup WCS, mm). */
export interface FloorTarget {
  /** The region's loops as closed polygons (even-odd: holes are islands). */
  readonly rings: readonly (readonly Vec2[])[]
  /** The designed floor: z = z0 + gx·x + gy·y, never below `lowest`. */
  readonly plane: readonly [z0: number, gx: number, gy: number]
  readonly lowest: number
  /** Vertical stock the pass leaves on the floor for a later pass. */
  readonly leave: number
  /** What it leaves on the walls. */
  readonly wall: number
  /** The most a clearing may leave above floor + leave: one stepdown (0: a finish). */
  readonly step: number
  /** What a finish may leave above its floor (the scallop). */
  readonly scallop: number
  /** What the field's cells may add over a sloped floor. */
  readonly smear: number
  /** Whether a later pass of the same operation cuts what stands. */
  readonly later: boolean
  /** The last pass on this floor: what stands stays on the part. */
  readonly last: boolean
  /** Where the tool may not go (workholding, grown by its margin): true inside, `grow` mm more. */
  readonly blocked?: (x: number, y: number, grow: number) => boolean
  /** Whether a point of the region is this program's to cut (the stock, a tile's range, a pass margin). */
  readonly within: (x: number, y: number) => boolean
  /** SL10: on a slope finish, the lines where this floor meets another one in a valley. */
  readonly valley?: Valley
}

/** Material standing after an operation. */
export interface MaterialStanding {
  /** Index into the checked operations. */
  readonly index: number
  /**
   * `clearing`: more than one stepdown above what a clearing leaves (an error); `floor`: above the
   * designed floor after the last pass; `noCut`: the pass cuts nothing though material stands;
   * SL10 `valley`: a slope finish cuts this deep into the fin between two floors.
   */
  readonly kind: 'clearing' | 'floor' | 'noCut' | 'valley'
  /** Whether it stops the program (a tool meets far more than planned, or a large area). */
  readonly blocks: boolean
  /** The most material above the designed floor (mm) and where (WCS; z the material's top). */
  readonly height: number
  readonly at: readonly [number, number, number]
  /** DF1485 `valley`: deeper than `height` at an end of the line; the same place when only there. */
  readonly end?: { readonly height: number; readonly at: readonly [number, number, number] }
  /** How much of it is more than the pass may leave (mm). */
  readonly excess: number
  /** The area of the largest standing patch (mm²) and its box (WCS). */
  readonly area: number
  readonly box: readonly [Vec2, Vec2]
  /** DF1407: the box of every standing patch large enough to be told of, the largest one's too. */
  readonly patches: readonly (readonly [Vec2, Vec2])[]
}

/** The cells of `f` whose centre lies in the rings (1). */
function regionMask(f: StockHeights, t: FloorTarget): Uint8Array {
  const mask = new Uint8Array(f.nx * f.ny)
  const c = f.cell
  for (let j = 0; j < f.ny; j++) {
    const y = (f.j0 + j + 0.5) * c
    const xs: number[] = []
    for (const r of t.rings)
      for (let k = 0; k < r.length; k++) {
        const a = r[k]!
        const b = r[(k + 1) % r.length]!
        if (a[1] > y !== b[1] > y) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]))
      }
    xs.sort((p, q) => p - q)
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil(xs[k]! / c - 0.5) - f.i0)
      const i1 = Math.min(f.nx - 1, Math.floor(xs[k + 1]! / c - 0.5) - f.i0)
      for (let i = i0; i <= i1; i++) mask[j * f.nx + i] = 1
    }
  }
  return mask
}

/** Squared distance from (x, y) to the nearest of the rings' edges. */
function edgeDistance2(rings: FloorTarget['rings'], x: number, y: number): number {
  let best = Infinity
  for (const r of rings)
    for (let k = 0; k < r.length; k++) {
      const a = r[k]!
      const b = r[(k + 1) % r.length]!
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const l2 = dx * dx + dy * dy
      let u = l2 > 0 ? ((x - a[0]) * dx + (y - a[1]) * dy) / l2 : 0
      u = u < 0 ? 0 : u > 1 ? 1 : u
      const ex = x - a[0] - u * dx
      const ey = y - a[1] - u * dy
      best = Math.min(best, ex * ex + ey * ey)
    }
  return best
}

type Standing = Omit<MaterialStanding, 'index'>
/** Cells looked at per piece. */
const CELLS_PER_STEP = 256

/**
 * What stands on `t`'s floor in the field as `tool`'s operation left it: the clearing's fault
 * first, else the finish's; `cuts`: whether the operation has any cutting move.
 */
export function standingMaterial(
  f: StockHeights,
  tool: ToolpathTool,
  t: FloorTarget,
  cuts: boolean,
): Standing | undefined {
  return finish(findingStanding(f, tool, t, cuts))
}

/** `standingMaterial` in pieces (`Stepped`), for the toolpath lane. */
export function* findingStanding(
  f: StockHeights,
  tool: ToolpathTool,
  t: FloorTarget,
  cuts: boolean,
): Stepped<Standing | undefined> {
  const c = f.cell
  const { nx, ny } = f
  const [z0, gx, gy] = t.plane
  // the floor at its highest over a cell: the field holds a cell at its highest too
  const rise = (c / 2) * (Math.abs(gx) + Math.abs(gy))
  const X = (i: number) => (f.i0 + i + 0.5) * c
  const Y = (j: number) => (f.j0 + j + 0.5) * c
  const floor = (i: number, j: number) => Math.max(t.lowest, z0 + gx * X(i) + gy * Y(j)) + rise
  const mask = regionMask(f, t)

  // the material above the least limit: next to none in a sound plan
  const slack = STANDING_SLACK + t.smear
  const least = t.leave + slack + (cuts && !t.last ? t.step : t.scallop)
  const high: number[] = []
  const wall = t.wall + c * Math.SQRT1_2
  for (let j = 0; j < ny; j++) {
    yield
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i
      if (mask[k] === 0 || !(f.top[k]! > floor(i, j) + least)) continue
      const x = X(i)
      const y = Y(j)
      if (!t.within(x, y) || t.blocked?.(x, y, tool.diameter) === true) continue
      if (edgeDistance2(t.rings, x, y) < wall * wall) continue
      high.push(k)
    }
  }
  if (high.length === 0) return undefined

  // how low the tool can go over a cell: on the floor + leave inside the region, on what stands
  // outside it
  const p = toolProfile(tool)
  const n = Math.ceil((p.radius + t.wall) / c)
  // `s`: the tool's surface over its tip; `out`: the same grown by what it leaves on the walls
  const disc: { di: number; dj: number; s: number; out: number }[] = []
  for (let dj = -n; dj <= n; dj++)
    for (let di = -n; di <= n; di++) {
      const rho = Math.hypot(di, dj) * c
      if (rho > p.radius + t.wall) continue
      const s = rho <= p.radius ? p.surface(rho) : Infinity
      disc.push({ di, dj, s, out: p.surface(Math.max(0, rho - t.wall)) })
    }
  disc.sort((a, b) => a.di * a.di + a.dj * a.dj - (b.di * b.di + b.dj * b.dj))
  const tips = new Map<number, number>()
  const tipAt = (i: number, j: number): number => {
    const key = (j + n) * (nx + 2 * n) + i + n
    const hit = tips.get(key)
    if (hit !== undefined) return hit
    let tip = -Infinity
    if (t.blocked?.(X(i), Y(j), p.radius) === true) tip = Infinity
    else
      for (const d of disc) {
        const a = i + d.di
        const b = j + d.dj
        if (a < 0 || b < 0 || a >= nx || b >= ny) continue
        const k = b * nx + a
        const top = f.top[k]!
        if (mask[k] === 0) {
          tip = Math.max(tip, top - d.out)
          continue
        }
        // past the stock too the tool stays on its floor
        const on = floor(a, b) + t.leave
        tip = Math.max(tip, (top === -Infinity ? on : Math.min(top, on)) - d.s)
      }
    tips.set(key, tip)
    return tip
  }
  /** Whether the tool can cut cell (i, j) down to `z`. */
  const reach = (i: number, j: number, z: number): boolean =>
    disc.some((d) => tipAt(i + d.di, j + d.dj) + d.s <= z)

  const patch = function* (over: number): Stepped<Omit<Standing, 'kind' | 'blocks'> | undefined> {
    const left = new Set<number>()
    for (const [index, k] of high.entries()) {
      if (index % CELLS_PER_STEP === 0) yield
      const i = k % nx
      const j = (k - i) / nx
      if (f.top[k]! > floor(i, j) + t.leave + over && reach(i, j, f.top[k]! - over)) left.add(k)
    }
    let best: number[] = []
    const large: number[][] = []
    for (const start of left) {
      left.delete(start)
      const cells = [start]
      for (const k of cells)
        for (const m of [k - 1, k + 1, k - nx, k + nx]) if (left.delete(m)) cells.push(m)
      if (cells.length > best.length) best = cells
      if (cells.length * c * c >= STANDING_AREA) large.push(cells)
    }
    if (best.length === 0) return undefined
    const boxOf = (cells: readonly number[]): [Vec2, Vec2] => {
      const lo: [number, number] = [Infinity, Infinity]
      const hi: [number, number] = [-Infinity, -Infinity]
      for (const k of cells) {
        const i = k % nx
        const j = (k - i) / nx
        lo[0] = Math.min(lo[0], X(i) - c / 2)
        lo[1] = Math.min(lo[1], Y(j) - c / 2)
        hi[0] = Math.max(hi[0], X(i) + c / 2)
        hi[1] = Math.max(hi[1], Y(j) + c / 2)
      }
      return [lo, hi]
    }
    let height = -Infinity
    let at: [number, number, number] = [0, 0, 0]
    for (const k of best) {
      const i = k % nx
      const j = (k - i) / nx
      const h = f.top[k]! - floor(i, j)
      if (h > height) {
        height = h
        at = [X(i), Y(j), f.top[k]!]
      }
    }
    const excess = height - t.leave - over + slack
    const box = boxOf(best)
    const patches = large.length === 0 ? [box] : large.map(boxOf)
    return { height, at, excess, area: best.length * c * c, box, patches }
  }

  const step = t.step > 0 ? yield* patch(t.step + slack) : undefined
  const blocks =
    step !== undefined && step.area >= (t.later ? STANDING_AREA_CUT : STANDING_AREA) - 1e-9
  if (!cuts) {
    const all = step !== undefined && blocks ? step : yield* patch(t.scallop + slack)
    return all === undefined || all.area < STANDING_AREA_CUT
      ? undefined
      : { kind: 'noCut', blocks, ...all }
  }
  if (blocks) return { kind: 'clearing', blocks: true, ...step }
  if (!t.last) return undefined
  const rest = yield* patch(t.scallop + slack)
  return rest === undefined || rest.area < STANDING_AREA
    ? undefined
    : { kind: 'floor', blocks: false, ...rest }
}
