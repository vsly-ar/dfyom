// @module-tag heavy
// A design command never writes a snapshot over an existing one under a repeated id (plans/archive/hardening-plan.md,
// "stock copy is missing" row, found with SM-10h's fixture): the tool auto choice of a 12 × 8 r2
// pocket takes a Ø4 library tool snapshot; a deterministic id generator restarted over a loaded
// document (the tilted fixture's second dispatcher) handed it the stock snapshot's id, so the tool
// replaced the part's stock and `plan.create` failed in `plan.toolResolution`. The same on a plane
// (tilted setup) and on the top face (axis setup). A plan whose stock copy is another kind says so.
// A pocket no library tool fits (r1: the smallest end mill is Ø4) says which limit, not only "no
// tool assigned" (`plan.toolUnresolved`, rule `noFittingTool`).
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { freshId } from '../commands/context'
import { fakeIds } from '../commands/testing'
import type { PlanWarning } from './checks'
import { loadPlan, loadPlanDTO } from './plan'
import { tiltedPlan } from './tilted.fixture'

describe('snapshot ids are never reused over an existing record', () => {
  it('freshId skips taken ids', () => {
    const ids = fakeIds()
    const taken = new Set(['snapshot-1', 'snapshot-2'])
    expect(freshId(ids, 'snapshot', (x) => taken.has(x))).toBe('snapshot-3')
  })

  for (const innerOn of ['plane', 'top'] as const)
    it(`a 12 × 8 r2 pocket on the ${innerOn} plans with a Ø4 tool, the stock kept`, async () => {
      const t = await tiltedPlan({ cover: true, inner: true, small: true, innerOn })
      // the part's stock snapshot is still a stock
      const part = Object.values(t.d.doc.parts)[0]!
      expect(t.d.doc.snapshots[part.stock]?.kind).toBe('stock')
      const plan = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
      expect(plan.stock.length.canonical).toBe(100)
      const small = plan.setups
        .flatMap((s) => s.operations.map((o) => ({ s, o })))
        .filter(({ o }) => o.tool !== undefined && plan.tools.get(o.tool)?.name === 'Flat 4')
      expect(small.length).toBe(1)
      expect(small[0]!.s.plane !== undefined).toBe(innerOn === 'plane')
      const { jobId } = (await t.run('plan.toolpath.generate', { planId: t.planId })) as {
        jobId: string
      }
      expectOk(await t.d.job(jobId).unwrap().result)
    })

  it('a plan whose stock copy is another kind names it, not "missing"', async () => {
    const t = await tiltedPlan()
    const dto = structuredClone(t.d.doc.plans[t.planId]!)
    const stockId = dto.design.part.stock
    const tool = dto.snapshots.find((s) => s.kind === 'tool')!
    dto.snapshots = dto.snapshots.map((s) => (s.id === stockId ? { ...tool, id: stockId } : s))
    const r = loadPlanDTO(dto, t.d.doc.unitSystem, 'test')
    expect(r.isErr() && r.unwrapErr().message).toBe('the stock copy is not a stock (a tool)')
    dto.snapshots = dto.snapshots.filter((s) => s.id !== stockId)
    const missing = loadPlanDTO(dto, t.d.doc.unitSystem, 'test')
    expect(missing.isErr() && missing.unwrapErr().message).toBe('the stock copy is missing')
  })

  for (const innerOn of ['plane', 'top'] as const)
    it(`a 12 × 8 r1 pocket on the ${innerOn} names the corner radius no tool fits`, async () => {
      const t = await tiltedPlan({ inner: true, small: true, innerRadius: '1', innerOn })
      const plan = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
      const op = plan.operations.find((o) => o.tool === undefined)!
      const setup = plan.setups.find((s) => s.operations.some((o) => o.id === op.id))!
      expect(setup.plane !== undefined).toBe(innerOn === 'plane')
      const { warnings } = expectOk(t.d.query('plan.warning.list', { planId: t.planId }, t.ui))
        .value as { warnings: PlanWarning[] }
      const mine = warnings.filter((w) => w.planOperationId === op.id && w.severity === 'error')
      // DF298: one cause, one finding (no `noTool` beside it)
      expect(mine.map((w) => [w.code, w.rule])).toEqual([['plan.toolUnresolved', 'noFittingTool']])
      expect(mine[0]).toMatchObject({
        field: 'tool',
        params: { check: 'cornerRadius', closest: 'Flat 4', radius: 2, cornerRadius: 1 },
      })
      expect(mine[0]!.message).toMatch(
        /^Pocket \d+ \(.+\): no library tool passes the plan checks; the smallest, Flat 4, fails: tool radius must be at most the corner radius; /,
      )
    })
})
