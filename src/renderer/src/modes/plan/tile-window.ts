// Tiling (DF184): the plan viewport's window band of the shown tile, in its WCS (the setup frame
// less the work zero). Pure.
// Doc: docs/modes/tiling.md#ui
import { setupXY } from '../../../../core/plan/aids'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { tileBoundary, tileWindow } from '../../../../core/plan/tiling'
import type { StockSize } from '../../../../core/geometry/face'
import type { TileWindowOverlay } from '../../viewport/TileLayer'

/** The tile's window, the stock's up face and the group's boundaries; undefined untiled. */
export function tileWindowOverlay(
  setup: SetupDTO,
  stock: StockSize,
  zero: readonly [number, number],
): TileWindowOverlay | undefined {
  const t = setup.tile
  if (t === undefined) return undefined
  const axis = t.axis === 'x' ? 0 : 1
  const z = zero[axis]
  const [w0, w1] = tileWindow(t)
  const [L, W] = setupXY(setup, stock)
  const boundaries: number[] = []
  for (let k = 0; k + 1 < t.count; k++) boundaries.push(tileBoundary(t, k) - z)
  return {
    axis,
    window: [w0 - z, w1 - z],
    stock: [
      [-zero[0] || 0, -zero[1] || 0], // no −0
      [L - zero[0], W - zero[1]],
    ],
    boundaries,
  }
}
