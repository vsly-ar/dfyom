/**
 * Clones commands (v0.4 F5): `design.clones.add` / `.update` (built by `featureKindCommands`),
 * the query `design.clones.preview`, and `design.clonesFollow`, the document and apply hook that
 * re-runs every Clones expansion whose source changed, in the same command (one undo step,
 * features.md § Editing the source).
 * Doc: docs/modes/features.md#clones, docs/modes/design-v0.4.md#implementation-f5
 */
import type { Draft } from 'immer'
import { z } from 'zod'
import { AppError } from '../../../shared/errors/app-error'
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import {
  defineQuery,
  type AnyCommand,
  type ApplyHook,
  type DocumentHook,
  type QueryDef,
} from '../../commands/define'
import type { CommandContext } from '../../commands/context'
import { deepEqual } from '../../library/snapshot'
import type { ProjectDoc } from '../../project/document'
import { Fields, invalid, load, PartArg, settle, shapeEnv, Src } from '../commands'
import { DfmWarningSchema } from '../warnings'
import { toGeometryInput } from '../geometry-input'
import { keepable, trapCount } from '../../geometry/2d/traps'
import { shapesOf } from '../operation'
import {
  featureSpan,
  materialize,
  ownedOperationId,
  ownerOf,
  type FeatureKindSpec,
} from '../feature'
import { featureKindCommands, type FeatureCommandSpec } from '../feature-commands'
import { FeatureIdSchema } from '../feature.dto'
import { loadPart } from '../load'
import { partBoxStock } from '../workpiece'
import { operationToDTO, recordOf } from '../operation'
import { baseOf, isFrozenRecord } from '../frozen-memo'
import { ShapeIdSchema } from '../shape.dto'
import { SurfaceTable } from '../surfaces'
import {
  CLONE_ROW_MAX,
  CLONE_ROWS_MAX,
  clonesKindSpec,
  clonesWarnings,
  ClonesSourceSchema,
  expandClones,
  featurePath,
  mapRow,
  clonesDefaultName,
  normalizeSource,
  rowIssues,
  sourceFace,
  sourceIssues,
  sourceMembers,
  sourceOperations,
  type CloneRow,
  type Clones,
} from './clones'
import { mirrorRefIssues } from './mirror'
import { carrySources, type CommandLookup } from './carry'

const count = z.number().int().min(1).max(CLONE_ROW_MAX)
const skip = z.array(z.number().int().min(0)).max(CLONE_ROW_MAX).optional()

// Field meanings live in one description on `rows` (tools/list budget, llm-api.md § Implementation).
const RowArg = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('grid'), cols: count, rows: count, du: Src, dv: Src, skip }),
  z.object({ kind: z.literal('offset'), count, du: Src, dv: Src, skip }),
  z.object({ kind: z.literal('polar'), count, angle: Src, distance: Src, skip }),
  z.object({ kind: z.literal('arc'), radius: Src, angle: Src, arc: Src, step: Src, skip }),
  z.object({ kind: z.literal('point'), u: Src, v: Src, skip }),
  z.object({
    kind: z.literal('along'),
    shapeId: ShapeIdSchema,
    start: Src.optional(),
    spacing: Src.optional(),
    count: count.optional(),
    skip,
  }),
  // clones-mirror.md § Agent API
  z.object({
    kind: z.literal('mirror'),
    flip: z.enum(['u', 'v']),
    about: z.string().min(1).max(128).optional(),
    at: Src.optional(),
    skip,
  }),
])
type RowArgs = z.output<typeof RowArg>

const RowsArg = z
  .array(RowArg)
  .max(CLONE_ROWS_MAX)
  .describe(
    'From the source, each row from the last position of the one before. grid: cols × rows cells, first on that position (cols·rows−1 clones; du/dv 0 only with 1 col/row). offset, polar: count steps past it (count clones); polar angle from +u CCW. arc: centre radius away at angle, sweep (±360°, + CCW) per step. point: absolute u v. along: one-item shape starting on that position; from arc length start (0), every spacing or count evenly (none at length 0). mirror (last rows): flip all before in u|v across at, about centre or part centre. skip: row point indices from 0 (first row: instance n is n-2) left out, numbers kept.',
  )

