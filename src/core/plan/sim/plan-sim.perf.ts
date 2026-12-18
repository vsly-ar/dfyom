/**
 * Plan simulation's first frame (v0.7 PW10, proposal § Simulation in Plan: "first frame ≤ 1 s for
 * a typical operation"): a 250 × 200 × 20 mm board faced, then a 120 × 80 mm pocket 8 deep; the
 * pocket's simulation built (`planSimInput`), its start stock laid (the facing swept offline at
 * Balanced), every tile taken once and the first second of cutting swept. SV5: the same job is
 * the 3D view's Stock cut so far (held at its start); Raw (the blank, no start stock) is timed
 * too. Outside `npm run check` (timings are flaky under load). Run: `npm run perf`.
 * Docs: docs/plans/proposal-plan-workbench.md#implementation-pw10,
 * docs/plans/proposal-plan-simulation.md#stock-as-cut-so-far
 */
import { expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { exportPlan } from '../../post/plan-export'
import { createToolpathCache } from '../../toolpath/cache'
import type { CutToolpathEntry } from '../in-process-stock'
import { loadMachiningPlan } from '../plan'
import { planSetup } from '../plan.fixture'
import { PlanSimulation } from './engine'
import { planSimInput } from './job'

it('shows the first frame of a pocket on a faced board within 1 s', async () => {
  const region2d = nodeRegion2d()
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({
    part: false,
    services: svc,
    stock: {
      name: 'Board',
      shape: 'block' as const,
      length: '250',
      width: '200',
      thickness: '20',
      material: { name: 'Walnut', class: 'hardwood' as const },
    },
  })
  await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'facing1.floor',
    shape: {
      kind: 'rectangle',
      center: ['125', '100'],
      length: '120',
      width: '80',
      cornerRadius: '4',
    },
    depth: '8',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  expectOk(await exportPlan(s.d.doc, planId, svc as never))
  const toolpathOf = (planOperationId: string) =>
    s.query('plan.toolpath.get', { planId, planOperationId }) as CutToolpathEntry
  const dto = s.plan(planId)
  const pocket = dto.setups[0]!.operations[1]!.id
  const first = (raw = false) => {
    const t0 = performance.now()
    const input = planSimInput(
      expectOk(loadMachiningPlan(dto, 'mm', 'perf')),
      dto,
      { kind: 'operation', planOperationId: pocket },
      toolpathOf,
      { raw },
    )
    if (input.kind !== 'ready') throw new Error(input.kind)
    const built = performance.now()
    const sim = expectOk(PlanSimulation.create(input.job, 1))
    const laid = performance.now()
    sim.tiles(true)
    sim.advance(1)
    sim.tiles()
    const done = performance.now()
    return {
      total: done - t0,
      build: built - t0,
      lay: laid - built,
      tiles: done - laid,
      segments: input.job.ends.length,
      cells: sim.map.nu * sim.map.nv,
    }
  }
  first() // warm-up
  const fastest = (runs: ReturnType<typeof first>[]) =>
    runs.reduce((a, b) => (b.total < a.total ? b : a))
  const best = fastest([first(), first(), first()])
  console.log('PW10 / SV5 cut so far first frame', best)
  expect(best.total).toBeLessThan(1000)
  const raw = fastest([first(true), first(true), first(true)])
  console.log('SV5 raw first frame', raw)
  expect(raw.total).toBeLessThan(1000)
})
