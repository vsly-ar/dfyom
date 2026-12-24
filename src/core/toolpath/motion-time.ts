/**
 * Planner-based time estimate (hardening DF220 A7): GRBL's motion model, the one the virtual
 * machine runs (`run/grbl/emulator/planner.ts`, `profile.ts`), over a stream of moves without a
 * clock. Trapezoidal profiles per block at the axis-limited acceleration (`$120–$122`) and rate
 * (`$110–$112`), junction-deviation corner speeds (`$11`), arcs cut into `$12` chords as mc_arc(),
 * and the 15-block look-ahead: each block is planned with the 14 behind it and must be able to
 * stop at the end of the buffer, as when a sender keeps the planner full.
 * The serial link (DF1043, `SerialLink`): lines arrive at the baud rate through the RX buffer.
 * Doc: docs/modes/plan-v0.1.md#time-estimate, model: docs/architecture/grbl.md#motion-timing,
 * serial: docs/architecture/grbl.md#serial-throughput-df1043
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
  /**
   * DF1043: the planner blocks a block is planned with (the block count `[OPT:]` reports; GRBL
   * 1.1's 15 when absent). DF1051: the machine copy's `controllerBuild` (`machinePlanner`).
   */
  readonly blocks?: number
  /**
   * DF1051: the controller's RX buffer (bytes, `[OPT:]`, the copy's `controllerBuild`) the serial
   * wait is timed with (`serialLink`); GRBL's 128 when absent.
   */
  readonly rxBytes?: number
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
 * and `$12` default to GRBL's, as the machine record and the virtual machine take them. DF1051:
 * the planner blocks and RX size its controller's `[OPT:]` reported, when the copy carries them
 * (`Machine.controllerBuild`, from the library machine's controller snapshot).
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
    ...m.controllerBuild.mapOr<{ blocks?: number; rxBytes?: number }>({}, (b) => ({ ...b })),
  }
}

/**
 * The serial link a program is streamed over (hardening DF1043): its byte rate and the controller's
 * RX buffer, which the sender fills by character counting (`sender.ts`, DF174).
 * Model: docs/architecture/grbl.md#serial-throughput-df1043
 */
export interface SerialLink {
  /** Bytes per second the link carries: the baud rate / 10 (8N1: a start and a stop bit). */
  readonly bytesPerSecond: number
  /** `RX_BUFFER_SIZE` (bytes): what character counting may have sent ahead of the parser. */
  readonly rxBytes: number
}

/** GRBL 1.1 over USB at its default 115200 baud with the default 128-byte RX buffer. */
export const DEFAULT_SERIAL: SerialLink = { bytesPerSecond: 115_200 / 10, rxBytes: 128 }

/**
 * DF1051: the link a machine's programs stream over: 115200 baud and its controller's RX buffer
 * (`PlannerSettings.rxBytes`), else `DEFAULT_SERIAL`.
 */
export function serialLink(planner: PlannerSettings | undefined): SerialLink {
  const rx = planner?.rxBytes
  return rx === undefined ? DEFAULT_SERIAL : { ...DEFAULT_SERIAL, rxBytes: rx }
}

/** Free blocks of GRBL's planner (BLOCK_BUFFER_SIZE 16, one kept empty; the emulator's). */
export const PLANNER_BLOCKS = 15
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
 *
 * With a `serial` link (DF1043) the program also streams: `send(bytes)` starts each text line,
 * and the moves after it are its blocks. A line arrives `bytes / bytesPerSecond` after it is sent;
 * it is sent once the RX buffer has room (character counting: the lines not yet parsed hold their
 * bytes) and parsed once a planner block is free. A block cannot start before its line has
 * arrived: the machine waits, and the wait goes to `starved` (per tag, not in `seconds`). Blocks
 * keep their full-buffer profile, so a starved stretch is timed as gaps, not as GRBL's slower
 * motion with a short look-ahead: `starved` is a lower bound of the loss.
 */
