/**
 * Writing a part's named shapes (moved from shape-commands.ts for the file import and its update,
 * v0.6 IM4/IM5): the next free `shape<n>`, the items settled against the part's other shapes, the
 * draft's shape list. Doc: docs/modes/design-v0.3.md#what-a-shape-is
 */
import type { Draft } from 'immer'
import { Err, Ok, type AppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import type { ProjectDoc } from '../project/document'
import type { Quantity } from '../quantity/quantity'
import {
  definitionOf,
  itemToDTO,
  lookupInDtos,
  onlyIncomplete,
  resolveShape,
  withOffsetSources,
  type ShapeLookup,
} from './shape'
import type { ShapeDTO, ShapeItem, ShapeItemDTO } from './shape.dto'
import { agreeFilletMax } from './shape-items'
import { shapesOffsetting } from './shape-users'

/** The number of the next `shape<n>` of a part. */
export function nextShapeNumber(shapes: readonly ShapeDTO[]): number {
  let max = 0
  // owned shapes (patterns P1, `<featureId>_cells`) are not numbered
  for (const s of shapes)
    if (s.owner === undefined) max = Math.max(max, Number(s.id.slice('shape'.length)))
  return max + 1
}

/**
 * Resolves the items of shape `self` (the shape's invariants, offset sources from the part's
 * `shapes`) and returns their DTOs. The shapes offsetting `self` through any chain are resolved
 * again with the new items: one that would no longer resolve refuses the edit, its issues at
 * `shapes.<id>.items.<n>.<param>` (docs/modes/design-llm-first.md#offset-item). A shape that only
 * draws nothing yet (`pathIncomplete`, DF320) is kept: it is empty, not invalid.
 */
export function settleItems(
  port: Region2dPort,
  items: readonly ShapeItem<Quantity>[],
  where: string,
  shapes: readonly ShapeDTO[],
  self: string,
): AppResult<ShapeItemDTO[]> {
  const stored = lookupInDtos(shapes)
  const mine = definitionOf(items)
  const lookup: ShapeLookup = (id) => (id === self ? mine : stored(id))
  const r = resolveShape(port, withOffsetSources(mine, lookup, new Set([self])))
  // DF320: a shape whose paths draw nothing yet is kept (built segment by segment)
  if (r.isErr() && !onlyIncomplete(r.unwrapErr().issues))
    // DF525: a refused fillet's `max` is the one the editor's "Use R" offers
    return Err(
      r
        .unwrapErr()
        .mapIssues((i) => agreeFilletMax(mine, i))
        .withContext(where),
    )
  for (const id of shapesOffsetting({ shapes }, self)) {
    const def = lookup(id)
    if (def === undefined) continue
    const d = resolveShape(port, withOffsetSources(def, lookup, new Set([id])))
    if (d.isErr())
      return Err(
        d
          .unwrapErr()
          .prefixIssues('shapes', id)
          .withContext(where, { dependant: id, offsets: self }),
      )
  }
  return Ok(items.map(itemToDTO))
}

/** The part's shape list in the draft (created on the first shape). */
export function draftShapes(draft: Draft<ProjectDoc>, partId: string): ShapeDTO[] {
  const part = draft.parts[partId]!
  part.shapes ??= []
  return part.shapes
}
