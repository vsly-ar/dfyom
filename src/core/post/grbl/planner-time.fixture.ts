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
   * replayed over the same text: every move but `G53` retracts, timed from where the virtual
   * machine is (it starts at the work zero as the estimate assumes), the planner emptied at each
   * `G53`, dwell, spindle change and pause; plus dwells. Undefined without acceleration.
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
 * The export's `estimatedSeconds` formula (`programStats` in export.ts) replayed over the program
 * text with the virtual machine's parser (arcs as their `$12` chords), from machine zero.
 */
export function flatTime(lines: readonly string[], machine: Machine): FlatTime {
  const rate = [machine.maxFeedRate.x, machine.maxFeedRate.y, machine.maxFeedRate.z].map(
    (q) => q.canonical,
  )
  const arcTolerance = machine.arcTolerance.mapOr(0.002, (q) => q.canonical)
  let state = initialParserState([0, 0, 0], [0, 0, 0])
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
  for (const line of lines) {
    const c = code(line)
    if (line.startsWith('(DFYOM TOOL CHANGE')) unknown = true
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
        if (c.includes('G53')) model?.stop()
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
 * continuing at once at tool changes and `M0`; `$11`, `$12`, `$110–$122` from the machine) and
 * returns its seconds next to the replayed export estimate.
 */
export async function plannerTime(
  lines: readonly string[],
  machine: Machine,
): Promise<PlannerTime> {
  const run = await streamProgram(lines, machine)
  return { ...flatTime(lines, machine), plannerSeconds: run.seconds }
}
