/**
 * The machine port of the command layer (`ctx.services.machine`) and the run status that main
 * mirrors for queries, the UI and agents. Implemented by `MachineClient` (host/client.ts).
 * Doc: docs/modes/run-v0.1.md#commands-and-queries, #status
 */
import type { AirPassWait } from './air-pass-file'
import { z } from 'zod'
import type { AppResult, AsyncAppResult } from '../../shared/result'
import type { TimeScale } from './clock'
import type { Vec3 } from '../toolpath/model'
import type { RunSummary, SenderProgram } from './grbl/sender'
import type { BuildInfo } from './grbl/status'
import type { SerialPortInfo } from './serial'
import {
  HostStatusSchema,
  KeptSetterSchema,
  PortSchema,
  TARGET_KINDS,
  RUN_PHASES,
  HOLD_SOURCES,
  TimeScaleSchema,
  HeadChangeStatusSchema,
  ToolChangeSchema,
  ZeroMissesSchema,
  ZeroOffSchema,
  ZeroOtherSchema,
  ZeroToolSchema,
  ZUnsetSchema,
  type ConnectedInfo,
  type ZeroAnyway,
  type JobControlAction,
  type ConnectTarget,
  type MachineAction,
  type TargetKind,
  type LaserFire,
  type LaserReading,
  type LaserStep,
} from './host/protocol'

import { AlignmentStepSchema, type AlignmentStep } from './alignment'
import { RECONNECT_PHASES } from './host/reconnect'
import { InterruptionSchema, type RunOrigin } from './interruption'
import type { MachineValuesDTO } from '../library/machine.dto'
import type { LaserJobKind } from './laser-switch'
import type { ConnectProfile } from './live-machine'
import type { RunOperation } from './operations'
import type { OperationCutEdges } from '../plan/cut-edges'
import type { OperationFeature } from './places'
import type { CutLedger } from './cut-ledger'
import { OperationRecordSchema, type StartCuts } from './operation-record'
import { SpindleToolSchema, ToolInSpindleSchema } from './spindle-tool'
import { ZConfirmedSchema, type ZConfirmAsk } from './z-confirmed'

export const CONNECTION_STATES = ['closed', 'connecting', 'open'] as const

/**
 * The plan and setup a run job machines (hardening M7,
 * docs/modes/run-machine.md#run-status-and-the-zero-to-set-m7).
 */
export const RunPlanSchema = z.object({
  planId: z.string(),
  planName: z.string(),
  setupId: z.string(),
  setupName: z.string(),
  /** 1-based number of the setup in machining order, and the plan's setup count. */
  setup: z.number().int(),
  setups: z.number().int(),
})
export type RunPlan = z.output<typeof RunPlanSchema>

/** DF93: the external gCode file a run job streams: its name and absolute path. */
export const RunFileSchema = z.object({ name: z.string(), path: z.string() })
export type RunFile = z.output<typeof RunFileSchema>

/**
 * How the last run job ended (hardening M5, docs/modes/run-machine.md#section-resume-m5): a plan
 * run's always; a file run's only when interrupted (DF129 RC5, `file` instead of the plan).
 */
/** DF248: one level of the run card (`LevelNow`, core/run/places.ts). */
const LevelSchema = z.object({
  label: z.string(),
  progress: z.number(),
  secondsLeft: z.number(),
  n: z.number().int().exactOptional(),
  count: z.number().int().exactOptional(),
})

