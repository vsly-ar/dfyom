/**
 * The slope finish of a sloped floor (hardening DF280): passes across the slope (along the hinge,
 * constant Z) or along it, the tool resting on the inclined plane by its own profile (no point of
 * the tool below the plane), the passes as far apart as the target scallop allows. One numeric
 * rule covers a ball, a bull nose, a tapered ball and a V-bit: a V-bit or taper whose flank lies
 * on the slope gets the flank's width per pass (flank passes).
 * Doc: docs/modes/sloped-floor.md#finishing-the-slope-pass
 *
 * Pure, headless, deterministic.
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import type { Region } from '../geometry/2d/model'
import { slopeUphill, slopeZ, type SlopeFloor } from '../geometry/slope'
import { noSteps, type Steps } from '../workers/steps'
import { commonIssues, toolpath } from './common'
import { clipLine, flattenRegion } from './decor-geometry'
import type { DecorInput } from './decorative'
import type { Toolpath, Vec2, Vec3 } from './model'
import { OVER_BOTTOM } from './beside-stock'
import { cuttingHeight, FOOTPRINT_INSET, TRAVEL_MARGIN } from './material-check'
import { MoveBuilder } from './path'
import { STOCK_CELL } from './stock-heights'
import { toolProfile, type ToolProfile } from './tool-profile'

/**
 * DF891: the sides of the region a pass margin applies to, in the operation's face frame (u = the
 * face's X, v = its Y): Left, Right, Front, Back as the face sees them.
 * Doc: docs/plans/proposal-pass-margins.md#the-parameter
 */
export const MARGIN_SIDES = ['uMin', 'uMax', 'vMin', 'vMax'] as const
export type MarginSide = (typeof MARGIN_SIDES)[number]

/** DF891: a box in the face frame: min u, min v, max u, max v (±∞ where unbounded). */
export type Box = readonly [number, number, number, number]

/**
 * DF891: the box the tool centre stays in with a pass margin: `bounds` (the tool-centre region's
 * box) moved in by `margin` on each of `sides`, unbounded on the others; undefined without a
 * margin (0, no side or no bounds).
 * Doc: docs/plans/proposal-pass-margins.md#the-toolpath
 */
export function marginBox(
  bounds: Box | undefined,
  margin: number | undefined,
  sides: readonly MarginSide[] | undefined,
): Box | undefined {
  if (bounds === undefined || !(margin !== undefined && margin > 0)) return undefined
  if (sides === undefined || sides.length === 0) return undefined
  const has = (x: MarginSide) => sides.includes(x)
  return [
    has('uMin') ? bounds[0] + margin : -Infinity,
    has('vMin') ? bounds[1] + margin : -Infinity,
    has('uMax') ? bounds[2] - margin : Infinity,
    has('vMax') ? bounds[3] - margin : Infinity,
  ]
}

/** The range of `box`'s points along `n` (±∞ where it is unbounded that way). */
function boxRange(box: Box, n: Vec2): [number, number] {
  const along = (k: number, lo: number, hi: number): [number, number] =>
    Math.abs(k) < 1e-12 ? [0, 0] : k > 0 ? [k * lo, k * hi] : [k * hi, k * lo]
  const [a0, a1] = along(n[0], box[0], box[2])
  const [b0, b1] = along(n[1], box[1], box[3])
  return [a0 + b0, a1 + b1]
}

/** The part of segment a–c inside `box` (Liang–Barsky), undefined when none. */
function clipToBox(a: Vec2, c: Vec2, box: Box): [Vec2, Vec2] | undefined {
  let t0 = 0
  let t1 = 1
  const d: Vec2 = [c[0] - a[0], c[1] - a[1]]
  for (const [p, q] of [
    [-d[0], a[0] - box[0]],
    [d[0], box[2] - a[0]],
    [-d[1], a[1] - box[1]],
    [d[1], box[3] - a[1]],
  ] as const) {
    if (Math.abs(p) < 1e-15) {
      if (q < 0) return undefined
      continue
    }
    const r = q / p
    if (p < 0) t0 = Math.max(t0, r)
    else t1 = Math.min(t1, r)
  }
  if (t1 - t0 <= 1e-12) return undefined
  const at = (t: number): Vec2 => [a[0] + d[0] * t, a[1] + d[1] * t]
  return [at(t0), at(t1)]
}

