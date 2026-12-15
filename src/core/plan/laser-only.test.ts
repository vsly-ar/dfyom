// @module-tag heavy
// DF831: a setup that mills nothing takes Z0 with the tool the plan names, and the laser's heights
// count from its tip as from a milled Z0 (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831).
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { len, libraryInput } from '../library/library.fixture'
import { plateEtch, type PlateEtch } from './laser-marks.fixture'
import { laserMarks, zeroToolOf } from './laser-marks'
import { loadPlan, type LoadedPlan } from './plan'
import { flat6 } from './plan.fixture'

const loaded = (p: PlateEtch) => expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
const markOf = (p: PlateEtch, plan: LoadedPlan = loaded(p)) =>
  laserMarks(plan).get(p.line)!.mark.unwrap()
const zeroOf = (p: PlateEtch) => {
  const plan = loaded(p)
  return zeroToolOf(
    plan,
    plan.setups.find((s) => s.id === p.etchId)!,
  )
}
const rules = (p: PlateEtch, severity = 'error') => [
  ...new Set(
    p
      .findings()
      .filter((f) => f.code === 'plan.laser' && f.severity === severity)
      .map((f) => f.rule),
  ),
]
// the fixture's laser: focus 45 mm below the nose, no focus distance; the setup's clearance 10 mm
const NOSE = 45
const CLEARANCE = 10

describe('the Z0 of a setup that mills nothing (DF831)', () => {
  it('the zeroing tool of stickout S gives the heights of a milled Z0 of stickout S (hand-computed)', async () => {
    const p = await plateEtch({ stickout: '30' })
    const m = markOf(p)
    // focus: surface 0 + 45 below the nose − 30 of tool; travel: the nozzle 45 − 30 = 15 below the tip
    expect(m.focusZ).toBe(0 + NOSE - 30)
    expect(m.travelZ).toBe(CLEARANCE + (NOSE - 30))
    expect(m.tool).toMatchObject({ name: 'Flat 6', stickout: 30, zeroing: true })
    // the same line after a pocket milled in the setup with stickout 25 and with that Z0: 45 − 25
    const milled = await plateEtch({ after: true, keep: true })
    const z = markOf(milled)
    expect(z.tool.zeroing).toBeUndefined()
    expect([z.focusZ, z.travelZ]).toEqual([NOSE - 25, CLEARANCE + NOSE - 25])
    await p.zero({ zeroStickout: '25' })
    const again = markOf(p)
    expect([again.focusZ, again.travelZ]).toEqual([z.focusZ, z.travelZ])
  })

  it('a stickout in inches', async () => {
    const p = await plateEtch({ stickout: '1.25in' })
    // 1.25 in = 31.75 mm: 45 − 31.75
    expect(markOf(p).focusZ).toBe(13.25)
    expect(markOf(p).travelZ).toBe(CLEARANCE + 13.25)
  })

  it('the default: the tool the setup before leaves in the spindle, with its stickout', async () => {
    const p = await plateEtch({ before: true })
    const zero = zeroOf(p)!
    expect(zero.set).toBe(false)
    expect(zero.tool.stickout).toBe(40)
    expect(markOf(p).focusZ).toBe(NOSE - 40)
    // the nozzle 5 mm below the tip
    expect(markOf(p).travelZ).toBe(CLEARANCE + 5)
    expect(rules(p)).toEqual([])
  })

  it('the default without a setup before: the plan’s first milled tool, from a setup after', async () => {
    const p = await plateEtch({ after: true })
    const zero = zeroOf(p)!
    expect(zero).toMatchObject({ set: false, tool: { stickout: 25 } })
    expect(p.plan().setups.map((s) => s.id)).toEqual([p.etchId, p.afterId])
    expect(markOf(p).focusZ).toBe(NOSE - 25)
  })

  it('without a stickout the plan or the tool knows, the setup’s Z0 stickout is asked for', async () => {
    const p = await plateEtch()
    const f = p.findings().find((x) => x.rule === 'stickoutUnknown')!
    expect(f).toMatchObject({ severity: 'error', field: 'zeroStickout' })
    expect(f.params).toMatchObject({ tool: 'Flat 6' })
    await p.zero({ zeroStickout: '30' })
    expect(rules(p)).toEqual([])
  })

  it('the plan names another tool: a copy, or a library tool it copies; another tool drops the stickout', async () => {
    const p = await plateEtch({ stickout: '30' })
    const { id } = (await p.s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: 'Probe 3',
        diameter: len('3'),
        stickout: len('22'),
      }),
    })) as { id: string }
    await p.zero({ zeroTool: id })
    const own = p.plan().setups[0]!.zeroTool!
    expect(own.stickout).toBeUndefined()
    expect(p.plan().snapshots.find((x) => x.id === own.tool)).toMatchObject({
      kind: 'tool',
      values: { name: 'Probe 3' },
    })
    expect(zeroOf(p)).toMatchObject({ set: true, tool: { name: 'Probe 3', stickout: 22 } })
    expect(markOf(p).focusZ).toBe(NOSE - 22)
    // the copy stays while it is named, and goes with it
    await p.zero({ zeroTool: null })
    expect(p.plan().setups[0]!.zeroTool).toBeUndefined()
    expect(p.plan().snapshots.some((x) => x.kind === 'tool' && x.values.name === 'Probe 3')).toBe(
      false,
    )
  })

  it('refuses a stickout of 0 or less, and keeps what was set', async () => {
    const p = await plateEtch({ stickout: '30' })
    for (const zeroStickout of ['0', '-2'])
      await p.s.fail(
        'plan.setup.update',
        { planId: p.planId, setupId: p.etchId, zeroStickout },
        'model.invariant',
      )
    expect(markOf(p).focusZ).toBe(15)
  })

  it('noZero stays where the plan has no tool at all', async () => {
    const p = await plateEtch({ stickout: '30' })
    const plan = loaded(p)
    const bare: LoadedPlan = { ...plan, tools: new Map() }
    const r = laserMarks(bare).get(p.line)!
    expect(r.mark.isNone()).toBe(true)
    expect(r.findings).toEqual([
      expect.objectContaining({ rule: 'noZero', severity: 'error', field: 'setup' }),
    ])
  })

  it('the laser module: nothing milled, nothing to check (no moduleUnchecked)', async () => {
    const unmeasured = { offset: undefined }
    const p = await plateEtch({ stickout: '30', laser: unmeasured })
    expect(rules(p, 'info')).not.toContain('moduleUnchecked')
    // a setup that mills is still told
    const milled = await plateEtch({ after: true, keep: true, laser: unmeasured })
    expect(rules(milled, 'info')).toContain('moduleUnchecked')
  })
})
