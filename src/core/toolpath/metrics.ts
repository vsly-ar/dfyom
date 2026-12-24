/**
 * The path metrics of an operation's toolpath (stock model SM-11, proposal-stock-model.md § 5
 * "Metrics to show the user"): engagement against its limit, smoothness (sharp turns per metre,
 * arc share) and continuity (retracts, rapids, stay-down share), read from the moves alone. The
 * truth metrics (air feed, load, leftover) are `stock/plan-metrics.ts`'s.
 * Doc: docs/architecture/stock-model.md#optimisation-metrics-sm-11
 *
 * Pure, headless.
 */
import type { Move, Pass, Toolpath, Vec3 } from './model'
import { arcSweep, feedLength } from './stats'

/** A joint turning by more than this (degrees) is a sharp turn (the proposal's value). */
export const SHARP_TURN_DEG = 30
/** Moves shorter than this (mm) have no direction: they neither turn nor break the chain. */
const TINY = 1e-3

/** The adaptive passes' measured engagement (degrees; AC6's per-move record). */
export interface EngagementMetric {
  /** The largest pass limit. */
  readonly limit: number
  /** By length over the measured moves. */
  readonly mean: number
  readonly p95: number
  readonly max: number
  /** Share (0–1) of the measured length above its own pass's limit. */
  readonly over: number
  /** The measured length (mm): what the plan's sums weigh by. */
  readonly length: number
}

export interface SmoothnessMetric {
  /** Joints between two fed moves turning by more than `SHARP_TURN_DEG`. */
  readonly turns: number
  /** `turns` per metre of feed. */
  readonly perMetre: number
  /** Share (0–1) of the feed length in arcs and helices. */
  readonly arcShare: number
}

export interface ContinuityMetric {
  /** Moves with role `retract` (rapid or fed). */
  readonly retracts: number
  /** Rapid moves. */
  readonly rapids: number
  /**
   * The stay-down links' fed length over that plus the traverses' rapid length (0–1); null with
   * neither.
   */
  readonly stayDown: number | null
}

export interface PathMetrics {
  /** Fed length (mm, drill cycles left out). */
  readonly feed: number
  readonly arcFeed: number
  readonly linkFeed: number
  readonly traverse: number
  readonly engagement: EngagementMetric | null
  readonly smoothness: SmoothnessMetric
  readonly continuity: ContinuityMetric
}

const unit = (v: Vec3): Vec3 | undefined => {
  const n = Math.hypot(v[0], v[1], v[2])
  return n < 1e-12 ? undefined : [v[0] / n, v[1] / n, v[2] / n]
}

/** The tangent of an arc (helix) move at its start (`end` false) or end, from `from`. */
function arcTangent(from: Vec3, m: Extract<Move, { kind: 'arc' }>, end: boolean): Vec3 | undefined {
  const p = end ? m.to : from
  const rx = p[0] - m.center[0]
  const ry = p[1] - m.center[1]
  const r = Math.hypot(rx, ry)
  const sweep = Math.abs(arcSweep(from, m))
  // the XY direction of travel: counter-clockwise (−ry, rx), clockwise the opposite
  const s = m.cw ? -1 : 1
  const xy = r * sweep
  if (r < 1e-12) return undefined
  return unit([((s * -ry) / r) * xy, ((s * rx) / r) * xy, m.to[2] - from[2]])
}

