/** Generic toolpath property checks for tests. Doc: docs/modes/plan-v0.1.md#toolpath-generators-task-210 */
import type { Vec3 } from '../../geometry/model'
import { MOVE_ROLES, type Pass, type Toolpath } from '../model'
import { arcSweep, expandDrill } from '../stats'
import { samples, type FlatMove } from './oracles'

export interface PathRules {
  readonly feedRate: number
  /**
   * The fastest a `link` may feed (AC2: adaptive stay-down links run at the machine's XY maximum);
   * absent: `feedRate`.
   */
  readonly linkFeedRate?: number
  readonly plungeRate: number
  /** Steepest allowed descent with XY motion faster than the plunge rate (degrees). */
  readonly rampAngle?: number
  /** Rapids move horizontally only at or above this Z. */
  readonly retractZ: number
  /**
   * Rapids may run below `retractZ` (DF136: a pocket's low entries and links over what its
   * levels above cleared); the test checks them against material with `rapidClearance` instead.
   */
  readonly lowRapids?: boolean
  readonly clearanceZ: number
  /** The operation's final depth: the deepest feed move must reach exactly this Z. */
  readonly targetZ: number
  /** Also require every descent's vertical speed to be ≤ the plunge rate. */
  readonly verticalAtMostPlunge?: boolean
  /** Does the tool with its tip at `p` stay within the removal region (with tolerance)? */
  readonly contains: (p: Vec3) => boolean
}

const fmt = (p: readonly number[]) => p.map((n) => n.toFixed(3)).join(',')

/**
 * Generic toolpath properties; returns violations (empty = fine): starts and ends with a rapid
 * at clearance, arcs continuous (start and end on one circle) and ≤ 180°, no plunge or vertical
 * lift (or rising move's Z speed) above the plunge rate, ramps no steeper than the ramp angle,
 * rapids horizontal only above the retract plane, feeds ≤ the feed rate, every feed move within the removal region.
 */
export function violations(tp: Toolpath, rules: PathRules, step = 0.2): string[] {
  const out: string[] = []
  const all = tp.passes.flatMap((p) => p.moves)
  const first = all[0]
  const last = all.at(-1)
  if (first?.kind !== 'rapid' || Math.abs(first.to[2] - rules.clearanceZ) > 1e-9)
    out.push('first move is not a rapid at clearance')
  if (last?.kind !== 'rapid' || Math.abs(last.to[2] - rules.clearanceZ) > 1e-9)
    out.push('last move is not a rapid to clearance')
  let deepest = Infinity
  const tan = rules.rampAngle === undefined ? 0 : Math.tan((rules.rampAngle * Math.PI) / 180)
  const check = (m: FlatMove, from: Vec3, inDrill: boolean) => {
    const where = `${m.kind} to ${fmt(m.to)}`
    const dz = m.to[2] - from[2]
    if (m.kind === 'rapid') {
      const horizontal = Math.hypot(m.to[0] - from[0], m.to[1] - from[1]) > 1e-9
      const low = horizontal ? Math.min(from[2], m.to[2]) : m.to[2]
      if (!inDrill && rules.lowRapids !== true && low < rules.retractZ - 1e-9)
        out.push(`rapid below retract: ${where}`)
      return
    }
    if (m.kind === 'dwell') {
      if (Math.hypot(m.to[0] - from[0], m.to[1] - from[1], dz) > 1e-9)
        out.push(`a dwell that moves: ${where}`)
      return
    }
    const most = m.role === 'link' ? (rules.linkFeedRate ?? rules.feedRate) : rules.feedRate
    if (m.feed > most + 1e-9) out.push(`feed above feed rate: ${where}`)
    let horizontal: number
    if (m.kind === 'arc') {
      const r0 = Math.hypot(from[0] - m.center[0], from[1] - m.center[1])
      const r1 = Math.hypot(m.to[0] - m.center[0], m.to[1] - m.center[1])
      if (Math.abs(r0 - r1) > 1e-6) out.push(`arc not continuous (${r0} vs ${r1}): ${where}`)
      const sweep = Math.abs(arcSweep(from, m))
      if (sweep > Math.PI + 1e-9) out.push(`arc over 180°: ${where}`)
      horizontal = r0 * sweep
    } else horizontal = Math.hypot(m.to[0] - from[0], m.to[1] - from[1])
    deepest = Math.min(deepest, m.to[2])
    if (dz < -1e-9 && rules.verticalAtMostPlunge === true) {
      const length = Math.hypot(horizontal, dz)
      if ((m.feed * -dz) / length > rules.plungeRate + 1e-9)
        out.push(`descends faster than the plunge rate: ${where}`)
    }
    // rising: the Z component of any feed move (purely vertical or not) ≤ the plunge rate
    if (dz > 1e-9) {
      const length = Math.hypot(horizontal, dz)
      if (horizontal < 1e-6 && m.feed > rules.plungeRate + 1e-9)
        out.push(`lift faster than plunge rate: ${where}`)
      else if ((m.feed * dz) / length > rules.plungeRate + 1e-9)
        out.push(`rises faster than the plunge rate: ${where}`)
    }
    if (dz < -1e-9 && m.feed > rules.plungeRate + 1e-9) {
      if (horizontal < 1e-6) out.push(`plunge faster than plunge rate: ${where}`)
      else if (-dz / horizontal > tan + 1e-9) out.push(`ramp too steep: ${where}`)
    }
    for (const p of samples({ from, move: m, pass: 0 }, step))
      if (!rules.contains(p)) {
        out.push(`outside the removal region at ${fmt(p)}: ${where}`)
        break
      }
  }
  let pos: Vec3 | undefined
  for (const m of all) {
    if (pos !== undefined) {
      if (m.kind === 'drill') {
        let p = pos
        for (const e of expandDrill(m)) {
          check(e, p, true)
          p = e.to
        }
      } else check(m, pos, false)
    }
    pos = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
  }
  if (Math.abs(deepest - rules.targetZ) > 1e-9)
    out.push(`deepest cut at ${deepest}, not at the target depth ${rules.targetZ}`)
  return [...out, ...roleViolations(tp)]
}

