/**
 * The interrupted run found at launch (hardening DF129, slice RC6): the run journal left by the
 * last run (a `running` one reads as `appCrashed`: the app or the computer died while it streamed)
 * becomes the last run's record again, `lastRun.interruption` with `launch`, so the recovery panel
 * shows it as after a lost connection: what happened, where the job was, the suggestion (from the
 * kept copy of the original program, checked against the journal's hash), and the project or file
 * to reopen and the connection to come back to (never opened by itself, Q158). Pure and headless:
 * main reads the files and checks what is still there.
 * Doc: docs/modes/run-recovery.md#implementation-rc6
 */
import type { RunJournal } from './journal'
import {
  interruptionOf,
  originalLine,
  type Interruption,
  type LaunchFileState,
  type ResumedOrigin,
} from './interruption'
import type { LastRun, RunProgram } from './service'
import { finishedOperations } from './cut-marks'
import { PLANNER_BLOCKS } from './grbl/emulator/planner'
import {
  interruptedRecord,
  powerLostRecord,
  recordKey,
  unmarkedIds,
  type OperationRecord,
} from './operation-record'
import type { KeptSetter } from './tool-setter'

export interface LaunchInput {
  /** The journal as read (`loadRunJournal`: a `running` one already reads as `appCrashed`). */
  readonly journal: RunJournal
  /** The kept copy of the run's original program, only when it hashes as the journal says. */
  readonly program?: readonly string[] | undefined
  /** A plan run with a saved project: its file is no longer at its path. */
  readonly projectMissing?: boolean | undefined
  /** A file run: the file at its path, hashed as the journal's program. */
  readonly file?: LaunchFileState | undefined
}

export interface LaunchRecord {
  /** DF1644: the journal it was read from, put back when the next run ends before it cuts. */
  readonly journal?: RunJournal | undefined
  /** The last run's record; with `interruption.launch` when it was interrupted. */
  readonly lastRun?: LastRun | undefined
  /** The original program for the gCode panel (the kept copy); absent without it. */
  readonly program?: RunProgram | undefined
  /**
   * Hardening DF226 RO3: the journal's operation record; an interrupted run's running operation
   * stopped (or completed (stopped)) at its last journaled line (docs/modes/run-operations.md#operation-status).
   */
  readonly operations?: OperationRecord | undefined
  /** DF1692: the last plan run's record, of the journal of a file or a quick cut after it. */
  readonly planRecord?: OperationRecord | undefined
  /**
   * Hardening DF172 TS3: the journal's kept tool setter reference and the machine it belongs to,
   * offered after the connect (docs/modes/run-tool-setter-outline.md#implementation-notes-ts3).
   */
  readonly toolSetter?: { readonly kept: KeptSetter; readonly machineKey: string } | undefined
}

/**
 * The SHA-256 the original program of the journal's run must have: the program's own, or for a
 * run that started at a line the program it started in (`resumed.programHash`).
 */
export function originalProgramHash(j: RunJournal): string | undefined {
  return j.job.resumed === undefined ? j.job.programHash : j.job.resumed.programHash
}

/**
 * The record of the journal's run as the recovery panel needs it, or undefined when it needs
 * none. A run that ended `stopped` or `failed` (the operator ended it) has nothing to recover: what
 * it cut is still proof for the next start (DF1186), and a plan's run is the last run again, so it
 * can be resumed as before the app was closed (alpha UXR12). DF209: a plan run that
 * ended `done` is the completed run (`lastRun.completed`), so Run says so and offers the next
 * setup; a file's or a bare program's `done` run is nothing to come back to.
 */
export function launchRecord(input: LaunchInput): LaunchRecord | undefined {
  const { planRecord } = input.journal
  const r = recordOf(input) ?? (planRecord === undefined ? undefined : {})
  if (r === undefined) return undefined
  return { ...r, ...(planRecord === undefined ? {} : { planRecord }), journal: input.journal }
}

