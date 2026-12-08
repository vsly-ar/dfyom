// Stock model SM-10e: what the window draws of a tilted setup. Plan's simulation of a tilted
// operation is `tilted` (not played); the in-process stock `through` it counts it and every
// operation before it as cut; the window's frame from a plane's geometry is the plan's.
// Doc: docs/architecture/stock-model.md#sm-10e-implemented
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { planeGeometry } from '../design/plane'
import { inProcessStockInput, type CutToolpathEntry } from './in-process-stock'
import { loadPlan } from './plan'
import { setupFrameIn, setupFrameOf } from './setup-frame'
import { planSimInput } from './sim/job'
import { TILTED_STOCK, tiltedPlan } from './tilted.fixture'

describe('a tilted setup in the window (SM-10e)', () => {
  it('simulates as `tilted`, draws the truth through an operation, frames as the plan', async () => {
    const t = await tiltedPlan()
    const { jobId } = (await t.run('plan.toolpath.generate', { planId: t.planId })) as {
      jobId: string
    }
    expectOk(await t.d.job(jobId).unwrap().result)
    const plan = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
    const dto = t.d.doc.plans[t.planId]!
    const toolpathOf = (planOperationId: string) =>
      expectOk(t.d.query('plan.toolpath.get', { planId: t.planId, planOperationId }, t.ui))
        .value as CutToolpathEntry
    const [axis, tilted] = plan.setups
    const tiltedOp = dto.setups.find((s) => s.plane !== undefined)!.operations[0]!.id

    // Plan's simulation: a tilted scope is not played
    expect(
      planSimInput(plan, dto, { kind: 'operation', planOperationId: tiltedOp }, toolpathOf).kind,
    ).toBe('tilted')

    // the in-process stock: nothing cut, nothing drawn; through the tilted operation, all of it
    expect(inProcessStockInput(plan, toolpathOf).kind).toBe('none')
    const through = inProcessStockInput(plan, toolpathOf, undefined, [], tiltedOp)
    expect(through.kind).toBe('ready')
    if (through.kind !== 'ready') return
    const all = plan.setups.flatMap((s) => s.operations.map((o) => o.id))
    expect(through.operations).toEqual(all)
    expect(through.sides).toBe(true)
    // through the axis setup's operation: the tilted one is not cut yet
    const first = axis!.operations.at(-1)!.id
    const before = inProcessStockInput(plan, toolpathOf, undefined, [], first)
    expect(before.kind === 'ready' && before.operations).toEqual(axis!.operations.map((o) => o.id))

    // the window's frame from the plane's geometry and the stock size is the plan's
    const plane = plan.part.planes!.find((p) => p.id === tilted!.plane)!
    const own = setupFrameOf(tilted!, plan, [0, 0])
    const window = setupFrameIn(tilted!, planeGeometry(plane), TILTED_STOCK, [0, 0])
    expect(window.part).toEqual(own.part)
    expect(window.tilted).toBe(true)
  }, 120_000)
})
