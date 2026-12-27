/**
 * The material check (hardening DF224, by move role since DF225 T1): a setup's program, move by
 * move in machining order, over its in-process stock (the setup's own cuts so far, earlier setups
 * of the same face, other tiles included).
 * - **Travel** (TV-1): every rapid, whatever its role, and every fed move of class `nonCutting`
 *   with XY motion keep the tool `TRAVEL_MARGIN` above the material under it; a rapid `approach`
 *   straight down may end `APPROACH_MARGIN` above it (MQ3); a move straight up is not checked (it
 *   leaves the material), nor a fed approach straight down (it ends where its entry starts, on
 *   the material: TV-2 measures what it removes).
 * - **Cutting height**: no fed move (cut, entry, fed approach or retract) meets material above
 *   the tool's cutting height (a V-bit's cone, an end mill's flutes): there the shank or the
 *   holder would hit it, as a V-bit did that re-entered a chamfer under the next tile's uncut
 *   ledge (TG #614).
 * - **Engagement** (TV-2, a warning): a fed `link`, `leadIn`, `leadOut` or `approach` removes at
 *   most `ENGAGEMENT_VOLUME` of present material outside its operation's removal region (what its
 *   `cut`, `plunge`, `ramp` and `drill` moves remove).
 * - **Standing material** (DF1115): what a clearing or slope finish leaves above the designed floor
 *   where its tool reaches (`standing-material.ts`), read off the field after the operation.
 * - **Beside the stock** (DF987): a rapid down past the stock's edge keeps `TRAVEL_MARGIN` clear of
 *   its standing side (`beside-stock.ts`, the rule the generators follow).
 * - **Uneven raw top** (DF1331): travel, and only travel, counts the raw face as standing the
 *   stock's flatness higher where nothing cut it yet (`StockHeights.standing`).
 * Pure, headless, float64. Doc: docs/modes/safe-links.md#material-check-df224
 *
 * The field is `StockHeights`: an upper bound of the material's top per 0.5 mm cell. The check
 * reads it `FOOTPRINT_INSET` inside the tool's radius, so a wall the tool passes at its radius
 * (a cell straddling it keeps the wall's height) is not taken for material under the tool.
 */
import { StockSides } from './beside-stock'
import { fluteAboveCone } from '../geometry/chamfer-recess'
import { groundingField, type TiltGround } from './tilt'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import {
  ROLE_CLASS,
  type DrillMove,
  type Move,
  type MoveRole,
  type Toolpath,
  type ToolpathTool,
  type Vec3,
} from './model'
import type { RawOff } from '../library/stock'
import { finish, type Stepped } from '../workers/steps'
import {
  rimContact,
  shankContact,
  type RimContact,
  type Shank,
  wayIsClear,
  type StockHistory,
  type TravelWay,
} from './rim-check'
import { movesBounds } from './span'
import { expandDrill, moveEnd } from './stats'
import {
  feedPieces,
  MOVES_PER_STEP,
  STOCK_CELL,
  StockHeights,
  type FieldExtent,
} from './stock-heights'
import {
  findingStanding,
  STANDING_AREA,
  type FloorTarget,
  type MaterialStanding,
} from './standing-material'
import { ValleyMeter } from './valley'
import { reachSurface, toolProfile } from './tool-profile'

/**
 * Travel stays this far above the material under the tool (mm; TG #616, TV-1): one constant with
 * the links' radial margin (`LINK_RADIAL_MARGIN` is this constant).
 */
export const TRAVEL_MARGIN = 1
/** A rapid approach straight down may end this far above the material (mm; TV-1, MQ3). */
export const APPROACH_MARGIN = 0.5
/** A link, lead or fed approach may remove this much material outside its region (mm³; MQ6). */
export const ENGAGEMENT_VOLUME = 0.5
/** The check reads the field this far inside the tool's radius (mm; two field cells). */
export const FOOTPRINT_INSET = 2 * STOCK_CELL
/** DF691: how much deeper than planned a cut may read on the field (mm; its cells). */
const DEPTH_SLACK = 0.2

/** The deepest cut (mm) that still passes as one of `planned` depth: 10 % and `DEPTH_SLACK` more. */
export const depthAllowed = (planned: number): number => planned * 1.1 + DEPTH_SLACK
/** Float and field slack (mm). */
const SLACK = 0.05
/** SL12: material less than this (mm) over the tip is none. */
const MEETS = 1e-3
/**
 * Most cells an operation's removal region may have (DF251): 2²⁵, ≈ 2.9 × 2.9 m at `STOCK_CELL`
 * (≈ 570 MB); a larger one is refused (`plan.check`, rule `regionTooLarge`) instead of failing
 * the allocation.
 */
export const MAX_REGION_CELLS = 2 ** 25

/** DF1337: a place on an edge that a later operation makes (WCS). */
export interface EdgePlace {
  readonly at: Vec3
  /** Beside it, over the part: where the later operation's metal stands. */
  readonly into: readonly [number, number]
  /** That operation's name. */
  readonly later: string
}

/** DF1337: a chamfer's edges that a later operation makes, and how deep it cuts by itself (mm). */
export interface UncutEdges {
  readonly places: readonly EdgePlace[]
  readonly planned: number
}

/** One toolpath of the setup in machining order, in the setup's WCS. */
export interface MaterialOperation {
  readonly tool: ToolpathTool
  /** DF1436: the radius of an end mill's shank (mm); absent: its edge is not asked. */
  readonly shank?: number
  readonly toolpath: Toolpath
  /** Already cut (DF135) or not in the program: it lowers the field, it is not checked. */
  readonly skip?: boolean
  /** DF1389: a skipped one the program runs all the same: the next operation starts where it ends. */
  readonly runs?: true
  /** DF1314: what of its own cut an earlier run took already, gone when it starts. */
  readonly before?: HeightClaim
  /** DF1314: travel may come as near the material as it likes, but not touch it. */
  readonly touch?: true
  /** DF691: measure its `deepest`. */
  readonly measure?: boolean
  /** DF1337: its edges that a later operation makes. */
  readonly uncut?: UncutEdges | undefined
  /** DF1115: the designed floors the stock is read against once it is cut (a skipped one too). */
  readonly floors?: readonly FloorTarget[]
  /** Whether it cuts at all (all its sections together). */
  readonly cuts?: boolean
  /** SL12: ask whether its fed moves meet any material (`air`). */
  readonly meets?: true
}

