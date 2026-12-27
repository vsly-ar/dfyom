/**
 * Shape commands and queries (v0.3 K2): `design.shape.add/update/item.update/remove/convert`,
 * `design.shape.import` (I1), `design.shape.list/get`. Doc: docs/modes/design-v0.3.md#commands-and-queries-v03,
 * docs/architecture/shapes.md#implementation-k2
 *
 * `document` commands (one gesture = one undo step). Item quantities arrive as entered and are
 * parsed against the stock's faces (a shape belongs to the part, not to an operation, so its
 * formulas may name `stock.*` surfaces only). Every edit resolves the shape synchronously through
 * the 2D port (`services.region2d`; absent = the commands fail) and is refused with
 * `model.invariant` issues at `items.<n>.<param>` when it does not resolve. Results carry the
 * part's DFM warnings like every design command.
 */
import type { Draft } from 'immer'
import { z } from 'zod'
import { collect, Err, fail, None, Ok, type AppResult } from '../../shared/result'
import { defineCommand, defineQuery, type AnyCommand, type QueryDef } from '../commands/define'
import { listedAs } from '../commands/json-schema'
import type { CommandContext } from '../commands/context'
import type { ReferenceResolver } from '../expression/evaluate'
import { quantityFromSource, reevaluate } from '../expression/quantity'
import type { Region2dPort } from '../geometry/2d/port'
import { NAME_MAX, quantityFromDTO } from '../library/item'
import type { ProjectDoc, UnitSystem } from '../project/document'
import type { Quantity } from '../quantity/quantity'
import type { QuantityDTO } from '../quantity/quantity.dto'
import { findOperation, refuseOwned, Warnings, withWarnings, writeOperationList } from './commands'
import { loadPart, type LoadedPart } from './load'
import {
  CENTRE_ANCHOR,
  DEFAULTS,
  fieldContext,
  isInlinePath,
  type FieldKind,
  type Operation,
  type Shape,
} from './operation'
import { nextIdNumber } from './last-ids'
import { inlineElement, inlineGeometry } from './line-inline'
import { OperationIdSchema, PartIdSchema } from './part.dto'
import {
  definitionOf,
  lookupInDtos,
  mapItem,
  requirePort,
  resolveShape,
  shapeFromDTO,
  shapeName,
  shapeSummary,
  withOffsetSources,
} from './shape'
import {
  ShapeDtoSchema,
  ShapeIdSchema,
  ShapeItemArgSchema,
  ShapeSrcSchema,
  SHAPE_ITEMS_MAX,
  type ShapeDTO,
  type ShapeItem,
  type ShapeOp,
  type ShapeSegment,
  type ShapeItemDTO,
} from './shape.dto'
import { featuresUsingShape, operationsUsingShape, shapesOffsetting } from './shape-users'
import { SurfaceTable } from './surfaces'
import { AdjustedSchema, ROUND, settleRound, type Adjusted } from './round'
import { sectionShapeItems } from './shape-import'
import { itemEditTitle } from './shape-edit-title'
import { bareNamesOf } from './variables'
import { draftShapes, settleItems } from './shape-store'
import { runUpdate, SourceDiffSchema, updateArgs } from './shape-source-update'
import {
  ImportedPartSchema,
  PlacementSchema,
  prepareFile,
  runFile,
  type PreparedFile,
} from './shape-file-import'
import {
  FaceArg,
  fitOptions,
  fittedSection,
  lengthArg,
  referenceView,
  sectionName,
  resolveFace,
  storedPlacement,
  targetReference,
  referenceShapesOf,
} from './reference-find'
import { regionAsLoops } from './reference-voids'
import type { FittedLoop } from './reference-section'
import { sectionShapes } from './section-shapes'
import { partFaceShift } from './workpiece'
import { chainBounds, type ArcElement, type Bounds2 } from '../geometry/2d/model'
import { SvgImportReportSchema } from '../import/svg/task'
import { DxfImportReportSchema } from '../import/dxf/task'
import { DxfLayerRowSchema } from './dxf-layers'
import { issueSummary } from '../../shared/errors/app-error'
import { pushAll } from '../../shared/long-arrays'

// ── args ────────────────────────────────────────────────────────────────────────────────────

const PartArg = { partId: PartIdSchema }
const ShapeArg = { partId: PartIdSchema, shapeId: ShapeIdSchema }
const NameArg = z.string().min(1).max(NAME_MAX)
const ItemsArg = z
  .array(ShapeItemArgSchema)
  .min(1)
  .max(SHAPE_ITEMS_MAX)
  .describe('In order, each combined with those before by its op')

// ── parsing ─────────────────────────────────────────────────────────────────────────────────

type ParamPath = readonly (string | number)[]

/** Field kind of an item quantity by its parameter path. */
function kindOf(path: ParamPath): FieldKind {
  const key = path[0]
  // FR8: a repeat's count is a number, its angle an angle, its points lengths
  if (key === 'repeat')
    return path[1] === 'count' ? 'scalar' : path[1] === 'angle' ? 'angle' : 'length'
  // smoothing (shape curves DF458): `cornerSmooth`, a segment's or a fillet's `smooth`
  if (key === 'cornerSmooth' || path[path.length - 1] === 'smooth') return 'scalar'
  return key === 'rotation' ? 'angle' : key === 'sides' ? 'scalar' : 'length'
}

/** The resolver of shape formulas: the stock's faces only (no operation surfaces). */
function shapeResolver(l: LoadedPart): ReferenceResolver {
  return SurfaceTable.build(l.part.operations, l.stock).resolver(0, l.variables)
}

/** An item arg's Round intent (DF120): the `round` flag, or `"round"` as its radius. */
interface RoundIntent {
  readonly round: boolean | undefined
  readonly radiusGiven: boolean
}

/**
 * Splits a rectangle item arg into the arg without its Round intent (`round` and a `"round"`
 * radius removed, so the radius takes its default or stored value) and the intent.
 */
function takeRound(arg: unknown): [Record<string, unknown>, RoundIntent] {
  const a = arg as Record<string, unknown>
  if (a['kind'] !== 'rectangle') return [a, { round: undefined, radiusGiven: false }]
  const { round, ...rest } = a
  const sentinel = rest['cornerRadius'] === ROUND
  if (sentinel) delete rest['cornerRadius']
  return [
    rest,
    {
      round: sentinel ? true : (round as boolean | undefined),
      radiusGiven: !sentinel && rest['cornerRadius'] !== undefined,
    },
  ]
}

/**
 * The DF120 apply rule on parsed items (round.ts `settleRound`): each rectangle's radius and
 * Round flag from its intent and its previous version (`prevs[k]`, same kind only).
 */
