/**
 * Go to coordinates (hardening DF128): the steps of a move to a typed point in the work or machine
 * frame, in the safe order – Z up first when the target is higher, the chosen lift before an X/Y
 * move (none, the safe height or the machine top; DF214), X and Y together, Z down last – each step
 * an absolute machine target for one `run.machine.jog { to }`. Every step's end is checked against
 * the controller's travel and, while homed, the machine top: no lift passes it (DF214). Pure; the
 * run dialog uses it, a later agent tool could too.
 * Doc: docs/modes/run-goto.md#the-move-safe-order, #implementation-df214
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { homedInset, homesNegative, travelRange, type Envelope } from './grbl/envelope'
import { limitViolation, type Bounds } from './work-area'

/**
 * The controller's travel and, while homed with a marked work area, its inner bound (v0.5 RV7,
 * the status's `envelope`; docs/modes/run.md#work-area-rv7).
 */
export type MoveLimits = Pick<Envelope, 'travel' | 'pullOff'> &
  Partial<Pick<Envelope, 'homingMask' | 'forcedOrigin'>> & {
    readonly workArea?: Bounds | undefined
  }

export type Vec3 = readonly [number, number, number]

/** The frame the fields are typed in: work (G54, through the live work offset) or machine (G53). */
export type GoToFrame = 'work' | 'machine'
/** Absolute: the fields are the target; relative: the distance to move. */
export type GoToMode = 'absolute' | 'relative'

/** One straight jog: an absolute machine target, Z alone or X and Y together. */
export interface GoToStep {
  readonly to: Vec3
  readonly axis: 'z' | 'xy'
  /**
   * DF1479: the axes this step commands, when an axis is held: the others are left out of the jog
   * line and stay where they are (`to` has their reported position). Absent: all three.
   */
  readonly axes?: readonly ('x' | 'y' | 'z')[]
}

/** Within this (mm) the target equals the position ("Already there"), per axis. */
export const GOTO_EPS_MM = 0.001

/** A shown position typed back is rounded to the display: closer than this (mm) is the same Z. */
const TYPED_EPS_MM = 0.01

/**
 * The lift before an X/Y move (DF214): `'none'` X/Y at the higher of the current and the target Z
 * (the Go to dialog with "Lift to the top first" unticked); `'safe'` up to `safeZ` first (recovery,
 * Check alignment); `'top'` up to the machine top first. Every lift stops at `top` when known.
 */
export type GoToLift = 'none' | 'safe' | 'top'

/** GRBL's default pull-off (`$27`, mm): the top's margin below the Z switch without an envelope. */
export const DEFAULT_PULL_OFF_MM = 1

/** The safe height above the stock top without a plan's setup clearance (mm). */
export const DEFAULT_GOTO_CLEARANCE_MM = 5

export interface GoToInput {
  /** The machine position (MPos), mm. */
  readonly from: Vec3
  /** The work offset of the last status report (MPos − WPos, `WCO`: G54 plus any G92), mm. */
  readonly wco: Vec3
  /** What the user typed, mm: a point in `frame` (absolute) or the distance to move (relative). */
  readonly target: Vec3
  /** DF1479: axes that stay where they are (an empty field); their `target` value is not read. */
  readonly hold?: readonly [boolean, boolean, boolean] | undefined
  readonly frame: GoToFrame
  readonly mode: GoToMode
  /**
   * DF1199: the work zero's Z belongs to another tool or setup (a tool or setup change with Z not set
   * yet): a work Z says nothing about where this tip is, so a go-to never comes down to one
   * (`run.travel`, `data.zUnset`). Machine and relative targets are as typed.
   */
  readonly workZUnset?: boolean | undefined
  /** The safe height (machine Z, mm, `goToSafeZ`): the height of the `'safe'` lift. */
  readonly safeZ: number
  /** The lift before an X/Y move (DF214). */
  readonly lift: GoToLift
  /**
   * DF214: the machine top while homed (machine Z, mm, `machineTopZ`): every lift stops there and
   * a step ending above it (higher than the start) is refused (`run.travel`, `data.top`); absent
   * = not homed, the top unknown (only the envelope's travel is checked).
   */
  readonly top?: number | undefined
  /** The controller's travel (and the work area); unknown = no check (the host's and GRBL's stay). */
  readonly envelope?: MoveLimits | undefined
}

