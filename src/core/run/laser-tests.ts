/**
 * The laser's calibration tests (DF234 LZ5): what the machine positions of the tool tip and of the
 * beam on one mark say about the laser (`laserOffset`, `focusHeight`), and the programs of the
 * Offset, Focus and Grid tests and of the Laser tab's session, in work coordinates, from the place the tool tip stands at. The
 * beam burns only in feed moves at a constant Z; every other move is a dark rapid. Pure, headless.
 * Doc: docs/modes/run-laser-calibration.md
 */
import { z } from 'zod'
import type { Issue } from '../../shared/errors/app-error'
import { fail, Ok, type AppResult } from '../../shared/result'
import type { Laser } from '../library/laser'
import { LASER_PASSES_MAX } from '../library/laser.dto'
import { TOOL_OUT_PAUSE } from '../post/export'
import { focusComment, headChangeLine } from '../post/grbl/head-change'
import { postGrblLines } from '../post/grbl/post'
import type { Block } from '../post/program'
import type { Vec3 } from '../toolpath/model'
import type { LaserJobKind } from './laser-switch'

type XY = readonly [number, number]

/** Readings outside these are mistakes, not lasers (mm). */
export const OFFSET_RANGE = { min: 5, max: 300 } as const
export const FOCUS_MAX = 300
export const STICKOUT_MAX = 200
/** Kept between a head's lowest point and the surface (mm), as the way checks of LZ4. */
export const TEST_MARGIN = 2

export const FOCUS_TEST = {
  lines: 9,
  step: 0.5,
  gap: 2,
  length: 10,
  middle: 15,
  front: 20,
} as const
export const GRID = {
  cell: 5,
  gap: 2,
  steps: 5,
  maxSteps: 8,
  /** The strokes that count the columns and rows, and their distance from the cells. */
  tick: 2,
  tickGap: 1,
  tickStep: 0.6,
  maxStrokes: 40_000,
  maxSeconds: 2 * 3600,
} as const

const round = (v: number, digits = 3): number => Number(v.toFixed(digits)) || 0

// ── What the readings say ─────────────────────────────────────────────────────────────────

function outOfRange(
  rule: string,
  message: string,
  params: Record<string, number>,
): AppResult<never> {
  return fail('run.state', message, {
    where: 'laserReading',
    data: { state: 'Idle', ...params },
    issues: [{ path: [], rule, message, params }],
  })
}

/**
 * `laser.offset` (beam axis − spindle axis, machine X/Y) from the machine positions with the tool
 * tip and with the beam on the same mark: the beam is at `beam + offset` and the tip at `tip`.
 */
export function laserOffset(tip: XY | Vec3, beam: XY | Vec3): AppResult<{ x: number; y: number }> {
  const x = round(tip[0] - beam[0])
  const y = round(tip[1] - beam[1])
  const { min, max } = OFFSET_RANGE
  if (!(Math.hypot(x, y) >= min) || Math.abs(x) > max || Math.abs(y) > max)
    return outOfRange(
      'offsetRange',
      `the beam would be X ${x} Y ${y} mm from the spindle: jog the beam onto the mark the tool tip stood on`,
      { x, y, min, max },
    )
  return Ok({ x, y })
}

/**
 * `laser.focusBelowNose` from the machine Z with the tip on a surface, the one with the beam in
 * focus on it, and the tool's stickout (mm).
 */
export function focusHeight(tipZ: number, focusZ: number, stickout: number): AppResult<number> {
  if (!(stickout > 0 && stickout <= STICKOUT_MAX))
    return outOfRange('stickout', `the stickout must be over 0 and at most ${STICKOUT_MAX} mm`, {
      stickout,
    })
  const f = round(focusZ - tipZ + stickout)
  if (!(Math.abs(f) <= FOCUS_MAX))
    return outOfRange('focusRange', `the focus would be ${f} mm below the spindle nose`, { f })
  return Ok(f)
}

// ── The programs ──────────────────────────────────────────────────────────────────────────

const Length = z.number().finite().positive().max(1000)
const Share = z.number().finite().positive().max(1)
const Speed = z.number().finite().positive().max(1_000_000)
const Steps = z.number().int().min(1).max(GRID.maxSteps)
const Common = {
  /** The stop that asks for the tool out before the laser. */
  toolOut: z.boolean().default(false),
}