/**
 * DF982: the way every row runs, and the side the first row is on (+1: left of the way), so that
 * the cutter (M3, clockwise seen from above) climbs: the material it takes is on the right of its
 * way, as it is when a pocket's walls are cut counter-clockwise. Across the slope that material
 * stands uphill of the axis (the tool touches the plane there): uphill on the right. Along it the
 * rows go up the fall (the tool meets the slope with its flank, not its tip) and step from left to
 * right: what is not cut yet lies on the right.
 * Doc: docs/modes/sloped-floor.md#one-way-climb-df982
 */
export function rowDirection(
  up: Vec2,
  along: boolean,
): { readonly u: Vec2; readonly from: 1 | -1 } {
  return along ? { u: up, from: 1 } : { u: [-up[1], up[0]], from: -1 }
}

/** Samples of the tool's radius in the profile searches. */
const SAMPLES = 400
/** How far the passes' ends and the outermost passes stay inside the area (mm). */
const TRIM = 1e-3

/** What the slope finish computes before it cuts: shown in tests and the implementation notes. */
export interface SlopePlan {
  /** The tip's height above the plane at the tool's axis (mm, ≥ 0). */
  readonly offset: number
  /** The horizontal distance between neighbouring passes (mm). */
  readonly spacing: number
  /** The cusp it leaves, normal to the slope (mm). */
  readonly cusp: number
  /** The slope's rise per mm. */
  readonly g: number
}

/**
 * `max over 0 ≤ ρ ≤ R of (ρ g − s(ρ))`: how far above the plane under its axis a tool's tip rests
 * on a plane of slope `g` (the plane rises at most ρ g within radius ρ). Sampled finely, then the
 * best sample's neighbourhood refined; rounded up by 1e-9 so no sample error gouges.
 */
export function restOffset(p: ToolProfile, g: number): number {
  const R = p.radius
  const f = (r: number) => r * g - p.surface(r)
  let best = 0
  let at = 0
  for (let i = 0; i <= SAMPLES; i++) {
    const r = (R * i) / SAMPLES
    const v = f(r)
    if (v > best) {
      best = v
      at = r
    }
  }
  // the profile is convex in ρ, so ρ g − s(ρ) is concave: a golden search near the best sample
  let lo = Math.max(0, at - R / SAMPLES)
  let hi = Math.min(R, at + R / SAMPLES)
  for (let k = 0; k < 60; k++) {
    const a = lo + (hi - lo) * 0.382
    const b = lo + (hi - lo) * 0.618
    if (f(a) < f(b)) lo = a
    else hi = b
  }
  return Math.max(best, f((lo + hi) / 2), 0) + 1e-9
}

/** A tool this near (mm) the plane it rests on touches it. */
const TOUCH = 1e-4

/**
 * How far uphill of its axis a tool that rests on a plane of slope `g` still touches it (mm): a
 * ball at R sin θ, a cone whose flank lies on the slope over its whole radius.
 */
export function contactReach(p: ToolProfile, g: number): number {
  const rest = restOffset(p, g)
  for (let i = SAMPLES; i > 0; i--) {
    const r = (p.radius * i) / SAMPLES
    if (rest - (r * g - p.surface(r)) <= TOUCH) return r
  }
  return 0
}

