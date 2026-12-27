/**
 * The stock model's read side (stock model SM-4) and write side (SM-5): what planners, checks, the
 * display and Run may ask of the material present at a point of the machining sequence, and what
 * the simulation steps do to it. Tri-dexel-ready: material is held as intervals along families of
 * parallel rays in the stock frame; the Z family is implemented (`z-dexel.ts`, SM-5's kernel).
 * Doc: docs/architecture/stock-model.md#the-read-interface-stockquery, #the-z-dexel-kernel-sm-5
 *
 * Pure, headless.
 */
import { faceFrame, type Direction } from '../geometry/face'
import type { Vec3 } from '../geometry/model'
import type { AppResult } from '../../shared/result'
import type { Move } from '../toolpath/model'
import type { ToolProfile } from '../toolpath/tool-profile'

/**
 * A rigid frame in the stock frame (origin at the stock box's lower-left-bottom corner, mm): `n`
 * is the tool axis (+z of the setup), `u`, `v` the setup's X and Y.
 */
export interface SetupFrame {
  readonly origin: Vec3
  readonly u: Vec3
  readonly v: Vec3
  readonly n: Vec3
}

/** The stock box (mm): the stock frame spans [0, length] × [0, width] × [0, thickness]. */
export interface StockBox {
  readonly length: number
  readonly width: number
  readonly thickness: number
  /** DF1532: the box holds a round bar along X (geometry/stock-shape.ts); absent: it is full. */
  readonly shape?: 'roundBar'
}

/** A content key of a stock snapshot (SM-5); equal keys, equal material. */
export type SnapshotKey = string & { readonly __brand: 'SnapshotKey' }

/** Brands a content key (the caller guarantees: equal keys, equal inputs). */
export const snapshotKey = (key: string): SnapshotKey => key as SnapshotKey

/** The axes ray families run along. */
export type RayAxis = 'x' | 'y' | 'z'

/**
 * A family of parallel rays along `axis` (stock frame): ray (i, j) runs through the centre
 * ((i + ½)·cell, (j + ½)·cell) of the other two axes in order (z: x then y; x: y then z; y: z
 * then x), for i < nu, j < nv.
 */
export interface RayFamily {
  readonly axis: RayAxis
  readonly cell: number
  readonly nu: number
  readonly nv: number
}

/** Material along a ray from `enter` to `exit` (stock-frame coordinate along the ray's axis). */
export type Interval = readonly [enter: number, exit: number]

/**
 * A height field along a frame's tool axis: per cell (i, j) of the frame's grid, centred at
 * `origin + ((i + ½)·cell, (j + ½)·cell)` in (u, v), row by row (`j·nu + i`), the material's top
 * as the frame sees it, in the frame (0 at its origin's level, negative into the stock).
 */
export interface HeightField {
  readonly frame: SetupFrame
  readonly cell: number
  readonly nu: number
  readonly nv: number
  /**
   * The grid's corner in (u, v) (SM-5): [0, 0] but where the frame's grid is the stock rays'
   * grid read from the other side (the `−z` face frame of a stock whose width is not a whole
   * number of cells: v = width − nv·cell, so every cell sits on a Z ray).
   */
  readonly origin: readonly [number, number]
  /** Read only. `sample`: the surface the sweeps along `n` left, also where a column is emptied. */
  readonly h: Float32Array | Float64Array
  /** Nothing was cut along this frame's axis: every height is 0. */
  readonly raw: boolean
}

/** How a height field reads the truth: `sample` at cell centres (T2); `upper` bounds it (T1, SM-6). */
export type HeightFieldMode = 'sample' | 'upper'

export interface HeightFieldOptions {
  readonly mode: HeightFieldMode
  /**
   * `upper` on a face frame: an emptied ray reads the face (T1's pinning: a piece a through cut
   * freed may lie there). False (SM-13's air-cut trimming, when no earlier cut goes through): the
   * ray reads as empty. Default true.
   */
  readonly pinEmptied?: boolean
}

