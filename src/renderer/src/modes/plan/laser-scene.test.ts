// @module-tag heavy
// DF234 LZ6: what the laser draws, for the 3D views, and where Run starts beside it.
// Docs: docs/modes/laser-passes.md#in-the-views, docs/modes/run-laser.md
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../../../../core/geometry/2d/testing/node-wasm'
import { laserWorkPlan } from '../../../../core/plan/laser-marks.fixture'
import { loadPlan } from '../../../../core/plan/plan'
import type { PlanSimUnit } from '../../../../core/plan/sim/job'
import { NO_CLASS_STATS } from '../../../../core/toolpath/stats'
import { expectOk } from '../../../../shared/testing/result'
import { resumePoints } from '../run/plan-info'
import { unmilledTest } from '../../../../core/plan/passes/laser'
import { laserOperationIds } from './model'
import { beamToolpaths, burntShare, laserDrawings } from './laser-scene'
import { planTotals } from './ToolChanges'
import type { ToolpathEntry } from './model'

const region2d = nodeRegion2d()

async function drawn() {
  const p = await laserWorkPlan()
  await p.passes('pocket1', {
    type: 'laserFill',
    params: { laserPreset: 'Marks', lineInterval: '2' },
  })
  await p.passes('line1', { type: 'laserLine', params: { laserPreset: 'Marks' } })
  return p
}

describe('laserDrawings (DF234 LZ6)', () => {
  it('a line on the surface and a fill on the floor, from the work zero', async () => {
    const p = await drawn()
    const plan = expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
    const at = (zero: [number, number]) => laserDrawings(plan, p.topId, zero, region2d)
    const all = at([0, 0])
    const line = all.find((d) => d.width === undefined)!
    const fill = all.find((d) => d.width !== undefined)!
    expect(all).toHaveLength(2)
    expect(line.z).toBeCloseTo(-0.5)
    expect(line.strokes).toEqual([
      [
        [35, 12],
        [65, 12],
      ],
    ])
    expect(fill.z).toBeCloseTo(-8.5)
    expect(fill.strokes.length).toBeGreaterThan(5)
    expect(at([5, 2]).find((d) => d.width === undefined)!.strokes[0]).toEqual([
      [30, 10],
      [60, 10],
    ])
    expect(laserDrawings(plan, 'no setup', [0, 0], region2d)).toEqual([])
  })

  it('shows the share asked for, nothing of one not begun', async () => {
    const p = await drawn()
    const plan = expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
    const some = (share: number) =>
      laserDrawings(plan, p.topId, [0, 0], region2d, (op) => (op.id.endsWith('Fill') ? share : 0))
    const whole = some(1)[0]!.strokes
    expect(some(0)).toEqual([])
    expect(some(0.5)[0]!.strokes).toEqual(whole.slice(0, Math.ceil(whole.length / 2)))
  })

  it('burntShare: the playhead over the operation’s first pass', () => {
    const units = [
      { planOperationId: 'a', start: 0, end: 10 },
      { planOperationId: 'b', start: 10, end: 20 },
      { planOperationId: 'b', start: 20, end: 30 },
    ] as unknown as PlanSimUnit[]
    expect([0, 10, 15, 20, 30].map((t) => burntShare(units, 'b', t))).toEqual([0, 0, 0.5, 1, 1])
    expect(burntShare(units, 'c', 15)).toBe(0)
  })

  it('Run lists the laser last, without a tool number', async () => {
    const p = await drawn()
    const points = resumePoints(p.plan(), p.topId)
    const lasers = points.filter((x) => x.laser !== undefined)
    expect(lasers).toHaveLength(2)
    expect(points.slice(-2)).toEqual(lasers)
    const tools = points.filter((x) => x.laser === undefined).map((x) => x.tool)
    expect([...new Set(tools)]).toEqual(
      Array.from({ length: new Set(tools).size }, (_, i) => i + 1),
    )
  })

  it('beamToolpaths: the line where it burns, not the spindle’s axis beside it', async () => {
    const p = await drawn()
    const plan = expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
    const moves = beamToolpaths(plan, region2d)
      .get(p.op['line1']!)!
      .passes[0]!.moves.filter((m) => m.kind === 'line')
    expect(moves.map((m) => m.to)).toEqual([[65, 12, -0.5]])
  })

  it('the estimate counts the laser; what it draws instead of a cut is in no tool run', async () => {
    const p = await drawn()
    const plan = p.plan()
    const setup = plan.setups.find((s) => s.id === p.topId)!
    const fill = `${p.op['pocket1']}_laserFill`
    expect(laserOperationIds(plan, setup).toSorted()).toEqual([p.op['line1'], fill].toSorted())
    const unmilled = unmilledTest(plan)
    expect(setup.operations.filter(unmilled).map((o) => o.id)).toEqual([p.op['line1']])
    const byClass = NO_CLASS_STATS
    const entry = (estimatedSeconds: number) =>
      ({
        toolpath: { stats: { estimatedSeconds, byClass } },
        stale: false,
      }) as unknown as ToolpathEntry
    const toolpaths = Object.fromEntries(
      plan.setups.flatMap((s) => s.operations.map((o) => [o.id, entry(1)])),
    )
    expect(planTotals(plan, toolpaths, [])).toBeUndefined()
    const n = plan.setups.flatMap((s) => s.operations).length
    expect(planTotals(plan, { ...toolpaths, [fill]: entry(100) }, [])!.seconds).toBe(n + 100)
    const listed = p.s.query('plan.operation.list', { planId: p.planId }) as {
      operations: { id: string; laserFill?: string }[]
    }
    expect(listed.operations.flatMap((o) => o.laserFill ?? [])).toEqual([fill])
  })
})
