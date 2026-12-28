// DF69: the plan scene's Z reference overlay: the shown tool run's reference surface and touch-off
// spot (`RunScene.zRef`, z-spot.ts picks the run), only in the window's setup. Dragging the spot
// snaps it to the grid inside the flat patch and commits one `plan.operation.update { zRef }` on
// release; the dropped spot is held until the plan re-reads it (or another run is shown). A spot too
// close to the workholding is marked, while dragged too (DF1598).
// Doc: docs/modes/z-reference.md#implementation-notes-df69, #clear-of-the-workholding-df1592
import { useEffect, useMemo, useState } from 'react'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { machiningDTO } from '../../../../core/plan/passes/roughing'
import { keptOutBy } from '../../../../core/plan/workholding/spot-clearance'
import type { UnitSystem } from '../../../../core/project/document'
import { lengthSource } from '../../messages/dfm'
import { planMessages } from '../../messages/plan'
import type { ZRefOverlay } from '../../viewport'
import { allows, allPlanOperations } from './model'
import type { PlanData } from './plan-store'
import { samePoint, type PlanCall, type ScenePoint } from './useScenePlan'
import { shownZRefRun, snapSpot } from './z-spot'

/** A dragged or dropped spot of run `run` (its first plan operation). */
interface HeldSpot {
  readonly run: string
  readonly at: ScenePoint
  readonly dragging: boolean
}

export function useZRefOverlay({
  plan,
  data,
  setup,
  selected,
  preview,
  units,
  call,
}: {
  plan: PlanDTO | undefined
  data: PlanData | undefined
  /** The window's setup (the scene draws only that one). */
  setup: SetupDTO | undefined
  selected: string | null
  /** A hovered or focused tool-change row's run (`zRefPreview`). */
  preview: string | undefined
  units: UnitSystem
  call: PlanCall
}): ZRefOverlay | undefined {
  const [held, setHeld] = useState<HeldSpot | null>(null)
  // the shown run's reference, only in the window's setup (the scene draws only that one)
  const runId = plan === undefined ? undefined : shownZRefRun(plan, selected, preview)
  const zRun = data?.zRefs.find(
    (r) => r.planOperationId === runId && r.setupId === setup?.id && r.zRef !== null,
  )
  const storedAt = zRun?.zRef?.at
  // a dropped spot is held until the plan re-reads it (or another run is shown)
  useEffect(() => {
    if (held === null || held.dragging) return
    if (held.run !== runId || (storedAt !== undefined && samePoint(storedAt, held.at)))
      setHeld(null)
  }, [held, runId, storedAt])
  return useMemo((): ZRefOverlay | undefined => {
    const z = zRun?.zRef
    const outline = zRun?.outline
    if (plan === undefined || zRun === undefined || z == null || outline == null) return undefined
    // DF1592: no place clear of the workholding: no spot to show
    if (z.blocked === true && held === null) return undefined
    const run = zRun.planOperationId
    const at = held !== null && held.run === run ? held.at : z.at
    // DF1131: the plan as machined: the run may start with a pass's own tool
    const stored = machiningDTO(plan)
      .setups.flatMap((s) => s.operations)
      .find((o) => o.id === run)?.zRef
    const commit = async (to: ScenePoint) => {
      setHeld({ run, at: to, dragging: false })
      const r = await call('plan.operation.update', {
        planId: plan.id,
        planOperationId: run,
        zRef: {
          ...(stored?.surface === undefined ? {} : { surface: stored.surface }),
          at: [`${to[0]} mm`, `${to[1]} mm`],
        },
      })
      if (!r.ok) setHeld(null)
    }
    const operation = allPlanOperations(plan).some((o) => o.id === selected)
    const dragging = held !== null && held.run === run && held.dragging
    const blockedBy = keptOutBy(outline.keepOut, at)
    return {
      key: `${run}:${z.surface}`,
      // DF1124: with an operation selected the part marks its surfaces, so the reference shows its
      // spot only; its surface comes with a hovered tool change or "Z from", and while dragging
      patch: operation && preview === undefined && !dragging ? [] : outline.patch,
      level: z.level,
      at,
      clearance: outline.clearance,
      caption: planMessages.toolChanges.zSpotCaption(
        lengthSource(at[0], units),
        lengthSource(at[1], units),
        blockedBy,
      ),
      blocked: blockedBy !== undefined,
      draggable: allows(plan, 'plan.operation.update'),
      dragging,
      onDrag(phase, point) {
        if (phase === 'cancel') return setHeld(null)
        if (phase === 'start') return setHeld({ run, at, dragging: true })
        const to = snapSpot(point, outline.grid, outline.spotArea) ?? at
        if (phase === 'move') return setHeld({ run, at: to, dragging: true })
        if (samePoint(to, z.at)) return setHeld(null)
        void commit(to)
      },
    }
  }, [zRun, plan, held, call, units, selected, preview])
}
