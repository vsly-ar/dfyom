// Plan findings as warning-list rows (`WarningList`): the shared labels and the view of one
// finding (title, its sentence, the operation or setup it is about, its repeat group), used by the
// plan summary, the operation's Checks block, the setup inspector, the status bar and export.
// Docs: docs/conventions/ui.md#plan-mode-task-37, docs/modes/features.md#findings-of-clone-groups-hardening-df182
import type { PlanWarning } from '../../../../core/plan/checks'
import { cloneGroupOf, groupInstances } from '../../../../core/plan/labels'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { dfmMessages } from '../../messages/dfm'
import { findingText, findingTitle, planMessages, type FindingNames } from '../../messages/plan'
import type { WarningListLabels, WarningTier, WarningView } from '../../ui'
import { withSourceFinding } from './fieldMessages'
import { allPlanOperations, findingNames, planOperationName } from './model'

const m = planMessages

export const planWarningLabels: WarningListLabels = {
  list: m.warnings.title,
  dismiss: 'Dismiss',
  dismissed: (n: number) => `${n} dismissed`,
  show: 'Show',
  hide: 'Hide',
  tier: m.warnings.severity,
  about: m.about,
  group: dfmMessages.group,
}

const TIER: Record<PlanWarning['severity'], WarningTier> = {
  error: 'error',
  warning: 'hard',
  info: 'soft',
}

/** View of one plan finding for the warning lists. */
export function planWarningView(
  w: PlanWarning,
  plan: PlanDTO,
  onSelect?: (planOperationId: string) => void,
  index = 0,
  units: UnitSystem = 'mm',
): WarningView {
  const op = allPlanOperations(plan).find((o) => o.id === w.planOperationId)
  const names = findingNames(plan)
  const group = op === undefined ? undefined : repeatGroup(w, plan, op, units, names)
  // DF228 RL10: a setup's finding names its setup (plain text) where the title alone would not
  // say which one ("No workholding" twice in the status-bar popover); the setup's own checks drop it
  const setupId = w.params['setupId']
  const setup =
    op === undefined && typeof setupId === 'string' && plan.setups.length > 1
      ? plan.setups.find((s) => s.id === setupId)?.name
      : undefined
  return {
    id: `${w.code}:${w.planOperationId ?? ''}:${w.field ?? ''}:${w.rule}:${index}`,
    tier: TIER[w.severity],
    // DF228 RL10: a short title, the sentence behind its (i)
    title: findingTitle(w),
    text: findingText(w, units, names),
    ...(op === undefined
      ? setup === undefined
        ? {}
        : { subject: setup }
      : { subject: planOperationName(plan, op) }),
    ...(op !== undefined && onSelect ? { onSelect: () => onSelect(op.id) } : {}),
    ...(group === undefined
      ? {}
      : { group: { ...group, ...(op && onSelect ? { onSelect: () => onSelect(op.id) } : {}) } }),
  }
}

/**
 * Hardening DF182: the repeat group of a plan finding: the same finding about each design
 * operation of one plan operation (a clone group, DF146), or about each position of a clone
 * group planned as separate operations. Two findings are the same when their text, with every
 * Clones instance named as its source, is (docs/modes/features.md#findings-of-clone-groups-hardening-df182).
 */
function repeatGroup(
  w: PlanWarning,
  plan: PlanDTO,
  op: { readonly id: string; readonly designOperationIds: readonly string[] },
  units: UnitSystem,
  names: FindingNames,
): { key: string; of: string; instance?: string } | undefined {
  const part = plan.design.part
  const ids = op.designOperationIds
  const clone = ids.length === 1 ? cloneGroupOf(part, ids[0]!) : undefined
  if (ids.length < 2 && clone === undefined) return undefined
  const base = ids.length > 1 ? `op\u0000${op.id}` : `clone\u0000${clone!.key}`
  const of = ids.length > 1 ? groupInstances(part, ids).of : clone!.of
  const same = withSourceFinding(w, part)
  // the design operation the finding is about: the one its text or params name
  const said = [w.message, ...Object.values(w.params ?? {}).filter((v) => typeof v === 'string')]
  const about = ids.find((id) => said.some((t) => new RegExp(`\\b${id}\\b`).test(t)))
  return {
    key: [base, w.code, w.rule, w.field ?? '', findingText(same, units, names)].join('\u0000'),
    of,
    ...(about === undefined ? {} : { instance: names.design(about) }),
  }
}
