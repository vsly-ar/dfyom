// @module-tag heavy
// Hardening DF694 through the run commands (docs/modes/run-operations.md
// #the-same-piece-or-a-new-one-hardening-df694): a start that counts on the last run's record is
// refused until it says which piece it runs on; "new" uses no proof and begins a new record once
// the job starts; "same" is the start as before. Entries: an operation, a line, the next setup, a
// duplicate, after a crash; on a virtual and a real-type (loopback serial) connection.
import { NO_CUTS } from './cut-ledger'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppResult } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, fs, setup, ui, waitFor } from './commands.fixture'
import { prepareWorkZero } from './commands'
import type { MachineClient } from './host/client'
import { runCutMarks } from './cut-marks'
import { launchRecord } from './launch'
import { prepareGcodeFile } from './gcode-file'
import { resumePoints, scanProgram, stopResumePoint, type ResumePoint } from './recovery'

afterEach(closeClients)

const PATH = '/dev/cu.usbmodem1101'
type T = Awaited<ReturnType<typeof setup>>
type StartJob = Parameters<MachineClient['startJob']>
type Target = 'serial' | 'virtual'

/** Facing 1 (1 mm), Pocket 1 in its floor (4 deep, several passes). */
const facedPocket = (timeScale = 50) =>
  setup({
    region2d: true,
    serial: (settings) => ({ emulator: { settings }, timeScale }),
    part: async (s) => {
      await s.run('design.facing.add', { partId: s.partId, on: 'stock.top', depth: '1' })
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '30' },
        depth: '4',
      })
    },
  })

/** Two pockets beside each other: the second may start without the first. */
const twoPockets = (bottom = false, moved = () => false) =>
  setup({
    wrap: (c) =>
      new Proxy(c, {
        get: (target, key) => {
          if (key === 'startJob')
            return (...[id, program, listener, expected, about]: StartJob) =>
              target.startJob(
                id,
                program,
                listener,
                moved() ? { ...expected, workZero: [0, 0, 0] } : expected,
                about,
              )
          const v = Reflect.get(target, key) as unknown
          return typeof v === 'function' ? (v as () => unknown).bind(target) : v
        },
      }),
    region2d: true,
    serial: (settings) => ({ emulator: { settings }, timeScale: 20 }),
    part: async (s) => {
      const pocket = (x: string, more = {}) =>
        s.run('design.pocket.add', {
          partId: s.partId,
          shape: { kind: 'rectangle', center: [x, '30'], length: '25', width: '25' },
          depth: '4',
          ...more,
        })
      await pocket('25')
      await pocket('75', bottom ? { on: 'stock.bottom' } : {})
    },
  })

/** Connects and sets the work zero; the fixture's slow feeds are back to the calculator's. */
async function connect(
  t: T,
  target: Target,
  overrides: object = { spindleSpeed: null, feedRate: null, plungeRate: null },
) {
  for (const o of t.s.plan(t.planId).setups.flatMap((x) => x.operations))
    expectOk(
      await t.run(
        'plan.operation.update',
        { planId: t.planId, planOperationId: o.id, passes: [{ feeds: { overrides } }] },
        ui,
      ),
    )
  // a real machine runs finalized plans only
  if (target === 'serial') await finalize(t, t.planId)
  if (target === 'virtual') return void expectOk(await t.open({ prepare: true, timeScale: 50 }))
  await reopen(t)
}

/** Opens the serial connection, homes and sets the work zero. */
async function reopen(t: T) {
  expectOk(
    await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
  )
  const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
  expectOk(await t.d.job(jobId).unwrap().result)
  expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
  const wz = expectOk(prepareWorkZero(t.s.d.doc, t.planId, 'test'))
  const values = t.status().mpos.map((v, i) => v - wz[i]!)
  expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values }, ui))
}

const finalize = async (t: T, planId: string) => {
  for (const status of ['settledDesign', 'finalized'])
    expectOk(await t.run('plan.status.set', { planId, status }, ui))
}

