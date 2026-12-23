/**
 * gCode block parser for the virtual machine: GRBL 1.1 gc_execute_line() steps 1–3 for the
 * emulated subset, producing the actions step 4 would execute.
 * Doc: docs/architecture/grbl.md#protocol-subset
 *
 * Failures are GRBL status codes sent as `error:N` (protocol outcomes, not AppErrors).
 */
import { Err, Ok, type Result } from '../../../../shared/result'
import type { Vec3 } from './planner'

/** GRBL 1.1 status codes produced by the emulator (gnea/grbl error_codes_en_US.csv). */
export const STATUS = {
  expectedCommandLetter: 1,
  badNumberFormat: 2,
  invalidStatement: 3,
  negativeValue: 4,
  settingDisabled: 5,
  settingStepPulseMin: 6,
  idleError: 8,
  systemGcLock: 9,
  softLimitError: 10,
  overflow: 11,
  checkDoor: 13,
  travelExceeded: 15,
  invalidJogCommand: 16,
  /** `$32=1` on a build without a variable spindle (STATUS_SETTING_DISABLED_LASER). */
  settingDisabledLaser: 17,
  unsupportedCommand: 20,
  modalGroupViolation: 21,
  undefinedFeedRate: 22,
  commandValueNotInteger: 23,
  axisCommandConflict: 24,
  wordRepeated: 25,
  noAxisWords: 26,
  axisWordsExist: 31,
  valueWordMissing: 28,
  g53InvalidMotionMode: 30,
  noAxisWordsInPlane: 32,
  invalidTarget: 33,
  arcRadiusError: 34,
  noOffsetsInPlane: 35,
  unusedWords: 36,
  /** `G43.1` takes a Z word and no other axis. */
  toolLengthAxis: 37,
  maxValueExceeded: 38,
} as const

export type StatusCode = (typeof STATUS)[keyof typeof STATUS]

export type SpindleDir = 'off' | 'cw' | 'ccw'

/**
 * Motion modes: G0–G3, the probe cycles G38.2–G38.5 (docs/architecture/grbl.md#probing) and G80
 * (motion off: axis words are then an error, DF93).
 */
export type MotionMode = 0 | 1 | 2 | 3 | 38.2 | 38.3 | 38.4 | 38.5 | 80
const PROBE_MODES: ReadonlySet<number> = new Set([38.2, 38.3, 38.4, 38.5])
/** G1–G3: the motions a laser may fire in (`$32=1`). */
export const isCutting = (m: MotionMode): boolean => m === 1 || m === 2 || m === 3

/** Modal parser state (gc_state) for the emulated subset. Lengths in mm, machine coordinates. */
export interface ParserState {
  readonly motion: MotionMode
  readonly metric: boolean
  readonly absolute: boolean
  /** mm/min; 0 = undefined (GRBL has no default feed). */
  readonly feed: number
  readonly spindle: SpindleDir
  /** Programmed rpm. */
  readonly spindleSpeed: number
  readonly tool: number
  /** End of the last planned motion. */
  readonly position: Vec3
  /** G54 work coordinate offset. */
  readonly wco: Vec3
  /** The `G92` offset and the `G43.1` tool length (Z), added to G54; absent: none (DF1205). */
  readonly g92?: Vec3
  readonly toolLength?: number
  /** G18 or G19; absent: G17. This and the next three only with `offsets` (DF1205). */
  readonly plane?: 18 | 19
  /** The active work system, 55–59; absent: G54. */
  readonly system?: number
  /** The offsets of G55–G59 that were set, by number. */
  readonly systems?: Readonly<Record<number, Vec3>>
  readonly mist?: true
  readonly flood?: true
}

/** The offset of the active work system. */
export const systemOffset = (s: Pick<ParserState, 'wco' | 'system' | 'systems'>): Vec3 =>
  s.system === undefined ? s.wco : (s.systems?.[s.system] ?? [0, 0, 0])

