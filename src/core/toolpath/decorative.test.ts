// PW14 decorative finishes: the scallop formula, determinism from the seed, depth within min/max
// and never below the surface less the max depth (on the generator's moves and on the swept
// heightmap: the truth of what the toolpath removes), strokes inside the area, SM-11 metrics.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14
import { describe, expect, it } from 'vitest'
import { line, type Region } from '../geometry/2d/model'
import {
  clipLine,
  contactRadius,
  flattenRegion,
  generateDecor,
  insideLoops,
  scallopHeight,
  seedOf,
  stepoverForScallop,
  toolScallop,
  type DecorInput,
  type DecorStrategy,
} from './decorative'
import type { ToolpathTool, Vec2 } from './model'
import { pathMetrics } from './metrics'
import { simulateHeightmap } from './simulate'
import { bullNose, chamferMill } from './testing/fixtures'

const ball = (d: number): ToolpathTool => ({ ...bullNose(d, d / 2), type: 'ballEndMill' })

const rect = (x0: number, y0: number, x1: number, y1: number): Region => ({
  pieces: [
    {
      outer: {
        elements: [
          line([x0, y0], [x1, y0]),
          line([x1, y0], [x1, y1]),
          line([x1, y1], [x0, y1]),
          line([x0, y1], [x0, y0]),
        ],
      },
      holes: [],
    },
  ],
})

const STOCK = { length: 60, width: 50, thickness: 12 }
const SURFACE = -3

function input(s: Partial<DecorStrategy> & Pick<DecorStrategy, 'pattern'>, tool = ball(6)) {
  const strategy: DecorStrategy = {
    depthMax: 0.6,
    depthMin: 0.5,
    pitch: 2,
    angle: 0,
    seed: 42,
    strokeLength: 12,
    strokeMin: 0.6,
    overlap: 0.2,
    variation: 0.3,
    ...s,
  }
  const i: DecorInput = {
    planOperationId: 'pocket1_texture',
    tool,
    cutting: { spindleSpeed: 18000, feedRate: 1200, plungeRate: 300 },
    heights: { clearanceHeight: 10, retractHeight: 3 },
    stock: { length: STOCK.length, width: STOCK.width, thickness: STOCK.thickness },
    operation: { id: 'pocket1', surface: SURFACE, area: rect(13, 13, 47, 37) },
    strategy,
  } as DecorInput
  return i
}

const cuts = (i: DecorInput) =>
  generateDecor(i)
    .unwrap()
    .passes.flatMap((p) => p.moves)
    .filter((m) => m.kind === 'line' && (m.role === 'cut' || m.role === 'plunge'))

describe('scallop', () => {
  it('h = R − √(R² − (s/2)²) and its inverse', () => {
    expect(scallopHeight(3, 2)).toBeCloseTo(3 - Math.sqrt(8), 12)
    expect(stepoverForScallop(3, scallopHeight(3, 2))).toBeCloseTo(2, 9)
    expect(scallopHeight(3, 7)).toBe(3)
    // the generic tool profile agrees with the formula for a ball
    expect(toolScallop(ball(6), 2)).toBeCloseTo(scallopHeight(3, 2), 9)
  })
  it('contact radius of a ball and a V-bit', () => {
    expect(contactRadius(ball(6), 3)).toBeCloseTo(3, 6)
    expect(contactRadius(ball(6), 0.5)).toBeCloseTo(Math.sqrt(9 - 2.5 * 2.5), 6)
    const v = chamferMill(6, 90)
    expect(contactRadius(v, 1)).toBeCloseTo((v.tipDiameter ?? 0) / 2 + 1, 6)
  })
  it('seedOf is stable and bounded', () => {
    expect(seedOf('pocket1.texture')).toBe(seedOf('pocket1.texture'))
    expect(seedOf('pocket1.texture')).not.toBe(seedOf('pocket2.texture'))
    expect(seedOf('x')).toBeLessThan(1_000_000)
  })
})

describe('clipping', () => {
  it('clips a line to a region with a hole (even-odd)', () => {
    const r: Region = {
      pieces: [
        { outer: rect(0, 0, 10, 10).pieces[0]!.outer, holes: [rect(4, 4, 6, 6).pieces[0]!.outer] },
      ],
    }
    const loops = flattenRegion(r)
    const spans = clipLine(loops, [-1, 5], [1, 0])
    expect(spans.map(([a, b]) => [+a.toFixed(6), +b.toFixed(6)])).toEqual([
      [1, 5],
      [7, 11],
    ])
    expect(insideLoops(loops, [5, 5])).toBe(false)
    expect(insideLoops(loops, [2, 2])).toBe(true)
  })
})

