/**
 * The air pass of an external gCode file (docs/modes/run-air-pass.md#files-ap2): the prepared
 * file's lines with every absolute Z raised by the lift and the spindle and coolant off. Pure.
 *
 * Line for line: the lifted program numbers its lines as the file's, so sections, tool changes and
 * a start at a line mean the same in both. Both programs are read with the controller's own parser
 * as they go; what cannot be shown to stay above the stock is refused with its line
 * (`run.airPass`), never passed through.
 */
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import {
  airPassGap,
  chooseLift,
  liftFits,
  liftStep,
  type AirPassOptions,
  type AirPassSummary,
} from '../post/air-pass'
import { DEFAULT_ARC_TOLERANCE } from './executing'
import {
  codeWords,
  isMarkerPause,
  MAX_FILE_LINE,
  splitLine,
  type CodeWord,
  type PreparedGcodeFile,
} from './gcode-file'
import { initialParserState, parseBlock, type ParserState } from './grbl/emulator/gcode'
import { zeroLevelAt } from './grbl/sender'
import { markerOf } from './recovery'

type V3 = readonly [number, number, number]

const MM_PER_INCH = 25.4
const EPS = 1e-6
/** The header lines of a tilted setup (GrblPost: `Tilt:`, `planeZero`) and the end of the header. */
const TILTED = /^\(Tilt: .* deg about the /
const PLANE_ZERO = /^\(Z0 on the plane: ([\d.]+) (mm|in) below the stock's highest point\)/
const RAW_STOCK = /^\(Raw stock: ([\d.]+) (mm|in) above the plane\)/
const MARKER_LINE = /^\(DFYOM TOOL CHANGE /
/** How far a position carried by relative moves may be off the lift (mm): rounding only. */
const CARRIED = 0.01

export interface AirPassFileOptions extends AirPassOptions {
  /**
   * The stock's highest point above the zero of a tool zeroed on the stock top (mm); absent: what
   * the file says of a tilted setup (`fileStockTop`), else 0.
   */
  readonly stockTop?: number | undefined
}

/** A tool change that waits, and what the moves after it need (checked at Continue). */
export interface AirPassWait {
  /** 1-based line of its marker. */
  readonly line: number
  /** The highest Z up to the next one, above the new tool's zero (mm). */
  readonly top: number
  /** The moves start across at the height the tool then has: at least this (mm above its zero). */
  readonly start?: number
  /** The lowest `G53` Z up to the next one (machine, mm) and how high it must stay over the zero. */
  readonly machineLow?: { readonly z: number; readonly above: number }
}

export interface AirPassFile {
  readonly lines: readonly string[]
  /** 1-based lines whose Z was raised (the gCode panel marks them). */
  readonly lifted: readonly number[]
  readonly summary: AirPassSummary
  readonly stockTop: number
  /** Nothing goes lower than this (mm above the zero of a tool zeroed on the stock top). */
  readonly floor: number
  readonly waits: readonly AirPassWait[]
}

const refuse = (rule: string, line: number, message: string, params: object = {}) =>
  fail('run.airPass', `Line ${line}: ${message}`, {
    where: 'airPassFile',
    data: { line },
    issues: [
      {
        path: ['file', line],
        rule,
        message: `Line ${line}: ${message}`,
        params: { line, ...params },
      },
    ],
  })

/** One code line of the file, read before and (on the second reading) after its Z was raised. */
interface Reading {
  readonly words: readonly CodeWord[]
  readonly g53: boolean
  readonly has: (letter: string) => boolean
}

const readingOf = (code: string): Reading | undefined => {
  const words = codeWords(code)
  if (words === undefined) return undefined
  return {
    words,
    g53: words.some((w) => w.letter === 'G' && w.value === 53),
    has: (letter) => words.some((w) => w.letter === letter),
  }
}

const isSpindle = (w: CodeWord): boolean => w.letter === 'M' && w.value >= 3 && w.value <= 5
const isCoolant = (w: CodeWord): boolean => w.letter === 'M' && w.value >= 7 && w.value <= 9
const isPause = (w: CodeWord): boolean => w.letter === 'M' && w.value === 0

const parse = (code: string, state: ParserState) =>
  parseBlock(code, state, { arcTolerance: DEFAULT_ARC_TOLERANCE })

/**
 * DF1557: the level of the surface each line's Z0 lies on (mm, ≤ 0; 0: the stock top), from the
 * file's `Z0 for tool` lines: set at each tool change that waits, and by the tool the file starts
 * with. All 0 without such lines (docs/modes/run-air-pass.md#zeros-on-other-surfaces-df1557).
 */
export function zeroLevels(lines: readonly string[]): readonly number[] {
  let level = 0
  let first = true
  return lines.map((raw, i) => {
    const marker = markerOf(lines[i - 1] ?? '', raw)
    if (marker !== undefined) {
      if (first || marker.pauses) level = zeroLevelAt({ lines }, i)
      first = false
    }
    return level
  })
}

/**
 * How far the stock reaches above the setup's Z0 by the file's header (mm): 0 but for a tilted
 * setup, whose Z0 is on the plane with stock above it. The whole stock's height where the file says
 * it: the one earlier cuts left is a lower bound, for setting Z0. Undefined: tilted, and the file does not say
 * how far (docs/modes/run-air-pass.md#zeros-on-other-surfaces-df1557).
 */
export function fileStockTop(lines: readonly string[]): number | undefined {
  const mm = (said: RegExpExecArray) => Number(said[1]) * (said[2] === 'in' ? MM_PER_INCH : 1)
  let tilted = false
  let left: number | undefined
  for (const l of lines) {
    const raw = RAW_STOCK.exec(l)
    if (raw !== null) return mm(raw)
    const said = PLANE_ZERO.exec(l)
    if (said !== null) left = mm(said)
    if (TILTED.test(l)) tilted = true
    if (MARKER_LINE.test(l)) break
  }
  return left ?? (tilted ? undefined : 0)
}

/** The deepest point the file reaches by its own absolute Z (mm above the stock top's zero). */
function deepestOf(file: PreparedGcodeFile, levels: readonly number[]): number | undefined {
  let state = initialParserState([0, 0, 0], [0, 0, 0])
  let known = false
  let deepest = Infinity
  const waits = new Set(file.toolChanges.map((t) => t.line + 1))
  file.lines.forEach((raw, i) => {
    if (waits.has(i + 1)) known = false
    const code = splitLine(raw).code
    const r = readingOf(code)
    if (code === '' || r === undefined) return
    const parsed = parse(code, state)
    if (parsed.isErr()) return
    const block = parsed.unwrap()
    if (r.has('Z')) known = r.g53 ? false : known || block.state.absolute
    if (!r.g53 && known)
      for (const a of block.actions)
        if (a.kind === 'move') deepest = Math.min(deepest, a.target[2] + levels[i]!)
    state = block.state
  })
  return Number.isFinite(deepest) ? deepest : undefined
}

/**
 * Lifts `file` at the live work zero, from the machine position (mm). Refused with `run.airPass`:
 * the lift's own rules (`airPassLow`, `airPassTooLow`, `airPassNoRoom`, as for a plan), and
 * `airPassStockHeight` (a tilted setup's file that does not say how high the stock is),
 * `airPassUnits` (moves before G20/G21), `airPassRelative` (a G91 Z from a height that was not
 * raised by the lift), `airPassStart` (moves across before the tool is up), `airPassBelow` (a move
 * lower than the lifted program's deepest point, e.g. a G53 Z), `airPassLine` (too long to raise).
 */
export function liftFile(
  file: PreparedGcodeFile,
  opts: AirPassFileOptions,
  at: { readonly workZero: V3; readonly mpos: V3 },
): AppResult<AirPassFile> {
  const stockTop = opts.stockTop ?? fileStockTop(file.lines)
  if (stockTop === undefined) {
    const message =
      'the stock reaches above Z0, and the file does not say how far: enter the stock top'
    return fail('run.airPass', message, {
      where: 'airPassFile',
      issues: [{ path: ['airPass', 'stockTop'], rule: 'airPassStockHeight', message }],
    })
  }
  const levels = zeroLevels(file.lines)
  const deepest = deepestOf(file, levels) ?? stockTop
  const chosen = chooseLift(deepest, stockTop, file.units === 'inch' ? 'in' : 'mm', opts)
  if (chosen.isErr()) return Err(chosen.unwrapErr())
  const { lift } = chosen.unwrap()
  const zero = at.workZero[2]
  /** The machine top above the stock top's zero; the live zero is that of the tool it starts with. */
  const start = levels[(file.toolChanges[0]?.line ?? file.lines.length) - 1] ?? 0
  const roof = opts.ceiling === undefined ? Infinity : opts.ceiling - zero + start
  const fits = liftFits(lift, roof, deepest, stockTop)
  if (fits.isErr()) return Err(fits.unwrapErr())
  /** Nothing may go lower than this (mm above the stock top's zero). */
  const floor = stockTop + Math.min(chosen.unwrap().gap, airPassGap('mm'))

  let original = initialParserState(at.mpos, at.workZero)
  /** How much higher the tool is than the file's would be; undefined: not known. */
  let carried: number | undefined = 0
  let units = false
  let off = false
  let lowered = 0
  let atTop = false
  const out: string[] = []
  const lifted: number[] = []
  const changes = new Set(file.toolChanges.map((t) => t.line + 1))

  for (const [i, raw] of file.lines.entries()) {
    const n = i + 1
    const { code, comments } = splitLine(raw)
    if (code === '') {
      out.push(raw)
      continue
    }
    if (changes.has(n)) {
      // zeroed again by hand here, for another tool: how high it then is, is not known
      carried = undefined
      atTop = false
    }
    const r = readingOf(code)
    if (r === undefined) return refuse('airPassLine', n, 'this line cannot be read')
    if (r.words.some((w) => w.letter === 'G' && (w.value === 20 || w.value === 21))) units = true
    const before = parse(code, original)
    if (before.isErr()) return refuse('airPassLine', n, 'GRBL does not take this line')
    const was = before.unwrap()
    const moves = was.actions.some((a) => a.kind === 'move')
    if (moves && !units)
      return refuse('airPassUnits', n, 'it moves before the file sets its units (G21 or G20)')

    // --- the line as streamed
    let words: CodeWord[] = [...r.words]
    if (r.has('Z') && !r.g53) {
      if (was.state.absolute) {
        const z = was.state.position[2] - zero
        const top = roof - levels[i]!
        const to = Math.max(z, Math.min(z + lift, top))
        const under = to < z + lift - EPS
        if (under && !atTop) lowered++
        atTop = under
        const step = liftStep(was.state.metric ? 'mm' : 'in')
        const unit = was.state.metric ? 1 : MM_PER_INCH
        const value = (Math.ceil(to / step - EPS) * step) / unit
        const text = `Z${value.toFixed(was.state.metric ? 3 : 4)}`
        words = words.map((w) => (w.letter === 'Z' ? { letter: 'Z', text, value } : w))
        carried = to - z
        lifted.push(n)
      } else if (carried === undefined || Math.abs(carried - lift) > CARRIED)
        return refuse(
          'airPassRelative',
          n,
          'a relative Z move (G91) starts at a height the air pass did not raise',
        )
    }
    // off before anything moves, at the start and after every wait: a spindle started by hand
    // would otherwise keep turning
    const first = !off && !words.some(isPause)
    const spindle = first || words.some(isSpindle)
    const coolant = first || words.some(isCoolant)
    if (spindle || coolant)
      words = [
        ...(spindle ? [{ letter: 'M', text: 'M5', value: 5 }] : []),
        ...(coolant ? [{ letter: 'M', text: 'M9', value: 9 }] : []),
        ...words.filter((w) => !isSpindle(w) && !isCoolant(w)),
      ]
    if (first) off = true
    if (words.some(isPause)) off = false
    const same =
      words.length === r.words.length && words.every((w, k) => w.text === r.words[k]!.text)
    const plain = words.map((w) => w.text).join(' ')
    const noted =
      comments.length === 0 ? plain : `${plain} (${comments.join(' ').replace(/[()]/g, ' ')})`
    const line = same || isMarkerPause(raw) ? raw : noted.length <= MAX_FILE_LINE ? noted : plain
    if (line.length > MAX_FILE_LINE)
      return refuse('airPassLine', n, 'it would be longer than GRBL takes once raised')
    out.push(line)

    if (r.g53 && r.has('Z') && moves) carried = 0
    original = was.state
  }
  const surveyed = surveyAirPass(out, floor, at)
  if (surveyed.isErr()) return Err(surveyed.unwrapErr())
  return Ok({
    lines: out,
    lifted,
    stockTop,
    floor,
    summary: { ...chosen.unwrap(), lowered },
    waits: surveyed.unwrap(),
  })
}

/**
 * Where a raised program goes, line by line with the controller's own parser from the machine
 * position: what Continue must check at each tool change that waits; with `floor` (mm above the
 * stock top's zero) refused when a move goes lower or moves across lower (`airPassBelow`, `airPassStart`).
 * Also for a raised program started at a line, whose lead-in is none of the original's lines.
 */
export function surveyAirPass(
  lines: readonly string[],
  floor: number | undefined,
  at: { readonly workZero: V3; readonly mpos: V3 },
): AppResult<AirPassWait[]> {
  const zero = at.workZero[2]
  const levels = zeroLevels(lines)
  let state = initialParserState(at.mpos, at.workZero)
  /** After a tool change the new tool's height is not known until a Z is given. */
  let height = true
  const waits: { line: number; top: number; above: number; start?: number; low?: number }[] = []
  for (const [i, raw] of lines.entries()) {
    const n = i + 1
    const { code } = splitLine(raw)
    if (code === '') continue
    /** The floor above this line's zero. */
    const least = (floor ?? -Infinity) - levels[i]!
    if (markerOf(lines[i - 1] ?? '', raw)?.pauses === true) {
      // zeroed again by hand here, for another tool: its height and zero are checked at Continue
      waits.push({ line: n - 1, top: -Infinity, above: least })
      height = false
    }
    const r = readingOf(code)
    const parsed = parse(code, state)
    if (r === undefined || parsed.isErr())
      return refuse('airPassLine', n, 'GRBL does not take this line once raised')
    const now = parsed.unwrap()
    const wait = waits.at(-1)
    const across = r.has('X') || r.has('Y') || r.has('I') || r.has('J')
    if (!height && now.actions.some((a) => a.kind === 'move')) {
      if (r.has('Z')) height = true
      // lifts straight up or goes to a Z given: else across at the height it was left at
      if (across && wait !== undefined) wait.start = least
    }
    if (height) {
      let from = state.position
      for (const a of now.actions) {
        if (a.kind !== 'move') continue
        const [x, y, z] = a.target
        if (wait !== undefined && r.g53) {
          wait.low = Math.min(wait.low ?? Infinity, z)
        } else if (wait !== undefined && wait.low !== undefined && !r.has('Z')) {
          // across at a machine height: checked with it
        } else {
          const h = z - zero
          if (wait !== undefined) wait.top = Math.max(wait.top, h)
          const moved = Math.hypot(x - from[0], y - from[1]) > EPS
          if (wait === undefined && moved && from[2] - zero < least - EPS)
            return refuse(
              'airPassStart',
              n,
              `the tool moves across at Z ${mm(from[2] - zero)} mm: raise it to at least ${mm(up(least))} mm first`,
              { z: from[2] - zero, least },
            )
          if (h < least - EPS)
            return refuse(
              'airPassBelow',
              n,
              `it goes down to Z ${mm(h)} mm, under the lifted program`,
              { z: h, least },
            )
        }
        from = a.target
      }
    }
    state = now.state
  }
  return Ok(
    waits.map((w) => ({
      line: w.line,
      top: w.top,
      ...(w.start === undefined || floor === undefined ? {} : { start: w.start }),
      ...(w.low === undefined || floor === undefined
        ? {}
        : { machineLow: { z: w.low, above: w.above } }),
    })),
  )
}

const up = (v: number): number => Math.ceil(v * 100 - EPS) / 100
const mm = (v: number): string => String(Math.round(v * 100) / 100)
