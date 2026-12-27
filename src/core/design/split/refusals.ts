/**
 * What a split does not take yet, refused with its reason instead of making wrong pieces: a part
 * with a slope or a cut on a user plane (SL4, SP13: a piece names a plane it does not have, or
 * misses the cut), or on a round bar (DF1532). Read by `design.split.set`, by every edit of a
 * split part (commands.ts `followSplits`) and by the window's Split menu entry. Pure.
 * Doc: docs/modes/split-parts.md#what-cannot-be-split-yet
 */
import type { Issue } from '../../../shared/errors/app-error'
import { disabledState } from '../disabled'
import type { LoadedPart } from '../load'
import { SurfaceTable } from '../surfaces'

export type SplitRefusalRule = 'splitSlope' | 'splitBar'

/** Why the part cannot be split, as the command's issue; undefined: it can. */
export function splitRefusal(
  l: Pick<LoadedPart, 'dto' | 'part' | 'stock'>,
): (Issue & { readonly rule: SplitRefusalRule }) | undefined {
  // DF1532: pieces are blocks of the source's sizes; a round bar has no flat faces to join
  if (l.stock.shape === 'roundBar')
    return {
      path: ['split'],
      rule: 'splitBar',
      message: `${l.dto.name} is cut from a round bar, and a round bar cannot be split yet: use a block`,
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