/**
 * The highest point Z reaches without touching its switch (machine Z, mm): −pull-off, as after
 * `$H` (Z homes up), 0 on a forced-origin build (DF174), or the work area's top when lower (RV7);
 * without a known envelope GRBL's default pull-off below the switch (DF214: never MPos 0, the
 * switch itself).
 */
export function machineTopZ(envelope: MoveLimits | undefined): number {
  if (envelope === undefined) return -DEFAULT_PULL_OFF_MM
  const [bottom, ceiling] = travelRange(envelope, 2)
  const top = homesNegative(envelope.homingMask ?? 0, 2)
    ? ceiling
    : Math.max(ceiling - homedInset(envelope), bottom)
  const area = envelope.workArea?.max[2]
  return area === undefined ? top : Math.min(top, area)
}

/**
 * The safe height (machine Z, mm): the stock top of the current work zero (`zeroLevel`, < 0 when
 * Z was zeroed on a lower surface, DF69) plus the setup's clearance, else 5 mm; capped at the
 * machine top.
 */
export function goToSafeZ(p: {
  readonly wcoZ: number
  readonly zeroLevel?: number | undefined
  readonly clearance?: number | undefined
  readonly envelope?: MoveLimits | undefined
  /**
   * DF173 G3: not homed: no machine top (positions count from power-up); capped only by a given
   * envelope, GRBL's soft limit in the boot frame (`goToLimits`).
   */
  readonly unhomed?: boolean | undefined
  /** DF1199: the work Z is another tool's: its stock top is unknown, so the safe height is the top. */
  readonly workZUnset?: boolean | undefined
}): number {
  if (p.workZUnset === true && p.unhomed !== true) return machineTopZ(p.envelope)
  const z = p.wcoZ - (p.zeroLevel ?? 0) + (p.clearance ?? DEFAULT_GOTO_CLEARANCE_MM)
  if (p.unhomed === true && p.envelope === undefined) return z
  return Math.min(z, machineTopZ(p.envelope))
}

/**
 * DF173 G3: the limits a go-to is checked against: homed, the controller's envelope (travel and
 * work area); not homed, the travel only while soft limits are on (GRBL checks it in the boot
 * frame, `$20=1`), else none (docs/modes/run-goto.md#checks).
 */
export function goToLimits(s: {
  readonly homed: boolean
  readonly envelope?: (MoveLimits & { readonly softLimits?: boolean }) | undefined
}): MoveLimits | undefined {
  if (s.homed || s.envelope === undefined) return s.envelope
  if (s.envelope.softLimits !== true) return undefined
  const { workArea: _area, ...travel } = s.envelope
  return travel
}

/**
 * DF214: the room under the machine top when the safe height cannot be reached there: the top's
 * height above the stock top of the work zero (mm) and the clearance wanted; undefined when the
 * safe height fits (or the top is unknown).
 */
export function goToTopShort(p: {
  readonly wcoZ: number
  readonly zeroLevel?: number | undefined
  readonly clearance?: number | undefined
  readonly top: number | undefined
  /** DF1199: the stock top is unknown for this tool. */
  readonly workZUnset?: boolean | undefined
}): { readonly above: number; readonly clearance: number } | undefined {
  if (p.top === undefined || p.workZUnset === true) return undefined
  const stockTop = p.wcoZ - (p.zeroLevel ?? 0)
  const clearance = p.clearance ?? DEFAULT_GOTO_CLEARANCE_MM
  if (stockTop + clearance <= p.top + GOTO_EPS_MM) return undefined
  return { above: p.top - stockTop, clearance }
}

