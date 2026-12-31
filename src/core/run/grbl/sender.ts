/**
 * GRBL 1.1 streaming sender over a `ControllerTransport` and a run `Clock`: handshake, line
 * framing, character counting, status polling, real-time commands, the DFYOM tool-change rule,
 * program pauses, controlled stop, errors and alarms.
 * Docs: docs/modes/run-v0.1.md#sender, docs/architecture/grbl.md#transport-and-sender
 *
 * The protocol logic is synchronous and callback-driven (a line is booked before it is written,
 * responses are handled as they arrive), so it runs unchanged on a `VirtualClock` in tests and on
 * a `ScaledClock` in the machine host. Only the public API returns promises.
 */
import { AppError } from '../../../shared/errors/app-error'
import { noopLogger, type Logger } from '../../../shared/logging'
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../../shared/result'
import type { Vec3 } from '../../toolpath/model'
import { noSpot, type TouchOffPlace } from '../../plan/touch-off'
import type { ProgramToolChange } from '../../post/export'
import { parseStickoutLine, splitStickout } from '../../post/grbl/stickout-text'
import { readZeroLine, type ZeroLine } from '../../post/grbl/zero-line'
import {
  headChangeLine,
  parseHeadChange,
  type Head,
  type HeadChange,
  type HeadChangeAt,
} from '../../post/grbl/head-change'
import type { Clock, TimerHost } from '../clock'
import { firstCutLine } from '../first-cut'
import { activeOffset, otherSystems, type WorkOffset, type WorkSystems } from '../work-offset'
import { jogUnconfirmed } from '../jog-unconfirmed'
import type { ControllerTransport } from '../transport'
import {
  alarmText,
  errorText,
  parseLine,
  parseModes,
  parseParameters,
  parseBuildInfo,
  parseSettings,
  positions,
  stateText,
  type BuildOptions,
  type GrblLine,
  type StatusReport,
} from './status'
import {
  awayFrom,
  endPointAt,
  isProgramPause,
  pauseMessageAt,
  type EndPoint,
} from './program-pause'

/**
 * GRBL's default serial RX buffer (`RX_BUFFER_SIZE`); character counting fills it at most, or the
 * size `$I`'s `[OPT:]` reports (`rxBufferBytes`, DF174).
 */
export const RX_BUFFER_BYTES = 128
/** GRBL's line buffer (`LINE_BUFFER_SIZE`): a line as sent, with its `\n`, must fit. */
export const MAX_LINE_BYTES = 80
/** The largest RX size taken from `[OPT:]` (a typo'd fork must not flood a small buffer). */
export const RX_BUFFER_BYTES_MAX = 1024

/**
 * The RX bytes character counting may fill (hardening DF174): the build's `RX_BUFFER_SIZE` as
 * `[OPT:…,rx]` prints it (GRBL keeps all of it usable; real-time bytes never enter it), between a
 * full line (`MAX_LINE_BYTES`) and `RX_BUFFER_BYTES_MAX`; 128 when not reported.
 * Doc: docs/architecture/grbl.md#build-options-df174
 */
export function rxBufferBytes(options: BuildOptions | undefined): number {
  const rx = options?.rx
  if (rx === undefined) return RX_BUFFER_BYTES
  return Math.min(RX_BUFFER_BYTES_MAX, Math.max(MAX_LINE_BYTES, rx))
}

/** Real-time command bytes the sender uses (sent at once, never queued behind lines). */
export const REALTIME = {
  status: 0x3f,
  hold: 0x21,
  resume: 0x7e,
  reset: 0x18,
  jogCancel: 0x85,
} as const

/**
 * GRBL 1.1 override bytes (docs/modes/run-machine.md#overrides-m6): feed and spindle in 10 % and
 * 1 % steps or back to 100 %, rapids at 100/50/25 %.
 */
export const OVERRIDE = {
  feedReset: 0x90,
  feedPlus10: 0x91,
  feedMinus10: 0x92,
  feedPlus1: 0x93,
  feedMinus1: 0x94,
  rapid100: 0x95,
  rapid50: 0x96,
  rapid25: 0x97,
  spindleReset: 0x99,
  spindlePlus10: 0x9a,
  spindleMinus10: 0x9b,
  spindlePlus1: 0x9c,
  spindleMinus1: 0x9d,
  /**
   * Toggle spindle stop: honoured in Hold only (once the hold is complete), hardening DF243
   * (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243).
   */
  spindleStop: 0x9e,
} as const
export type RealtimeCommand =
  (typeof REALTIME)[keyof typeof REALTIME] | (typeof OVERRIDE)[keyof typeof OVERRIDE]

/** GRBL says `Ov` at least every 20th report (REPORT_OVR_REFRESH_BUSY_COUNT), one later beside `WCO`. */
const OV_REPORTS = 22

/** Feed, rapid and spindle overrides in % (status report `Ov`). */
export interface Overrides {
  readonly feed: number
  readonly rapid: number
  readonly spindle: number
}
/**
 * GRBL states in which a held machine stands still: `Hold:0`, and a safety door's `Door:0` (closed,
 * ready to resume) and `Door:1` (ajar). `Hold:1` and `Door:2` still decelerate (DF82).
 */
export const STILL_STATES: ReadonlySet<string> = new Set(['Hold:0', 'Door:0', 'Door:1'])

const NO_OVERRIDES: Overrides = { feed: 100, rapid: 100, spindle: 100 }

/** `$H`, or DF173 G6's single-axis `$HX`/`$HY`/`$HZ` (a build with `H`): a homing cycle. */
export const isHomingLine = (line: string): boolean => /^\$H[XYZ]?$/.test(line)

/** `$H` reply limit when the controller's `$$` gives no homing rates or travel (10 min). */
export const HOMING_TIMEOUT_FALLBACK_MS = 600_000

/**
 * Clock time `$H` may wait for its `ok` (DF87): GRBL's worst case for the controller's `$$`, each
 * axis on its own (forks may home X and Y one after the other): search up to 1.5 × travel at
 * `$25`, two pull-offs `$27` at `$25`, locate up to 5 × `$27` at `$24`, debounce `$26` four times
 * per axis; × 1.25 + 30 s, at least 1 min. Without `$24`, `$25` or `$130–$132`: 10 min.
 * Docs: docs/modes/run.md#5-watchdogs, docs/architecture/grbl.md#homing-and-machine-coordinates
 */
export function homingTimeoutMs(settings: ReadonlyMap<number, number>): number {
  const feed = settings.get(24) ?? 0
  const seek = settings.get(25) ?? 0
  const travel = [130, 131, 132].map((n) => settings.get(n) ?? 0)
  if (!(feed > 0) || !(seek > 0) || travel.some((t) => !(t > 0))) return HOMING_TIMEOUT_FALLBACK_MS
  const pull = Math.max(0, settings.get(27) ?? 0)
  const debounce = Math.max(0, settings.get(26) ?? 0)
  let ms = 0
  for (const t of travel)
    ms += ((1.5 * t + 2 * pull) / seek + (5 * pull) / feed) * 60_000 + 4 * debounce
  return Math.max(60_000, Math.round(ms * 1.25 + 30_000))
}

/** DFYOM tool-change marker, matched against a whole line (grbl.md#output-dialect). */
const MARKER = /^\(DFYOM TOOL CHANGE (\d+): ([^()]*)\)$/
/** The line after a marker: `M0`, or `M0 ;message` since DF63 (grbl.md#output-dialect). */
const MARKER_PAUSE = /^M0( ;.*)?$/
/** DF69: the spot's line before a marker (docs/modes/z-reference.md#exported-gcode). */
const SPOT_LINE = /^\(Touch off Z here, (X\S+ Y\S+): [^()]*\)$/
const SPOT_XY = /^X(-?\d+(?:\.\d+)?) Y(-?\d+(?:\.\d+)?)$/
/** A units word in a line's code (comments stripped). */
const UNITS_WORD = /G2([01])(?![0-9.])/i
/** DF169: the lift to the tool-change position before a marker (machine Z, program units). */
const LIFT_LINE = /^G53 G0 Z(-?\d+(?:\.\d+)?)$/
/**
 * Lines before a marker searched for them (the manual spindle's stop comment and the stickout's
 * line sit between; DF169: the lift and its X Y move before the Z reference lines).
 */
const ZREF_LOOKBACK = 7

/** A pass of a DFYOM program (Plan workbench PW7): the setup's pass id, its operation and label. */
export interface ProgramPass {
  readonly id: string
  readonly planOperationId: string
  readonly label: string
}

export interface SenderProgram {
  /** gCode lines without line ends. */
  readonly lines: readonly string[]
  /** Labels for progress, by 1-based first line (ascending). */
  readonly sections: readonly { readonly fromLine: number; readonly label: string }[]
  /**
   * Hardening DF225 R2, DFYOM programs only (the export's line map,
   * docs/architecture/grbl.md#line-map-hardening-df225-r2): per line its move role code
   * (`roleOfCode`) and export operation (−1: none); a program resumed at a line keeps them
   * shifted (DF225 U3, `resumeProgram`). Absent for files; the host does not get them (it streams
   * `lines`).
   */
  readonly lineRoles?: Uint8Array
  readonly lineOps?: Int32Array
  /**
   * Plan workbench PW7, DFYOM programs only: per line the index of its pass in `passes` (−1:
   * none), shifted like `lineOps`; Run's Passes list is made of them.
   */
  readonly linePasses?: Int32Array
  /** PW7: the setup's passes in program order (`ProgramExport.passes`), with their labels. */
  readonly passes?: readonly ProgramPass[]
  /**
   * DF225 R2, DFYOM programs only: the tool changes from the line map; absent: read from the text.
   * The host gets them for their `place` (DF978).
   */
  readonly toolChanges?: readonly ProgramToolChange[]
  /**
   * DF712: a program without a tool change cuts with this tool (`spindleToolKey`); absent: the
   * program does not say which tool it needs.
   */
  readonly toolKey?: string
  /**
   * DF1692: the spots it has hold only at the X/Y zero it starts at: the piece was cut at that one
   * before (`JobAbout.zeroKept`).
   */
  readonly zeroKept?: true
}

export type RunPhase =
  | 'streaming'
  | 'held'
  | 'programPause'
  | 'toolChange'
  /** DF234 LZ3: at a head-change marker (or a program's end in the laser head), Idle. */
  | 'headChange'
  | 'stopping'
  | 'done'
  | 'failed'
  | 'stopped'

/** The head change a run waits at: `end` when the program ended in the laser head. */
export interface HeadWait extends HeadChangeAt {
  readonly end?: true
}

export interface ToolChangeInfo {
  readonly n: number
  readonly name: string
  /** DF69: the Z reference surface and its level, when not the top face. */
  readonly surface?: string
  /** DF69: where to touch off (`X120 Y45`, program units), with `surface`; DF169: also on the stock top when the tool changes away from it. */
  readonly spot?: string
  /** DF69: the surface's level below the stock top (mm, setup frame, < 0), with `surface`. */
  readonly level?: number
  /** DF69: the spot in work coordinates (mm), with `spot`. */
  readonly at?: readonly [number, number]
  /** DF945: the tool's stickout in the plan (mm), as the marker or the line before it says. */
  readonly stickout?: number
  /** A laser's focus counts from the tool's tip: the stickout is exact. */
  readonly exact?: true
  /**
   * DF169: the machine Z (mm) the program raised the spindle to before the marker (its
   * `G53 G0 Z…`, the tool-change position); absent = the program did not (an external file).
   */
  readonly raisedTo?: number
  /**
   * DF978: where to touch off on the stock top (with no `surface`), as the plan knows it;
   * absent = not known (an external file). Its spot is in `at` and `spot` too.
   */
  readonly place?: TouchOffPlace
  /** DF1692: its spot is on a floor this run has cut whole (`ProgramToolChange.floorLine`). */
  readonly floor?: true
  /**
   * DF1692: the tool is not known to be over the surface to touch off on: no spot is named, or it
   * does not stand at the one that is (`waitNow`). Probe Z then asks first.
   */
  readonly away?: true
  /**
   * DF1692: it stands at its spot, but the run did not start on a new piece: earlier cuts may be
   * there that nothing tells of. Probe Z asks too.
   */
  readonly unsure?: true
}

/** DF1692: as near to a spot (mm, X/Y) the tool is at it: a spot is clear by more than that. */
const AT_SPOT_MM = 0.5

/** Whether the tool (`here`, work coordinates) stands at `spot`; no when either is not known. */
export const atSpot = (
  spot: readonly [number, number] | undefined,
  here: readonly number[] | undefined,
): boolean =>
  spot !== undefined &&
  here !== undefined &&
  Math.hypot(here[0]! - spot[0], here[1]! - spot[1]) < AT_SPOT_MM

