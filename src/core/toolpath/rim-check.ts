/**
 * Rapids into stock at the tool's edge (DF1388). The material check's field has 0.5 mm cells and is
 * read 1 mm inside the tool's radius, so a sliver at the rim, however high, is not seen there. Here
 * every rapid that goes down or across is asked at its edge, to `RIM_INSET` inside the radius,
 * against the moves cut so far themselves: a wall the tool passes at its radius is no contact. Only
 * where the field stands above the tool is anything asked, and where the stock's history is not
 * known from moves (`unknown`) nothing is said, only counted.
 * Doc: docs/modes/safe-links.md#rapids-at-the-tools-edge-df1388
 *
 * Pure, headless, float64.
 */
import type { Vec2 } from '../geometry/model'
import type { Move, ToolpathTool, Vec3 } from './model'
import { arcSweep, expandDrill, moveEnd } from './stats'
import type { StockHeights } from './stock-heights'
import { reachSurface, toolProfile } from './tool-profile'

/** The tool's edge is read this far inside its radius (mm), and stock counts this much over it. */
export const RIM_INSET = 0.05
const RIM_DEPTH = 0.05
/**
 * DF1418: stock beside the shank counts from this high on (mm), for a cone steeper than 90° that much
 * higher: slivers of one width. The generator keeps the shank clear by a field of 0.1 mm cells
 * (`LevelRoom`), which on a bevel tells no less.
 */
const SHANK_DEPTH = 0.1
/** How far in from the radius is asked (mm): from there on the field itself is read (TV-1). */
const RIM_WIDTH = 2
/** Places are asked this far apart (mm). */
const RIM_STEP = 0.1
/** A cut reaches this much past its tool's radius (mm): chords and rounded coordinates. */
const REACH_SLACK = 0.005
/** Largest sagitta of an arc's chord (mm). */
const SAGITTA = 0.002
/** The cuts are found by squares of this size (mm). */
const SQUARE = 2
/** How many places of a sloped cut with a shaped tool are read. */
const SLOPE_SAMPLES = 8
const EPS = 1e-9

/** One straight piece of a cut, and the tool that made it. */
interface Cut {
  readonly a: Vec3
  readonly b: Vec3
  readonly tool: CutTool
  /** From a to b, its length in XY squared, its lowest Z and the reach of its tool. */
  readonly dx: number
  readonly dy: number
  readonly l2: number
  readonly low: number
  readonly reach: number
}
const cutOf = (a: Vec3, b: Vec3, tool: CutTool): Cut => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const l2 = dx * dx + dy * dy
  return { a, b, tool, dx, dy, l2, low: Math.min(a[2], b[2]), reach: tool.R + REACH_SLACK }
}
interface CutTool {
  readonly R: number
  readonly flat: boolean
  readonly surface: (rho: number) => number
}

/** The straight pieces of a fed move from `at`: an arc's chords. */
export function chords(at: Vec3, m: Move): (readonly [Vec3, Vec3])[] {
  if (m.kind === 'line') return [[at, m.to]]
  if (m.kind !== 'arc') return []
  const [cx, cy] = m.center
  const r = Math.hypot(at[0] - cx, at[1] - cy)
  const sweep = arcSweep(at, m)
  const n = Math.max(
    1,
    Math.ceil(Math.abs(sweep) / (2 * Math.acos(Math.max(0, 1 - SAGITTA / Math.max(r, EPS))))),
  )
  const a0 = Math.atan2(at[1] - cy, at[0] - cx)
  const out: (readonly [Vec3, Vec3])[] = []
  let a = at
  for (let k = 1; k <= n; k++) {
    const w = a0 + (sweep * k) / n
    const b: Vec3 =
      k === n
        ? m.to
        : [cx + r * Math.cos(w), cy + r * Math.sin(w), at[2] + ((m.to[2] - at[2]) * k) / n]
    out.push([a, b])
    a = b
  }
  return out
}

