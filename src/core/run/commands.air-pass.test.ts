// @module-tag heavy
// The air pass through the run commands (docs/modes/run-air-pass.md#no-trace, #checks, #refused):
// it leaves nothing that says material was removed, offers nothing to resume, never starts the
// spindle, and the cut after it is complete. On a virtual and a real-type (loopback) connection.
import { afterEach, describe, expect, it } from 'vitest'
import type { AppResult } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { readGcode } from '../post/air-pass.fixture'
import { agent, closeClients, ui, waitFor } from './commands.fixture'
import {
  AIR,
  begin,
  check,
  connect,
  finish,
  home,
  kept,
  moving,
  part,
  PATH,
  run,
  stopInPocket,
  waits,
  type T,
} from './commands.run.fixture'
import { launchRecord } from './launch'

afterEach(closeClients)

/** Everything that says what was cut. */
const traces = (t: T) => {
  const s = t.status()
  return structuredClone({
    lastRun: s.lastRun,
    operationRecord: s.operationRecord,
    record: t.client.runRecord(),
    removed: s.simulation?.removedVolume,
    plan: t.s.d.doc.plans[t.planId],
  })
}

describe.each(['virtual', 'serial'] as const)('an air pass cuts nothing: %s', (target) => {
  it('on a plan never run it leaves no last run, record, journal or cut stock', async () => {
    const k = kept()
    const t = await part(k)
    await connect(t, target)
    const before = traces(t)
    expect(before.lastRun).toBeUndefined()
    const r = await begin(t, AIR)
    expect(await moving(t)).toBe(true)
    // while it runs the status says what it is; no record is made
    expect(t.status().job).toMatchObject({ airPass: { gap: 2 }, plan: { planId: t.planId } })
    expect(t.status().operationRecord).toBeUndefined()
    const out = expectOk(await finish(t, r)) as Record<string, unknown>
    expect(out).toMatchObject({ airPass: true, planId: t.planId })
    expect(out).not.toHaveProperty('next')
    expect(traces(t)).toEqual(before)
    expect(k.journal).toEqual([])
    expect(k.programs).toEqual([])
    expect(k.awake).toEqual(target === 'serial' ? [true, false] : [])

    // DF691: the pocket still counts on an uncut facing: a start at it is refused …
    const pocket = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
    for (const piece of [{}, { piece: 'same' }])
      expectErrCode(await check(t, { from: pocket, ...piece }), 'plan.check')
    const refused = await begin(t, { from: pocket, piece: 'same' })
    expectErrCode(await refused.result, 'plan.check')
    // … and possible once a cut finished it
    await stopInPocket(t)
    expectOk(await check(t, { from: pocket, piece: 'same' }))
  })

  it('after a stopped cut it changes none of its records and does not become its end', async () => {
    const k = kept()
    const t = await part(k)
    const ops = t.s
      .plan(t.planId)
      .setups.at(-1)!
      .operations.map((o) => o.id)
    await connect(t, target)
    const cut = await stopInPocket(t)
    const before = traces(t)
    expect(before.lastRun).toMatchObject({ outcome: 'stopped', jobId: cut.jobId })
    expect(before.operationRecord!.operations[0]).toMatchObject({ status: 'done' })
    const written = k.journal.length
    const saved = k.programs.length

    // DF694: the cut's start at the pocket asks for the piece, the air pass of the whole does not
    expectErrCode(await check(t, { from: ops[1] }), 'run.state')
    expectOk(await check(t, AIR))

    // to the end, then stopped in the middle
    expectOk(await run(t, AIR))
    expect(traces(t)).toEqual(before)
    const air = await begin(t, AIR)
    expect(await moving(t)).toBe(true)
    expect(traces(t).operationRecord).toEqual(before.operationRecord)
    expectOk(await t.run('job.abort', { jobId: air.jobId }, ui))
    expectErrCode(await air.result, 'op.aborted')
    await waitFor(() => t.status().job === undefined)
    expect(traces(t)).toEqual(before)
    expect(k.journal).toHaveLength(written)
    expect(k.programs).toHaveLength(saved)
    // the gCode panel's last program is the cut's again
    expect(t.client.program(cut.jobId)).toBeDefined()
    expect(t.client.program(air.jobId)).toBeUndefined()
    // "The machine lost power" now is not that cut's: no interruption appears on it
    expectOk(await t.client.markMachinePowerLost())
    expect(t.status().lastRun).toEqual(before.lastRun)
    expect(await waitFor(() => !t.status().homed)).toBe(true)
  })
})

describe('interrupted', () => {
  it('a pulled cable during an air pass offers nothing to resume and journals nothing', async () => {
    const k = kept()
    const t = await part(k)
    await connect(t, 'serial')
    const r = await begin(t, AIR)
    expect(await moving(t)).toBe(true)
    t.serial!.opened.at(-1)!.unplug()
    expectErrCode(await r.result, 'machine.connection')
    const s = t.status()
    expect(s.lastRun).toBeUndefined()
    expect(s.operationRecord).toBeUndefined()
    expect(t.client.runRecord()).toBeUndefined()
    expect(k.journal).toEqual([])
    expect(k.awake).toEqual([true, false])
  })

  it('an alarm and an app quit during an air pass leave the record of the cut before it', async () => {
    const k = kept()
    const t = await part(k)
    await connect(t, 'serial')
    expectOk(await run(t))
    const before = traces(t)
    expect(before.lastRun).toMatchObject({ outcome: 'done' })
    const last = k.journal.at(-1)
    const r = await begin(t, AIR)
    expect(await moving(t)).toBe(true)
    expectOk(await t.run('run.machine.reset', {}, ui))
    expect((await r.result).isErr()).toBe(true)
    expect(traces(t)).toEqual(before)
    expectOk(await t.run('run.connection.close', {}, ui))
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    await home(t)
    const quit = await begin(t, AIR)
    expect(await moving(t)).toBe(true)
    await t.client.shutdown()
    expect((await quit.result).isErr()).toBe(true)
    expect(t.status().lastRun).toEqual(before.lastRun)
    expect(k.journal.at(-1)).toEqual(last)
    // the next launch reads that journal: the finished cut, no interruption
    expect(last!.state).toBe('done')
    const launch = launchRecord({ journal: last! } as Parameters<typeof launchRecord>[0])
    expect(launch?.lastRun!.interruption).toBeUndefined()
  })
})

