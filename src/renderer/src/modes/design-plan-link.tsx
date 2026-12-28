// UXP13, QL3: "Show in Design" on a plan operation and its findings, "Show in Plan" on a design item
// and its findings: the other mode opens with the matching item selected, resolved by id (core
// `plan/design-link.ts`). A row menu entry, an icon button in the inspector's header, a link on a
// finding's card. Without a match there is no control. QL4: the mode switch takes the selection
// along (`useSwitchMode`).
// Doc: docs/conventions/ui.md#between-design-and-plan-uxp13
import { useCallback, useMemo, useRef } from 'react'
import type { AppMode } from '../../../core/modes'
import {
  designItemOf,
  planOperationsByDesign,
  type DesignItem,
} from '../../../core/plan/design-link'
import { splitRefusal } from '../../../core/design/split/refusals'
import type { PlanWarning } from '../../../core/plan/checks'
import type { PlanDTO, PlanOperationDTO } from '../../../core/plan/plan.dto'
import { plansPart } from '../../../core/plan/plan-parts'
import type { ProjectDoc } from '../../../core/project/document'
import { modeLinkMessages as m } from '../messages/mode-link'
import { useReplica, useShell } from '../shell/ShellContext'
import { Icon, IconButton, type MenuItem, type MoreFix, type WarningView } from '../ui'
import { designPart, type DesignPart } from './design/model'
import { chosenPlan, editable, loadedPlanOf, pickerPlans } from './plan/model'
import { usePlanState, usePlanStore } from './plan/plan-store'

/** What a way to the other mode does; undefined: the other mode has no such item. */
export type Show = (() => void) | undefined

const KINDS = {
  design: { label: m.showInDesign, icon: 'design' },
  plan: { label: m.showInPlan, icon: 'plan' },
} as const
type Kind = keyof typeof KINDS

/** The design item of plan operation `op` (`instance`: of a group, the copy chosen). */
function designTarget(
  doc: Pick<ProjectDoc, 'parts'>,
  plan: PlanDTO,
  op: PlanOperationDTO,
  instance: string | undefined,
): DesignItem | undefined {
  if (op.aid !== undefined) return undefined
  const ids = instance === undefined ? op.designOperationIds : [instance, ...op.designOperationIds]
  for (const id of ids) {
    const item = designItemOf(doc, plan, id)
    if (item !== undefined) return item
  }
  return undefined
}

/** The first of a plan's operations (`cuts`) that cuts design item `id` of `part`. */
function planTarget(
  part: DesignPart,
  cuts: ReadonlyMap<string, string>,
  id: string,
): string | undefined {
  const cut = part.dto.operations.find((o) => (o.id === id || o.featureId === id) && cuts.has(o.id))
  return cut === undefined ? undefined : cuts.get(cut.id)
}

/**
 * QL4: the window's mode switch (the mode buttons, Ctrl/Cmd+1/2/3): what was selected in Design or
 * Plan since the last switch is selected in the other one too, where the plan shown has the
 * matching operation. Else the mode keeps its own selection.
 * Doc: docs/conventions/ui.md#the-selection-goes-along-ql4
 */