/** What GRBL reports as `WCO`: the active work system (G54) + G92 + tool length offset. */
export function totalOffset(
  s: Pick<ParserState, 'wco' | 'g92' | 'toolLength' | 'system' | 'systems'>,
): Vec3 {
  const g92 = s.g92 ?? [0, 0, 0]
  const w = systemOffset(s)
  return [w[0] + g92[0], w[1] + g92[1], w[2] + g92[2] + (s.toolLength ?? 0)]
}

/** gc_init(): modal defaults after power-up or reset; the G54 offset is stored data and survives, G92 and the tool length do not. */
export function initialParserState(position: Vec3, wco: Vec3): ParserState {
  return {
    motion: 0,
    metric: true,
    absolute: true,
    feed: 0,
    spindle: 'off',
    spindleSpeed: 0,
    tool: 0,
    position,
    wco,
  }
}

export interface Move {
  readonly kind: 'move'
  readonly target: Vec3
  readonly rapid: boolean
  /** mm/min. */
  readonly feed: number
}

/** Step-4 actions, in GRBL's execution order. All but `move` wait for the planner to empty. */
export type Action =
  | Move
  | { readonly kind: 'spindle'; readonly dir: SpindleDir; readonly rpm: number }
  | { readonly kind: 'dwell'; readonly seconds: number }
  /** `system`: 55–59; absent: G54. */
  | { readonly kind: 'setWco'; readonly wco: Vec3; readonly system?: number }
  /** G54–G59 chosen (DF1205); absent: G54. */
  | { readonly kind: 'selectSystem'; readonly system: number | undefined }
  /** G92, G92.1, G43.1, G49: the offsets on top of G54 (DF1205). */
  | {
      readonly kind: 'setOffsets'
      readonly g92: Vec3 | undefined
      readonly toolLength: number | undefined
    }
  | { readonly kind: 'pause' }
  | { readonly kind: 'programEnd' }
  /** G38.x: probe toward (or `away` from) the workpiece; `noError` for G38.3/G38.5. */
  | {
      readonly kind: 'probe'
      readonly target: Vec3
      /** mm/min. */
      readonly feed: number
      readonly away: boolean
      readonly noError: boolean
    }

export interface ParsedBlock {
  readonly state: ParserState
  readonly actions: readonly Action[]
}

export interface JogBlock {
  readonly target: Vec3
  /** mm/min. */
  readonly feed: number
}

const MM_PER_INCH = 25.4
const MAX_TOOL_NUMBER = 255
const AXES = ['X', 'Y', 'Z'] as const
const IJK = ['I', 'J', 'K'] as const
const VALUE_LETTERS = new Set('FIJKLNPRSTXYZ')

type Group =
  | 'nonModal'
  | 'motion'
  | 'plane'
  | 'distance'
  | 'feedMode'
  | 'units'
  | 'coord'
  | 'cutter'
  | 'toolLength'
  | 'pathControl'
type MGroup = 'flow' | 'spindle' | 'coolant'

const G_GROUPS: ReadonlyMap<number, Group> = new Map([
  [4, 'nonModal'],
  [10, 'nonModal'],
  [53, 'nonModal'],
  [0, 'motion'],
  [1, 'motion'],
  [2, 'motion'],
  [3, 'motion'],
  // DF93: GRBL's modal no-ops that other CAM posts emit (G80 motion off, G40 cutter compensation
  // off, G49 tool length offset off, G61 exact path)
  [80, 'motion'],
  [17, 'plane'],
  [40, 'cutter'],
  [49, 'toolLength'],
  [61, 'pathControl'],
  [90, 'distance'],
  [91, 'distance'],
  [94, 'feedMode'],
  [20, 'units'],
  [21, 'units'],
  [54, 'coord'],
])

/** What a controller takes and a program file must not carry: only with `offsets` (DF1205). */
const CONTROLLER_GROUPS: ReadonlyMap<number, Group> = new Map([
  [18, 'plane'],
  [19, 'plane'],
  [55, 'coord'],
  [56, 'coord'],
  [57, 'coord'],
  [58, 'coord'],
  [59, 'coord'],
])

