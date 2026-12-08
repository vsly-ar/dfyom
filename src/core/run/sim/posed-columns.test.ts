// STQ10 (docs/architecture/stock-model.md#tilted-playback-and-run-live-stq10): Run's column map
// carried into the tri-dexel truth a tilted setup is cut into, and the truth's cut carried back.
import { describe, expect, it } from 'vitest'
import { TriDexel } from '../../stock/tri-dexel'
import { endMill } from '../../toolpath/testing/fixtures'
import { toolProfile } from '../../toolpath/tool-profile'
import { ColumnMap } from './column-map'
import { columnsToTruth, truthToColumns } from './posed-columns'

const STOCK = { length: 40, width: 30, thickness: 10 }
const tool = toolProfile(endMill(6))

describe('the column map and the truth (STQ10)', () => {
  it('a pocket and a through hole from the columns: every family keeps the same material', () => {
    const map = new ColumnMap(STOCK, 0.5)
    // a 4 mm deep pocket from above along X at y 10, a through hole from below at (30, 20)
    map.sweep([8, 10, 6], [24, 10, 6], false, tool, 1, 0)
    map.sweep([30, 20, 11], [30, 20, 11], true, tool, 1, 0)
    map.sweep([30, 20, -1], [30, 20, 11], true, tool, 1, 0)
    const truth = columnsToTruth(map, 0.5)
    const raw = STOCK.length * STOCK.width * STOCK.thickness
    const pocket = raw - truth.volume()
    // the slot (16 × 6 + the Ø6 ends) 4 deep and the Ø6 hole 10 through
    const expected = (16 * 6 + Math.PI * 9) * 4 + Math.PI * 9 * 10
    expect(Math.abs(pocket - expected) / expected).toBeLessThan(0.05)
    // a ray of each family: through the slot along X at its floor's height above it, through the
    // hole along Y
    const x = truth.materialAlong([0, 10.25, 8.25], [1, 0, 0])!
    expect(x.length).toBe(2)
    expect(x[0]![1]).toBeCloseTo(5, 0)
    expect(x[1]![0]).toBeCloseTo(27, 0)
    const y = truth.materialAlong([30.25, 0, 5.25], [0, 1, 0])!
    expect(y.length).toBe(2)
    expect(y[0]![1]).toBeCloseTo(17, 0)
    // and back: the columns as they were
    const again = new ColumnMap(STOCK, 0.5)
    truthToColumns(truth, again)
    for (let k = 0; k < map.top.length; k++) {
      const empty = map.top[k]! <= map.bot(k)
      if (empty) expect(again.top[k]! <= again.bot(k)).toBe(true)
      else {
        expect(again.top[k]).toBeCloseTo(map.top[k]!, 5)
        expect(again.bot(k)).toBeCloseTo(map.bot(k), 5)
      }
    }
  })

  it('a cut from a tilted frame lowers the columns under it, never raises them', () => {
    const truth = new TriDexel(STOCK, 0.5, { families: 'xyz' })
    // a frame tilted 20° about X at the top's front edge, a line 6 mm under its plane (the
    // stock's top at 10 · sin 20° above it there: about 2.6 mm deep along the frame's axis)
    const a = (20 * Math.PI) / 180
    const frame = {
      origin: [0, 0, STOCK.thickness] as const,
      u: [1, 0, 0] as const,
      v: [0, Math.cos(a), Math.sin(a)] as const,
      n: [0, -Math.sin(a), Math.cos(a)] as const,
    }
    expect(
      truth
        .sweepFrame(
          frame,
          tool,
          [5, 10, -6],
          [{ kind: 'line', to: [35, 10, -6], feed: 1, role: 'cut' }],
        )
        .isOk(),
    ).toBe(true)
    const map = new ColumnMap(STOCK, 0.25)
    const before = map.revision
    truthToColumns(truth, map)
    expect(map.revision).toBeGreaterThan(before)
    expect(map.hasDirtyTiles()).toBe(true)
    const k = (x: number, y: number) => Math.floor(y / 0.25) * map.nu + Math.floor(x / 0.25)
    // under the slot's middle (the tip at y 10 cos 20° + 6 sin 20°) the top is lowered to the
    // tip's height, 10 + 10 sin 20° − 6 cos 20°
    const top = map.top[k(20, 10 * Math.cos(a) + 6 * Math.sin(a))]!
    expect(Math.abs(top - (10 + 10 * Math.sin(a) - 6 * Math.cos(a)))).toBeLessThan(1)
    // beside it raw
    expect(map.top[k(20, 28)]).toBe(STOCK.thickness)
    expect(map.bot(k(20, 28))).toBe(0)
  })
})
