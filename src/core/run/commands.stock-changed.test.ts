// @module-tag heavy
// Hardening DF702 through the run commands: a finalized plan whose part got another stock still
// runs, and run.job.check says the change before the start (both sizes), at the beginning and at a
// line; run.job.start returns the same. Docs: docs/modes/plan-v0.1.md#the-plans-stock-copy-df697,
// docs/modes/run.md#plan-checks-before-a-run-df292
import { afterEach, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { PlanWarning } from '../plan/checks'
import { findingKey } from '../plan/finding-key'
import { closeClients, setup, ui, unfacedPart, waitFor } from './commands.fixture'
import type { ResumePoint } from './recovery'

afterEach(closeClients)

it('a start names the stock the part has now, and is not refused', async () => {
  const t = await setup({ region2d: true, part: unfacedPart })
  expectOk(await t.open({ prepare: true }))
  for (const status of ['settledDesign', 'finalized'])
    expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
  const check = async (args: object = {}) =>
    expectOk(await t.run('run.job.check', { planId: t.planId, ...args })) as {
      findings: PlanWarning[]
      warnings?: PlanWarning[]
      program?: { points: ResumePoint[] }
    }
  const changed = (r: { warnings?: PlanWarning[] }) =>
    (r.warnings ?? []).filter((w) => w.code === 'plan.stockChanged')
  const { points } = (await check({ program: true })).program!
  expect(changed(await check())).toEqual([])

  expectOk(
    await t.run('design.part.update', { partId: t.s.partId, stock: { thickness: '12' } }, ui),
  )
  const checked = await check()
  expect(checked.findings).toEqual([])
  expect(changed(checked)).toMatchObject([
    { rule: 'stockSize', params: { planThickness: 20, designThickness: 12 } },
  ])
  expect(changed(await check({ fromLine: points[1]!.line }))).toEqual(changed(checked))

  // SF3: it cannot be dismissed, neither by its key nor by one stored before
  expectOk(
    await t.run(
      'plan.update',
      {
        planId: t.planId,
        dismissed: ['plan.stockChanged|stockSize|||', findingKey(changed(checked)[0]!)],
      },
      ui,
    ),
  )
  expect(changed(await check())).toEqual(changed(checked))

  const run = await t.job('run.job.start', { planId: t.planId })
  let ended = false
  void run.result.then(() => (ended = true))
  while (!ended) {
    await waitFor(() => ended || /toolChange|programPause/.test(t.status().job?.phase ?? ''))
    if (!ended) await t.run('run.job.continue', { zIsRight: true })
    await waitFor(() => ended || t.status().job?.phase === 'streaming')
  }
  expect(changed(expectOk(await run.result) as { warnings: PlanWarning[] })).toEqual(
    changed(checked),
  )
})
