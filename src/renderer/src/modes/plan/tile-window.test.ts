// Tiling (DF184): the plan viewport's window band of the shown tile in its WCS, the shaded stock
// outside it and the dashed boundaries. Doc: docs/modes/tiling.md#ui
import { describe, expect, it } from 'vitest'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { tileBands, tileBoundaryLines } from '../../viewport/TileLayer'
import { tileWindowOverlay } from './tile-window'

const stock = { length: 500, width: 120, thickness: 20 }
const tile = (index: number) => ({
  group: 'setup-1',
  index,
  count: 2,
  axis: 'x' as const,
  window: 290,
  start: 25,
  overlap: 50,
  margin: 5,
  seam: 0.5,
})
const setup = (extra: object): SetupDTO =>
  ({
    id: 'setup-1',
    name: 'Top',
    workOffset: 'G54',
    operations: [],
    ...extra,
  }) as unknown as SetupDTO

describe('tileWindowOverlay', () => {
  it('is undefined for an untiled setup', () => {
    expect(tileWindowOverlay(setup({}), stock, [0, 0])).toBeUndefined()
  })

  it("tile 1: its window from the cut extent's start, the rest of the stock shaded", () => {
    const t = tileWindowOverlay(setup({ tile: tile(0) }), stock, [0, 0])!
    expect(t).toEqual({
      axis: 0,
      window: [25, 315],
      stock: [
        [0, 0],
        [500, 120],
      ],
      boundaries: [290],
    })
    expect(tileBands(t)).toEqual([
      [0, 0, 25, 120],
      [315, 0, 500, 120],
    ])
    expect(tileBoundaryLines(t, 0)).toEqual([
      [
        [290, 0, 0],
        [290, 120, 0],
      ],
    ])
  })

  it('tile 2 in its WCS: less its zero on Tile mark 1', () => {
    const t = tileWindowOverlay(setup({ tile: tile(1) }), stock, [305, 8])!
    expect(t.window).toEqual([-40, 250])
    expect(t.stock).toEqual([
      [-305, -8],
      [195, 112],
    ])
    expect(t.boundaries).toEqual([-15])
    // the window reaches past the stock's far end: one band before it
    expect(tileBands(t)).toEqual([[-305, -8, -40, 112]])
  })
})
