// Hardening DF1187: a pass's "Mark as cut" / "Mark as not cut", the same item in Plan's pass list
// and in Run's operations before a run. Passes that are one toolpath are marked together: the item
// names them ("Mark Clearing, Walls as cut"), and says why when the plan is read-only.
// Doc: docs/modes/cut-state.md#marking-a-single-pass-hardening-df1187
import { cutTest } from '../../../../core/plan/cut'
import { passVariant } from '../../../../core/plan/labels'
import { canMarkCut, cutPasses, cutUnit } from '../../../../core/plan/passes/cut-pass'
import type { PassArg } from '../../../../core/plan/passes/edit'
import { ownPassTarget } from '../../../../core/plan/passes/roughing'
import { passName } from '../../../../core/plan/passes/sections'
import type { PassDTO, PlanDTO, PlanOperationDTO } from '../../../../core/plan/plan.dto'
import { planMessages } from '../../messages/plan'
import { Icon, type MenuItem } from '../../ui'
import { editable } from './model'

const m = planMessages.cut

/** The command `plan.operation.update` of a mark: its operation and passes. */
export interface CutPassEdit {
  readonly planOperationId: string
  readonly passes: readonly PassArg[]
}

const nameOf = (plan: PlanDTO, op: PlanOperationDTO, pass: PassDTO): string => {
  const part = plan.design.part
  const kind = part.operations.find((o) => o.id === op.designOperationIds[0])?.kind
  return kind === undefined
    ? pass.type
    : passName(pass.type, kind, passVariant(part, op.designOperationIds))
}

/** The passes of stored operation `opId` that count as cut, and the marks that no longer fit. */
export function cutPassIds(
  plan: PlanDTO,
  opId: string,
): { readonly valid: ReadonlySet<string>; readonly stale: ReadonlySet<string> } {
  const ids = (list: ReturnType<typeof cutPasses>['valid']) =>
    new Set(list.filter((c) => c.op.id === opId).map((c) => c.pass.id))
  const { valid, stale } = cutPasses(plan)
  return { valid: ids(valid), stale: ids(stale) }
}

/**
 * How much of each operation is marked: `all` its enabled passes, or the names of the marked ones.
 */
export function markedPasses(plan: PlanDTO): ReadonlyMap<string, 'all' | readonly string[]> {
  const out = new Map<string, 'all' | string[]>()
  const { valid } = cutPasses(plan)
  for (const { setup, op, pass } of valid) {
    const own = setup.passes.filter((p) => p.enabled && p.targets.some((t) => t.op === op.id))
    const marked = valid.filter((c) => c.op.id === op.id).length
    const before = out.get(op.id)
    if (marked === own.length) out.set(op.id, 'all')
    else if (before !== 'all') out.set(op.id, [...(before ?? []), nameOf(plan, op, pass)])
  }
  return out
}

/**
 * The menu item of pass `passId` of operation `opId` (as stored, or as it is machined:
 * `<op>_rough`); none for a pass that cannot be marked.
 */
export function cutPassItems(
  plan: PlanDTO,
  opId: string,
  passId: string | undefined,
  onEdit: (edit: CutPassEdit) => void,
): MenuItem[] {
  const own = ownPassTarget(plan, opId)
  const id = own?.target.op ?? opId
  const setup = plan.setups.find((s) => s.operations.some((o) => o.id === id))
  const op = setup?.operations.find((o) => o.id === id)
  const pass = own?.pass ?? setup?.passes.find((p) => p.id === passId)
  if (setup === undefined || op === undefined || pass === undefined) return []
  // an operation marked in Design is cut as a whole: its passes have nothing to add
  if (!canMarkCut(setup, op, pass) || cutTest(plan.design.part)(op)) return []
  const { valid, stale } = cutPassIds(plan, id)
  const unit = cutUnit(setup, id, pass)
  const names = unit.length > 1 ? unit.map((p) => nameOf(plan, op, p)).join(', ') : undefined
  const edit = (cut: boolean) => () =>
    onEdit({ planOperationId: id, passes: unit.map((p) => ({ id: p.id, cut })) })
  const why = editable(plan) ? undefined : m.readOnly(planMessages.statuses[plan.status])
  const mark: MenuItem = {
    label: m.mark(names),
    description: m.markTip,
    icon: <Icon name="success" />,
    disabledReason: why,
    onSelect: edit(true),
  }
  const unmark: MenuItem = {
    label: m.unmark(names),
    icon: <Icon name="undo" />,
    disabledReason: why,
    onSelect: edit(false),
  }
  if (valid.has(pass.id)) return [unmark]
  return stale.has(pass.id) ? [mark, unmark] : [mark]
}