function settleItemRounds(
  items: readonly ShapeItem<Quantity>[],
  intents: readonly (readonly [unknown, RoundIntent])[],
  prevs: readonly (ShapeItem<Quantity> | undefined)[],
  first: number,
  units: UnitSystem,
): { items: ShapeItem<Quantity>[]; adjusted: Adjusted[] } {
  const adjusted: Adjusted[] = []
  const out = items.map((item, k): ShapeItem<Quantity> => {
    if (item.kind !== 'rectangle') return item
    const p = prevs[k]
    const intent = intents[k]![1]
    const r = settleRound(
      {
        length: item.length,
        width: item.width,
        cornerRadius: item.cornerRadius,
        radiusGiven: intent.radiusGiven,
        round: intent.round,
        units,
        path: `items.${first + k}.cornerRadius`,
      },
      p?.kind === 'rectangle'
        ? {
            length: p.length,
            width: p.width,
            cornerRadius: p.cornerRadius,
            round: p.round === true,
          }
        : undefined,
    )
    if (r.adjusted !== undefined) adjusted.push(r.adjusted)
    const { round: _round, ...rest } = item
    return { ...rest, cornerRadius: r.cornerRadius, ...(r.round ? { round: true as const } : {}) }
  })
  return { items: out, adjusted }
}

const adjustedOf = (adjusted: readonly Adjusted[]): { adjusted?: Adjusted[] } =>
  adjusted.length > 0 ? { adjusted: [...adjusted] } : {}

/** Fills the defaults an item arg may leave out (`op` add, rectangle `cornerRadius`, …). */
function withDefaults(arg: unknown, units: UnitSystem): ShapeItem<Quantity | string> {
  // args leave defaults out; a merged stored item has them all
  const a = arg as { kind: string; op?: ShapeOp; cornerRadius?: unknown; closed?: boolean }
  const op = a.op ?? 'add'
  if (a.kind === 'rectangle')
    return {
      ...a,
      op,
      cornerRadius: a.cornerRadius ?? DEFAULTS.cornerRadius[units],
    } as ShapeItem<string>
  if (a.kind === 'path') {
    const segments = (a as unknown as { segments: { kind: string; cw?: boolean }[] }).segments
    return {
      ...a,
      op,
      closed: a.closed ?? true,
      segments: segments.map((s) => (s.kind === 'arc' ? { ...s, cw: s.cw ?? false } : s)),
    } as ShapeItem<string>
  }
  return { ...a, op } as ShapeItem<string>
}

/**
 * Parses items whose quantities are sources (strings) or already loaded; every error is
 * collected with its `items.<n>.<param>` path.
 */
function parseItems(
  items: readonly ShapeItem<Quantity | string>[],
  first: number,
  units: UnitSystem,
  resolver: ReferenceResolver,
): AppResult<ShapeItem<Quantity>[]> {
  const errors: AppResult<unknown>[] = []
  const out = items.map((item, k) =>
    mapItem(item, (v, path): Quantity => {
      if (typeof v !== 'string') return v
      const r = quantityFromSource(v, fieldContext(kindOf(path), units), resolver).mapErr((e) =>
        e.prefixIssues('items', first + k, ...path),
      )
      errors.push(r)
      return r.unwrapOr(undefined as unknown as Quantity)
    }),
  )
  const bad = errors.filter((r) => r.isErr()).map((r) => r.unwrapErr())
  if (bad.length === 0) return Ok(out)
  if (bad.every((e) => e.code === 'model.invariant') || bad.length > 1) {
    // one error with every issue (the first error's code when they differ)
    const issues = bad.flatMap((e) => e.issues)
    return fail(bad[0]!.code, issueSummary(issues), { issues })
  }
  return Err(bad[0]!)
}

/** A stored item as the model (quantities loaded). */
function loadItem(dto: ShapeItemDTO, n: number): AppResult<ShapeItem<Quantity>> {
  const errors: AppResult<unknown>[] = []
  const item = mapItem(dto, (q: QuantityDTO, path) => {
    const r = quantityFromDTO(q, 'items', n, ...path)
    errors.push(r)
    return r.unwrapOr(undefined as unknown as Quantity)
  })
  const bad = errors.find((r) => r.isErr())
  return bad === undefined ? Ok(item) : Err(bad.unwrapErr())
}

// ── loading and writing ─────────────────────────────────────────────────────────────────────

interface ShapeContext {
  readonly loaded: LoadedPart
  readonly port: Region2dPort
  readonly shapes: readonly ShapeDTO[]
}

function load(
  doc: ProjectDoc,
  partId: string,
  ctx: { services: CommandContext['services'] },
  where: string,
): AppResult<ShapeContext> {
  const port = requirePort(ctx.services.region2d, where)
  if (port.isErr()) return port
  const loaded = loadPart(doc, partId, where)
  if (loaded.isErr()) return loaded
  const shapes = loaded.unwrap().dto.shapes ?? []
  const ids = new Set<string>()
  for (const s of shapes) {
    if (ids.has(s.id))
      return fail('input.malformed', `part ${partId} has two shapes ${s.id}`, {
        where,
        data: { partId, shapeId: s.id },
      })
    ids.add(s.id)
  }
  return Ok({ loaded: loaded.unwrap(), port: port.unwrap(), shapes })
}

function findShape(shapes: readonly ShapeDTO[], shapeId: string, where: string): AppResult<number> {
  const i = shapes.findIndex((s) => s.id === shapeId)
  if (i >= 0) return Ok(i)
  return fail('input.malformed', `${shapeId}: no such shape in the part`, {
    issues: [{ path: ['shapeId'], rule: 'unknownShape', message: 'no such shape in the part' }],
    where,
  })
}

// ── project variables (FR7) ─────────────────────────────────────────────────────────────────

/**
 * FR7: the part's shapes with every item quantity that uses one of `names` read again (the stock's
 * faces and the new variables), each changed shape checked as `design.shape.update` checks it
 * (a Round rectangle follows its sizes, DF120). Errors at `shapes.<id>.items.<n>.<param>`.
 * `undefined` when no shape uses them. Doc: docs/modes/variables.md#change
 */