function recordOf(input: LaunchInput): LaunchRecord | undefined {
  const j = input.journal
  if (j.state === 'done') return withToolSetter(withOperations(completedRecord(j), j), j)
  if (j.state === 'stopped' || j.state === 'failed') {
    const ended = endedRecord(input, j.state)
    return ended === undefined && j.operations === undefined
      ? undefined
      : withToolSetter(withOperations(ended ?? {}, j), j)
  }
  if (j.state !== 'interrupted' || j.reason === undefined) return undefined
  return withToolSetter(withOperations(interruptedLaunch(input, j.reason), j), j)
}

/** DF172 TS3: the record with the journal's kept setter reference and its machine. */
function withToolSetter(r: LaunchRecord | undefined, j: RunJournal): LaunchRecord | undefined {
  if (r === undefined || j.toolSetter === undefined) return r
  return { ...r, toolSetter: { kept: j.toolSetter, machineKey: j.machine.machineKey } }
}

/**
 * The journal's operation record, a running operation interrupted. DF1652: after a power loss
 * nothing the run streamed is done, also in a journal of an earlier version.
 */
function recordAtEnd(j: RunJournal): OperationRecord | undefined {
  if (j.operations === undefined) return undefined
  const record = interruptedRecord(j.operations)
  return j.reason === 'machinePowerLost' ? powerLostRecord(record, j.job.jobId) : record
}

/** DF226 RO3: the record with the journal's operations (a running one: interrupted). */
function withOperations(r: LaunchRecord | undefined, j: RunJournal): LaunchRecord | undefined {
  const operations = recordAtEnd(j)
  if (r === undefined || operations === undefined) return r
  // DF694: a crash leaves no end: the journal's last write
  // DF1234: a journal of an earlier version has the zero of the run only
  const workZero = operations.workZero ?? j.workZero.last
  return {
    ...r,
    operations: { ...operations, workZero, endedAt: operations.endedAt ?? j.updatedAt },
  }
}

function interruptedLaunch(
  input: LaunchInput,
  reason: NonNullable<RunJournal['reason']>,
): LaunchRecord {
  const j = input.journal
  const lines = input.program
  const r = j.job.resumed
  const plan = j.job.plan
  const hash = originalProgramHash(j)
  const resumed = resumedOrigin(j, lines)
  const base = interruptionOf(j, reason, {
    program: lines ?? [],
    operationStarts: plan?.operations.map((o) => o.fromLine),
    origin: {
      ...(hash === undefined ? {} : { programHash: hash }),
      ...(resumed === undefined ? {} : { resumed }),
    },
  })
  const project = j.job.project
  const m = j.machine
  const interruption: Interruption = {
    ...base,
    // without the copy the line count is the journal's (unknown for a run started at a line)
    ...(lines === undefined ? { lines: r === undefined ? j.job.lines : 0 } : {}),
    launch: {
      machine: {
        target: m.target,
        ...(m.port === undefined ? {} : { port: { ...m.port } }),
        ...(m.usb === undefined ? {} : { usb: { ...m.usb } }),
      },
      ...(project === undefined
        ? {}
        : {
            project: {
              id: project.id,
              ...(project.path === undefined ? {} : { path: project.path }),
              missing: project.path !== undefined && input.projectMissing === true,
            },
          }),
      ...(plan === undefined
        ? {}
        : {
            plan: {
              planName: plan.planName,
              setupName: plan.setupName,
              setup: plan.setup,
              setups: plan.setups,
            },
          }),
      ...(j.job.file === undefined ? {} : { file: input.file ?? 'missing' }),
      program: lines !== undefined,
    },
  }
  const lastRun: LastRun = {
    jobId: j.job.jobId,
    ...(plan === undefined
      ? {}
      : {
          planId: plan.planId,
          setupId: plan.setupId,
          ...(plan.planHash === undefined ? {} : { planHash: plan.planHash }),
          operations: plan.operations.map((o) => o.planOperationId),
          ...provenCut(j),
          ...(m.target === 'serial' ? { real: true as const } : {}),
        }),
    ...(j.job.file === undefined ? {} : { file: { ...j.job.file } }),
    outcome: 'failed',
    interruption,
  }
  return { lastRun, ...keptProgram(j, lines, resumed) }
}

