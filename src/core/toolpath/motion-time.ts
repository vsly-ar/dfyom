/**
 * Planner-based time estimate (hardening DF220 A7): GRBL's motion model, the one the virtual
 * machine runs (`run/grbl/emulator/planner.ts`, `profile.ts`), over a stream of moves without a
 * clock. Trapezoidal profiles per block at the axis-limited acceleration (`$120–$122`) and rate
 * (`$110–$112`), junction-deviation corner speeds (`$11`), arcs cut into `$12` chords as mc_arc(),
 * and the 15-block look-ahead: each block is planned with the 14 behind it and must be able to
 * stop at the end of the buffer, as when a sender keeps the planner full.
 * Doc: docs/modes/plan-v0.1.md#time-estimate, model: docs/architecture/grbl.md#motion-timing
 */
import type { Machine } from '../library/machine'
import type { Vec3 } from './model'

/** The machine copy's settings the planner model needs (mm/s², mm, mm). */
export interface PlannerSettings {
  /** `$120–$122`, mm/s². */
  readonly acceleration: Vec3
  /** `$11`, mm. */
  readonly junctionDeviation: number
  /** `$12`, mm. */
  readonly arcTolerance: number
}

/** GRBL's default `$11` (mm): a machine copy without one runs with it (as the virtual machine). */
export const DEFAULT_JUNCTION_DEVIATION = 0.01
/** GRBL's default `$12` (mm). */
export const DEFAULT_ARC_TOLERANCE = 0.002
/**
 * The acceleration (`$120–$122`, mm/s²) a machine copy without one is timed and simulated with
 * (UX audit 2026-12-10 3 M11): the middle of a hobby router's 100–500 mm/s² on X and Y, Z lower.
 * GRBL's own default, 10 mm/s², is a placeholder no router runs with; the virtual machine took it,
 * and ran a plan about 1.7–2 × the estimate made without acceleration. Both now take this.
 * Doc: docs/modes/plan-v0.1.md#time-estimate
 */
export const ASSUMED_ACCELERATION: Vec3 = [200, 200, 100]
/**
 * The planner settings of a machine copy: its `$120–$122`, else `ASSUMED_ACCELERATION`; `$11`
 * and `$12` default to GRBL's, as the machine record and the virtual machine take them.
 */
export function machinePlanner(m: Machine): PlannerSettings {
  const acceleration = m.acceleration.mapOr<Vec3>(ASSUMED_ACCELERATION, (a) => [
    a.x.canonical,
    a.y.canonical,
    a.z.canonical,
  ])
  return {
    acceleration,
    junctionDeviation: m.junctionDeviation.mapOr(DEFAULT_JUNCTION_DEVIATION, (q) => q.canonical),
    arcTolerance: m.arcTolerance.mapOr(DEFAULT_ARC_TOLERANCE, (q) => q.canonical),
  }
}

/** Free blocks of GRBL's planner (BLOCK_BUFFER_SIZE 16, one kept empty; the emulator's). */
const BLOCKS = 15
/** GRBL's MINIMUM_FEED_RATE, 1 mm/min, in mm/s. */
const MIN_SPEED = 1 / 60
const LARGE = 1e38
/** GRBL's ARC_ANGULAR_TRAVEL_EPSILON (rad). */
const ARC_EPS = 5e-7

/** GRBL limit_value_by_axis_maximum(): the largest value along `(x, y, z)` within every limit. */
function limitByAxes(limits: Vec3, x: number, y: number, z: number): number {
  let v = LARGE
  const ax = Math.abs(x)
  const ay = Math.abs(y)
  const az = Math.abs(z)
  if (ax > 0) v = Math.min(v, limits[0] / ax)
  if (ay > 0) v = Math.min(v, limits[1] / ay)
  if (az > 0) v = Math.min(v, limits[2] / az)
  return v
}

/**
 * Seconds of one trapezoid over `length` from `v0` towards `v1` (both ≤ `nominal` or capped by
 * it) at `accel`, and the speed it ends at; as the emulator's `trapezoid` without overrides.
 */
