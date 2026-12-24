/**
 * The covering finish of a facing (FP1, DF1356): a pattern over the whole face at one Z, cut from
 * the leave down to the face. Crosshatch: two sets of parallel rows; rings: `rings.ts`, `outline-rings.ts`. A pattern
 * gives its strokes to `coverMoves`, which enters, links and lifts for all of them.
 * Doc: docs/modes/covering-finish.md
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import { EPSILON, type Vec2 } from '../geometry/model'
import { noSteps, type Steps } from '../workers/steps'
import { BESIDE_MARGIN } from './beside-stock'
import { commonIssues, cutTop, passSteps, toolpath } from './common'
import { wallContours } from './cover-walls'
import { clipLine, flattenRegion, rows, segmentInside } from './decor-geometry'
import { enterRow, FACING_RAMP_ANGLE, MIN_RAMP_SPAN } from './facing'
import { facingRegion } from './keep-out'
import { TRAVEL_MARGIN } from './material-check'
import type { CutDirection, FacingCover, GeneratorInput, Toolpath } from './model'
import {
  flat,
  MoveBuilder,
  segLength,
  segPoint,
  segReverse,
  segsLength,
  slope,
  walkRing,
  type Seg,
} from './path'
import { outlineRingSet } from './outline-rings'
import { ringSet } from './rings'

/** What a pattern needs of its operation: a facing's input, or a region pocket's. */
export type CoverInput = GeneratorInput<
  { readonly onZ?: number; readonly depth: number },
  { readonly direction: CutDirection }
>

/** A cut at the pattern's Z, entered at its start and left at its end. */
export interface CoverStroke {
  readonly segs: readonly Seg[]
  /** A ring: it ends where it starts, and the ring after it is a step away at depth. */
  readonly closed?: true
}

/** How far (mm) past the tool's clearance from the stock's side a stroke starts beside it. */
const BESIDE_ROOM = 0.05
/** An arc starts beside the stock when that is at most this many tool Ø away (else it ramps in). */
const ARC_WAY = 2
/** A short stroke is ramped in on this many times there and back at most, then more steeply. */
const RAMP_TRIPS = 4
/** The ramp of a stroke's entry over the face. */
const RAMP = Math.tan((FACING_RAMP_ANGLE * Math.PI) / 180)

/** Where a stroke starts and ends. */
export const strokeStart = (s: CoverStroke): Vec2 => segPoint(s.segs[0]!, 0)
export const strokeEnd = (s: CoverStroke): Vec2 => segPoint(s.segs.at(-1)!, 1)

const row = (from: Vec2, to: Vec2): CoverStroke => ({ segs: [{ kind: 'line', from, to }] })

const dist = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1])

/** The pattern's full sets, each covering the face alone, in cutting order. */
export function coverSets(cover: FacingCover, stepover: number): CoverStroke[][] {
  const loops = flattenRegion(cover.area)
  if (cover.pattern === 'rings') return [ringSet(loops, cover.centre, stepover, cover.cw === true)]
  if (cover.pattern === 'outlineRings')
    return [outlineRingSet(cover.face, loops, stepover, cover.morph, cover.cw === true)]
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
  if (oneWay) return left.flat().map(([a, b]) => row(a, b))
  const out: CoverStroke[] = []
  for (;;) {
    let k = left.findIndex((r) => r.length > 0)
    if (k < 0) return out
    let next: readonly [Vec2, Vec2] | undefined = left[k]!.shift()!
    while (next !== undefined) {
      out.push(row(next[0], next[1]))
      const at: Vec2 = next[1]
      k++
      const spans: [Vec2, Vec2][] = left[k] ?? []
      let best: { i: number; stroke: readonly [Vec2, Vec2]; d: number } | undefined
      spans.forEach(([a, b], i) => {
        for (const stroke of [
          [a, b],
          [b, a],
        ] as const) {
          const d = dist(at, stroke[0])
          if ((best === undefined || d < best.d) && segmentInside(loops, at, stroke[0]))
            best = { i, stroke, d }
        }
      })
      if (best !== undefined) spans.splice(best.i, 1)
      next = best?.stroke
    }
  }
}