/** mm per program unit at line `i`: the last `G20`/`G21` before it (none = mm). */
function programPerUnit(lines: readonly string[], i: number): number {
  for (let k = i - 1; k >= 0; k--) {
    const code = (lines[k] ?? '').replace(/\([^)]*\)/g, '').replace(/;.*$/, '')
    const u = UNITS_WORD.exec(code)
    if (u !== null) return u[1] === '0' ? 25.4 : 1
  }
  return 1
}

/** The header line of a program for a tilted setup (GrblPost). */
export const isTiltLine = (line: string): boolean => line.startsWith('(Tilt: ')

/**
 * The surface as Run says it. A tilted setup's floors lie at their depth below its plane (DF1573);
 * the program's line keeps its one wording, which every version reads the depth from.
 */
function zeroWords(zero: ZeroLine, lines: readonly string[], i: number): string {
  const { surface, below } = zero
  const stock = 'the stock top'
  if (below === undefined || !surface.endsWith(` below ${stock}`)) return surface
  const tilted = lines.slice(0, i).some(isTiltLine)
  return tilted ? `${surface.slice(0, -stock.length)}the plane` : surface
}

/** The tool change at the marker line `i`, with the Z reference lines before it (DF69). */
function toolChangeAt(lines: readonly string[], i: number, m: RegExpExecArray): ToolChangeInfo {
  let zero: ZeroLine | undefined
  let spot: string | undefined
  const { name, stickout: onMarker } = splitStickout(m[2] ?? '')
  let stickout = onMarker
  let lift: string | undefined
  for (let k = Math.max(0, i - ZREF_LOOKBACK); k < i; k++) {
    const line = lines[k] ?? ''
    if (MARKER.test(line)) {
      // another tool change in between: what came before it is that tool's
      zero = spot = lift = undefined
      if (onMarker === undefined) stickout = undefined
      continue
    }
    zero = readZeroLine(lines, k, i) ?? zero
    spot = SPOT_LINE.exec(line)?.[1] ?? spot
    if (onMarker === undefined) stickout = parseStickoutLine(line) ?? stickout
    lift = LIFT_LINE.exec(line.trim())?.[1] ?? lift
  }
  const surface = zero === undefined ? undefined : zeroWords(zero, lines, i)
  const k =
    surface === undefined && spot === undefined && lift === undefined ? 1 : programPerUnit(lines, i)
  // DF169: a spot without a surface: the stock top, the tool changed away from it (G53 X Y)
  const xy = spot === undefined ? null : SPOT_XY.exec(spot)
  return {
    n: Number(m[1]),
    name,
    ...(surface === undefined ? {} : { surface }),
    ...(spot === undefined ? {} : { spot }),
    ...(zero?.below === undefined ? {} : { level: -Number(zero.below) * k || 0 }),
    ...(xy === null ? {} : { at: [Number(xy[1]) * k, Number(xy[2]) * k] as const }),
    ...stickout,
    ...(lift === undefined ? {} : { raisedTo: Number(lift) * k }),
  }
}

/**
 * The tool change on 0-based line `i` with what the plan knows of it: its Z0 surface's level
 * (DF1552), and DF978 the place on its stock top; the place's spot goes before the program's (a run
 * stopped and started again still finds it uncut).
 */
export function withPlace(
  tc: ToolChangeInfo,
  program: Pick<SenderProgram, 'lines' | 'toolChanges'>,
  i: number,
): ToolChangeInfo {
  const { place, level, floorLine } = program.toolChanges?.find((c) => c.line === i + 1) ?? {}
  if (level !== undefined)
    return { ...tc, level, ...(floorLine === undefined ? {} : { floor: true as const }) }
  if (place === undefined || tc.surface !== undefined) return tc
  const { at } = place
  const { at: _at, spot: _spot, ...bare } = tc
  if (at === undefined) return { ...bare, place }
  return { ...tc, place, at, spot: spotWords(at, programPerUnit(program.lines, i)) }
}

/**
 * A tool change without its coordinates (DF1692, `waitNow`): on the stock top the operator finds a
 * spot that is still uncut. Its surface and level stay.
 */
export function withoutSpot(tc: ToolChangeInfo): ToolChangeInfo {
  const { at, spot, place, floor: _, ...bare } = tc
  if (tc.surface !== undefined || (at === undefined && spot === undefined && place === undefined))
    return bare
  return { ...bare, place: noSpot(place ?? {}) }
}

/** `X120 Y45` in program units (`k` mm each), as the post writes a spot. */
function spotWords(at: readonly [number, number], k: number): string {
  const n = (v: number) => String(Number((v / k).toFixed(k === 1 ? 3 : 4)) || 0)
  return `X${n(at[0])} Y${n(at[1])}`
}

/**
 * DF718: the lines before the marker on 1-based line `line` that say where that tool run touches
 * off (its Z reference surface, DF69; none on the stock top), and its stickout when it has
 * a line of its own (DF945), as the program writes them.
 * A resume's lead-in repeats them before its own tool wait (docs/modes/run-recovery.md#the-lead-in),
 * but not the spot: only the run of a new piece names one (DF1692).
 */
export function touchOffLines(lines: readonly string[], line: number): string[] {
  // not those of another tool change in between
  const marker = lines.slice(0, line - 1).findLastIndex((l) => MARKER.test(l))
  const from = Math.max(marker + 1, line - 1 - ZREF_LOOKBACK)
  return lines.slice(from, line - 1).flatMap((l, k) => {
    // DF1552: one cut short is written whole, for its lead-in has no other line to read it by
    const zero = readZeroLine(lines, from + k, line - 1)
    if (zero !== undefined) return [zero.line]
    return parseStickoutLine(l) !== undefined ? [l] : []
  })
}

