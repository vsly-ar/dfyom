// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw9 – the operation drawing's
// dimension positions on the plan operation (`drawing`), written by `plan.operation.update
// { drawing }`: merged, `null` removes, an empty map is not stored, limits refused, one undo step,
// and no pending Apply (layout is no plan input).
import { describe, expect, it } from 'vitest'
import { expectUndoRedo, opsOf, planSetup, stale } from './plan.fixture'
import { expectOk } from '../../shared/testing/result'
import { mergeDrawing } from './drawing'
import { planOperationInputs } from './inputs'
import { DRAWING_ENTRIES_MAX } from './plan.dto'

describe('plan.operation.update { drawing } (PW9)', () => {
  it('merges offsets, removes with null, leaves nothing pending and undoes in one step', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const op = opsOf(s.plan(planId))[0]!
    const key = `${op.id}.clear.stepover`
    const hashes = () =>
      expectOk(planOperationInputs(s.d.doc, planId, [op.id])).map((i) => i.inputHash)
    const before = hashes()
    await expectUndoRedo(s, 'plan.operation.update', {
      planId,
      planOperationId: op.id,
      drawing: { [key]: [1.23456, -4] },
    })
    expect(opsOf(s.plan(planId))[0]!.drawing).toEqual({ [key]: [1.235, -4] })
    // layout only: no toolpath input moves, no Apply pending for it
    expect(hashes()).toEqual(before)
    expect((stale(s, planId) as { pendingApply?: boolean }).pendingApply ?? false).toBe(false)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      drawing: { [`${op.id}.clear.stepdown`]: [-6, 0] },
    })
    expect(Object.keys(opsOf(s.plan(planId))[0]!.drawing ?? {})).toHaveLength(2)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      drawing: { [key]: null, [`${op.id}.clear.stepdown`]: null },
    })
    expect(opsOf(s.plan(planId))[0]!).not.toHaveProperty('drawing')
  })

  it('refuses an offset past ±10 m and a malformed key', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const op = opsOf(s.plan(planId))[0]!
    const e = await s.failWith(
      'plan.operation.update',
      { planId, planOperationId: op.id, drawing: { [`${op.id}.clear.stepover`]: [20000, 0] } },
      'model.invariant',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'offsetRange' })
    await s.failWith(
      'plan.operation.update',
      { planId, planOperationId: op.id, drawing: { 'no-dimension': [1, 1] } },
      'model.invariant',
    )
  })
})

describe('mergeDrawing', () => {
  it('stores no empty map and caps the entries', () => {
    expect(mergeDrawing({ 'a.b.c': [1, 2] }, { 'a.b.c': null }).unwrap()).toBeUndefined()
    const many = Object.fromEntries(
      Array.from({ length: DRAWING_ENTRIES_MAX + 1 }, (_, i) => [`p${i}.x.k`, [0, 0]]),
    ) as Record<string, [number, number]>
    expect(mergeDrawing(undefined, many).unwrapErr()[0]).toMatchObject({ rule: 'tooMany' })
    expect(mergeDrawing(undefined, { 'p.x.k': [Number.NaN, 0] }).isErr()).toBe(true)
  })
})
