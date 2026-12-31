/**
 * `run.*` commands and queries: the connection, machine actions, the time scale, tool-change
 * continue and the status query. The run job is in job.ts.
 * Doc: docs/modes/run-v0.1.md#commands-and-queries
 */
import { z } from 'zod'
import {
  Err,
  fail,
  None,
  Ok,
  Some,
  type AppResult,
  type AsyncAppResult,
  type Option,
} from '../../shared/result'
import { parseWith } from '../../shared/parse'
import {
  defineCommand,
  defineQuery,
  type AnyCommand,
  type AnyQueryDef,
  type QueryDef,
} from '../commands/define'
import type { JobContext, JobDirectory, Services } from '../commands/context'
import { loadPlan, snapshotById } from '../plan/plan'
import { PlanIdSchema, PlanRecordIdSchema } from '../plan/plan.dto'
import { setupZero } from '../plan/alignment'
import type { Region2dPort } from '../geometry/2d/port'
import {
  simulatedStockCorner,
  simulationLayoutOf,
  tiltedLayoutOf,
  simulationSetupOf,
  STOCK_TOP_MARGIN,
} from './sim/plan-setup'
import { SIM_PRESET_NAMES, SimStockMapSchema } from './sim/tiles'
import type { SimPreset, SimStart } from './sim/column-map'
import { asCutStart } from './sim/start-state'
import { SIM_TURNS, type SimulationLayout, type TiltedLayout } from './sim/stock-simulation'
import type { ProjectDoc } from '../project/document'
import type { Vec3 } from '../toolpath/model'
import { machineSettings } from './grbl/emulator/settings'
import { ROUTINE_DEFAULTS } from './probe-routines'
import { BACK_OFF_DEFAULT_MM, BACK_OFF_FEED, BACK_OFF_MAX_MM, BACK_OFF_MIN_MM } from './back-off'
import {
  REPEATABILITY_CYCLES,
  repeatabilityStats,
  type TargetReading,
} from './homing-repeatability'
import { SURFACE_DEFAULTS } from './surface-probe'
import { STILL_STATES } from './grbl/sender'
import { runCalibrationCheck, runCalibrationStart } from './calibration-job'
import type { LibraryItem } from '../library/library-item'
import { runQuickCutCheck, runQuickCutStart } from './quick-cut-job'
import { laserToolRule } from './laser-aim'
import { laserWay, movesOf } from './laser-stretch'
import { LASER_TEST_COMMANDS } from './laser-test-job'
import { runScratchOutlineCheck } from './scratch-outline-check'
import { machineOf, runJobCheck, runJobStart, runOperationsChanged } from './job'
import { connectProfile } from './live-machine'
import { machineKeyOf } from './machine-key'
import { runPlanHash } from './plan-hash'
import { machineWorkArea, WORK_AREA_AXES, type WorkAreaMarks } from './work-area'
import { Machine, type WorkArea, type WorkAreaSide } from '../library/machine'
import { collectFields, ItemIdSchema } from '../library/item'
import { hashJson } from '../plan/snapshot'
import {
  AXES,
  BuildOptionsSchema,
  ControllerInfoSchema,
  OVERRIDE_STEPS,
  PROBE_DEFAULTS,
  ProbeGeometrySchema,
  ProbeRoutineSchema,
  type RapidOverride,
  FloorSettingSchema,
  TimeScaleSchema,
  Vec3Schema,
  VirtualStockSchema,
  WorkAreaSettingSchema,
  type MachineAction,
  LASER_STEPS,
  JogStepSchema,
  LASER_WAY_STEPS,
  LaserFireSchema,
  LaserMoveSchema,
  LaserReadingSchema,
  type LaserStep,
  ZeroAnywaySchema,
} from './host/protocol'
import { overrideCap, overrideLimits } from './override'
import { closedStatus, RunStatusSchema, type MachineService, type RunStatus } from './service'
import { cornerZero, stockCorner, type StockCorner } from './stock-corner'
import { placeFromZero } from './place-from-zero'
import { consoleSend, runConsoleCheck } from './console-commands'
import { spindleRange } from './spindle-range'
import { stockTopKnown } from './zero-level'
import { runAlignGoto, runAlignSkip, runAlignTick } from './align-commands'
import { DEFAULT_BAUD, SerialPortInfoSchema } from './serial'
import { spindleModeChanges } from './laser-switch'
import { settingsCheck, SettingsCheckSchema } from './settings-check'
import {
  connectSnapshot,
  SETTINGS_WRITE_REASONS,
  settingsRecord,
} from '../library/controller-settings'
import {
  checkSettingChanges,
  HOME_AGAIN,
  SETTING_WARNINGS,
  SettingChangeSchema,
  settingWarnings,
  SETTINGS_WRITE_MAX,
  SettingsWriteOutcomeSchema,
  type SettingsWriteOutcome,
} from './grbl/settings-write'
import type { MachineValuesDTO } from '../library/machine.dto'
import { DEFAULT_SPIN_UP_SECONDS } from '../post/grbl/post'
import { Quantity } from '../quantity/quantity'

/** Least margin between the clearance plane and the top of the machine travel in `prepare` (mm). */
export const PREPARE_TOP_MARGIN = STOCK_TOP_MARGIN

/**
 * Decision 7: G54 (MPos) on the plan's stock where the simulation lays it (DF227 SM3,
 * `simulatedStockCorner`): at the first setup's stock placement (DF198), else centred on the table
 * (XY), with the clearance plane at least `PREPARE_TOP_MARGIN` below the top of the travel and room
 * for an air pass. Work zero =
 * stock front-left corner, Z0 on the stock top (docs/modes/plan-v0.1.md#setup-orientation-work-zero-safe-heights),
 * for the first setup: the stock in its orientation (v0.2, task E2; a top setup: length × width).
 * A moved work zero (alignment phase 1, N5) is added, so the zero is exact on the laid stock.
 */
export function prepareWorkZero(
  doc: ProjectDoc,
  planId: string,
  where: string,
  port?: Region2dPort,
): AppResult<Vec3> {
  const loaded = loadPlan(doc, planId, where)
  if (loaded.isErr()) return Err(loaded.unwrapErr())
  const plan = loaded.unwrap()
  if (plan.machine.isNone())
    return fail('post.noMachine', 'the plan has no machine', { where, data: { planId } })
  const first = plan.setups[0]!
  const corner = simulatedStockCorner(plan, plan.machine.unwrap(), first)
  const zero = setupZero(plan, first, port)
  return Ok([corner[0] + zero[0], corner[1] + zero[1], corner[2]])
}

const Empty = z.object({})
const Done = z.object({})

/** Runs a machine action on the open connection. */
async function act(
  services: Services,
  action: MachineAction,
  where: string,
): Promise<AppResult<unknown>> {
  const m = machineOf(services, where)
  if (m.isErr()) return m
  const r = await m.unwrap().machine(action)
  return r.mapErr((e) => e.withContext(where))
}

/**
 * A machine action run by a job (homing, Probe Z): `job.abort` stops the machine with a reset
 * (`0x18`), as Stop does without a run job (GRBL stops a homing cycle only by a reset, DF35;
 * docs/modes/run.md#1-emergency-stop-stop-and-reset). Before, the abort only marked the job and
 * the cycle ran on (and the job with it) until the machine finished. `holdable` (Probe Z, DF82):
 * `job.pause` is a feed hold, paused once the controller reports `Hold:0`; `job.resume` a cycle
 * start (the job's `handled` pause policy).
 */
async function actStoppable(
  ctx: JobContext,
  action: MachineAction,
  where: string,
  holdable = false,
): Promise<AppResult<unknown>> {
  const m = machineOf(ctx.services, where)
  if (m.isErr()) return m
  if (ctx.signal.aborted) return fail('op.aborted', `${where} was aborted`, { where })
  const machine = m.unwrap()
  const stop = () => void machine.machine({ kind: 'reset' })
  ctx.signal.addEventListener('abort', stop, { once: true })
  let controlling = 0
  const control = async (kind: 'feedHold' | 'cycleStart'): AsyncAppResult<void> => {
    controlling++
    try {
      return (await machine.machine({ kind })).map(() => undefined)
    } finally {
      controlling--
    }
  }
  const offPause = holdable
    ? ctx.onPause({ hold: () => control('feedHold'), resume: () => control('cycleStart') })
    : undefined
  const offAdopt = holdable ? adoptMachineHolds(ctx, machine, () => controlling > 0) : undefined
  try {
    const r = await machine.machine(action)
    return r.mapErr((e) => e.withContext(where))
  } finally {
    offAdopt?.()
    offPause?.()
    ctx.signal.removeEventListener('abort', stop)
  }
}

/**
 * A held manual cycle the job did not hold itself (DF82): the machine's hold button, its safety
 * door. When the machine comes to a standstill in a hold (`Hold:0`, `Door:0`/`Door:1`, entered
 * from another state) the job is paused; when a cycle start the job did not send moves it again
 * (`Run`), it runs. Not while its own `job.pause`/`job.resume` is in flight (`controlling`).
 * Doc: docs/modes/run.md#external-holds-df82
 */
function adoptMachineHolds(
  ctx: JobContext,
  machine: MachineService,
  controlling: () => boolean,
): () => void {
  let wasStill = STILL_STATES.has(machine.status().state)
  return machine.onStatus((s) => {
    const still = STILL_STATES.has(s.state)
    if (!controlling()) {
      if (still && !wasStill && !ctx.pause.paused) ctx.adoptPause(true)
      else if (s.state.startsWith('Run') && ctx.pause.paused) ctx.adoptPause(false)
    }
    wasStill = still
  })
}

const lastSettingsOf = (item: LibraryItem) =>
  item.controllerSettings.mapOr<Readonly<Record<string, number>> | undefined>(
    undefined,
    (s) => s.settings,
  )

/**
 * The machine a connection emulates: the plan's machine copy or a library machine (DF31,
 * docs/modes/run.md#connect-without-a-plan-df31), with its identity (machine key).
 */
function connectionMachine(
  doc: ProjectDoc,
  services: Services,
  args: { planId?: string | undefined; machineId?: string | undefined },
  where: string,
): AppResult<{
  machine: Machine
  key: string
  libraryId?: string
  /** The library machine as it is now, when it loads. */
  library?: Machine
  /** DF1682: its controller's `$$` as last kept. */
  lastSettings?: Readonly<Record<string, number>>
  /** DF172 R2: the tool setter spot (MPos X/Y): the shop's, as the work area. */
  toolSetter?: readonly [number, number]
}> {
  if ((args.planId === undefined) === (args.machineId === undefined))
    return fail('input.malformed', 'give exactly one of planId or machineId', {
      where,
      issues: [{ path: ['planId'], rule: 'oneOf', message: 'give planId or machineId' }],
    })
  if (args.planId !== undefined) {
    const planId = args.planId
    const loaded = loadPlan(doc, planId, where)
    if (loaded.isErr()) return Err(loaded.unwrapErr())
    const machine = loaded.unwrap().machine
    if (machine.isNone())
      return fail('post.noMachine', 'the plan has no machine to emulate', {
        where,
        data: { planId },
      })
    const plan = doc.plans[planId]
    const copy = plan?.machine === undefined ? undefined : snapshotById(plan, plan.machine)
    const libraryId = copy?.libraryItemId
    const found =
      libraryId === undefined ? undefined : services.library?.lookup('machine', libraryId)
    const lib =
      found?.state === 'found' && found.item.values instanceof Machine
        ? found.item.values
        : undefined
    const last = found?.state === 'found' ? lastSettingsOf(found.item) : undefined
    // v0.5 RV7: the spot is the shop's measurement: the library machine's, else the copy's
    const toolSetter = (lib ?? machine.unwrap()).toolSetterAt()
    return machineKeyOf(doc, planId, where).map((key) => ({
      machine: machine.unwrap(),
      key: key ?? '',
      ...(libraryId === undefined ? {} : { libraryId }),
      ...(lib === undefined ? {} : { library: lib }),
      ...(last === undefined ? {} : { lastSettings: last }),
      ...(toolSetter === undefined ? {} : { toolSetter }),
    }))
  }
  const id = args.machineId!
  const lib = services.library
  if (lib === undefined) return fail('internal.unexpected', 'no library service', { where })
  const found = lib.lookup('machine', id)
  if (found.state !== 'found' || !(found.item.values instanceof Machine))
    return fail('input.malformed', `machine ${id} does not exist or does not load`, {
      where,
      issues: [{ path: ['machineId'], rule: 'unknownItem', message: 'no such library machine' }],
    })
  const machine = found.item.values
  const toolSetter = machine.toolSetterAt()
  const last = lastSettingsOf(found.item)
  // the same hash a plan's unchanged snapshot of this machine has (machine-key.ts)
  return Ok({
    machine,
    key: hashJson(machine.toDTO()),
    libraryId: id,
    library: machine,
    ...(last === undefined ? {} : { lastSettings: last }),
    ...(toolSetter === undefined ? {} : { toolSetter }),
  })
}

