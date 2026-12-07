/**
 * Cut maps as a column map's heights (hardening DF227 SM8; v0.7 PW10 lays Plan's start stock with
 * it): kept apart from `start-state.ts` so a window's worker can use it without the host's
 * worker tasks. Doc: docs/modes/run-simulation.md#implementation-sm8
 *
 * Pure and headless.
 */
import { faceSetupFrame, type StockQuery } from '../../stock/query'
import type { SimStart } from './column-map'

/**
 * The column heights of a stock model's ±z face height fields (read through `StockQuery`; since
 * SM-5 the Z-dexel kernel's, its −z field on the rays: `HeightField.origin`) on a column map's grid (`nu` × `nv`, the same cell): `top` =
 * T + the `+z` field's height, `under` = the `−z` field's height (its rows reversed: the face frame
 * of the bottom runs the other way, as `simulationCompareMaps` reads it); a face with nothing cut
 * stays raw. Undefined when a field is not this grid.
 */
export function columnsOf(
  stock: StockQuery,
  nu: number,
  nv: number,
  thickness: number,
): SimStart | undefined {
  const n = nu * nv
  const top = new Float32Array(n).fill(thickness)
  const under = new Float32Array(n)
  for (const side of ['+z', '-z'] as const) {
    const m = stock.heightField(faceSetupFrame(side, stock.stock), { mode: 'sample' })
    if (m === undefined || m.raw) continue
    if (m.nu !== nu || m.nv !== nv) return undefined
    const below = side === '-z'
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const c = j * nu + i
        if (below) under[c] = m.h[(nv - 1 - j) * nu + i]!
        else top[c] = thickness + m.h[c]!
      }
  }
  return { top, under }
}
