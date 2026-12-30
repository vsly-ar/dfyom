// @module-tag heavy
// A run that ends before it cuts anything (hardening DF1644): what the run before it finished, and
// where that one stopped, stands. Through the run commands, on a virtual machine and a loopback
// serial connection, and over a restart from the journal as it is on disk.
// Doc: docs/modes/run-operations.md#a-run-that-cut-nothing-df1644
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, ui, waitFor } from './commands.fixture'
import {
  AIR,
  begin,
  check,
  connect,
  connectAgain,
  finish,
  home,
  kept,
  moving,
  part,
  stopInPocket,
  waits,
  zRight,
  type Run,
  type T,
} from './commands.run.fixture'
import type { RunJournal } from './journal'
import { launchRecord } from './launch'

afterEach(closeClients)

const ops = (t: T) =>
  t.s
    .plan(t.planId)
    .setups.at(-1)!
    .operations.map((o) => o.id)
const rows = (t: T) =>
  t.status().operationRecord!.operations.map((e) => [e.id, e.status, e.progress, e.stopLine])

async function toFirstWait(t: T, args: object): Promise<Run> {
  const r = await begin(t, args)
  expect(await waitFor(() => r.over() || waits(t))).toBe(true)
  expect(r.over()).toBe(false)
  return r
}
async function abort(t: T, r: Run) {
  expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
  await r.result
  expect(await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')).toBe(
    true,
  )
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
    onDisk: undefined,
  })
  t.client.restoreLaunch(launchRecord({ journal })!)
}
/** A real run stopped in the pocket; what is on disk is in `k`. */
async function stopped(target: 'serial' | 'virtual' = 'serial') {
  const k = kept()
  const t = await part(k, true)
  await connect(t, target)
  await stopInPocket(t)
  const was = { rows: rows(t), last: t.status().lastRun, record: t.status().operationRecord }
  // the facing's two passes, the pocket's, the drilling
  expect(was.rows.map((r) => r[1])).toEqual(['done', 'done', 'stopped', 'pending', 'pending'])
  expect(was.rows[2]![3]).toBeGreaterThan(1)
  return { t, k, was, program: k.programs.at(-1), pocket: ops(t)[1]!, drilling: ops(t)[2]! }
}