export interface MaterialHit {
  /** Index into the checked operations. */
  readonly index: number
  readonly kind: 'travel' | 'cut'
  /** The move's role (a rapid is travel whatever its role). */
  readonly role: MoveRole
  /** Whether the move is a rapid (G0). */
  readonly rapid: boolean
  /** Where the tool tip is (WCS, mm). */
  readonly at: Vec3
  /** The material's top there (mm). */
  readonly material: number
  /** The lowest the material may be: the tip + the margin (travel) or + the cutting height. */
  readonly limit: number
  /** DF987: a rapid down within `TRAVEL_MARGIN` sideways of the stock's standing side. */
  readonly beside?: true
  /** DF1331: a travel hit only because the raw top may stand this much higher. */
  readonly raw?: RawOff
  /** DF1337: the operation to cut first. */
  readonly later?: string
  /** DF1337: a chamfer that goes this deep (mm) under the metal of `later`, instead of `planned`. */
  readonly deep?: { readonly depth: number; readonly planned: number }
  /** DF1388: a rapid into stock at the tool's edge, so deep (mm), and how many rapids do so. */
  readonly rim?: { readonly depth: number; readonly moves: number }
  /** DF1436: an end mill's shank meets it at its edge: how long the flutes under it are (mm). */
  readonly flutes?: number
  /** DF1314: only there when the run before left more than its mark says for certain. */
  readonly unsure?: true
}

/** TV-2: the first fed link, lead or approach of an operation that cuts outside its region. */
export interface MaterialEngagement {
  /** Index into the checked operations. */
  readonly index: number
  readonly role: MoveRole
  /** Where the move ends (WCS, mm). */
  readonly at: Vec3
  /** The present material it removes outside the operation's removal region (mm³). */
  readonly volume: number
  /** How many moves of the operation do so. */
  readonly moves: number
}

export interface MaterialCheck {
  /** TV-1 and cutting-height hits: one travel and one cutting hit per operation at most. */
  readonly hits: readonly MaterialHit[]
  /** TV-2: one per operation at most. */
  readonly engagements: readonly MaterialEngagement[]
  /** DF1115: what operations with `floors` leave standing, one per floor at most. */
  readonly standing: readonly MaterialStanding[]
  /** SL12: the operations asked (`meets`) whose fed moves meet no material. Absent: none. */
  readonly air?: readonly number[]
  /**
   * DF1388: the operations with a rapid where the stock is not known from moves, so that its edge
   * was not checked. Absent: none was (`checkingMaterial` without the history).
   */
  readonly rims?: { readonly unknown: readonly number[] }
  /**
   * DF691: per operation measured, the most material over the tip on its fed moves (mm), read
   * `FOOTPRINT_INSET` (at most half the radius) inside the tool, in the field as it was a little
   * more than the tool's radius of path before (`LaggingField`): the tool's edge alone meets new
   * material. A finishing pass is read at the tool's axis: it takes the stock left on a wall and in
   * a corner at full depth as planned, and cuts a slot only where nothing was roughed. A drilling
   * cycle (DF696): the most one feed of it takes (`drillDepth`).
   */
  readonly deepest?: ReadonlyMap<number, CutDepths>
}

/** DF691: how deep an operation cuts: at most, and by move (`moveKey`). */
export interface CutDepths {
  readonly max: number
  readonly moves: ReadonlyMap<string, number>
}

/** A fed move by what it does and where it ends: the same in two programs of one toolpath. */
const moveKey = (m: Move): string =>
  `${roleOf(m)} ${moveEnd(m)
    .map((v) => v.toFixed(3))
    .join(' ')}`

/**
 * DF691: the deepest cut of `now` that goes deeper than in `planned`, with its limit; undefined:
 * none. A move of both goes by its own depth there, so that a deep entry does not hide a level cut
 * too deep; another one by the planned maximum; none by less than `stepdown`.
 */
export function deeperThanPlanned(
  now: CutDepths | undefined,
  planned: CutDepths | undefined,
  stepdown: number,
): { readonly depth: number; readonly limit: number } | undefined {
  let worst: { depth: number; limit: number } | undefined
  for (const [key, depth] of now?.moves ?? []) {
    const limit = Math.max(stepdown, planned?.moves.get(key) ?? planned?.max ?? 0)
    if (depth > depthAllowed(limit) && (worst === undefined || depth > worst.depth))
      worst = { depth, limit }
  }
  return worst
}

/** TV-1's class: every rapid (G0) whatever its role, and every move whose role is `nonCutting`. */
export function travelMove(m: Move): boolean {
  return m.kind === 'rapid' || (m.kind !== 'drill' && ROLE_CLASS[m.role] === 'nonCutting')
}

/** The roles TV-2 measures (MQ6): fed moves that pass cleared material by design. */
const ENGAGING: ReadonlySet<MoveRole> = new Set(['link', 'leadIn', 'leadOut', 'approach'])
const roleOf = (m: Move): MoveRole => (m.kind === 'drill' ? 'drill' : m.role)

/** The roles that make an operation's removal region. */
const PLANNED: ReadonlySet<MoveRole> = new Set(['cut', 'drill', 'plunge', 'ramp'])

/** DF1115: whether a toolpath has a cutting move. */
export const cutsMaterial = (tp: Toolpath): boolean =>
  tp.passes.some((p) => p.moves.some((m) => m.kind !== 'rapid' && PLANNED.has(roleOf(m))))

/**
 * How high above its tip a tool cuts (mm): a chamfer mill's cone, else its flutes (unknown or 0:
 * no limit).
 */
export function cuttingHeight(tool: ToolpathTool): number {
  if (tool.type === 'chamferMill') {
    // the cone's height at the rim (`tool-profile.ts`)
    const cone = toolProfile(tool).surface(tool.diameter / 2)
    return tool.fluteLength > 0 ? Math.min(cone, tool.fluteLength) : cone
  }
  return tool.fluteLength > 0 ? tool.fluteLength : Infinity
}

/**
 * How high above its tip a V-bit cuts with all its listed flutes (mm): its cone and what they go on
 * above it (`fluteAboveCone`); from there on it is the shank.
 */
export function fluteHeight(tool: ToolpathTool): number {
  const { diameter, tipDiameter = 0, angle, fluteLength } = tool
  if (angle === undefined) return cuttingHeight(tool)
  return cuttingHeight(tool) + fluteAboveCone({ diameter, tipDiameter, angle, fluteLength }, angle)
}

/** What of an operation's tool may not meet stock at its edge (DF1418, DF1436). */
function shankOf({ tool, shank }: MaterialOperation): Shank | undefined {
  if (tool.type === 'chamferMill') return { flutes: fluteHeight(tool), radius: tool.diameter / 2 }
  if (shank === undefined || !(tool.fluteLength > 0)) return undefined
  return { flutes: tool.fluteLength, radius: shank }
}

