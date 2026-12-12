// Hardening DF586: the stock's height when a setup starts, less the earlier setups' whole-face
// facings. Doc: docs/modes/run.md#tool-and-setup-change-dialogs-df206
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'
import { stockHeightLeft } from './stock-left'

describe('stockHeightLeft (DF586)', () => {
  it('the setup after a bottom facing starts 2 mm lower; the first setup keeps the raw height', async () => {
    const s = await planSetup()
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '2' })
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    const raw = plan.stock.thickness.canonical
    const [first, second] = plan.setups
    expect(plan.setups).toHaveLength(2)
    expect(stockHeightLeft(plan, first!.id)).toBe(raw)
    // the top setup's own facing comes after its change, so it is not counted yet
    expect(stockHeightLeft(plan, second!.id)).toBeCloseTo(raw - 2, 9)
    expect(stockHeightLeft(plan, 'nope')).toBe(raw)
  })

  it('a facing of a region leaves the full height', async () => {
    const s = await planSetup()
    await s.run('design.facing.add', {
      partId: s.partId,
      on: 'stock.bottom',
      depth: '2',
      region: { band: { edge: 'front', width: '10' } },
    })
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    expect(stockHeightLeft(plan, plan.setups.at(-1)!.id)).toBe(plan.stock.thickness.canonical)
  })
})
