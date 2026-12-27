// UXP13, QL3: "Show in Design" on a plan operation and its findings, "Show in Plan" on a design item
// and its findings: the other mode opens with the matching item selected, resolved by id (core
// `plan/design-link.ts`). A row menu entry, an icon button in the inspector's header, a link on a
// finding's card. Without a match there is no control.
// Doc: docs/conventions/ui.md#between-design-and-plan-uxp13
import { useMemo } from 'react'
import { designItemOf, planOperationsByDesign } from '../../../core/plan/design-link'
import type { PlanDTO, PlanOperationDTO } from '../../../core/plan/plan.dto'
import { plansPart } from '../../../core/plan/plan-parts'
import type { ProjectDoc } from '../../../core/project/document'
import { modeLinkMessages as m } from '../messages/mode-link'
import { useReplica, useShell } from '../shell/ShellContext'
import { Icon, IconButton, type MenuItem, type WarningView } from '../ui'
import type { DesignPart } from './design/model'
import { chosenPlan, pickerPlans } from './plan/model'
import { usePlanState, usePlanStore } from './plan/plan-store'

/** What a way to the other mode does; undefined: the other mode has no such item. */
export type Show = (() => void) | undefined

const KINDS = {
  design: { label: m.showInDesign, icon: 'design' },
  plan: { label: m.showInPlan, icon: 'plan' },
} as const
type Kind = keyof typeof KINDS

/** Opens Design at what plan operation `op` cuts (`instance`: of a group, the copy chosen). */
export function useShowInDesign(
  doc: Pick<ProjectDoc, 'parts'>,
  plan: PlanDTO | undefined,
): (op: PlanOperationDTO | undefined, instance?: string) => Show {
  const { ui } = useShell()
  return (op, instance) => {
    if (plan === undefined || op === undefined || op.aid !== undefined) return undefined
    const ids =
      instance === undefined ? op.designOperationIds : [instance, ...op.designOperationIds]
    for (const id of ids) {
      const item = designItemOf(doc, plan, id)
      if (item === undefined) continue
      return () => {
        const u = ui.getState()
        // first the part: changing it clears the design selection
        u.setDesignPart(item.partId)
        u.select('design', item.id)
        u.setMode('design')
      }
    }
    return undefined
  }
}

/**
 * Opens Plan at the first operation that cuts design item `id` (an operation or a feature): in the
 * plan that Plan shows, else in the first other plan of the part that cuts it.
 */
export function useShowInPlan(part: DesignPart | undefined): (id: string) => Show {
  const { ui } = useShell()
  const store = usePlanStore()
  const planId = usePlanState((s) => s.planId)
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const partId = part?.dto.id
  const plans = useMemo(() => {
    if (doc === undefined || partId === undefined) return []
    const shown = chosenPlan(doc, planId)
    const others = pickerPlans(doc).filter((p) => p !== shown)
    return [...(shown === undefined ? [] : [shown]), ...others]
      .filter((p) => plansPart(p, partId))
      .map((p) => ({ planId: p.id, cuts: planOperationsByDesign(p, partId) }))
  }, [doc, partId, planId])
  return (id) => {
    if (part === undefined || plans.length === 0) return undefined
    const ids = part.dto.operations
      .filter((o) => o.id === id || o.featureId === id)
      .map((o) => o.id)
    for (const { planId: target, cuts } of plans) {
      const cut = ids.find((d) => cuts.has(d))
      if (cut === undefined) continue
      const operation = cuts.get(cut)!
      return () => {
        if (store.getState().planId !== target) store.getState().choose(target)
        ui.getState().select('plan', operation)
        store.getState().remember(operation)
        ui.getState().setMode('plan')
      }
    }
    return undefined
  }
}

/** The row menu's entry; none without a match. */
export const showItem = (kind: Kind, show: Show): MenuItem[] =>
  show === undefined
    ? []
    : [{ label: KINDS[kind].label, icon: <Icon name={KINDS[kind].icon} />, onSelect: show }]

/** A finding's card with the way to the other mode after its fixes. */
export const withShow = (view: WarningView, kind: Kind, show: Show): WarningView =>
  show === undefined
    ? view
    : {
        ...view,
        moreFixes: [
          ...(view.moreFixes ?? []),
          { label: KINDS[kind].label, onApply: show, link: { icon: KINDS[kind].icon } },
        ],
      }

function ShowButton({ kind, show }: { kind: Kind; show: Show }): React.JSX.Element | null {
  const { label, icon } = KINDS[kind]
  return show === undefined ? null : (
    <IconButton label={label} icon={<Icon name={icon} />} onClick={show} />
  )
}

/** The plan inspector header's way to Design. */
export function ShowInDesign({
  doc,
  plan,
  op,
}: {
  doc: Pick<ProjectDoc, 'parts'>
  plan: PlanDTO
  op: PlanOperationDTO
}): React.JSX.Element | null {
  const chosen = usePlanState((s) => s.instanceChosen)
  const instance = chosen?.planOperationId === op.id ? chosen.designOperationId : undefined
  return <ShowButton kind="design" show={useShowInDesign(doc, plan)(op, instance)} />
}

/** A design inspector header's way to Plan. */
export function ShowInPlan({
  part,
  id,
}: {
  part: DesignPart
  id: string
}): React.JSX.Element | null {
  return <ShowButton kind="plan" show={useShowInPlan(part)(id)} />
}
