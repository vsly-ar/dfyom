/**
 * What a split does not take yet, refused with its reason instead of making wrong pieces: a part
 * whose frame is not the whole stock (SP1, SP3), and one with a slope or a cut on a user plane (SL4,
 * SP13: a piece names a plane it does not have, or misses the cut). Read by `design.split.set`, by every edit of a
 * split part (commands.ts `followSplits`) and by the window's Split menu entry. Pure.
 * Doc: docs/modes/split-parts.md#what-cannot-be-split-yet
 */
import type { Issue } from '../../../shared/errors/app-error'
import { disabledState } from '../disabled'
import type { LoadedPart } from '../load'
import { SurfaceTable } from '../surfaces'
import { frameBox, isWholeStock } from '../workpiece'

export type SplitRefusalRule = 'splitFramed' | 'splitSlope'

/** Why the part cannot be split, as the command's issue; undefined: it can. */
export function splitRefusal(
  l: Pick<LoadedPart, 'dto' | 'part' | 'stock'>,
): (Issue & { readonly rule: SplitRefusalRule }) | undefined {
  if (l.part.frame !== undefined && !isWholeStock(frameBox(l.part.frame, l.stock), l.stock))
    return {
      path: ['split'],
      rule: 'splitFramed',
      message: `${l.dto.name} is smaller than its stock, and such a part cannot be split yet: set its length and width to the stock's first (design.part.update { frame: null })`,
    }
  const sloped = slopedOperations(l)
  if (sloped.length > 0)
    return {
      path: ['split'],
      rule: 'splitSlope',
      message: `${l.dto.name} has cuts on a slope (${sloped.join(', ')}), and pieces do not take them yet: remove or disable them, or design the pieces as parts of their own`,
      params: { operationIds: sloped },
    }
  return undefined
}

/** The enabled operations with a sloped floor or on a user plane (or on a floor made there). */
function slopedOperations(l: Pick<LoadedPart, 'dto' | 'part' | 'stock'>): string[] {
  const { operations: ops, shapes, planes } = l.part
  if ((planes ?? []).length === 0) return []
  const off = disabledState(l.dto).operations
  const table = SurfaceTable.build(ops, l.stock, shapes, planes)
  return ops
    .filter((o) => !off.has(o.id))
    .filter(
      (o) =>
        ('slope' in o && o.slope !== undefined) ||
        table.get(o.on).mapOr(false, (e) => e.plane !== undefined),
    )
    .map((o) => o.id)
}
