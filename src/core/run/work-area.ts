/**
 * The work area (v0.5 RV7): the reachable extents the user marked after homing, per axis and side
 * in machine coordinates, less a margin, as DFYOM's inner bound inside the controller's travel
 * (`[−$13x, 0]`, or `[0, $13x]` on an axis homing to − of a forced-origin build, DF174; which GRBL's soft limits keep as the outer bound, Q223). Go to, "→0", jogs,
 * probing and the run's soft-limit check use `limitViolation` / `limitBounds`; the marks are
 * compared with `$130–$132` (`travelSuggestions`: a `$13n=` line to copy, never written, Q219).
 * Pure. Doc: docs/modes/run.md#work-area-rv7
 */
import type { Option } from '../../shared/result'
import { DEFAULT_WORK_AREA_MARGIN, type WorkArea } from '../library/machine'
import type { Quantity } from '../quantity/quantity'
import {
  homesNegative,
  travelBox,
  travelRange,
  type Envelope,
  type TravelFrame,
} from './grbl/envelope'

type V3 = readonly [number, number, number]

export const WORK_AREA_AXES = ['x', 'y', 'z'] as const
export type WorkAreaAxis = (typeof WORK_AREA_AXES)[number]

/** One axis's marks (MPos, mm): the last safe point toward − and toward +; either may be unset. */
export interface AxisMarks {
  readonly min?: number
  readonly max?: number
}

/** The marked extents (MPos, mm); an unmarked side is bounded by the travel only. */
export type WorkAreaMarks = Partial<Record<WorkAreaAxis, AxisMarks>>

export { DEFAULT_WORK_AREA_MARGIN }

/** A box in machine coordinates (mm). */
export interface Bounds {
  readonly min: V3
  readonly max: V3
}

/** The marks and margin a connection uses (the host's `workArea` action). */
export interface WorkAreaSetting {
  readonly marks: WorkAreaMarks
  /** mm, ≥ 0. */
  readonly margin: number
}

/** True when no side is marked. */
export function marksEmpty(marks: WorkAreaMarks | undefined): boolean {
  return WORK_AREA_AXES.every((a) => marks?.[a]?.min === undefined && marks?.[a]?.max === undefined)
}

/**
 * The controller's travel as a box: `[−travel, 0]` per axis; with a forced-origin build (DF174)
 * `[0, travel]` on an axis homing to − (envelope.ts `travelRange`).
 */
export function travelBounds(travel: V3, homingMask = 0, forcedOrigin = false): Bounds {
  return travelBox({ travel, homingMask, forcedOrigin })
}

/** The side of axis `i` at its homing switch (DF171): `max` homing to +, `min` homing to −. */
export function switchSide(homingMask: number, i: number): 'min' | 'max' {
  return homesNegative(homingMask, i) ? 'min' : 'max'
}

/**
 * The inner bound: per axis the travel, each marked side moved in by the margin (a mark is the
 * last safe point, so the area minus the margin is where moves may end). Never wider than the
 * travel. A margin wider than half a marked span leaves min > max: every move on that axis is
 * outside (the Explore panel says so).
 *
 * Hardening DF171: the side at the homing switch (`switchSide`, from `$23`) is the travel's end,
 * as GRBL's soft limits have it (machine 0 on an axis homing to +, −travel on one homing to −),
 * whatever is marked there: `$H` reaches it, and the homed position and a work zero set there must
 * stay reachable whatever pull-off the firmware reports. A mark on that side is kept, unused.
 * Hardening DF174: the travel is the build's frame (`forcedOrigin`: `[0, travel]` homing to −).
 */
export function workAreaBounds(
  travel: V3,
  setting: WorkAreaSetting,
  homingMask: number,
  forcedOrigin = false,
): Bounds {
  const box = travelBounds(travel, homingMask, forcedOrigin)
  const min = [...box.min]
  const max = [...box.max]
  WORK_AREA_AXES.forEach((a, i) => {
    const m = setting.marks[a]
    const atSwitch = switchSide(homingMask, i)
    if (m?.min !== undefined && atSwitch !== 'min')
      min[i] = Math.max(min[i]!, m.min + setting.margin)
    if (m?.max !== undefined && atSwitch !== 'max')
      max[i] = Math.min(max[i]!, m.max - setting.margin)
  })
  return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] }
}

/**
 * What the run checks against: the travel (in the build's frame: `homingMask` and `forcedOrigin`
 * as the envelope has them, default `[−travel, 0]`) and, when marked and homed, the work area's
 * bound.
 */
