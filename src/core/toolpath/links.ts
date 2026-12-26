/**
 * Safe links between operations (hardening DF64, phase L1): a post-pass over a setup's ordered,
 * current toolpaths that replaces the climb to the clearance height between two toolpaths of
 * one tool run (no pause between them) by the lowest safe level over the in-process stock and
 * the clamps, and checks every link it writes against the field (the export guard). Pure,
 * deterministic, headless. Doc: docs/modes/safe-links.md
 */
import type { RawOff } from '../library/stock'
import { HOLDER_STOCK_MARGIN } from '../stock/clearance'
import { finish, type Stepped } from '../workers/steps'
import { groundingField, groundTopOver, type TiltGround } from './tilt'
import type { PlannerSettings } from './motion-time'
import {
  claimingField,
  materialFielding,
  TRAVEL_MARGIN,
  type FieldBelow,
  type FieldClaim,
} from './material-check'
import type { Move, MoveRole, Pass, Toolpath, ToolpathTool, Vec3 } from './model'
import { historyBefore } from './rim-check'
import { STOCK_CELL, StockHeights, type FieldExtent } from './stock-heights'
import { moveEnd } from './stats'
import {
  polylineLength,
  raiseTravel,
  raisedToolpaths,
  rapidSeconds,
  type RaisedTravel,
  type TravelEdit,
  type TravelPass,
  type TravelSeed,
} from './travel'

/** Retraction policy between operations (setup field `retraction`, default `minimum`). */
export const RETRACTIONS = ['minimum', 'full'] as const
export type Retraction = (typeof RETRACTIONS)[number]

/** Radial margin of a link's corridor beyond the tool's radius (mm): TV-1's travel margin. */
export const LINK_RADIAL_MARGIN = TRAVEL_MARGIN
/** Link levels are rounded up to this (mm): stable goldens. */
export const LINK_LEVEL_STEP = 0.1

const EPS = 1e-9
/** The guard's slack for float noise (mm). */
const GUARD_SLACK = 1e-6

/** One toolpath of the setup in machining order, with what links need to know about it. */
export interface LinkOperation {
  readonly toolpath: Toolpath
  readonly tool: ToolpathTool
  /** The tool's stickout (mm): the cleared footprint counts only up to the tip + stickout. */
  readonly stickout?: number
  /** A tool change or another `M0` comes before it: it is entered from the clearance height. */
  readonly pauseBefore: boolean
  /**
   * The tool's own holder (DF132 H6, a library tool's override); absent = the setup's
   * `LinkSettings.holder` (the machine's).
   */
  readonly holder?: LinkHolder
  /**
   * Already cut (DF135, docs/modes/cut-state.md): not in the program, so never linked into or
   * out of; its removal still lowers the field for the operations after it.
   */
  readonly cut?: boolean
  /**
   * In the program but not walked by the travel pass (DF225 T2): its start is not in the field (a
   * recut Line or chamfer's as-cut groove or bevel, DF135 C4; any recut unit's when the claims are
   * unknown, without the 2D port, DF252), so it only lowers the field, as the check skips it.
   */
  readonly unchecked?: boolean
}

/** What the links read of the setup's workholding (`WorkholdingObstacles` in plan/workholding). */
export interface LinkObstacles {
  /** mm `floorAlong` keeps around every item, sideways and above (the workholding margin). */
  readonly margin: number
  /** The lowest safe Z over the items for a tool of `radius` along a→b (XY); −∞ when none is near. */
  floorAlong(a: readonly [number, number], b: readonly [number, number], radius: number): number
}

/**
 * The machine's tool holder over the links (hardening DF132 H4, docs/modes/tool-holder.md#travel-links-at-clearance):
 * the collet nut from the nose up `nutLength`, the spindle body above it to infinity (mm).
 */
export interface LinkHolder {
  readonly nutDiameter: number
  readonly nutLength: number
  readonly bodyDiameter: number
  /**
   * How far the nut and body stay above an item's top on a link (mm): the workholding margin, at
   * least the minimum stickout's 5 mm (`STICKOUT_CLEARANCE`), so a link the floor raised never
   * asks for a longer stickout in the read-out (tool-holder.md § Implementation (H4)).
   */
  readonly above: number
}

/**
 * The holder floor (DF132 H4): the lowest tip Z at which the nut and the body of a tool with
 * `stickout` pass every item near a→b. For each part, where the corridor grown by its radius
 * (+ the margin) meets an item: item top + `above` − the part's height above the tip. −∞ without
 * a holder, items or a stickout (today's links).
 */