/** The post's words where a run names no spot; the pause's keeps what it zeroes on. */
const FIND_UNCUT = '(Touch off Z where the stock top is still uncut, or keep Z0)'
const ON_SURFACE = '(Touch off Z on that surface, or keep Z0)'
const STAY = '(No move to a touch-off spot)'
/** The post's rapid to a spot: X and Y alone, at the clearance height. */
const SPOT_MOVE = /^(?:G0 )?(?:X-?[\d.]+(?: Y-?[\d.]+)?|Y-?[\d.]+)$/
/** What else the post writes from the retract to the marker (`GrblPost.toolChange`). */
const BEFORE_MARKER = /^(?:\(|M5$|G53 G0 |(?:G0 )?Z-?[\d.]+$|T\d+$)/
/** The first line of a later tool's change. */
const CHANGE_TO = '(Tool change to T'

/**
 * `program` for a run that names no touch-off spot (DF1692): its waits say no place, and the tool
 * does not move to one before them; it goes where it goes when a plan has no free place. Line for
 * line, so that the lines are the exported program's still: a stop, a resume and the record count
 * in those. `floors`: but for the spots on a floor that this run cuts first.
 * Doc: docs/modes/run-operations.md#where-a-wait-names-a-spot
 */
export function withoutSpots<P extends SenderProgram>(program: P, floors = false): P {
  const lines = [...program.lines]
  const { toolChanges } = program
  const keeps = new Set(
    floors ? toolChanges?.flatMap((c) => (c.floorLine === undefined ? [] : [c.line - 1])) : [],
  )
  // the marker each line stands before
  let marker = -1
  const markerOf = (i: number): number => {
    if (marker < i) {
      marker = lines.findIndex((l, k) => k >= i && MARKER.test(l))
      if (marker < 0) marker = lines.length
    }
    return marker
  }
  lines.forEach((line, i) => {
    if (line.startsWith('(Touch off Z here, ') && !keeps.has(markerOf(i)))
      lines[i] = line.endsWith(' on that surface)') ? ON_SURFACE : FIND_UNCUT
    if (!MARKER.test(line) || !MARKER_PAUSE.test(lines[i + 1] ?? '')) return
    lines[i + 1] = lines[i + 1]!.replace('stock top if uncut', 'uncut stock top')
    if (keeps.has(i)) return
    for (let k = i - 1; k >= 0 && !lines[k]!.startsWith(CHANGE_TO); k--) {
      // (after the pause every word is stated again: no later line counts on this one)
      if (SPOT_MOVE.test(lines[k]!)) lines[k] = STAY
      else if (!BEFORE_MARKER.test(lines[k]!)) break
    }
  })
  return {
    ...program,
    lines,
    ...(toolChanges === undefined
      ? {}
      : {
          toolChanges: toolChanges.map(({ floorLine, ...c }) => ({
            ...c,
            ...(c.place === undefined ? {} : { place: noSpot(c.place) }),
            ...(floors && floorLine !== undefined ? { floorLine } : {}),
          })),
        }),
  }
}

/** The tool change whose marker is on 1-based line `line` (DF718: also a lead-in's). */
export function toolChangeOnLine(
  lines: readonly string[],
  line: number,
): ToolChangeInfo | undefined {
  const m = MARKER.exec(lines[line - 1] ?? '')
  return m === null ? undefined : toolChangeAt(lines, line - 1, m)
}

/**
 * The Z reference level (mm, ≤ 0; 0: the stock top) of the tool change whose marker is on 1-based
 * line `line`: the plan's, else the text's. A program with a line that cannot be read never runs
 * (`unreadZeroLevels`).
 */
export function zeroLevelAt(
  program: Pick<SenderProgram, 'lines' | 'toolChanges'>,
  line: number,
): number {
  const tc = toolChangeOnLine(program.lines, line)
  return tc === undefined ? 0 : (withPlace(tc, program, line - 1).level ?? 0)
}

/** A `Z0 for tool` line whose level is not known for certain. */
export interface UnreadZeroLevel {
  /** 1-based. */
  readonly line: number
  readonly tool: number
}

/**
 * DF1552: the program's `Z0 for tool` lines that do not say how deep the surface is: the name was
 * so long that an earlier version cut the depth off, or no marker follows closely enough to be the
 * line's own. Taken for the stock top the tool would cut at a wrong height, so such a program is
 * refused (docs/modes/z-reference.md#a-long-surface-name-df1552).
 */
export function unreadZeroLevels(
  program: Pick<SenderProgram, 'lines' | 'toolChanges'>,
): UnreadZeroLevel[] {
  const { lines } = program
  const out: UnreadZeroLevel[] = []
  let last: number | undefined
  lines.forEach((text, i) => {
    if (!text.startsWith('(Z0 for tool ')) return
    const tool = readZeroLine(lines, i, i)?.tool
    if (tool === undefined) return
    const after = lines.slice(i + 1, i + 1 + ZREF_LOOKBACK).findIndex((l) => MARKER.test(l))
    if (after >= 0) {
      const marker = i + 1 + after
      const tc = toolChangeOnLine(lines, marker + 1)!
      if (tc.n === tool && withPlace(tc, program, marker).level !== undefined) return
    } else {
      // a part of a program may end between the line and its marker ("Stop after")
      last ??= lines.findLastIndex((l) => MARKER.test(l))
      if (last < i) return
    }
    out.push({ line: i + 1, tool })
  })
  return out
}

/** What a refusal says of it (the file's own refusal and the host's). */
export const unreadZeroText = (u: UnreadZeroLevel): string =>
  `the depth of the surface tool ${u.tool} is zeroed on is cut off: export the program again`

/**
 * Who held the machine (hardening DF82): `app` – DFYOM sent the `!`; `machine` – a hold DFYOM did
 * not send (the controller's feed-hold button or pin, or its safety door).
 */
export type HoldSource = 'app' | 'machine'

export interface PhaseChange {
  readonly phase: RunPhase
  /** In `held`: who held the run (`machine`: the hold button or the safety door, DF82). */
  readonly heldBy?: HoldSource
  readonly toolChange?: ToolChangeInfo
  readonly headChange?: HeadWait
  /** The `M0`'s message (its preceding comment) in `programPause`. */
  readonly message?: string
}

export interface RunProgress {
  /** Lines acknowledged (a tool change's skipped `M0` counts). */
  readonly done: number
  readonly total: number
  /** Current section, or the tool change / pause text while waiting. */
  readonly label: string
}

export interface RunEvents {
  readonly progress?: (p: RunProgress) => void
  readonly phase?: (p: PhaseChange) => void
}

export interface RunSummary {
  readonly lines: number
  /** Clock seconds without waits for the user (tool changes, `M0` pauses, holds). */
  readonly seconds: number
  /** Clock seconds from start to end, waits included. */
  readonly elapsedSeconds: number
  readonly toolChanges: number
  readonly pauses: number
}

export interface ControllerInfo {
  /** `$I` version, e.g. `1.1h.20190830`. */
  readonly version: string
  /** `$I`'s user string (`[VER:…:<label>]`), when set. */
  readonly label?: string
  /** `$I`'s `[OPT:]` (DF174): option letters, planner blocks, RX bytes; absent when not printed. */
  readonly build?: BuildOptions
  /** `$$` values by setting number. */
  readonly settings: Readonly<Record<string, number>>
  /** G54 in machine coordinates (mm). */
  readonly workZero: Vec3
  /** `$G` words. */
  readonly modes: readonly string[]
}

/** The latest status report, positions in mm. */
export interface SenderStatus {
  /** As reported, e.g. `Hold:0`. */
  readonly state: string
  readonly mpos: Vec3
  readonly wpos: Vec3
  readonly wco: Vec3
  /** mm/min. */
  readonly feed: number
  readonly spindle: number
  readonly buffer?: { readonly blocks: number; readonly rx: number }
  /** The last `Ov` (GRBL sends it every 10–20 reports); absent until the first. */
  readonly overrides?: Overrides
  /** `Ln:`: the `N` number executing (a controller built with line numbers only, DF129). */
  readonly line?: number
  /**
   * `Pn:` of this report: the input pins active now (`XYZ` limits, `P` probe, `D` door, `H` hold,
   * `R` reset, `S` cycle start); absent when none (DF134, docs/architecture/grbl.md#status-reports).
   */
  readonly pins?: string
  /**
   * RV1: the spindle's direction from the last `A:` (`S` → `cw`, `C` → `ccw`), kept between
   * reports like `Ov` (GRBL sends `A:` only with `Ov`); absent = off or not reported yet.
   * Doc: docs/modes/run-machine.md#spindle-while-jogging-rv1
   */
  readonly spindleDirection?: 'cw' | 'ccw'
}

export type SenderEvent =
  | { readonly kind: 'alarm'; readonly code: number; readonly text: string }
  | {
      readonly kind: 'error'
      readonly code: number
      readonly text: string
      readonly line?: number
    }
  | { readonly kind: 'message'; readonly text: string }
  /**
   * The controller restarted (banner): after our reset or by itself. `positionLost`: a banner we
   * did not cause was followed by `Alarm` (or no report), or it ended a run (DF87 follow-up).
   */
  | { readonly kind: 'reset'; readonly expected: boolean; readonly positionLost: boolean }
  | { readonly kind: 'connectionLost'; readonly reason: string }

export interface SenderOptions {
  /** Character counting (default) or one line in flight (debugging). */
  readonly mode?: 'charCount' | 'sendResponse'
  /** Status poll interval in clock time (default 200 ms). */
  readonly pollMs?: number
  /** Wall time for the handshake and the status-reply watchdog. */
  readonly timers: TimerHost
  /** Wall time to wait for the banner (default 2 s) and for a status reply (default 2 s). */
  readonly bannerTimeoutMs?: number
  readonly statusTimeoutMs?: number
  /** Clock time a controlled stop waits for `Hold:0` before the reset (default 5 s). */
  readonly holdTimeoutMs?: number
  /**
   * Clock time a command may wait for its reply (default 10 s; `$H`: `homingTimeoutMs` of the
   * controller's `$$`) → `machine.connection`.
   */
  readonly commandTimeoutMs?: number
  /**
   * Clock time the machine may report `Idle` while a line waits for its `ok` (default 5 s, plus
   * the dwells in flight) before the `ok` counts as lost → `machine.connection`.
   */
  readonly ackTimeoutMs?: number
  readonly log?: Logger
}

interface PendingCommand {
  readonly line: string
  readonly replies: GrblLine[]
  readonly resolve: (r: AppResult<readonly GrblLine[]>) => void
  /** Answered (or failed by an alarm, a timeout, a reset): later replies only free its bytes. */
  settled: boolean
  cancelTimeout?: (() => void) | undefined
  /** DF1660: an operator's jog: its lost `ok` does not end the connection. */
  readonly jog: boolean
  /** When it was written (wall). */
  sentAt?: number
  /** MPos as it was written, when a report shows the machine at rest there with nothing else sent. */
  sentFrom?: Vec3 | undefined
}

/** DF1660: how often `$G` is asked after a lost jog, and the clock time each may take. */
const JOG_CHECK_ASKS = 3
const JOG_CHECK_MS = 1000
/** Clock time the controller may take to stand still and quiet once `$G` is answered. */
const JOG_CHECK_REST_MS = 5000
/** Entries of the wire log kept (`?` and its report are two, five times a second). */
const WIRE_ENTRIES = 200

/**
 * DF1660: after a lost jog, nothing is sent but `$G` until the answers are in step again. `[GC:…]`
 * is the mark: GRBL answers in order, so an `ok` before it is the jog's and the one after it `$G`'s.
 */
interface JogCheck {
  readonly jogs: readonly PendingCommand[]
  asks: number
  /** `[GC:…]` came: the next `ok` is `$G`'s. */
  marked: boolean
  /** `$G` was answered: reports requested after this ordinal must show rest, without an answer more. */
  restFrom?: number | undefined
  cancel: () => void
}

type Sent =
  | { readonly bytes: number; readonly kind: 'program'; readonly index: number }
  | { readonly bytes: number; readonly kind: 'command'; readonly cmd: PendingCommand }

interface ActiveRun {
  /** Its lines not yet sent may be replaced at a head change (`replaceLines`). */
  program: SenderProgram
  readonly events: RunEvents
  readonly resolve: (r: AppResult<RunSummary>) => void
  /** Called after `resolve` (stop() waiters). */
  readonly onEnd: (() => void)[]
  readonly startedAt: number
  phase: RunPhase
  /** Index of the next line to send. */
  next: number
  /** Lines acknowledged (plus skipped tool-change `M0`s). */
  done: number
  /** Marker detected at `next`; waiting for every `ok` and `Idle`. */
  pendingToolChange?: ToolChangeInfo | undefined
  toolChange?: ToolChangeInfo | undefined
  /** DF234 LZ3: the head change ahead, the one waited at, and the marker line that may stream. */
  pendingHeadChange?: HeadWait | undefined
  headChange?: HeadWait | undefined
  headChangePassed?: number | undefined
  /** DF234 LZ4: commands move in feed at this wait (a test fire): a stop holds, then resets. */
  feeding?: boolean | undefined
  /** The head the program is in. */
  head: Head
  /** The last head change's number. */
  headChanges: number
  message?: string | undefined
  /** Start of the current wait for the user (clock ms). */
  waitingSince?: number | undefined
  waited: number
  toolChanges: number
  pauses: number
  /** The error the run ends with once the stop sequence is through (`undefined`: stopped). */
  failure?: AppError
  label: string
  /** `continueProgram()` at a tool change: send the marker (and skip its `M0`) when it fits. */
  sendMarker?: boolean
  /**
   * A hold kept while the run waits. `resumeFirst`: `hold()` during the wait, so `continueProgram()`
   * waits for `resume()`. `answered`: the hold became this prompt (DF683), which `continueProgram()`
   * alone ends; `resume()` is accepted and sends nothing.
   */
  holdAfterWait?: 'resumeFirst' | 'answered' | undefined
  /** In `programPause`: the last `M0` it prompts for, and `done` when the prompt came (DF683). */
  pause?: { readonly index: number; readonly done: number } | undefined
  /** The last `M0` whose prompt the operator answered (or whose cycle start came from the machine). */
  answeredPause: number
  /** `M0`s acknowledged without their prompt, nothing moved since (merged into a hold, DF683). */
  unprompted: number[]
  /**
   * In `held`: the `M0`s the machine may stand at, from the last report of a standstill (empty:
   * certainly none; absent: no such report yet). DF683
   */
  standingAt?: readonly number[] | undefined
  /** The first line after the last tool or head change, where the operator may have jogged or zeroed. */
  waitedAt?: number | undefined
  /** Where the motion before the `M0` at `index` ends (computed once, DF683). */
  pauseEnd?: { readonly index: number; readonly end: EndPoint } | undefined
  /** In `held`: who held it (DF82). */
  heldBy?: HoldSource | undefined
  /** In `held`: reports requested after this ordinal follow the hold (a later `Run` is a cycle start). */
  heldMark?: number | undefined
}

/** Which wait `continueProgram()` would end: tool change `n`, the `n`-th pause, head change `n`. */
export type RunWait =
  { readonly toolChange: number } | { readonly pause: number } | { readonly headChange: number }

/** The phases in which the run waits at Idle and the app may send commands. */
const IDLE_WAITS: ReadonlySet<RunPhase> = new Set<RunPhase>(['toolChange', 'headChange'])

const DWELL = /G0*4(?![0-9.])[^P]*P\s*([0-9.]+)/i
const dwellMs = (line: string | undefined): number => {
  const m = line === undefined ? null : DWELL.exec(line.replace(/\([^)]*\)/g, ''))
  return m ? Number(m[1]) * 1000 || 0 : 0
}

type Waiter = (ok: boolean) => void

const encode = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

/** Every line ≤ 80 bytes as sent and printable ASCII without `?`, `!`, `~`. */
export function preflight(
  lines: readonly string[],
  where = 'GrblSender.preflight',
): AppResult<void> {
  const issues = []
  for (let i = 0; i < lines.length && issues.length < 50; i++) {
    const line = lines[i] ?? ''
    const path = ['lines', i]
    if (line.length + 1 > MAX_LINE_BYTES)
      issues.push({
        path,
        rule: 'lineLength',
        message: `line ${i + 1} is ${line.length + 1} bytes with its line end; GRBL takes ${MAX_LINE_BYTES}`,
        params: { line: i + 1, bytes: line.length + 1 },
      })
    for (let k = 0; k < line.length; k++) {
      const c = line.charCodeAt(k)
      if (c < 0x20 || c > 0x7e || c === 0x3f || c === 0x21 || c === 0x7e) {
        issues.push({
          path,
          rule: 'character',
          message: `line ${i + 1} contains ${c < 0x20 || c > 0x7e ? `byte 0x${c.toString(16)}` : `'${line[k]}'`}, which GRBL reads as a real-time command or rejects`,
          params: { line: i + 1, column: k + 1 },
        })
        break
      }
    }
  }
  if (issues.length === 0) return Ok(undefined)
  return fail('run.program', `${issues.length} line(s) cannot be sent to GRBL`, { issues, where })
}

const ZERO: Vec3 = [0, 0, 0]

export class GrblSender {
  private readonly mode: 'charCount' | 'sendResponse'
  private readonly pollMs: number
  private readonly log: Logger
  private readonly timers: TimerHost
  private connected = false
  private unsubscribe: (() => void) | undefined
  private unsubscribeClose: (() => void) | undefined
  private rxText = ''
  private inches = false

  private readonly commands: PendingCommand[] = []
  private readonly inflight: Sent[] = []
  private used = 0
  /** The RX bytes character counting fills: `$I`'s `[OPT:…,rx]` (DF174), else 128. */
  private rxBytes = RX_BUFFER_BYTES
  private run_: ActiveRun | undefined

  private latest: SenderStatus | undefined
  /** Status reports that said Hold (a command's reply timeout waits on through a hold, DF82). */
  private holdReports = 0
  private wco: Vec3 = ZERO
  private pollsWritten = 0
  private reportsSeen = 0
  private pollOutstandingSince: number | undefined
  /** When the last `?` was written (wall): an unanswered one is asked again (DF237). */
  private pollWrittenAt: number | undefined
  private cancelPoll: (() => void) | undefined
  private cancelWatchdog: (() => void) | undefined
  /** After ALARM:1/2 GRBL sends nothing (not even status) until a reset. */
  private critical = false
  /** Reports requested after this ordinal follow our last `~` (earlier ones may say Hold). */
  private resumeMark: number | undefined
  /** The last command acknowledgement: the state is known only from reports requested after it. */
  private motionMark = 0
  /** Reports requested after this ordinal follow the last line booked or acknowledged. */
  private ackMark = 0
  private idleWithLineSince: number | undefined
  /** G54 changed: positions wait for a report with `WCO` (WCO = G54 + G92 + TLO). */
  private wcoPending = true
  /** G54 and what is added to it, as the last `$#` said. */
  private lastOffsets: string | undefined
  /** DF1205: the `G92` and tool length offset active at the last `$#`; undefined: none. */
  workOffset: WorkOffset | undefined
  /** DF1205: G55–G59 that are not zero, from the same `$#`. */
  workSystems: WorkSystems = {}
  private overrides: Overrides | undefined
  /** Reports so far that said `Ov` themselves. */
  private ovReports = 0
  /** RV1: the spindle direction of the last `A:` (sent with `Ov`); cleared by a reset. */
  private spindleDirection: 'cw' | 'ccw' | undefined
  /** `$H` reply limit from the handshake's `$$` (DF87). */
  private homingMs = HOMING_TIMEOUT_FALLBACK_MS

