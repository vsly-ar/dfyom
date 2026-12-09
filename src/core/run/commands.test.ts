// Run commands with an in-process machine host (real timers, time scale max).
// Spec: docs/modes/run-v0.1.md#commands-and-queries, #run-job, #testing (Commands)
import { afterEach, describe, expect, it } from 'vitest'
import type { SimPreset } from './sim/column-map'
import { tileRange, type SimTiles, type SimTilesHeader } from './sim/tiles'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { fail, Ok, type AppResult } from '../../shared/result'
import type { ErrorCode } from '../../shared/errors/codes'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { agentSource, fakeIds, uiSource } from '../commands/testing'
import { deg, len, libraryInput, machineValues, num, rpm } from '../library/library.fixture'
import { planSetup, type PlanSetup } from '../plan/plan.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { systemTimerHost } from './clock'
import { checkNoRunJob, prepareWorkZero } from './commands'
import { goToMoves, goToSafeZ, machineTopZ } from './goto'
import { outlineTraceMoves, traceZ } from './outline-trace'
import { machineKeyOf } from './machine-key'
import { prepareGcodeFile } from './gcode-file'
import { resumePoints, scanProgram, stopResumePoint, type ResumePoint } from './recovery'
import type { RecordEntry } from './operation-record'
import { isRunPlan, runPlanHash } from './plan-hash'
import { runCutMarks } from './cut-marks'
import { topLevelUnits, unitOfOperation } from '../design/disabled'
import { MachineClient } from './host/client'
import { inProcessHostFactory } from './host/in-process'
import type { MachineService, RunStatus } from './service'
import { loopbackSerialPorts, type LoopbackOptions } from './grbl/loopback.fixture'
import { machineSettings } from './grbl/emulator/settings'
import { Machine } from '../library/machine'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { evaluatePart } from '../geometry/evaluate'
import { testKernel } from '../design/reference-compare.testing'
import type { EvaluationService } from '../design/evaluation'
import { planGeometryInput } from '../plan/plan'

// core stays environment-neutral (no node: imports, eslint): the built-in fs as gcode-file.test.ts
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, e: 'utf8'): string } }
  }
).process.getBuiltinModule('node:fs')

const region2d = nodeRegion2d()
const agent = agentSource()
const ui = uiSource()
const clients: MachineClient[] = []

afterEach(() => {
  for (const c of clients.splice(0)) c.close()
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Polls `cond` until it holds or `ms` of wall time passed (not a count of polls: a loaded
 * machine stretches each 5 ms sleep, and the budget must stay below the test's timeout). */
async function waitFor(cond: () => boolean, ms = 30_000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (cond()) return true
    await sleep(5)
  }
  return cond()
}

async function setup(
  opts: {
    machine?: boolean
    bottom?: boolean
    /** Wraps the client as the dispatcher's machine port (e.g. to delay a reply). */
    wrap?: (client: MachineClient) => MachineService
    /** Loopback serial ports; the emulator gets the library machine's settings plus these. */
    serial?: (settings: Record<number, number>) => LoopbackOptions
    /** gCode files by path for file runs (DF93). */
    files?: ReadonlyMap<string, string>
    /** The 2D geometry port (chamfers, DF137). */
    region2d?: boolean
    /** DF135 C2's test seam: virtual runs count as real for the already-cut marks. */
    virtualCutMarks?: boolean
    /** DF174 test seam: the virtual machine's `[OPT:]` build. */
    virtualBuild?: { letters: string; blocks: number; rx: number }
    /** DF226 RO4: the machine's acceleration, mm/s² on every axis (before the plan copies it). */
    acceleration?: string
    /** DF227 SM4b: the app's remembered simulation quality. */
    simPreset?: SimPreset
    /** DF227 SM6: builds the part instead of the test part (on a plan setup without one). */
    part?: (s: PlanSetup) => Promise<void>
    /** DF227 SM7: plans' parts evaluated in-process (the compare with the simulated stock). */
    evaluations?: boolean
  } = {},
) {
  const s: PlanSetup = await planSetup(opts.part === undefined ? {} : { part: false })
  if (opts.part !== undefined) {
    await opts.part(s)
    await s.run('project.apply', {})
  }
  if (opts.acceleration !== undefined) {
    const a = opts.acceleration
    await s.run('library.machine.update', {
      id: s.machineId,
      revision: 1,
      values: { ...libraryInput(machineValues()), acceleration: { x: a, y: a, z: a } },
    })
  }
  // a bottom facing too: setups Bottom, Top (task E2)
  if (opts.bottom === true)
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const ops = s.plan(planId).setups.at(-1)!.operations
  for (const op of ops.filter((o) => ops[1] !== undefined && o.tool === ops[1].tool))
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    })
  const found = s.library.lookup('machine', s.machineId)
  const libMachine =
    found.state === 'found' && found.item.values instanceof Machine ? found.item.values : undefined
  const serial =
    opts.serial === undefined || libMachine === undefined
      ? undefined
      : loopbackSerialPorts(systemTimerHost, opts.serial({ ...machineSettings(libMachine) }))
  /** The texts `plan.export` wrote, in order. */
  const written: string[] = []
  const client = new MachineClient({
    factory: inProcessHostFactory({
      timers: systemTimerHost,
      ...(serial === undefined ? {} : { serial }),
    }),
    logLevel: 'warn',
    ...(opts.virtualCutMarks === true ? { virtualCutMarks: true } : {}),
    ...(opts.virtualBuild === undefined ? {} : { virtualBuild: opts.virtualBuild }),
    ...(opts.simPreset === undefined ? {} : { simPreset: () => opts.simPreset! }),
  })
  clients.push(client)
  const kernel = opts.evaluations === true ? await testKernel() : undefined
  const evaluations: EvaluationService | undefined =
    kernel === undefined
      ? undefined
      : {
          state: () => ({ status: 'pending' }),
          evaluate: async () => fail('internal.unexpected', 'parts are not evaluated here'),
          evaluatePlan: async (planId) => {
            const input = expectOk(planGeometryInput(d.doc, planId, region2d))
            const ev = kernel.withSolids((solids) =>
              evaluatePart(input, solids, undefined, region2d),
            )
            return Ok({ status: 'done', inputHash: 'test', evaluation: expectOk(ev) })
          },
        }
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: s.d.doc,
    revision: s.d.revision,
    ids: fakeIds(),
    services: {
      workers: createInProcessWorkers(
        opts.region2d === true ? { region2d: () => Ok(region2d) } : {},
      ),
      ...(opts.region2d === true ? { region2d } : {}),
      library: s.library,
      toolpaths: createToolpathCache(),
      exportFiles: {
        write: async (target, text) => {
          written.push(text)
          return Ok({ filePath: target })
        },
      },
      gcodeFiles: {
        read: async (path: string) => {
          const text = opts.files?.get(path)
          return text === undefined
            ? fail('persist.io', 'no such file', { where: 'test' })
            : Ok(text)
        },
      },
      ...(opts.machine === false ? {} : { machine: opts.wrap?.(client) ?? client }),
      ...(evaluations === undefined ? {} : { evaluations }),
    },
  })
  const run = async (name: string, args: object, source = agent): Promise<AppResult<unknown>> =>
    (await d.dispatch(name, args, source)).map((o) => o.value)
  const status = () => expectOk(d.query('run.status.get', {}, agent)).value as RunStatus
  /** Starts a job command and returns its id and result promise. */
  const job = async (name: string, args: object) => {
    const { jobId } = expectOk(await run(name, args)) as { jobId: string }
    return { jobId, result: d.job(jobId).unwrap().result }
  }
  const open = (over: object = {}) =>
    run('run.connection.open', { target: 'virtual', planId, timeScale: 'max', ...over })
  return { s, planId, d, client, run, status, job, open, serial, written }
}

/** The fields of a `design.reference.compare` plan or simulation result the tests read. */
interface PlanCompareView {
  source: string
  planId: string
  method: string
  cell: number
  faces: { face: string }[]
  stats: { max: number; overcutMax: number; undercutMax: number }
  regions: { sign: string; maxDev: number; cause?: string; operationId?: string }[]
  unexplained: number
}

