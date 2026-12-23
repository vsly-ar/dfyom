/**
 * Hardening DF1222: resuming near where a run stopped, inside a pass. `nearStop` picks the line,
 * `easedLines` slows the fast moves the resumed program makes over what the run had cut.
 * Doc: docs/modes/run-recovery.md#near-where-it-stopped-hardening-df1222
 */
import { ROLE_CLASS, type MoveRole } from '../toolpath/model'
import type { Pos, ResumePoint, ScannedLine } from './recovery'

/** The way back from the stop: at least this long at the programmed feeds, and at least this far. */
export const NEAR_STOP_SECONDS = 3
export const NEAR_STOP_MM = 10

const EPS = 1e-6

type Known = readonly [number, number, number]
const known = (p: Pos): p is Known => p[0] !== undefined && p[1] !== undefined && p[2] !== undefined

/** The feed (mm/min) line `scan[i]` moves at: the state after it. */
const feedAt = (scan: readonly ScannedLine[], i: number): number =>
  (scan[i + 1] ?? scan[i])?.before.parser.feed ?? 0

/** A cutting move at one known Z. */
const levelCut = (l: ScannedLine | undefined): l is ScannedLine & { start: Known; end: Known } =>
  l?.role === 'cut' &&
  l.motion === 'feed' &&
  known(l.start) &&
  known(l.end) &&
  Math.abs(l.end[2] - l.start[2]) <= EPS

/** The index of the moving line before `scan[i]`. */
function movingBefore(scan: readonly ScannedLine[], i: number): number {
  let k = i - 1
  while (k >= 0 && scan[k]?.motion === 'none') k--
  return k
}

/**
 * `scan[i]` starts where a level cut of the same Z ended: the tool stood there, so everything
 * over it is gone (no tool of the library is wider below than above).
 */
function inLevel(scan: readonly ScannedLine[], i: number): boolean {
  const at = scan[i]
  const before = scan[movingBefore(scan, i)]
  return (
    levelCut(at) &&
    levelCut(before) &&
    Math.abs(before.end[2] - at.start[2]) <= EPS &&
    at.before.parser.absolute
  )
}

/**
 * The line to resume at near a stop. `lower`: the first line that may not have been finished (the
 * lower bound of where the run stopped); `first`: where its operation starts. Undefined when no
 * line of the pass qualifies: the pass start stays the closest one.
 */
export function nearStop(
  scan: readonly ScannedLine[],
  points: readonly Pick<ResumePoint, 'line'>[],
  lower: number,
  first = 1,
): number | undefined {
  const pass = points.filter((p) => p.line <= lower).at(-1)
  const tool = scan[lower - 1]?.tool?.line
  if (pass === undefined || pass.line < Math.max(first, tool ?? 1)) return undefined
  // the pass's own level: nothing on a tab or a higher step
  let z = Infinity
  for (let i = pass.line - 1; i < lower - 1; i++) {
    const l = scan[i]
    if (levelCut(l)) z = Math.min(z, l.end[2])
  }
  let seconds = 0
  let mm = 0
  for (let i = lower - 2; i >= pass.line; i--) {
    const l = scan[i]
    if (l === undefined) return undefined
    if (l.motion === 'feed' && known(l.start) && known(l.end)) {
      // an arc by its chord: too short, so farther back
      const d = Math.hypot(...l.end.map((v, k) => v - (l.start[k] ?? v)))
      const f = feedAt(scan, i)
      mm += d
      if (f > 0) seconds += (d / f) * 60
    }
    if (seconds < NEAR_STOP_SECONDS || mm < NEAR_STOP_MM) continue
    if (levelCut(l) && Math.abs(l.start[2] - z) <= EPS && inLevel(scan, i)) return l.line
  }
  return undefined
}

/** How a start inside a level goes down, and what the program then does more slowly. */
export interface InsideStart {
  /** The highest Z the tool run rapided at before the line: over the stock, whatever is below. */
  readonly approachZ: number
  /** The feed down from there (mm/min). */
  readonly plunge: number | undefined
  /** The fast moves over what the run had cut, by line, with the feed (mm/min) they get. */
  readonly eased: ReadonlyMap<number, number>
}

const ENTERS: ReadonlySet<MoveRole | undefined> = new Set(['plunge', 'ramp', 'drill'])

/**
 * A start inside a level (`inLevel`): undefined for any other line. The work zero may have been
 * moved since the stop, so what the run had cut may stand higher or beside where the program has
 * it: the way down is fed from over the stock, and every rapid and link of the same operation that
 * passes over the level's cut, at its Z or above it up to where the operation came down first, is
 * fed as a cut; a cut there faster than the operation's usual feed (adaptive, where hardly
 * anything is left) goes at the usual one. Moves below that level follow cuts of the new zero.
 */
