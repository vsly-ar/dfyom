/**
 * What a machine cut (hardening DF1692): the operation record of the last run of each plan, and
 * what cut last. A record is
 * replaced once a run of its plan cuts, never by a start alone; "new piece" ends them all. Kept in
 * a file of its own (`CutLedgerPort`): the run journal can be dismissed, and holds one run. Headless.
 * Doc: docs/modes/run-operations.md#what-else-ran-df1692
 */
import { z } from 'zod'
import type { PlanDTO } from '../plan/plan.dto'
import { OperationRecordSchema, type OperationRecord } from './operation-record'
import { isRunPlan } from './plan-hash'

export const CUT_LEDGER_FORMAT = 1
/** Plans remembered; the one that ran longest ago goes first. */
const MOST_PLANS = 20

/** Runs of one piece remembered; with more it is not known any longer what cut it. */
const MOST_RUNS = 200

/** DF1692: a run of a plan that cut the piece. */
const PieceRunSchema = z.object({
  jobId: z.string().max(200),
  setupId: z.string().max(200),
  /** The plan and setup it cut (`runPlanHash`). */
  hash: z.string().max(200),
  /** The X/Y zero of its first cut (MPos, mm), and whether that position was from homing. */
  zero: z.tuple([z.number(), z.number()]).readonly(),
  homed: z.boolean(),
})
export type PieceRun = Readonly<z.output<typeof PieceRunSchema>>

export const CutLedgerSchema = z.object({
  format: z.literal(CUT_LEDGER_FORMAT),
  /** Of plan runs, one a plan, the one that cut last first. */
  records: z.array(OperationRecordSchema).max(MOST_PLANS).readonly(),
  /** The job that cut last, with a plan or without. */
  last: z.object({ jobId: z.string().max(200), name: z.string().max(500) }).exactOptional(),
  /** The X/Y zero was set elsewhere after that cut, moved back or not. */
  moved: z.literal(true).exactOptional(),
  /** The run the journal was of when a new piece was clamped: it says nothing of this one. */
  ended: z.string().max(200).exactOptional(),
  /**
   * Every run that cut the piece since it was new (`newPieceLedger`). Absent: not known, for good
   * until the next new piece: something else than a plan cut it, or this file has not seen all.
   */
  piece: z.array(PieceRunSchema).max(MOST_RUNS).readonly().exactOptional(),
})
export type CutLedger = Readonly<z.output<typeof CutLedgerSchema>>

/** Main's store of it (src/main/persistence/cut-ledger.ts); `save` never blocks a run. */
export interface CutLedgerPort {
  /** As the last session left it; undefined: none, or it could not be read. */
  readonly found: CutLedger | undefined
  save(ledger: CutLedger): void
}

/** No ledger: of what cut the clamped piece nothing is known. */
export const NO_CUTS: CutLedger = { format: CUT_LEDGER_FORMAT, records: [] }

/** Nothing has cut the piece. */
export const UNCUT: CutLedger = { ...NO_CUTS, piece: [] }

/**
 * The user said "new piece": what was known is of another one. `jobId`: the run in the journal,
 * which stays there while the start is refused.
 */
export const newPieceLedger = (jobId: string | undefined): CutLedger =>
  jobId === undefined ? UNCUT : { ...UNCUT, ended: jobId.slice(0, 200) }

/** The record of `plan`, or of the plan it is a changed copy of. */
export const recordFor = (ledger: CutLedger, plan: PlanDTO): OperationRecord | undefined =>
  ledger.records.find((r) => r.plan !== undefined && isRunPlan(plan, r.plan.planId))

export const recordOfPlan = (
  ledger: CutLedger,
  planId: string | undefined,
): OperationRecord | undefined => ledger.records.find((r) => r.plan?.planId === planId)

const withoutMoved = ({ moved: _moved, ...ledger }: CutLedger): CutLedger => ledger

/** Something cut the piece that is no plan's run at one zero: what it has is not known any more. */
export const pieceUnknown = ({ piece: _piece, ...ledger }: CutLedger): CutLedger => ledger

/**
 * `job` cuts: it is what cut last; its own record replaces its plan's (`withRecord`). `run`: as a
 * plan's; undefined: a file, a quick cut, or not known.
 */
export function cutBy(
  ledger: CutLedger,
  job: { readonly jobId: string; readonly name: string },
  run: Omit<PieceRun, 'jobId'> | undefined,
): CutLedger {
  const jobId = job.jobId.slice(0, 200)
  const all = { ...withoutMoved(ledger), last: { jobId, name: job.name.slice(0, 500) } }
  const { piece } = ledger
  if (piece === undefined || run === undefined) return pieceUnknown(all)
  const runs = [...piece.filter((r) => r.jobId !== jobId), { jobId, ...run }]
  return runs.length > MOST_RUNS ? pieceUnknown(all) : { ...all, piece: runs }
}

/** `record`, a plan's, as the one of its plan. */
export function withRecord(ledger: CutLedger, record: OperationRecord): CutLedger {
  const rest = ledger.records.filter((r) => r.plan?.planId !== record.plan?.planId)
  return { ...ledger, records: [record, ...rest].slice(0, MOST_PLANS) }
}

/**
 * The run journal found at launch: its run may have gone on after the ledger was written, or ran in
 * a version of the app that writes none.
 */
export function withJournal(
  ledger: CutLedger,
  job: { readonly jobId: string; readonly name: string },
  record: OperationRecord | undefined,
): CutLedger {
  if (ledger.ended === job.jobId) return ledger
  const known = ledger.last?.jobId === job.jobId
  const own = record?.plan === undefined ? undefined : recordOfPlan(ledger, record.plan.planId)
  const all = known ? ledger : cutBy(ledger, job, undefined)
  return record?.plan === undefined || record.real !== true
    ? all
    : withRecord(all, {
        ...record,
        ...(own?.zeroMoved === true ? { zeroMoved: true as const } : {}),
      })
}
