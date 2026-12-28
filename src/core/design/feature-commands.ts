/**
 * Feature commands (v0.4 F1): the shared `design.feature.remove` / `.move` and the query
 * `design.feature.list` (with `featureId` it is the folded `get`, Q32 A), plus the factory every
 * feature kind builds its `design.<kind>.add` / `.update` with (hole F3, Clones F5).
 * Doc: docs/modes/features.md#commands-sketch, docs/modes/design-v0.4.md#implementation-f1
 *
 * A feature command runs the expansion inside the command (one undo step, A2): the owned
 * operations are replaced by role, then the whole part is checked as after any edit
 * (references, recalculation of dependants, every operation's constraints). Undo replays the
 * patches, never the expansion.
 */
import { produce, type Draft } from 'immer'
import { z } from 'zod'
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import { defineCommand, defineQuery, type AnyCommand, type QueryDef } from '../commands/define'
import type { CommandContext } from '../commands/context'
import { deepEqual } from '../library/snapshot'
import type { Stock } from '../library/stock'
import type { ProjectDoc } from '../project/document'
import {
  centreAt,
  defaultOn,
  DroppedSchema,
  Fields,
  invalid,
  load,
  NameArg,
  OnArg,
  PartArg,
  shapeEnv,
  splitFeature,
  Warnings,
  withWarnings,
  writeFeatures,
  writeOperationList,
  writeOperations,
  type ShapeEnv,
} from './commands'
import { mapFeatureIssues, settleFeatures } from './feature-sync'
import { dropRemovedTargets, followEdgeBreaks } from './edge-break-follow'
import type { Region2dPort } from '../geometry/2d/port'
import { floorSeenAt } from './beside'
import {
  featureBlock,
  featureSpan,
  materialize,
  nestingFeature,
  ownerOf,
  ownedOperationId,
  registerFeatureKind,
  type FeatureBase,
  type FeatureKindSpec,
  type LoadedFeature,
} from './feature'
import { FeatureDtoSchema, FeatureIdSchema, type FeatureDTO } from './feature.dto'
import { nextIdNumber } from './last-ids'
import type { LoadedPart } from './load'
import { partBoxStock } from './workpiece'
import { operationToDTO, shapesOf, type Operation, type PartFrame } from './operation'
import { planesFromDTO } from './plane'
import { OperationIdSchema, PartIdSchema, type OperationDTO, type PartDTO } from './part.dto'
import type { ShapeDTO } from './shape.dto'
import { shapeFacts } from './placement'
import { checkReferences, recalculate, SurfaceTable } from './surfaces'
import { checkOperations } from './validate'
import { AdjustedSchema, type Adjusted } from './round'
import { knownIssues, withoutKnown } from './known-issues'
import { snapshotTool } from './tool-choice'
import { baseOf } from './frozen-memo'

const FeatureArg = { partId: PartIdSchema, featureId: FeatureIdSchema }

/** Result of every feature command (features.md § Commands). */
const FeatureResult = z.object({
  featureId: FeatureIdSchema,
  operationIds: z
    .array(OperationIdSchema)
    .describe('Owned operations in design order (remove: the removed ones)'),
  cells: z.number().int().optional().describe('pattern: cells laid out'),
  lines: z.number().int().optional().describe('engraving: lines placed'),
  length: z.number().optional().describe('engraving: total line length (mm)'),
  size: z.number().optional().describe("engraving: the motif's width as placed (mm)"),
  maxWidth: z.number().optional().describe('engraving, text: widest groove (mm)'),
  height: z.number().optional().describe('joint: the ridge height (mm)'),
  adjusted: AdjustedSchema.optional(),
  dropped: DroppedSchema.optional(),
  warnings: Warnings,
})

// ── shared steps ───────────────────────────────────────────────────────────────────────────

function unknownFeature(featureId: string, where: string): AppResult<never> {
  return fail('input.malformed', `feature ${featureId} does not exist in the part`, {
    issues: [{ path: ['featureId'], rule: 'unknownFeature', message: 'no such feature' }],
    where,
  })
}

function findFeature(
  loaded: LoadedPart,
  featureId: string,
  where: string,
): AppResult<{ index: number; loaded: LoadedFeature }> {
  const index = loaded.features.findIndex((l) => l.feature.id === featureId)
  if (index < 0) return unknownFeature(featureId, where)
  return Ok({ index, loaded: loaded.features[index]! })
}

