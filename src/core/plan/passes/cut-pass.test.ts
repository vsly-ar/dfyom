// @module-tag heavy
// Hardening DF1187: one pass marked as cut in a plan. What the mark takes out of the program and
// the stock, the passes marked together, the lock, and a mark that no longer fits its pass.
// Spec: docs/modes/cut-state.md#marking-a-single-pass-hardening-df1187
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import type { ErrorCode } from '../../../shared/errors/codes'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { len, libraryInput } from '../../library/library.fixture'
import { exportPlan } from '../../post/plan-export'
import { Stock } from '../../post/standing-stock.testing'
import { foldRoughing } from '../../run/cut-marks'
import { createToolpathCache } from '../../toolpath/cache'
import type { PlanWarning } from '../checks'
import { cutIds } from '../cut'
import { inProcessStockInput, type CutToolpathEntry } from '../in-process-stock'
import { loadPlan } from '../plan'
import type { PlanDTO } from '../plan.dto'
import { addRoughPass, flat6, opsOf, planSetup } from '../plan.fixture'
import { cutPasses } from './cut-pass'
import { machiningDTO, roughPlanOperationId } from './roughing'
import { sloped } from './slope.fixture'

const region2d = nodeRegion2d()
const services = () => ({
  region2d,
  toolpaths: createToolpathCache(),
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
})

