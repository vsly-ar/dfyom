// A Line that is cut (DF1198, engraved-patterns.md § Line for cutting) against a simulated stock: the
// slot is cut to its depth and as wide as its flat end mill, nothing beside or below it is touched,
// and no move meets more than the stepdown of uncut material (DF144 `deepCuts`).
// Doc: docs/modes/engraved-patterns.md#line-for-cutting-df1198
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { line, type Element } from '../geometry/2d/model'
import type { Shape } from '../geometry/model'
import { generateLine, type LineOperation } from './line'
import type { Toolpath } from './model'
import { endMill, lineInput } from './testing/fixtures'
import { Heightmap } from './testing/oracles'
import { deepCuts } from './testing/region-coverage'

const STOCK = { length: 100, width: 100, thickness: 10 }
const D = 6
const R = D / 2
const tool = endMill(D, 22)

const path = (elements: Element[]): Shape => ({
  center: [0, 0],
  contour: { kind: 'path', path: { elements } },
})

const cut = (elements: Element[], start: number, end = start): LineOperation => ({
  kind: 'line',
  id: 'line1',
  onZ: 0,
  paths: [path(elements)],
  depth: { start, end },
  cutter: { kind: 'flat', diameter: D },
  cut: true,
})

const generate = (op: LineOperation, stepdown = 1) =>
  expectOk(generateLine(lineInput(STOCK, op, tool, {}, { stepdown })))

const deep = (tp: Toolpath, stepdown = 1) =>
  deepCuts(tp, tool, STOCK, { stepdown, finishRadial: 0 }, { cell: 0.2 })

/**
 * Cells cut deeper than the design (`floor` at the slot, the face beside it) and cells of the slot
 * left standing; the slot's outer 0.15 mm (the grid) counts for neither.
 */
function compare(
  tp: Toolpath,
  away: (x: number, y: number) => number,
  floor: (x: number) => number,
) {
  const hm = new Heightmap(100, 100, 0.2)
  hm.sweep(tool, tp, 0.2)
  const out = { gouge: 0, leftover: 0 }
  for (let j = 0; j < hm.ny; j++)
    for (let i = 0; i < hm.nx; i++) {
      const [x, y] = hm.center(i, j)
      const z = hm.z[j * hm.nx + i]!
      const d = away(x, y)
      if (d > R + 0.15 ? z < -1e-9 : z < floor(x) - 0.01) out.gouge++
      if (d < R - 0.15 && z > floor(x) + 0.01) out.leftover++
    }
  return out
}

describe('a Line that is cut to a depth (DF1198)', () => {
  it('a slot inside the stock: as wide as the tool, to the depth, ramped in at both ends', () => {
    const tp = generate(cut([line([20, 50], [80, 50])], 3.5))
    const away = (x: number, y: number) => Math.hypot(Math.max(20 - x, 0, x - 80), y - 50)
    expect(compare(tp, away, () => -3.5)).toEqual({ gouge: 0, leftover: 0 })
    expect(deep(tp)).toEqual([])
  })
})
