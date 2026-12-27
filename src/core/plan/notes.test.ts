// Notes on operations, features, passes and setups (DF1533): stored beside the records, so they
// change no plan, stale check or program hash. Doc: docs/modes/notes.md
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { readKnown } from '../../shared/known'
import { PartDtoSchema } from '../design/part.dto'
import { runPlanHash } from '../run/plan-hash'
import { planSetup, type PlanSetup } from './plan.fixture'
import { PlanDtoSchema } from './plan.dto'

const noteDesign = (s: PlanSetup, notes: object) =>
  s.run('design.part.update', { partId: s.partId, notes })
const pending = (s: PlanSetup) =>
  (s.query('project.pending.get', {}) as { changes: unknown[] }).changes

describe('notes in Design (DF1533)', () => {
  it('changes only the ids given; null and an empty text remove', async () => {
    const s = await planSetup()
    await noteDesign(s, { pocket1: '  **4 mm** left  \n' })
    await noteDesign(s, { profile1: 'last' })
    expect(s.part().notes).toEqual({ pocket1: '**4 mm** left', profile1: 'last' })
    expect(s.query('design.operation.list', { partId: s.partId })).toMatchObject({
      notes: { pocket1: '**4 mm** left', profile1: 'last' },
    })
    expectOk(readKnown(PartDtoSchema, JSON.parse(JSON.stringify(s.part())), 'test'))
    await noteDesign(s, { profile1: ' ' })
    expect(s.part().notes).toEqual({ pocket1: '**4 mm** left' })
    await noteDesign(s, { pocket1: null })
    expect(s.part()).not.toHaveProperty('notes')
  })

  it('refuses an unknown id and a text over the limit, changing nothing', async () => {
    const s = await planSetup()
    const refused = await s.failWith(
      'design.part.update',
      { partId: s.partId, notes: { pocket1: 'a', pocket99: 'b' } },
      'input.malformed',
    )
    expect(refused.issues).toMatchObject([{ rule: 'unknownItem', path: ['notes', 'pocket99'] }])
    await s.failWith(
      'design.part.update',
      { partId: s.partId, notes: { pocket1: 'x'.repeat(4001) } },
      'input.malformed',
    )
    expect(s.part()).not.toHaveProperty('notes')
  })

  it('goes with its operation, comes back with undo, and is copied by Duplicate', async () => {
    const s = await planSetup()
    await noteDesign(s, { pocket1: 'mind the clamp' })
    const { id } = (await s.run('design.duplicate', { partId: s.partId, id: 'pocket1' })) as {
      id: string
    }
    expect(s.part().notes).toEqual({ pocket1: 'mind the clamp', [id]: 'mind the clamp' })
    await s.run('design.operation.remove', { partId: s.partId, operationId: id })
    expect(s.part().notes).toEqual({ pocket1: 'mind the clamp' })
    await s.run('history.undo', {})
    expect(s.part().notes).toHaveProperty(id)
  })

  it('is no change to apply, and no plan is outdated or copies it', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    await s.toStatus(planId, 'settledDesign')
    const before = s.plan(planId)
    await noteDesign(s, { pocket1: 'why the 4 mm' })
    expect(pending(s)).toEqual([])
    expect(s.query('plan.stale.list', { planId })).toMatchObject({
      operations: [],
      partChanged: [],
    })
    expect(s.plan(planId)).toBe(before)
    await s.run('plan.rebuild', { planId })
    expect(s.plan(planId).design.taken).not.toHaveProperty('notes')
    expect(s.plan(planId).design.part).not.toHaveProperty('notes')
    expect(s.plan(planId).design.hash).toBe(before.design.hash)
  })
})

describe('notes in Plan (DF1533)', () => {
  it('on a setup, an operation and a pass, in every status, without a new program', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const setup = s.plan(planId).setups[0]!
    const [op, pass] = [setup.operations[0]!, setup.passes[0]!]
    await s.toStatus(planId, 'finalized')
    const hash = runPlanHash(s.plan(planId), setup.id)
    const notes = { [setup.id]: 'clamps left', [op.id]: 'slow', [pass.id]: 'listen' }
    await s.run('plan.update', { planId, notes })
    expect(s.plan(planId).notes).toEqual(notes)
    expect(runPlanHash(s.plan(planId), setup.id)).toBe(hash)
    expect(pending(s)).toEqual([])
    expectOk(readKnown(PlanDtoSchema, JSON.parse(JSON.stringify(s.plan(planId))), 'test'))
    // a copy keeps the ids, so its notes
    const copy = (await s.run('plan.duplicate', { planId })) as { planId: string }
    expect(s.plan(copy.planId).notes).toEqual(notes)
    await s.run('plan.update', { planId, notes: { [op.id]: null } })
    expect(s.plan(planId).notes).toEqual({ [setup.id]: 'clamps left', [pass.id]: 'listen' })
    await s.failWith('plan.update', { planId, notes: { nothing: 'x' } }, 'input.malformed')
    // the name still follows the plan's status
    await s.failWith('plan.update', { planId, name: 'New', notes: { [op.id]: 'x' } }, 'plan.status')
  })

  it('stays with an operation that is off, and goes with one that is gone', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const op = s
      .plan(planId)
      .setups.flatMap((x) => x.operations)
      .find((o) => o.designOperationIds.includes('pocket1'))!
    await s.run('plan.update', { planId, notes: { [op.id]: 'slow' } })
    await s.run('plan.update', { planId, disabled: ['pocket1'] })
    expect(s.plan(planId).notes).toEqual({ [op.id]: 'slow' })
    await s.run('plan.update', { planId, disabled: [] })
    expect(s.plan(planId).notes).toEqual({ [op.id]: 'slow' })
    await s.run('design.operation.remove', { partId: s.partId, operationId: 'pocket1' })
    await s.run('project.apply', {})
    expect(s.plan(planId)).not.toHaveProperty('notes')
  })
})