const params = {
  source: ClonesSourceSchema.describe(
    'Existing operations, one feature, or a group: featureIds (a Clones brings its source) + operationIds',
  ),
  rows: RowsArg,
}

/**
 * `source` and `rows` as the update and preview tools list them (`listedArgs`): their full
 * schemas are listed on design.clones.add only; both tools validate them in full (tools/list
 * budget, llm-api.md#schemas).
 */
const AS_ADD = {
  source: z.looseObject({}).describe('As design.clones.add source'),
  rows: z.array(z.looseObject({})).max(CLONE_ROWS_MAX).describe('As design.clones.add rows'),
}

function parseRow(f: Fields, r: RowArgs, i: number): CloneRow {
  if (r.kind === 'mirror' && r.about !== undefined && r.at !== undefined)
    f.refuse(`rows.${i}.at`, 'oneOf', 'give about or at, not both')
  return mapRow<string, unknown>(r, (src, k, kind) =>
    f.q(`rows.${i}.${k}`, kind, src),
  ) as unknown as CloneRow
}

export const clonesSpec: FeatureCommandSpec<typeof params, Clones> = {
  ...clonesKindSpec,
  params,
  required: ['source', 'rows'],
  updateParams: AS_ADD,
  onArg: false,
  addSummary: 'Clone operations or a feature along a path; instances go right after the source.',
  // DF240 CU2: "Pocket 1 clones" (docs/modes/features.md#clones-ux-hardening-df240)
  defaultName: (a, { before, features }) =>
    a.source === undefined
      ? undefined
      : clonesDefaultName(
          normalizeSource(a.source, features, before),
          features,
          before.map((o) => ({ id: o.id, name: o.name, featureId: ownerOf(o) })),
        ),
  build: (a, prev, { f, id, name, before, on, features }) => {
    // a member Clones brings its own source members into the group (G2)
    const source =
      a.source === undefined ? prev!.source : normalizeSource(a.source, features, before)
    const rows = a.rows !== undefined ? a.rows.map((r, i) => parseRow(f, r, i)) : prev!.rows
    return {
      kind: 'clones',
      id,
      name,
      on: sourceFace(sourceOperations(source, before)) ?? prev?.on ?? on,
      source,
      rows,
    }
  },
}

/** `design.clones.add` / `.update`; registers the kind once per module instance. */
const built = featureKindCommands(clonesSpec)
// a kind clash is a bug in the registry (error-handling rule 3 b)
if (built.isErr()) throw built.unwrapErr()
const CLONES_KIND_COMMANDS = built.unwrap()

// ── follow: re-run the expansion when the source changed ─────────────────────────────────────

/**
 * Every Clones feature of every part brought in line with its source: re-expanded, the owned
 * block rewritten where it differs (and the feature's `on` where the source moved face), then
 * the whole part checked. A source edit that breaks the Clones (a source on two faces, a role
 * that disappears while referenced, over the limit) fails the command.
 */
