/**
 * Hardening DF893 PR2 (user TG #1055): a plan finding's dismissal key and the split of a plan's
 * findings into active and dismissed ones. The key is the finding's code, rule, plan operation,
 * field and setup (never its position in a list), so a dismissal outlives a regeneration and a
 * finding whose cause moves comes back. Errors are never dismissed.
 * Doc: docs/plans/proposal-plan-ui-revamp.md (PR2), docs/conventions/ui.md#warnings-and-dfm
 */
import type { PlanWarning } from './checks'

type Keyed = Pick<PlanWarning, 'code' | 'rule' | 'planOperationId' | 'field' | 'params'>

/** `code|rule|planOperationId|field|setupId` (empty parts for what the finding lacks). */
export function findingKey(w: Keyed): string {
  const setup = w.params['setupId']
  return [
    w.code,
    w.rule,
    w.planOperationId ?? '',
    w.field ?? '',
    typeof setup === 'string' ? setup : '',
  ].join('|')
}

/** The findings `dismissed` (a plan's `dismissed` keys) leaves active, and the dismissed ones. */
export function splitDismissed<T extends Keyed & Pick<PlanWarning, 'severity'>>(
  findings: readonly T[],
  dismissed: readonly string[] | undefined,
): { active: T[]; dismissed: T[] } {
  if (dismissed === undefined || dismissed.length === 0)
    return { active: [...findings], dismissed: [] }
  const keys = new Set(dismissed)
  const active: T[] = []
  const out: T[] = []
  for (const f of findings)
    (f.severity !== 'error' && keys.has(findingKey(f)) ? out : active).push(f)
  return { active, dismissed: out }
}
