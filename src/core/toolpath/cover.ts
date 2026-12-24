/**
 * The covering finish of a facing (FP1, DF1356): a pattern over the whole face at one Z, cut from
 * the leave down to the face. Crosshatch: two sets of parallel rows. A new pattern gives its
 * strokes to `coverMoves`, which enters, links and lifts for all of them.
 * Doc: docs/modes/covering-finish.md
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import { EPSILON, type Vec2 } from '../geometry/model'
import { noSteps, type Steps } from '../workers/steps'
import { BESIDE_MARGIN } from './beside-stock'
import { commonIssues, cutTop, passSteps, toolpath } from './common'
import { clipLine, flattenRegion, rows, segmentInside } from './decor-geometry'
import { enterRow } from './facing'
import { facingRegion } from './keep-out'
import { TRAVEL_MARGIN } from './material-check'
import type { FacingCover, FacingInput, Toolpath } from './model'
import { MoveBuilder } from './path'

/** A cut at the pattern's Z: its points, entered at the first and left at the last. */
export type CoverStroke = readonly Vec2[]

/** How far (mm) past the tool's clearance from the stock's side a stroke starts beside it. */
const BESIDE_ROOM = 0.05

const dist = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1])

/** The pattern's full sets, each covering the face alone, in cutting order. */
export function coverSets(cover: FacingCover, stepover: number): CoverStroke[][] {
  const loops = flattenRegion(cover.area)
  return cover.angles.map((a) => rowSet(loops, a, stepover, cover.oneWay === true))
}

/**
 * One set of parallel rows over the area: all along `angle` (one way), or chained both ways: from
 * each row's end to the nearest end in the next row, piece by piece where the outline parts them.
 */
export function rowSet(
  loops: readonly Vec2[][],
  angle: number,
  pitch: number,
  oneWay: boolean,
): CoverStroke[] {
  const left = rows(loops, angle, pitch).map((r) => [...r])
  if (oneWay) return left.flat()
  const out: CoverStroke[] = []
  for (;;) {
    let k = left.findIndex((r) => r.length > 0)
    if (k < 0) return out
    let next: CoverStroke | undefined = left[k]!.shift()!
    while (next !== undefined) {
      out.push(next)
      const at: Vec2 = next.at(-1)!
      k++
      const row: [Vec2, Vec2][] = left[k] ?? []
      let best: { i: number; stroke: CoverStroke; d: number } | undefined
      row.forEach(([a, b], i) => {
        for (const stroke of [
          [a, b],
          [b, a],
        ] as const) {
          const d = dist(at, stroke[0])
          if ((best === undefined || d < best.d) && segmentInside(loops, at, stroke[0]))
            best = { i, stroke, d }
        }
      })
      if (best !== undefined) row.splice(best.i, 1)
      next = best?.stroke
    }
  }
}

/**
 * Where a stroke starts beside the stock: back along itself from its first point until the tool is
 * clear of the stock's side, all the way over `free`; undefined where that does not fit.
 */
function wayIn(
  stroke: CoverStroke,
  free: readonly Vec2[][],
  stock: readonly Vec2[][],
): Vec2 | undefined {
  const [a, b] = [stroke[0]!, stroke[1]!]
  const l = dist(a, b)
  if (l < EPSILON) return undefined
  const back: Vec2 = [(a[0] - b[0]) / l, (a[1] - b[1]) / l]
  const over = clipLine(stock, a, back).find(([t0, t1]) => t0 <= 0 && t1 > 0)
  if (over === undefined) return undefined
  const t = over[1] + BESIDE_ROOM
  const at: Vec2 = [a[0] + back[0] * t, a[1] + back[1] * t]
  return segmentInside(free, at, a) ? at : undefined
}

/**
 * The moves of a pattern's sets at Z `-depth`. A stroke that starts where the one before it can
 * reach inside the area at depth is linked there at the feed, unless `oneWay`; else the tool lifts,
 * goes over and comes down at the plunge feed beside the stock, or on a ramp along the stroke.
 */
export function coverMoves(
  input: FacingInput,
  cover: FacingCover,
  sets: readonly (readonly CoverStroke[])[],
  /** The longest link at depth (mm). */
  link: number,
  steps: Steps = noSteps,
): AppResult<Toolpath> {
  const { tool, heights, stock, cutting } = input
  const z = -input.operation.depth
  const top = cutTop(0, z, input.material)
  const area = flattenRegion(cover.area)
  const free = cover.free === undefined ? undefined : flattenRegion(cover.free)
  const sides = flattenRegion(
    facingRegion(stock.length, stock.width, tool.diameter / 2 + BESIDE_MARGIN),
  )
  // over the leave, or beside the stock
  const low = Math.min(heights.retractHeight, top + 2 * TRAVEL_MARGIN)
  const b = new MoveBuilder()
  const at = (p: Vec2, h: number): [number, number, number] => [p[0], p[1], h]
  const pass = passSteps(steps, sets.length)
  for (const [k, strokes] of sets.entries()) {
    const step = pass(k)
    if (step.isErr()) return Err(step.unwrapErr())
    b.pass('floor')
    strokes.forEach((stroke, i) => {
      const start = stroke[0]!
      const p = b.position
      const here: Vec2 | undefined = p === undefined ? undefined : [p[0], p[1]]
      if (
        i > 0 &&
        here !== undefined &&
        cover.oneWay !== true &&
        dist(here, start) <= link + EPSILON &&
        segmentInside(area, here, start)
      )
        b.line(at(start, z), cutting.feedRate, 'link')
      else {
        const beside = free === undefined ? undefined : wayIn(stroke, free, sides)
        const from = beside ?? start
        const over =
          here !== undefined && free !== undefined && segmentInside(free, here, from)
            ? low
            : heights.retractHeight
        if (here !== undefined) b.rapid(at(here, over), 'retract')
        enterRow(b, from, stroke[1]!, z, top, beside !== undefined, cutting, {
          ...heights,
          retractHeight: over,
        })
        if (beside !== undefined) b.line(at(start, z), cutting.feedRate, 'cut')
      }
      for (const q of stroke.slice(1)) b.line(at(q, z), cutting.feedRate, 'cut')
    })
  }
  const end = b.position
  if (end !== undefined) {
    b.rapid([end[0], end[1], heights.retractHeight], 'retract')
    b.rapid([end[0], end[1], heights.clearanceHeight], 'retract')
  }
  return Ok(toolpath(input, b.build()))
}

/** `steps.step()` before every set. */
export function generateCover(
  input: FacingInput,
  cover: FacingCover,
  steps: Steps = noSteps,
): AppResult<Toolpath> {
  const issues = commonIssues(input)
  issues.positive('operation.depth', input.operation.depth)
  const flat = input.tool.diameter - 2 * input.tool.cornerRadius
  const { stepover } = input.cutting
  if (stepover > flat + EPSILON)
    issues.rule(
      'invariant',
      'cutting.stepover',
      'atMost',
      'stepover must be at most the flat of the tool',
      { stepover, max: flat },
    )
  const ok = issues.result('generateCover', input.planOperationId)
  if (ok.isErr()) return Err(ok.unwrapErr())
  // a step along a slanted edge is longer than the stepover: up to an edge 15° off the rows
  const link = 4 * stepover
  return coverMoves(input, cover, coverSets(cover, stepover), link, steps)
}