export interface Limits extends TravelFrame {
  readonly travel: V3
  /** The inner bound (`workAreaBounds`, the margin included); absent: the travel only. */
  readonly workArea?: Bounds | undefined
}

/** The tightest box of `limits` (MPos, mm). */
export function limitBounds(limits: Limits): Bounds {
  return limits.workArea ?? travelBox(limits)
}

/** A target outside the limits: the axis, where it would end and the bound it leaves (mm). */
export interface LimitViolation {
  readonly axis: WorkAreaAxis
  /** MPos the move would end at, mm. */
  readonly target: number
  readonly min: number
  readonly max: number
  /** The work area's bound (not the controller's travel). */
  readonly workArea?: true
}

const SLACK = 1e-6

/** How far `v` lies below `min` and above `max` (0 inside). */
const excess = (v: number, min: number, max: number) =>
  [Math.max(0, min - v), Math.max(0, v - max)] as const

/**
 * The first axis of `target` outside the travel (GRBL's µm slack) or the work area. The work area
 * allows a move that starts outside it when it goes no further out on that axis, on the same side
 * (`from`): after homing the machine may sit between the travel's end and a marked side, and must be
 * able to move away from there (Z up included).
 */
export function limitViolation(
  limits: Limits,
  target: V3,
  from?: V3 | undefined,
): LimitViolation | undefined {
  for (let i = 0; i < 3; i++) {
    const v = target[i]!
    const [min, max] = travelRange(limits, i)
    if (v > max + SLACK || v < min - SLACK) return { axis: WORK_AREA_AXES[i]!, target: v, min, max }
  }
  const area = limits.workArea
  if (area === undefined) return undefined
  for (let i = 0; i < 3; i++) {
    const v = target[i]!
    const [below, above] = excess(v, area.min[i]!, area.max[i]!)
    if (below <= SLACK && above <= SLACK) continue
    // further out on the same side, or out on the other side, is refused
    if (from !== undefined) {
      const [fromBelow, fromAbove] = excess(from[i]!, area.min[i]!, area.max[i]!)
      if (below <= fromBelow + SLACK && above <= fromAbove + SLACK) continue
    }
    return {
      axis: WORK_AREA_AXES[i]!,
      target: v,
      min: area.min[i]!,
      max: area.max[i]!,
      workArea: true,
    }
  }
  return undefined
}

/** The size of the bound per axis (mm, 0 when min > max). */
export function boundsSize(b: Bounds): V3 {
  const s = (i: number) => Math.max(0, b.max[i]! - b.min[i]!)
  return [s(0), s(1), s(2)]
}

/**
 * The usable size per axis of a plan's machine copy (mm): the travel, less each marked side and
 * its margin, as Plan's fit check reads it (sizes only: where the work zero sits is unknown).
 * A mark on the homing switch's side counts for nothing (DF171).
 */
export function workAreaSize(travel: V3, setting: WorkAreaSetting, homingMask: number): V3 {
  return boundsSize(workAreaBounds(travel, setting, homingMask))
}

/** A `$13n` line to copy for one axis (Q219: the calibration never writes it; DF233 the user can). */
export interface TravelSuggestion {
  readonly axis: WorkAreaAxis
  /** `$130`, `$131`, `$132`. */
  readonly setting: string
  /** From the homing switch to the far mark (mm). */
  readonly reach: number
  /** The controller's travel on this axis (mm). */
  readonly travel: number
  /** `raise`: the machine reaches beyond the travel (soft limits off); `lower`: the area ends first. */
  readonly kind: 'raise' | 'lower'
  /** The line to paste into the user's own sender, e.g. `$130=380.000`. */
  readonly line: string
}

/** Differences under this (mm) are not worth a settings change. */
export const TRAVEL_SUGGESTION_MIN = 0.5

/**
 * Per axis with its far side marked (the side away from the homing switch: X− for a machine
 * homing to X+): the distance from the switch to that mark against `$13n`. GRBL's soft limits
 * span from the switch, so `$13n=<reach>` makes the controller stop at the mark too.
 */
export function travelSuggestions(
  envelope: Pick<Envelope, 'travel' | 'homingMask' | 'forcedOrigin'>,
  marks: WorkAreaMarks,
): TravelSuggestion[] {
  const out: TravelSuggestion[] = []
  WORK_AREA_AXES.forEach((a, i) => {
    const neg = homesNegative(envelope.homingMask, i)
    const far = neg ? marks[a]?.max : marks[a]?.min
    if (far === undefined) return
    // from the travel's end at the switch (a forced-origin build: the pulled-off point, DF174)
    const range = travelRange(envelope, i)
    const reach = Math.abs(far - (neg ? range[0] : range[1]))
    const travel = envelope.travel[i]!
    if (Math.abs(reach - travel) < TRAVEL_SUGGESTION_MIN) return
    out.push({
      axis: a,
      setting: `$13${i}`,
      reach,
      travel,
      kind: reach > travel ? 'raise' : 'lower',
      line: `$13${i}=${reach.toFixed(3)}`,
    })
  })
  return out
}

