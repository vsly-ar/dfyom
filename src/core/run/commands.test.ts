// @module-tag heavy
// Run commands with an in-process machine host (real timers, time scale max): connections,
// jobs, status, the machine commands, the setups, the machine client.
// One file of the commands*.test.ts family (split by topic so they spread over the workers,
// proposal-test-tiers TT3; harness commands.fixture.ts).
// The others: commands.recovery.test.ts (stop, start at the next, resume a stopped operation),
// commands.serial.test.ts (a serial target, settings write), commands.faults.test.ts (M8).
// Spec: docs/modes/run-v0.1.md#commands-and-queries, #run-job, #testing (Commands)
import { afterEach, describe, expect, it } from 'vitest'
import { tileRange, type SimTiles, type SimTilesHeader } from './sim/tiles'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { type AppResult } from '../../shared/result'
import type { ErrorCode } from '../../shared/errors/codes'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeIds } from '../commands/testing'
import { deg, len, libraryInput, machineValues, num, rpm } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from '../plan/checks'
import type { ToolTravelFit, TravelFit } from '../post/export'
import { checkNoRunJob } from './commands'
import { machineTopZ } from './goto'
import { outlineTraceMoves, traceZ } from './outline-trace'
import { DEFAULT_BREAKTHROUGH } from '../geometry/tool-fit'
import { machineKeyOf } from './machine-key'
import { prepareGcodeFile } from './gcode-file'
import { isRunPlan, runPlanHash } from './plan-hash'
import { runCutMarks } from './cut-marks'
import { loadPlan } from '../plan/plan'
import { alignmentGate, type AlignmentStep } from './alignment'
import { MachineClient } from './host/client'
import type { RunStatus } from './service'
import { Machine } from '../library/machine'
import {
  fs,
  agent,
  ui,
  clients,
  closeClients,
  sleep,
  unfacedPart,
  waitFor,
  setup,
  type PlanCompareView,
} from './commands.fixture'

afterEach(closeClients)

/**
 * A run at time scale 1, continued past its first M0 into the facing cut, which lasts minutes. The
 * moves before that M0 take 0.4 s: on a loaded machine no report, or no poll, falls into them.
 * Doc: docs/conventions/testing.md#load-stable-tests
 */
async function runIntoLongCut(t: Awaited<ReturnType<typeof setup>>) {
  expectOk(await t.run('run.timeScale.set', { scale: 1 }))
  const { jobId, result } = await t.job('run.job.start', { planId: t.planId })
  expect(await waitFor(() => t.status().job?.phase === 'programPause')).toBe(true)
  expectOk(await t.run('run.job.continue', { jobId, pause: 1 }))
  expect(await waitFor(() => t.status().state === 'Run' && t.status().feed > 0)).toBe(true)
  expect(t.status().job?.phase).toBe('streaming')
  return { jobId, result }
}

/** From a tool wait on until it cuts, at time scale 1: only then is the last run this one (DF1644). */
async function cutFromWait(t: Awaited<ReturnType<typeof setup>>) {
  expectOk(await t.run('run.timeScale.set', { scale: 1 }))
  const waits = () => /toolChange|programPause/.test(t.status().job?.phase ?? '')
  const cuts = () => t.status().state === 'Run' && t.status().feed > 0
  for (;;) {
    expect(await waitFor(() => cuts() || waits())).toBe(true)
    if (cuts()) return
    expectOk(await t.run('run.job.continue', { zIsRight: true }))
    await waitFor(() => !waits())
  }
}

