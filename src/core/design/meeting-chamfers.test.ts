// DF183: edge chamfers whose bevel reaches the edge's floor, alone or meeting another bevel at a
// ridge (the jewellery box V-ridge: a 4 mm band between two 2 mm steps, both edges 2 × 45°). The
// part evaluates (the removal solid stops at the floor, its bottom cap is labelled), the walls
// vanish exactly at the floor's depth and `dfm.chamferTooDeep` waits for a deeper bevel. The two
// chamfers see the wall between them: `dfm.chamferMeets` on each once their widths together pass
// the wall (DF183's open part).
// Doc: docs/modes/edge-chamfers.md#removal-solid, docs/modes/edge-chamfers.md#dfm-findings,
// docs/plans/archive/log-2026-12.md (DF183)
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { evaluatePart, type PartEvaluation } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning } from '../geometry/model'
import type { SolidKernel } from '../geometry/solid-port'
import { designSetup, type DesignSetup } from './design.fixture'
import { partGeometryInput } from './load'

const region2d = nodeRegion2d()
const ui = uiSource()

const warnings = (s: DesignSetup) =>
  (
    expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: DfmWarning[]
    }
  ).warnings
const codes = (s: DesignSetup) => warnings(s).map((w) => `${w.operation}:${w.code}`)

type Chamfers = 'both' | 'outer' | 'inner'

/**
 * A facing, an outer step (pocket1: an 80 × 50 ring round a 60 × 30 island) and an inner step
 * (pocket2: 52 × 22), both 2 deep on the facing's floor: a 4 mm band between them. `outer`
 * chamfers the island's loop of pocket1, `inner` pocket2's rim.
 */
async function ridge(
  width: string,
  chamfers: Chamfers,
  inner: readonly [string, string] = ['52', '22'],
) {
  const s = await designSetup({ services: { region2d } })
  await s.run('design.facing.add', { partId: s.partId, depth: '1' })
  const rect = (op: string, length: string, w: string) => ({
    kind: 'rectangle',
    op,
    center: ['0', '0'],
    length,
    width: w,
  })
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [rect('add', '80', '50'), rect('subtract', '60', '30')],
  })
  const step = (shape: object) =>
    s.run('design.pocket.add', { partId: s.partId, on: 'facing1.floor', depth: '2', shape })
  await step({ kind: 'named', shapeId: 'shape1', center: ['50', '30'] })
  await step({ kind: 'rectangle', center: ['50', '30'], length: inner[0], width: inner[1] })
  const chamfer = (args: object) =>
    s.run('design.chamfer.add', { partId: s.partId, width, ...args })
  if (chamfers !== 'inner') await chamfer({ edgeOf: 'pocket1', loops: [1] })
  if (chamfers !== 'outer') await chamfer({ edgeOf: 'pocket2' })
  return s
}

