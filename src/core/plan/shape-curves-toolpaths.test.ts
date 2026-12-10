// @module-tag heavy
// Toolpaths of a shape with curves (shape curves DF455/DF458): an outline of a Bézier and smoothed
// fillets cut as an outside profile, with a smooth-cornered rectangle pocketed inside it. Both
// generate inside the stock and above their depth, export as G-code with G2/G3 arcs (not
// polylines) and stream to Idle.
// Spec: docs/modes/shape-curves.md, docs/modes/plan-v0.3.md#wiring-t1-t2
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan } from '../post/plan-export'
import { streamProgram } from '../run/grbl/sender.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

/** A 50 × 30 outline: a Bézier top, two smoothed corners at the bottom. */
const OUTLINE = [
  {
    kind: 'path',
    start: ['-25', '-15'],
    segments: [
      { kind: 'line', to: ['25', '-15'] },
      { kind: 'line', to: ['25', '5'] },
      { kind: 'bezier', c1: ['15', '25'], c2: ['-15', '25'], to: ['-25', '5'] },
    ],
    fillets: [
      { vertex: 0, radius: '4', smooth: '0.8' },
      { vertex: 1, radius: '4', smooth: '0.8' },
    ],
  },
]
const POCKET = [
  {
    kind: 'rectangle',
    center: ['0', '0'],
    length: '24',
    width: '12',
    cornerRadius: '4',
    cornerSmooth: '1',
  },
]

describe('toolpaths of a shape with curves', () => {
  it('generates, exports and streams a profile and a pocket of Béziers and smooth corners', async () => {
    const svc = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const s = await planSetup({ part: false, services: svc })
    const partId = s.partId
    await s.run('design.shape.add', { partId, items: OUTLINE })
    await s.run('design.shape.add', { partId, items: POCKET })
    await s.run('design.pocket.add', {
      partId,
      shape: { kind: 'named', shapeId: 'shape2', center: ['50', '30'] },
      depth: '3',
    })
    await s.run('design.profile.add', {
      partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['50', '30'] },
      side: 'outside',
      depth: '5',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const errors = (
      s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
    ).warnings.filter((w) => w.severity === 'error')
    expect(errors).toEqual([])
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    const gen = expectOk(await s.d.job(jobId).unwrap().result) as {
      operations: { status: string }[]
    }
    expect(gen.operations.map((o) => o.status)).toEqual(['generated', 'generated'])
    const ops = loadPlan(s.d.doc, planId, 'test').unwrap().operations
    for (const o of ops) {
      const tp = (
        s.query('plan.toolpath.get', { planId, planOperationId: o.id }) as { toolpath: Toolpath }
      ).toolpath
      expect(tp.passes.length).toBeGreaterThan(0)
      // every cutting move stays in the stock (100 × 60) and above the depth
      for (const p of tp.passes)
        for (const m of p.moves) {
          if (m.kind === 'drill') continue
          expect(m.to[0]).toBeGreaterThan(-5)
          expect(m.to[0]).toBeLessThan(105)
          expect(m.to[2]).toBeGreaterThanOrEqual(-5 - 1e-6)
        }
    }
    const e = expectOk(await exportPlan(s.d.doc, planId, svc as never))
    // arcs come out as G2/G3 (the fitted curve and the smooth corners are arcs, not polylines)
    expect(e.lines.filter((l) => /\bG[23]\b/.test(l)).length).toBeGreaterThan(10)
    const machine = loadPlan(s.d.doc, planId, 'test').unwrap().machine.unwrap()
    const run = await streamProgram(e.lines, machine)
    expect(run.lines).toBe(e.lines.length)
  })
})
