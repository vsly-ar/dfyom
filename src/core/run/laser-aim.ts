/**
 * Which head stands over the point the operator aims at (DF1230 LS2): the beam's place, the moves of
 * **Over the point: Spindle | Beam**, the side afterwards, and the values of **Zero at beam**. All
 * from `beam = spindle axis + offset` (machine X/Y, mm; docs/modes/run-laser-calibration.md#the-reference).
 * Headless; the window plans with it, the machine host moves.
 * Doc: docs/modes/run-laser.md#over-the-point
 */
import { Ok, type AppResult } from '../../shared/result'
import {
  goToMoves,
  goToSafeZ,
  machineTopZ,
  type GoToStep,
  type MoveLimits,
  type Vec3,
} from './goto'
import { holdsTool, type ToolInSpindle } from './spindle-tool'

export type XY = readonly [number, number]

/** LS3: a setup's laser part as `run.job.check` answers it (`LaserPartSchema`; work mm). */
export interface LaserPart {
  readonly rect?: [number, number][] | undefined
  readonly first?: [number, number] | undefined
  readonly travelZ: number
  readonly focusZ: number
  /** The work Z level of the zero its heights count from (`RunStatus.zeroLevel`). */
  readonly zeroLevel: number
  /** The last tool before it; none: the laser's leg takes Z0. */
  readonly tool?: { name: string; key?: string | undefined } | undefined
  /** How many tools the program names up to it. */
  readonly tools: number
  /** The way checks counted on an empty spindle. */
  readonly out: boolean
  /** The stops asked for before it was read (`MachineService.stopsAsked`). */
  readonly stops: number
}

/**
 * Whether Frame and Focus check may go with what is in the spindle: `ok`, the carried tool the way
 * checks counted on; `ask`, only with an empty spindle, which nothing records, so the operator says
 * it; `refused`, another tool, or none with a Z0 that may be another tool's.
 * Doc: docs/modes/run-laser.md#frame-and-focus-check-before-a-run
 */
export function laserToolRule(
  part: Pick<LaserPart, 'tool' | 'tools' | 'out'>,
  spindle: ToolInSpindle | undefined,
): 'ok' | 'ask' | 'refused' {
  if (part.tool === undefined) return 'ask'
  if (holdsTool(spindle, part.tool.key)) return part.out ? 'ask' : 'ok'
  return spindle?.tool === undefined && part.tools === 1 ? 'ask' : 'refused'
}
export type LaserSide = 'spindle' | 'beam'

/** Closer than this (mm, X/Y) is the same place: a test fire was made here, a move has arrived. */
export const SAME_PLACE_MM = 0.05

/**
 * What stands over the point. `beam` keeps the offset it moved by, so the way back is the same
 * distance even when the stored one is edited meanwhile. `between`: a move that did not end (or
 * whose end is not known); the point it was for.
 */
export type LaserAim =
  | { readonly at: 'spindle' }
  | { readonly at: 'beam'; readonly offset: XY }
  | { readonly at: 'between'; readonly point: XY }

export const SPINDLE_AIM: LaserAim = { at: 'spindle' }

const samePlace = (a: readonly number[], b: readonly number[]): boolean =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!) <= SAME_PLACE_MM

/** A test fire was made where the machine stands (`firedAt`, `at`: spindle axis, MPos). */
export const firedHere = (firedAt: readonly number[] | undefined, at: readonly number[]): boolean =>
  firedAt !== undefined && samePlace(firedAt, at)

/** Where the beam is, in the frame of `spindle`. */
export const beamAt = (spindle: readonly number[], offset: XY): XY => [
  spindle[0]! + offset[0],
  spindle[1]! + offset[1],
]

/** The work X/Y the current position gets when the beam's place becomes X0 Y0. */
export const beamZeroValues = (offset: XY): XY => [0 - offset[0], 0 - offset[1]]

export interface AimMove {
  readonly to: LaserSide
  /** The point (MPos) and where the spindle axis has to stand for it. */
  readonly point: XY
  readonly target: XY
  readonly offset: XY
  /** Up, then X and Y; it stays up. Empty: the machine stands there already. */
  readonly steps: readonly GoToStep[]
}

/**
 * The move that brings `to` over the point; undefined when it stands there already.
 * `Err(run.travel)` when a step would leave the travel or the work area. Homed only.
 */
export function aimMove(p: {
  readonly aim: LaserAim
  readonly to: LaserSide
  readonly offset: XY
  readonly from: Vec3
  readonly wco: Vec3
  readonly zeroLevel?: number | undefined
  /** The setup's clearance over the stock top; undefined: the default. */
  readonly clearance?: number | undefined
  /** The work Z is another tool's or setup's: up to the machine top. */
  readonly workZUnset?: boolean | undefined
  readonly envelope?: MoveLimits | undefined
}): AppResult<AimMove | undefined> {
  const { aim, to, from, wco } = p
  if (aim.at === to) return Ok(undefined)
  const point: XY =
    aim.at === 'between'
      ? aim.point
      : aim.at === 'beam'
        ? beamAt(from, aim.offset)
        : [from[0], from[1]]
  const target: XY =
    to === 'beam' ? [point[0] - p.offset[0], point[1] - p.offset[1]] : [point[0], point[1]]
  const safeZ = goToSafeZ({
    wcoZ: wco[2],
    zeroLevel: p.zeroLevel,
    clearance: p.clearance,
    envelope: p.envelope,
    workZUnset: p.workZUnset,
  })
  return goToMoves({
    from,
    wco,
    target: [target[0], target[1], Math.max(from[2], safeZ)],
    frame: 'machine',
    mode: 'absolute',
    safeZ,
    lift: 'safe',
    top: machineTopZ(p.envelope),
    envelope: p.envelope,
  }).map((steps) => ({ to, point, target, offset: p.offset, steps }))
}

/**
 * The side once the machine stands at `at` (undefined: not known). Only an arrival changes it to
 * `move.to`; a stop before X or Y moved leaves the side it had.
 */
export function aimAfter(
  before: LaserAim,
  move: AimMove,
  from: Vec3,
  at: readonly number[] | undefined,
): LaserAim {
  if (at !== undefined && samePlace(at, move.target))
    return move.to === 'beam' ? { at: 'beam', offset: move.offset } : SPINDLE_AIM
  if (at !== undefined && samePlace(at, from)) return before
  return { at: 'between', point: move.point }
}
