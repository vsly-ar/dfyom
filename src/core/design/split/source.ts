/**
 * What a split is measured from: the part, not its stock. `splitSource` gives the part without its
 * frame on a block of the frame's size, which everything of a split reads; `isOldFramed` finds the
 * splits made before that on a framed part, whose lines count from the stock. Pure.
 * Doc: docs/modes/split-parts.md#measured-from-the-part
 */
import type { Issue } from '../../../shared/errors/app-error'
import type { LoadedPart } from '../load'
import type { Part } from '../operation'
import type { PartDTO, SplitDTO } from '../part.dto'
import { frameBox, isWholeStock, partBoxStock } from '../workpiece'

/** Is the part smaller than its stock (a frame that is not all of it)? */
export function isFramed({ part, stock }: Pick<LoadedPart, 'part' | 'stock'>): boolean {
  return part.frame !== undefined && !isWholeStock(frameBox(part.frame, stock), stock)
}

/** The part without its frame, one object per part, so that caches by part hold. */
const bare = new WeakMap<Part, Part>()

function withoutFrame(part: Part): Part {
  const cached = bare.get(part)
  if (cached !== undefined) return cached
  const { frame: _, ...rest } = part
  bare.set(part, rest)
  return rest
}

/**
 * The part as its split sees it: a block of its own size. The same object when the part is its
 * stock. Formulas are read with the part itself.
 */
export function splitSource(l: LoadedPart): LoadedPart {
  if (!isFramed(l)) return l
  const { frame: _, ...dto } = l.dto
  return { ...l, dto, part: withoutFrame(l.part), stock: partBoxStock(l.stock, l.part.frame) }
}

/** Was the split made before lines and levels had ids? */
export const isOldSplit = (split: SplitDTO | undefined): split is SplitDTO =>
  split !== undefined && split.levelIds === undefined

/**
 * An old split of a framed part: its lines count from the stock and its operations from the part,
 * so its pieces are wrong. They stay as stored until they are remade.
 * Doc: docs/modes/split-parts.md#old-splits-of-a-framed-part
 */
export const isOldFramed = (l: Pick<LoadedPart, 'dto' | 'part' | 'stock'>): boolean =>
  isOldSplit(l.dto.split) && isFramed(l)

/** Why such a split and its pieces take no change but being remade or removed. */
export const oldSplitIssue = (
  source: Pick<PartDTO, 'name'>,
): Issue & { readonly rule: 'splitFramed' } => ({
  path: ['split'],
  rule: 'splitFramed',
  message: `the lines of ${source.name} were measured from its stock, not from the part, so its pieces have their holes in the wrong place: remake the pieces first (design.split.remake), the cuts stay where they are`,
})
