/**
 * Operations the last run finished that the plan now cuts otherwise (hardening DF1629): a pocket made
 * deeper after it was cut. `cutKeys` cover the whole design, so any edit ends every proof and says
 * nothing of which operation it changed; what the toolpath cuts (`RanMoves`) does. Such an operation
 * must not read as done, and a start past it waits for the operator's word. Headless.
 * Doc: docs/modes/run-operations.md#a-finished-operation-changed-since-df1629
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { PlanDTO } from '../plan/plan.dto'
import { planOperationInputs, type PlanOperationInput } from '../plan/inputs'
import type { ProjectDoc } from '../project/document'
import type { OperationRecord } from './operation-record'
import { isRunPlan } from './plan-hash'
import type { RanMoves, SameMoves } from './ran-moves'

/** What the record says of a finished operation: the toolpaths, and the tools as programs name them. */
export interface FinishedCut {
  readonly moves: readonly RanMoves[]
  readonly tools: readonly string[]
}

/**
 * By operation, what the record says was finished on this kind of connection (`serial`: a real
 * machine), of `setupId` or a setup before it. Only with the toolpath on record: without one nothing
 * can be compared. A run finished in full counts here too: the plan may have changed after it.
 */
export function finishedCuts(
  plan: PlanDTO,
  setupId: string,
  record: OperationRecord | undefined,
  serial: boolean,
): ReadonlyMap<string, FinishedCut> {
  const out = new Map<string, FinishedCut>()
  if (record?.plan === undefined || (record.real === true) !== serial) return out
  if (!isRunPlan(plan, record.plan.planId)) return out
  const place = (id: string) => plan.setups.findIndex((s) => s.id === id)
  const ran = place(record.plan.setupId)
  if (ran < 0 || ran > place(setupId)) return out
  const add = (id: string, moves: RanMoves | undefined, tool?: string) => {
    if (moves === undefined) return
    const was = out.get(id) ?? { moves: [], tools: [] }
    out.set(id, {
      moves: [...was.moves, moves],
      tools: tool === undefined ? was.tools : [...was.tools, tool],
    })
  }
  for (const s of record.stands ?? []) add(s.operationId, s.moves)
  for (const e of record.operations)
    if (e.status === 'done' && e.id !== undefined) add(e.id, e.moves, e.tool?.name)
  return out
}

/**
 * Of `finished`, the operations that are another cut in the plan now: other moves (`sameMovesNow`),
 * or a tool of another diameter on the same moves (a drill). `known`: proven as the plan is now.
 * An operation marked as cut, or no longer in the plan, is nobody's question here.
 */
export function editedCuts(
  doc: ProjectDoc,
  planId: string,
  finished: ReadonlyMap<string, FinishedCut>,
  same: SameMoves,
  known: ReadonlySet<string>,
  port: Region2dPort | undefined,
): ReadonlySet<string> {
  const out = new Set<string>()
  for (const [id, cut] of finished) {
    if (known.has(id)) continue
    const input = planOperationInputs(doc, planId, [id], port).unwrapOr([])[0]
    if (input === undefined || input.cut === true) continue
    if (cut.moves.some((m) => !same(id, m)) || cut.tools.some((t) => otherDiameter(t, input)))
      out.add(id)
  }
  return out
}

/** The diameter a program's tool marker names (`Flat 6, 6 mm flat`); none read claims nothing. */
const DIAMETER = /, (\d+(?:\.\d+)?) (mm|in) [a-z]/g
const SAME_DIAMETER_MM = 0.01

function otherDiameter(tool: string, input: PlanOperationInput): boolean {
  const m = [...tool.matchAll(DIAMETER)].at(-1)
  if (m === undefined) return false
  const was = Number(m[1]) * (m[2] === 'in' ? 25.4 : 1)
  return Math.abs(was - input.tool.diameter.canonical) > SAME_DIAMETER_MM
}