/**
 * Hardening DF231: a serial connect keeps the controller's `$$` (and `$I`) on the connection's
 * library machine when it differs from the stored snapshot: one library write, an effect like every
 * library edit. Never for the virtual machine. A failed write does not fail the connect (the
 * controller is connected; the snapshot is a record, not a check).
 * Doc: docs/modes/run-machine.md#settings-check, docs/architecture/library.md#controller-settings-snapshot-df231
 */
async function captureControllerSettings(
  services: Services,
  machineId: string,
  info: Parameters<typeof connectSnapshot>[0],
  port: string,
  ctx: { readonly clock: { now(): number } },
): Promise<'saved' | 'unchanged' | 'notSaved' | undefined> {
  const lib = services.library
  if (lib === undefined) return undefined
  const snapshot = connectSnapshot(info, new Date(ctx.clock.now()).toISOString(), port)
  const r = await lib.captureControllerSettings(machineId, snapshot)
  return r.isErr() ? 'notSaved' : r.unwrap().written ? 'saved' : 'unchanged'
}

export const runConnectionOpen = defineCommand({
  kind: 'effect',
  name: 'run.connection.open',
  summary:
    "Connect to the virtual machine of the plan's machine copy (planId) or a library machine (machineId). target 'serial' (real GRBL on path): user, in the app only.",
  title: (a) =>
    (a as { target?: string }).target === 'serial'
      ? 'Connect to the machine'
      : 'Start the simulation',
  machine: true,
  args: z.object({
    target: z
      .enum(['virtual', 'serial'])
      .describe('virtual: GRBL emulator; serial: a real controller (UI only)'),
    path: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe('Serial port path from run.ports.scan (target serial)'),
    baud: z
      .number()
      .int()
      .min(300)
      .max(4_000_000)
      .default(DEFAULT_BAUD)
      .describe('Baud rate (target serial)'),
    planId: PlanIdSchema.optional().describe(
      'Plan whose machine copy virtual machine emulates; or machineId',
    ),
    machineId: ItemIdSchema.optional().describe(
      'Library machine to emulate without a plan (manual control); or planId',
    ),
    homing: z
      .boolean()
      .default(true)
      .describe('Start in Alarm and require homing, as GRBL with $22=1'),
    timeScale: TimeScaleSchema.default(1).describe('1–100 times real time, or max'),
    prepare: z
      .boolean()
      .default(false)
      .describe('Plans only: home at once, set work zero so stock sits centred on table'),
  }),
  result: ControllerInfoSchema.extend({
    settingsCheck: SettingsCheckSchema.optional().describe(
      "Serial: the controller's $$ against the machine copy; a real run needs matches",
    ),
    controllerSettings: z
      .enum(['saved', 'unchanged', 'notSaved'])
      .optional()
      .describe(
        "Serial with a library machine: the $$ stored as the machine's controller settings (saved), already stored (unchanged), or the library write failed (notSaved)",
      ),
  }),
  async run(doc, args, ctx) {
    const where = 'run.connection.open'
    const m = ctx.services.machine
    if (m === undefined) return fail('run.notConnected', 'no machine service', { where })
    if (m.target !== undefined) return fail('run.busy', 'a connection is already open', { where })
    const chosen = connectionMachine(doc, ctx.services, args, where)
    if (chosen.isErr()) return chosen
    const { machine, key, libraryId, library = machine, lastSettings } = chosen.unwrap()
    // DF1229: the real machine is the library's as it is now, a plan's copy may be older; the
    // virtual one emulates the copy. The work area is the shop's on both (v0.5 RV7)
    const own = args.target === 'serial' ? library : machine
    const profile = connectProfile(own, libraryId, library)
    const ctxData =
      args.planId === undefined ? { machineId: args.machineId } : { planId: args.planId }
    if (args.target === 'serial') {
      if (args.path === undefined)
        return fail('input.malformed', 'a serial connection needs the port path', {
          where,
          issues: [{ path: ['path'], rule: 'required', message: 'give the port path' }],
        })
      if (args.prepare)
        return fail('input.malformed', 'prepare is for the virtual machine only', {
          where,
          issues: [{ path: ['prepare'], rule: 'virtualOnly', message: 'not for a real machine' }],
        })
      const info = await m.connect(
        { kind: 'serial', path: args.path, baud: args.baud, machineKey: key },
        { ...profile, ...(lastSettings === undefined ? {} : { lastSettings }) },
      )
      if (info.isErr()) return Err(info.unwrapErr().withContext(where, ctxData))
      const check = settingsCheck(
        machine.toDTO() as MachineValuesDTO,
        info.unwrap().settings,
        args.planId === undefined ? 'machine' : 'plan',
      )
      const captured =
        libraryId === undefined
          ? undefined
          : await captureControllerSettings(ctx.services, libraryId, info.unwrap(), args.path, ctx)
      return Ok({
        ...info.unwrap(),
        settingsCheck: check,
        ...(captured === undefined ? {} : { controllerSettings: captured }),
      })
    }
    let prepare: { workZero: Vec3 } | undefined
    if (args.prepare) {
      if (args.planId === undefined)
        return fail('input.malformed', 'prepare needs a plan (its stock)', {
          where,
          issues: [{ path: ['prepare'], rule: 'needsPlan', message: 'prepare needs planId' }],
        })
      const wz = prepareWorkZero(doc, args.planId, where, ctx.services.region2d)
      if (wz.isErr()) return wz
      prepare = { workZero: wz.unwrap() }
    }
    const settings = Object.fromEntries(
      Object.entries(machineSettings(machine)).map(([k, v]) => [k, v]),
    )
    const t = machine.travel
    // DF227 SM3: a plan's stock is laid on the virtual bed and cut (docs/modes/run-simulation.md)
    const plan = args.planId === undefined ? undefined : loadPlan(doc, args.planId, where)
    // DF227 SM4b: with where the setup's work zero lies on the laid stock ("Zero at stock corner")
    const simulation =
      plan?.isOk() === true
        ? simulationSetupOf(plan.unwrap(), machine, ctx.services.region2d)
        : undefined
    // powers up at the centre of its travel, above a laid stock's top (no tool inside the stock)
    const position: Vec3 = [
      -t.x.canonical / 2,
      -t.y.canonical / 2,
      simulation === undefined ? -t.z.canonical / 2 : simulation.corner[2] / 2,
    ]
    const info = await m.connect(
      {
        kind: 'virtual',
        settings,
        homing: args.homing,
        timeScale: args.timeScale,
        machineKey: key,
        // DF221: stop switches just outside the travel, for Work area calibration
        limitSwitches: 'travelEnds',
        // grbl.md#homing-and-machine-coordinates
        ...(args.homing ? { position } : {}),
        ...(prepare === undefined ? {} : { prepare }),
        ...(simulation === undefined ? {} : { simulation }),
      },
      profile,
    )
    return info.mapErr((e) => e.withContext(where, ctxData))
  },
})

export const runConnectionClose = defineCommand({
  kind: 'effect',
  name: 'run.connection.close',
  summary: 'Close the machine connection (refused while a run job runs).',
  title: () => 'Disconnect',
  machine: true,
  args: Empty,
  result: Done,
  async run(_doc, _args, ctx) {
    const m = ctx.services.machine
    if (m?.target === undefined) return Ok({})
    return (await m.disconnect()).map(() => ({}))
  },
})

export const runMachineHome = defineCommand({
  kind: 'job',
  name: 'run.machine.home',
  summary: 'Home the machine ($H); a job (takes seconds).',
  title: () => 'Home',
  machine: true,
  // GRBL ignores a feed hold during a homing cycle (DF82): only Stop (a reset) stops it
  pause: { kind: 'refuse', message: "Homing can't be paused; use Stop (it resets the controller)" },
  args: z.object({
    force: z
      .boolean()
      .default(false)
      .describe('Home although a pressed limit switch is not known to be at homing end (advanced)'),
    axis: z
      .enum(['X', 'Y', 'Z'])
      .optional()
      .describe(
        'Home this axis only ($HX/$HY/$HZ, controller built with H); homed once all three are',
      ),
  }),
  result: z.object({ workZero: Vec3Schema.describe('G54 in machine coordinates (mm)') }),
  async run(_doc, args, ctx) {
    const r = await actStoppable(
      ctx,
      {
        kind: 'home',
        ...(args.force ? { force: true } : {}),
        ...(args.axis === undefined ? {} : { axis: args.axis }),
      },
      'run.machine.home',
    )
    if (r.isErr()) return r
    return Ok({ workZero: [...(ctx.services.machine?.status().workZero ?? [0, 0, 0])] as Vec3 })
  },
})

export const runMachineUnlock = defineCommand({
  kind: 'effect',
  name: 'run.machine.unlock',
  summary: 'Unlock the machine from Alarm without homing ($X).',
  title: () => 'Unlock',
  machine: true,
  args: Empty,
  result: Done,
  run: async (_doc, _args, ctx) =>
    (await act(ctx.services, { kind: 'unlock' }, 'run.machine.unlock')).map(() => ({})),
})

/**
 * DF173 G2: "Reset and unlock" in one click after a hard or soft limit: the reset GRBL needs first
 * (while the alarm is still critical), then `$X`. Moves nothing
 * (docs/modes/run-machine.md#after-a-hard-limit-df134).
 */
export const runMachineResetUnlock = defineCommand({
  kind: 'effect',
  name: 'run.machine.resetUnlock',
  summary:
    'After a hard or soft limit alarm: reset the controller if needed, then unlock ($X). Moves nothing; after a hard limit, homed but unverified (home before a run).',
  title: () => 'Reset and unlock',
  machine: true,
  args: Empty,
  result: Done,
  run: async (_doc, _args, ctx) =>
    (await act(ctx.services, { kind: 'resetUnlock' }, 'run.machine.resetUnlock')).map(() => ({})),
})

/**
 * DF143: "Unlock and back off" after a hard limit raised while jogging (never in a run): a job, so
 * Stop (a reset) ends it (docs/modes/run-machine.md#unlock-and-back-off-df143).
 */
export const runMachineBackOff = defineCommand({
  kind: 'job',
  name: 'run.machine.backOff',
  summary:
    "After a jog's hard limit (ALARM:1): reset if needed, unlock ($X), jog distance mm off the switch against the last jog, slowly. Homed but unverified: home before a run.",
  title: () => 'Unlock and back off',
  machine: true,
  pause: {
    kind: 'refuse',
    message: "Backing off can't be paused; use Stop (it resets the controller)",
  },
  args: z.object({
    distance: z
      .number()
      .min(BACK_OFF_MIN_MM)
      .max(BACK_OFF_MAX_MM)
      .default(BACK_OFF_DEFAULT_MM)
      .describe('mm off the switch'),
    feed: z.number().positive().max(2000).default(BACK_OFF_FEED).describe('mm/min'),
  }),
  result: z.object({
    positionUnverified: z
      .boolean()
      .describe('true: homed before the limit; the position may be off until homed again'),
  }),
  async run(_doc, args, ctx) {
    const r = await actStoppable(
      ctx,
      { kind: 'backOff', distance: args.distance, feed: args.feed },
      'run.machine.backOff',
    )
    return r.map((v) => v as { positionUnverified: boolean })
  },
})

const SeekAxisResultSchema = z.object({
  axis: z.enum(['x', 'y', 'z']),
  home: z.number(),
  far: z.number(),
  homeAgain: z.number().optional(),
  travel: z.number(),
  shift: z.number(),
  lostSteps: z.boolean(),
})

/**
 * Hardening DF221: Work area calibration (docs/modes/run.md#work-area-calibration-df221): with
 * `$20`/`$21` off for its length (always written back), each selected axis seeks its far stop
 * switch and back to the homing switch. A job: Run's Stop resets; the dialog's Stop calibration is
 * `run.workArea.calibrateStop`. Writes nothing to the library (the dialog saves with
 * `run.workArea.set`). Not an agent tool.
 */
