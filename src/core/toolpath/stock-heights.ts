/**
 * The in-process stock height field of a setup (hardening DF64): per 0.5 mm cell an upper bound
 * of the material's top, lowered by feed moves with the tool's real profile (conservative
 * rasterisation: a cell is lowered only to the highest point of the tool's envelope anywhere
 * over it), and the cleared footprint's clamp floor (where the program's tool proves no clamp
 * rises above its envelope). Pure, headless, float64.
 * Doc: docs/modes/safe-links.md#in-process-stock-height-field, #clamps
 */
import { finish, type Stepped } from '../workers/steps'
import type { StockRect } from './beside-stock'
import type { RawOff } from '../library/stock'
import type { Move, ToolpathTool, Vec2, Vec3 } from './model'
import { arcSweep, expandDrill } from './stats'
import { reachSurface, toolProfile } from './tool-profile'

/** Cell size of the field (mm), anchored at the setup's WCS origin. */
export const STOCK_CELL = 0.5

/** Moves a stepped sweep takes between two steps: far under 50 ms, also of a facing's long rows. */
export const MOVES_PER_STEP = 8

/** Largest Z change of one stamped piece of a sloped move or helix (mm). */
const Z_STEP = 0.1
/** Largest sagitta of an arc's chord (mm); added to the stamped distance. */
const CHORD_TOL = 0.01
/** A move at or below the stock top counts for the cleared footprint (mm). */
const AT_TOP = 1e-9
/** A cell lowered within this of its air from below holds no material (mm; float slack). */
const UNDER_SLACK = 1e-6

/** A tool as `StockHeights.stamp` reads it: its radius and lower surface (`tool-profile.ts`). */
interface Stamper {
  readonly R: number
  readonly flat: boolean
  readonly surface: (rho: number) => number
}

/** One straight XY piece of a feed move, stamped at its highest Z. */
interface Piece {
  readonly ax: number
  readonly ay: number
  readonly bx: number
  readonly by: number
  /** The highest tip Z along the piece (its lowest for a vertical piece). */
  readonly z: number
  /** Its lowest tip Z (through-cut test). */
  readonly zMin: number
  /** Added to every distance (an arc chord's sagitta). */
  readonly extra: number
}

/** The feed moves of a toolpath move from `from` as straight pieces; rapids give none. */
export function feedPieces(from: Vec3 | undefined, m: Move, out: Piece[]): Vec3 {
  if (m.kind === 'drill') {
    let at: Vec3 = from ?? [m.at[0], m.at[1], m.retract]
    for (const f of expandDrill(m)) at = feedPieces(at, f, out)
    return [m.at[0], m.at[1], m.retract]
  }
  if (m.kind === 'rapid' || m.kind === 'dwell' || from === undefined) return m.to
  const a = from
  const b = m.to
  if (m.kind === 'line') {
    linePieces(a, b, 0, out)
    return b
  }
  const r = Math.hypot(a[0] - m.center[0], a[1] - m.center[1])
  const sweep = arcSweep(a, m)
  const full = a[0] === b[0] && a[1] === b[1]
  const s = full ? (m.cw ? -2 * Math.PI : 2 * Math.PI) : sweep
  // chords within CHORD_TOL of the arc (sagitta r (1 − cos(θ/2)))
  const maxAngle = r <= CHORD_TOL ? Math.PI : 2 * Math.acos(Math.max(-1, 1 - CHORD_TOL / r))
  const n = Math.max(1, Math.ceil(Math.abs(s) / maxAngle))
  const sag = r * (1 - Math.cos(Math.abs(s) / n / 2))
  const a0 = Math.atan2(a[1] - m.center[1], a[0] - m.center[0])
  let prev: Vec3 = a
  for (let k = 1; k <= n; k++) {
    const t = k / n
    const p: Vec3 =
      k === n
        ? b
        : [
            m.center[0] + r * Math.cos(a0 + s * t),
            m.center[1] + r * Math.sin(a0 + s * t),
            a[2] + (b[2] - a[2]) * t,
          ]
    linePieces(prev, p, sag, out)
    prev = p
  }
  return b
}

function linePieces(a: Vec3, b: Vec3, extra: number, out: Piece[]): void {
  const dz = b[2] - a[2]
  if (Math.abs(b[0] - a[0]) < 1e-9 && Math.abs(b[1] - a[1]) < 1e-9) {
    // vertical: the tool reaches its lowest point at the same XY
    const z = Math.min(a[2], b[2])
    out.push({ ax: a[0], ay: a[1], bx: b[0], by: b[1], z, zMin: z, extra })
    return
  }
  const n = Math.max(1, Math.ceil(Math.abs(dz) / Z_STEP - 1e-9))
  for (let k = 0; k < n; k++) {
    const u0 = k / n
    const u1 = (k + 1) / n
    const z0 = a[2] + dz * u0
    const z1 = a[2] + dz * u1
    out.push({
      ax: a[0] + (b[0] - a[0]) * u0,
      ay: a[1] + (b[1] - a[1]) * u0,
      bx: a[0] + (b[0] - a[0]) * u1,
      by: a[1] + (b[1] - a[1]) * u1,
      z: Math.max(z0, z1),
      zMin: Math.min(z0, z1),
      extra,
    })
  }
}

