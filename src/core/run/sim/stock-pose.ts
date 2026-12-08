/**
 * The stock's pose on the virtual bed as two rigid factors (stock model SM-10d): the **lay**, how
 * the virtual operator laid the stock flat (its setup's orientation, where, a practice error), and
 * the **fixture turn**, a turn in the machine frame about a line (a tilted setup's hinge edge on
 * its sine vise, angle plate or wedge; later a rotary axis's A about its centre line). The turn
 * stays a factor of its own, so a wrong angle is that factor's angle and an indexed A axis can
 * supply it. Doc: docs/architecture/stock-model.md#run-and-the-virtual-machine-sm-10d,
 * docs/modes/run-simulation.md#frames-and-the-stocks-pose
 *
 * Pure float64 helpers, headless.
 */
import type { Vec3 } from '../../geometry/model'
import { fromFrame, stockInFrame, toFrame, type RigidTurn } from '../../stock/frames'
import type { SetupFrame, StockBox } from '../../stock/query'

/** A turn of the machine frame by `angle` (radians, right-handed about the unit `axis`) about the line through `pivot` (a `RigidTurn`, SM-10r). */
export type MachineTurn = RigidTurn

/**
 * Where the stock lies: `lay` maps the machine frame into the stock frame for the stock laid flat
 * (`fromFrame(lay, p)` is the stock point at machine point `p`); `fixture`, when present, then
 * turns the laid stock in the machine frame. Physical point of stock point s: `turn(lay⁻¹(s))`.
 */
export interface StockPose {
  readonly lay: SetupFrame
  readonly fixture?: MachineTurn | undefined
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** `p` turned by `t` (`sign` −1: the inverse turn). */
export function turnPoint(t: MachineTurn, p: Vec3, sign: 1 | -1 = 1): Vec3 {
  const k = t.axis
  const c = Math.cos(t.angle * sign)
  const s = Math.sin(t.angle * sign)
  const r: Vec3 = [p[0] - t.pivot[0], p[1] - t.pivot[1], p[2] - t.pivot[2]]
  const kr: Vec3 = [k[1] * r[2] - k[2] * r[1], k[2] * r[0] - k[0] * r[2], k[0] * r[1] - k[1] * r[0]]
  const d = dot(k, r) * (1 - c)
  return [
    t.pivot[0] + r[0] * c + kr[0] * s + k[0] * d,
    t.pivot[1] + r[1] * c + kr[1] * s + k[1] * d,
    t.pivot[2] + r[2] * c + kr[2] * s + k[2] * d,
  ]
}

/** A physical machine point in the stock frame. */
export function poseToStock(pose: StockPose, p: Vec3): Vec3 {
  const q = pose.fixture === undefined ? p : turnPoint(pose.fixture, p, -1)
  return fromFrame(pose.lay, q)
}

/** A stock-frame point in the physical machine frame (`poseToStock`'s inverse). */
export function poseFromStock(pose: StockPose, s: Vec3): Vec3 {
  const q = toFrame(pose.lay, s)
  return pose.fixture === undefined ? q : turnPoint(pose.fixture, q, 1)
}

/** The pose as a 3 × 4 matrix row by row, stock frame → machine frame (`p = R · s + t`). */
export function poseMatrix(pose: StockPose): number[] {
  const t = poseFromStock(pose, [0, 0, 0])
  const cols = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ].map((e) => {
    const p = poseFromStock(pose, e as unknown as Vec3)
    return [p[0] - t[0], p[1] - t[1], p[2] - t[2]] as const
  })
  const out: number[] = []
  for (let i = 0; i < 3; i++)
    out.push(cols[0]![i]! || 0, cols[1]![i]! || 0, cols[2]![i]! || 0, t[i]! || 0)
  return out
}

/** The posed stock box's extent in the machine frame (its eight corners), MPos. */
export function posedBox(pose: StockPose, stock: StockBox): { min: Vec3; max: Vec3 } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const x of [0, stock.length])
    for (const y of [0, stock.width])
      for (const z of [0, stock.thickness]) {
        const q = poseFromStock(pose, [x, y, z])
        for (let i = 0; i < 3; i++) {
          min[i] = Math.min(min[i]!, q[i]!)
          max[i] = Math.max(max[i]!, q[i]!)
        }
      }
  return { min, max }
}

/**
 * The machine frame moved to `ref` as a setup frame in the stock frame: its (u, v, w) are the
 * machine's X, Y, Z from `ref`, so a tool along machine Z sweeps along its `n` (the tri-dexel's
 * `sweepFrame`). With `ref` at the work zero of an exact lay it is the setup's WCS frame.
 */