export const LaserTestSpecSchema = z.discriminatedUnion('test', [
  z.object({ test: z.literal('offset'), ...Common }),
  z.object({
    test: z.literal('focus'),
    ...Common,
    stickout: Length.max(STICKOUT_MAX),
    power: Share,
    speed: Speed,
    /** Z between two lines, mm. */
    step: z.number().min(0.05).max(2).default(FOCUS_TEST.step),
  }),
  z.object({
    test: z.literal('grid'),
    ...Common,
    stickout: Length.max(STICKOUT_MAX),
    power: z.object({ from: Share, to: Share, steps: Steps }),
    speed: z.object({ from: Speed, to: Speed, steps: Steps }),
    cell: z.number().min(3).max(20).default(GRID.cell),
    interval: z.number().min(0.01).max(1),
    passes: z.number().int().min(1).max(LASER_PASSES_MAX).default(1),
  }),
  // DF1230: the Laser tab's session (docs/modes/run-laser.md#the-laser-tab)
  z.object({ test: z.literal('fire') }),
])
export type LaserTestSpec = z.output<typeof LaserTestSpecSchema>
export type LaserTestInput = z.input<typeof LaserTestSpecSchema>

export interface LaserTestContext {
  readonly generator: string
  readonly laser: Laser
  readonly spindleControl: 'gcode' | 'manual'
  /** The tool tip now, work coordinates (mm): the area's front left corner, on the surface. */
  readonly tip: Vec3
  /** The machine's top in work coordinates (mm). */
  readonly topZ: number
  /** The lower of the X and Y limits: mm/min and mm/s². */
  readonly maxFeed: number
  readonly acceleration: number
}

export interface LaserCell {
  /** 0-based: left to right, front to back. */
  readonly column: number
  readonly row: number
  readonly power: number
  readonly speed: number
  /** The speed its strokes reach, when that is lower. */
  readonly reached?: number
}
export interface FocusLine {
  /** 0-based, front to back. */
  readonly index: number
  /** What the laser's `focusBelowNose` is when this line is the thinnest (mm). */
  readonly focusBelowNose: number
}

/** What stands over the test while it burns, work coordinates (mm): for the way checks. */
export interface LaserTestReach {
  /** The area the beam marks, from the tip's place. */
  readonly area: { readonly x: XY; readonly y: XY }
  /** The lowest the nose, the tool tip and the module's nozzle come. */
  readonly noseZ: number
  readonly tipZ: number
  readonly nozzleZ?: number
}

export interface LaserTestProgram {
  readonly test: LaserJobKind
  readonly lines: readonly string[]
  readonly seconds: number
  /** Absent for the Offset test and a session: their programs mark nothing. */
  readonly reach?: LaserTestReach
  readonly cells?: readonly LaserCell[]
  readonly focusLines?: readonly FocusLine[]
}

/** The steps of a range, both ends included; one step: its start. */
export function steps(range: { from: number; to: number; steps: number }): number[] {
  const { from, to, steps: n } = range
  return Array.from({ length: n }, (_, i) => (n === 1 ? from : from + ((to - from) * i) / (n - 1)))
}

interface Stroke {
  readonly from: XY
  readonly to: XY
  readonly z: number
  readonly s: number
  readonly feed: number
  readonly label?: string
}

/** A stroke's time (s) and the speed it reaches, from standstill to standstill. */
function strokeTime(length: number, feed: number, a: number): { seconds: number; reached: number } {
  const v = feed / 60
  if ((v * v) / a >= length)
    return { seconds: 2 * Math.sqrt(length / a), reached: Math.sqrt(length * a) * 60 }
  return { seconds: length / v + v / a, reached: feed }
}

/**
 * The session's program (DF1230): the change to the laser and the end, no move. It ends in the
 * laser head, so the sender switches back at its end; not the post's, which raises Z at a change.
 */
function sessionProgram({ laser, generator }: LaserTestContext): LaserTestProgram {
  const lines = [
    '(Program: Laser test fire)',
    `(Generator: ${generator.replace(/[()]/g, '')})`,
    'G90 G94 G17 G21',
    'G54',
    'M5',
    headChangeLine({ n: 1, to: 'laser', name: laser.name }),
    'M5',
    'M30',
  ]
  return { test: 'fire', lines, seconds: 0 }
}

