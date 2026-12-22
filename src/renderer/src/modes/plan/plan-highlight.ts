// DF1124 (PS1): the surfaces the plan's 3D view marks, as design operation ids (pure): the selected
// plan operation's (every copy of a group, every edge of an edge break; a pass selects its
// operation) or the one copy whose row is hovered, focused or chosen (DF146), and those of the
// hovered row in the hover colour. The plan, a setup, an alignment aid or nothing marks none.
// And the other way round, the operation a clicked surface selects.
// Doc: docs/plans/proposal-part-at-step.md#what-each-selection-shows, docs/conventions/ui.md#selection-and-picking
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { allPlanOperations } from './model'

export interface PlanHighlight {
  /** Drawn selected and pulsed; null: none. */
  readonly selected: string | null
  /** Drawn selected with it (the rest of a group or an edge break); null: none. */
  readonly also: ReadonlySet<string> | null
  /** Drawn in the hover colour; null: none. */
  readonly hovered: ReadonlySet<string> | null
}

const operationsOf = (plan: PlanDTO, id: string | null | undefined): readonly string[] =>
  id == null ? [] : (allPlanOperations(plan).find((o) => o.id === id)?.designOperationIds ?? [])

export function planHighlight(
  plan: PlanDTO,
  selected: string | null,
  /** The copy shown instead of its group (`shownInstance`). */
  instance: string | undefined,
  /** The plan operation whose row is hovered. */
  hovered: string | undefined,
): PlanHighlight {
  const [first, ...rest] = instance === undefined ? operationsOf(plan, selected) : [instance]
  const hover = hovered === selected ? [] : operationsOf(plan, hovered)
  return {
    selected: first ?? null,
    also: rest.length === 0 ? null : new Set(rest),
    hovered: hover.length === 0 ? null : new Set(hover),
  }
}

/**
 * The plan operation that cuts `designOperationId`, in the window's setup when it does it there (a
 * tiled operation is in several); undefined for the raw stock. Of one already selected: itself.
 */
export function operationOfSurface(
  plan: PlanDTO,
  setup: SetupDTO,
  selected: string | null,
  designOperationId: string,
): string | undefined {
  const cuts = [...setup.operations, ...allPlanOperations(plan)].filter((o) =>
    o.designOperationIds.includes(designOperationId),
  )
  return (cuts.find((o) => o.id === selected) ?? cuts[0])?.id
}
