/**
 * A facing clipped to the work area (hardening DF256): the tool centre's window per machine axis
 * in the setup frame (the usable stretch of the axis, `Machine.usableRange`, less `CLIP_MARGIN` at
 * a travel end; on a placed axis less the placement, else centred on the stock), the same window
 * in the generator's face frame, and the stock the clipped facing leaves out of reach.
 * Pure, headless. Doc: docs/modes/plan-v0.1.md#overshoot-clipped-to-the-work-area-df256
 */
import type { Vec2 } from '../geometry/model'
import type { FacingWindow } from './model'
import type { WcsRotation } from './wcs'
import { programWindow, reachableZero } from '../run/grbl/envelope'

/**
 * mm the clipped tool centre stays inside a travel end (GRBL's soft limits stop a move past it;
 * the program's coordinates are rounded): a marked work-area side carries its own margin.
 */
export const CLIP_MARGIN = 0.5

export type ClipAxes = 'x' | 'y' | 'xy'
type Axis = 'x' | 'y'
type Span = readonly [number, number]

/** What the window depends on, per machine axis (mm). */
export interface ClipMachine {
  /** `Machine.usableRange`: the usable stretch from the travel's min end. */
  readonly range: Readonly<Record<Axis, Span>>
  readonly travel: Readonly<Record<Axis, number>>
}

const EPS = 1e-9
const axesOf = (clip: ClipAxes): Axis[] => (clip === 'xy' ? ['x', 'y'] : [clip])

/** The stock's size along the setup frame's X and Y (the face turned by the rotation). */
export function setupSize(rotation: WcsRotation, faceSize: Vec2): Record<Axis, number> {
  const quarter = rotation === 90 || rotation === 270
  return quarter ? { x: faceSize[1], y: faceSize[0] } : { x: faceSize[0], y: faceSize[1] }
}

/**
 * The tool centre's window per clipped machine axis in the setup frame (the stock's front-left
 * corner, the work zero, at 0): the usable stretch less `CLIP_MARGIN` at a travel end, seen from
 * the work zero (`programWindow`). On a placed axis the zero is the placement; else the stock is
 * centred on the stretch, the zero kept where the tool reaches it (DF259: a stock longer than
 * the stretch puts its zero at the stretch's start, not past the travel's end, so the run's
 * soft-limit check passes with the zero jogged there, within `CLIP_MARGIN` either way).
 */
export function setupWindow(
  clip: ClipAxes,
  machine: ClipMachine,
  size: Readonly<Record<Axis, number>>,
  placement?: { readonly x?: number | undefined; readonly y?: number | undefined },
): Partial<Record<Axis, Span>> {
  const out: Partial<Record<Axis, Span>> = {}
  for (const a of axesOf(clip)) {
    const [lo, hi] = machine.range[a]
    const a0 = lo + (lo <= EPS ? CLIP_MARGIN : 0)
    const a1 = hi - (hi >= machine.travel[a] - EPS ? CLIP_MARGIN : 0)
    const zero = placement?.[a] ?? reachableZero([a0, a1], (a0 + a1 - size[a]) / 2)
    out[a] = programWindow([a0, a1], zero)
  }
  return out
}

/** A setup-frame window in the generator's face frame (the inverse of the setup's turn). */
export function faceWindow(
  w: Partial<Record<Axis, Span>>,
  rotation: WcsRotation,
  faceSize: Vec2,
): FacingWindow {
  const [L, W] = faceSize
  const flip = (s: Span | undefined, size: number): Span | undefined =>
    s === undefined ? undefined : [size - s[1], size - s[0]]
  const pick = (u: Span | undefined, v: Span | undefined): FacingWindow => ({
    ...(u === undefined ? {} : { u }),
    ...(v === undefined ? {} : { v }),
  })
  switch (rotation) {
    case 0:
      return pick(w.x, w.y)
    case 90:
      // setup = [W − v, u]
      return pick(w.y, flip(w.x, W))
    case 180:
      // setup = [L − u, W − v]
      return pick(flip(w.x, L), flip(w.y, W))
    case 270:
      // setup = [v, L − u]
      return pick(flip(w.y, L), w.x)
  }
}

/** The stock a clipped facing leaves out of reach on one machine axis (mm; 0 = none). */
export interface ClipShortfall {
  readonly axis: Axis
  /** At the axis's min side (left, front) and its max side (right, back). */
  readonly lo: number
  readonly hi: number
}

/**
 * The stock the clipped facing cannot reach per clipped axis: the window's ends plus the tool's
 * reach past its centre (`alongRows`: the half chord `h` of the flat between rows a `step` apart,
 * as the row ends; across: the flat radius). Axes with none are left out.
 */
export function clipShortfall(
  window: Partial<Record<Axis, Span>>,
  size: Readonly<Record<Axis, number>>,
  reach: { readonly flatRadius: number; readonly step: number },
  rowsAlong: Axis,
): ClipShortfall[] {
  const r = reach.flatRadius
  const h = Math.sqrt(Math.max(0, r * r - (Math.min(reach.step, 2 * r) / 2) ** 2))
  const out: ClipShortfall[] = []
  for (const a of ['x', 'y'] as const) {
    const w = window[a]
    if (w === undefined) continue
    const c = a === rowsAlong ? h : r
    const S = size[a]
    const lo = Math.min(S, Math.max(0, w[0] - c))
    const hi = Math.min(S, Math.max(0, S - (w[1] + c)))
    if (lo > 1e-6 || hi > 1e-6) out.push({ axis: a, lo, hi })
  }
  return out
}

/** The machine axis a facing's rows run along (`axis` is the face frame's; a quarter turn swaps). */
export function rowsAlongAxis(axis: 'x' | 'y', rotation: WcsRotation): Axis {
  const quarter = rotation === 90 || rotation === 270
  return quarter ? (axis === 'x' ? 'y' : 'x') : axis
}