describe('DF183: bevels that reach the edge floor', () => {
  let kernel: SolidKernel
  beforeAll(async () => {
    kernel = expectOk(await loadManifold())
  })
  const evaluate = (s: DesignSetup): PartEvaluation => {
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    return expectOk(kernel.withSolids((solids) => evaluatePart(input, solids, undefined, region2d)))
  }
  const walls = (e: PartEvaluation, pocket: string) =>
    e.surfaces.filter((id) => id.startsWith(`${pocket}.wall`))

  it('two 2 × 45° bevels meeting on a 4 mm band leave a V-ridge, no evaluation error', async () => {
    const at = async (w: string) => evaluate(await ridge(w, 'both'))
    const narrow = await at('1.95')
    const exact = await at('2')
    const over = await at('2.001')
    // the band's walls keep only the solid's floor clearance (below the chord tolerance)
    expect(walls(narrow, 'pocket2')).toHaveLength(4)
    expect(exact.surfaces).toEqual(expect.arrayContaining(['chamfer1.bevel', 'chamfer2.bevel']))
    // the floors keep their ids (not lowered or taken by the bevels' caps): continuous in the
    // width
    expect(exact.surfaces).toEqual(expect.arrayContaining(['pocket1.floor', 'pocket2.floor']))
    // 1.95 → 2: the two bevels' extra ≈ (90 + 74) × (2² − 1.95²) mm³ ≈ 32, no floor layer
    expect(narrow.volume - exact.volume).toBeGreaterThan(25)
    expect(narrow.volume - exact.volume).toBeLessThan(40)
    expect(exact.volume - over.volume).toBeGreaterThan(0)
    expect(exact.volume - over.volume).toBeLessThan(1)
  })

  it('a bevel alone reaching a step floor evaluates; the outside and inside sweeps', async () => {
    for (const side of ['outer', 'inner'] as const) {
      const e = evaluate(await ridge('2', side))
      expect(e.surfaces).toContain('chamfer1.bevel')
      expect(e.surfaces).toEqual(expect.arrayContaining(['pocket1.floor', 'pocket2.floor']))
    }
  })

  it('a deeper bevel still evaluates, stopped at the floor, and is chamferTooDeep', async () => {
    const s = await ridge('2.05', 'both')
    const e = evaluate(s)
    expect(e.surfaces).toEqual(expect.arrayContaining(['pocket1.floor', 'pocket2.floor']))
    expect(codes(s)).toEqual(
      expect.arrayContaining(['chamfer1:dfm.chamferTooDeep', 'chamfer2:dfm.chamferTooDeep']),
    )
    // at the floor's depth exactly the tip only touches the floor: no finding
    expect(codes(await ridge('2', 'both')).filter((c) => c.endsWith('TooDeep'))).toEqual([])
  })

  it('a circular chamfer reaching a blind hole floor evaluates (its cap is the cone)', async () => {
    for (const width of ['1', '1.5']) {
      const s = await designSetup({ services: { region2d } })
      await s.run('design.drilling.add', {
        partId: s.partId,
        center: ['30', '30'],
        diameter: '6',
        bottom: 'flat',
        depth: '1',
      })
      await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'drill1', width })
      expect(evaluate(s).surfaces).toContain('chamfer1.cone')
      expect(codes(s)).toContain('chamfer1:dfm.chamferTooDeep')
    }
  })
})

describe('DF183: the wall between two chamfers', () => {
  const meets = (s: DesignSetup) => warnings(s).filter((w) => w.code === 'dfm.chamferMeets')

  it('the ridge: no finding while the bevels together stay within the 4 mm band', async () => {
    for (const w of ['1.95', '2']) expect(meets(await ridge(w, 'both'))).toEqual([])
    // one bevel alone keeps a top on the band at any width up to the band
    expect(meets(await ridge('2.05', 'inner'))).toEqual([])
  })

  it('the ridge at 2.05: each chamfer meets the other on the 4 mm band', async () => {
    const m = meets(await ridge('2.05', 'both'))
    expect(m.map((w) => w.operation).sort()).toEqual(['chamfer1', 'chamfer2'])
    for (const w of m) {
      expect(w.params['wall']).toBeCloseTo(4, 1)
      expect(w.params['with']).toBe(w.operation === 'chamfer1' ? 'chamfer2' : 'chamfer1')
      expect(w.suggestion).toEqual({ relation: 'atMost', value: expect.closeTo(2, 1) })
      // the marker lies on the band (between the inner step's rim and the island's edge)
      const [u, v] = w.params['at'] as number[]
      const dx = Math.abs(u! - 50)
      const dy = Math.abs(v! - 30)
      expect(Math.max(dx - 26, dy - 11)).toBeGreaterThan(-0.1)
      expect(Math.min(30 - dx, 15 - dy)).toBeGreaterThan(-0.1)
    }
  })

  it('a 3 mm band at 2 mm each: both meet, suggested 1.5 mm each', async () => {
    const m = meets(await ridge('2', 'both', ['54', '24']))
    expect(m).toHaveLength(2)
    for (const w of m) {
      expect(w.params['wall']).toBeCloseTo(3, 1)
      expect(w.suggestion).toEqual({ relation: 'atMost', value: expect.closeTo(1.5, 1) })
    }
    expect(meets(await ridge('1.45', 'both', ['54', '24']))).toEqual([])
  })
})
