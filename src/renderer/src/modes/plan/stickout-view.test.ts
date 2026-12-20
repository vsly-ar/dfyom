// DF945: the first tool Run names before Start and the (i)'s reason of a tool's stickout
// (docs/modes/plan-v0.1.md#stickout-in-the-plan-df945).
import { describe, expect, it } from 'vitest'
import { plateEtch, type PlateEtch } from '../../../../core/plan/laser-marks.fixture'
import { loadPlan } from '../../../../core/plan/plan'
import { toolStickout } from '../../../../core/plan/stickout'
import { expectOk } from '../../../../shared/testing/result'
import { firstToolStickout, stickoutInfo } from './stickout-view'

const loaded = (p: PlateEtch) => expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
const setupOf = (p: PlateEtch, id: string) => p.plan().setups.find((s) => s.id === id)!

describe('the first tool’s stickout before Start', () => {
  it('a tool that only takes Z0 for the laser: exactly the one its focus counts from', async () => {
    const set = await plateEtch({ stickout: '30' })
    expect(firstToolStickout(loaded(set), setupOf(set, set.etchId), undefined)).toEqual({
      stickout: 30,
      exact: true,
    })
    // none set: the recommended one, flutes 25 + 1, as exact
    const own = await plateEtch()
    await own.zero({ zeroTool: own.copy })
    expect(firstToolStickout(loaded(own), setupOf(own, own.etchId), undefined)).toEqual({
      stickout: 26,
      exact: true,
    })
  })

  it('the laser’s leg takes Z0: no tool, no stickout', async () => {
    const leg = await plateEtch()
    expect(firstToolStickout(loaded(leg), setupOf(leg, leg.etchId), undefined)).toBeUndefined()
  })

  it('a milled setup: exact when a laser counts from the tool at that stickout', async () => {
    const first = async (stickout?: string) => {
      const p = await plateEtch({ after: true, ...(stickout === undefined ? {} : { stickout }) })
      const setup = setupOf(p, p.afterId!)
      return firstToolStickout(loaded(p), setup, setup.operations[0]!.tool)
    }
    expect(await first('25')).toEqual({ stickout: 25, exact: true })
    // one stickout per tool copy: set for zeroing Z, it counts where the tool mills too
    expect(await first('30')).toEqual({ stickout: 30, exact: true })
    expect(await first()).toEqual({ stickout: 25, exact: false })
  })
})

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
