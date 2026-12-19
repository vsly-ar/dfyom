// The plan scene's part (snapshot scene, task E3b): the plan's part (its design snapshot with
// plan-only edits, evaluated as the plan's own subject) on the plan's stock copy, its edited
// operations tinted; DF146: the highlighted instance of a group.
// Doc: docs/modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene
import { useMemo } from 'react'
import type { EvaluationStatus } from '../../../../core/design/evaluation'
import type { AppMode } from '../../../../core/modes'
import { usePlanEvaluation, useReplica, useUi } from '../../shell/ShellContext'
import type { Box, PartFrameView, ViewportMesh } from '../../viewport'
import { designMessages } from '../../messages/design'
import { frameRect } from '../design/part-frame'
import { editedOperations, planPart } from './model'
import { shownInstance, usePlanState } from './plan-store'
import { useScenePlan } from './useScenePlan'

/** The plan's part as the plan scene draws it. */
export interface PlanPartScene {
  /** The last good mesh of the plan's part; null before its first evaluation. */
  readonly mesh: ViewportMesh | null
  readonly stock: Box | null
  readonly status: EvaluationStatus
  /** Design operations edited in the plan (tinted); null when none. */
  readonly tinted: ReadonlySet<string> | null
  /**
   * DF146: the instance whose position is highlighted (drawn selected): the hovered or focused
   * instance row of a group, else the chosen one while its group is selected; null when none.
   */
  readonly selectedOperation: string | null
  /**
   * PF3: the plan's part frame on its stock, outlined (no handles: the frame is Design's), the
   * waste tinted; null without a frame. Doc: docs/conventions/ui.md#part-frame-pf2
   */
  readonly partFrame: PartFrameView | null
}

/** The snapshot scene's part, or null (not in plan mode, or no plan). */
export function usePlanPartScene(mode: AppMode): PlanPartScene | null {
  const replica = useReplica()
  const plan = useScenePlan(mode)
  const evaluation = usePlanEvaluation(plan?.id)
  const doc = replica.status === 'open' ? replica.doc : undefined
  const selected = useUi((s) => s.selection.plan)
  const instance = usePlanState((s) => shownInstance(s, selected))
  const shape = useMemo(() => {
    if (plan === undefined || doc === undefined) return undefined
    const s = planPart(doc, plan).loaded?.stock
    const edited = editedOperations(plan)
    const loaded = planPart(doc, plan).loaded
    const rect = loaded === undefined ? undefined : frameRect(loaded.part.frame, loaded.stock)
    return {
      partFrame:
        rect === undefined || s === undefined
          ? null
          : {
              stock: {
                length: s.length.canonical,
                width: s.width.canonical,
                thickness: s.thickness.canonical,
              },
              rect,
              editable: false,
              grid: null,
              labels: { grips: designMessages.partFrame.grips, chip: () => '' },
            },
      stock:
        s === undefined
          ? null
          : {
              min: [0, 0, -s.thickness.canonical] as const,
              max: [s.length.canonical, s.width.canonical, 0] as const,
            },
      tinted: edited.size === 0 ? null : edited,
    }
  }, [plan, doc])
  if (plan === undefined || shape === undefined) return null
  return {
    mesh: evaluation?.mesh ?? null,
    stock: shape.stock,
    status: evaluation?.status ?? 'pending',
    tinted: shape.tinted,
    selectedOperation: instance ?? null,
    partFrame: shape.partFrame,
  }
}