export function shapesAfterVariables(
  loaded: LoadedPart,
  port: Region2dPort | undefined,
  names: ReadonlySet<string>,
  where: string,
): AppResult<{ shapes: ShapeDTO[]; adjusted: Adjusted[] } | undefined> {
  const before = loaded.dto.shapes ?? []
  const uses = (dto: ShapeItemDTO): boolean => {
    let found = false
    mapItem(dto, (q: QuantityDTO) => {
      if (!found && bareNamesOf(q).some((n) => names.has(n))) found = true
      return q
    })
    return found
  }
  if (!before.some((s) => s.items.some(uses))) return Ok(undefined)
  const p = requirePort(port, where)
  if (p.isErr()) return p
  const resolver = shapeResolver(loaded)
  const shapes = [...before]
  const adjusted: Adjusted[] = []
  for (const [i, shape] of before.entries()) {
    if (!shape.items.some(uses)) continue
    const prevs: ShapeItem<Quantity>[] = []
    const items: ShapeItem<Quantity>[] = []
    for (const [k, dto] of shape.items.entries()) {
      const prev = loadItem(dto, k)
      if (prev.isErr()) return Err(prev.unwrapErr().prefixIssues('shapes', shape.id))
      prevs.push(prev.unwrap())
      const errors: AppResult<unknown>[] = []
      items.push(
        mapItem(prev.unwrap(), (q, path) => {
          if (!bareNamesOf(q.toDTO()).some((n) => names.has(n))) return q
          const r = reevaluate(q, resolver).mapErr((e) =>
            e.prefixIssues('shapes', shape.id, 'items', k, ...path),
          )
          errors.push(r)
          return r.unwrapOr(q)
        }),
      )
      const bad = errors.find((r) => r.isErr())
      if (bad !== undefined) return Err(bad.unwrapErr().withContext(where))
    }
    const none: RoundIntent = { round: undefined, radiusGiven: false }
    const rounded = settleItemRounds(
      items,
      items.map((it) => [it, none] as const),
      prevs,
      0,
      loaded.units,
    )
    adjusted.push(...rounded.adjusted.map((a) => ({ ...a, path: `shapes.${shape.id}.${a.path}` })))
    const dtos = settleItems(p.unwrap(), rounded.items, where, shapes, shape.id)
    if (dtos.isErr()) return Err(dtos.unwrapErr().prefixIssues('shapes', shape.id))
    shapes[i] = { ...shape, items: dtos.unwrap() }
  }
  return Ok({ shapes, adjusted })
}

// ── commands ────────────────────────────────────────────────────────────────────────────────

const shapeAdd = defineCommand({
  kind: 'document',
  name: 'design.shape.add',
  summary: 'Add a named shape: items (primitives, paths) combined in order.',
  title: () => 'Add shape',
  machine: false,
  args: z.object({ ...PartArg, name: NameArg.optional(), items: ItemsArg }),
  result: z.object({
    shapeId: ShapeIdSchema,
    warnings: Warnings,
    adjusted: AdjustedSchema.optional(),
  }),
  run(draft, args, ctx) {
    const where = 'design.shape.add'
    const c = load(draft as ProjectDoc, args.partId, ctx, where)
    if (c.isErr()) return c
    const { loaded, port, shapes } = c.unwrap()
    const units = loaded.units
    const intents = args.items.map(takeRound)
    const items = parseItems(
      intents.map(([a]) => withDefaults(a, units)),
      0,
      units,
      shapeResolver(loaded),
    )
    if (items.isErr()) return Err(items.unwrapErr().withContext(where))
    const rounded = settleItemRounds(items.unwrap(), intents, [], 0, units)
    const n = nextIdNumber(draft, args.partId, 'shape')
    const shapeId = `shape${n}`
    const dtos = settleItems(port, rounded.items, where, shapes, shapeId)
    if (dtos.isErr()) return dtos
    draftShapes(draft, args.partId).push({
      id: shapeId,
      name: args.name ?? shapeName(n),
      items: dtos.unwrap(),
    })
    return withWarnings(
      { shapeId, ...adjustedOf(rounded.adjusted) },
      loaded,
      loaded.part.operations,
      ctx,
      where,
    )
  },
})

const shapeUpdate = defineCommand({
  kind: 'document',
  name: 'design.shape.update',
  summary: 'Rename a shape or replace its items; operations using it follow.',
  title: () => 'Update shape',
  machine: false,
  args: z.object({ ...ShapeArg, name: NameArg.optional(), items: ItemsArg.optional() }),
  // listed in full on design.shape.add only (tools/list budget, llm-api.md#schemas)
  listedArgs: { items: listedAs('array', 'design.shape.add items') },
  result: z.object({ warnings: Warnings, adjusted: AdjustedSchema.optional() }),
  run(draft, args, ctx) {
    const where = 'design.shape.update'
    const c = load(draft as ProjectDoc, args.partId, ctx, where)
    if (c.isErr()) return c
    const { loaded, port, shapes } = c.unwrap()
    const index = findShape(shapes, args.shapeId, where)
    if (index.isErr()) return index
    const target = draftShapes(draft, args.partId)[index.unwrap()]!
    let adjusted: readonly Adjusted[] = []
    if (args.items !== undefined) {
      const units = loaded.units
      const intents = args.items.map(takeRound)
      const items = parseItems(
        intents.map(([a]) => withDefaults(a, units)),
        0,
        units,
        shapeResolver(loaded),
      )
      if (items.isErr()) return Err(items.unwrapErr().withContext(where))
      // the stored item at the same index is the previous one (a Round item keeps Round)
      const prevs = shapes[index.unwrap()]!.items.map((dto, k) => {
        const l = loadItem(dto, k)
        return l.isOk() ? l.unwrap() : undefined
      })
      const rounded = settleItemRounds(items.unwrap(), intents, prevs, 0, units)
      adjusted = rounded.adjusted
      const dtos = settleItems(port, rounded.items, where, shapes, args.shapeId)
      if (dtos.isErr()) return dtos
      target.items = dtos.unwrap()
    }
    if (args.name !== undefined) target.name = args.name
    return withWarnings(adjustedOf(adjusted), loaded, loaded.part.operations, ctx, where)
  },
})

/** Parameters of `design.shape.item.update` by item kind (besides `op`). */
const ITEM_FIELDS: Record<ShapeItem<unknown>['kind'], readonly string[]> = {
  rectangle: [
    'center',
    'length',
    'width',
    'cornerRadius',
    'cornerSmooth',
    'round',
    'rotation',
    'repeat',
  ],
  circle: ['center', 'diameter', 'repeat'],
  obround: ['center', 'length', 'width', 'rotation', 'repeat'],
  polygon: [
    'center',
    'sides',
    'diameter',
    'across',
    'cornerRadius',
    'cornerSmooth',
    'rotation',
    'repeat',
  ],
  path: ['start', 'segments', 'closed', 'fillets', 'repeat'],
  // the source shape is changed by design.shape.update (`shapeId` names the edited shape here)
  offset: ['distance', 'direction', 'repeat'],
}

/** Every item field, optional (equal names share one schema); `kind` is not changeable. */
const ITEM_UPDATE_ARGS = (() => {
  const out: Record<string, z.ZodType> = {}
  for (const option of (ShapeItemArgSchema as unknown as { options: z.ZodObject[] }).options)
    for (const [k, s] of Object.entries(option.shape))
      // an offset's `shapeId` (its source) would shadow the edited shape's id
      if (k !== 'kind' && k !== 'shapeId' && out[k] === undefined)
        out[k] = (s as z.ZodType).optional()
  // FR8: null removes the item's repeat
  out['repeat'] = (out['repeat'] as z.ZodOptional<z.ZodType>).unwrap().nullable().optional()
  return out
})()

