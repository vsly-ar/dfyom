// @module-tag heavy
// DF1439: a V-bit's Line on a user plane that is not faced widens the stock left above the plane.
// The overcut check stops the export as before; its finding names the facing that cures it.
// Doc: docs/architecture/stock-model.md#a-line-on-an-unfaced-plane-df1439
import { expect, it, vi } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { deg, len } from '../library/library.fixture'
import { mill, run } from './chamfer-recut.fixture'
import { planOf, type Features } from './left-out.fixture'
import { overcutApp } from './overcut.fixture'

vi.setConfig({ testTimeout: 90_000 })

const PLANE: Features[number] = ['plane.set', { hinge: 'vMin', angle: '15°' }]
const line = (x0: string, x1: string): Features[number] => [
  'line',
  { on: 'plane1', paths: [{ segment: { start: [x0, '8'], end: [x1, '10'] } }], depth: '2' },
]
const TOOLS = [
  mill('12'),
  { ...mill('6'), name: 'V-bit 60', angle: deg('60'), fluteLength: len('5') },
]

it('is an overcut that says to face the plane; the facing before it cures it', async () => {
  const p = await planOf([PLANE, line('20', '45'), line('60', '85')], {
    mill: false,
    tools: TOOLS,
    thickness: '30',
  })
  const app = () => overcutApp(p.d.doc, p.services.library!, p.planId)
  const before = app()
  await before.evaluate()
  const { failed, overcuts } = await before.generate()
  expect(failed).toEqual([])
  expect(overcuts).toHaveLength(2)
  for (const o of overcuts) {
    expect(o).toMatchObject({ severity: 'error', rule: 'part' })
    expect(o.message).toContain('face Plane 1 before it')
    // both Lines: one facing, before the first of them
    expect(o.params).toMatchObject({
      planeName: 'Plane 1',
      facePlane: 'plane1',
      faceBefore: 'line1',
    })
    expect(o.params['into']).toBeGreaterThan(1)
  }
  // no less strict: the program is not written
  const e = expectErrCode(await before.export(), 'plan.overcut')
  expect(e.issues![0]!.params).toMatchObject({ facePlane: 'plane1' })

  // as the fix sends it
  const { partId } = p
  await run(p, 'design.facing.add', { partId, on: 'plane1', depth: '0 mm' })
  const ops = p.d.doc.parts[partId]!.operations
  await run(p, 'design.operation.move', { partId, operationId: ops.at(-1)!.id, toIndex: 0 })
  await run(p, 'project.apply', {})
  const after = app()
  await after.evaluate()
  expect(await after.generate()).toEqual({ failed: [], overcuts: [] })
  expectOk(await after.export())
})