describe('a run that ended before it cut (DF1644)', () => {
  it.each(['virtual', 'serial'] as const)(
    '%s: a resume stopped at its first tool wait leaves the stop before it, and the next resumes there',
    async (target) => {
      const { t, was, pocket } = await stopped(target)
      await abort(t, await toFirstWait(t, { from: pocket, piece: 'same' }))
      expect(t.status().operationRecord).toEqual(was.record)
      expect(t.status().lastRun).toEqual(was.last)
      const fromLine = was.rows[2]![3] as number
      const at = { fromLine, piece: 'same' }
      expectOk(await check(t, at))
      expectOk((await finish(t, await begin(t, at))) as never)
      expect(rows(t).every((r) => r[1] === 'done')).toBe(true)
    },
  )

  type Stopped = Awaited<ReturnType<typeof stopped>>
  it.each([
    ['at the stop line', (s: Stopped) => ({ fromLine: s.was.rows[2]![3], piece: 'same' })],
    ['at another operation', (s: Stopped) => ({ from: s.drilling, piece: 'cut' })],
    ['from the beginning', () => ({ toolChangeFirst: true, piece: 'same' })],
  ])('a start %s stopped at its first wait', async (_, args) => {
    const s = await stopped()
    await abort(s.t, await toFirstWait(s.t, args(s)))
    expect(s.t.status().operationRecord).toEqual(s.was.record)
    expect(s.t.status().lastRun).toEqual(s.was.last)
  })

  it('over a restart after the stop: the journal and program before it are back on disk', async () => {
    const { t, k, was, program, pocket } = await stopped()
    await abort(t, await toFirstWait(t, { from: pocket, piece: 'same' }))
    expect(k.programs.at(-1)).toEqual(program)
    relaunch(t, k.journal.at(-1)!)
    expect(rows(t)).toEqual(was.rows)
    expect(t.status().lastRun).toMatchObject({ outcome: 'stopped', planOperationId: pocket })
    // and again, with nothing of the first run left in memory
    await abort(t, await toFirstWait(t, { from: pocket, piece: 'same' }))
    relaunch(t, k.journal.at(-1)!)
    expect(rows(t)).toEqual(was.rows)
    expect(t.status().lastRun).toMatchObject({ outcome: 'stopped', planOperationId: pocket })
  })

  it('over a crash at the wait: the journal of the resume holds the record before it', async () => {
    const { t, k, was, pocket } = await stopped()
    const r = await toFirstWait(t, { from: pocket, piece: 'same' })
    expect(await waitFor(() => k.journal.at(-1)?.operations !== undefined)).toBe(true)
    const crashed = structuredClone(k.journal.at(-1)!)
    expect(crashed.state).toBe('running')
    await abort(t, r)
    relaunch(t, crashed)
    expect(rows(t)).toEqual(was.rows)
    expectOk(await check(t, { fromLine: was.rows[2]![3], piece: 'same' }))
  })

  it('a connection lost at the wait: recovery as ever, the record before it stands', async () => {
    const { t, k, was, pocket, drilling } = await stopped()
    const r = await toFirstWait(t, { from: drilling, piece: 'cut' })
    const port = t.serial!.opened.at(-1)!
    port.unplug()
    await r.result
    expect(rows(t)).toEqual(was.rows)
    const last = t.status().lastRun!
    expect(last).toMatchObject({
      jobId: r.jobId,
      outcome: 'failed',
      planOperationId: was.last!.planOperationId,
    })
    expect(last.finished).toEqual(was.last!.finished)
    expect(last.interruption?.reason).toBe('connectionLost')
    relaunch(t, k.journal.at(-1)!)
    expect(rows(t)).toEqual(was.rows)
    expect(t.status().lastRun?.interruption?.reason).toBe('connectionLost')
    expect(await waitFor(() => t.status().connection.state === 'closed')).toBe(true)
    port.replug()
    await connectAgain(t)
    expectOk(await check(t, { fromLine: was.rows[2]![3], piece: 'same' }))
    expectOk(await check(t, { from: pocket, piece: 'same' }))
  })

  it('two in a row, and an air pass between them, change nothing', async () => {
    const { t, k, was, pocket } = await stopped()
    await abort(t, await toFirstWait(t, { from: pocket, piece: 'same' }))
    const disk = k.journal.at(-1)
    const air = await toFirstWait(t, AIR)
    await abort(t, air)
    await abort(t, await toFirstWait(t, { toolChangeFirst: true, piece: 'same' }))
    expect(t.status().operationRecord).toEqual(was.record)
    expect(t.status().lastRun).toEqual(was.last)
    expect(k.journal.at(-1)).toEqual(disk)
  })

  it('an alarm at the wait: the record before it stands, over a restart too', async () => {
    const { t, k, was, pocket } = await stopped()
    const r = await toFirstWait(t, { from: pocket, piece: 'same' })
    t.serial!.opened.at(-1)!.emulator.triggerHardLimit()
    expectErrCode((await r.result) as never, 'machine.alarm')
    expect(rows(t)).toEqual(was.rows)
    relaunch(t, k.journal.at(-1)!)
    expect(rows(t)).toEqual(was.rows)
  })

  it('the machine had lost power: a run lost before it cut does not offer the stop line again', async () => {
    const { t, k, pocket } = await stopped()
    expectOk(await t.client.markMachinePowerLost())
    await home(t)
    // DF1652: what it streamed is not known to be cut: the facing's two passes, the pocket's
    const without = rows(t)
    expect(without.map((r) => r[1])).toEqual([
      'stopped',
      'stopped',
      'stopped',
      'pending',
      'pending',
    ])
    expect(without.every((r) => r[2] === 0 && r[3] === undefined)).toBe(true)
    const near = async () =>
      (
        expectOk(await check(t, { program: true, piece: 'same' })) as {
          program: { near?: unknown }
        }
      ).program.near
    expect(await near()).toBeUndefined()
    // stopped: the last run says it still
    await abort(t, await toFirstWait(t, { from: pocket, piece: 'cut' }))
    expect(t.status().lastRun?.interruption?.reason).toBe('machinePowerLost')
    expect(await near()).toBeUndefined()
    // lost: its own interruption is the last run's now
    const r = await toFirstWait(t, { from: pocket, piece: 'cut' })
    const port = t.serial!.opened.at(-1)!
    port.unplug()
    await r.result
    expect(rows(t)).toEqual(without)
    relaunch(t, k.journal.at(-1)!)
    expect(rows(t)).toEqual(without)
    expect(await waitFor(() => t.status().connection.state === 'closed')).toBe(true)
    port.replug()
    await connectAgain(t)
    expect(await near()).toBeUndefined()
  })

  it('a file stopped in its cut, then started from the beginning and stopped at its first tool', async () => {
    const lines = [
      'G90 G94 G17 G21',
      'T1 M6',
      'S12000 M3',
      'G0 X10 Y10 Z5',
      ...[-1, -2, -3].flatMap((z) => [`G1 Z${z} F300`, 'G1 X40 F300', 'Y30', 'X10', 'Y10']),
      'G0 Z5',
      'M30',
    ]
    const file = '/files/part.nc'
    const k = kept()
    const t = await part(k, false, false, true, new Map([[file, `${lines.join('\n')}\n`]]))
    await connect(t, 'serial')
    const first = await toFirstWait(t, { file })
    expectOk(await t.run('run.job.continue', zRight(t), ui))
    expect(await waitFor(() => (t.status().job?.line ?? 0) > 9)).toBe(true)
    await abort(t, first)
    const was = t.status().operationRecord!
    expect(was.operations.some((e) => e.status === 'stopped' && e.stopLine! > 5)).toBe(true)
    await abort(t, await toFirstWait(t, { file }))
    expect(t.status().operationRecord).toEqual(was)
    relaunch(t, k.journal.at(-1)!)
    expect(t.status().operationRecord).toEqual(was)
  })

  it('once it cut, the record is its own', async () => {
    const { t, was, pocket } = await stopped()
    const r = await toFirstWait(t, { from: pocket, piece: 'same' })
    expect(await moving(t)).toBe(true)
    await abort(t, r)
    expect(t.status().lastRun?.jobId).toBe(r.jobId)
    expect(rows(t)[2]).not.toEqual(was.rows[2])
  })

  it('a new piece: nothing of it is cut, whatever the last one had', async () => {
    const { t, k } = await stopped()
    await abort(t, await toFirstWait(t, { piece: 'new', toolChangeFirst: true }))
    const none = () => rows(t).every(([, status]) => status === 'pending' || status === 'skipped')
    expect(none()).toBe(true)
    expect(t.status().lastRun?.finished).toBeUndefined()
    relaunch(t, k.journal.at(-1)!)
    expect(none()).toBe(true)
  })
})
