// @module-tag heavy
// A quick cut or a calibration cut beside a stopped cut (hardening DF1232): the cut's record,
// journal and program stay, in the session and at the next launch; nothing of the small cut reads
// as the cut's. Spec: docs/modes/run-recovery.md#a-small-cut-beside-a-stopped-one-hardening-df1232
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
  moving,
  part,
  run,
  stopInPocket,
  waits,
  type Run,
  type T,
} from './commands.run.fixture'
import type { RunJournal } from './journal'
import { launchRecord } from './launch'
import type { SpindleRecord } from './spindle-tool'

afterEach(closeClients)

const FILE = '/jobs/plate.nc'
const LINES = [
  'G21 G90',
  'M3 S3000',
  'G0 Z5',
  'G0 X10 Y10',
  'G1 Z-1 F300',
  ...Array.from({ length: 60 }, (_, i) => `G1 X${10 + (i % 2) * 20} Y${10 + i * 0.5} F600`),
  'G0 Z5',
  'M5',
  'M30',
]

/** What a session leaves on disk; the next one starts with it. */
interface Disk {
  journal?: RunJournal | undefined
  program?: readonly string[] | undefined
  spindle?: SpindleRecord | undefined
  /** Writes of the journal and of the program. */
  writes: number
}

async function session(
  d: Disk = { writes: 0 },
  target: 'serial' | 'virtual' = 'serial',
  parts: false | 'band' = false,
) {
  const k = kept()
  const client = {
    ...k.client,
    journal: {
      save: (j: RunJournal) => {
        d.journal = structuredClone(j)
        d.writes++
      },
      saveProgram: (l: readonly string[]) => {
        d.program = l
        d.writes++
      },
      discard: () => {
        d.journal = undefined
        d.program = undefined
      },
    },
    spindleTool: {
      recall: () => Promise.resolve(structuredClone(d.spindle)),
      save: (r: SpindleRecord) => void (d.spindle = structuredClone(r)),
    },
  }
  const files = new Map([[FILE, LINES.join('\n')]])
  const t = await part({ ...k, client } as typeof k, parts, false, false, files)
  const launch =
    d.journal === undefined
      ? undefined
      : launchRecord({ journal: structuredClone(d.journal), program: d.program })
  if (launch !== undefined) t.client.restoreLaunch(launch)
  await connect(t, target)
  return { t, d, k }
}

const traces = (t: T, d: Disk) =>
  structuredClone({
    lastRun: t.status().lastRun,
    operations: t.status().operationRecord,
    record: t.client.runRecord(),
    journal: d.journal,
    program: d.program,
    writes: d.writes,
  })

/** DF1692: the cut's record says that a small cut ran since, in one more write; the rest stands. */
function withSmallCut(before: ReturnType<typeof traces>): ReturnType<typeof traces> {
  const out = structuredClone(before)
  const since = ['a quick or calibration cut']
  if (out.journal?.operations !== undefined)
    out.journal.operations = { ...out.journal.operations, since }
  if (out.record?.operations !== undefined)
    out.record.operations = { ...out.record.operations, since }
  if (out.operations !== undefined) out.operations = { ...out.operations, since }
  return { ...out, writes: out.writes + 1 }
}

const LINE = {
  kind: 'line',
  from: [2, 2],
  to: [42, 2],
  depth: 0.1,
  stepdown: 0.1,
  tool: { diameter: 6 },
  spindleSpeed: 3000,
  feedRate: 300,
  plungeRate: 200,
  safeZ: 5,
}

async function follow(t: T, name: string, args: object): Promise<Run> {
  const { jobId } = expectOk(await t.run(name, args, ui)) as { jobId: string }
  const { result } = t.d.job(jobId).unwrap()
  let done = false
  void result.then(() => (done = true))
  return { jobId, result, over: () => done }
}
const quickCut = (t: T, over: object = {}) =>
  follow(t, 'run.quickCut.start', { cut: LINE, ...over })
