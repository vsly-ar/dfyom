// @module-tag heavy
// DF1435: an export answers commands and queries between its checks, and hands the checks of the
// toolpaths it generated itself to the lane.
// Doc: docs/architecture/workers.md#an-export-in-slices
import { afterEach, expect, it, vi } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { queryPlan, ui } from '../plan/plan-queries.fixture'
import { exportPlan, planExport, type ExportFiles } from './plan-export'

afterEach(() => vi.restoreAllMocks())

const plan = async () => {
  const p = await queryPlan({ pockets: 2, drills: 1, length: 120, width: 100 })
  // the fixture's clamps lie in the outline
  await p.run('plan.workholding.set', { planId: p.planId, setupId: p.setupId, items: [] })
  await p.evaluate()
  await p.generate()
  return p
}

/** How often the event loop turns while `work` runs. */
async function turns(work: () => Promise<unknown>): Promise<number> {
  let n = 0
  let on = true
  const turn = () => {
    n++
    if (on) setImmediate(turn)
  }
  setImmediate(turn)
  await work()
  on = false
  return n
}

it('gives the event loop a turn before each check, and stops there when aborted', async () => {
  const p = await plan()
  const { planId, setupId } = p
  // links, material, standing stock, holder, post
  expect(
    await turns(async () => expectOk(await exportPlan(p.d.doc, planId, p.services, { setupId }))),
  ).toBeGreaterThanOrEqual(5)

  const stop = new AbortController()
  setImmediate(() => stop.abort())
  const { signal } = stop
  expectErrCode(await exportPlan(p.d.doc, planId, p.services, { setupId, signal }), 'op.aborted')
})

it('has the lane check what it generated, before it lists the open warnings', async () => {
  const p = await plan()
  const { planId, setupId, services } = p
  const run = vi.spyOn(services.workers, 'run')
  const checks = () => run.mock.calls.filter(([task]) => task.name === 'plan.check').length
  const exported = async () => {
    const files = { write: (filePath: string) => Promise.resolve(Ok({ filePath })) }
    const ctx = { services: { ...services, exportFiles: files as ExportFiles }, source: ui }
    const args = { planId, setupId, target: '/x.nc', confirm: true }
    return expectOk(await planExport.run(p.d.doc, args, ctx as never))
  }
  expect((await exported()).regenerated).toEqual([])
  expect(checks()).toBe(0)
  await p.feed(p.pocketOps()[0]!.id, 777)
  expect((await exported()).regenerated).toHaveLength(1)
  expect(checks()).toBe(1)
})
