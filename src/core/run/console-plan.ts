/**
 * What a gCode or jog line of the Console does on the machine as it is (hardening DF1205): GRBL's
 * own block parser from the modes (`$G`), the offsets (`$#`) and the position gives the moves, the
 * new offsets and the spindle; the named effects follow from them. Pure: the renderer shows it while
 * the user types, the host works it out again right before sending.
 * Doc: docs/modes/run-console.md#checked-twice, #classes
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import type { ConsoleEffect, WorkSystem } from './console-effect'
import type { ConsoleLine } from './console-line'
import {
  parseBlock,
  totalOffset,
  type MotionMode,
  type Move,
  type ParserState,
} from './grbl/emulator/gcode'
import type { Vec3 } from './grbl/emulator/planner'
import { errorText } from './grbl/status'
import { REPLY_MARGIN_MS, travelMs } from './travel-time'
import type { WorkOffset } from './work-offset'

const WHERE = 'console.plan'
const MM_PER_INCH = 25.4

/** The machine as the last `$G`, `$#` and status said. */
export interface ConsoleMachine {
  /** The words of `$G`. */
  readonly modes: readonly string[]
  readonly mpos: Vec3
  /** G54, and the others that are not zero, in machine coordinates. */
  readonly workZero: Vec3
  readonly workSystems?: Partial<Record<WorkSystem, Vec3>>
  readonly workOffset?: WorkOffset
  readonly homed: boolean
  readonly laserMode?: boolean
  /** `$13=1`: `$G` prints the feed in inches. */
  readonly inches?: boolean
  /** `$12`. */
  readonly arcTolerance?: number
}

export interface ConsolePlan {
  readonly effects: readonly ConsoleEffect[]
  /** Every point the line goes through (an arc in chords), machine coordinates. */
  readonly moves: readonly Move[]
  /** `G4`, seconds. */
  readonly dwell: number
  /** The spindle is turned on, or its speed changed. */
  readonly spindleOn?: { readonly turn: 'cw' | 'ccw'; readonly rpm: number }
}

/** The modes DFYOM's own lines and programs start from. */
export const RUN_MODES = ['G54', 'G17', 'G21', 'G90', 'G94'] as const
const GROUP_OF: Readonly<Record<string, (typeof RUN_MODES)[number]>> = {
  G55: 'G54',
  G56: 'G54',
  G57: 'G54',
  G58: 'G54',
  G59: 'G54',
  G18: 'G17',
  G19: 'G17',
  G20: 'G21',
  G91: 'G90',
  G93: 'G94',
}

/** The modes left behind that DFYOM would not have set, as `$G` prints them. */
export const leftoverModes = (modes: readonly string[]): string[] =>
  modes.filter((m) => GROUP_OF[m] !== undefined)

/** The coolant outputs still on (`M7`, `M8`). */
export const leftoverCoolant = (modes: readonly string[]): string[] =>
  modes.filter((m) => m === 'M7' || m === 'M8')

/** The line that puts the modes back; undefined: nothing to do. Never a motion. */
export function modesLine(modes: readonly string[]): string | undefined {
  const left = leftoverModes(modes)
  return left.length === 0 ? undefined : left.map((m) => GROUP_OF[m]!).join(' ')
}

const valueOf = (modes: readonly string[], letter: string): number => {
  const word = modes.find((m) => m.startsWith(letter))
  const v = word === undefined ? 0 : Number(word.slice(1))
  return Number.isFinite(v) ? v : 0
}

const MOTIONS: Readonly<Record<string, MotionMode>> = {
  G0: 0,
  G1: 1,
  G2: 2,
  G3: 3,
  G80: 80,
  'G38.2': 38.2,
  'G38.3': 38.3,
  'G38.4': 38.4,
  'G38.5': 38.5,
}