export const LastRunSchema = z.object({
  jobId: z.string(),
  /** A plan run's plan and setup. */
  planId: z.string().exactOptional(),
  setupId: z.string().exactOptional(),
  /** DF129 RC5: an interrupted file run's file. */
  file: RunFileSchema.exactOptional(),
  outcome: z.enum(['done', 'stopped', 'failed']),
  /** The earliest operation GRBL may still have been executing when the run ended. */
  planOperationId: z.string().exactOptional(),
  /**
   * Plan workbench PW7: the first pass of the section it was in, when that operation is cut in
   * sections (its passes apart in the pass order): "Resume from…" starts there.
   */
  passId: z.string().exactOptional(),
  /**
   * DF85: `planHash` of the plan and setup as the run exported them, and the operations the run
   * had in machining order; a resume compares them with the plan as it is now
   * (docs/modes/run-machine.md#section-resume-m5).
   */
  planHash: z.string().exactOptional(),
  operations: z.array(z.string()).readonly().exactOptional(),
  /**
   * DF135 C2: the plan operations the run finished (all streamed ones when `done`, else those
   * before the operation in progress), with those of the run it resumed; Run marks or offers
   * them as already cut (docs/modes/cut-state.md#implementation-c2).
   */
  finished: z.array(z.string()).readonly().exactOptional(),
  /** DF135 C2: a real machine's run (`true`); absent on the virtual machine, which marks nothing. */
  real: z.literal(true).exactOptional(),
  /**
   * DF129 RC5: the run ended without DFYOM wanting it to (a lost connection, a controller reset,
   * the machine's power): where it was and the suggested resume point, until the next run starts
   * or the record is dismissed (docs/modes/run-recovery.md#agent-api).
   */
  interruption: InterruptionSchema.exactOptional(),
  /**
   * DF209: read from the run journal at launch: the plan run the last session finished (`done`),
   * when (ISO) and its plan and setup by name; Run says so and offers the next setup's change
   * (docs/modes/run-recovery.md#the-run-reopens-where-it-was-saved-hardening-df209).
   */
  completed: z
    .object({
      at: z.string(),
      plan: z.object({
        planName: z.string(),
        setupName: z.string(),
        setup: z.number().int(),
        setups: z.number().int(),
      }),
    })
    .exactOptional(),
})
export type LastRun = z.output<typeof LastRunSchema>