/** The marks with one side set (MPos, mm) or cleared (`undefined`). */
export function withMark(
  marks: WorkAreaMarks,
  axis: WorkAreaAxis,
  side: 'min' | 'max',
  value: number | undefined,
): WorkAreaMarks {
  const { [side]: _old, ...rest } = marks[axis] ?? {}
  const next: AxisMarks = value === undefined ? rest : { ...rest, [side]: value }
  const { [axis]: _axis, ...others } = marks
  return next.min === undefined && next.max === undefined ? others : { ...others, [axis]: next }
}

/** Why a mark may not be taken: it would leave a marked span of 0 or less. */
export function markProblem(
  marks: WorkAreaMarks,
  axis: WorkAreaAxis,
  side: 'min' | 'max',
  value: number,
): 'crossed' | undefined {
  const other = side === 'min' ? marks[axis]?.max : marks[axis]?.min
  if (other === undefined) return undefined
  return (side === 'min' ? value < other : value > other) ? undefined : 'crossed'
}

/**
 * The work area of a machine model (lengths → mm); undefined when nothing is marked. The margin
 * unset is `DEFAULT_WORK_AREA_MARGIN`.
 */
export function machineWorkArea(m: {
  readonly workArea: Option<WorkArea>
  readonly workAreaMargin: Option<Quantity>
}): WorkAreaSetting | undefined {
  if (m.workArea.isNone()) return undefined
  const area = m.workArea.unwrap()
  const marks: Record<string, AxisMarks> = {}
  for (const a of WORK_AREA_AXES) {
    const side = area[a]
    if (side === undefined) continue
    const min = side.min.isSome() ? side.min.unwrap().canonical : undefined
    const max = side.max.isSome() ? side.max.unwrap().canonical : undefined
    if (min === undefined && max === undefined) continue
    marks[a] = { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) }
  }
  if (marksEmpty(marks)) return undefined
  return { marks, margin: m.workAreaMargin.mapOr(DEFAULT_WORK_AREA_MARGIN, (q) => q.canonical) }
}

// ── Calibration by the stop switches (hardening DF221) ───────────────────────────────────────
// Doc: docs/modes/run.md#work-area-calibration-df221

/** The fast seek's feed never exceeds this (mm/min). */
export const SEEK_FAST_MAX = 1000
/** The fast seek's feed is at least this when `$25` is lower (mm/min). */
export const SEEK_FAST_MIN = 100
/**
 * DF1681: an axis goes at most this far past a far switch (mm), stopping and 100 ms of travel
 * included, wherever the switch is (docs/modes/run.md#how-far-past-a-switch-df1658).
 */
export const SEEK_PAST_MAX_MM = 3
/** The slow approach that measures (mm/min). */
export const SEEK_SLOW_FEED = 60
/** The far seek ends this far from the home touch at most: `$13n` × this + `SEEK_BOUND_EXTRA_MM`. */
export const SEEK_BOUND_FACTOR = 1.1
/** Room past the 110 % for switches just outside a short travel (mm). */
export const SEEK_BOUND_EXTRA_MM = 10
/** The home switch is looked for at most the pull-off plus this beyond the homed position (mm). */
export const SEEK_HOME_EXTRA_MM = 5
/** A slow approach runs at most the backed-off distance plus this (mm). */
export const SEEK_APPROACH_EXTRA_MM = 3
/** Two home touches further apart than this (mm) are lost steps. */
export const SEEK_LOST_STEPS_MM = 0.2
/** A fresh status report this often (ms, machine time) while a seek jog runs. */
export const SEEK_POLL_MS = 20

/** The side of axis `i` away from its homing switch (where the far switch is). */
export function farSide(homingMask: number, i: number): 'min' | 'max' {
  return switchSide(homingMask, i) === 'max' ? 'min' : 'max'
}

/** The axes to calibrate in the order the seek takes them: Z first (it then ends at its top), X, Y. */
export function seekOrder(axes: readonly WorkAreaAxis[]): WorkAreaAxis[] {
  return (['z', 'x', 'y'] as const).filter((a) => axes.includes(a))
}