function trapezoidSeconds(
  length: number,
  v0: number,
  nominal: number,
  exit: number,
  accel: number,
  out: { exit: number },
): number {
  const v1 = Math.min(exit, nominal)
  const reach = v0 * v0 + 2 * accel * length
  if (v1 * v1 >= reach) {
    const end = Math.sqrt(reach)
    out.exit = end
    return (2 * length) / (v0 + end)
  }
  if (v0 * v0 >= v1 * v1 + 2 * accel * length) {
    const end = Math.sqrt(Math.max(0, v0 * v0 - 2 * accel * length))
    out.exit = end
    return (2 * length) / (v0 + end)
  }
  const peak = Math.sqrt((2 * accel * length + v0 * v0 + v1 * v1) / 2)
  const vMax = Math.min(peak, nominal)
  const dAccel = (vMax * vMax - v0 * v0) / (2 * accel)
  const dDecel = (vMax * vMax - v1 * v1) / (2 * accel)
  out.exit = v1
  return (vMax - v0) / accel + (vMax - v1) / accel + Math.max(0, length - dAccel - dDecel) / vMax
}

/**
 * Times moves with GRBL's planner. `line`/`arc` add moves in program order, each owned by a
 * `tag` (0 … tags − 1, e.g. a role class); `stop` empties the planner (the machine stops: a
 * spindle change, a dwell, a pause, the end, or a move from an unknown position). `seconds` holds
 * the time per tag of every block timed so far; call `stop` before reading it.
 */
export class PlannerTimer {
  /** Seconds per tag. */
  readonly seconds: number[]
  private readonly accel: Vec3
  private readonly maxRate: Vec3
  private readonly junctionDeviation: number
  private readonly arcTolerance: number
  // the pending blocks, a ring of BLOCKS: length, acceleration, nominal speed, max entry speed²,
  // reach, tag
  private readonly len = new Float64Array(BLOCKS)
  private readonly acc = new Float64Array(BLOCKS)
  private readonly nom = new Float64Array(BLOCKS)
  private readonly maxEntrySq = new Float64Array(BLOCKS)
  /** 2 · acceleration · length: the speed² a block can gain or lose. */
  private readonly reach = new Float64Array(BLOCKS)
  private readonly tag = new Int32Array(BLOCKS)
  private head = 0
  private count = 0
  /** Entry speed of the oldest pending block (mm/s). */
  private v = 0
  /** Unit vector and nominal speed of the last block added since the last stop. */
  private ux = 0
  private uy = 0
  private uz = 0
  private lastNominal = -1
  private readonly ends = { exit: 0 }

  /** `maxRate`: `$110–$112` (mm/min). */
  constructor(maxRate: Vec3, settings: PlannerSettings, tags = 1) {
    this.maxRate = maxRate
    this.accel = settings.acceleration
    this.junctionDeviation = settings.junctionDeviation
    this.arcTolerance = settings.arcTolerance
    this.seconds = new Array<number>(tags).fill(0)
  }

  /** A straight move; `feed` in mm/min, undefined for a rapid. */
  line(from: Vec3, to: Vec3, feed: number | undefined, tag = 0): void {
    this.block(to[0] - from[0], to[1] - from[1], to[2] - from[2], feed, tag)
  }

  /**
   * An XY arc (a helix when Z changes) around `center`, cut into chords within `$12` as GRBL's
   * mc_arc(); `to` equal to `from` in X and Y is a full circle.
   */
  arc(
    from: Vec3,
    to: Vec3,
    center: readonly [number, number] | Vec3,
    cw: boolean,
    feed: number,
    tag = 0,
  ): void {
    const r0x = from[0] - center[0]
    const r0y = from[1] - center[1]
    const rtx = to[0] - center[0]
    const rty = to[1] - center[1]
    const radius = Math.sqrt(r0x * r0x + r0y * r0y)
    let travel = Math.atan2(r0x * rty - r0y * rtx, r0x * rtx + r0y * rty)
    if (cw) {
      if (travel >= -ARC_EPS) travel -= 2 * Math.PI
    } else if (travel <= ARC_EPS) travel += 2 * Math.PI
    const tol = this.arcTolerance
    const segments =
      2 * radius > tol
        ? Math.floor(Math.abs(0.5 * travel * radius) / Math.sqrt(tol * (2 * radius - tol)))
        : 0
    if (segments <= 1) {
      this.block(to[0] - from[0], to[1] - from[1], to[2] - from[2], feed, tag)
      return
    }
    // the chords between the points at travel·k/segments, k < segments, then to `to`: each the
    // last turned by the step angle (one cos/sin per arc, the points within 1e-12 mm of exact)
    const step = travel / segments
    const c = Math.cos(step)
    const sn = Math.sin(step)
    let dx = r0x * (c - 1) - r0y * sn
    let dy = r0x * sn + r0y * (c - 1)
    const dz = (to[2] - from[2]) / segments
    for (let k = 1; k < segments; k++) {
      this.block(dx, dy, dz, feed, tag)
      const nx = dx * c - dy * sn
      dy = dx * sn + dy * c
      dx = nx
    }
    // the last chord ends exactly at `to`
    const a = step * (segments - 1)
    const px = center[0] + r0x * Math.cos(a) - r0y * Math.sin(a)
    const py = center[1] + r0x * Math.sin(a) + r0y * Math.cos(a)
    this.block(to[0] - px, to[1] - py, dz, feed, tag)
  }

