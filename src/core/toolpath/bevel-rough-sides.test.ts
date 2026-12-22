// @module-tag heavy
// DF1123: single sides of a wide bevel roughed with a flat end mill. On a heightmap the roughing may
// cut nothing that the V-bit alone does not cut as well: not the sides left sharp, not the corners
// between, not the waste past a profile's slot; and with the V-bit after it the bevel is the same as
// the V-bit's alone. Doc: docs/modes/edge-chamfers.md#roughing-single-sides-df1123
import { describe, expect, it } from 'vitest'
import { numberRegion } from '../geometry/2d/place'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { regionLoops, type Element, type Region } from '../geometry/2d/model'
import type { Vec2 } from '../geometry/model'
import { roundedRectLoop } from '../geometry/testing/shape-regions'
import {
  generateEdgeChamfer,
  type BevelRough,
  type EdgeChamferInput,
  type EdgeChamferOperation,
} from './edge-chamfer'
import type { Toolpath, ToolpathTool } from './model'
import { chamferMill, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { Heightmap } from './testing/oracles'
import { violations } from './testing/rules'

const port = nodeRegion2d()
const stock = { length: 70, width: 60, thickness: 20 }
const ROUGH: BevelRough = { stepdown: 0.6, stepover: 2.4, leave: 0.2 }
const VBIT = chamferMill(6, 90, 0)
const FLAT = endMill(6)

const polygon = (points: readonly Vec2[]): Region =>
  numberRegion({
    pieces: [
      {
        outer: {
          elements: points.map((a, i): Element => ({
            kind: 'line',
            a,
            b: points[(i + 1) % points.length]!,
          })),
        },
        holes: [],
      },
    ],
  })
const rounded = (r: number): Region =>
  numberRegion({ pieces: [{ outer: roundedRectLoop(15, 14, 55, 44, r), holes: [] }] })

const L = polygon([
  [12, 12],
  [58, 12],
  [58, 28],
  [34, 28],
  [34, 48],
  [12, 48],
])
const HEXAGON = polygon([
  [25, 14],
  [45, 14],
  [57, 30],
  [45, 46],
  [25, 46],
  [13, 30],
])
const WEDGE = polygon([
  [12, 14],
  [58, 14],
  [30, 46],
])

function run(
  region: Region,
  side: 'inside' | 'outside',
  sides: readonly number[],
  tool: ToolpathTool,
  strategy: Partial<EdgeChamferInput['strategy']>,
): Toolpath {
  const count = region.pieces[0]!.outer.elements.length
  const operation: EdgeChamferOperation = {
    kind: 'chamfer',
    id: 'chamfer1',
    onZ: 0,
    edgeOf: side === 'inside' ? 'pocket1' : 'profile1',
    edge: {
      shape: { center: [0, 0], contour: { kind: 'region', region } },
      side,
      loops: [0],
      sides: { sides: [...sides], count },
    },
    width: 4,
    angle: 90,
  }
  const input: EdgeChamferInput = {
    planOperationId: 'op-chamfer1',
    tool,
    cutting: { spindleSpeed: 16000, feedRate: 800, plungeRate: 200 },
    heights: HEIGHTS,
    stock,
    operation,
    strategy: { direction: 'climb', ...strategy },
    maxFeedRate: RATES,
  }
  const made = generateEdgeChamfer(input, port)
  if (made.isErr()) throw new Error(JSON.stringify(made.unwrapErr().issues))
  const tp = made.unwrap()
  // the V-bit's ramps out are steeper than the general rule
  if (strategy.rough === undefined) return tp
  const deepest = Math.min(
    ...tp.passes.flatMap((p) => p.moves.flatMap((m) => ('to' in m ? [m.to[2]] : []))),
  )
  expect(
    violations(tp, {
      feedRate: 800,
      plungeRate: 200,
      verticalAtMostPlunge: true,
      retractZ: HEIGHTS.retractHeight,
      clearanceZ: HEIGHTS.clearanceHeight,
      targetZ: deepest,
      contains: () => true,
    }),
  ).toEqual([])
  return tp
}

describe('single sides of a wide bevel roughed (DF1123)', () => {
  it.each([
    { name: 'a side between sharp pocket corners', region: rounded(0), side: 'inside', sides: [0] },
    { name: 'two sides at a pocket corner', region: rounded(0), side: 'inside', sides: [0, 1] },
    { name: 'a side between round pocket corners', region: rounded(5), side: 'inside', sides: [0] },
    { name: 'an L pocket’s inner sides', region: L, side: 'inside', sides: [2] },
    { name: 'an L pocket’s inner corner', region: L, side: 'inside', sides: [2, 3] },
    { name: 'a side of a hexagonal pocket', region: HEXAGON, side: 'inside', sides: [1] },
    { name: 'a side of a pocket with acute corners', region: WEDGE, side: 'inside', sides: [0] },
    { name: 'a side of an outline', region: rounded(0), side: 'outside', sides: [0] },
    { name: 'a side of a rounded outline', region: rounded(5), side: 'outside', sides: [0] },
    { name: 'a side of a hexagon', region: HEXAGON, side: 'outside', sides: [1] },
    { name: 'a side of a wedge', region: WEDGE, side: 'outside', sides: [0] },
    { name: 'a side of an L', region: L, side: 'outside', sides: [2] },
  ] as const)('$name: nothing cut that the V-bit alone leaves', ({ region, side, sides }) => {
    const rough = run(region, side, sides, FLAT, { rough: ROUGH })
    const vbit = run(region, side, sides, VBIT, {})
    const after = run(region, side, sides, VBIT, { roughed: { ...ROUGH, diameter: 6 } })
    // the pocket, or the slot of a Ø 6 end mill round the part
    const air = (p: Vec2) =>
      side === 'inside'
        ? port.contains(region, p)
        : !port.contains(region, p) && port.distance(regionLoops(region), p)!.distance < 6 + 0.1
    const cut = (paths: [Toolpath, ToolpathTool][]) => {
      const map = new Heightmap(stock.length, stock.width, 0.1)
      map.z.fill(0)
      for (const [tp, tool] of paths) map.sweep(tool, tp, 0.05)
      return map
    }
    const [r, alone, both] = [
      cut([[rough, FLAT]]),
      cut([[vbit, VBIT]]),
      cut([
        [rough, FLAT],
        [after, VBIT],
      ]),
    ]
    let deepest = { by: 0, at: [0, 0] as Vec2 }
    let different = 0
    let removed = 0
    let all = 0
    for (let a = 0; a < r.nx; a++)
      for (let b = 0; b < r.ny; b++) {
        const p = r.center(a, b)
        if (air(p)) continue
        const k = b * r.nx + a
        const by = alone.z[k]! - r.z[k]!
        if (by > deepest.by) deepest = { by, at: p }
        different = Math.max(different, Math.abs(alone.z[k]! - both.z[k]!))
        removed -= r.z[k]!
        all -= alone.z[k]!
      }
    // the map's cells are 0.1 mm: a terrace's wall may be read a cell off
    expect(deepest.by, `at ${deepest.at.join()}`).toBeLessThan(0.15)
    expect(different).toBeLessThan(0.15)
    // and it takes a good part of the material
    expect(removed / all).toBeGreaterThan(0.3)
  })
})