/** Squared distance from (px, py) to the segment a–b. */
function segDist2(
  px: number,
  py: number,
  ax: number,
  ay: number,
  dx: number,
  dy: number,
  l2: number,
): number {
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0
  if (t < 0) t = 0
  else if (t > 1) t = 1
  const x = px - ax - t * dx
  const y = py - ay - t * dy
  return x * x + y * y
}

/** The XY rectangle the field covers (mm, setup WCS). */
export interface FieldExtent {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

/**
 * The field over `extent` (grown to whole cells anchored at the WCS origin): material top Z0
 * inside the stock rectangle `[o, o + size]` (a cell touching it counts), none (−∞) outside; no
 * clamp floor known (+∞) anywhere. `origin` (o): the stock's front-left corner in the WCS, `−zero`
 * when the setup's work zero is moved (alignment DF78); default the WCS origin.
 */
export class StockHeights {
  /** Index of the first cell column / row (cell i spans [i·c, (i+1)·c]). */
  readonly i0: number
  readonly j0: number
  readonly nx: number
  readonly ny: number
  /** Upper bound of the material's top per cell; −∞ = no material. */
  readonly top: Float64Array
  /** Cells a through cut touched: the freed piece may move, they count at Z0. */
  readonly pinned: Uint8Array
  /** Lowest tool envelope over the whole cell at or below the stock top; +∞ = not cleared. */
  readonly floor: Float64Array
  /**
   * Per cell the Z up to which the column is known air from below (an earlier setup of the
   * opposite face cut up into it, `setUnder`): material lies only between it and `top`, so a
   * cell lowered to it or below holds none (−∞). Absent: nothing cut from below.
   */
  under: Float64Array | undefined
  /**
   * DF987: the stock's rectangle, whose sides a rapid descent keeps clear of (`StockSides`);
   * undefined in a field without upright stock sides (a tilted setup's).
   */
  sides: StockRect | undefined
  /**
   * DF1331: how much higher than `top` the raw face may stand where nothing cut it yet, on an uneven
   * stock. Only what travel reads counts it (`standing`, `height`): what a cut removes, how deep it
   * goes and what it leaves are measured from the nominal top.
   */
  raw: RawOff | undefined
  /** DF1331: cells a claim says were cut though `top` still reads the nominal top there. */
  private claimed: Uint8Array | undefined
  private corners = new Float64Array(0)

  constructor(
    size: Vec2,
    extent: FieldExtent,
    readonly cell = STOCK_CELL,
    origin: Vec2 = [0, 0],
  ) {
    const c = cell
    const [ox, oy] = origin
    this.sides = { x0: ox, y0: oy, x1: ox + size[0], y1: oy + size[1] }
    this.i0 = Math.floor(Math.min(extent.minX, ox) / c) - 1
    this.j0 = Math.floor(Math.min(extent.minY, oy) / c) - 1
    this.nx = Math.floor(Math.max(extent.maxX, ox + size[0]) / c) + 2 - this.i0
    this.ny = Math.floor(Math.max(extent.maxY, oy + size[1]) / c) + 2 - this.j0
    const n = this.nx * this.ny
    this.top = new Float64Array(n).fill(-Infinity)
    this.pinned = new Uint8Array(n)
    this.floor = new Float64Array(n).fill(Infinity)
    this.under = undefined
    this.raw = undefined
    this.claimed = undefined
    for (let j = 0; j < this.ny; j++) {
      const y0 = (this.j0 + j) * c
      if (y0 + c < oy || y0 > oy + size[1]) continue
      for (let i = 0; i < this.nx; i++) {
        const x0 = (this.i0 + i) * c
        if (x0 + c < ox || x0 > ox + size[0]) continue
        this.top[j * this.nx + i] = 0
      }
    }
  }

  /** A copy with its own arrays (DF252: the as-cut claims' support is read on a copy). */
  copy(): StockHeights {
    const out = Object.create(StockHeights.prototype) as StockHeights
    return Object.assign(out, {
      cell: this.cell,
      i0: this.i0,
      j0: this.j0,
      nx: this.nx,
      ny: this.ny,
      top: Float64Array.from(this.top),
      pinned: Uint8Array.from(this.pinned),
      floor: Float64Array.from(this.floor),
      under: this.under === undefined ? undefined : Float64Array.from(this.under),
      corners: new Float64Array(0),
      sides: this.sides,
      raw: this.raw,
      claimed: this.claimed === undefined ? undefined : Uint8Array.from(this.claimed),
    })
  }