export class PlannerTimer {
  /** Seconds per tag. */
  readonly seconds: number[]
  /** Seconds per tag a block waited for its line to arrive over `serial` (DF1043). */
  readonly starved: number[]
  private readonly accel: Vec3
  private readonly maxRate: Vec3
  private readonly junctionDeviation: number
  private readonly arcTolerance: number
  /** Planner blocks (`PLANNER_BLOCKS` unless `settings.blocks`). */
  private readonly blocks: number
  // the pending blocks, a ring of `blocks`: length, acceleration, nominal speed, max entry speed²,
  // reach, tag
  private readonly len: Float64Array
  private readonly acc: Float64Array
  private readonly nom: Float64Array
  private readonly maxEntrySq: Float64Array
  /** 2 · acceleration · length: the speed² a block can gain or lose. */
  private readonly reach: Float64Array
  private readonly tag: Int32Array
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
  // DF1043, with `serial` only: the clock (s) where the last executed block ended; per slot the
  // arrival of the block's line and the end of the block that held the slot before (the block
  // `blocks` earlier: its end frees the planner slot the next one is parsed into)
  private readonly serial: SerialLink | undefined
  private clock = 0
  private readonly avail: Float64Array
  private readonly endAt: Float64Array
  /** Arrival of the current line (s); the latest slot-free time its blocks needed. */
  private lineArrival = 0
  private lineSlotFree = 0
  private lineOpen = false
  /** GRBL parses lines in order: the last line's parse time (s). */
  private lastParsed = 0
  /** Where the last byte sent so far ends on the wire (s). */
  private wireFree = 0
  /** The planner emptied here (`stop`): later lines parse after it (GRBL's sync commands). */
  private parseFloor = 0
  // the lines sent and still holding RX bytes, oldest first: a ring of bytes and parse times (each
  // line holds a byte at least, so the ring never holds more lines than the buffer has bytes)
  private readonly rxBytes: Float64Array
  private readonly rxParsed: Float64Array
  private rxHead = 0
  private rxCount = 0
  private rxUsed = 0

  /** `maxRate`: `$110–$112` (mm/min); `serial`: also time the stream (DF1043, `send`). */
  constructor(maxRate: Vec3, settings: PlannerSettings, tags = 1, serial?: SerialLink) {
    this.maxRate = maxRate
    this.accel = settings.acceleration
    this.junctionDeviation = settings.junctionDeviation
    this.arcTolerance = settings.arcTolerance
    this.seconds = new Array<number>(tags).fill(0)
    this.starved = new Array<number>(tags).fill(0)
    this.serial = serial
    const ring = serial === undefined ? 1 : Math.ceil(serial.rxBytes) + 2
    this.rxBytes = new Float64Array(ring)
    this.rxParsed = new Float64Array(ring)
    const n = Math.max(2, settings.blocks ?? PLANNER_BLOCKS)
    this.blocks = n
    this.len = new Float64Array(n)
    this.acc = new Float64Array(n)
    this.nom = new Float64Array(n)
    this.maxEntrySq = new Float64Array(n)
    this.reach = new Float64Array(n)
    this.tag = new Int32Array(n)
    this.avail = new Float64Array(n)
    this.endAt = new Float64Array(n)
  }

  /**
   * DF1043: a text line of `bytes` (its line end included) is streamed; the moves added after it,
   * up to the next `send`, are its blocks. A line without moves (a comment, `G54`) only takes its
   * bytes. Nothing without `serial`.
   */
  send(bytes: number): void {
    const link = this.serial
    if (link === undefined) return
    this.closeLine()
    const n = Math.max(1, bytes)
    const ring = this.rxBytes.length
    // the RX buffer frees a line's bytes when it is parsed; wait until this one fits
    let t = this.wireFree
    while (this.rxCount > 0) {
      const h = this.rxHead
      const parsed = this.rxParsed[h]!
      if (parsed > t && this.rxUsed + n <= link.rxBytes) break
      if (parsed > t) t = parsed
      this.rxUsed -= this.rxBytes[h]!
      this.rxHead = h + 1 === ring ? 0 : h + 1
      this.rxCount--
    }
    this.wireFree = t + n / link.bytesPerSecond
    this.lineArrival = this.wireFree
    this.lineSlotFree = 0
    this.lineOpen = true
    const k = (this.rxHead + this.rxCount) % ring
    this.rxBytes[k] = n
    this.rxParsed[k] = 0
    this.rxCount++
    this.rxUsed += n
  }

  /** Total seconds blocks waited for the serial link (call `stop` first). */
  get totalStarved(): number {
    let t = 0
    for (const s of this.starved) t += s
    return t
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
    if (this.serial !== undefined) {
      this.closeLine()
      this.parseFloor = this.clock
    }
  }

  /** A dwell (`G4`): the planner empties, then `seconds` pass at rest; the stream goes on. */
  wait(seconds: number, tag = 0): void {
    this.stop()
    this.seconds[tag] = this.seconds[tag]! + seconds
    this.clock += seconds
    this.parseFloor = this.clock
  }