/** GRBL's parser state from what it reports. */
export function parserStateOf(m: ConsoleMachine): ParserState {
  const has = (w: string) => m.modes.includes(w)
  const system = m.modes.find((w) => /^G5[5-9]$/.test(w)) as WorkSystem | undefined
  return {
    motion: m.modes.map((w) => MOTIONS[w]).find((x) => x !== undefined) ?? 0,
    metric: !has('G20'),
    absolute: !has('G91'),
    feed: valueOf(m.modes, 'F') * (m.inches === true ? MM_PER_INCH : 1),
    spindle: has('M3') ? 'cw' : has('M4') ? 'ccw' : 'off',
    spindleSpeed: valueOf(m.modes, 'S'),
    tool: valueOf(m.modes, 'T'),
    position: m.mpos,
    wco: m.workZero,
    ...(has('G18') ? { plane: 18 as const } : has('G19') ? { plane: 19 as const } : {}),
    ...(system === undefined ? {} : { system: Number(system.slice(1)) }),
    ...(m.workSystems === undefined
      ? {}
      : {
          systems: Object.fromEntries(
            Object.entries(m.workSystems).map(([k, v]) => [Number(k.slice(1)), v]),
          ),
        }),
    ...(m.workOffset?.g92 === undefined ? {} : { g92: m.workOffset.g92 }),
    ...(m.workOffset?.toolLength === undefined ? {} : { toolLength: m.workOffset.toolLength[2] }),
  }
}

const ZERO: Vec3 = [0, 0, 0]
const r3 = (v: number): number => Math.round(v * 1000) / 1000 + 0
const v3 = (v: Vec3): Vec3 => [r3(v[0]), r3(v[1]), r3(v[2])]

const refuse = (rule: string, message: string): AppResult<never> =>
  fail('run.state', message, { where: WHERE, issues: [{ path: ['line'], rule, message }] })

/**
 * The plan of a classified gCode or jog line on `m`; refused (`run.state`) when GRBL would refuse
 * the line itself, or when the line needs what the Console does not do.
 */
