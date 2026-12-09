// @module-tag heavy
// SM-10f: the window's Plan simulation of a tilted setup (the store with its host on this thread):
// the job laid on the truth, its surface as `tiltedMesh`, ready to play; a seek sends the surface
// at the new time (less material forward, the start again back); no column tiles. STQ10: rapids
// that cut leave rapid marks (`rapidMarks`, in the setup's WCS), none on the plan's own job.
// Doc: docs/architecture/stock-model.md#sm-10f-implemented
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../../../../shared/testing/result'
import type { CutToolpathEntry } from '../../../../../../core/plan/in-process-stock'
import { loadPlan } from '../../../../../../core/plan/plan'
import { planSimInput } from '../../../../../../core/plan/sim/job'
import { tiltedPlan } from '../../../../../../core/plan/tilted.fixture'
import { meshVolume } from '../../../../../../core/stock/mesh'
import { createPlanSimStore, defaultSimChannel } from './plan-sim-store'

const until = async (ok: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}

describe('the Plan simulation of a tilted setup (SM-10f)', () => {
  it('plays on the truth: its surface laid, forward and back', async () => {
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
    const op = dto.setups.find((s) => s.plane !== undefined)!.operations[0]!.id
    const input = planSimInput(plan, dto, { kind: 'operation', planOperationId: op }, toolpathOf)
    expect(input.kind).toBe('ready')
    if (input.kind !== 'ready') return

    // the time of the last surface the host sent: on the way to a seek's time it also sends the
    // surface reached so far (every `MESH_MS`, more of them on a loaded machine), so a test waits
    // for the surface at the seek's time, not for any new one (hardening DF433)
    let meshTime: number | undefined
    const store = createPlanSimStore((onReply) =>
      defaultSimChannel((r) => {
        if (r.type === 'mesh') meshTime = r.time
        onReply(r)
      }),
    )
    store.getState().setActive(true)
    store.getState().load(input)
    expect(store.getState().tilted).toBe(true)
    await until(() => store.getState().status === 'ready')
    const start = store.getState().tiltedMesh!
    expect(start).toBeDefined()
    expect(store.getState().stockId).toBeUndefined()
    expect(store.source.get()).toBeUndefined()
    expect(store.getState().tip).toBeDefined()
    expect(store.getState().rapidMarks).toEqual([])

    store.getState().seek(input.job.duration)
    await until(() => meshTime === input.job.duration)
    const end = store.getState().tiltedMesh!
    expect(meshVolume(end)).toBeLessThan(meshVolume(start) - 1000)

    store.getState().seek(0)
    await until(() => meshTime === 0)
    expect(meshVolume(store.getState().tiltedMesh!)).toBeCloseTo(meshVolume(start), 3)
    store.getState().setActive(false)
    expect(store.getState().tiltedMesh).toBeUndefined()

    // the same moves as rapids: each that cuts leaves a mark, in the WCS, cleared on load
    const rushed = {
      ...input,
      job: {
        ...input.job,
        key: `${input.job.key}:rushed`,
        rapid: new Uint8Array(input.job.rapid.length).fill(1),
      },
    }
    store.getState().setActive(true)
    store.getState().load(rushed)
    await until(() => store.getState().status === 'ready')
    store.getState().seek(rushed.job.duration)
    await until(() => store.getState().rapidMarks.length > 10)
    for (const m of store.getState().rapidMarks) expect(m.every(Number.isFinite)).toBe(true)
    store.getState().load(input)
    expect(store.getState().rapidMarks).toEqual([])
    store.getState().setActive(false)
  }, 120_000)
})
