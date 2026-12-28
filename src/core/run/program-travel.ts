/**
 * Where a program goes against the machine's travel and the marked work area at a live work zero:
 * the check before a run (`fileSoftLimits`) and, hardening DF1216, the check of the stretch after
 * a tool change at the zero the new tool was given (`zeroMisses`). Both read one survey of the
 * program. Pure and headless.
 * Docs: docs/modes/run.md#run-an-external-g-code-file-df93,
 * docs/modes/run.md#the-travel-after-a-tool-change-df1216
 */
import { fail, type AppResult } from '../../shared/result'
import type { PlanWarning } from '../plan/checks'
import { DEFAULT_ARC_TOLERANCE } from './executing'
import { normalize } from './gcode-file'
import { initialParserState, parseBlock } from './grbl/emulator/gcode'
import { travelRange, zeroFit, type TravelFrame } from './grbl/envelope'
import { markerOf } from './recovery'

type V3 = readonly [number, number, number]
const AXES = ['x', 'y', 'z'] as const
type Axis = (typeof AXES)[number]

/** Arc chords of the check (mm): the extent is within this of the arcs'. */
const CHECK_ARC_TOLERANCE = 0.01
const EPS = 1e-6

/**
 * What an axis' moves are measured from: the work zero, the machine zero (`G53`), or where the
 * machine stands as the stretch begins (relative moves before any absolute one).
 */
type Origin = 'work' | 'machine' | 'here'
interface Span {
  min: number
  max: number
}
type AxisReach = Partial<Record<Origin, Span>>

/** The moves from the start, or from a tool change that waits, up to the next one that waits. */
export interface TravelStretch {
  /** 1-based line of the tool change's marker; 0: the program's start. */
  readonly line: number
  /** How far X, Y and Z go (mm), by what they are measured from. */
  readonly reach: readonly [AxisReach, AxisReach, AxisReach]
}

/** The machine a program runs on, now (machine coordinates, mm). */
export type TravelAt = TravelFrame & {
  readonly workZero: V3
  readonly mpos: V3
  readonly workArea?: { readonly min: V3; readonly max: V3 } | undefined
}

/** Whether the tool-change marker on 0-based line `i` waits for the operator. */
const waitsAt = (lines: readonly string[], i: number): boolean =>
  markerOf(lines[i]!.trim(), lines[i + 1])?.pauses === true

/** Whether the program waits at a tool change at all. */
export const hasToolWait = (lines: readonly string[]): boolean =>
  lines.some((_, i) => waitsAt(lines, i))

const widen = (reach: AxisReach, from: Origin, v: number): void => {
  const s = (reach[from] ??= { min: v, max: v })
  s.min = Math.min(s.min, v)
  s.max = Math.max(s.max, v)
}

/** Reads the program once: its stretches, whatever the zero is when each of them runs. */
export function surveyTravel(lines: readonly string[]): TravelStretch[] {
  const arcTolerance = Math.max(CHECK_ARC_TOLERANCE, DEFAULT_ARC_TOLERANCE)
  let state = initialParserState([0, 0, 0], [0, 0, 0])
  let from: [Origin, Origin, Origin] = ['here', 'here', 'here']
  let stretch: TravelStretch = { line: 0, reach: [{}, {}, {}] }
  const out = [stretch]
  for (const [i, line] of lines.entries()) {
    if (waitsAt(lines, i)) {
      // jogged and zeroed by hand here: only the modes go on
      stretch = { line: i + 1, reach: [{}, {}, {}] }
      out.push(stretch)
      state = { ...state, position: [0, 0, 0] }
      from = ['here', 'here', 'here']
    }
    const code = normalize(line)
    if (code === '' || code.startsWith('$')) continue
    const parsed = parseBlock(code, state, { arcTolerance })
    if (parsed.isErr()) continue
    const block = parsed.unwrap()
    const moves = block.actions.filter((a) => a.kind === 'move')
    const end = moves.at(-1)
    if (end !== undefined) {
      const g53 = /G0*53(?![0-9.])/.test(code)
      for (const k of [0, 1, 2] as const) {
        const given = code.includes('XYZ'[k]!)
        if (given) from[k] = g53 ? 'machine' : block.state.absolute ? 'work' : from[k]
        // Z is linear along an arc: its end says it all
        for (const { target } of k === 2 ? [end] : moves)
          // an axis that stays where it is goes nowhere (the machine may stand outside the area)
          if (given || Math.abs(target[k] - state.position[k]) > EPS)
            widen(stretch.reach[k], from[k], target[k])
      }
    }
    state = block.state
  }
  return out
}

