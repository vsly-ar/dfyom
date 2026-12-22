/**
 * The time a side-passed slope takes, roughing and slope finish counted together, by the pair
 * (stepdown, stepover) that roughs it, and the choice of the pair along the load the calculator or
 * a proven preset rates (OP1, DF1150). Pure: numbers in, numbers out; an estimate in closed form,
 * never a limit: every limit is the rating's.
 * Doc: docs/plans/proposal-optimal-paths.md#depth-and-width-by-time-op1
 */
import { equalForceStepdown, rctf } from './formulas'

/** What a slope's times are read from (mm, mm/min, mm/s²). */
export interface SlopeWork {
  readonly kind?: undefined
  /** How far the slope falls, from its shallowest point to the open edge (horizontal, vertical). */
  readonly run: number
  readonly fall: number
  /** The depth over the slope's shallowest point, cleared over the whole run first. */
  readonly above: number
  /** What the clearing leaves on the slope for its finish (vertical); 0 without one. */
  readonly leave: number
  /**
   * How far (horizontal) the clearing's levels are spread past both ends of the slope: its region
   * is opened that far past the stock's edge, and the even steps count from there.
   */
  readonly past: number
  /** The way of one pass along the slope, its ways in and out included. */
  readonly lane: number
  /** The fastest the tool goes back, and the axes' acceleration. */
  readonly backFeed: number
  readonly acceleration: number
  /** The slope finish after it; absent: the steps stay. */
  readonly finish?: {
    /** Rows of one layer, their length, feed and plunge rate. */
    readonly rows: number
    readonly lane: number
    readonly feedRate: number
    readonly plungeRate: number
    /** What one layer takes (vertical); 0: the steps in one. */
    readonly layer: number
  }
}

/** A stepdown and stepover with the feeds they are cut at. */
export interface SlopePair {
  readonly stepdown: number
  readonly stepover: number
  readonly feedRate: number
  readonly plungeRate: number
}

export interface TimedPair extends SlopePair {
  /** The estimate (s), roughing and finish. */
  readonly seconds: number
  /** The side passes, the tie-break. */
  readonly passes: number
}

/** The first side pass of a level takes this share of the load (`side-passes.ts`). */
const FIRST_SHARE = 0.6
/** The widest stepover tried (× D): wider, the chip no longer thins and side passes end. */
const WIDEST = 0.5
/** The stepovers tried are this far apart (× D). */
const STEP = 0.01
/** Level counts tried past the fewest the rating allows: finer steps for the finish. */
const MORE_LEVELS = 8
/** A level narrower than this (mm) is not cut. */
const LEAST_WIDTH = 0.05
/** Pairs this close in time count as equal (their share). */
const EQUAL = 0.01
/**
 * What a pair must gain (its share of the estimated time) to replace the one used without a
 * choice. The estimate can err by more (DF1159, measured in the doc): this only keeps out pairs
 * that were slower when generated, it proves nothing.
 */
const LEAST_GAIN = 0.1

/** Seconds of a straight move from rest to rest. */
function move(length: number, feed: number, acceleration: number): number {
  const v = feed / 60
  return length * acceleration >= v * v
    ? length / v + v / acceleration
    : 2 * Math.sqrt(length / acceleration)
}

/** Levels in `depth` at most `stepdown` apart, as the clearing cuts them (`levels`). */
const levelsIn = (depth: number, stepdown: number): number =>
  depth <= 1e-9 ? 0 : Math.max(1, Math.ceil(depth / stepdown - 1e-9))

/**
 * The clearing's levels as `slopeRoughRequest` cuts them: whole ones down to `from`, then even
 * steps over `depth`, the slope's fall with what the opened region adds.
 */
function steppedDepth(w: SlopeWork): { readonly from: number; readonly depth: number } {
  const more = (w.past * w.fall) / w.run
  const from = Math.max(0, w.above - w.leave - more)
  return { from, depth: Math.max(0, w.above + w.fall - w.leave + more - from) }
}