  /**
   * Our last `!` (report ordinal when it went out), until a report requested after it shows the
   * machine out of Hold: a Hold meanwhile is ours (`holdBy` `app`), any other a `machine` hold (DF82).
   */
  private ownHoldMark: number | undefined
  /** The most free planner blocks seen (`Bf`): fewer means motion is left in the planner (DF683). */
  private mostFreeBlocks = 0
  /** Stop sequence: waiting for `Hold:0` after `!` (report ordinal must exceed the mark). */
  private holdMark: number | undefined
  private cancelHoldTimeout: (() => void) | undefined
  /** We sent `0x18` and expect the banner. */
  private expectingReset = false
  /** Fresh status needed after this report ordinal (tool change, end of program). */
  private freshMark: number | undefined
  private bannerWaiter: Waiter | undefined
  /** A banner we did not cause: sending waits for a status report that tells Alarm from not. */
  private checkingBanner = false
  private readonly bannerChecks: (() => void)[] = []

  /** DF1660: the check after a jog whose `ok` is missing. */
  private jogCheck: JogCheck | undefined
  /** DF1660: the last bytes both ways, for the log when an `ok` is missing. */
  /** Status reports received with bytes missing, for the log (DF1660). */
  private damagedReports = 0
  private readonly wire: { readonly at: number; readonly text: string; readonly poll: boolean }[] =
    []

  /** The last status report as the controller printed it. */
  reportText = ''

  private readonly commandListeners = new Set<(line: string, replies: readonly string[]) => void>()
  private readonly statusListeners = new Set<(s: SenderStatus) => void>()
  private readonly eventListeners = new Set<(e: SenderEvent) => void>()

  constructor(
    private readonly transport: ControllerTransport,
    private readonly clock: Clock,
    private readonly opts: SenderOptions,
  ) {
    this.mode = opts.mode ?? 'charCount'
    this.pollMs = opts.pollMs ?? 200
    this.timers = opts.timers
    this.log = (opts.log ?? noopLogger).child({ scope: 'run.sender' })
  }

  // ── Public API ──────────────────────────────────────────────────────────────────────────

  get isConnected(): boolean {
    return this.connected
  }

  /** The latest status report, if any. */
  get status(): SenderStatus | undefined {
    return this.latest
  }

  /** The current run's phase, if a program runs. */
  get phase(): RunPhase | undefined {
    return this.run_?.phase
  }

  /**
   * Who holds the machine while the last report says `Hold` (DF82): `app` after our `!`,
   * `machine` for a hold we did not send (the controller's hold button or pin). Not at an `M0`
   * pause (the program's own hold). Docs: docs/modes/run.md#external-holds-df82
   */
  get holdBy(): HoldSource | undefined {
    if (this.latest?.state.startsWith('Hold') !== true || this.run_?.phase === 'programPause')
      return undefined
    return this.ownHoldMark !== undefined ? 'app' : 'machine'
  }

  /** The current run's 1-based line (last acknowledged + 1). */
  get line(): number | undefined {
    return this.run_ === undefined
      ? undefined
      : Math.min(this.run_.done + 1, this.run_.program.lines.length)
  }

  /** The current run's lines written to the controller (DF84, read-only). */
  get sent(): number | undefined {
    return this.run_?.next
  }

  /** The current run's lines acknowledged (DF84, read-only). */
  get acknowledged(): number | undefined {
    return this.run_?.done
  }

  /** What `continueProgram()` would end, if the run waits. */
  get wait(): RunWait | undefined {
    const run = this.run_
    if (run?.phase === 'toolChange' && run.toolChange !== undefined)
      return { toolChange: run.toolChange.n }
    if (run?.phase === 'programPause') return { pause: run.pauses + 1 }
    if (run?.phase === 'headChange' && run.headChange !== undefined)
      return { headChange: run.headChange.n }
    return undefined
  }

  /** `hold()` came during the wait: `continueProgram()` is refused until `resume()`. */
  get pausedAtWait(): boolean {
    const run = this.run_
    return run?.holdAfterWait === 'resumeFirst' && this.wait !== undefined
  }

  /**
   * The next decision waits for a status report (tool change ahead, end of program, stop): a
   * `max` clock should not idle at real time meanwhile.
   */
  get needsStatus(): boolean {
    const phase = this.run_?.phase
    return (
      (phase === 'streaming' && this.freshMark !== undefined) ||
      (phase === 'stopping' && this.holdMark !== undefined)
    )
  }