/** DF1418: where the shank meets stock at its edge on a fed move; the field's word first. */
function shankIn(
  f: StockHeights,
  h: StockHistory,
  tool: ToolpathTool,
  from: Vec3,
  m: Move,
  shank: Shank,
): RimContact | undefined {
  const { flutes, radius } = shank
  // the flutes reach over the stock's top
  if (Math.min(from[2], moveEnd(m)[2]) + flutes >= 0) return undefined
  const pieces: Parameters<typeof feedPieces>[2] = []
  feedPieces(from, m, pieces)
  const stands = pieces.some(
    (p) =>
      highest(f, [p.ax, p.ay, p.zMin], [p.bx, p.by, p.zMin], radius + f.cell) >
      p.zMin + flutes + SLACK,
  )
  if (!stands) return undefined
  const c = shankContact(f, h, tool, from, m, shank)
  return c === 'unknown' ? undefined : c
}

/** Every move of a toolpath in order. */
const flat = (tp: Toolpath): Move[] => tp.passes.flatMap((p) => p.moves)

function extentOf(tps: readonly Toolpath[], grow: number, size: readonly [number, number]) {
  let minX = 0
  let minY = 0
  let maxX = size[0]
  let maxY = size[1]
  for (const tp of tps)
    for (const m of flat(tp)) {
      const p = m.kind === 'drill' ? m.at : m.to
      minX = Math.min(minX, p[0])
      minY = Math.min(minY, p[1])
      maxX = Math.max(maxX, p[0])
      maxY = Math.max(maxY, p[1])
    }
  return { minX: minX - grow, minY: minY - grow, maxX: maxX + grow, maxY: maxY + grow }
}

/**
 * The highest material within `radius` of the XY segment a–b, less the tool's lower surface at
 * its distance (`under`: a V-bit's cone clears the material beside its tip); −∞ when none. `raw`:
 * as travel counts it, an uneven raw face at its highest (DF1331). `ends`: without the cells wholly
 * within that radius of a or b, the tool's own column at either end (as `corridorFloor`, DF1389).
 */
function highest(
  f: StockHeights,
  a: Vec3,
  b: Vec3,
  radius: number,
  under: (rho: number) => number = () => 0,
  raw = false,
  ends = 0,
): number {
  if (!(radius > 0)) return -Infinity
  const c = f.cell
  const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - radius) / c) - f.i0)
  const i1 = Math.min(f.nx - 1, Math.floor((Math.max(a[0], b[0]) + radius) / c) - f.i0)
  const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - radius) / c) - f.j0)
  const j1 = Math.min(f.ny - 1, Math.floor((Math.max(a[1], b[1]) + radius) / c) - f.j0)
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l2 = dx * dx + dy * dy
  const r2 = radius * radius
  const own = (px: number, py: number) =>
    (Math.abs(px) + c / 2) ** 2 + (Math.abs(py) + c / 2) ** 2 <= ends * ends
  let top = -Infinity
  for (let j = j0; j <= j1; j++) {
    const py = (f.j0 + j + 0.5) * c - a[1]
    for (let i = i0; i <= i1; i++) {
      const k = j * f.nx + i
      const h = raw ? f.standing(k) : f.top[k]!
      if (h <= top) continue
      const px = (f.i0 + i + 0.5) * c - a[0]
      if (ends > 0 && (own(px, py) || own(px - dx, py - dy))) continue
      let t = l2 > 0 ? (px * dx + py * dy) / l2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const ex = px - t * dx
      const ey = py - t * dy
      const d2 = ex * ex + ey * ey
      // the field holds a cell at its farthest corner: the tool is read there too
      if (d2 <= r2) top = Math.max(top, h - under(Math.sqrt(d2) + c * Math.SQRT2))
    }
  }
  return top
}

/**
 * The earlier setups of the opposite face (an axis setup's flip), what they cut up into the
 * stock from below: their toolpaths with X, Y mirrored into this setup's WCS and Z left in their
 * own face frame (Z0 on the opposite face), and the stock's thickness between the two faces.
 */
export interface FieldBelow {
  readonly thickness: number
  readonly cuts: readonly { readonly tool: ToolpathTool; readonly toolpath: Toolpath }[]
}

/**
 * The field of a setup: the stock's top at Z0 over `size` from `origin` (−zero), in the WCS.
 * With `below`, each column's air from below (`StockHeights.under`): a cell lowered to it holds
 * no material, as a top pocket that meets a bottom one leaves none there. `raw`: how much higher an
 * uneven raw face may stand (DF1331).
 */
export function materialField(
  size: readonly [number, number],
  origin: readonly [number, number],
  tps: readonly Toolpath[],
  radius: number,
  /** SM-10c: a tilted setup's stock box as the field's top (`groundingField`). */
  ground?: TiltGround,
  below?: FieldBelow,
  raw?: RawOff,
): StockHeights {
  return finish(materialFielding(size, origin, tps, radius, ground, below, raw))
}

/** `materialField` in pieces (`Stepped`). */
export function* materialFielding(
  size: readonly [number, number],
  origin: readonly [number, number],
  tps: readonly Toolpath[],
  radius: number,
  ground?: TiltGround,
  below?: FieldBelow,
  raw?: RawOff,
): Stepped<StockHeights> {
  const extent: FieldExtent = extentOf(tps, radius + 2 * STOCK_CELL, size)
  const f = new StockHeights([size[0], size[1]], extent, STOCK_CELL, [origin[0], origin[1]])
  if (ground !== undefined) {
    yield* groundingField(f, ground)
    f.sides = undefined
  }
  if (below !== undefined && below.cuts.length > 0) yield* underField(f, below)
  f.raw = raw
  return f
}

/**
 * Sets the field's air from below (`below`): the opposite face's cuts lower a copy of the fresh
 * field as they would from their face (conservatively, as any cut), and a column the copy holds
 * at depth d below that face is air up to −thickness + d here.
 */
function* underField(f: StockHeights, below: FieldBelow): Stepped<void> {
  const g = f.copy()
  for (const c of below.cuts) yield* g.cutting(c.tool, undefined, flat(c.toolpath), -Infinity)
  const under = new Float64Array(g.top.length)
  for (let k = 0; k < under.length; k++) {
    const d = g.top[k]!
    under[k] = d === -Infinity ? -Infinity : -below.thickness - d
  }
  f.setUnder(under)
}

