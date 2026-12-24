// DF274 Fold in a plan: a pattern (an engraved pattern) folded over a faced plane plans the
// plane's portion, an owned pocket (Line), in the plane's tilted setup and its toolpaths generate.
// Spec: docs/modes/patterns.md#fold-and-connect-hardening-df274
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { testStock } from '../design/design.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { planSetup } from './plan.fixture'

describe('a folded pattern in a plan', () => {
  it('cuts the plane portion in the tilted setup and generates', async () => {
    const s = await planSetup({
      part: false,
      stock: testStock('30'),
      services: { region2d: nodeRegion2d(), toolpaths: createToolpathCache() },
    })
    const { partId } = s
    await s.run('design.plane.set', { partId, face: '-y', hinge: 'vMax', angle: '30' })
    await s.run('design.facing.add', { partId, on: 'plane1', depth: '0' })
    await s.run('design.pattern.add', {
      partId,
      lattice: 'square',
      cell: { kind: 'circle', diameter: '6' },
      spacing: { pitch: ['10', '10'] },
      margin: '0',
      fit: 'clip',
      depth: '1',
      fold: 'plane1',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = s.plan(planId)
    const tilted = plan.setups.find((x) => x.plane === 'plane1')!
    expect(tilted).toBeDefined()
    const ids = tilted.operations.flatMap((o) => o.designOperationIds)
    expect(ids).toEqual(expect.arrayContaining(['pattern1_plane1Pocket']))
    expect(ids).not.toContain('pattern1_pocket')
    const { jobId } = (await s.run('plan.toolpath.generate', { planId })) as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  })

  it('engraves the plane portion of a folded engraved pattern in the tilted setup', async () => {
    const s = await planSetup({
      part: false,
      stock: { ...testStock('30'), length: '50', width: '40' },
      services: { region2d: nodeRegion2d(), toolpaths: createToolpathCache() },
    })
    const { partId } = s
    await s.run('design.plane.set', { partId, face: '-y', hinge: 'vMax', angle: '30' })
    await s.run('design.facing.add', { partId, on: 'plane1', depth: '0' })
    await s.run('design.engraving.add', {
      partId,
      layout: { lattice: 'square', spacing: { gap: '8' } },
      margin: '0',
      fold: 'plane1',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const tilted = s.plan(planId).setups.find((x) => x.plane === 'plane1')!
    const ids = tilted.operations.flatMap((o) => o.designOperationIds)
    expect(ids).toEqual(expect.arrayContaining(['engraving1_plane1Line']))
    expect(ids).not.toContain('engraving1_line')
    const { jobId } = (await s.run('plan.toolpath.generate', { planId })) as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  })
})