export function insideStart(
  scan: readonly ScannedLine[],
  from: number,
  lineOps?: Int32Array,
): InsideStart | undefined {
  const i = from - 1
  const at = scan[i]
  if (at === undefined || !inLevel(scan, i) || !known(at.start)) return undefined
  const z = at.start[2]
  const op = lineOps?.[i]
  const toolLine = at.tool?.line
  const mine = (k: number): boolean =>
    scan[k]?.tool?.line === toolLine && (op === undefined || lineOps?.[k] === op)
  let start = i
  while (start > 0 && mine(start - 1)) start--

  let approachZ = z
  for (let k = i; k >= 0 && scan[k]?.tool?.line === toolLine; k--)
    approachZ = Math.max(approachZ, scan[k]?.rapidZ ?? -Infinity)
  let slow = Infinity
  // the length cut at each feed: the one of most of it is the operation's usual
  const lengths = new Map<number, number>()
  // where the operation came down first: a rapid that high is as clear as that one
  let top: number | undefined
  const box = [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number]
  for (let k = start; k < i; k++) {
    const l = scan[k]
    if (l === undefined || l.motion === 'none') continue
    if (top === undefined && l.role !== undefined && ROLE_CLASS[l.role] !== 'nonCutting')
      top = l.rapidZ ?? approachZ
    if (l.role !== 'cut' || !known(l.start) || !known(l.end)) continue
    const f = feedAt(scan, k)
    if (f > 0) {
      slow = Math.min(slow, f)
      const d = Math.hypot(l.end[0] - l.start[0], l.end[1] - l.start[1])
      lengths.set(f, (lengths.get(f) ?? 0) + d)
    }
    if (Math.abs(l.end[2] - z) > EPS) continue
    for (const p of [l.start, l.end]) {
      box[0] = Math.min(box[0], p[0])
      box[1] = Math.min(box[1], p[1])
      box[2] = Math.max(box[2], p[0])
      box[3] = Math.max(box[3], p[1])
    }
  }
  const plunge = Math.min(at.plungeFeed ?? Infinity, slow / 2)
  const usual = [...lengths].reduce((a, b) => (b[1] > a[1] ? b : a), [slow, 0])[0]
  const eased = new Map<number, number>()
  for (let k = i; k < scan.length && mine(k); k++) {
    const l = scan[k]
    if (l === undefined || l.motion === 'none' || ENTERS.has(l.role)) continue
    if (!known(l.start) || !known(l.end)) continue
    const low = Math.min(l.start[2], l.end[2])
    if (low < z - EPS || low >= (top ?? approachZ) - EPS) continue
    const over = [0, 1].every(
      (a) =>
        Math.min(l.start[a]!, l.end[a]!) <= box[a + 2]! + BESIDE &&
        Math.max(l.start[a]!, l.end[a]!) >= box[a]! - BESIDE,
    )
    if (!over) continue
    const upright = Math.abs(l.end[0] - l.start[0]) <= EPS && Math.abs(l.end[1] - l.start[1]) <= EPS
    // straight up leaves the material
    if (upright && l.end[2] >= l.start[2]) continue
    const feed = l.role === 'cut' ? usual : upright ? plunge : slow
    if (Number.isFinite(feed) && (l.motion === 'rapid' || feedAt(scan, k) > feed + EPS))
      eased.set(l.line, feed)
  }
  return { approachZ, plunge: Number.isFinite(plunge) ? plunge : undefined, eased }
}

/** Around the box of the cut's centre lines: the largest cutter's radius and a moved zero (mm). */
const BESIDE = 15

/**
 * The program's lines from `from` on with the eased moves fed (`G1` for a rapid), the motion word
 * and the feed restated after them; one line for each, so the numbering stays.
 */
export function easedLines(
  scan: readonly ScannedLine[],
  rest: readonly string[],
  from: number,
  eased: InsideStart['eased'],
  feedText: (mmMin: number) => string,
): string[] {
  if (eased.size === 0) return [...rest]
  // set by an eased line and not yet stated again by the program
  let motionLost = false
  let feedLost = false
  return rest.map((raw, n) => {
    const i = from - 1 + n
    const l = scan[i]
    if (l === undefined || l.motion === 'none') {
      if (/F[\d.]/.test(raw.replace(/\(.*?\)/g, ''))) feedLost = false
      return raw
    }
    const slow = eased.get(l.line)
    const g = scan[i + 1]?.before.parser.motion
    if (slow !== undefined) {
      const words = raw
        .trim()
        .replace(/\bG0*[0-3](?!\d)\s*/, '')
        .replace(/\s*F[\d.]+/, '')
      motionLost = true
      feedLost = true
      return `G${l.motion === 'rapid' ? 1 : (g ?? 1)} ${words} F${feedText(slow)}`
    }
    const states = /\bG0*[0-3](?!\d)/.test(raw)
    let text = raw
    if (states) motionLost = false
    else if (motionLost && g !== undefined) {
      text = `G${g} ${raw.trim()}`
      motionLost = false
    }
    if (/F[\d.]/.test(raw)) feedLost = false
    else if (feedLost && l.motion === 'feed') {
      text = `${text} F${feedText(feedAt(scan, i))}`
      feedLost = false
    }
    return text
  })
}