/** The nearest place uphill of its axis where such a tool touches the plane (mm): a cone's, its tip. */
export function contactStart(p: ToolProfile, g: number): number {
  const rest = restOffset(p, g)
  for (let i = 0; i < SAMPLES; i++) {
    const r = (p.radius * i) / SAMPLES
    if (rest - (r * g - p.surface(r)) <= TOUCH) return r
  }
  return p.radius
}

/** The tool's lowest point above the plane at signed horizontal distance `t` uphill (across). */
function gapAcross(p: ToolProfile, g: number, off: number, t: number): number {
  const r = Math.abs(t)
  return r > p.radius ? Infinity : off + p.surface(r) - t * g
}

/** The swept tool's height above the plane at sideways distance `t` (passes along the fall). */
function gapAlong(p: ToolProfile, g: number, off: number, t: number): number {
  const r = Math.abs(t)
  if (r > p.radius) return Infinity
  const reach = Math.sqrt(Math.max(0, p.radius * p.radius - r * r))
  let best = Infinity
  for (let i = -SAMPLES; i <= SAMPLES; i++) {
    const a = (reach * i) / SAMPLES
    best = Math.min(best, p.surface(Math.hypot(r, a)) - a * g)
  }
  return off + best
}

/** The cusp (vertical) between passes `s` apart. */
function cuspOf(p: ToolProfile, g: number, off: number, s: number, along: boolean): number {
  if (along) return gapAlong(p, g, off, s / 2)
  // the material left at t is the least gap over every pass (the profile is lopsided on a
  // slope: its contact lies uphill of its axis, so passes beyond the neighbours count too)
  const K = Math.ceil(p.radius / s) + 1
  let worst = 0
  const n = 200
  for (let i = 0; i <= n; i++) {
    const t = (s * i) / n
    let least = Infinity
    for (let k = -K; k <= K; k++) least = Math.min(least, gapAcross(p, g, off, t - k * s))
    worst = Math.max(worst, least)
  }
  return worst
}

/**
 * The slope finish's numbers for `tool` on slope `g` (rise per mm): the rest offset and the
 * largest pass spacing whose cusp, normal to the slope, is within `scallop` (bisection; at least
 * 1 % of the tool's radius).
 */
export function slopePlan(
  tool: DecorInput['tool'],
  g: number,
  scallop: number,
  along: boolean,
): SlopePlan {
  const p = toolProfile(tool)
  const off = restOffset(p, g)
  const cos = 1 / Math.sqrt(1 + g * g)
  const least = 0.01 * p.radius
  const ok = (s: number) => cuspOf(p, g, off, s, along) * cos <= scallop + 1e-12
  let lo = least
  let hi = 2 * p.radius
  if (ok(hi)) lo = hi
  else
    for (let k = 0; k < 50; k++) {
      const m = (lo + hi) / 2
      if (ok(m)) lo = m
      else hi = m
    }
  return { offset: off, spacing: lo, cusp: cuspOf(p, g, off, lo, along) * cos, g }
}

/** A wall shorter than this (mm) along the rows gets no row of its own. */
const LEAST_WALL = 0.1
/** A side of the area this close (mm) to a side of the reach is that side. */
const SAME_SIDE = 5e-3

/** The straight sides of `region` along `u`: how far along its normal, from where to where. */
function sidesAlong(region: Region, u: Vec2): { s: number; t0: number; t1: number; in: 1 | -1 }[] {
  const n: Vec2 = [-u[1], u[0]]
  const dot = (p: Vec2, d: Vec2) => p[0] * d[0] + p[1] * d[1]
  return region.pieces.flatMap((p) =>
    [p.outer, ...p.holes].flatMap((loop) =>
      loop.elements.flatMap((e) => {
        if (e.kind !== 'line') return []
        const [a, b] = [dot(e.a, u), dot(e.b, u)]
        if (Math.abs(b - a) < LEAST_WALL || Math.abs(dot(e.b, n) - dot(e.a, n)) > TRIM) return []
        // outer loops run counter-clockwise, holes clockwise: the region is on the left
        const side = { s: dot(e.a, n), t0: Math.min(a, b), t1: Math.max(a, b) }
        return [{ ...side, in: b > a ? (1 as const) : (-1 as const) }]
      }),
    ),
  )
}

