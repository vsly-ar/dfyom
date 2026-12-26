/**
 * What the overcut check adds to a generation and an export, through a real worker
 * (docs/architecture/stock-model.md#overcut-check, Measured), and how long its steps hold the
 * worker between two looks at the cancel. Run: `npm run perf`.
 */
import { afterAll, expect, inject, it } from 'vitest'
import { nodeCavalierWasm } from '../../core/geometry/2d/testing/node-wasm'
import { createOvercutService } from '../../core/plan/overcut-service'
import { queryPlan } from '../../core/plan/plan-queries.fixture'
import { exportPlan } from '../../core/post/plan-export'
import { measureOvercut, type OvercutInput } from '../../core/stock/overcut'
import { createWorkerPool } from '../../core/workers/pool'
import { planOvercutTask } from '../../core/workers/tasks'
import { expectOk } from '../../shared/testing/result'
import { Ok } from '../../shared/result'
import { nodeWorkerFactory, readManifoldWasm } from './node'

const pool = createWorkerPool({
  factory: nodeWorkerFactory(inject('workerEntry')),
  wasm: readManifoldWasm,
  region2dWasm: () => nodeCavalierWasm().slice().buffer as ArrayBuffer,
})
afterAll(() => pool.terminate())

it.each([
  ['4 operations', { pockets: 1, drills: 1, length: 100, width: 80 }],
  ['18 operations', { pockets: 12, drills: 4, length: 250, width: 200 }],
  ['56 operations', { pockets: 50, drills: 4, length: 400, width: 300 }],
])('%s: the time of the overcut check', async (name, size) => {
  const report = (what: string, ms: number) =>
    console.log(`${`${name}: ${what}`.padEnd(60)} ${ms.toFixed(1)} ms`)
  const p = await queryPlan(size, pool)
  // the fixture's clamps lie in the outline: no program could be exported
  const { planId, setupId } = p
  await p.run('plan.workholding.set', { planId, setupId, items: [] })
  await p.evaluate()
  let t0 = performance.now()
  const { operations } = await p.generate()
  report('Generate, without it', performance.now() - t0)
  expect(operations.filter((o) => o.status === 'failed')).toEqual([])
  let input: OvercutInput | undefined
  const exported = async (check: boolean) => {
    const t = performance.now()
    const overcut = createOvercutService((i, signal) => {
      input = i
      return pool.run(planOvercutTask, i, { signal, progress: () => undefined })
    })
    const services = { ...p.services, ...(check ? { overcut } : {}) }
    const e = expectOk(await exportPlan(p.d.doc, planId, services, { setupId }))
    expect(e.warnings.filter((w) => w.code === 'plan.overcut')).toEqual([])
    return performance.now() - t
  }
  const best = async (check: boolean) =>
    Math.min(await exported(check), await exported(check), await exported(check))
  const without = await best(false)
  const withIt = await best(true)
  report('Export, without it', without)
  report('Export, with it (the program compared anew)', withIt)

  let longest = 0

  t0 = performance.now()
  let last = t0
  const steps = {
    step: () => {
      const now = performance.now()
      longest = Math.max(longest, now - last)
      last = now
      return Ok(undefined)
    },
  }
  const r = expectOk(measureOvercut(input!, { steps }))
  const cells = Math.round((size.length * size.width) / r.cell ** 2)
  report(`measured in this process, ${cells} cells of ${r.cell} mm`, performance.now() - t0)
  report('its longest step', longest)
})