const itemUpdate = defineCommand({
  kind: 'document',
  name: 'design.shape.item.update',
  summary: 'Change fields of one shape item (of its kind only).',
  // DF517: named from the item before and after ("Change Segment 2 radius"); history only
  title: (a, docs) => {
    const item = (d: ProjectDoc | undefined) =>
      d?.parts[a.partId]?.shapes?.find((s) => s.id === a.shapeId)?.items[a.index]
    return itemEditTitle(item(docs?.before), item(docs?.after))
  },
  machine: false,
  args: z.object({
    ...ShapeArg,
    index: z.number().int().min(0).describe('0-based item index'),
    ...ITEM_UPDATE_ARGS,
  }),
  // a path's segments and fillets are listed in full on design.shape.add only (llm-api.md#schemas)
  listedArgs: {
    segments: listedAs('array', 'design.shape.add path items'),
    fillets: listedAs('array', 'design.shape.add path items'),
    repeat: listedAs('object', 'design.shape.add items; null removes'),
  },
  result: z.object({ warnings: Warnings, adjusted: AdjustedSchema.optional() }),
  run(draft, rawArgs, ctx) {
    const where = 'design.shape.item.update'
    const args = rawArgs as { partId: string; shapeId: string; index: number } & Record<
      string,
      unknown
    >
    const c = load(draft as ProjectDoc, args.partId, ctx, where)
    if (c.isErr()) return c
    const { loaded, port, shapes } = c.unwrap()
    const index = findShape(shapes, args.shapeId, where)
    if (index.isErr()) return index
    const shape = shapes[index.unwrap()]!
    const n = args.index
    const stored = shape.items[n]
    if (stored === undefined)
      return fail('input.malformed', `${args.shapeId} has no item ${n}`, {
        issues: [
          {
            path: ['index'],
            rule: 'range',
            message: `must be at most ${shape.items.length - 1}`,
            params: { max: shape.items.length - 1 },
          },
        ],
        where,
      })
    const given = Object.fromEntries(
      Object.entries(args).filter(
        ([k, v]) => v !== undefined && k !== 'partId' && k !== 'shapeId' && k !== 'index',
      ),
    )
    const allowed = new Set(['op', ...ITEM_FIELDS[stored.kind]])
    const foreign = Object.keys(given).filter((k) => !allowed.has(k))
    if (foreign.length > 0)
      return fail(
        'input.malformed',
        `${foreign.join(', ')}: not a field of a ${stored.kind} item`,
        {
          issues: foreign.map((k) => ({
            path: [k],
            rule: 'notForKind',
            message: `not a field of a ${stored.kind} item`,
          })),
          where,
        },
      )
    const model = loadItem(stored, n)
    if (model.isErr()) return Err(model.unwrapErr().withContext(where))
    const intent = takeRound({ kind: stored.kind, ...given })
    const { kind: _kind, ...givenRest } = intent[0]
    const joined = { ...model.unwrap(), ...givenRest } as ShapeItem<Quantity | string>
    // FR8: `repeat: null` removes the repeat
    if ((joined as { repeat?: unknown }).repeat === null) delete joined.repeat
    // E2: per-vertex levels go with the vertices; a path edited to another vertex count drops them
    if (
      joined.kind === 'path' &&
      Array.isArray(joined.levels) &&
      joined.levels.length !== joined.segments.length + 1
    )
      delete joined.levels
    const merged = withDefaults(joined, loaded.units)
    const parsed = parseItems([merged], n, loaded.units, shapeResolver(loaded))
    if (parsed.isErr()) return Err(parsed.unwrapErr().withContext(where))
    const rounded = settleItemRounds(parsed.unwrap(), [intent], [model.unwrap()], n, loaded.units)
    // the other items as stored (loaded once per edit; the resolve is cached by value)
    const all: ShapeItem<Quantity>[] = []
    for (const [k, dto] of shape.items.entries()) {
      if (k === n) {
        all.push(rounded.items[0]!)
        continue
      }
      const l = loadItem(dto, k)
      if (l.isErr()) return Err(l.unwrapErr().withContext(where))
      all.push(l.unwrap())
    }
    const dtos = settleItems(port, all, where, shapes, args.shapeId)
    if (dtos.isErr()) return dtos
    draftShapes(draft, args.partId)[index.unwrap()]!.items[n] = dtos.unwrap()[n]!
    return withWarnings(adjustedOf(rounded.adjusted), loaded, loaded.part.operations, ctx, where)
  },
})