export function followClones(draft: Draft<ProjectDoc>, ctx: CommandContext): AppResult<void> {
  const where = 'design.clonesFollow'
  for (const partId of Object.keys(draft.parts)) {
    const features = draft.parts[partId]!.features
    if (features === undefined || !features.some((f) => f.kind === 'clones')) continue
    const loaded = loadPart(draft as ProjectDoc, partId, where, true)
    if (loaded.isErr()) {
      // an edit a Clones cannot follow (a shape an `along` row reads, F6) is the expansion's own
      // refusal, not a corrupt part
      const e = loaded.unwrapErr()
      const c = e.cause
      return Err(c instanceof AppError && c.code === 'model.invariant' ? c.withContext(where) : e)
    }
    const l = loaded.unwrap()
    let ops = l.part.operations
    let changed = false
    const ons = new Map<string, string>()
    // the records the part was loaded from: unchanged ones are frozen (P5, frozen-memo.ts)
    const records = baseOf(draft.parts[partId]!)
    const stockRecord = baseOf(draft.snapshots[records.stock])
    // in design order of their spans: a member Clones (G2) lies inside its outer one's source and
    // is followed first, so the outer copies its new instances
    const order = [...l.features.entries()]
      .filter(([, lf]) => lf.spec === (clonesSpec as unknown as FeatureKindSpec))
      .map(([k, lf]) => ({ k, lf, at: featureSpan(ops, lf).ownedStart }))
      .sort((a, b) => a.at - b.at)
    for (const { k, lf } of order) {
      const c = lf.feature as Clones
      const issues = sourceIssues(c, ops, l.features)
      if (issues.length > 0)
        return invalid(issues, where).mapErr((e) => e.withContext(where, { featureId: c.id }))
      const on = sourceFace(sourceOperations(c.source, ops))
      if (on !== undefined && on !== c.on) ons.set(c.id, on)
      const span = featureSpan(ops, lf)
      // a mirror row's reference removed, moved after the instances or off the face (DF126)
      const refs = mirrorRefIssues(c.rows, c, on ?? c.on, ops)
      if (refs.length > 0)
        return invalid(refs, where).mapErr((e) => e.withContext(where, { featureId: c.id }))
      // inputs and block as a committed document had them, already in line: nothing to redo
      // a mirror row's `about` may read operations after the block (DF126): all of them then
      const key = changed
        ? undefined
        : [
            stockRecord,
            l.units,
            records.shapes,
            records.planes,
            ...(clonesSpec.readsAfter?.(c) === true
              ? records.operations
              : records.operations.slice(0, span.end)),
          ]
      const record = records.features?.[k]
      const cacheable =
        key !== undefined &&
        isFrozenRecord(record) &&
        key.every((x) => typeof x !== 'object' || Object.isFrozen(x))
      if (cacheable && sameKey(followed.get(record), key)) continue
      const before = trapCount(ctx.services.region2d)
      const expanded = expandClones(c, {
        units: l.units,
        // PF1: the part's box (a mirror about the centre is the part's)
        stock: partBoxStock(l.stock, l.part.frame),
        before: ops.slice(0, span.ownedStart),
        ownedId: (role) => ownedOperationId(c.id, role),
        shapes: l.dto.shapes ?? [],
        region2d: ctx.services.region2d,
        after: ops.slice(span.end),
        planes: l.part.planes,
      })
      if (expanded.isErr()) return Err(expanded.unwrapErr().withContext(where, { featureId: c.id }))
      const prevBlock = ops.slice(span.ownedStart, span.end)
      const owned = materialize(c, expanded.unwrap(), prevBlock, c.name, true)
      if (owned.isErr()) return owned
      const same =
        owned.unwrap().length === prevBlock.length &&
        owned.unwrap().every((o, i) => deepEqual(operationToDTO(o), operationToDTO(prevBlock[i]!)))
      if (same) {
        // DF631: never "in line" by an expansion made through a 2D-library trap
        if (cacheable && keepable(ctx.services.region2d, before)) followed.set(record, key)
        continue
      }
      ops = [...ops.slice(0, span.ownedStart), ...owned.unwrap(), ...ops.slice(span.end)]
      changed = true
    }
    if (changed) {
      const settled = settle(
        ops,
        l.stock,
        undefined,
        false,
        where,
        shapeEnv(l, ctx.services.region2d),
        l.part.operations,
      )
      if (settled.isErr()) return settled
      const list = draft.parts[partId]!.operations
      const base = baseOf(list)
      const byId = new Map(list.map((o, i) => [o.id, { prev: o, record: base[i] }]))
      const next = settled.unwrap().map((op) => {
        const was = byId.get(op.id)
        // loaded from the record it writes back as (P5): kept without converting
        if (was !== undefined && recordOf(op) === was.record) return was.prev
        const dto = operationToDTO(op)
        return was !== undefined && deepEqual(was.prev, dto) ? was.prev : dto
      })
      if (next.length !== list.length || next.some((o, i) => o !== list[i]))
        list.splice(0, list.length, ...next)
    }
    for (const [id, on] of ons) {
      const f = draft.parts[partId]!.features!.find((x) => x.id === id)
      if (f !== undefined) f.on = on
    }
  }
  return Ok(undefined)
}