/** The result of a start: refused, or run to its end or until it is inside `stopIn`. */
async function start(t: T, args: object, stopIn?: string, nth = -1): Promise<AppResult<unknown>> {
  const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId, ...args }, ui)) as {
    jobId: string
  }
  const { result } = t.d.job(jobId).unwrap()
  let ended = false
  void result.then(() => (ended = true))
  const inside = () => {
    const o = t.status().job?.operation
    // an operation in passes: in its last one
    const own = t.client.program(jobId)?.runOperations?.filter((x) => x.id === stopIn)
    return (
      o !== undefined &&
      o.index === own?.at(nth)?.index &&
      o.phase === 'running' &&
      o.progress > (nth === 0 ? 0.6 : 0.1)
    )
  }
  const waits = () => ['toolChange', 'programPause'].includes(t.status().job?.phase ?? '')
  // stopped from the status itself: polled, a busy machine ran the operation out before the stop
  let stop: ReturnType<T['run']> | undefined
  const stopInside = () => {
    if (stop === undefined && inside()) stop = t.run('job.abort', { jobId }, ui)
  }
  const off = t.client.onStatus(stopInside)
  stopInside()
  for (;;) {
    // a metal facing that stays takes its floor pass too (DF988): ~25 s at 20× before the pocket
    expect(await waitFor(() => ended || waits() || stop !== undefined, 90_000)).toBe(true)
    if (stop !== undefined) {
      expectOk(await stop)
      await result
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      break
    }
    // it ran to its end: never inside the operation it was to stop in
    if (ended) {
      expect(stopIn).toBeUndefined()
      break
    }
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    await waitFor(() => ended || !waits())
  }
  off()
  expect(await waitFor(() => t.status().job === undefined)).toBe(true)
  return result
}

const check = (t: T, args: object) => t.run('run.job.check', { planId: t.planId, ...args }, ui)

/** Refused until the piece is named; the message names the input. */
const expectAsked = (r: AppResult<unknown>) => {
  const e = expectErrCode(r, 'run.state')
  expect(e.issues[0]).toMatchObject({ path: ['piece'], rule: 'pieceUnknown' })
  expect(e.message).toContain('pass piece "same"')
  return e
}

/** The record's statuses; an operation cut in passes is done when all its passes are. */
const statuses = (t: T) => {
  const entries = t.status().operationRecord!.operations
  return [...new Set(entries.map((o) => o.id))].map((id) => {
    const own = entries.filter((o) => o.id === id).map((o) => o.status)
    return own.every((x) => x === 'done')
      ? 'done'
      : own.some((x) => x === 'stopped' || x === 'completedStopped')
        ? 'stopped'
        : 'pending'
  })
}

describe.each(['virtual', 'serial'] as const)('the same piece or a new one: %s', (target) => {
  // over the heavy tag's 60 s: the serial run at 20× cuts the facing's two passes (DF988)
  it(
    'after a stop in the second operation: from it, and at its stop line',
    { timeout: 150_000 },
    async () => {
      // the pocket's last pass is short: at 50× it can run between two status reports (200 ms)
      const t = await facedPocket(20)
      const s = t.s.plan(t.planId).setups.at(-1)!
      const [facing, pocket] = s.operations.map((o) => o.id)
      await connect(t, target)
      // the first start has no record: nothing is asked, nor of the stop from the beginning
      expectOk(await check(t, {}))
      await start(t, {}, pocket)
      const record = t.status().operationRecord!
      expect(statuses(t)).toEqual(['done', 'stopped'])
      expect(record.endedAt).toBeDefined()
      expectOk(await check(t, {}))

      // Start at / Resume from
      const from = { from: pocket }
      const asked = expectAsked(await check(t, from))
      expect(asked.issues[0]!.params).toMatchObject({ finished: 'Facing 1', at: record.endedAt })
      expectAsked(await start(t, from))
      const advice = expectErrCode(await check(t, { ...from, piece: 'new' }), 'plan.check')
      expect(advice.message).toContain('start at Facing 1')
      // the pre-flight names the cause by it
      expect(advice.issues[0]?.params).toMatchObject({ after: 'Facing 1' })
      expectErrCode(await start(t, { ...from, piece: 'new' }), 'plan.check')
      expectOk(await check(t, { ...from, piece: 'same' }))

      // a start at the stop line
      const { program } = expectOk(await check(t, { program: true })) as {
        program: { points: ResumePoint[] }
      }
      const entry = record.operations.find((o) => o.stopLine !== undefined)!
      const line = { fromLine: stopResumePoint(program.points, entry)!.line }
      const own = record.operations.find((o) => o.id === pocket)!
      expect(line.fromLine).toBeGreaterThan(program.points.find((p) => p.line >= own.first!)!.line)
      expectAsked(await check(t, line))
      expectAsked(await start(t, line))
      const refused = expectErrCode(await check(t, { ...line, piece: 'new' }), 'plan.check')
      expect(refused.issues[0]?.rule).toBe('earlierUnfinished')
      expect(refused.message).toContain('start at Facing 1')
      expectErrCode(await start(t, { ...line, piece: 'new' }), 'plan.check')
      expectOk(await check(t, { ...line, piece: 'same' }))

      // none of the refused starts touched the record
      expect(t.status().operationRecord).toEqual(record)

      // a duplicate of the plan inherits the proof, and the question
      if (target === 'virtual') await finalize(t, t.planId)
      const copy = expectOk(await t.run('plan.duplicate', { planId: t.planId }, ui)) as {
        planId: string
      }
      await finalize(t, copy.planId)
      const inCopy = { planId: copy.planId, setupId: s.id, from: pocket }
      expectAsked(await check(t, inCopy))
      expectErrCode(await check(t, { ...inCopy, piece: 'new' }), 'plan.check')
      expectOk(await check(t, { ...inCopy, piece: 'same' }))

      // same piece: runs, and the record carries the facing on
      expectOk((await start(t, { ...from, piece: 'same' })) as never)
      expect(statuses(t)).toEqual(['done', 'done'])
      expect(t.status().operationRecord!.operations[0]).toMatchObject({
        id: facing,
        jobId: record.jobId,
      })
    },
  )
})