export function holderFloor(
  obstacles: LinkObstacles | undefined,
  holder: LinkHolder | undefined,
  a: readonly [number, number],
  b: readonly [number, number],
  stickout: number | undefined,
): number {
  if (obstacles === undefined || holder === undefined || stickout === undefined) return -Infinity
  // floorAlong is the item's top + margin: swap the margin for `above`
  const lift = holder.above - obstacles.margin
  const nut = obstacles.floorAlong(a, b, holder.nutDiameter / 2) + lift - stickout
  const body =
    obstacles.floorAlong(a, b, holder.bodyDiameter / 2) + lift - stickout - holder.nutLength
  return Math.max(nut, body)
}

/** A holder part above the tip: its radius and the height of its bottom above the tip (mm). */
interface HolderPart {
  readonly radius: number
  readonly zFrom: number
}

/** The nut from the stickout and the body above the nut (tool-holder.md § Collision envelope). */
function holderParts(holder: LinkHolder | undefined, stickout: number | undefined): HolderPart[] {
  if (holder === undefined || stickout === undefined) return []
  return [
    { radius: holder.nutDiameter / 2, zFrom: stickout },
    { radius: holder.bodyDiameter / 2, zFrom: stickout + holder.nutLength },
  ]
}

/**
 * The envelope rule of a tilted setup (`LinkSettings.envelope`): the lowest tip Z at which a
 * holder part passes a→b. Its bottom stays the margin above the material, read as the holder
 * check reads it on a tilted setup (`groundTopOver` of the segment's box grown by the part's
 * radius + the margin: the truth before the setup, the stock box without one), and above the
 * clamp floor of every cell within its radius + the radial margin that the footprint (stamped by
 * the program's own cutters and holder parts, `StockHeights.clearPart`) does not prove free.
 * Without a ground the field's material stands in.
 */
function envelopeFloor(
  f: StockHeights,
  a: Vec3,
  b: Vec3,
  part: HolderPart,
  s: LinkSettings,
  clamp: number,
): number {
  const c = f.cell
  const half = c / 2
  const grown = part.radius + LINK_RADIAL_MARGIN + half * Math.SQRT2
  const g2 = grown * grown
  const ci0 = Math.floor((Math.min(a[0], b[0]) - grown) / c) - f.i0
  const ci1 = Math.floor((Math.max(a[0], b[0]) + grown) / c) - f.i0
  const cj0 = Math.floor((Math.min(a[1], b[1]) - grown) / c) - f.j0
  const cj1 = Math.floor((Math.max(a[1], b[1]) + grown) / c) - f.j0
  // a corridor leaving the field crosses ground no footprint proves free
  if (ci0 < 0 || cj0 < 0 || ci1 >= f.nx || cj1 >= f.ny) return clamp + s.margin - part.zFrom
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l2 = dx * dx + dy * dy
  let need = -Infinity
  for (let j = cj0; j <= cj1; j++) {
    const y = (f.j0 + j) * c + half
    for (let i = ci0; i <= ci1; i++) {
      const x = (f.i0 + i) * c + half
      let t = l2 > 0 ? ((x - a[0]) * dx + (y - a[1]) * dy) / l2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const ex = x - a[0] - t * dx
      const ey = y - a[1] - t * dy
      if (ex * ex + ey * ey > g2) continue
      const k = j * f.nx + i
      const floor = f.floor[k]!
      const obstacle = floor === Infinity ? clamp : Math.min(floor, clamp)
      need = Math.max(need, s.ground === undefined ? Math.max(obstacle, f.height(k)) : obstacle)
    }
  }
  if (s.ground !== undefined) {
    const r = part.radius + Math.max(LINK_RADIAL_MARGIN, HOLDER_STOCK_MARGIN)
    const top = groundTopOver(
      s.ground,
      [Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r],
      [Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r],
    )
    if (top !== undefined) need = Math.max(need, top)
  }
  return need + s.margin - part.zFrom
}

/**
 * The floor outside the cleared footprint: none with modelled items, else the clamp height; without
 * one unknown, in a trusted setup (DF1157) none.
 */
const clampOf = (s: LinkSettings): number =>
  s.obstacles !== undefined
    ? -Infinity
    : (s.clampHeight ?? (s.trustSetup === true ? -Infinity : Infinity))

/**
 * The tool of a link: its radius, and the holder and stickout of each of the two operations it
 * joins (the holder floor keeps both above the items, H6; a stickout absent = no floor for it).
 */
interface LinkTool {
  readonly radius: number
  readonly holders: readonly {
    readonly holder: LinkHolder | undefined
    readonly stickout: number | undefined
  }[]
}

/**
 * The corridor's need: the field and clamps (`corridorFloor`), the modelled items and the
 * holder floor over them (DF132 H4).
 */
