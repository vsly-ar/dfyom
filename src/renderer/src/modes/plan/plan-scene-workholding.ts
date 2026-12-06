// The plan scene's workholding overlay for the window's setup (pure): its items, the open item's
// keep-out and collision hits (workholding-scene.ts), a dragged clamp drawn where it is held and
// the toe clamps' drag handles (useClampDrag.ts), shifted into the setup's WCS.
// Docs: docs/modes/workholding.md#ui-summary, docs/modes/workholding.md#toe-clamp-drag-x2-6
import type { PlanWarning } from '../../../../core/plan/checks'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import type { RunScene } from '../../viewport'
import type { PlanState } from './plan-store'
import type { ClampDragState } from './useClampDrag'
import { clampAxis, moveClamp, shiftOverlay, workholdingOverlay } from './workholding-scene'

export function sceneWorkholding({
  setup,
  zero,
  selected,
  openItem,
  warnings,
  drag,
}: {
  setup: SetupDTO
  /** The setup's work zero in its frame (`setupZeroOf`). */
  zero: readonly [number, number]
  selected: string | null
  /** The workholding item open in the inspector (`workholdingItem`). */
  openItem: PlanState['workholdingItem']
  warnings: readonly PlanWarning[]
  drag: ClampDragState
}): RunScene['workholding'] {
  const { holding, heldClamp, clamps } = drag
  // workholding.md#ui-summary: the setup's items, the open item's keep-out, collision hits;
  // a dragged clamp drawn where it is held (X2-6)
  const overlay =
    holding === undefined
      ? undefined
      : workholdingOverlay(
          holding,
          setup.id,
          openItem?.setupId === setup.id ? openItem.itemId : undefined,
          warnings,
          // design review R8 (D75): an operation or an open item is selected; the setup itself
          // selected (its Workholding group in view) keeps every clamp drawn and draggable
          (selected !== null && selected !== setup.id) || openItem?.setupId === setup.id,
        )
  const heldItem = holding?.items.find((i) => i.id === heldClamp?.itemId)
  const moved =
    overlay === undefined || heldClamp === null || heldItem?.kind !== 'toeClamp'
      ? overlay
      : moveClamp(overlay, heldItem.id, clampAxis(heldItem.edge), heldClamp.at - heldItem.at)
  const shifted = shiftOverlay(moved, zero)
  return shifted === undefined ? undefined : clamps === undefined ? shifted : { ...shifted, clamps }
}