/**
 * DF1207: where the rows along `u` must lie for the area to be cut up to its walls wherever its
 * width changes (it reaches farther beside an earlier cut, or stops at workholding): along its
 * normal, just inside every side of `area` that is a side of `reach` (where the tool's centre may
 * go at all). A side where only the material ends needs none.
 */
function wallRows(area: Region, reach: Region, u: Vec2): number[] {
  const walls = sidesAlong(reach, u)
  return sidesAlong(area, u)
    .filter((a) =>
      walls.some(
        (w) =>
          w.in === a.in &&
          Math.abs(w.s - a.s) <= SAME_SIDE &&
          Math.min(w.t1, a.t1) - Math.max(w.t0, a.t0) >= LEAST_WALL,
      ),
    )
    .map((a) => a.s + a.in * TRIM)
}

/**
 * The rows over `loops` along direction `u`, stepping along its normal from `from` (the side the
 * first row is on: +1 or −1) at most `spacing` apart, the outermost ones `TRIM` inside the area's
 * extent: each row's base point (its line is `p + t u`). DF891: rows outside the pass margin's
 * `box` are left out. `walls`: where a row must lie besides (DF1207), the others spread between.
 */
function rowLines(
  loops: readonly Vec2[][],
  u: Vec2,
  spacing: number,
  from: 1 | -1,
  box?: Box,
  walls: readonly number[] = [],
): Vec2[] {
  const n: Vec2 = [-u[1], u[0]]
  let lo = Infinity
  let hi = -Infinity
  for (const l of loops)
    for (const q of l) {
      const s = q[0] * n[0] + q[1] * n[1]
      lo = Math.min(lo, s)
      hi = Math.max(hi, s)
    }
  if (box !== undefined) {
    const [b0, b1] = boxRange(box, n)
    lo = Math.max(lo, b0)
    hi = Math.min(hi, b1)
  }
  lo += TRIM
  hi -= TRIM
  if (!(hi >= lo)) return []
  // in cutting order: from the first side to the last, by way of the walls between them
  const [first, last] = from > 0 ? [hi, lo] : [lo, hi]
  const stops = [first]
  for (const s of [...walls].sort((a, b) => (a - b) * -from))
    if (s > lo + TRIM && s < hi - TRIM && Math.abs(s - stops.at(-1)!) > TRIM) stops.push(s)
  stops.push(last)
  const out: Vec2[] = [[n[0] * first, n[1] * first]]
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1]!, stops[i]!]
    const count = Math.max(1, Math.ceil(Math.abs(b - a) / spacing - 1e-9))
    for (let k = 1; k <= count; k++) {
      const s = a + (b - a) * (k / count)
      out.push([n[0] * s, n[1] * s])
    }
  }
  return out
}

/**
 * Per row of `lines` its spans inside `loops` (and the margin's `box`) and the row's index in
 * `lines`; empty rows left out.
 */
function rowSpans(
  loops: readonly Vec2[][],
  lines: readonly Vec2[],
  u: Vec2,
  box?: Box,
): { readonly spans: [Vec2, Vec2][]; readonly line: number }[] {
  const out: { spans: [Vec2, Vec2][]; line: number }[] = []
  for (const [line, p] of lines.entries()) {
    const spans = clipLine(loops, p, u)
      .filter(([t0, t1]) => t1 - t0 > 2 * TRIM)
      .map(([t0, t1]): [Vec2, Vec2] => [
        [p[0] + u[0] * (t0 + TRIM), p[1] + u[1] * (t0 + TRIM)],
        [p[0] + u[0] * (t1 - TRIM), p[1] + u[1] * (t1 - TRIM)],
      ])
      .flatMap(([a, c]) => {
        if (box === undefined) return [[a, c] as [Vec2, Vec2]]
        const kept = clipToBox(a, c, box)
        return kept === undefined ? [] : [kept]
      })
    if (spans.length > 0) out.push({ spans, line })
  }
  return out
}

