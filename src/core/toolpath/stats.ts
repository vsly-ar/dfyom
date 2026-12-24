/**
 * Toolpath statistics (cut length, rapid length, estimated time, per role class) and drill-cycle
 * expansion.
 * Doc: docs/modes/plan-v0.1.md#toolpath-data-model, expansion: docs/architecture/grbl.md#input-boundary,
 * classes: docs/modes/plan-v0.1.md#time-and-length-by-class
 */
import {
  ROLE_CLASS,
  type ArcMove,
  type ClassStats,
  type DrillMove,
  type LineMove,
  type Move,
  type MoveRoleClass,
  type Pass,
  type RapidMove,
  type ToolpathStats,
  type Vec3,
} from './model'
import {
  serialLink,
  LineBytes,
  PlannerTimer,
  type PlannerSettings,
  type SerialLink,
} from './motion-time'

/** Rapid back down to this far above the last peck depth (mm; grbl.md: 0.5 mm / 0.02″). */
export const PECK_CLEARANCE = 0.5

/**
 * A drill cycle as rapid and feed moves, from `[at, retract]` back to it (grbl.md): `simple`
 * feeds to the bottom; `peck` retracts fully after each peck and rapids back to `clearance`
 * above the last depth; `chipBreak` only backs off by `back`. Peck depths count from `top`.
 * Every expanded move has the role `drill`.
 */
export function expandDrill(m: DrillMove, clearance = PECK_CLEARANCE): (RapidMove | LineMove)[] {
  const [x, y] = m.at
  const at = (z: number): Vec3 => [x, y, z]
  // the expanded moves keep the cycle's role (DF225 R1)
  const feed = (z: number): LineMove => ({ kind: 'line', to: at(z), feed: m.feed, role: 'drill' })
  const rapid = (z: number): RapidMove => ({ kind: 'rapid', to: at(z), role: 'drill' })
  const peck = m.peck ?? 0
  if (m.cycle === 'simple' || peck <= 0) return [feed(m.bottom), rapid(m.retract)]
  const out: (RapidMove | LineMove)[] = []
  const depths = peckDepths(m.top, m.bottom, peck, m.decrement, m.minPeck)
  const pecks = depths.length
  let last = m.retract
  for (let k = 1; k <= pecks; k++) {
    const depth = depths[k - 1]!
    if (k > 1) {
      if (m.cycle === 'peck') {
        out.push(rapid(m.retract))
        out.push(rapid(Math.min(m.retract, last + clearance)))
      } else out.push(rapid(Math.min(m.retract, last + (m.back ?? 0))))
    }
    out.push(feed(depth))
    last = depth
  }
  out.push(rapid(m.retract))
  return out
}

/**
 * The depths a peck cycle feeds to, from `top` down to `bottom` (its last): equal pecks of `peck`
 * (the count rounded up, the last one to the bottom), or (PW6) a schedule whose pecks shrink by
 * `decrement` from `peck` down to `minPeck` (written out, GRBL has no canned cycles).
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw6
 */
export function peckDepths(
  top: number,
  bottom: number,
  peck: number,
  decrement?: number,
  minPeck?: number,
): number[] {
  if (decrement === undefined || decrement <= 0) {
    const pecks = Math.max(1, Math.ceil((top - bottom) / peck - 1e-9))
    return Array.from({ length: pecks }, (_, i) =>
      i === pecks - 1 ? bottom : top - (i + 1) * peck,
    )
  }
  const least = Math.max(minPeck ?? peck, 1e-3)
  const out: number[] = []
  let at = top
  for (let k = 0; at > bottom + 1e-9; k++) {
    const step = Math.max(least, peck - k * decrement)
    at = at - step <= bottom + 1e-9 ? bottom : at - step
    out.push(at)
  }
  return out.length > 0 ? out : [bottom]
}

/** End point of a move. */
export function moveEnd(m: Move): Vec3 {
  return m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
}

/** Signed sweep (counter-clockwise > 0) of an arc move starting at `from`; at most π. */
export function arcSweep(from: Vec3, m: Pick<ArcMove, 'to' | 'center' | 'cw'>): number {
  const a0 = Math.atan2(from[1] - m.center[1], from[0] - m.center[0])
  const a1 = Math.atan2(m.to[1] - m.center[1], m.to[0] - m.center[0])
  let s = a1 - a0
  if (m.cw) {
    while (s >= 0) s -= 2 * Math.PI
    if (s < -2 * Math.PI) s += 2 * Math.PI
  } else {
    while (s <= 0) s += 2 * Math.PI
    if (s > 2 * Math.PI) s -= 2 * Math.PI
  }
  // a zero-length arc wraps to a full turn above; moves never contain one
  return s
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])

/** Length of a line or arc (helix) move from `from`. */
export function feedLength(from: Vec3, m: LineMove | Extract<Move, { kind: 'arc' }>): number {
  if (m.kind === 'line') return dist(from, m.to)
  const r = Math.hypot(from[0] - m.center[0], from[1] - m.center[1])
  return Math.hypot(r * Math.abs(arcSweep(from, m)), m.to[2] - from[2])
}