export function consolePlan(
  line: Extract<ConsoleLine, { kind: 'gcode' | 'jog' }>,
  m: ConsoleMachine,
): AppResult<ConsolePlan> {
  const before = parserStateOf(m)
  const jog = line.kind === 'jog'
  const parsed = parseBlock(line.kind === 'jog' ? line.block : line.line, before, {
    arcTolerance: m.arcTolerance ?? 0.002,
    offsets: true,
    jog,
    laser: m.laserMode === true,
  })
  if (parsed.isErr()) {
    const code = parsed.unwrapErr()
    return refuse('consoleError', `GRBL would refuse this line: error:${code} (${errorText(code)})`)
  }
  const { state: after, actions, jog: target } = parsed.unwrap()
  const words = line.kind === 'gcode' ? line.words : []
  const word = (letter: string, value: number) =>
    words.some((w) => w.letter === letter && w.value === value)
  const moves: Move[] =
    target === undefined
      ? actions.flatMap((a) => (a.kind === 'move' ? [a] : []))
      : [{ kind: 'move', target: target.target, rapid: false, feed: target.feed }]
  const moving = moves.length > 0
  if (actions.some((a) => a.kind === 'probe'))
    return refuse('consoleProbing', 'G38 is active: axis words would probe; send G0 or G1 first')
  if (m.modes.includes('G93') && moving && !jog && !word('G', 94))
    return refuse('consoleInverseTime', 'G93 (inverse time) is active: send G94 first')

  const effects: ConsoleEffect[] = []
  const g53 = jog ? /G0*53(?!\d)/.test(line.block) : word('G', 53)
  if (moving) {
    const absolute = jog ? jogAbsolute(line.block, before.absolute) : after.absolute
    // before homing machine and work coordinates mean nothing: a distance does
    if (!m.homed && (g53 || absolute))
      return refuse('consoleNotHomed', 'not homed: only incremental moves (G91)')
    if (words.some((w) => w.letter === 'M' && (w.value === 2 || w.value === 30)))
      return refuse('consoleEndWithMotion', 'send M2 or M30 on a line of its own')
    const cutting = !jog && after.motion !== 0
    effects.push({
      kind: 'move',
      code: jog ? 'jog' : (`G${after.motion}` as 'G0' | 'G1' | 'G2' | 'G3'),
      from: v3(m.mpos),
      to: v3(moves.at(-1)!.target),
      offset: v3(totalOffset(after)),
      ...(moves.length > 1 ? { via: along(moves) } : {}),
      ...(moves[0]!.rapid ? {} : { feed: r3(moves[0]!.feed) }),
      ...(cutting && after.spindle === 'off' && m.laserMode !== true
        ? { spindleOff: true as const }
        : {}),
    })
  }

  for (const n of [54, 55, 56, 57, 58, 59]) {
    const was = n === 54 ? before.wco : (before.systems?.[n] ?? ZERO)
    const is = n === 54 ? after.wco : (after.systems?.[n] ?? ZERO)
    if (actions.some((a) => a.kind === 'setWco' && (a.system ?? 54) === n))
      effects.push({ kind: 'zero', system: `G${n}` as WorkSystem, from: v3(was), to: v3(is) })
  }
  const tool = (s: ParserState): Vec3 => [0, 0, s.toolLength ?? 0]
  if (words.some((w) => w.letter === 'G' && Math.trunc(w.value) === 92))
    effects.push({
      kind: 'offset',
      which: 'g92',
      from: v3(before.g92 ?? ZERO),
      to: v3(after.g92 ?? ZERO),
    })
  if (word('G', 49) || word('G', 43.1))
    effects.push({
      kind: 'offset',
      which: 'toolLength',
      from: v3(tool(before)),
      to: v3(tool(after)),
    })

  // the spindle: on, another speed while it turns, or off (also by the end of a program)
  const ends = actions.some((a) => a.kind === 'programEnd')
  const turnsOn = word('M', 3) || word('M', 4)
  const speeds = before.spindle !== 'off' && after.spindleSpeed !== before.spindleSpeed
  let spindleOn: ConsolePlan['spindleOn']
  if (after.spindle !== 'off' && (turnsOn || speeds)) {
    if (m.laserMode === true)
      return refuse('laserMode', 'laser mode ($32=1): the laser is turned on by a run only')
    if (before.spindle !== 'off' && before.spindle !== after.spindle)
      return refuse('consoleReverse', 'the spindle turns the other way: stop it first (M5)')
    if (after.spindleSpeed <= 0) return refuse('consoleNoSpeed', 'give the speed: M3 S12000')
    spindleOn = { turn: after.spindle, rpm: after.spindleSpeed }
    effects.push({ kind: 'spindle', ...spindleOn })
  } else if (word('M', 5) || (ends && before.spindle !== 'off'))
    effects.push({ kind: 'spindle', turn: 'off', rpm: 0 })
  if (turnsOn && ends) return refuse('consoleEndWithSpindle', 'M2 and M30 stop the spindle')
  for (const c of [7, 8, 9] as const)
    if (word('M', c)) effects.push({ kind: 'coolant', code: `M${c}` })
  return Ok({
    effects,
    moves,
    dwell: actions.reduce((s, a) => s + (a.kind === 'dwell' ? a.seconds : 0), 0),
    ...(spindleOn === undefined ? {} : { spindleOn }),
  })
}

/** Up to 24 points of an arc's chords, its end left out. */
function along(moves: readonly Move[]): Vec3[] {
  const step = Math.max(1, Math.ceil(moves.length / 24))
  return moves.slice(0, -1).flatMap((m, i) => (i % step === 0 ? [v3(m.target)] : []))
}

/** The distance mode of a `$J=` block: its own word, else the modal one. */
const jogAbsolute = (block: string, modal: boolean): boolean =>
  /G0*91(?!\d)/.test(block) ? false : /G0*90(?!\d)/.test(block) ? true : modal

/**
 * How long GRBL may take to answer the line (ms): it says ok once the last move is planned, which
 * for an arc of more chords than the planner holds is near its end, and after a dwell. At the
 * slowest the overrides allow, since they can change while it runs
 * (docs/architecture/grbl.md#reply-limits-and-travel-df1220).
 */
export function consoleReplyMs(
  plan: ConsolePlan,
  from: Vec3,
  settings: Readonly<Record<string, number>>,
): number {
  const slowest = { feed: 10, rapid: 25 }
  const jog = plan.effects.some((e) => e.kind === 'move' && e.code === 'jog')
  let at = from
  let ms = plan.dwell * 1000
  for (const m of plan.moves) {
    const feed = m.rapid ? undefined : m.feed
    ms += travelMs({ from: at, to: m.target, feed, noOverride: jog }, settings, slowest)
    at = m.target
  }
  return Math.ceil(ms + REPLY_MARGIN_MS)
}