/** The target as a machine point (mm). */
export function goToTarget(
  p: Pick<GoToInput, 'from' | 'wco' | 'target' | 'hold' | 'frame' | 'mode'>,
): Vec3 {
  const at = (i: 0 | 1 | 2): number => {
    if (p.hold?.[i] === true) return p.from[i]
    if (p.mode === 'relative') return p.from[i] + p.target[i]
    return p.frame === 'work' ? p.target[i] + p.wco[i] : p.target[i]
  }
  return [at(0), at(1), at(2)]
}

/**
 * The steps of a go-to, in order; empty when the target is the position ("Already there").
 * `Err(run.travel)` when a step would end outside the travel, with the axis, the step's end and
 * the travel (`data: { axis, target, min, max, step }`, mm, machine).
 */
export function goToMoves(p: GoToInput): AppResult<GoToStep[]> {
  const [fx, fy, fz] = p.from
  const [tx, ty, tz] = goToTarget(p)
  const moves = (a: number, b: number) => Math.abs(a - b) > GOTO_EPS_MM
  const xy = moves(tx, fx) || moves(ty, fy)
  if (!xy && !moves(tz, fz)) return Ok([])

  if (
    p.workZUnset === true &&
    p.frame === 'work' &&
    p.mode === 'absolute' &&
    tz < fz - TYPED_EPS_MM
  )
    return fail('run.travel', 'Z is not set for this tool: a work Z cannot be gone down to', {
      where: 'goToMoves',
      data: { axis: 'z', target: tz, min: fz, max: fz, step: 0, zUnset: true },
    })

  // DF1479: with a held axis a step names only the axes it moves
  const held = p.hold?.some((h) => h) === true
  const zAxes = held ? { axes: ['z' as const] } : {}
  const xyAxes = held ? { axes: (['x', 'y'] as const).filter((_a, i) => p.hold?.[i] !== true) } : {}
  const steps: GoToStep[] = []
  // up first: to the target Z when higher, and before X/Y to the chosen lift, never past the top
  const wanted =
    !xy || p.lift === 'none'
      ? -Infinity
      : p.lift === 'top'
        ? (p.top ?? machineTopZ(p.envelope))
        : p.safeZ
  const lift = p.top === undefined ? wanted : Math.min(wanted, p.top)
  const up = Math.max(fz, tz, lift)
  let z = fz
  if (up > fz + GOTO_EPS_MM) {
    z = up
    steps.push({ to: [fx, fy, z], axis: 'z', ...zAxes })
  }
  if (xy) steps.push({ to: [tx, ty, z], axis: 'xy', ...xyAxes })
  if (moves(tz, z)) steps.push({ to: [tx, ty, tz], axis: 'z', ...zAxes })

  // DF214: no step rises above the machine top (a start above it may stay there, never higher)
  if (p.top !== undefined) {
    const top = p.top
    let at = fz
    for (const [i, s] of steps.entries()) {
      const end = s.to[2]
      if (end > top + GOTO_EPS_MM && end > at + GOTO_EPS_MM) {
        const min = p.envelope === undefined ? top : travelRange(p.envelope, 2)[0]
        return fail(
          'run.travel',
          `Z would rise above the machine top: the go-to would reach ${end.toFixed(3)} mm, the top is ${top.toFixed(3)} mm`,
          {
            where: 'goToMoves',
            data: { axis: 'z', target: end, min, max: top, step: i, top: true },
          },
        )
      }
      at = end
    }
  }

  const outside = stepsViolation(p.from, steps, p.envelope, 'goToMoves', 'the go-to')
  return outside === undefined ? Ok(steps) : outside
}

/**
 * `run.travel` for the first step that ends outside the travel or the work area (RV7: a step may
 * start outside the area and not go further out), with the axis, the end, the bound and the step
 * (`data: { axis, target, min, max, step, workArea? }`, mm, machine); undefined when all fit.
 */