describe('the same piece or a new one', () => {
  it('a new piece begins a new record; nothing of the old one is carried on', async () => {
    const t = await twoPockets()
    const s = t.s.plan(t.planId).setups.at(-1)!
    const [first, second] = s.operations.map((o) => o.id)
    await connect(t, 'virtual')
    await start(t, {}, second)
    const old = t.status().operationRecord!
    expect(statuses(t)).toEqual(['done', 'stopped'])
    expect(t.status().lastRun?.finished).toEqual([first])
    expectAsked(await start(t, { from: second }))
    expect(t.status().operationRecord).toEqual(old)

    expectOk((await start(t, { from: second, piece: 'new' })) as never)
    const record = t.status().operationRecord!
    expect(record.stands).toBeUndefined()
    expect(statuses(t).filter((x) => x === 'done')).toHaveLength(1)
    // nor into the already-cut offer
    expect(t.status().lastRun?.finished).toEqual([second])
    // the first pocket is not proven by it
    expect(record.operations.some((o) => o.id === first && o.status === 'done')).toBe(false)
  })

  it('a stop line in the first operation: nothing is finished, the cut itself is continued', async () => {
    const t = await setup({
      region2d: true,
      part: async (s) => {
        for (const x of ['20', '40', '60', '80'])
          await s.run('design.hole.add', {
            partId: s.partId,
            center: [x, '30'],
            diameter: '6',
          })
      },
    })
    const id = t.s.plan(t.planId).setups.at(-1)!.operations[0]!.id
    // a drill has no calculator speed
    await connect(t, 'virtual', { spindleSpeed: '3000', feedRate: '300', plungeRate: '300' })
    await start(t, {}, id, 0)
    const { program } = expectOk(await check(t, { program: true })) as {
      program: { points: ResumePoint[] }
    }
    const [entry] = t.status().operationRecord!.operations
    const fromLine = stopResumePoint(program.points, entry!)!.line
    expect(fromLine).toBeGreaterThan(program.points.find((p) => p.line >= entry!.first!)!.line)
    const asked = expectAsked(await check(t, { fromLine }))
    expect(asked.issues[0]!.params).toMatchObject({ finished: '', stopped: entry!.label })
    const refused = expectErrCode(await check(t, { fromLine, piece: 'new' }), 'plan.check')
    expect(refused.message).toMatch(/start at .* instead of a line/)
    expectOk(await check(t, { fromLine, piece: 'same' }))
    // from the operation itself nothing is counted on
    expectOk(await check(t, { from: id }))
  })

  it('at a level that stays down (DF699 CM4): asked, and refused on a new piece', async () => {
    const t = await facedPocket()
    const pocket = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
    await connect(t, 'virtual')
    await start(t, {}, pocket)
    const { program } = expectOk(await check(t, { program: true })) as {
      program: { points: ResumePoint[]; lines: string[] }
    }
    const own = t.status().operationRecord!.operations.find((o) => o.id === pocket)!
    const scan = scanProgram(program.lines)
    // the pocket's levels under its first: the point starts below the faced top (Z -1)
    const down = program.points.filter(
      (p) => p.line > own.first! && p.line <= own.last! && (scan[p.line - 1]!.start[2] ?? 0) < -1.1,
    )
    expect(down.length).toBeGreaterThan(0)
    for (const { line } of down) {
      const asked = expectAsked(await check(t, { fromLine: line }))
      expect(asked.issues[0]!.params).toMatchObject({ finished: 'Facing 1' })
      const refused = expectErrCode(await check(t, { fromLine: line, piece: 'new' }), 'plan.check')
      expect(refused.issues[0]?.rule).toBe('earlierUnfinished')
      const { resume } = expectOk(await check(t, { fromLine: line, piece: 'same' })) as {
        resume: { findings: { rule: string }[] }
      }
      expect(resume.findings.map((f) => f.rule)).not.toContain('ramp')
    }
  })

  it('near where it stopped (DF1222): named by the check, and the pocket ends from there', async () => {
    const t = await facedPocket(10)
    const pocket = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
    await connect(t, 'virtual')
    type Checked = {
      program: { points: ResumePoint[]; near?: { line: number; pass: number; programHash: string } }
    }
    const read = async (args: object = {}) =>
      (expectOk(await check(t, { program: true, ...args })) as Checked).program
    // nothing ran yet
    expect((await read()).near).toBeUndefined()
    await start(t, {}, pocket, 0)
    const record = t.status().operationRecord!
    const entry = record.operations.find((o) => o.stopLine !== undefined)!
    const { near, points } = await read()
    expect(near).toMatchObject({ programHash: record.programHash })
    expect(near!.line).toBeLessThan(entry.stopLine!)
    expect(near!.line).toBeGreaterThan(near!.pass)
    expect(near!.pass).toBe(points.filter((p) => p.line <= entry.stopLine!).at(-1)!.line)
    // no gate is easier: the piece is asked, a new one is refused
    const at = { fromLine: near!.line, programHash: near!.programHash }
    expectAsked(await check(t, { fromLine: near!.line }))
    expectErrCode(await check(t, { fromLine: near!.line, piece: 'new' }), 'plan.check')
    expectOk((await start(t, { ...at, piece: 'same' })) as never)
    expect(statuses(t)).toEqual(['done', 'done'])
    // a run to its end has no stop
    expect((await read()).near).toBeUndefined()
  })

  it('a pocket with another between its passes (DF1225): from every stop, near it', async () => {
    const t = await setup({
      region2d: true,
      part: async (s) => {
        const pocket = (length: string, width: string, depth: string) =>
          s.run('design.pocket.add', {
            partId: s.partId,
            shape: { kind: 'rectangle', center: ['50', '30'], length, width },
            depth,
          })
        await pocket('30', '30', '8')
        await pocket('56', '44', '4')
      },
    })
    const plan = () => t.d.doc.plans[t.planId]!.setups.at(-1)!
    const [one, two] = plan().operations.map((o) => o.id)
    const passOrder = [`${one}.clear`, `${two}.clear`, `${two}.walls`, `${one}.walls`]
    expectOk(
      await t.run(
        'plan.setup.update',
        { planId: t.planId, setupId: plan().id, passOrder } as never,
        ui,
      ),
    )
    expect(plan().passes.map((p) => p.id)).toEqual(passOrder)
    await connect(t, 'virtual')
    type Read = { program: { near?: { line: number }; points: ResumePoint[] } }
    // near the stop, or where its pass starts when it had only begun
    const near = async () => {
      const { program } = expectOk(await check(t, { program: true })) as Read
      const { operations, programHash } = t.status().operationRecord!
      const entry = operations.find((o) => o.stopLine !== undefined)!
      const { line } = program.near ?? stopResumePoint(program.points, entry)!
      return { fromLine: line, programHash }
    }
    // in the roughing of the first, in the pocket between, in the walls of the first
    await start(t, {}, one, 0)
    const { fromLine: first } = await near()
    expectOk(await check(t, { fromLine: first, piece: 'same' }))
    await start(t, { ...(await near()), piece: 'same' }, two, 0)
    const between = await near()
    expectOk(await check(t, { fromLine: between.fromLine, piece: 'same' }))
    expectErrCode(await check(t, { fromLine: between.fromLine, piece: 'new' }), 'plan.check')
    await start(t, { ...between, piece: 'same' }, one)
    expectOk((await start(t, { ...(await near()), piece: 'same' })) as never)
    expect(statuses(t)).toEqual(['done', 'done'])
  })

  it('no near point once the plan changed (DF1222)', async () => {
    const t = await facedPocket(10)
    const pocket = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
    await connect(t, 'virtual')
    await start(t, {}, pocket, 0)
    const near = async () =>
      (expectOk(await check(t, { program: true })) as { program: { near?: object } }).program.near
    expect(await near()).toBeDefined()
    expectOk(
      await t.run(
        'plan.operation.update',
        {
          planId: t.planId,
          planOperationId: pocket,
          passes: [{ feeds: { overrides: { feedRate: '321' } } }],
        },
        ui,
      ),
    )
    expect(await near()).toBeUndefined()
  })

  it('a new piece refused by the start leaves the old record', async () => {
    let moved = false
    const t = await twoPockets(false, () => moved)
    const second = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
    await connect(t, 'virtual')
    await start(t, {}, second)
    const old = t.status().operationRecord
    const last = t.status().lastRun!
    const program = t.client.program(last.jobId)
    expect(program).toBeDefined()
    // the host refuses the start: another work zero than the one it was checked with
    moved = true
    expectErrCode(await start(t, { from: second, piece: 'new' }), 'run.state')
    expect(t.status().operationRecord).toEqual(old)
    expect(t.status().lastRun).toEqual(last)
    // DF1649: with its program, for the gCode panel
    expect(t.client.program(last.jobId)).toBe(program)
  })

  it('the next setup counts on the one before it', async () => {
    const t = await twoPockets(true)
    const [bottom, top] = t.s.plan(t.planId).setups
    await connect(t, 'virtual')
    expectOk((await start(t, { setupId: bottom!.id })) as never)
    expectAsked(await check(t, { setupId: top!.id }))
    expectAsked(await start(t, { setupId: top!.id }))
    expectOk(await check(t, { setupId: top!.id, piece: 'new' }))
    await start(t, { setupId: top!.id, piece: 'same' }, top!.operations[0]!.id)
    expect(t.status().operationRecord!.stands?.map((x) => x.operationId)).toEqual(
      bottom!.operations.map((o) => o.id),
    )
    // setup 2 again after a stop, now on a new piece: setup 1 is not carried on
    expectAsked(await check(t, { setupId: top!.id }))
    expectOk((await start(t, { setupId: top!.id, piece: 'new' })) as never)
    expect(t.status().operationRecord!.stands).toBeUndefined()
    expectOk(await check(t, { setupId: top!.id }))
  })

  it('after a crash: the record from the journal asks too', async () => {
    const t = await facedPocket()
    const s = t.s.plan(t.planId).setups.at(-1)!
    const pocket = s.operations[1]!.id
    await connect(t, 'virtual')
    await start(t, {}, pocket)
    // the journal as the crash left it: still running, no end written
    const { endedAt: _end, ...operations } = t.status().operationRecord!
    const journal = {
      ...t.client.runRecord()!,
      state: 'interrupted' as const,
      reason: 'appCrashed' as const,
      operations,
    }
    const restored = launchRecord({ journal })!
    expect(restored.operations?.endedAt).toBe(journal.updatedAt)

    // a fresh launch: the app has nothing but the journal
    Object.assign(t.client, {
      lastRun: undefined,
      record: undefined,
      opRecord: undefined,
      ledgers: { serial: NO_CUTS, virtual: NO_CUTS },
    })
    expect(t.status().operationRecord).toBeUndefined()
    t.client.restoreLaunch(restored)
    expect(statuses(t)).toEqual(['done', 'stopped'])
    expectAsked(await check(t, { from: pocket }))
    expectErrCode(await check(t, { from: pocket, piece: 'new' }), 'plan.check')
    expectOk((await start(t, { from: pocket, piece: 'same' })) as never)
    expect(statuses(t)).toEqual(['done', 'done'])
  })
})

