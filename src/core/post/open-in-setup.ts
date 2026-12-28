/**
 * SF5: which of a plan's findings are open for one exported setup beside the program's own. Shared
 * by the export's `planWarnings` and the export dialog, which counts them as the plan's list shows
 * them (DF1596). Doc: docs/architecture/grbl.md#the-plans-open-warnings-sf5
 */
import type { PlanWarning } from '../plan/checks'

interface SetupOperations {
  readonly id: string
  readonly operations: readonly { readonly id: string }[]
}

const keyOf = (w: PlanWarning) =>
  JSON.stringify([w.code, w.rule, w.planOperationId ?? w.params['setupId'] ?? null])

/** Errors and warnings of `list` about the setup or the whole plan that `said` does not repeat. */
export function openInSetup(
  list: readonly PlanWarning[],
  setups: readonly SetupOperations[],
  setupId: string,
  said: readonly PlanWarning[],
): PlanWarning[] {
  const elsewhere = new Set(
    setups.filter((s) => s.id !== setupId).flatMap((s) => s.operations.map((o) => o.id)),
  )
  const known = new Set(said.map(keyOf))
  return list.filter(
    (w) =>
      w.severity !== 'info' &&
      !known.has(keyOf(w)) &&
      !elsewhere.has(w.planOperationId ?? '') &&
      (w.params['setupId'] ?? setupId) === setupId,
  )
}