  /**
   * The current line is parsed when it has arrived, its last block found a free slot and the line
   * before it was parsed (and not before the last stop): its RX bytes free then.
   */
  private closeLine(): void {
    if (!this.lineOpen) return
    this.lineOpen = false
    const at = Math.max(this.lineArrival, this.lineSlotFree, this.parseFloor, this.lastParsed)
    const ring = this.rxBytes.length
    this.rxParsed[(this.rxHead + this.rxCount - 1) % ring] = at
    this.lastParsed = at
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
    const k = (this.head + this.count) % this.blocks
    this.len[k] = length
    this.acc[k] = accel
    this.nom[k] = nominal
    this.maxEntrySq[k] = maxEntrySq
    this.reach[k] = 2 * accel * length
    this.tag[k] = tag
    if (this.serial !== undefined) {
      // the slot is free once the block `blocks` before this one ended
      if (this.endAt[k]! > this.lineSlotFree) this.lineSlotFree = this.endAt[k]!
      this.avail[k] = this.lineArrival
    }
    this.count++
    // the buffer is full: the oldest block's look-ahead is complete, it runs and frees a slot
    if (this.count === this.blocks) this.execute()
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
    if (k >= this.blocks) k -= this.blocks
    while (k !== h) {
      const r = rev + this.reach[k]!
      const m = this.maxEntrySq[k]!
      rev = r < m ? r : m
      k = k === 0 ? this.blocks - 1 : k - 1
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
    if (this.serial !== undefined) {
      const start = Math.max(this.clock, this.avail[h]!)
      this.starved[this.tag[h]!]! += start - this.clock
      this.clock = start + t
      this.endAt[h] = this.clock
    }
    this.v = this.ends.exit
    this.head = h + 1 === this.blocks ? 0 : h + 1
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

/** Characters of `v` as the post writes it with `decimals` (`formatNumber`: no trailing zeros). */
export function numberChars(v: number, decimals: number): number {
  let n = Math.round(Math.abs(v) * 10 ** decimals)
  if (n === 0) return 1
  let frac = decimals
  while (frac > 0 && n % 10 === 0) {
    n /= 10
    frac--
  }
  // the digits of n, with a leading 0 when it has no more than the decimals (0.5)
  let digits = 1
  for (let m = n; m >= 10; m = Math.floor(m / 10)) digits++
  return (v < 0 ? 1 : 0) + Math.max(digits, frac + 1) + (frac > 0 ? 1 : 0)
}

/**
 * The bytes of each move's line as the GRBL post writes it in mm (DF1043; docs/architecture/grbl.md
 * § Numbers, lines and comments): the motion word when it changes, each axis whose written value
 * changes (3 decimals), `I J` on arcs, `F` when the feed changes (1 decimal), words apart by one
 * space, and the line end. An estimate for timing the serial link from moves without the text
 * (`toolpathStats`); a program's text is counted as it is.
 */
export class LineBytes {
  /** The bytes of a dwell's line (`G4 P0.3`), its line end included. */
  static dwell(seconds: number): number {
    return 4 + numberChars(seconds, 3) + 1
  }

  private motion = -1
  private feed = Number.NaN
  private readonly at = [Number.NaN, Number.NaN, Number.NaN]

  /** The bytes of a move to `to` (`G0` without `feed`, `G2/G3` with `arc`), its line end included. */
  move(
    to: Vec3,
    feed: number | undefined,
    arc?: { readonly from: Vec3; readonly center: readonly number[]; readonly cw: boolean },
  ): number {
    const motion = feed === undefined ? 0 : arc === undefined ? 1 : arc.cw ? 2 : 3
    let chars = 0
    let words = 0
    if (motion !== this.motion) {
      chars += 2
      words++
      this.motion = motion
    }
    for (let k = 0; k < 3; k++) {
      const w = Math.round(to[k]! * 1000)
      if (w !== this.at[k]) {
        chars += 1 + numberChars(to[k]!, 3)
        words++
        this.at[k] = w
      }
    }
    if (arc !== undefined) {
      chars += 2 + numberChars(arc.center[0]! - arc.from[0], 3)
      chars += numberChars(arc.center[1]! - arc.from[1], 3)
      words += 2
    }
    if (feed !== undefined && Math.round(feed * 10) !== Math.round(this.feed * 10)) {
      chars += 1 + numberChars(feed, 1)
      words++
      this.feed = feed
    }
    return chars + Math.max(0, words - 1) + 1
  }
}
