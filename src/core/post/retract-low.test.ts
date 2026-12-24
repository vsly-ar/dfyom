// DF1406: an export the entry margin refuses because of the setup's retract height says so, with
// the height to set; that height exports. The margin itself stays.
// Doc: docs/modes/safe-links.md#a-retract-height-under-the-margin-df1406
import { expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { block, built, rectangle } from '../plan/feed-oracle.testing'
import { retractLow } from '../plan/material-check'
import type { MaterialHit } from '../toolpath/material-check'
import { exportPlan } from './plan-export'

it('a retract height under 0.5 mm: the refusal names it and what to set', async () => {
  const b = await built(block(), async (run, partId) => {
    await run('design.pocket.add', {
      partId,
      shape: rectangle('30', '30', '30', '30', '5'),
      depth: '6',
    })
  })
  const setupId = b.s.plan(b.planId).setups[0]!.id
  const retract = (retractHeight: string) =>
    b.s.run('plan.setup.update', { planId: b.planId, setupId, retractHeight })
  const run = () => exportPlan(b.s.d.doc, b.planId, b.services as never, {})

  await retract('0.3 mm')
  const e = expectErrCode(await run(), 'plan.travel.collision')
  expect(e.message).toMatch(
    /^Pocket 1: a rapid at .* ends 0\.3 mm above the material, less than the 0\.5 mm it must keep: the retract height of the setup is 0\.3 mm\. Set it to at least 0\.5 mm$/,
  )
  expect(e.message).not.toMatch(/regenerate|1 mm/)
  expect(e.issues[0]).toMatchObject({
    rule: 'retractLow',
    params: { retractHeight: 0.3, needed: 0.5 },
  })
  const { warnings } = b.s.query('plan.warning.list', { planId: b.planId }) as {
    warnings: { code: string; rule?: string; field?: string; severity: string }[]
  }
  expect(warnings.filter((w) => w.code === 'plan.travel')).toEqual([
    expect.objectContaining({
      rule: 'retractLow',
      field: 'setup.retractHeight',
      severity: 'error',
    }),
  ])

  await retract('0.4 mm')
  expectErrCode(await run(), 'plan.travel.collision')
  await retract('0.5 mm')
  expectOk(await run())
})

it('only a hit that a higher retract height clears is put down to it', () => {
  const hit = (z: number, material: number, margin = 0.5, more: Partial<MaterialHit> = {}) =>
    ({
      index: 0,
      kind: 'travel',
      role: 'approach',
      rapid: true,
      at: [0, 0, z],
      material,
      limit: z - margin,
      ...more,
    }) as MaterialHit
  const at = (retractHeight: number) => ({ id: 's1', retractHeight, clearanceHeight: 10 })
  expect(retractLow(hit(0.3, 0), at(0.3))).toBeCloseTo(0.5, 9)
  expect(retractLow(hit(0.7, 0, 1), at(0.7))).toBeCloseTo(1, 9)
  // the height is enough
  expect(retractLow(hit(0.3, 0), at(2))).toBeUndefined()
  // in the material, or lower over it than the height says: something else is wrong
  expect(retractLow(hit(-4, 0), at(0.3))).toBeUndefined()
  expect(retractLow(hit(0.1, 0), at(0.3))).toBeUndefined()
  expect(retractLow(hit(0.3, 0, 0.5, { beside: true }), at(0.3))).toBeUndefined()
  expect(retractLow(hit(0.3, 0, 0.5, { raw: { off: 0.5 } }), at(0.3))).toBeUndefined()
})