  /** The planner empties: every pending block is timed, the next one starts from rest. */
  stop(): void {
    while (this.count > 0) this.execute()
    this.v = 0
    this.lastNominal = -1
  }

  /** The sum over all tags (call `stop` first). */
  get total(): number {
    let t = 0
    for (const s of this.seconds) t += s
    return t
  }

  private block(dx: number, dy: number, dz: number, feed: number | undefined, tag: number): void {
    const length = Math.sqrt(dx * dx + dy * dy + dz * dz) // not Math.hypot: 10× slower in V8
    if (length < 1e-6) return // GRBL PLAN_EMPTY_BLOCK
    const x = dx / length
    const y = dy / length
    const z = dz / length
    const accel = limitByAxes(this.accel, x, y, z)
    const rapidRate = limitByAxes(this.maxRate, x, y, z) / 60
    const nominal = Math.max(
      MIN_SPEED,
      Math.min(feed === undefined ? rapidRate : feed / 60, rapidRate),
    )
    let maxEntrySq = 0
    if (this.lastNominal >= 0) {
      const j = Math.min(nominal, this.lastNominal)
      maxEntrySq = Math.min(j * j, this.junctionSq(x, y, z))
    }
    this.ux = x
    this.uy = y
    this.uz = z
    this.lastNominal = nominal
    const k = (this.head + this.count) % BLOCKS
    this.len[k] = length
    this.acc[k] = accel
    this.nom[k] = nominal
    this.maxEntrySq[k] = maxEntrySq
    this.reach[k] = 2 * accel * length
    this.tag[k] = tag
    this.count++
    // the buffer is full: the oldest block's look-ahead is complete, it runs and frees a slot
    if (this.count === BLOCKS) this.execute()
  }

  /** Junction-deviation corner speed² from the last block's direction to `(x, y, z)` (planner.c). */
  private junctionSq(x: number, y: number, z: number): number {
    const cos = -(this.ux * x + this.uy * y + this.uz * z)
    if (cos > 0.999999) return 0
    if (cos < -0.999999) return LARGE
    const jx = x - this.ux
    const jy = y - this.uy
    const jz = z - this.uz
    const n = Math.sqrt(jx * jx + jy * jy + jz * jz)
    const a = limitByAxes(this.accel, jx / n, jy / n, jz / n)
    const sinHalf = Math.sqrt(0.5 * (1 - cos))
    return (a * this.junctionDeviation * sinHalf) / (1 - sinHalf)
  }

  /**
   * Runs the oldest pending block: the reverse pass over the buffer behind it (stopping at its
   * end) gives the next block's entry speed, capped by what the oldest can reach.
   */
  private execute(): void {
    const h = this.head
    let rev = 0
    let k = h + this.count - 1
    if (k >= BLOCKS) k -= BLOCKS
    while (k !== h) {
      const r = rev + this.reach[k]!
      const m = this.maxEntrySq[k]!
      rev = r < m ? r : m
      k = k === 0 ? BLOCKS - 1 : k - 1
    }
    const v0 = this.v
    const t = trapezoidSeconds(
      this.len[h]!,
      v0,
      this.nom[h]!,
      Math.sqrt(rev),
      this.acc[h]!,
      this.ends,
    )
    this.seconds[this.tag[h]!]! += t
    this.v = this.ends.exit
    this.head = h + 1 === BLOCKS ? 0 : h + 1
    this.count--
  }
}

/**
 * Seconds of a rapid path through `points` from rest to rest: the planner model with `planner`,
 * else each leg at the slowest axis's maximum rate (no acceleration); 0 without rates.
 */
export function rapidPathSeconds(
  points: readonly Vec3[],
  rates: Vec3 | undefined,
  planner?: PlannerSettings,
): number {
  if (rates === undefined) return 0
  if (planner !== undefined) {
    const t = new PlannerTimer(rates, planner)
    for (let i = 1; i < points.length; i++) t.line(points[i - 1]!, points[i]!, undefined)
    t.stop()
    return t.total
  }
  let s = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!
    const b = points[i]!
    s += Math.max(...[0, 1, 2].map((k) => Math.abs(b[k]! - a[k]!) / rates[k]!)) * 60
  }
  return s
}