export const runWorkAreaCalibrate = defineCommand({
  kind: 'job',
  name: 'run.workArea.calibrate',
  summary:
    'Seek the stop switches at both ends of the given axes (homed, Idle; $20/$21 off meanwhile, restored) and report the travel between them.',
  title: () => 'Calibrate the work area',
  machine: true,
  agentTool: false,
  pause: {
    kind: 'refuse',
    message: "The calibration can't be paused; use Stop calibration or Stop",
  },
  args: z.object({
    axes: z
      .array(z.enum(['x', 'y', 'z']))
      .min(1)
      .max(3)
      .describe('The axes to seek'),
  }),
  result: z.object({
    axes: z.array(SeekAxisResultSchema),
    positionUnverified: z.boolean(),
  }),
  async run(_doc, args, ctx) {
    const axes = [...new Set(args.axes)]
    const libraryTravel = libraryTravelOf(ctx.services)
    const r = await actStoppable(
      ctx,
      {
        kind: 'workAreaCalibrate',
        axes,
        ...(libraryTravel === undefined ? {} : { libraryTravel }),
      },
      'run.workArea.calibrate',
    )
    return r.map((v) => {
      const o = v as { axes: z.output<typeof SeekAxisResultSchema>[]; positionUnverified: boolean }
      return { axes: o.axes, positionUnverified: o.positionUnverified }
    })
  },
})

/**
 * Hardening DF267: the connection's library machine travel (mm, X Y Z), the calibration's second
 * estimate beside `$13n` (the rapids aim at the smaller, the search bound at the larger).
 */
function libraryTravelOf(services: Services): Vec3 | undefined {
  const m = machineOf(services, 'run.workArea.calibrate')
  if (m.isErr()) return undefined
  const id = m.unwrap().libraryMachineId
  const found = id === undefined ? undefined : services.library?.lookup('machine', id)
  if (found?.state !== 'found' || !(found.item.values instanceof Machine)) return undefined
  const t = found.item.values.travel
  return [t.x.canonical, t.y.canonical, t.z.canonical]
}

/** DF221: the dialog's Stop calibration: a jog cancel; the calibration ends, settings back. */
export const runWorkAreaCalibrateStop = defineCommand({
  kind: 'effect',
  name: 'run.workArea.calibrateStop',
  summary: 'Stop a running work area calibration (jog cancel; the settings are written back).',
  title: () => 'Stop calibration',
  machine: true,
  agentTool: false,
  args: Empty,
  result: Done,
  run: async (_doc, _args, ctx) =>
    (await act(ctx.services, { kind: 'workAreaCalibrateStop' }, 'run.workArea.calibrateStop')).map(
      () => ({}),
    ),
})

/**
 * Hardening DF237: writes back the `$20`/`$21` an interrupted work area calibration left changed,
 * when the connection did not do it by itself (`status.pendingRestore`: the record names another
 * machine or connection, or the write at connect failed). Idle or Alarm, no run
 * (docs/modes/run.md#work-area-calibration-df221). Not an agent tool.
 */
export const runWorkAreaRestoreSettings = defineCommand({
  kind: 'effect',
  name: 'run.workArea.restoreSettings',
  summary:
    'Write back the $20/$21 an interrupted work area calibration left off (status pendingRestore), or keep them off (limitsOff too).',
  title: (a) =>
    (a as { keep?: boolean }).keep === true ? 'Keep limits off' : 'Restore limit settings',
  machine: true,
  agentTool: false,
  args: z.object({ keep: z.boolean().default(false) }),
  result: z.object({ lines: z.array(z.string()) }),
  async run(_doc, args, ctx) {
    const where = 'run.workArea.restoreSettings'
    const m = machineOf(ctx.services, where)
    if (m.isErr()) return Err(m.unwrapErr())
    const { pendingRestore: pending, limitsOff } = m.unwrap().status()
    if (args.keep && (pending ?? limitsOff) !== undefined) {
      const kept = await m.unwrap().keepLimits?.()
      return kept?.isErr() === true ? Err(kept.unwrapErr().withContext(where)) : Ok({ lines: [] })
    }
    if (pending === undefined)
      return fail('run.state', 'no settings are waiting to be written back', {
        where,
        issues: [{ path: [], rule: 'nothingPending', message: 'nothing to restore' }],
      })
    const r = await act(
      ctx.services,
      { kind: 'restoreSettings', settings: pending.settings },
      where,
    )
    return r.map(() => ({ lines: [...pending.lines] }))
  },
})

export const runMachineJog = defineCommand({
  kind: 'effect',
  name: 'run.machine.jog',
  summary:
    'Jog to a machine position, by a distance, or to the travel edge (continuous); resolves once GRBL accepts it, motion continues.',
  title: () => 'Jog',
  machine: true,
  args: z
    .object({
      to: Vec3Schema.optional().describe('Machine target (mm)'),
      by: Vec3Schema.optional().describe('Relative move (mm)'),
      axes: z
        .array(z.enum(['x', 'y', 'z']))
        .min(1)
        .optional()
        .describe('With to: moves only these'),
      feed: z.number().positive().max(100_000).describe('mm/min'),
      continuous: z
        .boolean()
        .optional()
        .describe('With by (one axis): to the travel edge until run.machine.jogCancel'),
    })
    .refine((a) => (a.to === undefined) !== (a.by === undefined), 'give exactly one of to or by')
    .refine((a) => a.continuous !== true || a.by !== undefined, 'a continuous jog takes by')
    .refine((a) => a.axes === undefined || a.to !== undefined, 'axes go with to'),
  result: Done,
  run: async (_doc, args, ctx) =>
    (
      await act(
        ctx.services,
        {
          kind: 'jog',
          feed: args.feed,
          ...(args.to === undefined ? {} : { to: args.to }),
          ...(args.by === undefined ? {} : { by: args.by }),
          ...(args.axes === undefined ? {} : { axes: args.axes }),
          ...(args.continuous === true ? { continuous: true } : {}),
          ...(ctx.jogLease === undefined ? {} : { lease: ctx.jogLease }),
        },
        'run.machine.jog',
      )
    ).map(() => ({})),
})

export const runMachineJogCancel = defineCommand({
  kind: 'effect',
  name: 'run.machine.jogCancel',
  summary: 'Cancel a running jog (0x85).',
  title: () => 'Stop jog',
  machine: true,
  urgent: true,
  args: Empty,
  result: Done,
  run: async (_doc, _args, ctx) =>
    (
      await act(
        ctx.services,
        // under a held jog's lease it is that hold's end (DF1731)
        { kind: 'jogCancel', ...(ctx.jogLease === undefined ? {} : { release: true }) },
        'run.machine.jogCancel',
      )
    ).map(() => ({})),
})

export const runWorkZeroSet = defineCommand({
  kind: 'effect',
  name: 'run.workZero.set',
  summary:
    'Set the work zero (G54) of the given axes at the current position (or so it gets values, mm); when Idle or at a tool change.',
  title: () => 'Set work zero',
  machine: true,
  args: z.object({
    axes: z.array(z.enum(AXES)).min(1).max(3).describe('Axes to zero'),
    values: Vec3Schema.optional().describe('Work coordinates of current position (mm)'),
  }),
  result: z.object({ workZero: Vec3Schema.describe('New G54 in machine coordinates (mm)') }),
  async run(_doc, args, ctx) {
    const r = await act(
      ctx.services,
      {
        kind: 'setWorkZero',
        axes: args.axes,
        ...(args.values === undefined ? {} : { values: args.values }),
      },
      'run.workZero.set',
    )
    if (r.isErr()) return r
    return Ok({ workZero: r.unwrap() as Vec3 })
  },
})

/**
 * DF1675: the operator's word that the tool's tip is at the live Z zero, for the plan and setup and
 * the values the window shows. The app window's only: an agent, the CLI or a script cannot see the
 * tool. It is no tool either. Doc: docs/modes/run.md#z0-confirmed-df1675
 */
export const runWorkZeroConfirm = defineCommand({
  kind: 'effect',
  name: 'run.workZero.confirm',
  summary: 'The tip of the tool in the spindle is at the live Z zero (the app window only).',
  title: () => 'Confirm Z0',
  machine: true,
  agentTool: false,
  args: z.object({
    planId: PlanIdSchema,
    setupId: PlanRecordIdSchema,
    tool: z.string().min(1).max(400).describe('Key of the tool shown'),
    workZero: Vec3Schema.describe('G54 shown, in machine coordinates (mm)'),
  }),
  result: Done,
  run: async (doc, args, ctx) => {
    const where = 'run.workZero.confirm'
    const machine = machineOf(ctx.services, where)
    if (machine.isErr()) return machine
    const m = machine.unwrap()
    if (m.target !== 'virtual' && ctx.source.kind !== 'ui')
      return fail('permission.denied', 'only the user can confirm Z0, in the app window', { where })
    const loaded = loadPlan(doc, args.planId, where)
    if (loaded.isErr()) return loaded
    const plan = loaded.unwrap().dto
    if (!plan.setups.some((s) => s.id === args.setupId))
      return fail('input.malformed', `plan ${args.planId} has no setup ${args.setupId}`, {
        where,
        issues: [{ path: ['setupId'], rule: 'unknownSetup', message: 'no such setup' }],
      })
    if (m.confirmZ === undefined) return fail('run.state', 'not on this machine port', { where })
    const ask = {
      planId: args.planId,
      setupId: args.setupId,
      planHash: runPlanHash(plan, args.setupId),
      toolKey: args.tool,
      workZero: args.workZero,
    }
    return m.confirmZ(ask).map(() => ({}))
  },
})

/** DF1675: takes the confirmation back; without one it does nothing. */
export const runWorkZeroUnconfirm = defineCommand({
  kind: 'effect',
  name: 'run.workZero.unconfirm',
  summary: 'Take Confirm Z0 back.',
  title: () => 'Z0 not confirmed',
  machine: true,
  agentTool: false,
  args: Empty,
  result: Done,
  run: async (_doc, _args, ctx) =>
    machineOf(ctx.services, 'run.workZero.unconfirm').map((m) => {
      m.unconfirmZ?.()
      return {}
    }),
})

/**
 * DF1205: clears a leftover `G92` or tool length offset (docs/modes/run-machine.md#leftover-offsets-df1205).
 * Listed: code mode has no other way to a machine command (llm-api.md#refusals-in-scripts).
 */
export const runWorkOffsetClear = defineCommand({
  kind: 'effect',
  name: 'run.workOffset.clear',
  summary:
    'Clear a leftover G92, tool length offset or modes (G91, G55); when Idle or at a tool change.',
  title: () => 'Clear offset',
  machine: true,
  args: Empty,
  result: Done,
  run: async (_doc, _args, ctx) =>
    (await act(ctx.services, { kind: 'clearWorkOffset' }, 'run.workOffset.clear')).map(() => ({})),
})

export const runMachineReset = defineCommand({
  kind: 'effect',
  name: 'run.machine.reset',
  summary:
    'Reset the controller at once (0x18): emergency path; a running job fails, motion in progress raises ALARM:3.',
  title: () => 'Reset machine',
  machine: true,
  urgent: true,
  args: Empty,
  result: Done,
  run: async (_doc, _args, ctx) =>
    (await act(ctx.services, { kind: 'reset' }, 'run.machine.reset')).map(() => ({})),
})

