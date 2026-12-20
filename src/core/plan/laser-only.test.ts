// @module-tag heavy
// DF831: a setup that mills nothing takes Z0 with the laser's leg (the user's decision), or with
// a tool it names; the laser's heights count from that Z0 as from a milled one
// (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831).
import { describe, expect, it } from 'vitest'
import { None } from '../../shared/result'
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
const overallOf = (p: PlateEtch) => {
  const copy = p.plan().snapshots.find((x) => x.id === p.copy)!
  return Number((copy.values as { overallLength: { source: string } }).overallLength.source)
}
// the fixture's laser: focus 45 mm below the nose, no nozzle distance; the setup's clearance 10 mm
const NOSE = 45
const CLEARANCE = 10

describe('the laser leg takes Z0 where nothing is milled (DF831)', () => {
  it('Z0 is the focus on the surface: the line at Z 0, travel at the clearance (hand-computed)', async () => {
    const p = await plateEtch()
    expect(zeroOf(p)).toMatchObject({ set: false, tool: { zeroing: 'leg', name: 'IR 2 W' } })
    const m = markOf(p)
    // the leg as a tool whose tip is the focus: stickout 45 → surface 0 + 45 − 45
    expect(m.focusZ).toBe(0)
    // the nozzle (the focus while its distance is not entered) is 0 below that tip:
    // max(clearance 10, 10 + 0, 0 + 2)
    expect(m.travelZ).toBe(CLEARANCE)
    expect(m.toolOut).toBe(false)
    expect(rules(p)).toEqual([])
  })

  it('the heights equal a milled Z0 with a tool of stickout S = the focus below the nose', async () => {
    const leg = markOf(await plateEtch())
    // (taken out before the laser: its tip would be at the surface)
    const tool = markOf(
      await plateEtch({ stickout: String(NOSE), params: { laserPreset: 'Marks', toolOut: 'on' } }),
    )
    expect([tool.focusZ, tool.travelZ]).toEqual([leg.focusZ, leg.travelZ])
  })

  it('no tool is in the spindle: no tool-in-the-way finding, no take-the-tool-out', async () => {
    // a long tool named instead would reach the stock beside the laser
    const named = await plateEtch({ stickout: '59' })
    expect(rules(named)).toContain('toolInTheWay')
    await named.zero({ zeroTool: null })
    expect(rules(named)).toEqual([])
    const out = await plateEtch({ params: { laserPreset: 'Marks', toolOut: 'on' } })
    expect(markOf(out).toolOut).toBe(false)
  })

  it('the same before or after a milled setup: milled setups keep their own Z0', async () => {
    for (const p of [await plateEtch({ before: true }), await plateEtch({ after: true })]) {
      expect(zeroOf(p)!.tool.zeroing).toBe('leg')
      expect(markOf(p).focusZ).toBe(0)
    }
    // a pocket milled in the same setup: the pocket's tool (its set stickout 25), not the leg
    const milled = markOf(await plateEtch({ after: true, keep: true }))
    expect(milled.tool.zeroing).toBeUndefined()
    expect([milled.focusZ, milled.travelZ]).toEqual([NOSE - 25, CLEARANCE + NOSE - 25])
  })
})

