/**
 * What a machine cut (hardening DF1692): the operation record of the last run of each plan, each
 * with the names of what cut after it (`OperationRecord.since`), and what cut last. A record is
 * replaced once a run of its plan cuts, never by a start alone; "new piece" ends them all. Kept in
 * a file of its own (`CutLedgerPort`): the run journal can be dismissed, and holds one run. Headless.
 * Doc: docs/modes/run-operations.md#what-else-ran-df1692
 */
import { z } from 'zod'
import type { PlanDTO } from '../plan/plan.dto'
import { cutSince, OperationRecordSchema, type OperationRecord } from './operation-record'
import { isRunPlan } from './plan-hash'

export const CUT_LEDGER_FORMAT = 1
/** Plans remembered; the one that ran longest ago goes first. */
const MOST_PLANS = 20

export const CutLedgerSchema = z.object({
  format: z.literal(CUT_LEDGER_FORMAT),
  /** Of plan runs, one a plan, the one that cut last first. */
  records: z.array(OperationRecordSchema).max(MOST_PLANS).readonly(),
  /** The job that cut last, with a plan or without. */
  last: z.object({ jobId: z.string().max(200), name: z.string().max(500) }).exactOptional(),
  /** The run the journal was of when a new piece was clamped: it says nothing of this one. */
  ended: z.string().max(200).exactOptional(),
})
export type CutLedger = Readonly<z.output<typeof CutLedgerSchema>>

/** Main's store of it (src/main/persistence/cut-ledger.ts); `save` never blocks a run. */
export interface CutLedgerPort {
  /** As the last session left it; undefined: none, or it could not be read. */
  readonly found: CutLedger | undefined
  save(ledger: CutLedger): void
}

export const NO_CUTS: CutLedger = { format: CUT_LEDGER_FORMAT, records: [] }

/**
 * The user said "new piece": what was known is of another one. `jobId`: the run in the journal,
 * which stays there while the start is refused.
 */
export const newPieceLedger = (jobId: string | undefined): CutLedger =>
  jobId === undefined ? NO_CUTS : { ...NO_CUTS, ended: jobId.slice(0, 200) }

/** The record of `plan`, or of the plan it is a changed copy of. */
export const recordFor = (ledger: CutLedger, plan: PlanDTO): OperationRecord | undefined =>
  ledger.records.find((r) => r.plan !== undefined && isRunPlan(plan, r.plan.planId))

export const recordOfPlan = (
  ledger: CutLedger,
  planId: string | undefined,
): OperationRecord | undefined => ledger.records.find((r) => r.plan?.planId === planId)

/** `job` cuts: every record says so from now on; its own replaces its plan's (`withRecord`). */
export function cutBy(
  ledger: CutLedger,
  job: { readonly jobId: string; readonly name: string },
): CutLedger {
  const name = job.name.slice(0, 500)
  return {
    ...ledger,
    records: ledger.records.map((r) => cutSince(r, [name])),
    last: { jobId: job.jobId.slice(0, 200), name },
  }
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
  // the plan's older record stays with what it holds, as far as the newer one has no place for it
  const before =
    own === undefined
      ? []
      : [
          ...(own.since ?? []),
          ...(own.key === record?.key
            ? []
            : own.operations.flatMap((e) =>
                e.progress > 0 || e.status === 'done' ? [e.label] : [],
              )),
        ]
  const all = known ? ledger : cutBy(ledger, job)
  return record?.plan === undefined || record.real !== true
    ? all
    : withRecord(
        all,
        cutSince(own?.zeroMoved === true ? { ...record, zeroMoved: true } : record, before),
      )
}
