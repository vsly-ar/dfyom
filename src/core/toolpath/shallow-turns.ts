/**
 * Shallow turns (hardening DF700): which arcs the concave-arc feed (DF220 A3) need not slow. An
 * outline fitted to points keeps tangent breaks under 1° at its joints, and rounding the rings
 * turns each into an arc of the corner radius some hundredths of a millimetre long. The path turns
 * too little there to load the tool more, so the arc keeps its pass's feed. The turn is summed over
 * a window, so a real corner made of many tiny arcs stays slow. Pure, headless.
 * Doc: docs/architecture/feeds-speeds.md#shallow-turns-hardening-df700
 */
import type { Vec3 } from '../geometry/model'
import type { Move } from './model'

/** The largest turn around an arc that keeps the pass's feed (rad): 2°. */
export const SHALLOW_TURN = (2 * Math.PI) / 180

/** A move as the turns see it; undefined: the tool does not run on along the path there. */
interface Step {
  readonly length: number
  /** Direction at the start and the end (rad). */
  readonly from: number
  readonly to: number
  /** The sweep of an arc of radius < the tool's diameter; larger arcs and lines: 0. */
  readonly turn: number
}

const wrapped = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a))

function stepOf(from: Vec3 | undefined, m: Move, diameter: number): Step | undefined {
  if (from === undefined || (m.kind !== 'line' && m.kind !== 'arc')) return undefined
  if (m.kind === 'line') {
    const dx = m.to[0] - from[0]
    const dy = m.to[1] - from[1]
    const length = Math.hypot(dx, dy)
    if (!(length > 1e-9)) return undefined // straight up or down
    const a = Math.atan2(dy, dx)
    return { length, from: a, to: a, turn: 0 }
  }
  const rx = from[0] - m.center[0]
  const ry = from[1] - m.center[1]
  const a0 = Math.atan2(ry, rx)
  const a1 = Math.atan2(m.to[1] - m.center[1], m.to[0] - m.center[0])
  // arcs are at most 180° (`MoveBuilder.seg`)
  let sweep = m.cw ? a0 - a1 : a1 - a0
  while (sweep < 0) sweep += 2 * Math.PI
  const r = Math.hypot(rx, ry)
  const side = m.cw ? -Math.PI / 2 : Math.PI / 2
  return { length: r * sweep, from: a0 + side, to: a1 + side, turn: r < diameter ? sweep : 0 }
}

/**
 * Whether the path turns at most `SHALLOW_TURN` around the step `i`: the sum of the absolute turns
 * of the arcs of radius < `diameter` and of the joints within `diameter` before and after it, its
 * own sweep included. Where the path breaks off in the window (a rapid, a plunge, the pass's end)
 * the turn is not known: false.
 */
function isShallow(steps: readonly (Step | undefined)[], i: number, diameter: number): boolean {
  const own = steps[i]
  if (own === undefined) return false
  let turn = own.turn
  for (const d of [-1, 1]) {
    let left = diameter
    let at = own
    for (let k = i + d; left > 0; k += d) {
      const next = steps[k]
      if (next === undefined) return false
      turn += Math.abs(wrapped(d > 0 ? next.from - at.to : at.from - next.to))
      turn += next.turn * (next.length > left ? left / next.length : 1)
      if (turn > SHALLOW_TURN) return false
      left -= next.length
      at = next
    }
  }
  return turn <= SHALLOW_TURN
}

/**
 * `moves` (one pass, from its first move's start, unknown) with the pass's feed given back to the
 * slowed arcs at shallow turns: `slowed` holds the full feed of every move the concave-arc rule
 * slowed. The same array when nothing changes.
 */
export function unslowShallowTurns(
  moves: Move[],
  slowed: ReadonlyMap<Move, number>,
  diameter: number,
): Move[] {
  if (!moves.some((m) => slowed.has(m))) return moves
  let at: Vec3 | undefined
  const steps = moves.map((m) => {
    const s = stepOf(at, m, diameter)
    at = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
    return s
  })
  return moves.map((m, i) => {
    const feed = slowed.get(m)
    return feed !== undefined && m.kind === 'arc' && isShallow(steps, i, diameter)
      ? { ...m, feed }
      : m
  })
}