const M_GROUPS: ReadonlyMap<number, MGroup> = new Map([
  [0, 'flow'],
  // M1: GRBL 1.1 accepts the optional stop and ignores it (DF93)
  [1, 'flow'],
  [2, 'flow'],
  [30, 'flow'],
  [3, 'spindle'],
  [4, 'spindle'],
  [5, 'spindle'],
  // M7/M8/M9: coolant (GRBL switches its pins; nothing to emulate, DF93)
  [7, 'coolant'],
  [8, 'coolant'],
  [9, 'coolant'],
])

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)/

interface Words {
  readonly g: Map<Group, number>
  readonly m: Map<MGroup, number>
  readonly values: Map<string, number>
  /** G0–G3, G10, G92 or G43.1 present (GRBL axis_command). */
  readonly axisCommand: 'motion' | 'nonModal' | 'toolLength' | undefined
}

/** Step 1: split the stripped, upper-case line into words. */
function readWords(line: string, offsets: boolean): Result<Words, StatusCode> {
  const g = new Map<Group, number>()
  const m = new Map<MGroup, number>()
  const values = new Map<string, number>()
  let axisCommand: Words['axisCommand']
  let i = 0
  while (i < line.length) {
    const letter = line[i] ?? ''
    if (letter < 'A' || letter > 'Z') return Err(STATUS.expectedCommandLetter)
    const num = NUMBER.exec(line.slice(i + 1))
    if (num === null) return Err(STATUS.badNumberFormat)
    i += 1 + num[0].length
    const value = Number(num[0])
    const int = Math.trunc(value)
    const mantissa = Math.round(100 * (value - int))
    if (letter === 'G' && int === 38) {
      // G38.2–G38.5 (GRBL: any other mantissa is unsupported)
      if (![20, 30, 40, 50].includes(mantissa)) return Err(STATUS.unsupportedCommand)
      if (axisCommand !== undefined) return Err(STATUS.axisCommandConflict)
      axisCommand = 'motion'
      if (g.has('motion')) return Err(STATUS.modalGroupViolation)
      g.set('motion', 38 + mantissa / 100)
    } else if (letter === 'G' && offsets && (int === 92 || int === 43)) {
      // G92, G92.1, G43.1 (GRBL 1.1 has no other mantissa of them)
      const group = int === 92 ? 'nonModal' : 'toolLength'
      if (mantissa !== 10 && !(int === 92 && mantissa === 0)) return Err(STATUS.unsupportedCommand)
      // G92.1 takes no axis words
      if (int === 43 || mantissa === 0) {
        if (axisCommand !== undefined) return Err(STATUS.axisCommandConflict)
        axisCommand = group
      }
      if (g.has(group)) return Err(STATUS.modalGroupViolation)
      g.set(group, int + mantissa / 100)
    } else if (letter === 'G') {
      const group = G_GROUPS.get(int) ?? (offsets ? CONTROLLER_GROUPS.get(int) : undefined)
      if (group === undefined) return Err(STATUS.unsupportedCommand)
      // GRBL order: the axis-command conflict is checked in the case, the mantissa after it.
      if ((group === 'motion' && int !== 80) || int === 10) {
        if (axisCommand !== undefined) return Err(STATUS.axisCommandConflict)
        axisCommand = group === 'motion' ? 'motion' : 'nonModal'
      }
      // G91.1 (incremental arc centres) is GRBL's only arc mode: accepted, nothing to do (DF93);
      // G90.1 is unsupported
      if (group === 'distance' && mantissa !== 0) {
        if (int !== 91 || mantissa !== 10) return Err(STATUS.unsupportedCommand)
        continue
      }
      if (mantissa !== 0) return Err(STATUS.commandValueNotInteger)
      if (g.has(group)) return Err(STATUS.modalGroupViolation)
      g.set(group, int)
    } else if (letter === 'M') {
      if (mantissa !== 0) return Err(STATUS.commandValueNotInteger)
      const group = M_GROUPS.get(int)
      if (group === undefined) return Err(STATUS.unsupportedCommand)
      if (m.has(group)) return Err(STATUS.modalGroupViolation)
      m.set(group, int)
    } else {
      if (!VALUE_LETTERS.has(letter)) return Err(STATUS.unsupportedCommand)
      if (values.has(letter)) return Err(STATUS.wordRepeated)
      if ('FNPST'.includes(letter) && value < 0) return Err(STATUS.negativeValue)
      if (letter === 'T' && value > MAX_TOOL_NUMBER) return Err(STATUS.maxValueExceeded)
      values.set(letter, value)
    }
  }
  return Ok({ g, m, values, axisCommand })
}

