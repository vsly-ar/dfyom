// Test-only: the harness of the run commands tests (commands*.test.ts, split by topic so they
// spread over the workers, proposal-test-tiers TT3): a plan of the plan fixture, a dispatcher
// with an in-process machine host (real timers, time scale max), loopback serial ports. Not app
// code. Spec: docs/modes/run-v0.1.md#testing
import type { SimPreset } from './sim/column-map'
import { expectOk } from '../../shared/testing/result'
import { fail, Ok, type AppResult } from '../../shared/result'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import type { Source } from '../commands/context'
import { agentSource, fakeIds, uiSource } from '../commands/testing'
import { libraryInput, machineValues } from '../library/library.fixture'
import { planSetup, type PlanSetup } from '../plan/plan.fixture'
import { createKeptPrograms } from '../post/kept-programs'
import { createToolpathCache } from '../toolpath/cache'
import { systemTimerHost } from './clock'
import { followLibrary } from './live-machine'
import { MachineClient, type MachineClientOptions } from './host/client'
import { inProcessHostFactory } from './host/in-process'
import type { MachineService, RunStatus } from './service'
import { loopbackSerialPorts, type LoopbackOptions } from './grbl/loopback.fixture'
import { machineSettings } from './grbl/emulator/settings'
import { Machine } from '../library/machine'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { evaluatePart, type PartEvaluation } from '../geometry/evaluate'
import { testKernel } from '../design/reference-compare.testing'
import type { ProjectDoc } from '../project/document'
import type { EvaluationService, PartEvaluationState } from '../design/evaluation'
import { planGeometryInput } from '../plan/plan'

// core stays environment-neutral (no node: imports, eslint): the built-in fs as gcode-file.test.ts
export const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, e: 'utf8'): string } }
  }
).process.getBuiltinModule('node:fs')

export const region2d = nodeRegion2d()
export const agent = agentSource()
export const ui = uiSource()
/** The clients `setup` and the tests made, closed after each test (`closeClients`). */
export const clients: MachineClient[] = []

/** Closes the clients `setup` made: each test file's `afterEach`. */
export function closeClients(): void {
  for (const c of clients.splice(0)) c.close()
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Polls `cond` until it holds or `ms` of wall time passed (not a count of polls: a loaded
 * machine stretches each 5 ms sleep, and the budget must stay below the test's timeout). */
export async function waitFor(cond: () => boolean, ms = 30_000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (cond()) return true
    await sleep(5)
  }
  return cond()
}

/**
 * The test part without its facing, for starts at a later operation or line with nothing proven
 * cut (hardening DF691): on a facing that was not cut they are refused.
 */
export async function unfacedPart(s: PlanSetup): Promise<void> {
  const { partId } = s
  await s.run('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '40',
      width: '25',
      cornerRadius: '4',
    },
    depth: '8',
  })
  await s.run('design.drilling.add', { partId, center: ['15', '15'], diameter: '6' })
  await s.run('design.drilling.add', {
    partId,
    center: ['85', '15'],
    diameter: '6',
    bottom: 'flat',
    depth: '12',
  })
  await s.run('design.profile.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '84',
      width: '44',
      cornerRadius: '5',
    },
    side: 'outside',
  })
}