/** Main's mirror (docs/modes/run-v0.1.md#status). */
export const RunStatusSchema = HostStatusSchema.omit({ job: true, timeScale: true }).extend({
  connection: z.object({
    state: z.enum(CONNECTION_STATES),
    target: z.enum(TARGET_KINDS).exactOptional(),
    /** Serial connections: the port (docs/modes/run-machine.md#connect). */
    port: PortSchema.exactOptional(),
    timeScale: TimeScaleSchema,
    /**
     * Closed (or connecting again by itself, DF129 RC4): the last open connection was lost rather than closed by DFYOM (no reset reached the
     * controller); cleared by the next connect (docs/modes/run-machine.md#lost-connection-m2).
     */
    lost: z
      .object({ target: z.enum(TARGET_KINDS), port: PortSchema.exactOptional() })
      .exactOptional(),
    /**
     * DF129 RC4: auto-reconnect after a connection lost during a run: trying (`waiting` for the
     * next attempt, `connecting`), `reconnected` (kept until the next run, connect or disconnect)
     * or `gaveUp` after 2 minutes (until the next connect); `nextAt` epoch ms of the next attempt
     * (docs/modes/run-recovery.md#implementation-rc4).
     */
    reconnect: z
      .object({
        phase: z.enum(RECONNECT_PHASES),
        attempt: z.number().int(),
        nextAt: z.number().exactOptional(),
      })
      .exactOptional(),
  }),
  job: z
    .object({
      jobId: z.string(),
      phase: z.enum(RUN_PHASES),
      line: z.number().int(),
      toolChange: ToolChangeSchema.exactOptional(),
      /** DF234 LZ3: in `headChange` (docs/modes/run-laser.md#the-dialog). */
      headChange: HeadChangeStatusSchema.exactOptional(),
      /** In `programPause`: the pause's number, for `run.job.continue { pause }`. */
      pause: z.number().int().exactOptional(),
      /** DF1216: in `toolChange`: why `run.job.continue` would refuse with `run.softLimit`. */
      zeroMisses: ZeroMissesSchema.exactOptional(),
      /** UXR4: in `toolChange`: Z was not set for this tool; `run.job.continue` needs `zIsRight`. */
      zUnset: ZUnsetSchema.exactOptional(),
      /** DF1217: in `toolChange`: Z was set far from what the plan's stickouts say. */
      zeroOff: ZeroOffSchema.exactOptional(),
      /** DF1570: with `zUnset`: the zero is on another surface than needed; `run.job.continue` needs `zAnyway` if lower. */
      zeroOther: ZeroOtherSchema.exactOptional(),
      /** DF1628: with `zUnset`: set with this other tool; `run.job.continue` needs `zAnyway.tool`. */
      zeroTool: ZeroToolSchema.exactOptional(),
      /** ISO time, main's clock. */
      startedAt: z.string(),
      elapsedSeconds: z.number(),
      /** The run's plan and setup (M7); absent for a job started without them. */
      plan: RunPlanSchema.exactOptional(),
      /**
       * DF93: the external gCode file the run streams (docs/modes/run.md#run-an-external-g-code-file-df93);
       * absent for a plan run.
       */
      file: RunFileSchema.exactOptional(),
      /**
       * The run is an air pass: every Z raised by `lift`, the lowest point `gap` over the stock top
       * (mm), the spindle off; it cuts nothing (docs/modes/run-air-pass.md#no-trace).
       */
      airPass: z
        .object({
          lift: z.number(),
          gap: z.number(),
          /** The tool was kept on a higher zero: it runs this much higher still (mm). */
          raised: z.number().exactOptional(),
        })
        .exactOptional(),
      /**
       * An air pass waits at a tool change it can go on from with the tool and Z zero in the spindle
       * (`run.job.continue { keepTool }`, docs/modes/run-air-pass.md#keep-this-tool-ap2).
       */
      mayKeepTool: z.literal(true).exactOptional(),
      /** DF1668: a real run on Linux without the lock on sleep keys and menus (docs/modes/run-recovery.md#sleep-keys-and-menus-df1668). */
      canSleep: z.literal(true).exactOptional(),
      /** The operation of the line being acknowledged (M7). */
      planOperationId: z.string().exactOptional(),
      /**
       * DF85: the programmed feed (mm/min) and spindle speed (rpm, 0 = off) of the last
       * acknowledged line, which the overrides scale (docs/modes/run-machine.md#overrides-m6).
       */
      programmed: z.object({ feed: z.number(), spindle: z.number() }).exactOptional(),
      /** DF84: lines written to the controller so far (docs/modes/run.md#gcode-panel-df84). */
      sent: z.number().int().exactOptional(),
      /**
       * DF84: the 1-based line the machine is estimated to execute (from `Bf`, the acknowledged
       * lines' planner blocks and the position); absent until estimated.
       */
      executing: z.number().int().exactOptional(),
      /**
       * Hardening DF226 RO1: the operation at the executing line (`running`), else the next one
       * (`next`); progress by estimated time (0–1) and its seconds left at the run's pace. Absent
       * after the last operation and until the program is timed
       * (docs/modes/run-operations.md#agent-api).
       */
      operation: z
        .object({
          index: z.number().int(),
          id: z.string().exactOptional(),
          label: z.string(),
          tool: z.object({ n: z.number().int(), name: z.string() }).exactOptional(),
          /** DF234 LZ4: the laser's name, in place of the tool. */
          laser: z.string().exactOptional(),
          phase: z.enum(['running', 'next']),
          progress: z.number(),
          secondsLeft: z.number(),
          /**
           * Hardening DF248: the levels above the pass (`runLevels`): its plan operation (when it
           * has several passes) and the Clones copy or design feature it cuts, each with its
           * progress and seconds left (docs/modes/run-operations.md#levels-on-the-card-df248).
           */
          levels: z
            .object({
              operation: LevelSchema.exactOptional(),
              feature: LevelSchema.extend({ kind: z.enum(['copy', 'feature']) }).exactOptional(),
            })
            .exactOptional(),
        })
        .exactOptional(),
      /** DF226 RO1: the program's estimated seconds left at the run's pace, once timed. */
      secondsLeft: z.number().exactOptional(),
    })
    .exactOptional(),
  /**
   * Hardening DF712: what the spindle of the open connection's machine holds, as the operator last
   * confirmed it; `{}` = not known. A plan run whose first tool it is not waits at that tool. Absent
   * with no connection and on a virtual machine that has run nothing
   * (docs/modes/run.md#the-tool-in-the-spindle-hardening-df712).
   */
  toolInSpindle: ToolInSpindleSchema.exactOptional(),
  /** DF1628: the tool the live Z zero was set with; absent: not known. */
  zeroSetWith: SpindleToolSchema.exactOptional(),
  /**
   * DF1675: the operator confirmed that this tool's tip is at the live Z zero, for this plan and
   * setup; gone as soon as any of it may have changed (docs/modes/run.md#z0-confirmed-df1675).
   */
  zConfirmed: ZConfirmedSchema.exactOptional(),
  /** The run that ended last; kept until the next run starts, across connections (M5). */
  lastRun: LastRunSchema.exactOptional(),
  /**
   * Hardening DF226 RO3: the operation record of the current or last run: each operation's status
   * (pending, running, done, stopped, completedStopped, skipped) and a stopped one's stop line in
   * the origin program, carried across the jobs of one setup program or file until a run of
   * another starts (docs/modes/run-operations.md#the-run-record-across-jobs). Not `lastRun`'s
   * `operations` (DF85's order), and it lives during a run too.
   */
  operationRecord: OperationRecordSchema.exactOptional(),
  /**
   * DF1692: the record of the last plan run on this kind of connection, while `operationRecord` is
   * another run's (`planRecordOf`).
   */
  planRecord: OperationRecordSchema.exactOptional(),
  /** DF78: the alignment step of the open connection (docs/modes/alignment.md#state). */
  alignment: AlignmentStepSchema.exactOptional(),
  /**
   * Hardening DF172 TS3 (RQ5 (a)): the setter reference kept from an earlier connection or the run
   * journal, offered while the open connection has none and G54 Z is the one it agreed with;
   * `run.machine.probeSetter { step: 'restore' }` uses it
   * (docs/modes/run-tool-setter-outline.md#implementation-notes-ts3).
   */
  keptToolSetter: KeptSetterSchema.exactOptional(),
  /**
   * Hardening DF237: an interrupted work area calibration's `$20`/`$21` that are not written back
   * (yet, or because the record may be another machine's): the values to write, the lines and when
   * the calibration started. Nothing moves until `run.workArea.restoreSettings` writes or keeps them
   * (docs/modes/run.md#limits-left-off-df1680).
   */
  pendingRestore: z
    .object({
      settings: z.object({
        '20': z.number().finite().exactOptional(),
        '21': z.number().finite().exactOptional(),
      }),
      lines: z.array(z.string().max(20)).min(1).max(2),
      at: z.string().max(40),
    })
    .exactOptional(),
  /**
   * DF1682: limits that are off in this real controller and were on before (in the library machine
   * or at an earlier connection): the values that turn them on. A notice only, nothing waits for
   * it; `run.settings.write` turns them on, `run.workArea.restoreSettings { keep }` ends it
   * (docs/modes/run.md#limits-found-off-df1682).
   */
  limitsOff: z
    .object({
      settings: z.object({
        '20': z.number().finite().exactOptional(),
        '21': z.number().finite().exactOptional(),
      }),
    })
    .exactOptional(),
  /**
   * DF234 LZ3: the connected machine's laser head; `powerCheck`: the other device's supply must be
   * off before a run and at a head change (docs/modes/run-laser.md#the-dialog). `offset`: the beam
   * from the spindle axis (mm), when measured (docs/modes/run-laser.md#over-the-point).
   */
  laser: z
    .object({
      name: z.string().max(200),
      powerCheck: z.boolean(),
      offset: z.tuple([z.number().finite(), z.number().finite()]).readonly().exactOptional(),
    })
    .exactOptional(),
  /**
   * DF234 LZ3: the spindle's settings a laser run left to write back and this connection did not
   * (the write failed, or `$30`/`$31` changed since): no run starts until `run.head.restore`
   * (docs/modes/run-laser.md#the-restore).
   */
  pendingHeadRestore: z
    .object({ lines: z.array(z.string().max(30)).max(3), at: z.string().max(40) })
    .exactOptional(),
})
export type RunStatus = z.output<typeof RunStatusSchema>

