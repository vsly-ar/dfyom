// @module-tag heavy
// EB3c vertical stock corners through the plan: a 100 × 60 × 12 blank, its four vertical corners
// cut 3 × 45° from the top (one plan operation, a flat end mill, the corner pockets through) and a
// 1 × 45° bevel all round the stock top (another edge break). On the heightmap of both toolpaths
// each corner is gone through the full thickness along its 45° cut, the bevel follows the clipped
// outline (the corner cuts bevelled too), no offcut is left (the wedge opens to the air); a stickout shorter than the stock
// thickness is the reach finding of the corners' plan operation.
// Spec: docs/plans/proposal-edge-finishes.md#implementation-eb3c
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { chamferMill, endMill } from '../toolpath/testing/fixtures'
import { Heightmap } from '../toolpath/testing/oracles'
import type { PlanWarning } from './checks'
import { planOperationLabel } from './labels'
import { opsOf, planSetup, type PlanSetup } from './plan.fixture'

const ui = uiSource()
const region2d = nodeRegion2d()

const BLANK = {
  name: 'Blank',
  shape: 'block',
  length: '100',
  width: '60',
  thickness: '12',
  material: { name: 'Oak', class: 'hardwood' },
}

async function cornersAndBevel(): Promise<{ s: PlanSetup; planId: string }> {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc, stock: BLANK })
  await s.run('library.tool.add', {
    values: libraryInput({
      name: 'Chamfer 12',
      type: 'chamferMill' as const,
      diameter: len('12'),
      angle: deg('90'),
      fluteLength: len('8'),
      overallLength: len('50'),
      fluteCount: num('2'),
      toolMaterial: 'carbide' as const,
      presets: [],
    }),
  })
  await s.run('design.edgeBreak.add', {
    partId: s.partId,
    name: 'Corners',
    width: '3',
    targets: [{ edgeOf: 'stock.top', corners: [0, 1, 2, 3] }],
  })
  await s.run('design.edgeBreak.add', {
    partId: s.partId,
    name: 'Top bevel',
    width: '1',
    targets: [{ edgeOf: 'stock.top' }],
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId }
}

const opOf = (s: PlanSetup, planId: string, designId: string) =>
  opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes(designId))!

async function generate(s: PlanSetup, planId: string, designId: string): Promise<Toolpath> {
  const op = opOf(s, planId, designId)
  const { jobId } = expectOk(
    await s.d.dispatch('plan.toolpath.generate', { planId, planOperationIds: [op.id] }, ui),
  ).value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  return (
    s.query('plan.toolpath.get', { planId, planOperationId: op.id }) as { toolpath: Toolpath }
  ).toolpath
}

const warnings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings

describe('vertical stock corners in a plan (EB3c)', () => {
  it('four 3 × 45° corners through, a top bevel all round following them, no offcut', async () => {
    const { s, planId } = await cornersAndBevel()
    const corners = opOf(s, planId, 'edgeBreak1_edge1_frontLeft')
    expect(corners.designOperationIds).toEqual([
      'edgeBreak1_edge1_frontLeft',
      'edgeBreak1_edge1_frontRight',
      'edgeBreak1_edge1_backRight',
      'edgeBreak1_edge1_backLeft',
    ])
    expect(planOperationLabel(s.part(), corners.designOperationIds)).toBe('Corners · 4 corners')
    const bevel = opOf(s, planId, 'edgeBreak2_edge1')
    // the corners before the bevel (the bevel runs along the clipped outline)
    const order = opsOf(s.plan(planId)).map((o) => o.id)
    expect(order.indexOf(corners.id)).toBeLessThan(order.indexOf(bevel.id))
    expect(warnings(s, planId).filter((w) => w.severity === 'error')).toEqual([])
    expect(warnings(s, planId).filter((w) => w.rule === 'reach')).toEqual([])

    const hm = new Heightmap(100, 60, 0.1)
    hm.sweep(endMill(6), await generate(s, planId, 'edgeBreak1_edge1_frontLeft'), 0.05)
    hm.sweep(chamferMill(12, 90), await generate(s, planId, 'edgeBreak2_edge1'), 0.05)
    const at = (x: number, y: number) =>
      hm.z[Math.floor(y / hm.cell) * hm.nx + Math.floor(x / hm.cell)]!
    // each corner gone through the thickness inside its cut (x + y < 3 at the front-left)
    for (const [x, y] of [
      [0.5, 0.5],
      [99.5, 0.5],
      [99.5, 59.5],
      [0.5, 59.5],
      [2.3, 0.3],
      [97.7, 59.7],
    ])
      expect(at(x!, y!)).toBeLessThanOrEqual(-12)
    // the cut is 45°: past the diagonal the material stands, bevelled 1 mm at the cut
    const n = Math.SQRT1_2
    const onCut = (d: number) => at(1.5 + d * n, 1.5 + d * n) // d mm inward from the cut
    expect(onCut(0.05)).toBeCloseTo(-0.95, 1)
    expect(onCut(0.5)).toBeCloseTo(-0.5, 1)
    expect(onCut(1.2)).toBe(0)
    // the sides bevelled 1 mm between the cuts, the bevel only as far as the stock's top reaches
    expect(at(50, 0.05)).toBeCloseTo(-0.95, 1)
    expect(at(99.95, 30)).toBeCloseTo(-0.95, 1)
    expect(at(50, 59.95)).toBeCloseTo(-0.95, 1)
    expect(at(0.05, 30)).toBeCloseTo(-0.95, 1)
    expect(at(50, 1.2)).toBe(0)
    expect(at(50, 30)).toBe(0)
    // no offcut: the wedge is open to the air, nothing of it stands beyond the cut
    for (let d = 0.1; d < 2.9; d += 0.2) expect(at(d, 2.9 - d)).toBeLessThanOrEqual(-12)
  })

  it('a stickout shorter than the stock is the corners plan operation reach finding', async () => {
    const { s, planId } = await cornersAndBevel()
    const op = opOf(s, planId, 'edgeBreak1_edge1_frontLeft')
    await s.run('plan.operation.update', { planId, planOperationId: op.id, stickout: '10' })
    const reach = warnings(s, planId).filter(
      (w) => w.rule === 'reach' && w.planOperationId === op.id,
    )
    // one per corner pocket
    expect(reach).toHaveLength(4)
    expect(reach[0]!.params).toMatchObject({ stickout: 10 })
    expect(reach[0]!.params!['depth']).toBeGreaterThan(12)
  })
})
