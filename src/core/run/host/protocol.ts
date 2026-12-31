/**
 * Message protocol between main (`MachineClient`) and the machine host (utility process in the
 * app, `worker_threads` headless, in-process in tests), as Zod discriminated unions on `type`;
 * parsed on every receipt on both sides. Doc: docs/modes/run-v0.1.md#machine-host-and-protocol
 */
import { z } from 'zod'
import { ResultWireSchema } from '../../../shared/errors/schema'
import { LOG_LEVELS } from '../../../shared/logging'
import { PROBE_KINDS } from '../../library/machine.dto'
import { MAX_TIME_SCALE } from '../clock'
import { SerialPortInfoSchema } from '../serial'
import { SETTINGS_WRITE_MAX, SettingChangeSchema } from '../grbl/settings-write'
import { HeadSettingsSchema, LASER_JOBS, RunLaserSchema } from '../laser-switch'
import { SETTER_STALE_REASONS } from '../tool-setter'
import {
  SIM_TURNS,
  SimulationLayoutSchema,
  TiltedLayoutSchema,
  SimPracticeSchema,
  SimulationSetupSchema,
  SimulationSummarySchema,
} from '../sim/stock-simulation'
import { ConsoleEffectsSchema } from '../console-effect'
import { CONSOLE_TEXT_MAX } from '../console-line'
import { SIM_PRESET_NAMES, SimTilesSchema } from '../sim/tiles'
import type { SimPreset } from '../sim/column-map'

export const PROTOCOL_VERSION = 1

/** DF1205: what the Console shows of a line that went out (docs/modes/run-console.md#in-the-host). */
export const ConsoleOutcomeSchema = z.object({
  /** As sent: comments, spaces and line numbers out, upper case. */
  line: z.string(),
  /** The controller's lines, the last one `ok` or `error:n` (none after `!` and `~`). */
  replies: z.array(z.string()),
  error: z.object({ code: z.number().int(), text: z.string() }).exactOptional(),
  /** Modes and coolant left on that DFYOM would not have set (`G91`, `M8`). */
  left: z.array(z.string()).exactOptional(),
})
export type ConsoleOutcome = z.output<typeof ConsoleOutcomeSchema>

/** DF1205: the speeds of a spindle that is turned on by gCode. */
export const SpindleLimitsSchema = z.object({ min: z.number(), max: z.number() })
export type SpindleLimits = z.output<typeof SpindleLimitsSchema>

/** DF1205: a line the app sent by itself, for the Console's "Show all". */
export const AppLineSchema = z.object({
  line: z.string().max(200),
  replies: z.array(z.string().max(500)).max(100),
})
export type AppLine = z.output<typeof AppLineSchema>

const Id = z.string().min(1).max(200)
const Num = z.number().refine(Number.isFinite, 'must be finite')
/** DF143: a jog's direction on one axis. */
const JogSign = z.union([z.literal(-1), z.literal(0), z.literal(1)])
export const Vec3Schema = z.tuple([Num, Num, Num]).readonly()
export const TimeScaleSchema = z.union([z.number().min(1).max(MAX_TIME_SCALE), z.literal('max')])

/**
 * Hardening DF172 TS3 (RQ5 (a)): the setter reference kept beyond its connection (`KeptSetter`):
 * height (mm, setup frame), setup, when (epoch ms), the lowest contact (MPos Z) and the G54 Z
 * (machine mm) it agreed with (docs/modes/run-tool-setter-outline.md#implementation-notes-ts3).
 */
export const KeptSetterSchema = z.object({
  height: Num,
  setupId: Id.exactOptional(),
  measuredAt: Num,
  lowestContact: Num.exactOptional(),
  workZeroZ: Num,
})

/** DF978: where to touch off on the stock top (docs/modes/z-reference.md#the-place-on-the-stock-top-df978). */
export const TouchOffPlaceSchema = z.object({
  at: z.tuple([Num, Num]).readonly().exactOptional(),
  uncut: z.literal(true).exactOptional(),
  faced: z.object({ label: z.string().max(500), lower: Num.exactOptional() }).exactOptional(),
  raw: z.object({ off: Num, over: z.literal(true).exactOptional() }).exactOptional(),
  blocked: z.literal(true).exactOptional(),
})

/** The program a job streams (docs/modes/run-v0.1.md#sender). */
export const SenderProgramSchema = z.object({
  lines: z.array(z.string().max(1000)).max(2_000_000),
  sections: z.array(z.object({ fromLine: z.number().int().min(1), label: z.string().max(500) })),
  /** DF978: a DFYOM program's tool changes, for the place each touches off. */
  toolChanges: z
    .array(
      z.object({
        line: z.number().int().min(1),
        n: z.number().int(),
        name: z.string().max(500),
        pauses: z.boolean(),
        place: TouchOffPlaceSchema.exactOptional(),
        /** DF1552: the level of its Z0 surface (mm, < 0). */
        level: Num.exactOptional(),
        /** DF1692: where the floor its spot is on starts to be cut. */
        floorLine: z.number().int().min(1).exactOptional(),
      }),
    )
    .exactOptional(),
  /** DF1692: its spots hold only at the X/Y zero it starts at. */
  zeroKept: z.literal(true).exactOptional(),
})

/** The program as the host gets it. */
export type HostProgram = z.output<typeof SenderProgramSchema>

export const RUN_PHASES = [
  'streaming',
  'held',
  'programPause',
  'toolChange',
  'headChange',
  'stopping',
  'done',
  'failed',
  'stopped',
] as const

/** Who held the machine (DF82, docs/modes/run.md#external-holds-df82): DFYOM's `!`, or not. */
export const HOLD_SOURCES = ['app', 'machine'] as const

export const ToolChangeSchema = z.object({
  n: z.number().int(),
  name: z.string().max(500),
  /** DF69: the Z reference surface and level when not the top face; `spot` where to touch off. */
  surface: z.string().max(500).exactOptional(),
  spot: z.string().max(100).exactOptional(),
  /** DF69: the surface's level (mm, setup frame, < 0) and the spot in work coordinates (mm). */
  level: Num.exactOptional(),
  at: z.tuple([Num, Num]).readonly().exactOptional(),
  /** DF945: the tool's stickout (mm), and whether a laser's focus counts from its tip. */
  stickout: Num.exactOptional(),
  exact: z.literal(true).exactOptional(),
  /** DF169: the machine Z (mm) the program rose to before the marker (G53, the tool-change position). */
  raisedTo: Num.exactOptional(),
  /** DF978: where to touch off on the stock top, when the plan knows it. */
  place: TouchOffPlaceSchema.exactOptional(),
  /** DF1692: its spot is on a floor this run has cut whole. */
  floor: z.literal(true).exactOptional(),
  /** DF1692: see `ToolChangeInfo.away` and `unsure`. */
  away: z.literal(true).exactOptional(),
  unsure: z.literal(true).exactOptional(),
})

/**
 * UXR4: at a tool change: whose Z zero the live one still is, while it was not set for the new
 * tool: `tool`, the last tool's; `start`, from before the job's first wait.
 * Doc: docs/modes/run.md#the-z-zero-after-a-tool-change-uxr4
 */