/**
 * Whole-part check after the block `[start, start + owned.length)` was replaced: references
 * (a role that disappeared while a later operation refers to it is `design.referenced`),
 * recalculation of what depends on the owned operations (on update), every operation's
 * constraints (issues at `operations.<id>.<path>`). Issues other operations already had in
 * `before` don't refuse it; the owned operations' always do (known-issues.ts).
 */
function settleBlock(
  placed: readonly Operation[],
  owned: readonly Operation[],
  stock: Stock,
  recalc: boolean,
  where: string,
  env: ShapeEnv,
  before: readonly Operation[],
): AppResult<readonly Operation[]> {
  // edge breaks follow the placed block (one whose target it changed), before the checks (EB1)
  const followed = followEdgeBreaks(
    placed,
    env.features ?? [],
    env.dto.shapes ?? [],
    stock,
    env.port,
  )
  if (followed.isErr()) return Err(followed.unwrapErr().withContext(where))
  const ops = followed.unwrap()
  const shapes = shapesOf(ops, env.dto)
  if (shapes.isErr()) return Err(shapes.unwrapErr().withContext(where))
  const facts = shapeFacts(ops, shapes.unwrap(), env.port)
  if (facts.isErr()) return Err(facts.unwrapErr().withContext(where))
  const loadedPlanes = planesFromDTO(env.dto.planes)
  if (loadedPlanes.isErr()) return Err(loadedPlanes.unwrapErr().withContext(where))
  const planes = loadedPlanes.unwrap()
  const refs = checkReferences(ops, stock, planes)
  if (refs.isErr()) return Err(refs.unwrapErr().withContext(where))
  let next: readonly Operation[] = ops
  if (recalc)
    for (const op of owned) {
      const r = recalculate(next, stock, op.id, env.variables, planes)
      if (r.isErr()) return Err(r.unwrapErr().withContext(where))
      next = r.unwrap()
    }
  const ownedIds = new Set(owned.map((o) => o.id))
  const checked = checkOperations(next, stock, undefined, facts.unwrap(), shapes.unwrap(), planes)
  return withoutKnown(checked, () =>
    knownIssues(before, stock, env).filter((is) => !ownedIds.has(String(is.path[1]))),
  )
    .map(() => next)
    .mapErr((e) => e.withContext(where))
}

/** A placed feature: all operations, its owned block at `start` replacing `replaced` records. */
export interface Placed {
  readonly ops: readonly Operation[]
  readonly owned: readonly Operation[]
  readonly start: number
  readonly replaced: number
  /** `arrange` changed the order of other operations: the whole list is rewritten. */
  readonly reordered: boolean
  /** Every feature of the part after the edit (the placed one included). */
  readonly features: readonly LoadedFeature[]
  /** Other features recalculated by the edit (their records are rewritten). */
  readonly changed: readonly string[]
  /** The feature's owned shapes after the edit (patterns P1); absent: it owns none. */
  readonly shapes?: readonly ShapeDTO[]
}

/**
 * Expands `feature` and puts its owned operations in place of its block (or at the end for a
 * new one), then checks the whole part. Returns all operations and the owned ones; writes nothing.
 */
