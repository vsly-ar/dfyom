// @module-tag heavy
// "The machine lost power" after a run (hardening DF1652): the controller on USB power went on
// without the motors, nobody knows from when, so nothing that run streamed counts as cut: not in
// the last run, its record, the already-cut offer, a run that resumes it, or after a restart.
// Doc: docs/modes/run-recovery.md#what-a-run-cut-before-the-power-went-df1652
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, ui, waitFor } from './commands.fixture'
import {
  begin,
  check,
  connect,
  finish,
  home,
  kept,
  part,
  run,
  waits,
  zRight,
  type Run,
  type T,
} from './commands.run.fixture'
import { runCutMarks } from './cut-marks'
import type { RunJournal } from './journal'
import { launchRecord } from './launch'

afterEach(closeClients)

const ops = (t: T) =>
  t.s
    .plan(t.planId)
    .setups.at(-1)!
    .operations.map((o) => o.id)
/** By operation: done when all its passes are, stopped when one is. */
const statuses = (t: T) =>
  Object.fromEntries(
    ops(t).map((id) => {
      const entries = t.status().operationRecord!.operations.filter((e) => e.id === id)
      const own = entries.map((e) => e.status)
      const all = own.every((x) => x === 'done')
      return [id, all ? 'done' : own.includes('stopped') ? 'stopped' : 'pending']
    }),
  )
const marks = (t: T) =>
  runCutMarks(
    t.status().lastRun,
    t.d.doc.plans[t.planId],
    t.d.doc.parts[t.s.partId]!,
    t.status().operationRecord,
  )
const units = (t: T) => {
  const m = marks(t)
  return m.kind === 'none' ? [] : m.units
}
/** The app closed and opened with this journal on disk (a running one: the app crashed). */
function relaunch(t: T, saved: RunJournal) {
  const journal: RunJournal =
    saved.state === 'running' ? { ...saved, state: 'interrupted', reason: 'appCrashed' } : saved
  Object.assign(t.client, {
    lastRun: undefined,
    record: undefined,
    opRecord: undefined,
    planRecords: {},
  })
  t.client.restoreLaunch(launchRecord({ journal })!)
}
/** Runs on through every wait until the tool is well inside operation `id`. */
async function into(t: T, r: Run, id: string) {
  const inside = () => {
    const o = t.status().job?.operation
    return o?.id === id && o.phase === 'running' && o.progress > 0.3
  }
  while (!inside()) {
    expect(await waitFor(() => r.over() || waits(t) || inside())).toBe(true)
    expect(r.over()).toBe(false)
    if (!waits(t)) continue
    expectOk(await t.run('run.job.continue', zRight(t), ui))
    await waitFor(() => !waits(t))
  }
}
async function stopIn(t: T, r: Run, id: string) {
  await into(t, r, id)
  expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
  await r.result
  expect(await waitFor(() => t.status().state === 'Idle' && t.status().job === undefined)).toBe(
    true,
  )
}
async function powerLost(t: T) {
  expectOk(await t.client.markMachinePowerLost())
  await home(t)
}
/** A real run: facing 1 finished, stopped in the pocket, the drilling not begun. */
async function stopped() {
  const k = kept()
  const t = await part(k, true)
  await connect(t, 'serial')
  const [facing, pocket, drilling] = ops(t) as [string, string, string]
  await stopIn(t, await begin(t, {}), pocket)
  expect(t.status().lastRun?.finished).toEqual([facing])
  expect(t.client.lastCutEdges()).toBeDefined()
  return { t, k, facing, pocket, drilling }
}

