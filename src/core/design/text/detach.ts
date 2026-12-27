/**
 * `design.text.detach` (docs/modes/text.md#detach): the text becomes plain geometry. Its letters go
 * into named shapes the Shape Editor edits (an outline font: one shape with every contour; a
 * single-line font: one shape per stroke, an open path being the only item of its shape) and its
 * operation stays in place as a plain one under the same id, so plans, chamfers and surfaces that
 * refer to it keep working. The cut is the same; the string, the font and the glyphs are gone.
 */
import { Err, fail, None, Ok, type AppResult } from '../../../shared/result'
import { z } from 'zod'
import { defineCommand } from '../../commands/define'
import { chainBounds, regionLoops, type Path } from '../../geometry/2d/model'
import type { UnitSystem } from '../../project/document'
import { Rational } from '../../quantity/rational'
import { PartArg, Warnings, withWarnings, writeOperationList } from '../commands'
import { refuseNestedFeature } from '../feature-commands'
import { derivedLength } from '../hole'
import { nextIdNumber } from '../last-ids'
import { loadPart } from '../load'
import { CENTRE_ANCHOR, ID_PREFIX, type Operation, type Point, type Shape } from '../operation'
import { LINE_PATHS_MAX } from '../part.dto'
import { placeShape } from '../placement'
import { SHAPE_ITEMS_MAX, type ShapeDTO, type ShapeItem } from '../shape.dto'
import { itemQuantities, regionItems, strokeItem } from '../shape-import'
import { requirePort, shapeName } from '../shape'
import { draftShapes, settleItems } from '../shape-store'
import { glyphsId } from './text'

/** Strokes a single-line text may have to be detached: every one becomes a named shape. */
export const DETACH_STROKES_MAX = 500

const WHERE = 'design.text.detach'

/** A face point as a placement centre (1 nm). */
function at(x: number, y: number, units: UnitSystem): Point {
  const q = (v: number) =>
    derivedLength(Rational.create(BigInt(Math.round(v * 1e6)), 1_000_000n).unwrap(), units).unwrap()
  return [q(x), q(y)]
}

