// A click on a surface of the part in Plan's 3D view selects the plan operation that cut it, not
// framed (the user looks at it); the raw stock, and a click while a bed hole or an alignment point
// is picked, leave the selection.
// Doc: docs/conventions/ui.md#selection-and-picking
import { useCallback } from 'react'
import type { AppMode } from '../../../../core/modes'
import type { SurfaceTarget } from '../../viewport'
import { currentSetup } from './model'
import { operationOfSurface } from './plan-highlight'
import { usePlanState, usePlanStore } from './plan-store'
import { usePlanSelection } from './usePlan'
import { useScenePlan } from './useScenePlan'

export function usePlanSurfaceClick(mode: AppMode): (target: SurfaceTarget) => void {
  const plan = useScenePlan(mode)
  const [selected, select] = usePlanSelection()
  const last = usePlanState((s) => s.lastSelection)
  const picking = usePlanState(
    (s) => s.bedHolePick !== undefined || s.pickingAlignment !== undefined,
  )
  const store = usePlanStore()
  return useCallback(
    ({ operation }) => {
      if (plan === undefined || picking) return
      const setup = currentSetup(plan, selected, last)
      const id = operationOfSurface(plan, setup, selected, operation)
      if (id === undefined || id === selected) return
      store.getState().pickedInView(id)
      select(id)
    },
    [plan, picking, selected, last, store, select],
  )
}