describe('the spindle', () => {
  it('is off from the first line to the last, also when started by hand before; the cut starts it', async () => {
    const t = await part(kept(), false, false, true)
    await connect(t, 'serial')
    expectOk(await t.run('run.machine.spindle', { on: true, rpm: 3000 }, ui))
    expect(t.status().spindle).toBe(3000)
    const trace = t.serial!.opened[0]!.emulator.trace.lines
    const from = trace.length
    const seen = new Set<number>()
    const off = t.client.onStatus((s) => {
      if (s.job !== undefined && s.job.line > 25) seen.add(s.spindle)
    })
    const r = await begin(t, AIR)
    expect(await moving(t)).toBe(true)
    // a hold and its resume, and the Spindle tab: nothing starts it
    expectOk(await t.run('job.pause', { jobId: r.jobId }, ui))
    expect((await t.run('run.machine.spindle', { on: true, rpm: 3000 }, ui)).isErr()).toBe(true)
    // nothing was stopped in this hold, so there is nothing to start again
    expectOk(await t.run('run.machine.holdSpindle', { stop: false }, ui))
    expect(t.status().spindle).toBe(0)
    expectOk(await t.run('job.resume', { jobId: r.jobId }, ui))
    expectOk(await finish(t, r))
    off()
    expect([...seen]).toEqual([0])
    const air = trace.slice(from).map((l) => l.text)
    const read = readGcode(air)
    expect(read.words.some((w) => ['M3', 'M4', 'M7', 'M8', 'G4'].includes(w.word))).toBe(false)
    // off before it moves
    const m5 = read.words.find((w) => w.word === 'M5')!.line
    expect(read.moves[0]!.line).toBeGreaterThan(m5)
    // the cut after it has its spindle: the same program as without the air pass before it
    const at = trace.length
    expectOk(await run(t))
    const cut = trace.slice(at).map((l) => l.text)
    expect(cut.filter((l) => /^M3 ?S3000$/.test(l)).length).toBeGreaterThan(0)
    expect(cut.some((l) => l.startsWith('G4'))).toBe(true)
  })
})

describe('tool changes', () => {
  it('the tool an air pass left in the spindle: the next run waits at its first tool', async () => {
    const t = await part(kept(), true)
    await connect(t, 'virtual')
    const ops = t.s
      .plan(t.planId)
      .setups.at(-1)!
      .operations.map((o) => o.id)
    const r = await begin(t, AIR)
    expect(await waitFor(() => waits(t))).toBe(true)
    const first = t.status().job!.toolChange!.n
    expect(first).toBe(2)
    expect(t.status().toolInSpindle).toEqual({})
    // stopped at the wait: the tool may be out already
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
    await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')
    expect(t.status().toolInSpindle).toEqual({})
    // keepTool is refused whatever the record says
    const keep = await begin(t, { from: ops[0], keepTool: true })
    expect(expectErrCode(await keep.result, 'run.state').issues[0]?.rule).toBe('toolDiffers')
    // the cut, not asking for it, waits at tool 1
    const cut = await begin(t, {})
    expect(await waitFor(() => waits(t) || cut.over())).toBe(true)
    expect(t.status().job?.toolChange?.n).toBe(1)
    expectOk(await finish(t, cut))
    // so does the one after the cut, which left tool 2 in (DF712)
    const again = await begin(t, {})
    expect(await waitFor(() => waits(t) || again.over())).toBe(true)
    expect(t.status().job?.toolChange?.n).toBe(1)
  })

  it('a stopped cut’s record does not vouch for the tool once an air pass changed it', async () => {
    const t = await part(kept(), true)
    await connect(t, 'virtual')
    await stopInPocket(t)
    const pocket = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
    const keep = { from: pocket, keepTool: true, piece: 'same' }
    // the record knows tool 1 is in: kept
    const kept1 = await begin(t, keep)
    // into its operation: the record then names its tool
    const cutting = () => {
      const o = t.status().job?.operation
      return o?.id === pocket && o.phase === 'running' && o.progress > 0.1
    }
    while (!cutting()) {
      expect(await waitFor(() => cutting() || kept1.over() || waits(t))).toBe(true)
      expect(kept1.over()).toBe(false)
      if (!waits(t)) continue
      // the spindle is switched by hand here: its pause, not a wait at the tool
      expect(t.status().job?.phase).toBe('programPause')
      expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
      await waitFor(() => !waits(t))
    }
    expect(kept1.over()).toBe(false)
    expectOk(await t.run('job.abort', { jobId: kept1.jobId }, ui))
    await kept1.result
    await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')
    const left = t.status().operationRecord!.operations.filter((o) => o.id === pocket)
    expect(left.map((o) => o.status)).toContain('stopped')
    // tool 2 goes in during an air pass
    const air = await begin(t, AIR)
    expect(await waitFor(() => t.status().job?.toolChange?.n === 2)).toBe(true)
    expectOk(await t.run('job.abort', { jobId: air.jobId }, ui))
    await air.result
    await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')
    const e = expectErrCode(await (await begin(t, keep)).result, 'run.state')
    expect(e.issues[0]?.rule).toBe('toolDiffers')
  })

  it('Continue refuses a tool zeroed too high for the lifted moves, until it fits', async () => {
    const t = await part(kept(), true)
    await connect(t, 'virtual')
    const r = await begin(t, AIR)
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    const zero = t.status().workZero[2]
    const z = t.status().mpos[2]
    // Z0 at the machine top: the lifted moves would pass it
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, 0] }, ui))
    const e = expectErrCode(await t.run('run.job.continue', {}, ui), 'run.airPass')
    expect(e.issues[0]?.rule).toBe('airPassNoRoom')
    expect(t.status().job?.phase).toBe('toolChange')
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, z - zero] }, ui))
    expectOk(await finish(t, r))
  })
})