/** The fed moves of programs, in order: how high they left the stock at a place. */
export class CutHistory {
  private readonly squares = new Map<number, Cut[]>()
  /** Not in `squares` yet: most programs are never asked about most of their moves. */
  private pending: Cut[] = []
  private widest = 0
  private readonly tools = new Map<ToolpathTool, CutTool>()
  /** The cut that answered last: it mostly answers the place beside it too. */
  private last: Cut | undefined

  /** The fed moves of `moves` from `from`; returns the position after the last. */
  add(tool: ToolpathTool, from: Vec3 | undefined, moves: readonly Move[]): Vec3 | undefined {
    const own = this.cutter(tool)
    this.widest = Math.max(this.widest, own.R)
    let at = from
    for (const m of moves) {
      if (m.kind === 'drill') {
        let p: Vec3 = [m.at[0], m.at[1], m.retract]
        for (const x of expandDrill(m)) {
          const to = moveEnd(x)
          if (x.kind === 'line') this.pending.push(cutOf(p, to, own))
          p = to
        }
      } else if (at !== undefined)
        for (const [a, b] of chords(at, m)) this.pending.push(cutOf(a, b, own))
      at = moveEnd(m)
    }
    return at
  }

  private cutter(tool: ToolpathTool): CutTool {
    const known = this.tools.get(tool)
    if (known !== undefined) return known
    const p = toolProfile(tool)
    const own: CutTool = { R: p.radius, flat: p.flat, surface: reachSurface(p) }
    this.tools.set(tool, own)
    return own
  }

  /** The lowest the cuts left the stock at a place, at most Z 0; one at or under `enough` will do. */
  height(x: number, y: number, enough: number): number {
    return this.lowest(x, y, enough, 0)
  }

  /**
   * DF1390: whether one cut alone took all within `around` of a place down to `enough`. The
   * tool counts a little narrower than it is, where `height` counts it a little wider: no chord and
   * no rounded coordinate makes a proof of it.
   */
  took(x: number, y: number, around: number, enough: number): boolean {
    return this.lowest(x, y, enough, around) <= enough
  }

  private lowest(x: number, y: number, enough: number, around: number): number {
    this.sort()
    // a proof starts from nothing cut: an uneven raw top stands higher than Z 0
    let z = around > 0 ? Infinity : 0
    if (this.last !== undefined) {
      z = Math.min(z, heightOf(this.last, x, y, around))
      if (z <= enough) return z
    }
    // a cut is in the squares of places at most half a square apart along it (`sort`)
    const reach = Math.ceil((this.widest + SQUARE / 4) / SQUARE)
    const [i, j] = [Math.floor(x / SQUARE), Math.floor(y / SQUARE)]
    for (let ring = 0; ring <= reach; ring++)
      for (let u = -ring; u <= ring; u++)
        for (let v = -ring; v <= ring; v++) {
          if (Math.max(Math.abs(u), Math.abs(v)) !== ring) continue
          const own = this.squares.get(key(i + u, j + v))
          // the newest first: the cut that cleared the way for a rapid is mostly the last one
          for (let k = (own?.length ?? 0) - 1; k >= 0; k--) {
            const cut = own![k]!
            if (cut.low >= z) continue
            const h = heightOf(cut, x, y, around)
            if (h >= z) continue
            z = h
            if (z > enough) continue
            this.last = cut
            return z
          }
        }
    return z
  }

  private sort(): void {
    for (const cut of this.pending) {
      const { a, b } = cut
      const n = Math.max(1, Math.ceil((2 * Math.hypot(b[0] - a[0], b[1] - a[1])) / SQUARE))
      let before: number | undefined
      for (let k = 0; k <= n; k++) {
        const at = key(
          Math.floor((a[0] + ((b[0] - a[0]) * k) / n) / SQUARE),
          Math.floor((a[1] + ((b[1] - a[1]) * k) / n) / SQUARE),
        )
        if (at === before) continue
        before = at
        const own = this.squares.get(at)
        if (own === undefined) this.squares.set(at, [cut])
        else own.push(cut)
      }
    }
    this.pending = []
  }
}

const key = (i: number, j: number): number => (i + 32768) * 65536 + (j + 32768)