  /**
   * Sets the air from below (`under`, per cell; −∞ = none) and empties every cell whose top is
   * already at or below it (a cut from the opposite face went through there).
   */
  setUnder(under: Float64Array): void {
    this.under = under
    for (let k = 0; k < this.top.length; k++)
      if (this.top[k]! <= under[k]! + UNDER_SLACK) this.top[k] = -Infinity
  }

  /** The lowest the material of cell k reaches: its air from below, else −∞. */
  bottom(k: number): number {
    return this.under?.[k] ?? -Infinity
  }

  /** Cell k was cut, whatever `top` reads there: its raw face is gone (`raw`). */
  claim(k: number): void {
    if (this.raw === undefined) return
    this.claimed ??= new Uint8Array(this.top.length)
    this.claimed[k] = 1
  }

  /** The material bound of cell k as travel counts it: an uncut raw face `raw` higher (DF1331). */
  standing(k: number): number {
    const t = this.top[k]!
    // a cut only ever lowers a cell below the nominal top
    return this.raw === undefined || t < 0 || this.claimed?.[k] === 1 ? t : t + this.raw.off
  }

  /** `standing` for a link (a pinned cell counts at least at Z0). */
  height(k: number): number {
    const t = this.standing(k)
    return this.pinned[k] === 1 && t < 0 ? 0 : t
  }

  /** Cell index of a point, or −1 outside the field. */
  cellAt(x: number, y: number): number {
    const i = Math.floor(x / this.cell) - this.i0
    const j = Math.floor(y / this.cell) - this.j0
    return i < 0 || j < 0 || i >= this.nx || j >= this.ny ? -1 : j * this.nx + i
  }

  /**
   * Lowers the material under every feed move of `moves` (from `from`) with `tool`; moves
   * reaching `through` (the setup's through depth, ≤ 0) pin the cells they touch at Z0.
   * Returns the position after the last move.
   */
  cut(
    tool: ToolpathTool,
    from: Vec3 | undefined,
    moves: readonly Move[],
    through: number,
  ): Vec3 | undefined {
    return this.lower(this.stamper(tool), from, moves, through)
  }

  /** `cut` in pieces of `MOVES_PER_STEP` moves (`Stepped`): the same field. */
  *cutting(
    tool: ToolpathTool,
    from: Vec3 | undefined,
    moves: readonly Move[],
    through: number,
  ): Stepped<Vec3 | undefined> {
    const stamp = this.stamper(tool)
    let at = from
    for (let k = 0; k < moves.length; k += MOVES_PER_STEP) {
      at = this.lower(stamp, at, moves.slice(k, k + MOVES_PER_STEP), through)
      yield
    }
    return at
  }

  private lower(
    stamp: Stamper,
    from: Vec3 | undefined,
    moves: readonly Move[],
    through: number,
  ): Vec3 | undefined {
    const pieces: Piece[] = []
    let at = from
    for (const m of moves) at = feedPieces(at, m, pieces)
    for (const p of pieces) {
      this.stamp(stamp, p, 'top')
      if (p.zMin <= through + 1e-6) this.pin(stamp.R, p)
    }
    return at
  }

  /**
   * The cleared footprint: lowers the clamp floor under every feed move at or below the stock top
   * (pass 1, over the whole program). With `stickout`, a move whose tip + stickout stays below
   * `clearance` does not count (the column is known clear only up to there).
   */
  clear(
    tool: ToolpathTool,
    from: Vec3 | undefined,
    moves: readonly Move[],
    clearance: number,
    stickout?: number,
  ): Vec3 | undefined {
    return finish(this.clearing(tool, from, moves, clearance, stickout))
  }

  /** `clear` in pieces, as `cutting`. */
  *clearing(
    tool: ToolpathTool,
    from: Vec3 | undefined,
    moves: readonly Move[],
    clearance: number,
    stickout?: number,
  ): Stepped<Vec3 | undefined> {
    const stamp = this.stamper(tool)
    let at = from
    for (let k = 0; k < moves.length; k += MOVES_PER_STEP) {
      const pieces: Piece[] = []
      for (const m of moves.slice(k, k + MOVES_PER_STEP)) at = feedPieces(at, m, pieces)
      for (const p of pieces) {
        if (p.z > AT_TOP) continue
        if (stickout !== undefined && p.zMin + stickout < clearance) continue
        this.stamp(stamp, p, 'floor')
      }
      yield
    }
    return at
  }

  /**
   * The cleared footprint of a holder part (the envelope rule of a tilted setup, links.ts): a
   * flat disc of `radius` at `zFrom` above the tip of every feed move at or below the stock top
   * lowers the clamp floor (the part filled that column from there up).
   */
  clearPart(radius: number, zFrom: number, moves: readonly Move[]): void {
    finish(this.clearingPart(radius, zFrom, moves))
  }

