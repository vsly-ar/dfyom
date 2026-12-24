/**
 * A brush dragged over a face with the spindle off: how far its bristles bend and reach, how hard
 * they push back, and its toolpath. The bristles are longer than the gap, so the tips' programmed
 * Z lies `press` below a face that does not move.
 * Doc: docs/modes/surface-finish.md#brushed
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import type { BrushWire } from '../library/tool.dto'
import { noSteps, type Steps } from '../workers/steps'
import { commonIssues, toolpath } from './common'
import { clipLine, dir, flattenRegion, segmentInside } from './decor-geometry'
import { DECOR_LIFT, type DecorInput } from './decorative'
import type { Toolpath, Vec2 } from './model'
import { MoveBuilder } from './path'

/** The press limits against the free bristle length L (docs/modes/surface-finish.md#press). */
export const PRESS_SHARE = 0.1
export const PRESS_DEFAULT_LEAST = 1
export const PRESS_LEAST = 0.5
export const PRESS_MOST_SHARE = 0.25

const tenth = (v: number): number => Math.round(v * 10) / 10

/** The default press (mm) of bristles `length` long: a tenth of them, at least 1 mm. */
export const pressDefault = (length: number): number =>
  Math.min(Math.max(PRESS_DEFAULT_LEAST, tenth(PRESS_SHARE * length)), pressMost(length))

/** The most press (mm): beyond a quarter of the bristles thick wire stays bent. */
export const pressMost = (length: number): number => PRESS_MOST_SHARE * length

/** How far (mm) bent tips stand sideways from where they would hang: √(5/3 · press · L). */
export const bristleReach = (press: number, length: number): number =>
  Math.sqrt((5 / 3) * Math.max(0, press) * length)

/** The presses (mm) of a test strip, rising: 1 mm, the default, 1.5 × it and the most. */
export function stripPresses(length: number): number[] {
  const most = pressMost(length)
  const all = [PRESS_DEFAULT_LEAST, pressDefault(length), 1.5 * pressDefault(length), most]
  return [...new Set(all.map((p) => Math.min(p, most)))].sort((a, b) => a - b)
}

/** The share of an end brush's area its wires fill. */
const FILL = 0.3
/** Young's modulus of a wire (N/mm²). */
const MODULUS: Readonly<Record<BrushWire, number>> = {
  stainless: 190_000,
  carbonSteel: 205_000,
  brass: 105_000,
  nylon: 3_000,
}
/** A fixed foot against a free tip: a wire whose tip cannot slide pushes 8.2 × as hard. */
const HELD_TIP = 8.2
/** Assumed for a brush that names no wire. */
export const ASSUMED_WIRE = { wire: 'stainless', diameter: 0.15 } as const

/**
 * The force (N) a whole brush pushes back with, from and to: the buckling load of one wire,
 * once with a free and once with a held tip, × the wires in a brush 30 % full. It hardly depends
 * on the press: a bent wire pushes back about as hard at 1 mm as at 3 mm.
 */
export function brushForce(brush: {
  readonly diameter: number
  readonly length: number
  readonly wire?: BrushWire | undefined
  readonly wireDiameter?: number | undefined
}): { readonly from: number; readonly to: number } {
  const d = brush.wireDiameter ?? ASSUMED_WIRE.diameter
  const e = MODULUS[brush.wire ?? ASSUMED_WIRE.wire]
  const one = (Math.PI ** 2 * e * ((Math.PI * d ** 4) / 64)) / (4 * brush.length ** 2)
  const from = one * FILL * (brush.diameter / d) ** 2
  return { from, to: from * HELD_TIP }
}

/**
 * Over this upper estimate (N) a light machine or a light workholding may give way. A judgement, not
 * a measurement: a 12 mm brush of 0.1 mm wire stays under it, one of 0.15 mm wire does not.
 */
export const HIGH_FORCE = 250

/** The brush goes down this far beside the part, and past it (mm beyond radius and reach). */
export const BESIDE = 1
/** Without room beside the part: the bristles load over this much of the row (mm). */
export const BRUSH_RAMP = 10
/** The steepest a short row's ramp goes down, per mm along it. */
const RAMP_SLOPE = 0.5
/** A shorter row is left out (mm). */
const MIN_ROW = 2
/** A row at a flat angle to the edge runs out at most this × the room it needs. */
const RUN_OUT_MOST = 3
/** A test strip's rows (mm): how long, and the gap between them. */
export const STRIP_LENGTH = 50
const STRIP_GAP = 2

