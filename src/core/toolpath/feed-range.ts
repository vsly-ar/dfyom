/**
 * The feed factors a generated toolpath really uses (hardening DF403): the lowest and highest feed
 * of a pass's level cutting moves over its rated feed, and how much of their length is fed faster.
 * Read from the moves, so every rule that changed them counts (DF165's engagement, A3's concave
 * arcs, the machine's limit).
 * Doc: docs/architecture/feeds-speeds.md#factor-range-in-the-feeds-tab-hardening-df403
 *
 * Pure, headless.
 */
import type { Toolpath, Vec3 } from './model'
import { feedLength, moveEnd } from './stats'

/** A factor this close to 1 is the rated feed (float noise). */
const SAME = 1e-3
/** A move whose ends differ less in Z (mm) is level. */
const Z_TOL = 1e-6

export interface FeedRange {
  /** Lowest and highest factor of the rated feed. */
  readonly min: number
  readonly max: number
  /** Share (0…1) of the level cutting length fed above the rated feed. */
  readonly raised: number
}

/**
 * The range over `tp`'s passes of plan pass type `passType` (a pass tagged with no type follows
 * the one before it, as `passSeconds`), against `rated` (mm/min). Ramps, plunges, leads, links and
 * tab lifts have feeds of their own and do not count. Undefined without a level cutting move.
 */
export function feedRange(tp: Toolpath, passType: string, rated: number): FeedRange | undefined {
  if (!(rated > 0)) return undefined
  let min = Infinity
  let max = 0
  let length = 0
  let raised = 0
  let type: string | undefined
  let pos: Vec3 | undefined
  for (const pass of tp.passes) {
    type = pass.passId ?? type
    for (const m of pass.moves) {
      const from = pos
      pos = moveEnd(m)
      if (type !== passType || from === undefined) continue
      if ((m.kind !== 'line' && m.kind !== 'arc') || m.role !== 'cut') continue
      if (Math.abs(m.to[2] - from[2]) > Z_TOL) continue
      const l = feedLength(from, m)
      if (!(l > 0)) continue
      const exact = m.feed / rated
      const k = Math.abs(exact - 1) <= SAME ? 1 : exact
      min = Math.min(min, k)
      max = Math.max(max, k)
      length += l
      if (k > 1) raised += l
    }
  }
  return length > 0 ? { min, max, raised: raised / length } : undefined
}