export const ZUnsetSchema = z.enum(['start', 'tool'])
export type ZUnset = z.output<typeof ZUnsetSchema>

/**
 * DF1217: the Z zero set for the new tool lies `by` mm above (below: negative) where the last
 * tool's zero and the two stickouts of the plan put it.
 */
export const ZeroOffSchema = z.object({ by: Num, than: z.string().max(500) })
export type ZeroOff = z.output<typeof ZeroOffSchema>

/** At a tool change: the Z zero not set for its tool is on another surface than it needs (DF1570). */
export const ZeroOtherSchema = z.object({
  /** Where it is (mm, setup frame, ≤ 0) and that surface's name; absent: not known. */
  level: z.number().finite().exactOptional(),
  surface: z.string().max(500).exactOptional(),
  needed: z.number().finite(),
  neededSurface: z.string().max(500),
  /** The tool of that zero is still in, so on a lower surface it is certainly wrong. */
  sameTool: z.literal(true).exactOptional(),
})
export type ZeroOther = Readonly<z.output<typeof ZeroOtherSchema>>

/** A tool as the dialogs name it: its name and stickout (mm). */
export const ZeroToolSchema = z.object({
  name: z.string().max(500),
  stickout: z.number().finite().exactOptional(),
})
export type ZeroTool = Readonly<z.output<typeof ZeroToolSchema>>

/**
 * The operator's word to go on with it: the two levels as shown (no `level`: not known), and
 * DF1628 the tool the zero was set with, when that is another one.
 */
export const ZeroAnywaySchema = z.object({
  level: z.number().optional(),
  needed: z.number().optional(),
  tool: z.string().max(500).optional(),
})
export type ZeroAnyway = Readonly<z.output<typeof ZeroAnywaySchema>>

/**
 * DF1216: per axis, how the program from a tool change on misses the travel or the marked area at
 * the live work zero (`zeroMisses`, docs/modes/run.md#the-travel-after-a-tool-change-df1216).
 */
export const ZeroMissesSchema = z
  .array(
    z.object({
      axis: z.enum(['x', 'y', 'z']),
      end: z.enum(['low', 'high', 'both']),
      /** Work coordinates, and how far past (mm). */
      at: Num,
      by: Num,
      workArea: z.literal(true).exactOptional(),
    }),
  )
  .max(3)

/** DF234 LZ3: the head change a run waits at (docs/modes/run-laser.md#the-marker). */
export const HeadWaitSchema = z.object({
  n: z.number().int(),
  to: z.enum(['spindle', 'laser']),
  name: z.string().max(200).exactOptional(),
  line: z.number().int(),
  /** The program ended in the laser head: the change back before the run ends. */
  end: z.literal(true).exactOptional(),
})
/**
 * How far it is: `confirm` (to the laser: waits for the operator, nothing written yet),
 * `switching` (the settings are being written and read back), `laser` (LZ4: laser mode confirmed,
 * the output off: the steps until Start laser), `power` (to the spindle: written back, waits for
 * the operator).
 */
export const HEAD_STAGES = ['confirm', 'switching', 'laser', 'power'] as const
/** DF234 LZ4: the steps before Start laser (docs/modes/run-laser.md#laser-steps). */
export const LASER_STEPS = ['frame', 'focus', 'focusHere', 'testFire', 'measure'] as const
export type LaserStep = (typeof LASER_STEPS)[number]
/** LZ5: the power (share of full) and feed (mm/min) of the Offset test's own test fire. */
export const LaserFireSchema = z.object({
  power: z.number().positive().max(1),
  feed: z.number().positive().max(1_000_000),
})
export type LaserFire = z.output<typeof LaserFireSchema>
/**
 * LZ5: what `measure` answers (docs/modes/run-laser-calibration.md#the-reference): the machine
 * positions at the run's start (the tool tip on the mark) and now (the beam on it), and whether a
 * test fire was made here.
 */
export const LaserReadingSchema = z.object({
  tip: Vec3Schema,
  beam: Vec3Schema,
  fired: z.boolean(),
})
export type LaserReading = z.output<typeof LaserReadingSchema>
/** The most steps of a laser move: up, across, down, and Frame's four sides. */
export const LASER_WAY_STEPS = 7
/** One absolute jog (MPos, mm) at mm/min. */
export const JogStepSchema = z.object({ to: Vec3Schema, feed: z.number().positive().max(1e6) })
/**
 * DF1230 LS2: where the machine stands after `laserMove`; absent: it does not rest in Idle.
 * `arrived` (LS3, with `floor`): every step was gone to its end.
 */
export const LaserMoveSchema = z.object({
  at: Vec3Schema.exactOptional(),
  arrived: z.literal(true).exactOptional(),
})
export type LaserMove = z.output<typeof LaserMoveSchema>
export const HeadChangeStatusSchema = HeadWaitSchema.extend({
  stage: z.enum(HEAD_STAGES),
  powerCheck: z.boolean(),
  settings: z.array(z.string().max(30)).max(3),
  /** In stage `laser`: which steps the program allows, the one running, the focus moved (mm). */
  steps: z
    .object({
      frame: z.boolean(),
      focus: z.boolean(),
      testFire: z.boolean(),
      /** LZ5: the run is a calibration test: no Focus here; Offset can measure. */
      test: z.enum(LASER_JOBS).exactOptional(),
      /** How far the tool sticks out (mm) for the focus height to be right, as the program says. */
      planned: z.object({ stickout: Num, tool: z.string() }).exactOptional(),
      running: z.enum(LASER_STEPS).exactOptional(),
      focusShift: Num.exactOptional(),
    })
    .exactOptional(),
})

export const RunSummarySchema = z.object({
  lines: z.number().int(),
  seconds: Num,
  elapsedSeconds: Num,
  toolChanges: z.number().int(),
  pauses: z.number().int(),
})

/** The kinds of connection (docs/modes/run-machine.md#connect). */
export const TARGET_KINDS = ['virtual', 'serial'] as const
export type TargetKind = (typeof TARGET_KINDS)[number]

/** A serial port as connected. */
export const PortSchema = z.object({
  path: z.string().min(1).max(500),
  baud: z.number().int().min(300).max(4_000_000),
})

/** `$I`'s `[OPT:]` (status.ts `BuildOptions`). */
export const BuildOptionsSchema = z.object({
  letters: z.string().max(64),
  blocks: z.number().int().positive().exactOptional(),
  rx: z.number().int().positive().exactOptional(),
})

export const ControllerInfoSchema = z.object({
  /** What the host connected to (reported by the host, never assumed by main). */
  target: z.enum(TARGET_KINDS),
  /** Serial connections: the port. */
  port: PortSchema.exactOptional(),
  version: z.string(),
  /** `$I`'s user string (`[VER:…:<label>]`), when set. */
  label: z.string().max(200).exactOptional(),
  /**
   * DF174: `$I`'s `[OPT:<letters>,<blocks>,<rx>]` (docs/architecture/grbl.md#build-options-df174);
   * absent when the controller printed none.
   */
  build: BuildOptionsSchema.exactOptional(),
  settings: z.record(z.string(), Num),
  workZero: Vec3Schema,
  /**
   * DF234 LZ3: the spindle's `$32`/`$30`/`$31` this connect wrote back after a laser run that
   * could not (`settings` are the ones read back).
   */
  headRestored: z.array(z.string().max(30)).max(3).exactOptional(),
  modes: z.array(z.string()).readonly(),
  homed: z.boolean(),
})
export type ConnectedInfo = z.output<typeof ControllerInfoSchema>