function linkFloor(
  f: StockHeights,
  a: Vec3,
  b: Vec3,
  tool: LinkTool,
  s: LinkSettings,
  clamp = clampOf(s),
): number {
  const need = corridorFloor(f, a, b, tool.radius, s.margin, clamp)
  // the items are in the setup frame, the moves in the WCS: add a moved zero back (alignment S12)
  const [zx, zy] = s.zero ?? [0, 0]
  const sa: [number, number] = [a[0] + zx, a[1] + zy]
  const sb: [number, number] = [b[0] + zx, b[1] + zy]
  const items = s.obstacles?.floorAlong(sa, sb, tool.radius) ?? -Infinity
  const holders = tool.holders.map((h) => holderFloor(s.obstacles, h.holder, sa, sb, h.stickout))
  // a tilted setup: the nut and body over the truth and outside the footprint over the clamps
  const parts =
    s.envelope === true
      ? tool.holders.flatMap((h) =>
          holderParts(h.holder, h.stickout).map((p) => envelopeFloor(f, a, b, p, s, clamp)),
        )
      : []
  return Math.max(need, items, ...holders, ...parts)
}

export interface LinkSettings {
  readonly retraction: Retraction
  /** The setup's clearance height above the stock top (mm). */
  readonly clearance: number
  /** Vertical margin: the setup's retract height (mm). */
  readonly margin: number
  /** How far clamps rise above the stock top (mm); absent = unknown. Ignored with `obstacles`. */
  readonly clampHeight?: number
  /** DF1157: a trusted setup: without a clamp height there are no clamps. */
  readonly trustSetup?: true
  /**
   * The setup's modelled workholding (docs/modes/workholding.md#obstacle-interface-for-df64s-link-pass):
   * when present the clamps are known, every link stays at or above `floorAlong` of its across
   * segment, and `clampHeight` is ignored. Its data (prisms, margin) is part of the cache key.
   */
  readonly obstacles?: LinkObstacles
  /**
   * The machine's tool holder (DF132 H4): with `obstacles`, every link also keeps the nut and the
   * body above the items (`holderFloor`). Absent = the tool alone (today's links).
   */
  readonly holder?: LinkHolder
  /** The stock as it sits in the setup: X, Y extents and thickness (mm). */
  readonly stock: Vec3
  /** The machine's max rate per axis (mm/min), for the link times; absent = not timed. */
  readonly rates?: Vec3
  /** The machine's planner settings (DF220 A7): link times with acceleration; absent = without. */
  readonly planner?: PlannerSettings
  /**
   * The work zero in the setup frame (mm; alignment DF78): the toolpaths are in the WCS, shifted
   * by it, so the stock sits at `−zero` and the obstacles are read at `+zero`. Absent = [0, 0].
   */
  readonly zero?: readonly [number, number]
  /**
   * DF1331: how much higher than Z0 the raw face may stand on an uneven stock: links and the travel
   * pass count it so where nothing cut it yet. Absent = flat, or not known to be uneven.
   */
  readonly raw?: RawOff
  /** The field's cell size (mm); default `STOCK_CELL` (tests: coarser never lowers a link). */
  readonly cell?: number
  /**
   * SM-10c: a tilted setup's stock box, the links' and the travel pass's field top (`groundingField`;
   * SM-10h: under the truth after the earlier setups). Absent = the stock top at Z0.
   */
  readonly ground?: TiltGround
  /**
   * The envelope rule (tilted setups, docs/architecture/stock-model.md#tilted-links-the-envelope-rule):
   * the cleared footprint counts every feed move below the stock top whatever its stickout (the
   * tool, its nut and its body fill the column above the tip), each holder part stamps its own
   * disc at its height, and a lowered link keeps every holder part above the material and the
   * clamps (`envelopeFloor`). Absent = the stickout rule (axis setups: tip + stickout must reach
   * the clearance for a move to count).
   */
  readonly envelope?: boolean
  /**
   * DF1418: the stock is known from the moves before (`SetupTravel.rims`): the travel pass raises
   * rapids into stock at the tool's edge too.
   */
  readonly rims?: true
}

/** One link from operation `from` into operation `index`. */
export interface Link {
  readonly index: number
  /** The program's operation before it: not `index − 1` when already-cut ones lie between (DF1397). */
  readonly from: number
  /** The last point of the earlier toolpath below the clearance height. */
  readonly exit: Vec3
  /** Where the later toolpath's first run of vertical rapids ends. */
  readonly entry: Vec3
  /** The crossing level; the clearance height when not lowered. */
  readonly level: number
  /** What the field and the clamps need under the corridor (−∞ none; +∞ unknown clamps). */
  readonly floor: number
  readonly low: boolean
  /** Rapid time at the clearance height and as linked (s, `rapidSeconds`; 0 untimed). */
  readonly fullSeconds: number
  readonly seconds: number
  /** Rapid length at the clearance height and as linked (mm; DF225 U2). */
  readonly fullLength: number
  readonly length: number
  /**
   * At the clearance height only because the corridor leaves the cleared footprint with no clamp
   * height: the time with a clamp height of 0 (s).
   */
  readonly withClampSeconds?: number
  /** How a lowered link rewrites the two toolpaths (low links only). */
  readonly edit?: LinkEdit
}