/**
 * How high a cut leaves the stock at a place; ∞ where it does not reach. With `around` (DF1390):
 * at most how high it leaves it anywhere within that distance, ∞ where it does not reach all of it.
 */
function heightOf(cut: Cut, x: number, y: number, around = 0): number {
  const { a, dx, dy, l2, tool } = cut
  const reach = around > 0 ? tool.R - REACH_SLACK - around : cut.reach
  if (reach <= 0) return Infinity
  const px = x - a[0]
  const py = y - a[1]
  const r2 = reach * reach
  const above = (rho: number) => over(tool, rho + around)
  // first of all whether it passes near at all
  if (l2 < EPS) return px * px + py * py > r2 ? Infinity : cut.low + above(Math.hypot(px, py))
  const across = px * dy - py * dx
  if (across * across > r2 * l2) return Infinity
  const u = (px * dx + py * dy) / l2
  const near = u < 0 ? 0 : u > 1 ? 1 : u
  const [ex, ey] = [px - dx * near, py - dy * near]
  if (ex * ex + ey * ey > r2) return Infinity
  const dz = cut.b[2] - a[2]
  const at = (t: number) =>
    a[2] + dz * t + (tool.flat ? 0 : above(Math.hypot(px - dx * t, py - dy * t)))
  if (Math.abs(dz) < EPS) return at(near)
  // a slope is lowest where it goes on to: over the stretch whose tool covers the place
  const half = Math.sqrt(Math.max(0, r2 / l2 - (across * across) / (l2 * l2)))
  const [t0, t1] = [Math.max(0, u - half), Math.min(1, u + half)]
  if (tool.flat) return at(dz < 0 ? t1 : t0)
  let low = at(near)
  for (let k = 0; k <= SLOPE_SAMPLES; k++)
    low = Math.min(low, at(t0 + ((t1 - t0) * k) / SLOPE_SAMPLES))
  return low
}

/** The tool's lower surface at a distance from its axis within its reach. */
const over = (tool: CutTool, rho: number): number =>
  tool.flat ? 0 : tool.surface(Math.min(rho, tool.R))

/** What is known of the stock beyond the field: the moves that made it so. */
export interface StockHistory {
  /** The stock's rectangle (WCS). */
  readonly stock: { readonly from: Vec2; readonly to: Vec2 }
  readonly cuts: CutHistory
  /** The opposite face's cuts, in Z from that face, and the stock's thickness between the two. */
  readonly below?: { readonly cuts: CutHistory; readonly thickness: number }
  /** The field's cells whose stock no moves tell (an earlier run's, `markUnknown`). */
  unknown?: Uint8Array
}

/** Cells around one whose material is not known: a claim holds only those wholly inside it. */
const AROUND = 2

/** Marks the field's cells at and around `cells` ((i, j) pairs, as a claim's) as not known. */
export function markUnknown(f: StockHeights, h: StockHistory, cells: Int32Array): void {
  h.unknown ??= new Uint8Array(f.nx * f.ny)
  for (let q = 0; q < cells.length; q += 2) {
    const [ci, cj] = [cells[q]! - f.i0, cells[q + 1]! - f.j0]
    for (let j = Math.max(0, cj - AROUND); j <= Math.min(f.ny - 1, cj + AROUND); j++)
      for (let i = Math.max(0, ci - AROUND); i <= Math.min(f.nx - 1, ci + AROUND); i++)
        h.unknown[j * f.nx + i] = 1
  }
}

/** Programs whose fed moves cut the stock. */
type CutBy = readonly {
  readonly tool: ToolpathTool
  readonly toolpath: { readonly passes: readonly { readonly moves: readonly Move[] }[] }
}[]

/**
 * The moves that made the field `f` before a setup's program: `earlier`, the setups before it, and
 * `below`, the opposite face's. What an earlier run cut (`cells`) no moves tell.
 */