/** The direction a piece comes from at its start (unit). */
function backOf(s: Seg): Vec2 {
  if (s.kind === 'arc') {
    const turn = Math.sign(s.sweep)
    return [turn * Math.sin(s.start), -turn * Math.cos(s.start)]
  }
  const l = dist(s.from, s.to)
  return [(s.from[0] - s.to[0]) / l, (s.from[1] - s.to[1]) / l]
}

/**
 * Down from `top` to `z` on a 3° ramp along an arc or a ring, from its start: on round a ring, there
 * and back along an arc. The pieces left to cut at `z` for the whole stroke.
 */
function rampAlong(
  b: MoveBuilder,
  stroke: CoverStroke,
  top: number,
  z: number,
  feed: number,
): readonly Seg[] {
  const length = (top - z) / RAMP
  let down: Seg[]
  let rest: readonly Seg[] = stroke.segs
  if (stroke.closed === true) {
    const { walked, lap } = walkRing(stroke.segs, length)
    ;[down, rest] = [walked, lap]
  } else {
    // there and back, as often as the stroke needs
    const all = segsLength(stroke.segs)
    const trips = Math.min(RAMP_TRIPS, Math.max(1, Math.ceil(length / (2 * all) - 1e-9)))
    const out = walkRing(stroke.segs, Math.min(all, length / (2 * trips))).walked
    const back = [...out].reverse().map(segReverse)
    down = Array.from({ length: trips }, () => [...out, ...back]).flat()
  }
  for (const s of slope(down, top, z)) b.seg(s, feed, 'ramp')
  return rest
}

/**
 * Where a stroke starts beside the stock: back along itself from its first point until the tool is
 * clear of the stock's side, all the way over `free`; undefined where that does not fit.
 */
function wayIn(
  stroke: CoverStroke,
  free: readonly Vec2[][],
  stock: readonly Vec2[][],
  /** The farthest from an arc's start (mm). */
  most: number,
): Vec2 | undefined {
  const s = stroke.segs[0]!
  if (stroke.closed === true || segLength(s) < EPSILON) return undefined
  const a = segPoint(s, 0)
  const back = backOf(s)
  const over = clipLine(stock, a, back).find(([t0, t1]) => t0 <= 0 && t1 > 0)
  if (over === undefined) return undefined
  const t = over[1] + BESIDE_ROOM
  if (s.kind === 'arc' && t > most) return undefined
  const at: Vec2 = [a[0] + back[0] * t, a[1] + back[1] * t]
  return segmentInside(free, at, a) ? at : undefined
}

/**
 * The moves of a pattern's sets at Z `-depth`. A stroke that starts where the one before it can
 * reach inside the area at depth is linked there at the feed, unless `oneWay`; else the tool lifts,
 * goes over and comes down at the plunge feed beside the stock, or on a ramp along the stroke.
 */