  onStatus(listener: (s: SenderStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  /** DF1205: every command (not a program's lines) with its answer, once it is answered. */
  onCommand(listener: (line: string, replies: readonly string[]) => void): () => void {
    this.commandListeners.add(listener)
    return () => this.commandListeners.delete(listener)
  }

  onEvent(listener: (e: SenderEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  /**
   * Handshake: banner (≤ 2 s wall, else one `0x18` and again), `$I` (version 1.1), `$$`, `$#`,
   * `$G`; then status polling starts.
   */
  async connect(): AsyncAppResult<ControllerInfo> {
    const where = 'GrblSender.connect'
    if (this.connected || this.unsubscribe !== undefined)
      return fail('run.busy', 'the sender is already connected', { where })
    this.unsubscribe = this.transport.onData((b) => this.onData(b))
    // a serial port that closes by itself (cable pulled) fails the connection at once
    this.unsubscribeClose = this.transport.onClose?.((reason) => {
      if (this.connected) this.connectionLost(`port closed: ${reason}`)
      else this.bannerWaiter?.(false)
    })
    let banner = await this.waitForBanner()
    if (!banner) {
      this.log.warn('no banner; sending a soft reset')
      this.writeBytes(Uint8Array.of(REALTIME.reset))
      banner = await this.waitForBanner()
    }
    if (!banner) {
      this.disposeIo()
      return fail('machine.connection', 'no GRBL banner from the controller', { where })
    }
    this.connected = true
    const ver = await this.request('$I')
    if (ver.isErr()) return this.connectFailed(ver.unwrapErr(), where)
    const build = parseBuildInfo(ver.unwrap())
    const version = build.version
    // DF174: the build's RX buffer for character counting (nothing is in flight yet)
    this.rxBytes = rxBufferBytes(build.options)
    if (!version.startsWith('1.1'))
      return this.connectFailed(
        new AppError('machine.connection', `unsupported controller ${version || '(no version)'}`, {
          where,
          data: { version },
        }),
        where,
      )
    const set = await this.request('$$')
    if (set.isErr()) return this.connectFailed(set.unwrapErr(), where)
    const settings = parseSettings(set.unwrap())
    this.inches = (settings.get(13) ?? 0) !== 0
    this.homingMs = homingTimeoutMs(settings)
    const g54 = await this.readWorkZero()
    if (g54.isErr()) return this.connectFailed(g54.unwrapErr(), where)
    const modes = await this.request('$G')
    if (modes.isErr()) return this.connectFailed(modes.unwrapErr(), where)
    this.startPolling()
    if ((await this.freshStatus()) === undefined)
      return this.connectFailed(
        new AppError('machine.connection', 'no status report from the controller', { where }),
        where,
      )
    const info: ControllerInfo = {
      version,
      ...(build.label === undefined ? {} : { label: build.label }),
      ...(build.options === undefined ? {} : { build: build.options }),
      settings: Object.fromEntries([...settings].map(([k, v]) => [String(k), v])),
      workZero: g54.unwrap(),
      modes: parseModes(modes.unwrap()),
    }
    return Ok(info)
  }

  /**
   * One line when no program streams (or while a tool change waits): `$H`, `$J=`, `G10`, …
   * `timeoutMs`: clock time to wait for its reply instead of the default (a probe cycle).
   * `jog`: an operator's jog; when its `ok` is lost it fails alone (`isJogUnconfirmed`, DF1660).
   */
  async command(
    line: string,
    opts: { readonly timeoutMs?: number; readonly jog?: boolean } = {},
  ): AsyncAppResult<readonly string[]> {
    const r = await this.request(line, opts.timeoutMs, opts.jog)
    return r.map((replies) => replies.map(lineText))
  }

  /**
   * Hardening DF233: `$$` again (after a settings write, docs/modes/run-grbl-settings.md#the-write):
   * by setting number; `$13` (inch reports) and the `$H` time limit follow it.
   */
  async readSettings(): AsyncAppResult<Record<string, number>> {
    const r = await this.request('$$')
    if (r.isErr()) return Err(r.unwrapErr())
    const settings = parseSettings(r.unwrap())
    this.inches = (settings.get(13) ?? 0) !== 0
    this.homingMs = homingTimeoutMs(settings)
    return Ok(Object.fromEntries([...settings].map(([k, v]) => [String(k), v])))
  }

  /** `$G`: the modal words (`M5`, `S0`, …); GRBL answers it in Alarm too. */
  async readModes(): AsyncAppResult<readonly string[]> {
    const r = await this.request('$G')
    return r.map((replies) => parseModes(replies))
  }

  /** G54 in machine coordinates, read with `$#`. */
  async readWorkZero(): AsyncAppResult<Vec3> {
    const r = await this.request('$#')
    if (r.isErr()) return Err(r.unwrapErr())
    const params = parseParameters(r.unwrap(), this.inches)
    const g54 = params.get('G54')
    if (g54 === undefined)
      return fail('machine.connection', 'no G54 in the $# report', {
        where: 'GrblSender.readWorkZero',
      })
    // WCO is G54 + G92 + TLO: take it from the next report with `WCO`, which GRBL sends after a change
    // DF1205: the same reply says what is added to G54; a controller without these lines has none
    const offset = activeOffset(params)
    const systems = otherSystems(params)
    const all = JSON.stringify([g54, offset, systems])
    if (this.lastOffsets !== all) this.wcoPending = true
    this.lastOffsets = all
    this.workOffset = offset
    this.workSystems = systems
    return Ok(g54)
  }

  /** Whether the last report's work offset is the controller's of now (no `WCO` outstanding). */
  get offsetKnown(): boolean {
    return !this.wcoPending
  }

  /**
   * A status report requested after this call (e.g. after `$H`, so the state is not stale);
   * undefined if none comes within the status timeout (wall). The answer to a `?` already out may be
   * older than this call: it does not count, and the next `?` goes out with it (DF1658).
   */
  freshStatus(): Promise<SenderStatus | undefined> {
    const mark = this.pollsWritten
    this.requestStatus()
    return new Promise((resolve) => {
      const cancel = this.timers.setTimeout(() => {
        off()
        resolve(undefined)
      }, this.opts.statusTimeoutMs ?? 2000)
      const off = this.onStatus((s) => {
        if (this.reportsSeen <= mark) this.requestStatus()
        if (this.reportsSeen <= mark || this.wcoPending) return
        off()
        cancel()
        resolve(s)
      })
    })
  }

  /**
   * DF234 LZ4: the overrides GRBL has now, from a report that says `Ov` itself: a status keeps the
   * last one, and GRBL leaves `Ov` out of most reports (also of the next one after a change, when
   * `WCO` is due). Undefined: none said it. Doc: docs/modes/run-laser.md#laser-steps
   */
  async freshOverrides(): Promise<Overrides | undefined> {
    // a `?` is answered before an override byte sent just ahead of it is taken: one report more
    if ((await this.freshStatus()) === undefined) return undefined
    for (let i = 0; i < OV_REPORTS; i++) {
      const seen = this.ovReports
      if ((await this.freshStatus()) === undefined) return undefined
      if (this.ovReports > seen) return this.overrides
    }
    return undefined
  }

  /**
   * DF234 LZ4: at a head change, program lines from index `from` on replaced one for one (the focus
   * moved); only lines not sent yet. Doc: docs/modes/run-laser.md#laser-steps
   */
  replaceLines(from: number, lines: readonly string[]): AppResult<void> {
    const where = 'GrblSender.replaceLines'
    const run = this.run_
    if (run?.phase !== 'headChange' || from <= run.next) return this.phaseError('replaceLines')
    const pf = preflight(lines, where)
    if (pf.isErr()) return Err(pf.unwrapErr())
    // (array spread, not splice: a program's lines overflow the stack as arguments, DF1321)
    const old = run.program.lines
    const all = [...old.slice(0, from), ...lines, ...old.slice(from + lines.length)]
    if (all.length !== run.program.lines.length) return this.phaseError('replaceLines')
    run.program = { ...run.program, lines: all }
    return Ok(undefined)
  }

  /**
   * DF1692: the X/Y zero was set elsewhere: once the run has cut, or when the piece was cut at the
   * zero before (`zeroKept`), the waits still ahead name no spot and nothing moves to one (`withoutSpots`, line for line; what is sent stays as it was).
   */
  zeroMoved(): void {
    const run = this.run_
    if (run === undefined) return
    const cut = firstCutLine(run.program.lines)
    if (run.program.zeroKept === true || (cut !== undefined && run.next >= cut))
      run.program = withoutSpots(run.program)
  }

  /** DF234 LZ4: a test fire's feed moves begin or end at a head change. */
  feeding(on: boolean): void {
    if (this.run_ !== undefined) this.run_.feeding = on
  }

  /** Writes a real-time byte at once. */
  realtime(byte: RealtimeCommand): AppResult<void> {
    if (!this.connected)
      return fail('machine.connection', 'not connected', { where: 'GrblSender.realtime' })
    if (byte === REALTIME.reset) this.expectingReset = true
    this.writeBytes(Uint8Array.of(byte))
    return Ok(undefined)
  }

  /**
   * Streams `program` (pre-flighted first). Resolves once the program ends: `Ok` when every line
   * is acknowledged and the machine is `Idle`; `machine.error`/`machine.alarm`/
   * `machine.connection`; `op.aborted` after `stop()`.
   */
  run(program: SenderProgram, events: RunEvents = {}): AsyncAppResult<RunSummary> {
    const where = 'GrblSender.run'
    if (!this.connected)
      return Promise.resolve(fail('machine.connection', 'not connected', { where }))
    if (this.run_ !== undefined)
      return Promise.resolve(fail('run.busy', 'a program is running', { where }))
    if (this.jogCheck !== undefined) return Promise.resolve(Err(jogUnconfirmed(where)))
    const pf = preflight(program.lines, where)
    if (pf.isErr()) return Promise.resolve(Err(pf.unwrapErr()))
    return new Promise((resolve) => {
      const run: ActiveRun = {
        program,
        events,
        resolve,
        onEnd: [],
        startedAt: this.clock.now(),
        phase: 'streaming',
        next: 0,
        done: 0,
        waited: 0,
        toolChanges: 0,
        pauses: 0,
        answeredPause: -1,
        head: 'spindle',
        headChanges: 0,
        unprompted: [],
        label: '',
      }
      this.run_ = run
      this.log.info({ lines: program.lines.length }, 'run started')
      this.emitPhase(run)
      this.emitProgress(run)
      if (program.lines.length === 0) this.awaitFresh()
      this.fill()
    })
  }

  /**
   * Feed hold (`!`) while streaming. While a tool change or pause waits, nothing moves: the hold
   * is kept, and `continueProgram()` is refused until `resume()`.
   */
  hold(): AppResult<void> {
    const run = this.run_
    if (run !== undefined && (IDLE_WAITS.has(run.phase) || run.phase === 'programPause')) {
      run.holdAfterWait = 'resumeFirst'
      return Ok(undefined)
    }
    if (run?.phase !== 'streaming') return this.phaseError('hold')
    this.writeBytes(Uint8Array.of(REALTIME.hold))
    run.heldBy = 'app'
    this.setPhase(run, 'held')
    return Ok(undefined)
  }

  /**
   * Cycle start (`~`) after `hold()`. Never while the machine may stand at an `M0` whose prompt was
   * not answered: the run then goes to `programPause` instead
   * (docs/modes/run.md#a-pause-that-meets-a-program-pause-df683).
   */
  resume(): AppResult<void> {
    const run = this.run_
    if (run?.holdAfterWait !== undefined && run.phase !== 'held') {
      run.holdAfterWait = undefined
      return Ok(undefined)
    }
    if (run?.phase !== 'held') return this.phaseError('resume')
    if (run.standingAt === undefined && this.pauseAhead(run))
      return fail('run.state', 'the machine has not reported that it stands still: try again', {
        where: 'GrblSender.resume',
        data: { phase: run.phase, state: this.latest?.state ?? 'Unknown' },
      })
    if (run.standingAt !== undefined && run.standingAt.length > 0) {
      this.promptPause(run, run.standingAt)
      return Ok(undefined)
    }
    this.cycleStart()
    this.setPhase(run, 'streaming')
    this.fill()
    return Ok(undefined)
  }

  /**
   * Leaves `toolChange` (sends the marker, skips its `M0`), `headChange` (the marker streams as a
   * comment: the host has switched the head) or `programPause` (`~`).
   */
  continueProgram(): AppResult<void> {
    const run = this.run_
    if (
      run?.holdAfterWait === 'resumeFirst' &&
      (IDLE_WAITS.has(run.phase) || run.phase === 'programPause')
    )
      return fail('run.state', 'the run is paused: resume it first', {
        where: 'GrblSender.continue',
        data: { phase: run.phase, paused: true },
      })
    if (run !== undefined && IDLE_WAITS.has(run.phase)) {
      // the user may have jogged or zeroed: continue only once all of it is done and acknowledged
      if (!this.idleNow() || this.inflight.length > 0 || this.commands.length > 0)
        return fail('run.state', 'wait until the machine is Idle and every command is done', {
          where: 'GrblSender.continue',
          data: { state: this.latest?.state ?? 'Unknown', phase: run.phase },
        })
      run.waitedAt = run.next
      if (run.headChange !== undefined) {
        run.head = run.headChange.to
        run.headChanges = run.headChange.n
        if (run.headChange.end !== true) run.headChangePassed = run.next
        run.headChange = undefined
        this.setPhase(run, 'streaming')
        // at the program's end no line follows: the next report ends the run
        if (run.done >= run.program.lines.length) this.awaitFresh()
        this.fill()
        return Ok(undefined)
      }
      run.toolChanges++
      run.toolChange = undefined
      run.sendMarker = true
      this.setPhase(run, 'streaming')
      this.fill()
      return Ok(undefined)
    }
    if (run?.phase === 'programPause') {
      // passed by the machine's cycle start already: a `~` now could pass the next `M0` (DF683)
      if (!this.pausePassed(run)) this.cycleStart()
      this.endPause(run)
      return Ok(undefined)
    }
    return this.phaseError('continue')
  }

  /**
   * Ends the run with `failure` by the controlled stop (DF234 LZ3: a head switch that could not be
   * written or read back); resolves once it has ended.
   */
  failRun(failure: AppError): Promise<void> {
    const run = this.run_
    if (run === undefined) return Promise.resolve()
    return new Promise((resolve) => {
      run.onEnd.push(resolve)
      // a stop already under way stays the user's stop
      if (run.phase !== 'stopping') this.stopSequence(run, failure)
    })
  }

  // ── Program pauses (docs/modes/run.md#a-pause-that-meets-a-program-pause-df683) ──────────

  /** An `M0` is in GRBL's buffer, or was acknowledged without its prompt. */
  private pauseAhead(run: ActiveRun): boolean {
    return (
      run.unprompted.length > 0 ||
      this.inflight.some((x) => x.kind === 'program' && isProgramPause(run.program.lines[x.index]))
    )
  }

  /**
   * The `M0`s a machine that stands still may be standing at, by the report just read: one merged
   * into this hold, and the oldest unacknowledged line unless the report proves motion is left.
   */
  private pausesHere(run: ActiveRun, report: StatusReport): readonly number[] {
    const oldest = this.inflight[0]
    if (oldest?.kind !== 'program' || !isProgramPause(run.program.lines[oldest.index]))
      return run.unprompted
    const { index } = oldest
    if (report.buffer !== undefined && report.buffer.blocks < this.mostFreeBlocks)
      return run.unprompted
    if (run.pauseEnd?.index !== index)
      run.pauseEnd = { index, end: endPointAt(run.program.lines, index, run.waitedAt) }
    if (!this.wcoPending && this.latest && awayFrom(run.pauseEnd.end, this.latest.wpos))
      return run.unprompted
    return [...run.unprompted, index]
  }

  private promptPause(run: ActiveRun, pauses: readonly number[]): void {
    run.message = pauses.map((i) => pauseMessageAt(run.program.lines, i)).join('; ')
    run.pause = { index: pauses.at(-1) ?? run.done, done: run.done }
    this.setPhase(run, 'programPause')
  }

  /** While the prompt shows, GRBL acknowledges nothing unless a cycle start we did not send came. */
  private pausePassed(run: ActiveRun): boolean {
    return run.pause !== undefined && run.done > run.pause.done
  }

  /** The prompt is answered (by the operator here, or at the machine): the run streams on. */
  private endPause(run: ActiveRun): void {
    run.pauses++
    run.message = undefined
    run.holdAfterWait = undefined
    run.answeredPause = Math.max(run.answeredPause, run.pause?.index ?? -1)
    run.pause = undefined
    run.unprompted = []
    this.setPhase(run, 'streaming')
    this.fill()
  }

  /** `~`; reports requested before it may still say Hold. */
  private cycleStart(): void {
    this.writeBytes(Uint8Array.of(REALTIME.resume))
    this.resumeMark = this.pollsWritten
  }

  /** The last report says Idle and was requested after the last command's acknowledgement. */
  private idleNow(): boolean {
    return this.latest?.state === 'Idle' && this.reportsSeen > this.motionMark
  }

  /**
   * Controlled stop: `!`, wait for `Hold:0` (≤ 5 s clock time), then `0x18` (in `toolChange`,
   * already Idle, only the reset). Resolves when the controller has restarted; the run resolves
   * `op.aborted`.
   */
  stop(): AsyncAppResult<void> {
    const run = this.run_
    if (run === undefined) return Promise.resolve(Ok(undefined))
    return new Promise((resolve) => {
      run.onEnd.push(() => resolve(Ok(undefined)))
      // a stop already under way: wait for it to reach the reset and end
      if (run.phase !== 'stopping') this.stopSequence(run, undefined)
    })
  }

  /**
   * Stops polling, fails what is pending and closes the transport. During a run the controller is
   * reset first (`0x18`: motion and spindle stop, GRBL's buffers are flushed), and so is it with
   * `reset` (a real machine: disconnect = reset, docs/modes/run.md#6-lost-connection-disconnect-and-reconnect).
   */
  async close(opts: { readonly reset?: boolean } = {}): AsyncAppResult<void> {
    const run = this.run_
    if ((run !== undefined || opts.reset === true) && this.connected) {
      this.expectingReset = true
      const reset = await this.transport.write(Uint8Array.of(REALTIME.reset))
      if (reset.isErr())
        this.log.warn({ err: reset.unwrapErr().toJSON() }, 'reset before close failed')
    }
    if (run !== undefined)
      this.finish(
        run,
        Err(new AppError('machine.connection', 'connection closed', { where: 'GrblSender.close' })),
      )
    const closed = new AppError('machine.connection', 'connection closed', {
      where: 'GrblSender.close',
    })
    this.endJogCheck(closed)
    this.failCommands(closed)
    this.connected = false
    this.disposeIo()
    return this.transport.close()
  }

  // ── Streaming ───────────────────────────────────────────────────────────────────────────

  private request(
    line: string,
    timeoutMs?: number,
    jog = false,
  ): AsyncAppResult<readonly GrblLine[]> {
    const where = 'GrblSender.command'
    if (!this.connected)
      return Promise.resolve(fail('machine.connection', 'not connected', { where }))
    if (this.jogCheck !== undefined) return Promise.resolve(Err(jogUnconfirmed(where)))
    const run = this.run_
    if (run !== undefined && !IDLE_WAITS.has(run.phase))
      return Promise.resolve(
        fail('run.state', `no commands while a program is ${run.phase}`, {
          where,
          data: { phase: run.phase },
        }),
      )
    // after a sent reset, commands wait for the banner
    if (this.critical && !this.expectingReset)
      return Promise.resolve(
        fail('run.state', 'the controller is in a critical alarm: reset it first', {
          where,
          data: { state: 'Alarm' },
        }),
      )
    const pf = preflight([line], where)
    if (pf.isErr()) return Promise.resolve(Err(pf.unwrapErr()))
    return new Promise((resolve) => {
      const cmd: PendingCommand = { line, replies: [], resolve, settled: false, jog }
      const ms =
        timeoutMs ?? (isHomingLine(line) ? this.homingMs : (this.opts.commandTimeoutMs ?? 10_000))
      const arm = (): (() => void) => {
        const holds = this.holdReports
        return this.clock.schedule(this.clock.now() + ms, () => {
          cmd.cancelTimeout = undefined
          if (cmd.settled) return
          // a feed hold (a paused Probe Z, DF82) keeps the reply back on purpose: wait on, a
          // whole timeout again after the last report of a hold
          // DF1660: nor does a jog's end the connection: Idle long enough finds it (lostAcknowledgement)
          const jogging = /^(Jog|Idle)/.test(this.latest?.state ?? '')
          if (this.holdReports > holds || (jogging && this.onlyJogs())) {
            cmd.cancelTimeout = arm()
            return
          }
          this.log.warn({ command: line, ms }, 'no reply to a command')
          this.connectionLost(`no reply to ${line}`)
        })
      }
      cmd.cancelTimeout = arm()
      this.commands.push(cmd)
      this.fill()
    })
  }

  private settle(cmd: PendingCommand, r: AppResult<readonly GrblLine[]>): void {
    if (cmd.settled) return
    cmd.settled = true
    // DF87: the `?` sent during a silent homing cycle may never be answered (GRBL forks drop it):
    // poll afresh at once, so the position after homing comes from a report asked for now
    if (isHomingLine(cmd.line) && this.connected) this.repoll()
    cmd.cancelTimeout?.()
    cmd.cancelTimeout = undefined
    cmd.resolve(r)
  }

  private fits(bytes: number): boolean {
    return this.mode === 'charCount'
      ? this.used + bytes <= this.rxBytes
      : this.inflight.length === 0
  }

  /** Sends what fits: queued commands first, then program lines. */
  private fill(): void {
    if (!this.connected || this.expectingReset || this.checkingBanner) return
    if (this.jogCheck !== undefined) return
    for (;;) {
      const cmd = this.commands[0]
      if (cmd !== undefined) {
        const n = cmd.line.length + 1
        if (!this.fits(n)) return
        this.commands.shift()
        this.book({ bytes: n, kind: 'command', cmd }, cmd.line)
        continue
      }
      const run = this.run_
      if (run?.phase !== 'streaming' || run.pendingToolChange !== undefined) return
      if (run.pendingHeadChange !== undefined) return
      const lines = run.program.lines
      if (run.sendMarker === true) {
        const marker = lines[run.next] ?? ''
        if (!this.fits(marker.length + 1)) return
        this.book({ bytes: marker.length + 1, kind: 'program', index: run.next }, marker)
        run.sendMarker = false
        run.next += 2
        run.done++ // the skipped M0
        continue
      }
      const line = lines[run.next]
      if (line === undefined) return
      const m = MARKER.exec(line)
      if (m && MARKER_PAUSE.test(lines[run.next + 1] ?? '')) {
        run.pendingToolChange = withPlace(toolChangeAt(lines, run.next, m), run.program, run.next)
        this.log.debug({ tool: run.pendingToolChange.n, line: run.next + 1 }, 'tool change ahead')
        this.awaitFresh()
        return
      }
      // DF234 LZ3: nothing from a head change on is sent before the host has switched the head
      const head = run.headChangePassed === run.next ? undefined : parseHeadChange(line)
      if (head !== undefined) {
        run.pendingHeadChange = { ...head, line: run.next + 1 }
        this.log.debug({ ...run.pendingHeadChange }, 'head change ahead')
        this.awaitFresh()
        return
      }
      const n = line.length + 1
      if (!this.fits(n)) return
      this.book({ bytes: n, kind: 'program', index: run.next }, line)
      run.next++
    }
  }

  /** Books the line against the RX buffer, then writes it (an answer can only follow). */
  private book(sent: Sent, line: string): void {
    this.ackMark = this.pollsWritten
    this.idleWithLineSince = undefined
    if (sent.kind === 'command') {
      sent.cmd.sentAt = this.timers.now()
      const atRest = this.inflight.length === 0 && !this.wcoPending && this.idleNow()
      sent.cmd.sentFrom = atRest ? this.latest?.mpos : undefined
    }
    this.inflight.push(sent)
    this.used += sent.bytes
    if (sent.kind === 'command' && isHomingLine(line)) this.showHoming()
    if (sent.kind === 'program' && this.log.isLevelEnabled('trace'))
      this.log.trace({ line: sent.index + 1 }, 'line sent')
    this.writeBytes(encode(`${line}\n`))
  }

  private writeBytes(bytes: Uint8Array): void {
    const byte = bytes.length === 1 ? bytes[0]! : undefined
    this.noteWire(
      byte === undefined
        ? `> ${String.fromCharCode(...bytes).trimEnd()}`
        : `> 0x${byte.toString(16)}`,
      byte === REALTIME.status,
    )
    if (bytes.length === 1 && bytes[0] === REALTIME.hold) this.ownHoldMark = this.pollsWritten
    void this.transport.write(bytes).then((r) => {
      if (r.isErr()) this.connectionLost(`write failed: ${r.unwrapErr().message}`)
    })
  }

  // ── Receiving ───────────────────────────────────────────────────────────────────────────

  private onData(bytes: Uint8Array): void {
    let text = this.rxText
    for (const b of bytes) text += String.fromCharCode(b)
    const parts = text.split('\r\n')
    this.rxText = parts.pop() ?? ''
    for (const raw of parts)
      if (raw !== '') {
        const l = parseLine(raw)
        this.noteWire(`< ${raw}`, l.kind === 'status')
        if (l.kind === 'status') this.reportText = raw
        else if (raw.includes('|')) this.damagedReports++
        this.onLine(l)
      }
  }

  private onLine(l: GrblLine): void {
    switch (l.kind) {
      case 'ok':
      case 'error':
        return this.jogCheck === undefined ? this.onAck(l) : this.onCheckAnswer(this.jogCheck, l)
      case 'status':
        return this.onStatusReport(l.report)
      case 'alarm':
        return this.onAlarm(l.code)
      case 'banner':
        return this.onBanner(l.line)
      case 'message':
        if (l.text === 'Reset to continue') this.critical = true
        this.emit({ kind: 'message', text: l.text })
        this.collect(l)
        return
      case 'feedback':
        if (this.jogCheck !== undefined && l.tag === 'GC') this.jogCheck.marked = true
        this.collect(l)
        return
      default:
        this.collect(l)
    }
  }

  /** Replies before a command's `ok` (`$#`, `$$`, `[MSG:…]` of `$X`) belong to that command. */
  private collect(l: GrblLine): void {
    const oldest = this.inflight[0]
    if (oldest?.kind === 'command') oldest.cmd.replies.push(l)
  }

  private onAck(l: Extract<GrblLine, { kind: 'ok' | 'error' }>): void {
    const sent = this.inflight.shift()
    if (sent === undefined) {
      this.log.warn({ reply: lineText(l) }, 'acknowledgement without a line in flight')
      return
    }
    this.used -= sent.bytes
    this.ackMark = this.pollsWritten
    this.idleWithLineSince = undefined
    if (sent.kind === 'command') {
      this.motionMark = this.pollsWritten
      if (this.commandListeners.size > 0) {
        const replies = [...sent.cmd.replies, l].map(lineText)
        for (const f of [...this.commandListeners]) f(sent.cmd.line, replies)
      }
      if (l.kind === 'ok') this.settle(sent.cmd, Ok(sent.cmd.replies))
      else
        this.settle(
          sent.cmd,
          fail('machine.error', `error:${l.code} ${errorText(l.code)}`, {
            where: 'GrblSender.command',
            data: { code: l.code, text: errorText(l.code), command: sent.cmd.line },
          }),
        )
      this.fill()
      return
    }
    const run = this.run_
    if (run === undefined) return // a stale line of a finished run (e.g. error:9 after an alarm)
    run.done++
    if (this.log.isLevelEnabled('trace'))
      this.log.trace({ line: sent.index + 1 }, 'line acknowledged')
    if (l.kind === 'error') {
      if (run.phase === 'stopping') return
      const text = errorText(l.code)
      this.emit({ kind: 'error', code: l.code, text, line: sent.index + 1 })
      this.stopSequence(
        run,
        new AppError('machine.error', `line ${sent.index + 1}: error:${l.code} ${text}`, {
          where: 'GrblSender.run',
          data: { code: l.code, line: sent.index + 1, text },
        }),
      )
      return
    }
    // DF683: GRBL merged this `M0` into a hold (or the machine's cycle start passed it): reports tell
    if (
      run.phase !== 'programPause' &&
      sent.index > run.answeredPause &&
      isProgramPause(run.program.lines[sent.index])
    )
      run.unprompted.push(sent.index)
    this.emitProgress(run)
    if (
      run.done >= run.program.lines.length ||
      run.pendingToolChange !== undefined ||
      run.pendingHeadChange !== undefined
    )
      if (this.programInflight() === 0) this.awaitFresh()
    this.fill()
  }

  private onStatusReport(report: StatusReport): void {
    // one report per `?`: an extra one (a dropped poll answered late) never runs ahead of the polls
    this.reportsSeen = Math.min(this.reportsSeen + 1, this.pollsWritten)
    if (report.state === 'Hold') this.holdReports++
    this.pollOutstandingSince = undefined
    const p = positions(report, this.wco, this.inches)
    if (report.wco !== undefined && p !== undefined) {
      this.wco = p.wco
      this.wcoPending = false
    }
    const prev = this.latest
    // a report requested after our `!` that is no longer Hold: our hold is over (DF82)
    if (
      this.ownHoldMark !== undefined &&
      this.reportsSeen > this.ownHoldMark &&
      report.state !== 'Hold'
    )
      this.ownHoldMark = undefined
    if (report.overrides !== undefined) {
      this.overrides = report.overrides
      this.ovReports++
    }
    // `A:` comes with `Ov` only: a report with `Ov` and no `A:` says every accessory is off
    if (report.overrides !== undefined || report.accessories !== undefined) {
      const a = report.accessories ?? ''
      this.spindleDirection = a.includes('S') ? 'cw' : a.includes('C') ? 'ccw' : undefined
    }
    if (report.buffer !== undefined)
      this.mostFreeBlocks = Math.max(this.mostFreeBlocks, report.buffer.blocks)
    const k = this.inches ? 25.4 : 1
    // DF87: while `$H` is out the machine homes, whatever a controller says meanwhile (`Idle`)
    const homing = report.state === 'Idle' && this.homingInFlight()
    this.latest = {
      state: homing ? 'Home' : stateText(report),
      mpos: p?.mpos ?? prev?.mpos ?? ZERO,
      wpos: p?.wpos ?? prev?.wpos ?? ZERO,
      wco: this.wco,
      feed: report.feed === undefined ? (prev?.feed ?? 0) : report.feed * k,
      spindle: report.spindle ?? prev?.spindle ?? 0,
      ...(report.buffer === undefined ? {} : { buffer: report.buffer }),
      ...(this.overrides === undefined ? {} : { overrides: this.overrides }),
      ...(report.line === undefined ? {} : { line: report.line }),
      ...(report.pins === undefined || report.pins === '' ? {} : { pins: report.pins }),
      ...(this.spindleDirection === undefined ? {} : { spindleDirection: this.spindleDirection }),
    }
    for (const l of [...this.statusListeners]) l(this.latest)
    if (this.lostAcknowledgement(report)) return
    this.afterStatus(report)
  }

  /**
   * Idle (in reports requested after the last line went out or was acknowledged) while a line
   * waits for its `ok`: GRBL has executed it, so the `ok` was lost. Dwells in flight extend the
   * allowance (GRBL reports Idle while it dwells).
   */
  private lostAcknowledgement(report: StatusReport): boolean {
    if (this.jogCheck !== undefined) {
      this.onCheckReport(this.jogCheck, report)
      return true
    }
    // `$H` has its own limit (homingTimeoutMs): a fork may report Idle while it homes (DF87)
    const waiting = this.inflight.some(
      (x) => x.kind === 'program' || (!x.cmd.settled && !isHomingLine(x.cmd.line)),
    )
    if (report.state !== 'Idle' || !waiting || this.reportsSeen <= this.ackMark) {
      this.idleWithLineSince = undefined
      return false
    }
    const now = this.clock.now()
    this.idleWithLineSince ??= now
    let allowance = this.opts.ackTimeoutMs ?? 5000
    const lines = this.run_?.program.lines
    for (const x of this.inflight)
      allowance += dwellMs(x.kind === 'program' ? lines?.[x.index] : x.cmd.line)
    if (now - this.idleWithLineSince <= allowance) return false
    const recover = this.onlyJogs()
    this.log.warn(
      { ms: now - this.idleWithLineSince, ...this.missingDetail(), recover },
      'acknowledgement missing',
    )
    if (recover) this.checkAfterJog()
    else this.connectionLost('acknowledgement missing')
    return true
  }

  // ── A jog without an answer (docs/modes/run-machine.md#a-jog-without-an-answer-df1660) ────

  /** Operator jogs are all that waits, in flight or queued, and nothing else is under way. */
  private onlyJogs(): boolean {
    return (
      this.run_ === undefined &&
      !this.critical &&
      !this.expectingReset &&
      !this.checkingBanner &&
      this.inflight.every((x) => x.kind === 'command' && x.cmd.jog) &&
      this.commands.every((x) => x.jog)
    )
  }

  /** Takes the jogs off the books (never sent again) and asks for `$G`. */
  private checkAfterJog(): void {
    const jogs = this.inflight.flatMap((x) => (x.kind === 'command' ? [x.cmd] : []))
    jogs.push(...this.commands.splice(0))
    for (const j of jogs) {
      j.cancelTimeout?.()
      j.cancelTimeout = undefined
    }
    this.inflight.length = 0
    this.used = 0
    this.idleWithLineSince = undefined
    this.jogCheck = { jogs, asks: 0, marked: false, cancel: () => {} }
    this.askInStep(this.jogCheck)
  }

  /**
   * `$G`, not an empty line: when the jog's line end was lost, the controller still holds the jog,
   * and a line end alone would start it. With `$G` behind it that line is an `error`.
   */
  private askInStep(check: JogCheck): void {
    check.cancel()
    if (check.asks >= JOG_CHECK_ASKS) {
      this.connectionLost('acknowledgement missing')
      return
    }
    check.asks++
    check.marked = false
    check.cancel = this.clock.schedule(this.clock.now() + JOG_CHECK_MS, () => this.askInStep(check))
    this.writeBytes(encode('$G\n'))
  }

  private onCheckAnswer(check: JogCheck, l: Extract<GrblLine, { kind: 'ok' | 'error' }>): void {
    if (l.kind === 'ok' && check.marked) {
      check.marked = false
      check.cancel()
      check.cancel = this.clock.schedule(this.clock.now() + JOG_CHECK_REST_MS, () =>
        this.connectionLost('acknowledgement missing'),
      )
      check.restFrom = this.pollsWritten
      this.requestStatus()
      return
    }
    this.log.warn({ reply: lineText(l) }, 'late answer to a jog')
    // GRBL may have taken the jog only now, when nobody expects it (ignored outside Jog)
    if (l.kind === 'ok') this.writeBytes(Uint8Array.of(REALTIME.jogCancel))
    if (check.restFrom !== undefined) check.restFrom = this.pollsWritten
    // the `$G` may have gone with the rest of the jog's line
    else if (l.kind === 'error') this.askInStep(check)
  }

  private onCheckReport(check: JogCheck, report: StatusReport): void {
    if (report.state === 'Jog' || report.state === 'Run') {
      this.writeBytes(Uint8Array.of(REALTIME.jogCancel))
      if (check.restFrom !== undefined) check.restFrom = this.pollsWritten
      return
    }
    if (check.restFrom === undefined || this.reportsSeen < check.restFrom + 2) return
    if (report.state !== 'Idle' && report.state !== 'Alarm') return
    this.log.info({ asks: check.asks, state: report.state }, 'answers in step again after a jog')
    this.endJogCheck(jogUnconfirmed('GrblSender.command'))
  }

  private endJogCheck(e: AppError): void {
    const check = this.jogCheck
    if (check === undefined) return
    this.jogCheck = undefined
    check.cancel()
    for (const j of check.jogs) this.settle(j, Err(e))
  }

  private noteWire(text: string, poll: boolean): void {
    this.wire.push({ at: this.timers.now(), text: text.slice(0, 120), poll })
    if (this.wire.length > WIRE_ENTRIES) this.wire.shift()
  }

  /**
   * For the log: what waits, and the bytes both ways with their time from the line's (polls only
   * around it). Not in a run: a program's lines are the user's.
   */
  private missingDetail(): object {
    const oldest = this.inflight[0]
    if (this.run_ !== undefined || oldest?.kind !== 'command') return { bytes: this.used }
    const from = oldest.cmd.sentAt ?? 0
    const { sentFrom } = oldest.cmd
    const mpos = this.latest?.mpos
    // with a second line in flight, the motion may be the other one's
    const known = sentFrom !== undefined && mpos !== undefined && this.inflight.length === 1
    return {
      line: oldest.cmd.line,
      lines: this.inflight.length,
      bytes: this.used,
      // moved: the line arrived and its `ok` was lost; still: the line did not arrive whole
      motion: !known ? 'unknown' : mpos.some((v, i) => v !== sentFrom[i]) ? 'moved' : 'still',
      sentFrom,
      mpos,
      damagedReports: this.damagedReports,
      unfinished: this.rxText.slice(0, 120),
      wire: this.wire
        .map((w) => ({ ...w, ms: Math.round(w.at - from) }))
        .filter((w) => w.ms >= -1000 && (!w.poll || w.ms <= 1000))
        .slice(-60)
        .map((w) => `${w.ms} ${w.text}`),
    }
  }

  private afterStatus(report: StatusReport): void {
    const run = this.run_
    if (run === undefined) return
    const state = stateText(report)
    // Never re-poll from here: on a virtual clock a reply comes at the same instant (livelock);
    // the next regular poll brings the next report.
    if (run.phase === 'stopping') {
      // motion has stopped after our `!` (a report requested after it)
      // (a held test fire's lines are never answered: DF1230)
      const commandsDone =
        run.feeding === true || !this.inflight.some((x) => x.kind === 'command' && !x.cmd.settled)
      if (this.holdMark !== undefined && this.reportsSeen > this.holdMark && commandsDone)
        if (state === 'Hold:0' || state === 'Idle' || report.state === 'Alarm') this.sendReset()
      return
    }
    const running = state === 'Run' || state === 'Idle'
    // the machine's own cycle start passed the `M0` whose prompt shows (DF683)
    if (
      run.phase === 'programPause' &&
      (this.pausePassed(run) || (running && run.pause !== undefined && run.done > run.pause.index))
    )
      this.endPause(run)
    // moving again: an `M0` acknowledged before was passed at the machine, not merged into a hold
    if (running) run.unprompted = []
    if ((run.phase === 'streaming' || run.phase === 'held') && STILL_STATES.has(state)) {
      // a report requested before our `~` still shows the hold we just left
      if (this.resumeMark !== undefined && this.reportsSeen <= this.resumeMark) return
      const pauses = this.pausesHere(run, report)
      if (state === 'Hold:0' && pauses.length > 0) {
        if (run.phase === 'held') run.holdAfterWait = 'answered'
        this.promptPause(run, pauses)
        return
      }
      if (run.phase === 'streaming') {
        // a hold we did not send (the hold button, the safety door), once motion has stopped (DF82)
        run.heldBy = 'machine'
        this.setPhase(run, 'held')
      }
      run.standingAt = pauses
      return
    }
    if (
      run.phase === 'held' &&
      run.heldMark !== undefined &&
      this.reportsSeen > run.heldMark &&
      running
    ) {
      // a cycle start we did not send (the controller's cycle-start button, DF82): streams on
      this.setPhase(run, 'streaming')
      this.fill()
      return
    }
    if (this.freshMark === undefined || this.reportsSeen <= this.freshMark) return
    if (run.phase !== 'streaming' || state !== 'Idle' || this.programInflight() > 0) return
    this.freshMark = undefined
    if (run.pendingToolChange !== undefined) {
      run.toolChange = run.pendingToolChange
      run.pendingToolChange = undefined
      this.log.debug({ tool: run.toolChange.n }, 'tool change')
      this.setPhase(run, 'toolChange')
      return
    }
    if (run.pendingHeadChange === undefined && run.done >= run.program.lines.length) {
      if (run.head === 'spindle') {
        this.finishOk(run)
        return
      }
      // a program that ends in the laser head: back to the spindle before the run ends
      run.pendingHeadChange = {
        n: run.headChanges + 1,
        to: 'spindle',
        line: run.program.lines.length,
        end: true,
      }
    }
    if (run.pendingHeadChange !== undefined) {
      run.headChange = run.pendingHeadChange
      run.pendingHeadChange = undefined
      this.log.debug({ ...run.headChange }, 'head change')
      this.setPhase(run, 'headChange')
    }
  }

  private onAlarm(code: number): void {
    const text = alarmText(code)
    // GRBL 1.1: hard and soft limits are critical (`[MSG:Reset to continue]`, nothing until a reset)
    if (code === 1 || code === 2) this.critical = true
    this.emit({ kind: 'alarm', code, text })
    const e = new AppError('machine.alarm', `ALARM:${code} ${text}`, {
      where: 'GrblSender.command',
      data: { code, text },
    })
    // commands not sent yet never run; in a critical alarm GRBL answers none in flight either
    for (const c of this.commands.splice(0)) this.settle(c, Err(e))
    if (this.critical) {
      for (const x of this.inflight) if (x.kind === 'command') this.settle(x.cmd, Err(e))
      this.endJogCheck(e)
    }
    const run = this.run_
    if (run === undefined) return
    if (run.phase === 'stopping') {
      run.failure ??= alarmError(code, run)
      return
    }
    // a probe at a tool change missed (ALARM:4/5): none of the program is in GRBL's buffers there,
    // so the run keeps waiting for unlock, another probe and continue (run-machine.md#probing-and-re-zero-m4)
    if (run.phase === 'toolChange' && (code === 4 || code === 5)) {
      this.log.debug({ code }, 'probe alarm at a tool change')
      return
    }
    this.log.debug({ code }, 'alarm during a run')
    this.finish(run, Err(alarmError(code, run)))
  }

  private onBanner(line: string): void {
    const expected = this.expectingReset
    this.expectingReset = false
    this.critical = false
    // GRBL restores the overrides on a reset
    if (this.overrides !== undefined) this.overrides = NO_OVERRIDES
    // and stops the spindle
    this.spindleDirection = undefined
    this.holdMark = undefined
    this.freshMark = undefined
    this.cancelHoldTimeout?.()
    this.cancelHoldTimeout = undefined
    this.endJogCheck(jogUnconfirmed('GrblSender.command'))
    // GRBL flushed its buffers: nothing in flight is acknowledged any more
    this.failCommands(
      expected
        ? new AppError('op.aborted', 'the controller was reset', { where: 'GrblSender' })
        : new AppError('machine.reset', 'the controller restarted by itself', {
            where: 'GrblSender',
          }),
      true,
    )
    this.inflight.length = 0
    this.used = 0
    this.pollOutstandingSince = undefined
    this.reportsSeen = this.pollsWritten
    this.resumeMark = undefined
    this.idleWithLineSince = undefined
    const waiter = this.bannerWaiter
    this.bannerWaiter = undefined
    if (waiter !== undefined) {
      this.log.debug({ line: line.slice(0, 120) }, 'banner')
      waiter(true)
      return
    }
    if (!this.connected) return
    const run = this.run_
    if (!expected)
      this.log.warn(
        { line: line.slice(0, 120), run: run?.phase },
        'the controller sent a banner without our reset',
      )
    if (run === undefined) {
      if (expected) this.emit({ kind: 'reset', expected, positionLost: false })
      // DF87 follow-up: some GRBL forks print the banner at the end of `$H` (or a reset happened
      // while idle, which keeps the position): ask for the state before calling the position lost
      else this.checkBanner()
      this.fill()
      return
    }
    // a run never survives a banner: a reset drops GRBL's buffers
    this.emit({ kind: 'reset', expected, positionLost: !expected })
    const failure =
      run.phase === 'stopping'
        ? (run.failure ??
          new AppError('op.aborted', 'the run was stopped', { where: 'GrblSender.stop' }))
        : expected
          ? new AppError('op.aborted', 'the controller was reset during the run', {
              where: 'GrblSender.run',
            })
          : new AppError('machine.reset', 'the controller restarted during the run', {
              where: 'GrblSender.run',
              data: { line: run.done + 1 },
            })
    this.finish(run, Err(failure))
    this.fill()
  }

  /**
   * A banner we did not cause, outside a run (docs/architecture/grbl.md#banner): sending waits for
   * a status report requested now. `Alarm` (a reset in motion, a power-up with `$22=1`) or no
   * report → position lost; any other state → GRBL kept the position (a soft reset while idle, or
   * a fork that re-prints its banner after `$H`). Then the `reset` event.
   */
  private checkBanner(): void {
    if (this.checkingBanner) return
    this.checkingBanner = true
    const mark = this.pollsWritten
    this.requestStatus()
    const done = (state: string | undefined): void => {
      off()
      cancel()
      if (!this.checkingBanner) return
      this.checkingBanner = false
      const positionLost = state === undefined || state.startsWith('Alarm')
      if (positionLost)
        this.log.warn({ state: state ?? 'no report' }, 'the controller restarted: position lost')
      else
        this.log.warn({ state }, `the controller printed a banner; state ${state}, position kept`)
      if (this.connected) this.emit({ kind: 'reset', expected: false, positionLost })
      for (const f of this.bannerChecks.splice(0)) f()
      this.fill()
    }
    const cancel = this.timers.setTimeout(() => done(undefined), this.opts.statusTimeoutMs ?? 2000)
    const off = this.onStatus((st) => {
      if (this.reportsSeen > mark) done(st.state)
    })
  }

  /** Resolves once no banner check is under way (at once if none). */
  bannerChecked(): Promise<void> {
    if (!this.checkingBanner) return Promise.resolve()
    return new Promise((resolve) => this.bannerChecks.push(resolve))
  }

  // ── Run state ───────────────────────────────────────────────────────────────────────────

  private programInflight(): number {
    let n = 0
    for (const s of this.inflight) if (s.kind === 'program') n++
    return n
  }

  /** Asks for a status report the next decision needs (one after this moment). */
  private awaitFresh(): void {
    this.freshMark = this.pollsWritten
    this.requestStatus()
  }

  private stopSequence(run: ActiveRun, failure: AppError | undefined): void {
    if (failure !== undefined) run.failure = failure
    run.pendingToolChange = undefined
    run.pendingHeadChange = undefined
    // a jog cancel stops no test fire: that is a program's feed move
    const wasIdleWait = IDLE_WAITS.has(run.phase) && run.feeding !== true
    this.setPhase(run, 'stopping')
    this.freshMark = undefined
    if (this.critical) {
      this.sendReset()
      return
    }
    // a reset during motion loses the position (ALARM:3): at a tool change the user may be
    // jogging, so cancel the jog; otherwise feed-hold. Reset once a later report shows it stopped.
    this.writeBytes(Uint8Array.of(wasIdleWait ? REALTIME.jogCancel : REALTIME.hold))
    this.holdMark = this.pollsWritten
    this.requestStatus()
    this.cancelHoldTimeout = this.clock.schedule(
      this.clock.now() + (this.opts.holdTimeoutMs ?? 5000),
      () => {
        this.cancelHoldTimeout = undefined
        if (this.holdMark === undefined) return
        this.log.warn('motion did not stop in time; resetting anyway')
        this.sendReset()
      },
    )
  }

  private sendReset(): void {
    this.holdMark = undefined
    this.cancelHoldTimeout?.()
    this.cancelHoldTimeout = undefined
    this.expectingReset = true
    this.writeBytes(Uint8Array.of(REALTIME.reset))
  }

  private finishOk(run: ActiveRun): void {
    const now = this.clock.now()
    this.finish(
      run,
      Ok({
        lines: run.program.lines.length,
        seconds: (now - run.startedAt - run.waited) / 1000,
        elapsedSeconds: (now - run.startedAt) / 1000,
        toolChanges: run.toolChanges,
        pauses: run.pauses,
      }),
    )
  }

  private finish(run: ActiveRun, result: AppResult<RunSummary>): void {
    if (this.run_ !== run) return
    this.run_ = undefined
    this.freshMark = undefined
    this.holdMark = undefined
    this.cancelHoldTimeout?.()
    this.cancelHoldTimeout = undefined
    this.endWait(run)
    run.phase = result.isOk()
      ? 'done'
      : result.unwrapErr().code === 'op.aborted'
        ? 'stopped'
        : 'failed'
    this.emitProgress(run)
    run.events.phase?.({ phase: run.phase })
    this.log.info(
      {
        phase: run.phase,
        lines: run.done,
        s: (this.clock.now() - run.startedAt) / 1000,
        ...(result.isErr() ? { code: result.unwrapErr().code } : {}),
      },
      'run ended',
    )
    run.resolve(result)
    for (const f of run.onEnd) f()
  }

  private setPhase(run: ActiveRun, phase: RunPhase): void {
    if (run.phase === phase) return
    const waiting = (p: RunPhase) => p === 'held' || p === 'programPause' || IDLE_WAITS.has(p)
    if (waiting(run.phase) && !waiting(phase)) this.endWait(run)
    if (!waiting(run.phase) && waiting(phase)) run.waitingSince = this.clock.now()
    if (phase === 'held') run.heldMark = this.pollsWritten
    else run.heldBy = run.heldMark = undefined
    run.standingAt = undefined
    run.phase = phase
    this.log.debug({ phase }, 'run phase')
    // DF138 F10: the progress (its label names the tool change) before the phase, so whoever
    // reacts to the wait reads the progress of that wait, not the last section's
    this.emitProgress(run)
    this.emitPhase(run)
  }

  private endWait(run: ActiveRun): void {
    if (run.waitingSince === undefined) return
    run.waited += this.clock.now() - run.waitingSince
    run.waitingSince = undefined
  }

  private emitPhase(run: ActiveRun): void {
    run.events.phase?.({
      phase: run.phase,
      ...(run.phase === 'held' && run.heldBy !== undefined ? { heldBy: run.heldBy } : {}),
      ...(run.phase === 'toolChange' && run.toolChange !== undefined
        ? { toolChange: run.toolChange }
        : {}),
      ...(run.phase === 'headChange' && run.headChange !== undefined
        ? { headChange: run.headChange }
        : {}),
      ...(run.phase === 'programPause' && run.message !== undefined
        ? { message: run.message }
        : {}),
    })
  }

  private emitProgress(run: ActiveRun): void {
    run.label =
      run.phase === 'toolChange' && run.toolChange !== undefined
        ? `Tool change ${run.toolChange.n}: ${run.toolChange.name}`
        : run.phase === 'programPause' && run.message !== undefined
          ? run.message
          : run.phase === 'headChange' && run.headChange !== undefined
            ? headChangeLabel(run.headChange)
            : sectionLabel(run.program, run.done + 1)
    run.events.progress?.({ done: run.done, total: run.program.lines.length, label: run.label })
  }

  private phaseError(action: string): AppResult<never> {
    const phase = this.run_?.phase ?? 'none'
    return fail('run.state', `cannot ${action} while the run is ${phase}`, {
      where: `GrblSender.${action}`,
      data: { phase },
    })
  }

  private emit(e: SenderEvent): void {
    for (const l of [...this.eventListeners]) l(e)
  }

  // ── Polling, watchdog and connection ────────────────────────────────────────────────────

  private requestStatus(): void {
    if (!this.connected || this.pollOutstandingSince !== undefined || this.critical) return
    this.pollOutstandingSince = this.timers.now()
    this.pollWrittenAt = this.pollOutstandingSince
    this.pollsWritten++
    this.writeBytes(Uint8Array.of(REALTIME.status))
  }

  /**
   * Hardening DF237: a `?` unanswered for a quarter of the status timeout is asked again (a reply
   * lost or garbled on the link must not end the connection); the watchdog still counts from the
   * first unanswered `?` (docs/modes/run.md#5-watchdogs).
   */
  private askAgain(): void {
    const since = this.pollOutstandingSince
    this.repoll()
    if (since !== undefined && this.pollOutstandingSince !== undefined)
      this.pollOutstandingSince = since
  }

  /** Forgets an outstanding `?` (maybe never answered) and polls again now. */
  private repoll(): void {
    this.pollOutstandingSince = undefined
    this.reportsSeen = this.pollsWritten
    this.requestStatus()
  }

  /**
   * `$H` is out: the state is `Home` until a report after it (real GRBL answers none during the
   * cycle, so the last report's `Idle` would stand for the whole cycle; DF87).
   */
  private showHoming(): void {
    const prev = this.latest
    if (prev === undefined || prev.state === 'Home') return
    this.latest = { ...prev, state: 'Home' }
    for (const l of [...this.statusListeners]) l(this.latest)
  }

  private startPolling(): void {
    const tick = () => {
      this.requestStatus()
      this.cancelPoll = this.clock.schedule(this.clock.now() + this.pollMs, tick)
    }
    tick()
    const limit = this.opts.statusTimeoutMs ?? 2000
    const watch = () => {
      const since = this.pollOutstandingSince
      const watched = since !== undefined && !this.critical && !this.homingInFlight()
      if (watched && this.timers.now() - since > limit) {
        this.log.warn({ ms: this.timers.now() - since }, 'status reply missing')
        this.connectionLost('no status reply')
        return
      }
      if (watched && this.timers.now() - (this.pollWrittenAt ?? since) >= limit / 4) {
        this.log.info({ ms: this.timers.now() - since }, 'status reply late; asking again')
        this.askAgain()
      }
      this.cancelWatchdog = this.timers.setTimeout(watch, limit / 4)
    }
    this.cancelWatchdog = this.timers.setTimeout(watch, limit / 4)
  }

  /**
   * Real GRBL runs no realtime protocol inside the homing cycle, so no `?` is answered until `$H`
   * ends: the status watchdog waits while `$H` is in flight; the `$H` command timeout still applies
   * (docs/modes/run.md#5-watchdogs).
   */
  private homingInFlight(): boolean {
    return this.inflight.some(
      (s) => s.kind === 'command' && isHomingLine(s.cmd.line) && !s.cmd.settled,
    )
  }

  private waitForBanner(): Promise<boolean> {
    return new Promise((resolve) => {
      const cancel = this.timers.setTimeout(() => {
        this.bannerWaiter = undefined
        resolve(false)
      }, this.opts.bannerTimeoutMs ?? 2000)
      this.bannerWaiter = (ok) => {
        cancel()
        resolve(ok)
      }
    })
  }

  private connectFailed(e: AppError, where: string): AppResult<never> {
    this.connected = false
    this.disposeIo()
    return Err(e.withContext(where))
  }

  private connectionLost(reason: string): void {
    if (!this.connected) return
    this.connected = false
    this.disposeIo()
    const e = new AppError('machine.connection', `connection lost: ${reason}`, {
      where: 'GrblSender',
      data: { reason },
    })
    this.emit({ kind: 'connectionLost', reason })
    this.endJogCheck(e)
    this.failCommands(e)
    const run = this.run_
    if (run !== undefined) this.finish(run, Err(e))
  }

  /** Fails the commands in flight and, unless `inflightOnly`, the queued ones. */
  private failCommands(e: AppError, inflightOnly = false): void {
    const pending = inflightOnly ? [] : this.commands.splice(0)
    for (const s of this.inflight)
      if (s.kind === 'command') {
        this.used -= s.bytes
        pending.push(s.cmd)
      }
    const rest = this.inflight.filter((s) => s.kind !== 'command')
    this.inflight.splice(0, this.inflight.length, ...rest)
    for (const c of pending) this.settle(c, Err(e))
  }

  private disposeIo(): void {
    this.cancelPoll?.()
    this.cancelWatchdog?.()
    this.cancelHoldTimeout?.()
    this.cancelPoll = this.cancelWatchdog = this.cancelHoldTimeout = undefined
    this.unsubscribe?.()
    this.unsubscribeClose?.()
    this.unsubscribe = this.unsubscribeClose = undefined
  }
}

function lineText(l: GrblLine): string {
  switch (l.kind) {
    case 'ok':
      return 'ok'
    case 'error':
      return `error:${l.code}`
    case 'alarm':
      return `ALARM:${l.code}`
    case 'message':
      return `[MSG:${l.text}]`
    case 'feedback':
      return `[${l.tag}:${l.text}]`
    case 'setting':
      return `$${l.n}=${l.value}`
    case 'banner':
      return `Grbl ${l.version}`
    case 'status':
      return `<${stateText(l.report)}>`
    case 'other':
      return l.text
  }
}

function alarmError(code: number, run: ActiveRun): AppError {
  return new AppError('machine.alarm', `ALARM:${code} ${alarmText(code)}`, {
    where: 'GrblSender.run',
    data: { code, line: run.done + 1, text: alarmText(code) },
  })
}

/** "Head change 1: laser IR 2 W", as the marker says. */
const headChangeLabel = (c: HeadChange): string =>
  headChangeLine(c)
    .replace(/^\(DFYOM HEAD CHANGE/, 'Head change')
    .slice(0, -1)

function sectionLabel(program: SenderProgram, line: number): string {
  let label = ''
  for (const s of program.sections) {
    if (s.fromLine > line) break
    label = s.label
  }
  return label
}
