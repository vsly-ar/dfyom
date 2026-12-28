/**
 * Material a pass leaves standing (hardening DF1115): after a clearing or slope finish the setup's
 * in-process stock (`StockHeights`, lowered by the program's own moves) is read against the
 * designed floor, never against what the generator says it cut. Pure, headless, float64.
 * Doc: docs/modes/safe-links.md#standing-material-df1115
 *
 * A cell counts only where the tool could have cut lower: over a tool position where nothing but
 * material of the operation's own region is in the way (`reach`; a slope finish keeps its radius
 * off the walls, `offWalls`), so corners, necks, the foot of a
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
  /**
   * DF1586: whether the tool's centre may stand at a point (absent: anywhere): a tile's clearing
   * stops at its range, so a strip at a wall just inside its boundary is the next tile's.
   */
  readonly centre?: (x: number, y: number) => boolean
  /** Whether a point of the region is this program's to cut (the stock, a tile's range, a pass margin). */
  readonly within: (x: number, y: number) => boolean
  /** SL10: on a slope finish, the lines where this floor meets another one in a valley. */
  readonly valley?: Valley
  /**
   * A slope finish: its pass keeps the tool's radius off every wall beside the region, also off
   * one lower than the round of its tool, whose rim the tool could stand over.
   */
  readonly offWalls?: true
  /**
   * With `offWalls`: the setup's other floors. Beside one, the wall is the step from this floor up
   * to it at their edge: what stands higher over it (the fin between two pockets) is none.
   */
  readonly others?: readonly Pick<FloorTarget, 'rings' | 'plane'>[]
}

/** Material standing after an operation. */
export interface MaterialStanding {
  /** Index into the checked operations. */
  readonly index: number
  /**
   * `clearing`: more than one stepdown above what a clearing leaves (an error); `floor`: above the
   * designed floor after the last pass; `noCut`: the pass cuts nothing though material stands;
   * DF1636 `foot`: a slope finish's tool leaves its round beside a wall, a note with its size;
   * SL10 `valley`: a slope finish cuts this deep into the fin between two floors.
   */
  readonly kind: 'clearing' | 'floor' | 'noCut' | 'valley' | 'foot'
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
  /** `foot`: how far from the wall it stands (mm). */
  readonly width?: number
}

/** The cells of `f` whose centre lies in the rings (1). */
function regionMask(f: StockHeights, t: Pick<FloorTarget, 'rings'>): Uint8Array {
  const mask = new Uint8Array(f.nx * f.ny)
  const c = f.cell
  // PF1: each edge gives its crossings to the rows it spans
  const rows = Array.from({ length: f.ny }, (): number[] => [])
  const row = (y: number) => y / c - 0.5 - f.j0
  for (const r of t.rings)
    for (let k = 0; k < r.length; k++) {
      const a = r[k]!
      const b = r[(k + 1) % r.length]!
      const j1 = Math.min(f.ny - 1, Math.ceil(row(Math.max(a[1], b[1]))))
      for (let j = Math.max(0, Math.floor(row(Math.min(a[1], b[1])))); j <= j1; j++) {
        const y = (f.j0 + j + 0.5) * c
        if (a[1] > y !== b[1] > y)
          rows[j]!.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]))
      }
    }
  for (const [j, xs] of rows.entries()) {
    xs.sort((p, q) => p - q)
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil(xs[k]! / c - 0.5) - f.i0)
      const i1 = Math.min(f.nx - 1, Math.floor(xs[k + 1]! / c - 0.5) - f.i0)
      for (let i = i0; i <= i1; i++) mask[j * f.nx + i] = 1
    }
  }
  return mask
}

/**
 * Whether a point lies nearer than `limit` to an edge of the rings (PF1). The edges are kept in
 * squares of the plane, each in every square it comes within `limit` of, so a point asks only those
 * of its own square: a pattern of a thousand cells has tens of thousands of edges.
 */