/**
 * The extent (machine coordinates) the stretch `index` and what follows reach along axis `k` at
 * the live zero: X and Y to the program's end, Z up to the next tool change that waits (the zero
 * is set again there); undefined when nothing moves it. `fixed`: with `G53` targets, to the end.
 */
function reachAt(
  stretches: readonly TravelStretch[],
  index: number,
  k: 0 | 1 | 2,
  at: TravelAt,
  fixed: boolean,
): readonly [number, number] | undefined {
  let lo = Infinity
  let hi = -Infinity
  const add = (s: Span | undefined, zero: number) => {
    if (s === undefined) return
    lo = Math.min(lo, s.min + zero)
    hi = Math.max(hi, s.max + zero)
  }
  for (let j = index; j < stretches.length; j++) {
    const reach = stretches[j]!.reach[k]
    if (k < 2 || j === index) add(reach.work, at.workZero[k])
    if (j === index) add(reach.here, at.mpos[k])
    if (fixed) add(reach.machine, 0)
  }
  return lo <= hi ? [lo, hi] : undefined
}

/** The longest stretch along the work Z that is longer than `room` by itself. */
function tooLong(stretches: readonly TravelStretch[], room: number): Span | undefined {
  let out: Span | undefined
  for (const { reach } of stretches) {
    const z = reach[2].work
    if (z !== undefined && z.max - z.min > (out === undefined ? room + EPS : out.max - out.min))
      out = z
  }
  return out
}

/**
 * The soft-limit check of a prepared program (docs/modes/run.md#run-an-external-g-code-file-df93)
 * at `workZero` from the machine position `mpos`; X and Y over the whole program, Z until the
 * first tool change that waits (Z zero is set again there; a later tool that needs more than the
 * whole travel fits at no zero and is refused too, DF1587), G53 targets always; each axis must stay
 * in `[−travel, 0]`. Findings in the plan's `softLimit` shape, machine coordinates (mm). With a
 * work area (v0.5 RV7, docs/modes/run.md#work-area-rv7) an axis inside the travel but outside
 * the area's bound is a `workArea` finding (`params.areaMin`, `areaMax`). Hardening DF174: the
 * travel lies where the build puts it (`homingMask`, `forcedOrigin`: envelope.ts `travelRange`).
 */
export function fileSoftLimits(lines: readonly string[], at: TravelAt): PlanWarning[] {
  const stretches = surveyTravel(lines)
  const out: PlanWarning[] = []
  for (const k of [0, 1, 2] as const) {
    const axis = AXES[k]
    const reach = reachAt(stretches, 0, k, at, true)
    if (reach === undefined) continue
    const [from, to] = reach
    const travel = at.travel[k]
    const [lowest, highest] = travelRange(at, k)
    // DF259: the run's one soft-limit rule (envelope.ts zeroFit), with the zero's move
    const fit = zeroFit([lowest, highest], 0, from, to)
    // DF1587: no zero that a later tool can be given at its change helps it
    const long = k === 2 ? tooLong(stretches, highest - lowest) : undefined
    if (fit.shift !== 0)
      out.push({
        code: 'plan.machine',
        severity: 'warning',
        field: 'machine',
        rule: 'softLimit',
        message: `the program leaves the ${axis.toUpperCase()} soft limits at this work zero`,
        params: {
          axis,
          min: from,
          max: to,
          travel,
          rangeMin: lowest,
          rangeMax: highest,
          span: fit.span,
          ...(fit.shift === undefined ? {} : { shift: fit.shift }),
        },
      })
    else if (long !== undefined)
      out.push({
        code: 'plan.machine',
        severity: 'warning',
        field: 'machine',
        rule: 'softLimit',
        message: 'a later tool needs more than the Z travel: no Z zero fits it',
        params: {
          axis,
          min: long.min + at.workZero[2],
          max: long.max + at.workZero[2],
          travel,
          rangeMin: lowest,
          rangeMax: highest,
          span: long.max - long.min,
        },
      })
    else if (at.workArea !== undefined) {
      const areaMin = at.workArea.min[k]
      const areaMax = at.workArea.max[k]
      if (from < areaMin - EPS || to > areaMax + EPS)
        out.push({
          code: 'plan.machine',
          severity: 'warning',
          field: 'machine',
          rule: 'workArea',
          message: `the program leaves the ${axis.toUpperCase()} work area at this work zero`,
          params: { axis, min: from, max: to, travel, areaMin, areaMax },
        })
    }
  }
  return out
}