/**
 * A lowered link as moves (safe-links.md#where-it-runs): the earlier toolpath's last move (its
 * rapid up to the clearance height) becomes `tail` (up to the level, across), the later
 * toolpath's first `trim` moves (its approach from the clearance height) become `head` (down to
 * the entry). Every point is a rapid's end, in the toolpaths' frame.
 */
export interface LinkEdit {
  readonly trim: number
  readonly tail: readonly Vec3[]
  readonly head: readonly Vec3[]
}

/** An edit with the positions of the two toolpaths it rewrites (`Link.from`, `Link.index`). */
export interface LinkAt extends LinkEdit {
  readonly index: number
  readonly from: number
}

/**
 * A link rapid that passes lower than the field allows (a bug; it blocks the export), or (with
 * `travel`) a move of an operation that breaks TV-1 and that the travel pass cannot raise.
 */
export interface LinkCollision {
  readonly index: number
  readonly from: Vec3
  readonly to: Vec3
  /** The lowest safe Z for that rapid. */
  readonly needed: number
  /** DF225 T2: a move of the operation's own, not a link: its role and the material under it. */
  readonly travel?: {
    readonly role: MoveRole
    readonly rapid: boolean
    readonly material: number
    /** DF1331: only because the raw top may stand this much higher. */
    readonly raw?: RawOff
  }
}

export interface LinksSummary {
  /** Links between operations of one tool run with no pause. */
  readonly count: number
  /** Lowered below the clearance height. */
  readonly low: number
  readonly atClearance: number
  /** Their rapid time as linked (s). */
  readonly seconds: number
  /** Time saved against the clearance height (s). */
  readonly savedSeconds: number
  /** Rapid length saved against the clearance height (mm; DF225 U2). */
  readonly savedLength: number
  /** DF225 T2: runs of rapids the travel pass raised, and the rapid time they add (s). */
  readonly raised: number
  readonly raisedSeconds: number
  /** DF225 U2: the rapid length they add (mm). */
  readonly raisedLength: number
}

export interface SetupLinks {
  /** The toolpaths with their links (same objects where nothing changed). */
  readonly toolpaths: readonly Toolpath[]
  readonly links: readonly Link[]
  readonly summary: LinksSummary
  /** Links a clamp height would lower (no clamp height set): count and seconds saved. */
  readonly clampHeightUnknown?: { readonly links: number; readonly savedSeconds: number }
  readonly collisions: readonly LinkCollision[]
  /** DF225 T2: the runs of rapids the travel pass raised. */
  readonly raised: readonly RaisedTravel[]
}

// ── Toolpath ends ─────────────────────────────────────────────────────────────────────────

const flat = (tp: Toolpath): Move[] => tp.passes.flatMap((p) => p.moves)
const sameXY = (a: Vec3, b: Vec3) => Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS

/** The exit: the toolpath ends with a vertical rapid up to the clearance height from below it. */
function exitOf(tp: Toolpath, clearance: number): Vec3 | undefined {
  const moves = flat(tp)
  const last = moves.at(-1)
  const before = moves.at(-2)
  if (last?.kind !== 'rapid' || before === undefined) return undefined
  const exit = moveEnd(before)
  if (Math.abs(last.to[2] - clearance) > EPS || !(exit[2] < clearance - EPS)) return undefined
  return sameXY(exit, last.to) ? exit : undefined
}

/**
 * The entry: the toolpath starts with a rapid at the clearance height, then its first run of
 * vertical rapids down; `trim` moves lead to it. The entry is at the clearance height when the
 * toolpath feeds straight down from there.
 */
function entryOf(tp: Toolpath, clearance: number): { entry: Vec3; trim: number } | undefined {
  const moves = flat(tp)
  const first = moves[0]
  if (first?.kind !== 'rapid' || Math.abs(first.to[2] - clearance) > EPS) return undefined
  let entry = first.to
  let k = 1
  for (; k < moves.length; k++) {
    const m = moves[k]!
    if (m.kind !== 'rapid' || !sameXY(m.to, entry) || !(m.to[2] < entry[2])) break
    entry = m.to
  }
  return { entry, trim: k }
}

/** The toolpath without its first `n` moves, `head` in front. */
function withHead(tp: Toolpath, n: number, head: readonly Move[]): Toolpath {
  let left = n
  const passes: Pass[] = tp.passes.map((p) => {
    const drop = Math.min(left, p.moves.length)
    left -= drop
    return drop === 0 ? p : { ...p, moves: p.moves.slice(drop) }
  })
  const k = Math.max(
    0,
    passes.findIndex((p) => p.moves.length > 0),
  )
  const at = passes[k]!
  passes[k] = { ...at, moves: [...head, ...at.moves] }
  return { ...tp, passes }
}