const AxisEndSchema = z.union([z.literal(1), z.literal(-1)])

/** What the host knows about the machine; main adds the connection and the job's start time. */
export const HostStatusSchema = z.object({
  /** GRBL's state as reported, e.g. `Hold:0`. */
  state: z.string().max(50),
  /**
   * While the state is `Hold`: `app` when DFYOM sent the feed hold, `machine` for a hold it did
   * not send (the controller's hold button or pin, DF82). Absent at an `M0` pause.
   */
  holdBy: z.enum(HOLD_SOURCES).exactOptional(),
  homed: z.boolean(),
  mpos: Vec3Schema,
  wpos: Vec3Schema,
  /** G54 in machine coordinates (mm). */
  workZero: Vec3Schema,
  /** mm/min. */
  feed: Num,
  spindle: Num,
  /**
   * RV1: the spindle's direction from the last `A:` (kept between reports, like `Ov`); absent =
   * off. Doc: docs/modes/run-machine.md#spindle-while-jogging-rv1
   */
  spindleDirection: z.enum(['cw', 'ccw']).exactOptional(),
  /**
   * RV1: the speed (rpm) the last `run.machine.spindle` turned the spindle on at, until `M5`, a
   * reset, an alarm or a run start.
   */
  manualSpindle: z.object({ rpm: Num }).exactOptional(),
  /**
   * Hardening DF243: the spindle stopped during a run's feed hold (`run.machine.holdSpindle`, GRBL's
   * spindle stop override `0x9E`): `stopped`, or `starting` while it spins up again before motion
   * resumes; absent otherwise (cleared once the state leaves `Hold`).
   * Doc: docs/modes/run.md#spindle-stop-during-a-feed-hold-df243
   */
  holdSpindle: z.enum(['stopped', 'starting']).exactOptional(),
  buffer: z.object({ blocks: z.number(), rx: z.number() }).exactOptional(),
  /** Feed, rapid, spindle overrides in % from the last `Ov` (docs/modes/run-machine.md#overrides-m6). */
  overrides: z.object({ feed: Num, rapid: Num, spindle: Num }).exactOptional(),
  /**
   * The last alarm until `$H` or `$X` clears it. `reset`: the controller was reset since, so a
   * critical alarm (1, 2) no longer blocks; GRBL waits locked for `$H` or `$X` (DF134,
   * docs/modes/run-machine.md#after-a-hard-limit-df134).
   */
  alarm: z
    .object({
      code: z.number().int(),
      text: z.string(),
      reset: z.literal(true).exactOptional(),
      /**
       * DF143: a hard limit (`ALARM:1`) raised during a jog outside a run: the jog's direction
       * per axis (−1, 0, +1), which "Unlock and back off" reverses
       * (docs/modes/run-machine.md#unlock-and-back-off-df143).
       */
      jog: z.tuple([JogSign, JogSign, JogSign]).readonly().exactOptional(),
    })
    .exactOptional(),
  /**
   * DF143: backed off a limit switch after a hard limit without homing: the position may be off by
   * lost steps. Jogging and Go to work; a run starts only after homing again.
   */
  positionUnverified: z.literal(true).exactOptional(),
  /**
   * DF134: the controller's input pins active in the last report (`Pn:`, e.g. `X` a limit switch
   * still pressed, `D` the safety door open); absent when none.
   */
  pins: z.string().max(16).exactOptional(),
  /**
   * DF173 G4/G8: which end (+1, −1) of its axis each pressed limit switch is at, when the evidence
   * says (homed near a travel end, or the jog that ran onto it); absent axes: unknown or released
   * (docs/modes/run-machine.md#after-a-hard-limit-df134).
   */
  switchEnds: z
    .object({
      X: AxisEndSchema.exactOptional(),
      Y: AxisEndSchema.exactOptional(),
      Z: AxisEndSchema.exactOptional(),
    })
    .exactOptional(),
  /**
   * DF173 G3: a work zero was set (or probed) in this connection since the position was last lost
   * and the machine is not homed since: before homing, Go to may use it in the work frame
   * (docs/modes/run.md#work-zero-across-sessions-df167).
   */
  workZeroSet: z.literal(true).exactOptional(),
  /**
   * DF1205: a `G92` or tool length offset (mm) active at the last `$#`; absent: none. A run, a work
   * zero and a probe are refused until it is cleared (docs/modes/run-machine.md#leftover-offsets-df1205).
   */
  workOffset: z
    .object({ g92: Vec3Schema.exactOptional(), toolLength: Vec3Schema.exactOptional() })
    .exactOptional(),
  /**
   * DF1205: a console line moves the machine or brings the spindle up; `jogCancel` is then its
   * controlled stop (docs/modes/run-console.md#alarm-hold-door).
   */
  console: z.literal(true).exactOptional(),
  /**
   * DF1205: modes and coolant a console line left (`G91`, `G20`, `G55`, `M8`); absent: none. The
   * modes go back before the app's next own move, zero or run
   * (docs/modes/run-console.md#leftovers).
   */
  leftModes: z.array(z.string().max(10)).max(12).exactOptional(),
  /**
   * DF173 G6: the controller homes one axis at a time (`$HX`, `$HY`, `$HZ`; `[OPT:]` letter `H`,
   * docs/architecture/grbl.md#build-options-df174).
   */
  singleAxisHoming: z.literal(true).exactOptional(),
  /**
   * DF173 G6: the axes homed one at a time since the position was last lost, while not all three
   * are (then `homed`), or while a hard limit left it unverified (all three again clear it).
   */
  homedAxes: z
    .array(z.enum(['X', 'Y', 'Z']))
    .max(3)
    .exactOptional(),
  /** `$32=1` (DF85): the spindle output drives a laser; no spindle speed override. */
  laserMode: z.literal(true).exactOptional(),
  lastMessage: z.string().max(500).exactOptional(),
  /** What the controller enforces, from its `$$` (docs/modes/run.md#machine-coordinates-and-the-homing-corner-df33). */
  envelope: z
    .object({
      travel: Vec3Schema,
      homingMask: z.number().int().min(0).max(7),
      pullOff: Num,
      softLimits: z.boolean(),
      /**
       * DF174: a HOMING_FORCE_SET_ORIGIN build (`[OPT:]` letter `Z`): MPos 0 after `$H`, an axis
       * homing to − spans `[0, travel]` (envelope.ts `travelRange`).
       */
      forcedOrigin: z.literal(true).exactOptional(),
      /**
       * v0.5 RV7: DFYOM's inner bound (MPos, the margin included) from the marked work area,
       * while homed; absent: the travel only (docs/modes/run.md#work-area-rv7).
       */
      workArea: z.object({ min: Vec3Schema, max: Vec3Schema }).exactOptional(),
    })
    .exactOptional(),
  timeScale: TimeScaleSchema,
  /**
   * Hardening DF221: Work area calibration is running: its step and axis
   * (docs/modes/run.md#work-area-calibration-df221).
   */
  calibration: z
    .object({
      step: z.enum(['settings', 'raise', 'home', 'far', 'back', 'restore']),
      axis: z.enum(['x', 'y', 'z']).exactOptional(),
    })
    .exactOptional(),
  /**
   * DF221: `$20`/`$21` lines this connection wrote back at its start because a calibration was
   * interrupted (main's pending restore), e.g. `$21=1`.
   */
  settingsRestored: z.array(z.string().max(20)).max(2).exactOptional(),
  /**
   * DF234 LZ3: the spindle's settings this connection wrote back outside a head change of the
   * program (after a stopped or failed run, or at its start), e.g. `$32=0`
   * (docs/modes/run-laser.md#the-restore).
   */
  headRestored: z.array(z.string().max(30)).max(3).exactOptional(),
  /**
   * Hardening DF233: settings writes on this connection; a window reads `$$` again when it changes
   * (docs/modes/run-grbl-settings.md#the-write).
   */
  settingsWrites: z.number().int().min(1).exactOptional(),
  /**
   * DF69: the level (mm, setup frame, < 0) of the surface the work zero Z was last set on during
   * a run (Set Z zero, Probe Z at a tool change); absent = the stock top
   * (docs/modes/z-reference.md#dfyom-run).
   */
  zeroLevel: Num.exactOptional(),
  /** DF1558: that surface's name as the program gave it (absent with `zeroLevel`: not known). */
  zeroSurface: z.string().max(500).exactOptional(),
  /**
   * DF1558: the last known Z zero was on a surface below the stock top, and G54 Z is another one
   * since (set outside DFYOM): neither the surface nor the stock top is known until Z zero is set
   * (docs/modes/z-reference.md#the-zero-level-over-connections-df1558).
   */
  zeroLevelUnknown: z.literal(true).exactOptional(),
  /**
   * Hardening DF172 R2: the tool setter reference of this connection: the setter height (mm,
   * setup frame), the plan setup it was measured in, when (epoch ms), why it is stale (host-side
   * reasons: G54 Z written otherwise, a failed Check; a plan run of another setup is compared by
   * the reader, `setterStale`), and the lowest setter contact (MPos Z) the seek bound counts from
   * (docs/modes/run-tool-setter-outline.md#agent-api).
   */
  toolSetter: z
    .object({
      height: Num,
      setupId: Id.exactOptional(),
      measuredAt: Num,
      stale: z.enum(SETTER_STALE_REASONS).exactOptional(),
      lowestContact: Num.exactOptional(),
    })
    .exactOptional(),
  /**
   * Hardening DF227 SM3: the simulated stock's summary on a virtual connection with a stock
   * (docs/modes/run-simulation.md#agent-api); never the map.
   */
  simulation: SimulationSummarySchema.exactOptional(),
  job: z
    .object({
      jobId: Id,
      phase: z.enum(RUN_PHASES),
      /** 1-based line being executed (last acknowledged + 1). */
      line: z.number().int(),
      /** DF84: lines written to the controller (docs/modes/run.md#gcode-panel-df84). */
      sent: z.number().int().exactOptional(),
      /** DF84: lines acknowledged when the last status report (its `Bf`, its position) arrived. */
      ackedAtReport: z.number().int().exactOptional(),
      /** DF129: GRBL's `Ln:` (the `N` number executing) in the last report, when it sends one. */
      reportedLine: z.number().int().exactOptional(),
      toolChange: ToolChangeSchema.exactOptional(),
      /** In `headChange`: which, how far, what it writes and whether a supply must be ticked off. */
      headChange: HeadChangeStatusSchema.exactOptional(),
      /** In `programPause`: which pause (1-based) `run.job.continue` ends. */
      pause: z.number().int().exactOptional(),
      /** DF1216: in `toolChange`: what the program does not reach from here at the live zero. */
      zeroMisses: ZeroMissesSchema.exactOptional(),
      /** UXR4, DF1217: in `toolChange`: Z not set for this tool, or set far from the expected. */
      zUnset: ZUnsetSchema.exactOptional(),
      zeroOff: ZeroOffSchema.exactOptional(),
      /** DF1570: with `zUnset`: the live zero is on another surface than this tool needs. */
      zeroOther: ZeroOtherSchema.exactOptional(),
      /** DF1628: … was set with this tool, another than the one waited for. */
      zeroTool: ZeroToolSchema.exactOptional(),
      elapsedSeconds: Num,
    })
    .exactOptional(),
})
export type HostStatus = z.output<typeof HostStatusSchema>

