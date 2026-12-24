// DF1373: the guard of a tiled job's export: what tile 1 machines and a later tile has no copy of.
// It reads the machining view alone and knows nothing of how the copies are made, so that a pass
// that falls out of the tiles is refused, never cut in tile 1 alone without a word. What no tile
// makes (the skin pass) is in no tile's view, so it is no gap. Headless.
// Doc: docs/modes/tiling.md#model
import { planOpLabel } from './labels'
import { PASS_TYPES, type PassType } from './passes/model'
import { passName } from './passes/sections'
import type { PlanDTO, PlanOperationDTO } from './plan.dto'

export interface TileGap {
  /** Tile 1's operation in the machining view. */
  readonly planOperationId: string
  /** "Pocket 1 · Roughing". */
  readonly label: string
}

/** Tile 1's operations that setup `setupId` of machining view `view` holds no copy of. */
export function tileGaps(view: PlanDTO, setupId: string): TileGap[] {
  const setup = view.setups.find((s) => s.id === setupId)
  const leader = view.setups.find((s) => s.id === setup?.tile?.group)
  if (setup === undefined || leader === undefined || leader.id === setup.id) return []
  const copied = new Set(setup.operations.map((o) => o.tileOf))
  return leader.operations.flatMap((o) =>
    o.source === 'aid' || o.aid !== undefined || copied.has(o.id)
      ? []
      : [{ planOperationId: o.id, label: labelOf(view, leader.operations, o) }],
  )
}

/** An operation a pass added is `<op>_<pass>`: named with it. */
function labelOf(
  view: PlanDTO,
  operations: readonly PlanOperationDTO[],
  op: PlanOperationDTO,
): string {
  const at = op.id.lastIndexOf('_')
  const added = op.id.slice(at + 1)
  const of = operations.find((o) => at > 0 && o.id === op.id.slice(0, at)) ?? op
  const label = of.laser?.label ?? planOpLabel(view.design.part, of)
  return (PASS_TYPES as readonly string[]).includes(added)
    ? `${label} · ${passName(added as PassType, undefined)}`
    : label
}
