/**
 * A program's laser stretches as the steps before **Start laser** need them (DF234 LZ4): where the
 * marks are, the first mark, its focus height and the travel height, all in work coordinates (mm)
 * read from the program text; the stretch with its focus moved; the test fire's lines. Headless:
 * the machine host moves and fires. Doc: docs/modes/run-laser.md#laser-steps
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { initialParserState, parseBlock, type ParserState } from './grbl/emulator/gcode'
import { headChanges, parseFocusComment, type FocusStickout } from '../post/grbl/head-change'
import { normalize } from './gcode-file'
import { boundingRect, OUTLINE_TRACE } from './outline-trace'
import { REPLY_MARGIN_MS } from './travel-time'
import { maxOf, minOf } from '../../shared/long-arrays'

type XY = readonly [number, number]
type Vec3 = readonly [number, number, number]

/** How far below the planned focus **Focus here** may go: the way checks keep 2 mm. */
export const FOCUS_DROP_MM = 1.5
/** The test fire's cross (mm) and its longest burn. */
export const TEST_FIRE = { size: 2, maxSeconds: 10 } as const
const EPS = 1e-6

export interface LaserStretch {
  /** The head change it starts at. */
  readonly n: number
  /** Index of its first line (after the marker) and of the line after its last one. */
  readonly from: number
  readonly to: number
  /** The first stroke that burns: its start, `S` and feed (mm/min). */
  readonly first?: { readonly at: XY; readonly s: number; readonly feed: number }
  /** The rectangle of the strokes; undefined when the program does not say both X and Y. */
  readonly rect?: readonly XY[]
  /** The first stroke's height and the stretch's highest: undefined when it says no such two. */
  readonly focusZ?: number
  readonly travelZ?: number
  /** The lowest and the highest stroke height. */
  readonly lowZ?: number
  readonly highZ?: number
  /** The stickout its heights count on, when the program says it (the plan's do). */
  readonly planned?: FocusStickout
  /** The modal state at the marker, for the lines after a test fire. */
  readonly metric: boolean
  readonly feed: number
}

/**
 * The way of **Frame** and of **Focus check** (machine mm): up, X and Y at the higher of here and the
 * travel height, only then down; Frame goes around the corners and ends where it began, Focus check
 * goes down over the first mark. One way for the run's step and for the Laser tab's
 * (docs/modes/run-laser.md#frame-and-focus-check-before-a-run), so both go around the same marks.
 * Undefined: the stretch does not say enough.
 */
export function laserWay(
  step: 'frame' | 'focus',
  stretch: {
    readonly rect?: readonly XY[] | undefined
    /** Where the first mark starts. */
    readonly first?: XY | undefined
    readonly focusZ?: number | undefined
    readonly travelZ?: number | undefined
  },
  here: Vec3,
  wco: Vec3,
  focusShift = 0,
): Vec3[] | undefined {
  const { first, rect, focusZ, travelZ } = stretch
  // an external file without a travel height is framed at the height the machine is at
  const z = travelZ === undefined ? here[2] : travelZ + wco[2]
  const over = (xy: XY, h: number): Vec3 => [xy[0] + wco[0], xy[1] + wco[1], h]
  if (rect === undefined || rect.length === 0) return undefined
  if (step === 'focus' && (first === undefined || focusZ === undefined)) return undefined
  const way =
    step === 'frame'
      ? [...rect, rect[0]!].map((p) => over(p, z))
      : [over(first!, z), over(first!, focusZ! + focusShift + wco[2])]
  const start = way[0]!
  const high = Math.max(here[2], z)
  return [[here[0], here[1], high], [start[0], start[1], high], ...way]
}

/** `way` from `here` without the points where the machine stands already. */
export function movesOf(way: readonly Vec3[], here: Vec3): Vec3[] {
  let at = here
  return way.filter((to) => {
    if (to.every((v, i) => Math.abs(v - at[i]!) < 1e-3)) return false
    at = to
    return true
  })
}

