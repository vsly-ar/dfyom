/**
 * One resolved setup frame per setup (stock model SM-10r): from the setup's record (its face, its
 * quarter turn, its work zero, a tilted setup's plane frame and turn) one function computes the
 * frame every reader takes: the generators' WCS turn, the truth's sweep and its snapshot keys,
 * the links, the export header and Run's pose. A rotary index (later) is one more case here.
 * Doc: docs/architecture/stock-model.md#rotary-fit-4th-axis (SM-10r implemented)
 *
 * The WCS is a rigid frame plus a work zero in three coordinates of the turned frame; "Z0 on the
 * face or plane" is the default (`zero[2]` = 0), not built in. Quarter turns stay exact (`SetupWcs`).
 *
 * Pure, headless.
 */
import { faceFrame, localStock, type Direction, type StockSize } from '../geometry/face'
import type { Placement, Vec2, Vec3 } from '../geometry/model'
import { shiftTurn, type RigidTurn } from '../stock/frames'
import type { SetupFrame } from '../stock/query'
import type { SetupTilt } from './simulate'
import {
  frameWcs,
  setupWcs,
  wcsPlacement,
  zeroZ,
  type SetupWcs,
  type WcsRotation,
  type WorkZero,
} from './wcs'

/** What a setup's frame is resolved from (the record's facts, the plane's geometry). */
export interface SetupFrameInput {
  readonly direction: Direction
  readonly rotation: WcsRotation
  /** The work zero in the turned frame: X, Y (and Z, default 0: Z0 on the face or plane). */
  readonly zero?: WorkZero | undefined
  /** A tilted setup's frame and footprint (`simulateTilt`). */
  readonly tilt?: SetupTilt | undefined
}

/** A setup's frame, resolved once (see the module doc). */
export interface ResolvedSetupFrame {
  /** The base face (a tilted setup's: the face its plane turns from). */
  readonly direction: Direction
  /** `base` is not a face frame: the truth sweeps the moves in `wcs` itself (SM-10a's walk). */
  readonly tilted: boolean
  /** The frame before the quarter turn and the zero (part frame): the face's or the plane's. */
  readonly base: Placement
  /** The footprint in `base` (along u, along v). */
  readonly size: Vec2
  /** The work zero in the turned frame (X, Y, Z). */
  readonly zero: Vec3
  /** The exact turn and shift of generated toolpaths into the WCS; undefined: `base` is the WCS. */
  readonly turn: SetupWcs | undefined
  /** The WCS in the part frame (`[X, Y, Z]` → part point). */
  readonly part: Placement
  /** The WCS in the stock frame (the stock box's lower-left-bottom corner at 0). */
  readonly wcs: SetupFrame
  /** The face frame in the stock frame an axis setup's moves are swept in (`base` lifted). */
  readonly sweep: SetupFrame
  /** A tilted setup's tilt as a rigid turn of the base face (stock frame), when known. */
  readonly tiltTurn?: RigidTurn | undefined
}

/** A part-frame placement in the stock frame (the part frame has the stock top at z = 0). */
const lifted = (f: Placement, thickness: number): SetupFrame => ({
  origin: [f.origin[0], f.origin[1], f.origin[2] + thickness],
  u: f.u,
  v: f.v,
  n: f.n,
})

/** See the module doc. */
export function resolveSetupFrame(s: SetupFrameInput, stock: StockSize): ResolvedSetupFrame {
  const z = s.zero
  const zero: Vec3 = [z?.[0] ?? 0, z?.[1] ?? 0, zeroZ(z)]
  const t = s.tilt
  const base = t === undefined ? faceFrame(s.direction, stock) : t.frame
  const size: Vec2 =
    t === undefined ? ((f) => [f.length, f.width] as const)(localStock(s.direction, stock)) : t.size
  const turn =
    t === undefined ? setupWcs(s.direction, s.rotation, stock, z) : frameWcs(size, s.rotation, z)
  const part = wcsPlacement(base, turn)
  return {
    direction: s.direction,
    tilted: t !== undefined,
    base,
    size,
    zero,
    turn,
    part,
    wcs: lifted(part, stock.thickness),
    sweep: lifted(t === undefined ? base : part, stock.thickness),
    ...(t?.turn === undefined ? {} : { tiltTurn: shiftTurn(t.turn, [0, 0, stock.thickness]) }),
  }
}

/** The frame's twelve numbers (origin, u, v, n), the snapshot keys' part (SM-10r). */
export function frameNumbers(f: SetupFrame): readonly number[] {
  return [...f.origin, ...f.u, ...f.v, ...f.n]
}

/**
 * The ray families a setup needs (SM-10r, from its frame, not its `Direction`): the Z family
 * alone for a frame whose tool axis is ±z exactly, all three otherwise.
 */
export const needsSideFamilies = (f: ResolvedSetupFrame): boolean =>
  f.tilted || f.sweep.n[0] !== 0 || f.sweep.n[1] !== 0

/** Some setup needs the side families (`needsSideFamilies` of its resolved frame). */
export const sideFamilies = (setups: readonly SetupFrameInput[], stock: StockSize): boolean =>
  setups.some((s) => needsSideFamilies(resolveSetupFrame(s, stock)))
