// Test-only planner-time harness (hardening DF220, proposal-arcs.md slice A0): runs an exported
// program through the virtual machine's motion model and replays the export's no-acceleration
// estimate on the same text, so a toolpath change can be judged by machine time, not path length.
// Not app code. Doc: docs/plans/proposal-arcs.md (A0), baseline: docs/research/2026-12-04-planner-time-baseline.md
import { initialParserState, parseBlock, type Move } from '../../run/grbl/emulator/gcode'
import { streamProgram } from '../../run/grbl/sender.fixture'
import type { Machine } from '../../library/machine'
import type { Vec3 } from '../../toolpath/model'
import { machinePlanner, PlannerTimer } from '../../toolpath/motion-time'

/** Turns at least this sharp between two in-plane feed blocks count as XY corners (degrees). */
export const CORNER_DEGREES = 30

export interface FlatTime {
  /**
   * The export's `estimatedSeconds` formula: feeds at F, rapids at `$110–$112` per axis, no
   * acceleration, plus dwells; without the rapids it cannot time (see `skippedSeconds`).
   */
  readonly seconds: number
  /**
   * Rapids at the same rates that the export leaves out because it does not know where the
   * machine is: from the program start and from each DFYOM tool change up to the first X/Y rapid,
   * and `G53` moves. The virtual machine runs them, so `seconds + skippedSeconds` covers the same
   * motion as `PlannerTime.plannerSeconds`.
   */
  readonly skippedSeconds: number
  /** `G4` dwells, included in `seconds`. */
  readonly dwellSeconds: number
  /**
   * Junctions between two consecutive feed blocks (`G1`/`G2`/`G3` lines) that both stay at one Z
   * and turn by ≥ CORNER_DEGREES in XY: the corners an arc or a rounded ring could replace.
   * Arcs enter and leave along their first and last `$12` chord.
   */
  readonly xyCorners: number
  /**
   * DF220 A7: the export's planner-based estimate (`PlannerTimer`, from the machine's settings)
   * replayed over the same text: every move timed from where the virtual machine is (it starts at
   * the work zero as the estimate assumes), the planner emptied at each dwell, spindle change and
   * pause; plus dwells. `G53` lifts are timed with `HarnessFrame.tipAtHome` (as the export with
   * the Z headroom fields), else left out and the planner emptied. Undefined without acceleration.
   */
  readonly modelSeconds?: number
}

export interface PlannerTime extends FlatTime {
  /** Virtual-machine seconds without operator waits (`RunSummary.seconds`), dwells included. */
  readonly plannerSeconds: number
}

/** GRBL's line stripping (no comments or spaces, upper case), as the post's reparse test does. */
const code = (line: string) =>
  line
    .replace(/\([^)]*\)/g, '')
    .replace(/;.*$/, '')
    .replace(/\s/g, '')
    .toUpperCase()

const sub = (a: readonly number[], b: readonly number[]) => [a[0]! - b[0]!, a[1]! - b[1]!]

/**
 * Where the work zero is in machine coordinates and what the operator does (DF220 A7 follow-up).
 * Without `tipAtHome` the machine frame is the work frame (a `G53 G0 Z-1` goes to work Z −1, 11 mm
 * down from a 10 mm clearance) and each tool change continues from where the program left the
 * tool. With it the virtual machine starts at the work zero with G54 Z set so the top of the Z
 * travel (MPos −pull-off) is `tipAtHome` mm above Z0, the frame the export's estimate assumes
 * from the Z headroom fields (`tipAtHome` in z-headroom.ts); the replay times the `G53` lifts in
 * it; and at each tool-change wait the operator zeroes Z, leaving the tool at Z0 of its Z
 * reference (`operatorLines`), as the estimate assumes.
 */
export interface HarnessFrame {
  readonly tipAtHome?: number
}

/** "(Z0 for tool 2: Facing 1 floor, 1.00 below the stock top)" (post.ts `touchOff`). */
const Z0_BELOW = /^\(Z0 for tool \d+: .*, ([\d.]+) below the stock top\)$/

/**
 * Per tool-change wait (a marker followed by `M0`), in order: the operator's lines in
 * `HarnessFrame`, a rapid to Z0 of the tool's Z reference (the touch-off comment's level before
 * the marker, else the stock top), in the program's units.
 */
export function operatorLines(lines: readonly string[]): string[][] {
  const out: string[][] = []
  let level = '0'
  for (let i = 0; i < lines.length; i++) {
    const below = Z0_BELOW.exec(lines[i]!)
    if (below !== null) level = `-${below[1]!}`
    if (lines[i]!.startsWith('(DFYOM TOOL CHANGE') && code(lines[i + 1] ?? '').startsWith('M0')) {
      out.push([`G0 Z${level}`])
      level = '0'
    }
  }
  return out
}