/** Status with no connection. */
export function closedStatus(timeScale: TimeScale = 1): RunStatus {
  return {
    connection: { state: 'closed', timeScale },
    state: 'Disconnected',
    homed: false,
    mpos: [0, 0, 0],
    wpos: [0, 0, 0],
    workZero: [0, 0, 0],
    feed: 0,
    spindle: 0,
  }
}

export interface JobListener {
  /**
   * DF1731: the host has the program and has checked it: whether it may begin. Answered once
   * everything pressed until then was heard (`RunPause.go`).
   */
  readonly go: () => Promise<boolean>
  readonly progress: (p: { done: number; total: number; label: string }) => void
  readonly phase: (p: {
    phase: (typeof RUN_PHASES)[number]
    /** In `held`: who held the run (`machine`: the hold button or the safety door, DF82). */
    heldBy?: (typeof HOLD_SOURCES)[number]
    toolChange?: { n: number; name: string }
    headChange?: { n: number; to: 'spindle' | 'laser'; name?: string; line: number; end?: true }
    message?: string
  }) => void
}

/**
 * The program a run job streamed (DF84), as main keeps it until the next run starts: the lines,
 * the section starts (progress labels) and each plan operation's first line. Renderer only
 * (`window.dfyom.run.program`), docs/modes/run.md#gcode-panel-df84.
 */
