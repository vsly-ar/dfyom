// The plan scene's placement overlays for the window's setup (pure): its frame on the part
// (`setupPlacement`), DF184's tile window, DF198 SP4's travel and reach (reach-outline.ts), BH2's
// bed holes through the placement with BH3's matched holes marked (bed-overlay.ts, bed-pick.ts) and
// BH4's hole targets while a field picks a bed hole.
// Docs: docs/modes/stock-placement.md#ui-sketch, docs/modes/bed-hole-pattern.md#2-see-the-bed
import { localStock } from '../../../../core/geometry/face'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { setupXY } from '../../../../core/plan/aids'
import { boltHoles } from '../../../../core/plan/workholding/bed-bolts'
import { setupDirection } from '../../../../core/plan/setups'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { RunScene } from '../../viewport'
import { bedHoleTargets, bedOverlay } from './bed-overlay'
import { bedMarks, placementBed } from './bed-pick'
import { loadedPlanOf, planStockSize, setupPlacement, setupZeroOf } from './model'
import type { PlanData, PlanState, SetupAlignmentView } from './plan-store'
import { reachOutline } from './reach-outline'
import { tileWindowOverlay } from './tile-window'
import type { SetupHolding } from './useClampDrag'

export type PlacementOverlays = Pick<
  RunScene,
  'frame' | 'tileWindow' | 'reach' | 'bed' | 'pickTargets'
>

export interface PlacementInput {
  readonly doc: ProjectDoc
  readonly plan: PlanDTO
  readonly setup: SetupDTO
  /** The setup's zero (`data.alignment`). */
  readonly info: SetupAlignmentView | undefined
  readonly alignmentSources: PlanData['alignmentSources']
  /** BH3: the bed-hole pick panel's placement, drawn instead of the stored one while open. */
  readonly placementPreview: PlanState['placementPreview']
  /** BH3: the last applied pick per setup. */
  readonly bedPicks: PlanState['bedPicks']
  /** BH4: a field picking a bed hole. */
  readonly bedHolePick: PlanState['bedHolePick']
  /** The setup's workholding (its bolts' holes are marked). */
  readonly holding: SetupHolding | undefined
  readonly units: UnitSystem
  /** BH4: a picked hole ends the pick. */
  readonly onPickEnd: () => void
}

/** The setup's placement overlays; a key is absent when it has nothing to draw. */
export function placementOverlays(input: PlacementInput): PlacementOverlays {
  const { doc, plan, setup, info, placementPreview, bedPicks, bedHolePick, holding, units } = input
  const stock = planStockSize(doc, plan)
  if (stock === undefined) return {}
  const zero = setupZeroOf(setup, info)
  // DF184: the shown tile's window band and its group's boundaries
  const tileWindow = tileWindowOverlay(setup, stock, zero)
  // DF198 SP4: a placed setup's travel and reach, the stock past the reach tinted
  const placed =
    placementPreview?.setupId === setup.id ? placementPreview.placement : setup.placement
  const loaded = placed === undefined ? undefined : loadedPlanOf(doc, plan)
  const frame = setupPlacement(setup, stock, zero, plan.design.part.planes)
  if (loaded === undefined) return { frame, ...(tileWindow === undefined ? {} : { tileWindow }) }
  const reach = reachOutline(placed, loaded.machine, setupXY(setup, stock), zero)
  // DF198 BH2: the bed's holes through the placement (columns or rows with one placed axis);
  // BH3: the holes it matches marked (the pick in progress while previewing, else the last one)
  const pickBed = placementBed(
    loaded.machine,
    (input.alignmentSources.find((a) => a.setupId === setup.id)?.sources ?? [])
      .filter((src) => src.kind === 'hole')
      .map((src) => ({ name: src.name, at: src.at })),
  )
  const marked =
    pickBed === undefined
      ? []
      : bedMarks(
          pickBed,
          placed,
          setupXY(setup, stock),
          placementPreview?.setupId === setup.id
            ? { ...bedPicks[setup.id], ...placementPreview.pick }
            : bedPicks[setup.id],
        )
  const thickness = localStock(setupDirection(setup), stock).thickness
  const bed = bedOverlay(
    placed,
    loaded.machine,
    setupXY(setup, stock),
    thickness,
    zero,
    marked,
    holding === undefined ? [] : boltHoles(holding.items),
  )
  // DF198 BH4: while a field picks a bed hole, every hole in the travel is a target
  const pickTargets =
    bedHolePick?.setupId !== setup.id
      ? undefined
      : bedHoleTargets(bedHolePick, placed, loaded.machine, thickness, zero, units, input.onPickEnd)
  return {
    frame,
    ...(tileWindow === undefined ? {} : { tileWindow }),
    ...(reach === undefined ? {} : { reach }),
    ...(bed === undefined ? {} : { bed }),
    ...(pickTargets === undefined ? {} : { pickTargets }),
  }
}