export const runJobContinue = defineCommand({
  kind: 'effect',
  name: 'run.job.continue',
  summary: 'Continue a run waiting at a tool change (new tool zeroed) or an M0 pause.',
  title: () => 'Continue run',
  machine: true,
  args: z
    .object({
      jobId: z.string().min(1).optional().describe('Default: the run'),
      toolChange: z.number().int().optional().describe('job.toolChange.n; default current wait'),
      pause: z.number().int().optional().describe('M0 pause (job.pause), likewise'),
      line: z
        .number()
        .int()
        .optional()
        .describe("Wait's line (job.line): a retry naming it never ends a later wait"),
      // air pass only, when job.mayKeepTool; undescribed (tools/list budget):
      // docs/modes/run-air-pass.md#keep-this-tool-ap2
      keepTool: z.boolean().optional(),
      // UXR4: undescribed (tools/list budget): the refusal (rule zUnset) names it,
      // docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4
      zIsRight: z.literal(true).optional(),
      // DF1570: undescribed too: the refusal (rule zAnyway) gives the value to pass
      zAnyway: ZeroAnywaySchema.optional(),
    })
    .refine(
      (a) => a.toolChange === undefined || a.pause === undefined,
      'name one wait to end: toolChange or pause',
    ),
  result: z
    .object({
      jobId: z.string(),
      toolChange: z.number().int().optional(),
      pause: z.number().int().optional(),
      headChange: z.number().int().optional(),
      /** The program line the run waited at: a tool number can come back (llm-api.md A2). */
      line: z.number().int().optional(),
    })
    .describe('The wait that was ended'),
  async run(_doc, args, ctx) {
    const where = 'run.job.continue'
    const m = machineOf(ctx.services, where)
    if (m.isErr()) return m
    const job = m.unwrap().status().job
    const waiting =
      job?.phase === 'toolChange' || job?.phase === 'programPause' || job?.phase === 'headChange'
    // DF234 LZ3: on a real machine only a person at it can say that a supply is off: the window's
    // head-change dialog (run.job.headChange). A virtual machine has none.
    // Doc: docs/modes/run-laser.md#the-dialog
    if (job?.phase === 'headChange' && m.unwrap().target === 'serial') {
      const message = 'a head change is confirmed in the Run window'
      return fail('run.state', message, {
        where,
        issues: [{ path: [], rule: 'headChange', message }],
        data: { state: m.unwrap().status().state, phase: job.phase },
      })
    }
    if (job === undefined || !waiting || (args.jobId !== undefined && job.jobId !== args.jobId))
      return fail(
        'run.state',
        args.jobId === undefined
          ? 'no run is waiting at a tool change or pause'
          : `job ${args.jobId} is not waiting at a tool change or pause`,
        {
          where,
          issues: [
            {
              path: args.jobId === undefined ? [] : ['jobId'],
              rule: 'notWaiting',
              message:
                'call job_wait { jobId } until it returns waiting, or run_status_get for the phase',
            },
          ],
          data: { state: m.unwrap().status().state, ...(job ? { phase: job.phase } : {}) },
        },
      )
    // Defaults: the wait the run is at (llm-api.md#a2-jobwait-at-operator-waits). The host
    // checks a named wait against the one it is at, so a retried continue naming it skips nothing.
    // A tool number comes back in a program (T2, T3, T2): `line` tells those waits apart (DF149).
    const which =
      args.toolChange !== undefined
        ? { toolChange: args.toolChange }
        : args.pause !== undefined
          ? { pause: args.pause }
          : job.phase === 'toolChange'
            ? { toolChange: job.toolChange?.n ?? 0 }
            : job.phase === 'headChange'
              ? { headChange: job.headChange?.n ?? 0 }
              : { pause: job.pause ?? 0 }
    const expect = {
      ...which,
      ...(args.line === undefined ? {} : { line: args.line }),
      ...(args.keepTool === true ? { keepTool: true } : {}),
      ...(args.zIsRight === true ? { zIsRight: true } : {}),
      ...(args.zAnyway === undefined ? {} : { zAnyway: args.zAnyway }),
      ...('headChange' in which ? { powerOff: true, start: true } : {}),
    }
    return (await m.unwrap().controlJob(job.jobId, 'continue', expect)).map(() => ({
      jobId: job.jobId,
      ...which,
      line: args.line ?? job.line,
    }))
  },
})

/**
 * DF234 LZ3: the head-change dialog's answer: into the laser the settings are written and read back
 * before it resolves; back in the spindle the run goes on. `powerOff` is the operator's tick that
 * the other device's supply is off; without it refused, unless the laser's signal is confirmed
 * separate. Not an agent tool: a person at the machine confirms.
 * Doc: docs/modes/run-laser.md#the-dialog
 */
export const runJobHeadChange = defineCommand({
  kind: 'effect',
  name: 'run.job.headChange',
  summary: "Confirm a run's head change (spindle or laser): the other device's supply is off.",
  title: () => 'Change head',
  machine: true,
  agentTool: false,
  args: z.object({
    jobId: z.string().min(1),
    n: z.number().int(),
    line: z.number().int().optional(),
    powerOff: z.boolean().default(false),
  }),
  result: Done,
  async run(_doc, args, ctx) {
    const m = machineOf(ctx.services, 'run.job.headChange')
    if (m.isErr()) return Err(m.unwrapErr())
    const r = await m.unwrap().controlJob(args.jobId, 'continue', {
      headChange: args.n,
      powerOff: args.powerOff,
      ...(args.line === undefined ? {} : { line: args.line }),
    })
    return r.map(() => ({}))
  },
})

/**
 * DF234 LZ4: what the head-change dialog offers before the laser starts: Frame, Focus check, Focus
 * here, Test fire, and Start laser. Not an agent tool: a person at the machine watches.
 * `run.machine.jogCancel` ends a Frame or Focus check, `job.abort` a test fire with its run.
 * Doc: docs/modes/run-laser.md#laser-steps
 */
export const runJobLaser = defineCommand({
  kind: 'effect',
  name: 'run.job.laser',
  summary: 'A step before the laser starts at a head change, or start it.',
  title: (a) =>
    ({
      frame: 'Frame',
      focus: 'Focus check',
      focusHere: 'Focus here',
      testFire: 'Test fire',
      measure: 'Beam on mark',
      start: 'Start laser',
    })[(a as { step: LaserStep | 'start' }).step],
  machine: true,
  agentTool: false,
  args: z.object({
    jobId: z.string().min(1),
    n: z.number().int(),
    step: z.enum([...LASER_STEPS, 'start']),
    /** LZ5: the Offset test's own test fire (docs/modes/run-laser-calibration.md#offset). */
    fire: LaserFireSchema.optional(),
  }),
  result: z.object({ reading: LaserReadingSchema.optional() }),
  async run(_doc, args, ctx) {
    const where = 'run.job.laser'
    const m = machineOf(ctx.services, where)
    if (m.isErr()) return Err(m.unwrapErr())
    const { jobId, n, step } = args
    if (step === 'start')
      return (await m.unwrap().controlJob(jobId, 'continue', { headChange: n, start: true })).map(
        () => ({}),
      )
    const run = m.unwrap().laserStep?.bind(m.unwrap())
    if (run === undefined) return fail('run.state', 'no laser steps here', { where })
    return (await run(jobId, n, step, args.fire)).map((reading) =>
      reading === undefined ? {} : { reading },
    )
  },
})

/**
 * DF1230 LS2: the beam over the point the spindle stood at, or the spindle back: the window plans
 * the steps (`aimMove`), the host checks and sends them as one. Not an agent tool: an agent jogs.
 * Doc: docs/modes/run-laser.md#over-the-point
 */
export const runLaserMove = defineCommand({
  kind: 'effect',
  name: 'run.laser.move',
  summary: 'Move the beam or the spindle over the point, beam off; answers where it stands.',
  title: () => 'Over the point',
  machine: true,
  agentTool: false,
  // LS3: the program a run would start with, as run.job.check
  applyFirst: (a) => (a as { part?: unknown }).part !== undefined,
  args: z.object({
    from: Vec3Schema,
    steps: z.array(JogStepSchema).min(1).max(LASER_WAY_STEPS),
    /**
     * LS3: the steps are Frame's or Focus check's of this setup; `noTool`: the spindle is empty;
     * `stops`: as the check answered it, so a stop that overtakes this command ends it.
     */
    part: z
      .object({
        planId: PlanIdSchema,
        setupId: PlanRecordIdSchema,
        step: z.enum(['frame', 'focus']),
        noTool: z.boolean(),
        stops: z.number().int(),
      })
      .optional(),
  }),
  result: LaserMoveSchema,
  async run(doc, { part, ...args }, ctx) {
    const where = 'run.laser.move'
    let floor: Extract<MachineAction, { kind: 'laserMove' }>['floor']
    if (part !== undefined) {
      const read = await laserPartFloor(doc, part, args, ctx)
      if (read.isErr()) return Err(read.unwrapErr().withContext(where))
      // the host cannot know of a stop that came before the move did
      if ((ctx.services.machine?.stopsAsked ?? 0) !== part.stops)
        return fail('op.aborted', 'stopped before the move was sent', { where })
      floor = read.unwrap()
    }
    const action = {
      kind: 'laserMove',
      ...args,
      ...(floor === undefined ? {} : { floor }),
    } as const
    const r = await act(ctx.services, action, where)
    return r.andThen((v) => parseWith(LaserMoveSchema, v, where))
  },
})

/**
 * LS3: how low Frame or Focus check may come, read from the program itself and never from the
 * window; the window's steps must be the way the run's own step takes from there (`laserWay`).
 * Doc: docs/modes/run-laser.md#frame-and-focus-check-before-a-run
 */
async function laserPartFloor(
  doc: ProjectDoc,
  part: { planId: string; setupId: string; step: 'frame' | 'focus'; noTool: boolean },
  move: { from: Vec3; steps: readonly { to: Vec3 }[] },
  ctx: Parameters<typeof runJobCheck.run>[2],
): Promise<AppResult<{ workZero: Vec3; travelZ: number; focusZ?: number }>> {
  const where = 'laserPartFloor'
  const { planId, setupId, step } = part
  const m = machineOf(ctx.services, where)
  if (m.isErr()) return Err(m.unwrapErr())
  const checked = await runJobCheck.run(doc, { planId, setupId, piece: 'same' }, ctx)
  if (checked.isErr()) return Err(checked.unwrapErr())
  const read = checked.unwrap().laserPart
  const status = m.unwrap().status()
  const refuse = (message: string, rule: string) =>
    fail('run.state', message, {
      where,
      data: { state: status.state },
      issues: [{ path: ['part'], rule, message }],
    })
  if (read === undefined) return refuse('the setup has no laser part to show', 'laserSteps')
  const { workZero } = status
  if (status.workZeroSet !== true && workZero.every((v) => v === 0))
    return refuse('set the work zero first', 'noWorkZero')
  const top = stockTopKnown(status, where)
  if (top.isErr()) return Err(top.unwrapErr())
  if (Math.abs((status.zeroLevel ?? 0) - read.zeroLevel) > 1e-3)
    return refuse("the Z zero is on another surface than the laser part's", 'zeroLevel')
  const tool = laserToolRule(read, status.toolInSpindle)
  if (tool === 'refused' || (tool === 'ask' && !part.noTool))
    return refuse(
      read.out
        ? 'the laser part is checked for an empty spindle'
        : `the laser part is checked with ${read.tool?.name ?? 'no tool'} in the spindle`,
      'toolInTheWay',
    )
  const way = laserWay(step, read, move.from, workZero)
  const steps = way === undefined ? [] : movesOf(way, move.from)
  const same =
    steps.length > 0 &&
    steps.length === move.steps.length &&
    steps.every((p, i) => p.every((v, k) => Math.abs(v - move.steps[i]!.to[k]!) < 0.01))
  if (!same) return refuse('the program or the work zero has changed: open it again', 'partChanged')
  return Ok({
    workZero: [workZero[0], workZero[1], workZero[2]],
    travelZ: read.travelZ,
    ...(step === 'focus' ? { focusZ: read.focusZ } : {}),
  })
}

/**
 * DF234 LZ3: the spindle's settings a laser run left in the status' `pendingHeadRestore`: written
 * back and read back, or (`keep`) the controller stays as it is and the record goes. Not an agent
 * tool. Doc: docs/modes/run-laser.md#the-restore
 */
export const runHeadRestore = defineCommand({
  kind: 'effect',
  name: 'run.head.restore',
  summary: "Write back the spindle's $30, $31 and $32 a laser run left to restore, or keep them.",
  title: (a) => ((a as { keep?: boolean }).keep === true ? 'Keep settings' : 'Restore spindle'),
  machine: true,
  agentTool: false,
  args: z.object({ keep: z.boolean().default(false) }),
  result: Done,
  async run(_doc, args, ctx) {
    const where = 'run.head.restore'
    const m = machineOf(ctx.services, where)
    if (m.isErr()) return Err(m.unwrapErr())
    const restore = m.unwrap().headRestore?.bind(m.unwrap())
    if (restore === undefined)
      return fail('run.state', 'no settings are waiting to be written back', { where })
    return (await restore(!args.keep)).map(() => ({})).mapErr((e) => e.withContext(where))
  },
})