/** DF982: one run of the slope finish: the tool centre's way over the slope, in the way it cuts. */
export interface SlopeRow {
  readonly from: Vec2
  readonly to: Vec2
  /**
   * The tip's height (mm) down to which the rapid at `from` goes, clear of the material the truth
   * before the pass holds; absent: the retract height.
   */
  readonly entry?: number
  /**
   * DF1151: the tip's height (mm) that clears, by the travel margin, what the truth holds on the
   * straight way from the start of the run before to this one's; absent: not known clear.
   */
  readonly over?: number
}

/** What `slopeRows` reads of the pass. */
export interface SlopeRowsInput {
  readonly tool: DecorInput['tool']
  readonly slope: SlopeFloor
  readonly area: DecorInput['operation']['area']
  /** DF1207: where the tool's centre may go at all, the area what of it holds material. */
  readonly reach?: Region
  readonly bounds?: Box
  readonly strategy: Pick<DecorInput['strategy'], 'angle' | 'scallop' | 'margin' | 'marginSides'>
}

/**
 * The finishing rows in cutting order and the tip's height over the plane on them: `angle` < 45
 * across the slope from the shallowest to the deepest, else along it, inside the pass margin's box
 * (DF891), each row in `rowDirection`'s way; `line` numbers the rows' lines (a line the area cuts
 * in two gives two runs).
 */
export function slopeRows(i: SlopeRowsInput): {
  readonly offset: number
  readonly rows: readonly (SlopeRow & { readonly line: number })[]
} {
  const { g, up } = slopeUphill(i.slope)
  const s = i.strategy
  const along = s.angle >= 45
  const plan = slopePlan(i.tool, g, s.scallop ?? 0.02, along)
  const loops = flattenRegion(i.area)
  const { u, from } = rowDirection(up, along)
  // DF891: a pass margin stops the rows short of the chosen sides (a side across them shortens
  // each row, one along them drops rows)
  const box = marginBox(i.bounds, s.margin, s.marginSides)
  const walls = i.reach === undefined ? [] : wallRows(i.area, i.reach, u)
  const lines = rowLines(loops, u, plan.spacing, from, box, walls)
  return {
    offset: plan.offset,
    rows: rowSpans(loops, lines, u, box).flatMap(({ spans, line }) =>
      spans.map(([a, c]) => ({ from: a, to: c, line })),
    ),
  }
}

/**
 * The slope finish's toolpath (`strategy.pattern` 'slope', the decorative machinery's input): the
 * rows (`slopeRows`, or `operation.rows`: the same with their entries), each point on the plane
 * raised by the rest offset. DF982: every row runs the same way, in climb milling
 * (`rowDirection`); between rows the tool goes by rapids, at the retract height or (DF1151, `over`)
 * low over the row just cut and across, so nothing but a row and its plunge cuts. One `finish` pass. DF904: the step layers
 * (`operation.layers`) first, highest first, their rows lifted.
 * Doc: docs/modes/sloped-floor.md#passes
 */
