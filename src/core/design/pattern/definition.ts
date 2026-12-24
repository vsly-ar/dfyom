/**
 * A pattern record as the resolver reads it (layout.ts `PatternDefinition`): the items of its cell,
 * its boundary and the pattern it stands on in place of their shape ids, so the pattern follows
 * edits of those shapes (the definition is the cache key). Read for the owned shape `<id>_cells`
 * (placement.ts) and, DF1365, for an Outline's `<id>_lines` (engraving/resolve.ts).
 * Doc: docs/modes/patterns.md#owned-shape-and-operations, docs/modes/patterns.md#custom-shapes-df1365
 */
import { fail, Ok, type AppResult } from '../../../shared/result'
import type { Part } from '../operation'
import type { PatternRecord } from '../shape.dto'
import { definitionOf, type ShapeDefinition } from '../shape'
import type { PatternDefinition } from './layout'

export function patternDefinition(
  p: PatternRecord,
  shapes: Part['shapes'],
  /** Owned shapes being nested (P4 stacks): a cycle is a corrupt part, not a hang. */
  seen: ReadonlySet<string> = new Set(),
): AppResult<PatternDefinition> {
  const missing = (shapeId: string) =>
    fail('internal.unexpected', `shape ${shapeId} is not loaded`, {
      where: 'patternDefinition',
      data: { shapeId },
    })
  let cell: ShapeDefinition
  if ('item' in p.cell) cell = [p.cell.item]
  else {
    const c = shapes?.get(p.cell.shapeId)
    if (c === undefined) return missing(p.cell.shapeId)
    cell = definitionOf(c.items, shapes, p.cell.shapeId)
  }
  // a boundary shape (patterns P2) is carried by its items too, so its edits restale
  let area: { items: ShapeDefinition; center: [number, number]; rotation: number } | undefined
  if (p.area !== undefined) {
    const a = shapes?.get(p.area.shapeId)
    if (a === undefined) return missing(p.area.shapeId)
    area = {
      items: definitionOf(a.items, shapes, p.area.shapeId),
      center: p.area.center,
      rotation: p.area.rotation,
    }
  }
  // a stacked pattern (patterns P4) nests the definition of the one below it
  let floor: readonly [PatternDefinition] | undefined
  if (p.floor !== undefined) {
    const below = shapes?.get(p.floor)?.pattern
    if (seen.has(p.floor) || below === undefined) return missing(p.floor)
    const d = patternDefinition(below, shapes, new Set([...seen, p.floor]))
    if (d.isErr()) return d
    floor = [d.unwrap()]
  }
  const { cell: _, area: _a, floor: _f, ...rest } = p
  return Ok({
    kind: 'pattern',
    op: 'add',
    ...rest,
    cell,
    ...(area === undefined ? {} : { area }),
    ...(floor === undefined ? {} : { floor }),
  })
}
