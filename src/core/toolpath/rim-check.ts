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
const RIM_INSET = 0.05
const RIM_DEPTH = 0.05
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
      } else if (at !== undefined && m.kind === 'line') this.pending.push(cutOf(at, m.to, own))
      else if (at !== undefined && m.kind === 'arc') {
        const [cx, cy] = m.center
        const r = Math.hypot(at[0] - cx, at[1] - cy)
        const sweep = arcSweep(at, m)
        const n = Math.max(
          1,
          Math.ceil(Math.abs(sweep) / (2 * Math.acos(Math.max(0, 1 - SAGITTA / Math.max(r, EPS))))),
        )
        const a0 = Math.atan2(at[1] - cy, at[0] - cx)
        let a: Vec3 = at
        for (let k = 1; k <= n; k++) {
          const w = a0 + (sweep * k) / n
          const b: Vec3 =
            k === n
              ? m.to
              : [cx + r * Math.cos(w), cy + r * Math.sin(w), at[2] + ((m.to[2] - at[2]) * k) / n]
          this.pending.push(cutOf(a, b, own))
          a = b
        }
      }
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
    this.sort()
    let z = 0
    if (this.last !== undefined) {
      z = Math.min(z, heightOf(this.last, x, y))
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
            const h = heightOf(cut, x, y)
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

/** How high a cut leaves the stock at a place; ∞ where it does not reach. */
function heightOf(cut: Cut, x: number, y: number): number {
  const { a, dx, dy, l2, reach, tool } = cut
  const px = x - a[0]
  const py = y - a[1]
  const r2 = reach * reach
  // first of all whether it passes near at all
  if (l2 < EPS) return px * px + py * py > r2 ? Infinity : cut.low + over(tool, Math.hypot(px, py))
  const across = px * dy - py * dx
  if (across * across > r2 * l2) return Infinity
  const u = (px * dx + py * dy) / l2
  const near = u < 0 ? 0 : u > 1 ? 1 : u
  const [ex, ey] = [px - dx * near, py - dy * near]
  if (ex * ex + ey * ey > r2) return Infinity
  const dz = cut.b[2] - a[2]
  const at = (t: number) =>
    a[2] + dz * t + (tool.flat ? 0 : over(tool, Math.hypot(px - dx * t, py - dy * t)))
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
  const R = profile.radius - RIM_INSET
  if (R <= 0) return undefined
  const surface = reachSurface(profile)
  const inner = Math.max(0, profile.radius - RIM_WIDTH)
  let worst: RimContact | undefined
  let deepest = RIM_DEPTH
  let unknown = false
  const ask = (tip: Vec3, x: number, y: number, rho: number) => {
    const k = f.cellAt(x, y)
    if (k < 0) return
    const bottom = tip[2] + surface(rho)
    if (f.top[k]! <= bottom + deepest) return
    const { stock } = h
    if (x < stock.from[0] || y < stock.from[1] || x > stock.to[0] || y > stock.to[1]) return
    if (h.unknown?.[k] === 1) {
      unknown = true
      return
    }
    const z = h.cuts.height(x, y, bottom + deepest)
    if (z <= bottom + deepest) return
    // air from the other side up to there
    if (
      h.below !== undefined &&
      z <= -h.below.thickness - h.below.cuts.height(x, y, -Infinity) + EPS
    )
      return
    deepest = z - bottom
    worst = { at: tip, place: [x, y], material: z, depth: deepest }
  }
  const disc = (tip: Vec3) => {
    for (let r = R; r > inner; r -= RIM_STEP) {
      const n = Math.max(1, Math.ceil((2 * Math.PI * r) / RIM_STEP))
      for (let i = 0; i < n; i++) {
        const w = (2 * Math.PI * i) / n
        ask(tip, tip[0] + r * Math.cos(w), tip[1] + r * Math.sin(w), r)
      }
    }
  }
  const [dx, dy] = from === undefined ? [0, 0] : [to[0] - from[0], to[1] - from[1]]
  const length = Math.hypot(dx, dy)
  if (from !== undefined && length < EPS && to[2] >= from[2]) return undefined
  disc(to)
  if (from !== undefined && length >= EPS) {
    // on the way both sides of the tool when it runs level: what its front meets, a side has met or
    // meets. On a slant the front or the back is the deepest at a place, so the whole edge
    const level = Math.abs(to[2] - from[2]) < EPS
    const n = Math.ceil(length / RIM_STEP)
    for (let k = 0; k < n; k++) {
      const t = k / n
      const tip: Vec3 = [from[0] + dx * t, from[1] + dy * t, from[2] + (to[2] - from[2]) * t]
      if (!level) {
        disc(tip)
        continue
      }
      for (let r = R; r > inner; r -= RIM_STEP)
        for (const side of [-r, r])
          ask(tip, tip[0] - (dy / length) * side, tip[1] + (dx / length) * side, r)
    }
  }
  return worst ?? (unknown ? 'unknown' : undefined)
}
