/**
 * The laser's calibration commands (DF234 LZ5): `run.laserTest.check` builds a test's program at
 * the place the tool tip stands at, with the placement, way, soft-limit and work-area problems;
 * `run.laserTest.start` builds it again and streams it as a run with head changes; and
 * `run.laser.calibrate` writes what was measured to the library machine, the open connection
 * following. Window commands, not agent tools: they need eyes on the beam.
 * Doc: docs/modes/run-laser-calibration.md
 */
import { refuseStockShape } from '../plan/stock-gate'
import { z } from 'zod'
import { Err, fail, Ok, Some, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { JobContext, Services } from '../commands/context'
import { defineCommand } from '../commands/define'
import { collectFields, ItemIdSchema, MaterialClassSchema, toOption } from '../library/item'
import type { Laser, LaserPreset } from '../library/laser'
import { LASER_PASSES_MAX, LASER_TEXT_MAX } from '../library/laser.dto'
import { Machine } from '../library/machine'
import { setupZero } from '../plan/alignment'
import { setupXY, stockSizeOf } from '../plan/aids'
import { PlanWarningSchema, type PlanWarning } from '../plan/checks'
import { wayFindings } from '../plan/laser-marks'
import { LASER_CLEARANCE } from '../plan/module-watch'
import { loadPlan } from '../plan/plan'
import { PlanIdSchema, PlanRecordIdSchema } from '../plan/plan.dto'
import { chooseSetup } from '../plan/setups'
import { setupWorkholding } from '../plan/workholding/setup'
import type { ProjectDoc } from '../project/document'
import { programGenerator } from '../post/plan-export'
import { Quantity } from '../quantity/quantity'
import { ASSUMED_ACCELERATION } from '../toolpath/motion-time'
import { fileSoftLimits } from './program-travel'
import { machineTopZ } from './goto'
import { travelFrame } from './grbl/envelope'
import { RunSummarySchema } from './host/protocol'
import {
  bindJobAbort,
  envelopeFor,
  LaserFactsSchema,
  laserSafetyGate,
  machineReady,
  RunPause,
} from './job'
import {
  FOCUS_MAX,
  laserTestProgram,
  LaserTestSpecSchema,
  OFFSET_RANGE,
  type LaserTestProgram,
  type LaserTestReach,
} from './laser-tests'
import type { MachineService, RunStatus } from './service'

type XY = readonly [number, number]

/** The tool in the spindle is not known here: the way checks take a wide one (mm). */
const TOOL_RADIUS = 10
/** How far over the stock's up face the tip may stand and still be on it (mm). */
const ON_SURFACE = 0.5

const PlaceSchema = z.discriminatedUnion('on', [
  z.object({
    on: z.literal('stock'),
    planId: PlanIdSchema,
    setupId: PlanRecordIdSchema.optional(),
  }),
  z.object({
    on: z.literal('scrap'),
    /** The piece behind and right of the tool tip, mm. */
    size: z.tuple([z.number().positive().max(5000), z.number().positive().max(5000)]),
    /** The user looked: nothing stands where the heads go. */
    clear: z.boolean(),
  }),
])
type Place = z.output<typeof PlaceSchema>

const Args = z.object({
  spec: LaserTestSpecSchema,
  /** Where the marks go; the Offset test marks nothing. */
  place: PlaceSchema.optional(),
})
type Args = z.output<typeof Args>

const Range = z.tuple([z.number(), z.number()])
const Rect = z.object({ x: Range, y: Range })
const Problem = z.object({ rule: z.string(), message: z.string() })

export const LaserTestCheckResult = z.object({
  lines: z.number().int(),
  seconds: z.number(),
  laser: LaserFactsSchema,
  /** The marks' rectangle and what the heads pass over, from the tool tip (mm). */
  area: Rect.optional(),
  keepClear: Rect.optional(),
  cells: z
    .array(
      z.object({
        column: z.number().int(),
        row: z.number().int(),
        power: z.number(),
        speed: z.number(),
        reached: z.number().optional(),
      }),
    )
    .optional(),
  focusLines: z.array(z.object({ index: z.number().int(), focusBelowNose: z.number() })).optional(),
  /** Why it may not start. */
  problems: z.array(Problem),
  warnings: z.array(Problem),
  findings: z.array(PlanWarningSchema).describe('softLimit and workArea findings'),
})

interface Built {
  readonly m: MachineService
  readonly status: RunStatus
  readonly laser: Laser
  readonly program: LaserTestProgram
  readonly problems: readonly z.output<typeof Problem>[]
  readonly warnings: readonly z.output<typeof Problem>[]
  readonly findings: readonly PlanWarning[]
  readonly keepClear?: z.output<typeof Rect>
}

const refuse = (where: string, rule: string, message: string, state: string): AppResult<never> =>
  fail('run.state', message, { where, data: { state }, issues: [{ path: [], rule, message }] })

/** The program at the place the tool tip stands at now, with everything that speaks against it. */
function build(
  doc: ProjectDoc | undefined,
  args: Args,
  services: Services,
  where: string,
): AppResult<Built> {
  const ready = machineReady(services, where)
  if (ready.isErr()) return ready
  const { m, status } = ready.unwrap()
  if (status.spindle > 0)
    return refuse(
      where,
      'spindleOn',
      'stop the spindle: the tool tip must stand on the test piece',
      status.state,
    )
  const values = m.connectedMachine
  if (values?.laser === undefined)
    return fail('run.noLaser', 'the machine has no laser head: add it in the Library', {
      where,
      issues: [{ path: [], rule: 'noLaser', message: 'no laser head' }],
    })
  const loaded = Machine.fromDTO(values)
  if (loaded.isErr()) return Err(loaded.unwrapErr().withContext(where))
  const machine = loaded.unwrap()
  const laser = machine.laser.unwrap()
  const envelope = envelopeFor(m, where)
  if (envelope.isErr()) return envelope
  const limit = (n: string, own: number): number => {
    const v = m.controllerSettings?.[n]
    return v === undefined || !(v > 0) ? own : Math.min(v, own)
  }
  const accel = (n: string, k: 0 | 1): number => {
    const v = m.controllerSettings?.[n]
    return v === undefined || !(v > 0) ? ASSUMED_ACCELERATION[k] : v
  }
  const tip = status.wpos
  const built = laserTestProgram(args.spec, {
    generator: programGenerator(services.appVersion),
    laser,
    spindleControl: machine.spindle.control,
    tip,
    topZ: machineTopZ(status.envelope) - status.workZero[2],
    maxFeed: Math.min(
      limit('110', machine.maxFeedRate.x.canonical),
      limit('111', machine.maxFeedRate.y.canonical),
    ),
    acceleration: Math.min(accel('120', 0), accel('121', 1)),
  })
  if (built.isErr()) return Err(built.unwrapErr().withContext(where))
  const program = built.unwrap()
  const findings = fileSoftLimits(program.lines, {
    workZero: status.workZero,
    mpos: status.mpos,
    ...travelFrame(envelope.unwrap()),
    workArea: status.envelope?.workArea,
  })
  const base = { m, status, laser, program, findings }
  const { reach } = program
  if (reach === undefined) return Ok({ ...base, problems: [], warnings: [] })
  const off = laser.offset.unwrap()
  const keepClear = clearArea(reach, tip, [off.x.canonical, off.y.canonical])
  const { place } = args
  if (place === undefined)
    return fail('input.malformed', 'say where the marks go', {
      where,
      issues: [{ path: ['place'], rule: 'required', message: 'stock or scrap' }],
    })
  const warnings = laser.focusDistance.isNone()
    ? [
        {
          rule: 'nozzleUnchecked',
          message:
            'the distance from the nozzle to the focus is not entered: the laser module is not checked',
        },
      ]
    : []
  if (place.on === 'scrap')
    return Ok({ ...base, keepClear, warnings, problems: scrapProblems(place, reach, tip) })
  if (doc === undefined)
    return fail('run.state', 'no project is open', { where, data: { state: status.state } })
  const problems = stockProblems(doc, place, services, {
    reach,
    laser,
    spec: args.spec,
    status,
    where,
  })
  return problems.map((p) => ({ ...base, keepClear, warnings, problems: p }))
}

/** What the module, the nose and the tool pass over, from the tip's place. */
function clearArea(reach: LaserTestReach, tip: readonly number[], off: XY): z.output<typeof Rect> {
  const { margin, noseRadius, moduleRadius } = LASER_CLEARANCE
  const side = (k: 0 | 1): [number, number] => {
    const [lo, hi] = k === 0 ? reach.area.x : reach.area.y
    const round = (v: number) => Math.round(v * 10) / 10
    return [
      round(Math.min(lo - moduleRadius, lo - off[k] - noseRadius) - margin - tip[k]!),
      round(Math.max(hi + moduleRadius, hi - off[k] + noseRadius) + margin - tip[k]!),
    ]
  }
  return { x: side(0), y: side(1) }
}

function scrapProblems(
  place: Extract<Place, { on: 'scrap' }>,
  reach: LaserTestReach,
  tip: readonly number[],
): z.output<typeof Problem>[] {
  const out: z.output<typeof Problem>[] = []
  const need = [reach.area.x[1] - tip[0]!, reach.area.y[1] - tip[1]!]
  if (need[0]! > place.size[0] + 1e-6 || need[1]! > place.size[1] + 1e-6)
    out.push({
      rule: 'offScrap',
      message: `the marks need ${need.map((v) => Math.ceil(v * 10) / 10).join(' x ')} mm behind and right of the tool tip`,
    })
  if (!place.clear) out.push({ rule: 'notClear', message: 'tick that no clamps are in the way' })
  return out
}

/** On the stock of a plan's setup: on it, at its height, and the heads clear of the workholding. */
function stockProblems(
  doc: ProjectDoc,
  place: Extract<Place, { on: 'stock' }>,
  services: Services,
  at: {
    readonly reach: LaserTestReach
    readonly laser: Laser
    readonly spec: Args['spec']
    readonly status: RunStatus
    readonly where: string
  },
): AppResult<z.output<typeof Problem>[]> {
  const { reach, laser, spec, status, where } = at
  const shape = refuseStockShape(doc, place.planId, where)
  if (shape.isErr()) return shape
  if (spec.test === 'offset' || spec.test === 'fire') return Ok([])
  if (status.workZero.every((v) => v === 0))
    return Ok([
      { rule: 'zeroUnset', message: 'set the work zero first: where the stock lies is not known' },
    ])
  const loaded = loadPlan(doc, place.planId, where)
  if (loaded.isErr()) return loaded
  const plan = loaded.unwrap()
  const chosen = chooseSetup(plan.setups, place.setupId, where)
  if (chosen.isErr()) return Err(chosen.unwrapErr().withContext(where))
  const { setup } = chosen.unwrap()
  if (setup.plane !== undefined || setup.tile !== undefined)
    return Ok([
      {
        rule: 'setupKind',
        message: 'a tilted or tiled setup is not checked here: use a scrap piece',
      },
    ])
  const zero = setupZero(plan, setup, services.region2d)
  const x = reach.area.x.map((v) => v + zero[0]) as [number, number]
  const y = reach.area.y.map((v) => v + zero[1]) as [number, number]
  const [length, width] = setupXY(setup, stockSizeOf(plan))
  const out: z.output<typeof Problem>[] = []
  if (x[0] < -1e-6 || y[0] < -1e-6 || x[1] > length + 1e-6 || y[1] > width + 1e-6)
    out.push({ rule: 'offStock', message: 'the marks would leave the stock' })
  const surface = status.wpos[2]
  const { thickness } = setupWorkholding(setup, plan).stock
  if (surface > ON_SURFACE || surface < -thickness)
    out.push({
      rule: 'tipHeight',
      message: `the tool tip stands at Z ${Math.round(surface * 100) / 100} mm, not on the stock: set Z0 or use a scrap piece`,
    })
  // rows over the area, closer than any body that passes over it is wide
  const rows = Math.max(1, Math.ceil((y[1] - y[0]) / 5))
  const strokes = Array.from({ length: rows + 1 }, (_, i) => {
    const v = y[0] + ((y[1] - y[0]) * i) / rows
    return [[x[0], v] as const, [x[1], v] as const] as const
  })
  const off = laser.offset.unwrap()
  for (const f of wayFindings(plan, setup, {
    name: 'The test',
    laser,
    strokes,
    off: [off.x.canonical, off.y.canonical],
    surface,
    noseZ: reach.noseZ,
    nozzleZ: toOption(reach.nozzleZ),
    tool: {
      planOperationId: '',
      snapshotId: '',
      name: 'the tool',
      radius: TOOL_RADIUS,
      stickout: spec.stickout,
    },
    stickout: spec.stickout,
    toolOut: spec.toolOut,
    port: services.region2d,
  }))
    if (f.severity === 'error') out.push({ rule: f.rule, message: f.message })
  return Ok(out)
}

export const runLaserTestCheck = defineCommand({
  kind: 'effect',
  name: 'run.laserTest.check',
  summary:
    'Build a laser calibration test (offset, focus, grid) at the place the tool tip stands at, with what speaks against it; moves nothing.',
  title: () => 'Check laser test',
  machine: false,
  agentTool: false,
  args: Args,
  result: LaserTestCheckResult,
  async run(doc, args, ctx) {
    const built = build(doc, args, ctx.services, 'run.laserTest.check')
    return built.map((b) => {
      const tip = b.status.wpos
      const { reach } = b.program
      return {
        lines: b.program.lines.length,
        seconds: b.program.seconds,
        laser: laserFactsOf(b.laser),
        ...(reach === undefined
          ? {}
          : {
              area: {
                x: reach.area.x.map((v) => v - tip[0]) as [number, number],
                y: reach.area.y.map((v) => v - tip[1]) as [number, number],
              },
            }),
        ...(b.keepClear === undefined ? {} : { keepClear: b.keepClear }),
        ...(b.program.cells === undefined ? {} : { cells: b.program.cells.map((c) => ({ ...c })) }),
        ...(b.program.focusLines === undefined
          ? {}
          : { focusLines: b.program.focusLines.map((l) => ({ ...l })) }),
        problems: [...b.problems],
        warnings: [...b.warnings],
        findings: [...b.findings],
      }
    })
  },
})

const laserFactsOf = (l: Laser): z.output<typeof LaserFactsSchema> => ({
  name: l.name,
  wavelength: l.wavelength.canonical,
  air: l.airAssist.isSome(),
})

export const runLaserTestStart = defineCommand({
  kind: 'job',
  name: 'run.laserTest.start',
  summary:
    'Run a laser calibration test, or a session for test fires (fire), on the connected machine from where it stands; waits at its head changes.',
  title: () => 'Laser test',
  machine: true,
  agentTool: false,
  // job.pause is a feed hold, as a plan run's (DF82)
  pause: { kind: 'handled' },
  args: Args.extend({
    /** The laser safety list was ticked for this run (a real connection needs it). */
    laserSafety: z.boolean().optional(),
  }),
  result: RunSummarySchema,
  run: async (doc, args, ctx) => {
    const pause = new RunPause(() => ctx.services.machine, ctx)
    const unregister = pause.register()
    try {
      return await startTest(doc, args, ctx, pause)
    } finally {
      pause.over()
      unregister()
    }
  },
})

async function startTest(
  doc: ProjectDoc | undefined,
  args: Args & { laserSafety?: boolean | undefined },
  ctx: JobContext,
  pause: RunPause,
): AsyncAppResult<z.output<typeof RunSummarySchema>> {
  const where = 'run.laserTest.start'
  const built = build(doc, args, ctx.services, where)
  if (built.isErr()) return built
  const { m, status, program, problems, findings } = built.unwrap()
  const safe = laserSafetyGate(m, true, args, where)
  if (safe.isErr()) return safe
  const first = problems[0]
  if (first !== undefined)
    return fail('plan.check', first.message, {
      where,
      issues: problems.map((p) => ({ path: ['place'], rule: p.rule, message: p.message })),
    })
  if (findings.length > 0)
    return fail('run.softLimit', `${findings.length} soft-limit finding(s) from this place`, {
      where,
      data: { workZero: [...status.workZero], findings: [...findings] },
    })
  // held for the job from here to the stream (no jog or work-zero change in between)
  const reserved = m.reserve(ctx.jobId)
  if (reserved.isErr()) return reserved
  await pause.beforeStart()
  if (pause.stopped) {
    m.release(ctx.jobId)
    pause.started(false)
    return fail('op.aborted', 'the laser test was stopped before it started', { where })
  }
  ctx.progress({ done: 0, total: program.lines.length, label: 'started' })
  const toolKey = status.toolInSpindle?.tool?.key
  // no plan or file about the job: it marks nothing cut and leaves nothing to resume
  const started = await m.startJob(
    ctx.jobId,
    {
      lines: program.lines,
      sections: [
        {
          fromLine: 1,
          label: args.spec.test === 'fire' ? 'Laser test fire' : `Laser test: ${args.spec.test}`,
        },
      ],
      ...(toolKey === undefined ? {} : { toolKey }),
    },
    {
      progress: (q) => ctx.progress({ done: q.done, total: q.total, label: q.label }),
      phase: (q) => pause.phase(q),
      go: pause.go,
    },
    {
      workZero: status.workZero,
      machineKey: m.machineKey ?? '',
      laserTest: args.spec.test,
      ...(args.laserSafety === true ? { laserSafety: true } : {}),
    },
  )
  m.release(ctx.jobId)
  pause.started(started.isOk())
  if (started.isErr()) return Err(started.unwrapErr().withContext(where))
  const unbind = bindJobAbort(m, ctx)
  const ended = await started.unwrap().ended
  pause.over()
  unbind()
  if (ended.isErr()) return Err(ended.unwrapErr().withContext(where))
  return Ok(ended.unwrap())
}

const mm = (v: number) => Quantity.parse(`${v} mm`, { kind: 'length', defaultUnit: 'mm' })
const Offset = z.number().min(-OFFSET_RANGE.max).max(OFFSET_RANGE.max)

export const runLaserCalibrate = defineCommand({
  kind: 'effect',
  name: 'run.laser.calibrate',
  summary:
    "Write a measured laser offset (beam minus spindle, machine X/Y, mm), focus height or a preset to a library machine's laser head.",
  title: (a) =>
    (a as { preset?: object }).preset === undefined
      ? 'Save laser calibration'
      : 'Save laser preset',
  machine: true,
  agentTool: false,
  args: z
    .object({
      machineId: ItemIdSchema,
      revision: z.number().int().min(1).describe('Revision you read; stale: command.conflict'),
      offset: z.object({ x: Offset, y: Offset }).optional(),
      focusBelowNose: z.number().min(-FOCUS_MAX).max(FOCUS_MAX).optional(),
      preset: z
        .object({
          name: z.string().trim().min(1).max(LASER_TEXT_MAX),
          materialClass: MaterialClassSchema.optional(),
          finish: z.string().trim().min(1).max(LASER_TEXT_MAX).optional(),
          /** Share of full power. */
          power: z.number().positive().max(1),
          /** mm/min. */
          speed: z.number().positive(),
          passes: z.number().int().min(1).max(LASER_PASSES_MAX),
          lineInterval: z.number().positive(),
        })
        .optional(),
    })
    .refine((a) => (a.offset ?? a.focusBelowNose ?? a.preset) !== undefined, {
      message: 'nothing to save',
    }),
  result: z.object({ revision: z.number().int() }),
  async run(_doc, args, ctx) {
    const where = 'run.laser.calibrate'
    const lib = ctx.services.library
    if (lib === undefined) return fail('internal.unexpected', 'no library service', { where })
    const found = lib.lookup('machine', args.machineId)
    const machine =
      found.state === 'found' && found.item.values instanceof Machine
        ? found.item.values
        : undefined
    if (machine === undefined || machine.laser.isNone()) {
      const message = `machine ${args.machineId} does not exist, does not load or has no laser head`
      return fail('input.malformed', message, {
        where,
        issues: [{ path: ['machineId'], rule: 'unknownItem', message }],
      })
    }
    let laser = machine.laser.unwrap()
    if (args.offset !== undefined) {
      const offset = collectFields({ x: mm(args.offset.x), y: mm(args.offset.y) })
      if (offset.isErr()) return Err(offset.unwrapErr().withContext(where))
      laser = { ...laser, offset: Some(offset.unwrap()) }
    }
    if (args.focusBelowNose !== undefined) {
      const focus = mm(args.focusBelowNose)
      if (focus.isErr()) return Err(focus.unwrapErr().withContext(where))
      laser = { ...laser, focusBelowNose: Some(focus.unwrap()) }
    }
    if (args.preset !== undefined) {
      const preset = presetOf(args.preset)
      if (preset.isErr()) return Err(preset.unwrapErr().withContext(where))
      laser = { ...laser, presets: [...laser.presets, preset.unwrap()] }
    }
    const next = machine.with({ laser: Some(laser) })
    if (next.isErr()) return Err(next.unwrapErr().prefixIssues('values').withContext(where))
    const item = await lib.update(
      args.machineId,
      args.revision,
      next.unwrap(),
      new Date(ctx.clock.now()).toISOString(),
    )
    if (item.isErr()) return Err(item.unwrapErr().withContext(where))
    return Ok({ revision: item.unwrap().revision })
  },
})

function presetOf(p: {
  readonly name: string
  readonly materialClass?: z.output<typeof MaterialClassSchema> | undefined
  readonly finish?: string | undefined
  readonly power: number
  readonly speed: number
  readonly passes: number
  readonly lineInterval: number
}): AppResult<LaserPreset> {
  const percent = Math.round(p.power * 10_000) / 100
  return collectFields({
    power: Quantity.parse(`${percent}%`, { kind: 'scalar', defaultUnit: '1' }),
    speed: Quantity.parse(`${p.speed} mm/min`, { kind: 'feedRate', defaultUnit: 'mm/min' }),
    lineInterval: mm(p.lineInterval),
  }).map((q) => ({
    name: p.name,
    materialClass: toOption(p.materialClass),
    finish: toOption(p.finish),
    power: q.power,
    speed: q.speed,
    passes: p.passes,
    lineInterval: Some(q.lineInterval),
    angle: toOption<Quantity>(undefined),
    zStepPerPass: toOption<Quantity>(undefined),
    airAssist: false,
  }))
}

export const LASER_TEST_COMMANDS = [
  runLaserTestCheck,
  runLaserTestStart,
  runLaserCalibrate,
] as const
