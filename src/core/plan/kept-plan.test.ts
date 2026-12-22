// Spec: docs/architecture/commands.md#kept-per-plan-record (hardening DF1212): what one plan edit
// makes again, by identity instead of time.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { evaluateOperation, planFindings } from './evaluate'
import { planOperationInputs } from './inputs'
import { KEPT_PLANS } from './kept-plan'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'

/** A plan whose operations all resolve, and an edit of its facing. */
async function resolved() {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const operations = () => s.plan(planId).setups[0]!.operations
  for (const op of operations().filter((o) => o.designOperationIds[0]!.startsWith('drill')))
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    })
  const edit = (overshoot: string) =>
    s.run('plan.operation.update', {
      planId,
      planOperationId: operations()[0]!.id,
      passes: [{ params: { overshoot } }],
    })
  return { s, planId, edit }
}

describe('kept per plan record (DF1212)', () => {
  it('loads and evaluates a committed plan once, whoever asks', async () => {
    const { s, planId } = await resolved()
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    expect(expectOk(loadPlan(s.d.doc, planId, 'test')) === plan).toBe(true)
    for (const op of plan.operations)
      expect(evaluateOperation(plan, op) === evaluateOperation(plan, op)).toBe(true)
    // each operation's own query reads the inputs made for the whole plan
    const all = expectOk(planOperationInputs(s.d.doc, planId))
    for (const [i, op] of plan.operations.entries())
      expect(expectOk(planOperationInputs(s.d.doc, planId, [op.id]))[0] === all[i]).toBe(true)
    // a caller's additions to its findings stay its own
    const found = planFindings(plan)
    const count = found.length
    found.push(...found, {
      code: 'plan.check',
      severity: 'info',
      message: '',
      rule: 'test',
      params: {},
    })
    expect(planFindings(plan)).toHaveLength(count)
  })

  it('answers an edit, and what a fresh computation answers', async () => {
    const { s, planId, edit } = await resolved()
    const before = expectOk(planOperationInputs(s.d.doc, planId))
    await edit('2')
    const after = expectOk(planOperationInputs(s.d.doc, planId))
    expect(after[0]!.inputHash).not.toBe(before[0]!.inputHash)
    // an unfrozen copy is no committed record: nothing is kept for it
    const copy = structuredClone(s.d.doc)
    const fresh = expectOk(planOperationInputs(copy, planId))
    expect(fresh.map((i) => i.inputHash)).toEqual(after.map((i) => i.inputHash))
    const [one, two] = [1, 2].map(() => expectOk(loadPlan(copy, planId, 'test')))
    expect(one === two).toBe(false)
    copy.plans[planId]!.name = 'renamed'
    expect(expectOk(loadPlan(copy, planId, 'test')).dto.name).toBe('renamed')
  })

  it('evaluates an edited copy of an operation, not the kept one', async () => {
    const { s, planId } = await resolved()
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    const op = plan.operations[0]!
    expect(evaluateOperation(plan, { ...op }) === evaluateOperation(plan, op)).toBe(false)
  })

  it('holds a bounded number of plans', async () => {
    const { s, planId, edit } = await resolved()
    const doc = s.d.doc
    const first = expectOk(loadPlan(doc, planId, 'test'))
    for (let i = 0; i < KEPT_PLANS + 1; i++) {
      await edit(String(3 + i))
      expectOk(loadPlan(s.d.doc, planId, 'test'))
    }
    expect(expectOk(loadPlan(doc, planId, 'test')) === first).toBe(false)
  })
})