export const runTimeScaleSet = defineCommand({
  kind: 'effect',
  name: 'run.timeScale.set',
  summary: 'Set the virtual machine time scale: 1–100 times real time or max; also during a run.',
  title: () => 'Set time scale',
  machine: true,
  args: z.object({ scale: TimeScaleSchema.describe('1–100 or max') }),
  result: Done,
  async run(_doc, args, ctx) {
    const m = machineOf(ctx.services, 'run.timeScale.set')
    if (m.isErr()) return m
    return (await m.unwrap().setTimeScale(args.scale)).map(() => ({}))
  },
})

export const runPortsScan = defineCommand({
  kind: 'effect',
  name: 'run.ports.scan',
  summary:
    'List serial ports (USB first) for run.connection.open { target: serial }. Opens nothing.',
  title: () => 'Scan serial ports',
  machine: false,
  args: Empty,
  result: z.object({ ports: z.array(SerialPortInfoSchema) }),
  async run(_doc, _args, ctx) {
    const where = 'run.ports.scan'
    const m = ctx.services.machine
    if (m === undefined) return fail('machine.connection', 'no machine service', { where })
    return (await m.listPorts()).map((ports) => ({ ports })).mapErr((e) => e.withContext(where))
  },
})

/**
 * The machine status; with a plan setup (`planId` + `setupId`, else the running job's or the
 * alignment step's) and X/Y zero set, `stockCorner`: where that setup's stock corner sits from the
 * travel's left/front ends, the value `plan.setup.update { placement }` stores (hardening DF198
 * SP4, docs/modes/stock-placement.md#agent-api). An unknown plan or setup gives no `stockCorner`.
 */
export const runStatusGet = defineQuery({
  name: 'run.status.get',
  summary:
    "Machine status: connection, state, homed, positions, work zero, feed, spindle, running job; a setup's stockCorner once X/Y zero is set.",
  args: z.object({ planId: PlanIdSchema.optional(), setupId: z.string().optional() }),
  result: RunStatusSchema.extend({
    stockCorner: z.object({ x: z.number(), y: z.number() }).exactOptional(),
  }),
  readsDocument: false,
  run: (doc, args, ctx) => {
    const status: RunStatus = ctx.services.machine?.status() ?? closedStatus()
    const which =
      args.planId !== undefined && args.setupId !== undefined
        ? { planId: args.planId, setupId: args.setupId }
        : (status.job?.plan ?? status.alignment)
    const corner = which === undefined ? undefined : setupStockCorner(doc, which, status, ctx)
    return Ok(corner === undefined ? status : { ...status, stockCorner: corner })
  },
})

/** `stockCorner` of a plan setup, undefined when the plan or setup is unknown or X/Y zero unset. */
function setupStockCorner(
  doc: ProjectDoc,
  which: { readonly planId: string; readonly setupId: string },
  status: RunStatus,
  ctx: { readonly services: Services },
): StockCorner | undefined {
  if (status.connection.state !== 'open' || !(which.planId in doc.plans)) return undefined
  const loaded = loadPlan(doc, which.planId, 'run.status.get')
  if (loaded.isErr()) return undefined
  const plan = loaded.unwrap()
  const setup = plan.setups.find((s) => s.id === which.setupId)
  return setup === undefined
    ? undefined
    : stockCorner(status, cornerZero(plan, setup, ctx.services.region2d))
}

/**
 * The settings check again, against the machine as it is now (DF87): the window re-asks after a
 * library or plan change, so a fixed machine clears the warning without reconnecting.
 * Doc: docs/modes/run-machine.md#settings-check
 */
export const runSettingsCheck = defineQuery({
  name: 'run.settings.check',
  summary:
    "Check a serial connection's settings: the controller's $$ against the plan's machine copy (planId) or a library machine (machineId); none if not serial.",
  args: z.object({
    planId: PlanIdSchema.optional(),
    machineId: ItemIdSchema.optional(),
  }),
  result: z.object({
    settingsCheck: SettingsCheckSchema.optional(),
    /**
     * v0.5 RV2: the open connection's `$$` by setting number, on any connection (the Run
     * inspector's controller settings table, docs/conventions/ui.md#run-settings-v05-rv2).
     */
    settings: z.record(z.string(), z.number()).optional(),
    /**
     * DF234 LZ3: in laser mode, what "Switch to spindle mode" writes (`run.settings.write`): the
     * connected machine's spindle range and `$32=0` (docs/modes/run-laser.md#laser-mode-at-connect).
     */
    spindleMode: z.array(SettingChangeSchema).optional(),
    /**
     * DF1481: the library machine the connection was opened with: only its values may be offered to
     * this controller (docs/modes/run-machine.md#library-machine-differs-df264).
     */
    libraryMachineId: z.string().optional(),
    /**
     * DF174: the open connection's `$I`: version, user string and `[OPT:]` build options (the
     * controller info of the Run inspector, docs/architecture/grbl.md#build-options-df174).
     */
    controller: z
      .object({
        version: z.string(),
        label: z.string().optional(),
        options: BuildOptionsSchema.optional(),
      })
      .optional(),
  }),
  run(doc, args, ctx) {
    const m = ctx.services.machine
    const settings = m?.controllerSettings
    if (settings === undefined) return Ok({})
    const build = m?.controllerBuild
    const spindleMode =
      m?.connectedMachine === undefined ? [] : spindleModeChanges(m.connectedMachine, settings)
    const all = {
      settings: { ...settings },
      ...(build === undefined ? {} : { controller: build }),
      ...(spindleMode.length === 0 ? {} : { spindleMode }),
      ...(m?.libraryMachineId === undefined ? {} : { libraryMachineId: m.libraryMachineId }),
    }
    if (m?.target !== 'serial' || (args.planId === undefined && args.machineId === undefined))
      return Ok(all)
    const chosen = connectionMachine(doc, ctx.services, args, 'run.settings.check')
    if (chosen.isErr()) return Err(chosen.unwrapErr())
    const against = args.planId === undefined ? 'machine' : 'plan'
    const values = chosen.unwrap().machine.toDTO() as MachineValuesDTO
    return Ok({ ...all, settingsCheck: settingsCheck(values, settings, against) })
  },
})

/**
 * Hardening DF233: writes GRBL settings on the open connection
 * (docs/modes/run-grbl-settings.md): the values checked, on a real machine the controller's `$$`
 * kept as a backup on the library machine first (refused without one), each `$N=v` to its reply,
 * `$$` read back, and on a real machine the read-back stored as the machine's controller snapshot.
 * A machine command: agents on the virtual machine only (run.md § 2).
 */
export const runSettingsWrite = defineCommand({
  kind: 'effect',
  name: 'run.settings.write',
  summary:
    'Write GRBL $ settings (Idle or Alarm, nothing running), each to ok/error, then read $$ back; per-setting results.',
  title: (a) => {
    const n = (a as { changes?: unknown[] }).changes?.length ?? 0
    return n === 1 ? 'Write 1 GRBL setting' : `Write ${n} GRBL settings`
  },
  machine: true,
  args: z.object({
    changes: z
      .array(SettingChangeSchema)
      .min(1)
      .max(SETTINGS_WRITE_MAX)
      .describe('Settings to write, e.g. [{ n: 110, value: 4000 }]'),
    reason: z.enum(SETTINGS_WRITE_REASONS).default('edit').describe("Backup's reason"),
  }),
  result: SettingsWriteOutcomeSchema.extend({
    warnings: z.array(z.object({ n: z.number(), kind: z.enum(SETTING_WARNINGS) })),
    backup: z.object({ savedAt: z.string() }).optional(),
    controllerSettings: z.enum(['saved', 'unchanged', 'notSaved']).optional(),
    positionUnverified: z.literal(true).optional(),
  }),
  async run(_doc, args, ctx) {
    const where = 'run.settings.write'
    const mr = machineOf(ctx.services, where)
    if (mr.isErr()) return Err(mr.unwrapErr())
    const m = mr.unwrap()
    const current = m.controllerSettings ?? {}
    const checked = checkSettingChanges(args.changes, current, where)
    if (checked.isErr()) return Err(checked.unwrapErr())
    const changes = checked.unwrap()
    const status = m.status()
    const busy = (message: string, rule: string) =>
      fail('run.state', message, {
        where,
        data: { state: status.state },
        issues: [{ path: [], rule, message }],
      })
    if (status.job !== undefined || (status.state !== 'Idle' && !status.state.startsWith('Alarm')))
      return busy(`cannot write settings in state ${status.state}`, 'notIdle')
    const now = () => new Date(ctx.clock.now()).toISOString()
    const real = m.target === 'serial'
    const port = status.connection.port?.path
    let backup: { savedAt: string } | undefined
    if (real) {
      const id = m.libraryMachineId
      const lib = ctx.services.library
      if (id === undefined || lib === undefined)
        return busy(
          'a real machine needs a library machine to keep the settings backup on',
          'noBackup',
        )
      const savedAt = now()
      const version = m.controllerBuild?.version
      const saved = await lib.backupControllerSettings(id, {
        settings: settingsRecord(new Map(Object.entries(current).map(([k, v]) => [+k, v]))),
        savedAt,
        reason: args.reason,
        ...(port === undefined ? {} : { port }),
        ...(version === undefined || version === '' ? {} : { version }),
      })
      if (saved.isErr())
        return Err(
          saved
            .unwrapErr()
            .withContext(where, { message: 'the settings backup could not be saved' }),
        )
      backup = { savedAt: saved.unwrap().written ? savedAt : latestBackup(saved.unwrap().item) }
    }
    const written = await m.machine({ kind: 'writeSettings', changes })
    if (written.isErr()) return Err(written.unwrapErr().withContext(where))
    const outcome = written.unwrap() as SettingsWriteOutcome
    let captured: 'saved' | 'unchanged' | 'notSaved' | undefined
    const id = m.libraryMachineId
    if (real && id !== undefined && outcome.settings !== undefined && port !== undefined) {
      const build = m.controllerBuild
      const snapshot = connectSnapshot(
        {
          version: build?.version ?? '',
          ...(build?.label === undefined ? {} : { label: build.label }),
          ...(build?.options === undefined ? {} : { build: build.options }),
          settings: outcome.settings,
        },
        now(),
        port,
      )
      const r = await ctx.services.library?.captureControllerSettings(id, {
        ...snapshot,
        source: 'write',
      })
      captured =
        r === undefined
          ? undefined
          : r.isErr()
            ? 'notSaved'
            : r.unwrap().written
              ? 'saved'
              : 'unchanged'
    }
    // the host leaves a homed position unverified after a frame or step-scale write
    const unverified =
      status.homed &&
      outcome.results.some(
        (r) => HOME_AGAIN.has(r.n) && (r.status === 'written' || r.status === 'differs'),
      )
    return Ok({
      ...outcome,
      warnings: settingWarnings(changes),
      ...(backup === undefined ? {} : { backup }),
      ...(captured === undefined ? {} : { controllerSettings: captured }),
      ...(unverified ? { positionUnverified: true as const } : {}),
    })
  },
})

/** The newest backup's time of a library item (the one an unchanged backup kept). */
function latestBackup(item: {
  controllerSettingsBackups: Option<readonly { savedAt: string }[]>
}): string {
  return item.controllerSettingsBackups.mapOr('', (b) => b[0]?.savedAt ?? '')
}

/**
 * A project whose dispatcher runs a run job cannot close (docs/modes/run-v0.1.md#run-job);
 * whoever closes projects (project IPC, tasks 3.x) calls this first.
 */
export function checkNoRunJob(jobs: JobDirectory): AppResult<void> {
  const running = jobs.list().find((j) => j.name === runJobStart.name && j.state !== 'finished')
  if (running === undefined) return Ok(undefined)
  return fail('run.busy', 'a run job is running in this project; stop it first', {
    where: 'project.close',
    data: { jobId: running.id },
  })
}