describe.each(['texture', 'raster', 'crosshatch'] as const)('%s', (pattern) => {
  it('is reproducible: the same seed gives the same toolpath, another seed another one', () => {
    const a = JSON.stringify(generateDecor(input({ pattern })).unwrap())
    const b = JSON.stringify(generateDecor(input({ pattern })).unwrap())
    expect(a).toBe(b)
    const c = JSON.stringify(generateDecor(input({ pattern, seed: 7 })).unwrap())
    // a raster at 100 % min depth has no randomness: only jitter or texture depend on the seed
    expect(c === a).toBe(false)
  })

  it('cuts within min/max depth, never below the surface less the max depth, inside the area', () => {
    const i = input({ pattern })
    const loops = flattenRegion(i.operation.area)
    const moves = cuts(i)
    expect(moves.length).toBeGreaterThan(10)
    const deepest = Math.min(...moves.map((m) => (m.kind === 'line' ? m.to[2] : 0)))
    expect(deepest).toBeGreaterThanOrEqual(SURFACE - 0.6 - 1e-9)
    for (const m of moves) {
      if (m.kind !== 'line') continue
      expect(m.to[2]).toBeLessThanOrEqual(SURFACE + 1e-9)
      const q: Vec2 = [m.to[0], m.to[1]]
      // on the boundary or inside
      expect(insideLoops(loops, q) || clipLine(loops, [q[0] - 1e-6, q[1]], [1, 0]).length > 0).toBe(
        true,
      )
    }
    if (pattern !== 'texture') {
      // every raster row reaches at least its min depth
      const rows = moves.filter((m) => m.kind === 'line' && m.role === 'plunge')
      for (const m of rows)
        if (m.kind === 'line') expect(m.to[2]).toBeLessThanOrEqual(SURFACE - 0.3 + 1e-9)
    }
  })

  it('the truth: the swept stock is never below the surface less the max depth, nothing cut outside', () => {
    const i = input({ pattern })
    const tp = generateDecor(i).unwrap()
    // the pocket already cleared to the surface over the region grown by the tool radius
    const map = simulateHeightmap({
      stock: STOCK,
      cell: 0.25,
      setups: [{ direction: '+z', rotation: 0, toolpaths: [{ tool: i.tool, toolpath: tp }] }],
    }).unwrap()[0]!
    let lowest = 0
    let outside = 0
    for (let j = 0; j < map.nv; j++)
      for (let k = 0; k < map.nu; k++) {
        const h = map.h[j * map.nu + k]!
        lowest = Math.min(lowest, h)
        const x = (k + 0.5) * map.cell
        const y = (j + 0.5) * map.cell
        // the tool's reach around the area (13–47 × 13–37) grown by R = 3
        const inReach = x > 10 - 0.25 && x < 50 + 0.25 && y > 10 - 0.25 && y < 40 + 0.25
        if (!inReach && h < 0) outside++
      }
    expect(lowest).toBeGreaterThanOrEqual(SURFACE - 0.6 - 0.011)
    expect(lowest).toBeLessThan(SURFACE - 0.2)
    expect(outside).toBe(0)
  })

  it('SM-11 metrics: a sharp turn only where a stroke is entered, most links stay down low', () => {
    const tp = generateDecor(input({ pattern })).unwrap()
    const m = pathMetrics(tp)
    const moves = tp.passes.flatMap((p) => p.moves)
    const strokes = moves.filter((x) => x.kind === 'rapid' && x.role === 'traverse').length
    expect(m.smoothness.turns).toBeLessThanOrEqual(strokes)
    expect(m.feed).toBeGreaterThan(0)
    // links at the lift height (inside the area) outnumber the full retracts
    const low = moves.filter((x) => x.kind === 'rapid' && x.role === 'retract' && x.to[2] < 0)
    expect(low.length).toBeGreaterThan(m.continuity.retracts / 2)
  })
})

describe('raster', () => {
  it('without jitter (min 100 %) every row is one cut at the max depth', () => {
    const moves = cuts(input({ pattern: 'raster', depthMin: 1 }))
    for (const m of moves) if (m.kind === 'line') expect(m.to[2]).toBeCloseTo(SURFACE - 0.6, 9)
  })
  it('rows are the pitch apart (across X at angle 0)', () => {
    const ys = [
      ...new Set(
        cuts(input({ pattern: 'raster', depthMin: 1 }))
          .filter((m) => m.kind === 'line' && m.role === 'plunge')
          .map((m) => (m.kind === 'line' ? +m.to[1].toFixed(6) : 0)),
      ),
    ].sort((a, b) => a - b)
    for (let k = 1; k < ys.length; k++) expect(ys[k]! - ys[k - 1]!).toBeCloseTo(2, 6)
  })
})
