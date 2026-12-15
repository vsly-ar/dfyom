// @module-tag heavy
// DF831: what Run reads of a setup that mills nothing: the laser leg (no tool) or a Z0 tool
// (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831, docs/modes/run-laser.md).
import { describe, expect, it } from 'vitest'
import { plateEtch } from '../../../../core/plan/laser-marks.fixture'
import { laserOnlyZero, planRunInfo, setupChangeTools } from './plan-info'

describe('Run and a setup that mills nothing (DF831)', () => {
  it('the leg: no tool in order, none expected at the setup change', async () => {
    const p = await plateEtch({ before: true })
    const plan = p.plan()
    expect(laserOnlyZero(plan, p.etchId)).toBe('leg')
    expect(planRunInfo(plan, p.etchId)).toMatchObject({ tools: [], legZero: true })
    expect(setupChangeTools(plan, p.etchId).first).toBeUndefined()
    // a milled setup is as before
    expect(laserOnlyZero(plan, p.beforeId)).toBeUndefined()
    expect(planRunInfo(plan, p.beforeId).legZero).toBeUndefined()
  })

  it('a Z0 tool named instead: it is the first tool', async () => {
    const p = await plateEtch({ stickout: '30' })
    const plan = p.plan()
    expect(laserOnlyZero(plan, p.etchId)).toMatchObject({ name: 'Flat 6' })
    expect(planRunInfo(plan, p.etchId)).toMatchObject({ tools: ['Flat 6'] })
    expect(planRunInfo(plan, p.etchId).legZero).toBeUndefined()
    expect(setupChangeTools(plan, p.etchId).first?.name).toBe('Flat 6')
  })
})
