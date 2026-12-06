/**
 * Cut maps as a column map's heights (hardening DF227 SM8; v0.7 PW10 lays Plan's start stock with
 * it): kept apart from `start-state.ts` so a window's worker can use it without the host's
 * worker tasks. Doc: docs/modes/run-simulation.md#implementation-sm8
 *
 * Pure and headless.
 */
import type { CutMap } from '../../toolpath/simulate'
import type { SimStart } from './column-map'

/**
 * The column heights of the ±z cut maps on a column map's grid (`nu` × `nv`, the same cell):
 * `top` = T + the `+z` map's height, `under` = the `−z` map's height (its rows reversed: the face
 * frame of the bottom runs the other way, as `simulationCompareMaps` reads it); a direction
 * without a map stays raw. Undefined when a map is not this grid.
 */
export function columnsOf(
  maps: readonly CutMap[],
  nu: number,
  nv: number,
  thickness: number,
): SimStart | undefined {
  const n = nu * nv
  const top = new Float32Array(n).fill(thickness)
  const under = new Float32Array(n)
  for (const m of maps) {
    if (m.direction !== '+z' && m.direction !== '-z') continue
    if (m.nu !== nu || m.nv !== nv) return undefined
    const below = m.direction === '-z'
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const c = j * nu + i
        if (below) under[c] = m.h[(nv - 1 - j) * nu + i]!
        else top[c] = thickness + m.h[c]!
      }
  }
  return { top, under }
}
