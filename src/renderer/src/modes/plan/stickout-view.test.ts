// DF945: the (i)'s reason of a tool's stickout
// (docs/modes/plan-v0.1.md#stickout-in-the-plan-df945).
import { describe, expect, it } from 'vitest'
import { plateEtch, type PlateEtch } from '../../../../core/plan/laser-marks.fixture'
import { loadPlan } from '../../../../core/plan/plan'
import { toolStickout } from '../../../../core/plan/stickout'
import { expectOk } from '../../../../shared/testing/result'
import { stickoutInfo } from './stickout-view'

const loaded = (p: PlateEtch) => expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))

describe('the (i) of a stickout', () => {
  it('says exact, set against recommended, what decides it and the range', async () => {
    const p = await plateEtch({ after: true, stickout: '25' })
    const plan = loaded(p)
    const s = toolStickout(plan, p.copy, undefined).unwrap()
    expect(stickoutInfo(plan, s, 'mm', { exact: true })).toBe(
      'The laser’s focus counts from this tool’s tip: no longer and no shorter. ' +
        'Set in the plan. Recommended: 26 mm. ' +
        'The least this tool goes out: the collet stays off the flutes. ' +
        'This tool goes 26 mm to 42 mm out.',
    )
  })
})