/** The toolpath without its last `n` moves, `tail` after them. */
function withTail(tp: Toolpath, n: number, tail: readonly Move[]): Toolpath {
  let left = n
  const passes: Pass[] = [...tp.passes]
  for (let i = passes.length - 1; i >= 0 && left > 0; i--) {
    const p = passes[i]!
    const drop = Math.min(left, p.moves.length)
    left -= drop
    passes[i] = { ...p, moves: p.moves.slice(0, p.moves.length - drop) }
  }
  let k = passes.length - 1
  while (k > 0 && passes[k]!.moves.length === 0) k--
  const at = passes[k]!
  passes[k] = { ...at, moves: [...at.moves, ...tail] }
  return { ...tp, passes }
}

// ── Corridor ──────────────────────────────────────────────────────────────────────────────

/**
 * The lowest Z a horizontal rapid of `tool` from `a` to `b` may run at: over the cells within the
 * tool's radius + the radial margin of the path, the material and the clamp floor + the vertical
 * margin; the cells wholly under the tool at either end (its own column) need only the
 * material and the proven clamp floor, without margin. `clamp`: the floor outside the cleared
 * footprint (the clamp height; +∞ unknown). −∞ when nothing is below.
 */
export function corridorFloor(
  f: StockHeights,
  a: Vec3,
  b: Vec3,
  radius: number,
  margin: number,
  clamp: number,
): number {
  const c = f.cell
  const half = c / 2
  const grown = radius + LINK_RADIAL_MARGIN + half * Math.SQRT2
  const g2 = grown * grown
  const r2 = radius * radius
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l2 = dx * dx + dy * dy
  const ci0 = Math.floor((Math.min(a[0], b[0]) - grown) / c) - f.i0
  const ci1 = Math.floor((Math.max(a[0], b[0]) + grown) / c) - f.i0
  const cj0 = Math.floor((Math.min(a[1], b[1]) - grown) / c) - f.j0
  const cj1 = Math.floor((Math.max(a[1], b[1]) + grown) / c) - f.j0
  // a corridor leaving the field crosses unknown ground: no material, no clamp floor proven
  if (ci0 < 0 || cj0 < 0 || ci1 >= f.nx || cj1 >= f.ny) return clamp + margin
  const far2 = (x: number, y: number, p: Vec3) =>
    (Math.abs(x - p[0]) + half) ** 2 + (Math.abs(y - p[1]) + half) ** 2
  let need = -Infinity
  for (let j = cj0; j <= cj1; j++) {
    const y = (f.j0 + j) * c + half
    for (let i = ci0; i <= ci1; i++) {
      const x = (f.i0 + i) * c + half
      let t = l2 > 0 ? ((x - a[0]) * dx + (y - a[1]) * dy) / l2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const ex = x - a[0] - t * dx
      const ey = y - a[1] - t * dy
      if (ex * ex + ey * ey > g2) continue
      const k = j * f.nx + i
      const material = f.height(k)
      const floor = f.floor[k]!
      if (far2(x, y, a) <= r2 || far2(x, y, b) <= r2) {
        // its own column at either end: the tool stood (or descends) there
        need = Math.max(need, material, floor === Infinity ? -Infinity : floor)
        continue
      }
      need = Math.max(need, Math.max(material, floor === Infinity ? clamp : floor) + margin)
    }
  }
  return need
}

const roundUp = (z: number) => Math.ceil(z / LINK_LEVEL_STEP - 1e-6) * LINK_LEVEL_STEP

/** The XY extent of every move, grown by `grow`. */
function extentOf(ops: readonly LinkOperation[], grow: number): FieldExtent {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const op of ops)
    for (const p of op.toolpath.passes)
      for (const m of p.moves) {
        const [x, y] = moveEnd(m)
        minX = Math.min(minX, x)
        minY = Math.min(minY, y)
        maxX = Math.max(maxX, x)
        maxY = Math.max(maxY, y)
      }
  if (minX === Infinity) return { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  return { minX: minX - grow, minY: minY - grow, maxX: maxX + grow, maxY: maxY + grow }
}

// ── The pass ──────────────────────────────────────────────────────────────────────────────

/**
 * The setup's links and travel (docs/modes/safe-links.md#where-it-runs): pass 1 builds the cleared
 * footprint from the whole program, pass 2 walks the toolpaths in order, links each into the next
 * one of the same tool run without a pause at the lowest safe level over the field, checks the
 * rapids it wrote (the guard) and stamps the toolpath into the field. `retraction: 'full'` keeps
 * every link at the clearance height. Then the travel pass (DF225 T2, `raiseTravel`) walks every
 * move of the linked program over the material check's field, seeded by `seed` (the earlier
 * setups of the face, in this WCS; `below`: the opposite face's, as the check), and raises the
 * runs of rapids that break TV-1; a move it cannot raise is a collision with `travel`.
 */