describe('what it checks and refuses', () => {
  it('run.job.check tells the lift; the cut keeps its own findings; agents as for a run', async () => {
    const t = await part()
    await connect(t, 'virtual')
    const lines = (r: AppResult<unknown>) =>
      (expectOk(r) as { program: { lines: string[] } }).program.lines
    const cut = lines(await check(t, { program: true }))
    const r = await check(t, { ...AIR, program: true })
    const air = (expectOk(r) as { airPass: { lift: number } }).airPass
    // 4 mm deep in all, 2 mm over the stock
    expect(air).toEqual({
      lift: air.lift,
      defaultLift: air.lift,
      gap: 2,
      low: false,
      // the fixture's zero leaves less than the lift over the clearance height
      lowered: expect.any(Number) as number,
      cut: [],
    })
    expect(air.lift).toBeCloseTo(6, 9)
    const low = (list: string[]) => Math.min(...readGcode(list).moves.flatMap((m) => m.to[2] ?? []))
    expect(low(lines(r)) - low(cut)).toBeCloseTo(air.lift, 6)
    // a low lift is told by the check and confirmed by the start
    expect(expectOk(await check(t, { airPass: { lift: 5 } }))).toMatchObject({
      airPass: { gap: 1, low: true },
    })
    const refused = await begin(t, { airPass: { lift: 5 } })
    expect(expectErrCode(await refused.result, 'run.airPass').issues[0]?.rule).toBe('airPassLow')
    // the same policy as a run: an agent may on the virtual machine
    expectOk(await t.run('run.job.start', { planId: t.planId, ...AIR }, agent))
    expectOk(await t.run('run.machine.reset', {}, ui))
  })

  it('an agent may not start one on a real machine', async () => {
    const t = await part()
    await connect(t, 'serial')
    expectErrCode(
      await t.run('run.job.start', { planId: t.planId, ...AIR }, agent),
      'permission.denied',
    )
  })

  it("the cut's soft limits are told by the air pass and still refuse the cut", async () => {
    const t = await part()
    await connect(t, 'virtual')
    // Z0 2 mm over the bottom of the travel: the cut goes 4 mm down
    const [, , z] = t.status().mpos
    const bottom = -t.client.controllerSettings!['132']!
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, z - (bottom + 2)] }, ui))
    const r = expectOk(await check(t, AIR)) as {
      findings: unknown[]
      airPass: { cut: { rule: string }[] }
    }
    expect(r.findings).toEqual([])
    expect(r.airPass.cut.map((w) => w.rule)).toEqual(['softLimit'])
    expectOk(await run(t, AIR))
    const cut = await begin(t, {})
    expectErrCode(await cut.result, 'run.softLimit')
  })

  it('a move past the travel in X refuses the air pass itself', async () => {
    const t = await part()
    await connect(t, 'virtual')
    // X0 10 mm from the right end: the part is wider
    const [x] = t.status().mpos
    expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [x + 10, 0, 0] }, ui))
    const r = expectOk(await check(t, AIR)) as { findings: { rule: string }[] }
    expect(r.findings.map((f) => f.rule)).toContain('softLimit')
    const at = t.status().mpos
    expectErrCode(await (await begin(t, AIR)).result, 'run.softLimit')
    expect(t.status().mpos).toEqual(at)
  })

  it('no room under the Z top is refused before anything moves', async () => {
    const t = await part()
    await connect(t, 'virtual')
    const [, , z] = t.status().mpos
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, z + 4] }, ui))
    const e = expectErrCode(await check(t, AIR), 'run.airPass')
    expect(e.issues[0]?.rule).toBe('airPassNoRoom')
    expectErrCode(await (await begin(t, AIR)).result, 'run.airPass')
    expect(t.status().mpos[2]).toBe(z)
  })

  it('parts of a program are refused, not ignored', async () => {
    const t = await part()
    await connect(t, 'virtual')
    const op = t.s.plan(t.planId).setups.at(-1)!.operations[0]!.id
    const cases: [object, (string | number)[], string][] = [
      [{ planId: t.planId, from: op }, ['from'], 'airPassWhole'],
      [
        { planId: t.planId, fromLine: 30, untilOperationEnd: true },
        ['untilOperationEnd'],
        'airPassWhole',
      ],
      [
        { file: '/a.nc', fromLine: 30, untilOperationEnd: true },
        ['untilOperationEnd'],
        'airPassWhole',
      ],
      [{ planId: t.planId, airPass: { stockTop: 1 } }, ['airPass', 'stockTop'], 'airPassStockTop'],
    ]
    for (const [args, path, rule] of cases) {
      const e = expectErrCode(
        await t.run('run.job.check', { ...AIR, ...args }, ui),
        'input.malformed',
      )
      expect(e.issues[0]).toMatchObject({ path, rule })
      const { jobId } = expectOk(await t.run('run.job.start', { ...AIR, ...args }, ui)) as {
        jobId: string
      }
      expectErrCode(await t.d.job(jobId).unwrap().result, 'input.malformed')
    }
  })

  it('the setup of a plan with two: no next setup, the simulated stock stays as laid', async () => {
    const t = await part(kept(), false, true)
    await connect(t, 'virtual')
    const [a, b] = t.s.plan(t.planId).setups
    const laid = () => t.status().simulation
    const out = expectOk(await run(t, { setupId: a!.id, ...AIR }))
    expect(out).not.toHaveProperty('next')
    const before = laid()
    expect(before?.removedVolume ?? 0).toBe(0)
    // the cut of the same setup then goes on to the next one
    expect(expectOk(await run(t, { setupId: a!.id }))).toMatchObject({ next: { setupId: b!.id } })
    expect(laid()!.removedVolume).toBeGreaterThan(0)
  })
})