export function coverMoves(
  input: CoverInput,
  cover: FacingCover,
  sets: readonly (readonly CoverStroke[])[],
  /** The longest link at depth (mm). */
  link: number,
  steps: Steps = noSteps,
): AppResult<Toolpath> {
  const { tool, heights, stock, cutting } = input
  const onZ = input.operation.onZ ?? 0
  const z = onZ - input.operation.depth
  const top = cutTop(onZ, z, input.material)
  const area = flattenRegion(cover.area)
  const free = cover.free === undefined ? undefined : flattenRegion(cover.free)
  const sides = flattenRegion(
    facingRegion(stock.length, stock.width, tool.diameter / 2 + BESIDE_MARGIN),
  )
  // over the leave, or beside the stock
  const low = Math.min(heights.retractHeight, top + 2 * TRAVEL_MARGIN)
  const most = ARC_WAY * tool.diameter
  const rows = cover.pattern === 'crosshatch'
  const b = new MoveBuilder()
  const at = (p: Vec2, h: number): [number, number, number] => [p[0], p[1], h]
  const pass = passSteps(steps, sets.length)
  for (const [k, strokes] of sets.entries()) {
    const step = pass(k)
    if (step.isErr()) return Err(step.unwrapErr())
    b.pass(cover.rest === true ? 'rough' : 'floor')
    strokes.forEach((stroke, i) => {
      const start = strokeStart(stroke)
      let cut = stroke.segs
      const p = b.position
      const here: Vec2 | undefined = p === undefined ? undefined : [p[0], p[1]]
      if (
        i > 0 &&
        here !== undefined &&
        (rows
          ? cover.oneWay !== true && dist(here, start) <= link + EPSILON
          : stroke.closed === true && strokes[i - 1]!.closed === true) &&
        segmentInside(area, here, start)
      )
        b.line(at(start, z), cutting.feedRate, 'link')
      else {
        const beside = free === undefined ? undefined : wayIn(stroke, free, sides, most)
        const from = beside ?? start
        const over =
          here !== undefined &&
          ((free !== undefined && segmentInside(free, here, from)) ||
            (cover.walls !== undefined && segmentInside(area, here, from)))
            ? low
            : heights.retractHeight
        if (here !== undefined) {
          if (over > low && cover.walls?.held === true) {
            // round workholding: over it, then down where the levels before have cut
            b.rapid(at(here, heights.clearanceHeight), 'retract')
            b.rapid(at(from, heights.clearanceHeight), 'traverse')
          } else b.rapid(at(here, over), 'retract')
        }
        // in a pocket: down in what its own levels have cleared
        let down = over
        if (cover.walls?.cleared === true && over > low) {
          if (here === undefined) b.rapid(at(from, heights.clearanceHeight), 'traverse')
          else if (cover.walls.held !== true) b.rapid(at(from, over), 'traverse')
          b.rapid(at(from, low), 'approach')
          down = low
        }
        // an arc over the face goes down on it: `enterRow` brings the tool to the top of the cut;
        // so does what is too short for its ramp, or runs along a wall
        const ramps =
          beside === undefined &&
          (stroke.segs[0]!.kind === 'arc' ||
            (cover.walls !== undefined &&
              (stroke.segs.length > 1 || segLength(stroke.segs[0]!) < MIN_RAMP_SPAN)))
        enterRow(
          b,
          from,
          segPoint(stroke.segs[0]!, 1),
          ramps ? top : z,
          top,
          beside !== undefined,
          cutting,
          { ...heights, retractHeight: down },
        )
        if (ramps && top - z > EPSILON) cut = rampAlong(b, stroke, top, z, cutting.feedRate)
        if (beside !== undefined) b.line(at(start, z), cutting.feedRate, 'cut')
      }
      for (const s of flat(cut, z)) b.seg(s, cutting.feedRate, 'cut')
    })
  }
  const end = b.position
  if (end !== undefined) {
    b.rapid([end[0], end[1], heights.retractHeight], 'retract')
    b.rapid([end[0], end[1], heights.clearanceHeight], 'retract')
  }
  return Ok(toolpath(input, b.build()))
}

/** `steps.step()` before every set; the contour along what stands (FP6) is the last one. */
export function generateCover(
  input: CoverInput,
  cover: FacingCover,
  port: () => AppResult<Region2dPort>,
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
  const sets = coverSets(cover, stepover)
  const { walls } = cover
  if (walls === undefined) return coverMoves(input, cover, sets, link, steps)
  return port().andThen((p) => {
    const cw = input.strategy.direction === 'conventional'
    const contours = wallContours(p, walls, input.tool.diameter / 2, cw)
    return coverMoves(input, cover, [...sets, contours], link, steps)
  })
}