/**
 * Parses one gCode block against `state`. `jog` parses the part after `$J=` with GRBL's jog
 * rules (G1 with a required F; only G20/G21, G90/G91, G53 allowed). On success the jog result
 * carries the target instead of actions; the caller commits only its position.
 */
export function parseBlock(
  line: string,
  state: ParserState,
  opts: {
    readonly arcTolerance: number
    readonly jog?: boolean
    /** `$32=1`: GRBL's laser rules for `S` (docs/architecture/grbl.md#laser-mode-df234-lz1). */
    readonly laser?: boolean
    /**
     * Takes `G92`, `G92.1`, `G43.1`, `G18`, `G19`, `G55`–`G59` and `G10 P2`–`P6`, and follows the
     * coolant, as the controller does (DF1205). Without it they are
     * unsupported: a program file must not carry them (docs/modes/run.md, external files).
     */
    readonly offsets?: boolean
  },
): Result<ParsedBlock & { readonly jog?: JogBlock }, StatusCode> {
  const read = readWords(line, opts.offsets === true)
  if (read.isErr()) return Err(read.unwrapErr())
  const w = read.unwrap()
  const jog = opts.jog === true
  const used = new Set<string>(['N'])
  const val = (k: string) => w.values.get(k)
  const has = (k: string) => w.values.has(k)

  const metric = w.g.has('units') ? w.g.get('units') === 21 : state.metric
  const absolute = w.g.has('distance') ? w.g.get('distance') === 90 : state.absolute
  const toMm = (v: number) => (metric ? v : v * MM_PER_INCH)
  const nonModal = w.g.get('nonModal')
  let motion: MotionMode = jog ? 1 : state.motion
  const gm = w.g.get('motion')
  if (gm !== undefined) motion = gm as MotionMode

  const axisWords = AXES.filter((a) => has(a))
  let axisCommand = w.axisCommand
  if (axisWords.length > 0 && axisCommand === undefined) axisCommand = 'motion'

  // Feed rate (G94 only). Jogs require their own F and never change the modal feed.
  let feed = state.feed
  used.add('F')
  if (jog) {
    const f = val('F')
    if (f === undefined) return Err(STATUS.undefinedFeedRate)
    feed = toMm(f)
  } else if (has('F')) feed = toMm(val('F') ?? 0)

  if (!jog) used.add('S').add('T')
  const spindleSpeed = val('S') ?? state.spindleSpeed
  const tool = val('T') !== undefined ? Math.trunc(val('T') ?? 0) : state.tool

  // G4 dwell.
  if (nonModal === 4) {
    if (!has('P')) return Err(STATUS.valueWordMissing)
    used.add('P')
  }

  // DF1205: the work system chosen by this line counts for the line itself
  const coord = w.g.get('coord')
  const system = coord === undefined ? state.system : coord === 54 ? undefined : coord
  const planeWord = w.g.get('plane')
  const plane =
    planeWord === undefined ? state.plane : planeWord === 17 ? undefined : (planeWord as 18 | 19)

  // G10 L2/L20 P1: set the G54 offset (P0: the active system's, P2–P6: G55–G59's).
  let { wco, systems } = state
  let set: number | undefined
  if (nonModal === 10) {
    if (axisWords.length === 0) return Err(STATUS.noAxisWords)
    // GRBL needs P or L; a missing one is 0 (P0 = the active system, G54 here).
    if (!has('P') && !has('L')) return Err(STATUS.valueWordMissing)
    const l = Math.trunc(val('L') ?? 0)
    const p = Math.trunc(val('P') ?? 0)
    if (l !== 2 && l !== 20) return Err(STATUS.unsupportedCommand)
    if (l === 2 && has('R')) return Err(STATUS.unsupportedCommand) // G10 L2 R: rotation
    // more systems than GRBL has, or (without `offsets`) another one than G54
    if (p < 0 || p > (opts.offsets === true ? 6 : 1)) return Err(STATUS.unsupportedCommand)
    set = p === 0 ? system : p === 1 ? undefined : 53 + p
    used.add('P').add('L')
    const was = systemOffset({ wco, ...only({ system: set, systems }) })
    const next: [number, number, number] = [was[0], was[1], was[2]]
    AXES.forEach((a, i) => {
      const v = val(a)
      if (v === undefined) return
      // L20 sees G92 and the tool length: the position then reads `v`
      const added = (state.g92?.[i] ?? 0) + (i === 2 ? (state.toolLength ?? 0) : 0)
      next[i] = l === 2 ? toMm(v) : (state.position[i] ?? 0) - added - toMm(v)
    })
    if (set === undefined) wco = next
    else systems = { ...systems, [set]: next }
  }

  // The offsets on top of the work system.
  let { g92, toolLength } = state
  const work = systemOffset({ wco, ...only({ system, systems }) })
  if (nonModal === 92) {
    if (axisWords.length === 0) return Err(STATUS.noAxisWords)
    const next: [number, number, number] = [...(g92 ?? ([0, 0, 0] as const))]
    AXES.forEach((a, i) => {
      const v = val(a)
      if (v === undefined) return
      const tlo = i === 2 ? (toolLength ?? 0) : 0
      next[i] = (state.position[i] ?? 0) - (work[i] ?? 0) - tlo - toMm(v)
    })
    g92 = next
  } else if (nonModal === 92.1) g92 = undefined
  const length = w.g.get('toolLength')
  if (length === 43.1) {
    if (axisWords.length !== 1 || !has('Z')) return Err(STATUS.toolLengthAxis)
    toolLength = toMm(val('Z') ?? 0)
  } else if (length === 49) toolLength = undefined
  const offset = totalOffset({ wco, ...only({ g92, toolLength, system, systems }) })

  // G53: machine coordinates, only with G0/G1.
  if (nonModal === 53 && motion !== 0 && motion !== 1) return Err(STATUS.g53InvalidMotionMode)

  // Target of the motion (or G10's axis words, already consumed above).
  const target: [number, number, number] = [state.position[0], state.position[1], state.position[2]]
  if (axisCommand === 'motion') {
    AXES.forEach((a, i) => {
      const v = val(a)
      if (v === undefined) return
      const mm = toMm(v)
      if (nonModal === 53) target[i] = mm
      else target[i] = absolute ? mm + (offset[i] ?? 0) : (state.position[i] ?? 0) + mm
    })
  }
  if (axisCommand !== undefined) used.add('X').add('Y').add('Z')

  const actions: Action[] = []
  let moves: Move[] = []
  let probe: Extract<Action, { kind: 'probe' }> | undefined
  // [G80 errors]: axis words while motion is off
  if (axisCommand === 'motion' && motion === 80) return Err(STATUS.axisWordsExist)
  if (axisCommand === 'motion' && PROBE_MODES.has(motion)) {
    // [G38 errors]: feed undefined, no axis words, target equals the current position
    if (feed === 0) return Err(STATUS.undefinedFeedRate)
    if (axisWords.length === 0) return Err(STATUS.noAxisWords)
    if (target.every((v, i) => v === state.position[i])) return Err(STATUS.invalidTarget)
    probe = {
      kind: 'probe',
      target,
      feed,
      away: motion === 38.4 || motion === 38.5,
      noError: motion === 38.3 || motion === 38.5,
    }
  } else if (axisCommand === 'motion') {
    if (motion === 0) {
      if (axisWords.length > 0) moves = [{ kind: 'move', target, rapid: true, feed }]
    } else {
      if (feed === 0) return Err(STATUS.undefinedFeedRate)
      if (motion === 1) {
        if (axisWords.length > 0) moves = [{ kind: 'move', target, rapid: false, feed }]
      } else {
        const arc = arcMoves(
          state.position,
          target,
          motion === 2,
          w,
          toMm,
          feed,
          opts.arcTolerance,
          plane,
        )
        if (arc.isErr()) return Err(arc.unwrapErr())
        moves = arc.unwrap()
        // Radius mode consumes only R; offset mode consumes I, J and K.
        if (has('R')) used.add('R')
        else used.add('I').add('J').add('K')
      }
    }
  }

  for (const k of w.values.keys()) if (!used.has(k)) return Err(STATUS.unusedWords)

  if (jog) {
    const allowed = [...w.g.keys()].every(
      (g) => g === 'distance' || g === 'units' || g === 'nonModal',
    )
    if (!allowed || w.m.size > 0 || (nonModal !== undefined && nonModal !== 53)) {
      return Err(STATUS.invalidJogCommand)
    }
    return Ok({ state: { ...state, position: target }, actions: [], jog: { target, feed } })
  }

  // Step 4 order: S, M3/M4/M5, G4, …, G10, motion, M0/M2/M30.
  let spindle = state.spindle
  // Laser mode: the output is off outside G1–G3, and a line that moves hands its S to the planner
  // without a stop; under M3 a line without axis words that enters or leaves G1–G3 stops too.
  const laser = opts.laser === true
  const moving = axisWords.length > 0 && axisCommand === 'motion'
  const output = laser && !isCutting(motion) ? 0 : spindleSpeed
  const switched = laser && state.spindle === 'cw' && isCutting(state.motion) !== isCutting(motion)
  if (
    state.spindle !== 'off' &&
    (spindleSpeed !== state.spindleSpeed || switched) &&
    !(laser && moving)
  ) {
    actions.push({ kind: 'spindle', dir: state.spindle, rpm: output })
  }
  const ms = w.m.get('spindle')
  if (ms !== undefined) {
    const dir: SpindleDir = ms === 3 ? 'cw' : ms === 4 ? 'ccw' : 'off'
    if (dir !== state.spindle) actions.push({ kind: 'spindle', dir, rpm: output })
    spindle = dir
  }
  if (nonModal === 4) actions.push({ kind: 'dwell', seconds: val('P') ?? 0 })
  if (system !== state.system) actions.push({ kind: 'selectSystem', system })
  if (nonModal === 10)
    actions.push({
      kind: 'setWco',
      wco: set === undefined ? wco : systems![set]!,
      ...only({ system: set }),
    })
  if (g92 !== state.g92 || toolLength !== state.toolLength)
    actions.push({ kind: 'setOffsets', g92, toolLength })
  actions.push(...moves)
  if (probe !== undefined) actions.push(probe)
  // a probe's end is known only after it ran: the emulator syncs the position then
  const position = moves.length > 0 || probe !== undefined ? target : state.position

  let next: ParserState = {
    motion,
    metric,
    absolute,
    feed,
    spindle,
    spindleSpeed,
    tool,
    position,
    wco,
    ...only({ g92, toolLength, plane, system, systems }),
    ...(opts.offsets === true ? coolantAfter(state, w.m.get('coolant')) : {}),
  }
  const flow = w.m.get('flow')
  if (flow === 0) actions.push({ kind: 'pause' })
  else if (flow === 2 || flow === 30) {
    // Program end resets modal groups 1, 2, 3, 5, 7, 12 (LinuxCNC rules, as GRBL).
    actions.push({ kind: 'programEnd' })
    const { plane: _plane, system: active, mist: _mist, flood: _flood, ...kept } = next
    if (active !== undefined) actions.push({ kind: 'selectSystem', system: undefined })
    next = { ...kept, motion: 1, absolute: true, spindle: 'off' }
  }
  return Ok({ state: next, actions })
}