/** The program of a test; refused (`input.malformed`) with every bound it breaks. */
export function laserTestProgram(
  spec: LaserTestSpec,
  ctx: LaserTestContext,
): AppResult<LaserTestProgram> {
  const where = 'laserTestProgram'
  const { laser, tip, topZ } = ctx
  if (spec.test === 'fire') return Ok(sessionProgram(ctx))
  const issues: Issue[] = []
  const bad = (path: string[], rule: string, message: string, params = {}) =>
    issues.push({ path, rule, message, params })
  const refuse = () =>
    fail('input.malformed', issues[0]?.message ?? 'the laser test cannot run', { where, issues })
  const blocks: Block[] = []
  if (spec.toolOut) blocks.push({ kind: 'pause', text: TOOL_OUT_PAUSE })
  blocks.push({ kind: 'head', head: 'laser', n: 1, name: laser.name, z: topZ })
  const posted = (title: string): AppResult<readonly string[]> =>
    postGrblLines(
      {
        name: `Laser ${title} test`,
        setupName: 'Run mode laser calibration',
        units: 'mm',
        spindleControl: ctx.spindleControl,
        clearanceZ: topZ,
        blocks: [...blocks, { kind: 'head', head: 'spindle', n: 2, z: topZ }],
      },
      { generator: ctx.generator },
    )
  if (spec.test === 'offset')
    return posted('offset').map((lines) => ({ test: spec.test, lines, seconds: 0 }))

  if (laser.offset.isNone() || laser.focusBelowNose.isNone()) {
    bad([], 'unmeasured', `run the Offset test first: the beam of ${laser.name} was never measured`)
    return refuse()
  }
  const off = laser.offset.unwrap()
  const nose = laser.focusBelowNose.unwrap().canonical
  const maxS = laser.control.maxS.canonical
  const minS = Math.max(1, laser.control.minS.canonical)
  const power = (path: string[], share: number): number => {
    const s = Math.round(share * maxS)
    if (s < minS || s > maxS)
      bad(path, 'laserRange', `${round(share * 100, 1)} % is S${s}, outside S${minS} to S${maxS}`, {
        s,
        minS,
        maxS,
      })
    return s
  }
  const speed = (path: string[], v: number): number => {
    if (v > ctx.maxFeed + 1e-6)
      bad(path, 'laserSpeed', `${round(v, 1)} mm/min is over the machine's ${ctx.maxFeed} mm/min`, {
        max: ctx.maxFeed,
      })
    return v
  }
  const surface = tip[2]
  const focusZ = surface + nose - spec.stickout
  const strokes: Stroke[] = []
  let cells: LaserCell[] | undefined
  let focusLines: FocusLine[] | undefined
  let low = focusZ
  if (spec.test === 'focus') {
    const { lines: n, gap, length, middle, front } = FOCUS_TEST
    const s = power(['power'], spec.power)
    const feed = speed(['speed'], spec.speed)
    focusLines = []
    for (let i = 0; i < n; i++) {
      const shift = (i - (n - 1) / 2) * spec.step
      const y = i * gap
      const l = i === 0 ? front : i === (n - 1) / 2 ? middle : length
      strokes.push({ from: [0, y], to: [l, y], z: focusZ + shift, s, feed })
      focusLines.push({ index: i, focusBelowNose: round(nose + shift) })
    }
    low = focusZ - ((n - 1) / 2) * spec.step
  } else {
    if (!(spec.power.from <= spec.power.to)) bad(['power'], 'order', 'the power must rise')
    if (!(spec.speed.from <= spec.speed.to)) bad(['speed'], 'order', 'the speed must rise')
    const powers = steps(spec.power)
    const speeds = steps(spec.speed)
    const ss = powers.map((p, i) => power(['power', i === 0 ? 'from' : 'to'], p))
    speeds.forEach((v, i) => speed(['speed', i === 0 ? 'from' : 'to'], v))
    const { gap, tick, tickGap } = GRID
    const { cell, interval } = spec
    const origin = tick + tickGap
    const at = (i: number) => origin + i * (cell + gap)
    const n = Math.floor(cell / interval + 1e-9) + 1
    if (n * ss.length * speeds.length * spec.passes > GRID.maxStrokes) {
      bad(['interval'], 'tooManyLines', 'too many lines: a wider line interval or fewer cells', {
        max: GRID.maxStrokes,
      })
      return refuse()
    }
    // the counts first, as dark as the grid gets
    const mark = { z: focusZ, s: Math.max(...ss), feed: Math.min(...speeds) }
    const spread = (count: number) =>
      Math.min(GRID.tickStep, count < 2 ? GRID.tickStep : (cell - 0.5) / (count - 1))
    ss.forEach((_, i) => {
      for (let k = 0; k <= i; k++) {
        const u = at(i) + k * spread(ss.length)
        strokes.push({ from: [u, 0], to: [u, tick], ...mark })
      }
    })
    speeds.forEach((_, j) => {
      for (let k = 0; k <= j; k++) {
        const v = at(j) + k * spread(speeds.length)
        strokes.push({ from: [0, v], to: [tick, v], ...mark })
      }
    })
    const planned = speeds.flatMap((v, row) =>
      powers.map((p, column) => {
        const { reached } = strokeTime(cell, v, ctx.acceleration)
        return {
          column,
          row,
          power: round(p, 4),
          speed: round(v, 1),
          ...(reached < v - 1 ? { reached: Math.floor(reached) } : {}),
        }
      }),
    )
    cells = planned
    for (const c of [...planned].sort((a, b) => a.power / a.speed - b.power / b.speed)) {
      const [u, w] = [at(c.column), at(c.row)]
      for (let pass = 0; pass < spec.passes; pass++)
        for (let k = 0; k < n; k++) {
          const v = w + k * interval
          const [a, b] = k % 2 === 0 ? [u, u + cell] : [u + cell, u]
          strokes.push({
            from: [a, v],
            to: [b, v],
            z: focusZ,
            s: ss[c.column]!,
            feed: c.speed,
            ...(pass === 0 && k === 0
              ? {
                  label: `Cell ${c.column + 1}-${c.row + 1}: ${round(c.power * 100, 1)}%, ${c.speed} mm/min`,
                }
              : {}),
          })
        }
    }
  }
  const tipZ = low
  const margin = surface + TEST_MARGIN - 1e-9
  if (!spec.toolOut && tipZ < margin) {
    const longest = Math.floor((spec.stickout - (margin - tipZ)) * 10) / 10
    bad(
      ['toolOut'],
      'toolInTheWay',
      `the tool would come ${round(tipZ - surface, 2)} mm from the surface beside the laser: take it out${longest > 0 ? `, or use a stickout of ${longest} mm at most` : ''}`,
      { tipZ: round(tipZ - surface, 2), longest },
    )
  }
  const noseZ = low + spec.stickout
  const nozzleZ = laser.focusDistance.mapOr<number | undefined>(
    undefined,
    (d) => surface + d.canonical - (focusZ - low),
  )
  if (noseZ < margin || (nozzleZ !== undefined && nozzleZ < margin))
    bad(['stickout'], 'headInTheWay', 'the head would touch the surface: check the focus height')
  if (!(topZ > Math.max(...strokes.map((s) => s.z)) + TEST_MARGIN))
    bad([], 'noHeadroom', 'the focus is above the machine’s top: the test piece lies too high')
  if (issues.length > 0) return refuse()

  // where the spindle goes so that the beam is at (u, v) from the tip's place
  const x = (u: number) => tip[0] + u - off.x.canonical
  const y = (v: number) => tip[1] + v - off.y.canonical
  const rapid = (to: Vec3, role: 'traverse' | 'approach' | 'retract') =>
    blocks.push({ kind: 'rapid', to, role, op: 0 })
  blocks.push({
    kind: 'comment',
    text: focusComment({ stickout: spec.stickout, tool: 'the tool in the spindle' }),
  })
  let seconds = 0
  let here: XY | undefined
  for (const s of strokes) {
    const from: Vec3 = [x(s.from[0]), y(s.from[1]), s.z]
    if (here === undefined) {
      rapid([from[0], from[1], topZ], 'traverse')
      rapid(from, 'approach')
    } else {
      rapid(from, 'traverse')
      const d = Math.hypot(s.from[0] - here[0], s.from[1] - here[1])
      seconds += strokeTime(d, ctx.maxFeed, ctx.acceleration).seconds
    }
    // after the dark rapid, so its line stands at S0
    if (s.label !== undefined) blocks.push({ kind: 'comment', text: s.label })
    blocks.push({
      kind: 'feed',
      to: [x(s.to[0]), y(s.to[1]), s.z],
      feed: s.feed,
      power: s.s,
      role: 'cut',
      op: 0,
    })
    const length = Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])
    seconds += strokeTime(length, s.feed, ctx.acceleration).seconds
    here = s.to
  }
  const last = strokes.at(-1)!
  rapid([x(last.to[0]), y(last.to[1]), topZ], 'retract')
  if (seconds > GRID.maxSeconds) {
    bad(
      ['speed', 'from'],
      'tooLong',
      `it would burn ${Math.round(seconds / 60)} min: fewer lines or faster`,
    )
    return refuse()
  }
  const us = strokes.flatMap((s) => [s.from[0], s.to[0]])
  const vs = strokes.flatMap((s) => [s.from[1], s.to[1]])
  return posted(spec.test).map((lines) => ({
    test: spec.test,
    lines,
    seconds,
    reach: {
      area: {
        x: span(tip[0], us),
        y: span(tip[1], vs),
      },
      noseZ,
      tipZ,
      ...(nozzleZ === undefined ? {} : { nozzleZ }),
    },
    ...(cells === undefined ? {} : { cells }),
    ...(focusLines === undefined ? {} : { focusLines }),
  }))
}

/** The smallest and the largest from `at` on (a spread of thousands of strokes would overflow). */
const span = (at: number, vs: readonly number[]): XY => [
  at + vs.reduce((a, b) => Math.min(a, b), Infinity),
  at + vs.reduce((a, b) => Math.max(a, b), -Infinity),
]