export function planLinks(
  ops: readonly LinkOperation[],
  s: LinkSettings,
  seed: readonly TravelSeed[] = [],
  claims: readonly FieldClaim[] = [],
  below?: FieldBelow,
): SetupLinks {
  return finish(planningLinks(ops, s, seed, claims, below))
}

/** `planLinks` in pieces (`Stepped`), for the toolpath lane. */
export function* planningLinks(
  ops: readonly LinkOperation[],
  s: LinkSettings,
  seed: readonly TravelSeed[] = [],
  claims: readonly FieldClaim[] = [],
  below?: FieldBelow,
): Stepped<SetupLinks> {
  const clearance = s.clearance
  const out: Toolpath[] = ops.map((o) => o.toolpath)
  const links: Link[] = []
  const collisions: LinkCollision[] = []
  let unknownLinks = 0
  let unknownSaved = 0
  const minimum = s.retraction === 'minimum'
  let field: StockHeights | undefined
  if (minimum && ops.length > 1) {
    // the envelope rule reads the holder parts' corridors too
    const rMax = Math.max(
      ...ops.map((o) => o.tool.diameter / 2),
      ...(s.envelope === true
        ? ops.flatMap((o) => holderParts(o.holder ?? s.holder, o.stickout).map((p) => p.radius))
        : []),
    )
    field = new StockHeights(
      [s.stock[0], s.stock[1]],
      extentOf(ops, rMax + LINK_RADIAL_MARGIN + 2 * (s.cell ?? STOCK_CELL)),
      s.cell ?? STOCK_CELL,
      [-(s.zero?.[0] ?? 0), -(s.zero?.[1] ?? 0)],
    )
    field.raw = s.raw
    // SM-10h: a tilted setup's material starts at its stock box under the earlier setups' truth
    if (s.ground !== undefined) yield* groundingField(field, s.ground)
    for (const op of ops)
      if (s.envelope === true) {
        const moves = flat(op.toolpath)
        yield* field.clearing(op.tool, undefined, moves, clearance)
        for (const p of holderParts(op.holder ?? s.holder, op.stickout))
          yield* field.clearingPart(p.radius, p.zFrom, moves)
      } else yield* field.clearing(op.tool, undefined, flat(op.toolpath), clearance, op.stickout)
  }
  const through = -s.stock[2]
  // the program's operation before (cut ones are not in it, DF135)
  let prev: LinkOperation | undefined
  let from = -1
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!
    if (op.cut === true) {
      if (field !== undefined) yield* field.cutting(op.tool, undefined, flat(op.toolpath), through)
      continue
    }
    if (prev !== undefined && !op.pauseBefore) {
      const exit = exitOf(prev.toolpath, clearance)
      const start = entryOf(op.toolpath, clearance)
      if (exit !== undefined && start !== undefined) {
        const { entry, trim } = start
        const descent = flat(op.toolpath)
          .slice(1, trim)
          .map((m) => moveEnd(m))
        const fullPath: Vec3[] = [
          exit,
          [exit[0], exit[1], clearance],
          [entry[0], entry[1], clearance],
          ...descent,
        ]
        const fullSeconds = rapidSeconds(fullPath, s.rates, s.planner)
        const fullLength = polylineLength(fullPath)
        const full: Link = {
          index: i,
          from,
          exit,
          entry,
          level: clearance,
          floor: Infinity,
          low: false,
          fullSeconds,
          seconds: fullSeconds,
          fullLength,
          length: fullLength,
        }
        let link = full
        if (field !== undefined && entry[2] < clearance - EPS) {
          // one tool run: the nut and body of both operations, each with its stickout (the
          // shorter one decides for one holder; H6: the safe envelope of both holders)
          const tool: LinkTool = {
            radius: op.tool.diameter / 2,
            holders: [prev, op].map((o) => ({
              holder: o.holder ?? s.holder,
              stickout: o.stickout,
            })),
          }
          const needFor = (clamp: number) => linkFloor(field!, exit, entry, tool, s, clamp)
          const levelFor = (need: number) =>
            Math.max(exit[2], entry[2], need === -Infinity ? -Infinity : roundUp(need))
          const floor = needFor(clampOf(s))
          const level = levelFor(floor)
          const path = (z: number): Vec3[] => [
            exit,
            [exit[0], exit[1], z],
            [entry[0], entry[1], z],
            entry,
          ]
          const seconds = (z: number) => rapidSeconds(path(z), s.rates, s.planner)
          if (level < clearance - EPS) {
            const legs = linkMoves(exit, entry, level)
            const edit: LinkEdit = {
              trim,
              tail: legs.tail.map(moveEnd),
              head: legs.head.map(moveEnd),
            }
            link = {
              ...full,
              level,
              floor,
              low: true,
              seconds: seconds(level),
              length: polylineLength(path(level)),
              edit,
            }
            collisions.push(...guard(field, i, exit, [...legs.tail, ...legs.head], tool, s))
          } else if (
            s.clampHeight !== undefined ||
            s.obstacles !== undefined ||
            s.trustSetup === true
          )
            link = { ...full, floor }
          else {
            const zero = levelFor(needFor(0))
            if (zero < clearance - EPS) {
              link = { ...full, floor, withClampSeconds: seconds(zero) }
              unknownLinks++
              unknownSaved += fullSeconds - seconds(zero)
            }
          }
        }
        links.push(link)
      }
    }
    if (field !== undefined) yield* field.cutting(op.tool, undefined, flat(op.toolpath), through)
    prev = op
    from = i
  }
  const low = links.filter((l) => l.low).length
  const linked = linkedToolpaths(
    out,
    links.flatMap((l) =>
      l.edit === undefined ? [] : [{ index: l.index, from: l.from, ...l.edit }],
    ),
  )
  const travel = yield* travelPass(ops, linked, s, seed, claims, below)
  for (const b of travel.blocked)
    collisions.push({
      index: b.index,
      from: b.from,
      to: b.to,
      needed: b.needed,
      travel: {
        role: b.role,
        rapid: b.rapid,
        material: b.material,
        ...(b.raw === undefined ? {} : { raw: b.raw }),
      },
    })
  return {
    toolpaths: travel.toolpaths,
    links,
    summary: {
      count: links.length,
      low,
      atClearance: links.length - low,
      seconds: links.reduce((t, l) => t + l.seconds, 0),
      savedSeconds: links.reduce((t, l) => t + l.fullSeconds - l.seconds, 0),
      savedLength: links.reduce((t, l) => t + l.fullLength - l.length, 0),
      raised: travel.raised.length,
      raisedSeconds: travel.raised.reduce((t, r) => t + r.seconds, 0),
      raisedLength: travel.raised.reduce((t, r) => t + r.length, 0),
    },
    ...(unknownLinks > 0
      ? { clampHeightUnknown: { links: unknownLinks, savedSeconds: unknownSaved } }
      : {}),
    collisions,
    raised: travel.raised,
  }
}