describe('a tool named instead of the leg (DF831)', () => {
  it('its stickout S gives the heights of a milled Z0 of stickout S (hand-computed)', async () => {
    const p = await plateEtch({ stickout: '30' })
    const m = markOf(p)
    expect(m.focusZ).toBe(NOSE - 30)
    expect(m.travelZ).toBe(CLEARANCE + (NOSE - 30))
    expect(m.tool).toMatchObject({ name: 'Flat 6', stickout: 30, zeroing: 'tool' })
    const milled = markOf(await plateEtch({ after: true, keep: true }))
    await p.zero({ zeroStickout: '25' })
    expect([markOf(p).focusZ, markOf(p).travelZ]).toEqual([milled.focusZ, milled.travelZ])
  })

  it('a stickout in inches', async () => {
    const p = await plateEtch({ stickout: '1.25in' })
    // 1.25 in = 31.75 mm: 45 − 31.75
    expect(markOf(p).focusZ).toBe(13.25)
    expect(markOf(p).travelZ).toBe(CLEARANCE + 13.25)
  })

  it('without a set stickout: the one the plan recommends, its min (DF945)', async () => {
    const p = await plateEtch()
    await p.zero({ zeroTool: p.copy })
    expect(rules(p)).toEqual([])
    // it mills nothing: the 25 mm flutes + 1
    expect(markOf(p).tool).toMatchObject({ name: 'Flat 6', stickout: 26 })
  })

  it('a library tool is copied; another tool drops the stickout; null goes back to the leg', async () => {
    const p = await plateEtch({ stickout: '30' })
    const { id } = (await p.s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: 'Probe 3',
        diameter: len('3'),
        maxStickout: len('22'),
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
    await p.zero({ zeroTool: null })
    expect(p.plan().setups[0]!.zeroTool).toBeUndefined()
    expect(p.plan().snapshots.some((x) => x.kind === 'tool' && x.values.name === 'Probe 3')).toBe(
      false,
    )
    expect(zeroOf(p)!.tool.zeroing).toBe('leg')
  })

  it('refuses a stickout of 0 or less, and one without a tool (the leg has none)', async () => {
    const p = await plateEtch({ stickout: '30' })
    for (const zeroStickout of ['0', '-2'])
      await p.s.fail(
        'plan.setup.update',
        { planId: p.planId, setupId: p.etchId, zeroStickout },
        'model.invariant',
      )
    expect(markOf(p).focusZ).toBe(15)
    const leg = await plateEtch()
    await leg.s.fail(
      'plan.setup.update',
      { planId: leg.planId, setupId: leg.etchId, zeroStickout: '30' },
      'model.invariant',
    )
    expect(leg.plan().setups[0]!.zeroTool).toBeUndefined()
  })
})

describe('one stickout per tool copy, never below its stop (DF945)', () => {
  it('a Z0 tool shorter than the stop is refused; a stored one is an error once the bore is shallower', async () => {
    const machine = (colletDepth: string) => ({ holder: { preset: 'er11', colletDepth } })
    const p = await plateEtch({ machine: machine('25') })
    const stop = overallOf(p) - 25
    await p.zero({ zeroTool: p.copy })
    const e = await p.s.failWith(
      'plan.setup.update',
      { planId: p.planId, setupId: p.etchId, zeroStickout: String(stop - 1) },
      'model.invariant',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'stickoutStop', params: { stop } })
    await p.zero({ zeroStickout: String(stop) })
    expect(markOf(p).focusZ).toBe(NOSE - stop)
    expect(rules(p)).not.toContain('stickoutStop')
    const copy = p.plan().snapshots.find((x) => x.id === p.plan().machine)!
    await p.s.run('library.machine.update', {
      id: copy.libraryItemId,
      revision: 1,
      values: { ...libraryInput(copy.values), ...machine('20') },
    })
    await p.s.run('plan.libraryItem.update', { planId: p.planId, snapshotId: copy.id })
    expect(rules(p)).toContain('stickoutStop')
  })

  it('the focus counts with the stickout of a last pass’s own tool, not the operation’s', async () => {
    const p = await plateEtch({ after: true, keep: true })
    const setup = () => p.plan().setups[0]!
    const pocket = setup().operations.find((o) => o.id !== p.line)!
    const { id } = (await p.s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: 'Ball 5',
        type: 'ballEndMill',
        diameter: len('5'),
        presets: [],
      }),
    })) as { id: string }
    // a texture on the pocket's floor, cut last
    const feeds = { overrides: { spindleSpeed: '18000', feedRate: '1200', plungeRate: '300' } }
    await p.s.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: pocket.id,
      passes: [{ type: 'raster', tool: id, feeds, stickout: '33' }],
    })
    expect(pocket.stickout?.source).toBe('25')
    expect(markOf(p).tool).toMatchObject({ name: 'Ball 5', stickout: 33 })
    expect(markOf(p).focusZ).toBe(NOSE - 33)
  })
})

describe('where nothing takes Z0, and the module (DF831)', () => {
  it('nothing takes Z0 without a laser for the leg', async () => {
    const plan = loaded(await plateEtch())
    const setup = plan.setups[0]!
    expect(zeroToolOf(plan, setup)).toBeDefined()
    expect(zeroToolOf({ ...plan, machine: None }, setup)).toBeUndefined()
  })

  it('the laser module: nothing milled, nothing to check (no moduleUnchecked)', async () => {
    const unmeasured = { offset: undefined }
    expect(rules(await plateEtch({ laser: unmeasured }), 'info')).not.toContain('moduleUnchecked')
    const milled = await plateEtch({ after: true, keep: true, laser: unmeasured })
    expect(rules(milled, 'info')).toContain('moduleUnchecked')
  })
})