/**
 * A recut unit's as-cut claim on the field (hardening DF252): what the plan's removal model says a
 * run already cleared (`asCutStamps`), so its operations are checked against it instead of
 * skipped. Doc: docs/modes/safe-links.md#material-check-df224 (Recut units)
 */
export interface FieldClaim {
  /** Z of the surface the claimed removal stands on (≥ 0: the stock face, WCS). */
  readonly on: number
  /** The claimed floor (Z, WCS). */
  readonly floor: number
  /**
   * The field goes down to `floor + margin` only (the rework margin: the recut re-clears it), and
   * what the removal stands on counts as cut within `margin` of `on`.
   */
  readonly margin: number
  /**
   * The cells wholly inside the claimed region: (i, j) pairs of global cell indices on the
   * `STOCK_CELL` grid anchored at the WCS origin (cell i spans [i·c, (i+1)·c]).
   */
  readonly cells: Int32Array
}

/**
 * Lowers the field by the as-cut claims (DF252), conservatively: only their cells (wholly inside
 * the claimed region), only down to the claimed floor + its margin, and only where what the
 * removal stands on is cut by then (within the margin): a claim on the stock face always; a
 * claim on another surface (a pocket on a pocket's floor) only over cells that the field lowered
 * by `support` (the setup's already-cut operations) or another claim (at its raw floor) already
 * holds that low. A claim placed lower than what it stands on was really cut (DF250) so leaves the
 * field as it is, and the recut's rapids into its air meet the material the check knows of.
 */
export function claimField(
  f: StockHeights,
  claims: readonly FieldClaim[],
  support: readonly { readonly tool: ToolpathTool; readonly toolpath: Toolpath }[],
): void {
  finish(claimingField(f, claims, support))
}

/** `claimField` in pieces (`Stepped`). */
export function* claimingField(
  f: StockHeights,
  claims: readonly FieldClaim[],
  support: readonly { readonly tool: ToolpathTool; readonly toolpath: Toolpath }[],
): Stepped<void> {
  if (claims.length === 0) return
  const s = f.copy()
  for (const x of support) yield* s.cutting(x.tool, undefined, flat(x.toolpath), -Infinity)
  const done = claims.map((c) => new Uint8Array(c.cells.length / 2))
  // a claim may stand on another one (stacked pockets): until nothing more is supported
  for (let changed = true; changed;) {
    yield
    changed = false
    claims.forEach((c, n) => {
      const seen = done[n]!
      for (let q = 0; q < seen.length; q++) {
        if (seen[q] === 1) continue
        const i = c.cells[2 * q]! - f.i0
        const j = c.cells[2 * q + 1]! - f.j0
        if (i < 0 || j < 0 || i >= f.nx || j >= f.ny) {
          seen[q] = 1
          continue
        }
        const k = j * f.nx + i
        if (c.on < -SLACK && s.top[k]! > c.on + c.margin + SLACK) continue
        seen[q] = 1
        changed = true
        s.top[k] = Math.min(s.top[k]!, c.floor)
        const top = Math.min(f.top[k]!, c.floor + c.margin)
        f.top[k] = top <= f.bottom(k) ? -Infinity : top
        f.claim(k)
      }
    })
  }
}

/**
 * DF1314: a removal with a height per cell (a bevel an earlier run cut), of (i, j) pairs of global
 * cell indices as `FieldClaim.cells`; a cell is lowered to its height (WCS) only where the material
 * is no higher than `on`: what the removal was cut into is there by then.
 */
export interface HeightClaim {
  readonly cells: Int32Array
  readonly heights: Float64Array
  readonly on: Float64Array
}

function claimHeights(f: StockHeights, c: HeightClaim): void {
  c.heights.forEach((z, n) => {
    const i = c.cells[2 * n]! - f.i0
    const j = c.cells[2 * n + 1]! - f.j0
    if (i < 0 || j < 0 || i >= f.nx || j >= f.ny) return
    const k = j * f.nx + i
    if (f.top[k]! > c.on[n]! + SLACK || f.top[k]! <= z) return
    f.top[k] = z <= f.bottom(k) ? -Infinity : z
  })
}

/**
 * How TV-1 reads the field for a tool: `FOOTPRINT_INSET` inside its radius, less its lower surface
 * at the distance (a V-bit's cone clears the material beside its tip).
 */
export interface TravelProbe {
  readonly radius: number
  readonly under: (rho: number) => number
  /** DF1390: whether the moves prove that the field is wrong about what stands in a way. */
  readonly clear?: (way: Omit<TravelWay, 'inner' | 'slack'>) => boolean
}

export function travelProbe(tool: ToolpathTool): TravelProbe {
  return { radius: tool.diameter / 2 - FOOTPRINT_INSET, under: reachSurface(toolProfile(tool)) }
}

/**
 * The highest material a horizontal move a→b of the probe passes over (−∞ none), an uneven raw face
 * at its highest unless `raw` is false (DF1331). `ends`: `highest`.
 */
export function travelTop(
  f: StockHeights,
  probe: TravelProbe,
  a: Vec3,
  b: Vec3,
  raw = true,
  ends = 0,
): number {
  return highest(f, a, b, probe.radius, probe.under, raw, ends)
}

/** Where travel comes too close to the material. */
export interface TravelBreak {
  /** Where the tool is lowest. */
  readonly at: Vec3
  readonly material: number
  /** The lowest the material may be. */
  readonly limit: number
  /** DF1331: it keeps its margin over the nominal top, not over a raw face this much higher. */
  readonly raw?: RawOff
}

/** The break of a move a→b whose lowest point is `low`; one over the nominal stock goes first. */
function breakOver(
  f: StockHeights,
  probe: TravelProbe,
  [a, b]: readonly [Vec3, Vec3],
  low: Vec3,
  margin: number,
  ends = 0,
): TravelBreak | undefined {
  const limit = low[2] - margin
  const way = { from: a, to: b, low: low[2], margin, ends }
  const flat = travelTop(f, probe, a, b, false, ends)
  if (flat > limit + SLACK)
    return probe.clear?.(way) === true ? undefined : { at: low, material: flat, limit }
  if (f.raw === undefined) return undefined
  const top = travelTop(f, probe, a, b, true, ends)
  return top > limit + SLACK && probe.clear?.(way) !== true
    ? { at: low, material: top, limit, raw: f.raw }
    : undefined
}

/**
 * TV-1 of one move from `at` over the field as it is (the definition the check and the travel
 * pass share, DF225 T2): undefined when the move is not travel or keeps its margin, else where the
 * tool is lowest, the material's top and the lowest the material may be. Every rapid and every fed
 * `nonCutting` move is travel; a move straight up is not checked (it leaves the material), nor a
 * fed one straight down (it ends where its entry starts, on the material: TV-2 measures it); a
 * rapid `approach` straight down keeps `APPROACH_MARGIN`, the rest `TRAVEL_MARGIN`.
 */