export function stepsViolation(
  from: Vec3,
  steps: readonly { readonly to: Vec3 }[],
  limits: MoveLimits | undefined,
  where: string,
  what: string,
): AppResult<never> | undefined {
  if (limits === undefined) return undefined
  let at = from
  for (const [i, s] of steps.entries()) {
    const v = limitViolation(limits, s.to, at)
    at = s.to
    if (v === undefined) continue
    const bound = v.workArea === true ? 'work area' : 'travel'
    return fail(
      'run.travel',
      `${v.axis.toUpperCase()} would leave the ${bound}: ${what} would reach ${v.target.toFixed(3)} mm, the ${bound} is ${v.min.toFixed(3)} to ${v.max.toFixed(3)} mm`,
      { where, data: { ...v, step: i } },
    )
  }
  return undefined
}

/** Length of each step (mm). */
export function goToLengths(from: Vec3, steps: readonly GoToStep[]): number[] {
  let at = from
  return steps.map((s) => {
    const d = Math.hypot(s.to[0] - at[0], s.to[1] - at[1], s.to[2] - at[2])
    at = s.to
    return d
  })
}

/** Seconds of the steps at their feeds (mm/min), without acceleration, rounded up. */
export function goToSeconds(
  from: Vec3,
  steps: readonly GoToStep[],
  feed: { readonly xy: number; readonly z: number },
): number {
  const lengths = goToLengths(from, steps)
  const min = steps.reduce((t, s, i) => t + lengths[i]! / (s.axis === 'z' ? feed.z : feed.xy), 0)
  return Math.ceil(min * 60 - 1e-9)
}

/**
 * Hardening DF140: the work-frame target of the DRO's "→0" (go to the work zero of one axis):
 * that axis at 0, the others where they are. X or Y never lowers Z: Z goes to the higher of the
 * current Z and the safe height, so with `goToMoves` the tool rises to the safe height (when
 * below it) before X/Y and stays there, never back down beside the zero. Z moves Z alone.
 * Hardening DF167: `'xy'` goes to the work zero in X and Y together (the navigator's "Go to work
 * zero" after homing), Z as for X or Y.
 * Doc: docs/modes/run-goto.md#go-to-work-zero-per-axis-df140
 */
export function goToZeroTarget(p: {
  /** The work position (WPos), mm. */
  readonly wpos: Vec3
  /** The work offset (MPos − WPos), mm. */
  readonly wco: Vec3
  readonly axis: 'x' | 'y' | 'z' | 'xy'
  /** The safe height (machine Z, mm, `goToSafeZ`). */
  readonly safeZ: number
}): Vec3 {
  const [x, y] = p.wpos
  if (p.axis === 'z') return [x, y, 0]
  const zUp = xyMoveZ(p)
  return p.axis === 'xy' ? [0, 0, zUp] : p.axis === 'x' ? [0, y, zUp] : [x, 0, zUp]
}

/** The work Z an X/Y-only move ends at: the higher of the current Z and the safe height. */
function xyMoveZ(p: { readonly wpos: Vec3; readonly wco: Vec3; readonly safeZ: number }): number {
  return Math.max(p.wpos[2], p.safeZ - p.wco[2])
}

/**
 * Hardening DF242: the work-frame target of a quick position slot: its X and Y (machine mm), Z as
 * for the "→0" of X or Y (never lowered: the higher of the current Z and the safe height). The
 * slot's stored Z is not a target.
 * Doc: docs/modes/run-goto.md#quick-slots-df217
 */
export function goToXYTarget(p: {
  /** The work position (WPos), mm. */
  readonly wpos: Vec3
  /** The work offset (MPos − WPos), mm. */
  readonly wco: Vec3
  /** The machine X and Y to go to, mm. */
  readonly xy: readonly [number, number]
  /** The safe height (machine Z, mm, `goToSafeZ`). */
  readonly safeZ: number
}): Vec3 {
  return [p.xy[0] - p.wco[0], p.xy[1] - p.wco[1], xyMoveZ(p)]
}