/**
 * DF1650: what a plan run that never ended had finished, and the operation (and pass) to resume at,
 * as `MachineClient` finds them at a run's end: of this run only what lies a full planner behind the
 * acknowledged lines, or before the tool change it waited at, and only what its operation record
 * has as done too (nothing after a power loss, DF1652); of the runs it resumed what that record
 * keeps.
 * Doc: docs/modes/cut-state.md#implementation-c2
 */
function provenCut(j: RunJournal): Pick<LastRun, 'finished' | 'planOperationId' | 'passId'> {
  const plan = j.job.plan
  if (plan === undefined) return {}
  const { acknowledged } = j.progress
  const planner = Math.max(PLANNER_BLOCKS, j.machine.plannerBlocks ?? 0) + 1
  const line = j.waiting?.kind === 'toolChange' ? j.waiting.line + 1 : acknowledged - planner
  const streamed = [...plan.operations].sort((a, b) => a.fromLine - b.fromLine)
  const at = streamed.findLast((o) => o.fromLine <= line) ?? streamed[0]
  if (at === undefined) return {}
  const id = at.planOperationId
  const key = recordKey({ plan, planHash: plan.planHash })
  const record = recordAtEnd(j)
  if (record === undefined || record.key !== key) return { planOperationId: id }
  const entries = record.operations
  const own = entries.filter((e) => e.jobId === j.job.jobId)
  // DF1644: a run that had cut nothing keeps the stop of the run before, which may lie earlier
  const stopped = own.findLast((e) => e.status === 'stopped' || e.status === 'completedStopped')
  const first = own.find((e) => e.id === id)
  const earlier = stopped?.id !== undefined && first !== undefined && stopped.index < first.index
  // PW7: an operation whose passes are cut apart resumes at the pass
  const sections = streamed.filter((o) => o.planOperationId === id)
  const passes = own.filter((e) => e.id === id)
  const passId =
    sections.length > 1 && sections.length === passes.length
      ? passes[sections.indexOf(at)]?.passId
      : undefined
  const past = new Set(finishedOperations(streamed, 'failed', id, at.fromLine))
  const cut = new Set(streamed.map((o) => o.planOperationId))
  const finished = doneIn(record).filter((x) => past.has(x) || !cut.has(x))
  return {
    ...(finished.length === 0 ? {} : { finished }),
    planOperationId: earlier ? stopped.id! : id,
    ...(earlier || passId === undefined ? {} : { passId }),
  }
}

/** The record's operations with every pass done, less those whose mark was taken back (DF1688). */
function doneIn(record: OperationRecord): string[] {
  const entries = record.operations
  const back = unmarkedIds(record)
  return [...new Set(entries.flatMap((e) => e.id ?? []))].filter(
    (id) => !back.has(id) && entries.every((e) => e.id !== id || e.status === 'done'),
  )
}

/** The original program with its sections and operations; nothing without the kept copy. */
function keptProgram(
  j: RunJournal,
  lines: readonly string[] | undefined,
  resumed: ResumedOrigin | undefined,
): { program?: RunProgram } {
  if (lines === undefined) return {}
  // a run started at a line has them shifted past its lead-in (the lead-in's own section dropped)
  const back = (l: number) => originalLine(l, resumed)
  const sections = j.job.sections
    .filter((s) => resumed === undefined || !(s.label === 'Lead-in' && s.fromLine === 1))
    .map((s) => ({ fromLine: back(s.fromLine), label: s.label }))
  const operations = (j.job.plan?.operations ?? []).map((o) => ({
    planOperationId: o.planOperationId,
    fromLine: back(o.fromLine),
  }))
  return { program: { jobId: j.job.jobId, lines, sections, operations } }
}

/**
 * Alpha UXR12: a plan run the operator stopped (or that failed) as the last run, with where it
 * ended from its operation record, and its kept program: the stopped passes and "Resume from…"
 * show as before the app was closed.
 * Doc: docs/modes/run-recovery.md#the-run-reopens-where-it-was-saved-hardening-df209
 */