export function placeFeature<F extends FeatureBase>(
  loaded: LoadedPart,
  spec: FeatureKindSpec<F>,
  feature: F,
  prev: F | undefined,
  where: string,
  shapeEnv: ShapeEnv,
): AppResult<Placed> {
  let env = shapeEnv
  const { part, stock, units } = loaded
  const issues = spec.invariants(feature)
  if (issues.length > 0) return invalid(issues, where)
  const arranged =
    spec.arrange?.(feature, part.operations, prev, loaded.features, env.dto.shapes ?? [], stock) ??
    Ok({
      ops: part.operations,
      ...(prev === undefined
        ? { start: part.operations.length, end: part.operations.length }
        : featureBlock(part.operations, feature.id)),
    })
  if (arranged.isErr()) return Err(arranged.unwrapErr().withContext(where))
  const { ops, start, end } = arranged.unwrap()
  // PF1: a feature fills the part (its frame's box), workpiece.ts
  const boxStock = partBoxStock(stock, part.frame)
  const expanded = spec.expand(feature, {
    units,
    stock: boxStock,
    before: ops.slice(0, start),
    ownedId: (role) => ownedOperationId(feature.id, role),
    shapes: env.dto.shapes ?? [],
    region2d: env.port,
    after: ops.slice(end),
    planes: part.planes,
    features: loaded.features,
  })
  if (expanded.isErr()) return Err(expanded.unwrapErr().withContext(where))
  // owned shapes (patterns P1) take the place of the feature's previous ones before the checks
  const ownedShapes: AppResult<readonly ShapeDTO[] | undefined> =
    spec.ownedShapes?.(feature, {
      units,
      stock: boxStock,
      before: ops.slice(0, start),
      ownedId: (role) => ownedOperationId(feature.id, role),
      shapes: env.dto.shapes ?? [],
      region2d: env.port,
      after: ops.slice(end),
      planes: part.planes,
    }) ?? Ok(undefined)
  if (ownedShapes.isErr()) return Err(ownedShapes.unwrapErr().withContext(where))
  if (ownedShapes.unwrap() !== undefined)
    env = {
      ...env,
      dto: {
        ...env.dto,
        shapes: [
          ...(env.dto.shapes ?? []).filter((x) => x.owner !== feature.id),
          ...ownedShapes.unwrap()!,
        ],
      },
    }
  const owned = materialize(
    feature,
    expanded.unwrap(),
    ops.slice(start, end),
    prev?.name,
    spec.nested !== undefined || spec.mayOwnNone === true,
    (t) =>
      t.kind === 'generalized'
        ? t.type
        : snapshotTool(loaded.snapshots ?? {}, t.snapshotId).mapOr(undefined, (x) => x.type),
  )
  if (owned.isErr()) return Err(owned.unwrapErr().withContext(where))
  const next = [...ops.slice(0, start), ...owned.unwrap(), ...ops.slice(end)]
  const reordered = ops !== part.operations
  const self: LoadedFeature = { spec: spec as unknown as FeatureKindSpec, feature }
  const features =
    prev === undefined
      ? [...loaded.features, self]
      : loaded.features.map((l) => (l.feature.id === feature.id ? self : l))
  const settled = settleBlock(
    next,
    owned.unwrap(),
    stock,
    prev !== undefined,
    where,
    { ...env, features },
    part.operations,
  )
  if (settled.isErr()) return Err(mapFeatureIssues(settled.unwrapErr(), next, features, feature.id))
  // later features whose expression fields read this one's surfaces follow it (F3)
  const synced =
    prev === undefined
      ? Ok({ ops: settled.unwrap(), features, changed: [] as string[] })
      : settleFeatures(settled.unwrap(), features, stock, units, where, env, feature.id)
  return synced.map(({ ops: all, features, changed }) => ({
    ops: all,
    owned: all.slice(start, start + owned.unwrap().length),
    start,
    replaced: end - start,
    reordered,
    features,
    changed: changed.filter((id) => id !== feature.id),
    ...(ownedShapes.unwrap() === undefined ? {} : { shapes: ownedShapes.unwrap()! }),
  }))
}

/**
 * Writes a placed feature: the block's DTOs (unchanged owned operations keep their record), the
 * operations recalculation changed, and the feature record.
 */
export function writePlaced(
  draft: Draft<ProjectDoc>,
  partId: string,
  placed: Placed,
  feature: FeatureDTO,
): void {
  const target = draft.parts[partId]!
  const list = target.operations
  if (placed.reordered) {
    // the records by id, so unchanged ones keep their identity in the new order
    const byId = new Map(list.map((o) => [o.id, o]))
    const next = placed.ops.map((op): OperationDTO => {
      const dto = operationToDTO(op)
      const prev = byId.get(op.id)
      return prev !== undefined && deepEqual(prev, dto) ? prev : dto
    })
    list.splice(0, list.length, ...next)
  } else {
    const old = new Map(
      list.slice(placed.start, placed.start + placed.replaced).map((o) => [o.id, o]),
    )
    const block = placed.owned.map((op): OperationDTO => {
      const dto = operationToDTO(op)
      const prev = old.get(op.id)
      return prev !== undefined && deepEqual(prev, dto) ? prev : dto
    })
    list.splice(placed.start, placed.replaced, ...block)
    writeOperationList(list, placed.ops)
    // an edge break that followed the edit may own fewer operations (EB1)
    if (list.length > placed.ops.length) list.splice(placed.ops.length)
  }
  if (placed.shapes !== undefined) writeOwnedShapes(target, feature.id, placed.shapes)
  const features = (target.features ??= [])
  const i = features.findIndex((f) => f.id === feature.id)
  if (i < 0) features.push(feature)
  else if (!deepEqual(features[i], feature)) features[i] = feature
  writeFeatures(draft, partId, placed.features, placed.changed)
}

/**
 * The part's shapes owned by `featureId` replaced by `shapes` (patterns P1): an unchanged record
 * keeps its identity, a new one goes at the end.
 */