describe('run commands', () => {
  it('fail with run.notConnected without a connection or a machine port', async () => {
    const t = await setup()
    expect(t.status().connection.state).toBe('closed')
    expectErrCode(await t.run('run.machine.unlock', {}, ui), 'run.notConnected')
    // with no connection, agents may only open a virtual one (deny by default)
    expectErrCode(await t.run('run.machine.unlock', {}), 'permission.denied')
    expectErrCode(await t.run('run.job.start', { planId: t.planId }), 'permission.denied')
    const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    expectErrCode(await t.d.job(jobId).unwrap().result, 'run.notConnected')
    const bare = await setup({ machine: false })
    // without a machine port agents are denied (strict policy); the UI gets run.notConnected
    expectErrCode(await bare.open(), 'permission.denied')
    expectErrCode(
      await bare.run('run.connection.open', { target: 'virtual', planId: bare.planId }, ui),
      'run.notConnected',
    )
    expect(bare.status().state).toBe('Disconnected')
  })

  it('an agent connects (prepare), runs the plan, continues tool changes and pauses', async () => {
    const t = await setup()
    const info = expectOk(await t.open({ prepare: true })) as { homed: boolean; workZero: number[] }
    expect(info.homed).toBe(true)
    expectErrCode(await t.open(), 'run.busy')
    const st = t.status()
    expect(st).toMatchObject({ connection: { state: 'open', target: 'virtual' }, homed: true })
    expect(st.workZero[0]).toBeLessThan(-300)
    // plan.export now checks the soft limits at the connected G54
    const exported = expectOk(await t.run('plan.export', { planId: t.planId, target: '/x.nc' }))
    expect(exported).toMatchObject({ softLimitChecked: true })
    const { jobId, result } = await t.job('run.job.start', { planId: t.planId })
    const waits: string[] = []
    let finished = false
    void result.then(() => (finished = true))
    for (;;) {
      expect(
        await waitFor(() => {
          const p = t.status().job?.phase
          return finished || p === 'toolChange' || p === 'programPause'
        }),
      ).toBe(true)
      if (finished) break
      const job = t.status().job!
      waits.push(job.phase)
      expect(job).toMatchObject({ jobId, startedAt: expect.any(String) })
      if (job.phase === 'toolChange' && waits.length === 1) {
        // job.pause while waiting: continue is refused until job.resume
        expectOk(await t.run('job.pause', { jobId }))
        const n = job.toolChange!.n
        expectErrCode(await t.run('run.job.continue', { jobId, toolChange: n }), 'run.state')
        expectOk(await t.run('job.resume', { jobId }))
        // a continue for another tool change is refused (a retried continue skips nothing)
        expectErrCode(await t.run('run.job.continue', { jobId, toolChange: n + 1 }), 'run.state')
        // DF149: the same tool at another line (T2, T3, T2) is another wait: a late retry is refused
        expectErrCode(
          await t.run('run.job.continue', { jobId, toolChange: n, line: job.line - 1 }),
          'run.state',
        )
      }
      if (job.phase === 'toolChange') {
        // touch off 1 mm lower; the new tool has the same length: Z keeps its offset
        const before = t.status().workZero
        const zBefore = t.status().mpos[2]
        expectOk(await t.run('run.machine.jog', { by: [0, 0, -1], feed: 300 }))
        // the jog's ok comes before its motion: wait for a report of it done, not the Idle before it
        expect(
          await waitFor(
            () =>
              t.status().state === 'Idle' && Math.abs(t.status().mpos[2] - (zBefore - 1)) < 5e-4,
          ),
        ).toBe(true)
        const z = t.status().wpos[2]
        expect(z).toBeCloseTo(t.status().mpos[2] - before[2], 6)
        const set = expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, z] }))
        expect((set as { workZero: number[] }).workZero[2]).toBeCloseTo(before[2], 3)
      }
      const which =
        job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
      expect(
        expectOk(
          await t.run('run.job.continue', { jobId, ...which, line: job.line, zIsRight: true }),
        ),
      ).toEqual({ jobId, ...which, line: job.line })
      await waitFor(() => finished || t.status().job?.phase === 'streaming')
    }
    const summary = expectOk(await result) as {
      lines: number
      toolChanges: number
      pauses: number
      estimatedSeconds?: number
    }
    // DF563: the plan's estimate of the program, for the end note beside the run's time
    expect(summary.estimatedSeconds).toBeGreaterThan(0)
    expect(summary.toolChanges).toBe(waits.filter((w) => w === 'toolChange').length)
    expect(summary.pauses).toBe(waits.filter((w) => w === 'programPause').length)
    expect(summary.toolChanges).toBeGreaterThan(0)
    // DF227 SM3: the virtual operator laid the plan's stock where prepare zeroed: cut, no finding
    await waitFor(() => t.status().state === 'Idle')
    const sim = t.status().simulation
    expect(sim?.removedVolume).toBeGreaterThan(0)
    expect(sim?.findings).toEqual([])
    expect(summary.pauses).toBeGreaterThan(0) // manual spindle prompts
    expect(t.status().job).toBeUndefined()
    const handle = t.d.job(jobId).unwrap()
    expect(handle.progress).toMatchObject({ done: summary.lines, total: summary.lines })
    expectOk(await t.run('run.connection.close', {}))
    expect(t.status().connection.state).toBe('closed')
  })

  it("DF227 SM4b: the laid stock knows its work zero; Zero at stock corner gives prepare's G54", async () => {
    // prepare's G54: the agent's way onto the laid stock
    const a = await setup()
    expectOk(await a.open({ prepare: true }))
    const prepared = a.status().workZero
    expectOk(await a.run('run.connection.close', {}))

    // the user's way: Simulate (no prepare), Home, then "Zero at stock corner" (UI-only: the
    // tile header's workZero through run.workZero.set, as sim-zero.ts does)
    const t = await setup({ simPreset: 'fast' })
    const headers: SimTilesHeader[] = []
    t.client.onSimTiles((m) => headers.push(m.header))
    expectOk(await t.open({ homing: true }))
    expectOk(await (await t.job('run.machine.home', {})).result)
    await waitFor(() => headers.length > 0 && t.status().state === 'Idle')
    const header = headers.at(-1)!
    // the remembered preset was laid from the start (no re-grid after connecting)
    expect(header.preset).toBe('fast')
    expect(t.status().simulation?.cell).toBe(header.cell)
    expect(header.workZero).toBeDefined()
    for (let i = 0; i < 3; i++) expect(header.workZero![i]).toBeCloseTo(prepared[i]!, 6)
    const mpos = t.status().mpos
    const values = [0, 1, 2].map((i) => mpos[i]! - header.workZero![i]!)
    const set = expectOk(
      await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values }, ui),
    ) as {
      workZero: number[]
    }
    for (let i = 0; i < 3; i++) expect(set.workZero[i]).toBeCloseTo(prepared[i]!, 3)
  })

  it("gives a setup's stockCorner once X/Y zero is set: G54 − zero − travelMin (DF198 SP4)", async () => {
    const t = await setup()
    const setupId = t.s.plan(t.planId).setups[0]!.id
    const query = (args: object) =>
      expectOk(t.d.query('run.status.get', args, agent)).value as RunStatus & {
        stockCorner?: { x: number; y: number }
      }
    // not connected: none
    expect(query({ planId: t.planId, setupId }).stockCorner).toBeUndefined()
    expectOk(await t.open({ prepare: true }))
    const st = query({ planId: t.planId, setupId })
    const travel = st.envelope!.travel
    // the zero on the corner (the default): the corner is G54, measured from −travel
    expect(st.stockCorner!.x).toBeCloseTo(st.workZero[0] + travel[0], 3)
    expect(st.stockCorner!.y).toBeCloseTo(st.workZero[1] + travel[1], 3)
    // no setup named and no job or alignment step: none; an unknown setup: none
    expect(query({}).stockCorner).toBeUndefined()
    expect(query({ planId: t.planId, setupId: 'nope' }).stockCorner).toBeUndefined()
    // the zero moved 10 mm into the stock: the corner lies 10 mm before G54
    expectOk(
      await t.run(
        'plan.setup.update',
        { planId: t.planId, setupId, zero: { at: ['10 mm', '5 mm'] } },
        ui,
      ),
    )
    const moved = query({ planId: t.planId, setupId })
    expect(moved.stockCorner!.x).toBeCloseTo(st.workZero[0] + travel[0] - 10, 3)
    expect(moved.stockCorner!.y).toBeCloseTo(st.workZero[1] + travel[1] - 5, 3)
  })

  it('keeps the streamed program and estimates the executing line in the status (DF84)', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const seen: NonNullable<RunStatus['job']>[] = []
    const off = t.client.onStatus((s) => void (s.job === undefined || seen.push(s.job)))
    const { jobId, result } = await t.job('run.job.start', { planId: t.planId })
    let finished = false
    void result.then(() => (finished = true))
    for (;;) {
      expect(
        await waitFor(() => {
          const p = t.status().job?.phase
          return finished || p === 'toolChange' || p === 'programPause'
        }),
      ).toBe(true)
      if (finished) break
      const job = t.status().job!
      const which =
        job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
      expectOk(await t.run('run.job.continue', { jobId, ...which, zIsRight: true }))
      await waitFor(() => finished || t.status().job?.phase === 'streaming')
    }
    off()
    const summary = expectOk(await result) as { lines: number }
    // the program as streamed, kept after the run ended; only for its own job
    const program = t.client.program(jobId)!
    expect(program.lines).toHaveLength(summary.lines)
    expect(program.sections.length).toBeGreaterThan(0)
    expect(program.operations.length).toBeGreaterThan(0)
    // DF225 U1: the line map's roles for the gCode panel, one per line, some moving
    expect(program.lineRoles).toHaveLength(summary.lines)
    expect(Array.from(program.lineRoles ?? []).some((r) => r > 0)).toBe(true)
    expect(t.client.program('another')).toBeUndefined()
    // sent ≥ acknowledged, the estimate at or before the line being acknowledged, never back
    const estimated = seen.filter((j) => j.executing !== undefined)
    expect(estimated.length).toBeGreaterThan(3)
    let last = 0
    for (const j of seen) {
      expect(j).not.toHaveProperty('ackedAtReport')
      if (j.sent !== undefined) expect(j.sent).toBeGreaterThanOrEqual(j.line - 1)
      if (j.executing === undefined || j.line === 0) continue
      expect(j.executing).toBeLessThanOrEqual(j.line)
      expect(j.executing).toBeGreaterThanOrEqual(last)
      last = j.executing
    }
    expect(last).toBeGreaterThan(summary.lines / 2)
  })

  it('names the current operation, its tool, progress and the time left in the status (DF226 RO1)', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const seen: NonNullable<RunStatus['job']>[] = []
    const off = t.client.onStatus((s) => void (s.job === undefined || seen.push(s.job)))
    const { jobId, result } = await t.job('run.job.start', { planId: t.planId })
    let finished = false
    void result.then(() => (finished = true))
    for (;;) {
      expect(
        await waitFor(() => {
          const p = t.status().job?.phase
          return finished || p === 'toolChange' || p === 'programPause'
        }),
      ).toBe(true)
      if (finished) break
      const job = t.status().job!
      // run.status.get carries it too, at a tool-change wait the operation of that tool
      if (job.phase === 'toolChange' && job.operation !== undefined)
        expect(job.operation.tool?.n).toBe(job.toolChange!.n)
      const which =
        job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
      expectOk(await t.run('run.job.continue', { jobId, ...which, zIsRight: true }))
      await waitFor(() => finished || t.status().job?.phase === 'streaming')
    }
    off()
    expectOk(await result)
    expect(t.client.program(jobId)!.operations.length).toBeGreaterThan(1)
    const ids = t.client.program(jobId)!.operations.map((o) => o.planOperationId)
    // RO2: the renderers' list comes with the program, the plan operations in machining order;
    // PW7: one row per pass (the pocket's roughing and walls)
    const listed = t.client.program(jobId)!.runOperations!
    expect(listed.map((o) => o.id).filter((id, i, all) => id !== all[i - 1])).toEqual(ids)
    expect(listed.map((o) => o.passId)).toContain(`${ids[4]}.walls`)
    expect(listed.every((o, i) => i === 0 || o.first > listed[i - 1]!.last)).toBe(true)
    const timed = seen.filter((j) => j.operation !== undefined)
    expect(timed.length).toBeGreaterThan(3)
    // the plan operations are named in machining order (at 'max' a short one can pass between
    // two status pushes)
    const running = timed.filter((j) => j.operation!.phase === 'running')
    const order = [...new Set(running.map((j) => ids.indexOf(j.operation!.id!)))]
    expect(order.length).toBeGreaterThan(1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order[0]).toBe(0)
    let last = { index: -1, progress: 0 }
    for (const j of timed) {
      const o = j.operation!
      expect(o.label).not.toBe('')
      expect(o.tool).toMatchObject({ n: expect.any(Number) })
      expect(o.progress).toBeGreaterThanOrEqual(0)
      expect(o.progress).toBeLessThanOrEqual(1)
      expect(o.secondsLeft).toBeGreaterThanOrEqual(0)
      expect(j.secondsLeft).toBeGreaterThanOrEqual(o.secondsLeft - 1)
      // the executing line never goes back: nor the operation, nor its progress within it
      expect(o.index).toBeGreaterThanOrEqual(last.index)
      if (o.index === last.index && o.phase === 'running')
        expect(o.progress).toBeGreaterThanOrEqual(last.progress)
      last = { index: o.index, progress: o.phase === 'running' ? o.progress : 0 }
    }
    expect(timed.some((j) => j.operation!.progress > 0 && j.operation!.progress < 1)).toBe(true)
  })

  it("a file's operations come from its tool changes and operation comments (DF226 RO1)", async () => {
    const file = '/files/fusion-grbl.nc'
    const text = fs.readFileSync(new URL('./__fixtures__/fusion-grbl.nc', import.meta.url), 'utf8')
    const t = await setup({ files: new Map([[file, text]]) })
    expectOk(await t.open({ prepare: true }))
    const { jobId, result } = await t.job('run.job.start', { file })
    let finished = false
    void result.then(() => (finished = true))
    const waits: NonNullable<RunStatus['job']>[] = []
    for (;;) {
      expect(
        await waitFor(() => {
          const p = t.status().job?.phase
          return finished || p === 'toolChange' || p === 'programPause'
        }),
      ).toBe(true)
      if (finished) break
      const job = t.status().job!
      waits.push(job)
      const which =
        job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
      expectOk(await t.run('run.job.continue', { jobId, ...which, zIsRight: true }))
      await waitFor(() => finished || t.status().job?.phase === 'streaming')
    }
    expectOk(await result)
    // the wait for tool 2 is inside Contour2: its operation runs, no plan id
    const tool2 = waits.find((j) => j.toolChange?.n === 2)!
    expect(tool2.operation).toMatchObject({ label: 'Contour2', tool: { n: 2 }, phase: 'running' })
    expect(tool2.operation).not.toHaveProperty('id')
    expect(tool2.secondsLeft).toBeGreaterThan(0)
  })

  it('records each operation stopped or done across a stop and a re-entry, with stop lines (DF226 RO3)', async () => {
    const t = await setup({ part: unfacedPart })
    expectOk(await t.open({ prepare: true }))
    /** Continues waits until the job ends, or until `stopWhen` says to abort it. */
    const drive = async (
      jobId: string,
      result: Promise<unknown>,
      stopWhen?: (j: NonNullable<RunStatus['job']>) => boolean,
    ): Promise<'done' | 'stopped'> => {
      let finished = false
      void result.then(() => (finished = true))
      for (;;) {
        const hit = await waitFor(() => {
          const j = t.status().job
          return (
            finished ||
            j?.phase === 'toolChange' ||
            j?.phase === 'programPause' ||
            (j !== undefined && stopWhen?.(j) === true)
          )
        })
        expect(hit).toBe(true)
        if (finished) return 'done'
        const j = t.status().job!
        if (stopWhen?.(j) === true) {
          expectOk(await t.run('job.abort', { jobId }))
          await result
          expect(await waitFor(() => t.status().job === undefined)).toBe(true)
          // the controlled stop keeps the position: Idle and homed after the reset
          expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
          expect(t.status().homed).toBe(true)
          return 'stopped'
        }
        expectOk(await t.run('run.job.continue', { zIsRight: true }))
        await waitFor(() => finished || t.status().job?.phase === 'streaming')
      }
    }
    const midway = (j: NonNullable<RunStatus['job']>) =>
      j.phase === 'streaming' &&
      j.operation?.phase === 'running' &&
      j.operation.progress > 0.1 &&
      j.operation.progress < 0.8
    // slower, so a status lands mid-operation
    const scale = async (v: number | 'max') =>
      expectOk(await t.run('run.timeScale.set', { scale: v }))
    await scale(20)
    const first = await t.job('run.job.start', { planId: t.planId })
    expect(await drive(first.jobId, first.result, midway)).toBe('stopped')
    await scale('max')
    const record = t.status().operationRecord!
    expect(record.key).toContain(t.planId)
    const ops = record.operations
    const at = ops.findIndex((e) => e.status !== 'done')
    const stopped = ops[at]!
    expect(['stopped', 'completedStopped', 'skipped']).toContain(stopped.status)
    expect(ops.slice(0, at).every((e) => e.status === 'done')).toBe(true)
    expect(ops.slice(at + 1).every((e) => e.status === 'pending')).toBe(true)
    if (stopped.status !== 'skipped') {
      expect(stopped.stoppedBy).toBe('user')
      expect(stopped.stopLine).toBeGreaterThanOrEqual(stopped.first!)
      expect(stopped.stopLine).toBeLessThanOrEqual(stopped.last!)
      expect(stopped.stopAcknowledged).toBeGreaterThanOrEqual(stopped.stopLine!)
    }
    // run.status.get carries it for agents
    const queried = expectOk(t.d.query('run.status.get', {}, agent)).value as RunStatus
    expect(queried.operationRecord).toEqual(record)
    const next = ops[at + 1]
    if (next === undefined) return
    // the next operation by M5's re-entry: the stopped one keeps its status and line
    const second = await t.job('run.job.start', { planId: t.planId, from: next.id, piece: 'same' })
    await waitFor(() => t.status().operationRecord?.jobId === second.jobId, 3000)
    expect(await waitFor(() => t.status().operationRecord?.jobId === second.jobId)).toBe(true)
    expect(t.status().operationRecord!.operations[at]).toEqual(stopped)
    expect(await drive(second.jobId, second.result)).toBe('done')
    const after = t.status().operationRecord!.operations
    expect(after[at]).toEqual(stopped)
    expect(after.slice(at + 1).every((e) => e.status === 'done' && e.jobId === second.jobId)).toBe(
      true,
    )
    // a stop inside the re-entry maps its line into the full program's numbering (from the end);
    // in the last operation: its moves are the full program's, the links over the stopped one are
    // not (DF691)
    const last = ops.at(-1)!.id
    await scale(20)
    const third = await t.job('run.job.start', { planId: t.planId, from: next.id, piece: 'same' })
    expect(
      await drive(third.jobId, third.result, (j) => midway(j) && j.operation?.id === last),
    ).toBe('stopped')
    const again = t.status().operationRecord!.operations
    const inThird = again.find(
      (e) => e.jobId === third.jobId && (e.status === 'stopped' || e.status === 'completedStopped'),
    )
    expect(inThird?.id).toBe(last)
    expect(inThird!.stopLine).toBeGreaterThanOrEqual(inThird!.first!)
    expect(inThird!.stopLine).toBeLessThanOrEqual(inThird!.last!)
    expect(again[at]).toEqual(stopped)
  })

  // stop and start at the next (RO4) and resume (RO5): commands.recovery.test.ts

  it('an already-cut pocket: Run streams exactly the export, no pocket moves (DF137, TG #454)', async () => {
    const t = await setup({ region2d: true })
    const { s } = t
    // the user's case: the pocket marked already cut in Design, a chamfer on its rim added
    expectOk(
      await t.run(
        'library.tool.add',
        {
          values: libraryInput({
            name: 'Chamfer 6',
            type: 'chamferMill',
            diameter: len('6'),
            angle: deg('90'),
            fluteLength: len('8'),
            overallLength: len('50'),
            fluteCount: num('2'),
            toolMaterial: 'carbide',
            presets: [],
          }),
        },
        ui,
      ),
    )
    expectOk(await t.run('design.part.update', { partId: s.partId, alreadyCut: ['pocket1'] }, ui))
    expectOk(
      await t.run('design.chamfer.add', { partId: s.partId, edgeOf: 'pocket1', width: '1' }, ui),
    )
    expectOk(await t.run('project.apply', {}, ui))
    const plan = t.d.doc.plans[t.planId]!
    expect(plan.status).toBe('draft')
    const ops = plan.setups.flatMap((o) => o.operations)
    const pocket = ops.find((o) => o.designOperationIds.includes('pocket1'))!
    const chamfer = ops.find((o) => o.designOperationIds.includes('chamfer1'))!
    expect(chamfer).toBeDefined()
    expectOk(await t.open({ prepare: true }))
    expectOk(await t.run('plan.export', { planId: t.planId, target: '/x.nc' }))
    const exported = t.written.at(-1)!.split('\n')
    if (exported.at(-1) === '') exported.pop()
    expect(exported.some((l) => l.includes('Pocket 1'))).toBe(false)
    expect(exported.some((l) => l.includes('Chamfer 1'))).toBe(true)
    // the pre-flight (Start at, gCode before the start) reads the same lines
    const checked = expectOk(await t.run('run.job.check', { planId: t.planId, program: true })) as {
      program: { lines: string[]; points: { line: number; kind: string; label?: string }[] }
    }
    expect(checked.program.lines).toEqual(exported)
    expect(checked.program.points.some((p) => p.label?.includes('Pocket 1') === true)).toBe(false)
    // the run streams exactly the export
    const { jobId, result } = await t.job('run.job.start', { planId: t.planId, markedCut: true })
    let finished = false
    void result.then(() => (finished = true))
    for (;;) {
      expect(
        await waitFor(() => {
          const p = t.status().job?.phase
          return finished || p === 'toolChange' || p === 'programPause'
        }),
      ).toBe(true)
      if (finished) break
      const job = t.status().job!
      const which =
        job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
      expectOk(await t.run('run.job.continue', { jobId, ...which, zIsRight: true }))
      await waitFor(() => finished || t.status().job?.phase === 'streaming')
    }
    expectOk(await result)
    const streamed = t.client.program(jobId)!
    expect(streamed.lines).toEqual(exported)
    const streamedOps = streamed.operations.map((o) => o.planOperationId)
    expect(streamedOps).not.toContain(pocket.id)
    expect(streamedOps).toContain(chamfer.id)
    // TG #456: the program's tools are the uncut operations' only (the pocket's end mill is
    // called only when an uncut operation uses it too)
    const tools = streamed.lines.filter((l) => /^\(Tool \d+:/.test(l))
    const uncut = new Set(ops.filter((o) => o.id !== pocket.id).map((o) => o.tool))
    expect(tools).toHaveLength(uncut.size)
    expect(streamed.lines.filter((l) => /^M0 ;.*install T/.test(l)).length).toBeLessThanOrEqual(
      uncut.size,
    )
    // Start at's points are the program's lines (no pocket section)
    for (const p of checked.program.points) expect(p.line).toBeLessThanOrEqual(exported.length)
    // a resume at the cut pocket is refused: it is not in the program
    expectErrCode(
      await (
        await t.job('run.job.start', { planId: t.planId, from: pocket.id, markedCut: true })
      ).result,
      'input.malformed',
    )
  })

  it('runs one setup per job; the result names the next setup (E2)', async () => {
    const t = await setup({ bottom: true })
    const [bottom, top] = t.s.plan(t.planId).setups
    expect([bottom?.name, top?.name]).toEqual(['Bottom', 'Top'])
    expectOk(await t.open({ prepare: true }))
    // several setups: name one
    let r = await t.job('run.job.start', { planId: t.planId })
    const missing = expectErrCode(await r.result, 'plan.setup')
    expect(missing.issues[0]?.rule).toBe('setupRequired')
    r = await t.job('run.job.start', { planId: t.planId, setupId: 'nope' })
    expectErrCode(await r.result, 'input.malformed')
    /** Runs a setup to its end, continuing every wait. */
    const runSetup = async (setupId: string, piece?: 'same') => {
      const { jobId, result } = await t.job('run.job.start', { planId: t.planId, setupId, piece })
      let finished = false
      void result.then(() => (finished = true))
      for (;;) {
        await waitFor(() => {
          const p = t.status().job?.phase
          return finished || p === 'toolChange' || p === 'programPause'
        })
        if (finished) break
        const job = t.status().job!
        const which =
          job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
        // defaults: the run and the wait it is at (llm-api.md#a2-jobwait-at-operator-waits)
        expect(expectOk(await t.run('run.job.continue', { zIsRight: true }))).toEqual({
          jobId,
          ...which,
          line: job.line,
        })
        await waitFor(() => finished || t.status().job?.phase === 'streaming')
      }
      return expectOk(await result) as { setupId: string; next?: object; lines: number }
    }
    const first = await runSetup(bottom!.id)
    expect(first.setupId).toBe(bottom!.id)
    expect(first.next).toEqual({
      setupId: top!.id,
      name: 'Top',
      direction: '+z',
      rotation: 0,
      corner: 'front left',
    })
    // the bottom program alone: fewer lines than the top's
    // DF694: the next setup counts on this one, so the start must say which piece it is
    const asked = await t.job('run.job.start', { planId: t.planId, setupId: top!.id })
    expect(expectErrCode(await asked.result, 'run.state').issues[0]?.rule).toBe('pieceUnknown')
    const second = await runSetup(top!.id, 'same')
    expect(second.setupId).toBe(top!.id)
    expect(second.next).toBeUndefined()
    expect(second.lines).toBeGreaterThan(first.lines)
  })

  it('DF227 SM6: the setup change turns the cut stock; the bottom pocket meets the top one, through', async () => {
    // a 30 × 16 mm pocket 11 mm deep from each face of the 20 mm block, about its centre
    const t = await setup({
      part: async (s) => {
        const pocket = { kind: 'rectangle', center: ['50', '30'], length: '30', width: '16' }
        await s.run('design.pocket.add', { partId: s.partId, shape: pocket, depth: '11' })
        await s.run('design.pocket.add', {
          partId: s.partId,
          on: 'stock.bottom',
          shape: pocket,
          depth: '11',
        })
      },
    })
    const [bottom, top] = t.s.plan(t.planId).setups
    expect([bottom?.name, top?.name]).toEqual(['Bottom', 'Top'])
    const messages: SimTiles[] = []
    t.client.onSimTiles((m) => messages.push(m))
    expectOk(await t.open({ homing: true }))
    expectOk(await (await t.job('run.machine.home', {})).result)
    /**
     * Waits until the machine is idle and the window has every tile of the stock as it now is;
     * returns how many messages came before the snapshot this asks for. A message carrying the
     * status's revision is not enough: a pushed message holds only the tiles within the byte
     * budget, the rest stay owed and follow under the same revision (run-simulation.md, tile
     * messages). Once idle the stock no longer changes, so a full snapshot at that revision is
     * the whole of it.
     */
    const settled = async (): Promise<number> => {
      const revision = () => t.status().simulation?.revision
      await waitFor(() => t.status().state === 'Idle' && messages.at(-1)?.revision === revision())
      const before = messages.length
      expectOk(await t.client.simSnapshot())
      await waitFor(() => messages.slice(before).some((m) => m.full && m.revision === revision()))
      return before
    }
    await settled()
    /** "Zero at stock corner" as sim-zero.ts does it: G54 on the laid setup's work zero. */
    const zeroAtCorner = async () => {
      const target = messages.at(-1)!.header.workZero!
      const mpos = t.status().mpos
      expectOk(
        await t.run(
          'run.workZero.set',
          { axes: ['x', 'y', 'z'], values: [0, 1, 2].map((i) => mpos[i]! - target[i]!) },
          ui,
        ),
      )
    }
    /** Runs a setup to its end, continuing every wait. */
    const runSetup = async (setupId: string, piece?: 'same') => {
      const { result } = await t.job('run.job.start', { planId: t.planId, setupId, piece })
      let finished = false
      void result.then(() => (finished = true))
      for (;;) {
        await waitFor(() => {
          const p = t.status().job?.phase
          return finished || p === 'toolChange' || p === 'programPause'
        })
        if (finished) break
        expectOk(await t.run('run.job.continue', { zIsRight: true }))
        await waitFor(() => finished || t.status().job?.phase === 'streaming')
      }
      return expectOk(await result) as { next?: { setupId: string } }
    }
    /** The column at stock-frame (x, y) mm from the tiles the window got: emptied? */
    const emptyAt = (x: number, y: number): boolean => {
      const { id, nu, nv, cell } = messages.at(-1)!.header
      const i = Math.floor(x / cell)
      const j = Math.floor(y / cell)
      let top = NaN
      let under = 0
      for (const m of messages.filter((n) => n.header.id === id))
        for (const tile of m.tiles) {
          const r = tileRange(nu, nv, tile.index)
          if (i < r.i0 || i >= r.i1 || j < r.j0 || j >= r.j1) continue
          const k = (j - r.j0) * (r.i1 - r.i0) + (i - r.i0)
          top = tile.top[k]!
          under = tile.under?.[k] ?? 0
        }
      return top + under <= 0
    }

    // setup 1 is the bottom: the operator laid the stock bottom up
    expect(messages.at(-1)!.header.fromBelow).toBe(true)
    await zeroAtCorner()
    const first = await runSetup(bottom!.id)
    expect(first.next?.setupId).toBe(top!.id)
    const pushed = messages.slice(0, await settled())
    // the setup change turned it top up, sent whole under a new id, with the top's work zero
    const turned = messages.at(-1)!
    const laidId = messages.find((m) => m.header.fromBelow)!.header.id
    expect(turned.header.fromBelow).toBe(false)
    expect(turned.header.id).not.toBe(laidId)
    // whole without the asked snapshot
    expect(pushed.some((m) => m.full && m.header.id === turned.header.id)).toBe(true)
    // the bottom pocket alone does not go through
    expect(emptyAt(50, 30)).toBe(false)
    await zeroAtCorner()
    await runSetup(top!.id, 'same')
    await settled()
    // starting the laid setup did not lay it again
    expect(messages.at(-1)!.header.id).toBe(turned.header.id)
    expect(emptyAt(50, 30)).toBe(true)
    expect(emptyAt(10, 10)).toBe(false)
    expect(t.status().simulation?.findings).toEqual([])
  })

  it("DF227 SM7: design.reference.compare with source simulation: the live stock against the plan's part", async () => {
    // a 30 × 16 mm pocket 5 mm deep in the top of the 20 mm block
    const t = await setup({
      evaluations: true,
      part: async (s) => {
        const pocket = { kind: 'rectangle', center: ['50', '30'], length: '30', width: '16' }
        await s.run('design.pocket.add', { partId: s.partId, shape: pocket, depth: '5' })
      },
    })
    const partId = t.s.partId
    const compare = async (args: object = {}) => {
      const started = await t.run('design.reference.compare', {
        partId,
        source: { kind: 'simulation' },
        ...args,
      })
      if (started.isErr()) return started
      const { jobId } = started.unwrap() as { jobId: string }
      return t.d.job(jobId).unwrap().result
    }
    // no simulation: refused, by name
    expectErrCode(await compare(), 'run.notSimulating')
    const headers: SimTilesHeader[] = []
    t.client.onSimTiles((m) => headers.push(m.header))
    expectOk(await t.open({ prepare: true }))
    const sim = t.status().simulation!
    // the raw stock: the pocket is material left, 5 mm, on the top face only
    const raw = expectOk(await compare()) as PlanCompareView
    expect(raw).toMatchObject({ source: 'simulation', planId: t.planId, method: 'heightmap' })
    expect(raw.cell).toBe(sim.cell)
    expect(raw.faces.map((f) => f.face)).toEqual(['stock.top'])
    expect(raw.stats.undercutMax).toBeCloseTo(5, 2)
    expect(raw.stats.overcutMax).toBeLessThan(0.1)
    expect(raw.regions[0]).toMatchObject({ sign: 'undercut', maxDev: 5 })
    expect(raw.regions[0]!.operationId).toBeUndefined()
    // the agent's schemas: the source's kind and the result as the plan's
    const def = expectOk(createAppRegistry()).command('design.reference.compare').unwrap()
    expect(def.args.safeParse({ partId, source: { kind: 'simulation' } }).success).toBe(true)
    expect(def.result.safeParse(raw).success).toBe(true)
    // another part's id: refused
    expectErrCode(await compare({ partId: 'part-x' }), 'input.malformed')
    // the run cuts it: on size everywhere off the edge band (the pocket's corners have the tool's radius)
    const { result } = await t.job('run.job.start', { planId: t.planId })
    let finished = false
    void result.then(() => (finished = true))
    for (;;) {
      await waitFor(() => {
        const p = t.status().job?.phase
        return finished || p === 'toolChange' || p === 'programPause'
      })
      if (finished) break
      expectOk(await t.run('run.job.continue', { zIsRight: true }))
      await waitFor(() => finished || t.status().job?.phase === 'streaming')
    }
    expectOk(await result)
    await waitFor(() => t.status().state === 'Idle')
    // the tile header names the plan and each tool byte's tool (the Tool colours' legend)
    await waitFor(() => (headers.at(-1)?.tools?.length ?? 0) > 0)
    const plan = t.s.plan(t.planId)
    expect(headers.at(-1)).toMatchObject({ planId: t.planId })
    expect(headers.at(-1)!.tools![0]).toBe(plan.setups[0]!.operations[0]!.tool)
    const cut = expectOk(await compare()) as PlanCompareView
    expect(cut.stats.max).toBeLessThan(0.01)
    expect(cut.regions).toEqual([])
    expect(cut.unexplained).toBe(0)
  })

  it('DF227 SM8: run.simulation.stock start asCut lays the already-cut pocket; raw again; practice and Lay stock at work zero', async () => {
    const t = await setup({
      evaluations: true,
      part: async (s) => {
        const pocket = { kind: 'rectangle', center: ['50', '30'], length: '30', width: '16' }
        await s.run('design.pocket.add', { partId: s.partId, shape: pocket, depth: '5' })
      },
    })
    const partId = t.s.partId
    const compare = async () => {
      const started = await t.run('design.reference.compare', {
        partId,
        source: { kind: 'simulation' },
      })
      if (started.isErr()) return started
      const { jobId } = started.unwrap() as { jobId: string }
      return t.d.job(jobId).unwrap().result
    }
    const headers: SimTilesHeader[] = []
    t.client.onSimTiles((m) => headers.push(m.header))
    expectOk(await t.open({ prepare: true }))
    // nothing is already cut: refused, by rule
    const none = await t.run('run.simulation.stock', { start: 'asCut' })
    expect(none.isErr() && none.unwrapErr().toJSON().issues?.[0]?.rule).toBe('noneCut')
    // the pocket marked already cut (the plan follows on Apply; its toolpath stays generated)
    expectOk(await t.run('design.part.update', { partId, alreadyCut: ['pocket1'] }, ui))
    expectOk(await t.run('project.apply', {}, ui))
    expectOk(await t.run('plan.toolpath.generate', { planId: t.planId }))
    expectOk(await t.run('run.simulation.stock', { start: 'asCut' }))
    await waitFor(() => headers.at(-1)?.asCut === true)
    expect(t.status().simulation).toMatchObject({ removedVolume: 0, findings: [] })
    // as cut so far: the stock is the designed part (the pocket is in)
    const asCut = expectOk(await compare()) as PlanCompareView
    expect(asCut.stats.undercutMax).toBeLessThan(0.3)
    expect(asCut.stats.overcutMax).toBeLessThan(0.3)
    // Reset stock keeps the start state; raw takes it away
    expectOk(await t.run('run.simulation.stock', { reset: true }))
    expect((expectOk(await compare()) as PlanCompareView).stats.undercutMax).toBeLessThan(0.3)
    expectOk(await t.run('run.simulation.stock', { start: 'raw' }))
    await waitFor(() => headers.at(-1)?.asCut === undefined)
    expect((expectOk(await compare()) as PlanCompareView).stats.undercutMax).toBeCloseTo(5, 1)
    // practice errors on: laid again, misplaced (a new seed); Lay stock at work zero squares it
    const corner = headers.at(-1)!.workZero!
    expectOk(await t.run('run.simulation.stock', { practice: true }))
    await waitFor(() => headers.at(-1)?.practice === true)
    const moved = headers.at(-1)!.workZero!
    expect(Math.hypot(moved[0] - corner[0], moved[1] - corner[1])).toBeGreaterThan(1)
    expectOk(await t.run('run.simulation.stock', { layAtZero: true }))
    await waitFor(() => headers.at(-1)!.workZero![0] !== moved[0])
    const g54 = t.status().workZero
    expect(headers.at(-1)!.workZero![0]).toBeCloseTo(g54[0], 6)
    expect(headers.at(-1)!.workZero![1]).toBeCloseTo(g54[1], 6)
  })

  it('connects without a plan (library machine): home, jog, travel refusal in words, zero (DF31, DF33)', async () => {
    const t = await setup()
    expectErrCode(
      await t.run('run.connection.open', { target: 'virtual', timeScale: 'max' }),
      'input.malformed',
    )
    expectErrCode(
      await t.run('run.connection.open', {
        target: 'virtual',
        machineId: 'machine-missing',
        timeScale: 'max',
      }),
      'input.malformed',
    )
    expectOk(
      await t.run('run.connection.open', {
        target: 'virtual',
        machineId: t.s.machineId,
        timeScale: 'max',
      }),
    )
    // the same identity as the plan's unchanged copy of that machine: its runs are allowed
    expect(t.client.machineKey).toBe(expectOk(machineKeyOf(t.s.d.doc, t.planId, 'test')))
    // powers up at the centre of the travel, reports the envelope from $$
    const travel = t.status().envelope?.travel
    expect(t.status().envelope).toMatchObject({ homingMask: 0, pullOff: 1, softLimits: true })
    expect(t.status().mpos).toEqual([-travel![0] / 2, -travel![1] / 2, -travel![2] / 2])
    expectOk(await (await t.job('run.machine.home', {})).result)
    expect(t.status().mpos).toEqual([-1, -1, -1])
    expectOk(await t.run('run.machine.jog', { by: [1, 0, 0], feed: 2000 }))
    const refused = expectErrCode(
      await t.run('run.machine.jog', { by: [1, 0, 0], feed: 2000 }),
      'run.travel',
    )
    expect(refused.message).toContain('X would leave the travel: max 0 mm')
    expect(refused.toJSON().frames[0]?.data).toMatchObject({ axis: 'x', target: 1, max: 0 })
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().mpos[0] === 0)).toBe(true)
    expectOk(await t.run('run.machine.jog', { by: [-50, -20, -10], feed: 5000 }))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().mpos[0] === -50)).toBe(
      true,
    )
    const zero = expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'] })) as {
      workZero: number[]
    }
    expect(zero.workZero).toEqual([-50, -21, -11])
    expect(t.status().wpos).toEqual([0, 0, 0])
    // DF167: the virtual machine keeps G54 over a disconnect, as GRBL's EEPROM does; homing
    // neither writes nor clears it (docs/modes/run.md#work-zero-across-sessions-df167)
    expectOk(await t.run('run.connection.close', {}))
    expectOk(
      await t.run('run.connection.open', {
        target: 'virtual',
        machineId: t.s.machineId,
        timeScale: 'max',
      }),
    )
    expect(t.status()).toMatchObject({ homed: false, workZero: [-50, -21, -11] })
    expectOk(await (await t.job('run.machine.home', {})).result)
    expect(t.status()).toMatchObject({ homed: true, workZero: [-50, -21, -11] })
  })

  // docs/modes/run-tool-setter-outline.md#tests-plan (Commands)
  it('DF172 R2: the tool setter on the virtual machine: measure, re-zero, status; no agent tool', async () => {
    const t = await setup()
    const { kind: _, ...m } = machineValues()
    const spot = [-700, -50] as const
    const { id } = (await t.s.run('library.machine.add', {
      values: libraryInput({ ...m, name: 'Setter', toolSetter: { x: len('-700'), y: len('-50') } }),
    })) as { id: string }
    expectOk(
      await t.run('run.connection.open', { target: 'virtual', machineId: id, timeScale: 'max' }),
    )
    expectOk(await (await t.job('run.machine.home', {})).result)
    // the stock top 40 mm below the top: G54 Z −41
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, 40] }))
    expectOk(await t.run('run.machine.jog', { to: [spot[0], spot[1], -1], feed: 5000 }))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().mpos[0] === spot[0])).toBe(
      true,
    )
    // a library machine without a spot: refused before anything moves
    const without = expectOk(
      await t.run('run.machine.probeSetter', { step: 'measure', machineId: t.s.machineId }, ui),
    ) as { jobId: string }
    const noSpot = expectErrCode(await t.d.job(without.jobId).unwrap().result, 'input.malformed')
    expect(noSpot.issues[0]?.rule).toBe('noToolSetter')
    const measure = expectOk(
      await t.run('run.machine.probeSetter', { step: 'measure', machineId: id }, ui),
    ) as { jobId: string }
    // the virtual operator laid the plate 8 mm below the stock top
    const r = expectOk(await t.d.job(measure.jobId).unwrap().result) as { height: number }
    expect(r.height).toBeCloseTo(-8, 3)
    expect(t.status().toolSetter).toMatchObject({ height: expect.closeTo(-8, 3) })
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expectOk(await t.run('run.machine.jog', { to: [spot[0], spot[1], -1], feed: 5000 }))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().mpos[2] === -1)).toBe(true)
    const rezero = expectOk(
      await t.run('run.machine.probeSetter', { step: 'rezero', machineId: id }, ui),
    ) as { jobId: string }
    const z = expectOk(await t.d.job(rezero.jobId).unwrap().result) as { workZero: number[] }
    // the same tool: the work zero comes back where it was
    expect(z.workZero[2]).toBeCloseTo(-41, 3)
    expect(t.status().toolSetter?.stale).toBeUndefined()

    // TS3 (RQ5 (a)): reconnected (the virtual machine keeps its G54, DF167): offered, not used
    expectOk(await t.run('run.connection.close', {}))
    expectOk(
      await t.run('run.connection.open', { target: 'virtual', machineId: id, timeScale: 'max' }),
    )
    expect(t.status().toolSetter).toBeUndefined()
    expect(t.status().keptToolSetter).toMatchObject({ height: expect.closeTo(-8, 3) })
    const restore = expectOk(
      await t.run('run.machine.probeSetter', { step: 'restore', machineId: id }, ui),
    ) as { jobId: string }
    expect(expectOk(await t.d.job(restore.jobId).unwrap().result)).toMatchObject({
      height: expect.closeTo(-8, 3),
    })
    expect(t.status().toolSetter).toMatchObject({ height: expect.closeTo(-8, 3) })
    expect(t.status().keptToolSetter).toBeUndefined()
    // nothing kept to use any more
    const again = expectOk(
      await t.run('run.machine.probeSetter', { step: 'restore', machineId: id }, ui),
    ) as { jobId: string }
    expect(
      expectErrCode(await t.d.job(again.jobId).unwrap().result, 'run.state').issues[0]?.rule,
    ).toBe('noKeptSetter')
  })

  it('an agent probes Z on the virtual machine and sets overrides (M4, M6)', async () => {
    const t = await setup()
    const headers: SimTilesHeader[] = []
    t.client.onSimTiles((m) => headers.push(m.header))
    expectOk(await t.open({ prepare: true }))
    const before = t.status().workZero
    // DF227 SM5: the virtual plate lies on the simulated stock under the tool: over its centre
    await waitFor(() => headers.length > 0)
    const { pose, stock } = headers.at(-1)!
    const centre = [0, 1].map(
      (i) =>
        pose[4 * i]! * (stock.length / 2) + pose[4 * i + 1]! * (stock.width / 2) + pose[4 * i + 3]!,
    )
    const z = t.status().mpos[2]
    expectOk(await t.run('run.machine.jog', { to: [centre[0]!, centre[1]!, z], feed: 3000 }))
    expect(
      await waitFor(
        () => t.status().state === 'Idle' && Math.abs(t.status().mpos[0] - centre[0]!) < 1e-3,
      ),
    ).toBe(true)
    // the raw top: the work zero comes back where prepare put it
    const r = expectOk(
      await (
        await t.job('run.machine.probeZ', { plateThickness: 10, feed: 500 })
      ).result,
    ) as { workZero: number[]; contact: number[] }
    expect(r.workZero[2]).toBeCloseTo(before[2], 3)
    expect(r.contact[2]).toBeCloseTo(before[2] + 10, 3)
    expect(t.status().mpos[2]).toBeCloseTo(before[2] + 12, 3)
    expectErrCode(await t.run('run.machine.probeZ', { plateThickness: 0 }), 'input.malformed')
    const ov = expectOk(await t.run('run.override.set', { rapid: 50, feed: '+10' })) as {
      overrides?: { rapid: number }
    }
    expect(ov.overrides?.rapid).toBe(50)
    expect(await waitFor(() => t.status().overrides?.rapid === 50)).toBe(true)
    expect(t.status().overrides?.feed).toBe(110)
    expectErrCode(await t.run('run.override.set', { rapid: 75 }), 'input.malformed')
    expectErrCode(await t.run('run.override.set', {}), 'input.malformed')
    // DF85: a target percent, reached in coarse and fine steps and read back from `Ov`
    for (const [feed, spindle] of [
      [137, 63],
      [200, 10],
      [10, 199],
      [100, 100],
    ] as const) {
      const to = expectOk(await t.run('run.override.set', { feed, spindle })) as {
        overrides?: { feed: number; spindle: number }
      }
      expect(to.overrides).toMatchObject({ feed, spindle })
    }
    const out = await t.run('run.override.set', { feed: 201 })
    expect(expectErrCode(out, 'input.malformed').issues[0]?.rule).toBe('overrideRange')
    expectErrCode(await t.run('run.override.set', { spindle: 9 }), 'input.malformed')
  })

  it("refuses a spindle override below the spindle's minimum speed for the programmed S (DF86)", async () => {
    // the program streaming S 18000 (a status with a run job; the floor is 6200 / 18000 → 35 %)
    let programmed: number | undefined = 18000
    const t = await setup({
      wrap: (c) =>
        new Proxy(c, {
          get: (target, key) => {
            if (key === 'status')
              return () => {
                const s = target.status()
                return programmed === undefined
                  ? s
                  : {
                      ...s,
                      job: {
                        jobId: 'run-x',
                        phase: 'streaming',
                        line: 10,
                        startedAt: '2026-11-24T10:00:00.000Z',
                        elapsedSeconds: 1,
                        programmed: { feed: 1000, spindle: programmed },
                      },
                    }
              }
            const v = Reflect.get(target, key) as unknown
            return typeof v === 'function' ? (v as () => unknown).bind(target) : v
          },
        }),
    })
    const { kind: _, ...m } = machineValues()
    const { id } = (await t.s.run('library.machine.add', {
      values: libraryInput({
        ...m,
        spindle: { control: 'gcode', maxSpeed: rpm('24000'), minSpeed: rpm('6200') },
      }),
    })) as { id: string }
    expectOk(
      await t.run('run.connection.open', { target: 'virtual', machineId: id, timeScale: 'max' }),
    )
    // the connection keeps the machine's minimum speed
    expect(t.client.spindleMinSpeed).toBe(6200)
    const low = expectErrCode(await t.run('run.override.set', { spindle: 34 }), 'input.malformed')
    expect(low.issues[0]).toMatchObject({ path: ['spindle'], rule: 'overrideRange' })
    expect(low.issues[0]?.message).toMatch(/minSpeed 6200 rpm/)
    // the UI is held to it too
    expectErrCode(await t.run('run.override.set', { spindle: 20 }, ui), 'input.malformed')
    const at = expectOk(await t.run('run.override.set', { spindle: 35 })) as {
      overrides?: { spindle: number }
    }
    expect(at.overrides?.spindle).toBe(35)
    expect(await waitFor(() => t.status().overrides?.spindle === 35)).toBe(true)
    // a step below the floor from the reported value is refused; up is fine
    expectErrCode(await t.run('run.override.set', { spindle: '-1' }), 'input.malformed')
    expectErrCode(await t.run('run.override.set', { spindle: '-10' }), 'input.malformed')
    expectOk(await t.run('run.override.set', { spindle: '+1' }))
    // spindle off (S 0) or no run: GRBL's range only
    programmed = 0
    expectOk(await t.run('run.override.set', { spindle: 10 }))
    programmed = undefined
    expectOk(await t.run('run.override.set', { spindle: 20, feed: 10 }))
  })

  it('RV8: run.machine.repeatability homes and probes the target each cycle; Stop ends it', async () => {
    const t = await setup()
    expectOk(await t.open())
    expectOk(await (await t.job('run.machine.home', {})).result)
    const args = {
      at: [-100, -100, -30],
      probe: { kind: 'zPlate', tipDiameter: 0 },
      cycles: 3,
      travelFeed: 5000,
    }
    const { result, jobId } = await t.job('run.machine.repeatability', args)
    const r = expectOk(await result) as {
      readings: { z?: number }[]
      axes: { z?: { spread: number } }
      pass: boolean
    }
    expect(r.readings).toHaveLength(3)
    for (const x of r.readings) expect(x.z).toBeCloseTo(-35, 2)
    expect(r.axes.z?.spread).toBeLessThan(0.005)
    expect(r.pass).toBe(true)
    expect(t.d.job(jobId).unwrap().progress).toEqual({ done: 3, total: 3 })
    // nothing written: G54 as homing left it
    expect(t.status().state).toBe('Idle')
    // the lost-steps check: one probe, no homing
    const once = await t.job('run.machine.repeatability', { ...args, cycles: 1, home: false })
    expect((expectOk(await once.result) as { readings: unknown[] }).readings).toHaveLength(1)
    // Stop (abort) during the test resets the controller and ends it
    await t.run('run.timeScale.set', { scale: 1 })
    const stopped = await t.job('run.machine.repeatability', { ...args, cycles: 5 })
    expect(await waitFor(() => t.status().state === 'Home')).toBe(true)
    expectOk(await t.run('job.abort', { jobId: stopped.jobId }))
    expect((await stopped.result).isErr()).toBe(true)
    expect(await waitFor(() => t.status().homed === false)).toBe(true)
  })

  it('RV7: run.workArea.set writes the library machine and the open connection follows', async () => {
    const t = await setup()
    const { kind: _, ...m } = machineValues()
    const { id, revision } = (await t.s.run('library.machine.add', {
      values: libraryInput({ ...m, name: 'Marked' }),
    })) as { id: string; revision: number }
    expectOk(
      await t.run('run.connection.open', { target: 'virtual', machineId: id, timeScale: 'max' }),
    )
    expect(t.client.libraryMachineId).toBe(id)
    expectOk(await t.run('run.machine.home', {}))
    expect(t.status().envelope?.workArea).toBeUndefined()
    const set = expectOk(
      await t.run(
        'run.workArea.set',
        { machineId: id, revision, marks: { x: { min: -700, max: -10 } }, margin: 3 },
        ui,
      ),
    ) as { revision: number }
    expect(set.revision).toBe(revision + 1)
    const found = t.s.library.lookup('machine', id)
    const saved = found.state === 'found' ? (found.item.values as Machine) : undefined
    // DF171: X homes to +, the X max mark is the switch's side and counts for nothing
    expect(saved?.usableTravel('x')).toBeCloseTo(697, 6)
    expect(await waitFor(() => t.status().envelope?.workArea !== undefined)).toBe(true)
    expect(t.status().envelope?.workArea?.min[0]).toBeCloseTo(-697, 6)
    expect(t.status().envelope?.workArea?.max[0]).toBe(0)
    // a stale revision is a conflict; crossed marks are the model's invariant
    expectErrCode(
      await t.run('run.workArea.set', { machineId: id, revision, marks: null }, ui),
      'command.conflict',
    )
    expectErrCode(
      await t.run(
        'run.workArea.set',
        { machineId: id, revision: set.revision, marks: { y: { min: -5, max: -50 } } },
        ui,
      ),
      'model.invariant',
    )
    // reconnecting reads it from the library again
    expectOk(await t.run('run.connection.close', {}))
    expectOk(
      await t.run('run.connection.open', { target: 'virtual', machineId: id, timeScale: 'max' }),
    )
    expectOk(await t.run('run.machine.home', {}))
    expect(await waitFor(() => t.status().envelope?.workArea?.min[0] === -697)).toBe(true)
    // cleared: gone from the library and the connection
    expectOk(
      await t.run('run.workArea.set', { machineId: id, revision: set.revision, marks: null }, ui),
    )
    expect(await waitFor(() => t.status().envelope?.workArea === undefined)).toBe(true)
  })

  it('RV1: the spindle from Run: on in Idle only, the speed in a jog by override, off cancels a jog first', async () => {
    const t = await setup()
    const { kind: _, ...m } = machineValues()
    const { id } = (await t.s.run('library.machine.add', {
      values: libraryInput({
        ...m,
        name: 'Router',
        spindle: { control: 'gcode', maxSpeed: rpm('24000'), minSpeed: rpm('6200') },
      }),
    })) as { id: string }
    // no homing: Idle at once; real time, so a slow continuous jog is still jogging
    expectOk(
      await t.run('run.connection.open', {
        target: 'virtual',
        machineId: id,
        homing: false,
        timeScale: 1,
      }),
    )
    // v0.5 RV2: the virtual machine's $$ for the controller settings table
    const all = expectOk(t.d.query('run.settings.check', {}, ui)).value as {
      settings?: Record<string, number>
    }
    expect(all.settings?.['22']).toBeDefined()
    const rule = (r: AppResult<unknown>, code: ErrorCode) => expectErrCode(r, code).issues[0]?.rule
    expect(
      rule(await t.run('run.machine.spindle', { on: true, rpm: 5000 }), 'input.malformed'),
    ).toBe('spindleRange')
    expectErrCode(await t.run('run.machine.spindle', { on: true }), 'input.malformed')
    const on = expectOk(await t.run('run.machine.spindle', { on: true, rpm: 12000 })) as {
      spindle: number
    }
    expect(on.spindle).toBe(12000)
    expect(await waitFor(() => t.status().spindleDirection === 'cw')).toBe(true)
    expect(t.status().manualSpindle).toEqual({ rpm: 12000 })
    // Home is refused while it turns
    expect(rule(await (await t.job('run.machine.home', {})).result, 'run.state')).toBe('spindleOn')
    // a jog with the spindle on: the speed changes through the override (150 % of S 12000)
    expectOk(await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 300, continuous: true }))
    expect(await waitFor(() => t.status().state === 'Jog')).toBe(true)
    expectOk(await t.run('run.machine.spindle', { on: true, rpm: 18000 }))
    expect(await waitFor(() => t.status().spindle === 18000)).toBe(true)
    expect(t.status().overrides?.spindle).toBe(150)
    expect(t.status().state).toBe('Jog')
    expect(
      rule(await t.run('run.machine.spindle', { on: true, rpm: 30000 }), 'input.malformed'),
    ).toBe('spindleRange')
    // off during the jog: the jog is cancelled, then M5
    const off = expectOk(await t.run('run.machine.spindle', { on: false })) as { spindle: number }
    expect(off.spindle).toBe(0)
    expect(t.status().state).toBe('Idle')
    expect(t.status().manualSpindle).toBeUndefined()
    expect(await waitFor(() => t.status().spindleDirection === undefined)).toBe(true)
    // on while jogging (spindle off): refused with the reason; the jog goes on
    expectOk(await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 300, continuous: true }))
    expect(await waitFor(() => t.status().state === 'Jog')).toBe(true)
    const refused = expectErrCode(
      await t.run('run.machine.spindle', { on: true, rpm: 12000 }),
      'run.state',
    )
    expect(refused.issues[0]?.rule).toBe('spindleNotIdle')
    expect(refused.message).toContain('stop the jog first')
    expect(t.status().state).toBe('Jog')
    expectOk(await t.run('run.machine.jogCancel', {}))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    // on again in Idle: the override left at 150 % goes back to 100 %, so 9000 rpm turns
    expectOk(await t.run('run.machine.spindle', { on: true, rpm: 9000 }))
    expect(await waitFor(() => t.status().spindle === 9000)).toBe(true)
    expect(t.status().overrides?.spindle).toBe(100)
    expectOk(await t.run('run.machine.spindle', { on: false }))
    expect(t.status().spindle).toBe(0)
    // off when off: harmless
    expectOk(await t.run('run.machine.spindle', { on: false }))
  })

  it('RV1: a manual spindle has no spindle control; run.machine.spindle is no agent tool', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    expect(
      expectErrCode(await t.run('run.machine.spindle', { on: true, rpm: 12000 }), 'run.state')
        .issues[0]?.rule,
    ).toBe('manualSpindle')
    // off has no machine check
    expectOk(await t.run('run.machine.spindle', { on: false }))
  })

  it('DF243: run.machine.holdSpindle refuses a manual spindle and outside a held run', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    expect(
      expectErrCode(await t.run('run.machine.holdSpindle', { stop: true }), 'run.state').issues[0]
        ?.rule,
    ).toBe('manualSpindle')
    // a start has no machine check: nothing was stopped, nothing to do
    expectOk(await t.run('run.machine.holdSpindle', { stop: false }))
  })

  // alpha SF8: the test part's through hole is its deepest cut: the breakthrough and the Ø6 tip
  it('run.job.check says how far the cuts go below the stock (SF8)', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const checked = expectOk(await t.run('run.job.check', { planId: t.planId })) as {
      belowStock?: number
    }
    const tip = 3 / Math.tan((59 * Math.PI) / 180)
    expect(checked.belowStock).toBeCloseTo(DEFAULT_BREAKTHROUGH.metric + tip, 6)
  })

  it('run.job.check says that a later tool will not reach (DF1587)', async () => {
    const t = await setup()
    const exported = expectOk(await t.run('plan.export', { planId: t.planId, target: '/x.nc' }))
    const z = (exported as { travelFit: TravelFit[] }).travelFit[2] as Required<TravelFit>
    expectOk(await t.open({ prepare: true }))
    const zero = async (at: number) => {
      const { mpos } = t.status()
      expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, mpos[2] - at] }))
      const r = expectOk(await t.run('run.job.check', { planId: t.planId })) as {
        findings: unknown[]
        warnings?: PlanWarning[]
      }
      expect(r.findings).toEqual([])
      return (r.warnings ?? []).filter((w) => w.rule === 'laterToolTravel')
    }
    // as low as the first tool may be: too low for the drill, which goes deeper
    const [first, drill] = z.tools as [ToolTravelFit, ToolTravelFit]
    const later = await zero(first.from + 0.01)
    expect(later.map((w) => w.params)).toMatchObject([{ end: 'low', toolNumber: 2 }])
    expect(later[0]!.params['by']).toBeCloseTo(first.min - drill.min - 0.01, 2)
    // the virtual machine has no tool lengths: no word of stickouts, and none where all fit
    expect(later[0]!.params).not.toHaveProperty('stickout')
    expect(await zero(drill.from + 0.01)).toEqual([])
    expect(await zero(first.to - 2)).toEqual([])
  })

  it('refuses a start that is not homed, a soft-limit violation and another machine copy', async () => {
    const t = await setup()
    expectOk(await t.open())
    let r = await t.job('run.job.start', { planId: t.planId })
    expect(expectErrCode(await r.result, 'run.state').toJSON().frames[0]?.data).toMatchObject({
      homed: false,
    })
    expectErrCode(await t.run('run.job.check', { planId: t.planId }), 'run.state')
    const home = await t.job('run.machine.home', {})
    expect(expectOk(await home.result)).toEqual({ workZero: [0, 0, 0] })
    // G54 at the home position: the part lies above the travel
    // (DF46) run.job.check says so first, without moving the machine
    const checked = expectOk(await t.run('run.job.check', { planId: t.planId })) as {
      findings: { rule: string }[]
    }
    expect(checked.findings.length).toBeGreaterThan(0)
    // DF169: and the tool change would move down there (its height is below that clearance)
    expect(
      checked.findings.every((f) => f.rule === 'softLimit' || f.rule === 'toolChangeLow'),
    ).toBe(true)
    r = await t.job('run.job.start', { planId: t.planId })
    const e = expectErrCode(await r.result, 'run.softLimit')
    expect((e.toJSON().frames[0]?.data as { findings: unknown[] }).findings.length).toBeGreaterThan(
      0,
    )
    // a plan with another machine copy
    const other = libraryInput(machineValues()) as { travel: object }
    const otherId = (
      (await t.s.run('library.machine.add', {
        values: { ...other, name: 'Other', travel: { ...other.travel, z: '90' } },
      })) as { id: string }
    ).id
    const plan2 = await t.s.create({ machineLibraryItemId: otherId })
    const d2 = createDispatcher({
      registry: expectOk(createAppRegistry()),
      doc: t.s.d.doc,
      ids: fakeIds(),
      services: {
        workers: createInProcessWorkers(),
        toolpaths: createToolpathCache(),
        machine: t.client,
      },
    })
    const { jobId } = expectOk(await d2.dispatch('run.job.start', { planId: plan2 }, agent))
      .value as { jobId: string }
    const mismatch = expectErrCode(await d2.job(jobId).unwrap().result, 'run.state')
    expect(mismatch.issues[0]?.rule).toBe('machineMismatch')
  })

  it('run.job.check finds nothing at a work zero inside the travel (DF46)', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const r = expectOk(await t.run('run.job.check', { planId: t.planId })) as {
      setupId: string
      findings: unknown[]
    }
    expect(r.findings).toEqual([])
    expect(r.setupId).toBe(t.s.plan(t.planId).setups[0]!.id)
    expect(t.status().state).toBe('Idle')
  })

  // docs/modes/run-tool-setter-outline.md#tests-plan (Commands)
  it('DF713: the check finds the soft limits the start refuses, where the travel is not [−travel, 0]', async () => {
    // HOMING_FORCE_SET_ORIGIN, homed front left: X and Y span [0, 800] (DF174)
    const t = await setup({
      homingCorner: 'frontLeft',
      virtualBuild: { letters: 'VMZHL', blocks: 35, rx: 254 },
    })
    const { planId, run, status } = t
    expectOk(await t.open({ prepare: true }))
    expect(status()).toMatchObject({ envelope: { forcedOrigin: true }, mpos: [0, 0, 0] })
    const z = status().workZero![2]
    type Found = { rule: string; params?: { axis?: string } }[]
    const at = async (x: number, y: number) => {
      const values = [-x, -y, -z]
      expectOk(await run('run.workZero.set', { axes: ['x', 'y', 'z'], values }))
      expect(status().workZero).toEqual([x, y, z])
      const checked = expectOk(await run('run.job.check', { planId })) as { findings: Found }
      const job = await t.job('run.job.start', { planId })
      return { found: checked.findings, job }
    }
    // inside [−800, 0], outside the travel: both find X and Y
    const out = await at(-450, -430)
    const refused = expectErrCode(await out.job.result, 'run.softLimit')
    const { findings } = refused.toJSON().frames[0]?.data as { findings: Found }
    expect(findings.map((f) => f.params?.axis)).toEqual(['x', 'y'])
    expect(out.found).toEqual(findings)
    // inside the travel, outside [−800, 0]: neither
    const inside = await at(350, 370)
    expect(inside.found).toEqual([])
    // it streams for a moment only, then waits at its first stop
    const started = ['streaming', 'toolChange', 'programPause']
    expect(await waitFor(() => started.includes(status().job?.phase ?? ''))).toBe(true)
    expectOk(await run('job.abort', { jobId: inside.job.jobId }))
    expectErrCode(await inside.job.result, 'op.aborted')
  })

  it('DF172 OT1: run.job.check returns the outline; the trace visits every vertex at the trace height', async () => {
    const file = '/files/square.nc'
    const square = [
      'G21 G90',
      'G0 Z5',
      'G0 X0 Y0',
      'G1 Z-1 F300',
      'G1 X30 F600',
      'G1 Y20',
      'G1 X0',
      'G1 Y0',
      'G0 Z5',
      'M2',
    ]
    const t = await setup({ part: unfacedPart, files: new Map([[file, square.join('\n')]]) })
    expectOk(await t.open({ prepare: true }))
    type Outline = { hull: [number, number][]; rect: [number, number][] }
    const plan = expectOk(await t.run('run.job.check', { planId: t.planId })) as {
      outline: Outline
    }
    expect(plan.outline.hull.length).toBeGreaterThanOrEqual(3)
    expect(plan.outline.rect).toHaveLength(4)
    // a resume's outline is that of the program from its start line on (inside the whole one)
    const full = expectOk(await t.run('run.job.check', { planId: t.planId, program: true })) as {
      program: { points: { line: number; kind: string }[] }
    }
    const pass = full.program.points.filter((p) => p.kind === 'pass').at(-1)!
    const at = expectOk(
      await t.run('run.job.check', { planId: t.planId, fromLine: pass.line }),
    ) as { outline: Outline }
    const xs = plan.outline.rect.map((p) => p[0])
    const ys = plan.outline.rect.map((p) => p[1])
    expect(at.outline.rect.length).toBeGreaterThan(0)
    expect(
      at.outline.rect.every(
        ([x, y]) =>
          x >= Math.min(...xs) - 1e-6 &&
          x <= Math.max(...xs) + 1e-6 &&
          y >= Math.min(...ys) - 1e-6 &&
          y <= Math.max(...ys) + 1e-6,
      ),
    ).toBe(true)
    // a file's feed moves: the 30 x 20 square, work coordinates
    const f = expectOk(await t.run('run.job.check', { file })) as { outline: Outline }
    expect(f.outline.hull).toEqual([
      [0, 0],
      [30, 0],
      [30, 20],
      [0, 20],
    ])
    // the trace's jogs on the virtual machine: every vertex at the trace height, never above the top
    const s = t.status()
    const env = s.envelope!
    const top = machineTopZ(env)
    const wco = [0, 1, 2].map((k) => s.mpos[k]! - s.wpos[k]!) as [number, number, number]
    const steps = expectOk(
      outlineTraceMoves({
        outline: f.outline.hull,
        from: s.mpos,
        wco,
        zeroLevel: s.zeroLevel,
        height: 5,
        top,
        envelope: env,
      }),
    )
    const z = traceZ({ wcoZ: wco[2], zeroLevel: s.zeroLevel, height: 5, top })
    let highest = -Infinity
    const visited: number[][] = []
    for (const st of steps) {
      expectOk(await t.run('run.machine.jog', { to: [...st.to], feed: 5000 }))
      expect(
        await waitFor(() => {
          const now = t.status()
          highest = Math.max(highest, now.mpos[2])
          return now.state === 'Idle' && now.mpos.every((v, i) => Math.abs(v - st.to[i]!) < 0.01)
        }),
      ).toBe(true)
      visited.push([...t.status().mpos])
    }
    expect(highest).toBeLessThanOrEqual(top + 1e-3)
    for (const [vx, vy] of f.outline.hull)
      expect(
        visited.some(
          ([x, y, mz]) =>
            Math.abs(x! - wco[0] - vx) < 0.01 &&
            Math.abs(y! - wco[1] - vy) < 0.01 &&
            Math.abs(mz! - z) < 0.01,
        ),
      ).toBe(true)
    expect(t.status().alarm).toBeUndefined()
  })

  it('v0.5 RV10: run.job.check and run.job.start follow a surface map of this setup and G54', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const setupId = t.s.plan(t.planId).setups[0]!.id
    const g54 = t.status().workZero
    // a 3 × 3 grid over −100…500, tilted 0.4 mm over 600 mm in X
    const map = {
      setupId,
      origin: [-100, -100],
      spacing: [300, 300],
      cols: 3,
      rows: 3,
      z: [0, 0.2, 0.4, 0, 0.2, 0.4, 0, 0.2, 0.4],
      workZero: [g54[0], g54[1]],
    }
    const plain = expectOk(await t.run('run.job.check', { planId: t.planId, program: true })) as {
      program: { lines: string[] }
      surface?: unknown
    }
    expect(plain.surface).toBeUndefined()
    const followed = expectOk(
      await t.run('run.job.check', { planId: t.planId, program: true, surfaceMap: map }),
    ) as { program: { lines: string[] }; surface: { maxDz: number; range: number } }
    expect(followed.surface.range).toBeCloseTo(0.4, 9)
    expect(followed.surface.maxDz).toBeGreaterThan(0)
    expect(followed.program.lines).not.toEqual(plain.program.lines)
    // another G54 X/Y, another setup, a malformed map, a file: refused before anything moves
    const moved = { ...map, workZero: [g54[0] + 1, g54[1]] }
    const e = expectErrCode(
      await t.run('run.job.check', { planId: t.planId, surfaceMap: moved }),
      'run.surfaceMap',
    )
    expect(e.issues[0]?.rule).toBe('zero')
    const other = await t.job('run.job.start', {
      planId: t.planId,
      surfaceMap: { ...map, setupId: 'other' },
    })
    expectErrCode(await other.result, 'run.surfaceMap')
    expectErrCode(
      await t.run('run.job.check', { planId: t.planId, surfaceMap: { ...map, cols: 'x' } }),
      'input.malformed',
    )
    expectErrCode(
      await t.run('run.job.check', { file: '/files/a.nc', surfaceMap: map }),
      'run.surfaceMap',
    )
    expect(t.status().state).toBe('Idle')
  })

  it('run.job.check { program: true } returns the checked program and its resume points (DF129 RC3)', async () => {
    const file = '/files/fusion-grbl.nc'
    const text = fs.readFileSync(new URL('./__fixtures__/fusion-grbl.nc', import.meta.url), 'utf8')
    const t = await setup({ part: unfacedPart, files: new Map([[file, text]]) })
    expectOk(await t.open({ prepare: true }))
    type Checked = {
      program?: {
        lines: string[]
        sections: { fromLine: number; label: string }[]
        points: { line: number; kind: string; label?: string }[]
      }
    }
    const plain = expectOk(await t.run('run.job.check', { planId: t.planId })) as Checked
    expect(plain.program).toBeUndefined()
    const full = expectOk(await t.run('plan.export', { planId: t.planId, target: '/x.nc' })) as {
      lines: number
    }
    const r = expectOk(await t.run('run.job.check', { planId: t.planId, program: true })) as Checked
    expect(r.program!.lines).toHaveLength(full.lines)
    expect(r.program!.sections.length).toBeGreaterThan(0)
    const points = r.program!.points
    expect(points[0]).toMatchObject({ kind: 'operation', label: expect.any(String) })
    expect(points.some((p) => p.kind === 'pass')).toBe(true)
    // each point is a line a check accepts as it is
    const pass = points.find((p) => p.kind === 'pass')!
    const at = expectOk(
      await t.run('run.job.check', { planId: t.planId, fromLine: pass.line, program: true }),
    ) as Checked & { resume: { fromLine: number } }
    expect(at.resume.fromLine).toBe(pass.line)
    expect(at.program!.points).toEqual(points)
    // a file: its prepared lines and points
    const f = expectOk(await t.run('run.job.check', { file, program: true })) as Checked
    expect(f.program!.lines).toEqual(prepareGcodeFile(text).lines)
    expect(f.program!.points.filter((p) => p.kind === 'operation')).toHaveLength(2)
  })

  it('starts a plan and a file at a line after a lead-in; refused when the program changed (DF129 RC2)', async () => {
    const file = '/files/fusion-grbl.nc'
    const text = fs.readFileSync(new URL('./__fixtures__/fusion-grbl.nc', import.meta.url), 'utf8')
    const t = await setup({ part: unfacedPart, files: new Map([[file, text]]) })
    expectOk(await t.open({ prepare: true }))
    const full = expectOk(await t.run('plan.export', { planId: t.planId, target: '/x.nc' })) as {
      lines: number
    }
    type Check = {
      findings: unknown[]
      resume: { fromLine: number; programHash: string; leadIn: string[]; before?: number }
    }
    // the last line snaps back to the last resume point; then a check right there
    const last = expectOk(
      await t.run('run.job.check', { planId: t.planId, fromLine: full.lines }),
    ) as Check
    const at = last.resume.before!
    const check = expectOk(
      await t.run('run.job.check', { planId: t.planId, fromLine: at }),
    ) as Check
    expect(check.findings).toEqual([])
    expect(check.resume).toMatchObject({ fromLine: at, before: at })
    expect(check.resume.leadIn).toContain('M5')
    expect(check.resume.leadIn.some((l) => l.startsWith('(DFYOM TOOL CHANGE'))).toBe(true)
    // from and fromLine together; a plan changed since: refused before anything moves
    const ops = t.s.plan(t.planId).setups[0]!.operations
    expect(
      expectErrCode(
        await t.run('run.job.check', { planId: t.planId, fromLine: 0 }),
        'input.malformed',
      ).issues[0]?.rule,
    ).toBe('range')
    const both = await t.job('run.job.start', { planId: t.planId, from: ops[0]!.id, fromLine: at })
    expect(expectErrCode(await both.result, 'input.malformed').issues[0]?.rule).toBe('oneOf')
    const changed = await t.job('run.job.start', {
      planId: t.planId,
      fromLine: at,
      programHash: '0'.repeat(64),
    })
    expect(expectErrCode(await changed.result, 'input.malformed').issues[0]?.rule).toBe(
      'programChanged',
    )
    expect(t.status().job).toBeUndefined()
    // the run: lead-in (waits at the tool), then the program from the line on, to the end
    const runToEnd = async (args: object) => {
      const { result } = await t.job('run.job.start', args)
      let finished = false
      void result.then(() => (finished = true))
      let toolChanges = 0
      for (;;) {
        expect(
          await waitFor(
            () => finished || /toolChange|programPause/.test(t.status().job?.phase ?? ''),
          ),
        ).toBe(true)
        if (finished) break
        if (t.status().job?.phase === 'toolChange') toolChanges++
        expectOk(await t.run('run.job.continue', { zIsRight: true }))
        await waitFor(() => finished || t.status().job?.phase === 'streaming')
      }
      return { summary: expectOk(await result) as { lines: number }, toolChanges }
    }
    // the earlier passes of its operation: the operator says they are cut (SF6)
    const plan = await runToEnd({
      planId: t.planId,
      fromLine: at,
      programHash: check.resume.programHash,
      piece: 'cut',
    })
    expect(plan.toolChanges).toBeGreaterThan(0)
    expect(plan.summary.lines).toBe(check.resume.leadIn.length + full.lines - at + 1)
    // DF563: no plan estimate after a start at a line (the export timed the whole program)
    expect(plan.summary).not.toHaveProperty('estimatedSeconds')
    expect(t.status().state).toBe('Idle')
    // a file (Q170): the second tool's operation start
    const fileLines = prepareGcodeFile(text).lines.length
    const fileCheck = expectOk(await t.run('run.job.check', { file, fromLine: fileLines })) as Check
    expect(fileCheck.findings).toEqual([])
    const fileAt = fileCheck.resume.before!
    const changedFile = await t.job('run.job.start', { file, fromLine: fileAt, programHash: 'x' })
    expect(expectErrCode(await changedFile.result, 'input.malformed').issues[0]?.message).toMatch(
      /file changed/,
    )
    const fileRun = await runToEnd({ file, fromLine: fileAt })
    expect(fileRun.toolChanges).toBe(1)
    expect(t.status().state).toBe('Idle')
  })

  it('an archived plan does not run', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    await t.s.toStatus(t.planId, 'archived')
    const d = createDispatcher({
      registry: expectOk(createAppRegistry()),
      doc: t.s.d.doc,
      ids: fakeIds(),
      services: {
        workers: createInProcessWorkers(),
        toolpaths: createToolpathCache(),
        machine: t.client,
      },
    })
    const { jobId } = expectOk(await d.dispatch('run.job.start', { planId: t.planId }, agent))
      .value as { jobId: string }
    expectErrCode(await d.job(jobId).unwrap().result, 'plan.status')
  })

  // DF78: docs/modes/alignment.md#run-the-alignment-step, #ticks-and-the-confirm-gate
  it('an agent runs the alignment step on the virtual machine; the start waits for it', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const setupId = t.s.plan(t.planId).setups[0]!.id
    expectErrCode(
      await t.run('run.align.goto', { planId: t.planId, setupId, to: 'zero' }),
      'run.state',
    )
    expectOk(
      await t.run(
        'plan.alignment.set',
        {
          planId: t.planId,
          setupId,
          points: [{ name: 'Back right', source: { corner: 'top back right' } }],
        },
        ui,
      ),
    )
    // the gate: a setup with points does not start before its step is confirmed
    let r = await t.job('run.job.start', { planId: t.planId })
    expect(expectErrCode(await r.result, 'run.state').issues[0]?.rule).toBe('alignmentPending')
    const none = expectErrCode(await t.run('run.align.tick', { confirm: true }), 'run.state')
    expect(none.issues[0]?.rule).toBe('noAlignment')
    const idleAt = (x: number, y: number) =>
      waitFor(() => {
        const s = t.status()
        return (
          s.state === 'Idle' && Math.abs(s.wpos[0] - x) < 0.01 && Math.abs(s.wpos[1] - y) < 0.01
        )
      })
    // the work zero first, then the point (next wraps)
    expect(
      expectOk(await t.run('run.align.goto', { planId: t.planId, setupId, to: 'zero' })),
    ).toEqual({ current: 'zero', target: [0, 0] })
    expect(await idleAt(0, 0)).toBe(true)
    expect(t.status().alignment).toMatchObject({ setupId, current: 'zero', confirmed: false })
    const point = t.status().alignment!.entries[1]!
    expect(point.name).toBe('Back right')
    const far = expectErrCode(await t.run('run.align.tick', { entry: point.id }), 'run.state')
    expect(far.issues[0]?.rule).toBe('notAtPoint')
    expectOk(await t.run('run.align.tick', { entry: 'zero' }))
    const next = expectOk(
      await t.run('run.align.goto', { planId: t.planId, setupId, to: 'next' }),
    ) as { current: string; target: [number, number] }
    expect(next.current).toBe(point.id)
    expect(await idleAt(...next.target)).toBe(true)
    // the pointer stays at the clearance height above the top
    expect(t.status().wpos[2]).toBeGreaterThan(0)
    expectOk(await t.run('run.align.tick', { entry: point.id }))
    expect(
      expectOk(await t.run('run.align.tick', { confirm: true })) as { confirmed: boolean },
    ).toMatchObject({ confirmed: true, skipped: [] })
    // a G54 X/Y change clears the ticks and the confirmation
    expectOk(
      await t.run('run.workZero.set', {
        axes: ['x', 'y'],
        values: [next.target[0] + 1, next.target[1], 0],
      }),
    )
    expect(await waitFor(() => t.status().alignment?.confirmed === false)).toBe(true)
    expect(t.status().alignment!.entries.every((e) => !e.ticked)).toBe(true)
    const unticked = expectErrCode(await t.run('run.align.tick', { confirm: true }), 'run.state')
    expect(unticked.issues[0]?.rule).toBe('unticked')
    expect(
      expectOk(await t.run('run.align.tick', { confirm: true, skipUnticked: true })),
    ).toMatchObject({ confirmed: true, skipped: ['zero', point.id] })
    // confirmed at this G54: the run starts
    r = await t.job('run.job.start', { planId: t.planId })
    let ended = false
    void r.result.then(() => (ended = true))
    expect(await waitFor(() => ended || t.status().job !== undefined)).toBe(true)
    if (!ended) expectOk(await t.run('job.abort', { jobId: r.jobId }))
    const outcome = await r.result
    if (outcome.isErr()) expect(outcome.unwrapErr().code).not.toBe('run.state')
  })

  // DF1656: docs/modes/alignment.md#skip-the-step-df1656
  describe('run.align.skip', () => {
    /** Two setups, the second with one alignment point. */
    const withPoint = async () => {
      const t = await setup({ bottom: true })
      const [first, second] = t.s.plan(t.planId).setups
      const [other, setupId] = [first!.id, second!.id]
      const points = [{ name: 'Back right', source: { corner: 'top back right' } }]
      expectOk(await t.run('plan.alignment.set', { planId: t.planId, setupId, points }, ui))
      const skip = (id = setupId) =>
        t.run('run.align.skip', { planId: t.planId, setupId: id }, ui) as Promise<
          AppResult<AlignmentStep>
        >
      /** The start's gate for the second setup. */
      const gate = () => {
        const plan = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
        const dto = plan.setups.find((s) => s.id === setupId)!
        expect(dto.alignment).toHaveLength(1)
        return alignmentGate(t.client.alignmentStep(), t.planId, dto, t.status(), 'test')
      }
      return { t, other, setupId, points, skip, gate }
    }

    it('confirms without a started step and without a move; the start is free', async () => {
      const { t, setupId, skip, gate } = await withPoint()
      expectOk(await t.open({ prepare: true }))
      expectErrCode(gate(), 'run.state')
      const at = [...t.status().mpos]
      const step = expectOk(await skip())
      expect(step).toMatchObject({ planId: t.planId, setupId, confirmed: true })
      expect(step.skipped).toEqual(step.entries.map((e) => e.id))
      expect(step.entries).toHaveLength(2)
      expect(t.status().alignment).toEqual(step)
      expect(t.status()).toMatchObject({ state: 'Idle', mpos: at })
      expectOk(gate())
    })

    it('keeps the ticks of a started step and records the rest', async () => {
      const { t, setupId, skip } = await withPoint()
      expectOk(await t.open({ prepare: true }))
      expectOk(await t.run('run.align.goto', { planId: t.planId, setupId, to: 'zero' }))
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      expectOk(await t.run('run.align.tick', { entry: 'zero' }))
      const step = expectOk(await skip())
      expect(step.skipped).toEqual([step.entries[1]!.id])
    })

    it('a work zero changed after it clears the confirmation', async () => {
      const { t, skip, gate } = await withPoint()
      expectOk(await t.open({ prepare: true }))
      expectOk(await skip())
      expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [3, 0, 0] }))
      expect(await waitFor(() => t.status().alignment?.confirmed === false)).toBe(true)
      expect(t.status().alignment?.skipped).toEqual([])
      expectErrCode(gate(), 'run.state')
    })

    it('refuses without a connection and not homed', async () => {
      const { t, skip } = await withPoint()
      expectErrCode(await skip(), 'run.notConnected')
      expectOk(await t.open())
      expect(t.status().homed).toBe(false)
      expectErrCode(await skip(), 'run.state')
      expect(t.status().alignment).toBeUndefined()
    })

    it('refuses while a job runs', async () => {
      const { t, other, skip } = await withPoint()
      expectOk(await t.open({ prepare: true, timeScale: 1 }))
      const r = await t.job('run.job.start', { planId: t.planId, setupId: other })
      expect(await waitFor(() => t.status().job !== undefined)).toBe(true)
      expectErrCode(await skip(), 'run.busy')
      expectOk(await t.run('job.abort', { jobId: r.jobId }))
      await r.result
    })

    it('holds for its own setup only', async () => {
      const { t, other, points, skip, gate } = await withPoint()
      expectOk(await t.open({ prepare: true }))
      expect(expectErrCode(await skip(other), 'run.state').issues[0]?.rule).toBe('noAlignment')
      expect(expectErrCode(await skip('nope'), 'input.malformed').issues[0]?.rule).toBe(
        'unknownSetup',
      )
      // the other setup gets a point and is skipped: this one still waits
      expectOk(await t.run('plan.alignment.set', { planId: t.planId, setupId: other, points }, ui))
      expectOk(await skip(other))
      expect(expectErrCode(gate(), 'run.state').issues[0]?.rule).toBe('alignmentPending')
    })
  })

  // DF1669: docs/modes/alignment.md#going-on-with-a-stopped-run-df1669
  it('a run stopped by an alarm goes on without its alignment; another piece waits for it', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const { id: setupId, operations } = t.s.plan(t.planId).setups[0]!
    const points = [{ name: 'Back right', source: { corner: 'top back right' } }]
    expectOk(await t.run('plan.alignment.set', { planId: t.planId, setupId, points }, ui))
    expectOk(await t.run('run.align.skip', { planId: t.planId, setupId }, ui))
    const { result } = await runIntoLongCut(t)
    // chips on the limit switch
    expectOk(await t.client.simulateInput('x', true))
    expectErrCode(await result, 'machine.alarm')
    expectOk(await t.client.simulateInput('x', false))
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    // the alarm lost the position, and the step with it
    expect(t.status().alignment).toBeUndefined()
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    expect(t.status().lastRun).toMatchObject({ planId: t.planId, setupId })
    expect(t.status().lastRun?.outcome).not.toBe('done')
    const rule = async (args: object) => {
      const r = await t.job('run.job.start', { planId: t.planId, ...args })
      let ended = false
      void r.result.then(() => (ended = true))
      await waitFor(() => ended || t.status().job !== undefined)
      if (!ended) await t.run('job.abort', { jobId: r.jobId })
      const end = await r.result
      return end.isErr() ? end.unwrapErr().issues[0]?.rule : undefined
    }
    expect(await rule({})).toBe('alignmentPending')
    expect(await rule({ from: operations[1]!.id, piece: 'new' })).toBe('alignmentPending')
    expect(await rule({ from: operations[1]!.id })).not.toBe('alignmentPending')
  })

  it('job.pause holds, job.resume resumes, job.abort stops; close is refused while running', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const { jobId, result } = await runIntoLongCut(t)
    expectErrCode(await t.run('run.connection.close', {}), 'run.busy')
    expectErrCode(await t.run('run.job.continue', { jobId, toolChange: 1 }), 'run.state')
    expect(
      checkNoRunJob({ get: () => t.d.job(jobId), list: () => [t.d.job(jobId).unwrap()] }).isErr(),
    ).toBe(true)
    expectOk(await t.run('job.pause', { jobId }))
    expect(await waitFor(() => t.status().job?.phase === 'held')).toBe(true)
    expectOk(await t.run('job.resume', { jobId }))
    expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
    expectOk(await t.run('run.timeScale.set', { scale: 'max' }))
    expectOk(await t.run('job.abort', { jobId }))
    expectErrCode(await result, 'op.aborted')
    expect(await waitFor(() => t.status().job === undefined)).toBe(true)
    expect(t.status().alarm).toBeUndefined()
    expect(
      checkNoRunJob({ get: () => t.d.job(jobId), list: () => [t.d.job(jobId).unwrap()] }).isOk(),
    ).toBe(true)
  })

  it('job.pause of a run is paused only once the controller reports Hold:0, never while decelerating (DF82)', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const { jobId, result } = await runIntoLongCut(t)
    const handle = t.d.job(jobId).unwrap()
    expect(handle.pausable).toBe(true)
    // every status the machine reports while job.pause is pending: the job is never paused then
    const seen: { state: string; job: string }[] = []
    const off = t.client.onStatus((s) => seen.push({ state: s.state, job: handle.state }))
    const paused = expectOk(await t.run('job.pause', { jobId }))
    off()
    expect(paused).toEqual({ state: 'paused' })
    expect(handle.state).toBe('paused')
    expect(t.status().state).toBe('Hold:0')
    expect(t.status().job?.phase).toBe('held')
    for (const s of seen) if (s.state !== 'Hold:0') expect(s.job).toBe('running')
    // job.pause again is a no-op; job.resume is a cycle start
    expectOk(await t.run('job.pause', { jobId }))
    const held = t.status().mpos.join()
    expectOk(await t.run('job.resume', { jobId }))
    expect(handle.state).toBe('running')
    // Hardening DF624: the machine moves on from where it held, no longer held
    expect(
      await waitFor(() => t.status().job?.phase !== 'held' && t.status().mpos.join() !== held),
    ).toBe(true)
    expect(t.status().job?.phase).toBe('streaming')
    expectOk(await t.run('run.timeScale.set', { scale: 'max' }))
    expectOk(await t.run('job.abort', { jobId }))
    expectErrCode(await result, 'op.aborted')
  })

  it('job.pause before the stream starts parks the run before anything moves; resume starts it (DF82)', async () => {
    let pausing: Promise<AppResult<unknown>> | undefined
    let pauseNow: (jobId: string) => void = () => {}
    const t = await setup({
      wrap: (c) =>
        new Proxy(c, {
          get: (target, key) => {
            if (key === 'reserve')
              return (jobId: string) => {
                const r = target.reserve(jobId)
                // while the program is exported (the job prepares, nothing streams yet)
                pauseNow(jobId)
                return r
              }
            const v = Reflect.get(target, key) as unknown
            return typeof v === 'function' ? (v as () => unknown).bind(target) : v
          },
        }),
    })
    pauseNow = (jobId) => {
      pausing = t.run('job.pause', { jobId })
    }
    expectOk(await t.open({ prepare: true }))
    const { jobId, result } = await t.job('run.job.start', { planId: t.planId })
    expect(await waitFor(() => pausing !== undefined)).toBe(true)
    expect(expectOk(await pausing!)).toEqual({ state: 'paused' })
    // parked: the export finishes, but the stream waits for job.resume
    await sleep(300)
    expect(t.d.job(jobId).unwrap().state).toBe('paused')
    expect(t.status().job).toBeUndefined()
    expect(t.status().state).toBe('Idle')
    expectOk(await t.run('job.resume', { jobId }))
    expect(await waitFor(() => t.status().job?.jobId === jobId)).toBe(true)
    expectOk(await t.run('job.abort', { jobId }))
    expectErrCode(await result, 'op.aborted')
  })

  it('job.abort of a run parked before its stream ends it without moving (DF82)', async () => {
    let pausing: Promise<AppResult<unknown>> | undefined
    let pauseNow: (jobId: string) => void = () => {}
    const t = await setup({
      wrap: (c) =>
        new Proxy(c, {
          get: (target, key) => {
            if (key === 'reserve')
              return (jobId: string) => {
                const r = target.reserve(jobId)
                pauseNow(jobId)
                return r
              }
            const v = Reflect.get(target, key) as unknown
            return typeof v === 'function' ? (v as () => unknown).bind(target) : v
          },
        }),
    })
    pauseNow = (jobId) => {
      pausing = t.run('job.pause', { jobId })
    }
    expectOk(await t.open({ prepare: true }))
    const { jobId, result } = await t.job('run.job.start', { planId: t.planId })
    expect(await waitFor(() => pausing !== undefined)).toBe(true)
    expectOk(await pausing!)
    expectOk(await t.run('job.abort', { jobId }))
    expectErrCode(await result, 'op.aborted')
    expect(t.status().job).toBeUndefined()
    expect(t.status().state).toBe('Idle')
    // the reservation is released: the machine takes commands again
    expectOk(await t.run('run.machine.jog', { by: [0, 0, -1], feed: 300 }, ui))
  })

  it('a stopped run is resumed at its operation: waits at the tool, probe Z, runs to the end (M5, M7)', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const ops = t.s.plan(t.planId).setups[0]!.operations
    const full = expectOk(await t.run('plan.export', { planId: t.planId, target: '/x.nc' })) as {
      lines: number
    }
    // stop at the first tool change that waits: the run stopped in that tool's operation
    const first = await t.job('run.job.start', { planId: t.planId })
    for (;;) {
      // the manual spindle's speed prompts (M0) come first
      expect(await waitFor(() => /toolChange|programPause/.test(t.status().job?.phase ?? ''))).toBe(
        true,
      )
      if (t.status().job?.phase === 'toolChange') break
      expectOk(await t.run('run.job.continue', { zIsRight: true }))
      await waitFor(() => t.status().job?.phase === 'streaming')
    }
    const waiting = t.status().job!
    expect(waiting.plan).toEqual({
      planId: t.planId,
      planName: t.s.plan(t.planId).name,
      setupId: t.s.plan(t.planId).setups[0]!.id,
      setupName: t.s.plan(t.planId).setups[0]!.name,
      setup: 1,
      setups: 1,
    })
    const stoppedIn = waiting.planOperationId!
    expect(ops.findIndex((o) => o.id === stoppedIn)).toBeGreaterThan(0)
    expectOk(await t.run('job.abort', { jobId: first.jobId }))
    expectErrCode(await first.result, 'op.aborted')
    expect(await waitFor(() => t.status().job === undefined)).toBe(true)
    expect(t.status().lastRun).toEqual({
      jobId: first.jobId,
      planId: t.planId,
      setupId: t.s.plan(t.planId).setups[0]!.id,
      outcome: 'stopped',
      planOperationId: stoppedIn,
      planHash: runPlanHash(t.s.plan(t.planId), t.s.plan(t.planId).setups[0]!.id),
      operations: ops.map((o) => o.id),
      // DF135 C2: the operations before the one it stopped in (cut-state.md#marking)
      finished: ops
        .slice(
          0,
          ops.findIndex((o) => o.id === stoppedIn),
        )
        .map((o) => o.id),
    })
    // not an operation of the setup
    const bad = await t.job('run.job.start', { planId: t.planId, from: 'nope' })
    expect(expectErrCode(await bad.result, 'input.malformed').issues[0]?.rule).toBe(
      'unknownOperation',
    )
    // resume: the run waits at the operation's tool first, even if it is in the spindle
    const resumed = await t.job('run.job.start', {
      planId: t.planId,
      from: stoppedIn,
      piece: 'same',
    })
    let finished = false
    void resumed.result.then(() => (finished = true))
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    expect(t.status().lastRun).toBeUndefined()
    expect(t.status().job?.planOperationId).toBe(stoppedIn)
    const before = t.status().workZero
    // the facing's last One way row runs off the stock's far side (DF1003): the tool waits beside
    // the stock, where a plate lies on the bed (SM5b); over the faced top first
    const w = t.status().wpos
    expectOk(await t.run('run.machine.jog', { by: [20 - w[0], 20 - w[1], 0], feed: 3000 }))
    expect(
      await waitFor(
        () =>
          t.status().state === 'Idle' &&
          Math.hypot(t.status().wpos[0] - 20, t.status().wpos[1] - 20) < 5e-3,
      ),
    ).toBe(true)
    // the virtual plate under the tool at the clearance height, on the simulated stock as cut
    // (DF227 SM5): the top the test part's facing lowered by 0.5 mm
    // (jogged there: the wait names no spot, DF1692)
    const probe = await t.job('run.machine.probeZ', {
      plateThickness: 5,
      feed: 500,
      overSurface: true,
    })
    const probed = expectOk(await probe.result) as { workZero: number[] }
    expect(probed.workZero[2]).toBeCloseTo(before[2] - 0.5, 3)
    for (;;) {
      const job = t.status().job
      if (finished) break
      if (job?.phase === 'toolChange' || job?.phase === 'programPause') {
        expectOk(await t.run('run.job.continue', { zIsRight: true }))
        await waitFor(() => finished || t.status().job?.phase === 'streaming')
      } else await waitFor(() => finished || t.status().job?.phase !== 'streaming', 5_000)
    }
    const summary = expectOk(await resumed.result) as { lines: number }
    expect(summary.lines).toBeLessThan(full.lines)
    expect(t.status().lastRun).toMatchObject({ jobId: resumed.jobId, outcome: 'done' })
    expect(t.status().lastRun?.planOperationId).toBeUndefined()
    // DF135 C2: the resumed run keeps what the stopped one finished; the virtual machine is no
    // real run, so nothing is marked
    expect(t.status().lastRun?.finished).toEqual(ops.map((o) => o.id))
    expect(t.status().lastRun?.real).toBeUndefined()
    const part = t.s.d.doc.parts[t.s.partId]!
    expect(runCutMarks(t.status().lastRun, t.s.plan(t.planId), part)).toEqual({
      kind: 'none',
      reason: 'notReal',
    })
  })

  it('DF135 C2 test seam: with virtualCutMarks a virtual run to the end counts as real', async () => {
    const t = await setup({ virtualCutMarks: true })
    expectOk(await t.open({ prepare: true }))
    const run = await t.job('run.job.start', { planId: t.planId })
    let finished = false
    void run.result.then(() => (finished = true))
    for (;;) {
      const waiting = () => /toolChange|programPause/.test(t.status().job?.phase ?? '')
      expect(await waitFor(() => finished || waiting())).toBe(true)
      if (finished) break
      const job = t.status().job!
      const which =
        job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
      expectOk(await t.run('run.job.continue', { jobId: run.jobId, ...which, zIsRight: true }))
      await waitFor(() => finished || t.status().job?.phase === 'streaming')
    }
    expectOk(await run.result)
    const plan = t.s.plan(t.planId)
    const last = t.status().lastRun!
    expect(last).toMatchObject({ outcome: 'done', real: true })
    expect(last.finished).toEqual(plan.setups[0]!.operations.map((o) => o.id))
    expect(runCutMarks(last, plan, t.s.d.doc.parts[t.s.partId]!).kind).toBe('mark')
  })

  it('a run stopped, the plan edited and finalized again, resumes from the current plan (DF85)', async () => {
    const programs: string[][] = []
    const t = await setup({
      wrap: (c) =>
        new Proxy(c, {
          get: (target, key) => {
            if (key === 'startJob')
              return async (...a: Parameters<MachineClient['startJob']>) => {
                programs.push([...a[1].lines])
                return target.startJob(...a)
              }
            const v = Reflect.get(target, key) as unknown
            return typeof v === 'function' ? (v as () => unknown).bind(target) : v
          },
        }),
    })
    const plan = () => t.d.doc.plans[t.planId]!
    const setupId = plan().setups[0]!.id
    for (const status of ['settledDesign', 'finalized'])
      expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
    expectOk(await t.open({ prepare: true }))
    const first = await t.job('run.job.start', { planId: t.planId })
    // stop at the first tool change that waits
    for (;;) {
      expect(await waitFor(() => /toolChange|programPause/.test(t.status().job?.phase ?? ''))).toBe(
        true,
      )
      if (t.status().job?.phase === 'toolChange') break
      expectOk(await t.run('run.job.continue', { zIsRight: true }))
      await waitFor(() => t.status().job?.phase === 'streaming')
    }
    const stoppedIn = t.status().job!.planOperationId!
    expectOk(await t.run('job.abort', { jobId: first.jobId }))
    expectErrCode(await first.result, 'op.aborted')
    expect(await waitFor(() => t.status().job === undefined)).toBe(true)
    const last = t.status().lastRun!
    expect(last.planHash).toBe(runPlanHash(plan(), setupId))
    // finalized is read-only: back to Settled design, fix the stopped operation's feeds,
    // finalize again
    expectErrCode(
      await t.run(
        'plan.operation.update',
        {
          planId: t.planId,
          planOperationId: stoppedIn,
          passes: [{ feeds: { overrides: { feedRate: '137', plungeRate: '137' } } }],
        },
        ui,
      ),
      'plan.status',
    )
    expectOk(await t.run('plan.status.set', { planId: t.planId, status: 'settledDesign' }, ui))
    expectOk(
      await t.run(
        'plan.operation.update',
        {
          planId: t.planId,
          planOperationId: stoppedIn,
          passes: [{ feeds: { overrides: { feedRate: '137', plungeRate: '137' } } }],
        },
        ui,
      ),
    )
    expectOk(await t.run('plan.status.set', { planId: t.planId, status: 'finalized' }, ui))
    // the stopped operation keeps its id; the plan's hash says it changed
    expect(plan().setups[0]!.operations.some((o) => o.id === stoppedIn)).toBe(true)
    expect(runPlanHash(plan(), setupId)).not.toBe(last.planHash)
    // status changes alone do not count as a change
    const hashNow = runPlanHash(plan(), setupId)
    expectOk(await t.run('plan.status.set', { planId: t.planId, status: 'settledDesign' }, ui))
    expect(runPlanHash(plan(), setupId)).toBe(hashNow)
    expectOk(await t.run('plan.status.set', { planId: t.planId, status: 'finalized' }, ui))
    // the resume is exported from the plan as it is now: the stopped operation at F137
    const resumed = await t.job('run.job.start', {
      planId: t.planId,
      from: stoppedIn,
      piece: 'same',
    })
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    const program = programs.at(-1)!
    expect(programs.length).toBe(2)
    expect(program.some((l) => /F137\b/.test(l))).toBe(true)
    expect(programs[0]!.some((l) => /F137\b/.test(l))).toBe(false)
    await cutFromWait(t)
    expectOk(await t.run('job.abort', { jobId: resumed.jobId }))
    expectErrCode(await resumed.result, 'op.aborted')
    expect(await waitFor(() => t.status().lastRun?.jobId === resumed.jobId)).toBe(true)
    expect(t.status().lastRun?.planHash).toBe(runPlanHash(plan(), setupId))
  })

  it('a run of an inUse plan stopped: its duplicate, edited, resumes the run (DF85)', async () => {
    const t = await setup()
    const plan = () => t.d.doc.plans[t.planId]!
    const setupId = plan().setups[0]!.id
    for (const status of ['settledDesign', 'finalized', 'inUse'])
      expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
    expectOk(await t.open({ prepare: true }))
    const first = await t.job('run.job.start', { planId: t.planId })
    for (;;) {
      expect(await waitFor(() => /toolChange|programPause/.test(t.status().job?.phase ?? ''))).toBe(
        true,
      )
      if (t.status().job?.phase === 'toolChange') break
      expectOk(await t.run('run.job.continue', { zIsRight: true }))
      await waitFor(() => t.status().job?.phase === 'streaming')
    }
    const stoppedIn = t.status().job!.planOperationId!
    expectOk(await t.run('job.abort', { jobId: first.jobId }))
    expectErrCode(await first.result, 'op.aborted')
    expect(await waitFor(() => t.status().job === undefined)).toBe(true)
    const last = t.status().lastRun!
    expect(last.planId).toBe(t.planId)
    // inUse never steps back: the fix goes into a duplicate, and a copy of that copy
    const { planId: copy } = expectOk(await t.run('plan.duplicate', { planId: t.planId }, ui)) as {
      planId: string
    }
    const { planId: copy2 } = expectOk(await t.run('plan.duplicate', { planId: copy }, ui)) as {
      planId: string
    }
    expectOk(
      await t.run(
        'plan.operation.update',
        {
          planId: copy,
          planOperationId: stoppedIn,
          passes: [{ feeds: { overrides: { feedRate: '137' } } }],
        },
        ui,
      ),
    )
    // both copies are the run's plan; another plan of the project is not
    expect(isRunPlan(t.d.doc.plans[copy]!, last.planId!)).toBe(true)
    expect(isRunPlan(t.d.doc.plans[copy2]!, last.planId!)).toBe(true)
    expect(isRunPlan(plan(), copy)).toBe(false)
    expect(runPlanHash(t.d.doc.plans[copy]!, setupId)).not.toBe(last.planHash)
    // the resume runs the copy from the stopped operation (its ids kept by the copy)
    const resumed = await t.job('run.job.start', { planId: copy, from: stoppedIn, piece: 'same' })
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    expect(t.status().job?.planOperationId).toBe(stoppedIn)
    await cutFromWait(t)
    expectOk(await t.run('job.abort', { jobId: resumed.jobId }))
    expectErrCode(await resumed.result, 'op.aborted')
    expect(await waitFor(() => t.status().lastRun?.jobId === resumed.jobId)).toBe(true)
    expect(t.status().lastRun?.planId).toBe(copy)
  })

  it('the host exiting fails the job with machine.connection and closes the connection', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true, timeScale: 1 }))
    const { result } = await t.job('run.job.start', { planId: t.planId })
    expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
    t.client.close() // as a crash: the host is gone
    expectErrCode(await result, 'machine.connection')
    expect(t.status().connection.state).toBe('closed')
    // a fresh host on the next open
    expectOk(await t.open())
  })

  it('a work zero moved during the export never streams: refused, or the job refuses', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const before = t.status().workZero
    const { jobId, result } = await t.job('run.job.start', { planId: t.planId })
    const moved = await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, -150] })
    if (moved.isOk()) {
      // the change got in before the reservation: the host's re-check refuses the start
      expectErrCode(await result, 'run.state')
      return
    }
    expectErrCode(moved, 'run.busy')
    // the job streams with the G54 it was checked with
    expect(await waitFor(() => t.status().job !== undefined)).toBe(true)
    expect(t.status().workZero).toEqual(before)
    expectOk(await t.run('job.abort', { jobId }))
    expectErrCode(await result, 'op.aborted')
  })

  it('a job.abort while the start reply is on its way still stops the job (op.aborted)', async () => {
    // The host already streams; the abort lands before the client's startJob has resolved, so
    // before the job binds its controls. It was lost: the job ran on into its M0 pause and hung.
    let abortNow = async (_jobId: string): Promise<void> => {}
    const t = await setup({
      wrap: (c) =>
        new Proxy(c, {
          get: (target, key) => {
            if (key === 'startJob')
              return async (...a: Parameters<MachineClient['startJob']>) => {
                const r = await target.startJob(...a)
                await abortNow(a[0])
                return r
              }
            const v = Reflect.get(target, key) as unknown
            return typeof v === 'function' ? (v as () => unknown).bind(target) : v
          },
        }),
    })
    abortNow = async (jobId) => void expectOk(await t.run('job.abort', { jobId }))
    expectOk(await t.open({ prepare: true }))
    const { result } = await t.job('run.job.start', { planId: t.planId })
    expectErrCode(await result, 'op.aborted')
    expect(await waitFor(() => t.status().job === undefined)).toBe(true)
  })

  it('app quit (shutdown) stops a running job with the reset, then ends the host', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true, timeScale: 1 }))
    const { result } = await t.job('run.job.start', { planId: t.planId })
    expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
    await t.client.shutdown(3000)
    expectErrCode(await result, 'op.aborted')
    expect(t.status().connection.state).toBe('closed')
  })
})