// docs/modes/run-operations.md#start-anyway-hardening-df1186
describe('starting past operations after a restart (DF1186)', () => {
  /** A fresh launch: the app has nothing but the journal of the run the operator stopped. */
  const relaunch = (t: T) => {
    const journal = {
      ...t.client.runRecord()!,
      state: 'stopped' as const,
      operations: t.status().operationRecord!,
    }
    forget(t)
    return launchRecord({ journal })
  }
  const forget = (t: T) =>
    Object.assign(t.client, {
      lastRun: undefined,
      record: undefined,
      opRecord: undefined,
      ledgers: { serial: NO_CUTS, virtual: NO_CUTS },
    })
  /** The second operation's first line in the whole program. */
  const secondLine = async (t: T) => {
    const v = expectOk(await check(t, { program: true, piece: 'same' })) as {
      program: { points: ResumePoint[]; operations?: unknown }
    }
    return v.program.points.filter((p) => p.kind === 'operation').at(-1)!.line
  }

  it('a stopped run’s finished operations still count after the app was closed', async () => {
    const t = await facedPocket()
    const pocket = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
    await connect(t, 'virtual')
    await start(t, {}, pocket)
    const launched = relaunch(t)
    const fromLine = await secondLine(t)
    // nothing known: refused, as the user met it
    expectErrCode(await check(t, { fromLine }), 'plan.check')
    t.client.restoreLaunch(launched!)
    // alpha UXR12: resumed from as before the app was closed
    expect(t.status().lastRun).toMatchObject({ outcome: 'stopped', planOperationId: pocket })
    expect(statuses(t)).toEqual(['done', 'stopped'])
    expectAsked(await check(t, { fromLine }))
    expectOk(await check(t, { fromLine, piece: 'same' }))
    expectOk((await start(t, { fromLine, piece: 'same' })) as never)
    expect(statuses(t)).toEqual(['done', 'done'])
  })

  // docs/modes/run-operations.md#the-toolpath-that-ran-hardening-df1121
  it('restarted: as another version of the app cut it, refused until said to be cut; as it was before the record knew, proven (DF1121)', async () => {
    const t = await facedPocket()
    const [facing, pocket] = t.s
      .plan(t.planId)
      .setups.at(-1)!
      .operations.map((o) => o.id)
    await connect(t, 'virtual')
    await start(t, {}, pocket)
    const launched = relaunch(t)!
    const { operations } = launched.operations!
    expect(operations.every((e) => e.moves !== undefined)).toBe(true)
    type Entries = typeof operations
    const restore = (entries: Entries) => {
      forget(t)
      t.client.restoreLaunch({
        ...launched,
        operations: { ...launched.operations!, operations: entries },
      })
    }
    const at = { from: pocket, piece: 'same' }
    restore(operations)
    expectOk(await check(t, at))
    restore(operations.map(({ moves: _, ...e }) => e))
    expectOk(await check(t, at))

    restore(
      operations.map((e) =>
        e.id === facing ? { ...e, moves: { ...e.moves!, path: 'another', served: 'another' } } : e,
      ),
    )
    const e = expectErrCode(await check(t, at), 'plan.check')
    expect(e.message).toContain('start at Facing 1')
    expect(e.message).toContain('The last run cut Facing 1 by the toolpath of an earlier version')
    expect(e.issues[0]).toMatchObject({ rule: 'earlierUnfinished', params: { after: 'Facing 1' } })
    expectErrCode(await start(t, at), 'plan.check')
    // the record is as it was, and the operator can say it is cut: kept without a toolpath
    expect(statuses(t)).toEqual(['done', 'stopped'])
    expectOk(await check(t, { ...at, piece: 'cut' }))
    await start(t, { ...at, piece: 'cut' }, pocket)
    const { stands } = t.status().operationRecord!
    expect(stands?.map((s) => [s.operationId, s.moves])).toEqual([[facing, undefined]])
    expectOk(await check(t, at))
  })

  it('an allowed start past one another version cut says so (DF1121)', async () => {
    const t = await twoPockets()
    const [first, second] = t.s
      .plan(t.planId)
      .setups.at(-1)!
      .operations.map((o) => o.id)
    await connect(t, 'virtual')
    await start(t, {}, second)
    const launched = relaunch(t)!
    t.client.restoreLaunch({
      ...launched,
      operations: {
        ...launched.operations!,
        operations: launched.operations!.operations.map((e) => ({
          ...e,
          moves: { ...e.moves!, path: 'another' },
        })),
      },
    })
    const said = async (args: object) =>
      (
        expectOk(await check(t, args)) as { warnings?: { rule: string; planOperationId: string }[] }
      ).warnings
        ?.filter((w) => w.rule === 'cutChanged')
        .map((w) => w.planOperationId) ?? []
    expect(await said({ from: second })).toEqual([first])
    expect(await said({ from: second, piece: 'cut' })).toEqual([])
    // it cuts them all again
    expect(await said({})).toEqual([])
  })

  it('“cut” starts where nothing is known, at a line and at the operation, as planned', async () => {
    const t = await facedPocket()
    const [facing, pocket] = t.s.plan(t.planId).setups.at(-1)!.operations
    await connect(t, 'virtual')
    const fromLine = await secondLine(t)
    expectErrCode(await check(t, { fromLine }), 'plan.check')
    expectErrCode(await start(t, { fromLine }), 'plan.check')
    expectErrCode(await check(t, { from: pocket!.id }), 'plan.check')
    expectOk(await check(t, { from: pocket!.id, piece: 'cut' }))
    expectOk(await check(t, { fromLine, piece: 'cut' }))
    await start(t, { fromLine, piece: 'cut' }, pocket!.id)
    // the operator's word is kept as proof for the next start of this piece, of what was before it only
    const { stands } = t.status().operationRecord!
    expect(stands?.map((s) => s.operationId)).toEqual([facing!.id])
    expectAsked(await check(t, { from: pocket!.id }))
    expectOk(await check(t, { from: pocket!.id, piece: 'same' }))
    // a new piece is another matter
    expectErrCode(await check(t, { from: pocket!.id, piece: 'new' }), 'plan.check')
  })
})