function writeOwnedShapes(
  target: Draft<PartDTO>,
  featureId: string,
  shapes: readonly ShapeDTO[],
): void {
  const list = (target.shapes ??= [])
  for (const sh of shapes) {
    const i = list.findIndex((x) => x.id === sh.id)
    if (i < 0) list.push(sh as Draft<ShapeDTO>)
    else if (!deepEqual(list[i], sh)) list[i] = sh as Draft<ShapeDTO>
  }
  for (let i = list.length - 1; i >= 0; i--)
    if (list[i]!.owner === featureId && !shapes.some((sh) => sh.id === list[i]!.id))
      list.splice(i, 1)
  if (list.length === 0) delete target.shapes
}

// ── per-kind add / update ──────────────────────────────────────────────────────────────────

/** What a kind's `build` gets besides its args. */
export interface FeatureBuildContext {
  readonly f: Fields
  readonly id: string
  readonly name: string
  readonly on: string
  /** The operations before the feature's block. */
  readonly before: readonly Operation[]
  /** The part's features before the edit (Clones v2 joins a member Clones' source, G2). */
  readonly features: readonly LoadedFeature[]
  /** The part's stock (DF669: an edge break's target faces). */
  readonly stock?: Stock
  /** The block the part fills (`partBoxStock`): what a default position is measured on (DF1584). */
  readonly box?: Stock
  /** The part's frame in the stock. */
  readonly frame?: PartFrame
  /** What the kind's `prepare` gave (text: the font it read). */
  readonly prepared?: unknown
}

/** A feature kind with its command parameters (`design.<kind>.add` / `.update`). */
export interface FeatureCommandSpec<
  P extends z.ZodRawShape,
  F extends FeatureBase,
> extends FeatureKindSpec<F> {
  readonly params: P
  /** Parameters required on add (all are optional on update). */
  readonly required: readonly (keyof P & string)[]
  /** false: no `on` arg (the kind derives its face, Clones from the source). */
  readonly onArg?: false
  /** The `on` arg's schema when it says more than the primer's `on` (an edge break's face). */
  readonly onSchema?: z.ZodType<string>
  /** The add tool's summary when the feature does not go at the end (Clones: after its source). */
  readonly addSummary?: string
  /**
   * Short update-tool schemas for params whose full schema is long ("As design.<kind>.add"):
   * the full one is listed once, on add; the update lists these (`listedArgs`) and validates
   * the full ones (tools/list budget, llm-api.md#schemas). Absent: the update lists them in full.
   */
  readonly updateParams?: { readonly [K in keyof P]?: z.ZodType }
  /**
   * Short add-tool schemas for params whose full schema another tool lists ("As
   * design.pattern.add boundary", engraved-patterns.md E3); the add validates the full ones.
   */
  readonly addParams?: { readonly [K in keyof P]?: z.ZodType }
  /**
   * true: add and update take `dryRun` (engraved-patterns.md § Agent API): the same checks and
   * result, nothing written (no patches, so no commit, undo entry or revision). Opt-in per kind
   * (one arg per tool in tools/list).
   */
  readonly dryRun?: true
  /**
   * DF185: one folded tool `design.<kind>.set` instead of add and update (the tools/list budget,
   * docs/modes/layer-joints.md#agent-api): without `featureId` it adds, with it it updates.
   */
  readonly folded?: {
    readonly summary: string
    /** The params as `tools/list` sketches them (docs/modes/text.md#agent-api); absent: in full. */
    readonly listed?: { readonly [K in keyof P | 'on']?: z.ZodType }
  }
  /**
   * The face a feature takes when `on` is not given (DF185: a joint's follows its side and
   * outline): on add, and on update when it returns a face; undefined = the usual default (add:
   * the last top facing floor, update: the previous face).
   */
  defaultOn?(
    args: Readonly<Record<string, unknown>>,
    prev: F | undefined,
    ops: readonly Operation[],
    stock: Stock,
    frame?: PartFrame,
  ): string | undefined
  /**
   * DF1594: without `on` the feature lies on what is seen at its centre (absent: the part's
   * middle): a pocket's floor where the face is cut away.
   */
  readonly onSeen?: true
  /**
   * The name `add` gives without a `name` arg (DF240: Clones from their source); undefined = the
   * kind's "<label> <n>".
   */
  defaultName?(
    args: Partial<z.output<z.ZodObject<P>>>,
    c: Pick<FeatureBuildContext, 'before' | 'features'>,
  ): string | undefined
  /**
   * Reads files the args name before the document changes (text: its font); its value is `build`'s
   * `c.prepared`. Doc: docs/architecture/commands.md#prepared-input
   */
  prepare?(
    doc: ProjectDoc,
    args: Readonly<Record<string, unknown>>,
    ctx: CommandContext,
  ): AsyncAppResult<unknown>
  /** The feature from args as entered (parsed through `c.f`) and its previous version. */
  build(args: Partial<z.output<z.ZodObject<P>>>, prev: F | undefined, c: FeatureBuildContext): F
}

