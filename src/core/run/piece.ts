/**
 * The same piece or a new one (hardening DF694): the operation record says what was cut, not in
 * which blank, and nothing can tell that a new blank was clamped. So a start that takes something
 * from the record must say which piece it runs on (`piece` of `run.job.start` / `run.job.check`).
 * `pieceFacts` decides whether it does, and what: cuts the record proves and the program does not
 * make itself (`startRecord` carries them on), a stopped operation whose stop line the record would
 * carry on, or a resume at a stop line. Operations marked as already cut in Design are asked about
 * apart, at every start (`markedCutUnits`, UXR2). Pure, headless.
 * Doc: docs/modes/run-operations.md#the-same-piece-or-a-new-one-hardening-df694
 */
import { z } from 'zod'
import { fail, Ok, type AppResult } from '../../shared/result'
import { disabledState, unitOfOperation } from '../design/disabled'
import { cutIds, unitName } from '../plan/cut'
import { aidName, planOpLabel } from '../plan/labels'
import { machiningDTO } from '../plan/passes/roughing'
import type { PlanDTO } from '../plan/plan.dto'
import type { ProvenCuts } from './earlier-cuts'
import type { SenderProgram } from './grbl/sender'
import type { OperationRecord, RecordEntry } from './operation-record'

/**
 * Which piece a start runs on: the one the last run cut, a new one, or (DF1186) one the operator
 * says everything before the start is cut in, whatever the record holds.
 */
export const PieceSchema = z.enum(['same', 'new', 'cut'])
export type Piece = z.output<typeof PieceSchema>

/** What a start takes from the record, by label. */
export interface PieceFacts {
  readonly finished: readonly string[]
  readonly stopped: readonly { readonly label: string; readonly line: number }[]
  /** ISO time the record's last job ended. */
  readonly at?: string
  /** DF1692: the plan's last run ended by itself, or it never ran: likely another piece now. */
  readonly ended?: boolean
}

/** The plan operations and passes a program cuts itself, by id. */
export function streamedIds(
  program: Pick<SenderProgram, 'linePasses' | 'passes'>,
  operations: readonly { readonly planOperationId: string }[],
): Set<string> {
  const out = new Set(operations.map((o) => o.planOperationId))
  program.linePasses?.forEach((k) => {
    const pass = program.passes?.[k]
    if (pass !== undefined) out.add(pass.id)
  })
  return out
}

/** What the start takes from the record; undefined: nothing, so the piece does not matter. */
export function pieceFacts(o: {
  readonly plan: PlanDTO
  readonly record: OperationRecord | undefined
  /** The record's key of the run that starts, and its kind of connection (a real machine). */
  readonly key: string | undefined
  readonly serial: boolean
  /** What the record proves for the start (`earlierCuts`). */
  readonly cuts: ProvenCuts
  /** What the program cuts itself (`streamedIds`). */
  readonly streamed: ReadonlySet<string>
  /** The stopped entry the start continues past its first cut (`stoppedAt`). */
  readonly resumes?: RecordEntry | undefined
}): PieceFacts | undefined {
  const { record, streamed } = o
  if (record === undefined) return undefined
  // DF1187: as it is machined, so a pass marked as cut in the plan counts too
  const marked = cutIds(machiningDTO(o.plan))
  const operations = new Map(o.plan.setups.flatMap((s) => s.operations).map((x) => [x.id, x]))
  const finished = o.cuts.stands.flatMap(({ operationId, ids }) => {
    const op = operations.get(operationId)
    const left = ids.filter((id) => !streamed.has(id))
    if (op === undefined || marked.has(operationId) || left.length === 0) return []
    const whole = planOpLabel(o.plan.design.part, { ...op, ...aidName(o.plan, operationId) })
    // some passes only: by their own labels, where the record has them
    return left.includes(operationId)
      ? [whole]
      : left.map((id) => record.operations.find((e) => e.passId === id)?.label ?? whole)
  })
  // only a record of the same program and kind of connection is carried on (`startRecord`)
  const carried = record.key === o.key && (record.real === true) === o.serial
  const recut = (e: RecordEntry): boolean =>
    (e.id === undefined || streamed.has(e.id)) && (e.passId === undefined || streamed.has(e.passId))
  const stopped = record.operations.flatMap((e) =>
    e.stopLine !== undefined && e.status !== 'done' && (e === o.resumes || (carried && !recut(e)))
      ? [{ label: e.label, line: e.stopLine }]
      : [],
  )
  if (finished.length === 0 && stopped.length === 0) return undefined
  return {
    finished: [...new Set(finished)],
    stopped,
    ...(record.endedAt === undefined ? {} : { at: record.endedAt }),
  }
}

