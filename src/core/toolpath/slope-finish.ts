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
import { slopeUphill, slopeZ, type SlopeFloor } from '../geometry/slope'
import { noSteps, type Steps } from '../workers/steps'
import { commonIssues, toolpath } from './common'
import { clipLine, flattenRegion, segmentInside } from './decor-geometry'
import type { DecorInput } from './decorative'
import type { Toolpath, Vec2, Vec3 } from './model'
import { MoveBuilder } from './path'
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

/**
 * The passes over `loops` along direction `u`, stepping along its normal from `from` (the side
 * the first pass is on: +1 or −1) at most `spacing` apart, the outermost ones `TRIM` inside the
 * area's extent; per pass its spans.
 */
function passes(
  loops: readonly Vec2[][],
  u: Vec2,
  spacing: number,
  from: 1 | -1,
  /** DF891: the pass margin's box: rows outside it dropped, the rest cut to it. */
  box?: Box,
): [Vec2, Vec2][][] {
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
  const count = Math.max(1, Math.ceil((hi - lo) / spacing - 1e-9)) + 1
  const out: [Vec2, Vec2][][] = []
  for (let k = 0; k < count; k++) {
    const f = count === 1 ? 0.5 : k / (count - 1)
    const s = from > 0 ? hi - (hi - lo) * f : lo + (hi - lo) * f
    const p: Vec2 = [n[0] * s, n[1] * s]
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
    if (spans.length > 0) out.push(spans)
  }
  return out
}

/**
 * The slope finish's toolpath (`strategy.pattern` 'slope', the decorative machinery's input):
 * `angle` < 45 passes across the slope from the shallowest to the deepest, else along it; each
 * pass's points on the plane raised by the rest offset; zigzag, a link staying down on the plane
 * where its straight line lies in the area, else up to the retract height. One `finish` pass.
 * DF891: with a pass margin, the rows stay inside its box (`marginBox`); links stay down inside it
 * too (the box is convex).
 */
export function generateSlopeFinish(
  input: DecorInput,
  steps: Steps = noSteps,
): AppResult<Toolpath> {
  const issues = commonIssues(input)
  const s = input.strategy
  const slope: SlopeFloor | undefined = input.operation.slope
  issues.positive('strategy.scallop', s.scallop ?? 0)
  const checked = issues.result('generateSlopeFinish', input.planOperationId)
  if (checked.isErr()) return Err(checked.unwrapErr())
  if (slope === undefined) return Ok(toolpath(input, new MoveBuilder().build()))
  const step = steps.step({ done: 0, total: 1, label: 'slope' })
  if (step.isErr()) return Err(step.unwrapErr())
  const { g, up } = slopeUphill(slope)
  const along = s.angle >= 45
  const plan = slopePlan(input.tool, g, s.scallop ?? 0.02, along)
  const loops = flattenRegion(input.operation.area)
  // across: passes along the hinge (⊥ up), from the uphill side; along: passes up the fall
  const u: Vec2 = along ? up : [-up[1], up[0]]
  // the normal of `u` is (−u.y, u.x): across that is −up, so the uphill side is its −1 end
  // DF891: a pass margin stops the rows short of the chosen sides (a side across them shortens
  // each row, one along them drops rows)
  const box = marginBox(input.operation.bounds, s.margin, s.marginSides)
  const rows = passes(loops, u, plan.spacing, along ? 1 : -1, box)
  const at = (q: Vec2): Vec3 => [q[0], q[1], slopeZ(slope, q) + plan.offset]
  const { feedRate, plungeRate } = input.cutting
  const { clearanceHeight, retractHeight } = input.heights
  const b = new MoveBuilder()
  b.pass('finish')
  let last: Vec3 | undefined
  rows.forEach((spans, k) => {
    const ordered = k % 2 === 0 ? spans : [...spans].reverse().map(([a, c]): [Vec2, Vec2] => [c, a])
    for (const [a, c] of ordered) {
      const first = at(a)
      if (last === undefined) {
        b.rapid([a[0], a[1], clearanceHeight], 'traverse')
        b.rapid([a[0], a[1], retractHeight], 'approach')
        b.line(first, plungeRate, 'plunge')
      } else if (segmentInside(loops, [last[0], last[1]], a)) b.line(first, feedRate, 'link')
      else {
        b.rapid([last[0], last[1], retractHeight], 'retract')
        b.rapid([a[0], a[1], retractHeight], 'traverse')
        b.line(first, plungeRate, 'plunge')
      }
      last = at(c)
      b.line(last, feedRate, 'cut')
    }
  })
  if (last !== undefined) b.rapid([last[0], last[1], clearanceHeight], 'retract')
  return Ok(toolpath(input, b.build()))
}
