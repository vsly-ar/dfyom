// DF183: edge chamfers whose bevel reaches the edge's floor, alone or meeting another bevel at a
// ridge (the jewellery box V-ridge: a 4 mm band between two 2 mm steps, both edges 2 × 45°). The
// part evaluates (the removal solid stops at the floor, its bottom cap is labelled), the walls
// vanish exactly at the floor's depth and `dfm.chamferTooDeep` waits for a deeper bevel.
// Doc: docs/modes/edge-chamfers.md#removal-solid, docs/plans/hardening.md (DF183)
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

const codes = (s: DesignSetup) =>
  (
    expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: DfmWarning[]
    }
  ).warnings.map((w) => `${w.operation}:${w.code}`)

type Chamfers = 'both' | 'outer' | 'inner'

/**
 * A facing, an outer step (pocket1: an 80 × 50 ring round a 60 × 30 island) and an inner step
 * (pocket2: 52 × 22), both 2 deep on the facing's floor: a 4 mm band between them. `outer`
 * chamfers the island's loop of pocket1, `inner` pocket2's rim.
 */
async function ridge(width: string, chamfers: Chamfers) {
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
  await step({ kind: 'rectangle', center: ['50', '30'], length: '52', width: '22' })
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