/** The fields that have a value (`exactOptionalPropertyTypes`). */
function only<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>
  }
}

/** M7 and M8 add up, M9 ends both. */
function coolantAfter(
  s: Pick<ParserState, 'mist' | 'flood'>,
  word: number | undefined,
): Pick<ParserState, 'mist' | 'flood'> {
  if (word === 9) return {}
  return {
    ...(word === 7 || s.mist === true ? { mist: true } : {}),
    ...(word === 8 || s.flood === true ? { flood: true } : {}),
  }
}

/** The plane's axes (first, second, the one across it), as GRBL orders them. */
const PLANE_AXES = {
  17: [0, 1, 2],
  18: [2, 0, 1],
  19: [1, 2, 0],
} as const

/** G2/G3 in the active plane (IJK offsets or R), split into chords within `$12` like GRBL mc_arc(). */
function arcMoves(
  position: Vec3,
  target: Vec3,
  clockwise: boolean,
  w: Words,
  toMm: (v: number) => number,
  feed: number,
  tolerance: number,
  plane: 18 | 19 | undefined,
): Result<Move[], StatusCode> {
  const [p, q, across] = PLANE_AXES[plane ?? 17]
  const [ip, iq] = [IJK[p], IJK[q]]
  if (!w.values.has(AXES[p]) && !w.values.has(AXES[q])) return Err(STATUS.noAxisWordsInPlane)
  const x = target[p] - position[p]
  const y = target[q] - position[q]
  let i: number
  let j: number
  let radius: number
  const r = w.values.get('R')
  if (r !== undefined) {
    if (x === 0 && y === 0 && target[across] === position[across]) return Err(STATUS.invalidTarget)
    let rr = toMm(r)
    let h = 4 * rr * rr - x * x - y * y
    if (h < 0) return Err(STATUS.arcRadiusError)
    h = -Math.sqrt(h) / Math.hypot(x, y)
    if (!clockwise) h = -h
    if (rr < 0) {
      h = -h
      rr = -rr
    }
    i = 0.5 * (x - y * h)
    j = 0.5 * (y + x * h)
    radius = rr
  } else {
    if (!w.values.has(ip) && !w.values.has(iq)) return Err(STATUS.noOffsetsInPlane)
    i = toMm(w.values.get(ip) ?? 0)
    j = toMm(w.values.get(iq) ?? 0)
    radius = Math.hypot(i, j)
    const targetR = Math.hypot(x - i, y - j)
    const delta = Math.abs(targetR - radius)
    if (delta > 0.005 && (delta > 0.5 || delta > 0.001 * radius)) return Err(STATUS.invalidTarget)
  }
  const cx = position[p] + i
  const cy = position[q] + j
  const r0x = -i
  const r0y = -j
  const rtx = target[p] - cx
  const rty = target[q] - cy
  let travel = Math.atan2(r0x * rty - r0y * rtx, r0x * rtx + r0y * rty)
  const EPS = 5e-7 // ARC_ANGULAR_TRAVEL_EPSILON
  if (clockwise) {
    if (travel >= -EPS) travel -= 2 * Math.PI
  } else if (travel <= EPS) travel += 2 * Math.PI
  const segments =
    2 * radius > tolerance
      ? Math.floor(
          Math.abs(0.5 * travel * radius) / Math.sqrt(tolerance * (2 * radius - tolerance)),
        )
      : 0
  const moves: Move[] = []
  for (let k = 1; k < segments; k++) {
    const a = (travel * k) / segments
    const cos = Math.cos(a)
    const sin = Math.sin(a)
    const at: [number, number, number] = [0, 0, 0]
    at[p] = cx + r0x * cos - r0y * sin
    at[q] = cy + r0x * sin + r0y * cos
    at[across] = position[across] + ((target[across] - position[across]) * k) / segments
    moves.push({
      kind: 'move',
      target: at,
      rapid: false,
      feed,
    })
  }
  moves.push({ kind: 'move', target, rapid: false, feed })
  return Ok(moves)
}
