// The plan scene's alignment overlays for the window's setup, in its WCS: DF78's alignment points
// (`RunScene.alignment`, errors marked, the focused one selected), Q106's flip axes of registration
// holes (`RunScene.flipAxes`, dashed) and S22's pick targets while picking a point
// (`RunScene.alignmentTargets`: a click adds that source as a point, one `plan.alignment.set`).
// Docs: docs/modes/alignment.md, docs/conventions/ui.md#plan-mode-task-37
import { useMemo } from 'react'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { lengthSource } from '../../messages/dfm'
import { planMessages } from '../../messages/plan'
import type { AlignmentMarker, AlignmentTarget, FlipAxisLine } from '../../viewport'
import { pointsWithAdded, setupZeroOf } from './model'
import { usePlanState, type PlanData, type SetupAlignmentView } from './plan-store'
import type { PlanCall, ScenePoint } from './useScenePlan'

export interface AlignmentOverlays {
  readonly alignment: AlignmentMarker[]
  readonly flipAxes: FlipAxisLine[]
  readonly targets: AlignmentTarget[]
}

export function useAlignmentOverlays({
  plan,
  data,
  setup,
  info,
  units,
  call,
}: {
  plan: PlanDTO | undefined
  data: PlanData | undefined
  setup: SetupDTO | undefined
  /** The setup's zero and alignment points (`data.alignment`). */
  info: SetupAlignmentView | undefined
  units: UnitSystem
  call: PlanCall
}): AlignmentOverlays {
  const focusedPoint = usePlanState((s) => s.alignmentPoint)
  const picking = usePlanState((s) => s.pickingAlignment)
  // DF78: the setup's zero (the frame's origin) and its alignment points
  const alignment = useMemo((): AlignmentMarker[] => {
    if (info === undefined) return []
    const bad = new Set(
      (data?.warnings ?? [])
        .filter((w) => w.code === 'plan.alignment' && w.severity === 'error')
        .map((w) => w.params['alignmentPointId']),
    )
    return info.points.flatMap((p, i) =>
      p.wcs === null
        ? []
        : [
            {
              id: p.id,
              at: p.wcs,
              n: i + 1,
              name: p.name,
              error: bad.has(p.id),
              selected: p.id === focusedPoint,
            },
          ],
    )
  }, [info, data?.warnings, focusedPoint])
  // Q106 (assumed): the flip axes of registration holes, dashed, in the setup's WCS
  const flipAxes = useMemo((): FlipAxisLine[] => {
    if (info?.flipAxes === undefined || setup === undefined || plan === undefined) return []
    const zero = setupZeroOf(setup, info)
    return info.flipAxes.map((x) => ({
      key: x.otherSetupId,
      from: [x.from[0] - zero[0], x.from[1] - zero[1]],
      to: [x.to[0] - zero[0], x.to[1] - zero[1]],
      label: planMessages.setup.flipAxis(
        plan.setups.find((s) => s.id === x.otherSetupId)?.name ?? '',
      ),
    }))
  }, [info, setup, plan])
  // S22: while picking, the setup's valid sources are targets; a click adds that point
  const targets = useMemo((): AlignmentTarget[] => {
    if (plan === undefined || setup === undefined || picking !== setup.id) return []
    const zero = setupZeroOf(setup, info)
    const sources = data?.alignmentSources.find((a) => a.setupId === setup.id)?.sources ?? []
    return sources.map((src) => {
      const at: ScenePoint = [src.at[0] - zero[0], src.at[1] - zero[1]]
      return {
        key: JSON.stringify(src.source),
        at,
        label: planMessages.setup.pickTarget(
          src.name,
          lengthSource(at[0], units),
          lengthSource(at[1], units),
        ),
        onPick: () =>
          void call('plan.alignment.set', {
            planId: plan.id,
            setupId: setup.id,
            points: pointsWithAdded(setup, src.source),
          }),
      }
    })
  }, [plan, setup, picking, info, data?.alignmentSources, units, call])
  return useMemo(() => ({ alignment, flipAxes, targets }), [alignment, flipAxes, targets])
}