export function nearEdge(
  rings: FloorTarget['rings'],
  limit: number,
): (x: number, y: number) => boolean {
  const size = Math.max(limit, 1)
  const at = (v: number) => Math.floor(v / size)
  const squares = new Map<number, Map<number, number[]>>()
  for (const r of rings)
    for (let k = 0; k < r.length; k++) {
      const a = r[k]!
      const b = r[(k + 1) % r.length]!
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const i1 = at(Math.max(a[0], b[0]) + limit)
      for (let i = at(Math.min(a[0], b[0]) - limit); i <= i1; i++) {
        // the part of the edge that comes within `limit` of this column
        const [u, v] = [(i * size - limit - a[0]) / dx, ((i + 1) * size + limit - a[0]) / dx]
        const [from, to] =
          Math.abs(dx) < 1e-9 ? [0, 1] : [Math.max(0, Math.min(u, v)), Math.min(1, Math.max(u, v))]
        const [y0, y1] = [a[1] + from * dy, a[1] + to * dy]
        let column = squares.get(i)
        if (column === undefined) squares.set(i, (column = new Map()))
        const j1 = at(Math.max(y0, y1) + limit)
        for (let j = at(Math.min(y0, y1) - limit); j <= j1; j++) {
          const own = column.get(j)
          if (own === undefined) column.set(j, [a[0], a[1], b[0], b[1]])
          else own.push(a[0], a[1], b[0], b[1])
        }
      }
    }
  return (x, y) => {
    const e = squares.get(at(x))?.get(at(y))
    if (e === undefined) return false
    for (let k = 0; k < e.length; k += 4) {
      const ax = e[k]!
      const ay = e[k + 1]!
      const dx = e[k + 2]! - ax
      const dy = e[k + 3]! - ay
      const l2 = dx * dx + dy * dy
      let u = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0
      u = u < 0 ? 0 : u > 1 ? 1 : u
      const ex = x - ax - u * dx
      const ey = y - ay - u * dy
      if (ex * ex + ey * ey < limit * limit) return true
    }
    return false
  }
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
  const near = nearEdge(t.rings, t.wall + c * Math.SQRT1_2)
  for (let j = 0; j < ny; j++) {
    yield
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i
      if (mask[k] === 0 || !(f.top[k]! > floor(i, j) + least)) continue
      const x = X(i)
      const y = Y(j)
      if (!t.within(x, y) || t.blocked?.(x, y, tool.diameter) === true) continue
      if (near(x, y)) continue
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
  // a slope finish: nearer to a wall than its radius the tool does not stand
  const R = tool.diameter / 2
  const beside = t.offWalls === true ? nearEdge(t.rings, R - 0.01) : undefined
  const m = Math.ceil(R / c) + 1
  const others = (beside === undefined ? [] : (t.others ?? [])).map((o) => ({
    mask: regionMask(f, o),
    plane: o.plane,
    rise: c * Math.hypot(o.plane[1], o.plane[2]),
  }))
  const atEdge = (a: number, b: number): boolean =>
    [-1, 0, 1].some((dj) =>
      [-1, 0, 1].some(
        (di) =>
          a + di >= 0 &&
          a + di < nx &&
          b + dj >= 0 &&
          b + dj < ny &&
          mask[(b + dj) * nx + a + di] === 1,
      ),
    )
  /** Whether the design's wall stands over cell (a, b) outside the region. */
  const isWall = (a: number, b: number): boolean => {
    const k = b * nx + a
    const least = floor(a, b) + slack
    if (!(f.top[k]! > least)) return false
    const over = others.filter((o) => o.mask[k] === 1)
    if (over.length === 0) return true
    return (
      atEdge(a, b) &&
      over.every((o) => o.plane[0] + o.plane[1] * X(a) + o.plane[2] * Y(b) - o.rise > least)
    )
  }
  const atWall = (i: number, j: number): boolean => {
    if (beside?.(X(i), Y(j)) !== true) return false
    for (let b = Math.max(0, j - m); b <= Math.min(ny - 1, j + m); b++)
      for (let a = Math.max(0, i - m); a <= Math.min(nx - 1, i + m); a++)
        if (mask[b * nx + a] === 0 && Math.hypot(a - i, b - j) * c <= R + c && isWall(a, b))
          return true
    return false
  }
  const tips = new Map<number, number>()
  const tipAt = (i: number, j: number): number => {
    const key = (j + n) * (nx + 2 * n) + i + n
    const hit = tips.get(key)
    if (hit !== undefined) return hit
    let tip = -Infinity
    if (
      t.centre?.(X(i), Y(j)) === false ||
      t.blocked?.(X(i), Y(j), p.radius) === true ||
      atWall(i, j)
    )
      tip = Infinity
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

  /** The material above `over` where the tool can go, or (DF1636) at the walls, where it cannot. */
  const patch = function* (
    over: number,
    foot = false,
  ): Stepped<Omit<Standing, 'kind' | 'blocks'> | undefined> {
    const left = new Set<number>()
    for (const [index, k] of high.entries()) {
      if (index % CELLS_PER_STEP === 0) yield
      const i = k % nx
      const j = (k - i) / nx
      if (!(f.top[k]! > floor(i, j) + t.leave + over)) continue
      if (foot && beside?.(X(i), Y(j)) !== true) continue
      if (reach(i, j, f.top[k]! - over) !== foot) left.add(k)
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
    const area = best.length * c * c
    if (!foot) return { height, at, excess, area, box, patches }
    // how far from the wall, in cells
    let width = c
    const far = best.map((k): Vec2 => [X(k % nx), Y((k - (k % nx)) / nx)])
    for (; width < R; width += c) {
      const by = nearEdge(t.rings, width)
      if (far.every(([x, y]) => by(x, y))) break
    }
    return { height, at, excess, area, box, patches, width: Math.min(width, R) }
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
  if (rest !== undefined && rest.area >= STANDING_AREA)
    return { kind: 'floor', blocks: false, ...rest }
  if (beside === undefined) return undefined
  const foot = yield* patch(t.scallop + slack, true)
  return foot === undefined || foot.area < STANDING_AREA
    ? undefined
    : { kind: 'foot', blocks: false, ...foot }
}