export function travelBreak(
  f: StockHeights,
  probe: TravelProbe,
  at: Vec3,
  m: Move,
  /** DF1314: only what the tool would touch, no margin. */
  touch = false,
): TravelBreak | undefined {
  if (m.kind === 'drill' || !travelMove(m)) return undefined
  const vertical = Math.abs(m.to[0] - at[0]) < 1e-9 && Math.abs(m.to[1] - at[1]) < 1e-9
  if (vertical && (m.to[2] >= at[2] || m.kind !== 'rapid')) return undefined
  const margin = touch ? 0 : vertical && m.role === 'approach' ? APPROACH_MARGIN : TRAVEL_MARGIN
  const low: Vec3 = m.to[2] <= at[2] ? m.to : at
  // a horizontal move from a cut's end: its start is where the tool already is
  return breakOver(f, probe, [vertical ? m.to : at, m.to], low, margin)
}

/**
 * TV-1 of an operation's first move when it is a rapid (DF252): where it comes from is unknown (the
 * link into the operation, the clearance height after a tool change), but it ends at its target,
 * so the tool there keeps at least `APPROACH_MARGIN` over the material under it (as a rapid
 * approach straight down; the least TV-1 allows). Undefined when it does (or is not a rapid).
 */
export function entryBreak(
  f: StockHeights,
  probe: TravelProbe,
  m: Move,
  touch = false,
): TravelBreak | undefined {
  if (m.kind !== 'rapid') return undefined
  return breakOver(f, probe, [m.to, m.to], m.to, touch ? 0 : APPROACH_MARGIN)
}

/** Where the program's operation before ended, and the tool that is in the spindle then (DF1389). */
export interface CameFrom {
  readonly at: Vec3
  readonly tool: string
}

/**
 * Where an operation's first move starts (DF1389): where the program's operation before ended.
 * Undefined at the program's start and after a tool change: the post then knows no X, Y, only that
 * the tool is at the clearance height.
 */
export const startOf = (came: CameFrom | undefined, tool: ToolpathTool): Vec3 | undefined =>
  came?.tool === tool.id ? came.at : undefined

const CLEAR_EPS = 1e-6

/** The heights an operation is entered by (WCS, mm; DF1389). */
export interface EntryHeights {
  /** The setup's clearance height: where the program starts and a new tool goes on from. */
  readonly clearance: number
  /** The links' vertical margin: the setup's retract height. */
  readonly margin: number
}

/**
 * The way an operation's first move takes to its end (DF1389; a rapid's end itself is
 * `entryBreak`'s). From a known `start` a rapid keeps what the links promise (`corridorFloor`): over
 * the material on its way the links' margin, at most `TRAVEL_MARGIN`; under the tool at either end,
 * and all along at the clearance height, which is the user's, it only may not touch. From an
 * unknown one, a move that ends below the clearance height may cross any of the stock on its slant:
 * all of it has to be lower. A fed move from a known start is any fed move (`travelBreak`).
 */
export function wayBreak(
  f: StockHeights,
  probe: TravelProbe,
  start: Vec3 | undefined,
  m: Move,
  o: EntryHeights,
  touch = false,
): TravelBreak | undefined {
  if (m.kind === 'drill') return undefined
  const low = m.to[2] < o.clearance - CLEAR_EPS
  if (start === undefined) {
    if (!low) return undefined
    const limit = m.to[2]
    let flat = -Infinity
    let raw = -Infinity
    for (let k = 0; k < f.top.length; k++) {
      flat = Math.max(flat, f.top[k]!)
      if (f.raw !== undefined) raw = Math.max(raw, f.standing(k))
    }
    if (flat > limit + SLACK) return { at: m.to, material: flat, limit }
    if (f.raw === undefined || raw <= limit + SLACK) return undefined
    return { at: m.to, material: raw, limit, raw: f.raw }
  }
  if (m.kind !== 'rapid') return undefined
  if (Math.abs(m.to[0] - start[0]) < 1e-9 && Math.abs(m.to[1] - start[1]) < 1e-9) return undefined
  const lowest: Vec3 = m.to[2] <= start[2] ? m.to : start
  const hit = breakOver(f, probe, [start, m.to], lowest, 0)
  if (hit !== undefined || touch || (!low && start[2] >= o.clearance - CLEAR_EPS)) return hit
  const margin = Math.min(o.margin, TRAVEL_MARGIN)
  return breakOver(f, probe, [start, m.to], lowest, margin, probe.radius + FOOTPRINT_INSET)
}

/**
 * DF1331: the way into an operation at the clearance height, from where the one before ended
 * (`came`), over an uneven raw top. Nothing can raise it: the height is the user's.
 */
function rawCrossing(
  f: StockHeights,
  probe: TravelProbe,
  came: Vec3 | undefined,
  m: Move,
): TravelBreak | undefined {
  if (f.raw === undefined || came === undefined || m.kind !== 'rapid') return undefined
  const b = travelBreak(f, probe, came, m)
  return b === undefined ? undefined : { ...b, raw: f.raw }
}

/** The hits of each checked operation (`materialCheck` without the engagements). */
export function materialHits(
  f: StockHeights,
  ops: readonly MaterialOperation[],
): AppResult<MaterialHit[]> {
  return materialCheck(f, ops).map((c) => [...c.hits])
}

/**
 * The first travel hit, the first cutting hit and the first engagement of each checked operation,
 * cutting the field as the program goes. Err `plan.check` (rule `regionTooLarge`) when an
 * operation's removal region would have more than `MAX_REGION_CELLS` cells.
 */
export function materialCheck(
  f: StockHeights,
  ops: readonly MaterialOperation[],
  o: MaterialOptions = {},
): AppResult<MaterialCheck> {
  return finish(checkingMaterial(f, ops, o))
}

export interface MaterialOptions {
  /**
   * DF1389: how operations are entered. Absent: only where a first rapid ends is checked.
   */
  readonly entry?: EntryHeights
  /** DF1388: the moves that made the field, to check the rapids at the tool's edge against. */
  readonly history?: StockHistory
}