export function useSwitchMode(): (mode: AppMode) => void {
  const { ui, replica } = useShell()
  const store = usePlanStore()
  /** Both selections as the last switch left them. */
  const seen = useRef<{ design: string | null; plan: string | null }>({ design: null, plan: null })
  return useCallback(
    (mode) => {
      const u = ui.getState()
      const r = replica.getState()
      if (mode !== 'run' && mode !== u.mode && r.status === 'open') {
        const other = mode === 'design' ? 'plan' : 'design'
        const { selection } = u
        const from = selection[other]
        // from Run with both chosen anew, neither is the later one: each stays
        const wins = u.mode === other || selection[mode] === seen.current[mode]
        const plan = chosenPlan(r.doc, store.getState().planId)
        if (from !== null && from !== seen.current[other] && wins && plan !== undefined) {
          if (mode === 'plan') {
            const part = designPart(r.doc, u.designPart)
            const to =
              part !== undefined && plansPart(plan, part.dto.id)
                ? planTarget(part, planOperationsByDesign(plan, part.dto.id), from)
                : undefined
            if (to !== undefined) {
              u.carry('plan', to)
              store.getState().remember(to)
              store.getState().previewZRef(undefined)
            }
          } else {
            const op = plan.setups.flatMap((s) => s.operations).find((o) => o.id === from)
            const chosen = store.getState().instanceChosen
            const instance = chosen?.planOperationId === from ? chosen.designOperationId : undefined
            const to = op === undefined ? undefined : designTarget(r.doc, plan, op, instance)
            if (to !== undefined) {
              // first the part: changing it clears the design selection
              if (designPart(r.doc, u.designPart)?.dto.id !== to.partId) u.setDesignPart(to.partId)
              u.carry('design', to.id)
            }
          }
        }
        const { design, plan: planSelected } = ui.getState().selection
        seen.current = { design, plan: planSelected }
      }
      ui.getState().setMode(mode)
    },
    [ui, replica, store],
  )
}

/** Opens Design at what plan operation `op` cuts (`instance`: of a group, the copy chosen). */
export function useShowInDesign(
  doc: Pick<ProjectDoc, 'parts'>,
  plan: PlanDTO | undefined,
): (op: PlanOperationDTO | undefined, instance?: string) => Show {
  const { ui } = useShell()
  return (op, instance) => {
    const item =
      plan === undefined || op === undefined ? undefined : designTarget(doc, plan, op, instance)
    if (item === undefined) return undefined
    return () => {
      const u = ui.getState()
      // first the part: changing it clears the design selection
      u.setDesignPart(item.partId)
      u.select('design', item.id)
      u.setMode('design')
    }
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
    for (const { planId: target, cuts } of plans) {
      const operation = planTarget(part, cuts, id)
      if (operation === undefined) continue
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

/**
 * DF1638: the ways out of a stock or a toolpath longer than the X or Y travel: Design at the part
 * (its Split group), and the setup with its Tiling group. None to Design where the part cannot be
 * split, is a piece already or the plan holds several parts; none to a setup that is tiled.
 */
export function useTravelWays(
  doc: Pick<ProjectDoc, 'parts' | 'unitSystem'>,
  plan: PlanDTO | undefined,
): (w: PlanWarning) => readonly MoreFix[] {
  const { ui } = useShell()
  const store = usePlanStore()
  return (w) => {
    const { axis } = w.params
    if (plan === undefined || w.code !== 'plan.machine' || w.rule !== 'travel') return []
    if (axis !== 'x' && axis !== 'y') return []
    const { partId, parts } = plan.design
    const part = Object.hasOwn(doc.parts, partId) ? doc.parts[partId] : undefined
    const loaded = loadedPlanOf(doc, plan)
    const splits =
      part !== undefined &&
      parts === undefined &&
      part.derivedFrom === undefined &&
      loaded !== undefined &&
      splitRefusal({ dto: part, part: loaded.part, stock: loaded.stock }) === undefined
    const setup =
      plan.setups.find(
        (s) => s.id === w.params['setupId'] || s.operations.some((o) => o.id === w.planOperationId),
      ) ?? (plan.setups.length === 1 ? plan.setups[0] : undefined)
    return [
      ...(splits
        ? [
            {
              label: m.splitInDesign,
              link: { icon: 'split' as const },
              onApply: () => {
                const u = ui.getState()
                u.setDesignPart(partId)
                u.select('design', null)
                u.setMode('design')
                u.showInspector()
              },
            },
          ]
        : []),
      ...(setup === undefined || setup.tile !== undefined || !editable(plan)
        ? []
        : [
            {
              label: m.tileSetup,
              link: { icon: 'setups' as const },
              onApply: () => {
                const u = ui.getState()
                u.select('plan', setup.id)
                store.getState().revealField(setup.id, 'tiling')
                u.showInspector()
              },
            },
          ]),
    ]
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