const shapeRemove = defineCommand({
  kind: 'document',
  name: 'design.shape.remove',
  summary: 'Remove a shape; fails with design.referenced while an operation or split line uses it.',
  title: () => 'Remove shape',
  machine: false,
  args: z.object(ShapeArg),
  result: z.object({ warnings: Warnings }),
  run(draft, args, ctx) {
    const where = 'design.shape.remove'
    const loaded = loadPart(draft as ProjectDoc, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const shapes = l.dto.shapes ?? []
    const index = findShape(shapes, args.shapeId, where)
    if (index.isErr()) return index
    const users = operationsUsingShape(l.dto, args.shapeId, false)
    // shapes with an offset item on it (design-llm-first.md § Offset item)
    const offsets = shapesOffsetting(l.dto, args.shapeId, false)
    // Clones whose `along` row follows the shape (F6)
    const features = featuresUsingShape(l.dto, args.shapeId)
    // split lines along the shape (split parts 4e)
    const lines = (l.dto.split?.lines ?? []).flatMap((x, i) =>
      'shape' in x && x.shape === args.shapeId ? [i] : [],
    )
    if (users.length + features.length + lines.length + offsets.length > 0)
      return fail(
        'design.referenced',
        `${args.shapeId} is used by ${[...users, ...features, ...offsets, ...lines.map((i) => `split line ${i + 1}`)].join(', ')}`,
        {
          issues: [
            ...users.map((id) => ({
              path: ['operations', id, 'shape'],
              rule: 'referenced',
              message: `uses ${args.shapeId}`,
              params: { operationId: id, shapeId: args.shapeId },
            })),
            ...features.map((id) => ({
              path: ['features', id, 'rows'],
              rule: 'referenced',
              message: `follows ${args.shapeId} (Clones along, pattern cell)`,
              params: { featureId: id, shapeId: args.shapeId },
            })),
            ...offsets.map((id) => ({
              path: ['shapes', id, 'items'],
              rule: 'referenced',
              message: `offsets ${args.shapeId}`,
              params: { shapeId: id, source: args.shapeId },
            })),
            ...lines.map((i) => ({
              path: ['split', 'lines', i],
              rule: 'referenced',
              message: `split line ${i + 1} runs along ${args.shapeId}`,
              params: { line: i, shapeId: args.shapeId },
            })),
          ],
          where,
          data: { dependants: [...users, ...features, ...offsets] },
        },
      )
    const list = draftShapes(draft, args.partId)
    list.splice(index.unwrap(), 1)
    if (list.length === 0) delete draft.parts[args.partId]!.shapes
    return withWarnings({}, l, l.part.operations, ctx, where)
  },
})

const shapeConvert = defineCommand({
  kind: 'document',
  name: 'design.shape.convert',
  summary:
    "Move an operation's inline rectangle, circle, segment or arc into a new named shape it places.",
  title: () => 'Convert to shape',
  machine: false,
  args: z.object({ ...PartArg, operationId: OperationIdSchema }),
  result: z.object({ shapeId: ShapeIdSchema, warnings: Warnings }),
  run(draft, args, ctx) {
    const where = 'design.shape.convert'
    const c = load(draft as ProjectDoc, args.partId, ctx, where)
    if (c.isErr()) return c
    const { loaded, port, shapes } = c.unwrap()
    const found = findOperation(loaded.part, args.operationId, undefined, where)
    if (found.isErr()) return found
    const owned = refuseOwned(loaded, found.unwrap(), where)
    if (owned.isErr()) return owned
    const op = loaded.part.operations[found.unwrap()]!
    if (op.kind === 'line') return convertLine(draft, args.partId, loaded, op, port, shapes, ctx)
    // DF145: a facing's shape region converts as a pocket's shape
    const region = op.kind === 'facing' && op.region?.kind === 'shape' ? op.region.shape : undefined
    const own =
      op.kind === 'pocket' ||
      op.kind === 'profile' ||
      op.kind === 'mark' ||
      op.kind === 'surfaceFinish'
        ? op.shape
        : region
    if (own === undefined)
      return fail('input.malformed', `${op.id} is a ${op.kind}, which has no shape`, {
        issues: [
          {
            path: ['operationId'],
            rule: 'operationKind',
            message:
              'must be a pocket, profile, mark, Line, or a facing or surface finish with a shape',
          },
        ],
        where,
      })
    const s = own
    if (s.kind === 'named')
      return fail('input.malformed', `${op.id} already places shape ${s.shapeId}`, {
        issues: [
          { path: ['operationId'], rule: 'alreadyNamed', message: 'already places a shape' },
        ],
        where,
      })
    // a named pocket has no floor fillet yet (validate.ts `floorRadiusShape`)
    if (op.kind === 'pocket' && op.floorRadius.canonical !== 0)
      return fail(
        'model.invariant',
        `${op.id} has a floor radius, which a named shape cannot keep`,
        {
          issues: [
            {
              path: ['floorRadius'],
              rule: 'floorRadiusShape',
              message: 'must be 0 to convert: a named shape has no floor fillet yet',
            },
          ],
          where,
        },
      )
    // the operation's quantities, re-evaluated against the stock's faces (a formula over an
    // operation's surface cannot move into a shape)
    const resolver = shapeResolver(loaded)
    const zero = quantityFromSource('0', fieldContext('length', loaded.units), resolver)
    if (zero.isErr()) return Err(zero.unwrapErr().withContext(where))
    const raw: ShapeItem<Quantity> =
      s.kind === 'circle'
        ? {
            kind: 'circle',
            op: 'add',
            center: [zero.unwrap(), zero.unwrap()],
            diameter: s.diameter,
          }
        : {
            kind: 'rectangle',
            op: 'add',
            center: [zero.unwrap(), zero.unwrap()],
            length: s.length,
            width: s.width,
            cornerRadius: s.cornerRadius,
            ...(s.round === true ? { round: true as const } : {}),
          }
    const errors: AppResult<unknown>[] = []
    const item = mapItem(raw, (q, path) => {
      const r = reevaluate(q, resolver).mapErr((e) => e.prefixIssues('shape', ...path))
      errors.push(r)
      return r.unwrapOr(q)
    })
    const bad = errors.find((r) => r.isErr())
    if (bad !== undefined) return Err(bad.unwrapErr().withContext(where))
    const n = nextIdNumber(draft, args.partId, 'shape')
    const shapeId = `shape${n}`
    const dtos = settleItems(port, [item], where, shapes, shapeId)
    if (dtos.isErr()) return dtos
    draftShapes(draft, args.partId).push({ id: shapeId, name: shapeName(n), items: dtos.unwrap() })
    // the operation now places the shape: same anchor point, anchor and rotation, so the placed
    // box (and the feature) stays where it was (shapes.md#implementation-k3)
    const named: Shape = {
      kind: 'named',
      center: s.center,
      anchor: s.anchor,
      shapeId,
      rotation: s.kind === 'rectangle' ? s.rotation : None,
      mirror: false,
    }
    const placed: Operation =
      op.kind === 'pocket' ||
      op.kind === 'profile' ||
      op.kind === 'mark' ||
      op.kind === 'surfaceFinish'
        ? { ...op, shape: named }
        : op.kind === 'facing'
          ? { ...op, region: { kind: 'shape', shape: named } }
          : op
    const ops = loaded.part.operations.map((o) => (o.id === op.id ? placed : o))
    writeOperationList(draft.parts[args.partId]!.operations, ops)
    return withWarnings({ shapeId }, loaded, ops, ctx, where)
  },
})

/**
 * A Line's inline Straight / Arc (DF147 SL2) moved into a new named shape of one open path from
 * [0, 0] in its frame; the Line then places it by its bounding box's centre, so the groove stays
 * where it was (engraved-patterns.md § Simple Line). Lengths are written to 0.1 µm (an arc's
 * radius rounded up, so it still spans its chord).
 */
function convertLine(
  draft: Draft<ProjectDoc>,
  partId: string,
  loaded: LoadedPart,
  op: Extract<Operation, { kind: 'line' }>,
  port: Region2dPort,
  shapes: readonly ShapeDTO[],
  ctx: CommandContext,
) {
  const where = 'design.shape.convert'
  const p = op.paths[0]
  const inline = p !== undefined && isInlinePath(p) ? p : undefined
  const el = inline === undefined ? undefined : inlineElement(inline)
  const geometry = inline === undefined ? undefined : inlineGeometry(inline)
  if (el === undefined || geometry === undefined)
    return fail('input.malformed', `${op.id} has no straight line or arc to convert`, {
      issues: [
        {
          path: ['operationId'],
          rule: inline === undefined ? 'alreadyNamed' : 'lineTooShort',
          message: 'must be a Line in Straight or Arc mode',
        },
      ],
      where,
    })
  const resolver = shapeResolver(loaded)
  const len = (mm: number): AppResult<Quantity> =>
    quantityFromSource(`${+mm.toFixed(4)} mm`, fieldContext('length', loaded.units), resolver)
  const radius =
    el.kind === 'arc'
      ? Math.ceil(Math.hypot(el.a[0] - el.centre[0], el.a[1] - el.centre[1]) * 1e4) / 1e4
      : 0
  const values = collect([
    len(0),
    len(el.b[0] - el.a[0]),
    len(el.b[1] - el.a[1]),
    len(radius),
    len(geometry.center[0]),
    len(geometry.center[1]),
  ])
  if (values.isErr()) return Err(values.unwrapErr().withContext(where))
  const [zero, tu, tv, r, cu, cv] = values.unwrap() as Quantity[]
  const segment: ShapeSegment<Quantity> =
    el.kind === 'line'
      ? { kind: 'line', to: [tu!, tv!] }
      : {
          kind: 'arc',
          to: [tu!, tv!],
          radius: r!,
          cw: !el.ccw,
          ...(arcSweep(el) > 180 ? { large: true } : {}),
        }
  const item: ShapeItem<Quantity> = {
    kind: 'path',
    op: 'add',
    start: [zero!, zero!],
    segments: [segment],
    closed: false,
  }
  const n = nextIdNumber(draft, partId, 'shape')
  const shapeId = `shape${n}`
  const dtos = settleItems(port, [item], where, shapes, shapeId)
  if (dtos.isErr()) return dtos
  draftShapes(draft, partId).push({ id: shapeId, name: shapeName(n), items: dtos.unwrap() })
  const placed: Operation = {
    ...op,
    paths: [
      {
        kind: 'named',
        center: [cu!, cv!],
        anchor: CENTRE_ANCHOR,
        shapeId,
        rotation: None,
        mirror: false,
      },
    ],
  }
  const ops = loaded.part.operations.map((o) => (o.id === op.id ? placed : o))
  writeOperationList(draft.parts[partId]!.operations, ops)
  return withWarnings({ shapeId }, loaded, ops, ctx, where)
}

/** An arc element's sweep in degrees (0–360). */
function arcSweep(el: ArcElement): number {
  const a0 = Math.atan2(el.a[1] - el.centre[1], el.a[0] - el.centre[0])
  const a1 = Math.atan2(el.b[1] - el.centre[1], el.b[0] - el.centre[0])
  let s = el.ccw ? a1 - a0 : a0 - a1
  while (s <= 0) s += 2 * Math.PI
  return (s * 180) / Math.PI
}

const FromArg = z
  .object({
    referenceId: z.string().optional(),
    face: FaceArg.optional(),
    depth: ShapeSrcSchema.describe('Below face (length)'),
    tolerance: z.number().min(0.001).max(1).optional().describe('mm, default 0.01'),
    loops: z
      .enum(['all', 'outer', 'holes', 'void', 'outline', 'slope'])
      .optional()
      .describe('holes: a shape per cavity'),
    roundInside: ShapeSrcSchema.optional().describe('Round sharp inside corners (radius)'),
    match: z
      .tuple([z.tuple([z.number(), z.number()]), z.tuple([z.number(), z.number()])])
      .optional()
      .describe('Only the loop with these bounds (±0.05 mm)'),
  })
  .describe('A reference section instead of a file')

/** `from.match`: how far a loop's bounds may be from the given ones (mm). */
const MATCH_TOLERANCE = 0.05

const SectionReportSchema = z.object({
  referenceId: z.string(),
  face: z.string(),
  depth: z.number().describe('mm'),
  tolerance: z.number(),
  loops: z.number().int(),
  lines: z.number().int(),
  arcs: z.number().int(),
  circles: z.number().int(),
  maxDeviation: z.number(),
  skippedOpen: z.number().int(),
  rounded: z.object({ corners: z.number().int(), maxChange: z.number() }).optional(),
  shapes: z.array(
    z.object({
      shapeId: ShapeIdSchema,
      minInsideRadius: z.number().optional().describe('As a pocket; mm'),
      sharpCount: z.number().int(),
      placeAt: z.object({
        center: z.tuple([z.number(), z.number()]),
        anchor: z.object({ u: z.literal('min'), v: z.literal('min') }),
      }),
    }),
  ),
})

type Prepared =
  | PreparedFile
  | {
      readonly kind: 'section'
      readonly referenceId: string
      readonly face: string
      readonly depth: number
      readonly tolerance: number
      readonly loops: readonly FittedLoop[]
    }

const r3 = (v: number) => {
  const r = Math.round(v * 1000) / 1000
  return r === 0 ? 0 : r
}

const shapeImport = defineCommand({
  kind: 'document',
  name: 'design.shape.import',
  summary:
    'Import an SVG or DXF (path) or reference section (from) as named shapes; returns an import report (DXF: layers, hints).',
  title: (a) =>
    a.from !== undefined
      ? 'Section to shape'
      : a.update !== undefined
        ? 'Update from file'
        : /\.dxf$/i.test(a.path ?? '')
          ? 'Import DXF'
          : 'Import SVG',
  machine: false,
  args: z.object({
    ...PartArg,
    path: z.string().max(4096).optional().describe('Absolute local path'),
    from: FromArg.optional(),
    name: NameArg.optional(),
    unit: z
      .enum(['mm', 'in', 'px96', 'px72'])
      .optional()
      .describe('For unitless files; SVG px96, DXF mm'),
    split: z
      .enum(['element', 'layer', 'file', 'loop'])
      .optional()
      .describe(
        'Shape per top-level element (SVG default), layer (DXF default), file (section default) or outer loop',
      ),
    joinTolerance: z.number().min(0.000001).max(0.5).optional().describe('DXF: mm, default 0.01'),
    fitPolylines: z
      .boolean()
      .optional()
      .describe('Arcs from dense polylines (DXF, SVG polyline/polygon); default false'),
    keepCurves: z.boolean().optional().describe('SVG: Béziers kept as curves; default true'),
    fitTolerance: z.number().min(0.001).max(1).optional().describe('DXF: mm, default 0.01'),
    layers: z.array(z.string().max(255)).max(1000).optional().describe('DXF: only these layers'),
    // IM4 (import.md § Placement and faces, § Several parts in one file)
    face: z.enum(['stock.top', 'stock.bottom']).optional().describe('DXF: for suggestions'),
    seenFrom: z
      .enum(['top', 'bottom'])
      .optional()
      .describe('DXF: drawn as seen from; default top (bottom: mirrored)'),
    place: z
      .union([z.enum(['center', 'origin', 'corner']), z.tuple([z.number(), z.number()])])
      .optional()
      .describe('DXF: outline centred (default), drawing origin at face centre/corner, or offset'),
    parts: z
      .enum(['one', 'layer', 'outline', 'auto'])
      .optional()
      .describe('DXF: a part with own stock per layer/outline; default one'),
    // IM5 (import.md § Change detection and update)
    update: z
      .object({
        shapeIds: z.array(ShapeIdSchema).min(1).max(1000),
        preview: z.boolean().optional().describe('Diff only'),
      })
      .optional()
      .describe('Re-read the linked file into these shapes, ids kept; path: moved file'),
  }),
  result: z.object({
    shapeIds: z.array(ShapeIdSchema),
    report: z.union([DxfImportReportSchema, SvgImportReportSchema]).optional(),
    layers: z.array(DxfLayerRowSchema).optional(),
    placement: PlacementSchema.optional(),
    parts: z.array(ImportedPartSchema).optional().describe('The new parts and their shapes'),
    partsHint: z
      .enum(['layer', 'outline'])
      .optional()
      .describe('Several outlines: the parts choice to consider'),
    section: SectionReportSchema.optional(),
    diff: SourceDiffSchema.optional(),
    warnings: Warnings,
  }),
  async prepare(doc, args, ctx: CommandContext): Promise<AppResult<Prepared>> {
    const where = 'design.shape.import'
    const c = load(doc, args.partId, ctx, where)
    if (c.isErr()) return c
    // IM5: an update re-reads the shapes' file (the stored path unless one is given: Locate)
    if (args.update !== undefined && args.from === undefined) {
      const u = updateArgs(doc, args, where)
      return u.isErr() ? u : prepareFile(u.unwrap(), ctx, where)
    }
    if ((args.path === undefined) === (args.from === undefined))
      return fail('input.malformed', 'give either path or from', {
        issues: [{ path: ['from'], rule: 'pathOrFrom', message: 'give either path or from' }],
        where,
      })
    if (args.from !== undefined) {
      const from = args.from
      const l = c.unwrap().loaded
      const ref = targetReference(doc, args.partId, from.referenceId, where)
      if (ref.isErr()) return Err(ref.unwrapErr().prefixIssues('from'))
      const face = resolveFace(doc, args.partId, from.face, ['from', 'face'], where)
      if (face.isErr()) return face
      const depth = lengthArg(from.depth, l, ['from', 'depth'], where)
      if (depth.isErr()) return depth
      const p = storedPlacement(ref.unwrap(), where)
      if (p.isErr()) return p
      const stock = {
        length: l.stock.length.canonical,
        width: l.stock.width.canonical,
        thickness: l.stock.thickness.canonical,
      }
      const direction = face.unwrap().direction
      // DF912: read in the part frame's face frame, so `placeAt` is where an operation stores it
      const view = referenceView(
        ref.unwrap(),
        p.unwrap(),
        stock,
        direction,
        undefined,
        partFaceShift(l, direction),
      )
      const fit = fitOptions({ tolerance: from.tolerance })
      const m = from.match
      const tol = Math.max(MATCH_TOLERANCE, 5 * fit.tolerance)
      const named = (b: Bounds2) =>
        m === undefined ||
        (Math.abs(b.min[0] - m[0][0]) <= tol &&
          Math.abs(b.min[1] - m[0][1]) <= tol &&
          Math.abs(b.max[0] - m[1][0]) <= tol &&
          Math.abs(b.max[1] - m[1][1]) <= tol)
      const section = (loops: readonly FittedLoop[]) =>
        Ok({
          kind: 'section' as const,
          referenceId: view.ref.id,
          face: view.face,
          depth: depth.unwrap(),
          tolerance: fit.tolerance,
          loops,
        })
      // DF1377: what the body lacks inside its silhouette, or the silhouette; DIR8: a slope
      if (from.loops === 'void' || from.loops === 'outline' || from.loops === 'slope') {
        const shapes = await referenceShapesOf(
          ctx,
          view,
          p.unwrap(),
          l,
          from.loops,
          depth.unwrap(),
          fit,
          where,
        )
        if (shapes.isErr()) return shapes
        const kept = shapes.unwrap().filter((x) => named(x.bounds))
        return section(regionAsLoops({ pieces: kept.flatMap((x) => x.region.pieces) }))
      }
      const found = await fittedSection(ctx, view, depth.unwrap(), fit, where)
      if (found.isErr()) return found
      // v0.6 IM8: one loop picked by its bounds (a recognised operation's `from`)
      return section(found.unwrap().filter((x) => named(x.bounds)))
    }
    return prepareFile(args, ctx, where)
  },
  run(draft, args, ctx, prepared: Prepared) {
    const where = 'design.shape.import'
    const c = load(draft as ProjectDoc, args.partId, ctx, where)
    if (c.isErr()) return c
    const { loaded, port, shapes } = c.unwrap()
    if (prepared.kind !== 'section')
      return args.update === undefined
        ? runFile(draft, args, ctx, loaded, port, prepared, where)
        : runUpdate(draft, args, ctx, loaded, port, prepared, where)
    let n = nextIdNumber(draft, args.partId, 'shape')
    const added: ShapeDTO[] = []
    const from = args.from!
    let roundInside: number | undefined
    if (from.roundInside !== undefined) {
      const r = lengthArg(from.roundInside, loaded, ['from', 'roundInside'], where)
      if (r.isErr()) return r
      if (r.unwrap() < 0)
        return fail('model.invariant', 'from.roundInside: must be 0 or more', {
          issues: [
            { path: ['from', 'roundInside'], rule: 'nonNegative', message: 'must be 0 or more' },
          ],
          where,
        })
      roundInside = r.unwrap()
    }
    const split = args.split === 'loop' ? 'loop' : 'file'
    const made = sectionShapes(
      port,
      prepared.loops,
      {
        // voids and outlines come as whole regions
        loops: from.loops === 'outer' || from.loops === 'holes' ? from.loops : 'all',
        split,
        roundInside,
        bounds: (l) => {
          const b = chainBounds(l.elements)
          return b === undefined ? undefined : [b.min, b.max]
        },
      },
      where,
    )
    if (made.isErr()) return made
    const m = made.unwrap()
    if (m.shapes.length === 0)
      return fail('input.malformed', 'the section has no closed loop to make a shape of', {
        issues: [
          {
            path: ['from', 'depth'],
            rule: 'emptySection',
            message:
              prepared.loops.length === 0
                ? 'the plane misses the reference at this depth'
                : 'no closed loop of the kind asked for at this depth',
          },
        ],
        where,
      })
    // X2-4: the loop kind in the default name, and a number when the part already has the
    // name, so two sections at one depth (outline and cavity, top and bottom) read apart
    const kind =
      from.loops === 'outer' || from.loops === 'outline'
        ? ' outline'
        : from.loops === 'holes' || from.loops === 'void'
          ? ' cavity'
          : from.loops === 'slope'
            ? ' slope'
            : ''
    const base = args.name ?? `${sectionName(prepared.depth, loaded.units)}${kind}`
    const taken = new Set(shapes.map((x) => x.name))
    let serial = 1
    const nextName = (): string => {
      for (;;) {
        const name = (serial === 1 ? base : `${base} ${serial}`).slice(0, NAME_MAX)
        serial++
        if (!taken.has(name)) {
          taken.add(name)
          return name
        }
      }
    }
    const rows: z.output<typeof SectionReportSchema>['shapes'] = []
    for (const s of m.shapes) {
      const items = sectionShapeItems(s.items, loaded.units)
      if (items.isErr()) return Err(items.unwrapErr().withContext(where))
      const id = `shape${n++}`
      const dtos = settleItems(port, items.unwrap(), where, shapes, id)
      if (dtos.isErr()) return dtos
      const name = nextName()
      added.push({ id, name, items: dtos.unwrap() })
      rows.push({
        shapeId: id,
        ...(s.minInsideRadius === undefined ? {} : { minInsideRadius: r3(s.minInsideRadius) }),
        sharpCount: s.sharpCount,
        placeAt: { center: [r3(s.min[0]), r3(s.min[1])], anchor: { u: 'min', v: 'min' } },
      })
    }
    pushAll(draftShapes(draft, args.partId), added)
    const used = m.shapes.flatMap((s) => s.items)
    const elements = used.flatMap((i) => (i.circle ? [] : i.loop.elements))
    const closed = prepared.loops.filter((l) => !l.open)
    const section = {
      referenceId: prepared.referenceId,
      face: prepared.face,
      depth: r3(prepared.depth),
      tolerance: prepared.tolerance,
      loops: used.length,
      lines: elements.filter((e) => e.kind === 'line').length,
      arcs: elements.filter((e) => e.kind === 'arc').length,
      circles: used.filter((i) => i.circle !== undefined).length,
      maxDeviation: r3(closed.reduce((x, l) => Math.max(x, l.maxDeviation), 0)),
      skippedOpen: m.skippedOpen,
      ...(m.rounded
        ? { rounded: { corners: m.rounded.corners, maxChange: r3(m.rounded.maxChange) } }
        : {}),
      shapes: rows,
    }
    return withWarnings(
      { shapeIds: added.map((s) => s.id), section },
      loaded,
      loaded.part.operations,
      ctx,
      where,
    )
  },
})

// ── queries ─────────────────────────────────────────────────────────────────────────────────

const Vec = z.tuple([z.number(), z.number()])
const ElementSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('line'), a: Vec, b: Vec }),
  z.object({ kind: z.literal('arc'), a: Vec, b: Vec, centre: Vec, ccw: z.boolean() }),
])
const ResolvedSchema = z
  .object({
    kind: z.enum(['region', 'path']),
    pieces: z
      .array(z.object({ outer: z.array(ElementSchema), holes: z.array(z.array(ElementSchema)) }))
      .optional()
      .describe('Region: outer loop counter-clockwise, holes (islands) clockwise; mm'),
    path: z.array(ElementSchema).optional().describe('Open path; mm'),
    elements: z.number().int(),
    area: z.number().describe('mm²'),
    bounds: z.object({ min: Vec, max: Vec }).describe('Exact, arcs included; mm'),
    length: z.number().describe('Boundary or path length, mm'),
    smallestInsideRadius: z
      .number()
      .optional()
      .describe(
        'Smallest inside corner radius with the region cut as a pocket (0 = sharp corner); mm',
      ),
  })
  .describe('The shape resolved in its frame')