const FILE = '/files/part.nc'
/** Two tools, 3 mm deep, the spindle and coolant on, as another CAM writes it. */
const NC = [
  'G90 G94',
  'G17',
  'G21',
  '(T1 D=6 - flat end mill)',
  'T1 M6',
  'S12000 M3',
  'M8',
  'G0 X10 Y10 Z5',
  ...[-1, -2, -3].flatMap((z) => [`G1 Z${z} F300`, 'G1 X40 F900', 'Y30', 'X10', 'Y10']),
  'G0 Z5',
  '(T2 D=3 - flat end mill)',
  'T2 M6',
  'S10000 M3',
  'G0 X20 Y20 Z5',
  'G1 Z-2 F200',
  'G1 X30 F600',
  'G0 Z5',
  'M30',
]
const withFile = (k = kept(), lines: readonly string[] = NC) =>
  part(k, false, false, true, new Map([[FILE, `${lines.join('\n')}\n`]]))

/** The lowest work Z while a job's line is streamed, and every spindle speed seen. */
const watch = (t: T) => {
  const z: number[] = []
  const spindle = new Set<number>()
  t.client.onStatus((s) => {
    if (s.job === undefined) return
    z.push(s.mpos[2])
    spindle.add(s.spindle)
  })
  return { low: () => Math.min(...z), spindle }
}

describe('files (AP2)', () => {
  it.each(['virtual', 'serial'] as const)(
    'runs the raised file with the spindle off and leaves no trace: %s',
    async (target) => {
      const k = kept()
      const t = await withFile(k)
      await connect(t, target)
      const before = traces(t)
      const zero = t.status().workZero[2]
      const seen = watch(t)
      const r = await begin(t, { file: FILE, ...AIR })
      expect(await moving(t)).toBe(true)
      expect(t.status().job).toMatchObject({ airPass: { lift: 5, gap: 2 }, file: { path: FILE } })
      const shown = t.client.program(r.jobId)!
      for (const l of shown.lifted!) expect(shown.lines[l - 1]).toMatch(/Z/)
      expect(shown.lifted!.length).toBeGreaterThan(4)
      expect(expectOk(await finish(t, r))).toMatchObject({ airPass: true, file: FILE })
      expect(seen.low()).toBeGreaterThanOrEqual(zero + 2 - 1e-6)
      expect([...seen.spindle]).toEqual([0])
      expect(traces(t)).toEqual(before)
      expect(k.journal).toEqual([])
      expect(k.programs).toEqual([])
      // the file itself still cuts: an air pass changes nothing of it
      const cut = watch(t)
      expectOk(await run(t, { file: FILE }))
      expect(cut.low()).toBeLessThan(zero - 2.9)
      expect(t.client.runRecord()).toMatchObject({ state: 'done' })
    },
  )

  it('run.job.check tells the lift over the stock top given; what it streams is raised', async () => {
    const t = await withFile()
    await connect(t, 'virtual')
    const of = async (airPass: object) =>
      expectOk(await check(t, { file: FILE, airPass, program: true })) as {
        findings: unknown[]
        airPass: object
        program: { lines: string[] }
      }
    const r = await of({})
    expect(r.findings).toEqual([])
    expect(r.airPass).toEqual({
      lift: 5,
      defaultLift: 5,
      gap: 2,
      low: false,
      lowered: expect.any(Number) as number,
      stockTop: 0,
      cut: [],
    })
    expect(r.program.lines.some((l) => /M0?[378]\b/.test(l.replace(/\(.*/, '')))).toBe(false)
    expect(await of({ stockTop: 3 })).toMatchObject({ airPass: { lift: 8, gap: 2 } })
    // a low lift: told by the check, confirmed by the start
    expect(await of({ lift: 4 })).toMatchObject({ airPass: { gap: 1, low: true } })
    const low = async (airPass: object) => (await begin(t, { file: FILE, airPass })).result
    expect(expectErrCode(await low({ lift: 4 }), 'run.airPass').issues[0]?.rule).toBe('airPassLow')
    expect(
      expectErrCode(await low({ lift: 1, lowLift: true }), 'run.airPass').issues[0]?.rule,
    ).toBe('airPassTooLow')
  })

  it('the cut’s own soft limits are told and do not block; the raised file’s do', async () => {
    // without a tool change: after one the zero is another
    const t = await withFile(
      kept(),
      NC.filter((l) => !l.endsWith('M6')),
    )
    await connect(t, 'virtual')
    const [x, , z] = t.status().mpos
    const bottom = -t.client.controllerSettings!['132']!
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, z - (bottom + 1)] }, ui))
    const r = expectOk(await check(t, { file: FILE, ...AIR })) as {
      findings: unknown[]
      airPass: { cut: { rule: string }[] }
    }
    expect(r.findings).toEqual([])
    expect(r.airPass.cut.map((f) => f.rule)).toContain('softLimit')
    expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [x + 10, 0, 0] }, ui))
    expectErrCode(await (await begin(t, { file: FILE, ...AIR })).result, 'run.softLimit')
  })

  it('a construct it cannot raise is refused with its line, before anything moves', async () => {
    const t = await withFile(kept(), [
      'G90 G94',
      'G17',
      'G21',
      'S1000 M3',
      'G0 X10 Y10 Z5',
      'G53 G0 Z-120',
      'M30',
    ])
    await connect(t, 'virtual')
    const at = t.status().mpos
    const e = expectErrCode(await check(t, { file: FILE, ...AIR }), 'run.airPass')
    expect(e.issues[0]).toMatchObject({ rule: 'airPassBelow', path: ['file', 6] })
    expectErrCode(await (await begin(t, { file: FILE, ...AIR })).result, 'run.airPass')
    expect(t.status().mpos).toEqual(at)
  })
})

