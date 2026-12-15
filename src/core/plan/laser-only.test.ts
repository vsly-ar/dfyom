// @module-tag heavy
// DF831: a setup that mills nothing takes Z0 with the tool the plan names
// (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831).
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { plateEtch, type PlateEtch } from './laser-marks.fixture'
import { laserMarks, millsNothing, zeroToolOf } from './laser-marks'
import { loadPlan } from './plan'

const loaded = (p: PlateEtch) => expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
const mark = (p: PlateEtch) => laserMarks(loaded(p)).get(p.line)!
const errors = (p: PlateEtch) => [
  ...new Set(
    p
      .findings()
      .filter((f) => f.code === 'plan.laser' && f.severity === 'error')
      .map((f) => f.rule),
  ),
]

describe('scratch', () => {
  it('a plate etch', async () => {
    const p = await plateEtch({ stickout: '30' })
    const plan = loaded(p)
    const setup = plan.setups.find((s) => s.id === p.etchId)!
    console.log(
      millsNothing(setup),
      zeroToolOf(plan, setup),
      errors(p),
      p.plan().setups[0]!.zeroTool,
    )
    const m = mark(p).mark.unwrap()
    console.log(m.focusZ, m.travelZ, m.surfaceZ, m.tool)
  })
})