export function historyBefore(
  f: StockHeights,
  stock: StockHistory['stock'],
  earlier: CutBy,
  below: { readonly thickness: number; readonly cuts: CutBy } | undefined,
  cells: readonly Int32Array[],
): StockHistory {
  const read = (all: CutBy) => {
    const cuts = new CutHistory()
    for (const s of all)
      cuts.add(
        s.tool,
        undefined,
        s.toolpath.passes.flatMap((p) => p.moves),
      )
    return cuts
  }
  const history: StockHistory = {
    stock,
    cuts: read(earlier),
    ...(below === undefined
      ? {}
      : { below: { cuts: read(below.cuts), thickness: below.thickness } }),
  }
  for (const c of cells) markUnknown(f, history, c)
  return history
}

/** Where a rapid meets stock at the tool's edge. */
export interface RimContact {
  /** The tip there (WCS). */
  readonly at: Vec3
  /** The place of the stock under the edge, and its top there. */
  readonly place: Vec2
  readonly material: number
  /** How deep the edge goes into it (mm). */
  readonly depth: number
}

/**
 * The deepest contact of a rapid to `to` (from `from`; absent: only where it ends), `'unknown'`
 * where the field stands in its way and no moves tell, undefined when it is clear.
 */
export function rimContact(
  f: StockHeights,
  h: StockHistory,
  tool: ToolpathTool,
  from: Vec3 | undefined,
  to: Vec3,
): RimContact | 'unknown' | undefined {
  // at or above the stock's top nothing stands in its way
  if (Math.min(to[2], from?.[2] ?? to[2]) >= 0) return undefined
  const profile = toolProfile(tool)
  const [dx, dy] = from === undefined ? [0, 0] : [to[0] - from[0], to[1] - from[1]]
  const length = Math.hypot(dx, dy)
  if (from !== undefined && length < EPS && to[2] >= from[2]) return undefined
  const edge = new EdgeRead(f, h, profile.radius, reachSurface(profile))
  edge.disc(to)
  if (from !== undefined && length >= EPS) {
    // on the way both sides of the tool when it runs level: what its front meets, a side has met or
    // meets. On a slant the front or the back is the deepest at a place, so the whole edge
    if (Math.abs(to[2] - from[2]) < EPS) edge.sides(from, to)
    else for (const tip of placesOn(from, to)) edge.disc(tip)
  }
  return edge.found()
}

/** How deep a rapid's edge goes into stock (mm); 0 when it is clear or no moves tell. */
export function rimDepth(
  f: StockHeights,
  h: StockHistory,
  tool: ToolpathTool,
  from: Vec3 | undefined,
  to: Vec3,
): number {
  const c = rimContact(f, h, tool, from, to)
  return c === undefined || c === 'unknown' ? 0 : c.depth
}

/** What a tool has above its flutes: from `flutes` above the tip on, `radius` wide (mm). */
export interface Shank {
  readonly flutes: number
  readonly radius: number
}

/**
 * DF1418: the deepest contact, on a fed move from `from`, of stock with the shank: what stands at
 * its edge over the flutes. `h` holds the moves before this one. A place meets the shank where the
 * tool's front comes to it: from then on the flutes keep it low.
 */
export function shankContact(
  f: StockHeights,
  h: StockHistory,
  tool: ToolpathTool,
  from: Vec3,
  m: Move,
  { flutes, radius }: Shank,
): RimContact | 'unknown' | undefined {
  if (Math.min(moveEnd(m)[2], from[2]) + flutes >= 0) return undefined
  const steep = tool.angle === undefined ? 1 : 1 / Math.tan((tool.angle * Math.PI) / 360)
  const least = SHANK_DEPTH * Math.max(1, steep)
  const edge = new EdgeRead(f, h, radius, () => flutes, least)
  const pieces = chords(from, m)
  if (pieces.length > 0) edge.disc(from)
  for (const [a, b] of pieces) {
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < EPS) {
      // DF1436: an end mill goes straight down beside a wall too
      if (tool.angle === undefined && b[2] < a[2]) edge.disc(b)
      continue
    }
    if (Math.abs(b[2] - a[2]) < EPS) {
      edge.sides(a, b)
      edge.front(b, a, b)
    } else for (const tip of [...placesOn(a, b), b]) edge.front(tip, a, b)
  }
  return edge.found()
}