const angleDeg = (a: Vec3, b: Vec3) =>
  (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI

interface Measured {
  readonly angle: number
  readonly length: number
  readonly over: boolean
}

function engagementOf(measured: readonly Measured[], limit: number): EngagementMetric | null {
  let total = 0
  let sum = 0
  let over = 0
  let max = 0
  for (const x of measured) {
    total += x.length
    sum += x.angle * x.length
    if (x.over) over += x.length
    if (x.angle > max) max = x.angle
  }
  if (total <= 0) return null
  const sorted = [...measured].sort((a, b) => a.angle - b.angle)
  let p95 = max
  let run = 0
  for (const x of sorted) {
    run += x.length
    if (run >= 0.95 * total) {
      p95 = x.angle
      break
    }
  }
  return { limit, mean: sum / total, p95, max, over: over / total, length: total }
}

/** The path metrics of `passes` (a toolpath's, in its order). */
export function passesMetrics(passes: readonly Pass[]): PathMetrics {
  let feed = 0
  let arcFeed = 0
  let linkFeed = 0
  let traverse = 0
  let turns = 0
  let retracts = 0
  let rapids = 0
  let limit = 0
  const measured: Measured[] = []
  let at: Vec3 | undefined
  /** The direction the last fed move ended in; undefined after a rapid or a drill cycle. */
  let heading: Vec3 | undefined
  for (const pass of passes) {
    const passLimit = pass.engagement?.limit
    if (passLimit !== undefined && passLimit > limit) limit = passLimit
    for (const m of pass.moves) {
      if (m.kind === 'drill') {
        at = [m.at[0], m.at[1], m.retract]
        heading = undefined
        continue
      }
      if (m.role === 'retract') retracts++
      if (m.kind === 'rapid') {
        rapids++
        if (m.role === 'traverse' && at !== undefined)
          traverse += Math.hypot(m.to[0] - at[0], m.to[1] - at[1], m.to[2] - at[2])
        at = m.to
        heading = undefined
        continue
      }
      if (at === undefined) {
        at = m.to
        continue
      }
      const length = m.kind === 'dwell' ? 0 : feedLength(at, m)
      if (m.kind === 'dwell' || length < TINY) {
        at = m.to
        continue
      }
      feed += length
      if (m.kind === 'arc') arcFeed += length
      if (m.role === 'link') linkFeed += length
      const start =
        m.kind === 'arc'
          ? arcTangent(at, m, false)
          : unit([m.to[0] - at[0], m.to[1] - at[1], m.to[2] - at[2]])
      const end = m.kind === 'arc' ? arcTangent(at, m, true) : start
      if (heading !== undefined && start !== undefined && angleDeg(heading, start) > SHARP_TURN_DEG)
        turns++
      heading = end
      if (m.engagement !== undefined)
        measured.push({
          angle: m.engagement,
          length,
          over: passLimit !== undefined && m.engagement > passLimit,
        })
      at = m.to
    }
  }
  return {
    feed,
    arcFeed,
    linkFeed,
    traverse,
    engagement: engagementOf(measured, limit),
    smoothness: {
      turns,
      perMetre: feed > 0 ? turns / (feed / 1000) : 0,
      arcShare: feed > 0 ? arcFeed / feed : 0,
    },
    continuity: {
      retracts,
      rapids,
      stayDown: linkFeed + traverse > 0 ? linkFeed / (linkFeed + traverse) : null,
    },
  }
}

const memo = new WeakMap<Toolpath, PathMetrics>()

/**
 * The path metrics of `tp`, memoised per toolpath object (the toolpath cache holds it, so the
 * memo lives as long as the toolpath: its input hash is the key).
 */
export function pathMetrics(tp: Toolpath): PathMetrics {
  let m = memo.get(tp)
  if (m === undefined) {
    m = passesMetrics(tp.passes)
    memo.set(tp, m)
  }
  return m
}

/** The plan's sums of its operations' path metrics (the program's; SM-11 § Definitions). */
export function sumPathMetrics(all: readonly PathMetrics[]): PathMetrics {
  let feed = 0
  let arcFeed = 0
  let linkFeed = 0
  let traverse = 0
  let turns = 0
  let retracts = 0
  let rapids = 0
  let limit = 0
  let measured = 0
  let over = 0
  let sum = 0
  let max = 0
  let p95 = 0
  for (const m of all) {
    feed += m.feed
    arcFeed += m.arcFeed
    linkFeed += m.linkFeed
    traverse += m.traverse
    turns += m.smoothness.turns
    retracts += m.continuity.retracts
    rapids += m.continuity.rapids
    const e = m.engagement
    if (e !== null) {
      limit = Math.max(limit, e.limit)
      measured += e.length
      over += e.over * e.length
      sum += e.mean * e.length
      max = Math.max(max, e.max)
      // the plan's p95: the largest operation's (a bound, not the pooled quantile)
      p95 = Math.max(p95, e.p95)
    }
  }
  return {
    feed,
    arcFeed,
    linkFeed,
    traverse,
    engagement:
      measured > 0
        ? { limit, mean: sum / measured, p95, max, over: over / measured, length: measured }
        : null,
    smoothness: {
      turns,
      perMetre: feed > 0 ? turns / (feed / 1000) : 0,
      arcShare: feed > 0 ? arcFeed / feed : 0,
    },
    continuity: {
      retracts,
      rapids,
      stayDown: linkFeed + traverse > 0 ? linkFeed / (linkFeed + traverse) : null,
    },
  }
}