export const runMachineProbeZ = defineCommand({
  kind: 'job',
  name: 'run.machine.probeZ',
  summary:
    'Touch plate: probe Z down (G38.2 seek, back off, slow G38.2), set G54 Z so plate top = plateThickness, retract. Homed: the seek may reach Z travel bottom (or 1 mm above a known bed). Idle or at a tool change; a miss is ALARM:5.',
  title: () => 'Probe Z',
  machine: true,
  // job.pause is a feed hold, paused once the controller reports Hold:0 (DF82)
  pause: { kind: 'handled' },
  args: z.object({
    plateThickness: z.number().positive().max(100).describe('mm (machine probePlateThickness)'),
    maxTravel: z
      .number()
      .positive()
      .max(1000)
      .optional()
      .describe(
        `mm down at most; default: the bottom of the Z travel while homed, else ${PROBE_DEFAULTS.maxTravel}`,
      ),
    feed: z
      .number()
      .positive()
      .max(10_000)
      .optional()
      .describe(`seek mm/min, default ${PROBE_DEFAULTS.feed}`),
    slowFeed: z
      .number()
      .positive()
      .max(10_000)
      .optional()
      .describe(`slow probe mm/min (the measurement), default ${PROBE_DEFAULTS.slowFeed}`),
    retract: z
      .number()
      .min(0)
      .max(100)
      .optional()
      .describe(`mm lift after contact, default ${PROBE_DEFAULTS.retract}`),
    overSurface: z
      .literal(true)
      .optional()
      .describe(
        'at a tool change with toolChange.away or .unsure: the tool is over the touch-off surface',
      ),
  }),
  result: z.object({
    workZero: Vec3Schema.describe('New G54, MPos mm'),
    contact: Vec3Schema.describe('Contact, MPos mm'),
  }),
  async run(_doc, args, ctx) {
    // DF1692: straight down there may be the floor of any cut
    const wait = ctx.services.machine?.status().job?.toolChange
    if ((wait?.away === true || wait?.unsure === true) && args.overSurface !== true)
      return fail(
        'run.state',
        wait.away === true
          ? `the tool is not known to be over ${wait.surface ?? 'the uncut stock top'}: jog it there first, then pass overSurface true`
          : `the tool is at the spot on ${wait.surface ?? 'the stock top'}, but earlier cuts may be there: look, then pass overSurface true`,
        { where: 'run.machine.probeZ' },
      )
    const r = await actStoppable(
      ctx,
      {
        kind: 'probeZ',
        plateThickness: args.plateThickness,
        ...(wait?.at === undefined || args.overSurface === true ? {} : { at: wait.at }),
        ...(args.maxTravel === undefined ? {} : { maxTravel: args.maxTravel }),
        feed: args.feed ?? PROBE_DEFAULTS.feed,
        slowFeed: args.slowFeed ?? PROBE_DEFAULTS.slowFeed,
        retract: args.retract ?? PROBE_DEFAULTS.retract,
      },
      'run.machine.probeZ',
      true,
    )
    if (r.isErr()) return r
    return Ok(r.unwrap() as { workZero: Vec3; contact: Vec3 })
  },
})

/**
 * Hardening DF172 R2: a probe on the tool setter (docs/modes/run-tool-setter-outline.md#agent-api):
 * `measure` keeps the setter height, `check` compares it with the kept one, `rezero` sets G54 Z
 * from it for the tool now in the spindle, `clear` forgets it; TS3: `restore` takes the reference
 * kept from an earlier connection or the run journal (`run.status.get`'s `keptToolSetter`, RQ5
 * (a)) when the connection has none and G54 Z is unchanged (no motion). The spot is the connection
 * machine's `toolSetter` (the library machine's, else the plan copy's); the machine must already
 * be over it (the moves are `run.machine.jog { to }`, `setterMoves`). UI-only (RQ11, Q50): not an
 * agent tool. A job like Probe Z (a feed hold pauses it; Stop resets).
 */
export const runMachineProbeSetter = defineCommand({
  kind: 'job',
  name: 'run.machine.probeSetter',
  summary:
    'Probe Z on the tool setter here: measure the setter height, check it, or re-zero G54 Z from it.',
  title: () => 'Tool setter',
  machine: true,
  agentTool: false,
  pause: { kind: 'handled' },
  args: z.object({
    step: z.enum(['measure', 'check', 'rezero', 'clear', 'restore']),
    planId: PlanIdSchema.optional(),
    machineId: ItemIdSchema.optional(),
    feed: z.number().positive().max(10_000).optional(),
    slowFeed: z.number().positive().max(10_000).optional(),
    retract: z.number().min(0).max(100).optional(),
  }),
  result: z.object({
    contact: z.number().optional().describe('Setter contact, MPos Z mm'),
    height: z.number().optional().describe('Setter height, mm below (−) the stock top'),
    drift: z.number().optional(),
    stale: z.literal('drift').optional(),
    workZero: Vec3Schema.optional().describe('New G54 (rezero), MPos mm'),
  }),
  async run(doc, args, ctx) {
    const where = 'run.machine.probeSetter'
    const m = machineOf(ctx.services, where)
    if (m.isErr()) return Err(m.unwrapErr())
    let spot: readonly [number, number] = [0, 0]
    if (args.step !== 'clear' && args.step !== 'restore') {
      const chosen = connectionMachine(doc, ctx.services, args, where)
      if (chosen.isErr()) return Err(chosen.unwrapErr())
      const at = chosen.unwrap().toolSetter
      if (at === undefined)
        return fail('input.malformed', 'the machine has no tool setter spot', {
          where,
          issues: [{ path: ['toolSetter'], rule: 'noToolSetter', message: 'set the spot' }],
        })
      spot = at
    }
    const setupId = m.unwrap().status().job?.plan?.setupId
    const r = await actStoppable(
      ctx,
      {
        kind: 'probeSetter',
        step: args.step,
        spot,
        ...(setupId === undefined ? {} : { setupId }),
        feed: args.feed ?? PROBE_DEFAULTS.feed,
        slowFeed: args.slowFeed ?? PROBE_DEFAULTS.slowFeed,
        retract: args.retract ?? PROBE_DEFAULTS.retract,
      },
      where,
      true,
    )
    if (r.isErr()) return r
    return Ok(
      r.unwrap() as {
        contact?: number
        height?: number
        drift?: number
        stale?: 'drift'
        workZero?: Vec3
      },
    )
  },
})

const ProbedValueSchema = z.object({ value: z.number(), uncertainty: z.number() })
const ProbeRoutineResultSchema = z.object({
  cycle: z.enum(['edge', 'corner', 'centre']),
  top: ProbedValueSchema.optional(),
  x: ProbedValueSchema.optional(),
  y: ProbedValueSchema.optional(),
  centre: z
    .object({ x: ProbedValueSchema, y: ProbedValueSchema, diameter: ProbedValueSchema })
    .optional(),
  start: Vec3Schema,
})

/**
 * v0.5 RV4: an edge, corner or centre probing routine (docs/modes/run-probing.md#xy-probing-rv4):
 * results in machine coordinates with the probe's radius and the plate's offsets applied; writes
 * nothing (Set X/Y zero writes, RV5). A job like Probe Z (a feed hold pauses it; Stop resets). Not
 * an agent tool (Q229).
 */
export const runMachineProbe = defineCommand({
  kind: 'job',
  name: 'run.machine.probe',
  summary:
    'Probe an X/Y edge, a corner (Z, X, Y) or a hole/boss centre from here; results in MPos, nothing written.',
  title: () => 'Probe',
  machine: true,
  agentTool: false,
  pause: { kind: 'handled' },
  args: z.object({
    routine: ProbeRoutineSchema,
    probe: ProbeGeometrySchema,
    reach: z.number().positive().max(1000).optional(),
    zDistance: z.number().positive().max(1000).optional(),
    depth: z.number().positive().max(100).optional(),
    clearance: z.number().positive().max(100).optional(),
    fastFeed: z.number().positive().max(10_000).optional(),
    slowFeed: z.number().positive().max(10_000).optional(),
    moveFeed: z.number().positive().max(10_000).optional(),
    plateSize: z.number().positive().max(1000).optional(),
  }),
  result: ProbeRoutineResultSchema,
  async run(_doc, args, ctx) {
    const d = ROUTINE_DEFAULTS
    const r = await actStoppable(
      ctx,
      {
        kind: 'probeRoutine',
        routine: args.routine,
        probe: args.probe,
        reach: args.reach ?? d.reach,
        zDistance: args.zDistance ?? d.zDistance,
        depth: args.depth ?? d.depth,
        clearance: args.clearance ?? d.clearance,
        fastFeed: args.fastFeed ?? d.fastFeed,
        slowFeed: args.slowFeed ?? d.slowFeed,
        moveFeed: args.moveFeed ?? d.moveFeed,
        ...(args.plateSize === undefined ? {} : { plateSize: args.plateSize }),
      },
      'run.machine.probe',
      true,
    )
    if (r.isErr()) return r
    return Ok(r.unwrap() as z.output<typeof ProbeRoutineResultSchema>)
  },
})

const ReadingSchema = z.object({
  x: z.number().optional(),
  y: z.number().optional(),
  z: z.number().optional(),
})
const AxisStatsSchema = z.object({ spread: z.number(), stdDev: z.number(), mean: z.number() })

/**
 * v0.5 RV8: Test homing repeatability (docs/modes/run-machine.md#homing-repeatability-rv8): per
 * cycle `$H`, then one probe of the fixed target from `at` (MPos, chosen once); the spread per
 * axis against 0.02 mm (Q224). `home: false` probes once without homing (the before/after-run
 * check for lost steps). A job: Stop (abort) resets the controller at once, between or inside
 * cycles. Not an agent tool (Q229).
 */
export const runMachineRepeatability = defineCommand({
  kind: 'job',
  name: 'run.machine.repeatability',
  summary:
    'Home and probe a fixed target N times; the spread per axis (homing repeatability). Moves the machine.',
  title: () => 'Homing repeatability',
  machine: true,
  agentTool: false,
  pause: {
    kind: 'refuse',
    message: "The test can't be paused; use Stop (it resets the controller)",
  },
  args: z.object({
    at: Vec3Schema.describe('The start above the target (MPos, mm)'),
    probe: ProbeGeometrySchema,
    cycles: z.number().int().min(1).max(20).default(REPEATABILITY_CYCLES),
    home: z.boolean().default(true),
    corner: z
      .tuple([z.union([z.literal(-1), z.literal(1)]), z.union([z.literal(-1), z.literal(1)])])
      .readonly()
      .default([-1, -1]),
    zDistance: z.number().positive().max(1000).optional(),
    reach: z.number().positive().max(1000).optional(),
    depth: z.number().positive().max(100).optional(),
    clearance: z.number().positive().max(100).optional(),
    fastFeed: z.number().positive().max(10_000).optional(),
    slowFeed: z.number().positive().max(10_000).optional(),
    moveFeed: z.number().positive().max(10_000).optional(),
    travelFeed: z.number().positive().max(10_000).optional(),
    plateSize: z.number().positive().max(1000).optional(),
  }),
  result: z.object({
    readings: z.array(ReadingSchema),
    axes: z.object({
      x: AxisStatsSchema.optional(),
      y: AxisStatsSchema.optional(),
      z: AxisStatsSchema.optional(),
    }),
    pass: z.boolean(),
    worst: z.number(),
  }),
  async run(_doc, args, ctx) {
    const where = 'run.machine.repeatability'
    const d = ROUTINE_DEFAULTS
    const readings: TargetReading[] = []
    for (let k = 0; k < args.cycles; k++) {
      if (ctx.signal.aborted) return fail('op.aborted', `${where} was stopped`, { where })
      ctx.progress({ done: k, total: args.cycles, label: args.home ? 'home' : 'probe' })
      if (args.home) {
        const h = await actStoppable(ctx, { kind: 'home' }, where)
        if (h.isErr()) return h
      }
      ctx.progress({ done: k, total: args.cycles, label: 'probe' })
      const r = await actStoppable(
        ctx,
        {
          kind: 'targetProbe',
          at: args.at,
          probe: args.probe,
          corner: args.corner,
          zDistance: args.zDistance ?? d.zDistance,
          reach: args.reach ?? d.reach,
          depth: args.depth ?? d.depth,
          clearance: args.clearance ?? d.clearance,
          fastFeed: args.fastFeed ?? d.fastFeed,
          slowFeed: args.slowFeed ?? d.slowFeed,
          moveFeed: args.moveFeed ?? d.moveFeed,
          travelFeed: args.travelFeed ?? 1000,
          ...(args.plateSize === undefined ? {} : { plateSize: args.plateSize }),
        },
        where,
      )
      if (r.isErr()) return r
      readings.push(r.unwrap() as TargetReading)
    }
    ctx.progress({ done: args.cycles, total: args.cycles })
    const stats = repeatabilityStats(readings)
    return Ok({ readings, axes: stats.axes, pass: stats.pass, worst: stats.worst })
  },
})

