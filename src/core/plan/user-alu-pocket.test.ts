// @module-tag heavy
// Hardening DF241 (docs/plans/hardening.md, user feedback 2026-12-07): the user's aluminium
// pocket on their 3020-class router, Ø6 2F flat, 6061, 8 mm deep: the time the roughing saves by
// staying down between levels (docs/modes/plan-v0.1.md#pocket-offset-clearing,
// docs/modes/plan-v0.3.md#stay-down-between-levels-df241) and the lifts left, pinned on the
// exported program, which streams through the virtual machine. The walls pass's corner feeds are
// pinned in src/core/toolpath/wall-engagement.test.ts.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { feed, len, libraryInput, machineValues, rpm, watt } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { streamProgram } from '../run/grbl/sender.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { flat6, opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

async function aluPocket(shape: 'rect' | 'region') {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({
    part: false,
    services: svc,
    stock: {
      name: 'Alu',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '12',
      material: { name: '6061', class: 'aluminum' },
    },
  })
  const t = (await s.run('library.tool.add', {
    values: libraryInput({ ...flat6(), name: 'Flat 6 2F', fluteLength: len('20'), presets: [] }),
  })) as { id: string }
  const { kind: _, ...m } = machineValues()
  const machine = (await s.run('library.machine.add', {
    values: libraryInput({
      ...m,
      name: 'Router 3020',
      travel: { x: len('300'), y: len('200'), z: len('80') },
      rigidity: 'extrusion',
      maxFeedRate: { x: feed('3000'), y: feed('3000'), z: feed('1000') },
      spindle: {
        control: 'manual',
        minSpeed: rpm('6200'),
        maxSpeed: rpm('24000'),
        power: watt('800'),
      },
    }),
  })) as { id: string }
  if (shape === 'rect')
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '40',
        width: '30',
        cornerRadius: '4',
      },
      depth: '8',
    })
  else {
    // the same 40 × 30 R4 with a 10 × 20 lobe and a Ø8 island: a region pocket of several leaves
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [
        { kind: 'rectangle', center: ['0', '0'], length: '40', width: '30', cornerRadius: '4' },
        { kind: 'rectangle', center: ['15', '15'], length: '10', width: '20', cornerRadius: '4' },
        { kind: 'circle', center: ['-8', '0'], diameter: '8', op: 'subtract' },
      ],
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['45', '25'] },
      depth: '8',
    })
  }
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: machine.id })
  const op = opsOf(s.plan(planId))[0]!
  await s.run('plan.tool.assign', { planId, planOperationId: op.id, toolLibraryItemId: t.id })
  const warnings = (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] })
    .warnings
  expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const tp = (
    s.query('plan.toolpath.get', { planId, planOperationId: op.id }) as { toolpath: Toolpath }
  ).toolpath
  const e = expectOk(await exportPlan(s.d.doc, planId, svc as never))
  const run = await streamProgram(
    e.lines,
    loadPlan(s.d.doc, planId, 'test').unwrap().machine.unwrap(),
  )
  expect(run.lines).toBe(e.lines.length)
  return { tp, lines: e.lines }
}

describe('the user’s aluminium pocket (DF241)', () => {
  // 0.3 mm levels (27), 410.7 mm/min, plunge 102.7, helix at 3°; measured before DF241 (0.5.176):
  // the rectangle 2565.9 s with 28 lifts to Z2 (each level: retract, rapid, feed down 2 mm of
  // air at the plunge rate, a 2-turn helix); the region 2666.8 s with 83 lifts. The walls pass's
  // corner feeds (DF241, first commit) add 6.9 s and 5.6 s.
  it('the rectangle: one ramp per level from the level above, 2 lifts, 12 % faster', async () => {
    const { tp, lines } = await aluPocket('rect')
    expect(lines.filter((l) => l === 'G0 Z2')).toHaveLength(2) // to the walls pass, and the end
    // DF272: the walls entry −5.0 s; DF165: 2256.4 → 2237.1 s (the rings' laps over cleared
    // material and the light last ring feed by their engagement); M11: 2237.1 → 2248.9 s (the
    // machine without acceleration timed at ASSUMED_ACCELERATION)
    // DF1426: → 1919.3 s (rings 0.5 D apart)
    expect(tp.stats.estimatedSeconds).toBeCloseTo(1919.3, 0)
    expect(tp.stats.estimatedSeconds).toBeLessThan(0.9 * 2572.8)
  }) // plans and streams a 27-level pocket
  it('the region: lifts only where an island blocks the way, 5 % faster', async () => {
    const { tp, lines } = await aluPocket('region')
    expect(lines.filter((l) => l === 'G0 Z2')).toHaveLength(31)
    // DF165: 2549.7 → 2491.4 s (feed by engagement); M11: → 2525.9 s (ASSUMED_ACCELERATION)
    // DF1426: → 2059.5 s
    expect(tp.stats.estimatedSeconds).toBeCloseTo(2059.5, 0)
    expect(tp.stats.estimatedSeconds).toBeLessThan(0.96 * 2672.4)
  })
})