describe('run commands', { timeout: 60_000 }, () => {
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
        expectOk(await t.run('run.job.continue', { jobId, ...which, line: job.line })),
      ).toEqual({ jobId, ...which, line: job.line })
      await waitFor(() => finished || t.status().job?.phase === 'streaming')
    }
    const summary = expectOk(await result) as { lines: number; toolChanges: number; pauses: number }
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
      expectOk(await t.run('run.job.continue', { jobId, ...which }))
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
      expectOk(await t.run('run.job.continue', { jobId, ...which }))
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
      expectOk(await t.run('run.job.continue', { jobId, ...which }))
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
    const t = await setup()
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
        expectOk(await t.run('run.job.continue', {}))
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
    const second = await t.job('run.job.start', { planId: t.planId, from: next.id })
    await waitFor(() => t.status().operationRecord?.jobId === second.jobId, 3000)
    expect(await waitFor(() => t.status().operationRecord?.jobId === second.jobId)).toBe(true)
    expect(t.status().operationRecord!.operations[at]).toEqual(stopped)
    expect(await drive(second.jobId, second.result)).toBe('done')
    const after = t.status().operationRecord!.operations
    expect(after[at]).toEqual(stopped)
    expect(after.slice(at + 1).every((e) => e.status === 'done' && e.jobId === second.jobId)).toBe(
      true,
    )
    // a stop inside the re-entry maps its line into the full program's numbering (from the end)
    await scale(20)
    const third = await t.job('run.job.start', { planId: t.planId, from: next.id })
    expect(await drive(third.jobId, third.result, midway)).toBe('stopped')
    const again = t.status().operationRecord!.operations
    const inThird = again.find(
      (e) => e.jobId === third.jobId && (e.status === 'stopped' || e.status === 'completedStopped'),
    )
    if (inThird !== undefined) {
      expect(inThird.stopLine).toBeGreaterThanOrEqual(inThird.first!)
      expect(inThird.stopLine).toBeLessThanOrEqual(inThird.last!)
    }
    expect(again[at]).toEqual(stopped)
  })

  describe('stop and start next (DF226 RO4)', () => {
    type T = Awaited<ReturnType<typeof setup>>
    type Job = NonNullable<RunStatus['job']>
    /**
     * Continues every wait until the job ends or `stopWhen` holds; then Run's "Stop and start
     * next": `before` (the confirmation's check), `run.job.skip`, `job.abort`, the job's end.
     */
    const drive = async (
      t: T,
      jobId: string,
      result: Promise<unknown>,
      opts: {
        stopWhen?: (j: Job) => boolean
        before?: (j: Job) => Promise<void>
        afterAbort?: () => Promise<void>
        waits?: Job[]
      } = {},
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
            (j !== undefined && opts.stopWhen?.(j) === true)
          )
        })
        expect(hit).toBe(true)
        if (finished) return 'done'
        const j = t.status().job!
        if (opts.stopWhen?.(j) === true) {
          await opts.before?.(j)
          expectOk(await t.run('run.job.skip', { jobId }, ui))
          expectOk(await t.run('job.abort', { jobId }))
          await opts.afterAbort?.()
          await result
          expect(await waitFor(() => t.status().job === undefined)).toBe(true)
          return 'stopped'
        }
        opts.waits?.push(j)
        expectOk(await t.run('run.job.continue', {}))
        await waitFor(() => finished || t.status().job?.phase === 'streaming')
      }
    }
    /** The job's operation `j` is in and the one after it in the program. */
    const around = (t: T, jobId: string, j: Job) => {
      const ops = t.client.program(jobId)?.runOperations ?? []
      const k = ops.findIndex((o) => o.index === j.operation?.index)
      return { cur: ops[k], next: k < 0 ? undefined : ops[k + 1] }
    }
    const midway = (j: Job) =>
      j.phase === 'streaming' &&
      j.operation?.phase === 'running' &&
      j.operation.progress > 0.1 &&
      j.operation.progress < 0.8
    const scale = async (t: T, v: number | 'max') =>
      expectOk(await t.run('run.timeScale.set', { scale: v }))
    const setupOf = (t: T) => t.s.plan(t.planId).setups.at(-1)!.id
    /** The first motion line of a program moves Z alone: the tool rises out of the cut first. */
    const risesFirst = (lines: readonly string[]) => {
      const first = lines.find((l) => /^(G53 )?G[01]\b/.test(l) && /[XYZ]/.test(l))
      expect(first).toMatch(/Z/)
      expect(first).not.toMatch(/[XY]/)
    }

    it('records the skip, refuses keepTool for another tool and waits at its tool change', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      let target: { id: string; tool: number } | undefined
      const differs = (j: Job) => {
        const { cur, next } = around(t, first.jobId, j)
        return next !== undefined && cur !== undefined && next.tool?.n !== cur.tool?.n
      }
      const stopped = await drive(t, first.jobId, first.result, {
        stopWhen: (j) => midway(j) && differs(j),
        before: async (j) => {
          const { next } = around(t, first.jobId, j)
          target = { id: next!.id!, tool: next!.tool!.n }
          // the confirmation's check while the run streams: the next operation's re-entry
          const check = expectOk(
            await t.run('run.job.check', { planId: t.planId, setupId, from: target.id }, ui),
          ) as { findings: unknown[] }
          expect(check.findings).toEqual([])
          // without `from` a check during a run stays refused
          expectErrCode(await t.run('run.job.check', { planId: t.planId, setupId }, ui), 'run.busy')
        },
      })
      expect(stopped).toBe('stopped')
      await scale(t, 'max')
      // the controlled stop keeps the position: Idle and homed, no alarm
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      expect(t.status().homed).toBe(true)
      const record = t.status().operationRecord!
      const at = record.operations.findIndex((e) => e.status === 'stopped')
      const entry = record.operations[at]!
      expect(entry).toMatchObject({ stoppedBy: 'skip', jobId: first.jobId })
      expect(entry.stopLine).toBeGreaterThanOrEqual(entry.first!)
      expect(entry.stopLine).toBeLessThanOrEqual(entry.last!)
      expect(record.operations[at + 1]).toMatchObject({ id: target!.id, status: 'pending' })
      // keepTool with another tool next: refused by the host (rule toolDiffers), nothing moves
      const refused = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        from: target!.id,
        keepTool: true,
      })
      const e = expectErrCode(await refused.result, 'run.state')
      expect(e.issues.map((i) => i.rule)).toContain('toolDiffers')
      expect(t.status().operationRecord!.operations[at]).toEqual(entry)
      // keepTool goes with from only
      const alone = await t.job('run.job.start', { planId: t.planId, keepTool: true })
      expectErrCode(await alone.result, 'input.malformed')
      // the next operation: Z up first, then the run waits at its tool
      const second = await t.job('run.job.start', { planId: t.planId, setupId, from: target!.id })
      const waits: Job[] = []
      expect(await drive(t, second.jobId, second.result, { waits })).toBe('done')
      risesFirst(t.client.program(second.jobId)!.lines)
      expect(waits.find((w) => w.phase === 'toolChange')?.toolChange?.n).toBe(target!.tool)
      const after = t.status().operationRecord!.operations
      expect(after[at]).toEqual(entry)
      expect(after.slice(at + 1).every((x) => x.status === 'done')).toBe(true)
    })

    it('starts the next operation of the same tool without a wait (keepTool)', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      let target: { id: string; tool: number } | undefined
      const same = (j: Job) => {
        const { cur, next } = around(t, first.jobId, j)
        return next !== undefined && cur !== undefined && next.tool?.n === cur.tool?.n
      }
      const stopped = await drive(t, first.jobId, first.result, {
        stopWhen: (j) => midway(j) && same(j),
        before: async (j) => {
          const { next } = around(t, first.jobId, j)
          target = { id: next!.id!, tool: next!.tool!.n }
        },
      })
      expect(stopped).toBe('stopped')
      await scale(t, 'max')
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      const entry = t.status().operationRecord!.operations.find((x) => x.stoppedBy === 'skip')
      expect(entry?.tool?.n).toBe(target!.tool)
      const second = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        from: target!.id,
        keepTool: true,
      })
      const waits: Job[] = []
      expect(await drive(t, second.jobId, second.result, { waits })).toBe('done')
      const lines = t.client.program(second.jobId)!.lines
      risesFirst(lines)
      // the re-entry's tool change is its marker alone: no M0, no lift to the tool-change height
      const marker = lines.findIndex((l) => l.startsWith('(DFYOM TOOL CHANGE'))
      expect(lines[marker + 1]).not.toMatch(/^M0/)
      // no wait at that tool (later operations' tools still wait)
      expect(waits.some((w) => w.phase === 'toolChange' && w.toolChange?.n === target!.tool)).toBe(
        false,
      )
      expect(waits.some((w) => w.phase === 'toolChange')).toBe(true)
    })

    it('a hold that does not come to a standstill: reset in motion, nothing can start', async () => {
      // 0.01 mm/s²: stopping from 10 mm/min or more takes longer than the 5 s hold limit
      const t = await setup({ acceleration: '0.01' })
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 50)
      const first = await t.job('run.job.start', { planId: t.planId })
      let target: string | undefined
      const stopped = await drive(t, first.jobId, first.result, {
        stopWhen: (j) =>
          j.phase === 'streaming' &&
          j.operation?.phase === 'running' &&
          j.operation.progress > 0.05 &&
          t.status().feed > 10 &&
          around(t, first.jobId, j).next !== undefined,
        before: async (j) => {
          target = around(t, first.jobId, j).next!.id
        },
      })
      expect(stopped).toBe('stopped')
      // GRBL's reset during motion: ALARM:3, the position (and homing) lost
      expect(await waitFor(() => t.status().state === 'Alarm')).toBe(true)
      expect(t.status().homed).toBe(false)
      const entry = t.status().operationRecord!.operations.find((x) => x.jobId === first.jobId)
      expect(entry).toBeDefined()
      const start = await t.job('run.job.start', { planId: t.planId, setupId, from: target! })
      expectErrCode(await start.result, 'run.state')
    })

    it('an alarm during the stop: the next operation does not start', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      let target: string | undefined
      await drive(t, first.jobId, first.result, {
        stopWhen: (j) => midway(j) && around(t, first.jobId, j).next !== undefined,
        before: async (j) => {
          target = around(t, first.jobId, j).next!.id
        },
        // a limit switch trips while the machine holds
        afterAbort: async () => void expectOk(await t.client.simulateInput('x', true)),
      })
      expect(await waitFor(() => t.status().state === 'Alarm')).toBe(true)
      const entry = t
        .status()
        .operationRecord!.operations.find(
          (x) => x.status === 'stopped' || x.status === 'completedStopped',
        )
      expect(entry?.stopLine).toBeDefined()
      const start = await t.job('run.job.start', { planId: t.planId, setupId, from: target! })
      expectErrCode(await start.result, 'run.state')
      expectOk(await t.client.simulateInput('x', false))
    })

    it('a file: the next operation from its line after the lead-in, the skip recorded', async () => {
      const file = '/files/fusion-grbl.nc'
      const text = fs.readFileSync(
        new URL('./__fixtures__/fusion-grbl.nc', import.meta.url),
        'utf8',
      )
      const t = await setup({ files: new Map([[file, text]]) })
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { file })
      let fromLine: number | undefined
      const stopped = await drive(t, first.jobId, first.result, {
        stopWhen: (j) =>
          j.phase === 'streaming' &&
          j.operation?.phase === 'running' &&
          j.operation.progress > 0.05 &&
          around(t, first.jobId, j).next !== undefined,
        before: async (j) => {
          fromLine = around(t, first.jobId, j).next!.first
          // the confirmation's check while the file runs: the lead-in and the rest
          const check = expectOk(await t.run('run.job.check', { file, fromLine }, ui)) as {
            findings: unknown[]
            resume: { fromLine: number }
          }
          expect(check.findings).toEqual([])
          expect(check.resume.fromLine).toBeGreaterThanOrEqual(fromLine)
        },
      })
      expect(stopped).toBe('stopped')
      await scale(t, 'max')
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      expect(t.status().homed).toBe(true)
      const entry = t.status().operationRecord!.operations.find((x) => x.stoppedBy === 'skip')
      expect(entry?.stopLine).toBeDefined()
      const second = await t.job('run.job.start', { file, fromLine })
      const waits: Job[] = []
      expect(await drive(t, second.jobId, second.result, { waits })).toBe('done')
      // the lead-in waits at the operation's tool (Q167)
      expect(waits[0]?.phase).toBe('toolChange')
      const after = t.status().operationRecord!
      expect(after.operations.find((x) => x.index === entry!.index)).toEqual(entry)
      expect(after.operations.at(-1)!.status).toBe('done')
    })
  })

  describe('resume a stopped operation (DF226 RO5)', () => {
    type T = Awaited<ReturnType<typeof setup>>
    type Job = NonNullable<RunStatus['job']>
    /** Continues every wait until the job ends, or Stops it (`job.abort`) once `stopWhen` holds. */
    const drive = async (
      t: T,
      jobId: string,
      result: Promise<unknown>,
      stopWhen?: (j: Job) => boolean,
      waits?: Job[],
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
          expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
          expect(t.status().homed).toBe(true)
          return 'stopped'
        }
        waits?.push(j)
        expectOk(await t.run('run.job.continue', {}))
        await waitFor(() => finished || t.status().job?.phase === 'streaming')
      }
    }
    const inOp = (lo: number, hi: number) => (j: Job) =>
      j.phase === 'streaming' &&
      j.operation?.phase === 'running' &&
      j.operation.progress > lo &&
      j.operation.progress < hi
    const scale = async (t: T, v: number | 'max') =>
      expectOk(await t.run('run.timeScale.set', { scale: v }))
    const setupOf = (t: T) => t.s.plan(t.planId).setups.at(-1)!.id
    const stoppedEntry = (t: T) =>
      t
        .status()
        .operationRecord!.operations.find(
          (e) => e.status === 'stopped' || e.status === 'completedStopped',
        )
    /** Run's snap (`stopResumePoint`): the point at or before the stop line inside the operation. */
    const snap = (points: readonly ResumePoint[], entry: RecordEntry) => {
      const point = stopResumePoint(points, entry)
      expect(point).toBeDefined()
      expect(point!.line).toBeGreaterThanOrEqual(entry.first!)
      return point!
    }
    /** "Resume from where it stopped…": the resume point at or before the stop line, checked. */
    const resumeAt = async (t: T, setupId: string, entry: RecordEntry) => {
      const read = expectOk(
        await t.run('run.job.check', { planId: t.planId, setupId, program: true }, ui),
      ) as { program: { points: ResumePoint[] } }
      const point = snap(read.program.points, entry)
      const check = expectOk(
        await t.run('run.job.check', { planId: t.planId, setupId, fromLine: point.line }, ui),
      ) as { findings: unknown[]; resume: { fromLine: number; programHash: string } }
      expect(check.findings).toEqual([])
      return check.resume
    }
    /** The lead-out: Z up to the top (machine), then spindle and coolant off, then the end. */
    const endsWithLeadOut = (lines: readonly string[]) => {
      const k = lines.findIndex((l) => /^\(Stop after line \d+: lead-out\)$/.test(l))
      expect(k).toBeGreaterThan(0)
      const tail = lines.slice(k + 1)
      expect(tail[0]).toMatch(/^G53 G0 Z-?[\d.]+$/)
      expect(tail.slice(1, 3)).toEqual(['M5', 'M9'])
      expect(tail.at(-1)).toBe('M30')
      return Number(/Z(-?[\d.]+)/.exec(tail[0]!)![1])
    }

    it('resumes from the stop line with the lead-in; "Stop after" ends at the operation, Z up, spindle off', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      expect(await drive(t, first.jobId, first.result, inOp(0.1, 0.8))).toBe('stopped')
      await scale(t, 'max')
      const entry = stoppedEntry(t)!
      expect(entry.stopLine).toBeDefined()
      const record = t.status().operationRecord!
      const later = record.operations.filter((e) => e.index > entry.index)
      expect(later.length).toBeGreaterThan(0)
      // the snap: the pass start at or before the stop line, in the same operation
      const resume = await resumeAt(t, setupId, entry)
      expect(resume.fromLine).toBeGreaterThanOrEqual(entry.first!)
      // the record knows the program its stop lines number: the same as the check's
      expect(record.programHash).toBe(resume.programHash)
      // untilOperationEnd goes with fromLine only
      const bad = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        untilOperationEnd: true,
      })
      const e = expectErrCode(await bad.result, 'input.malformed')
      expect(e.issues.map((i) => i.rule)).toContain('fromLineOnly')
      // Stop after: the lead-in (tool wait), the rest of the operation, the lead-out, the end
      const second = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        fromLine: resume.fromLine,
        programHash: resume.programHash,
        untilOperationEnd: true,
      })
      const waits: Job[] = []
      expect(await drive(t, second.jobId, second.result, undefined, waits)).toBe('done')
      expect(waits[0]?.phase).toBe('toolChange')
      // one tool wait only (the lead-in's): no later operation's tool change was streamed
      expect(waits.filter((w) => w.phase === 'toolChange')).toHaveLength(1)
      const lines = t.client.program(second.jobId)!.lines
      const topZ = endsWithLeadOut(lines)
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      expect(t.status().mpos[2]).toBeCloseTo(topZ, 2)
      expect(t.status().spindleDirection).toBeUndefined()
      const after = t.status().operationRecord!
      expect(after.operations.find((x) => x.index === entry.index)).toMatchObject({
        status: 'done',
        jobId: second.jobId,
      })
      // the later operations kept out: left as they were (pending ones skipped), never done
      for (const l of later)
        expect(after.operations.find((x) => x.index === l.index)?.status).toBe(
          l.status === 'pending' ? 'skipped' : l.status,
        )
      // the record keeps the program's hash across the jobs
      expect(after.programHash).toBe(resume.programHash)
    })

    it('resumes a completed (stopped) operation and continues with the program', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId })
      expect(await drive(t, first.jobId, first.result, inOp(0.905, 1))).toBe('stopped')
      await scale(t, 'max')
      const entry = stoppedEntry(t)!
      expect(entry.status).toBe('completedStopped')
      const resume = await resumeAt(t, setupId, entry)
      // Continue: the rest of the program after the operation, every later operation done
      const second = await t.job('run.job.start', {
        planId: t.planId,
        setupId,
        fromLine: resume.fromLine,
        programHash: resume.programHash,
      })
      expect(await drive(t, second.jobId, second.result)).toBe('done')
      const lines = t.client.program(second.jobId)!.lines
      expect(lines.at(-1)).toBe('M30')
      expect(lines.some((l) => l.includes('lead-out'))).toBe(false)
      const ops = t.status().operationRecord!.operations
      expect(ops.filter((x) => x.index >= entry.index).every((x) => x.status === 'done')).toBe(true)
    })

    it('a re-entry before any full run has no stop line: the operation start is the way back', async () => {
      const t = await setup()
      const setupId = setupOf(t)
      expectOk(await t.open({ prepare: true }))
      const target = t.s.plan(t.planId).setups.at(-1)!.operations.at(-1)!.id
      await scale(t, 20)
      const first = await t.job('run.job.start', { planId: t.planId, setupId, from: target })
      expect(await drive(t, first.jobId, first.result, inOp(0.1, 0.8))).toBe('stopped')
      await scale(t, 'max')
      const entry = stoppedEntry(t)!
      expect(entry.id).toBe(target)
      // M5's gap (RO3): the re-entry's lines do not map to the full program yet
      expect(entry.stopLine).toBeUndefined()
      expect(t.status().operationRecord!.programHash).toBeUndefined()
      // the way back is M5's operation start (Run offers it for this row)
      const second = await t.job('run.job.start', { planId: t.planId, setupId, from: entry.id })
      expect(await drive(t, second.jobId, second.result)).toBe('done')
      expect(
        t.status().operationRecord!.operations.find((x) => x.index === entry.index)?.status,
      ).toBe('done')
    })

    it('a file: resumes from the stop line and stops after its operation', async () => {
      const file = '/files/fusion-grbl.nc'
      const text = fs.readFileSync(
        new URL('./__fixtures__/fusion-grbl.nc', import.meta.url),
        'utf8',
      )
      const t = await setup({ files: new Map([[file, text]]) })
      expectOk(await t.open({ prepare: true }))
      await scale(t, 20)
      const first = await t.job('run.job.start', { file })
      expect(await drive(t, first.jobId, first.result, inOp(0.05, 0.8))).toBe('stopped')
      await scale(t, 'max')
      const entry = stoppedEntry(t)!
      expect(entry.stopLine).toBeDefined()
      const record = t.status().operationRecord!
      expect(record.operations.at(-1)!.index).toBeGreaterThan(entry.index)
      const prepared = prepareGcodeFile(text)
      const points = resumePoints(scanProgram(prepared.lines))
      const point = snap(points, entry)
      const check = expectOk(await t.run('run.job.check', { file, fromLine: point.line }, ui)) as {
        resume: { fromLine: number; programHash: string }
      }
      expect(record.programHash).toBe(check.resume.programHash)
      const second = await t.job('run.job.start', {
        file,
        fromLine: check.resume.fromLine,
        programHash: check.resume.programHash,
        untilOperationEnd: true,
      })
      expect(await drive(t, second.jobId, second.result)).toBe('done')
      const lines = t.client.program(second.jobId)!.lines
      const topZ = endsWithLeadOut(lines)
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      expect(t.status().mpos[2]).toBeCloseTo(topZ, 2)
      const after = t.status().operationRecord!
      expect(after.operations.find((x) => x.index === entry.index)?.status).toBe('done')
      // the operations after it were not run (the lead-out's lines map to the operation's end)
      expect(
        after.operations.filter((x) => x.index > entry.index).some((x) => x.status === 'done'),
      ).toBe(false)
    })
  })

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
      expectOk(await t.run('run.job.continue', { jobId, ...which }))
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
        await t.job('run.job.start', { planId: t.planId, from: pocket.id })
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
    const runSetup = async (setupId: string) => {
      const { jobId, result } = await t.job('run.job.start', { planId: t.planId, setupId })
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
        expect(expectOk(await t.run('run.job.continue', {}))).toEqual({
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
    const second = await runSetup(top!.id)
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
    const runSetup = async (setupId: string) => {
      const { result } = await t.job('run.job.start', { planId: t.planId, setupId })
      let finished = false
      void result.then(() => (finished = true))
      for (;;) {
        await waitFor(() => {
          const p = t.status().job?.phase
          return finished || p === 'toolChange' || p === 'programPause'
        })
        if (finished) break
        expectOk(await t.run('run.job.continue', {}))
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
    await runSetup(top!.id)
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
      expectOk(await t.run('run.job.continue', {}))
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
    const t = await setup({ files: new Map([[file, square.join('\n')]]) })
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
    const t = await setup({ files: new Map([[file, text]]) })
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
    const t = await setup({ files: new Map([[file, text]]) })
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
        expectOk(await t.run('run.job.continue', {}))
        await waitFor(() => finished || t.status().job?.phase === 'streaming')
      }
      return { summary: expectOk(await result) as { lines: number }, toolChanges }
    }
    const plan = await runToEnd({
      planId: t.planId,
      fromLine: at,
      programHash: check.resume.programHash,
    })
    expect(plan.toolChanges).toBeGreaterThan(0)
    expect(plan.summary.lines).toBe(check.resume.leadIn.length + full.lines - at + 1)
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

  it('job.pause holds, job.resume resumes, job.abort stops; close is refused while running', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    expectOk(await t.run('run.timeScale.set', { scale: 1 }))
    const { jobId, result } = await t.job('run.job.start', { planId: t.planId })
    expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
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
    expectOk(await t.run('run.timeScale.set', { scale: 1 }))
    const { jobId, result } = await t.job('run.job.start', { planId: t.planId })
    const handle = t.d.job(jobId).unwrap()
    expect(handle.pausable).toBe(true)
    // the spindle runs up before the first move: hold once the machine moves
    expect(await waitFor(() => t.status().state === 'Run' && t.status().feed > 0)).toBe(true)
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
    expectOk(await t.run('job.resume', { jobId }))
    expect(handle.state).toBe('running')
    expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
    expect(await waitFor(() => t.status().state === 'Run')).toBe(true)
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
      expectOk(await t.run('run.job.continue', {}))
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
    const resumed = await t.job('run.job.start', { planId: t.planId, from: stoppedIn })
    let finished = false
    void resumed.result.then(() => (finished = true))
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    expect(t.status().lastRun).toBeUndefined()
    expect(t.status().job?.planOperationId).toBe(stoppedIn)
    const before = t.status().workZero
    // the virtual plate under the tool at the clearance height, on the simulated stock as cut
    // (DF227 SM5): the top the test part's facing lowered by 0.5 mm
    const probe = await t.job('run.machine.probeZ', { plateThickness: 5, feed: 500 })
    const probed = expectOk(await probe.result) as { workZero: number[] }
    expect(probed.workZero[2]).toBeCloseTo(before[2] - 0.5, 3)
    for (;;) {
      const job = t.status().job
      if (finished) break
      if (job?.phase === 'toolChange' || job?.phase === 'programPause') {
        expectOk(await t.run('run.job.continue', {}))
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
      expectOk(await t.run('run.job.continue', { jobId: run.jobId, ...which }))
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
      expectOk(await t.run('run.job.continue', {}))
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
    const resumed = await t.job('run.job.start', { planId: t.planId, from: stoppedIn })
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    const program = programs.at(-1)!
    expect(programs.length).toBe(2)
    expect(program.some((l) => /F137\b/.test(l))).toBe(true)
    expect(programs[0]!.some((l) => /F137\b/.test(l))).toBe(false)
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
      expectOk(await t.run('run.job.continue', {}))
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
    const resumed = await t.job('run.job.start', { planId: copy, from: stoppedIn })
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    expect(t.status().job?.planOperationId).toBe(stoppedIn)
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

describe('run commands on a serial target (loopback)', { timeout: 60_000 }, () => {
  const PATH = '/dev/cu.usbmodem1101'
  const serialOpen = (t: Awaited<ReturnType<typeof setup>>, over: object = {}, source = ui) =>
    t.run(
      'run.connection.open',
      { target: 'serial', path: PATH, planId: t.planId, ...over },
      source,
    )
  const finalize = async (t: Awaited<ReturnType<typeof setup>>) => {
    for (const status of ['settledDesign', 'finalized'])
      expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
  }

  it('lists ports for anyone; only the UI opens one', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    const { ports } = expectOk(await t.run('run.ports.scan', {})) as { ports: { path: string }[] }
    expect(ports[0]?.path).toBe(PATH)
    const denied = await serialOpen(t, {}, agent)
    expectErrCode(denied, 'permission.denied')
    expect(denied.unwrapErr().message).toContain('real machine')
    expect(t.status().connection.state).toBe('closed')
  })

  it('validates the serial arguments', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    const noPath = await t.run('run.connection.open', { target: 'serial', planId: t.planId }, ui)
    expectErrCode(noPath, 'input.malformed')
    expect(noPath.unwrapErr().issues[0]?.rule).toBe('required')
    const prepared = await serialOpen(t, { prepare: true })
    expectErrCode(prepared, 'input.malformed')
    expect(prepared.unwrapErr().issues[0]?.rule).toBe('virtualOnly')
  })

  it('DF231: a serial connect keeps the $$ on the library machine when it changed; virtual never', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings } }),
    })
    const item = () => {
      const f = t.s.library.lookup('machine', t.s.machineId)
      if (f.state !== 'found') throw new Error('no machine')
      return f.item
    }
    // the virtual machine never writes the library
    const before = item().revision
    const values = JSON.stringify(item().values.toDTO())
    expectOk(await t.run('run.connection.open', { target: 'virtual', planId: t.planId }))
    expect(item().revision).toBe(before)
    expect(item().controllerSettings.isNone()).toBe(true)
    expectOk(await t.run('run.connection.close', {}))

    const first = expectOk(await serialOpen(t)) as { controllerSettings?: string }
    expect(first.controllerSettings).toBe('saved')
    const snap = item().controllerSettings.unwrap()
    expect(snap).toMatchObject({ source: 'connect', port: PATH })
    expect(snap.settings['110']).toBeGreaterThan(0)
    expect(snap.version).toBeDefined()
    expect(item().revision).toBe(before + 1)
    // the values (and so plan copies and the machine key) are untouched
    expect(JSON.stringify(item().values.toDTO())).toBe(values)
    expectOk(await t.run('run.connection.close', {}, ui))

    // the same $$ again: no write
    const again = expectOk(await serialOpen(t)) as { controllerSettings?: string }
    expect(again.controllerSettings).toBe('unchanged')
    expect(item().revision).toBe(before + 1)
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('a matching controller: settingsCheck matches; agents may only stop', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    const info = expectOk(await serialOpen(t)) as {
      target: string
      homed: boolean
      settingsCheck: { matches: boolean; against: string }
    }
    expect(info).toMatchObject({ target: 'serial', homed: false })
    expect(info.settingsCheck).toMatchObject({ matches: true, against: 'plan' })
    expect(t.status().connection).toMatchObject({
      target: 'serial',
      port: { path: PATH, baud: 115_200 },
    })
    // Q50: agents read status and stop; they do not move a real machine
    expectErrCode(await t.run('run.machine.home', {}), 'permission.denied')
    expectErrCode(await t.run('run.machine.unlock', {}), 'permission.denied')
    expectErrCode(await t.run('run.job.start', { planId: t.planId }), 'permission.denied')
    expectErrCode(await t.run('run.connection.close', {}), 'permission.denied')
    expectOk(await t.run('run.machine.jogCancel', {}))
    // probing and overrides move or speed up a real machine: the UI only (M4, M6)
    expectErrCode(await t.run('run.machine.probeZ', { plateThickness: 5 }), 'permission.denied')
    // DF172 R2: the tool setter probe is UI-only, refused for agents on a real machine
    expectErrCode(
      await t.run('run.machine.probeSetter', { step: 'measure', planId: t.planId }),
      'permission.denied',
    )
    expectErrCode(await t.run('run.override.set', { feed: 'reset' }), 'permission.denied')
    expectErrCode(await t.run('run.override.set', { rapid: 100 }), 'permission.denied')
    // the alignment step's moves and ticks are the operator's on a real machine (Q64)
    const setupId = t.s.plan(t.planId).setups[0]!.id
    expectErrCode(
      await t.run('run.align.goto', { planId: t.planId, setupId, to: 'zero' }),
      'permission.denied',
    )
    expectErrCode(await t.run('run.align.tick', { confirm: true }), 'permission.denied')
    expect(
      expectOk(await t.run('run.override.set', { feed: '-10' }, ui)) as {
        overrides?: { feed: number }
      },
    ).toMatchObject({ overrides: { feed: 90 } })
    // DF85: a target through the loopback serial line, an agent's refused
    expectErrCode(await t.run('run.override.set', { feed: 120 }), 'permission.denied')
    expect(
      expectOk(await t.run('run.override.set', { feed: 153 }, ui)) as {
        overrides?: { feed: number }
      },
    ).toMatchObject({ overrides: { feed: 153 } })
    // a real machine runs finalized plans only
    const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    const draft = await t.d.job(jobId).unwrap().result
    expectErrCode(draft, 'plan.status')
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('RV1: spindle off during a jog over the serial line: 0x85 first, M5 only once Idle; UI only', async () => {
    const t = await setup({
      serial: (settings) => ({
        emulator: { settings: { ...settings, 30: 24000, 31: 6200 }, trace: true },
        timeScale: 4,
      }),
    })
    const { kind: _, ...m } = machineValues()
    const { id } = (await t.s.run('library.machine.add', {
      values: libraryInput({
        ...m,
        name: 'Router',
        spindle: { control: 'gcode', maxSpeed: rpm('24000'), minSpeed: rpm('6200') },
      }),
    })) as { id: string }
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, machineId: id }, ui),
    )
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    expect(await waitFor(() => t.status().homed && t.status().state === 'Idle')).toBe(true)
    // Q50: an agent may not start the spindle of a real machine
    expectErrCode(await t.run('run.machine.spindle', { on: true, rpm: 12000 }), 'permission.denied')
    expectOk(await t.run('run.machine.spindle', { on: true, rpm: 12000 }, ui))
    expect(t.status().spindle).toBe(12000)
    expectOk(await t.run('run.machine.jog', { by: [0, 0, -1], feed: 100, continuous: true }, ui))
    expect(await waitFor(() => t.status().state === 'Jog')).toBe(true)
    expectOk(await t.run('run.machine.spindle', { on: false }, ui))
    expect(t.status()).toMatchObject({ state: 'Idle', spindle: 0 })
    const port = t.serial!.opened[0]!
    const m5 = port.emulator.trace.lines.filter((l) => l.text === 'M5')
    // GRBL took it (error:9 in Jog would have failed the command)
    expect(m5.map((l) => l.response)).toEqual(['ok'])
    const text = String.fromCharCode(...port.written)
    expect(text.lastIndexOf('\x85')).toBeLessThan(text.lastIndexOf('M5'))
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  // DF178 (docs/modes/run.md#a-plan-on-the-open-serial-connection-df178)
  it('DF178: a plan with another machine copy runs on the open serial connection; its $$ check stays', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    const base = libraryInput(machineValues()) as { travel: object; name: string }
    const add = async (values: object) =>
      ((await t.s.run('library.machine.add', { values })) as { id: string }).id
    // only the name differs ($$ unchanged); Z travel differs ($132)
    const renamed = await t.s.create({
      machineLibraryItemId: await add({ ...base, name: 'Renamed' }),
    })
    const shorter = await t.s.create({
      machineLibraryItemId: await add({
        ...base,
        name: 'Short',
        travel: { ...base.travel, z: '90' },
      }),
    })
    for (const planId of [renamed, shorter]) {
      // as setup() does for its plan: speeds for the drill
      const ops = t.s.plan(planId).setups.at(-1)!.operations
      for (const op of ops.filter((o) => o.tool === ops[1]!.tool))
        await t.s.run('plan.operation.update', {
          planId,
          planOperationId: op.id,
          passes: [
            { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
          ],
        })
      for (const status of ['settledDesign', 'finalized'])
        await t.s.run('plan.status.set', { planId, status })
    }
    // a dispatcher on the document with the new plans, on the same connection
    const d2 = createDispatcher({
      registry: expectOk(createAppRegistry()),
      doc: t.s.d.doc,
      ids: fakeIds(),
      services: {
        workers: createInProcessWorkers(),
        toolpaths: createToolpathCache(),
        library: t.s.library,
        machine: t.client,
      },
    })
    const check = async (planId: string) => {
      const r = await d2.dispatch('run.job.check', { planId }, ui)
      return r.map((x) => x.value)
    }
    expectOk(await serialOpen(t))
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    const adopted = expectOk(await check(renamed)) as {
      machineDiffers?: string[]
    }
    expect(adopted.machineDiffers).toEqual(['name'])
    // the controller is still checked against the plan's own copy
    const refused = expectErrCode(await check(shorter), 'run.state')
    expect(refused.issues[0]?.rule).toBe('settingsMismatch')
    // the plan connected with: nothing differs (still a draft: a real machine runs finalized ones)
    expectErrCode(await check(t.planId), 'plan.status')
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('a differing controller: the connection opens, real runs are refused', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings: { ...settings, 130: 123 } } }),
    })
    const info = expectOk(await serialOpen(t)) as {
      settingsCheck: { matches: boolean; differences: { setting: string }[] }
    }
    expect(info.settingsCheck.matches).toBe(false)
    expect(info.settingsCheck.differences.map((d) => d.setting)).toEqual(['$130'])
    await finalize(t)
    const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    const r = await t.d.job(jobId).unwrap().result
    expectErrCode(r, 'run.state')
    expect(r.unwrapErr().issues[0]?.rule).toBe('settingsMismatch')
    expect(r.unwrapErr().message).toContain('$130')
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('a differing controller refuses a file run and a quick cut, homed and zeroed (DF425)', async () => {
    const file = '/files/a.nc'
    const t = await setup({
      serial: (settings) => ({ emulator: { settings: { ...settings, 130: 123 } } }),
      files: new Map([[file, 'G21 G90\nG0 X1 Y1\nM30\n']]),
    })
    expectOk(await serialOpen(t))
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values: [100, 100, 30] }, ui))
    expect(t.status()).toMatchObject({ state: 'Idle', homed: true })
    const refusedJob = async (name: string, args: object) => {
      const started = await t.run(name, args, ui)
      const r = started.isOk()
        ? await t.d.job((started.unwrap() as { jobId: string }).jobId).unwrap().result
        : started
      const e = expectErrCode(r, 'run.state')
      expect(e.issues[0]?.rule).toBe('settingsMismatch')
      expect(e.toJSON().frames[0]?.data?.['differences']).toMatchObject([{ setting: '$130' }])
    }
    await refusedJob('run.job.start', { file })
    await refusedJob('run.quickCut.start', {
      cut: {
        kind: 'drill',
        tool: { diameter: 6, name: 'Flat 6' },
        spindleSpeed: 12000,
        feedRate: 1500,
        plungeRate: 400,
        at: [10, 10],
        depth: 2,
        method: 'peck',
        peck: 1,
      },
    })
    expect(t.status().job).toBeUndefined()
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('the settings check is asked again after the library machine changed (DF87)', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings: { ...settings, 110: 1234 } } }),
    })
    const byMachine = { machineId: t.s.machineId }
    // none without a serial connection
    expect(expectOk(t.d.query('run.settings.check', byMachine, ui)).value).toEqual({})
    const info = expectOk(await serialOpen(t, { planId: undefined, ...byMachine })) as {
      settingsCheck: { matches: boolean; against: string }
    }
    expect(info.settingsCheck).toMatchObject({ matches: false, against: 'machine' })
    const before = expectOk(t.d.query('run.settings.check', byMachine, ui)).value as {
      settingsCheck: { matches: boolean; differences: { setting: string }[] }
    }
    expect(before.settingsCheck.differences.map((d) => d.setting)).toEqual(['$110'])
    // v0.5 RV2: the whole $$ comes with it, also without a machine to compare with
    const all = expectOk(t.d.query('run.settings.check', {}, ui)).value as {
      settings: Record<string, number>
      settingsCheck?: unknown
    }
    expect(all.settings['110']).toBe(1234)
    expect(all.settingsCheck).toBeUndefined()
    // the user fixes the library machine (here by importing the controller's $110)
    const found = t.s.library.lookup('machine', t.s.machineId)
    const revision = found.state === 'found' ? found.item.revision : 0
    expectOk(
      await t.run(
        'library.machine.settings.import',
        { id: t.s.machineId, revision, text: '$110=1234', accept: ['$110'] },
        ui,
      ),
    )
    expect(expectOk(t.d.query('run.settings.check', byMachine, ui)).value).toMatchObject({
      settingsCheck: { matches: true, against: 'machine', differences: [] },
    })
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('a real run needs homing in this connection and passes the soft-limit check (M2)', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    expectOk(await serialOpen(t))
    await finalize(t)
    const start = async () => {
      const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
        jobId: string
      }
      return t.d.job(jobId).unwrap().result
    }
    // never assumed homed on connect
    let r = await start()
    expect(expectErrCode(r, 'run.state').toJSON().frames[0]?.data).toMatchObject({ homed: false })
    // unlocking is not homing
    expectOk(await t.run('run.machine.unlock', {}, ui))
    r = await start()
    expect(expectErrCode(r, 'run.state').toJSON().frames[0]?.data).toMatchObject({ homed: false })
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    // G54 at the home position: the program leaves the travel, refused before a line is sent
    r = await start()
    expectErrCode(r, 'run.softLimit')
    expect(t.status().job).toBeUndefined()
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('homing off on the controller ($22=0) refuses real runs', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings, homing: false } }),
    })
    const info = expectOk(await serialOpen(t)) as {
      settingsCheck: { matches: boolean; homingEnabled: boolean }
    }
    expect(info.settingsCheck).toMatchObject({ matches: false, homingEnabled: false })
    await finalize(t)
    const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    const r = await t.d.job(jobId).unwrap().result
    expect(r.unwrapErr().message).toContain('$22=0')
    expectOk(await t.run('run.connection.close', {}, ui))
  })
})