/**
 * v0.5 RV10: one point of a stock surface map (docs/modes/run-surface.md#probing-a-map): up to the
 * travel height along Z, across with `G38.3`, `G38.2` down at most `zDistance` with a slow
 * re-probe, retract; the contact in MPos, nothing written. The Run dialog runs one per point, so a
 * failure or a Stop keeps the points measured before. A job (Stop resets). Not an agent tool (Q229).
 */
export const runMachineSurfacePoint = defineCommand({
  kind: 'job',
  name: 'run.machine.surfacePoint',
  summary: 'Probe one surface map point (MPos X/Y) from the travel height; the contact Z in MPos.',
  title: () => 'Map point',
  machine: true,
  agentTool: false,
  pause: { kind: 'handled' },
  args: z.object({
    at: z.tuple([z.number(), z.number()]).readonly(),
    travelZ: z.number(),
    zDistance: z.number().positive().max(1000).optional(),
    retract: z.number().positive().max(100).optional(),
    fastFeed: z.number().positive().max(10_000).optional(),
    slowFeed: z.number().positive().max(10_000).optional(),
    moveFeed: z.number().positive().max(10_000).optional(),
    bed: z.boolean().optional(),
  }),
  result: z.object({ z: z.number(), uncertainty: z.number() }),
  async run(_doc, args, ctx) {
    const d = SURFACE_DEFAULTS
    const r = await actStoppable(
      ctx,
      {
        kind: 'surfacePoint',
        at: args.at,
        travelZ: args.travelZ,
        zDistance: args.zDistance ?? d.firstDepth,
        retract: args.retract ?? d.clearance,
        fastFeed: args.fastFeed ?? d.fastFeed,
        slowFeed: args.slowFeed ?? d.slowFeed,
        moveFeed: args.moveFeed ?? d.moveFeed,
        ...(args.bed === true ? { bed: true as const } : {}),
      },
      'run.machine.surfacePoint',
      true,
    )
    if (r.isErr()) return r
    return Ok(r.unwrap() as { z: number; uncertainty: number })
  },
})

/**
 * v0.5 RV11: the connection's floor (docs/modes/run-surface.md#uses): the bed map's heights for the
 * mounted tool and/or the spoilboard plane, MPos; every probe cycle stays 1 mm above it while
 * homed. Absent: none. Moves nothing; the Run window sends it whenever it changes. UI only (an
 * agent must not lift the floor of a real machine), not an agent tool.
 */
export const runMachineFloor = defineCommand({
  kind: 'effect',
  name: 'run.machine.floor',
  summary: 'Set the floor (bed) every probe cycle stays 1 mm above; absent: none.',
  title: () => 'Probe floor',
  machine: true,
  agentTool: false,
  args: z.object({ floor: FloorSettingSchema.optional() }),
  result: Done,
  async run(_doc, args, ctx) {
    const r = await act(
      ctx.services,
      { kind: 'floor', ...(args.floor === undefined ? {} : { floor: args.floor }) },
      'run.machine.floor',
    )
    return r.map(() => ({}))
  },
})

/**
 * v0.5 RV5 (virtual machine only): the stock the virtual operator laid, in machine coordinates,
 * and whether it closes the probe input while touched (the touch-off's readout;
 * docs/modes/run-probing.md#implementation-rv5). Not an agent tool.
 */
export const runVirtualStock = defineCommand({
  kind: 'effect',
  name: 'run.virtual.stock',
  summary: 'Virtual machine only: lay a stock (MPos box) for probing and the touch readout.',
  title: () => 'Virtual stock',
  machine: false,
  agentTool: false,
  args: z.object({
    stock: VirtualStockSchema.optional(),
    touch: z.boolean(),
    toolDiameter: z.number().nonnegative().max(100).optional(),
  }),
  result: Done,
  async run(_doc, args, ctx) {
    const r = await act(
      ctx.services,
      {
        kind: 'virtualStock',
        ...(args.stock === undefined ? {} : { stock: args.stock }),
        touch: args.touch,
        ...(args.toolDiameter === undefined ? {} : { toolDiameter: args.toolDiameter }),
      },
      'run.virtual.stock',
    )
    return r.map(() => ({}))
  },
})

/**
 * Hardening DF227 SM4: the Simulation tab's Reset stock (`reset`: the simulated stock raw again,
 * findings cleared; the machine, homing and G54 kept) and quality preset (`preset`: a new grid,
 * raw). SM6: the setup-change dialog lays the stock for its setup (`lay`: turned, placed or pushed
 * as the plan says; a setup laid already: nothing) or turns it over as the user says (`turn`, a
 * side setup). SM8: practice errors on or off (`practice`, a new seed each time), "Lay stock at
 * work zero" (`layAtZero`) and the start state (`start`: raw, or the plan's already-cut operations
 * swept, `asCutStart`). A simulation with a stock only. Not an agent tool: agents restart the
 * simulation, and `run.job.start` lays each setup itself (docs/modes/run-simulation.md#agent-api,
 * #implementation-sm4, #implementation-sm6, #implementation-sm8).
 */
export const runSimulationStock = defineCommand({
  kind: 'effect',
  name: 'run.simulation.stock',
  summary: 'Simulation only: reset, lay, turn over or re-grid the simulated stock.',
  title: (a) =>
    a.turn !== undefined || a.lay !== undefined
      ? 'Turn the simulated stock'
      : a.preset !== undefined
        ? 'Simulation quality'
        : a.practice !== undefined
          ? 'Practice errors'
          : a.layAtZero === true
            ? 'Lay stock at work zero'
            : 'Reset simulated stock',
  machine: false,
  agentTool: false,
  args: z.object({
    reset: z.literal(true).optional(),
    preset: z.enum(SIM_PRESET_NAMES as [SimPreset, ...SimPreset[]]).optional(),
    // DF227 SM6: the setup change's stock, as the plan says or as the user turned it
    lay: z.object({ planId: PlanIdSchema, setupId: PlanRecordIdSchema }).optional(),
    turn: z.enum(SIM_TURNS).optional(),
    // DF227 SM8
    practice: z.boolean().optional(),
    layAtZero: z.literal(true).optional(),
    start: z.enum(['raw', 'asCut']).optional(),
  }),
  result: Done,
  async run(doc, args, ctx) {
    const where = 'run.simulation.stock'
    let lay: SimulationLayout | undefined
    let layTilted: TiltedLayout | undefined
    if (args.lay !== undefined) {
      const loaded = loadPlan(doc, args.lay.planId, where)
      if (loaded.isErr()) return loaded
      const plan = loaded.unwrap()
      const setup = plan.setups.find((s) => s.id === args.lay!.setupId)
      if (setup === undefined || plan.machine.isNone())
        return fail('input.malformed', 'no such setup with a machine', {
          where,
          issues: [
            { path: ['lay', 'setupId'], rule: 'unknown', message: 'not a setup of the plan' },
          ],
        })
      lay = simulationLayoutOf(plan, plan.machine.unwrap(), setup, ctx.services.region2d)
      // STQ10: a tilted setup is laid on its fixture
      if (lay === undefined)
        layTilted = tiltedLayoutOf(plan, plan.machine.unwrap(), setup, ctx.services.region2d)
      // a side setup: no pose the column map can cut (SMQ2); the dialog asks how it was turned
      if (lay === undefined && layTilted === undefined)
        return fail('input.malformed', 'a side setup is not laid in a simulation', {
          where,
          issues: [{ path: ['lay', 'setupId'], rule: 'sideSetup', message: 'turn it by hand' }],
        })
    }
    // SM8: "As cut so far" on the simulated stock's own grid
    let start: SimStart | false | undefined = args.start === 'raw' ? false : undefined
    if (args.start === 'asCut') {
      const got = await act(ctx.services, { kind: 'simStock', map: true }, where)
      if (got.isErr()) return got
      const map = SimStockMapSchema.safeParse(got.unwrap())
      if (!map.success)
        return fail('internal.unexpected', 'the machine host sent no stock map', { where })
      const made = await asCutStart(doc, ctx.services, map.data, where)
      if (made.isErr()) return made
      start = made.unwrap()
    }
    const r = await act(
      ctx.services,
      {
        kind: 'simStock',
        ...(args.reset === undefined ? {} : { reset: args.reset }),
        ...(args.practice === undefined
          ? {}
          : { practice: args.practice ? { seed: practiceSeed() } : false }),
        ...(args.layAtZero === undefined ? {} : { layAtZero: true }),
        ...(start === undefined ? {} : { start }),
        ...(args.preset === undefined ? {} : { preset: args.preset }),
        ...(lay === undefined ? {} : { lay }),
        ...(layTilted === undefined ? {} : { layTilted }),
        ...(args.turn === undefined ? {} : { turn: args.turn }),
      },
      where,
    )
    return r.map(() => ({}))
  },
})

/** DF227 SM8: a new practice errors' seed (each switch-on lays other errors). */
export function practiceSeed(): number {
  return Math.floor(Math.random() * 0x100000000)
}

/** A length quantity of `mm`, 3 decimals (a marked machine position or the margin). */
function mmQuantity(mm: number): AppResult<Quantity> {
  return Quantity.parse(mm.toFixed(3), { kind: 'length', defaultUnit: 'mm' })
}

const optionalMm = (mm: number | undefined): AppResult<Option<Quantity>> =>
  mm === undefined ? Ok(None) : mmQuantity(mm).map((q): Option<Quantity> => Some(q))

/** v0.5 RV7: marks (mm) as the library machine's `workArea` (lengths). */
function workAreaModel(marks: WorkAreaMarks): AppResult<WorkArea> {
  const out: Record<string, WorkAreaSide> = {}
  for (const a of WORK_AREA_AXES) {
    const m = marks[a]
    if (m === undefined || (m.min === undefined && m.max === undefined)) continue
    const side = collectFields({ min: optionalMm(m.min), max: optionalMm(m.max) })
    if (side.isErr()) return Err(side.unwrapErr())
    out[a] = side.unwrap()
  }
  return Ok(out)
}

/**
 * v0.5 RV7: the work area of a library machine (docs/modes/run.md#work-area-rv7): the marks
 * (machine coordinates, mm; `null` clears them) and the margin, written to the library machine;
 * the open connection made for that machine follows at once. Moves nothing. Not an agent tool
 * (Q229).
 */
export const runWorkAreaSet = defineCommand({
  kind: 'effect',
  name: 'run.workArea.set',
  summary: "Set or clear a library machine's work area marks (MPos, mm) and margin.",
  title: (a) => (a.marks === null ? 'Clear work area' : 'Set work area'),
  machine: true,
  agentTool: false,
  args: z.object({
    machineId: ItemIdSchema,
    revision: z.number().int().min(1).describe('Revision you read; stale: command.conflict'),
    marks: WorkAreaSettingSchema.shape.marks.nullable().optional(),
    margin: z.number().min(0).max(100).optional(),
  }),
  result: z.object({ revision: z.number().int() }),
  async run(_doc, args, ctx) {
    const where = 'run.workArea.set'
    const lib = ctx.services.library
    if (lib === undefined) return fail('internal.unexpected', 'no library service', { where })
    const found = lib.lookup('machine', args.machineId)
    if (found.state !== 'found' || !(found.item.values instanceof Machine))
      return fail('input.malformed', `machine ${args.machineId} does not exist or does not load`, {
        where,
        issues: [{ path: ['machineId'], rule: 'unknownItem', message: 'no such library machine' }],
      })
    const machine = found.item.values
    const patch: { workArea?: Option<WorkArea>; workAreaMargin?: Option<Quantity> } = {}
    if (args.marks === null) patch.workArea = None
    else if (args.marks !== undefined) {
      const area = workAreaModel(args.marks)
      if (area.isErr()) return Err(area.unwrapErr().withContext(where))
      patch.workArea = Object.keys(area.unwrap()).length === 0 ? None : Some(area.unwrap())
    }
    if (args.margin !== undefined) {
      const q = mmQuantity(args.margin)
      if (q.isErr()) return Err(q.unwrapErr().withContext(where))
      patch.workAreaMargin = Some(q.unwrap())
    }
    const next = machine.with(patch)
    if (next.isErr()) return Err(next.unwrapErr().prefixIssues('values').withContext(where))
    const item = await lib.update(
      args.machineId,
      args.revision,
      next.unwrap(),
      new Date(ctx.clock.now()).toISOString(),
    )
    if (item.isErr()) return Err(item.unwrapErr().withContext(where))
    const m = ctx.services.machine
    if (m?.target !== undefined && m.libraryMachineId === args.machineId) {
      const area = machineWorkArea(next.unwrap())
      const r = await m.machine({ kind: 'workArea', ...(area === undefined ? {} : { area }) })
      if (r.isErr()) return Err(r.unwrapErr().withContext(where))
    }
    return Ok({ revision: item.unwrap().revision })
  },
})

