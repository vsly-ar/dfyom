/**
 * DF860: a tool's max feed and max plunge rate as a hard ceiling of its toolpath's moves, after
 * everything that scales a move's feed (feed by engagement, the walls' corner model, adaptive's
 * per-move feed, the air trim's links, tiles). Pure; a toolpath with nothing above the caps is
 * returned as it is (same object), so toolpaths without caps keep their bytes.
 * Doc: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860
 */
import type { PlannerSettings } from './motion-time'
import type { Move, Pass, Toolpath, Vec3 } from './model'
import { toolpathStats } from './stats'

/** The caps of one tool (mm/min); absent: none. */
export interface FeedCaps {
  readonly feed?: number
  readonly plunge?: number
}

/** XY travel below this (mm) makes a fed move descending in Z a plunge. */
const STRAIGHT_DOWN = 1e-6

/**
 * The cap of a fed move from `from`: a plunge (role `plunge`, or a move straight down) and a
 * drill cycle take the plunge cap too; every fed move the feed cap.
 */
export function moveCap(m: Move, from: Vec3 | undefined, caps: FeedCaps): number {
  const feed = caps.feed ?? Infinity
  const plunge = Math.min(feed, caps.plunge ?? Infinity)
  if (m.kind === 'drill') return plunge
  if (m.kind === 'rapid') return Infinity
  if (m.role === 'plunge') return plunge
  if (
    m.kind === 'line' &&
    from !== undefined &&
    m.to[2] < from[2] - STRAIGHT_DOWN &&
    Math.hypot(m.to[0] - from[0], m.to[1] - from[1]) <= STRAIGHT_DOWN
  )
    return plunge
  return feed
}

/** Where a move leaves the tool. */
const endOf = (m: Move): Vec3 => (m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to)

/**
 * `tp` with every fed move's feed at most its cap (`moveCap`), its stats recomputed with the
 * machine's `maxFeedRate` and `planner` (as the generator timed it); `tp` itself when no move
 * is above its cap or there is no cap.
 */
export function capToolFeeds(
  tp: Toolpath,
  caps: FeedCaps,
  maxFeedRate?: Vec3,
  planner?: PlannerSettings,
): Toolpath {
  if (caps.feed === undefined && caps.plunge === undefined) return tp
  let pos: Vec3 | undefined
  let changed = false
  const passes = tp.passes.map((pass): Pass => {
    let own = false
    const moves = pass.moves.map((m): Move => {
      const cap = moveCap(m, pos, caps)
      pos = endOf(m)
      if (m.kind === 'rapid' || m.kind === 'dwell' || !(m.feed > cap)) return m
      own = true
      return { ...m, feed: cap }
    })
    if (!own) return pass
    changed = true
    return { ...pass, moves }
  })
  if (!changed) return tp
  return { ...tp, passes, stats: toolpathStats(passes, maxFeedRate, planner) }
}
