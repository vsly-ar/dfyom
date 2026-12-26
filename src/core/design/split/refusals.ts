/**
 * What a split does not take yet, refused with its reason instead of making wrong pieces: a part
 * whose frame is not the whole stock (SP1, SP3). Read by `design.split.set`, by every edit of a
 * split part (commands.ts `followSplits`) and by the window's Split menu entry. Pure.
 * Doc: docs/modes/split-parts.md#what-cannot-be-split-yet
 */
import type { Issue } from '../../../shared/errors/app-error'
import type { LoadedPart } from '../load'
import { frameBox, isWholeStock } from '../workpiece'

export type SplitRefusalRule = 'splitFramed'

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
  return undefined
}
