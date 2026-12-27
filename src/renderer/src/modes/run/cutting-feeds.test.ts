// The machine a cut without an operation is suggested feeds for, and the plan's copy of it when
// the library has none (DF1509). Doc: docs/modes/run-quick-cuts.md#tool-and-feeds
import { describe, expect, it } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { rpm } from '../../../../core/library/library.fixture'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { createFakeBridge } from '../../test/bridge'
import { cuttingMachine, suggestFeeds, type CuttingMachine } from './cutting-feeds'

async function setup() {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const plan = s.plan(planId)
  const ask = (machine: CuttingMachine, toolId = s.tools.flat4) =>
    suggestFeeds(bridge, {
      toolId,
      materialClass: 'aluminum',
      engagement: { kind: 'slot' },
      locked: { stepdown: 0.1 },
      machine,
    })
  const asked = () => bridge.calls.filter((c) => c.name === 'feedsSpeeds.suggest').length
  return { s, plan, ask, asked }
}

/** The plan with its machine copy not linked to a library item. */
const unlinked = (plan: PlanDTO): PlanDTO => ({
  ...plan,
  snapshots: plan.snapshots.map((snap) => {
    if (snap.id !== plan.machine) return snap
    const { libraryItemId: _id, ...copy } = snap
    return copy
  }),
})

describe('cuttingMachine', () => {
  it('the plan’s machine before the chosen one, its copy when there is no library item', async () => {
    const { s, plan } = await setup()
    expect(cuttingMachine(undefined, undefined)).toBeUndefined()
    expect(cuttingMachine(undefined, 'chosen')).toEqual({ key: 'chosen', libraryId: 'chosen' })
    expect(cuttingMachine(plan, 'chosen')).toMatchObject({ libraryId: s.machineId })
    const copy = cuttingMachine(unlinked(plan), 'chosen')!
    expect(copy.libraryId).toBeUndefined()
    expect(copy.copy?.spindle.maxSpeed).toBeDefined()
    expect(cuttingMachine({ ...plan, snapshots: [] }, 'chosen')).toBeUndefined()
  })
})

describe('suggestFeeds (DF1509)', () => {
  it('the copy gives what the library machine of the same values gives', async () => {
    const { plan, ask, asked } = await setup()
    const library = (await ask(cuttingMachine(plan, undefined)!)).unwrap()
    expect(library).toMatchObject({ spindleSpeed: { value: expect.any(Number) } })
    expect(asked()).toBe(1)
    const copy = (await ask(cuttingMachine(unlinked(plan), undefined)!)).unwrap()
    expect(copy).toEqual(library)
    expect(asked()).toBe(1)
  })

  it('the copy’s spindle limit holds', async () => {
    const { plan, ask } = await setup()
    const m = cuttingMachine(unlinked(plan), undefined)!
    const at = await ask({
      ...m,
      copy: { ...m.copy!, spindle: { ...m.copy!.spindle, maxSpeed: rpm('6000') } },
    })
    expect(at.unwrap().spindleSpeed!.value).toBeLessThanOrEqual(6000)
  })

  it('a machine the library no longer has: the copy; a missing tool stays an error', async () => {
    const { s, plan, ask } = await setup()
    const m = cuttingMachine(plan, undefined)!
    const before = (await ask(m)).unwrap()
    await s.run('library.machine.remove', { id: s.machineId, confirm: true, revision: 1 })
    expect((await ask(m)).unwrap()).toEqual(before)
    const { copy: _copy, ...noCopy } = m
    expect((await ask(noCopy)).isErr()).toBe(true)
    expect((await ask(m, 'no-such-tool')).isErr()).toBe(true)
  })
})