function endedRecord(input: LaunchInput, outcome: 'stopped' | 'failed'): LaunchRecord | undefined {
  const j = input.journal
  const plan = j.job.plan
  if (plan === undefined) return undefined
  // DF1644: a run that cut nothing may keep the record of another program: not what this one did
  const entries = j.operations?.jobId === j.job.jobId ? j.operations.operations : []
  const at = entries.findLast(
    (e) => e.jobId === j.job.jobId && (e.status === 'stopped' || e.status === 'completedStopped'),
  )
  // PW7: an operation whose passes are cut apart resumes at the pass
  const apart = at !== undefined && entries.filter((e) => e.id === at.id).length > 1
  const ids = [...new Set(entries.flatMap((e) => e.id ?? []))]
  const finished = entries.length === 0 ? [] : doneIn(j.operations!)
  return {
    lastRun: {
      jobId: j.job.jobId,
      planId: plan.planId,
      setupId: plan.setupId,
      outcome,
      ...(at?.id === undefined ? {} : { planOperationId: at.id }),
      ...(apart && at.passId !== undefined ? { passId: at.passId } : {}),
      ...(plan.planHash === undefined ? {} : { planHash: plan.planHash }),
      operations: ids.length > 0 ? ids : plan.operations.map((o) => o.planOperationId),
      ...(finished.length === 0 ? {} : { finished }),
      ...(j.machine.target === 'serial' ? { real: true as const } : {}),
    },
    ...keptProgram(j, input.program, resumedOrigin(j, input.program)),
  }
}

/** A run started at a line: how its lines map back, even without the copy (no points then). */
function resumedOrigin(
  j: RunJournal,
  lines: readonly string[] | undefined,
): ResumedOrigin | undefined {
  const r = j.job.resumed
  if (r === undefined) return undefined
  return {
    fromLine: r.fromLine,
    leadIn: r.leadIn,
    ...(r.until === undefined ? {} : { until: r.until }),
    lines: lines ?? [],
    ...(r.operationStarts === undefined ? {} : { operationStarts: r.operationStarts }),
  }
}

/**
 * DF209: a plan run's `done` journal as the last run: every operation it streamed finished, and
 * those of the runs it resumed (Run offers them on a real machine), with `completed` naming the
 * plan and setup.
 * Doc: docs/modes/run-recovery.md#the-run-reopens-where-it-was-saved-hardening-df209
 */
function completedRecord(j: RunJournal): LaunchRecord | undefined {
  const plan = j.job.plan
  if (plan === undefined) return undefined
  const operations = plan.operations.map((o) => o.planOperationId)
  // DF1652: all of them, unless the operator said since that the machine had lost power
  const lost = new Set(
    j.operations?.operations.flatMap((e) =>
      e.jobId === j.job.jobId && e.status !== 'done' && e.id !== undefined ? [e.id] : [],
    ),
  )
  // DF1688: and what the runs it resumed had finished, as at its end in the session
  const record = j.operations
  const ofThis = record?.key === recordKey({ plan, planHash: plan.planHash }) ? record : undefined
  const back = unmarkedIds(ofThis)
  const finished = [
    ...(ofThis === undefined ? [] : doneIn(ofThis).filter((id) => !operations.includes(id))),
    ...operations.filter((id) => !lost.has(id) && !back.has(id)),
  ]
  return {
    lastRun: {
      jobId: j.job.jobId,
      planId: plan.planId,
      setupId: plan.setupId,
      outcome: 'done',
      ...(plan.planHash === undefined ? {} : { planHash: plan.planHash }),
      operations,
      ...(finished.length === 0 ? {} : { finished }),
      ...(j.machine.target === 'serial' ? { real: true as const } : {}),
      completed: {
        at: j.updatedAt,
        plan: {
          planName: plan.planName,
          setupName: plan.setupName,
          setup: plan.setup,
          setups: plan.setups,
        },
      },
    },
  }
}