describe('the machine lost power: what the run streamed is not known to be cut (DF1652)', () => {
  it('nothing it streamed counts, and a start past it needs the operator’s word', async () => {
    const { t, facing, pocket, drilling } = await stopped()
    await powerLost(t)
    expect(t.status().lastRun).not.toHaveProperty('finished')
    expect(t.client.lastCutEdges()?.edges ?? []).toEqual([])
    expect(statuses(t)).toEqual({ [facing]: 'stopped', [pocket]: 'stopped', [drilling]: 'pending' })
    expect(t.status().operationRecord!.operations.some((e) => e.stopLine !== undefined)).toBe(false)
    expectErrCode(await check(t, { from: pocket, piece: 'same' }), 'plan.check')
    expectOk(await check(t, { from: pocket, piece: 'cut' }))
    t.client.dismissInterruption()
    expect(marks(t)).toEqual({ kind: 'none', reason: 'nothing' })
  })

  it('resumed to the end: only what the resume cut is marked; cut again, all of it is', async () => {
    const { t, facing, pocket, drilling } = await stopped()
    await powerLost(t)
    expectOk((await run(t, { from: pocket, piece: 'cut' })) as never)
    expect(t.status().lastRun).toMatchObject({ outcome: 'done', finished: [pocket, drilling] })
    expect(statuses(t)[facing]).toBe('stopped')
    expect(marks(t)).toMatchObject({ kind: 'mark' })
    expect(units(t)).not.toContain('facing1')
    expectOk((await run(t, { piece: 'same' })) as never)
    expect(t.status().lastRun?.finished).toEqual([facing, pocket, drilling])
    expect(units(t)).toContain('facing1')
  })

  it('over a restart, and in a journal an earlier version wrote', async () => {
    const { t, k, facing, pocket } = await stopped()
    const before = t.status().operationRecord!
    await powerLost(t)
    const saved = k.journal.at(-1)!
    for (const journal of [saved, { ...saved, operations: before }]) {
      relaunch(t, journal)
      expect(statuses(t)).toMatchObject({ [facing]: 'stopped', [pocket]: 'stopped' })
      expect(t.status().lastRun).not.toHaveProperty('finished')
      expectErrCode(await check(t, { from: pocket, piece: 'same' }), 'plan.check')
    }
  })

  it('a resume that crashed: the restart claims only what the resume cut', async () => {
    const { t, k, facing, pocket, drilling } = await stopped()
    await powerLost(t)
    const r = await begin(t, { from: pocket, piece: 'cut' })
    await into(t, r, drilling)
    expect(
      await waitFor(() =>
        k.journal
          .at(-1)!
          .operations!.operations.some((e) => e.id === pocket && e.status === 'done'),
      ),
    ).toBe(true)
    const crashed = structuredClone(k.journal.at(-1)!)
    expect(crashed.state).toBe('running')
    await finish(t, r)
    relaunch(t, crashed)
    expect(statuses(t)).toMatchObject({ [facing]: 'stopped', [pocket]: 'done' })
    expect(t.status().lastRun?.finished ?? []).not.toContain(facing)
  })

  it('what a run before it finished, and it did not stream, stays', async () => {
    const { t, k, facing, pocket, drilling } = await stopped()
    await stopIn(t, await begin(t, { from: pocket, piece: 'same' }), pocket)
    await powerLost(t)
    const was = { [facing]: 'done', [pocket]: 'stopped', [drilling]: 'pending' }
    expect(statuses(t)).toEqual(was)
    expect(t.status().lastRun?.finished).toEqual([facing])
    expectOk(await check(t, { from: pocket, piece: 'same' }))
    relaunch(t, k.journal.at(-1)!)
    expect(statuses(t)).toEqual(was)
    expectOk(await check(t, { from: pocket, piece: 'same' }))
  })

  it('a run that streamed to its end: nothing of it counts either, over a restart too', async () => {
    const k = kept()
    const t = await part(k, false)
    await connect(t, 'serial')
    expectOk((await run(t)) as never)
    expect(marks(t)).toMatchObject({ kind: 'mark' })
    await powerLost(t)
    const none = () => {
      expect(t.status().lastRun).toMatchObject({ outcome: 'done' })
      expect(t.status().lastRun).not.toHaveProperty('finished')
      expect(new Set(Object.values(statuses(t)))).toEqual(new Set(['stopped']))
      expect(marks(t)).toEqual({ kind: 'none', reason: 'nothing' })
    }
    none()
    relaunch(t, k.journal.at(-1)!)
    none()
  })

  it('said only after a restart: the run from the journal counts no more, on disk too', async () => {
    const { t, k, facing } = await stopped()
    relaunch(t, k.journal.at(-1)!)
    expect(statuses(t)[facing]).toBe('done')
    await powerLost(t)
    expect(statuses(t)[facing]).toBe('stopped')
    expect(t.status().lastRun).not.toHaveProperty('finished')
    relaunch(t, k.journal.at(-1)!)
    expect(statuses(t)[facing]).toBe('stopped')
  })
})
