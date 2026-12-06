// The plan the plan scene shows and the small types its overlay hooks share (usePlanScene.ts and
// its parts: useZRefOverlay.ts, useAlignmentOverlays.ts, useAidOverlay.ts, useClampDrag.ts).
// Doc: docs/conventions/ui.md#plan-mode-task-37
import type { AppMode } from '../../../../core/modes'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { useReplica } from '../../shell/ShellContext'
import { chosenPlan } from './model'
import { usePlanCommand, usePlanState } from './plan-store'

/** A point in a setup frame or WCS (mm). */
export type ScenePoint = readonly [number, number]

/** The plan command call the overlays commit with (`usePlanCommand`). */
export type PlanCall = ReturnType<typeof usePlanCommand>

/** Two points are the same within 1e-6 mm (a drop on the stored position commits nothing). */
export const samePoint = (a: ScenePoint, b: ScenePoint): boolean =>
  Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6

/** The plan the plan scene shows, or undefined (another mode, no project or no plan). */
export function useScenePlan(mode: AppMode): PlanDTO | undefined {
  const replica = useReplica()
  const planId = usePlanState((s) => s.planId)
  const doc = replica.status === 'open' ? replica.doc : undefined
  return mode !== 'plan' || doc === undefined ? undefined : chosenPlan(doc, planId)
}