describe('machine client', () => {
  it('a lost connection closes it; the next open starts a fresh host', async () => {
    let spawned = 0
    const client = new MachineClient({
      logLevel: 'warn',
      factory: (events) => {
        spawned++
        return {
          post: (raw) => {
            const m = raw as { type: string; requestId?: string }
            const send = (x: unknown) => queueMicrotask(() => events.message(x))
            if (m.type === 'init') send({ type: 'ready', protocol: 1 })
            if (m.type === 'connect') {
              send({
                type: 'reply',
                requestId: m.requestId,
                result: {
                  ok: true,
                  value: {
                    target: 'virtual',
                    version: '1.1h',
                    settings: {},
                    workZero: [0, 0, 0],
                    modes: [],
                    homed: true,
                  },
                },
              })
              send({ type: 'event', kind: 'connectionLost', data: { reason: 'cable' } })
            }
          },
          terminate: () => queueMicrotask(() => events.exit(null)),
        }
      },
    })
    clients.push(client)
    const target = { kind: 'virtual' as const, settings: {}, homing: true, timeScale: 1 as const }
    expectOk(await client.connect({ ...target, machineKey: 'k' }))
    await waitFor(() => client.status().connection.state === 'closed', 1000)
    expect(client.status().connection.state).toBe('closed')
    expect(client.target).toBeUndefined()
    // the windows learn that the machine was let go of without a reset (run-machine.md M2)
    expect(client.status().connection.lost).toEqual({ target: 'virtual' })
    const again = client.connect({ ...target, machineKey: 'k' })
    // the next connect clears it (this fake host then loses it again)
    expect(client.status().connection.lost).toBeUndefined()
    expectOk(await again)
    expect(spawned).toBe(2)
  })

  it.each(['virtual', 'serial'] as const)(
    'DF342: a lost open %s connection: the virtual host stays for the reconnect, a serial one ends',
    async (kind) => {
      let spawned = 0
      let terminated = 0
      const lose: Array<() => void> = []
      const client = new MachineClient({
        logLevel: 'warn',
        factory: (events) => {
          spawned++
          lose.push(() =>
            events.message({ type: 'event', kind: 'connectionLost', data: { reason: 'cable' } }),
          )
          return {
            post: (raw) => {
              const m = raw as { type: string; requestId?: string }
              const send = (x: unknown) => queueMicrotask(() => events.message(x))
              if (m.type === 'init') send({ type: 'ready', protocol: 1 })
              if (m.type === 'connect')
                send({
                  type: 'reply',
                  requestId: m.requestId,
                  result: {
                    ok: true,
                    value: {
                      target: kind,
                      version: '1.1h',
                      settings: {},
                      workZero: [0, 0, 0],
                      modes: [],
                      homed: true,
                    },
                  },
                })
            },
            terminate: () => {
              terminated++
              queueMicrotask(() => events.exit(null))
            },
          }
        },
      })
      clients.push(client)
      const target = { kind: 'virtual' as const, settings: {}, homing: true, timeScale: 1 as const }
      expectOk(await client.connect({ ...target, machineKey: 'k' }))
      lose.at(-1)?.()
      await waitFor(() => client.status().connection.state === 'closed', 1000)
      expect(client.status().connection.state).toBe('closed')
      expect(client.status().connection.lost).toEqual({ target: kind })
      expect(terminated).toBe(kind === 'virtual' ? 0 : 1)
      expectOk(await client.connect({ ...target, machineKey: 'k' }))
      // the virtual reconnect reaches the kept host (its stock); a serial one a fresh host
      expect(spawned).toBe(kind === 'virtual' ? 1 : 2)
    },
  )

  it('an open right after a close starts a fresh host, not the one still exiting', async () => {
    // A worker or utility process ends some time after `terminate` (late under load). The next
    // connect went to that host, which answered nothing and then exited: "the machine host
    // exited" (seen in the split exit criteria, open/close per piece).
    let spawned = 0
    const client = new MachineClient({
      logLevel: 'warn',
      factory: (events) => {
        spawned++
        let dead = false
        return {
          post: (raw) => {
            if (dead) return
            const m = raw as { type: string; requestId?: string }
            const send = (x: unknown) => queueMicrotask(() => events.message(x))
            const reply = (value: unknown) =>
              send({ type: 'reply', requestId: m.requestId, result: { ok: true, value } })
            if (m.type === 'init') send({ type: 'ready', protocol: 1 })
            if (m.type === 'disconnect') reply(null)
            if (m.type === 'connect')
              reply({
                target: 'virtual',
                version: '1.1h',
                settings: {},
                workZero: [0, 0, 0],
                modes: [],
                homed: true,
              })
          },
          terminate: () => {
            dead = true
            setTimeout(() => events.exit(0), 20)
          },
        }
      },
    })
    clients.push(client)
    const target = { kind: 'virtual' as const, settings: {}, homing: true, timeScale: 1 as const }
    expectOk(await client.connect({ ...target, machineKey: 'k' }))
    expectOk(await client.disconnect())
    expectOk(await client.connect({ ...target, machineKey: 'k' }))
    expect(spawned).toBe(2)
    expect(client.status().connection.state).toBe('open')
    // the first host's exit, arriving now, leaves the new connection alone
    await sleep(40)
    expect(client.status().connection.state).toBe('open')
  })
})