/** What a brush pass needs beside a decorative pass's input. */
export interface BrushWork {
  /** The stock's rectangle on the face (0, 0 to this): beside it is air. */
  readonly stock: Vec2
  /** Where the brush's centre may be, run-outs included; absent: anywhere. */
  readonly free?: DecorInput['operation']['area']
}

/** The room (mm, along the row) the brush's centre needs beside the part at the most. */
export const runOutRoom = (radius: number, reach: number): number =>
  RUN_OUT_MOST * (radius + reach + BESIDE)

interface BrushRow {
  /** The row on the face, and where the brush goes down and up (its own ends: no room beside). */
  readonly from: Vec2
  readonly to: Vec2
  readonly down?: Vec2
  readonly up?: Vec2
  readonly press: number
}

const add = (p: Vec2, u: Vec2, t: number): Vec2 => [p[0] + u[0] * t, p[1] + u[1] * t]
const span = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1])

/** How far `p` is from the stock's rectangle (0 inside). */
function beside(p: Vec2, [length, width]: Vec2): number {
  return Math.hypot(Math.max(-p[0], 0, p[0] - length), Math.max(-p[1], 0, p[1] - width))
}

/**
 * The point on the ray `p` + t·`u` that is `clear` beside the stock; undefined when the face goes
 * on past `p`, when the ray leaves the stock too flat, or when something stands there.
 */
function runOut(
  p: Vec2,
  u: Vec2,
  clear: number,
  work: BrushWork,
  free: readonly Vec2[][] | undefined,
): Vec2 | undefined {
  if (beside(add(p, u, 0.01), work.stock) <= 0) return undefined
  let hi = RUN_OUT_MOST * clear
  if (beside(add(p, u, hi), work.stock) < clear) return undefined
  let lo = 0
  for (let k = 0; k < 50; k++) {
    const mid = (lo + hi) / 2
    if (beside(add(p, u, mid), work.stock) < clear) lo = mid
    else hi = mid
  }
  const q = add(p, u, hi)
  return free === undefined || segmentInside(free, add(p, u, 0.01), q) ? q : undefined
}

/** The rows over the face: the first and the last on its edges, at most `spacing` apart. */
function rowsOf(input: DecorInput, work: BrushWork, length: number): BrushRow[] {
  const s = input.strategy
  const loops = flattenRegion(input.operation.area)
  const free = work.free === undefined ? undefined : flattenRegion(work.free)
  const radius = input.tool.diameter / 2
  const u = dir(s.angle)
  const n: Vec2 = [-u[1], u[0]]
  let lo = Infinity
  let hi = -Infinity
  for (const q of loops.flat()) {
    const v = q[0] * n[0] + q[1] * n[1]
    lo = Math.min(lo, v)
    hi = Math.max(hi, v)
  }
  if (!(hi > lo)) return []
  // just inside the edge, where a line still has an inside
  const first = lo + 1e-3
  const last = hi - 1e-3
  const at = (v: number): Vec2 => [n[0] * v, n[1] * v]
  const lay = (p: Vec2, d: Vec2, [t0, t1]: readonly [number, number], press: number): BrushRow => {
    const from = add(p, d, t0)
    const to = add(p, d, t1)
    const back: Vec2 = [-d[0], -d[1]]
    const down = runOut(from, back, radius + BESIDE, work, free)
    const up = runOut(to, d, radius + bristleReach(press, length) + BESIDE, work, free)
    return {
      from,
      to,
      press,
      ...(down === undefined ? {} : { down }),
      ...(up === undefined ? {} : { up }),
    }
  }
  const spans = (p: Vec2, d: Vec2) => clipLine(loops, p, d).filter(([a, b]) => b - a >= MIN_ROW)
  if (s.strip !== undefined) {
    const count = s.strip.length
    const step = Math.min(
      input.tool.diameter + STRIP_GAP,
      count > 1 ? (last - first) / (count - 1) : 0,
    )
    const start = (first + last) / 2 - ((count - 1) * step) / 2
    return s.strip.flatMap((press, k) => {
      const p = at(start + k * step)
      const [a] = spans(p, u)
      return a === undefined ? [] : [lay(p, u, [a[0], Math.min(a[1], a[0] + STRIP_LENGTH)], press)]
    })
  }
  const steps = Math.max(1, Math.ceil((last - first) / s.pitch - 1e-6))
  const out: BrushRow[] = []
  for (let k = 0; k <= steps; k++) {
    const p = at(first + ((last - first) * k) / steps)
    const turn = s.bothWays === true && k % 2 === 1
    const d: Vec2 = turn ? [-u[0], -u[1]] : u
    for (const r of spans(p, d)) out.push(lay(p, d, r, s.depthMax))
  }
  return out
}

