// What the feeds level shows of one machined operation beside its values (FeedsLevel.tsx), for the
// operation's own cut and for a pass machined as an operation of its own (DecorFeeds.tsx): the
// adaptive optimal load's inputs (AC6) and whether it feeds by its measured engagement (DF165).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw11
import type { PlanDTO } from '../../../../../core/plan/plan.dto'
import { engagementFeedApplies } from '../../../../../core/toolpath/engagement-feed'
import type { AdaptiveInput } from '../../../explain'
import type { PlanOperationView } from '../model'

/** DF165: whether the cutting pass feeds by its measured engagement. */
export function byEngagement(plan: PlanDTO, view: PlanOperationView): boolean {
  const tool = plan.snapshots.find((x) => x.id === view.tool?.snapshotId)?.values as
    { type?: string } | undefined
  const feed = view.feeds.feedRate
  return engagementFeedApplies({
    kind: view.kind,
    clearing: view.strategy['clearing'] === 'adaptive' ? 'adaptive' : 'offset',
    toolType: tool?.type,
    feedSource: feed?.source,
    locked: feed?.locked === true,
  })
}

/** AC6: an adaptive clearing pass's optimal load inputs (Ø, a_e, chip load); else undefined. */
export function adaptiveInput(
  view: PlanOperationView,
  diameter: number | undefined,
): AdaptiveInput | undefined {
  const ae = view.feeds.stepover?.value
  if (view.strategy['clearing'] !== 'adaptive' || diameter === undefined || !(diameter > 0))
    return undefined
  if (ae === undefined || !(ae > 0)) return undefined
  return { diameter, ae, ...(view.chipLoad != null ? { chipLoad: view.chipLoad } : {}) }
}