/** Read side: everything planners, checks and the display may ask (proposal-stock-model.md § API). */
export interface StockQuery {
  /** The snapshot's content key (SM-5); undefined for a model not swept by a keyed simulation. */
  readonly key: SnapshotKey | undefined
  readonly stock: StockBox
  /** The ray spacing (mm). */
  readonly cell: number
  /** The ray families held (SM-5: the Z family only). */
  readonly families: readonly RayFamily[]
  /** Material along ray (i, j) of the `axis` family: disjoint, ascending; [] outside or empty. */
  intervals(axis: RayAxis, i: number, j: number): readonly Interval[]
  /**
   * Material intervals along the ray through `origin` in direction `dir`. Along an axis: the ray
   * of the family along `dir` whose cell holds `origin` (ascending along the family's axis);
   * undefined where no family runs along it. Along any other direction (the tri-dexel, SM-10a):
   * resampled through the columns of the family most aligned with `dir`, as distances along the
   * unit `dir` from `origin`; the Z-dexel alone answers only along ±z.
   */
  materialAlong(origin: Vec3, dir: Vec3): readonly Interval[] | undefined
  /**
   * The height field along `frame`'s tool axis at the model's own cell. SM-5: the ±z face frames
   * (`faceSetupFrame`) in `sample` mode; SM-6: every face; SM-10a (the tri-dexel): any rigid frame,
   * on a grid over the stock's footprint in the frame (never `raw`); undefined otherwise.
   */
  heightField(frame: SetupFrame, opts: HeightFieldOptions): HeightField | undefined
  /** The material's volume (mm³): Σ interval length × cell² over the rays. */
  volume(): number
}

/**
 * Write side (SM-5): only the simulation steps hold one. A sweep removes the material under a
 * tool's lower envelope (`toolProfile`) along feed moves; rapids only move the tool.
 */
export interface StockModel extends StockQuery {
  /**
   * Sweeps `moves` (feed moves cut, rapids only move) of a tool of `profile` from `from` (the tip;
   * undefined: from the first move's end) in `frame`, whose tool axis is +z of the moves; returns
   * the tip's end. SM-5: the ±z face frames (`faceSetupFrame`); another frame is refused
   * (`unsupportedFrame`). The tri-dexel (SM-6) takes every face frame and since SM-10a any rigid
   * frame (`frameNotRigid` otherwise), resampled (docs/architecture/stock-model.md#the-stock-truth-in-any-frame-sm-10a).
   */
  sweep(
    frame: SetupFrame,
    profile: ToolProfile,
    from: Vec3 | undefined,
    moves: readonly Move[],
  ): AppResult<Vec3 | undefined>
  /** An immutable copy of the material (its buffers transferable), under the model's key. */
  snapshot(): StockSnapshot
}

/**
 * The material at an operation boundary (SM-5): what `StockModel.snapshot` copies and a model is
 * laid again from. In memory only (never persisted: pre-alpha, no `schemaVersion`).
 */
export interface StockSnapshot {
  readonly key: SnapshotKey | undefined
  readonly stock: StockBox
  readonly cell: number
  /** Bytes held (the snapshot cache's budget counts them). */
  readonly bytes: number
}

/** The setup frame of a stock face (the face frame of `geometry/face.ts`, in the stock frame). */
export function faceSetupFrame(direction: Direction, stock: StockBox): SetupFrame {
  const f = faceFrame(direction, stock)
  // the part frame has the stock top at z = 0; the stock frame its bottom
  return {
    origin: [f.origin[0], f.origin[1], f.origin[2] + stock.thickness],
    u: f.u,
    v: f.v,
    n: f.n,
  }
}

/** The two frames are the same, number for number. */
export function sameFrame(a: SetupFrame, b: SetupFrame): boolean {
  const eq = (p: Vec3, q: Vec3) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2]
  return eq(a.origin, b.origin) && eq(a.u, b.u) && eq(a.v, b.v) && eq(a.n, b.n)
}
