// The step of each plan selection (hardening DF1125): every row of the proposal's table over two
// setups, with an operation marked cut, a disabled one and passes placed apart.
// Doc: docs/plans/proposal-part-at-step.md#what-each-selection-shows
import { describe, expect, it } from 'vitest'
import { neighbourSteps, planStep } from './at-step'
import { addRoughPass, planSetup } from './plan.fixture'

/** Setups Bottom (a facing) and Top (the test part). */
async function plan() {
  const s = await planSetup()
  await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const dto = () => s.plan(planId)
  const design = (selected: string | null) => planStep(dto(), selected)?.designOperationIds
  const ops = (setup: number) => dto().setups[setup]!.operations
  const cuts = (...lists: ReturnType<typeof ops>[]) =>
    lists.flat().flatMap((o) => o.designOperationIds)
  return { s, planId, dto, design, ops, cuts }
}

describe('the step of a plan selection (DF1125)', () => {
  it('an operation: it, the earlier ones and the earlier setups', async () => {
    const t = await plan()
    expect(t.dto().setups).toHaveLength(2)
    const [bottom, top] = [t.ops(0), t.ops(1)]
    expect(top.length).toBeGreaterThan(2)
    expect(t.design(bottom[0]!.id)).toEqual(t.cuts(bottom))
    top.forEach((o, i) => expect(t.design(o.id)).toEqual(t.cuts(bottom, top.slice(0, i + 1))))
    expect([...planStep(t.dto(), top[1]!.id)!.planOperationIds]).toEqual(
      [...bottom, ...top.slice(0, 2)].map((o) => o.id),
    )
  })

  it('a setup: all its operations and the earlier setups; the plan or nothing: finished', async () => {
    const t = await plan()
    expect(t.design(t.dto().setups[0]!.id)).toEqual(t.cuts(t.ops(0)))
    expect(t.design(t.dto().setups[1]!.id)).toEqual(t.cuts(t.ops(0), t.ops(1)))
    expect(t.design(null)).toBeUndefined()
    expect(t.design(t.planId)).toBeUndefined()
    expect(t.design('gone')).toBeUndefined()
  })

  it('operations marked cut are always cut, and were cut first', async () => {
    const t = await plan()
    const last = t.ops(1).at(-1)!
    await t.s.run('design.part.update', {
      partId: t.s.partId,
      alreadyCut: [...last.designOperationIds],
    })
    await t.s.run('project.apply', {})
    const [bottom, top] = [t.ops(0), t.ops(1)]
    const marked = top.find((o) => o.designOperationIds[0] === last.designOperationIds[0])!
    const first = top.find((o) => o !== marked)!
    expect(t.design(marked.id)).toEqual(t.cuts([marked]))
    expect(t.design(bottom[0]!.id)).toEqual(t.cuts([marked], bottom))
    expect(new Set(t.design(first.id))).toEqual(new Set(t.cuts([marked], bottom, [first])))
  })

  it('leaves a disabled operation out', async () => {
    const t = await plan()
    const off = t.ops(1)[0]!.designOperationIds[0]!
    await t.s.run('plan.update', { planId: t.planId, disabled: [off] })
    const step = t.design(t.dto().setups[1]!.id)!
    expect(step.length).toBeGreaterThan(1)
    expect(step).not.toContain(off)
  })

  it('passes placed apart: cut from the last pass that shapes the part', async () => {
    const t = await plan()
    const at = t.ops(1).findIndex((o) => o.designOperationIds[0]!.startsWith('pocket'))
    const [a, b] = [t.ops(1)[at]!, t.ops(1)[at + 1]!]
    expect(b).toBeDefined()
    await addRoughPass(t.s, t.planId, [a.id])
    const before = t.design(b.id)!
    expect(before).toContain(a.designOperationIds[0])
    // the pocket's cutting pass after everything else, its roughing where it was
    const setup = t.dto().setups[1]!
    const finish = setup.passes.filter((p) => p.type !== 'rough' && p.targets[0]!.op === a.id)
    const rest = setup.passes.filter((p) => !finish.includes(p))
    await t.s.run('plan.setup.update', {
      planId: t.planId,
      setupId: setup.id,
      passOrder: [...rest, ...finish].map((p) => p.id),
    })
    expect(t.design(b.id)).not.toContain(a.designOperationIds[0])
    expect(t.design(a.id)).toEqual(expect.arrayContaining(t.cuts(t.ops(1))))
  })

  it('the neighbours: the next, then the previous, across setups', async () => {
    const t = await plan()
    const [bottom, top] = [t.ops(0), t.ops(1)]
    const at = (id: string) => neighbourSteps(t.dto(), id).map((s) => s.designOperationIds)
    expect(at(top[0]!.id)).toEqual([t.design(top[1]!.id), t.design(bottom[0]!.id)])
    expect(at(bottom[0]!.id)).toEqual([t.design(top[0]!.id)])
    expect(at(t.dto().setups[1]!.id)).toEqual([t.design(t.dto().setups[0]!.id)])
    expect(neighbourSteps(t.dto(), null)).toEqual([])
  })
})