/** Places `RIM_STEP` apart on the way a–b, without b. */
function placesOn(a: Vec3, b: Vec3): Vec3[] {
  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / RIM_STEP)
  return Array.from({ length: n }, (_, k): Vec3 => {
    const t = k / n
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
  })
}

/** Reads stock at a tool's edge: the deepest place where it stands over `surface` (above the tip). */
class EdgeRead {
  private worst: RimContact | undefined
  private unknown = false
  private readonly outer: number
  private readonly inner: number
  constructor(
    private readonly f: StockHeights,
    private readonly h: StockHistory,
    radius: number,
    private readonly surface: (rho: number) => number,
    /** Stock is a contact from this much over the surface on (mm); then the deepest found. */
    private deepest = RIM_DEPTH,
  ) {
    this.outer = radius - RIM_INSET
    this.inner = Math.max(0, radius - RIM_WIDTH)
  }

  found(): RimContact | 'unknown' | undefined {
    return this.worst ?? (this.unknown ? 'unknown' : undefined)
  }

  private ask(tip: Vec3, x: number, y: number, rho: number): void {
    const { f, h } = this
    const k = f.cellAt(x, y)
    if (k < 0) return
    const bottom = tip[2] + this.surface(rho)
    const enough = bottom + this.deepest
    if (f.top[k]! <= enough) return
    const { stock } = h
    if (x < stock.from[0] || y < stock.from[1] || x > stock.to[0] || y > stock.to[1]) return
    if (h.unknown?.[k] === 1) {
      this.unknown = true
      return
    }
    const z = h.cuts.height(x, y, enough)
    if (z <= enough) return
    // air from the other side up to there
    if (
      h.below !== undefined &&
      z <= -h.below.thickness - h.below.cuts.height(x, y, -Infinity) + EPS
    )
      return
    this.deepest = z - bottom
    this.worst = { at: tip, place: [x, y], material: z, depth: this.deepest }
  }

  /** The whole edge at a place. */
  disc(tip: Vec3): void {
    for (let r = this.outer; r > this.inner; r -= RIM_STEP) {
      const n = Math.max(1, Math.ceil((2 * Math.PI * r) / RIM_STEP))
      for (let i = 0; i < n; i++) {
        const w = (2 * Math.PI * i) / n
        this.ask(tip, tip[0] + r * Math.cos(w), tip[1] + r * Math.sin(w), r)
      }
    }
  }

  /** The foremost line of the edge at a place on the way a–b: what it comes to there. */
  front(tip: Vec3, a: Vec3, b: Vec3): void {
    const r = this.outer
    if (r <= 0) return
    const ahead = Math.atan2(b[1] - a[1], b[0] - a[0])
    const n = Math.max(1, Math.ceil((Math.PI * r) / RIM_STEP))
    for (let i = 0; i <= n; i++) {
      const w = ahead + Math.PI * (i / n - 0.5)
      this.ask(tip, tip[0] + r * Math.cos(w), tip[1] + r * Math.sin(w), r)
    }
  }

  /** Both sides of the tool on the level way a–b, without its end. */
  sides(a: Vec3, b: Vec3): void {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length]
    for (const tip of placesOn(a, b))
      for (let r = this.outer; r > this.inner; r -= RIM_STEP)
        for (const side of [-r, r]) this.ask(tip, tip[0] - uy * side, tip[1] + ux * side, r)
  }
}

// ── A travel hit the moves disprove (DF1390) ────────────────────────────────────────────────

/** A rapid or travel move the field stands in the way of, as TV-1 reads it. */
export interface TravelWay {
  readonly from: Vec3
  readonly to: Vec3
  /** The tip's lowest on it, taken for all of it. */
  readonly low: number
  /** Kept over the stock within `inner` of the way; outside it the tool may only not touch. */
  readonly margin: number
  readonly inner: number
  /** Within this of either end it may only not touch as well (0: nowhere). */
  readonly ends: number
  /** How much higher than that stock counts (mm). */
  readonly slack: number
}