const IssueSchema = z.object({
  path: z.array(z.union([z.string(), z.number()])),
  rule: z.string(),
  message: z.string(),
})

/** The resolved summary, or the issues of a stored shape that no longer resolves. */
function resolved(port: Region2dPort, s: ShapeDTO, shapes: readonly ShapeDTO[]) {
  const r = shapeFromDTO(s).andThen((m) =>
    resolveShape(
      port,
      withOffsetSources(definitionOf(m.items), lookupInDtos(shapes), new Set([s.id])),
    ),
  )
  if (r.isOk()) return { resolved: shapeSummary(r.unwrap()) }
  const e = r.unwrapErr()
  return {
    issues: (e.issues.length > 0 ? e.issues : [{ path: [], rule: e.code, message: e.message }]).map(
      (i) => ({
        path: [...i.path],
        rule: i.rule,
        message: i.message,
      }),
    ),
  }
}

const shapeList = defineQuery({
  name: 'design.shape.list',
  summary: "List a part's named shapes with their size, area and the operations using them.",
  args: z.object(PartArg),
  result: z.object({
    shapes: z.array(
      z.object({
        id: ShapeIdSchema,
        name: z.string(),
        items: z.number().int().describe('Item count'),
        usedBy: z.array(z.string()).describe('Operation ids'),
        kind: z.enum(['region', 'path']).optional().describe('Absent: does not resolve'),
        area: z.number().optional(),
        bounds: z.object({ min: Vec, max: Vec }).optional(),
      }),
    ),
  }),
  run(doc, args, ctx) {
    const where = 'design.shape.list'
    const c = load(doc, args.partId, ctx, where)
    if (c.isErr()) return c
    const { loaded, port, shapes } = c.unwrap()
    return Ok({
      // a feature's owned shapes (patterns P1) are the feature's, not listed
      shapes: shapes
        .filter((s) => s.owner === undefined)
        .map((s) => {
          const r = resolved(port, s, shapes).resolved
          return {
            id: s.id,
            name: s.name,
            items: s.items.length,
            usedBy: operationsUsingShape(loaded.dto, s.id),
            ...(r === undefined ? {} : { kind: r.kind, area: r.area, bounds: r.bounds }),
          }
        }),
    })
  },
})

