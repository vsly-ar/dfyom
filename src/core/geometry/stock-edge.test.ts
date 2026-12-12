// EB3b stock edges, geometry: the outline's survival in the finished part (cuts), and the removal
// solid of a bevel on chosen sides of a 100 × 60 × 12 blank: width²/2 × the sides' lengths less
// the mitre's overlap at a picked corner, within the chord band; nothing beyond an unpicked side.
// Spec: docs/plans/proposal-edge-finishes.md#implementation-eb3b
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { evaluatePart } from './evaluate'
import { loadManifold } from './manifold'
import { CHORD_TOLERANCE, type LoopChamferGeometry, type StockGeometry } from './model'
import { nodeRegion2d } from './2d/testing/node-wasm'
import type { SolidKernel } from './solid-port'
import {
  chosenStockSides,
  stockChains,
  stockEdgeCutBy,
  stockEdgeLeft,
  stretchesWhere,
} from './stock-edge'

let kernel: SolidKernel
const port = nodeRegion2d()

beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const BLANK: StockGeometry = { length: 100, width: 60, thickness: 12 }

function stockChamfer(
  stock: LoopChamferGeometry['edge']['stock'],
  width = 1,
  angle = 90,
): LoopChamferGeometry {
  return {
    kind: 'chamfer',
    id: 'edgeBreak1_edge1',
    onZ: 0,
    edgeOf: 'stock.top',
    edge: {
      shape: {
        center: [50, 30],
        contour: { kind: 'rectangle', length: 100, width: 60, cornerRadius: 0 },
      },
      side: 'outside',
      ...(stock === undefined ? {} : { stock }),
    },
    width,
    angle,
  }
}

const volume = (c?: LoopChamferGeometry) =>
  expectOk(
    kernel.withSolids((s) =>
      evaluatePart({ stock: BLANK, operations: c === undefined ? [] : [c] }, s, undefined, port),
    ),
  ).volume

/** Edge length × depth × chord tolerance: the volume a 0.01 mm shift of the bevel moves. */
const band = (length: number, depth: number) => length * depth * CHORD_TOLERANCE

describe('stock outline survival (EB3b)', () => {
  it('stretches where a predicate holds, ends bisected', () => {
    const s = stretchesWhere(100, (x) => x < 20 || x > 70)
    expect(s).toHaveLength(2)
    expect(s[0]![0]).toBe(0)
    expect(s[0]![1]).toBeCloseTo(20, 5)
    expect(s[1]![0]).toBeCloseTo(70, 5)
    expect(s[1]![1]).toBe(100)
  })

  it('chosen sides; an inside outline takes them all, a rabbet its stretch, a flush outline none', () => {
    expect(chosenStockSides(stockChamfer({}))).toEqual([0, 1, 2, 3])
    expect(chosenStockSides(stockChamfer({ sides: [1, 0] }))).toEqual([0, 1])
    const rect = (cx: number, cy: number, l: number, w: number) => ({
      center: [cx, cy] as const,
      contour: { kind: 'rectangle' as const, length: l, width: w, cornerRadius: 0 },
    })
    const inside = stockChamfer({
      sides: [0, 1],
      cuts: [{ by: 'profile1', shape: rect(50, 30, 80, 40), gone: 'outside' }],
    })
    expect(stockEdgeLeft(inside)).toEqual([])
    expect(stockEdgeCutBy(inside)).toBe('profile1')
    const flush = stockChamfer({
      sides: [0, 1],
      cuts: [{ by: 'profile1', shape: rect(50, 30, 100, 60), gone: 'outside' }],
    })
    expect(stockEdgeLeft(flush)).toEqual([
      { side: 0, from: 0, to: 100 },
      { side: 1, from: 0, to: 60 },
    ])
    // a rabbet 8 mm deep across the front: the front gone, the right side from v = 6
    const rabbet = stockChamfer({
      sides: [0, 1],
      cuts: [{ by: 'pocket1', shape: rect(50, 2, 120, 8), gone: 'inside' }],
    })
    const left = stockEdgeLeft(rabbet)
    expect(left).toHaveLength(1)
    expect(left[0]!.side).toBe(1)
    expect(left[0]!.from).toBeCloseTo(6, 2)
    expect(left[0]!.to).toBe(60)
  })
})