/** A cell is split in four this often, down to 0.016 mm, before a part of it counts as not known. */
const SPLITS = 5
/** Parts looked at per move; one that needs more is not proven. */
const PARTS_MAX = 40_000

/**
 * Whether the moves prove that nothing stands in a way the field says is blocked: the field holds a
 * cell that two cuts took a part of each at its old height. Proven means that every part of every
 * such cell under the whole tool, to `RIM_INSET` inside its radius, was taken low enough by one
 * single cut. Whatever is not proven (a sliver as thin as the last split, a cell at or around an
 * earlier run's, too many parts) stands.
 */
export function wayIsClear(
  f: StockHeights,
  h: StockHistory,
  tool: ToolpathTool,
  way: TravelWay,
): boolean {
  const { from: a, to: b, low, margin, ends, slack } = way
  const profile = toolProfile(tool)
  const R = profile.radius - RIM_INSET
  if (R <= 0) return false
  const c = f.cell
  // the field asks for the margin over whole cells
  const inner = way.inner + c * Math.SQRT1_2
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const l2 = dx * dx + dy * dy
  const distance = (x: number, y: number): number => {
    const t = l2 > 0 ? ((x - a[0]) * dx + (y - a[1]) * dy) / l2 : 0
    const u = t < 0 ? 0 : t > 1 ? 1 : t
    return Math.hypot(x - a[0] - u * dx, y - a[1] - u * dy)
  }
  /** The lowest the stock has to be within `around` of a place, `d` from the way. */
  const limit = (x: number, y: number, d: number, around: number): number => {
    const near = Math.max(0, d - around)
    const own =
      ends > 0 &&
      Math.min(Math.hypot(x - a[0], y - a[1]), Math.hypot(x - b[0], y - b[1])) + around <= ends
    return (
      low +
      profile.surface(Math.min(near, profile.radius)) -
      (near <= inner && !own ? margin : 0) +
      slack
    )
  }
  const { stock } = h
  const uncut = f.raw?.off ?? 0
  let parts = 0
  const clear = (x: number, y: number, half: number, splits: number): boolean => {
    if (
      x + half <= stock.from[0] ||
      y + half <= stock.from[1] ||
      x - half >= stock.to[0] ||
      y - half >= stock.to[1]
    )
      return true
    const around = half * Math.SQRT2
    const d = distance(x, y)
    if (d - around > R) return true
    const enough = limit(x, y, d, around)
    if (uncut <= enough || h.cuts.took(x, y, around, enough)) return true
    if (splits === 0 || ++parts > PARTS_MAX) return false
    // stock for sure: no need to look further
    if (d <= R && h.cuts.height(x, y, enough) > limit(x, y, d, 0)) return false
    const q = half / 2
    return (
      clear(x - q, y - q, q, splits - 1) &&
      clear(x + q, y - q, q, splits - 1) &&
      clear(x - q, y + q, q, splits - 1) &&
      clear(x + q, y + q, q, splits - 1)
    )
  }
  const cell = (v: number, i0: number, n: number) =>
    Math.min(n - 1, Math.max(0, Math.floor(v / c) - i0))
  const [i0, i1] = [
    cell(Math.min(a[0], b[0]) - R, f.i0, f.nx),
    cell(Math.max(a[0], b[0]) + R, f.i0, f.nx),
  ]
  const [j0, j1] = [
    cell(Math.min(a[1], b[1]) - R, f.j0, f.ny),
    cell(Math.max(a[1], b[1]) + R, f.j0, f.ny),
  ]
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const k = j * f.nx + i
      const [x, y] = [(f.i0 + i + 0.5) * c, (f.j0 + j + 0.5) * c]
      const around = c * Math.SQRT1_2
      const d = distance(x, y)
      // the field is an upper bound over the whole cell
      if (d - around > R || f.standing(k) <= limit(x, y, d, around)) continue
      if (h.unknown?.[k] === 1 || !clear(x, y, c / 2, SPLITS)) return false
    }
  return true
}