/** The G54 Z offset (MPos of the work Z0) of `frame`; 0 without `tipAtHome`. */
function workOffsetZ(machine: Machine, frame: HarnessFrame): number {
  if (frame.tipAtHome === undefined) return 0
  return -machine.pullOff.mapOr(1, (q) => q.canonical) - frame.tipAtHome
}

/**
 * The export's `estimatedSeconds` formula (`programStats` in export.ts) replayed over the program
 * text with the virtual machine's parser (arcs as their `$12` chords), from machine zero.
 */
export function flatTime(
  lines: readonly string[],
  machine: Machine,
  frame: HarnessFrame = {},
): FlatTime {
  const rate = [machine.maxFeedRate.x, machine.maxFeedRate.y, machine.maxFeedRate.z].map(
    (q) => q.canonical,
  )
  const arcTolerance = machine.arcTolerance.mapOr(0.002, (q) => q.canonical)
  const wco: Vec3 = [0, 0, workOffsetZ(machine, frame)]
  const liftTimed = frame.tipAtHome !== undefined
  let state = initialParserState(wco, wco)
  const planner = machinePlanner(machine)
  const model =
    planner === undefined ? undefined : new PlannerTimer(rate as unknown as Vec3, planner)
  let seconds = 0
  let skippedSeconds = 0
  let dwellSeconds = 0
  /** Where the machine is is unknown to the export (start, after a tool change marker). */
  let unknown = true
  let xyCorners = 0
  const cosCorner = Math.cos((CORNER_DEGREES * Math.PI) / 180)
  /** Direction of the last feed chord when the previous block ended in one at constant Z. */
  let lastDir: readonly number[] | undefined
  const operator = liftTimed ? operatorLines(lines) : []
  let waits = 0
  let marker = false
  for (const line of lines) {
    const c = code(line)
    const wait = marker && c.startsWith('M0')
    marker = line.startsWith('(DFYOM TOOL CHANGE')
    if (marker) unknown = true
    if (c === '' || c.startsWith('$')) continue
    const parsed = parseBlock(c, state, { arcTolerance })
    if (parsed.isErr()) throw new Error(`error:${parsed.unwrapErr()} in "${line}"`)
    const p = parsed.unwrap()
    let pos = state.position
    let first = true
    for (const a of p.actions) {
      if (a.kind !== 'move') model?.stop()
      if (a.kind === 'dwell') {
        seconds += a.seconds
        dwellSeconds += a.seconds
        lastDir = undefined
      }
      if (a.kind !== 'move') continue
      const m: Move = a
      const d = [0, 1, 2].map((k) => m.target[k]! - pos[k]!)
      const len = Math.hypot(d[0]!, d[1]!, d[2]!)
      if (len < 1e-9) continue
      if (m.rapid) {
        const t = Math.max(...d.map((v, k) => Math.abs(v) / rate[k]!)) * 60
        if (unknown || c.includes('G53')) skippedSeconds += t
        else seconds += t
        if (c.includes('G53') && !liftTimed) model?.stop()
        else model?.line(pos, m.target, undefined)
        if (/[XY]/.test(c) && !c.includes('G53')) unknown = false
        lastDir = undefined
      } else {
        seconds += (len / m.feed) * 60
        model?.line(pos, m.target, m.feed)
        const flat = Math.abs(d[2]!) < 1e-9
        const xy = sub(m.target, pos)
        const n = Math.hypot(xy[0]!, xy[1]!)
        const dir = flat && n > 0 ? [xy[0]! / n, xy[1]! / n] : undefined
        if (first && lastDir !== undefined && dir !== undefined) {
          const cos = lastDir[0]! * dir[0]! + lastDir[1]! * dir[1]!
          if (cos <= cosCorner) xyCorners++
        }
        lastDir = dir
      }
      first = false
      pos = m.target
    }
    state = p.state
    // the operator's moves at the wait: where the tool is after it, not timed
    if (wait)
      for (const o of operator[waits++] ?? [])
        state = parseBlock(code(o), state, { arcTolerance }).unwrap().state
  }
  model?.stop()
  return {
    seconds,
    skippedSeconds,
    dwellSeconds,
    xyCorners,
    ...(model === undefined ? {} : { modelSeconds: model.total + dwellSeconds }),
  }
}

/**
 * Streams `lines` through the virtual machine of `machine` (GrblSender, VirtualClock, no homing,
 * in `frame`, continuing at once at tool changes and `M0`; `$11`, `$12`, `$110–$122` from the
 * machine) and returns its seconds next to the replayed export estimate.
 */
export async function plannerTime(
  lines: readonly string[],
  machine: Machine,
  frame: HarnessFrame = {},
): Promise<PlannerTime> {
  const wco: Vec3 = [0, 0, workOffsetZ(machine, frame)]
  const operator = frame.tipAtHome === undefined ? undefined : operatorLines(lines)
  const run = await streamProgram(
    lines,
    machine,
    { position: wco, workOffset: wco },
    operator === undefined ? undefined : (k) => operator[k] ?? [],
  )
  return { ...flatTime(lines, machine, frame), plannerSeconds: run.seconds }
}