const shapeGet = defineQuery({
  name: 'design.shape.get',
  summary:
    'Get a shape: definition and resolved loops (elements in mm), area, bounds, smallest inside radius.',
  args: z.object(ShapeArg),
  result: z.object({
    shape: ShapeDtoSchema,
    usedBy: z.array(z.string()).describe('Operation ids'),
    resolved: ResolvedSchema.optional(),
    issues: z.array(IssueSchema).optional().describe('Why a stored shape does not resolve'),
  }),
  run(doc, args, ctx) {
    const where = 'design.shape.get'
    const c = load(doc, args.partId, ctx, where)
    if (c.isErr()) return c
    const { loaded, port, shapes } = c.unwrap()
    const index = findShape(shapes, args.shapeId, where)
    if (index.isErr()) return index
    const s = shapes[index.unwrap()]!
    return Ok({
      shape: s,
      usedBy: operationsUsingShape(loaded.dto, s.id),
      ...resolved(port, s, shapes),
    })
  },
})

export const SHAPE_COMMANDS: readonly AnyCommand[] = [
  shapeAdd,
  shapeUpdate,
  itemUpdate,
  shapeRemove,
  shapeConvert,
  shapeImport as AnyCommand,
]
export const SHAPE_QUERIES: readonly QueryDef[] = [shapeList, shapeGet]