  /** `clearPart` in pieces, as `cutting`. */
  *clearingPart(radius: number, zFrom: number, moves: readonly Move[]): Stepped<void> {
    const stamp: Stamper = { R: radius, flat: true, surface: () => 0 }
    let at: Vec3 | undefined
    for (let k = 0; k < moves.length; k += MOVES_PER_STEP) {
      const pieces: Piece[] = []
      for (const m of moves.slice(k, k + MOVES_PER_STEP)) at = feedPieces(at, m, pieces)
      for (const p of pieces)
        if (p.z <= AT_TOP) this.stamp(stamp, { ...p, z: p.z + zFrom }, 'floor')
      yield
    }
  }

  /**
   * Lowers `top` or `floor` per cell to the tool's envelope at the cell's farthest point from
   * the piece (the farthest of its corners: distance to a segment is convex), only where the
   * whole cell lies within the tool's radius.
   */
  private stamp(t: Stamper, p: Piece, into: 'top' | 'floor'): void {
    const R = t.R
    const reach = R - p.extra
    if (!(reach > 0)) return
    const c = this.cell
    const ci0 = Math.max(0, Math.floor((Math.min(p.ax, p.bx) - reach) / c) - this.i0)
    const ci1 = Math.min(this.nx - 1, Math.floor((Math.max(p.ax, p.bx) + reach) / c) - this.i0)
    const cj0 = Math.max(0, Math.floor((Math.min(p.ay, p.by) - reach) / c) - this.j0)
    const cj1 = Math.min(this.ny - 1, Math.floor((Math.max(p.ay, p.by) + reach) / c) - this.j0)
    if (ci1 < ci0 || cj1 < cj0) return
    const w = ci1 - ci0 + 2
    const h = cj1 - cj0 + 2
    if (this.corners.length < w * h) this.corners = new Float64Array(w * h * 2)
    const d2 = this.corners
    const dx = p.bx - p.ax
    const dy = p.by - p.ay
    const l2 = dx * dx + dy * dy
    for (let j = 0; j < h; j++) {
      const y = (this.j0 + cj0 + j) * c
      for (let i = 0; i < w; i++)
        d2[j * w + i] = segDist2((this.i0 + ci0 + i) * c, y, p.ax, p.ay, dx, dy, l2)
    }
    const { flat, surface } = t
    const r2 = reach * reach
    const arr = into === 'top' ? this.top : this.floor
    // a column lowered to the air an opposite-face cut left below it holds no material
    const under = into === 'top' ? this.under : undefined
    for (let j = 0; j < h - 1; j++) {
      const row = (cj0 + j) * this.nx
      const k0 = j * w
      for (let i = 0; i < w - 1; i++) {
        const far = Math.max(d2[k0 + i]!, d2[k0 + i + 1]!, d2[k0 + w + i]!, d2[k0 + w + i + 1]!)
        if (far > r2) continue
        const v = flat ? p.z : p.z + surface(Math.sqrt(far) + p.extra)
        const k = row + ci0 + i
        if (v < arr[k]!)
          arr[k] = under !== undefined && v <= under[k]! + UNDER_SLACK ? -Infinity : v
      }
    }
  }

  /** The tool's numbers `stamp` reads, taken once per call. */
  private stamper(tool: ToolpathTool): Stamper {
    const profile = toolProfile(tool)
    return { R: tool.diameter / 2, flat: profile.flat, surface: reachSurface(profile) }
  }

  /** Pins every cell the tool touches at all along the piece. */
  private pin(R: number, p: Piece): void {
    const c = this.cell
    const reach = R + p.extra + c * Math.SQRT1_2
    const ci0 = Math.max(0, Math.floor((Math.min(p.ax, p.bx) - reach) / c) - this.i0)
    const ci1 = Math.min(this.nx - 1, Math.floor((Math.max(p.ax, p.bx) + reach) / c) - this.i0)
    const cj0 = Math.max(0, Math.floor((Math.min(p.ay, p.by) - reach) / c) - this.j0)
    const cj1 = Math.min(this.ny - 1, Math.floor((Math.max(p.ay, p.by) + reach) / c) - this.j0)
    const dx = p.bx - p.ax
    const dy = p.by - p.ay
    const l2 = dx * dx + dy * dy
    const r2 = reach * reach
    for (let j = cj0; j <= cj1; j++) {
      const y = (this.j0 + j + 0.5) * c
      for (let i = ci0; i <= ci1; i++)
        if (segDist2((this.i0 + i + 0.5) * c, y, p.ax, p.ay, dx, dy, l2) <= r2)
          this.pinned[j * this.nx + i] = 1
    }
  }
}