/**
 * The role oracle (DF225 R1, docs/modes/plan-v0.1.md#move-roles): every move has a role that
 * matches its geometry. A `plunge` falls with no XY motion, a `retract` rises with no XY motion,
 * a `traverse` is horizontal, an `approach` falls, a `ramp` falls while moving in XY, and `drill`
 * is only the expansion of a drill cycle. `cut`, `leadIn`, `leadOut` and `link` are fed (by type)
 * and otherwise free. Ramp angles and feeds are `violations`' rules. Returns violations.
 */
export function roleViolations(tp: Toolpath): string[] {
  const out: string[] = []
  let pos: Vec3 | undefined
  const check = (m: FlatMove, from: Vec3, inDrill: boolean) => {
    const where = `${m.kind} ${m.role} to ${fmt(m.to)}`
    if (!MOVE_ROLES.includes(m.role)) {
      out.push(`no role: ${m.kind} to ${fmt(m.to)}`)
      return
    }
    const dz = m.to[2] - from[2]
    const xy =
      m.kind === 'arc'
        ? Math.hypot(from[0] - m.center[0], from[1] - m.center[1]) * Math.abs(arcSweep(from, m))
        : Math.hypot(m.to[0] - from[0], m.to[1] - from[1])
    const moves = xy > 1e-6
    const ok = {
      plunge: dz < -1e-9 && !moves,
      retract: dz > 1e-9 && !moves,
      traverse: Math.abs(dz) <= 1e-9,
      approach: dz < -1e-9,
      ramp: dz < -1e-9 && moves,
      drill: inDrill,
      cut: true,
      leadIn: true,
      leadOut: true,
      link: true,
    }[m.role]
    if (!ok || (inDrill && m.role !== 'drill')) out.push(`role does not match the move: ${where}`)
  }
  for (const p of tp.passes)
    for (const m of p.moves) {
      if (pos !== undefined) {
        if (m.kind === 'drill') {
          let q = pos
          for (const e of expandDrill(m)) {
            check(e, q, true)
            q = e.to
          }
        } else check(m, pos, false)
      }
      pos = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
    }
  return out
}

/** Distinct Z values of horizontal feed moves, highest first: the cutting levels. */
export function cuttingLevels(tp: Toolpath, kind?: Pass['kind']): number[] {
  const zs: number[] = []
  let pos: Vec3 | undefined
  for (const p of tp.passes)
    for (const m of p.moves) {
      if (m.kind === 'drill') continue
      if (pos !== undefined && m.kind !== 'rapid' && (kind === undefined || p.kind === kind)) {
        const horizontal = Math.hypot(m.to[0] - pos[0], m.to[1] - pos[1]) > 1e-6
        const level = Math.abs(m.to[2] - pos[2]) < 1e-9
        if (horizontal && level && !zs.some((z) => Math.abs(z - m.to[2]) < 1e-6)) zs.push(m.to[2])
      }
      pos = m.to
    }
  return zs.sort((a, b) => b - a)
}

/** Every level step (from `top`) is at most `stepdown`. */
export function stepsWithin(levelsZ: readonly number[], top: number, stepdown: number): boolean {
  let prev = top
  for (const z of levelsZ) {
    if (prev - z > stepdown + 1e-9) return false
    prev = z
  }
  return true
}

/** Distinct end Z of all feed moves (incl. plunges), highest first. */
export function feedDepths(tp: Toolpath): number[] {
  const zs: number[] = []
  for (const p of tp.passes)
    for (const m of p.moves)
      if ((m.kind === 'line' || m.kind === 'arc') && !zs.some((z) => Math.abs(z - m.to[2]) < 1e-6))
        zs.push(m.to[2])
  return zs.sort((a, b) => b - a)
}