/**
 * RV1: the spindle from Run (docs/modes/run-machine.md#spindle-while-jogging-rv1). On: Idle only
 * (in a jog a speed change through the spindle override), a G-code spindle, no laser mode, rpm in
 * the machine's minSpeed–maxSpeed. Off: always (a jog is cancelled first). Not an agent tool (Q229).
 */
export const runMachineSpindle = defineCommand({
  kind: 'effect',
  name: 'run.machine.spindle',
  summary:
    'Spindle on at rpm (Idle only; while jogging a speed change through the override) or off (cancels a jog first).',
  title: (a) => (a.on ? 'Start spindle' : 'Stop spindle'),
  machine: true,
  agentTool: false,
  args: z
    .object({
      on: z.boolean(),
      rpm: z.number().positive().max(1_000_000).optional().describe('rpm, with on'),
    })
    .refine((a) => !a.on || a.rpm !== undefined, {
      message: 'spindle on needs rpm',
      path: ['rpm'],
    }),
  result: z.object({ spindle: z.number().describe('rpm reported after it, 0 = off') }),
  async run(_doc, args, ctx) {
    const where = 'run.machine.spindle'
    if (!args.on) {
      const r = await act(ctx.services, { kind: 'spindle', on: false }, where)
      return r.map((v) => v as { spindle: number })
    }
    const m = machineOf(ctx.services, where)
    if (m.isErr()) return Err(m.unwrapErr())
    const service = m.unwrap()
    const values = service.connectedMachine
    const refused = (message: string, rule: string) =>
      fail('run.state', message, {
        where,
        data: { state: service.status().state },
        issues: [{ path: ['on'], rule, message }],
      })
    const range = values && spindleRange(values)
    if (range === undefined)
      return refused(
        'the spindle speed is set by hand: switch the router on and off at the router',
        'manualSpindle',
      )
    if (service.status().laserMode === true)
      return refused('the controller is in laser mode ($32=1): no spindle control', 'laserMode')
    const { min, max } = range
    const rpm = args.rpm ?? 0
    if (rpm < min - 1e-9 || rpm > max + 1e-9) {
      const message = `between ${min} and ${max} rpm`
      return fail('input.malformed', `${rpm} rpm is outside the spindle's speed range`, {
        where,
        issues: [{ path: ['rpm'], rule: 'spindleRange', message }],
      })
    }
    const r = await act(
      ctx.services,
      { kind: 'spindle', on: true, rpm, dwellSeconds: DEFAULT_SPIN_UP_SECONDS },
      where,
    )
    return r.map((v) => v as { spindle: number })
  },
})

/**
 * Hardening DF243: the spindle during a run's feed hold (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243).
 * `stop: true` sends GRBL's spindle stop override (`0x9E`) once the hold stands still (`Hold:0`);
 * `stop: false` turns it on again and answers after the spin-up time. `job.resume` restores a
 * stopped spindle itself before motion. Refused with a manual spindle or in laser mode. Urgent (it
 * runs during the run job), not an agent tool (Q229).
 */
export const runMachineHoldSpindle = defineCommand({
  kind: 'effect',
  name: 'run.machine.holdSpindle',
  summary: 'During a feed hold (Hold:0): spindle off (stop) or on again with its spin-up.',
  title: (a) => (a.stop ? 'Stop spindle in hold' : 'Start spindle in hold'),
  machine: true,
  urgent: true,
  agentTool: false,
  args: z.object({ stop: z.boolean() }),
  result: z.object({
    holdSpindle: z.enum(['stopped']).optional(),
    spindle: z.number().optional().describe('rpm reported after the spin-up'),
  }),
  async run(_doc, args, ctx) {
    const where = 'run.machine.holdSpindle'
    const m = machineOf(ctx.services, where)
    if (m.isErr()) return Err(m.unwrapErr())
    const service = m.unwrap()
    if (args.stop && service.connectedMachine?.spindle.control === 'manual') {
      const message = 'the spindle speed is set by hand: switch the router off at the router'
      return fail('run.state', message, {
        where,
        data: { state: service.status().state },
        issues: [{ path: ['stop'], rule: 'manualSpindle', message }],
      })
    }
    const r = await act(ctx.services, { kind: 'holdSpindle', stop: args.stop }, where)
    return r.map((v) => v as { holdSpindle?: 'stopped'; spindle?: number })
  },
})

const OverridesResult = z.object({
  overrides: z
    .object({ feed: z.number(), rapid: z.number(), spindle: z.number() })
    .optional()
    .describe('% as reported'),
})

/** A step, or a target percent the host reaches in steps (DF85); the host checks the range. */
const OverrideArg = z.union([z.enum(OVERRIDE_STEPS), z.number().int()])

/**
 * The spindle override's floor (DF86 follow-up, docs/modes/run-machine.md#overrides-m6): a
 * target, or a −10/−1 step from the reported value, that takes the programmed S of the running
 * program below the machine's usable minimum speed is refused (`overrideRange`), for the UI and
 * agents alike. Without a programmed S (no run, spindle off) or a minimum speed nothing is checked.
 */
function spindleFloor(
  services: Services,
  arg: z.output<typeof OverrideArg> | undefined,
  where: string,
): AppResult<void> {
  const m = services.machine
  if (arg === undefined || m === undefined) return Ok(undefined)
  const minSpeed = m.spindleMinSpeed
  const status = m.status()
  const s = status.job?.programmed?.spindle
  const cap = overrideCap(overrideLimits('grbl').spindle, s, undefined, minSpeed)
  if (cap.floorBy !== 'machine' || minSpeed === undefined || s === undefined) return Ok(undefined)
  const current = status.overrides?.spindle
  const target =
    typeof arg === 'number'
      ? arg
      : current === undefined
        ? undefined
        : arg === '-10'
          ? current - 10
          : arg === '-1'
            ? current - 1
            : undefined
  if (target === undefined || target >= cap.min) return Ok(undefined)
  return fail('input.malformed', `spindle override ${target} % is below the floor`, {
    where,
    issues: [
      {
        path: ['spindle'],
        rule: 'overrideRange',
        message: `at least ${cap.min} %: S ${s} × ${target} % is below the spindle's minimum speed (minSpeed ${minSpeed} rpm)`,
      },
    ],
  })
}

/**
 * Per given override, in the order feed, spindle, rapid: one real-time byte for a step, the
 * steps to a target percent (DF85, docs/modes/run-machine.md#overrides-m6).
 */
export const runOverrideSet = defineCommand({
  kind: 'effect',
  name: 'run.override.set',
  summary:
    'Feed/spindle override: a target % (GRBL 10–200), reset (100 %), ±10 or ±1 %; rapids 100, 50 or 25 %.',
  title: () => 'Override',
  machine: true,
  urgent: true,
  args: z.object({
    feed: OverrideArg.optional(),
    spindle: OverrideArg.optional(),
    rapid: z.union([z.literal(100), z.literal(50), z.literal(25)]).optional(),
  }),
  result: OverridesResult,
  async run(_doc, args, ctx) {
    const where = 'run.override.set'
    const actions: MachineAction[] = []
    for (const which of ['feed', 'spindle'] as const) {
      const v = args[which]
      if (typeof v === 'number') actions.push({ kind: 'overrideTo', which, percent: v })
      else if (v !== undefined) actions.push({ kind: 'override', which, action: v })
    }
    if (args.rapid !== undefined)
      actions.push({
        kind: 'override',
        which: 'rapid',
        action: String(args.rapid) as RapidOverride,
      })
    if (actions.length === 0)
      return fail('input.malformed', 'give feed, spindle or rapid', {
        where,
        issues: [{ path: ['feed'], rule: 'required', message: 'give feed, spindle or rapid' }],
      })
    const floor = spindleFloor(ctx.services, args.spindle, where)
    if (floor.isErr()) return floor
    let last: unknown = {}
    for (const a of actions) {
      const r = await act(ctx.services, a, where)
      if (r.isErr()) return r
      last = r.unwrap()
    }
    return Ok(last as z.output<typeof OverridesResult>)
  },
})

/** DF1205 (docs/modes/run-console.md#data-and-commands). */
export const runConsoleSend = consoleSend((args, ctx) =>
  runSettingsWrite.run(undefined as never, args, ctx),
)

export const RUN_COMMANDS: readonly AnyCommand[] = [
  runConnectionOpen,
  runConnectionClose,
  runPortsScan,
  runMachineHome,
  runMachineUnlock,
  runMachineResetUnlock,
  runMachineBackOff,
  runMachineJog,
  runMachineJogCancel,
  runWorkZeroSet,
  runWorkZeroConfirm,
  runWorkZeroUnconfirm,
  runWorkOffsetClear,
  runConsoleSend,
  runMachineReset,
  runMachineProbeZ,
  runMachineProbeSetter,
  runMachineProbe,
  runMachineRepeatability,
  runMachineSurfacePoint,
  runMachineFloor,
  runVirtualStock,
  runSimulationStock,
  runWorkAreaSet,
  runWorkAreaCalibrate,
  runWorkAreaCalibrateStop,
  runWorkAreaRestoreSettings,
  runHeadRestore,
  runMachineSpindle,
  runMachineHoldSpindle,
  runOverrideSet,
  runAlignGoto,
  runAlignTick,
  runAlignSkip,
  placeFromZero,
  runJobStart,
  runJobCheck,
  runJobContinue,
  runJobHeadChange,
  runJobLaser,
  runLaserMove,
  runTimeScaleSet,
  runCalibrationCheck,
  runCalibrationStart,
  runQuickCutCheck,
  runQuickCutStart,
  ...LASER_TEST_COMMANDS,
  runSettingsWrite,
]
export const RUN_QUERIES: readonly QueryDef[] = [runStatusGet, runSettingsCheck, runConsoleCheck]
/** The run reads of a plan (project scope only; the machine scope has no document). */
export const PLAN_RUN_QUERIES: readonly AnyQueryDef[] = [
  // SO7: the agent's scratch outline check (proposal-scratch-outline.md#agent-api)
  runScratchOutlineCheck,
  runOperationsChanged,
]

/**
 * The run commands that read no document: manual machine control, which needs no project
 * (hardening DF80). The machine-scope dispatcher runs them for sessions without a bound project
 * (docs/architecture/llm-api.md#machine-scope-df80); `run.connection.open` there takes
 * `machineId` only. Plan runs (`run.job.start`, `run.job.check`) and `run.align.*` need a project;
 * a gCode file run (`file`, DF93) does not.
 */
export const MANUAL_RUN_COMMANDS: readonly AnyCommand[] = [
  runConnectionOpen,
  runConnectionClose,
  runPortsScan,
  runMachineHome,
  runMachineUnlock,
  runMachineResetUnlock,
  runMachineBackOff,
  runMachineJog,
  runMachineJogCancel,
  runWorkZeroSet,
  runWorkOffsetClear,
  runConsoleSend,
  runMachineReset,
  runMachineProbeZ,
  runMachineProbeSetter,
  runMachineProbe,
  runMachineRepeatability,
  runMachineSurfacePoint,
  runMachineFloor,
  runVirtualStock,
  runSimulationStock,
  runWorkAreaSet,
  runWorkAreaCalibrate,
  runWorkAreaCalibrateStop,
  runWorkAreaRestoreSettings,
  runHeadRestore,
  runMachineSpindle,
  runMachineHoldSpindle,
  runOverrideSet,
  runJobContinue,
  runJobHeadChange,
  runJobLaser,
  runLaserMove,
  runTimeScaleSet,
  // DF93: with `file` only (`planId` answers noProject before it gets here)
  runJobStart,
  runJobCheck,
  // DF219: quick cuts need no plan (docs/modes/run-quick-cuts.md)
  runQuickCutCheck,
  runQuickCutStart,
  // DF234 LZ5: on a scrap piece without a plan (docs/modes/run-laser-calibration.md)
  ...LASER_TEST_COMMANDS,
  // DF233: settings writes need no plan
  runSettingsWrite,
]