describe('from a line (AP2)', () => {
  /** After the lead-in's wait, before anything moves: a spindle started by hand there stops. */
  const offAfterWait = (lines: readonly string[]) => {
    const after = lines.slice(lines.findIndex((l) => /^M0\b/.test(l)) + 1)
    const codes = after.filter((l) => l.replace(/\([^)]*\)/g, '').trim() !== '')
    expect(codes[0]).toMatch(/^M5 M9\b/)
  }
  /** Z zero this far under the machine top, the tool staying where it is. */
  const zeroUnderTop = async (t: T, under: number) => {
    const values = [0, 0, t.status().mpos[2] + under]
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values }, ui))
  }

  it('a file: the lead-in and the rest stay over the stock, the spindle off, no trace', async () => {
    const k = kept()
    const t = await withFile(k)
    await connect(t, 'serial')
    const file = (
      expectOk(await check(t, { file: FILE, ...AIR, program: true })) as {
        program: { lines: string[] }
      }
    ).program.lines
    const fromLine = file.findIndex((l) => /^G1 Z3\b/.test(l.replace(/Z3\.000/, 'Z3'))) + 1
    expect(fromLine).toBeGreaterThan(5)
    const preview = expectOk(await check(t, { file: FILE, ...AIR, fromLine })) as {
      resume: { fromLine: number; programHash: string }
      airPass: object
    }
    expect(preview.airPass).toMatchObject({ lift: 5, gap: 2 })
    const before = traces(t)
    const zero = t.status().workZero[2]
    const seen = watch(t)
    const { programHash } = preview.resume
    const r = await begin(t, { file: FILE, ...AIR, fromLine, programHash })
    expect(await waitFor(() => waits(t))).toBe(true)
    const shown = t.client.program(r.jobId)!
    for (const l of shown.lifted!) expect(shown.lines[l - 1]).toMatch(/Z/)
    offAfterWait(shown.lines)
    expect(expectOk(await finish(t, r))).toMatchObject({ airPass: true })
    expect(seen.low()).toBeGreaterThanOrEqual(zero + 2 - 1e-6)
    expect([...seen.spindle]).toEqual([0])
    expect(traces(t)).toEqual(before)
    expect(k.journal).toEqual([])
    // the same start as a cut is another program: its hash differs
    const e = await (await begin(t, { file: FILE, fromLine, programHash })).result
    expect(e.isErr()).toBe(true)
  })

  it('a file: Continue checks the moves after the lead-in, not those of the lines skipped', async () => {
    const t = await withFile(kept(), [
      'G90 G94',
      'G17',
      'G21',
      'T1 M6',
      'G0 X10 Y10 Z40',
      'G1 Z-3 F300',
      'G0 Z40',
      'G0 Z5', // the lead-in comes down to the last retract before the line
      'T2 M6',
      'G0 X20 Y20 Z5',
      'G1 Z-2 F300',
      'G0 Z5',
      'M30',
    ])
    await connect(t, 'virtual')
    await zeroUnderTop(t, 60)
    const { program } = expectOk(await check(t, { file: FILE, ...AIR, program: true })) as {
      program: { lines: string[]; points: { line: number }[] }
    }
    const last = program.lines.findIndex((l) => l.includes('X20'))
    const fromLine = last + 1
    const c = expectOk(await check(t, { file: FILE, ...AIR, fromLine })) as {
      resume: { programHash: string }
    }
    const { programHash } = c.resume
    const r = await begin(t, { file: FILE, ...AIR, fromLine, programHash })
    expect(await waitFor(() => waits(t))).toBe(true)
    // no room for this stretch
    await zeroUnderTop(t, 5)
    const e = expectErrCode(await t.run('run.job.continue', {}, ui), 'run.airPass')
    expect(e.issues[0]?.rule).toBe('airPassNoRoom')
    // room for it, though not for the skipped one
    await zeroUnderTop(t, 25)
    expectOk(await finish(t, r))
  })

  it('a plan: Continue checks the lead-in’s wait, which the whole program does not have', async () => {
    const t = await part(kept(), false, false, true)
    await connect(t, 'virtual')
    const { program } = expectOk(await check(t, { ...AIR, program: true })) as {
      program: { points: { line: number; kind: string }[] }
    }
    const fromLine = program.points.filter((p) => p.kind === 'operation').at(-1)!.line
    const c = expectOk(await check(t, { ...AIR, fromLine })) as {
      resume: { programHash: string }
    }
    const r = await begin(t, { ...AIR, fromLine, programHash: c.resume.programHash })
    expect(await waitFor(() => waits(t))).toBe(true)
    offAfterWait(t.client.program(r.jobId)!.lines)
    const zero = t.status().workZero[2]
    await zeroUnderTop(t, 3)
    const e = expectErrCode(await t.run('run.job.continue', {}, ui), 'run.airPass')
    expect(e.issues[0]?.rule).toBe('airPassNoRoom')
    await zeroUnderTop(t, -zero)
    expectOk(await finish(t, r))
  })

  it('a plan: the lead-in waits with the surface its tool is zeroed on (DF718)', async () => {
    const t = await part(kept(), true, false, true)
    await connect(t, 'virtual')
    const { program } = expectOk(await check(t, { ...AIR, program: true })) as {
      program: { lines: string[]; points: { line: number; kind: string }[] }
    }
    const own = program.lines.filter((l) => l.startsWith('(Z0 for tool 2')).slice(0, 1)
    expect(own[0]).toMatch(/^\(Z0 for tool 2: .+ floor, 1\.00 below the stock top\)$/)
    const marker = program.lines.findIndex((l) => l.startsWith('(DFYOM TOOL CHANGE 2:')) + 1
    const fromLine = program.points.find((p) => p.line > marker)!.line
    const { resume } = expectOk(await check(t, { ...AIR, fromLine })) as {
      resume: { programHash: string; leadIn: string[] }
    }
    expect(resume.leadIn).toEqual(expect.arrayContaining(own))
    // (no spot, DF1692)
    expect(resume.leadIn.join('\n')).not.toContain('Touch off Z here')
    const r = await begin(t, { ...AIR, fromLine, programHash: resume.programHash })
    expect(await waitFor(() => waits(t))).toBe(true)
    const tc = t.status().job?.toolChange
    expect(tc).toMatchObject({ n: 2, surface: own[0]!.slice('(Z0 for tool 2: '.length, -1) })
    expect(tc?.level).toBeCloseTo(-1, 6)
    expect(tc?.at).toBeUndefined()
    // Z set at the wait is the zero of that surface, as at the program's own tool change
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, 20] }, ui))
    expect(await waitFor(() => t.status().zeroLevel === tc?.level)).toBe(true)
    expectOk(await finish(t, r))
  })

  it('a plan: at the pocket with nothing cut before, where the cut is refused', async () => {
    const t = await part(kept(), false, false, true)
    await connect(t, 'virtual')
    const { program } = expectOk(await check(t, { ...AIR, program: true })) as {
      program: { points: { line: number; kind: string }[] }
    }
    const fromLine = program.points.filter((p) => p.kind === 'operation').at(-1)!.line
    const cut = expectOk(await check(t, { program: true })) as typeof program extends infer P
      ? { program: P }
      : never
    const cutLine = cut.program.points.filter((p) => p.kind === 'operation').at(-1)!.line
    expect((await check(t, { fromLine: cutLine })).isErr()).toBe(true)
    const c = expectOk(await check(t, { ...AIR, fromLine })) as {
      resume: { programHash: string }
      airPass: object
    }
    expect(c.airPass).toMatchObject({ gap: 2 })
    const before = traces(t)
    const zero = t.status().workZero[2]
    const seen = watch(t)
    const { programHash } = c.resume
    expectOk(await run(t, { ...AIR, fromLine, programHash }))
    expect(seen.low()).toBeGreaterThanOrEqual(zero + 2 - 1e-6)
    expect([...seen.spindle]).toEqual([0])
    expect(traces(t)).toEqual(before)
  })
})