/** Words that would move a stretch out of the frame the steps read it in. */
const FOREIGN = /G0*(18|19|10|28|30|43\.1|5[3-9](?:\.\d)?|9[12])(?![0-9.])/
const codeOf = (line: string): string => normalize(line).toUpperCase()
/** `G54` is the frame every program runs in; `G91.1` only says how arcs read. */
const foreignWord = (code: string): string | undefined =>
  FOREIGN.exec(code.replace(/G0*54(?![0-9.])/g, ''))?.[0]

/** Every laser stretch; `run.program` (rule `laserStretch`) for one the steps could misplace. */
export function laserStretches(
  lines: readonly string[],
  where = 'laserStretches',
): AppResult<readonly LaserStretch[]> {
  const heads = headChanges(lines, where)
  if (heads.isErr()) return heads.map(() => [])
  const changes = heads.unwrap()
  const starts = changes.filter((c) => c.to === 'laser')
  if (starts.length === 0) return Ok([])
  const out: LaserStretch[] = []
  /** Axes whose work position the program itself has said. */
  const known = [false, false, false]
  let state = initialParserState([0, 0, 0], [0, 0, 0])
  let line = 0
  /** One line; its feed moves with the height and the axes known at each. */
  const read = (
    i: number,
    each?: (from: XY, to: XY, z: number, feed: number, modes: ParserState) => void,
  ): void => {
    const code = codeOf(lines[i] ?? '')
    if (code === '' || code.startsWith('$')) return
    const parsed = parseBlock(code, state, { arcTolerance: OUTLINE_TRACE.arcTolerance })
    if (parsed.isErr()) return
    const block = parsed.unwrap()
    const away = foreignWord(code) !== undefined
    if (away) known.fill(false)
    else if (block.state.absolute)
      for (const [k, a] of (['X', 'Y', 'Z'] as const).entries())
        if (code.includes(a)) known[k] = true
    let at = state.position
    for (const a of block.actions) {
      if (a.kind !== 'move') continue
      if (!a.rapid)
        each?.([at[0], at[1]], [a.target[0], a.target[1]], a.target[2], a.feed, block.state)
      at = a.target
    }
    state = block.state
  }
  for (const change of starts) {
    const from = change.line
    const to = (changes.find((c) => c.line > change.line)?.line ?? lines.length + 1) - 1
    for (; line < from; line++) read(line)
    const { metric, feed } = state
    for (let i = from; i < to; i++) {
      const bad = foreignWord(codeOf(lines[i] ?? ''))
      if (bad === undefined) continue
      const message = `line ${i + 1}: ${bad} in a laser stretch: its marks cannot be framed`
      return fail('run.program', message, {
        where,
        issues: [{ path: ['lines', i], rule: 'laserStretch', message, params: { line: i + 1 } }],
      })
    }
    const points: XY[] = []
    const heights: number[] = []
    let first: LaserStretch['first']
    let placed = true
    /** A mark before the stretch says a height: Focus here could not move it with the others. */
    let inherited = false
    let said = false
    let travel = -Infinity
    for (; line < to; line++) {
      said ||= codeOf(lines[line] ?? '').includes('Z')
      read(line, (a, b, z, f, modes) => {
        const s = modes.spindleSpeed
        if (modes.spindle === 'off' || !(s > 0)) return
        if (known[0] !== true || known[1] !== true) placed = false
        if (known[2] === true) heights.push(z)
        if (!said) inherited = true
        points.push(a, b)
        first ??= { at: a, s, feed: f }
      })
      if (known[2] === true) travel = Math.max(travel, state.position[2])
    }
    const high = maxOf(heights)
    let planned: FocusStickout | undefined
    for (let i = from; i < to; i++) planned ??= parseFocusComment(lines[i] ?? '')
    out.push({
      n: change.n,
      from,
      to,
      metric,
      feed,
      ...(first === undefined ? {} : { first }),
      ...(planned === undefined ? {} : { planned }),
      ...(placed && points.length > 0 ? { rect: boundingRect(points) } : {}),
      ...(!inherited && heights.length > 0 && travel > high + EPS
        ? { focusZ: heights[0]!, travelZ: travel, lowZ: minOf(heights), highZ: high }
        : {}),
    })
  }
  return Ok(out)
}