// M8: the failure paths of a real run, end to end (commands → host → loopback controller), with
// the controller's clock at max. Spec: docs/modes/run-machine.md#fault-injection-m8
describe('fault injection on a real run (loopback, M8)', { timeout: 60_000 }, () => {
  const PATH = '/dev/cu.usbmodem1101'

  /** Opens the loopback port (UI), finalizes the plan, homes, places G54 and starts the run. */
  async function realRun(emulator: LoopbackOptions['emulator'] = {}) {
    const t = await setup({
      serial: (settings) => ({
        emulator: { ...emulator, settings: { ...settings, ...emulator.settings } },
        timeScale: 'max',
      }),
    })
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    for (const status of ['settledDesign', 'finalized'])
      expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    const wz = expectOk(prepareWorkZero(t.s.d.doc, t.planId, 'test'))
    const m = t.status().mpos
    const values = [m[0] - wz[0], m[1] - wz[1], m[2] - wz[2]]
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values }, ui))
    const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    const result = t.d.job(jobId).unwrap().result
    let settled: AppResult<unknown> | undefined
    void result.then((r) => (settled = r))
    const port = () => t.serial!.opened[0]!
    /** Continues every operator wait (manual spindle prompts, tool changes) until `until`. */
    const advance = async (until: () => boolean) => {
      for (;;) {
        const reached = await waitFor(() => {
          const p = t.status().job?.phase
          return until() || settled !== undefined || p === 'toolChange' || p === 'programPause'
        })
        expect(reached).toBe(true)
        if (until() || settled !== undefined) return
        const job = t.status().job!
        const which =
          job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
        expectOk(await t.run('run.job.continue', which, ui))
        await waitFor(() => settled !== undefined || t.status().job?.phase === 'streaming')
      }
    }
    /** Mid-run: right after the first operator wait is continued, the program streams again. */
    const streaming = async () => {
      const waits = () => {
        const p = t.status().job?.phase
        return p === 'toolChange' || p === 'programPause'
      }
      expect(await waitFor(() => settled !== undefined || waits())).toBe(true)
      expect(settled).toBeUndefined()
      const job = t.status().job!
      const which =
        job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
      expectOk(await t.run('run.job.continue', which, ui))
      expect(settled).toBeUndefined()
    }
    return { t, jobId, result, port, done: () => settled !== undefined, streaming, advance }
  }

  // DF135 C2 (docs/modes/cut-state.md#marking): what a real run finished, and Run's marks
  const unitsOf = (t: Awaited<ReturnType<typeof setup>>, planOps: readonly string[]) => {
    const plan = t.s.plan(t.planId)
    const part = plan.design.part
    const ids = new Set(
      plan.setups
        .flatMap((s) => s.operations)
        .filter((o) => planOps.includes(o.id))
        .flatMap((o) => o.designOperationIds.map((d) => unitOfOperation(part, d))),
    )
    return topLevelUnits(part).filter((u) => ids.has(u))
  }
  /** Runs on until the wait at a tool change of an operation after the first. */
  const toSecondTool = (r: Awaited<ReturnType<typeof realRun>>, first: string) =>
    r.advance(() => {
      const j = r.t.status().job
      return j?.phase === 'toolChange' && j.planOperationId !== first
    })

  it('DF135 C2: a real run to the end finished every operation; Run marks them, by run', async () => {
    const r = await realRun()
    const { t } = r
    await r.advance(() => false)
    expectOk(await r.result)
    const plan = t.s.plan(t.planId)
    const ops = plan.setups[0]!.operations.map((o) => o.id)
    const last = t.status().lastRun!
    expect(last).toMatchObject({ outcome: 'done', real: true, finished: ops })
    const part = () => t.d.doc.parts[t.s.partId]!
    const marks = runCutMarks(last, plan, part())
    expect(marks).toEqual({ kind: 'mark', planId: t.planId, units: unitsOf(t, ops) })
    if (marks.kind !== 'mark') return
    expectOk(
      await t.run(
        'design.part.update',
        { partId: t.s.partId, alreadyCut: marks.units, cutByRun: t.planId },
        ui,
      ),
    )
    expect(part().alreadyCut).toEqual(marks.units)
    for (const u of marks.units)
      expect(part().alreadyCutMarks?.[u]).toMatchObject({
        by: 'run',
        fingerprint: expect.any(String),
      })
    // marked already: nothing more to mark
    expect(runCutMarks(last, plan, part())).toEqual({ kind: 'none', reason: 'nothing' })
  })

  it('DF135 C2: a stopped real run offers only the finished operations, not the one in progress', async () => {
    const r = await realRun()
    const { t } = r
    const ops = t.s.plan(t.planId).setups[0]!.operations.map((o) => o.id)
    await toSecondTool(r, ops[0]!)
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    expectErrCode(await r.result, 'op.aborted')
    expect(await waitFor(() => t.status().lastRun?.jobId === r.jobId)).toBe(true)
    const last = t.status().lastRun!
    const stoppedIn = ops.indexOf(last.planOperationId!)
    expect(stoppedIn).toBeGreaterThan(0)
    expect(last).toMatchObject({
      outcome: 'stopped',
      real: true,
      finished: ops.slice(0, stoppedIn),
    })
    const marks = runCutMarks(last, t.s.plan(t.planId), t.s.d.doc.parts[t.s.partId]!)
    expect(marks.kind).toBe('offer')
    if (marks.kind !== 'offer') return
    expect(marks.units.length).toBeGreaterThan(0)
    // a unit the stopped operation machines is not offered (Q197: it stays not cut)
    for (const u of unitsOf(t, [ops[stoppedIn]!])) expect(marks.units).not.toContain(u)
  })

  it('DF135 C2: an interrupted real run offers nothing while a resume is pending, then its finished operations', async () => {
    const r = await realRun()
    const { t } = r
    const ops = t.s.plan(t.planId).setups[0]!.operations.map((o) => o.id)
    // streaming in the third operation: the first is certainly finished
    await r.advance(() => {
      const j = t.status().job
      return j?.phase === 'streaming' && ops.indexOf(j.planOperationId ?? '') >= 2
    })
    r.port().unplug()
    expectErrCode(await r.result, 'machine.connection')
    expect(await waitFor(() => t.status().lastRun?.interruption !== undefined)).toBe(true)
    const plan = t.s.plan(t.planId)
    const part = t.s.d.doc.parts[t.s.partId]!
    expect(runCutMarks(t.status().lastRun, plan, part)).toEqual({
      kind: 'none',
      reason: 'resumePending',
    })
    t.client.dismissInterruption()
    const last = t.status().lastRun!
    const stoppedIn = ops.indexOf(last.planOperationId!)
    expect(stoppedIn).toBeGreaterThan(0)
    expect(last.finished).toEqual(ops.slice(0, stoppedIn))
    expect(runCutMarks(last, plan, part).kind).toBe('offer')
  })

  it('a pulled cable mid-run fails the job (machine.connection) and closes the connection', async () => {
    const r = await realRun()
    await r.streaming()
    r.port().unplug()
    expectErrCode(await r.result, 'machine.connection')
    expect(await waitFor(() => r.t.status().connection.state === 'closed')).toBe(true)
  })

  it('a controller that stops answering mid-run trips the watchdog', async () => {
    const r = await realRun()
    await r.streaming()
    r.port().emulator.setSilent(true)
    expectErrCode(await r.result, 'machine.connection')
    expect(await waitFor(() => r.t.status().connection.state === 'closed')).toBe(true)
  })

  it('a hard limit mid-run: ALARM:1 fails the job, the position counts as unverified (DF173 G2)', async () => {
    const r = await realRun()
    await r.streaming()
    r.port().emulator.triggerHardLimit()
    const e = expectErrCode(await r.result, 'machine.alarm')
    expect(e.message).toContain('ALARM:1')
    expect(r.t.status()).toMatchObject({
      homed: true,
      positionUnverified: true,
      alarm: { code: 1 },
    })
    expect(r.t.status().job).toBeUndefined()
    // a real run is refused until the controller is reset and homed again
    const { jobId } = expectOk(await r.t.run('run.job.start', { planId: r.t.planId }, ui)) as {
      jobId: string
    }
    expectErrCode(await r.t.d.job(jobId).unwrap().result, 'run.state')
  })

  // DF134 (dogfood): a limit switch hit while cleaning after a completed run; Reset (immediate)
  // did nothing visible and Unlock stayed disabled until a reconnect
  it('a hard limit after a completed run: reset clears the critical alarm, unlock or home, G54 kept, the record stays done', async () => {
    const r = await realRun({ settings: { 21: 1 } })
    const { t } = r
    await r.advance(() => false)
    expectOk(await r.result)
    expect(t.client.runRecord()?.state).toBe('done')
    const workZero = t.status().workZero
    // the switch pressed and let go while idle: ALARM:1, critical (GRBL answers nothing)
    r.port().limitPin('x', true)
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    // DF173 G2: homed stays, unverified (a hard stop may lose steps)
    expect(t.status()).toMatchObject({ homed: true, positionUnverified: true, alarm: { code: 1 } })
    expect(t.status().alarm?.reset).toBeUndefined()
    expectErrCode(await t.run('run.machine.unlock', {}, ui), 'run.state')
    r.port().limitPin('x', false)
    // Reset (immediate): GRBL restarts locked ('$H'|'$X' to unlock); the alarm is no longer critical
    expectOk(await t.run('run.machine.reset', {}, ui))
    expect(await waitFor(() => t.status().alarm?.reset === true)).toBe(true)
    expect(await waitFor(() => t.status().state === 'Alarm')).toBe(true)
    expect(t.status()).toMatchObject({ homed: true, alarm: { code: 1, reset: true } })
    expect(t.status().pins).toBeUndefined()
    // overrides are no longer refused, unlock works and keeps the work zero
    expectOk(await t.run('run.override.set', { feed: 'reset' }, ui))
    expectOk(await t.run('run.machine.unlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expect(t.status().alarm).toBeUndefined()
    expect(t.status().workZero).toEqual(workZero)
    // homing (recommended) keeps it too
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    expect(t.status()).toMatchObject({ homed: true, workZero })
    expect(t.status().positionUnverified).toBeUndefined()
    // the completed run's record is not an interruption
    expect(t.client.runRecord()?.state).toBe('done')
    expect(t.status().lastRun?.interruption).toBeUndefined()
  })

  it('DF173 G2: Reset and unlock in one click after a hard limit: Idle, homed but unverified, G54 kept; refused in a run', async () => {
    const r = await realRun({ settings: { 21: 1 } })
    const { t } = r
    await r.advance(() => false)
    expectOk(await r.result)
    const workZero = t.status().workZero
    r.port().limitPin('x', true)
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    r.port().limitPin('x', false)
    // one action: the reset GRBL needs, then $X; nothing moves
    const before = t.status().mpos
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expect(t.status()).toMatchObject({ homed: true, positionUnverified: true, workZero })
    expect(t.status().alarm).toBeUndefined()
    expect(t.status().mpos).toEqual(before)
    // without a pending alarm it is a plain unlock
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    // a run waits for homing: the pre-flight's check says so
    const refused = expectErrCode(
      await t.run('run.job.check', { planId: t.planId }, ui),
      'run.state',
    )
    expect(refused.issues[0]?.rule).toBe('positionUnverified')
  })

  it('a hard limit with the switch still pressed after the reset: Pn shows it, homing waits for its release', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings: { ...settings, 21: 1 } }, timeScale: 'max' }),
    })
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    // away from both ends (DF173 G4: near the home end the switch would count as the home switch)
    expectOk(await t.run('run.machine.jog', { by: [0, -100, 0], feed: 5000 }, ui))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().mpos[1] < -90)).toBe(true)
    await sleep(600)
    const port = t.serial!.opened[0]!
    port.limitPin('y', true)
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.run('run.machine.reset', {}, ui))
    // GRBL checks the limits at init: locked, `[MSG:Check Limits]`, the pin in every report
    expect(await waitFor(() => t.status().pins === 'Y')).toBe(true)
    expect(t.status()).toMatchObject({ state: 'Alarm', alarm: { code: 1, reset: true } })
    // homing on a pressed switch could take the wrong switch for home: refused with the switch named
    const blocked = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    const refused = expectErrCode(await t.d.job(blocked.jobId).unwrap().result, 'run.state')
    expect(refused.message).toContain('the Y limit switch is still pressed')
    expect(refused.issues[0]?.rule).toBe('limitPressed')
    port.limitPin('y', false)
    expect(await waitFor(() => t.status().pins === undefined)).toBe(true)
    const again = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(again.jobId).unwrap().result)
    expect(t.status()).toMatchObject({ homed: true, state: 'Idle' })
    expect(t.status().alarm).toBeUndefined()
  })

  // DF173 G3: Go to before homing needs a work zero set in this connection
  it('DF173 G3: a work zero set before homing is marked until homing or a lost position', async () => {
    const t = await setup()
    expectOk(await t.open())
    expect(t.status()).toMatchObject({ homed: false })
    expectOk(await t.run('run.machine.unlock', {}, ui))
    expect(t.status().workZeroSet).toBeUndefined()
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'] }, ui))
    expect(t.status().workZeroSet).toBe(true)
    // a hard limit before homing: the position may be off, the mark goes
    expectOk(await t.client.simulateInput('x', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expect(t.status().workZeroSet).toBeUndefined()
    expectOk(await t.client.simulateInput('x', false))
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expectOk(await t.run('run.workZero.set', { axes: ['z'] }, ui))
    expect(t.status().workZeroSet).toBe(true)
    // homing ends it (and the position is known again)
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    expect(t.status().workZeroSet).toBeUndefined()
    expectOk(await t.run('run.workZero.set', { axes: ['z'] }, ui))
    expect(t.status().workZeroSet).toBeUndefined()
  })

  // DF173 G6: single-axis homing on a build with H (the developer's VMZHL)
  it('DF173 G6: $HX, $HY, $HZ one at a time; homed once all three are; refused without H', async () => {
    const plain = await setup()
    expectOk(await plain.open())
    expect(plain.status().singleAxisHoming).toBeUndefined()
    const { jobId: j0 } = expectOk(await plain.run('run.machine.home', { axis: 'X' }, ui)) as {
      jobId: string
    }
    const refused = expectErrCode(await plain.d.job(j0).unwrap().result, 'run.state')
    expect(refused.issues[0]?.rule).toBe('singleAxisHoming')

    const t = await setup({ virtualBuild: { letters: 'VMZHL', blocks: 35, rx: 254 } })
    expectOk(await t.open())
    // L: boots unlocked, not homed
    expect(t.status()).toMatchObject({ state: 'Idle', homed: false, singleAxisHoming: true })
    const home = async (axis: string) => {
      const { jobId } = expectOk(await t.run('run.machine.home', { axis }, ui)) as {
        jobId: string
      }
      return t.d.job(jobId).unwrap().result
    }
    const before = t.status().mpos
    expectOk(await home('Z'))
    // forced origin: Z at 0, X and Y where they were
    expect(t.status().mpos[2]).toBeCloseTo(0, 3)
    expect(t.status().mpos[0]).toBeCloseTo(before[0], 3)
    expect(t.status()).toMatchObject({ homed: false, homedAxes: ['Z'] })
    expectOk(await home('X'))
    expect(t.status()).toMatchObject({ homed: false, homedAxes: ['X', 'Z'] })
    expectOk(await home('Y'))
    expect(t.status()).toMatchObject({ homed: true })
    expect(t.status().homedAxes).toBeUndefined()
    // a hard limit: unverified until all three are homed again
    expectOk(await t.run('run.machine.jog', { by: [-20, 0, 0], feed: 3000 }, ui))
    expectOk(await t.client.simulateInput('x', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.client.simulateInput('x', false))
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expect(t.status()).toMatchObject({ homed: true, positionUnverified: true })
    expectOk(await home('X'))
    expect(t.status()).toMatchObject({ positionUnverified: true, homedAxes: ['X'] })
    expectOk(await home('Y'))
    expectOk(await home('Z'))
    expect(t.status().positionUnverified).toBeUndefined()
    expect(t.status().homedAxes).toBeUndefined()
  })

  // DF173 G4/G8: the developer's machine has switches at both ends of every axis (one pin each)
  it('DF173 G4/G8: a switch hit jogging toward the home end allows Home and refuses jogs further in; the far end refuses Home', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const job = async (name: string, args: object = {}) => {
      const { jobId } = expectOk(await t.run(name, args, ui)) as { jobId: string }
      return t.d.job(jobId).unwrap().result
    }
    // X homes to + (back right): a jog X+ runs onto the home-end switch (from 20 mm inside: no
    // position evidence, the jog's direction decides)
    expectOk(await t.run('run.machine.jog', { by: [-20, 0, 0], feed: 5000 }, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expectOk(await t.run('run.machine.jog', { by: [5, 0, 0], feed: 1000 }, ui))
    expectOk(await t.client.simulateInput('x', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expect(t.status()).toMatchObject({ pins: 'X', switchEnds: { X: 1 } })
    // further in is refused in words; the other way is free
    const into = expectErrCode(
      await t.run('run.machine.jog', { by: [1, 0, 0], feed: 1000 }, ui),
      'run.state',
    )
    expect(into.issues[0]?.rule).toBe('limitPressedJog')
    expect(into.message).toContain('the X limit switch is pressed at X+')
    expectErrCode(
      await t.run('run.machine.jog', { by: [1, 0, 0], feed: 1000, continuous: true }, ui),
      'run.state',
    )
    // Home from the home switch: GRBL ends the approach at once, pulls off and locates
    expectOk(await job('run.machine.home'))
    expect(t.status()).toMatchObject({ homed: true, state: 'Idle' })
    expect(t.status().positionUnverified).toBeUndefined()
    expectOk(await t.client.simulateInput('x', false))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().pins === undefined)).toBe(
      true,
    )
    expect(t.status().switchEnds).toBeUndefined()
    // a jog X− far from both ends onto a switch: the far end; Home is refused, a jog X− too
    expectOk(await t.run('run.machine.jog', { by: [-150, 0, 0], feed: 5000 }, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expectOk(await t.run('run.machine.jog', { by: [-5, 0, 0], feed: 1000 }, ui))
    expectOk(await t.client.simulateInput('x', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().switchEnds?.X === -1)).toBe(true)
    const refused = expectErrCode(await job('run.machine.home'), 'run.state')
    expect(refused.issues[0]?.rule).toBe('limitPressed')
    expect(refused.message).toContain('pressed at the far end')
    expectErrCode(await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 1000 }, ui), 'run.state')
    // the advanced user's "Home anyway"
    expectOk(await job('run.machine.home', { force: true }))
  })

  it('the virtual machine simulates a limit switch and the door (DF134); a real one refuses', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings }, timeScale: 'max' }) })
    expectOk(await t.open())
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    // the virtual machine has hard limits on ($21=1)
    expectOk(await t.client.simulateInput('z', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.client.simulateInput('z', false))
    expectOk(await t.run('run.machine.reset', {}, ui))
    expect(await waitFor(() => t.status().alarm?.reset === true)).toBe(true)
    expectOk(await t.run('run.machine.unlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expectOk(await t.client.simulateInput('door', true))
    expect(await waitFor(() => t.status().state === 'Door:1' && t.status().pins === 'D')).toBe(true)
    expectOk(await t.client.simulateInput('door', false))
    expect(await waitFor(() => t.status().state === 'Door:0')).toBe(true)
    // DF143: the probe input, for the probe check ("Touch probe")
    expectOk(await t.client.simulateInput('probe', true))
    expect(await waitFor(() => t.status().pins?.includes('P') === true)).toBe(true)
    expectOk(await t.client.simulateInput('probe', false))
    expect(await waitFor(() => t.status().pins?.includes('P') !== true)).toBe(true)
    expectOk(await t.run('run.connection.close', {}, ui))
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    expectErrCode(await t.client.simulateInput('x', true), 'run.state')
  })

  it('a hard limit from a jog: Unlock and back off, homed but unverified, a run waits for $H (DF143)', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const before = t.status().mpos
    // a jog toward X− runs onto the X switch: ALARM:1 with the jog's direction
    expectOk(await t.run('run.machine.jog', { by: [-5, 0, 0], feed: 1000 }, ui))
    expectOk(await t.client.simulateInput('x', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expect(t.status().alarm).toMatchObject({ code: 1, jog: [-1, 0, 0] })
    // DF173 G2: homed stays, unverified
    expect(t.status()).toMatchObject({ homed: true, positionUnverified: true })
    const backed = expectOk(await t.run('run.machine.backOff', { distance: 3 }, ui)) as {
      jobId: string
    }
    // the virtual switch releases as the axis leaves it (a second ALARM:1 on GRBL without its
    // state check): reset, unlock and back off once more
    expect(expectOk(await t.d.job(backed.jobId).unwrap().result)).toEqual({
      positionUnverified: true,
    })
    const st = t.status()
    expect(st).toMatchObject({ state: 'Idle', homed: true, positionUnverified: true })
    expect(st.alarm).toBeUndefined()
    expect(st.pins).toBeUndefined()
    // moved off toward X+ (against the jog), never further than the jog plus twice the back-off
    expect(st.mpos[0]).toBeGreaterThan(before[0] - 5)
    expect(st.mpos[0]).toBeLessThanOrEqual(before[0] + 6 + 1e-3)
    // jogs wait for the quiet time, then work
    const early = await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 1000 }, ui)
    if (early.isErr()) expect(early.unwrapErr().issues[0]?.rule).toBe('backingOff')
    let jogged = false
    for (const end = Date.now() + 5000; !jogged && Date.now() < end;) {
      jogged = (await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 1000 }, ui)).isOk()
      if (!jogged) await sleep(100)
    }
    expect(jogged).toBe(true)
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    // a run waits until homed again
    const start = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    const refused = expectErrCode(await t.d.job(start.jobId).unwrap().result, 'run.state')
    expect(refused.issues[0]?.rule).toBe('positionUnverified')
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    expect(t.status().positionUnverified).toBeUndefined()
  })

  it('DF214: Go to with the top only 3 mm above the stock (a long tool) never passes the top', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const env = t.status().envelope!
    const top = machineTopZ(env)
    const stockTop = top - 3
    const m0 = t.status().mpos
    // G54 Z on a stock top 3 mm under the machine top; the setup's clearance (10 mm) cannot fit
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, m0[2] - stockTop] }, ui))
    let highest = -Infinity
    const settle = (end: readonly number[]) =>
      waitFor(() => {
        const s = t.status()
        highest = Math.max(highest, s.mpos[2])
        return s.state === 'Idle' && s.mpos.every((v, i) => Math.abs(v - end[i]!) < 1e-3)
      })
    const send = async (steps: readonly { to: readonly number[] }[]) => {
      for (const st of steps)
        expectOk(await t.run('run.machine.jog', { to: [...st.to], feed: 5000 }, ui))
      expect(await settle(steps[steps.length - 1]!.to)).toBe(true)
    }
    for (const [i, lift] of (['top', 'safe', 'none'] as const).entries()) {
      // start 1 mm inside the stock, then go 40 mm across to 1 mm above it
      const s0 = t.status()
      await send([{ to: [s0.mpos[0], s0.mpos[1], stockTop - 1] }])
      const s = t.status()
      const wco = [0, 1, 2].map((k) => s.mpos[k]! - s.wpos[k]!) as [number, number, number]
      const safeZ = goToSafeZ({ wcoZ: wco[2], clearance: 10, envelope: env })
      expect(safeZ).toBe(top)
      const steps = expectOk(
        goToMoves({
          from: s.mpos,
          wco,
          target: [s.wpos[0] + (i % 2 === 0 ? -40 : 40), s.wpos[1], 1],
          frame: 'work',
          mode: 'absolute',
          safeZ,
          lift,
          top,
          envelope: env,
        }),
      )
      expect(Math.max(...steps.map((st) => st.to[2]))).toBeLessThanOrEqual(top)
      highest = -Infinity
      await send(steps)
      expect(highest).toBeLessThanOrEqual(top + 1e-3)
      expect(t.status().alarm).toBeUndefined()
      expect(t.status().wpos[2]).toBeCloseTo(1, 3)
    }
    // a typed target above the top is refused, nothing to send
    const s = t.status()
    const wco = [0, 1, 2].map((k) => s.mpos[k]! - s.wpos[k]!) as [number, number, number]
    expectErrCode(
      goToMoves({
        from: s.mpos,
        wco,
        target: [0, 0, 3.5],
        frame: 'work',
        mode: 'absolute',
        safeZ: top,
        lift: 'top',
        top,
        envelope: env,
      }),
      'run.travel',
    )
  })

  it('DF214: a Go to’s Z lift into the top switch backs off Z−, not along the X/Y queued after it', async () => {
    const t = await setup()
    // real time: the lift is still under way when the switch closes
    expectOk(await t.open({ prepare: true, timeScale: 1 }))
    const top = machineTopZ(t.status().envelope!)
    const [x, y] = t.status().mpos
    expectOk(await t.run('run.machine.jog', { to: [x, y, top - 20], feed: 5000 }, ui))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().mpos[2] < top - 19)).toBe(
      true,
    )
    // the Go to's steps, queued at once: up slowly, across, down
    for (const [to, feed] of [
      [[x, y, top], 300],
      [[x - 30, y - 20, top], 5000],
      [[x - 30, y - 20, top - 10], 5000],
    ] as const)
      expectOk(await t.run('run.machine.jog', { to: [...to], feed }, ui))
    expect(await waitFor(() => t.status().state.startsWith('Jog'))).toBe(true)
    await sleep(400)
    // the Z switch closes on the way up
    expectOk(await t.client.simulateInput('z', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expect(t.status().alarm?.jog).toEqual([0, 0, 1])
    const zAt = t.status().mpos[2]
    const backed = expectOk(await t.run('run.machine.backOff', { distance: 3 }, ui)) as {
      jobId: string
    }
    expectOk(await t.d.job(backed.jobId).unwrap().result)
    const st = t.status()
    expect(st.state).toBe('Idle')
    // down off the switch, X and Y where the lift was
    expect(st.mpos[2]).toBeLessThan(zAt - 1)
    expect(st.mpos[0]).toBeCloseTo(x, 3)
    expect(st.mpos[1]).toBeCloseTo(y, 3)
  })

  it('a hard limit outside a jog has no direction: back off is refused (DF143)', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    await sleep(600)
    expectOk(await t.client.simulateInput('y', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expect(t.status().alarm?.jog).toBeUndefined()
    const backed = expectOk(await t.run('run.machine.backOff', {}, ui)) as { jobId: string }
    const refused = expectErrCode(await t.d.job(backed.jobId).unwrap().result, 'run.state')
    expect(refused.issues[0]?.rule).toBe('notJogLimit')
  })

  it('a hard limit during a run has no jog direction (DF143: never unlocked in a run)', async () => {
    const r = await realRun({ settings: { 21: 1 } })
    await r.streaming()
    r.port().limitPin('x', true)
    expect(await waitFor(() => r.t.status().alarm?.code === 1)).toBe(true)
    expect(r.t.status().alarm?.jog).toBeUndefined()
  })

  it('a probe miss at a tool change keeps the run waiting: unlock, probe again, continue', async () => {
    const r = await realRun()
    const { t } = r
    await r.advance(() => t.status().job?.phase === 'toolChange')
    expect(r.done()).toBe(false)
    const n = t.status().job!.toolChange!.n
    // no plate under the tool: ALARM:5
    const probe = (args: object) =>
      t.run('run.machine.probeZ', args, ui).then(async (started) => {
        if (started.isErr()) return started
        const { jobId } = started.unwrap() as { jobId: string }
        return t.d.job(jobId).unwrap().result
      })
    const miss = await probe({ plateThickness: 5, maxTravel: 2 })
    expect(expectErrCode(miss, 'machine.alarm').message).toContain('ALARM:5')
    expect(t.status()).toMatchObject({ homed: true, alarm: { code: 5 } })
    expect(t.status().job).toMatchObject({ phase: 'toolChange' })
    expectErrCode(await t.run('run.job.continue', { toolChange: n }, ui), 'run.state')
    expectOk(await t.run('run.machine.unlock', {}, ui))
    // the plate laid 3 mm below the tool
    const z = t.status().mpos[2]
    const before = t.status().workZero
    r.port().emulator.setProbePlate(z - 3)
    const probed = expectOk(await probe({ plateThickness: 5, feed: 500 })) as {
      workZero: number[]
    }
    expect(probed.workZero[2]).toBeCloseTo(z - 8, 3)
    expect(probed.workZero[0]).toBe(before[0])
    // continue every remaining wait: the run completes
    expectOk(await t.run('run.job.continue', { toolChange: n }, ui))
    await r.advance(() => false)
    expectOk(await r.result)
  })

  // DF82: holds DFYOM did not send, from the controller side (its hold and cycle-start buttons,
  // its safety door). Spec: docs/modes/run.md#external-holds-df82
  /** Mid-run with the controller at real time, the machine moving (`Run`). */
  async function moving(r: Awaited<ReturnType<typeof realRun>>) {
    await r.streaming()
    r.port().setTimeScale(1)
    await r.advance(() => r.port().emulator.status().state === 'Run')
    expect(r.done()).toBe(false)
    return r.t.d.job(r.jobId).unwrap()
  }

  it("the machine's hold button pauses the run job at Hold:0; job.resume (UI) resumes it", async () => {
    const r = await realRun()
    const { t, jobId } = r
    const handle = await moving(r)
    r.port().press('feedHold')
    expect(await waitFor(() => handle.state === 'paused')).toBe(true)
    expect(r.port().emulator.status().state).toBe('Hold:0')
    expect(await waitFor(() => t.status().holdBy === 'machine')).toBe(true)
    expect(t.status()).toMatchObject({ state: 'Hold:0', job: { phase: 'held' } })
    // agents may not resume a real run (Q50); the UI may
    expectErrCode(await t.run('job.resume', { jobId }), 'permission.denied')
    expect(expectOk(await t.run('job.resume', { jobId }, ui))).toEqual({ state: 'running' })
    expect(handle.state).toBe('running')
    expect(await waitFor(() => r.port().emulator.status().state === 'Run')).toBe(true)
    // our own pause, ended by the machine's cycle-start button: the job runs again
    expect(expectOk(await t.run('job.pause', { jobId }, ui))).toEqual({ state: 'paused' })
    expect(await waitFor(() => t.status().holdBy === 'app')).toBe(true)
    r.port().press('cycleStart')
    expect(await waitFor(() => handle.state === 'running')).toBe(true)
    expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
    // and the machine's hold, ended by its cycle-start button
    await r.advance(() => r.port().emulator.status().state === 'Run')
    r.port().press('feedHold')
    expect(await waitFor(() => handle.state === 'paused')).toBe(true)
    r.port().press('cycleStart')
    expect(await waitFor(() => handle.state === 'running')).toBe(true)
    r.port().setTimeScale('max')
    await r.advance(() => false)
    expectOk(await r.result)
  })

  it('the safety door pauses the run job; job.resume is refused until the door is closed', async () => {
    const r = await realRun()
    const { t, jobId } = r
    const handle = await moving(r)
    r.port().door(true)
    expect(await waitFor(() => handle.state === 'paused')).toBe(true)
    expect(r.port().emulator.status().state).toBe('Door:1')
    const e = expectErrCode(await t.run('job.resume', { jobId }, ui), 'run.state')
    expect(e.message).toContain('the safety door is open: close it, then resume')
    expect(handle.state).toBe('paused')
    // closing the door does not resume by itself (GRBL waits for the cycle start)
    r.port().door(false)
    expect(await waitFor(() => t.status().state === 'Door:0')).toBe(true)
    expect(handle.state).toBe('paused')
    expect(expectOk(await t.run('job.resume', { jobId }, ui))).toEqual({ state: 'running' })
    r.port().setTimeScale('max')
    await r.advance(() => false)
    expectOk(await r.result)
  })

  it("the machine's hold button pauses a Probe Z job at Hold:0; job.resume finishes the probe", async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings }, timeScale: 'max' }),
    })
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    const port = t.serial!.opened[0]!
    port.emulator.setProbePlate(t.status().mpos[2] - 20)
    port.setTimeScale(1)
    const { jobId } = expectOk(
      await t.run('run.machine.probeZ', { plateThickness: 5, feed: 300 }, ui),
    ) as { jobId: string }
    const handle = t.d.job(jobId).unwrap()
    expect(await waitFor(() => port.emulator.status().state === 'Run')).toBe(true)
    port.press('feedHold')
    expect(await waitFor(() => handle.state === 'paused')).toBe(true)
    expect(port.emulator.status().state).toBe('Hold:0')
    expect(await waitFor(() => t.status().holdBy === 'machine')).toBe(true)
    expect(expectOk(await t.run('job.resume', { jobId }, ui))).toEqual({ state: 'running' })
    // the machine's own cycle start after its hold resumes the job too (once DFYOM saw it move)
    expect(await waitFor(() => t.status().state === 'Run')).toBe(true)
    port.press('feedHold')
    expect(await waitFor(() => handle.state === 'paused')).toBe(true)
    port.press('cycleStart')
    expect(await waitFor(() => handle.state === 'running')).toBe(true)
    port.setTimeScale('max')
    const probed = expectOk(await handle.result) as { contact: number[] }
    expect(probed.contact[2]).toBeLessThan(0)
  })
})