// DF703: docs/modes/cut-state.md#implementation-c2
describe('the finished operations of the run before, for the already-cut offer', () => {
  const marks = (t: T) =>
    runCutMarks(
      t.status().lastRun,
      t.d.doc.plans[t.planId],
      t.d.doc.parts[t.s.partId]!,
      t.status().operationRecord,
      false,
    )
  const close = async (t: T) => {
    expectOk(await t.run('run.connection.close', {}, ui))
    expect(await waitFor(() => t.status().connection.state === 'closed')).toBe(true)
  }
  const operations = (t: T) => {
    const ops = t.s.plan(t.planId).setups.at(-1)!.operations
    return { first: ops[0]!, second: ops[1]! }
  }

  it('a simulation, then the real machine part-way: only what the real run cut is offered', async () => {
    const t = await twoPockets()
    await connect(t, 'virtual')
    const { first, second } = operations(t)
    await start(t, {}, second.id)
    expect(t.status().lastRun?.finished).toEqual([first.id])
    await close(t)
    await connect(t, 'serial')
    expectOk((await start(t, { from: second.id, piece: 'same' })) as never)
    expect(t.status().lastRun).toMatchObject({ real: true, finished: [second.id] })
    expect(marks(t)).toMatchObject({ kind: 'offer', units: second.designOperationIds })
  })

  it('the real machine, then a simulation, then the real machine: nothing passes through', async () => {
    const t = await twoPockets()
    await connect(t, 'serial')
    const { first, second } = operations(t)
    await start(t, {}, second.id)
    expect(t.status().lastRun).toMatchObject({ real: true, finished: [first.id] })
    await close(t)
    expectOk(await t.open({ prepare: true, timeScale: 50 }))
    expectOk((await start(t, { from: second.id })) as never)
    expect(t.status().lastRun?.finished).toEqual([second.id])
    expect(marks(t)).toEqual({ kind: 'none', reason: 'notReal' })
  })

  it('the real machine reconnected: the resume still carries what the run before finished', async () => {
    const t = await twoPockets()
    await connect(t, 'serial')
    const { first, second } = operations(t)
    await start(t, {}, second.id)
    await close(t)
    await reopen(t)
    expectOk((await start(t, { from: second.id, piece: 'same' })) as never)
    expect(t.status().lastRun?.finished).toEqual([first.id, second.id])
    expect(marks(t)).toMatchObject({
      units: [...first.designOperationIds, ...second.designOperationIds],
    })
  })

  it('passes marked as cut (DF1238): a new piece is refused until they are cleared', async () => {
    const t = await twoPockets(true)
    const [one, two] = t.s.plan(t.planId).setups
    await connect(t, 'virtual')
    const op = one!.operations[0]!.id
    const mark = async (setup: number) => {
      const s = t.s.plan(t.planId).setups[setup]!
      const o = s.operations[0]!.id
      const passes = s.passes
        .filter((p) => p.enabled && p.targets.some((x) => x.op === o))
        .map((p) => ({ id: p.id, cut: true }))
      const args = { planId: t.planId, planOperationId: o, passes }
      expectOk(await t.run('plan.operation.update', args, ui))
    }
    await mark(1)
    // the later setup's marks concern only its own start
    expectOk(await check(t, { setupId: one!.id, piece: 'new' }))
    await mark(0)
    for (const setupId of [one!.id, two!.id]) {
      const args = { setupId, piece: 'new' }
      for (const r of [await check(t, args), await start(t, args)]) {
        const e = expectErrCode(r, 'plan.check')
        expect(e.issues[0]).toMatchObject({ path: ['piece'], rule: 'cutPassNewPiece' })
        expect(e.message).toContain('plan.cutMarks.clear')
      }
    }
    expect(t.status().operationRecord).toBeUndefined()
    expectOk(await t.run('plan.cutMarks.clear', { planId: t.planId }, ui))
    expectOk(await check(t, { setupId: one!.id, piece: 'new' }))
    expectOk((await start(t, { setupId: one!.id, piece: 'new' })) as never)
    expect(t.status().operationRecord!.operations.some((o) => o.id === op)).toBe(true)
  })

  it('a design mark (UXR2, DF1242): every start names it and is refused until it is answered', async () => {
    const t = await twoPockets()
    const s = t.s.plan(t.planId).setups.at(-1)!
    const first = s.operations[0]!.designOperationIds
    const args = { partId: t.s.partId, alreadyCut: first }
    expectOk(await t.run('design.part.update', args, ui))
    expectOk(await t.run('project.apply', {}, ui))
    expectOk(await t.open({ prepare: true, timeScale: 50 }))
    const { program, markedCut } = expectOk(await check(t, { piece: 'new', program: true })) as {
      program: { points: ResumePoint[] }
      markedCut?: string[]
    }
    expect(markedCut).toEqual(['Pocket 1'])
    for (const piece of [undefined, 'same', 'new'] as const) {
      const e = expectErrCode(await start(t, { ...(piece && { piece }) }), 'run.state')
      expect(e.issues[0]).toMatchObject({ path: ['markedCut'], rule: 'markedCutUnknown' })
      expect(e.message).toContain('Pocket 1')
    }
    expect(t.status().operationRecord).toBeUndefined()
    const named = program.points.flatMap((p) => (p.label === undefined ? [] : [p.label]))
    expect(named.length).toBeGreaterThan(0)
    expect(named.filter((label) => !label.startsWith('Pocket 2'))).toEqual([])
    // the answer; an air pass cuts nothing and asks nothing
    expectOk(await check(t, { airPass: {} }))
    expectOk((await start(t, { piece: 'new', markedCut: true })) as never)
  })

  it('a design mark in a later setup asks nothing before that setup (UXR2)', async () => {
    const t = await twoPockets(true)
    const [one, two] = t.s.plan(t.planId).setups
    const last = two!.operations[0]!.designOperationIds
    expectOk(await t.run('design.part.update', { partId: t.s.partId, alreadyCut: last }, ui))
    expectOk(await t.run('project.apply', {}, ui))
    expectOk(await t.open({ prepare: true, timeScale: 50 }))
    const first = expectOk(await check(t, { setupId: one!.id })) as { markedCut?: string[] }
    expect(first.markedCut).toBeUndefined()
    expectOk((await start(t, { setupId: one!.id })) as never)
  })
})