/**
 * The inputs (stock snapshot, units, shape records, the operation records up to the end of its
 * block) with which a Clones feature record was found in line with its source, all frozen: the
 * same inputs again need no expansion and comparison (hardening P5).
 */
const followed = new WeakMap<object, readonly unknown[]>()

const sameKey = (a: readonly unknown[] | undefined, b: readonly unknown[]) =>
  a !== undefined && a.length === b.length && a.every((x, i) => x === b[i])

/** Some part has a Clones whose group holds a Clones (Clones v2, G2). */
function holdsNestedClones(draft: Draft<ProjectDoc>): boolean {
  return Object.values(draft.parts).some((p) =>
    (p.features ?? []).some((f) => {
      if (f.kind !== 'clones') return false
      const s = ClonesSourceSchema.safeParse((f as Record<string, unknown>)['source'])
      return s.success && sourceMembers(s.data).featureIds.some((id) => id.startsWith('clones'))
    }),
  )
}

/**
 * After every document command (commands.md#document-hooks). With `lookup` (the registry's
 * commands) a source split over two faces by an `on` change first moves as one (DF685, carry.ts).
 */
export function clonesFollowHookWith(lookup?: CommandLookup): DocumentHook {
  return {
    name: 'design.clonesFollow',
    after: (draft, command, ctx) => {
      if (lookup !== undefined) {
        const carried = carrySources(draft, command, ctx, lookup)
        if (carried.isErr()) return carried
      }
      // every part with Clones is loaded, from cached models of its unchanged records, and a
      // Clones whose inputs are all unchanged is skipped (P5); `design.clones.*` already wrote the
      // expansion, unless a Clones holds another one (G4: the outer follows the edited inner)
      return command.name.startsWith('design.clones.') && !holdsNestedClones(draft)
        ? Ok(undefined)
        : followClones(draft, ctx)
    },
  }
}

/** After the tool choice on Apply: instances take their source's new tool (C3). */
export const clonesFollowApply: ApplyHook = {
  name: 'design.clonesFollow',
  apply: (draft, _pending, ctx) => followClones(draft, ctx),
}

// ── preview ────────────────────────────────────────────────────────────────────────────────

const UVOut = z.tuple([z.number(), z.number()])
/** A mirror row's position: the axes it is mirrored in (clones-mirror.md § Agent API). */
const Mirrored = z.object({ u: z.literal(true).optional(), v: z.literal(true).optional() })

