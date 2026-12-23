// Moving a tool run of a setup's program (hardening DF66, DF979), pure: which runs move as a block
// and where `plan.operation.move` puts them. The runs are the program's, so some hold a pass with
// its own tool or only part of an operation: those have no place of their own in the plan's
// operations, they follow them.
// Doc: docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66
import { ownerPlanOperation } from '../../../../core/plan/passes/roughing'
import type { ProgramStep } from '../../../../core/plan/program-tools'
import type { ToolRun } from '../../../../core/plan/tool-runs'

type Run = ToolRun<ProgramStep>

const isStored = (id: string): boolean => ownerPlanOperation(id) === undefined

/** The run's operations the plan stores, each once (a pass with its own tool is none). */
export const storedIds = (run: Run): string[] => [
  ...new Set(run.operations.map((o) => o.id).filter(isStored)),
]

/** What Replace tool changes in the run (DF1133): its operations and its passes' own, each once. */
export const runToolIds = (run: Run): string[] => [...new Set(run.operations.map((o) => o.id))]

/** Those whose suggested tools the run may take: the first operation, and every such pass. */
export const suggestedFor = (ids: readonly string[]): string[] => [
  ...ids.filter(isStored).slice(0, 1),
  ...ids.filter((id) => !isStored(id)),
]

/** The operations a run without one of its own follows: those its passes belong to. */
export const ownerIds = (run: Run): string[] => [
  ...new Set(run.operations.flatMap((o) => ownerPlanOperation(o.id) ?? [])),
]

/**
 * Whether `plan.operation.move { count }` can move the run as a block: whole stored operations,
 * one after the other in the setup's list (`order`, its stored operations' ids).
 */
export function movesAsBlock(run: Run, order: readonly string[]): boolean {
  const start = order.indexOf(run.operations[0]?.id ?? '')
  return start >= 0 && run.operations.every((o, i) => o.section.whole && order[start + i] === o.id)
}

/**
 * `toIndex` that brings run `from` to run position `to`; undefined when it cannot go there: the
 * run does not move as a block, or only a run that follows it or its neighbour lies between (a
 * pass's own tool stays with its operation), so the operations' order would stay as it is.
 */
export function moveIndex(
  runs: readonly Run[],
  from: number,
  to: number,
  order: readonly string[],
): number | undefined {
  const run = runs[from]
  if (run === undefined || to === from || to < 0 || to >= runs.length) return undefined
  if (!movesAsBlock(run, order)) return undefined
  const own = new Set(run.operations.map((o) => o.id))
  const rest = order.filter((id) => !own.has(id))
  const others = runs.filter((_, i) => i !== from)
  // after the last operation of the runs before it, else before the first one of those after it
  const before = others.slice(0, to).flatMap((r) => storedIds(r).map((id) => rest.indexOf(id)))
  const after = others
    .slice(to)
    .flatMap((r) => r.operations.map((o) => rest.indexOf(ownerPlanOperation(o.id) ?? o.id)))
    .filter((i) => i >= 0)
  const index =
    before.length > 0 ? Math.max(...before) + 1 : after.length > 0 ? Math.min(...after) : 0
  return index === order.indexOf(run.operations[0]!.id) ? undefined : index
}