/** The estimate for one pair. */
export function slopeTime(w: SlopeWork, p: SlopePair): TimedPair {
  const a = w.acceleration
  const passesOver = (width: number): number =>
    Math.max(0, Math.ceil((width - FIRST_SHARE * p.stepover) / p.stepover - 1e-9)) + 1
  const { from, depth } = steppedDepth(w)
  const sloped = levelsIn(depth, p.stepdown)
  const step = sloped === 0 ? 0 : depth / sloped
  const rise = w.fall / w.run
  const widths = [
    ...Array.from({ length: levelsIn(from, p.stepdown) }, () => w.run),
    // a level reaches to where the slope and its leave stand at it: the last one nowhere
    ...Array.from({ length: sloped }, (_, k) =>
      Math.min(w.run, w.run - (from + step * (k + 1) + w.leave - w.above) / rise),
    ).filter((width) => width > LEAST_WIDTH),
  ]
  const passes = widths.reduce((n, width) => n + passesOver(width), 0)
  const pass =
    move(w.lane, p.feedRate, a) + move(w.lane, w.backFeed, a) + move(p.stepover, p.feedRate, a)
  const down = p.stepdown / (p.plungeRate / 60)
  let seconds = passes * pass + widths.length * down
  if (w.finish !== undefined) {
    const f = w.finish
    const layers = f.layer > 0 ? Math.max(1, Math.ceil((step + w.leave) / f.layer - 1e-9)) : 1
    const row =
      move(f.lane, f.feedRate, a) + move(f.lane, w.backFeed, a) + f.layer / (f.plungeRate / 60)
    seconds += layers * f.rows * row
  }
  return { ...p, seconds, passes }
}

/** What the search may move: an entered value stays as it is. */
export interface SlopeFree {
  readonly stepdown: boolean
  readonly stepover: boolean
}

/**
 * The pairs within the rating `rated` that beat `now`, the pair used without a choice: fastest
 * first, those within 1 % of the fastest by fewer passes, then the lower peak force. Within it:
 * the mean force at most `rated`'s (F14), the chip `rated`'s (F3), and no deeper than `rated`, so
 * the peak force of a tooth is no higher either (below half the diameter the chip's thickness is
 * the same at any stepover). None is narrower than `rated`: only a deeper cut would pay for it.
 */
export function slopePairs(
  w: SlopeWork,
  rated: SlopePair,
  now: SlopePair,
  diameter: number,
  free: SlopeFree,
): readonly TimedPair[] {
  const D = diameter
  const force = (ae: number) => equalForceStepdown(1, ae / D)
  const { depth } = steppedDepth(w)
  const overs = [rated.stepover]
  if (free.stepover)
    for (let k = Math.floor(rated.stepover / (STEP * D) + 1e-9) + 1; k * STEP <= WIDEST + 1e-9; k++)
      overs.push(k * STEP * D)
  const out: TimedPair[] = []
  for (const stepover of overs) {
    const most = rated.stepdown * Math.min(1, force(stepover) / force(rated.stepover))
    const feedRate = (rated.feedRate * rctf(stepover, D)) / rctf(rated.stepover, D)
    const at = (stepdown: number) =>
      out.push(slopeTime(w, { stepdown, stepover, feedRate, plungeRate: rated.plungeRate }))
    if (!free.stepdown) {
      if (now.stepdown <= most + 1e-9) at(now.stepdown)
      continue
    }
    if (!(most > 0) || !(depth > 0)) continue
    const fewest = levelsIn(depth, most)
    for (let n = fewest; n <= fewest + MORE_LEVELS; n++)
      // up to the next hundredth where the rating allows it: the same count of levels
      at(Math.min(most, Math.ceil((depth / n) * 100 - 1e-6) / 100))
  }
  const today = slopeTime(w, now).seconds
  const better = out.filter((p) => p.seconds < today * (1 - LEAST_GAIN))
  const best = better.reduce((m, p) => Math.min(m, p.seconds), Infinity)
  const tied = (p: TimedPair) => p.seconds <= best * (1 + EQUAL)
  return better.sort((p, q) =>
    tied(p) && tied(q)
      ? p.passes - q.passes || p.stepdown - q.stepdown || p.stepover - q.stepover
      : p.seconds - q.seconds,
  )
}
