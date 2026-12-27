// @module-tag heavy
// DF1532: a plan on a round bar is designed and simulated; every way a program or a move of it
// could leave the app refuses with one reason. Docs: docs/architecture/library.md#shape-df1532
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import type { PlanWarning } from '../plan/checks'
import { planSetup } from '../plan/plan.fixture'
import { closeClients, setup, ui } from './commands.fixture'

afterEach(closeClients)

export const testBar = {
  name: 'Test bar',
  shape: 'roundBar' as const,
  length: '100',
  diameter: '50',
  material: { name: '6061-T6', class: 'aluminum' as const },
}

async function onBar() {
  const s = await planSetup({ part: false, stock: testBar, services: { experimental: () => true } })
  await s.run('design.facing.add', { partId: s.partId, depth: '2' })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'circle', center: ['50', '25'], diameter: '14' },
    depth: '6',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId }
}

describe('a round bar leaves no program', () => {
  it('every command that writes gCode or moves for the plan refuses it', async () => {
    const { s, planId } = await onBar()
    const t = await setup({ made: { s, planId, machineId: s.machineId } })
    expectOk(await t.open({ prepare: true }))
    const setupId = s.plan(planId).setups[0]!.id
    const planOperationId = s.plan(planId).setups[0]!.passes[0]!.id.split('.')[0]!
    const lines = t.written.length
    const asked: [string, object][] = [
      ['plan.export', { planId, target: '/tmp/bar.nc' }],
      ['run.job.check', { planId }],
      ['run.job.start', { planId }],
      ['run.job.check', { planId, airPass: {} }],
      ['run.calibration.check', { planId, test: 'dimension' }],
      ['run.align.goto', { planId, setupId, to: 'zero' }],
      ['plan.operation.optimize', { planId, planOperationId }],
    ]
    for (const [name, args] of asked) {
      const r = await t.run(name, args, ui)
      const { jobId } = r.isOk() ? (r.unwrap() as { jobId?: string }) : {}
      const last = jobId === undefined ? r : await t.d.job(jobId).unwrap().result
      const e = expectErrCode(last, 'plan.check')
      expect([name, e.issues.map((i) => i.rule)]).toEqual([name, ['stockShape']])
    }
    expect(t.written).toHaveLength(lines)
    const scratch = s.d.query('run.scratchOutline.check', { planId, outline: 'stock' }, ui)
    expect(expectErrCode(scratch, 'plan.check').issues.map((i) => i.rule)).toEqual(['stockShape'])
  })

  it('the plan says so before anything is asked, and it cannot be dismissed', async () => {
    const { s, planId } = await onBar()
    const { warnings } = s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
    expect(warnings.filter((w) => w.code === 'plan.stockShape')).toMatchObject([
      { rule: 'noProgram', severity: 'warning' },
    ])
  })
})

describe('Experimental', () => {
  it('off: no bar is made, in the library or on a part; one that is there stays editable', async () => {
    let on = false
    const s = await planSetup({ services: { experimental: () => on } })
    const rule = async (name: string, args: object) =>
      (await s.failWith(name, args, 'input.malformed')).issues.map((i) => i.rule)
    expect(await rule('library.stock.add', { values: testBar })).toEqual(['experimental'])
    const { name: _, ...stock } = testBar
    expect(await rule('design.part.update', { partId: s.partId, stock })).toEqual(['experimental'])
    on = true
    const { id } = (await s.run('library.stock.add', { values: testBar })) as { id: string }
    on = false
    await s.run('library.stock.update', {
      id,
      revision: 1,
      values: { ...testBar, diameter: '40' },
    })
    const item = s.query('library.stock.get', { id }) as { diameter: { source: string } }
    expect(item.diameter.source).toMatch(/^40/)
  })
})

describe('the shape of a stock changes', () => {
  it('the plan says the stock changed though its box is the same, and its toolpaths are stale', async () => {
    const { s, planId } = await onBar()
    for (const status of ['settledDesign', 'finalized'])
      await s.run('plan.status.set', { planId, status })
    await s.run('design.part.update', {
      partId: s.partId,
      stock: { shape: 'block', length: '100', width: '50', thickness: '50' },
    })
    const { warnings } = s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
    expect(warnings.filter((w) => w.code === 'plan.stockChanged')).toMatchObject([
      { rule: 'stockSize', params: { planShape: 'roundBar', designShape: 'block' } },
    ])
  })
})