describe('Keep this tool (AP2)', () => {
  const LONG = 'Facing of the bearing block on the left side, 35 mm'
  const keep = (t: T) => t.run('run.job.continue', { keepTool: true }, ui)
  /** Z zero set again, the tool touching this far over the zero it has (mm). */
  const touch = async (t: T, up: number) => {
    const { mpos, workZero } = t.status()
    const values = [0, 0, mpos[2] - workZero[2] - up]
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values }, ui))
  }
  const atTool = (t: T, n: number) => waitFor(() => t.status().job?.toolChange?.n === n)

  it('goes on with the tool in the spindle, which stays the known one', async () => {
    const t = await part(kept(), true, false, true)
    await connect(t, 'virtual')
    const r = await begin(t, AIR)
    expect(await atTool(t, 2)).toBe(true)
    // tool 2 is to touch the faced floor, 1 mm lower: with the zero on the top it runs higher
    expect(t.status().job?.toolChange?.level).toBeCloseTo(-1, 6)
    expect(t.status().job?.mayKeepTool).toBe(true)
    const zero = t.status().workZero
    const seen = watch(t)
    expectOk(await keep(t))
    expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
    expect(t.status().job?.airPass?.raised).toBeCloseTo(1, 6)
    expectOk(await finish(t, r))
    expect(seen.low()).toBeGreaterThanOrEqual(zero[2] + 3 - 1e-6)
    expect(t.status().workZero).toEqual(zero)
    const inNow = t.status().toolInSpindle?.tool
    expect(inNow?.name).toMatch(/^Flat 6/)
    // the cut after it has its first tool in: it does not wait for it
    const cut = await begin(t, {})
    expect(await waitFor(() => t.status().job?.phase === 'toolChange' || cut.over())).toBe(true)
    expect(t.status().job?.toolChange?.n).toBe(2)
    // a cut never keeps the tool
    expect(t.status().job?.mayKeepTool).toBeUndefined()
    expect(expectErrCode(await keep(t), 'run.state').issues[0]?.rule).toBe('keepTool')
    expect(t.status().job?.phase).toBe('toolChange')
  })

  // docs/modes/z-reference.md#a-long-surface-name-df1552
  it('a surface whose name fills the line: what the kept tool runs higher is said', async () => {
    const t = await part(kept(), true, false, true, undefined, LONG)
    await connect(t, 'virtual')
    const r = await begin(t, AIR)
    expect(await atTool(t, 2)).toBe(true)
    expect(t.status().job?.toolChange?.surface).toMatch(/^Facing of .*, 1\.00 below the stock top$/)
    expect(t.status().job?.toolChange?.level).toBeCloseTo(-1, 6)
    expectOk(await keep(t))
    expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
    expect(t.status().job?.airPass?.raised).toBeCloseTo(1, 6)
    expectOk(await finish(t, r))
  })

  it('is not offered at a first tool not known to be in: its zero may be another one', async () => {
    const t = await part(kept(), true, false, true)
    await connect(t, 'virtual')
    expectOk(await run(t, AIR))
    const r = await begin(t, AIR)
    expect(await atTool(t, 1)).toBe(true)
    expect(t.status().job?.mayKeepTool).toBeUndefined()
    expectErrCode(await keep(t), 'run.state')
    // zeroed for tool 1 now: kept at the next
    await touch(t, 0)
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    expect(await atTool(t, 2)).toBe(true)
    expect(t.status().job?.mayKeepTool).toBe(true)
    // set on the lower floor already: for the kept tool it is as for the next one
    await touch(t, -1)
    expect(t.status().job?.mayKeepTool).toBe(true)
    expectOk(await finish(t, r))
  })

  it('is not offered after a start at a line, at its lead-in or later', async () => {
    const t = await part(kept(), true, false, true)
    await connect(t, 'virtual')
    const { program } = expectOk(await check(t, { ...AIR, program: true })) as {
      program: { points: { line: number; kind: string }[] }
    }
    const fromLine = program.points.find((p) => p.kind === 'operation')!.line
    const c = expectOk(await check(t, { ...AIR, fromLine })) as {
      resume: { programHash: string }
    }
    const r = await begin(t, { ...AIR, fromLine, programHash: c.resume.programHash })
    expect(await atTool(t, 1)).toBe(true)
    expect(t.status().job?.mayKeepTool).toBeUndefined()
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    expect(await atTool(t, 2)).toBe(true)
    expect(t.status().job?.mayKeepTool).toBeUndefined()
    expectErrCode(await keep(t), 'run.state')
    expectOk(await finish(t, r))
  })

  it.each([
    ['', undefined],
    [', its name filling the line (DF1552)', LONG],
  ])('is refused where the zero is on a lower surface%s: too low', async (_, name) => {
    // tool 1 faces the band, tool 2 drills in it and touches its floor, tool 1 then the stock top
    const t = await part(kept(), 'band', false, true, undefined, name)
    const setup1 = t.s.plan(t.planId).setups.at(-1)!
    const op = (design: string) =>
      setup1.operations.find((o) => o.designOperationIds.includes(design))!.id
    const [facing, drilling] = [op('facing1'), op('drill1')]
    const passOrder = [facing, drilling, op('drill2')].flatMap((id) =>
      setup1.passes.filter((p) => p.targets[0]?.op === id).map((p) => p.id),
    )
    expectOk(
      await t.run('plan.setup.update', { planId: t.planId, setupId: setup1.id, passOrder }, ui),
    )
    const zRef = { surface: `${facing}.floor` }
    expectOk(
      await t.run(
        'plan.operation.update',
        { planId: t.planId, planOperationId: drilling, zRef },
        ui,
      ),
    )
    await connect(t, 'virtual')
    const r = await begin(t, AIR)
    expect(await atTool(t, 2)).toBe(true)
    expect(t.status().job?.toolChange?.level).toBeCloseTo(-1, 6)
    await touch(t, -1)
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    expect(await atTool(t, 1)).toBe(true)
    expect(t.status().job?.toolChange?.level ?? 0).toBe(0)
    expect(t.status().job?.mayKeepTool).toBeUndefined()
    expectErrCode(await keep(t), 'run.state')
    expect(t.status().job?.phase).toBe('toolChange')
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
  })

  it('a file: at every wait; a cut of the same file never', async () => {
    const t = await withFile()
    await connect(t, 'virtual')
    const seen = watch(t)
    const zero = t.status().workZero[2]
    const r = await begin(t, { file: FILE, ...AIR })
    for (const n of [1, 2]) {
      expect(await atTool(t, n)).toBe(true)
      expect(t.status().job?.mayKeepTool).toBe(true)
      expectOk(await keep(t))
      await waitFor(() => !waits(t))
    }
    expectOk(await finish(t, r))
    expect(seen.low()).toBeGreaterThanOrEqual(zero + 2 - 1e-6)
    const cut = await begin(t, { file: FILE })
    expect(await atTool(t, 1)).toBe(true)
    expect(t.status().job?.mayKeepTool).toBeUndefined()
    expectErrCode(await keep(t), 'run.state')
    expectOk(await t.run('job.abort', { jobId: cut.jobId }, ui))
    await cut.result
  })
})