/** Whether the brush may cross from `a` to `b` pressed down: beside the stock and out of all else. */
function crosses(
  a: Vec2,
  b: Vec2,
  radius: number,
  work: BrushWork,
  free: readonly Vec2[][] | undefined,
): boolean {
  for (let k = 0; k <= 20; k++)
    if (
      beside([a[0] + ((b[0] - a[0]) * k) / 20, a[1] + ((b[1] - a[1]) * k) / 20], work.stock) <
      radius
    )
      return false
  return free === undefined || segmentInside(free, a, b)
}

/**
 * The brush's toolpath: down beside the part, sideways over the face with the bristles pressed,
 * on past the edge until the trailing tips have left it, up, and back lifted. Where there is no
 * room beside the part, or the finished area ends inside the face, the press comes and goes over
 * `BRUSH_RAMP` along the row. Never straight down onto the face.
 */
export function generateBrush(input: DecorInput, steps: Steps = noSteps): AppResult<Toolpath> {
  // a speed of 0 is the spindle off (docs/modes/surface-finish.md#the-spindle-stays-off)
  const issues = commonIssues({
    ...input,
    cutting: { feedRate: input.cutting.feedRate, plungeRate: input.cutting.plungeRate },
  })
  issues.nonNegative('cutting.spindleSpeed', input.cutting.spindleSpeed)
  const s = input.strategy
  issues.positive('strategy.depthMax', s.depthMax)
  issues.positive('strategy.pitch', s.pitch)
  const checked = issues.result('generateBrush', input.planOperationId)
  if (checked.isErr()) return Err(checked.unwrapErr())
  const step = steps.step({ done: 0, total: 1, label: s.pattern })
  if (step.isErr()) return Err(step.unwrapErr())
  const work: BrushWork = input.operation.brush ?? { stock: [0, 0] }
  const free = work.free === undefined ? undefined : flattenRegion(work.free)
  const radius = input.tool.diameter / 2
  const { surface } = input.operation
  const { feedRate, plungeRate } = input.cutting
  const { clearanceHeight, retractHeight } = input.heights
  const over = input.operation.clamped === true ? clearanceHeight : retractHeight
  const lift = surface + DECOR_LIFT
  const b = new MoveBuilder()
  b.pass('finish')
  let last: { readonly at: Vec2; readonly z: number; readonly beside: boolean } | undefined
  for (const row of rowsOf(input, work, input.tool.fluteLength)) {
    const length = span(row.from, row.to)
    const ramps = (row.down === undefined ? 1 : 0) + (row.up === undefined ? 1 : 0)
    const ramp = ramps === 0 ? 0 : Math.min(BRUSH_RAMP, length / ramps)
    const press = ramps === 0 ? row.press : Math.min(row.press, ramp * RAMP_SLOPE)
    const pressed = surface - press
    const start = row.down ?? row.from
    if (
      last !== undefined &&
      last.beside &&
      row.down !== undefined &&
      Math.abs(last.z - pressed) < 1e-9 &&
      s.bothWays === true &&
      crosses(last.at, row.down, radius, work, free)
    )
      b.line([start[0], start[1], pressed], feedRate, 'approach')
    else {
      if (last !== undefined) {
        b.rapid([last.at[0], last.at[1], over], 'retract')
        b.rapid([start[0], start[1], over], 'traverse')
      } else b.rapid([start[0], start[1], clearanceHeight], 'traverse')
      b.rapid([start[0], start[1], lift], 'approach')
      b.line(
        [start[0], start[1], row.down === undefined ? surface : pressed],
        plungeRate,
        'approach',
      )
    }
    const u: Vec2 = [(row.to[0] - row.from[0]) / length, (row.to[1] - row.from[1]) / length]
    if (row.down === undefined) {
      const q = add(row.from, u, ramp)
      b.line([q[0], q[1], pressed], feedRate, 'cut')
    } else b.line([row.from[0], row.from[1], pressed], feedRate, 'leadIn')
    if (row.up === undefined) {
      const q = add(row.to, u, -ramp)
      if (length - (row.down === undefined ? ramp : 0) - ramp > 1e-6)
        b.line([q[0], q[1], pressed], feedRate, 'cut')
      b.line([row.to[0], row.to[1], surface], feedRate, 'cut')
      last = { at: row.to, z: surface, beside: false }
    } else {
      b.line([row.to[0], row.to[1], pressed], feedRate, 'cut')
      b.line([row.up[0], row.up[1], pressed], feedRate, 'leadOut')
      last = { at: row.up, z: pressed, beside: true }
    }
  }
  if (last !== undefined) b.rapid([last.at[0], last.at[1], clearanceHeight], 'retract')
  return Ok(toolpath(input, b.build()))
}