/**
 * `design.<kind>.add` and `.update` of a feature kind; registers the kind. Results carry
 * `{ featureId, operationIds, warnings }`.
 */
export function featureKindCommands<P extends z.ZodRawShape, F extends FeatureBase>(
  spec: FeatureCommandSpec<P, F>,
): AppResult<AnyCommand[]> {
  const registered = registerFeatureKind(spec)
  if (registered.isErr()) return registered
  const lower = spec.label.toLowerCase()
  const optional = (required: boolean) =>
    Object.fromEntries(
      Object.entries(spec.params).map(([k, s]) => [
        k,
        required && spec.required.includes(k) ? s : (s as z.ZodType).optional(),
      ]),
    ) as P
  type Args = { partId: string; name?: string; on?: string; dryRun?: boolean } & Partial<
    z.output<z.ZodObject<P>>
  >
  const dryRunArg =
    spec.dryRun === true
      ? { dryRun: z.boolean().optional().describe('true: result only, part unchanged') }
      : {}

  const reads =
    spec.prepare === undefined
      ? {}
      : {
          prepare: (doc: ProjectDoc, args: unknown, ctx: CommandContext) =>
            spec.prepare!(doc, args as Readonly<Record<string, unknown>>, ctx),
        }

  const add = defineCommand({
    kind: 'document',
    name: `design.${spec.kind}.add`,
    summary:
      spec.addSummary ?? `Add ${an(lower)} feature and its operations at the end of the part.`,
    title: () => `Add ${lower}`,
    machine: false,
    args: z.object({
      ...PartArg,
      name: NameArg.optional(),
      ...(spec.onArg === false ? {} : { on: (spec.onSchema ?? OnArg).optional() }),
      ...optional(true),
      ...dryRunArg,
    }),
    ...(spec.addParams === undefined
      ? {}
      : { listedArgs: spec.addParams as Readonly<Record<string, z.ZodType>> }),
    result: FeatureResult,
    ...reads,
    run(draft, rawArgs, ctx, prepared) {
      const where = `design.${spec.kind}.add`
      const args = rawArgs as Args
      const loaded = load(draft, args.partId, where)
      if (loaded.isErr()) return loaded
      const l = loaded.unwrap()
      const ops = l.part.operations
      const env = shapeEnv(l, ctx.services.region2d)
      const f = new Fields(
        l.units,
        SurfaceTable.build(ops, l.stock).resolver(ops.length, l.variables),
        env,
      )
      const n = nextIdNumber(draft, args.partId, spec.idPrefix)
      const id = `${spec.idPrefix}${n}`
      const name =
        args.name ??
        spec.defaultName?.(args, { before: ops, features: l.features }) ??
        `${spec.label} ${n}`
      const feature = spec.build(args, undefined, {
        f,
        id,
        name,
        on:
          args.on ??
          spec.defaultOn?.(args, undefined, ops, l.stock, l.part.frame) ??
          (spec.onSeen === true ? seenAt(args, l, f, ctx.services.region2d) : undefined) ??
          defaultOn(ops, featureCentre(args, l, f)),
        before: ops,
        features: l.features,
        stock: l.stock,
        box: partBoxStock(l.stock, l.part.frame),
        ...(l.part.frame === undefined ? {} : { frame: l.part.frame }),
        prepared,
      })
      const parsed = f.done()
      if (parsed.isErr()) return Err(parsed.unwrapErr().withContext(where))
      return finish(draft, args.partId, l, spec, feature, undefined, where, ctx, f.adjusted, {
        dryRun: args.dryRun === true,
      })
    },
  })

  const update = defineCommand({
    kind: 'document',
    name: `design.${spec.kind}.update`,
    summary: `Change ${an(lower)} feature; its operations are regenerated.`,
    title: () => `Update ${lower}`,
    machine: false,
    args: z.object({
      ...FeatureArg,
      name: NameArg.optional(),
      ...(spec.onArg === false ? {} : { on: (spec.onSchema ?? OnArg).optional() }),
      ...optional(false),
      ...dryRunArg,
    }),
    // the long params are sketched in tools/list only; the args above validate them in full
    ...(spec.updateParams === undefined
      ? {}
      : { listedArgs: spec.updateParams as Readonly<Record<string, z.ZodType>> }),
    result: FeatureResult,
    ...reads,
    run(draft, rawArgs, ctx, prepared) {
      const where = `design.${spec.kind}.update`
      const args = rawArgs as Args & { featureId: string }
      const loaded = load(draft, args.partId, where)
      if (loaded.isErr()) return loaded
      const l = loaded.unwrap()
      const found = findFeature(l, args.featureId, where)
      if (found.isErr()) return found
      if (found.unwrap().loaded.spec.kind !== spec.kind)
        return fail(
          'input.malformed',
          `${args.featureId} is a ${found.unwrap().loaded.spec.kind}, not a ${spec.kind}`,
          {
            issues: [
              { path: ['featureId'], rule: 'featureKind', message: `not a ${lower} feature` },
            ],
            where,
          },
        )
      const prev = found.unwrap().loaded.feature as F
      const { ownedStart: start } = featureSpan(l.part.operations, found.unwrap().loaded)
      const env = shapeEnv(l, ctx.services.region2d)
      const f = new Fields(
        l.units,
        SurfaceTable.build(l.part.operations, l.stock).resolver(start, l.variables),
        env,
      )
      const feature = spec.build(args, prev, {
        f,
        id: prev.id,
        name: args.name ?? prev.name,
        on:
          args.on ??
          spec.defaultOn?.(args, prev, l.part.operations, l.stock, l.part.frame) ??
          prev.on,
        before: l.part.operations.slice(0, start),
        features: l.features,
        stock: l.stock,
        box: partBoxStock(l.stock, l.part.frame),
        ...(l.part.frame === undefined ? {} : { frame: l.part.frame }),
        prepared,
      })
      const parsed = f.done()
      if (parsed.isErr()) return Err(parsed.unwrapErr().withContext(where))
      return finish(draft, args.partId, l, spec, feature, prev, where, ctx, f.adjusted, {
        dryRun: args.dryRun === true,
      })
    },
  })
  if (spec.folded === undefined) return Ok([add, update])
  // DF185: add and update behind one tool, chosen by `featureId`
  const set = defineCommand({
    kind: 'document',
    name: `design.${spec.kind}.set`,
    summary: spec.folded.summary,
    title: (a) =>
      (a as { featureId?: string }).featureId === undefined ? `Add ${lower}` : `Update ${lower}`,
    machine: false,
    args: z.object({
      ...PartArg,
      featureId: FeatureIdSchema.optional(),
      name: NameArg.optional(),
      ...(spec.onArg === false ? {} : { on: (spec.onSchema ?? OnArg).optional() }),
      ...optional(false),
      ...dryRunArg,
    }),
    ...(spec.folded.listed === undefined
      ? {}
      : { listedArgs: spec.folded.listed as Readonly<Record<string, z.ZodType>> }),
    result: FeatureResult,
    ...reads,
    run(draft, rawArgs, ctx, prepared) {
      const a = rawArgs as Readonly<Record<string, unknown>>
      if (a['featureId'] !== undefined)
        return update.run(draft, rawArgs as never, ctx, prepared as never)
      const missing = spec.required.filter((k) => a[k] === undefined)
      if (missing.length > 0)
        return fail('input.malformed', `a new ${lower} needs ${missing.join(', ')}`, {
          where: `design.${spec.kind}.set`,
          issues: missing.map((k) => ({ path: [k], rule: 'required', message: 'required' })),
        })
      return add.run(draft, rawArgs as never, ctx, prepared as never)
    },
  })
  return Ok([set])
}

