/**
 * The last look at a toolpath program's arcs: read from the written text as GRBL reads them.
 * Doc: docs/architecture/grbl.md#output-dialect
 */
import type { Issue } from '../../../shared/errors/app-error'

/** GRBL's ARC_ANGULAR_TRAVEL_EPSILON (rad): an arc that turns less is a full circle. */
const ARC_EPS = 5e-7
/** What rounding may add to a half circle, along the arc (mm). */
const OVER_HALF = 0.05

/**
 * The first line whose arc GRBL would turn more than half a circle. Toolpath arcs never do
 * (`ArcMove`), so such a line cuts what the toolpath doesn't, a full circle at worst.
 */
export function overTurnedArc(lines: readonly string[], units: 'mm' | 'in'): Issue | undefined {
  const toMm = units === 'in' ? 25.4 : 1
  let motion = ''
  let x = Number.NaN
  let y = Number.NaN
  for (const [k, line] of lines.entries()) {
    // comments, pauses and moves in machine coordinates say nothing about the work position
    if (line.startsWith('(') || line.startsWith('M0') || line.startsWith('G53')) continue
    let i: number | undefined
    let j: number | undefined
    const [x0, y0] = [x, y]
    for (const word of line.split(' ')) {
      const v = Number(word.slice(1))
      if (word === 'G0' || word === 'G1' || word === 'G2' || word === 'G3') motion = word
      else if (word[0] === 'X') x = v
      else if (word[0] === 'Y') y = v
      else if (word[0] === 'I') i = v
      else if (word[0] === 'J') j = v
    }
    if (i === undefined || j === undefined) continue
    const [ax, ay] = [-i, -j]
    const [bx, by] = [x - x0 - i, y - y0 - j]
    const side = motion === 'G2' ? -1 : 1
    let turn = side * Math.atan2(ax * by - ay * bx, ax * bx + ay * by)
    if (turn <= ARC_EPS) turn += 2 * Math.PI
    if (!((turn - Math.PI) * Math.hypot(i, j) * toMm <= OVER_HALF))
      return {
        path: ['lines', k],
        rule: 'arcSweep',
        message: `line ${k + 1} turns ${Math.round((turn * 180) / Math.PI)}°, a toolpath's arc at most 180°`,
      }
  }
  return undefined
}