/** v0.5 RV11: the floor (MPos): the bed map's heights for the tool, the spoilboard plane. */
export const FloorSettingSchema = z.object({
  map: z
    .object({
      origin: z.tuple([Num, Num]).readonly(),
      spacing: z.tuple([z.number().positive().finite(), z.number().positive().finite()]).readonly(),
      cols: z.number().int().min(2).max(30),
      rows: z.number().int().min(2).max(30),
      z: z.array(Num).max(900).readonly(),
    })
    .refine((g) => g.z.length === g.cols * g.rows, 'one height per point')
    .exactOptional(),
  plane: Num.exactOptional(),
})

// ── main → host ───────────────────────────────────────────────────────────────────────────

/** DF221: where an axis's stop switches close (MPos, mm). */
const SwitchEndsSchema = z.object({ min: Num.exactOptional(), max: Num.exactOptional() })

export const VirtualTargetSchema = z.object({
  kind: z.literal('virtual'),
  /** GRBL settings by number (`machineSettings(machine)`). */
  settings: z.record(z.string().regex(/^\d+$/), Num),
  /** `$22`: start in Alarm and require `$H`. */
  homing: z.boolean(),
  timeScale: TimeScaleSchema,
  /** Identity of the machine copy emulated (decision 6); a job must name the same. */
  machineKey: z.string().max(200),
  /** MPos at power-up (the virtual machine's physical position; grbl.md#homing-and-machine-coordinates). */
  position: Vec3Schema.exactOptional(),
  /**
   * DF129: G54 at power-up, as GRBL's EEPROM kept it: the virtual machine reconnected after a
   * simulated lost connection (docs/modes/run-recovery.md#implementation-rc4).
   */
  workZero: Vec3Schema.exactOptional(),
  /** Home at `max` speed, then set G54 to this MPos (docs/modes/run-v0.1.md decision 7). */
  prepare: z.object({ workZero: Vec3Schema }).exactOptional(),
  /**
   * v0.5 RV8 test seam: the emulator's homing scatter (mm, full width per axis) and its seed
   * (docs/architecture/grbl.md#homing-scatter-and-lost-steps-rv8).
   */
  homingScatter: z
    .object({
      x: z.number().min(0).max(5).exactOptional(),
      y: z.number().min(0).max(5).exactOptional(),
      z: z.number().min(0).max(5).exactOptional(),
      seed: z.number().int().exactOptional(),
    })
    .exactOptional(),
  /**
   * DF174 test seam: the build the virtual machine reports and behaves as (`$I`'s `[OPT:]`;
   * docs/architecture/grbl.md#build-options-df174); absent: `V,15,128`.
   */
  build: BuildOptionsSchema.exactOptional(),
  /**
   * Hardening DF221: the virtual machine's stop switches (MPos, mm): `travelEnds` puts them just
   * outside the travel (X and Y both ends, Z its top; docs/modes/run.md#work-area-calibration-df221),
   * or at given positions (tests); absent: none.
   */
  limitSwitches: z
    .union([
      z.literal('travelEnds'),
      z.object({
        x: SwitchEndsSchema.exactOptional(),
        y: SwitchEndsSchema.exactOptional(),
        z: SwitchEndsSchema.exactOptional(),
      }),
    ])
    .exactOptional(),
  /**
   * Hardening DF227 SM3: the stock the virtual operator lays and the motion cuts, its pose, cell
   * and the program's tools (docs/modes/run-simulation.md#implementation-sm3); absent: no stock.
   */
  simulation: SimulationSetupSchema.exactOptional(),
  /**
   * Hardening DF342: auto-reconnect after a lost connection: the host's simulated stock from the
   * lost connection is kept (its cuts, pose, practice errors and findings), not laid again from
   * `simulation` (docs/modes/run-simulation.md#a-lost-connection-keeps-the-stock-df342).
   */
  keepSimulation: z.literal(true).exactOptional(),
})
export type VirtualTarget = z.output<typeof VirtualTargetSchema>