export function finish<F extends FeatureBase>(
  draft: Draft<ProjectDoc>,
  partId: string,
  loaded: LoadedPart,
  spec: FeatureKindSpec<F>,
  feature: F,
  prev: F | undefined,
  where: string,
  ctx: CommandContext,
  /** What the DF120 apply rule changed while building the feature (pattern cells). */
  adjusted: readonly Adjusted[] = [],
  { dryRun = false }: { readonly dryRun?: boolean } = {},
) {
  const placed = placeFeature(
    loaded,
    spec,
    feature,
    prev,
    where,
    shapeEnv(loaded, ctx.services.region2d),
  )
  if (placed.isErr()) return placed
  const dto = spec.toDTO(feature)
  // dryRun: the same write on a copy of the part (no patches on the draft), read as after it
  let view = loaded
  if (dryRun) {
    const base = { parts: { [partId]: baseOf(draft.parts[partId]!) } } as unknown as ProjectDoc
    const after = produce(base, (d) => writePlaced(d, partId, placed.unwrap(), dto))
    view = { ...loaded, dto: after.parts[partId]! }
  } else writePlaced(draft, partId, placed.unwrap(), dto)
  const shapes = view.dto.shapes ?? []
  const owned = placed.unwrap().owned
  const result = {
    featureId: feature.id,
    operationIds: owned.map((o) => o.id),
    ...(spec.resultOf?.(feature, shapes as readonly ShapeDTO[], ctx.services.region2d, {
      operations: owned,
      ...(loaded.snapshots === undefined ? {} : { snapshots: loaded.snapshots }),
    }) ?? {}),
    ...(adjusted.length > 0 ? { adjusted: [...adjusted] } : {}),
  }
  return withWarnings(result, view, placed.unwrap().ops, ctx, where, placed.unwrap().features)
}