/** How the program misses the travel (or the marked area) along an axis at the live zero. */
export interface ZeroMiss {
  readonly axis: Axis
  /** The end it runs past; `both`: it is longer than the room, so no zero fits. */
  readonly end: 'low' | 'high' | 'both'
  /** The farthest point there, work coordinates (mm); with `both` the lowest. */
  readonly at: number
  /** How far past the end, or how much too long (mm, > 0). */
  readonly by: number
  /** The end is the marked work area's, inside the travel's. */
  readonly workArea?: true
}

/**
 * DF1216: what the program does not reach from the tool change on 1-based line `line` at the live
 * work zero, one per axis. `G53` targets are left out: no zero moves them, and the check before the
 * run has covered them.
 */
export function zeroMisses(
  stretches: readonly TravelStretch[],
  line: number,
  at: TravelAt,
): ZeroMiss[] {
  const index = stretches.findLastIndex((s) => s.line <= line)
  if (index < 0) return []
  return ([0, 1, 2] as const).flatMap((k): ZeroMiss[] => {
    const reach = reachAt(stretches, index, k, at, false)
    if (reach === undefined) return []
    const [from, to] = reach
    const [t0, t1] = travelRange(at, k)
    const low = Math.max(t0, at.workArea?.min[k] ?? t0)
    const high = Math.min(t1, at.workArea?.max[k] ?? t1)
    const { shift, span, room } = zeroFit([low, high], 0, from, to)
    if (shift === 0) return []
    const end = shift === undefined ? 'both' : shift > 0 ? 'low' : 'high'
    const area = (end !== 'high' && low > t0 + EPS) || (end !== 'low' && high < t1 - EPS)
    return [
      {
        axis: AXES[k],
        end,
        at: tidy((end === 'high' ? to : from) - at.workZero[k]),
        by: tidy(shift === undefined ? span - room : Math.abs(shift)),
        ...(area ? { workArea: true as const } : {}),
      },
    ]
  })
}

/** Without the noise of adding and taking off the zero (1e-6 mm). */
const tidy = (v: number): number => Math.round(v * 1e6) / 1e6

const mm = (v: number): string => String(Math.round(v * 100) / 100)
/** Rounded up: moving by what is asked for is enough. */
const up = (v: number): string => String(Math.ceil(v * 100 - 1e-4) / 100)

const ENDS = { x: ['left', 'right'], y: ['front', 'back'], z: ['bottom', 'top'] } as const

/** A miss and its remedy in words (mm), for agents and the log; the window writes its own. */
export function zeroMissText(m: ZeroMiss): string {
  const A = m.axis.toUpperCase()
  const room = m.workArea === true ? `${A} work area` : `${A} travel`
  const by = up(m.by)
  if (m.end === 'both')
    return `The rest of the program is ${by} mm longer than the ${room}: no ${A} zero fits. Stop the run and change the plan.`
  const low = m.end === 'low'
  const past = `${by} mm past the ${ENDS[m.axis][low ? 0 : 1]} of the ${room}`
  if (m.axis !== 'z')
    return `The program goes to ${A} ${mm(m.at)} mm, ${past}: move the ${A} zero ${by} mm to the ${ENDS[m.axis][low ? 1 : 0]}, then continue.`
  return low
    ? `With this tool the program goes down to Z ${mm(m.at)} mm, ${past}. The tool sticks out too little: pull it out by at least ${by} mm, touch off again, then continue.`
    : `With this tool the program goes up to Z ${mm(m.at)} mm, ${past}. The tool sticks out too far: push it in by at least ${by} mm, touch off again, then continue.`
}

/** The refusal of Continue at a tool change; the run keeps waiting. */
export function refuseMisses(
  misses: readonly ZeroMiss[],
  where: string,
  data: Readonly<Record<string, unknown>>,
): AppResult<never> {
  return fail('run.softLimit', misses.map(zeroMissText).join(' '), {
    where,
    data: { ...data },
    issues: misses.map((m) => ({
      path: ['workZero', m.axis],
      rule: 'toolChangeTravel',
      message: zeroMissText(m),
      params: {
        axis: m.axis,
        end: m.end,
        at: m.at,
        by: m.by,
        ...(m.workArea === true ? { limit: 'workArea' } : {}),
      },
    })),
  })
}