/** A real controller on a serial port (docs/modes/run-machine.md#connect). */
export const SerialTargetSchema = z.object({
  kind: z.literal('serial'),
  path: PortSchema.shape.path,
  baud: PortSchema.shape.baud,
  /** Identity of the machine copy the controller is checked against (decision 6). */
  machineKey: z.string().max(200),
})
export type SerialTarget = z.output<typeof SerialTargetSchema>

export const ConnectTargetSchema = z.discriminatedUnion('kind', [
  VirtualTargetSchema,
  SerialTargetSchema,
])
export type ConnectTarget = z.output<typeof ConnectTargetSchema>

export const AXES = ['x', 'y', 'z'] as const

/** Feed and spindle override steps; rapids take `100`/`50`/`25` (docs/modes/run-machine.md#overrides-m6). */
export const OVERRIDE_STEPS = ['reset', '+10', '-10', '+1', '-1'] as const
export const RAPID_OVERRIDES = ['100', '50', '25'] as const
export type OverrideStep = (typeof OVERRIDE_STEPS)[number]
export type RapidOverride = (typeof RAPID_OVERRIDES)[number]

/**
 * Probe Z defaults (docs/modes/run-machine.md#probing-and-re-zero-m4), mm and mm/min. Two stages
 * (DF170): the seek at `feed` down to the bottom of the Z travel while homed (else `maxTravel`),
 * back off `backOff`, the slow probe at `slowFeed` (docs/modes/run-probing.md#probe-z-from-any-height-df170).
 */
export const PROBE_DEFAULTS = {
  maxTravel: 25,
  feed: 150,
  slowFeed: 25,
  backOff: 2,
  retract: 2,
} as const

/** DF134: the virtual machine's inputs that can be simulated (limit switches, the safety door). */
export const SIMULATED_INPUTS = ['x', 'y', 'z', 'door', 'probe'] as const
export type SimulatedInput = (typeof SIMULATED_INPUTS)[number]

const Mm = z.number().min(0).max(1000)
const PositiveMm = z.number().positive().max(1000)
const Feed = z.number().positive().max(10_000)
const Side = z.union([z.literal(-1), z.literal(1)])

/** v0.5 RV4: a probing routine (docs/modes/run-probing.md#xy-probing-rv4). */
export const ProbeRoutineSchema = z.discriminatedUnion('cycle', [
  z.object({ cycle: z.literal('edge'), axis: z.enum(['x', 'y']), side: Side }),
  z.object({ cycle: z.literal('corner'), corner: z.tuple([Side, Side]).readonly() }),
  z.object({
    cycle: z.literal('centre'),
    feature: z.enum(['hole', 'boss']),
    diameter: PositiveMm,
  }),
])

/** v0.5 RV4: what probes (docs/modes/run-probing.md#probe-settings-rv4). */
export const ProbeGeometrySchema = z.object({
  kind: z.enum(PROBE_KINDS),
  tipDiameter: z.number().min(0).max(100),
  plateThickness: PositiveMm.exactOptional(),
  wallOffset: z.tuple([Mm, Mm]).readonly().exactOptional(),
})

/** v0.5 RV5: the virtual machine's stock (MPos box, rotated by `angle`° about its min corner). */
export const VirtualStockSchema = z.object({
  min: Vec3Schema,
  max: Vec3Schema,
  angle: z.number().min(-45).max(45).exactOptional(),
})

/** v0.5 RV7: one axis's work area marks (MPos, mm). */
const AxisMarksSchema = z.object({ min: Num.exactOptional(), max: Num.exactOptional() })

/** v0.5 RV7: the work area marks and margin (docs/modes/run.md#work-area-rv7). */
export const WorkAreaSettingSchema = z.object({
  marks: z.object({
    x: AxisMarksSchema.exactOptional(),
    y: AxisMarksSchema.exactOptional(),
    z: AxisMarksSchema.exactOptional(),
  }),
  margin: z.number().min(0).max(1000),
})