/**
 * `design.featureOwned` for a feature nested in another (a hole that is a Clones source): it
 * moves and goes with that feature's span (`design.clones.update { source }` takes it out).
 */
export function refuseNestedFeature(
  l: LoadedPart,
  featureId: string,
  where: string,
): AppResult<void> {
  const ops = l.part.operations
  const first = ops.find((o) => ownerOf(o) === featureId)
  const outer = first === undefined ? undefined : nestingFeature(ops, l.features, first.id)
  if (outer === undefined) return Ok(undefined)
  return fail(
    'design.featureOwned',
    `${featureId} is nested in ${outer.feature.name} (${outer.feature.id}); change that feature instead`,
    {
      issues: [
        {
          path: ['featureId'],
          rule: 'featureNested',
          message: `nested in ${outer.feature.name}`,
          params: { featureId: outer.feature.id },
        },
      ],
      data: { featureId, outerFeatureId: outer.feature.id },
      where,
    },
  )
}

/** `lower` with its indefinite article (an engraved pattern). */
const an = (lower: string): string => `${/^[aeiou]/.test(lower) ? 'an' : 'a'} ${lower}`

// ── shared commands ────────────────────────────────────────────────────────────────────────

const featureRemove = defineCommand({
  kind: 'document',
  name: 'design.feature.remove',
  summary: 'Remove a feature and its operations (design.referenced if later ones use them).',
  title: () => 'Remove feature',
  machine: false,
  args: z.object(FeatureArg),
  result: FeatureResult,
  run(draft, args, ctx) {
    const where = 'design.feature.remove'
    const loaded = load(draft, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const found = findFeature(l, args.featureId, where)
    if (found.isErr()) return found
    const ops = l.part.operations
    const nested = refuseNestedFeature(l, args.featureId, where)
    if (nested.isErr()) return nested
    // nested operations stay (Clones: removing them keeps the source, C4)
    const { start, end } = featureBlock(ops, args.featureId)
    const rest = [...ops.slice(0, start), ...ops.slice(end)]
    // EBQ4: edge breaks targeting its operations drop those edges (proposal-edge-finishes.md)
    const drop = dropRemovedTargets(
      l.features.filter((f) => f.feature.id !== args.featureId),
      new Set(ops.slice(start, end).map((o) => o.id)),
      ops,
    )
    const followed = followEdgeBreaks(
      rest,
      drop.features,
      l.dto.shapes ?? [],
      l.stock,
      ctx.services.region2d,
    )
    if (followed.isErr()) return Err(followed.unwrapErr().withContext(where))
    const next = followed.unwrap()
    const refs = checkReferences(next, l.stock, l.part.planes)
    if (refs.isErr()) return Err(refs.unwrapErr().withContext(where, { featureId: args.featureId }))
    const target = draft.parts[args.partId]!
    if (next === rest) target.operations.splice(start, end - start)
    else writeOperations(draft, args.partId, next)
    writeFeatures(draft, args.partId, drop.features, drop.changed)
    target.features!.splice(
      target.features!.findIndex((f) => f.id === args.featureId),
      1,
    )
    if (target.features!.length === 0) delete target.features
    // its owned shapes go with it (patterns P1)
    if (target.shapes?.some((x) => x.owner === args.featureId) === true)
      writeOwnedShapes(target, args.featureId, [])
    const result = {
      featureId: args.featureId,
      operationIds: ops.slice(start, end).map((o) => o.id),
      ...(drop.dropped.length === 0 ? {} : { dropped: drop.dropped }),
    }
    return withWarnings(result, l, next, ctx, where, drop.features)
  },
})

const featureMove = defineCommand({
  kind: 'document',
  name: 'design.feature.move',
  summary: "Move a feature's operations as one block.",
  title: () => 'Move feature',
  machine: false,
  args: z.object({
    ...FeatureArg,
    toIndex: z.number().int().min(0).describe('New 0-based index of its first operation'),
  }),
  result: FeatureResult,
  run(draft, args, ctx) {
    const where = 'design.feature.move'
    const loaded = load(draft, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const found = findFeature(l, args.featureId, where)
    if (found.isErr()) return found
    const ops = l.part.operations
    const nested = refuseNestedFeature(l, args.featureId, where)
    if (nested.isErr()) return nested
    // the span: nested operations and the owned block move as one unit
    const { start, end } = featureSpan(ops, found.unwrap().loaded)
    const size = end - start
    const max = ops.length - size
    if (args.toIndex > max)
      return fail('input.malformed', 'toIndex is past the end of the operation list', {
        issues: [
          { path: ['toIndex'], rule: 'range', message: `must be at most ${max}`, params: { max } },
        ],
        where,
      })
    const operationIds = ops.slice(start, end).map((o) => o.id)
    if (args.toIndex === start)
      return withWarnings({ featureId: args.featureId, operationIds }, l, ops, ctx, where)
    const rest = [...ops.slice(0, start), ...ops.slice(end)]
    const next = [
      ...rest.slice(0, args.toIndex),
      ...ops.slice(start, end),
      ...rest.slice(args.toIndex),
    ]
    const split = splitFeature(next, args.toIndex, args.toIndex + size, where, l.features)
    if (split.isErr()) return split
    const refs = checkReferences(next, l.stock, l.part.planes)
    if (refs.isErr()) return Err(refs.unwrapErr().withContext(where, { featureId: args.featureId }))
    const list = draft.parts[args.partId]!.operations
    const block = list.splice(start, size)
    list.splice(args.toIndex, 0, ...block)
    return withWarnings({ featureId: args.featureId, operationIds }, l, next, ctx, where)
  },
})

const FeatureEntry = z.object({
  feature: FeatureDtoSchema.describe('The feature record (kind parameters included)'),
  index: z.number().int().describe('Operation index of its owned block'),
  operationIds: z.array(OperationIdSchema).describe('Owned operations in design order'),
})

const featureList = defineQuery({
  name: 'design.feature.list',
  summary: "List a part's features and their operations (featureId: one).",
  args: z.object({ ...PartArg, featureId: FeatureIdSchema.optional() }),
  result: z.object({ features: z.array(FeatureEntry) }),
  run(doc, args) {
    const where = 'design.feature.list'
    const loaded = load(doc as Draft<ProjectDoc>, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const ops = l.part.operations
    const entry = (lf: LoadedFeature) => {
      const { ownedStart: start, end } = featureSpan(ops, lf)
      const dto = l.dto.features!.find((f) => f.id === lf.feature.id)!
      return { feature: dto, index: start, operationIds: ops.slice(start, end).map((o) => o.id) }
    }
    if (args.featureId !== undefined) {
      const found = findFeature(l, args.featureId, where)
      if (found.isErr()) return found
      return Ok({ features: [entry(found.unwrap().loaded)] })
    }
    const features = l.features.map(entry).sort((a, b) => a.index - b.index)
    return Ok({ features })
  },
})

export const FEATURE_COMMANDS: readonly AnyCommand[] = [featureRemove, featureMove]
export const FEATURE_QUERIES: readonly QueryDef[] = [featureList]

/** DF1594: the floor under a new feature's centre, or under the middle of the part's face. */
function seenAt(
  args: object,
  l: LoadedPart,
  f: Fields,
  port: Region2dPort | undefined,
): string | undefined {
  const box = partBoxStock(l.stock, l.part.frame)
  const centre = featureCentre(args, l, f)?.center ?? [
    box.length.canonical / 2,
    box.width.canonical / 2,
  ]
  return centre.every(Number.isFinite) ? floorSeenAt(l, centre, port) : undefined
}

/**
 * DF154: a feature's centre (`center` arg, top face frame) for its default `on`, parsed on a
 * scratch Fields so its errors come once, from the feature's own build.
 */
function featureCentre(args: object, l: LoadedPart, f: Fields): ReturnType<typeof centreAt> {
  const c = (args as { center?: unknown }).center
  if (!Array.isArray(c) || c.length !== 2 || !c.every((x) => typeof x === 'string'))
    return undefined
  const scratch = f.scratch()
  return centreAt(
    l.stock,
    [
      scratch.q('center.0', 'length', c[0] as string),
      scratch.q('center.1', 'length', c[1] as string),
    ],
    l.part.frame,
  )
}