/** A height as `parseBlock` reads it, in a line without spaces and comments. */
const HEIGHT = /Z([+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+))(?![0-9.])/

/**
 * The stretch's lines with every height below its travel height moved by `dz` (mm): all of them or,
 * with one that cannot be read, none (`run.program`, rule `laserFocus`). A moved line is written as
 * GRBL reads it, without its spaces and comments, so a Z in a comment is never taken for the
 * height. `lines` are the program's own, never already moved ones, so a second focus does not add
 * to the first.
 */
export function focusedLines(
  lines: readonly string[],
  stretch: LaserStretch,
  dz: number,
): AppResult<string[]> {
  const { travelZ } = stretch
  let { metric } = stretch
  const out: string[] = []
  for (let i = stretch.from; i < stretch.to; i++) {
    const raw = lines[i] ?? ''
    const code = codeOf(raw)
    if (/G0*20(?![0-9.])/.test(code)) metric = false
    else if (/G0*21(?![0-9.])/.test(code)) metric = true
    if (travelZ === undefined || dz === 0 || !code.includes('Z')) {
      out.push(raw)
      continue
    }
    const unit = metric ? 1 : 25.4
    const z = Number(HEIGHT.exec(code)?.[1]) * unit
    if (!Number.isFinite(z) || code.split('Z').length !== 2) {
      const message = `line ${i + 1}: its Z cannot be read: the focus was not moved`
      return fail('run.program', message, {
        where: 'focusedLines',
        issues: [{ path: ['lines', i], rule: 'laserFocus', message, params: { line: i + 1 } }],
      })
    }
    out.push(
      z > travelZ - 1e-3
        ? raw
        : code.replace(HEIGHT, `Z${Number(((z + dz) / unit).toFixed(metric ? 3 : 4))}`),
    )
  }
  return Ok(out)
}

/** Why a focus height is refused: the range `Focus here` takes, as a shift of the stretch (mm). */
export function focusRange(stretch: LaserStretch): { min: number; max: number } | undefined {
  const { travelZ, highZ } = stretch
  if (travelZ === undefined || highZ === undefined) return undefined
  return { min: -FOCUS_DROP_MM, max: travelZ - highZ }
}

/**
 * The seconds the cross burns at `feed` (mm/min) and the feed override (percent): GRBL scales the
 * strokes by it (DF1227). Above 100 is not counted on.
 */
export const testFireSeconds = (feed: number, override = 100): number =>
  (2 * TEST_FIRE.size * 60 * 100) / (feed * Math.min(100, override))

/**
 * DF1220: the reply limit of a test fire's lines (ms), all sent at once: `M5` is answered after the
 * last stroke, and the strokes run at the feed override (percent).
 * A shorter one would close the connection with the beam on.
 */
export const testFireLimitMs = (feed: number, override = 100): number =>
  testFireSeconds(feed, override) * 1000 + REPLY_MARGIN_MS

/**
 * The test fire: a cross around the spot the machine stands at, relative and in mm, each stroke
 * with its own `S`, every link dark, `M5 S0` before the program's own modes come back.
 */
export function testFireLines(stretch: LaserStretch): string[] {
  const { first, metric, feed } = stretch
  if (first === undefined) return []
  const h = TEST_FIRE.size / 2
  const d = TEST_FIRE.size
  const num = (v: number) => String(Number(v.toFixed(3)))
  const back = metric ? feed : feed / 25.4
  return [
    'G91G21G94',
    'M4S0',
    `G0X-${h}`,
    `G1X${d}F${num(first.feed)}S${num(first.s)}`,
    `G0X-${h}Y-${h}S0`,
    `G1Y${d}S${num(first.s)}`,
    `G0Y-${h}S0`,
    'M5S0',
    `${metric ? 'G21' : 'G20'}G90${back > 0 ? `F${num(back)}` : ''}`,
  ]
}