const calibrationCut = (t: T) =>
  follow(t, 'run.calibration.start', {
    planId: t.planId,
    test: 'dimension',
    at: [40, 42],
    size: 12,
  })

async function abort(t: T, r: Run) {
  expect(await waitFor(() => r.over() || waits(t) || t.status().job?.phase === 'streaming')).toBe(
    true,
  )
  expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
  expectErrCode(await r.result, 'op.aborted')
  expect(await waitFor(() => t.status().state === 'Idle' && t.status().job === undefined)).toBe(
    true,
  )
}

const pocketOf = (t: T) => t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id

describe('beside a stopped plan cut', () => {
  it('a quick cut, finished and stopped, leaves its records; the power lost after it is not the cut’s', async () => {
    const { t, d, k } = await session()
    const cut = await stopInPocket(t)
    const before = traces(t, d)
    expect(before.lastRun).toMatchObject({ jobId: cut.jobId, outcome: 'stopped' })
    expect(before.journal).toMatchObject({ state: 'stopped', job: { jobId: cut.jobId } })
    k.awake.length = 0

    const quick = await quickCut(t)
    expectOk(await finish(t, quick))
    expect(traces(t, d)).toEqual(withSmallCut(before))
    const stopped = await quickCut(t)
    await abort(t, stopped)
    expect(traces(t, d)).toEqual(withSmallCut(before))
    expect(t.client.program(cut.jobId)).toBeDefined()
    expect(k.awake).toEqual([true, false, true, false])

    expect(t.status().homed).toBe(true)
    expectOk(await t.client.markMachinePowerLost())
    expect(traces(t, d)).toEqual(withSmallCut(before))
    // but the position is lost
    expect(await waitFor(() => !t.status().homed)).toBe(true)
  }, 60_000)

  it('a calibration cut too', async () => {
    // room on the stock top behind the faced front
    const { t, d } = await session(undefined, 'serial', 'band')
    const cut = await begin(t, {})
    expect(await moving(t)).toBe(true)
    await abort(t, cut)
    const before = traces(t, d)
    expect(before.lastRun).toMatchObject({ outcome: 'stopped' })
    expectOk(await finish(t, await calibrationCut(t)))
    expect(traces(t, d)).toEqual(withSmallCut(before))
    await abort(t, await calibrationCut(t))
    expect(traces(t, d)).toEqual(withSmallCut(before))
  }, 60_000)

  it('a cable pulled and an app quit during a quick cut are not the cut’s', async () => {
    const { t, d } = await session()
    await stopInPocket(t)
    const before = traces(t, d)
    const quick = await quickCut(t)
    expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
    t.serial!.opened.at(-1)!.unplug()
    expectErrCode(await quick.result, 'machine.connection')
    expect(traces(t, d)).toEqual(withSmallCut(before))

    const next = await session(d)
    const again = traces(next.t, d)
    const cut = await quickCut(next.t)
    expect(await waitFor(() => next.t.status().job?.phase === 'streaming')).toBe(true)
    await next.t.client.shutdown()
    await cut.result
    expect(traces(next.t, d)).toEqual(again)
    expect(d.journal).toEqual(withSmallCut(before).journal)
  }, 60_000)

  it('the resume asks for its tool: Keep this tool does not count on a small cut’s zero, also after a restart', async () => {
    const { t, d } = await session()
    await stopInPocket(t)
    const key = d.spindle!.tool!.key
    expectOk(await finish(t, await quickCut(t, { toolKey: key })))
    // the tool is still known
    expect(d.spindle!.tool!.key).toBe(key)
    const keep = (s: T) => ({ from: pocketOf(s), keepTool: true, piece: 'same' })
    const refused = async (s: T) =>
      expectErrCode(await (await begin(s, keep(s))).result, 'run.state').issues[0]?.rule
    expect(await refused(t)).toBe('toolDiffers')
    const next = (await session(d)).t
    expect(next.status().operationRecord).toBeDefined()
    expect(await refused(next)).toBe('toolDiffers')
    // the plain resume waits at the tool, then goes on and replaces the journal
    const resumed = await begin(next, { from: pocketOf(next), piece: 'same' })
    expect(await waitFor(() => resumed.over() || waits(next))).toBe(true)
    expect(next.status().job?.phase).toBe('toolChange')
    expectOk(await finish(next, resumed))
    expect(d.journal).toMatchObject({ state: 'done', job: { jobId: resumed.jobId } })
    expect(d.spindle).not.toHaveProperty('cutSince')
  }, 60_000)

  it('a new run replaces them, a refused one puts them back', async () => {
    const { t, d } = await session()
    await stopInPocket(t)
    expectOk(await finish(t, await quickCut(t)))
    const before = traces(t, d)
    // the zero moves between the check and the stream: the host refuses
    const r = await t.client.startJob(
      'refused',
      { lines: ['G21'], sections: [] },
      { progress: () => {}, phase: () => {} },
      { workZero: [1, 2, 3], machineKey: t.client.machineKey! },
      { file: { name: 'plate.nc', path: FILE } },
    )
    expect(r.isErr()).toBe(true)
    expect(traces(t, d)).toEqual(before)
    const cut = await begin(t, { piece: 'new' })
    expect(await moving(t)).toBe(true)
    expect(d.journal).toMatchObject({ state: 'running', job: { jobId: cut.jobId } })
    await abort(t, cut)
  }, 60_000)
})