/**
 * The seek's feeds on axis `i` (mm/min) from the controller's `$$`: fast = the lowest of
 * `SEEK_FAST_MAX`, half the axis's maximum rate (`$110–$112`), the homing seek feed (`$25`, at
 * least `SEEK_FAST_MIN`) and what stops within `SEEK_PAST_MAX_MM` (`seekFarLimit`); slow = `SEEK_SLOW_FEED`, never above fast.
 */
export function seekFeeds(
  settings: Readonly<Record<string, number>>,
  i: number,
): { readonly fast: number; readonly slow: number } {
  const rate = settings[`11${i}`]
  const homing = settings['25']
  let fast = Math.min(SEEK_FAST_MAX, seekFarLimit(settings, i))
  if (rate !== undefined && rate > 0) fast = Math.min(fast, rate / 2)
  if (homing !== undefined && homing > 0) fast = Math.min(fast, Math.max(homing, SEEK_FAST_MIN))
  return { fast, slow: Math.min(SEEK_SLOW_FEED, fast) }
}

/** GRBL's stock acceleration (`$120–$122`, mm/s²) when the `$$` lacks it. */
export const SEEK_DEFAULT_ACCEL = 10
/**
 * The time the seek's leash (`seekLeashMm`) leaves for the next report and jog (ms). It sets how
 * smoothly a seek runs, not how safely: a later answer makes the axis slow down, never go further.
 */
export const SEEK_LATENCY_MS = 100
/**
 * A watched jog is extended by at least this share of its leash: GRBL queues 15 moves, and an `ok`
 * waits while they are all taken (GRBL 1.1 Jogging: a jog's queue must hold the stopping distance).
 */
export const SEEK_LEASH_STEP = 0.1

/**
 * DF1658: how far (mm) past the last position reported with its switch open axis `i` is ever sent
 * at `feed` (mm/min): the distance to stop from it (v²/2a at `$120–$122`) and to travel in
 * `SEEK_LATENCY_MS`. So the axis goes no further than this past its switch, whatever becomes of
 * the reports, the jog cancel or the computer: GRBL stops at the end of what it was sent.
 * Doc: docs/modes/run.md#how-far-past-a-switch-df1658
 */
export function seekLeashMm(
  settings: Readonly<Record<string, number>>,
  i: number,
  feed: number,
): number {
  const a = settings[`12${i}`]
  const accel = a !== undefined && a > 0 ? a : SEEK_DEFAULT_ACCEL
  const v = feed / 60
  return (v * v) / (2 * accel) + (v * SEEK_LATENCY_MS) / 1000
}

/**
 * Hardening DF237 follow-up: how far (mm) the seek may back off a switch it hit on axis `i` at
 * `feed` (mm/min) before it calls the switch stuck: max(3 × pull-off, `seekLeashMm` + pull-off)
 * (at stock GRBL `$25=500`, `$120=10` the leash is 4.3 mm, more than 3 × a 1 mm pull-off).
 */
export function seekBackOffMm(
  settings: Readonly<Record<string, number>>,
  i: number,
  feed: number,
  pullOff: number,
): number {
  return Math.max(3 * pullOff, seekLeashMm(settings, i, feed) + pullOff)
}

/**
 * Hardening DF267: the seek rapids to this far short of a switch it expects (mm): at least
 * `SEEK_RAPID_MARGIN_MM`, or `SEEK_RAPID_MARGIN_SHARE` of the expected travel when that is more.
 */
export const SEEK_RAPID_MARGIN_MM = 10
export const SEEK_RAPID_MARGIN_SHARE = 0.1

/** DF267: the rapid margin of an axis with `travel` (mm) expected between its switches. */
export function seekRapidMargin(travel: number): number {
  return Math.max(SEEK_RAPID_MARGIN_MM, SEEK_RAPID_MARGIN_SHARE * travel)
}

/**
 * DF267: the travel the seek expects between the switches of axis `i` (the smaller of the
 * controller's `$13n` and the library machine's travel, so a rapid never aims further than either
 * says) and the search bound's travel (the larger, so a switch further out is still found).
 */
export function seekTravels(
  controller: number,
  library: number | undefined,
): { readonly expected: number; readonly search: number } {
  const known = library !== undefined && library > 0 ? [controller, library] : [controller]
  return { expected: Math.min(...known), search: Math.max(...known) }
}

/** The feed (mm/min) at which the leash of axis `i` (`seekLeashMm`) is `mm`. */
function feedOfLeash(settings: Readonly<Record<string, number>>, i: number, mm: number): number {
  const a = settings[`12${i}`]
  const accel = a !== undefined && a > 0 ? a : SEEK_DEFAULT_ACCEL
  const latency = SEEK_LATENCY_MS / 1000
  // v²/2a + v·latency = mm  →  v = −a·latency + √((a·latency)² + 2a·mm)
  return 60 * (-accel * latency + Math.sqrt((accel * latency) ** 2 + 2 * accel * mm))
}