export async function setup(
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
    /** The corner the machine homes to (the library machine's is back right). */
    homingCorner?: 'frontLeft' | 'frontRight' | 'backLeft'
    /** DF226 RO4: the machine's acceleration, mm/s² on every axis (before the plan copies it). */
    acceleration?: string
    /** A spindle the program controls (the library machine's is switched by hand). */
    gcodeSpindle?: boolean
    /** DF227 SM4b: the app's remembered simulation quality. */
    simPreset?: SimPreset
    /** More client options (the journal, keep awake). */
    client?: Partial<MachineClientOptions>
    /** DF227 SM6: builds the part instead of the test part (on a plan setup without one). */
    part?: (s: PlanSetup) => Promise<void>
    /** DF234 LZ4: a plan made elsewhere (laser-marks.fixture.ts) in place of the test plan. */
    made?: { s: PlanSetup; planId: string; machineId: string }
    /** DF1157: the app's mode, read at every call. */
    trustSetup?: () => boolean
    /** DF227 SM7: plans' parts evaluated in-process (the compare with the simulated stock). */
    evaluations?: boolean
    /** RE6 (with `evaluations`): plans read them; false now = an app that leaves no chamfer out. */
    evaluated?: () => boolean
  } = {},
) {
  /** DF1731: the window that starts a run; `heard`: its sign of life (none: no window). */
  const window: { heard?: (source: Source) => Promise<void> | undefined } = {}
  const s: PlanSetup =
    opts.made?.s ?? (await planSetup(opts.part === undefined ? {} : { part: false }))
  const machineId = opts.made?.machineId ?? s.machineId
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
  if (opts.homingCorner !== undefined)
    await s.run('library.machine.update', {
      id: s.machineId,
      revision: 1,
      values: { ...libraryInput(machineValues()), homingCorner: opts.homingCorner },
    })
  if (opts.gcodeSpindle === true)
    await s.run('library.machine.update', {
      id: s.machineId,
      revision: 1,
      values: {
        ...libraryInput(machineValues()),
        spindle: { control: 'gcode', maxSpeed: '24000' },
      },
    })
  // a bottom facing too: setups Bottom, Top (task E2)
  if (opts.bottom === true)
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
  const planId = opts.made?.planId ?? (await s.create({ machineLibraryItemId: s.machineId }))
  const ops = opts.made === undefined ? s.plan(planId).setups.at(-1)!.operations : []
  // the drill (the facing is cut before it) has no speeds of its own
  const drill = opts.part === unfacedPart ? ops[0] : ops[1]
  for (const op of ops.filter((o) => drill !== undefined && o.tool === drill.tool))
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    })
  const found = s.library.lookup('machine', machineId)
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
    ...opts.client,
    ...(opts.virtualCutMarks === true ? { virtualCutMarks: true } : {}),
    ...(opts.virtualBuild === undefined ? {} : { virtualBuild: opts.virtualBuild }),
    ...(opts.simPreset === undefined ? {} : { simPreset: () => opts.simPreset! }),
  })
  clients.push(client)
  followLibrary(s.library, client)
  const kernel = opts.evaluations === true ? await testKernel() : undefined
  const parts = new WeakMap<object, PartEvaluation>()
  const planPart = (doc: ProjectDoc, planId: string): PartEvaluation => {
    const { design } = doc.plans[planId]!
    let part = parts.get(design)
    if (part === undefined) {
      const input = expectOk(planGeometryInput(doc, planId, region2d))
      part = expectOk(
        kernel!.withSolids((solids) => evaluatePart(input, solids, undefined, region2d)),
      )
      parts.set(design, part)
    }
    return part
  }
  const planState = (doc: ProjectDoc, planId: string): PartEvaluationState => {
    const evaluation = planPart(doc, planId)
    // an app of before RE4 knew nothing of the chamfers' edges
    const known = opts.evaluated?.() === true ? evaluation : { ...evaluation, breaks: [] }
    return { status: 'done', inputHash: 'test', evaluation: known }
  }
  const evaluations: EvaluationService | undefined =
    kernel === undefined
      ? undefined
      : {
          state: () => ({ status: 'pending' }),
          evaluate: async () => fail('internal.unexpected', 'parts are not evaluated here'),
          evaluatePlan: async (planId) =>
            Ok({ status: 'done', inputHash: 'test', evaluation: planPart(d.doc, planId) }),
          ...(opts.evaluated === undefined ? {} : { planState }),
        }
  const programs = createKeptPrograms()
  const toolpaths = createToolpathCache(undefined, opts.trustSetup)
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: s.d.doc,
    revision: s.d.revision,
    ids: fakeIds(),
    services: {
      inputHeard: (source) => window.heard?.(source),
      workers: createInProcessWorkers(
        opts.region2d === true ? { region2d: () => Ok(region2d) } : {},
      ),
      ...(opts.region2d === true ? { region2d } : {}),
      library: s.library,
      toolpaths,
      programs,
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
  return {
    s,
    planId,
    d,
    client,
    window,
    run,
    status,
    job,
    open,
    serial,
    written,
    evaluations,
    programs,
    toolpaths,
  }
}

/** The fields of a `design.reference.compare` plan or simulation result the tests read. */
export interface PlanCompareView {
  source: string
  planId: string
  method: string
  cell: number
  faces: { face: string }[]
  stats: { max: number; overcutMax: number; undercutMax: number }
  regions: { sign: string; maxDev: number; cause?: string; operationId?: string }[]
  unexplained: number
}
