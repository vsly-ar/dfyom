// X2-6: the window's setup's workholding and its toe clamps as drag handles along their edge
// (`WorkholdingOverlay.clamps`, setup frame → WCS: less the zero, snapped by `snapClampAt`); a drop
// or nudge commits one `plan.workholding.set` with the whole list and is held until the plan
// re-reads it. DF125: a chip reads the position as the inspector does (stock corner or work zero).
// Doc: docs/modes/workholding.md#toe-clamp-drag-x2-6
import { useEffect, useMemo, useState } from 'react'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import {
  acrossEdge,
  EDGE_WORD,
  edgeLength,
  lengthText as summaryLength,
} from '../../../../core/plan/workholding/items'
import { setupWorkholding } from '../../../../core/plan/workholding/setup'
import { planMessages } from '../../messages/plan'
import type { ClampDrag } from '../../viewport'
import { allows, loadedPlanOf, setupZeroOf } from './model'
import { usePlanStore, type SetupAlignmentView } from './plan-store'
import type { PlanCall, ScenePoint } from './useScenePlan'
import { clampAxis, snapClampAt } from './workholding-scene'
import { useMeasuredFrom } from './workholding-from'

/** A dragged or dropped toe clamp: its centre along the edge (setup frame, mm). */
export interface HeldClamp {
  readonly itemId: string
  readonly at: number
  readonly dragging: boolean
}

/** The setup's resolved workholding (`setupWorkholding`). */
export type SetupHolding = ReturnType<typeof setupWorkholding>

export interface ClampDragState {
  /** The setup's workholding; undefined without a setup or a loadable plan. */
  readonly holding: SetupHolding | undefined
  /** The clamp being dragged, or dropped and not re-read yet. */
  readonly heldClamp: HeldClamp | null
  /** The toe clamps' handles; undefined when there are none or the plan is read-only. */
  readonly clamps: ClampDrag | undefined
}

export function useClampDrag({
  doc,
  plan,
  setup,
  info,
  units,
  call,
}: {
  doc: ProjectDoc | undefined
  plan: PlanDTO | undefined
  setup: SetupDTO | undefined
  /** The setup's zero (`data.alignment`). */
  info: SetupAlignmentView | undefined
  units: UnitSystem
  call: PlanCall
}): ClampDragState {
  const [heldClamp, setHeldClamp] = useState<HeldClamp | null>(null)
  const planStore = usePlanStore()
  const planLoaded = plan === undefined || doc === undefined ? undefined : loadedPlanOf(doc, plan)
  const holding =
    setup === undefined || planLoaded === undefined
      ? undefined
      : setupWorkholding(setup, planLoaded)
  useEffect(() => {
    if (heldClamp === null || heldClamp.dragging) return
    const item = holding?.items.find((i) => i.id === heldClamp.itemId)
    if (item?.kind !== 'toeClamp' || Math.abs(item.at - heldClamp.at) < 1e-6) setHeldClamp(null)
  }, [heldClamp, holding])
  // DF125: the chip reads the position as the inspector does (stock corner or work zero)
  const xyFrom = useMeasuredFrom().from.xy
  const clamps = useMemo((): ClampDrag | undefined => {
    if (plan === undefined || setup === undefined || holding === undefined) return undefined
    if (!allows(plan, 'plan.workholding.set')) return undefined
    const toe = holding.items.flatMap((i) => (i.kind === 'toeClamp' ? [i] : []))
    if (toe.length === 0) return undefined
    const zero = setupZeroOf(setup, info)
    const m = planMessages.workholding
    const s = holding.stock
    const commit = (itemId: string, at: number) => {
      setHeldClamp({ itemId, at, dragging: false })
      void call('plan.workholding.set', {
        planId: plan.id,
        setupId: setup.id,
        items: (setup.workholding ?? []).map((i) =>
          i.id === itemId ? { id: i.id, kind: i.kind, at: `${at} mm` } : { id: i.id, kind: i.kind },
        ),
      }).then((r) => {
        if (!r.ok) setHeldClamp(null)
      })
    }
    return {
      handles: toe.map((c) => {
        const axis = clampAxis(c.edge)
        const mine = heldClamp?.itemId === c.id ? heldClamp : undefined
        const at = mine?.at ?? c.at
        const half = Math.min(c.grip, acrossEdge(c.edge, s)) / 2
        const across =
          c.edge === 'vMin' || c.edge === 'uMin'
            ? half
            : (c.edge === 'vMax' ? s.width : s.length) - half
        const anchor: ScenePoint = axis === 0 ? [at, across] : [across, at]
        const shown = at - (xyFrom === 'zero' ? zero[axis] : 0)
        const where = `${EDGE_WORD[c.edge]} ${axis === 0 ? 'X' : 'Y'}${summaryLength(shown, units === 'inch' ? 'in' : 'mm')}`
        return {
          itemId: c.id,
          axis,
          at: at - zero[axis],
          anchor: [anchor[0] - zero[0], anchor[1] - zero[1], c.top] as const,
          caption: m.clampCaption(c.name, where),
          label: m.clampLabel(c.name, where),
          dragging: mine?.dragging ?? false,
        }
      }),
      onSelect: (itemId) => planStore.getState().selectWorkholding({ setupId: setup.id, itemId }),
      onDrag(phase, itemId, wcsAt) {
        const c = toe.find((i) => i.id === itemId)
        if (c === undefined) return
        if (phase === 'cancel') return setHeldClamp(null)
        if (phase === 'start') return setHeldClamp({ itemId, at: c.at, dragging: true })
        const axis = clampAxis(c.edge)
        const at = snapClampAt(wcsAt + zero[axis], edgeLength(c.edge, s), c.width)
        if (phase === 'move') return setHeldClamp({ itemId, at, dragging: true })
        if (Math.abs(at - c.at) < 1e-6) return setHeldClamp(null)
        commit(itemId, at)
      },
      onNudge(itemId, mm) {
        const c = toe.find((i) => i.id === itemId)
        if (c === undefined) return
        const len = edgeLength(c.edge, s)
        const at = Math.min(len, Math.max(0, Math.round((c.at + mm) * 1000) / 1000))
        if (Math.abs(at - c.at) > 1e-6) commit(itemId, at)
      },
    }
  }, [plan, setup, holding, info, heldClamp, units, call, planStore, xyFrom])
  return { holding, heldClamp, clamps }
}