export const MachineActionSchema = z.discriminatedUnion('kind', [
  /**
   * `$H`. `force` (DF173 G4, the advanced user's "Home anyway"): also with a limit switch pressed
   * whose end is not known to be the homing end.
   */
  z.object({
    kind: z.literal('home'),
    force: z.boolean().exactOptional(),
    /** DF173 G6: one axis (`$HX`…), on a controller built with `H`. */
    axis: z.enum(['X', 'Y', 'Z']).exactOptional(),
  }),
  z.object({ kind: z.literal('unlock') }),
  /**
   * DF173 G2: "Reset and unlock": a reset (`0x18`) while a hard or soft limit alarm is still
   * critical, waiting for the controller's restart, then `$X` (docs/modes/run-machine.md#after-a-hard-limit-df134).
   */
  z.object({ kind: z.literal('resetUnlock') }),
  z.object({
    kind: z.literal('jog'),
    /** Machine coordinates (mm) or a relative move (mm); exactly one. */
    to: Vec3Schema.exactOptional(),
    by: Vec3Schema.exactOptional(),
    /** DF1479: with `to`: only these axes are commanded; the others stay (their `to` is not read). */
    axes: z
      .array(z.enum(['x', 'y', 'z']))
      .min(1)
      .max(3)
      .readonly()
      .exactOptional(),
    /** mm/min. */
    feed: z.number().positive().max(1e6),
    /** Hold to jog: to the travel edge in the direction of `by` (one axis), until a jog cancel. */
    continuous: z.boolean().exactOptional(),
    /** DF1514: a window's held jog: sent, and going on, only while this lease lives. */
    lease: Id.exactOptional(),
  }),
  /**
   * `release`: the end of a held jog (let go, its button disabled, the window left, its lease
   * over), not a stop someone asked for: a start does not count it (DF1731).
   */
  z.object({ kind: z.literal('jogCancel'), release: z.literal(true).exactOptional() }),
  /**
   * DF1230 LS2: the beam over the spindle's place, or back (docs/modes/run-laser.md#over-the-point):
   * jogs in spindle mode with the output proven off, never down; answers `LaserMoveSchema` once the
   * machine stands. `from`: where the steps were planned from; elsewhere they are refused.
   * `floor` (LS3, #frame-and-focus-check-before-a-run): the steps of Frame, or with `focusZ` of Focus
   * check: how low they may come, in work Z at `workZero` (machine).
   */
  z.object({
    kind: z.literal('laserMove'),
    from: Vec3Schema,
    steps: z.array(JogStepSchema).min(1).max(LASER_WAY_STEPS).readonly(),
    floor: z
      .object({ workZero: Vec3Schema, travelZ: Num, focusZ: Num.exactOptional() })
      .exactOptional(),
  }),
  z.object({
    kind: z.literal('setWorkZero'),
    axes: z.array(z.enum(AXES)).min(1).max(3).readonly(),
    /** WPos the current position gets (mm); default 0 on each axis. */
    values: Vec3Schema.exactOptional(),
  }),
  /** DF1205: `G92.1` and `G49`: when Idle, or at a tool-change wait. */
  z.object({ kind: z.literal('clearWorkOffset') }),
  /**
   * DF1205: one line of the Console, classified, checked and sent by the host
   * (docs/modes/run-console.md#in-the-host). `effects`: what the operator confirmed; `by`: for the log.
   */
  z.object({
    kind: z.literal('console'),
    line: z.string().max(CONSOLE_TEXT_MAX),
    effects: ConsoleEffectsSchema.exactOptional(),
    /** Absent: the spindle is switched by hand, and `M3`/`M4` are refused. */
    spindle: SpindleLimitsSchema.exactOptional(),
    by: z.string().max(200).exactOptional(),
  }),
  z.object({ kind: z.literal('reset') }),
  /**
   * DF129, Q173: the virtual machine's cable is pulled (virtual only): the connection is lost as a
   * real one is, for practising recovery (docs/modes/run-recovery.md#implementation-rc4).
   */
  z.object({ kind: z.literal('simulateLostConnection') }),
  /**
   * DF134: one of the virtual machine's inputs pressed or released (virtual only): a limit switch
   * (`x`/`y`/`z`, a hard limit with `$21=1`), the safety door, or (DF143) the probe input (the
   * plate touched to the bit: the probe check), for practising the alarm flow
   * (docs/modes/run-machine.md#after-a-hard-limit-df134).
   */
  z.object({
    kind: z.literal('simulateInput'),
    input: z.enum(SIMULATED_INPUTS),
    pressed: z.boolean(),
  }),
  /**
   * DF129 RC5 (Q171): the machine lost power while the controller stayed on USB power: the
   * connection forgets that it is homed (GRBL cannot know); not during a job.
   */
  z.object({ kind: z.literal('forgetHoming') }),
  /**
   * DF143: after a hard limit raised during a jog (never during a run): a reset if the alarm is
   * still critical, `$X`, then a slow jog of `distance` mm off the switch, against the last jog
   * (docs/modes/run-machine.md#unlock-and-back-off-df143).
   */
  z.object({
    kind: z.literal('backOff'),
    distance: z.number().min(0.1).max(20),
    feed: z.number().positive().max(5000),
  }),
  /**
   * Feed hold (`!`) of a manual cycle (Probe Z, hardening DF82); answers once the controller
   * reports `Hold:0`. A run holds through `job.pause` (jobControl). Not during homing.
   */
  z.object({ kind: z.literal('feedHold') }),
  /** Cycle start (`~`) after `feedHold`. */
  z.object({ kind: z.literal('cycleStart') }),
  /**
   * Z touch plate (M4): G38.2 down (seek, then slow, DF170), G54 Z at the contact minus the
   * plate, retract. `maxTravel` absent: down to the bottom of the Z travel while homed, else
   * `PROBE_DEFAULTS.maxTravel`; `slowFeed` absent: `PROBE_DEFAULTS.slowFeed`.
   */
  z.object({
    kind: z.literal('probeZ'),
    plateThickness: z.number().positive().max(100),
    maxTravel: z.number().positive().max(1000).optional(),
    feed: z.number().positive().max(10_000),
    slowFeed: z.number().positive().max(10_000).optional(),
    retract: z.number().min(0).max(100),
    /** DF1692: only if the tool stands there (work X/Y, mm), by a report asked for now (`atSpot`). */
    at: z.tuple([z.number(), z.number()]).readonly().exactOptional(),
  }),
  /**
   * Hardening DF172 R2: the tool setter (docs/modes/run-tool-setter-outline.md#flows): a Z probe
   * at the setter `spot` (MPos X/Y; refused more than 0.5 mm off it, `notAtSetter`), homed, Idle
   * or at a tool change, down at most to the setter bound (RQ4). `measure` keeps the setter height,
   * `check` compares it with the kept one (refreshed within 0.05 mm, else stale), `rezero` writes
   * G54 Z from it at the run's reference level, `clear` forgets it (no motion). `setupId`: the
   * plan run's setup, if any. TS3: `restore` takes the reference main kept (`kept`, RQ5 (a)) when
   * the connection has none and G54 Z is the one it agreed with (no motion).
   */
  z.object({
    kind: z.literal('probeSetter'),
    step: z.enum(['measure', 'check', 'rezero', 'clear', 'restore']),
    spot: z.tuple([Num, Num]).readonly(),
    setupId: Id.exactOptional(),
    kept: KeptSetterSchema.exactOptional(),
    feed: Feed,
    slowFeed: Feed,
    retract: z.number().min(0).max(100),
  }),
  /**
   * v0.5 RV4: an edge, corner or centre probing routine from here (docs/modes/run-probing.md);
   * writes nothing. `plateSize`: the corner plate's size (the virtual machine lays it).
   */
  z.object({
    kind: z.literal('probeRoutine'),
    routine: ProbeRoutineSchema,
    probe: ProbeGeometrySchema,
    reach: PositiveMm,
    zDistance: PositiveMm,
    depth: PositiveMm,
    clearance: PositiveMm,
    fastFeed: Feed,
    slowFeed: Feed,
    moveFeed: Feed,
    plateSize: PositiveMm.exactOptional(),
  }),
  /**
   * v0.5 RV8: one probe of a fixed target from its start `at` (MPos), from the machine top after a
   * homing (docs/modes/run-machine.md#homing-repeatability-rv8); writes nothing. Homed, Idle, no
   * run. The virtual machine lays the target under `at` (a Z plate, else a corner plate).
   */
  z.object({
    kind: z.literal('targetProbe'),
    at: Vec3Schema,
    probe: ProbeGeometrySchema,
    corner: z.tuple([Side, Side]).readonly(),
    zDistance: PositiveMm,
    reach: PositiveMm,
    depth: PositiveMm,
    clearance: PositiveMm,
    fastFeed: Feed,
    slowFeed: Feed,
    moveFeed: Feed,
    travelFeed: Feed,
    plateSize: PositiveMm.exactOptional(),
  }),
  /**
   * v0.5 RV10: one point of a stock surface map (docs/modes/run-surface.md#probing-a-map): up to
   * `travelZ` (MPos) along Z, across to `at` (MPos X/Y) with `G38.3`, `G38.2` down at most
   * `zDistance`, retract; writes nothing. The virtual machine lays a tilted surface on the stock top.
   */
  z.object({
    kind: z.literal('surfacePoint'),
    at: z.tuple([Num, Num]).readonly(),
    travelZ: Num,
    zDistance: PositiveMm,
    retract: PositiveMm,
    fastFeed: Feed,
    slowFeed: Feed,
    moveFeed: Feed,
    /** v0.5 RV11: a bed map point: the floor leaves the old bed map out; virtual: the warped bed. */
    bed: z.literal(true).exactOptional(),
  }),
  /**
   * v0.5 RV5 (virtual only): the stock the virtual operator laid (`stock` absent: the one laid before); with
   * `touch` it closes the probe input whenever the tool touches it (the touch-off's readout).
   */
  z.object({
    kind: z.literal('virtualStock'),
    stock: VirtualStockSchema.exactOptional(),
    touch: z.boolean(),
    /** mm: the bit's Ø for the touch readout (a cylinder); absent: a point. */
    toolDiameter: z.number().nonnegative().exactOptional(),
  }),
  /**
   * Hardening DF227 SM4 (a simulation only): the Simulation tab's Reset stock (`reset`: raw,
   * findings cleared), its quality preset (`preset`: a new grid, raw), or a window's full snapshot
   * of the tiles (`snapshot`, docs/modes/run-simulation.md#implementation-sm4). Moves nothing.
   */
  z.object({
    kind: z.literal('simStock'),
    reset: z.literal(true).exactOptional(),
    preset: z.enum(SIM_PRESET_NAMES as [SimPreset, ...SimPreset[]]).exactOptional(),
    snapshot: z.literal(true).exactOptional(),
    /**
     * DF227 SM6: a setup change lays the stock for `lay`'s setup (turned, placed or pushed; a
     * setup laid already: nothing), or the operator turned it over by hand (`turn`, a side setup);
     * refused during a run (docs/modes/run-simulation.md#implementation-sm6).
     */
    lay: SimulationLayoutSchema.exactOptional(),
    /**
     * STQ10: a setup change lays a tilted setup's stock on its fixture (the cut stock carried into
     * the truth; a setup laid already: nothing); refused during a run
     * (docs/architecture/stock-model.md#tilted-playback-and-run-live-stq10).
     */
    layTilted: TiltedLayoutSchema.exactOptional(),
    turn: z.enum(SIM_TURNS).exactOptional(),
    /**
     * DF227 SM7: answers a copy of the whole column map (`SimStockMap`) for the compare with the
     * design; moves and changes nothing (docs/modes/run-simulation.md#implementation-sm7).
     */
    map: z.literal(true).exactOptional(),
    /**
     * DF227 SM8: practice errors on (from the seed) or off (`false`): the stock laid again with a
     * new error or exactly; "Lay stock at work zero" (`layAtZero`); the start state (`start`: the
     * column heights as cut so far on this grid, or `false`: raw), laid at once. Refused during a
     * run (docs/modes/run-simulation.md#implementation-sm8).
     */
    practice: z.union([SimPracticeSchema, z.literal(false)]).exactOptional(),
    layAtZero: z.literal(true).exactOptional(),
    start: z
      .union([
        z.object({ top: z.instanceof(Float32Array), under: z.instanceof(Float32Array) }),
        z.literal(false),
      ])
      .exactOptional(),
  }),
  /**
   * RV1: the spindle from Run (docs/modes/run-machine.md#spindle-while-jogging-rv1): on at `rpm`
   * (Idle only; in a jog a speed change through the spindle override), or off (a jog is
   * cancelled first: `M5` is never sent in Jog). `dwellSeconds`: the spin-up dwell from off.
   */
  z.object({
    kind: z.literal('spindle'),
    on: z.boolean(),
    rpm: z.number().positive().max(1e6).exactOptional(),
    dwellSeconds: z.number().min(0).max(60).exactOptional(),
  }),
  /**
   * Hardening DF243: during a run's feed hold (`Hold:0`) the spindle off (`stop`, `0x9E`) or on
   * again (`0x9E`, then the spin-up wait); `job.resume` restores a stopped spindle first.
   * Doc: docs/modes/run.md#spindle-stop-during-a-feed-hold-df243
   */
  z.object({ kind: z.literal('holdSpindle'), stop: z.boolean() }),
  /**
   * v0.5 RV7: the connection's work area (absent: none); jogs, probing and the status's
   * `envelope.workArea` follow it while homed. Moves nothing.
   */
  z.object({ kind: z.literal('workArea'), area: WorkAreaSettingSchema.exactOptional() }),
  /**
   * DF1558: what the app kept of this machine's Z zero from earlier connections, the newest first
   * (one record a copy of the app, DF1571), and whether records were lost; the host compares them
   * with the live G54 Z (`zeroLevelFrom`). Moves nothing.
   */
  z.object({
    kind: z.literal('keptZeroLevel'),
    records: z.array(
      z.object({
        workZeroZ: Num,
        level: Num,
        surface: z.string().max(500).exactOptional(),
      }),
    ),
    lost: z.boolean(),
  }),
  /**
   * Hardening DF221: Work area calibration: `$20=0` `$21=0`, the seek between the stop switches of
   * each axis, the settings back (docs/modes/run.md#work-area-calibration-df221). Homed, Idle, no
   * run; other machine actions but Stop, jog cancel and `workAreaCalibrateStop` wait meanwhile.
   */
  z.object({
    kind: z.literal('workAreaCalibrate'),
    axes: z.array(z.enum(AXES)).min(1).max(3).readonly(),
    /** DF267: the library machine's travel (mm, X Y Z), the seek's second estimate. */
    libraryTravel: z.tuple([z.number(), z.number(), z.number()]).readonly().optional(),
  }),
  /** DF221: the dialog's "Stop calibration": a jog cancel; the calibration ends, settings back. */
  z.object({ kind: z.literal('workAreaCalibrateStop') }),
  /**
   * DF221: writes `$20`/`$21` back after a calibration the connection lost (main's pending restore);
   * Idle or Alarm, no run. Only these two settings.
   */
  z.object({
    kind: z.literal('restoreSettings'),
    settings: z.object({
      '20': z.number().int().min(0).max(1).exactOptional(),
      '21': z.number().int().min(0).max(1).exactOptional(),
    }),
  }),
  /**
   * DF234 LZ3: the spindle's `$30`/`$31`/`$32` written back and read back (main's record of an
   * interrupted laser run); Idle or Alarm, no job. Answers the lines (docs/modes/run-laser.md#the-restore).
   */
  z.object({ kind: z.literal('restoreHead'), settings: HeadSettingsSchema }),
  /**
   * Hardening DF233: settings written `$N=v` one by one, then `$$` read back
   * (docs/modes/run-grbl-settings.md#the-write); Idle or Alarm, no job. Answers a
   * `SettingsWriteOutcome`.
   */
  z.object({
    kind: z.literal('writeSettings'),
    changes: z.array(SettingChangeSchema).min(1).max(SETTINGS_WRITE_MAX).readonly(),
  }),
  /**
   * v0.5 RV11: the connection's floor (absent: none): every probe cycle stays 1 mm above it while
   * homed (docs/modes/run-surface.md#uses). Moves nothing.
   */
  z.object({ kind: z.literal('floor'), floor: FloorSettingSchema.exactOptional() }),
  /** Overrides (M6): one real-time byte. `rapid` takes a percentage, the others a step. */
  z.object({
    kind: z.literal('override'),
    which: z.enum(['feed', 'spindle', 'rapid']),
    action: z.enum([...OVERRIDE_STEPS, ...RAPID_OVERRIDES]),
  }),
  /** DF85: feed or spindle to a target percent; the host sends the steps and reads `Ov` back. */
  z.object({
    kind: z.literal('overrideTo'),
    which: z.enum(['feed', 'spindle']),
    percent: z.number().int(),
  }),
])
export type MachineAction = z.output<typeof MachineActionSchema>