/**
 * DF1681: the highest feed (mm/min) toward a far switch, whose place only the settings say: its
 * leash is `SEEK_PAST_MAX_MM` at the axis's own `$12n`. Never below `SEEK_FAST_MIN`: under
 * ≈ 0.5 mm/s² the axis goes further than that, by the leash of that feed.
 */
export const seekFarLimit = (settings: Readonly<Record<string, number>>, i: number): number =>
  Math.max(SEEK_FAST_MIN, feedOfLeash(settings, i, SEEK_PAST_MAX_MM))

/** DF1681: the feed of the first seek, out to the margin before the far switch (mm/min). */
export function seekFarFeed(settings: Readonly<Record<string, number>>, i: number): number {
  const { fast } = seekFeeds(settings, i)
  const rate = settings[`11${i}`]
  if (rate === undefined || !(rate > 0)) return fast
  return Math.max(fast, Math.min(rate, seekFarLimit(settings, i)))
}

/**
 * DF267: the rapid feed of axis `i` on its way home (mm/min), where the switch's place is
 * measured: its maximum rate (`$110–$112`), lowered so that its leash (`seekLeashMm`) is at most
 * half of `margin`; never below the fast feed; without `$11n` the fast feed (no rapid).
 */
export function seekRapidFeed(
  settings: Readonly<Record<string, number>>,
  i: number,
  margin: number,
): number {
  const { fast } = seekFeeds(settings, i)
  const rate = settings[`11${i}`]
  if (rate === undefined || !(rate > 0)) return fast
  return Math.max(fast, Math.min(rate, feedOfLeash(settings, i, margin / 2)))
}

/** One calibrated axis (MPos, mm): where the switches closed. */
export interface SeekAxisResult {
  readonly axis: WorkAreaAxis
  /** The first touch of the homing switch. */
  readonly home: number
  /** The slow touch of the far switch. */
  readonly far: number
  /** The second touch of the homing switch, after the far one; absent: not found where expected. */
  readonly homeAgain?: number | undefined
  /** |far − home|: the travel between the switches. */
  readonly travel: number
  /** homeAgain − home (mm); without a second touch, how far it was looked for. */
  readonly shift: number
  /** |shift| > `SEEK_LOST_STEPS_MM` (or no second touch): lost steps; the result is not saved. */
  readonly lostSteps: boolean
}

/** An axis's result from its touches (`homeAgain` undefined: the second touch was not found). */
export function seekAxisResult(
  axis: WorkAreaAxis,
  home: number,
  far: number,
  homeAgain: number | undefined,
  searched = 0,
): SeekAxisResult {
  const shift = homeAgain === undefined ? searched : homeAgain - home
  return {
    axis,
    home,
    far,
    ...(homeAgain === undefined ? {} : { homeAgain }),
    travel: Math.abs(far - home),
    shift,
    lostSteps: homeAgain === undefined || Math.abs(shift) > SEEK_LOST_STEPS_MM,
  }
}

/**
 * The marks a calibration suggests: each axis without lost steps gets its far side at the far
 * touch (the margin then keeps moves before the switch); the switch side and the other axes keep
 * what `current` has.
 */
export function seekMarks(
  current: WorkAreaMarks,
  results: readonly SeekAxisResult[],
  homingMask: number,
): WorkAreaMarks {
  let marks = current
  for (const r of results) {
    if (r.lostSteps) continue
    const i = WORK_AREA_AXES.indexOf(r.axis)
    marks = withMark(marks, r.axis, farSide(homingMask, i), r.far)
  }
  return marks
}

/**
 * The `$13n` lines a calibration suggests: per axis without lost steps, the distance from the
 * travel's end at the switch to the far touch less the margin (where DFYOM's moves stop) against
 * `$13n` (`travelSuggestions`: 0.5 mm or more apart).
 */
export function seekSuggestions(
  envelope: Pick<Envelope, 'travel' | 'homingMask' | 'forcedOrigin'>,
  results: readonly SeekAxisResult[],
  margin: number,
): TravelSuggestion[] {
  const marks: Record<string, AxisMarks> = {}
  for (const r of results) {
    if (r.lostSteps) continue
    const side = farSide(envelope.homingMask, WORK_AREA_AXES.indexOf(r.axis))
    marks[r.axis] = side === 'min' ? { min: r.far + margin } : { max: r.far - margin }
  }
  return travelSuggestions(envelope, marks)
}
