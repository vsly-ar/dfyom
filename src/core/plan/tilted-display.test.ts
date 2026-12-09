// @module-tag heavy
// Stock model SM-10e/SM-10f: what the window draws of a tilted setup. Plan's simulation of a
// tilted operation plays on the truth (`TiltedPlanSimulation`): at its end the truth `through` the
// operation, back and forth by its keyframes; rapids cut and leave rapid marks; the window's frame from a plane's geometry is the
// plan's.
// Doc: docs/architecture/stock-model.md#sm-10e-implemented, #sm-10f-implemented
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { planeGeometry } from '../design/plane'
import { inProcessCell, inProcessStockInput, type CutToolpathEntry } from './in-process-stock'
import { loadPlan } from './plan'
import { setupFrameIn, setupFrameOf } from './setup-frame'
import { planSimInput } from './sim/job'
import { TiltedPlanSimulation } from './sim/tilted-engine'
import { dexelMesh } from '../stock/dexel-mesh'
import { meshVolume, type InProcessStockMesh } from '../stock/mesh'
import { simulateStock } from '../stock/simulate-stock'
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

    // SM-10f: Plan's simulation of a tilted scope plays on the truth in the setup's WCS
    const sim = planSimInput(
      plan,
      dto,
      { kind: 'operation', planOperationId: tiltedOp },
      toolpathOf,
    )
    expect(sim.kind).toBe('ready')
    if (sim.kind !== 'ready') return
    expect(sim.job.tilted).toBeDefined()
    expect(sim.job.cell).toBe(inProcessCell(TILTED_STOCK))
    expect(sim.job.fromBelow).toBe(false)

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

    // the played truth: start (the axis pocket cut), the end equal to the stock through the
    // tilted operation, a seek back to the start and forward again the same
    const played = expectOk(TiltedPlanSimulation.create(sim.job, 1))
    const volume = (m: InProcessStockMesh | undefined) => (m === undefined ? NaN : meshVolume(m))
    const v0 = volume(played.mesh())
    const box = 100 * 60 * 30
    expect(v0).toBeLessThan(box - 300) // the Ø14 × 3 top pocket is in the start stock
    let t0 = performance.now()
    expect(played.advance(sim.job.duration / 2)).toBe(true)
    const half = volume(played.mesh())
    expect(played.advance(sim.job.duration)).toBe(true)
    const vEnd = volume(played.mesh())
    const playMs = performance.now() - t0
    expect(half).toBeLessThan(v0)
    expect(vEnd).toBeLessThan(half)
    const truth = expectOk(
      simulateStock({ ...through.simulate, cell: sim.job.cell }, { families: 'xyz' }),
    ).model
    const ref = meshVolume(dexelMesh(truth))
    // the pocket's ≈ 2.8 cm³ removed as the stock through it removes it
    expect(Math.abs(vEnd - ref) / (box - ref)).toBeLessThan(0.01)
    t0 = performance.now()
    expect(played.advance(0)).toBe(true)
    expect(volume(played.mesh())).toBeCloseTo(v0, 3)
    expect(played.advance(sim.job.duration)).toBe(true)
    expect(volume(played.mesh())).toBeCloseTo(vEnd, 3)
    const seekMs = performance.now() - t0
    // the plan's own rapids stay out of the material: no rapid mark
    expect(played.marks()).toEqual([])

    // rapids cut and are marked (as the axis setups' and Run's): the same moves as rapids remove
    // the same material, and every one that removes some leaves a mark where it ends
    const fast = { ...sim.job, rapid: new Uint8Array(sim.job.rapid.length).fill(1) }
    const rushed = expectOk(TiltedPlanSimulation.create(fast, 2))
    expect(rushed.advance(fast.duration)).toBe(true)
    expect(volume(rushed.mesh())).toBeCloseTo(vEnd, 3)
    const marks = rushed.marks()
    expect(marks.length).toBeGreaterThan(10)
    // in the stock frame, over the stock (a move that cut may end a little above its top)
    for (const m of marks) {
      expect(m.at[0]).toBeGreaterThan(-1)
      expect(m.at[0]).toBeLessThan(101)
      expect(m.at[1]).toBeGreaterThan(-1)
      expect(m.at[1]).toBeLessThan(61)
      expect(m.at[2]).toBeGreaterThan(0)
    }
    // back to the start: none; forward again: the same
    expect(rushed.advance(0)).toBe(true)
    expect(rushed.marks()).toEqual([])
    expect(rushed.advance(fast.duration / 2)).toBe(true)
    expect(rushed.advance(fast.duration)).toBe(true)
    expect(rushed.marks().length).toBe(marks.length)
    console.log(
      `SM-10f tilted play: ${sim.job.ends.length} segments, ${sim.job.duration.toFixed(0)} s at ` +
        `${sim.job.cell} mm; start to end ${playMs.toFixed(0)} ms, back and forth ${seekMs.toFixed(0)} ms`,
    )

    // the window's frame from the plane's geometry and the stock size is the plan's
    const plane = plan.part.planes!.find((p) => p.id === tilted!.plane)!
    const own = setupFrameOf(tilted!, plan, [0, 0])
    const window = setupFrameIn(tilted!, planeGeometry(plane), TILTED_STOCK, [0, 0])
    expect(window.part).toEqual(own.part)
    expect(window.tilted).toBe(true)
  }, 120_000)
})