export const JOB_CONTROLS = ['hold', 'resume', 'continue', 'stop'] as const
export type JobControlAction = (typeof JOB_CONTROLS)[number]

export const InitMessage = z.object({
  type: z.literal('init'),
  protocol: z.number().int(),
  logLevel: z.enum(LOG_LEVELS),
})

const request = <K extends string, T extends z.ZodRawShape>(type: K, shape: T) =>
  z.object({ type: z.literal(type), requestId: Id, ...shape })

export const MainMessage = z.discriminatedUnion('type', [
  InitMessage,
  request('connect', { target: ConnectTargetSchema }),
  /** The serial ports the OS reports (docs/modes/run-machine.md#ports-and-the-port-picker). */
  request('listPorts', {}),
  request('disconnect', {}),
  request('machine', { action: MachineActionSchema }),
  request('jobStart', {
    jobId: Id,
    program: SenderProgramSchema,
    /** What main checked the program against; the host re-checks it before streaming. */
    expect: z.object({
      workZero: Vec3Schema,
      machineKey: z.string().max(200),
      target: z.enum(TARGET_KINDS),
    }),
    /** DF1628: the Z zero was set with this tool, another than the program's first (main knows). */
    zeroTool: ZeroToolSchema.exactOptional(),
    /**
     * DF1633: the tool the Z zero was set with, while that zero is of the stock this run cuts: what
     * a zero set at its first wait is measured against.
     */
    zeroFrom: ZeroToolSchema.exactOptional(),
    /** DF234 LZ3: the machine's laser; a program with head changes needs it. */
    laser: RunLaserSchema.exactOptional(),
    /** DF234 LZ4: the safety list was ticked for this run; a real laser run needs it. */
    laserSafety: z.boolean().exactOptional(),
    /** DF234 LZ5: the program is this calibration test (docs/modes/run-laser-calibration.md). */
    laserTest: z.enum(LASER_JOBS).exactOptional(),
  }),
  /**
   * DF1731: the answer to `jobReady`: whether the checked program may begin. In the channel behind
   * every stop asked for before it (docs/modes/run.md#stopped-before-its-first-line-df1731).
   */
  request('jobGo', { jobId: Id, go: z.boolean() }),
  /** DF234 LZ4: a step before Start laser; Frame and Focus check answer once they move. */
  request('laserStep', {
    jobId: Id,
    n: z.number().int(),
    step: z.enum(LASER_STEPS),
    fire: LaserFireSchema.exactOptional(),
  }),
  request('jobControl', {
    jobId: Id,
    action: z.enum(JOB_CONTROLS),
    /** `continue`: the wait it ends (a retried continue never skips the next one). */
    expect: z
      .object({
        toolChange: z.number().int().exactOptional(),
        pause: z.number().int().exactOptional(),
        headChange: z.number().int().exactOptional(),
        /** DF234 LZ3: the operator ticked the other device's supply off. */
        powerOff: z.boolean().exactOptional(),
        /** DF234 LZ4: Start laser; on the virtual machine also the switch before it. */
        start: z.boolean().exactOptional(),
        /** The wait's program line: a tool number comes back in a program (DF149). */
        line: z.number().int().exactOptional(),
        /** UXR4: the live Z zero is already right for the tool at this tool change. */
        zIsRight: z.boolean().exactOptional(),
        /** DF1570: … though it is on another surface than this tool needs, as named here. */
        zAnyway: ZeroAnywaySchema.exactOptional(),
        /** DF1570: the tool asked for was in before the wait (only main knows). */
        sameTool: z.literal(true).exactOptional(),
        /** AP2: an air pass goes on with the tool and the Z zero of the last one. */
        keptTool: z.literal(true).exactOptional(),
      })
      .exactOptional(),
    /**
     * DF234 LZ3: the spindle's settings as main has just recorded them: the host switches to the
     * laser only when they are the controller's own.
     */
    recorded: HeadSettingsSchema.exactOptional(),
  }),
  request('timeScale', { scale: TimeScaleSchema }),
  /**
   * DF1514: a window's held jog lives on (`jog-leases.ts`); answers whether the lease still does
   * (docs/modes/run-machine.md#a-hold-is-leased-df1514).
   */
  request('jogLease', { lease: Id, step: z.enum(['start', 'renew', 'end']) }),
])
export type MainMessage = z.output<typeof MainMessage>
export type MainRequest = Exclude<MainMessage, { type: 'init' }>