/**
 * The travel pass over the linked program (DF225 T2): the material check's field (the stock at Z0
 * in the WCS, no through pinning, with the air the opposite face's earlier setups left below,
 * `below`), lowered by `seed`, then by the recut units' as-cut `claims` (DF252, as the check),
 * then by the program as it runs.
 */
function* travelPass(
  ops: readonly LinkOperation[],
  linked: readonly Toolpath[],
  s: LinkSettings,
  seed: readonly TravelSeed[],
  claims: readonly FieldClaim[],
  below: FieldBelow | undefined,
): Stepped<TravelPass> {
  const radius = Math.max(
    0,
    ...ops.map((o) => o.tool.diameter / 2),
    ...seed.map((x) => x.tool.diameter / 2),
  )
  const field = yield* materialFielding(
    [s.stock[0], s.stock[1]],
    [-(s.zero?.[0] ?? 0), -(s.zero?.[1] ?? 0)],
    [...linked, ...seed.map((x) => x.toolpath)],
    radius,
    s.ground,
    below,
    s.raw,
  )
  for (const x of seed) yield* field.cutting(x.tool, undefined, flat(x.toolpath), -Infinity)
  yield* claimingField(
    field,
    claims,
    ops.flatMap((o, i) => (o.cut === true ? [{ tool: o.tool, toolpath: linked[i]! }] : [])),
  )
  const zero = [s.zero?.[0] ?? 0, s.zero?.[1] ?? 0] as const
  const history =
    s.rims === undefined
      ? undefined
      : historyBefore(
          field,
          { from: [-zero[0], -zero[1]], to: [s.stock[0] - zero[0], s.stock[1] - zero[1]] },
          seed,
          below,
          claims.map((c) => c.cells),
        )
  return yield* raiseTravel(
    field,
    ops.map((o, i) => ({
      tool: o.tool,
      toolpath: linked[i]!,
      ...(o.cut === true ? { skip: true } : o.unchecked === true ? { skip: true, runs: true } : {}),
    })),
    {
      clearance: s.clearance,
      margin: s.margin,
      step: LINK_LEVEL_STEP,
      ...(s.rates === undefined ? {} : { rates: s.rates }),
      ...(s.planner === undefined ? {} : { planner: s.planner }),
      ...(history === undefined ? {} : { history }),
    },
  )
}

/**
 * The toolpaths with their lowered links applied, in link order (the exported moves). `edits` name
 * the two toolpaths they join by their positions in this very list. A link rewrites both or
 * neither (DF1397): without one of them both stay as generated, which leave and enter at the
 * clearance height.
 */
