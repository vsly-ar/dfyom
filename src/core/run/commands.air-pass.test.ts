// @module-tag heavy
// The air pass through the run commands (docs/modes/run-air-pass.md#no-trace, #checks, #refused):
// it leaves nothing that says material was removed, offers nothing to resume, never starts the
// spindle, and the cut after it is complete. On a virtual and a real-type (loopback) connection.
import { afterEach, describe, expect, it } from 'vitest'
import type { AppResult } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { readGcode } from '../post/air-pass.fixture'
import { agent, closeClients, setup, ui, waitFor } from './commands.fixture'
import { prepareWorkZero } from './commands'
import type { RunJournal } from './journal'
import { launchRecord } from './launch'

afterEach(closeClients)

const PATH = '/dev/cu.usbmodem1101'
type T = Awaited<ReturnType<typeof setup>>
type Target = 'serial' | 'virtual'

/** What a real connection keeps beside the status. */
const kept = () => {
  const journal: RunJournal[] = []
  const programs: (readonly string[])[] = []
  const awake: boolean[] = []
  return {
    journal,
    programs,
    awake,
    client: {
      journal: {
        save: (j: RunJournal) => void journal.push(structuredClone(j)),
        saveProgram: (l: readonly string[]) => void programs.push(l),
      },
      keepAwake: (on: boolean) => void awake.push(on),
    },
  }
}

/** Facing 1, a pocket in its floor; with `two`, a drilling with another tool. */
const part = (k = kept(), two = false, bottom = false, gcodeSpindle = false) =>
  setup({
    gcodeSpindle,
    region2d: true,
    client: k.client,
    serial: (settings) => ({ emulator: { settings, trace: true }, timeScale: 50 }),
    part: async (s) => {
      await s.run('design.facing.add', { partId: s.partId, on: 'stock.top', depth: '1' })
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: { kind: 'rectangle', center: ['50', '30'], length: '30', width: '24' },
        depth: '3',
      })
      if (two)
        await s.run('design.drilling.add', {
          partId: s.partId,
          center: ['15', '15'],
          diameter: '6',
          bottom: 'flat',
          depth: '4',
        })
      if (bottom)
        await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
    },
  })

async function home(t: T) {
  const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
  expectOk(await t.d.job(jobId).unwrap().result)
  expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
  const wz = expectOk(prepareWorkZero(t.s.d.doc, t.planId, 'test'))
  const values = t.status().mpos.map((v, i) => v - wz[i]!)
  expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values }, ui))
}

async function connect(t: T, target: Target) {
  for (const o of t.s.plan(t.planId).setups.flatMap((x) => x.operations))
    expectOk(
      await t.run(
        'plan.operation.update',
        {
          planId: t.planId,
          planOperationId: o.id,
          passes: [
            { feeds: { overrides: { spindleSpeed: '3000', feedRate: '900', plungeRate: '300' } } },
          ],
        },
        ui,
      ),
    )
  for (const status of ['settledDesign', 'finalized'])
    expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
  if (target === 'virtual') return void expectOk(await t.open({ prepare: true, timeScale: 50 }))
  expectOk(
    await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
  )
  await home(t)
}

interface Run {
  readonly jobId: string
  readonly result: Promise<AppResult<unknown>>
  readonly over: () => boolean
}

async function begin(t: T, args: object): Promise<Run> {
  const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId, ...args }, ui)) as {
    jobId: string
  }
  const { result } = t.d.job(jobId).unwrap()
  let done = false
  void result.then(() => (done = true))
  return { jobId, result, over: () => done }
}

const waits = (t: T) => ['toolChange', 'programPause'].includes(t.status().job?.phase ?? '')

/** Runs to the end through every wait. */
async function finish(t: T, r: Run): Promise<AppResult<unknown>> {
  for (;;) {
    expect(await waitFor(() => r.over() || waits(t))).toBe(true)
    if (r.over()) break
    expectOk(await t.run('run.job.continue', {}, ui))
    await waitFor(() => r.over() || !waits(t))
  }
  expect(await waitFor(() => t.status().job === undefined)).toBe(true)
  return r.result
}
const run = async (t: T, args: object = {}) => finish(t, await begin(t, args))

/** Cuts the facing and stops inside the pocket. */
async function stopInPocket(t: T): Promise<Run> {
  const cut = await begin(t, {})
  const pocket = t.s.plan(t.planId).setups.at(-1)!.operations[1]!.id
  const inPocket = () => {
    const o = t.status().job?.operation
    return o?.id === pocket && o.phase === 'running'
  }
  while (!inPocket()) {
    expect(await waitFor(() => cut.over() || inPocket() || waits(t))).toBe(true)
    expect(cut.over()).toBe(false)
    if (waits(t)) {
      expectOk(await t.run('run.job.continue', {}, ui))
      await waitFor(() => !waits(t))
    }
  }
  expectOk(await t.run('job.abort', { jobId: cut.jobId }, ui))
  await cut.result
  expect(await waitFor(() => t.status().state === 'Idle' && t.status().job === undefined)).toBe(
    true,
  )
  return cut
}

/** Runs until the tool moves inside the program, past its first lines. */
const moving = (t: T) =>
  waitFor(() => t.status().job?.phase === 'streaming' && (t.status().job?.line ?? 0) > 25)

const check = (t: T, args: object = {}) => t.run('run.job.check', { planId: t.planId, ...args }, ui)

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

const AIR = { airPass: {} }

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
    expectErrCode(await t.run('run.job.skip', { jobId: air.jobId }, ui), 'run.state')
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
    expect(launch?.lastRun.interruption).toBeUndefined()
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
    expect(t.status().toolFromAirPass).toBe(true)
    // stopped at the wait: the tool may be out already
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
    await waitFor(() => t.status().job === undefined && t.status().state === 'Idle')
    expect(t.status().toolFromAirPass).toBe(true)
    // keepTool is refused whatever the record says
    const keep = await begin(t, { from: ops[0], keepTool: true })
    expect(expectErrCode(await keep.result, 'run.state').issues[0]?.rule).toBe('toolDiffers')
    // the cut, not asking for it, waits at tool 1
    const cut = await begin(t, {})
    expect(await waitFor(() => waits(t) || cut.over())).toBe(true)
    expect(t.status().job?.toolChange?.n).toBe(1)
    expect(t.status().toolFromAirPass).toBeUndefined()
    expectOk(await finish(t, cut))
    // and the one after the cut does not
    const again = await begin(t, {})
    expect(await waitFor(() => waits(t) || again.over())).toBe(true)
    expect(t.status().job?.toolChange?.n ?? 2).toBe(2)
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
      expectOk(await t.run('run.job.continue', {}, ui))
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

  it('parts of a program and files are refused, not ignored', async () => {
    const t = await part()
    await connect(t, 'virtual')
    const op = t.s.plan(t.planId).setups.at(-1)!.operations[0]!.id
    const cases: [object, string][] = [
      [{ planId: t.planId, from: op }, 'from'],
      [{ planId: t.planId, fromLine: 30 }, 'fromLine'],
      [{ file: '/a.nc' }, 'file'],
    ]
    for (const [args, path] of cases) {
      const e = expectErrCode(
        await t.run('run.job.check', { ...args, ...AIR }, ui),
        'input.malformed',
      )
      expect(e.issues[0]).toMatchObject({ path: [path], rule: 'airPassWhole' })
      const { jobId } = expectOk(await t.run('run.job.start', { ...args, ...AIR }, ui)) as {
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
