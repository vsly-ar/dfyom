// @module-tag heavy
// Hardening DF691 (docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691):
// the common recovery at the machine, on a real-type (loopback serial) and a virtual connection.
// The facing is done, the pocket is stopped because its feed was wrong; the feed is changed in a
// duplicate of the plan (it is in use) and the run starts again at the pocket.
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, setup, ui, waitFor } from './commands.fixture'
import { runCutMarks } from './cut-marks'
import { prepareWorkZero } from './commands'

afterEach(closeClients)

const PATH = '/dev/cu.usbmodem1101'
type T = Awaited<ReturnType<typeof setup>>

async function stoppedInPocket(target: 'serial' | 'virtual') {
  const t = await setup({
    region2d: true,
    serial: (settings) => ({ emulator: { settings }, timeScale: 100 }),
    part: async (s) => {
      await s.run('design.facing.add', { partId: s.partId, on: 'stock.top', depth: '1' })
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '30' },
        depth: '4',
      })
    },
  })
  const s = t.s.plan(t.planId).setups.at(-1)!
  const [facing, pocket] = s.operations.map((o) => o.id)
  for (const status of ['settledDesign', 'finalized'])
    expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
  if (target === 'virtual') expectOk(await t.open({ prepare: true, timeScale: 100 }))
  else {
    expectOk(await t.run('run.connection.open', { target, path: PATH, planId: t.planId }, ui))
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    const wz = expectOk(prepareWorkZero(t.s.d.doc, t.planId, 'test'))
    const values = t.status().mpos.map((v, i) => v - wz[i]!)
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values }, ui))
  }
  await runUntilPocket(t, { planId: t.planId, setupId: s.id }, pocket!)
  return { t, setupId: s.id, facing: facing!, pocket: pocket! }
}

/** Starts a run and stops it inside `pocket`. */
async function runUntilPocket(t: T, args: object, pocket: string) {
  const { jobId } = expectOk(await t.run('run.job.start', args, ui)) as { jobId: string }
  const { result } = t.d.job(jobId).unwrap()
  let ended: unknown
  void result.then((r) => (ended = r))
  const inside = () => {
    const o = t.status().job?.operation
    return o?.id === pocket && o.phase === 'running' && o.progress > 0.1
  }
  const waits = () => ['toolChange', 'programPause'].includes(t.status().job?.phase ?? '')
  for (;;) {
    expect(await waitFor(() => ended !== undefined || waits() || inside())).toBe(true)
    if (ended !== undefined) expectOk(ended as never)
    if (inside()) break
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    await waitFor(() => !waits())
  }
  expectOk(await t.run('job.abort', { jobId }, ui))
  await result
  expect(await waitFor(() => t.status().job === undefined)).toBe(true)
  expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
}

/** A duplicate of the plan with `operation`'s feed changed. */
async function edited(t: T, planId: string, planOperationId: string, feedRate: string) {
  const copy = expectOk(await t.run('plan.duplicate', { planId }, ui)) as { planId: string }
  expectOk(
    await t.run(
      'plan.operation.update',
      { planId: copy.planId, planOperationId, passes: [{ feeds: { overrides: { feedRate } } }] },
      ui,
    ),
  )
  for (const status of ['settledDesign', 'finalized'])
    expectOk(await t.run('plan.status.set', { planId: copy.planId, status }, ui))
  return copy.planId
}

describe.each(['serial', 'virtual'] as const)('a feed changed after a stop: %s', (target) => {
  it('starts again at the pocket: the facing done before is proven by its own toolpath', async () => {
    const { t, setupId, facing, pocket } = await stoppedInPocket(target)
    // by operation: a metal facing that stays is cut in two passes, Facing and Floor (DF988)
    const entries = t.status().operationRecord!.operations
    const of = (id: string) => entries.filter((o) => o.id === id).map((o) => o.status)
    expect(of(facing)).toEqual(['done', 'done'])
    expect(of(pocket)[0]).toBe('stopped')
    const check = (planId: string) =>
      t.run('run.job.check', { planId, setupId, from: pocket, piece: 'same' }, ui)
    expectOk(await check(t.planId))
    const copy = await edited(t, t.planId, pocket, '400')
    // "already cut" is not offered on the copy: the run was another plan's
    const plan = t.d.doc.plans[copy]!
    const marks = runCutMarks(t.status().lastRun, plan, plan.design.part)
    expect(marks).toEqual({ kind: 'none', reason: target === 'serial' ? 'notPlan' : 'notReal' })
    expectOk(await check(copy))
    // a second correction in a row: the proof is carried by the run before it
    await runUntilPocket(t, { planId: copy, setupId, from: pocket, piece: 'same' }, pocket)
    const again = await edited(t, copy, pocket, '500')
    expectOk(await check(again))
    // the facing itself changed: not known to be the facing that was cut
    const refused = expectErrCode(await check(await edited(t, copy, facing, '450')), 'plan.check')
    expect(refused.message).toContain('not known to be cut on this piece')
  })
})