describe('beside other cuts', () => {
  it('a stopped file', async () => {
    const { t, d } = await session()
    const cut = await begin(t, { file: FILE })
    expect(await moving(t)).toBe(true)
    await abort(t, cut)
    const before = traces(t, d)
    expect(before.journal).toMatchObject({ state: 'stopped', job: { kind: 'file' } })
    expectOk(await finish(t, await quickCut(t)))
    expect(traces(t, d)).toEqual(before)
  }, 60_000)

  it('an interrupted cut, before and after a restart; a dismissed one is not kept on disk', async () => {
    const first = await session()
    const cut = await begin(first.t, {})
    expect(await moving(first.t)).toBe(true)
    first.t.serial!.opened.at(-1)!.unplug()
    expectErrCode(await cut.result, 'machine.connection')
    first.t.serial!.opened.at(-1)!.replug()
    const connected = () => first.t.status().connection.state === 'open'
    expect(await waitFor(connected)).toBe(true)
    await home(first.t)
    const before = traces(first.t, first.d)
    expect(before.lastRun?.interruption?.reason).toBe('connectionLost')
    expectOk(await finish(first.t, await quickCut(first.t)))
    expect(traces(first.t, first.d)).toEqual(withSmallCut(before))

    const next = await session(first.d)
    const at = traces(next.t, next.d)
    expect(at.lastRun).toMatchObject({
      jobId: cut.jobId,
      interruption: { reason: 'connectionLost' },
    })
    expectOk(await finish(next.t, await quickCut(next.t)))
    expect(traces(next.t, next.d)).toEqual(at)
    expect(next.d.journal).toEqual(withSmallCut(before).journal)
    next.t.client.dismissInterruption()
    expectOk(await finish(next.t, await quickCut(next.t)))
    expect(next.d.journal).toBeUndefined()
    expect(next.t.status().lastRun).toMatchObject({ jobId: cut.jobId, outcome: 'failed' })
  }, 60_000)

  it('a real cut’s journal also after a run on the virtual machine', async () => {
    const real = await session()
    await stopInPocket(real.t)
    const { journal } = real.d
    const { t, d } = await session(real.d, 'virtual')
    expectOk(await run(t, { piece: 'new' }))
    expect(t.status().lastRun).toMatchObject({ outcome: 'done' })
    expectOk(await t.run('run.connection.close', {}, ui))
    expectOk(
      await t.run(
        'run.connection.open',
        { target: 'serial', path: '/dev/cu.usbmodem1101', planId: t.planId },
        ui,
      ),
    )
    await home(t)
    expectOk(await finish(t, await quickCut(t)))
    expect(d.journal).toEqual({
      ...journal,
      operations: { ...journal!.operations, since: ['a quick or calibration cut'] },
    })
  }, 60_000)

  it('with nothing to resume a quick cut is recorded as before', async () => {
    const { t, d } = await session()
    expectOk(await run(t))
    const quick = await quickCut(t)
    expectOk(await finish(t, quick))
    expect(d.journal).toMatchObject({ state: 'done', job: { jobId: quick.jobId, kind: 'program' } })
    expect(t.status().operationRecord).toBeUndefined()
    // a stopped quick cut is nothing to keep either
    await abort(t, await quickCut(t))
    const last = await quickCut(t)
    expectOk(await finish(t, last))
    expect(d.journal!.job.jobId).toBe(last.jobId)
  }, 60_000)
})