describe('run.settings.write (hardening DF233)', { timeout: 60_000 }, () => {
  const PATH = '/dev/cu.usbmodem1101'
  type Written = {
    results: { n: number; status: string; readBack?: number }[]
    settings?: Record<string, number>
    warnings: { n: number; kind: string }[]
    backup?: { savedAt: string }
    controllerSettings?: string
    positionUnverified?: true
  }
  const libraryItem = (t: Awaited<ReturnType<typeof setup>>) => {
    const f = t.s.library.lookup('machine', t.s.machineId)
    if (f.state !== 'found') throw new Error('no machine')
    return f.item
  }

  it('virtual: an agent writes and reads back; no backup, the library untouched; refusals', async () => {
    const t = await setup()
    const revision = libraryItem(t).revision
    expectOk(await t.open({ prepare: true }))
    const w = expectOk(
      await t.run('run.settings.write', {
        changes: [
          { n: 110, value: 4321 },
          { n: 23, value: 1 },
        ],
      }),
    ) as Written
    expect(w.results.map((r) => [r.n, r.status, r.readBack])).toEqual([
      [23, 'written', 1],
      [110, 'written', 4321],
    ])
    expect(w.warnings).toEqual([{ n: 23, kind: 'homeAgain' }])
    expect(w.backup).toBeUndefined()
    expect(w.positionUnverified).toBe(true)
    expect(libraryItem(t).revision).toBe(revision)
    // the connection follows the read-back: the query, the status's counter and the envelope
    const check = expectOk(t.d.query('run.settings.check', {}, agent)).value as {
      settings: Record<string, number>
    }
    expect(check.settings['110']).toBe(4321)
    expect(t.status()).toMatchObject({ settingsWrites: 1, positionUnverified: true })
    expect(t.status().envelope?.homingMask).toBe(1)
    // refusals before anything is written
    const bad = await t.run('run.settings.write', { changes: [{ n: 10, value: 0 }] })
    expectErrCode(bad, 'input.malformed')
    expect(bad.unwrapErr().issues[0]?.rule).toBe('statusReport')
    const same = await t.run('run.settings.write', { changes: [{ n: 110, value: 4321 }] })
    expect(same.unwrapErr().issues[0]?.rule).toBe('noChanges')
    // not while the machine moves
    expectOk(await t.run('run.machine.jog', { by: [-50, 0, 0], feed: 100 }))
    expect(await waitFor(() => t.status().state === 'Jog')).toBe(true)
    const moving = await t.run('run.settings.write', { changes: [{ n: 111, value: 999 }] })
    expectErrCode(moving, 'run.state')
    expect(moving.unwrapErr().issues[0]?.rule).toBe('notIdle')
    expectOk(await t.run('run.machine.jogCancel', {}))
  })

  it('serial: UI only; the $$ backed up first, the read-back kept as the snapshot; restore', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    const before = libraryItem(t).controllerSettings.unwrap().settings
    const args = { changes: [{ n: 110, value: 4000 }] }
    expectErrCode(await t.run('run.settings.write', args), 'permission.denied')
    const w = expectOk(await t.run('run.settings.write', args, ui)) as Written
    expect(w.results).toMatchObject([{ n: 110, status: 'written', readBack: 4000 }])
    expect(w.controllerSettings).toBe('saved')
    const backups = libraryItem(t).controllerSettingsBackups.unwrap()
    expect(backups).toHaveLength(1)
    expect(backups[0]).toMatchObject({ reason: 'edit', port: PATH, savedAt: w.backup?.savedAt })
    expect(backups[0]?.settings).toEqual(before)
    expect(libraryItem(t).controllerSettings.unwrap()).toMatchObject({
      source: 'write',
      port: PATH,
    })
    expect(libraryItem(t).controllerSettings.unwrap().settings['110']).toBe(4000)
    // restore: the backup's value back, itself backed up first (newest first)
    const r = expectOk(
      await t.run(
        'run.settings.write',
        { changes: [{ n: 110, value: before['110']! }], reason: 'restore' },
        ui,
      ),
    ) as Written
    expect(r.results[0]?.status).toBe('written')
    const after = libraryItem(t).controllerSettingsBackups.unwrap()
    expect(after.map((b) => [b.reason, b.settings['110']])).toEqual([
      ['restore', 4000],
      ['edit', before['110']],
    ])
    expect(libraryItem(t).controllerSettings.unwrap().settings).toEqual(before)
  })

  it('serial without a library machine: refused before anything is written', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings } }),
      // the connection's library machine unknown (a plan copy from no library machine)
      wrap: (c) =>
        new Proxy(c, {
          get: (target, p) => {
            if (p === 'libraryMachineId') return undefined
            const v: unknown = Reflect.get(target, p, target)
            return typeof v === 'function' ? (v as () => unknown).bind(target) : v
          },
        }) as MachineService,
    })
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    const refused = await t.run('run.settings.write', { changes: [{ n: 110, value: 4000 }] }, ui)
    expectErrCode(refused, 'run.state')
    expect(refused.unwrapErr().issues[0]?.rule).toBe('noBackup')
    const check = expectOk(t.d.query('run.settings.check', {}, agent)).value as {
      settings: Record<string, number>
    }
    expect(check.settings['110']).not.toBe(4000)
  })
})