/**
 * UXR2: the units marked as cut in the plan's design copy that a start of `setupId` stands on, by
 * name: all but those a later setup alone machines. The program leaves them out, and the mark may be the last
 * piece's.
 * Doc: docs/modes/cut-state.md#design-marks-at-a-start-uxr2
 */
export function markedCutUnits(plan: PlanDTO, setupId: string): string[] {
  const { part } = plan.design
  const listed = part.alreadyCut ?? []
  if (listed.length === 0) return []
  const at = plan.setups.findIndex((s) => s.id === setupId)
  const unitsOf = (setups: PlanDTO['setups']) =>
    new Set(
      setups.flatMap((s) =>
        s.operations.flatMap((o) => o.designOperationIds.map((id) => unitOfOperation(part, id))),
      ),
    )
  const now = unitsOf(plan.setups.slice(0, at + 1))
  const later = unitsOf(plan.setups.slice(at + 1))
  const off = disabledState(part)
  return listed.flatMap((id) => {
    const unit = unitOfOperation(part, id)
    if (off.features.has(unit) || off.operations.has(unit)) return []
    return later.has(unit) && !now.has(unit) ? [] : [unitName(part, id)]
  })
}

/**
 * UXR2: refuses a start while operations are marked as cut in Design and nobody said that the
 * clamped piece is cut there (`markedCut`, or `piece: "cut"`, which says it of everything before).
 */
export function markedCutKnown(
  plan: PlanDTO,
  setupId: string,
  at: { readonly markedCut?: boolean | undefined; readonly piece?: Piece | undefined },
  where: string,
): AppResult<void> {
  if (at.markedCut === true || at.piece === 'cut') return Ok(undefined)
  const names = markedCutUnits(plan, setupId).join(', ')
  if (names === '') return Ok(undefined)
  const message = `${names} is marked as cut in Design, so the program leaves it out: pass markedCut true if the clamped piece is cut there, else clear the marks (design.part.update alreadyCut [])`
  return fail('run.state', message, {
    where,
    data: { planId: plan.id, setupId },
    issues: [{ path: ['markedCut'], rule: 'markedCutUnknown', message, params: { names } }],
  })
}

/** Refuses a start that takes `facts` from the record without saying which piece it runs on. */
export function pieceUnknown(facts: PieceFacts, where: string): AppResult<never> {
  const holds = [
    ...(facts.finished.length === 0 ? [] : [`${facts.finished.join(', ')} finished`]),
    ...facts.stopped.map((s) => `${s.label} stopped at line ${s.line}`),
  ].join('; ')
  const counts =
    holds === ''
      ? 'nothing is known of the piece this start goes on with'
      : `this start counts on the last run (${holds})`
  const message = `${counts}: pass piece "same" if that piece is still clamped, "new" for a new one`
  return fail('run.state', message, {
    where,
    issues: [
      {
        path: ['piece'],
        rule: 'pieceUnknown',
        message,
        params: {
          finished: facts.finished.join(', '),
          stopped: facts.stopped.map((s) => s.label).join(', '),
          ...(facts.at === undefined ? {} : { at: facts.at }),
          ...(facts.ended === true ? { ended: true } : {}),
        },
      },
    ],
  })
}