export interface RunProgram {
  readonly jobId: string
  readonly lines: readonly string[]
  readonly sections: readonly { readonly fromLine: number; readonly label: string }[]
  readonly operations: readonly { readonly planOperationId: string; readonly fromLine: number }[]
  /**
   * Hardening DF225 U1: per line its move role code (`SenderProgram.lineRoles`, the export's line
   * map) for the gCode panel's role marks; absent for files and journaled programs (a resumed
   * program's is shifted, its lead-in without roles, DF225 U3).
   */
  readonly lineRoles?: Uint8Array
  /** A file's air pass: the lines whose Z was raised (docs/modes/run-air-pass.md#files-ap2). */
  readonly lifted?: readonly number[]
  /**
   * Hardening DF226 RO2: the program's operations in machining order (`programOperations`), once
   * main has timed the program (a refetch after `job.secondsLeft` appears gets them); absent
   * before, for journaled programs and without the controller's rates. Not `operations`, which
   * are the plan operations' first lines (docs/modes/run-operations.md#implementation-ro2).
   */
  readonly runOperations?: readonly RunOperation[]
}

/** DF1167: what the last run cut of chamfer edges, and the plan it cut them of. */
export interface LastCutEdges {
  readonly planId: string
  readonly setupId: string
  readonly planHash: string
  readonly edges: readonly OperationCutEdges[]
}

/** What `run.job.start` tells the machine port about a plan run (M5, M7). */
export interface JobAbout {
  readonly plan: RunPlan
  /** DF1692: its waits may name the plan's spots (`namesSpots`); absent: none does. */
  readonly spots?: true
  /** DF1692: they may name a spot on a floor that the run itself has cut (`ownCutsOnly`). */
  readonly floors?: true
  /** DF1692: only at the X/Y zero it starts at: an earlier run cut this piece at that one. */
  readonly zeroKept?: true
  /** DF1692: the work zero its piece was cut at: cut at another, the record says that it moved. */
  readonly cutZero?: Vec3
  /** The first line (1-based) of each plan operation in the program streamed. */
  readonly operations: readonly { readonly planOperationId: string; readonly fromLine: number }[]
  /** DF85: `runPlanHash` of the plan and setup exported, and the setup's operations in order. */
  readonly planHash?: string
  readonly order?: readonly string[]
  /** DF129 RC5: what the run's lines refer to (the original program of a start at a line). */
  readonly origin?: RunOrigin
  /**
   * Hardening DF226 RO3: the program is an operation re-entry (`from`, M5): its operations' lines
   * map to the full program's from their ends (docs/modes/run-operations.md#stop-line).
   */
  readonly reentry?: true
  /** DF691: with `reentry`, the operations an unproven one changed (`PlanExport.apart`). */
  readonly apart?: readonly string[]
  /**
   * Hardening DF694: the run is of a new piece: its record begins anew, carrying nothing of the
   * run before (docs/modes/run-operations.md#the-same-piece-or-a-new-one-hardening-df694).
   */
  readonly newPiece?: true
  /**
   * DF1167: the stretches of chamfer edges the program cuts, of the operations it runs from their
   * start (docs/modes/cut-state.md#which-edges-a-run-cut-df1167).
   */
  readonly cutEdges?: readonly OperationCutEdges[]
  /** DF691: what the start counted on as cut, for the operation record. */
  readonly cuts?: Omit<StartCuts, 'real' | 'plan'>
  /**
   * Hardening DF248: the design feature each plan operation cuts (`planFeatures`), for the run
   * card's feature level; absent: none (docs/modes/run-operations.md#levels-on-the-card-df248).
   */
  readonly features?: readonly OperationFeature[]
  /**
   * DF129 RC6: the project the plan is in (its id, and its file once saved), so the recovery panel
   * after a crash can offer "Open project" (docs/modes/run-recovery.md#implementation-rc6).
   */
  readonly project?: { readonly id: string; readonly path?: string }
  /**
   * The job is an air pass: it leaves no record, no last run and no journal. `waits` are its tool
   * changes with the highest Z that follows each (mm above that tool's zero), checked at Continue
   * (docs/modes/run-air-pass.md#program).
   */
  readonly airPass?: AirPassAbout
}