/** `materialCheck` in pieces (`Stepped`), for the toolpath lane. */
export function* checkingMaterial(
  f: StockHeights,
  ops: readonly MaterialOperation[],
  o: MaterialOptions = {},
): Stepped<AppResult<MaterialCheck>> {
  const { history } = o
  const unknown: number[] = []
  const hits: MaterialHit[] = []
  const engagements: MaterialEngagement[] = []
  const standing: MaterialStanding[] = []
  const air: number[] = []
  const stands = function* (index: number, op: MaterialOperation): Stepped<void> {
    for (const floor of op.floors ?? []) {
      const found = yield* findingStanding(f, op.tool, floor, op.cuts !== false)
      if (found !== undefined) standing.push({ index, ...found })
    }
  }
  const deepest = new Map<number, { max: number; moves: Map<string, number> }>()
  const behind = ops.some((o) => o.measure === true) ? new LaggingField(f.copy()) : undefined
  // DF987: the stock's sides, as the program goes
  const sides = f.sides === undefined ? undefined : new StockSides(f.sides)
  const edgeTop = (x: number, y: number) => {
    const k = f.cellAt(x, y)
    return k < 0 ? -Infinity : f.top[k]!
  }
  const rawEdgeTop = (x: number, y: number) => {
    const k = f.cellAt(x, y)
    return k < 0 ? -Infinity : f.standing(k)
  }
  // where the program's operation before ended
  let came: CameFrom | undefined
  for (const [index, op] of ops.entries()) {
    const moves = flat(op.toolpath)
    if (op.before !== undefined) {
      claimHeights(f, op.before)
      if (behind !== undefined) claimHeights(behind.field, op.before)
    }
    if (op.skip === true) {
      yield* f.cutting(op.tool, undefined, moves, -Infinity)
      behind?.skip(op.tool, moves)
      history?.cuts.add(op.tool, undefined, moves)
      let from: Vec3 | undefined
      for (const m of moves) {
        sides?.cut(op.tool, from, m)
        from = moveEnd(m)
      }
      if (op.runs === true && from !== undefined) came = { at: from, tool: op.tool.id }
      yield* stands(index, op)
      continue
    }
    const field = travelProbe(op.tool)
    const R = field.radius
    // DF1390: a cell two passes took a part of each stands in the field; the moves know better
    const probe: TravelProbe =
      history === undefined
        ? field
        : {
            ...field,
            clear: (way) => wayIsClear(f, history, op.tool, { ...way, inner: R, slack: SLACK }),
          }
    const height = cuttingHeight(op.tool)
    const above = shankOf(op)
    let shank: MaterialHit | undefined
    // DF1418: the shank at its edge, which the field does not show, before the move cuts
    const askShank = (role: MoveRole, from: Vec3 | undefined, m: Move) => {
      if (history === undefined || above === undefined || from === undefined) return
      if (cutting !== undefined || shank !== undefined) return
      const c = shankIn(f, history, op.tool, from, m, above)
      if (c === undefined) return
      shank = {
        index,
        kind: 'cut',
        role,
        rapid: false,
        at: c.at,
        material: c.material,
        limit: c.material - c.depth,
        ...(op.tool.type === 'chamferMill' ? {} : { flutes: above.flutes }),
      }
    }
    let region: StockHeights | undefined
    if (moves.some((m) => m.kind !== 'rapid' && ENGAGING.has(roleOf(m)))) {
      const r = yield* removalRegion(f, op.tool, moves, index)
      if (r.isErr()) return Err(r.unwrapErr())
      region = r.unwrap()
    }
    let travel: MaterialHit | undefined
    let cutting: MaterialHit | undefined
    let beside: MaterialHit | undefined
    let engaged: MaterialEngagement | undefined
    const start = startOf(came, op.tool)
    let rim: (MaterialHit & Required<Pick<MaterialHit, 'rim'>>) | undefined
    let vague = false
    const rimOf = (role: MoveRole, from: Vec3 | undefined, to: Vec3) => {
      if (history === undefined) return
      const c = rimContact(f, history, op.tool, from, to)
      if (c === 'unknown') vague = true
      else if (c !== undefined) {
        const { at, material, depth } = c
        const moves = (rim?.rim.moves ?? 0) + 1
        rim =
          rim === undefined || depth > rim.rim.depth
            ? {
                index,
                kind: 'travel',
                role,
                rapid: true,
                at,
                material,
                limit: material - depth,
                rim: { depth, moves },
              }
            : { ...rim, rim: { ...rim.rim, moves } }
      }
    }
    let at: Vec3 | undefined
    // SL12: whether anything under the whole tool stands higher than its tip on a fed move
    let met = op.meets !== true
    // SL10: how deep a slope finish cuts into the fin of a valley
    const valleys = (op.floors ?? []).flatMap(({ valley, within }) =>
      valley === undefined ? [] : [new ValleyMeter(f, op.tool, valley, within)],
    )
    const deep =
      op.uncut === undefined ? undefined : yield* edgeDepth(f, op.tool, op.uncut, op.toolpath)
    const finishing = new Set(
      op.measure === true
        ? op.toolpath.passes
            .filter((p) => p.kind !== 'rough' && p.kind !== 'through')
            .flatMap((p) => p.moves)
        : [],
    )
    for (const [n, m] of moves.entries()) {
      if (n % MOVES_PER_STEP === 0) yield
      const role = roleOf(m)
      const rapid = m.kind === 'rapid'
      // DF1389: a first move that is fed cuts from where the tool is
      if (n === 0 && !rapid) at = start
      // one that is only the uneven raw top's gives way to one over the nominal stock
      if (travel === undefined || travel.raw !== undefined) {
        const broken =
          at === undefined
            ? (entryBreak(f, probe, m, op.touch) ??
              (o.entry && wayBreak(f, probe, start, m, o.entry, op.touch)) ??
              rawCrossing(f, probe, came?.at, m))
            : travelBreak(f, probe, at, m, op.touch)
        if (broken !== undefined && (travel === undefined || broken.raw === undefined))
          travel = { index, kind: 'travel', role, rapid, ...broken }
      }
      if (history !== undefined) {
        const from = at ?? start
        if (rapid) rimOf(role, from, m.to)
        else if (m.kind === 'drill') {
          let p: Vec3 = [m.at[0], m.at[1], m.retract]
          rimOf(role, from, p)
          for (const x of expandDrill(m)) {
            if (x.kind === 'rapid') rimOf(role, p, x.to)
            else {
              askShank(role, p, x)
              history.cuts.add(op.tool, p, [x])
            }
            p = x.to
          }
        } else {
          askShank(role, at, m)
          history.cuts.add(op.tool, at, [m])
        }
      }
      if (rapid) {
        if (
          (beside === undefined || beside.raw !== undefined) &&
          (at === undefined || m.to[2] < at[2])
        ) {
          const side = (stands: typeof edgeTop) =>
            sides?.standing(op.tool, [m.to[0], m.to[1]], m.to[2], stands)
          const nominal = side(edgeTop)
          const top = nominal ?? (f.raw === undefined ? undefined : side(rawEdgeTop))
          if (top !== undefined && (beside === undefined || nominal !== undefined))
            beside = {
              index,
              kind: 'travel',
              role,
              rapid,
              at: m.to,
              material: top,
              limit: m.to[2],
              beside: true,
              ...(nominal === undefined && f.raw !== undefined ? { raw: f.raw } : {}),
            }
        }
        at = m.to
        continue
      }
      sides?.cut(op.tool, at, m)
      if (m.kind !== 'drill') for (const v of valleys) v.cut(at, m)
      if (op.measure === true) {
        const r = op.tool.diameter / 2
        const inside = r - Math.min(FOOTPRINT_INSET, r / 2)
        let deep = m.kind === 'drill' ? drillDepth(f, m, inside) : 0
        const pieces: Parameters<typeof feedPieces>[2] = []
        if (m.kind !== 'drill') feedPieces(at, m, pieces)
        for (const p of pieces) {
          const top = highest(
            behind!.field,
            [p.ax, p.ay, p.zMin],
            [p.bx, p.by, p.zMin],
            finishing.has(m) ? STOCK_CELL : inside,
          )
          deep = Math.max(deep, top - p.zMin)
        }
        const key = moveKey(m)
        const own = deepest.get(index) ?? { max: 0, moves: new Map<string, number>() }
        own.max = Math.max(own.max, deep)
        own.moves.set(key, Math.max(own.moves.get(key) ?? 0, deep))
        deepest.set(index, own)
      }
      behind?.cut(op.tool, at, m)
      if (!met) {
        const pieces: Parameters<typeof feedPieces>[2] = []
        feedPieces(at, m, pieces)
        met = pieces.some(
          (p) =>
            highest(f, [p.ax, p.ay, p.zMin], [p.bx, p.by, p.zMin], op.tool.diameter / 2) >
            p.zMin + MEETS,
        )
      }
      if (cutting === undefined && Number.isFinite(height)) {
        const pieces: Parameters<typeof feedPieces>[2] = []
        feedPieces(at, m, pieces)
        for (const p of pieces) {
          const top = highest(f, [p.ax, p.ay, p.zMin], [p.bx, p.by, p.zMin], R)
          if (top > p.zMin + height + SLACK) {
            cutting = {
              index,
              kind: 'cut',
              role,
              rapid,
              at: [p.ax, p.ay, p.zMin],
              material: top,
              limit: p.zMin + height,
            }
            break
          }
        }
      }
      if (region !== undefined && at !== undefined && ENGAGING.has(role)) {
        const volume = outsideVolume(f, region, op.tool, at, m)
        if (volume > ENGAGEMENT_VOLUME)
          engaged =
            engaged === undefined
              ? { index, role, at: moveEnd(m), volume, moves: 1 }
              : { ...engaged, moves: engaged.moves + 1 }
        at = moveEnd(m)
        continue
      }
      at = f.cut(op.tool, at, [m], -Infinity) ?? at
    }
    if (at !== undefined) came = { at, tool: op.tool.id }
    const moved = (travel?.raw === undefined ? travel : undefined) ?? beside ?? travel
    if (moved !== undefined || rim !== undefined) hits.push((moved ?? rim)!)
    if (vague) unknown.push(index)
    const later = deep?.later ?? op.uncut?.places[0]?.later
    cutting ??= shank
    if (cutting !== undefined) hits.push({ ...cutting, ...(later === undefined ? {} : { later }) })
    else if (deep !== undefined) hits.push({ index, kind: 'cut', rapid: false, ...deep })
    if (engaged !== undefined) engagements.push(engaged)
    if (!met && moves.length > 0) air.push(index)
    for (const v of valleys) {
      const found = v.found(STANDING_AREA)
      if (found !== undefined) standing.push({ index, ...found })
    }
    yield* stands(index, op)
  }
  return Ok({
    hits,
    engagements,
    standing,
    ...(air.length === 0 ? {} : { air }),
    ...(history === undefined ? {} : { rims: { unknown } }),
    ...(deepest.size === 0 ? {} : { deepest }),
  })
}