const clonesPreview = defineQuery({
  name: 'design.clones.preview',
  summary: 'Clone positions, numbers and warnings of a Clones feature or a draft; changes nothing.',
  args: z.object({
    ...PartArg,
    featureId: FeatureIdSchema.optional().describe('Absent: a draft from source and rows'),
    source: params.source.optional(),
    rows: RowsArg.optional(),
  }),
  // the draft's source and rows are listed in full on design.clones.add only
  listedArgs: AS_ADD,
  result: z.object({
    on: z.string(),
    instances: z
      .array(z.object({ n: z.number(), at: UVOut, mirrored: Mirrored.optional() }))
      .describe('1 = the source'),
    onLine: z.array(z.number()).describe('Mirror positions dropped: equal to their original'),
    rows: z.array(
      z.object({
        start: UVOut,
        end: UVOut,
        path: z.array(UVOut).describe('Drawn path: straight, along the arc or the shape'),
        centre: UVOut.optional().describe('arc'),
        mirror: z.object({ flip: z.enum(['u', 'v']), c: z.number() }).optional(),
        points: z.array(
          z.object({
            at: UVOut,
            kind: z.enum(['clone', 'skipped', 'closes', 'duplicate', 'onLine']),
            n: z.number().optional(),
            mirrored: Mirrored.optional(),
          }),
        ),
      }),
    ),
    // the draft's own warnings, not the part's: not `Warnings`, which the agent boundary turns
    // into changes against the part's last warnings (llm-api.md#result-size)
    warnings: z.array(DfmWarningSchema).describe("The Clones' own warnings (clone*)"),
  }),
  run(doc, args, ctx) {
    const where = 'design.clones.preview'
    const loaded = load(doc as Draft<ProjectDoc>, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const ops = l.part.operations
    const prev = l.features.find((f) => f.feature.id === args.featureId)?.feature as
      Clones | undefined
    if (args.featureId !== undefined && prev?.kind !== 'clones')
      return fail('input.malformed', `${args.featureId} is not a Clones feature of the part`, {
        issues: [
          { path: ['featureId'], rule: 'unknownFeature', message: 'no such Clones feature' },
        ],
        where,
      })
    const draftArgs = args
    const source =
      draftArgs.source === undefined
        ? prev?.source
        : normalizeSource(draftArgs.source, l.features, ops)
    if (source === undefined || (draftArgs.rows === undefined && prev === undefined))
      return fail('input.malformed', 'a draft needs source and rows', {
        issues: [
          { path: ['source'], rule: 'required', message: 'give featureId or source and rows' },
        ],
        where,
      })
    const f = new Fields(
      l.units,
      SurfaceTable.build(ops, l.stock).resolver(ops.length, l.variables),
    )
    const rows = draftArgs.rows?.map((r, i) => parseRow(f, r, i)) ?? prev!.rows
    const parsed = f.done()
    if (parsed.isErr()) return Err(parsed.unwrapErr().withContext(where))
    const draft: Clones = {
      kind: 'clones',
      id: prev?.id ?? 'clones0',
      name: prev?.name ?? 'Clones',
      on: sourceFace(sourceOperations(source, ops)) ?? 'stock.top',
      source,
      rows,
    }
    const shapes = l.dto.shapes ?? []
    const issues = [...rowIssues(rows, shapes), ...sourceIssues(draft, ops, l.features)]
    if (issues.length === 0) issues.push(...mirrorRefIssues(rows, draft, draft.on, ops))
    if (issues.length > 0) return invalid(issues, where)
    // the source's footprint reads the placed shapes (B3)
    const region2d = ctx.services.region2d
    const path = featurePath(draft, ops, shapes, {
      // DF1206: a mirror about the centre is the part's, as the clones made are
      stock: partBoxStock(l.stock, l.part.frame),
      port: region2d,
      planes: l.part.planes,
    })
    const input = shapesOf(ops, l.dto).andThen((placed) =>
      toGeometryInput(
        { ...l.part, ...(placed.size === 0 ? {} : { shapes: placed }) },
        l.stock,
        region2d,
      ),
    )
    if (input.isErr()) return Err(input.unwrapErr().withContext(where))
    const geometry = { operations: input.unwrap().operations, region2d, framed: l.part }
    const uv = (p: { u: number; v: number }): [number, number] => [p.u, p.v]
    return Ok({
      on: draft.on,
      instances: path.instances.map((i) => ({
        n: i.number,
        at: uv(i.at),
        ...(i.flip === undefined ? {} : { mirrored: i.flip }),
      })),
      onLine: [...path.onLine],
      rows: path.rows.map((r) => ({
        start: uv(r.start),
        end: uv(r.end),
        path: (r.curve ?? r.line).map(uv),
        ...(r.arc === undefined ? {} : { centre: uv(r.arc.centre) }),
        ...(r.mirror === undefined ? {} : { mirror: r.mirror }),
        points: r.points.map((p) => ({
          at: uv(p.at),
          kind: p.kind,
          ...(p.number === undefined ? {} : { n: p.number }),
          ...(p.flip === undefined ? {} : { mirrored: p.flip }),
        })),
      })),
      warnings: clonesWarnings(draft, ops, l.stock, l.units, shapes, geometry),
    })
  },
})

export const CLONES_COMMANDS: readonly AnyCommand[] = CLONES_KIND_COMMANDS
export const CLONES_QUERIES: readonly QueryDef[] = [clonesPreview]