export function generateSlopeFinish(
  input: DecorInput,
  steps: Steps = noSteps,
): AppResult<Toolpath> {
  const issues = commonIssues(input)
  const s = input.strategy
  const op = input.operation
  const slope: SlopeFloor | undefined = op.slope
  issues.positive('strategy.scallop', s.scallop ?? 0)
  const checked = issues.result('generateSlopeFinish', input.planOperationId)
  if (checked.isErr()) return Err(checked.unwrapErr())
  if (slope === undefined) return Ok(toolpath(input, new MoveBuilder().build()))
  const step = steps.step({ done: 0, total: 1, label: 'slope' })
  if (step.isErr()) return Err(step.unwrapErr())
  const { offset, rows } = slopeRows({
    tool: input.tool,
    slope,
    area: op.area,
    ...(op.bounds === undefined ? {} : { bounds: op.bounds }),
    strategy: s,
  })
  const { feedRate, plungeRate } = input.cutting
  const { clearanceHeight, retractHeight } = input.heights
  const b = new MoveBuilder()
  b.pass('finish')
  let last: Vec3 | undefined
  // DF1151: the start of the run just cut
  let begun: Vec3 | undefined
  const { length, width, thickness } = input.stock
  const R = input.tool.diameter / 2
  const within = (p: readonly number[]) =>
    p[0]! >= R && p[1]! >= R && p[0]! <= length - R && p[1]! <= width - R
  /**
   * DF1151: the height the way to the next run stays at: back over the run just cut, then across
   * to its neighbour's start. Beside the stock only in a trusted setup (DF1157). Undefined: the
   * retract height.
   */
  const staying = (a: Vec2, over: number | undefined): number | undefined => {
    if (over === undefined || begun === undefined || last === undefined) return undefined
    if (Math.abs(begun[2] - last[2]) > 1e-6) return undefined
    if (input.trustSetup !== true && !(within(begun) && within(a))) return undefined
    const h = Math.max(last[2] + TRAVEL_MARGIN, over, OVER_BOTTOM - thickness)
    return h < retractHeight - 1e-6 ? h : undefined
  }
  const layers = op.layers ?? []
  for (const set of [...layers, { lift: 0, rows: op.rows ?? rows }]) {
    const at = (q: Vec2): Vec3 => [q[0], q[1], slopeZ(slope, q) + offset + set.lift]
    for (const { from: a, to: c, entry, over } of set.rows) {
      const low = staying(a, over)
      const top = low ?? retractHeight
      if (last === undefined) b.rapid([a[0], a[1], clearanceHeight], 'traverse')
      else {
        b.rapid([last[0], last[1], top], 'retract')
        if (low !== undefined) b.rapid([begun![0], begun![1], top], 'traverse')
        b.rapid([a[0], a[1], top], 'traverse')
      }
      const down = Math.min(entry ?? Infinity, top)
      if (last === undefined || down < top) b.rapid([a[0], a[1], down], 'approach')
      begun = at(a)
      b.line(begun, plungeRate, 'plunge')
      last = at(c)
      b.line(last, feedRate, 'cut')
    }
  }
  if (last !== undefined) b.rapid([last[0], last[1], clearanceHeight], 'retract')
  const tp = toolpath(input, b.build())
  return Ok(layers.length === 0 ? tp : { ...tp, slopeLayers: layers.length })
}

/**
 * DF904: how much one layer of the slope finish may take (mm, vertical, above the surface its
 * rows ride on): what a row meets within the material check's footprint (`FOOTPRINT_INSET` inside
 * the radius) stays under its cutting height: material a layer higher, up the slope (`R g`) or
 * left by the layer above's row end at the cone's own height there (`s(R)`), less a cell's rise
 * on the plane or the cone (the check's cells hold their highest material). 0: layers cannot help.
 * Doc: docs/modes/sloped-floor.md#taking-the-steps-df904
 */
export function layerDepth(tool: DecorInput['tool'], g: number): number {
  const p = toolProfile(tool)
  const height = cuttingHeight(tool)
  if (!Number.isFinite(height)) return 0
  const r = Math.max(0, p.radius - FOOTPRINT_INSET)
  // the check's cells hold their highest material: up to a cell's rise on the plane or the cone
  const cone = r >= STOCK_CELL ? (p.surface(r) - p.surface(r - STOCK_CELL)) / STOCK_CELL : 0
  const slack = STOCK_CELL * Math.max(g, cone)
  return Math.max(0, height - Math.max(r * g, p.surface(r)) - slack)
}