/** No length and no time in any class (DF225 U2). */
export const NO_CLASS_STATS: ClassStats = {
  cutting: { length: 0, seconds: 0 },
  entry: { length: 0, seconds: 0 },
  nonCutting: { length: 0, seconds: 0 },
}

/** `a + b` per class. */
export function addClassStats(a: ClassStats, b: ClassStats): ClassStats {
  const add = (k: MoveRoleClass) => ({
    length: a[k].length + b[k].length,
    seconds: a[k].seconds + b[k].seconds,
  })
  return { cutting: add('cutting'), entry: add('entry'), nonCutting: add('nonCutting') }
}

/**
 * The estimate without acceleration (s): a fed move at its feed, a rapid at the slowest axis's
 * maximum rate (untimed without rates). Used when the machine copy has no acceleration; with it
 * `PlannerTimer` (DF220 A7) times the moves (plan-v0.1.md#time-estimate).
 */
function moveSeconds(from: Vec3, m: RapidMove | LineMove | ArcMove, maxFeedRate?: Vec3): number {
  if (m.kind !== 'rapid') return (feedLength(from, m) / m.feed) * 60
  if (maxFeedRate === undefined) return 0
  return Math.max(...[0, 1, 2].map((i) => Math.abs(m.to[i]! - from[i]!) / maxFeedRate[i]!)) * 60
}

/** The classes in `PlannerTimer` tag order. */
const CLASSES: readonly MoveRoleClass[] = ['cutting', 'entry', 'nonCutting']

/**
 * Stats over all passes, in total and per role class (DF225 U2: an expanded drill cycle's
 * rapids are `drill`, so cutting). The position before the first move is unknown, so the first
 * move (the horizontal rapid at clearance height) is not counted. Time
 * (plan-v0.1.md#time-estimate): with `maxFeedRate` and `planner` GRBL's planner model from rest
 * to rest (DF220 A7), each block's time in its move's class, and the seconds the moves wait for
 * their lines over `serial`, the planner's link unless given (`serialLink`: its controller's RX
 * size, DF1051; `starvedSeconds`, DF1043: each move one line, its bytes as the post would write
 * it); else no acceleration.
 */
export function toolpathStats(
  passes: readonly Pass[],
  maxFeedRate?: Vec3,
  planner?: PlannerSettings,
  serial: SerialLink = serialLink(planner),
): ToolpathStats {
  let cut = 0
  let rapid = 0
  let seconds = 0
  const byClass: Record<MoveRoleClass, { length: number; seconds: number }> = {
    cutting: { length: 0, seconds: 0 },
    entry: { length: 0, seconds: 0 },
    nonCutting: { length: 0, seconds: 0 },
  }
  const timer =
    maxFeedRate === undefined || planner === undefined
      ? undefined
      : new PlannerTimer(maxFeedRate, planner, CLASSES.length, serial)
  const bytes = new LineBytes()
  let pos: Vec3 | undefined
  const visit = (m: Move): void => {
    if (m.kind === 'drill') {
      for (const e of expandDrill(m)) visit(e)
      return
    }
    if (m.kind === 'dwell') {
      const k = ROLE_CLASS[m.role]
      if (timer === undefined) {
        seconds += m.seconds
        byClass[k].seconds += m.seconds
      } else {
        timer.send(LineBytes.dwell(m.seconds))
        timer.wait(m.seconds, CLASSES.indexOf(k))
      }
      pos = m.to
      return
    }
    if (pos !== undefined) {
      const len = m.kind === 'rapid' ? dist(pos, m.to) : feedLength(pos, m)
      if (m.kind === 'rapid') rapid += len
      else cut += len
      const k = ROLE_CLASS[m.role]
      byClass[k].length += len
      if (timer === undefined) {
        const t = moveSeconds(pos, m, maxFeedRate)
        seconds += t
        byClass[k].seconds += t
      } else {
        const tag = CLASSES.indexOf(k)
        const feed = m.kind === 'rapid' ? undefined : m.feed
        timer.send(bytes.move(m.to, feed, m.kind === 'arc' ? { from: pos, ...m } : undefined))
        if (m.kind === 'arc') timer.arc(pos, m.to, m.center, m.cw, m.feed, tag)
        else timer.line(pos, m.to, feed, tag)
      }
    }
    pos = m.to
  }
  for (const p of passes) for (const m of p.moves) visit(m)
  if (timer === undefined)
    return { cutLength: cut, rapidLength: rapid, estimatedSeconds: seconds, byClass }
  timer.stop()
  CLASSES.forEach((k, i) => (byClass[k].seconds = timer.seconds[i]!))
  return {
    cutLength: cut,
    rapidLength: rapid,
    estimatedSeconds: timer.total,
    byClass,
    starvedSeconds: timer.totalStarved,
  }
}