describe('a start in stock nobody said is cut (SF6)', () => {
  /** The pass starts inside the second pocket: its own cuts lie before them. */
  const inside = async (t: T) => {
    const { program } = expectOk(await check(t, { program: true })) as {
      program: { points: ResumePoint[]; lines: string[] }
    }
    const second = program.points.filter((p) => p.kind === 'operation').at(-1)!.line
    const scan = scanProgram(program.lines)
    // its last cut: past every level's first
    const cut = scan.findLast((l) => l.motion === 'feed' && (l.end[2] ?? 0) < -0.5)!.line
    return { second, cut }
  }

  for (const target of ['virtual', 'serial'] as const)
    it(`without a record: asked, and it says what is there (${target})`, async () => {
      const t = await twoPockets()
      await connect(t, target)
      const { second, cut } = await inside(t)
      const said = expectOk(await check(t, { fromLine: cut })) as { uncut?: object }
      expect(said.uncut).toMatchObject({ to: cut - 1, z: -4 })
      const refused = expectErrCode(await start(t, { fromLine: cut }), 'run.state')
      expect(refused.issues[0]).toMatchObject({ rule: 'uncutUnknown', path: ['fromLine'] })
      expect(refused.message).toMatch(/Pocket 2, lines \d+ to \d+, is not known to be cut.* Z -4 /)
      expect(t.status().job).toBeUndefined()
      // nothing of the operation lies before its own start
      expect(expectOk(await check(t, { fromLine: second, piece: 'same' }))).not.toHaveProperty(
        'uncut',
      )
      // the operator's word
      expect(expectOk(await check(t, { fromLine: cut, piece: 'cut' }))).not.toHaveProperty('uncut')
      expectOk(await start(t, { fromLine: cut, piece: 'cut' }))
    })

  it('past the stop line of the last run: asked too, "same" is not enough', async () => {
    const t = await twoPockets()
    const first = t.s.plan(t.planId).setups.at(-1)!.operations[0]!.id
    await connect(t, 'virtual')
    await start(t, {}, first, 0)
    const entry = t.status().operationRecord!.operations.find((o) => o.stopLine !== undefined)!
    // where it stopped: the record shows the cuts
    const at = { fromLine: entry.stopLine!, piece: 'same' }
    expect(expectOk(await check(t, at))).not.toHaveProperty('uncut')
    const { program } = expectOk(await check(t, { program: true })) as {
      program: { lines: string[] }
    }
    const later = scanProgram(program.lines).findLast(
      (l) => l.line <= entry.last! && l.motion === 'feed' && (l.end[2] ?? 0) < -0.5,
    )!.line
    expect(later).toBeGreaterThan(entry.stopLine!)
    const past = { fromLine: later, piece: 'same' }
    expect(expectOk(await check(t, past))).toHaveProperty('uncut')
    expect(expectErrCode(await start(t, past), 'run.state').issues[0]?.rule).toBe('uncutUnknown')
  })

  it('a file: asked by its own operations, not at their start, nor where it stopped', async () => {
    const file = '/files/fusion-grbl.nc'
    const text = fs.readFileSync(new URL('./__fixtures__/fusion-grbl.nc', import.meta.url), 'utf8')
    const t = await setup({ files: new Map([[file, text]]) })
    expectOk(await t.open({ prepare: true, timeScale: 50 }))
    const scan = scanProgram(prepareGcodeFile(text).lines)
    const starts = resumePoints(scan).filter((p) => p.kind === 'operation')
    const at = (fromLine: number, more = {}) =>
      t.run('run.job.check', { file, fromLine, ...more }, ui)
    for (const { line } of starts) expect(expectOk(await at(line))).not.toHaveProperty('uncut')
    const cut = scan.findLast((l) => l.motion === 'feed' && (l.end[2] ?? 0) < -0.5)!.line
    expect(expectOk(await at(cut))).toMatchObject({
      uncut: { operation: expect.stringMatching(/\w/), to: cut - 1 },
    })
    expect(expectOk(await at(cut, { piece: 'cut' }))).not.toHaveProperty('uncut')
    const { jobId } = expectOk(await t.run('run.job.start', { file, fromLine: cut }, ui)) as {
      jobId: string
    }
    const refused = expectErrCode(await t.d.job(jobId).unwrap().result, 'run.state')
    expect(refused.issues[0]?.rule).toBe('uncutUnknown')
  })
})