describe('stock outline removal solid (EB3b)', () => {
  const blank = () => volume()

  it('1 × 45° on the front and right: w²/2 × (100 + 60) less the corner mitre w³/3', () => {
    const removed = blank() - volume(stockChamfer({ sides: [0, 1] }))
    const analytic = 0.5 * (100 + 60) - 1 / 3
    expect(Math.abs(removed - analytic)).toBeLessThan(band(160, 1) / 2)
    expect(kernel.liveObjects()).toBe(0)
  })

  it('one side alone: w²/2 × its length, through both end faces', () => {
    const removed = blank() - volume(stockChamfer({ sides: [2] }, 2))
    expect(Math.abs(removed - 0.5 * 4 * 100)).toBeLessThan(band(100, 2) / 2)
  })

  it('the whole outline: w²/2 × the perimeter less four mitres', () => {
    const removed = blank() - volume(stockChamfer({}))
    expect(Math.abs(removed - (0.5 * 320 - 4 / 3))).toBeLessThan(band(320, 1) / 2)
  })
})

describe('clipped stock corners (EB3c)', () => {
  const clips = [0, 1, 2, 3].map((corner) => ({ corner, size: 3 }))
  const length = (segs: ReturnType<typeof stockChains>[number]['segs']) =>
    segs.reduce(
      (n, x) =>
        n +
        (x.kind === 'line'
          ? Math.hypot(x.to[0] - x.from[0], x.to[1] - x.from[1])
          : Math.abs(x.sweep) * x.radius),
      0,
    )

  it('the whole outline with four 45° clips is one closed octagon; offsets trim or round its corners', () => {
    const op = stockChamfer({ clips })
    const at = (o: number) => stockChains(op, o, 8)
    expect(at(0)).toHaveLength(1)
    expect(at(0)[0]!.closed).toBe(true)
    const P = 2 * 94 + 2 * 54 + 4 * 3 * Math.SQRT2
    expect(length(at(0)[0]!.segs)).toBeCloseTo(P, 9)
    // into the material: shorter by 2 tan(π/8) per turn (8 turns of 45°); into the air: longer by
    // the arcs, π/4 · o each
    expect(length(at(-0.5)[0]!.segs)).toBeCloseTo(P - 0.5 * 8 * 2 * Math.tan(Math.PI / 8), 9)
    expect(length(at(0.5)[0]!.segs)).toBeCloseTo(P + 0.5 * 2 * Math.PI, 9)
    // the outline left: each side between its clips
    expect(stockEdgeLeft(op).map((x) => [x.side, x.from, x.to])).toEqual([
      [0, 3, 97],
      [1, 3, 57],
      [2, 3, 97],
      [3, 3, 57],
    ])
  })

  it('a fillet clip is an arc about its centre; a picked side runs out past an unclipped corner', () => {
    const round = stockChamfer({ clips: [{ corner: 1, size: 4, round: true }] })
    const ring = stockChains(round, 0, 8)[0]!.segs
    const arc = ring.find((x) => x.kind === 'arc')!
    expect(arc).toMatchObject({ kind: 'arc', center: [96, 4], radius: 4 })
    // the front side alone, its right corner clipped: both ends run out into the air (the right
    // one past the cut's start, where the corner is gone; the cut itself is the right side's)
    const front = stockChamfer({ sides: [0], clips: [{ corner: 1, size: 3 }] })
    const [chain] = stockChains(front, 0, 8)
    expect(chain!.closed).toBe(false)
    const first = chain!.segs[0]!
    const last = chain!.segs.at(-1)!
    expect(first.kind === 'line' && first.from).toEqual([-8, 0])
    expect(last.kind === 'line' && last.to).toEqual([105, 0])
  })
})