// ── host → main ───────────────────────────────────────────────────────────────────────────

export const EVENT_KINDS = ['alarm', 'error', 'message', 'reset', 'connectionLost'] as const

export const HostMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), protocol: z.number().int() }),
  z.object({ type: z.literal('reply'), requestId: Id, result: ResultWireSchema }),
  z.object({ type: z.literal('status'), status: HostStatusSchema }),
  z.object({
    type: z.literal('progress'),
    jobId: Id,
    done: z.number().int(),
    total: z.number().int(),
    label: z.string().max(500),
  }),
  z.object({
    type: z.literal('phase'),
    jobId: Id,
    phase: z.enum(RUN_PHASES),
    /** In `held`: who held the run (`machine`: the hold button or the safety door, DF82). */
    heldBy: z.enum(HOLD_SOURCES).exactOptional(),
    toolChange: ToolChangeSchema.exactOptional(),
    headChange: HeadWaitSchema.exactOptional(),
    message: z.string().max(500).exactOptional(),
  }),
  /**
   * DF234 LZ3: `$$` as read back after a head switch or a restore: with the spindle's values in
   * it main forgets its record.
   */
  z.object({
    type: z.literal('headSettings'),
    settings: z.record(z.string(), Num),
  }),
  /** DF1731: the program of a start is taken and checked; nothing is sent before `jobGo`. */
  z.object({ type: z.literal('jobReady'), jobId: Id }),
  z.object({ type: z.literal('jobEnd'), jobId: Id, result: ResultWireSchema }),
  /** Hardening DF227 SM4: the simulated stock's changed tiles (docs/modes/run-simulation.md#where-it-runs). */
  z.object({ type: z.literal('simTiles'), tiles: SimTilesSchema }),
  z.object({ type: z.literal('line'), line: AppLineSchema }),
  z.object({
    type: z.literal('event'),
    kind: z.enum(EVENT_KINDS),
    data: z.record(z.string(), z.unknown()),
  }),
  z.object({ type: z.literal('log'), batch: z.array(z.unknown()) }),
])
export type HostMessage = z.output<typeof HostMessage>

export const PortListSchema = z.array(SerialPortInfoSchema)
