// Hardening DF257: a toolpath's (or one pass type's) numbers for the Plan dock's Passes tab:
// extent, lengths, time, levels, plunges and retracts.
// Doc: docs/plans/proposal-plan-workbench.md#pass-stats-df257
import type { Vec3 } from '../geometry/model'
import { passSeconds } from '../plan/passes/sections'
import type { Move, Pass, Toolpath } from './model'
import { arcBounds } from './span'
import { expandDrill, toolpathStats } from './stats'

export interface ToolpathInfo {
  /** Tool-tip extent per axis (WCS, mm): every move, arcs at their bulge, drill cycles expanded. */
  readonly lo: Vec3
  readonly hi: Vec3
  /** Fed length (mm), drill cycles included. */
  readonly cutLength: number
  /** Rapid length (mm). */
  readonly rapidLength: number
  /** Estimated time (s): the toolpath's, a pass type's share of it (`passSeconds`). */
  readonly seconds: number
  /**
   * DF1043: seconds the moves wait for their lines over the serial link (`stats.starvedSeconds`),
   * for the whole toolpath only (the stats are not split by pass); undefined otherwise.
   */
  readonly starvedSeconds: number | undefined
  /** Distinct Z levels of the cutting moves (`cut` at constant Z). */
  readonly levels: number
  /** Fed entries straight down (`plunge`) and fed down while moving (`ramp`, helices). */
  readonly plunges: number
  readonly ramps: number
  /** Moves up out of the cut (`retract`), drill cycles' included. */
  readonly retracts: number
  /** Drill cycles (holes). */
  readonly holes: number
}

/**
 * The numbers of `tp`, or of its passes of type `passType` (a pass without a type follows the
 * pass before it, as `passSeconds`); undefined when it has none of them.
 */
export function toolpathInfo(tp: Toolpath, passType?: string): ToolpathInfo | undefined {
  const passes = passType === undefined ? tp.passes : passesOf(tp, passType)
  if (passes.length === 0) return undefined
  const lengths = passType === undefined ? tp.stats : toolpathStats(passes)
  const seconds =
    passType === undefined
      ? tp.stats.estimatedSeconds
      : (passSeconds(tp).get(passType) ?? lengths.estimatedSeconds)
  const lo: [number, number, number] = [Infinity, Infinity, Infinity]
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  const zs = new Set<number>()
  let plunges = 0
  let ramps = 0
  let retracts = 0
  let holes = 0
  let from: Vec3 | undefined
  const add = (q: readonly number[]) => {
    for (const k of [0, 1, 2] as const) {
      lo[k] = Math.min(lo[k], q[k]!)
      hi[k] = Math.max(hi[k], q[k]!)
    }
  }
  const visit = (m: Exclude<Move, { kind: 'drill' }>) => {
    // a dwell is its plunge's, no move more
    if (m.kind === 'dwell') return
    if (m.kind === 'arc' && from !== undefined)
      for (const q of arcBounds(from, {
        to: m.to,
        i: m.center[0] - from[0],
        j: m.center[1] - from[1],
        cw: m.cw,
      }))
        add(q)
    add(m.to)
    if (m.role === 'plunge') plunges++
    else if (m.role === 'ramp') ramps++
    else if (m.role === 'retract') retracts++
    if (m.role === 'cut' && from !== undefined && Math.abs(m.to[2] - from[2]) < 1e-9)
      zs.add(Math.round(m.to[2] * 1e4) / 1e4)
    from = m.to
  }
  for (const p of passes)
    for (const m of p.moves)
      if (m.kind === 'drill') {
        holes++
        expandDrill(m).forEach(visit)
      } else visit(m)
  if (!(lo[0] <= hi[0])) return undefined
  return {
    lo,
    hi,
    cutLength: lengths.cutLength,
    rapidLength: lengths.rapidLength,
    seconds,
    starvedSeconds: passes.length === tp.passes.length ? tp.stats.starvedSeconds : undefined,
    levels: zs.size,
    plunges,
    ramps,
    retracts,
    holes,
  }
}

/** `tp`'s passes of type `type` (an untyped pass follows the pass before it). */
function passesOf(tp: Toolpath, type: string): Pass[] {
  const out: Pass[] = []
  let previous: string | undefined
  for (const p of tp.passes) {
    const t = p.passId ?? previous
    previous = t
    if (t === type) out.push(p)
  }
  return out
}