/** What the machine port is told about an air pass (mm). */
export interface AirPassAbout {
  readonly lift: number
  readonly gap: number
  readonly waits: readonly AirPassWait[]
  /** A file's: the 1-based lines of the program streamed whose Z was raised. */
  readonly lifted?: readonly number[]
}

/** DF93: what `run.job.start { file }` tells the machine port about a file run. */
export interface FileJobAbout {
  readonly file: RunFile
  /** As a plan's (`JobAbout`). */
  readonly cutZero?: Vec3
  /** DF129 RC5: what the run's lines refer to (the original program of a start at a line). */
  readonly origin?: RunOrigin
  /** As a plan's (`JobAbout.airPass`). */
  readonly airPass?: AirPassAbout
}

export interface RunningJob {
  /** Resolves once with the run's outcome (`jobEnd`, or `machine.connection` if the host dies). */
  readonly ended: Promise<AppResult<RunSummary>>
}

export interface MachineService {
  /** Target of the open connection as the host reported it; undefined while connecting or closed. */
  readonly target: TargetKind | undefined
  /** Identity of the machine copy the virtual machine emulates (decision 6). */
  readonly machineKey: string | undefined
  /** The controller's `$$` of the open connection, by setting number; undefined when closed. */
  readonly controllerSettings: Readonly<Record<string, number>> | undefined
  /**
   * DF174: the open connection's `$I` (version, user string, `[OPT:]` build options); undefined
   * when closed (docs/architecture/grbl.md#build-options-df174).
   */
  readonly controllerBuild?: BuildInfo | undefined
  status(): RunStatus
  /**
   * DF1167: the stretches of chamfer edges the last run cut, by its finished operations; not in
   * `status()` (size). Undefined without a finished plan run, and after a restart of the app.
   */
  lastCutEdges?(): LastCutEdges | undefined
  /**
   * DF1688: the already-cut marks of these plan operations of the last (or the running) run were
   * taken back in Design: those it had finished are not marked by a run that resumes it. Optional:
   * test fakes. Doc: docs/modes/cut-state.md#over-a-crash-df1688
   */
  cutMarksCleared?(planOperationIds: readonly string[]): void
  /**
   * DF1692: what cut on the kind of connection there is (without one: on the real machine).
   * Optional: test fakes. Doc: docs/modes/run-operations.md#what-else-ran-df1692
   */
  cutLedger?(): CutLedger
  /**
   * DF1692: the user said at a start that the clamped piece is new: what the ledger
   * knew ends there, whether or not the start goes on.
   */
  newPiece?(): void
  /** DF1692: the plan run that last finished on the open connection, by job. Optional: test fakes. */
  finishedHere?(): string | undefined
  onStatus(listener: (s: RunStatus) => void): () => void
  /**
   * The usable minimum spindle speed (rpm, the profile's `spindle.minSpeed`) of the machine the
   * open connection was made for; `run.override.set` keeps the spindle override from taking the
   * programmed S below it (docs/modes/run-machine.md#overrides-m6). Undefined when closed or unset.
   */
  readonly spindleMinSpeed: number | undefined
  /**
   * DF93: the machine values the open connection was made for (the plan's copy or the library
   * machine); a file run checks the controller's `$$` against them on a real connection.
   */
  readonly connectedMachine: MachineValuesDTO | undefined
  /**
   * v0.5 RV7: the library machine the open connection was made for (the chosen machine, or the
   * one the plan's copy came from); its work area follows `run.workArea.set`.
   */
  readonly libraryMachineId?: string | undefined
  /**
   * `target.machineKey` names the machine copy emulated or checked against (decision 6);
   * `profile` what the commands keep from that machine for the connection's lifetime.
   */
  connect(target: ConnectTarget, profile?: ConnectProfile): AsyncAppResult<ConnectedInfo>
  /** The serial ports the machine host sees (spawns the host if none runs). */
  listPorts(): AsyncAppResult<SerialPortInfo[]>
  disconnect(): AsyncAppResult<void>
  /** `setWorkZero` answers the new G54 (`Vec3`), the others nothing. */
  machine(action: MachineAction): AsyncAppResult<unknown>
  /**
   * Holds the connection for a job from its checks to its stream: machine actions other than
   * reset and jog cancel answer `run.busy` meanwhile. `startJob` ends it; `release` on failure.
   */
  reserve(jobId: string): AppResult<void>
  release(jobId: string): void
  /**
   * Answers once streaming started. The host re-checks `expect` (the G54 the program was
   * checked with, the machine copy, the target) on a fresh report and refuses on any change.
   */
  startJob(
    jobId: string,
    program: SenderProgram,
    listener: JobListener,
    expect: {
      readonly workZero: readonly [number, number, number]
      readonly machineKey: string
      /** DF234 LZ4: the laser safety list was ticked for this run. */
      readonly laserSafety?: boolean
      /** DF234 LZ5: the program is this calibration test. */
      readonly laserTest?: LaserJobKind
    },
    about?: JobAbout | FileJobAbout,
  ): AsyncAppResult<RunningJob>
  /**
   * `continue` names the wait it ends (`toolChange` n or `pause` n, and its program `line`);
   * `keepTool`: an air pass goes on with the tool in the spindle (`mayKeepTool`);
   * `powerOff`: at a head change, the other device's supply is ticked off (DF234 LZ3).
   */
  controlJob(
    jobId: string,
    action: JobControlAction,
    expect?: {
      readonly toolChange?: number
      readonly pause?: number
      readonly headChange?: number
      readonly line?: number
      readonly keepTool?: boolean
      /** UXR4: the live Z zero is right for the tool at the tool change it waits at. */
      readonly zIsRight?: boolean
      readonly zAnyway?: ZeroAnyway
      readonly powerOff?: boolean
      /** DF234 LZ4: Start laser; on the virtual machine also the switch before it. */
      readonly start?: boolean
    },
  ): AsyncAppResult<void>
  /**
   * DF234 LZ4: a step before Start laser at head change `n`; resolves when it is done
   * (docs/modes/run-laser.md#laser-steps). Optional: test fakes.
   */
  laserStep?(
    jobId: string,
    n: number,
    step: LaserStep,
    fire?: LaserFire,
  ): AsyncAppResult<LaserReading | undefined>
  /**
   * DF1230 LS3: how many stops (jog cancel, feed hold, reset) were asked for so far, so a move that
   * is still being checked knows that it was stopped. Optional: test fakes.
   */
  readonly stopsAsked?: number
  /**
   * DF1731: `stopsAsked` and what else ends a start still in preparation: alarms, controller resets
   * and connections closed or lost. Optional: test fakes.
   * Doc: docs/modes/run.md#stopped-before-its-first-line-df1731
   */
  readonly startStops?: number
  /**
   * DF1660: how many jogs the controller did not confirm so far: a command that waited in the queue
   * meanwhile is dropped (`droppedByLostJog`). Optional: test fakes.
   */
  readonly jogsLost?: number
  /**
   * DF1229: a library machine was edited (`followLibrary`): the connection made for it takes the
   * new values, at once or when what is under way ends. Optional: test fakes.
   * Doc: docs/modes/run-machine.md#edits-of-the-connected-machine-df1229
   */
  machineEdited?(profile: ConnectProfile): void
  /**
   * DF1675: the operator's word that the tool's tip is at the live Z zero, refused when what was
   * seen is not live any more; `unconfirmZ` takes it back. `planNow`: the plan's hash as it is now
   * (`followPlans`), undefined when it is gone. Optional: test fakes.
   * Doc: docs/modes/run.md#z0-confirmed-df1675
   */
  confirmZ?(ask: ZConfirmAsk): AppResult<void>
  unconfirmZ?(): void
  planNow?(planId: string, planHash: string | undefined): void
  /**
   * DF234 LZ3: the offered `pendingHeadRestore` written back (`restore`), or forgotten with the
   * controller left as it is (docs/modes/run-laser.md#the-restore). Optional: test fakes.
   */
  headRestore?(restore: boolean): AsyncAppResult<void>
  /**
   * DF1680, DF1682: the `pendingRestore` or `limitsOff` is not written: the controller stays as it is
   * (docs/modes/run.md#limits-left-off-df1680). Optional: test fakes.
   */
  keepLimits?(): AsyncAppResult<void>
  setTimeScale(scale: TimeScale): AsyncAppResult<void>
  /**
   * DF78: the alignment step of the open connection (docs/modes/alignment.md#state). Every status
   * report reconciles it (`reconcileStep`: a G54 X/Y change clears the ticks; a lost position or
   * a closed connection drops it); setting it notifies the status listeners.
   */
  alignmentStep(): AlignmentStep | undefined
  setAlignmentStep(step: AlignmentStep | undefined): void
}