type EdgeDepth = Pick<MaterialHit, 'role' | 'at' | 'material' | 'limit' | 'later' | 'deep'>

/**
 * DF1337: where a chamfer's `toolpath` goes deepest under metal that a later operation takes off
 * its edge, when that is more than it cuts by itself. The metal is read as the operation finds it,
 * before its first level: `planned` is its whole depth (DF1338).
 */
function* edgeDepth(
  f: StockHeights,
  tool: ToolpathTool,
  { places, planned }: UncutEdges,
  toolpath: Toolpath,
): Stepped<EdgeDepth | undefined> {
  const { surface } = toolProfile(tool)
  const most = depthAllowed(planned)
  let worst: EdgeDepth | undefined
  const standing = places.flatMap((p) => {
    const cell = f.cellAt(p.into[0], p.into[1])
    const top = cell < 0 ? -Infinity : f.top[cell]!
    return top > p.at[2] + DEPTH_SLACK ? [{ ...p, top }] : []
  })
  if (standing.length === 0) return undefined
  let at: Vec3 | undefined
  for (const pass of toolpath.passes)
    for (const [n, m] of pass.moves.entries()) {
      if (n % MOVES_PER_STEP === 0) yield
      const pieces: Parameters<typeof feedPieces>[2] = []
      feedPieces(at, m, pieces)
      at = moveEnd(m)
      for (const q of pieces)
        for (const p of standing) {
          const [dx, dy] = [q.bx - q.ax, q.by - q.ay]
          const l2 = dx * dx + dy * dy
          const along = (p.at[0] - q.ax) * dx + (p.at[1] - q.ay) * dy
          const u = l2 > 0 ? Math.min(1, Math.max(0, along / l2)) : 0
          const [x, y] = [q.ax + u * dx, q.ay + u * dy]
          const d = Math.hypot(p.at[0] - x, p.at[1] - y)
          if (d >= tool.diameter / 2) continue
          const depth = p.top - q.zMin - surface(d)
          if (depth <= Math.max(most, worst?.deep?.depth ?? 0)) continue
          worst = {
            role: roleOf(m),
            at: [x, y, q.zMin],
            material: p.top,
            limit: p.top - depth + planned,
            later: p.later,
            deep: { depth, planned },
          }
        }
    }
  return worst
}