/** A 60 × 40 × 8 pocket roughed with a Ø 8 and finished with a Ø 6. */
async function lid() {
  const svc = services()
  const s = await planSetup({
    part: false,
    services: svc,
    stock: {
      name: 'Lid',
      shape: 'block' as const,
      length: '80',
      width: '50',
      thickness: '12',
      material: { name: 'Walnut', class: 'hardwood' as const },
    },
  })
  await s.run('library.tool.add', {
    values: libraryInput({ ...flat6(), name: 'Flat 8', diameter: len('8'), presets: [] }),
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '25'],
      length: '60',
      width: '40',
      cornerRadius: '3.5',
    },
    depth: '8',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = opsOf(s.plan(planId))[0]!.id
  const rough = await addRoughPass(s, planId, [op], { wall: '0.3' })
  const update = (passes: readonly object[]) => ({ planId, planOperationId: op, passes })
  return {
    s,
    planId,
    op,
    rough,
    edit: (...passes: object[]) => s.run('plan.operation.update', update(passes)),
    refused: (code: ErrorCode, ...passes: object[]) =>
      s.fail('plan.operation.update', update(passes), code),
    exported: async () => expectOk(await exportPlan(s.d.doc, planId, svc as never)),
    pass: (type: string) =>
      s.plan(planId).setups[0]!.passes.find((p) => p.type === type && p.targets[0]!.op === op)!,
    warnings: () =>
      (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings,
  }
}

const comments = (lines: readonly string[]) => lines.filter((l) => /^\(Pocket/.test(l))
describe('a roughing marked as cut (DF1187)', () => {
  it('leaves the program, and the rest cuts as before in the stock the roughing leaves', async () => {
    const p = await lid()
    const before = await p.exported()
    expect(comments(before.lines).some((c) => c.includes('oughing'))).toBe(true)
    await p.edit({ id: p.rough, cut: true })
    const after = await p.exported()
    expect(after.operationLines.map((o) => o.planOperationId)).toEqual([p.op])
    // one tool, never the roughing's
    expect(after.lines.filter((l) => /Flat 8/.test(l))).toEqual([])
    // the finish itself is the one of the full program, from its first plunge on
    const start = before.operationLines.find((o) => o.planOperationId === p.op)!.fromLine - 1
    const cuts = (lines: readonly string[]) => {
      const moves = lines.filter((l) => /^(G[123]|[XY])/.test(l))
      return moves.slice(moves.findIndex((l) => /^G1 Z/.test(l)))
    }
    expect(cuts(after.lines)).toEqual(cuts(before.lines.slice(start)))
    // in a piece roughed by the full program, no rapid or link runs into material
    const stock = new Stock([80, 50])
    stock.run(before.lines.slice(0, start), 4)
    expect(stock.run(after.lines, 3)).toEqual([])
    // said at every export
    expect(after.warnings).toContainEqual(
      expect.objectContaining({
        rule: 'cutPassMarked',
        severity: 'warning',
        params: expect.objectContaining({ passes: 'Pocket 1 · Roughing' }),
      }),
    )
    // undone: the same program as before
    await p.edit({ id: p.rough, cut: false })
    expect(p.pass('rough').targets[0]).not.toHaveProperty('cut')
    expect((await p.exported()).lines).toEqual(before.lines)
  })

  it('is gone from the drawn stock, which keeps what the roughing leaves', async () => {
    const p = await lid()
    await p.edit({ id: p.rough, cut: true })
    await p.exported()
    const view = machiningDTO(p.s.plan(p.planId))
    expect([...cutIds(view)]).toEqual([roughPlanOperationId(p.op)])
    const got = inProcessStockInput(
      expectOk(loadPlan(p.s.d.doc, p.planId, 'test')),
      (planOperationId) =>
        p.s.query('plan.toolpath.get', {
          planId: p.planId,
          planOperationId,
        }) as CutToolpathEntry,
    )
    expect(got).toMatchObject({ kind: 'ready', operations: [roughPlanOperationId(p.op)] })
  })

  it('a wrong mark: the finish meets the full stock, which only the finding can say', async () => {
    const p = await lid()
    await p.edit({ id: p.rough, cut: true })
    const after = await p.exported()
    const stock = new Stock([80, 50])
    stock.run(after.lines, 3)
    // why the mark is said at every start: no check knows the piece
    expect(stock.deepest).toBeGreaterThan(3)
  })

  it('is locked while marked; the refusal names the pass', async () => {
    const p = await lid()
    await p.edit({ id: p.rough, cut: true })
    const r = await p.refused('plan.status', { id: p.rough, params: { stockRadial: '0.5' } })
    expect(r).toMatchObject({ code: 'plan.status', issues: [{ rule: 'cut' }] })
    expect(r!.message).toContain('Pocket 1 · Roughing')
    // the finish stays free
    await p.edit({ type: 'walls', feeds: { overrides: { feedRate: '400' } } })
    expect(cutPasses(p.s.plan(p.planId)).valid.map((c) => c.pass.id)).toEqual([p.rough])
  })

  it('a changed allowance or depth makes the mark stale: the roughing is back, and it is said', async () => {
    const p = await lid()
    await p.edit({ id: p.rough, params: { stockRadial: null } })
    await p.edit({ id: p.rough, cut: true })
    expect((await p.exported()).operationLines).toHaveLength(1)
    await p.edit({ type: 'walls', params: { finishAllowance: '0.4' } })
    expect((await p.exported()).operationLines).toHaveLength(2)
    expect(p.warnings()).toContainEqual(
      expect.objectContaining({ code: 'plan.cutChanged', rule: 'cutPassChanged' }),
    )
    // marked again as it is now
    await p.edit({ id: p.rough, cut: true })
    expect((await p.exported()).operationLines).toHaveLength(1)
    expect(p.warnings().filter((w) => w.rule === 'cutPassChanged')).toEqual([])
    // the design changes and the plan is rebuilt: the mark is carried, and no longer fits
    await p.s.run('design.pocket.update', {
      partId: p.s.partId,
      operationId: 'pocket1',
      depth: '9',
    })
    await p.s.run('project.apply', {})
    expect(p.pass('rough').targets[0]).toHaveProperty('cut')
    expect((await p.exported()).operationLines).toHaveLength(2)
    expect(cutPasses(p.s.plan(p.planId)).stale.map((c) => c.pass.id)).toEqual([p.rough])
  })
})

describe('a new blank (DF1238)', () => {
  it('Clear marks makes the program whole in one undo step, in a finalized or in-use plan too', async () => {
    const p = await lid()
    const whole = (await p.exported()).lines
    const own = p.s
      .plan(p.planId)
      .setups[0]!.passes.filter((x) => x.type !== 'rough')
      .map((x) => x.id)
    const marked = () => p.s.plan(p.planId).setups[0]!.passes.flatMap((x) => x.targets)
    const count = () => marked().filter((t) => t.cut !== undefined).length
    await p.edit({ id: p.rough, cut: true })
    await p.edit(...own.map((id) => ({ id, cut: true })))
    const clear = () => p.s.run('plan.cutMarks.clear', { planId: p.planId })
    const n = 1 + own.length
    expect(count()).toBe(n)
    for (const status of ['draft', 'settledDesign', 'finalized', 'inUse']) {
      if (status !== 'draft') await p.s.run('plan.status.set', { planId: p.planId, status })
      expect(await clear()).toEqual({ cleared: n })
      expect(count()).toBe(0)
      expect((await p.exported()).lines).toEqual(whole)
      await p.s.run('history.undo', {})
      expect(count()).toBe(n)
    }
    // the plan is read-only for everything else
    await p.refused('plan.status', { id: p.rough, cut: false })
    expect(await clear()).toEqual({ cleared: n })
    // nothing left to clear: no refusal
    expect(await clear()).toEqual({ cleared: 0 })
    await p.s.run('plan.status.set', { planId: p.planId, status: 'archived' })
    await p.s.fail('plan.cutMarks.clear', { planId: p.planId }, 'plan.status')
  })

  it('a stale mark is dropped too', async () => {
    const p = await lid()
    await p.edit({ id: p.rough, params: { stockRadial: null } })
    await p.edit({ id: p.rough, cut: true })
    await p.edit({ type: 'walls', params: { finishAllowance: '0.4' } })
    expect(cutPasses(p.s.plan(p.planId)).stale).toHaveLength(1)
    await p.s.run('plan.cutMarks.clear', { planId: p.planId })
    expect(cutPasses(p.s.plan(p.planId))).toEqual({ valid: [], stale: [] })
  })
})

describe('the key of a mark (DF1132)', () => {
  it("a change of the stock's flatness alone keeps the mark; its thickness does not", async () => {
    const p = await lid()
    await p.edit({ id: p.rough, cut: true })
    const plan = p.s.plan(p.planId)
    const withStock = (values: object): PlanDTO => ({
      ...plan,
      snapshots: plan.snapshots.map((x) =>
        x.id === plan.design.part.stock ? { ...x, values: { ...x.values, ...values } } : x,
      ) as PlanDTO['snapshots'],
    })
    expect(plan.snapshots.some((x) => x.id === plan.design.part.stock)).toBe(true)
    expect(cutPasses(withStock({ flatness: { value: 0.5, unit: 'mm' } }))).toMatchObject({
      valid: [{ pass: { id: p.rough } }],
      stale: [],
    })
    expect(cutPasses(withStock({ thickness: { value: 13, unit: 'mm' } })).stale).toHaveLength(1)
  })
})

describe('passes that are one toolpath are marked together (DF1187)', () => {
  it('a part of them is refused; all of them leave only the roughing', async () => {
    const p = await lid()
    const own = p.s
      .plan(p.planId)
      .setups[0]!.passes.filter((x) => x.type !== 'rough')
      .map((x) => x.id)
    expect(own.length).toBeGreaterThan(1)
    const r = await p.refused('plan.pass', { id: own[0], cut: true })
    expect(r).toMatchObject({ code: 'plan.pass', issues: [{ rule: 'cutTogether' }] })
    await p.edit(...own.map((id) => ({ id, cut: true })))
    expect((await p.exported()).operationLines.map((o) => o.planOperationId)).toEqual([
      roughPlanOperationId(p.op),
    ])
    // undone and marked again: a marked operation is not locked against its own mark
    await p.edit(...own.map((id) => ({ id, cut: false })))
    expect((await p.exported()).operationLines).toHaveLength(2)
    await p.edit(...own.map((id) => ({ id, cut: true })))
    // a part of the mark is no mark either
    expect(await p.refused('plan.pass', { id: own[0], cut: false })).toMatchObject({
      issues: [{ rule: 'cutTogether' }],
    })
  })

  it('a pass that is off cannot be marked', async () => {
    const p = await lid()
    await p.edit({ id: p.rough, enabled: false })
    expect(await p.refused('plan.pass', { id: p.rough, cut: true })).toMatchObject({
      code: 'plan.pass',
      issues: [{ rule: 'cutMark' }],
    })
  })

  it('a sloped pocket cut but for its slope finish needs only the finish', async () => {
    const svc = services()
    const { s, planId } = await sloped(
      [{ center: ['40', '25'], length: '40', width: '24', depth: '8', angle: '10°' }],
      undefined,
      undefined,
      svc,
    )
    const plan = s.plan(planId)
    const op = plan.setups[0]!.operations[0]!.id
    const slope = plan.setups[0]!.passes.find((x) => x.type === 'slope')!
    const own = plan.setups[0]!.passes.filter((x) => x.type !== 'slope' && x.enabled)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op,
      passes: own.map((x) => ({ id: x.id, cut: true })),
    })
    const e = expectOk(await exportPlan(s.d.doc, planId, svc as never))
    expect(e.operationLines.map((o) => o.planOperationId)).toEqual([`${op}_slope`])
    // a run of the rest finishes the operation; a run of nothing of it does not
    expect(foldRoughing(s.plan(planId), [`${op}_slope`], new Map()).finished).toEqual([op])
    expect(foldRoughing(s.plan(planId), [], new Map()).finished).toEqual([])
    // the slope marked too: nothing is left to cut
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op,
      passes: [{ id: slope.id, cut: true }],
    })
    const none = await exportPlan(s.d.doc, planId, svc as never)
    expect(none.isErr() && none.unwrapErr().issues[0]?.rule).toBe('allCut')
  })
})