export function machineFrame(pose: StockPose, ref: Vec3): SetupFrame {
  const o = poseToStock(pose, ref)
  const axis = (d: Vec3): Vec3 => {
    const p = poseToStock(pose, [ref[0] + d[0], ref[1] + d[1], ref[2] + d[2]])
    return [p[0] - o[0], p[1] - o[1], p[2] - o[2]]
  }
  return { origin: o, u: axis([1, 0, 0]), v: axis([0, 1, 0]), n: axis([0, 0, 1]) }
}

/**
 * The pose of a stock whose setup frame `wcs` (WCS → stock frame, as the plan sweeps it) has its
 * origin at the machine point `zero`, factored into a flat lay and the fixture's turn: the setup's
 * tilt `turn` (SM-10r: a rigid turn of the base face in the stock frame, the hinge edge's or later
 * a rotary index's) by its angle's size, the sense that lays the base face (`up`, its outward
 * normal in the stock frame) level. `error`: radians more tilt than planned (the turn's line
 * stays where it lies, as against the fixture's stop).
 */
export function tiltedPose(
  wcs: SetupFrame,
  zero: Vec3,
  turn: RigidTurn,
  up: Vec3,
  error = 0,
): StockPose {
  const hinge = turn
  const tilt = Math.abs(turn.angle)
  // the exact pose: machine p ↦ stock fromFrame(wcs, p − zero)
  const exact: SetupFrame = {
    origin: [
      wcs.origin[0] - zero[0] * wcs.u[0] - zero[1] * wcs.v[0] - zero[2] * wcs.n[0],
      wcs.origin[1] - zero[0] * wcs.u[1] - zero[1] * wcs.v[1] - zero[2] * wcs.n[1],
      wcs.origin[2] - zero[0] * wcs.u[2] - zero[1] * wcs.v[2] - zero[2] * wcs.n[2],
    ],
    u: wcs.u,
    v: wcs.v,
    n: wcs.n,
  }
  const pivot = toFrame(exact, hinge.pivot)
  const a = toFrame(exact, [
    hinge.pivot[0] + hinge.axis[0],
    hinge.pivot[1] + hinge.axis[1],
    hinge.pivot[2] + hinge.axis[2],
  ])
  const axis: Vec3 = [a[0] - pivot[0], a[1] - pivot[1], a[2] - pivot[2]]
  // lay = exact ∘ turn (machine → stock); pick the sense whose lay has the base face up
  const candidates = [tilt, -tilt].map((angle) => {
    const turn: MachineTurn = { axis, pivot, angle }
    const o = turnPoint(turn, [0, 0, 0])
    const dir = (d: Vec3): Vec3 => {
      const p = turnPoint(turn, d)
      return [p[0] - o[0], p[1] - o[1], p[2] - o[2]]
    }
    const lay: SetupFrame = {
      origin: fromFrame(exact, o),
      u: rotateBy(exact, dir([1, 0, 0])),
      v: rotateBy(exact, dir([0, 1, 0])),
      n: rotateBy(exact, dir([0, 0, 1])),
    }
    // the base face's normal seen in the machine frame of the flat lay
    const level = dot(up, lay.n)
    return { turn, lay, level }
  })
  const best = candidates[0]!.level >= candidates[1]!.level ? candidates[0]! : candidates[1]!
  const sense = Math.sign(best.turn.angle) || 1
  return { lay: best.lay, fixture: { ...best.turn, angle: best.turn.angle + sense * error } }
}

/** A machine direction `d` in the stock frame of `f` (its rotation only). */
function rotateBy(f: SetupFrame, d: Vec3): Vec3 {
  return [
    d[0] * f.u[0] + d[1] * f.v[0] + d[2] * f.n[0],
    d[0] * f.u[1] + d[1] * f.v[1] + d[2] * f.n[1],
    d[0] * f.u[2] + d[1] * f.v[2] + d[2] * f.n[2],
  ]
}

/** The pose's machine-frame extent of a stock box (`posedBox`) as sizes along X, Y, Z. */
export function posedSize(pose: StockPose, stock: StockBox): Vec3 {
  const b = posedBox(pose, stock)
  return [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]]
}

/** A stock box's extent in the setup frame `f` as sizes along its u, v, w (`stockInFrame`). */
export function frameSize(f: SetupFrame, stock: StockBox): Vec3 {
  const b = stockInFrame(f, stock)
  return [b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]]
}