// docs/modes/z-reference.md#a-long-surface-name-df1552
describe('a file of an earlier version whose Z0 depth is cut off (DF1552)', () => {
  const FLOOR = '(Z0 for tool 2: Pocket for the bearing seat 6202 on the left side)'
  const file = (zero: string) => {
    const at = NC.indexOf('T2 M6')
    const change = [zero, '(DFYOM TOOL CHANGE 2: Flat 3, 3 mm flat)', 'M0 ;Install T2 Flat 3']
    return [...NC.slice(0, at), ...change, ...NC.slice(at + 1)]
  }

  it('is refused with its line, as a cut, an air pass and from a line; whole it runs', async () => {
    const t = await withFile(kept(), file(FLOOR))
    await connect(t, 'virtual')
    const line = file(FLOOR).indexOf(FLOOR) + 1
    for (const args of [{}, AIR, { fromLine: line + 6 }]) {
      const e = expectErrCode(await check(t, { file: FILE, ...args }), 'run.program')
      expect(e.issues).toEqual([
        expect.objectContaining({ path: ['file', line], rule: 'zeroLevel' }),
      ])
    }
    expectErrCode(await (await begin(t, { file: FILE })).result, 'run.program')
    const whole = await withFile(kept(), file('(Z0 for tool 2: Pocket, 0.50 below the stock top)'))
    await connect(whole, 'virtual')
    expectOk(await check(whole, { file: FILE }))
  })
})