export const textDetach = defineCommand({
  kind: 'document',
  name: 'design.text.detach',
  summary: 'Turn a text into plain named shapes and operations.',
  title: () => 'Detach text',
  machine: false,
  // UI only (tools/list budget): an agent adds shapes of its own
  agentTool: false,
  args: z.object({ ...PartArg, featureId: z.string() }),
  result: z.object({
    operationIds: z.array(z.string()),
    shapeIds: z.array(z.string()),
    warnings: Warnings,
  }),
  run(draft, args, ctx) {
    const loaded = loadPart(draft, args.partId, WHERE)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const bad = (path: string, rule: string, message: string, params = {}) =>
      fail('input.malformed', message, {
        issues: [{ path: [path], rule, message, params }],
        where: WHERE,
      })
    if (!l.features.some((f) => f.feature.id === args.featureId && f.feature.kind === 'text'))
      return bad('featureId', 'unknownFeature', 'no such text')
    const nested = refuseNestedFeature(l, args.featureId, WHERE)
    if (nested.isErr()) return nested
    const needed = requirePort(ctx.services.region2d, WHERE)
    if (needed.isErr()) return needed
    const port = needed.unwrap()
    const i = l.part.operations.findIndex(
      (o) => o.owner.isSome() && o.owner.unwrap().featureId === args.featureId,
    )
    const op = l.part.operations[i]
    const place = op?.kind === 'pocket' ? op.shape : op?.kind === 'line' ? op.paths[0] : undefined
    if (op === undefined || place === undefined || !('shapeId' in place))
      return fail('internal.unexpected', 'the text has no operation', { where: WHERE })
    // Clones, a plain operation or another shape may place the letters too
    const id = glyphsId(args.featureId)
    const users = [
      ...l.dto.operations.filter((o) => o.id !== op.id),
      ...(l.dto.shapes ?? []).filter((x) => x.id !== id),
    ].filter((o) => JSON.stringify(o).includes(`"${id}"`))
    if (users.length > 0)
      return bad(
        'featureId',
        'textUsed',
        `${users.map((o) => o.name).join(', ')} uses its letters`,
        {
          names: users.map((o) => o.name).join(', '),
        },
      )
    const placed = placeShape(port, place, l.part.shapes)
    if (placed.isErr()) return Err(placed.unwrapErr().withContext(WHERE))
    const { outline, centre } = placed.unwrap()
    const strokes: readonly Path[] =
      outline.kind === 'paths' ? outline.paths : outline.kind === 'path' ? [outline.path] : []
    if (strokes.length > DETACH_STROKES_MAX)
      return bad('featureId', 'textStrokes', `more than ${DETACH_STROKES_MAX} strokes`, {
        max: DETACH_STROKES_MAX,
        actual: strokes.length,
      })

    const others = (l.dto.shapes ?? []).filter((s) => s.id !== id)
    const made: ShapeDTO[] = []
    /** A named shape of `items`, placed by its box's middle: where `chains` are now. */
    const shapeOf = (items: ShapeItem<number>[], chains: readonly Path[]): AppResult<Shape> => {
      const n = nextIdNumber(
        draft,
        args.partId,
        'shape',
        made.map((s) => s.id),
      )
      const shapeId = `shape${n}`
      const own = itemQuantities(items, l.units)
      if (own.isErr()) return Err(own.unwrapErr().withContext(WHERE))
      const dtos = settleItems(port, own.unwrap(), WHERE, [...others, ...made], shapeId)
      if (dtos.isErr()) return Err(dtos.unwrapErr())
      made.push({ id: shapeId, name: shapeName(n), items: dtos.unwrap() })
      const { min, max } = chainBounds(chains.flatMap((c) => c.elements))!
      return Ok({
        kind: 'named',
        center: at(centre[0] + (min[0] + max[0]) / 2, centre[1] + (min[1] + max[1]) / 2, l.units),
        anchor: CENTRE_ANCHOR,
        shapeId,
        rotation: None,
        mirror: false,
      })
    }

    const plain = { owner: None }
    const next: Operation[] = []
    if (outline.kind === 'region') {
      const items = regionItems(outline.region)
      if (items.length > SHAPE_ITEMS_MAX)
        return bad('featureId', 'textStrokes', `more than ${SHAPE_ITEMS_MAX} contours`, {
          max: SHAPE_ITEMS_MAX,
          actual: items.length,
        })
      const shape = shapeOf(items, regionLoops(outline.region))
      if (shape.isErr()) return shape
      next.push(
        op.kind === 'pocket'
          ? { ...op, ...plain, shape: shape.unwrap() }
          : ({ ...op, ...plain, paths: [shape.unwrap()] } as Operation),
      )
    } else if (op.kind === 'line') {
      const paths: Shape[] = []
      for (const path of strokes) {
        const shape = shapeOf([strokeItem(path)], [path])
        if (shape.isErr()) return shape
        paths.push(shape.unwrap())
      }
      // a Line takes `LINE_PATHS_MAX` paths: a longer text goes on in further Lines behind it
      const first = nextIdNumber(draft, args.partId, ID_PREFIX.line)
      for (let k = 0; k * LINE_PATHS_MAX < paths.length; k++)
        next.push({
          ...op,
          ...plain,
          ...(k === 0
            ? {}
            : { id: `${ID_PREFIX.line}${first + k - 1}`, name: `${op.name} ${k + 1}` }),
          paths: paths.slice(k * LINE_PATHS_MAX, (k + 1) * LINE_PATHS_MAX) as never,
        })
    }

    const ops = [...l.part.operations.slice(0, i), ...next, ...l.part.operations.slice(i + 1)]
    const target = draft.parts[args.partId]!
    target.features = target.features!.filter((f) => f.id !== args.featureId)
    if (target.features.length === 0) delete target.features
    const shapes = draftShapes(draft, args.partId)
    shapes.splice(
      shapes.findIndex((s) => s.id === id),
      1,
      ...made,
    )
    writeOperationList(target.operations, ops)
    return withWarnings(
      { operationIds: next.map((o) => o.id), shapeIds: made.map((s) => s.id) },
      l,
      ops,
      ctx,
      WHERE,
      l.features.filter((f) => f.feature.id !== args.featureId),
    )
  },
})
