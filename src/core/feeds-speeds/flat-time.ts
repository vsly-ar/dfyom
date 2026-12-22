/**
 * OP5 (DF1177): the pair of stepdown and stepover that clears a flat pocket adaptively soonest,
 * within the load the calculator or a proven preset rates. Its time per area is proportional to
 * `levels / stepover · (1 / feed + the way back)`; the pocket's area falls out, so the choice needs
 * no geometry but its depth. An estimate, never a limit: every limit is the rating's.
 * Doc: docs/plans/proposal-optimal-paths.md#flat-pockets-by-time-df1177
 *
 * Pure: numbers in, numbers out.
 */
import { equalForceStepdown, rctf } from './formulas'
import type { SlopeFree, SlopePair, TimedPair } from './slope-time'

/** What a flat pocket's times are read from (mm, mm/min, mm/s²). */
export interface FlatWork {
  readonly kind: 'flat'
  /** The depth cleared. */
  readonly depth: number
  /** The widest stepover tried (× D): `WIDEST_FLAT`, `WIDEST_ROUND`. */
  readonly widest: number
  /** The fastest the tool goes back, and the axes' acceleration. */
  readonly backFeed: number
  readonly acceleration: number
}

/**
 * The widest stepover tried (× D). Wider, open pockets took up to three times as long: the passes
 * lose the wall and end early (measured, see the doc).
 */
export const WIDEST_FLAT = 0.26
/** In a round pocket, or one of any other outline: small circles were slower at a wider one. */
export const WIDEST_ROUND = 0.16
/** The stepovers tried are this far apart (× D). */
const STEP = 0.01
/** The mean length of a pass (× D), for the share of its way back lost to acceleration. */
const PASS = 2
/** What a pair must gain (its share of the estimated time) to replace the one used without a choice. */
const LEAST_GAIN = 0.1

/** Seconds per mm² of the pocket's floor. */
function flatTime(w: FlatWork, D: number, p: SlopePair): number {
  const v = w.backFeed / 60
  const back = 1 / v + (2 * v) / (w.acceleration * PASS * D)
  const levels = Math.max(1, Math.ceil(w.depth / p.stepdown - 1e-9))
  return (levels / p.stepover) * (60 / p.feedRate + back)
}

/**
 * The quickest pair within the rating `rated`, when it saves 10 % on `now`, the pair used without a
 * choice; undefined: `now` stays. Within it: the mean force at most `rated`'s (F14), the chip
 * `rated`'s (F3), no deeper than `rated`, so no more force on a tooth either. `seconds` are
 * relative: per 1000 mm² of floor.
 */
export function flatPair(
  w: FlatWork,
  rated: SlopePair,
  now: SlopePair,
  diameter: number,
  free: SlopeFree,
): { readonly pair: TimedPair; readonly own: TimedPair } | undefined {
  const D = diameter
  if (!free.stepover || !(w.depth > 0)) return undefined
  const force = (ae: number) => equalForceStepdown(1, ae / D)
  const timed = (p: SlopePair): TimedPair => ({
    ...p,
    seconds: 1000 * flatTime(w, D, p),
    passes: 0,
  })
  const own = timed(now)
  let best: TimedPair | undefined
  for (
    let k = Math.floor(rated.stepover / (STEP * D) + 1e-9) + 1;
    k * STEP <= w.widest + 1e-9;
    k++
  ) {
    const stepover = k * STEP * D
    const most = rated.stepdown * Math.min(1, force(stepover) / force(rated.stepover))
    // an entered stepdown stays: only as wide as the rating allows at it
    if (!free.stepdown && now.stepdown > most + 1e-9) break
    const pair = timed({
      stepdown: free.stepdown ? most : now.stepdown,
      stepover,
      feedRate: (rated.feedRate * rctf(stepover, D)) / rctf(rated.stepover, D),
      plungeRate: rated.plungeRate,
    })
    if (best === undefined || pair.seconds < best.seconds) best = pair
  }
  return best !== undefined && best.seconds < own.seconds * (1 - LEAST_GAIN)
    ? { pair: best, own }
    : undefined
}