/**
 * DF696: the most material one feed of a drilling cycle takes (mm): its first peck from the
 * material's top over the hole, each later one from the depth before it, a simple cycle the whole
 * hole. Read in the field as it is: a drill leaves nothing beside its axis to lag behind.
 */
function drillDepth(f: StockHeights, m: DrillMove, radius: number): number {
  const at: Vec3 = [m.at[0], m.at[1], m.bottom]
  let top = highest(f, at, at, radius)
  let deep = 0
  for (const x of expandDrill(m)) {
    if (x.kind !== 'line') continue
    deep = Math.max(deep, top - x.to[2])
    top = Math.min(top, x.to[2])
  }
  return deep
}

/**
 * A field cut behind the tool by its radius and `FOOTPRINT_INSET` of path, so that what its axis
 * comes to is still there (`MaterialCheck.deepest`).
 */
class LaggingField {
  private queue: { tool: ToolpathTool; from: Vec3 | undefined; move: Move; length: number }[] = []
  constructor(readonly field: StockHeights) {}

  cut(tool: ToolpathTool, from: Vec3 | undefined, move: Move): void {
    const to = moveEnd(move)
    const lag = tool.diameter / 2 + FOOTPRINT_INSET
    const length = from === undefined ? 0 : Math.hypot(to[0] - from[0], to[1] - from[1])
    this.queue.push({ tool, from, move, length })
    let after = this.queue.reduce((s, q) => s + q.length, 0)
    while (this.queue.length > 0 && (after -= this.queue[0]!.length) >= lag) this.next()
  }

  skip(tool: ToolpathTool, moves: readonly Move[]): void {
    while (this.queue.length > 0) this.next()
    this.field.cut(tool, undefined, moves, -Infinity)
  }

  private next(): void {
    const q = this.queue.shift()!
    this.field.cut(q.tool, q.from, [q.move], -Infinity)
  }
}

/**
 * An operation's removal region (TV-2) on the grid of `f`: per cell the lowest its `cut`,
 * `plunge`, `ramp` and `drill` moves take the material, +∞ where they never reach. Err when it
 * would have more than `MAX_REGION_CELLS` cells.
 */
function* removalRegion(
  f: StockHeights,
  tool: ToolpathTool,
  moves: readonly Move[],
  index: number,
): Stepped<AppResult<StockHeights>> {
  const c = f.cell
  // liberal where the field is conservative: a cell the tool touches at all counts (the tool
  // grown by a cell's diagonal), so the cells a pass grazes at its radius (a facing row's end at
  // the stock corner) are in its region, and a warning means material well outside it
  const grown: ToolpathTool = { ...tool, diameter: tool.diameter + 2 * Math.SQRT2 * c }
  // over the operation's moves only, on f's grid (both anchored at the WCS origin); an arc by what
  // it sweeps (its ends and the axis extremes it passes, DF251), not its whole circle: a
  // near-straight arc's centre may be metres away
  const { lo, hi } = movesBounds(moves) ?? { lo: [0, 0], hi: [0, 0] }
  const R = grown.diameter / 2 + 2 * c
  const extent: FieldExtent = { minX: lo[0] - R, minY: lo[1] - R, maxX: hi[0] + R, maxY: hi[1] + R }
  const w = extent.maxX - extent.minX
  const h = extent.maxY - extent.minY
  const cells = (w / c + 3) * (h / c + 3)
  if (!(cells <= MAX_REGION_CELLS))
    return fail(
      'plan.check',
      `An operation's moves span ${Math.round(w)} × ${Math.round(h)} mm, more than the material check holds`,
      {
        where: 'removalRegion',
        data: { index, cells: Math.round(cells), limit: MAX_REGION_CELLS },
        issues: [
          {
            path: [index],
            rule: 'regionTooLarge',
            message: `The operation's moves span ${Math.round(w)} × ${Math.round(h)} mm.`,
            params: { width: w, height: h, cells, limit: MAX_REGION_CELLS },
          },
        ],
      },
    )
  const region = new StockHeights([0, 0], extent, c, [extent.minX, extent.minY])
  region.top.fill(Infinity)
  let at: Vec3 | undefined
  for (const [n, m] of moves.entries()) {
    if (n % MOVES_PER_STEP === 0) yield
    if (m.kind !== 'rapid' && PLANNED.has(roleOf(m))) region.cut(grown, at, [m], -Infinity)
    at = moveEnd(m)
  }
  return Ok(region)
}

/** The removal region's floor at f's cell (i, j); +∞ outside it. */
function floorAt(f: StockHeights, region: StockHeights, i: number, j: number): number {
  const ri = f.i0 + i - region.i0
  const rj = f.j0 + j - region.j0
  if (ri < 0 || rj < 0 || ri >= region.nx || rj >= region.ny) return Infinity
  return region.top[rj * region.nx + ri]!
}

/**
 * Cuts the field by one fed move from `at` and returns the present material it removed below the
 * operation's removal region (mm³).
 */
function outsideVolume(
  f: StockHeights,
  region: StockHeights,
  tool: ToolpathTool,
  at: Vec3,
  m: Move,
): number {
  const pieces: Parameters<typeof feedPieces>[2] = []
  feedPieces(at, m, pieces)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of pieces) {
    minX = Math.min(minX, p.ax, p.bx)
    minY = Math.min(minY, p.ay, p.by)
    maxX = Math.max(maxX, p.ax, p.bx)
    maxY = Math.max(maxY, p.ay, p.by)
  }
  if (!(minX <= maxX)) {
    f.cut(tool, at, [m], -Infinity)
    return 0
  }
  const c = f.cell
  const R = tool.diameter / 2 + c
  const i0 = Math.max(0, Math.floor((minX - R) / c) - f.i0)
  const i1 = Math.min(f.nx - 1, Math.floor((maxX + R) / c) - f.i0)
  const j0 = Math.max(0, Math.floor((minY - R) / c) - f.j0)
  const j1 = Math.min(f.ny - 1, Math.floor((maxY + R) / c) - f.j0)
  const w = i1 - i0 + 1
  const before = new Float64Array(Math.max(0, w * (j1 - j0 + 1)))
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) before[(j - j0) * w + i - i0] = f.top[j * f.nx + i]!
  f.cut(tool, at, [m], -Infinity)
  let volume = 0
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const k = j * f.nx + i
      const was = before[(j - j0) * w + i - i0]!
      // an emptied column (air from below, `StockHeights.under`) lost its material down to there
      const now = Math.max(f.top[k]!, f.bottom(k))
      if (was === -Infinity || !(now < was)) continue
      volume += Math.max(0, Math.min(was, floorAt(f, region, i, j)) - now)
    }
  return volume * c * c
}