// Spec: docs/modes/run-recovery.md#a-work-zero-moved-since-the-stop-hardening-df1234
describe('the work zero moved since a stop (DF1234)', () => {
  const move = async (t: T, x: number, y: number, z = 0) => {
    const [a, b, c] = t.status().workZero
    const { mpos } = t.status()
    const values = [mpos[0] - a - x, mpos[1] - b - y, mpos[2] - c - z]
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values }, ui))
    expect(await waitFor(() => Math.abs(t.status().workZero[0] - a - x) < 1e-6)).toBe(true)
  }
  const said = async (t: T, args: object) =>
    (expectOk(await check(t, args)) as { zeroMoved?: { x?: number; y?: number; run: number[] } })
      .zeroMoved

  it('the check of a resume says which axes and by how much; a new piece, Z and a rounding say nothing', async () => {
    const { t, d } = await session()
    await stopInPocket(t)
    const ran = [...t.status().workZero]
    const resume = { from: pocketOf(t), piece: 'same' }
    expect(t.status().operationRecord?.workZero).toEqual(ran)
    expect(await said(t, resume)).toBeUndefined()
    // a new tool's touch-off, and a rounding of the report
    await move(t, 0.004, -0.004, -1.5)
    expect(await said(t, resume)).toBeUndefined()

    await move(t, 2.5, 0)
    const moved = await said(t, resume)
    expect(moved?.x).toBeCloseTo(2.504, 3)
    expect(moved).not.toHaveProperty('y')
    expect(moved?.run.slice(0, 2)).toEqual(ran.slice(0, 2))
    // the whole program on a new piece is no resume, and nothing is refused
    expect(await said(t, { piece: 'new' })).toBeUndefined()
    expect(await said(t, {})).toBeUndefined()

    // the next session reads it from the journal, one of an earlier version from the run's zero
    const { workZero: _w, ...older } = d.journal!.operations!
    const next = (await session({ ...d, journal: { ...d.journal!, operations: older } })).t
    expect(next.status().operationRecord?.workZero).toEqual(ran)
    const at = next.status().workZero
    await move(next, ran[0]! - at[0], ran[1]! - at[1])
    expect(await said(next, resume)).toBeUndefined()
    await move(next, 0, -0.2)
    expect(await said(next, resume)).toEqual({ y: expect.closeTo(-0.2, 3), run: ran })

    // it cuts there, and that is the zero the next resume compares with
    const cut = await begin(next, resume)
    expectOk(await finish(next, cut))
    expect(next.status().operationRecord?.workZero?.[1]).toBeCloseTo(ran[1]! - 0.2, 3)
  }, 60_000)

  it('a file resumed at a line too', async () => {
    const { t } = await session()
    const cut = await begin(t, { file: FILE })
    expect(await moving(t)).toBe(true)
    await abort(t, cut)
    await move(t, 0, 3)
    expect(await said(t, { file: FILE, fromLine: 8 })).toMatchObject({ y: expect.closeTo(3, 3) })
    expect(await said(t, { file: FILE })).toBeUndefined()
  }, 60_000)
})