export function linkedToolpaths(
  toolpaths: readonly Toolpath[],
  edits: readonly LinkAt[],
): Toolpath[] {
  const out = [...toolpaths]
  for (const e of edits) {
    const before = out[e.from]
    const after = out[e.index]
    if (before === undefined || after === undefined || !(e.from < e.index)) continue
    if (flat(before).length === 0 || flat(after).length < e.trim) continue
    out[e.from] = withTail(before, 1, tailMoves(flat(before).at(-2), e.tail))
    out[e.index] = withHead(
      after,
      e.trim,
      e.head.map((to) => ({ kind: 'rapid', to, role: 'approach' })),
    )
  }
  return out
}

/**
 * The moves the machine makes for a setup's generated toolpaths (in setup order): the lowered
 * links' edits (`linkedToolpaths`), then the travel pass's raised runs (`raisedToolpaths`), all by
 * their positions in this list, as `planLinks` numbers them.
 */
export function programToolpaths(
  toolpaths: readonly Toolpath[],
  lowered: readonly LinkAt[],
  raised: readonly { readonly index: number; readonly edit: TravelEdit }[],
): Toolpath[] {
  return raisedToolpaths(linkedToolpaths(toolpaths, lowered), raised)
}

/** A lowered link's edit with the operations it joins, by id (`plan.warning.list`). */
export interface NamedLink extends LinkEdit {
  readonly from: string
  readonly into: string
}

/**
 * `programToolpaths` for a list that need not be the one the links were planned over (hardening
 * DF225, DF1397: the plan and run scenes draw exactly `SetupLinks.toolpaths`, the post's input,
 * without running the passes): the edits as `plan.warning.list` returns them, by operation id. An
 * operation some of whose links cannot be applied (the other one is not in the list) keeps its
 * raised runs out too: they count the moves of the linked toolpath.
 */
export function namedProgram(
  ops: readonly { readonly id: string; readonly toolpath: Toolpath }[],
  lowered: readonly NamedLink[],
  raised: readonly { readonly planOperationId: string; readonly edit: TravelEdit }[],
): Toolpath[] {
  const at = new Map(ops.map((o, i) => [o.id, i]))
  const left = new Set<string>()
  const edits = lowered.flatMap((l): LinkAt[] => {
    const from = at.get(l.from)
    const index = at.get(l.into)
    if (from !== undefined && index !== undefined && from < index) return [{ ...l, from, index }]
    left.add(l.from).add(l.into)
    return []
  })
  return programToolpaths(
    ops.map((o) => o.toolpath),
    edits,
    raised.flatMap((r) => {
      const index = at.get(r.planOperationId)
      return index === undefined || left.has(r.planOperationId) ? [] : [{ index, edit: r.edit }]
    }),
  )
}

/**
 * A link's tail as rapids (`linkMoves`: up at the exit, then across): a point over the one before
 * it is the `retract`, the other the `traverse`. `before`: the move before the exit's rapid up.
 */
function tailMoves(before: Move | undefined, tail: readonly Vec3[]): Move[] {
  let at = before === undefined ? undefined : moveEnd(before)
  return tail.map((to) => {
    const up = at !== undefined && sameXY(at, to)
    at = to
    return { kind: 'rapid', to, role: up ? 'retract' : 'traverse' }
  })
}

/** Up at the exit (the earlier toolpath's tail), across and down (the later one's head). */
function linkMoves(exit: Vec3, entry: Vec3, level: number): { tail: Move[]; head: Move[] } {
  const tail: Move[] = []
  if (level > exit[2] + EPS)
    tail.push({ kind: 'rapid', to: [exit[0], exit[1], level], role: 'retract' })
  if (!sameXY(exit, entry))
    tail.push({ kind: 'rapid', to: [entry[0], entry[1], level], role: 'traverse' })
  const head: Move[] = []
  if (level > entry[2] + EPS) head.push({ kind: 'rapid', to: entry, role: 'approach' })
  return { tail, head }
}

/**
 * The export guard (safe-links.md#verification-on-the-virtual-machine, 1): every rapid written
 * for a link is vertical or horizontal, at most the clearance height, and every horizontal one
 * runs at or above its corridor's floor in the field as it is at that time, the items and the
 * holder floor (DF132 H4).
 */
function guard(
  f: StockHeights,
  index: number,
  exit: Vec3,
  moves: readonly Move[],
  tool: LinkTool,
  s: LinkSettings,
): LinkCollision[] {
  const out: LinkCollision[] = []
  let at = exit
  for (const m of moves) {
    const to = moveEnd(m)
    const vertical = sameXY(at, to)
    const horizontal = Math.abs(to[2] - at[2]) < EPS
    if (m.kind !== 'rapid' || (!vertical && !horizontal) || to[2] > s.clearance + EPS)
      out.push({ index, from: at, to, needed: s.clearance })
    else if (horizontal && !vertical) {
      const needed = linkFloor(f, at, to, tool, s)
      if (to[2] < needed - GUARD_SLACK) out.push({ index, from: at, to, needed })
    }
    at = to
  }
  return out
}