// docs/modes/run-air-pass.md#zeros-on-other-surfaces-df1557
describe('a file with a tool zeroed on a lower surface (DF1557)', () => {
  /** Tools 1 and 3 on the stock top, tool 2 on a floor 3 mm down. */
  const cut = (n: number) => ['S1000 M3', `G0 X${n * 10} Y10`, 'G1 Z-3 F300', 'G1 X45', 'G0 Z10']
  const floors = [
    ...['G90 G94', 'G17', 'G21', 'G54', '(DFYOM TOOL CHANGE 1: Flat 6)', 'G0 Z10', ...cut(1)],
    '(Z0 for tool 2: Pocket 1 floor, 3.00 below the stock top)',
    ...['(DFYOM TOOL CHANGE 2: Flat 3)', 'M0 ;Install T2', 'G0 Z13', ...cut(2)],
    ...['(DFYOM TOOL CHANGE 3: Flat 4)', 'M0 ;Install T3', 'G0 Z10', ...cut(3), 'M30'],
  ]
  /** The live zero `by` mm higher, as touching off elsewhere leaves it. */
  const zeroUp = async (t: T, by: number) => {
    const { mpos, workZero } = t.status()
    const values = [0, 0, mpos[2] - workZero[2] - by]
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values }, ui))
  }

  it('stays over the stock with every tool; Keep is not offered onto a higher surface', async () => {
    const t = await withFile(kept(), floors)
    await connect(t, 'virtual')
    const top = t.status().workZero[2]
    const lowest: Record<number, number> = {}
    let tool = 1
    t.client.onStatus((s) => {
      if (s.job?.phase === 'streaming')
        lowest[tool] = Math.min(lowest[tool] ?? Infinity, s.mpos[2] - top)
    })
    const r = await begin(t, { file: FILE, ...AIR })
    const at = (n: number) => waitFor(() => t.status().job?.toolChange?.n === n)
    expect(await at(2)).toBe(true)
    // the zero on the stock top, the next tool's on the floor: 3 mm higher than planned is fine
    expect(t.status().job?.mayKeepTool).toBe(true)
    await zeroUp(t, -3)
    tool = 2
    expectOk(await t.run('run.job.continue', {}, ui))
    expect(await at(3)).toBe(true)
    // the zero on the floor: every Z of tool 3 would be 3 mm too low
    expect(t.status().job?.mayKeepTool).toBeUndefined()
    expectErrCode(await t.run('run.job.continue', { keepTool: true }, ui), 'run.state')
    await zeroUp(t, 3)
    tool = 3
    expectOk(await t.run('run.job.continue', {}, ui))
    expectOk(await finish(t, r))
    for (const n of [1, 2, 3]) expect(lowest[n], `tool ${n}`).toBeGreaterThanOrEqual(2 - 1e-6)
  })
})

describe('Continue in a file’s air pass (AP2)', () => {
  it('refuses a tool too low for a file that moves across before it gives a Z', async () => {
    const t = await withFile(kept(), [
      'G90 G94',
      'G17',
      'G21',
      'S1000 M3',
      'G0 X10 Y10 Z5',
      'G1 Z-3 F300',
      'G0 Z5',
      'T2 M6',
      'G0 X20 Y20',
      'G0 Z5',
      'G1 Z-1 F300',
      'G0 Z5',
      'M30',
    ])
    await connect(t, 'virtual')
    const r = await begin(t, { file: FILE, ...AIR })
    expect(await waitFor(() => t.status().job?.toolChange?.n === 2)).toBe(true)
    // the tool's tip 0.5 mm over the new zero: across would be through the clamps
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, 0.5] }, ui))
    const e = expectErrCode(await t.run('run.job.continue', {}, ui), 'run.airPass')
    expect(e.issues[0]).toMatchObject({ rule: 'airPassRaise', params: { least: 2 } })
    expect(t.status().job?.phase).toBe('toolChange')
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, 10] }, ui))
    expectOk(await finish(t, r))
  })

  it('refuses a zero with which the file’s G53 height comes too near the stock', async () => {
    const t = await withFile(kept(), [
      'G90 G94',
      'G17',
      'G21',
      'G0 X10 Y10 Z5',
      'G1 Z-3 F300',
      'G0 Z5',
      'T2 M6',
      'G53 G0 Z-30',
      'G0 X20 Y20',
      'G0 Z5',
      'G1 Z-1 F300',
      'G0 Z5',
      'M30',
    ])
    await connect(t, 'virtual')
    // Z zero at this machine Z, the tool staying where it is
    const zeroAt = async (z: number) => {
      const values = [0, 0, t.status().mpos[2] - z]
      expectOk(await t.run('run.workZero.set', { axes: ['z'], values }, ui))
    }
    await zeroAt(-60)
    const r = await begin(t, { file: FILE, ...AIR })
    expect(await waitFor(() => t.status().job?.toolChange?.n === 2)).toBe(true)
    // 1 mm over this zero, where the stock top and the gap ask for 2
    await zeroAt(-31)
    const e = expectErrCode(await t.run('run.job.continue', {}, ui), 'run.airPass')
    expect(e.issues[0]).toMatchObject({ rule: 'airPassMachineLow' })
    expect(e.issues[0]?.params?.['under']).toBeCloseTo(1, 2)
    expect(t.status().job?.phase).toBe('toolChange')
    await zeroAt(-60)
    expectOk(await finish(t, r))
  })
})
