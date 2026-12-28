/**
 * Reference-model commands and the list query (`design.reference.*`).
 * Doc: docs/modes/reference-model.md#commands-and-queries
 *
 * All are `document` commands with no deferred work (instant reactions, never pending). Import
 * copies and parses the file in its `prepare` step (docs/architecture/commands.md#prepared-input)
 * and then writes the record like any other document command, so undo removes the record and
 * redo restores it without touching the file again. A reference never changes the part.
 */
import { isBar } from '../geometry/stock-shape'
import { Stock, stockGeometry } from '../library/stock'
import type { StockValuesDTO } from '../library/stock.dto'
import type { Draft } from 'immer'
import { z } from 'zod'
import {
  collect,
  Err,
  fail,
  None,
  Ok,
  type AppResult,
  type AsyncAppResult,
} from '../../shared/result'
import {
  defineAsyncQuery,
  defineCommand,
  defineQuery,
  type AnyCommand,
  type AnyQueryDef,
} from '../commands/define'
import {
  freshId,
  type CommandContext,
  type JobContext,
  type QueryContext,
} from '../commands/context'
import { quantityFromSource } from '../expression/quantity'
import { NAME_MAX } from '../library/item'
import { valuesFromDTO, type ItemValuesDTO } from '../library/library-item'
import { ownSnapshot } from '../library/snapshot'
import type { AssetRef } from '../project/assets'
import type { ProjectDoc, UnitSystem } from '../project/document'
import type { QuantityDTO } from '../quantity/quantity.dto'
import { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import { stlFlatFace, stlParse } from '../workers/tasks'
import { loadPart, partGeometryInput, type LoadedPart } from './load'
import { fieldContext, type FieldKind } from './operation'
import { PartIdSchema } from './part.dto'
import {
  AnchorSchema,
  exceedsStock,
  boxInPlacement,
  FIT_AXES,
  ghostMatrix,
  FIT_Z,
  fitAreaOf,
  fitAreaPosition,
  fitScale,
  guessUnit,
  duplicateReference,
  likelierUnit,
  lengthSource,
  placedBox,
  placedExtent,
  ReferenceWarningSchema,
  roundScaleDown,
  suggestFacingDepth,
  unionBox,
  type FitArea,
  type Placement,
  type PlacedReference,
  type ReferenceWarning,
  type StockSize,
  UNIT_MM,
} from './reference'
import { frameBox, isWholeStock, partFaceShift } from './workpiece'
import { ReferenceDtoSchema, type ReferenceDTO } from './reference.dto'
import {
  HOLE_LIMIT,
  HOLE_MAX_DIAMETER_MM,
  HOLE_TOLERANCE,
  holeGroups,
  holeSuggestion,
  type HoleGroup,
} from './mesh-holes'
import { STL_LIMITS, type Box, type StlSummary } from './stl'
import {
  assetPath,
  FaceArg,
  fitOptions,
  lengthArg,
  referenceHolesOf,
  FACE_REFUSALS,
  pickedFaceOf,
  readBody,
  referenceLevelsOf,
  referenceOvercutsOf,
  referenceSlabsOf,
  VOID_MIN_AREA,
  referenceView,
  resolveFace,
  holeMakers,
  smallestHoleTool,
  tooWideToBore,
  type HoleMakers,
  stockResolver,
  storedPlacement as placementOf,
  targetReference,
  fittedSection,
  referenceCompareOf,
  referenceHeightmapsOf,
  type ReferenceView,
} from './reference-find'
import {
  comparePlanMaps,
  cutHoles,
  PLAN_REGIONS_MAX,
  type CutKeepOut,
  type CutOwner,
} from './reference-compare-plan'
import { planOperationInputs } from '../plan/inputs'
import { awaitMachinedDoc } from '../plan/left-out'
import { designOperations, loadPlan } from '../plan/plan'
import { plansPart } from '../plan/plan-parts'
import { setupDirection } from '../plan/setups'
import { SimStockMapSchema } from '../run/sim/tiles'
import { designColumns, simulationCompareMaps } from './reference-compare-sim'
import { cacheOf, ensureToolpath, planUpstream } from '../toolpath/generate'
import { toGeneratorInputs, toolpathTool } from '../toolpath/inputs'
import { simulateHeightmapTask } from '../workers/tasks'
import { SIMULATE_CELL, type SimulateSetup } from '../toolpath/simulate'
import {
  COMPARE_LIMIT,
  COMPARE_PIECES_MAX,
  COMPARE_THRESHOLD_MM,
  cornerRadii,
  isCornerFillet,
  operationDirections,
  type CompareRaw,
} from './reference-compare'
import { wasteLoops } from './waste-loops'
import type { FittedLoop } from './reference-section'
import { isStepPath, prepareStep, type PreparedStep } from './reference-step'
import { fingerprint, fingerprintFields, type FileFingerprint } from './import-source'
import type { ImportSource, ReferenceReadOptions } from './import-source.dto'
import { existingOperations } from './reference-existing'
import {
  lengthText,
  recogniseOperations,
  type FindingKind,
  type RecognisedOperation,
  type Recognition,
} from './reference-operations'
import { Regions } from './reference-voids'
import { requirePort } from './shape'
import {
  extentOfBox,
  fitZFor,
  modelStockMargin,
  smallestFlatEndMill,
  stockForModel,
  type Extent,
} from './model-stock'
import {
  flatBaseSize,
  flatSize,
  orient,
  standsOnEdge,
  type OrientBody,
  ORIENTATIONS,
  Z_TURNS,
  type Degrees,
  type Orientation,
  type ZTurn,
} from './reference-orient'
import { DIRECTIONS, STOCK_FACE, type Direction } from '../geometry/face'
import type { Vec3 } from '../geometry/model'
import { PLANE_HINGES } from '../geometry/plane'
import { TOOL_MATCH_TOLERANCE } from '../geometry/dfm'
import { QuantityArg } from '../quantity/reply'

// ── args ──────────────────────────────────────────────────────────────────────────────────

const Src = QuantityArg
const Xyz = z.object({ x: Src.optional(), y: Src.optional(), z: Src.optional() })
const ReferenceIdSchema = z.string()
const RefArg = { partId: PartIdSchema, referenceId: ReferenceIdSchema }
const SourceUnitSchema = z.enum(['mm', 'inch'])
/** POSIX `/…`, Windows `C:\…` or `\\server\…`: the main process has no meaningful cwd. */
export const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/]|\\\\)/
const FitArg = z.object({
  anchor: AnchorSchema.optional(),
  z: z.enum(FIT_Z).optional(),
  margin: Src.optional().describe('Kept free per side in X and Y (length)'),
  scaleTo: z
    .array(z.enum(FIT_AXES))
    .min(1)
    .max(3)
    .optional()
    .describe('Largest scale fitting stock along these axes'),
})

const Warnings = z.array(ReferenceWarningSchema)
const StockSizeSchema = z.object({ length: z.number(), width: z.number(), thickness: z.number() })

const BoxSchema = z.object({
  min: z.object({ x: z.number(), y: z.number(), z: z.number() }),
  max: z.object({ x: z.number(), y: z.number(), z: z.number() }),
})
const FacingDepthSchema = z
  .record(z.string(), z.string())
  .describe(
    'By stock face id: the facing depth that faces down to this reference (project units, rounded down); only faces with a sensible value',
  )
/** What a placement edit leaves (DF60 § Scale and fit): no follow-up `list` needed. */
const PlacedFields = {
  scale: z.string().describe('The scale as written'),
  placed: BoxSchema.describe('Placed bounding box in the part frame, mm'),
  facingDepth: FacingDepthSchema,
}

// ── helpers ───────────────────────────────────────────────────────────────────────────────

function unknownReference(referenceId: string, where: string): AppResult<never> {
  return fail('input.malformed', `reference ${referenceId} does not exist in this part`, {
    issues: [{ path: ['referenceId'], rule: 'unknownReference', message: 'no such reference' }],
    where,
  })
}

function findReference(
  doc: ProjectDoc,
  partId: string,
  referenceId: string,
  where: string,
): AppResult<ReferenceDTO> {
  const ref = Object.hasOwn(doc.references, referenceId) ? doc.references[referenceId] : undefined
  if (ref === undefined || ref.partId !== partId) return unknownReference(referenceId, where)
  return Ok(ref)
}

const stockSize = (l: LoadedPart): StockSize => ({
  length: l.stock.length.canonical,
  width: l.stock.width.canonical,
  thickness: l.stock.thickness.canonical,
})

/** The fit area of a part (`fitAreaOf`): its frame, or the stock without one. */
function fitArea(l: LoadedPart): FitArea {
  const frame = l.part.frame
  const box = frame === undefined ? undefined : frameBox(frame, l.stock)
  return fitAreaOf(
    stockSize(l),
    box === undefined || isWholeStock(box, l.stock)
      ? undefined
      : {
          x: box.x.toNumber(),
          y: box.y.toNumber(),
          length: box.length.toNumber(),
          width: box.width.toNumber(),
        },
  )
}

const literal = (source: string, kind: FieldKind, units: UnitSystem) =>
  Quantity.parse(source, fieldContext(kind, units)).map((q) => q.toDTO())

function positionDto(
  mm: { x: number; y: number; z: number },
  units: UnitSystem,
  where: string,
): AppResult<ReferenceDTO['position']> {
  const all = collect([
    literal(lengthSource(mm.x, units), 'length', units),
    literal(lengthSource(mm.y, units), 'length', units),
    literal(lengthSource(mm.z, units), 'length', units),
  ])
  if (all.isErr()) return Err(all.unwrapErr().withContext(where))
  const [x, y, z] = all.unwrap()
  return Ok({ x, y, z } as ReferenceDTO['position'])
}

type FitInput = z.output<typeof FitArg>

interface Fitted {
  readonly position: ReferenceDTO['position']
  /** The fitted position (mm). */
  readonly pos: { x: number; y: number; z: number }
  /** The new scale with `scaleTo`, else undefined (the scale stays). */
  readonly scale: ReferenceDTO['scale'] | undefined
  /** The placement after the fit (mm, degrees). */
  readonly placement: Placement
}

/**
 * Fit to stock of a box (a reference's source bounds) with this placement (reference-model.md § Fit to stock): the
 * margin, then the scale to fit (`scaleTo`, rounded down), then the fitted position.
 */
function fitted(
  bounds: Box,
  p: Placement,
  l: LoadedPart,
  fit: FitInput,
  where: string,
): AppResult<Fitted> {
  // DF912: on a framed part the fit fills the part frame
  const area = fitArea(l)
  const stock = area.size
  const refused = (path: string, rule: string, message: string) =>
    fail('model.invariant', `fit.${path}: ${message}`, {
      issues: [{ path: ['fit', path], rule, message }],
      where,
    })
  let margin = 0
  if (fit.margin !== undefined) {
    const m = quantityFromSource(fit.margin, fieldContext('length', l.units), stockResolver(l))
    if (m.isErr()) return Err(m.unwrapErr().prefixIssues('fit', 'margin').withContext(where))
    margin = m.unwrap().canonical
    if (margin < 0) return refused('margin', 'nonNegative', 'must be 0 or more')
  }
  if (2 * margin >= stock.length || 2 * margin >= stock.width)
    return refused('margin', 'marginTooLarge', 'leaves no room on the stock')
  let placement = p
  let scale: ReferenceDTO['scale'] | undefined
  if (fit.scaleTo !== undefined) {
    const unit = placedExtent(bounds, { ...p, scale: 1 })
    const k = fitScale(unit, stock, fit.scaleTo, margin)
    if (!k.ok)
      return k.problem === 'marginTooLarge'
        ? refused('margin', 'marginTooLarge', 'leaves no room on the stock')
        : refused('scaleTo', 'zeroExtent', 'the reference has no size along these axes')
    const factor = roundScaleDown(k.scale)
    const dto = literal(String(factor), 'scalar', l.units)
    if (dto.isErr()) return Err(dto.unwrapErr().withContext(where))
    scale = dto.unwrap() as ReferenceDTO['scale']
    placement = { ...p, scale: factor }
  }
  const pos = fitAreaPosition(
    placedExtent(bounds, placement),
    area,
    fit.anchor ?? {},
    fit.z ?? 'top',
    margin,
  )
  return positionDto(pos, l.units, where).map((position) => ({
    position,
    pos,
    scale,
    placement: { ...placement, position: pos },
  }))
}

/** The placed box and facing depths of a record (as `design.reference.list` gives them). */
function placedFields(ref: ReferenceDTO, p: Placement, l: LoadedPart) {
  const placed = placedBox(ref.asset.bounds, p)
  const facingDepth: Record<string, string> = {}
  const boxes = [{ referenceId: ref.id, box: placed }]
  for (const d of DIRECTIONS) {
    const s = suggestFacingDepth(d, stockSize(l), boxes, l.units)
    if (s !== undefined) facingDepth[STOCK_FACE[d]] = s.source
  }
  return { scale: ref.scale.source, placed, facingDepth }
}

/** The record as it is in the draft, edited, then checked for `exceedsStock`. */
function edit(
  draft: Draft<ProjectDoc>,
  args: { partId: string; referenceId: string },
  where: string,
  change: (ref: ReferenceDTO, l: LoadedPart) => AppResult<Partial<ReferenceDTO>>,
  more: (ref: ReferenceDTO, p: Placement) => ReferenceWarning[] = () => [],
): AppResult<{ warnings: ReferenceWarning[] } & ReturnType<typeof placedFields>> {
  const doc = draft as ProjectDoc
  const loaded = loadPart(doc, args.partId, where)
  if (loaded.isErr()) return loaded
  const found = findReference(doc, args.partId, args.referenceId, where)
  if (found.isErr()) return found
  const changed = change(found.unwrap(), loaded.unwrap())
  if (changed.isErr()) return changed
  const target = draft.references[args.referenceId]!
  Object.assign(target, changed.unwrap())
  const ref = target as ReferenceDTO
  const l = loaded.unwrap()
  return placementOf(ref, where).map((p) => {
    const w = exceedsStock(ref.id, placedBox(ref.asset.bounds, p), stockSize(l))
    return {
      ...placedFields(ref, p, l),
      warnings: [...(w === undefined ? [] : [w]), ...more(ref, p)],
    }
  })
}

// ── small features after a scale change (DF60 P3) ───────────────────────────────────────────

/** The reference's hole sizes before an edit that may scale it (`reference.featureBelowTool`). */
interface HoleSizes {
  /** mm per source unit × scale of the stored record. */
  readonly factor: number
  /** The smallest library drill or end mill (mm). */
  readonly smallest: number
  /** Distinct bore diameters at `factor` (mm), with the largest count seen from one face. */
  readonly sizes: readonly { readonly diameter: number; readonly count: number }[]
}

/**
 * Reads the holes from the six stock faces when an update may change the scale (`scale`,
 * `fit.scaleTo` or `sourceUnit`) and the library has a drill or end mill; nothing otherwise, or
 * when the mesh cannot be read (the warning is a hint, never a reason to refuse the edit). The
 * worker keeps the holes per face, so later scale edits read none again.
 * Doc: docs/modes/reference-tools.md#5-scale-and-fit
 */
async function holeSizes(
  doc: ProjectDoc,
  args: { partId: string; referenceId: string },
  ctx: CommandContext,
  where: string,
): Promise<HoleSizes | undefined> {
  const smallest = smallestHoleTool(ctx)
  if (smallest === undefined) return undefined
  const loaded = loadPart(doc, args.partId, where)
  const found = findReference(doc, args.partId, args.referenceId, where)
  if (loaded.isErr() || found.isErr()) return undefined
  const ref = found.unwrap()
  const p = placementOf(ref, where)
  if (p.isErr()) return undefined
  const sizes: { diameter: number; count: number }[] = []
  for (const d of DIRECTIONS) {
    const view = referenceView(ref, p.unwrap(), stockSize(loaded.unwrap()), d)
    const r = await referenceHolesOf(
      ctx,
      view,
      { maxDiameter: HOLE_MAX_DIAMETER_MM, limit: HOLE_LIMIT },
      where,
    )
    if (r.isErr()) return undefined
    for (const g of holeGroups(r.unwrap().holes).groups) {
      const same = sizes.find((x) => Math.abs(x.diameter - g.size.diameter) <= HOLE_TOLERANCE)
      if (same === undefined) sizes.push({ diameter: g.size.diameter, count: g.count })
      else same.count = Math.max(same.count, g.count)
    }
  }
  return { factor: UNIT_MM[p.unwrap().sourceUnit] * p.unwrap().scale, smallest, sizes }
}

/** `reference.featureBelowTool` (info) per hole size the new placement puts below the smallest tool. */
function featureBelowTool(
  before: HoleSizes | undefined,
  ref: ReferenceDTO,
  p: Placement,
): ReferenceWarning[] {
  if (before === undefined) return []
  const ratio = (UNIT_MM[p.sourceUnit] * p.scale) / before.factor
  const out: ReferenceWarning[] = []
  for (const s of before.sizes) {
    const d = s.diameter * ratio
    if (d >= before.smallest - TOOL_MATCH_TOLERANCE) continue
    const dia = r3(d)
    out.push({
      code: 'reference.featureBelowTool',
      severity: 'info',
      message: `At scale ${ref.scale.source} ${s.count === 1 ? 'a hole' : `${s.count} holes`} of Ø ${dia} mm ${s.count === 1 ? 'is' : 'are'} smaller than the smallest drill or end mill in the library (Ø ${r3(before.smallest)} mm)`,
      referenceId: ref.id,
      params: {
        diameter: dia,
        count: s.count,
        smallest: r3(before.smallest),
        scale: ref.scale.source,
      },
    })
  }
  return out
}

function baseName(path: string): string {
  const file = path.split(/[\\/]/).pop() ?? ''
  const name = file.replace(/\.[^.]*$/, '').slice(0, NAME_MAX)
  return name.trim().length > 0 ? name : 'Reference'
}

// ── commands ──────────────────────────────────────────────────────────────────────────────

interface Imported {
  readonly kind: 'stl'
  readonly asset: AssetRef
  readonly mesh: StlSummary
  /** The face lay flat puts down, read for a preview and `layFlat` (DF1615); null: none. */
  readonly flat?: readonly [number, number, number] | null
  /** The file's base name (an STL preview's one body). */
  readonly name: string
}

const BodySchema = z.object({
  name: z.string(),
  triangles: z.number().int(),
  size: z
    .tuple([z.number(), z.number(), z.number()])
    .describe('mm as in the file (STL: source units)'),
  min: z
    .tuple([z.number(), z.number(), z.number()])
    .optional()
    .describe("STEP: low corner of the body's box in the file, mm"),
  flatSize: z
    .tuple([z.number(), z.number(), z.number()])
    .optional()
    .describe('mm, laid flat (X the longer side): the stock a new part needs'),
  flatBase: z
    .tuple([z.number(), z.number(), z.number()])
    .optional()
    .describe('mm, laid flat, turnZ 0'),
  referenceId: ReferenceIdSchema.optional().describe('When imported'),
})

/** What one new record needs besides the part. */
interface NewReference {
  readonly name: string
  readonly asset: ReferenceDTO['asset']
  readonly step?: ReferenceDTO['step']
  readonly sourceUnit: 'mm' | 'inch'
  /** deg, x then y then z (default none). */
  readonly rotation?: Degrees
  /** The common bounds of the bodies fitted as one (`asGroup`); default its own. */
  readonly group?: Box
}

/**
 * Writes one reference record, fitted (`fit`, default centre + top), and returns its id, placed
 * fields and the warnings every import gives (`exceedsStock`).
 */
const placedReference = (ref: ReferenceDTO, placed: Box): PlacedReference => ({
  id: ref.id,
  name: ref.name,
  sha256: ref.asset.sha256,
  placed,
})

/** The part's references that load, with their boxes (`duplicateReference`). */
const placedOnPart = (doc: ProjectDoc, partId: string, where: string): PlacedReference[] =>
  Object.values(doc.references)
    .filter((r) => r.partId === partId)
    .flatMap((r) => {
      const p = placementOf(r, where)
      return p.isErr() ? [] : [placedReference(r, placedBox(r.asset.bounds, p.unwrap()))]
    })

function addReference(
  draft: Draft<ProjectDoc>,
  partId: string,
  l: LoadedPart,
  r: NewReference,
  fit: FitInput,
  ctx: CommandContext,
  where: string,
): AppResult<{
  id: string
  fields: ReturnType<typeof placedFields>
  warnings: ReferenceWarning[]
}> {
  const id = ctx.ids.next('reference')
  const turn = r.rotation ?? { x: 0, y: 0, z: 0 }
  const angles = collect([
    literal(`${turn.x}°`, 'angle', l.units),
    literal(`${turn.y}°`, 'angle', l.units),
    literal(`${turn.z}°`, 'angle', l.units),
  ])
  const scale = literal('1', 'scalar', l.units)
  if (angles.isErr()) return Err(angles.unwrapErr().withContext(where))
  if (scale.isErr()) return scale
  const [ax, ay, az] = angles.unwrap()
  const base: Omit<ReferenceDTO, 'position'> = {
    id,
    partId,
    name: r.name,
    asset: r.asset,
    ...(r.step === undefined ? {} : { step: r.step }),
    sourceUnit: r.sourceUnit,
    scale: scale.unwrap() as ReferenceDTO['scale'],
    rotation: { x: ax, y: ay, z: az } as ReferenceDTO['rotation'],
  }
  const p = {
    sourceUnit: r.sourceUnit,
    scale: 1,
    rotation: turn,
    position: { x: 0, y: 0, z: 0 },
  }
  const f = fitted(r.group ?? r.asset.bounds, p, l, fit, where)
  if (f.isErr()) return f
  let { position, placement } = f.unwrap()
  const { scale: fittedScale } = f.unwrap()
  if (r.group !== undefined) {
    const own = boxInPlacement(r.asset.bounds, r.group, placement)
    const at = positionDto(own, l.units, where)
    if (at.isErr()) return at
    position = at.unwrap()
    placement = { ...placement, position: own }
  }
  const ref: ReferenceDTO = {
    ...base,
    ...(fittedScale === undefined ? {} : { scale: fittedScale }),
    position,
  }
  draft.references[id] = ref
  const fields = placedFields(ref, placement, l)
  const over = exceedsStock(id, fields.placed, stockSize(l))
  const twin = duplicateReference(
    placedReference(ref, fields.placed),
    placedOnPart(draft as ProjectDoc, partId, where),
  )
  return Ok({ id, fields, warnings: [over, twin].filter((w) => w !== undefined) })
}

const referenceImport = defineCommand({
  kind: 'document',
  name: 'design.reference.import',
  summary:
    'Import an STL or STEP as reference model, fitted to the stock (default centre + top); STEP: one per body.',
  title: () => 'Import reference',
  machine: false,
  args: z.object({
    partId: PartIdSchema,
    path: z.string().max(4096).describe('Absolute local path (.stl, .step, .stp)'),
    name: z.string().min(1).max(NAME_MAX).optional(),
    sourceUnit: SourceUnitSchema.optional().describe('STL only'),
    fit: FitArg.optional(),
    bodies: z
      .array(z.string().min(1).max(NAME_MAX))
      .min(1)
      .max(64)
      .optional()
      .describe('STEP: body names (default all)'),
    orientation: z
      .enum(ORIENTATIONS)
      .optional()
      .describe('file (default), layFlat (largest flat face down) or axis up'),
    turnZ: z
      .union(
        Z_TURNS.map((t) => z.literal(t)) as [
          z.ZodLiteral<0>,
          z.ZodLiteral<90>,
          z.ZodLiteral<180>,
          z.ZodLiteral<270>,
        ],
      )
      .optional()
      .describe('Then deg about Z (layFlat default: X longer side)'),
    asParts: z
      .boolean()
      .optional()
      .describe(
        'STEP: a part per body, stock = bounds + 2 × fit.margin (default 9 mm, more for wide end mills), same material',
      ),
    // DF1286 (import.md § Bodies kept together)
    asGroup: z.boolean().optional().describe('STEP: fit bodies as one, places kept'),
    // UX audit 3 H1/H2 (reference-model.md § Stock to model)
    sizeStock: z.boolean().optional().describe('Size part stock to model + fit.margin'),
    thickness: Src.optional().describe('Stock thickness (asParts, sizeStock)'),
    // IM5 (import.md § Change detection and update)
    update: z
      .object({ referenceId: ReferenceIdSchema })
      .optional()
      .describe('Re-read file into this reference, placement kept'),
    // IM9: the model dialog's bodies list (import.md § UI)
    preview: z.boolean().optional().describe('List bodies only'),
  }),
  result: z.object({
    referenceId: ReferenceIdSchema.optional().describe('Absent with preview'),
    referenceIds: z.array(ReferenceIdSchema).optional().describe('STEP: one per imported body'),
    partIds: z.array(PartIdSchema).optional().describe('STEP asParts: the new parts, per body'),
    sourceUnit: SourceUnitSchema,
    guess: z.object({ unit: SourceUnitSchema, reason: z.string() }).optional(),
    bodies: z.array(BodySchema).optional().describe("STEP: the file's bodies"),
    fileUnit: z.string().optional().describe('STEP: the unit the file declares (read as mm)'),
    changed: z.boolean().optional().describe('update: the mesh changed'),
    margin: z.number().optional().describe('preview: default fit.margin, mm'),
    stock: StockSizeSchema.optional().describe("The first reference's part stock, mm"),
    ...z.object(PlacedFields).partial().shape,
    warnings: Warnings,
  }),
  async prepare(doc, args, ctx: CommandContext): Promise<AppResult<LinkedImport>> {
    const r = await prepareImport(doc, args, ctx)
    if (r.isErr()) return r
    // IM5: the file's fingerprint for its link (the asset hash when there is no port)
    const fp = await fingerprint(ctx, args.path)
    return Ok({ ...r.unwrap(), fingerprint: fp, importedAt: ctx.clock.now() })
  },
  run(draft, args, ctx, prepared: LinkedImport) {
    const where = 'design.reference.import'
    if (args.update !== undefined) return updateReference(draft, args, prepared, where)
    if (args.preview === true) return bodiesPreview(draft as ProjectDoc, args.partId, prepared, ctx)
    const r = runImport(draft, args, ctx, prepared)
    const made = r as AppResult<{ referenceId: string; referenceIds?: string[] | undefined }>
    if (made.isErr()) return r
    const v = made.unwrap()
    for (const id of v.referenceIds ?? [v.referenceId]) {
      const ref = draft.references[id]
      if (ref !== undefined) ref.source = referenceSource(args, prepared, ref.step?.body)
    }
    return r
  },
})

type LinkedImport = (Imported | PreparedStep) & {
  readonly fingerprint: FileFingerprint | undefined
  readonly importedAt: number
}

/** A reference's link (IM5): the file, its fingerprint, the body, the options repeated. */
function referenceSource(
  args: ImportArgs & { readonly sourceUnit?: 'mm' | 'inch' | undefined },
  prepared: LinkedImport,
  body: string | undefined,
): ImportSource {
  const sha256 = prepared.kind === 'stl' ? prepared.asset.sha256 : prepared.step.sha256
  const options: ReferenceReadOptions = {
    ...(args.sourceUnit === undefined ? {} : { sourceUnit: args.sourceUnit }),
    ...(args.orientation === undefined ? {} : { orientation: args.orientation }),
    ...(args.turnZ === undefined ? {} : { turnZ: args.turnZ }),
    ...(args.asGroup === true ? { asGroup: true } : {}),
  }
  return {
    path: args.path,
    format: prepared.kind,
    ...(body === undefined ? {} : { group: { body } }),
    ...(prepared.fingerprint === undefined ? { sha256 } : fingerprintFields(prepared.fingerprint)),
    importedAt: prepared.importedAt,
    ...(Object.keys(options).length === 0 ? {} : { options }),
  }
}

/**
 * "Update from file" of a reference (IM5): the re-read mesh (a STEP: the body of the same name)
 * replaces the asset; name, unit, scale, rotation and position stay. A body imported `asGroup`
 * keeps its map from file to part instead of its position, so its place to the others stays
 * (import.md § Bodies kept together).
 */
function updateReference(
  draft: Draft<ProjectDoc>,
  args: ImportArgs & { readonly update?: { readonly referenceId: string } | undefined },
  prepared: LinkedImport,
  where: string,
) {
  const id = args.update!.referenceId
  const ref = draft.references[id]
  if (ref === undefined || ref.partId !== args.partId) return unknownReference(id, where)
  const loaded = loadPart(draft as ProjectDoc, args.partId, where)
  if (loaded.isErr()) return loaded
  let asset: ReferenceDTO['asset']
  let step: ReferenceDTO['step']
  if (prepared.kind === 'stl') {
    if (ref.step !== undefined)
      return invalid('path', 'formatChanged', 'the reference is from a STEP', where)
    const { asset: a, mesh } = prepared
    asset = {
      path: a.path,
      sha256: a.sha256,
      format: 'stl',
      triangles: mesh.triangles,
      bounds: mesh.bounds,
    }
  } else {
    const name = ref.step?.body
    const b =
      prepared.bodies.find((x) => x.name.slice(0, NAME_MAX) === name) ??
      (name === undefined && prepared.bodies.length === 1 ? prepared.bodies[0] : undefined)
    if (b === undefined)
      return invalid('path', 'bodyGone', `no body ${name ?? ''} in the file any more`, where)
    asset = {
      path: b.asset.path,
      sha256: b.asset.sha256,
      format: 'stl',
      triangles: b.triangles,
      bounds: b.bounds,
    }
    step = {
      path: prepared.step.path,
      sha256: prepared.step.sha256,
      body: b.name.slice(0, NAME_MAX),
      index: b.index,
    }
  }
  const changed = asset.sha256 !== ref.asset.sha256
  const read: ImportArgs = { ...args, ...(ref.source?.options ?? {}) }
  if (read.asGroup === true) {
    const old = JSON.parse(JSON.stringify(ref)) as ReferenceDTO
    const moved = placementOf(old, where).andThen((p) =>
      keptPosition(old.position, p, old.asset.bounds, asset.bounds, loaded.unwrap().units, where),
    )
    if (moved.isErr()) return moved
    ref.position = moved.unwrap()
  }
  ref.asset = asset
  if (step !== undefined) ref.step = step
  ref.source = referenceSource(read, prepared, step?.body)
  const next = JSON.parse(JSON.stringify(ref)) as ReferenceDTO
  const p = placementOf(next, where)
  if (p.isErr()) return p
  const fields = placedFields(next, p.unwrap(), loaded.unwrap())
  return Ok({ referenceId: id, sourceUnit: next.sourceUnit, changed, ...fields, warnings: [] })
}

/**
 * The position that keeps the map from file to part of `p` (made for the bounds `from`) when the
 * mesh's bounds become `to`; a coordinate that stays keeps its source (a formula).
 */
function keptPosition(
  position: ReferenceDTO['position'],
  p: Placement,
  from: Box,
  to: Box,
  units: UnitSystem,
  where: string,
): AppResult<ReferenceDTO['position']> {
  const at = boxInPlacement(to, from, p)
  return positionDto(at, units, where).map((next) => {
    const keep = (axis: 'x' | 'y' | 'z') =>
      Math.abs(at[axis] - p.position[axis]) < POSITION_EPS_MM ? position[axis] : next[axis]
    return { x: keep('x'), y: keep('y'), z: keep('z') }
  })
}

/** The file's bodies as the result lists them (mm, as in the file). */
const bodyRows = (prepared: PreparedStep, ids?: ReadonlyMap<number, string>) =>
  prepared.all.map((b, index) => ({
    name: b.name,
    triangles: b.triangles,
    size: [
      r3(b.bounds.max.x - b.bounds.min.x),
      r3(b.bounds.max.y - b.bounds.min.y),
      r3(b.bounds.max.z - b.bounds.min.z),
    ] as [number, number, number],
    min: [r3(b.bounds.min.x), r3(b.bounds.min.y), r3(b.bounds.min.z)] as [number, number, number],
    // DF194: laid flat, for a body whose mesh was read (every body unless `bodies` chose some)
    ...flatSizeOf(prepared.bodies.find((p) => p.index === index)),
    ...(ids?.has(index) === true ? { referenceId: ids.get(index)! } : {}),
  }))

const flatSizeOf = (body: OrientBody | undefined) =>
  body === undefined
    ? {}
    : {
        flatSize: flatSize(body).map(r3) as unknown as [number, number, number],
        flatBase: flatBaseSize(body).map(r3) as unknown as [number, number, number],
      }

/** `preview` (IM9): the bodies and the file's unit; nothing written, no undo step. */
function bodiesPreview(
  doc: ProjectDoc,
  partId: string,
  prepared: Imported | PreparedStep,
  ctx: CommandContext,
) {
  // UX audit 3 H1/H2: the margin "Size to model" and new parts take by default
  const margin = modelStockMargin(smallestFlatEndMill(ctx), doc.unitSystem)
  if (prepared.kind === 'step')
    return Ok({
      sourceUnit: 'mm' as const,
      bodies: bodyRows(prepared),
      ...(prepared.fileUnit === undefined ? {} : { fileUnit: prepared.fileUnit }),
      margin,
      warnings: [],
    })
  // an STL (the reference-first start's dialog): one body, its size in the file's own numbers
  const loaded = loadPart(doc, partId, 'design.reference.import')
  if (loaded.isErr()) return loaded
  const b = prepared.mesh.bounds
  const guess = guessUnit(b, stockSize(loaded.unwrap()))
  return Ok({
    sourceUnit: guess.unit,
    guess,
    bodies: [
      {
        name: prepared.name,
        triangles: prepared.mesh.triangles,
        size: [r3(b.max.x - b.min.x), r3(b.max.y - b.min.y), r3(b.max.z - b.min.z)] as [
          number,
          number,
          number,
        ],
        // DF1615: an STL is laid flat as a STEP's body is
        ...flatSizeOf({ flat: prepared.flat ?? undefined, bounds: b }),
      },
    ],
    margin,
    warnings: [],
  })
}

/** The normal of the face lay flat puts down of a stored STL (DF1615); null without one. */
const flatFaceOf = async (
  ctx: Pick<QueryContext, 'services'>,
  path: string,
  triangles: number,
): AsyncAppResult<readonly [number, number, number] | null> =>
  (
    await ctx.services.workers.run(
      stlFlatFace,
      { path, triangles },
      { signal: new AbortController().signal, progress: () => undefined },
    )
  ).map((r) => r.normal)

async function prepareImport(
  doc: ProjectDoc,
  args: ImportArgs & {
    readonly sourceUnit?: string | undefined
    readonly bodies?: readonly string[] | undefined
    readonly preview?: boolean | undefined
    readonly update?: object | undefined
  },
  ctx: CommandContext,
): Promise<AppResult<Imported | PreparedStep>> {
  {
    const where = 'design.reference.import'
    const loaded = loadPart(doc, args.partId, where)
    if (loaded.isErr()) return loaded
    if (!ABSOLUTE_PATH.test(args.path))
      return fail('input.malformed', `${args.path}: not an absolute path`, {
        issues: [{ path: ['path'], rule: 'absolutePath', message: 'must be an absolute path' }],
        where,
      })
    const group = groupArgs(args, where)
    if (group.isErr()) return group
    if (isStepPath(args.path)) return prepareStep(args.path, args.bodies, ctx, where)
    const stepOnly = (['bodies', 'asParts', 'asGroup'] as const).find((k) => args[k] !== undefined)
    if (stepOnly !== undefined)
      return fail('input.malformed', `${stepOnly}: only for a STEP file`, {
        issues: [{ path: [stepOnly], rule: 'stepOnly', message: 'only for a STEP file' }],
        where,
      })
    const session = ctx.services.project
    if (session === undefined)
      return fail('internal.unexpected', 'no project session configured', { where })
    const stored = await session.importAsset(args.path, { maxBytes: STL_LIMITS.maxBytes })
    if (stored.isErr()) return Err(stored.unwrapErr().withContext(where))
    const asset = stored.unwrap()
    const file = session.assetFile(asset.path)
    if (file.isErr()) return Err(file.unwrapErr().withContext(where))
    const mesh = await ctx.services.workers.run(
      stlParse,
      { path: file.unwrap() },
      { signal: new AbortController().signal, progress: () => undefined },
    )
    if (mesh.isErr()) return Err(mesh.unwrapErr().withContext(where, { path: args.path }))
    const summary = mesh.unwrap()
    const read = { kind: 'stl' as const, asset, mesh: summary, name: baseName(args.path) }
    if (args.update !== undefined || (args.preview !== true && args.orientation !== 'layFlat'))
      return Ok(read)
    const flat = await flatFaceOf(ctx, file.unwrap(), summary.triangles)
    return flat.isErr()
      ? Err(flat.unwrapErr().withContext(where, { path: args.path }))
      : Ok({ ...read, flat: flat.unwrap() })
  }
}

function runImport(
  draft: Draft<ProjectDoc>,
  args: ImportArgs & { readonly sourceUnit?: 'mm' | 'inch' | undefined },
  ctx: CommandContext,
  prepared: Imported | PreparedStep,
) {
  {
    const where = 'design.reference.import'
    const loaded = loadPart(draft as ProjectDoc, args.partId, where)
    if (loaded.isErr()) return loaded
    const sized = stockToModelArgs(args, loaded.unwrap(), ctx, where)
    if (sized.isErr()) return sized
    const toModel = sized.unwrap()
    if (prepared.kind === 'step')
      return importStep(draft, args, loaded.unwrap(), prepared, toModel, ctx, where)
    const { asset, mesh } = prepared
    let l = loaded.unwrap()
    // a stock sized to the model says nothing about the unit: read as mm unless told
    const guess = guessUnit(
      mesh.bounds,
      toModel === undefined ? stockSize(l) : stockForModel(extentOfBox(mesh.bounds), 0),
    )
    const sourceUnit = args.sourceUnit ?? guess.unit
    const turned = orient(args.orientation ?? 'file', args.turnZ, {
      flat: prepared.flat ?? undefined,
      bounds: mesh.bounds,
    })
    let fit = args.fit ?? {}
    if (toModel !== undefined) {
      const e = placedExtent(mesh.bounds, { sourceUnit, scale: 1, rotation: turned.rotation })
      const resized = resizeToModel(draft, l, args.partId, e, toModel, ctx, where)
      if (resized.isErr()) return resized
      l = resized.unwrap()
      fit = { ...fit, z: fit.z ?? fitZFor(l.stock.thickness.canonical, e.z) }
    }
    const added = addReference(
      draft,
      args.partId,
      l,
      {
        name: args.name ?? baseName(args.path),
        asset: {
          path: asset.path,
          sha256: asset.sha256,
          format: 'stl',
          triangles: mesh.triangles,
          bounds: mesh.bounds,
        },
        rotation: turned.rotation,
        sourceUnit,
      },
      fit,
      ctx,
      where,
    )
    if (added.isErr()) return added
    const { id, fields } = added.unwrap()
    const warnings: ReferenceWarning[] = []
    if (args.sourceUnit === undefined)
      warnings.push({
        code: 'reference.unitGuessed',
        severity: 'info',
        message: guess.reason,
        referenceId: id,
        params: { unit: guess.unit },
      })
    if (turned.noFlatFace === true) warnings.push(noFlatFace(id, baseName(args.path)))
    if (!mesh.closed)
      warnings.push({
        code: 'reference.openMesh',
        severity: 'info',
        message: 'The STL is not a closed mesh (shown as is; it never affects the part)',
        referenceId: id,
        params: {},
      })
    if (mesh.triangles > STL_LIMITS.warnTriangles)
      warnings.push({
        code: 'reference.manyTriangles',
        severity: 'warning',
        message: `${mesh.triangles} triangles: the viewport may get slow above ${STL_LIMITS.warnTriangles}`,
        referenceId: id,
        params: { triangles: mesh.triangles, limit: STL_LIMITS.warnTriangles },
      })
    warnings.push(...added.unwrap().warnings)
    return Ok({ referenceId: id, sourceUnit, guess, ...fields, stock: stockSize(l), warnings })
  }
}

interface ImportArgs {
  readonly partId: string
  readonly path: string
  readonly name?: string | undefined
  readonly fit?: FitInput | undefined
  readonly orientation?: Orientation | undefined
  readonly turnZ?: ZTurn | undefined
  readonly asParts?: boolean | undefined
  readonly asGroup?: boolean | undefined
  readonly sizeStock?: boolean | undefined
  readonly thickness?: string | undefined
}

const noFlatFace = (referenceId: string, name: string): ReferenceWarning => ({
  code: 'reference.noFlatFace',
  severity: 'info',
  message: `${name}: no flat face to lay it on; left as in the file`,
  referenceId,
  params: {},
})

/** `asGroup` keeps the bodies' places: not with a stock or an orientation per body (DF1286). */
function groupArgs(args: ImportArgs, where: string): AppResult<void> {
  if (args.asGroup !== true) return Ok(undefined)
  if (args.asParts === true)
    return invalid('asGroup', 'notWithAsParts', 'new parts each get their own stock', where)
  if (args.orientation === 'layFlat')
    return invalid('asGroup', 'notWithLayFlat', 'lay flat turns each body its own way', where)
  return Ok(undefined)
}

/** Below this (mm) a coordinate has not moved: positions are written to 0.0001 mm. */
const POSITION_EPS_MM = 1e-4

/** A stock sized to the model (reference-model.md § Stock to model): margin per side, thickness. */
interface ToModel {
  readonly margin: number
  /** The board's real thickness; undefined: the model's height. */
  readonly thickness: number | undefined
}

/**
 * `asParts` / `sizeStock` with `fit.margin` (default `modelStockMargin`) and `thickness`; checked
 * once for an STL and a STEP. `undefined` when neither sizes a stock.
 */
function stockToModelArgs(
  args: ImportArgs,
  l: LoadedPart,
  ctx: CommandContext,
  where: string,
): AppResult<ToModel | undefined> {
  if (args.sizeStock === true && args.asParts === true)
    return invalid(
      'sizeStock',
      'notWithAsParts',
      'new parts are sized to their body already',
      where,
    )
  const sizing = args.sizeStock === true || args.asParts === true
  if (!sizing) {
    if (args.thickness !== undefined)
      return invalid('thickness', 'asPartsOnly', 'only with asParts or sizeStock', where)
    return Ok(undefined)
  }
  if (args.sizeStock === true && isBar(stockGeometry(l.stock)))
    return invalid('sizeStock', 'roundBar', 'a round bar is not sized to a model', where)
  let margin = modelStockMargin(smallestFlatEndMill(ctx), l.units)
  if (args.fit?.margin !== undefined) {
    const m = lengthArg(args.fit.margin, l, ['fit', 'margin'], where)
    if (m.isErr()) return m
    margin = m.unwrap()
    if (margin < 0) return invalid('fit', 'nonNegative', 'margin: must be 0 or more', where)
  }
  let thickness: number | undefined
  if (args.thickness !== undefined) {
    const t = lengthArg(args.thickness, l, ['thickness'], where)
    if (t.isErr()) return t
    thickness = t.unwrap()
    if (!(thickness > 0)) return invalid('thickness', 'positive', 'must be positive', where)
  }
  return Ok({ margin, thickness })
}

/** The part's own stock replaced by one sized to `extent` (its name kept); the part reloaded. */
function resizeToModel(
  draft: Draft<ProjectDoc>,
  l: LoadedPart,
  partId: string,
  extent: Extent,
  toModel: ToModel,
  ctx: CommandContext,
  where: string,
): AppResult<LoadedPart> {
  return partForBody(
    draft,
    l,
    partId,
    draft.parts[partId]!.name,
    extent,
    toModel.margin,
    toModel.thickness ?? extent.z,
    ctx,
    where,
    partId,
  ).map((made) => made.l)
}

/** The stock's values for a block of the same material (DF1532: a round bar's without its shape). */
function blockValues(v: StockValuesDTO): object {
  if (v.shape === 'block') return v
  const { diameter: _diameter, axis: _axis, form: _form, ...rest } = v
  return { ...rest, shape: 'block' }
}

/**
 * A new part for a body (IM7): its own block of the target part's stock values (material, name)
 * sized to the body (`stockForModel`: the oriented body + 2 × margin, up to 0.1 mm, and the given
 * or the body's thickness). With `into` (an empty part, `isEmptyPart`; or the part itself for
 * `sizeStock`, renamed to its own name) that part becomes it instead: renamed, its stock replaced
 * (DF190: a DXF's parts leave no empty host behind).
 */
export function partForBody(
  draft: Draft<ProjectDoc>,
  target: LoadedPart,
  targetPartId: string,
  name: string,
  extent: { x: number; y: number; z: number },
  margin: number,
  thickness: number,
  ctx: CommandContext,
  where: string,
  into?: string,
): AppResult<{ partId: string; l: LoadedPart }> {
  const doc = draft as ProjectDoc
  const snapshot = doc.snapshots[doc.parts[targetPartId]!.stock]
  if (snapshot === undefined || snapshot.kind !== 'stock')
    return fail('internal.unexpected', 'the part has no stock snapshot', { where })
  const size = stockForModel(extent, margin, thickness)
  const dims = collect(
    [size.length, size.width, size.thickness].map((mm) =>
      literal(lengthSource(mm, target.units), 'length', target.units),
    ),
  )
  if (dims.isErr()) return Err(dims.unwrapErr().withContext(where))
  const [length, width, depth] = dims.unwrap()
  const snapshotId = freshId(ctx.ids, 'snapshot', (x) => Object.hasOwn(draft.snapshots, x))
  const snap = valuesFromDTO({
    ...blockValues(snapshot.values as StockValuesDTO),
    length,
    width,
    thickness: depth,
  } as ItemValuesDTO).andThen((v) =>
    ownSnapshot(v, snapshotId, new Date(ctx.clock.now()).toISOString()),
  )
  if (snap.isErr()) return Err(snap.unwrapErr().withContext(where))
  draft.snapshots[snapshotId] = snap.unwrap().toDTO()
  if (into !== undefined) {
    const part = draft.parts[into]!
    const old = part.stock
    part.name = name
    part.stock = snapshotId
    // PF5: a shared stock changes for every part on it
    if (part.workpiece !== undefined) {
      for (const p of Object.values(draft.parts))
        if (p.workpiece === part.workpiece) p.stock = snapshotId
      const w = draft.workpieces?.[part.workpiece]
      if (w !== undefined) w.stock = snapshotId
    }
    if (!Object.values(draft.parts).some((p) => p.stock === old)) delete draft.snapshots[old]
    return loadPart(draft as ProjectDoc, into, where).map((l) => ({ partId: into, l }))
  }
  const partId = ctx.ids.next('part')
  draft.parts[partId] = { id: partId, name, stock: snapshotId, operations: [] }
  return loadPart(draft as ProjectDoc, partId, where).map((l) => ({ partId, l }))
}

/**
 * A part with nothing of its own yet (DF190): no operations, shapes or features, no references
 * or plans, not split and no piece of a split. A drawing's new parts reuse it.
 */
export function isEmptyPart(doc: ProjectDoc, partId: string): boolean {
  const p = doc.parts[partId]
  if (p === undefined) return false
  return (
    p.operations.length === 0 &&
    (p.shapes ?? []).length === 0 &&
    (p.features ?? []).length === 0 &&
    p.split === undefined &&
    p.derivedFrom === undefined &&
    !Object.values(doc.parts).some((q) => q.derivedFrom?.partId === partId) &&
    !Object.values(doc.references).some((r) => r.partId === partId) &&
    !Object.values(doc.plans).some((x) => plansPart(x, partId))
  )
}

/**
 * The records of a converted STEP (import.md § Conversion): one reference per chosen body, named
 * as the file (one body in the file) or "<file> – <body>", in mm (OCCT converts the file's unit),
 * each fitted.
 */
function importStep(
  draft: Draft<ProjectDoc>,
  args: ImportArgs,
  l: LoadedPart,
  prepared: PreparedStep,
  toModel: ToModel | undefined,
  ctx: CommandContext,
  where: string,
) {
  const file = args.name ?? baseName(args.path)
  const ids = new Map<number, string>()
  const partIds: string[] = []
  const warnings: ReferenceWarning[] = []
  let first: ReturnType<typeof placedFields> | undefined
  let firstStock: StockSize | undefined
  const single = prepared.all.length === 1
  const margin = toModel?.margin ?? 0
  const thickness = toModel?.thickness
  // DF223: the empty open part becomes the first body's part (as a DXF's parts, DF190), checked
  // before any is made, so no empty host is left behind
  const reuse = args.asParts === true && isEmptyPart(draft as ProjectDoc, args.partId)
  // H1/H2 sizeStock: this part's stock holds every chosen body (the largest extent per axis)
  const turned = prepared.bodies.map((b) => orient(args.orientation ?? 'file', args.turnZ, b))
  const extents = prepared.bodies.map((b, i) =>
    placedExtent(b.bounds, { sourceUnit: 'mm', scale: 1, rotation: turned[i]!.rotation }),
  )
  // DF1286: the bodies keep their places, fitted by their common box (one rotation for all)
  const group = args.asGroup === true ? unionBox(prepared.bodies.map((b) => b.bounds)) : undefined
  const groupExtent =
    group === undefined
      ? undefined
      : placedExtent(group, { sourceUnit: 'mm', scale: 1, rotation: turned[0]!.rotation })
  if (args.sizeStock === true && toModel !== undefined) {
    const largest = extents.reduce((a, x) => ({
      x: Math.max(a.x, x.x),
      y: Math.max(a.y, x.y),
      z: Math.max(a.z, x.z),
    }))
    const e = groupExtent ?? largest
    const resized = resizeToModel(draft, l, args.partId, e, toModel, ctx, where)
    if (resized.isErr()) return resized
    l = resized.unwrap()
  }
  for (const [i, b] of prepared.bodies.entries()) {
    const o = turned[i]!
    const e = extents[i]!
    let into = { partId: args.partId, l }
    let fit = args.fit ?? {}
    if (args.asParts === true) {
      const t = thickness ?? e.z
      const made = partForBody(
        draft,
        l,
        args.partId,
        (single ? file : b.name).slice(0, NAME_MAX),
        e,
        margin,
        t,
        ctx,
        where,
        reuse && partIds.length === 0 ? args.partId : undefined,
      )
      if (made.isErr()) return made
      into = made.unwrap()
      partIds.push(into.partId)
      // the body on the stock bottom when the stock is its height, else at the top (import.md)
      fit = { ...fit, z: fit.z ?? fitZFor(t, e.z) }
    } else if (args.sizeStock === true)
      fit = {
        ...fit,
        z: fit.z ?? fitZFor(l.stock.thickness.canonical, (groupExtent ?? e).z),
      }
    firstStock ??= stockSize(into.l)
    const added = addReference(
      draft,
      into.partId,
      into.l,
      {
        rotation: o.rotation,
        ...(group === undefined ? {} : { group }),
        name: (single ? file : `${file} – ${b.name}`).slice(0, NAME_MAX),
        asset: {
          path: b.asset.path,
          sha256: b.asset.sha256,
          format: 'stl',
          triangles: b.triangles,
          bounds: b.bounds,
        },
        step: {
          path: prepared.step.path,
          sha256: prepared.step.sha256,
          body: b.name.slice(0, NAME_MAX),
          index: b.index,
        },
        sourceUnit: 'mm',
      },
      fit,
      ctx,
      where,
    )
    if (added.isErr()) return added
    const a = added.unwrap()
    if (o.noFlatFace === true) warnings.push(noFlatFace(a.id, b.name))
    ids.set(b.index, a.id)
    first ??= a.fields
    warnings.push(...a.warnings)
    if (!b.closed)
      warnings.push({
        code: 'reference.openMesh',
        severity: 'info',
        message: `${b.name}: the converted mesh is not closed (shown as is; it never affects the part)`,
        referenceId: a.id,
        params: {},
      })
  }
  return Ok({
    referenceId: ids.get(prepared.bodies[0]!.index)!,
    referenceIds: [...ids.values()],
    ...(partIds.length === 0 ? {} : { partIds }),
    sourceUnit: 'mm' as const,
    bodies: bodyRows(prepared, ids),
    ...(prepared.fileUnit === undefined ? {} : { fileUnit: prepared.fileUnit }),
    ...first!,
    stock: firstStock!,
    warnings,
  })
}

const NINETY = Rational.int(90n)
const FULL = Rational.int(360n)

/** `deg + 90° × turns`, kept within ±360° and exact; the source is the exact value in degrees. */
function quarterTurn(dto: QuantityDTO, turns: number): AppResult<QuantityDTO> {
  return Quantity.fromDTO(dto).andThen((q) => {
    let v = q.exact.add(NINETY.mul(Rational.int(BigInt(turns))))
    while (v.compare(FULL) >= 0) v = v.sub(FULL)
    while (v.compare(FULL.neg()) <= 0) v = v.add(FULL)
    const digits = v.decimalDigits(6)
    const text = digits.isSome() ? v.toFixed(digits.unwrap()) : v.toString()
    return Quantity.create({
      kind: 'angle',
      source: `${text}°`,
      defaultUnit: 'deg',
      exact: v,
      tolerance: None,
    }).map((r) => r.toDTO())
  })
}

function invalid(path: string, rule: string, message: string, where: string): AppResult<never> {
  return fail('input.malformed', `${path}: ${message}`, {
    issues: [{ path: [path], rule, message }],
    where,
  })
}

/**
 * One command for every placement edit (the inspector's fields, 90° buttons and "Fit to stock"),
 * so agents see one tool: fields first, then `turn`, then `fit` (which writes `position`).
 */
const referenceUpdate = defineCommand({
  kind: 'document',
  name: 'design.reference.update',
  summary:
    'Change a reference (rotation: deg, x then y then z; position: min corner), then turn by 90° steps, then fit onto the stock (u = X, v = Y).',
  title: (a) =>
    a.fit !== undefined
      ? 'Fit reference to stock'
      : a.turn !== undefined
        ? 'Rotate reference'
        : 'Update reference',
  machine: false,
  args: z.object({
    ...RefArg,
    name: z.string().min(1).max(NAME_MAX).optional(),
    sourceUnit: SourceUnitSchema.optional(),
    scale: Src.optional(),
    rotation: Xyz.optional(),
    position: Xyz.optional(),
    turn: z
      .object({ axis: z.enum(['x', 'y', 'z']), turns: z.number().int().min(-1).max(2) })
      .optional(),
    fit: FitArg.optional(),
  }),
  result: z.object({ ...PlacedFields, warnings: Warnings }),
  async prepare(doc, args, ctx): Promise<AppResult<HoleSizes | undefined>> {
    const scales =
      args.scale !== undefined || args.fit?.scaleTo !== undefined || args.sourceUnit !== undefined
    return Ok(scales ? await holeSizes(doc, args, ctx, 'design.reference.update') : undefined)
  },
  run(draft, args, _ctx, before: HoleSizes | undefined) {
    const where = 'design.reference.update'
    if (args.turn?.turns === 0) return invalid('turn', 'turns', 'turns must be -1, 1 or 2', where)
    if (args.fit !== undefined && args.position !== undefined)
      return invalid('fit', 'fitWithPosition', 'give either position or fit', where)
    if (args.fit?.scaleTo !== undefined && args.scale !== undefined)
      return invalid('fit', 'fitWithScale', 'give either scale or fit.scaleTo', where)
    return edit(
      draft,
      args,
      where,
      (ref, l) => {
        const resolver = stockResolver(l)
        const parsed: AppResult<unknown>[] = []
        const q = (path: (string | number)[], kind: FieldKind, src: string) => {
          const r = quantityFromSource(src, fieldContext(kind, l.units), resolver)
            .andThen((v) =>
              kind === 'scalar' && v.exact.compare(Rational.ZERO) <= 0
                ? fail('model.invariant', 'scale must be > 0', {
                    issues: [{ path: [], rule: 'positive', message: 'must be greater than 0' }],
                  })
                : Ok(v),
            )
            .map((v) =>
              // tolerances mean nothing for a reference: keep the value only
              Quantity.create({ ...v, tolerance: None })
                .unwrapOr(v)
                .toDTO(),
            )
            .mapErr((e) => e.prefixIssues(...path))
          parsed.push(r)
          return r
        }
        const next: Record<string, unknown> = { ...ref }
        if (args.name !== undefined) next['name'] = args.name
        if (args.sourceUnit !== undefined) next['sourceUnit'] = args.sourceUnit
        if (args.scale !== undefined) {
          const s = q(['scale'], 'scalar', args.scale)
          if (s.isOk()) next['scale'] = s.unwrap()
        }
        for (const [field, kind] of [
          ['rotation', 'angle'],
          ['position', 'length'],
        ] as const) {
          const a = args[field]
          if (a === undefined) continue
          const xyz: Record<string, unknown> = { ...ref[field] }
          for (const axis of ['x', 'y', 'z'] as const) {
            const src = a[axis]
            if (src === undefined) continue
            const r = q([field, axis], kind, src)
            if (r.isOk()) xyz[axis] = r.unwrap()
          }
          next[field] = xyz
        }
        const all = collect(parsed)
        if (all.isErr()) return Err(all.unwrapErr().withContext(where))
        let out = next as ReferenceDTO
        if (args.turn !== undefined) {
          const { axis, turns } = args.turn
          const angle = quarterTurn(out.rotation[axis], turns)
          if (angle.isErr()) return Err(angle.unwrapErr().withContext(where))
          out = { ...out, rotation: { ...out.rotation, [axis]: angle.unwrap() } }
        }
        if (args.fit !== undefined) {
          const fit = args.fit
          const r = placementOf(out, where).andThen((p) =>
            fitted(out.asset.bounds, p, l, fit, where),
          )
          if (r.isErr()) return r
          const f = r.unwrap()
          out = { ...out, ...(f.scale ? { scale: f.scale } : {}), position: f.position }
        }
        const { id: _id, partId: _partId, asset: _asset, ...changed } = out
        return Ok(changed)
      },
      (ref, p) => featureBelowTool(before, ref, p),
    )
  },
})

const referenceRemove = defineCommand({
  kind: 'document',
  name: 'design.reference.remove',
  summary: 'Remove a reference model.',
  title: () => 'Remove reference',
  machine: false,
  args: z.object(RefArg),
  result: z.object({}),
  run(draft, args) {
    const where = 'design.reference.remove'
    const found = findReference(draft as ProjectDoc, args.partId, args.referenceId, where)
    if (found.isErr()) return found
    delete draft.references[args.referenceId]
    return Ok({})
  },
})

const referenceList = defineQuery({
  name: 'design.reference.list',
  summary: "List a part's references with placed bounds (mm) and facing depths.",
  args: z.object({ partId: PartIdSchema }),
  result: z.object({
    references: z.array(
      ReferenceDtoSchema.extend({
        placed: BoxSchema.describe('Placed bounding box in the part frame, mm'),
        facingDepth: FacingDepthSchema,
        warnings: Warnings,
      }),
    ),
  }),
  run(doc, args) {
    const where = 'design.reference.list'
    const loaded = loadPart(doc, args.partId, where)
    if (loaded.isErr()) return loaded
    const refs = Object.values(doc.references).filter((r) => r.partId === args.partId)
    const all = placedOnPart(doc, args.partId, where)
    return collect(
      refs.map((ref) =>
        placementOf(ref, where).map((p) => {
          const { placed, facingDepth } = placedFields(ref, p, loaded.unwrap())
          const w = exceedsStock(ref.id, placed, stockSize(loaded.unwrap()))
          const twin = duplicateReference(placedReference(ref, placed), all)
          const warnings = [w, twin].filter((x) => x !== undefined)
          return { ...ref, placed, facingDepth, warnings }
        }),
      ),
    ).map((references) => ({ references }))
  },
})

// ── find (DF60 P1) ─────────────────────────────────────────────────────────────────────────

const r3 = (v: number): number => {
  const r = Math.round(v * 1000) / 1000
  return r === 0 ? 0 : r
}
const P2 = z.tuple([z.number(), z.number()])
/** At most this many loops in a section summary, and sharp corner positions per loop. */
export const FIND_LOOPS_MAX = 50
export const SHARP_SHOWN_MAX = 8

/** Point results in a setup's WCS (P2, `frame: 'setup'`): mm, rounded to 0.001. */
const WcsSchema = z.object({
  z: z.number().optional(),
  bounds: z.tuple([P2, P2]).optional(),
  center: P2.optional(),
  sharp: z.array(P2).optional(),
  holes: z.array(P2).optional(),
})
type Wcs = z.output<typeof WcsSchema>

/** Face-frame bounds at height w in the WCS (a quarter turn keeps them axis-aligned). */
function wcsBounds(
  wcs: (p: Vec3) => Vec3,
  b: readonly [readonly [number, number], readonly [number, number]],
  w: number,
): [[number, number], [number, number]] {
  const a = wcs([b[0][0], b[0][1], w])
  const c = wcs([b[1][0], b[1][1], w])
  return [
    [r3(Math.min(a[0], c[0])), r3(Math.min(a[1], c[1]))],
    [r3(Math.max(a[0], c[0])), r3(Math.max(a[1], c[1]))],
  ]
}
const wcsPoint = (wcs: (p: Vec3) => Vec3, p: readonly [number, number], w: number) => {
  const q = wcs([p[0], p[1], w])
  return [r3(q[0]), r3(q[1])] as [number, number]
}

const LevelSchema = z.object({
  depth: z.number(),
  facing: z.enum(['face', 'opposite']),
  area: z.number(),
  visibleArea: z.number(),
  bounds: z.tuple([P2, P2]),
  depthFromOpposite: z.number().optional(),
  wcs: WcsSchema.optional(),
})
const LoopSummarySchema = z.object({
  role: z.enum(['outer', 'hole']),
  area: z.number(),
  bounds: z.tuple([P2, P2]),
  elements: z.number().int(),
  circle: z.object({ center: P2, diameter: z.number() }).optional(),
  corners: z.object({
    minInsideRadius: z.number().optional(),
    sharp: z.array(P2),
    sharpCount: z.number().int(),
  }),
  maxDeviation: z.number(),
  open: z.literal(true).optional(),
  wcs: WcsSchema.optional(),
})
export type LoopSummary = z.output<typeof LoopSummarySchema>

/**
 * The compact summary of a fitted loop (RT-G), mm rounded to 0.001; with `wcs` (P2) its points
 * also in the setup's WCS, the loop at face-frame height `w`.
 */
export function loopSummary(
  l: FittedLoop,
  wcs?: { readonly at: (p: Vec3) => Vec3; readonly w: number },
): LoopSummary {
  const pt = (p: readonly [number, number]): [number, number] => [r3(p[0]), r3(p[1])]
  return {
    role: l.role,
    area: r3(l.area),
    bounds: [pt(l.bounds.min), pt(l.bounds.max)],
    elements: l.loop.elements.length,
    ...(l.circle
      ? { circle: { center: pt(l.circle.centre), diameter: r3(l.circle.diameter) } }
      : {}),
    corners: {
      ...(l.minInsideRadius === undefined ? {} : { minInsideRadius: r3(l.minInsideRadius) }),
      sharp: l.sharp.slice(0, SHARP_SHOWN_MAX).map(pt),
      sharpCount: l.sharp.length,
    },
    maxDeviation: r3(l.maxDeviation),
    ...(l.open ? { open: true as const } : {}),
    ...(wcs === undefined
      ? {}
      : {
          wcs: {
            bounds: wcsBounds(wcs.at, [l.bounds.min, l.bounds.max], wcs.w),
            ...(l.circle ? { center: wcsPoint(wcs.at, l.circle.centre, wcs.w) } : {}),
            sharp: l.sharp.slice(0, SHARP_SHOWN_MAX).map((p) => wcsPoint(wcs.at, p, wcs.w)),
          } satisfies Wcs,
        }),
  }
}

const HoleSizeSchema = z.object({
  diameter: z.number(),
  top: z.number().describe('Mouth level below the face'),
  depth: z.number(),
  bottom: z.enum(['through', 'flat', 'cone']),
  coneAngle: z.number().optional(),
  mouth: z
    .union([
      z.object({ type: z.literal('countersink'), diameter: z.number(), angle: z.number() }),
      z.object({ type: z.literal('counterbore'), diameter: z.number(), depth: z.number() }),
    ])
    .optional(),
  steps: z.array(z.object({ diameter: z.number(), depth: z.number() })).optional(),
})
const Args = z.record(z.string(), z.unknown())
const HoleGroupSchema = z.object({
  count: z.number().int(),
  holes: z.array(P2),
  size: HoleSizeSchema,
  pattern: z
    .union([
      z.object({
        kind: z.literal('grid'),
        origin: P2,
        pitch: P2,
        count: z.tuple([z.number().int(), z.number().int()]),
      }),
      z.object({
        kind: z.literal('circle'),
        center: P2,
        pitchDiameter: z.number(),
        count: z.number().int(),
        startAngle: z.number(),
      }),
    ])
    .optional(),
  suggest: z.object({
    command: z.enum(['design.hole.add', 'design.drilling.add']),
    args: Args.describe('The first hole; add partId'),
    also: z.array(Args).optional(),
    clones: z
      .object({ rows: z.array(Args) })
      .optional()
      .describe('design.clones.add rows; source: what the calls made'),
    note: z.literal('belowFace').optional(),
  }),
  note: z.literal('noTool').optional(),
  smallestTool: z.number().optional(),
  message: z.string().optional().describe('English: why the notes'),
  wcs: WcsSchema.optional(),
})
export type HoleGroupSummary = z.output<typeof HoleGroupSchema>

/**
 * A hole group as the find returns it (RT-G, mm rounded to 0.001): its size, pattern, the
 * ready-to-send suggestion and the notes (`noTool` below the smallest library drill or end mill,
 * `belowFace` on the suggestion); with `wcs` (P2) the centres also in the setup's WCS.
 * Doc: docs/modes/reference-tools.md#2-features-holes
 */
export function holeGroupSummary(
  g: HoleGroup,
  face: string,
  smallest: number | undefined,
  makers: HoleMakers,
  wcs?: (p: Vec3) => Vec3,
): HoleGroupSummary {
  const pt = (p: readonly [number, number]): [number, number] => [r3(p[0]), r3(p[1])]
  const s = g.size
  const suggest = holeSuggestion(g, face)
  const small = smallest !== undefined && s.diameter < smallest - TOOL_MATCH_TOLERANCE
  const messages = [
    // DF1379
    ...(tooWideToBore(s, makers)
      ? [
          `Ø ${r3(s.diameter)} mm: no drill of this size, and the largest flat end mill bores under ${r3(2 * makers.largestFlat)} mm: cut a circle pocket (through and large: an inside profile)`,
        ]
      : []),
    ...(small
      ? [
          `Ø ${r3(s.diameter)} mm < the smallest drill or end mill in the library, ${r3(smallest)} mm`,
        ]
      : []),
    ...(suggest.note === 'belowFace'
      ? [
          `The mouth is ${r3(s.top)} mm below ${face}: set on to the surface there (a facing or pocket floor); the depths are from it`,
        ]
      : []),
  ]
  const m = s.mouth
  return {
    count: g.count,
    holes: g.holes.map(pt),
    size: {
      diameter: r3(s.diameter),
      top: r3(s.top),
      depth: r3(s.depth),
      bottom: s.bottom,
      ...(s.coneAngle === undefined ? {} : { coneAngle: r3(s.coneAngle) }),
      ...(m === undefined
        ? {}
        : {
            mouth:
              m.type === 'countersink'
                ? { type: m.type, diameter: r3(m.diameter), angle: r3(m.angle) }
                : { type: m.type, diameter: r3(m.diameter), depth: r3(m.depth) },
          }),
      ...(s.steps === undefined
        ? {}
        : { steps: s.steps.map((x) => ({ diameter: r3(x.diameter), depth: r3(x.depth) })) }),
    },
    ...(g.pattern === undefined
      ? {}
      : {
          pattern:
            g.pattern.kind === 'grid'
              ? {
                  kind: 'grid' as const,
                  origin: pt(g.pattern.origin),
                  pitch: pt(g.pattern.pitch),
                  count: [g.pattern.count[0], g.pattern.count[1]] as [number, number],
                }
              : {
                  kind: 'circle' as const,
                  center: pt(g.pattern.center),
                  pitchDiameter: r3(g.pattern.pitchDiameter),
                  count: g.pattern.count,
                  startAngle: r3(g.pattern.startAngle),
                },
        }),
    suggest: {
      command: suggest.command,
      args: { ...suggest.args },
      ...(suggest.also === undefined ? {} : { also: suggest.also.map((a) => ({ ...a })) }),
      ...(suggest.clones === undefined
        ? {}
        : { clones: { rows: suggest.clones.rows.map((r) => ({ ...r })) } }),
      ...(suggest.note === undefined ? {} : { note: suggest.note }),
    },
    ...(small ? { note: 'noTool' as const, smallestTool: r3(smallest) } : {}),
    ...(messages.length > 0 ? { message: messages.join('. ') } : {}),
    ...(wcs === undefined
      ? {}
      : {
          wcs: {
            z: r3(wcs([0, 0, -s.top])[2]),
            holes: g.holes.map((h) => wcsPoint(wcs, h, -s.top)),
          } satisfies Wcs,
        }),
  }
}

const OpShapeSchema = z.object({
  bounds: z.tuple([P2, P2]),
  area: z.number(),
  minInsideRadius: z.number().optional(),
  sharpCount: z.number().int(),
  circle: z.object({ center: P2, diameter: z.number() }).optional(),
})
const RecognisedSchema = z.object({
  kind: z.enum(['profile', 'pocket', 'hole', 'chamfer', 'facing']),
  role: z.enum(['outline', 'opening', 'pocket', 'step', 'slope', 'holes', 'edge', 'facing']),
  face: z.string(),
  depth: z
    .number()
    .optional()
    .describe("Below face (below row onRow's floor when set), mm; none: through"),
  onRow: z.number().int().optional().describe('The row whose floor depth is from'),
  shape: OpShapeSchema.optional(),
  suggest: z.object({
    command: z.string(),
    args: z.record(z.string(), z.unknown()).describe('Add partId'),
    from: z.record(z.string(), z.unknown()).optional().describe('design.shape.import from'),
    plane: z
      .object({ face: z.string(), hinge: z.enum(PLANE_HINGES), angle: z.string() })
      .optional()
      .describe('design.plane.set'),
    also: z.array(z.record(z.string(), z.unknown())).optional(),
    clones: z.object({ rows: z.array(z.record(z.string(), z.unknown())) }).optional(),
  }),
  overcut: z
    .object({ volume: z.number(), bounds: z.tuple([P2, P2]) })
    .optional()
    .describe('It would cut this much (mm³) out of the model: leave it out or change it'),
  note: z.string().optional(),
  existing: z
    .object({
      status: z.enum(['same', 'changed']),
      operationId: z.string(),
      name: z.string(),
      replace: z
        .enum(['update', 'remake'])
        .optional()
        .describe('none on a changed one: other operations build on it'),
      on: z.string().optional(),
      shapeId: z.string().optional(),
      featureId: z.string().optional(),
      clonesId: z.string().optional(),
      remove: z
        .array(z.object({ kind: z.enum(['operation', 'feature']), id: z.string() }))
        .optional(),
    })
    .optional()
    .describe('On the part already: same = do not add; changed = design.<kind>.update it'),
})
const FindingSchema = z.object({
  kind: z.enum([
    'nonVerticalWall',
    'curvedWall',
    'groove',
    'undercut',
    'roundOver',
    'notch',
    'unrecognised',
  ]),
  face: z.string(),
  depth: z.number().optional(),
  to: z.number().optional().describe('Depth where it ends'),
  radius: z.number().optional(),
  angle: z.number().optional().describe('Wall from upright; V groove between its walls'),
  bounds: z.tuple([P2, P2]),
  volume: z.number().optional().describe('mm³ left'),
  note: z.string(),
})

/**
 * `find { kind: 'operations' }` (v0.6 IM8): the levels from both sides, the holes and the
 * sections of the reference from `view`'s face, read by `recogniseOperations`.
 */
async function recognise(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  ref: ReferenceDTO,
  placement: Placement,
  l: LoadedPart,
  args: {
    minArea?: number | undefined
    tolerance?: number | undefined
    maxDiameter?: number | undefined
  },
  where: string,
) {
  const minArea = args.minArea ?? VOID_MIN_AREA
  const port = requirePort(ctx.services.region2d, where)
  if (port.isErr()) return port
  const fit = fitOptions({ tolerance: args.tolerance })
  const rg = new Regions(port.unwrap(), fit.tolerance)
  const read = await readBody(ctx, view, placement, l, rg, fit, minArea, where)
  if (read.isErr()) return read
  const body = read.unwrap()
  const holes = await referenceHolesOf(
    ctx,
    view,
    { maxDiameter: args.maxDiameter ?? HOLE_MAX_DIAMETER_MM, limit: HOLE_LIMIT },
    where,
  )
  if (holes.isErr()) return holes
  const makers = holeMakers(ctx)
  const groups = holeGroups(holes.unwrap().holes)
    .groups.map((g) => holeGroupSummary(g, view.face, smallestHoleTool(ctx), makers))
    // DF1379: one too wide to bore is a pocket or an opening; a countersink or a drill point
    // stays with its hole (no pocket makes the cone), its row says that no tool bores it
    .map((g) => ({ ...g, tooWide: tooWideToBore(g.size, makers) }))
    .filter((g) => !g.tooWide || g.size.bottom === 'cone' || g.size.mouth?.type === 'countersink')
  return recogniseOperations(
    {
      units: l.units,
      face: view.face,
      opposite: view.opposite,
      thickness: view.extent,
      body: body.depths,
      levels: body.levels,
      holes: groups,
      toOpposite: body.toOpposite,
      slopes: { cut: body.slopes, sides: body.sides, filled: body.filled },
      directions: { face: view.direction, opposite: body.opposite.direction },
      planes: l.dto.planes ?? [],
      tolerance: fit.tolerance,
      minArea,
    },
    {
      section: (face, depth) =>
        fittedSection(ctx, face === 'face' ? view : body.opposite, depth, fit, where),
      slabs: (depths) => referenceSlabsOf(ctx, view, depths, where),
      overcuts: (cuts) => referenceOvercutsOf(ctx, view, cuts, where),
      port: port.unwrap(),
    },
  )
}

/** A row's place, whatever depth the stock gives it: its face, its role and where it lies. */
const rowPlace = (o: RecognisedOperation): string =>
  JSON.stringify([
    o.role,
    o.face,
    o.shape?.bounds.map((p) => p.map((v) => Math.round(v * 10))) ?? [
      o.suggest.args['center'],
      o.suggest.also?.map((a) => a['center']),
      o.suggest.clones?.rows,
    ],
  ])

/**
 * DF1610: what a model higher than its stock loses: `rows` are the ones for the stock as it is, the
 * same model read in a stock that holds it has the others too. Only seen from the top or the
 * bottom; X and Y cut no row away. Undefined when the model lies between the stock's faces.
 */
async function rowsOutside(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  ref: ReferenceDTO,
  placement: Placement,
  l: LoadedPart,
  args: Parameters<typeof recognise>[5],
  rows: readonly RecognisedOperation[],
  where: string,
): AsyncAppResult<{ leftOut: RecognisedOperation[]; removedVolume: number } | undefined> {
  const { min, max } = placedBox(ref.asset.bounds, placement)
  const thickness = l.stock.thickness.canonical
  const above = Math.max(0, max.z)
  const below = Math.max(0, -thickness - min.z)
  if (above + below <= 1e-3 || isBar(stockGeometry(l.stock)) || !/^[+-]z$/.test(view.direction))
    return Ok(undefined)
  const higher = thickness + above + below
  const made = Quantity.parse(`${r3(higher)} mm`, fieldContext('length', 'mm')).andThen((t) =>
    Stock.create({ ...l.stock, thickness: t }),
  )
  if (made.isErr()) return made
  const whole: LoadedPart = { ...l, stock: made.unwrap() }
  const lowered: Placement = {
    ...placement,
    position: { ...placement.position, z: placement.position.z - above },
  }
  const all = await recognise(
    ctx,
    referenceView(
      ref,
      lowered,
      stockSize(whole),
      view.direction,
      undefined,
      partFaceShift(whole, view.direction),
    ),
    ref,
    lowered,
    whole,
    args,
    where,
  )
  if (all.isErr()) return all
  const had = new Set(rows.map(rowPlace))
  return Ok({
    leftOut: all.unwrap().operations.filter((o) => !had.has(rowPlace(o))),
    removedVolume: all.unwrap().coverage.removedVolume,
  })
}

/** A suggestion covering less than this share of the model says that it was read wrong. */
const COVERED_WELL = 0.9
/** What a model that lies wrong leaves over: hollows and holes in its sides. */
const SIDEWAYS: readonly FindingKind[] = ['undercut', 'unrecognised']

/**
 * DF1615: what would make a model readable that is not, as `design.reference.update` takes it: the
 * unit it is more likely in, and the turn that lays a standing model flat. Undefined for one that
 * is read well as it is. Doc: docs/modes/import.md#wrong-unit-or-way-up-df1615
 */
async function misread(
  ctx: Pick<QueryContext, 'services'>,
  ref: ReferenceDTO,
  placement: Placement,
  found: Pick<Recognition, 'findings' | 'coverage'>,
  where: string,
): AsyncAppResult<{ sourceUnit?: 'mm' | 'inch'; rotation?: Placement['rotation'] } | undefined> {
  const { bounds } = ref.asset
  // a STEP says its unit; a scale set by hand is on purpose
  const unit =
    ref.step === undefined && placement.scale === 1
      ? likelierUnit(extentOfBox(bounds), ref.sourceUnit)
      : undefined
  const { removedVolume, recognisedVolume } = found.coverage
  const well =
    recognisedVolume >= COVERED_WELL * removedVolume &&
    !found.findings.some((f) => SIDEWAYS.includes(f.kind))
  let rotation: Placement['rotation'] | undefined
  const now = placedExtent(bounds, placement)
  if (!well && standsOnEdge(now.z, Math.min(now.x, now.y))) {
    const path = assetPath(ctx, ref, where)
    if (path.isErr()) return path
    const flat = await flatFaceOf(ctx, path.unwrap(), ref.asset.triangles)
    if (flat.isErr()) return Err(flat.unwrapErr().withContext(where, { referenceId: ref.id }))
    const laid = orient('layFlat', undefined, { flat: flat.unwrap() ?? undefined, bounds })
    const then = placedExtent(bounds, { ...placement, rotation: laid.rotation })
    if (laid.noFlatFace !== true && standsOnEdge(now.z, then.z)) rotation = laid.rotation
  }
  return Ok(
    unit === undefined && rotation === undefined
      ? undefined
      : {
          ...(unit === undefined ? {} : { sourceUnit: unit }),
          ...(rotation === undefined ? {} : { rotation }),
        },
  )
}

/** The loops a `loops` arg keeps. */
export function keepLoops(loops: readonly FittedLoop[], which: 'all' | 'outer' | 'holes' = 'all') {
  return loops.filter((l) => which === 'all' || (which === 'outer') === (l.role === 'outer'))
}

/**
 * The face of the reference under the pointer as a sloped pocket ("Plane from this face", UXD-03).
 * Not listed: its `triangle` is what the viewport picked; an agent gets every such face from
 * `find { kind: 'operations' }`. Doc: docs/modes/reference-tools.md#4-slopes
 */
const referenceFace = defineAsyncQuery({
  name: 'design.reference.face',
  async: true,
  listed: false,
  summary:
    'The flat face a triangle of the reference lies in, with the sloped pocket that cuts it.',
  args: z.object({
    partId: PartIdSchema,
    referenceId: ReferenceIdSchema.optional(),
    face: FaceArg.optional(),
    triangle: z.number().int().nonnegative().describe('In the order of the stored model'),
  }),
  result: z.object({
    referenceId: ReferenceIdSchema,
    face: z.string().describe('The stock face it is cut from'),
    tilt: z.number().describe('Degrees from that face'),
    top: z.number(),
    bottom: z.number(),
    area: z.number(),
    refusal: z.enum(FACE_REFUSALS).optional(),
    angle: z.number().optional().describe('Of the plane, degrees'),
    operation: RecognisedSchema.optional().describe('As find operations; from the stock face'),
  }),
  async run(doc, args, ctx) {
    const where = 'design.reference.face'
    const loaded = loadPart(doc, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const found = targetReference(doc, args.partId, args.referenceId, where)
    if (found.isErr()) return found
    const ref = found.unwrap()
    const face = resolveFace(doc, args.partId, args.face, ['face'], where)
    if (face.isErr()) return face
    const p = placementOf(ref, where)
    if (p.isErr()) return p
    const { direction } = face.unwrap()
    const view = referenceView(
      ref,
      p.unwrap(),
      stockSize(l),
      direction,
      undefined,
      partFaceShift(l, direction),
    )
    const len = (mm: number) => lengthText(mm, l.units)
    const r = await pickedFaceOf(ctx, view, p.unwrap(), l, args.triangle, len, where)
    if (r.isErr()) return r
    const { plane, refusal, slope } = r.unwrap()
    const [top, bottom] = [r3(plane.top), r3(plane.bottom)]
    const base = {
      referenceId: ref.id,
      face: r.unwrap().face,
      tilt: r3(plane.tilt),
      top,
      bottom,
      area: r3(plane.area),
    }
    if (slope === undefined) return Ok({ ...base, ...(refusal === undefined ? {} : { refusal }) })
    const { cutter, angle, args: pocket, from, plane: made } = slope.suggestion
    const depth = Math.max(0, r3(cutter.depth))
    const { min, max } = slope.row.bounds
    return Ok({
      ...base,
      angle,
      operation: {
        kind: 'pocket' as const,
        role: 'slope' as const,
        face: base.face,
        depth,
        shape: {
          bounds: [min, max].map((q) => q.map(r3)) as [[number, number], [number, number]],
          area: base.area,
          ...slope.corners,
        },
        suggest: {
          command: 'design.pocket.add',
          args: { ...pocket, on: base.face, depth: len(depth) },
          from,
          ...(made === undefined ? {} : { plane: made }),
        },
      },
    })
  },
})

const referenceFind = defineAsyncQuery({
  name: 'design.reference.find',
  async: true,
  summary:
    'Read the reference from a stock face (face frame, mm): levels (flat floors, both sides), section (fitted loops at a depth, corner radii), holes (grouped, args to send) or operations (suggested).',
  args: z.object({
    partId: PartIdSchema,
    referenceId: ReferenceIdSchema.optional().describe('Default: the only one'),
    face: FaceArg.describe('As design.shape.import from.face').optional(),
    frame: z.enum(['face', 'setup']).optional().describe('setup ({setupId}): points also in WCS'),
    kind: z.enum(['levels', 'section', 'holes', 'operations']),
    sides: z.enum(['both', 'face']).optional().describe('levels; default both'),
    minArea: z.number().nonnegative().optional().describe('levels: mm², default 1'),
    limit: z.number().int().min(1).max(256).optional().describe('levels 32, holes 64'),
    maxDiameter: z.number().positive().max(500).optional().describe('holes: mm, default 50'),
    depth: Src.optional().describe('section (required): below face, length'),
    tolerance: z.number().min(0.001).max(1).optional().describe('section: mm, default 0.01'),
    cornerAngle: z.number().min(1).max(90).optional().describe('section: deg, default 15'),
    loops: z.enum(['all', 'outer', 'holes']).optional(),
  }),
  result: z.object({
    kind: z.enum(['levels', 'section', 'holes', 'operations']),
    referenceId: ReferenceIdSchema,
    face: z.string(),
    setupId: z.string().optional(),
    wcs: WcsSchema.optional(),
    opposite: z.string().optional(),
    levels: z.array(LevelSchema).optional(),
    depth: z.number().optional(),
    tolerance: z.number().optional(),
    loops: z.array(LoopSummarySchema).optional(),
    fit: z.object({ elements: z.number().int(), maxDeviation: z.number() }).optional(),
    groups: z.array(HoleGroupSchema).optional(),
    holeCount: z.number().int().optional(),
    operations: z
      .array(RecognisedSchema)
      .optional()
      .describe(
        'Cut order; send suggest.from (design.shape.import) first, then suggest with $from = its shapeIds[0], $placeAt = its section.shapes[0].placeAt.center, $plane = the planeId of suggest.plane (design.plane.set, once per equal plane), $op:n = row n’s operation id',
      ),
    findings: z.array(FindingSchema).optional().describe('Not 2.5D: no operation'),
    outside: z
      .object({
        by: z.object({ x: z.number(), y: z.number(), z: z.number() }),
        leftOut: z.array(
          RecognisedSchema.pick({ role: true, face: true, depth: true }).describe('No row cuts it'),
        ),
      })
      .optional()
      .describe('The model sticks out of the stock, mm: size the stock or move the model'),
    misread: z
      .object({
        sourceUnit: SourceUnitSchema.optional(),
        rotation: z.object({ x: z.number(), y: z.number(), z: z.number() }).optional(),
      })
      .optional()
      .describe(
        'Likelier unit / turn (deg) that lays it flat: ask, design.reference.update, again',
      ),
    coverage: z
      .object({
        removedVolume: z.number(),
        recognisedVolume: z.number(),
        unaccountedVolume: z.number().describe('No suggestion cuts it; see findings'),
      })
      .optional(),
    more: z.number().int().optional(),
    note: z.string().optional(),
  }),
  async run(doc, args, ctx) {
    const where = 'design.reference.find'
    const loaded = loadPart(doc, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const found = targetReference(doc, args.partId, args.referenceId, where)
    if (found.isErr()) return found
    const ref = found.unwrap()
    const face = resolveFace(doc, args.partId, args.face, ['face'], where)
    if (face.isErr()) return face
    const { direction, setup } = face.unwrap()
    if (args.frame === 'setup' && setup === undefined)
      return fail('input.malformed', "frame: 'setup' needs a setup face", {
        issues: [
          {
            path: ['frame'],
            rule: 'setupFrameNeedsSetup',
            message: "frame 'setup' needs face: { setupId }",
          },
        ],
        where,
      })
    const p = placementOf(ref, where)
    if (p.isErr()) return p
    const view = referenceView(
      ref,
      p.unwrap(),
      stockSize(l),
      direction,
      args.frame === 'setup' ? setup?.rotation : undefined,
      partFaceShift(l, direction),
    )
    const head = {
      referenceId: ref.id,
      face: view.face,
      ...(setup === undefined ? {} : { setupId: setup.id }),
    }
    const wcs = view.wcs
    if (args.kind === 'levels') {
      const r = await referenceLevelsOf(
        ctx,
        view,
        {
          minArea: args.minArea ?? 1,
          limit: args.limit ?? 32,
          sides: args.sides ?? 'both',
        },
        where,
      )
      if (r.isErr()) return r
      const { levels, more } = r.unwrap()
      return Ok({
        kind: 'levels' as const,
        ...head,
        opposite: view.opposite,
        levels: levels.map((x) => ({
          ...x,
          bounds: [[...x.bounds[0]], [...x.bounds[1]]],
          ...(wcs === undefined
            ? {}
            : {
                wcs: {
                  z: r3(wcs([0, 0, -x.depth])[2]),
                  bounds: wcsBounds(wcs, x.bounds, -x.depth),
                } satisfies Wcs,
              }),
        })) as z.output<typeof LevelSchema>[],
        ...(more === undefined ? {} : { more }),
      })
    }
    if (args.kind === 'operations') {
      const r = await recognise(ctx, view, ref, p.unwrap(), l, args, where)
      if (r.isErr()) return r
      const { operations, findings, coverage } = r.unwrap()
      const existing = existingOperations(operations, l, ctx.services.region2d)
      const over = exceedsStock(ref.id, placedBox(ref.asset.bounds, p.unwrap()), stockSize(l))
      const more = await rowsOutside(ctx, view, ref, p.unwrap(), l, args, operations, where)
      if (more.isErr()) return more
      const outside = more.unwrap()
      const wrong = await misread(ctx, ref, p.unwrap(), r.unwrap(), where)
      if (wrong.isErr()) return wrong
      const better = wrong.unwrap()
      return Ok({
        ...(better === undefined ? {} : { misread: better }),
        kind: 'operations' as const,
        ...head,
        opposite: view.opposite,
        operations: operations.map(({ cut: _cut, holes: _holes, ...o }, i) => ({
          ...o,
          ...(existing[i] === undefined ? {} : { existing: existing[i] }),
        })) as z.output<typeof RecognisedSchema>[],
        findings: [...findings] as z.output<typeof FindingSchema>[],
        // of the whole model: what lies outside the stock is not covered either
        coverage:
          outside === undefined || outside.removedVolume <= coverage.removedVolume
            ? coverage
            : { ...coverage, removedVolume: outside.removedVolume },
        ...(over === undefined
          ? {}
          : {
              outside: {
                by: {
                  x: r3(Number(over.params['x'])),
                  y: r3(Number(over.params['y'])),
                  z: r3(Number(over.params['z'])),
                },
                leftOut: (outside?.leftOut ?? []).map((o) => ({
                  role: o.role,
                  face: o.face,
                  ...(o.depth === undefined ? {} : { depth: o.depth }),
                })),
              },
            }),
      })
    }
    if (args.kind === 'holes') {
      const r = await referenceHolesOf(
        ctx,
        view,
        {
          maxDiameter: args.maxDiameter ?? HOLE_MAX_DIAMETER_MM,
          limit: args.limit ?? HOLE_LIMIT,
        },
        where,
      )
      if (r.isErr()) return r
      const { holes, more } = r.unwrap()
      const grouped = holeGroups(holes)
      const smallest = smallestHoleTool(ctx)
      const makers = holeMakers(ctx)
      const left = (more ?? 0) + (grouped.more ?? 0)
      return Ok({
        kind: 'holes' as const,
        ...head,
        holeCount: holes.length,
        groups: grouped.groups.map((g) => holeGroupSummary(g, view.face, smallest, makers, wcs)),
        ...(left > 0 ? { more: left } : {}),
        ...(holes.length === 0 ? { note: 'No round holes along the face normal' } : {}),
      })
    }
    if (args.depth === undefined)
      return fail('input.malformed', 'depth: required for a section', {
        issues: [{ path: ['depth'], rule: 'required', message: 'required for kind section' }],
        where,
      })
    const depth = lengthArg(args.depth, l, ['depth'], where)
    if (depth.isErr()) return depth
    const fit = fitOptions(args)
    const r = await fittedSection(ctx, view, depth.unwrap(), fit, where)
    if (r.isErr()) return r
    const all = keepLoops(r.unwrap(), args.loops)
    const shown = all.slice(0, FIND_LOOPS_MAX)
    const closed = all.filter((x) => !x.open)
    return Ok({
      kind: 'section' as const,
      ...head,
      depth: r3(depth.unwrap()),
      tolerance: fit.tolerance,
      ...(wcs === undefined ? {} : { wcs: { z: r3(wcs([0, 0, -depth.unwrap()])[2]) } }),
      loops: shown.map((x) =>
        loopSummary(x, wcs === undefined ? undefined : { at: wcs, w: -depth.unwrap() }),
      ),
      fit: {
        elements: closed.reduce((s, x) => s + x.loop.elements.length, 0),
        maxDeviation: r3(closed.reduce((m, x) => Math.max(m, x.maxDeviation), 0)),
      },
      ...(all.length > shown.length ? { more: all.length - shown.length } : {}),
      ...(all.length === 0 ? { note: 'The plane misses the reference at this depth' } : {}),
      ...(all.some((x) => x.open)
        ? { note: 'Open loops (the mesh is not closed): shape import skips them' }
        : {}),
    })
  },
})

// ── compare (DF60 P4) ──────────────────────────────────────────────────────────────────────

const V3 = z.tuple([z.number(), z.number(), z.number()])
/** Surfaces named per region. */
export const COMPARE_SURFACES_SHOWN = 3

const CompareRegionSchema = z.object({
  kind: z.enum(['missing', 'extra']),
  volume: z.number(),
  maxDev: z.number(),
  at: V3,
  bounds: z.tuple([V3, V3]),
  surfaces: z.array(z.string()),
  operationIds: z.array(z.string()),
  cause: z.literal('cornerRadius').optional(),
})

const V2 = z.tuple([z.number(), z.number()])
const PlanStatsSchema = z.object({
  cells: z.number().int(),
  mean: z.number(),
  p50: z.number(),
  p95: z.number(),
  p99: z.number(),
  max: z.number(),
  overcutMax: z.number(),
  undercutMax: z.number(),
  areaOver: z.number(),
})

/**
 * `source: plan` (V3, docs/modes/deviation.md#result): the simulated cut against the reference;
 * `source: simulation` (DF227 SM7): the simulated stock against the plan's part.
 */
const PlanCompareResultSchema = z.object({
  source: z.enum(['plan', 'simulation']),
  method: z.literal('heightmap'),
  cell: z.number(),
  threshold: z.number(),
  stats: PlanStatsSchema.describe(
    '|dev| (mm) over the compared cells: in the part, off the edge band',
  ),
  faces: z.array(PlanStatsSchema.extend({ face: z.string() })),
  excluded: z.object({ outsidePart: z.number(), edgeBand: z.number() }).describe('mm²'),
  regions: z.array(
    z.object({
      face: z.string(),
      bounds: z.tuple([V2, V2]).describe('Face frame [u, v], mm'),
      area: z.number(),
      volume: z.number(),
      maxDev: z.number(),
      sign: z.enum(['undercut', 'overcut']),
      depthRange: V2.describe('Depths below the face, mm'),
      cause: z.enum(['toolRadius', 'workholding', 'holeMouth', 'drillPoint', 'tab']).optional(),
      operationId: z.string().optional().describe('Plan operation'),
      sizeAdjustment: z
        .number()
        .optional()
        .describe("mm: the operation's walls cut off the nominal reference on purpose"),
    }),
  ),
  more: z.number().int().optional(),
  unexplained: z.number().int().describe('Regions over 0.5 mm without a cause'),
  planId: z.string(),
})

/**
 * The design against its reference (DF60 P4, docs/modes/reference-tools.md#3-compare): a job,
 * since a large reference takes a second or two and the overlay (P5) cancels a stale run.
 */
const referenceCompare = defineCommand({
  kind: 'job',
  name: 'design.reference.compare',
  summary:
    'Compare the evaluated part (plan: its simulated cut, |dev| stats, causes) with its reference (part frame, mm): missing and extra regions over threshold, surfaces and operations touched.',
  title: () => 'Compare with reference',
  machine: false,
  args: z.object({
    partId: PartIdSchema,
    referenceId: ReferenceIdSchema.optional().describe('Default: the only one'),
    source: z
      .object({ kind: z.enum(['part', 'plan', 'simulation']), planId: z.string().optional() })
      .describe(
        "part: evaluated design; plan: needs planId; simulation: running simulation's stock vs its plan's part",
      ),
    threshold: z.number().min(0.001).max(10).optional().describe('mm, default 0.1'),
    limit: z.number().int().min(1).max(COMPARE_PIECES_MAX).optional().describe('default 10'),
  }),
  result: z.union([
    z.object({
      method: z.enum(['boolean', 'heightmap']),
      threshold: z.number(),
      stats: z.object({
        missingVolume: z.number(),
        extraVolume: z.number(),
        maxMissing: z.number(),
        maxExtra: z.number(),
        referenceVolume: z.number(),
        partVolume: z.number(),
      }),
      regions: z.array(CompareRegionSchema),
      more: z.number().int().optional(),
      below: z.object({ count: z.number().int(), volume: z.number() }),
      offcuts: z.object({ count: z.number().int(), volume: z.number() }).optional(),
      otherParts: z.object({ count: z.number().int(), volume: z.number() }).optional(),
      note: z.string().optional(),
      evaluation: z.string().describe('Input hash of the evaluation compared; stale after an edit'),
    }),
    PlanCompareResultSchema,
  ]),
  async run(doc, args, ctx) {
    const where = 'design.reference.compare'
    if (args.source.kind === 'plan') return comparePlan(doc, args, ctx, where)
    if (args.source.kind === 'simulation') return compareSimulation(doc, args, ctx, where)
    const evaluations = ctx.services.evaluations
    if (evaluations === undefined)
      return fail('internal.unexpected', 'no evaluation service configured', { where })
    const loaded = loadPart(doc, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const found = targetReference(doc, args.partId, args.referenceId, where)
    if (found.isErr()) return found
    const ref = found.unwrap()
    const p = placementOf(ref, where)
    if (p.isErr()) return p
    const input = partGeometryInput(doc, args.partId, ctx.services.region2d)
    if (input.isErr()) return Err(input.unwrapErr().withContext(where))
    const state = await evaluations.evaluate(args.partId, ctx.signal)
    if (state.isErr()) return state
    const { status, evaluation, inputHash, error } = state.unwrap()
    if (status !== 'done' || evaluation === undefined)
      return error !== undefined
        ? Err(error.withContext(where, { partId: args.partId }))
        : fail('geometry.evaluation', `${args.partId}: the part has no evaluation`, { where })
    const threshold = args.threshold ?? COMPARE_THRESHOLD_MM
    const ops = input.unwrap().operations
    const directions = operationDirections(ops)
    const raw = await referenceCompareOf(
      ctx,
      ref,
      {
        matrix: ghostMatrix(ref.asset.bounds, p.unwrap()),
        part: {
          positions: evaluation.positions,
          indices: evaluation.indices,
          triangleSurface: evaluation.triangleSurface,
        },
        threshold,
        stock: stockSize(l),
        directions,
        waste: wasteLoops(ops, stockSize(l), ctx.services.region2d),
      },
      { signal: ctx.signal, progress: ctx.progress, pause: ctx.pause },
      where,
    )
    if (raw.isErr()) return raw
    const r = raw.unwrap()
    const limit = args.limit ?? COMPARE_LIMIT
    const surfaceId = (i: number) => evaluation.surfaces[i]
    const radii = cornerRadii(ops)
    const opIds = new Set(l.part.operations.map((o) => o.id))
    const regions = r.pieces.slice(0, limit).map((x) => {
      const surfaces = x.surfaces
        .map((s) => surfaceId(s.index))
        .filter((s): s is string => s !== undefined)
      const operationIds = [
        ...new Set(surfaces.map((s) => s.split('.')[0]!).filter((o) => opIds.has(o))),
      ]
      return {
        kind: x.kind,
        volume: r3(x.volume),
        maxDev: r3(x.maxDev),
        at: x.at.map(r3) as [number, number, number],
        bounds: x.bounds.map((b) => b.map(r3)) as [Vec3Tuple, Vec3Tuple],
        surfaces: surfaces.slice(0, COMPARE_SURFACES_SHOWN),
        operationIds,
        ...(isCornerFillet(x, surfaceId, radii) ? { cause: 'cornerRadius' as const } : {}),
      }
    })
    const more = r.pieces.length - regions.length + (r.more ?? 0)
    const note = notCompared(r, directions)
    return Ok({
      method: r.method,
      threshold,
      stats: {
        missingVolume: r3(r.stats.missingVolume),
        extraVolume: r3(r.stats.extraVolume),
        maxMissing: r3(r.stats.maxMissing),
        maxExtra: r3(r.stats.maxExtra),
        referenceVolume: r3(r.stats.referenceVolume),
        partVolume: r3(r.stats.partVolume),
      },
      regions,
      ...(more > 0 ? { more } : {}),
      below: { count: r.below.count, volume: r3(r.below.volume) },
      ...(r.offcuts === undefined
        ? {}
        : { offcuts: { count: r.offcuts.count, volume: r3(r.offcuts.volume) } }),
      ...(r.otherParts === undefined
        ? {}
        : { otherParts: { count: r.otherParts.count, volume: r3(r.otherParts.volume) } }),
      ...(note === undefined ? {} : { note }),
      evaluation: inputHash ?? '',
    })
  },
})

type Vec3Tuple = [number, number, number]

/**
 * `source: plan` (V3, docs/modes/deviation.md#implementation-v3): the plan's toolpaths (from the
 * cache, generated when stale, as the export does) swept per setup direction on the toolpath
 * lane while the geometry lane maps the reference on the same grid; the host subtracts them.
 */
async function comparePlan(
  doc: ProjectDoc,
  args: {
    partId: string
    referenceId?: string | undefined
    source: { planId?: string | undefined }
    threshold?: number | undefined
    limit?: number | undefined
  },
  ctx: JobContext,
  where: string,
) {
  const planId = args.source.planId
  if (planId === undefined)
    return fail('input.malformed', 'source plan needs planId', {
      where,
      issues: [{ path: ['source', 'planId'], rule: 'required', message: 'the plan to compare' }],
    })
  const plan = doc.plans[planId]
  // PF6: a plan of several parts cuts in stock coordinates: not compared (hardening DF929)
  if (plan !== undefined && (plan.design.partId !== args.partId || plan.design.parts !== undefined))
    return fail('input.malformed', `${planId} machines another part`, {
      where,
      data: { planId, partId: args.partId },
      issues: [
        {
          path: ['source', 'planId'],
          rule: 'otherPart',
          message: `not a plan of ${args.partId} alone`,
        },
      ],
    })
  const found = targetReference(doc, args.partId, args.referenceId, where)
  if (found.isErr()) return found
  const ref = found.unwrap()
  const p = placementOf(ref, where)
  if (p.isErr()) return p
  const cache = cacheOf(ctx.services, where)
  if (cache.isErr()) return cache
  // RE4: without the chamfers that are not cut
  const machined = await awaitMachinedDoc(doc, planId, ctx.services, ctx.signal)
  if (machined.isErr()) return Err(machined.unwrapErr().withContext(where, { planId }))
  const inputs = planOperationInputs(machined.unwrap(), planId, undefined, ctx.services.region2d)
  if (inputs.isErr()) return Err(inputs.unwrapErr().withContext(where, { planId }))
  const all = inputs.unwrap()
  const first = all[0]
  if (first === undefined)
    return fail('plan.check', 'the plan has no operations to compare', {
      where,
      data: { planId },
      issues: [
        { path: ['source', 'planId'], rule: 'empty', message: 'the plan has no operations' },
      ],
    })
  const control = { signal: ctx.signal, progress: ctx.progress, pause: ctx.pause }
  const upstream = planUpstream(machined.unwrap(), planId, ctx.services.region2d)
  const setups: { setupId: string; setup: SimulateSetup }[] = []
  const owners: CutOwner[] = []
  const keepOut: CutKeepOut[] = []
  for (const [i, input] of all.entries()) {
    ctx.progress({ done: i, total: all.length, label: 'Toolpaths' })
    const tp = await ensureToolpath(
      cache.unwrap(),
      ctx.services.workers,
      input,
      control,
      ctx.services.region2d,
      upstream,
    )
    if (tp.isErr())
      return Err(
        tp.unwrapErr().withContext(where, { planId, planOperationId: input.planOperationId }),
      )
    const s = input.setup
    let last = setups[setups.length - 1]
    if (last?.setupId !== s.id) {
      last = {
        setupId: s.id,
        setup: { direction: s.direction, rotation: s.rotation, zero: s.zero, toolpaths: [] },
      }
      setups.push(last)
    }
    ;(last.setup.toolpaths as SimulateSetup['toolpaths'][number][]).push({
      tool: toolpathTool(input.tool, input.toolSnapshotId),
      toolpath: tp.unwrap().toolpath,
    })
    owners.push({
      operationId: input.planOperationId,
      toolRadius: input.tool.diameter.canonical / 2,
      tabs: input.operations.some(
        (o) =>
          o.kind === 'profile' &&
          // an onion skin holds the offcut as tabs do
          (o.skin !== undefined ||
            o.tabs.positions.mapOr(o.tabs.count.canonical, (q) => q.length) > 0),
      ),
      // DF854: the reference is nominal; a region names the adjusted walls (fits.md)
      ...(input.sizeAdjustment === undefined
        ? {}
        : { sizeAdjustment: input.sizeAdjustment.toNumber() }),
    })
    if (input.keepOut !== undefined && ctx.services.region2d !== undefined) {
      const request = toGeneratorInputs(input, ctx.services.region2d)
      for (const u of request.isOk() ? (request.unwrap().unmachined ?? []) : [])
        keepOut.push({ direction: s.direction, bounds: u.bounds })
    }
  }
  const stock = {
    length: first.stock.length.canonical,
    width: first.stock.width.canonical,
    thickness: first.stock.thickness.canonical,
  }
  const simulate = { stock, cell: SIMULATE_CELL, setups: setups.map((x) => x.setup) }
  const directions = [...new Set(setups.map((x) => x.setup.direction))]
  const [cut, reference] = await Promise.all([
    ctx.services.workers.run(simulateHeightmapTask, simulate, control),
    referenceHeightmapsOf(
      ctx,
      ref,
      { matrix: ghostMatrix(ref.asset.bounds, p.unwrap()), stock, directions, cell: SIMULATE_CELL },
      control,
      where,
    ),
  ])
  if (cut.isErr()) return Err(cut.unwrapErr().withContext(where, { planId }))
  if (reference.isErr()) return reference
  const threshold = args.threshold ?? COMPARE_THRESHOLD_MM
  return Ok({
    ...comparePlanMaps({
      stock,
      threshold,
      reference: reference.unwrap(),
      cut: cut.unwrap(),
      owners,
      holes: cutHoles(simulate),
      keepOut,
      limit: Math.min(args.limit ?? PLAN_REGIONS_MAX, PLAN_REGIONS_MAX),
    }),
    planId,
  })
}

/**
 * `source: simulation` (hardening DF227 SM7, docs/modes/run-simulation.md#implementation-sm7):
 * the running simulation's column map (the machine host's `simStock { map }`, a copy) against the
 * plan's part evaluated on the same grid (`designColumns`), from the plan's `±z` setup faces;
 * regions name no operation (the map knows the tool, not the operation) but get the tool radius
 * and tab causes from the tool that last cut them.
 */
async function compareSimulation(
  doc: ProjectDoc,
  args: { partId: string; threshold?: number | undefined; limit?: number | undefined },
  ctx: JobContext,
  where: string,
) {
  const machine = ctx.services.machine
  const notSimulating = () =>
    fail('run.notSimulating', 'no simulation with a plan runs', {
      where,
      issues: [
        { path: ['source', 'kind'], rule: 'notSimulating', message: 'Simulate a plan first' },
      ],
    })
  if (machine?.target !== 'virtual' || machine.status().simulation === undefined)
    return notSimulating()
  const answered = await machine.machine({ kind: 'simStock', map: true })
  if (answered.isErr()) return Err(answered.unwrapErr().withContext(where))
  const parsed = SimStockMapSchema.safeParse(answered.unwrap())
  if (!parsed.success)
    return fail('internal.unexpected', 'the machine host sent no stock map', { where })
  const map = parsed.data
  const planId = map.planId
  if (planId === undefined) return notSimulating()
  const loaded = loadPlan(doc, planId, where)
  if (loaded.isErr()) return loaded
  const plan = loaded.unwrap()
  if (plan.dto.design.partId !== args.partId || plan.dto.design.parts !== undefined)
    return fail('input.malformed', `the simulation machines another part (${planId})`, {
      where,
      data: { planId, partId: args.partId },
      issues: [
        {
          path: ['partId'],
          rule: 'otherPart',
          message: `the simulated plan's part is ${plan.dto.design.partId}`,
        },
      ],
    })
  const evaluations = ctx.services.evaluations
  if (evaluations === undefined)
    return fail('internal.unexpected', 'no evaluation service configured', { where })
  // the plan's part (the design it machines, with plan-only edits), else the design's
  const state = await (evaluations.evaluatePlan?.(planId, ctx.signal) ??
    evaluations.evaluate(args.partId, ctx.signal))
  if (state.isErr()) return state
  const { status, evaluation, error } = state.unwrap()
  if (status !== 'done' || evaluation === undefined)
    return error !== undefined
      ? Err(error.withContext(where, { planId }))
      : fail('geometry.evaluation', `${planId}: the plan's part has no evaluation`, { where })
  ctx.progress({ done: 0, total: 1, label: 'Mapping the design' })
  const design = designColumns(evaluation.positions, evaluation.indices, map.stock, map.cell)
  const directions = [
    ...new Set(plan.setups.map(setupDirection).filter((d) => d === '+z' || d === '-z')),
  ]
  const maps = simulationCompareMaps(map, design, directions.length > 0 ? directions : ['+z'])
  // the map's tool byte names a plan tool (plan-wide, by first use): its radius and its tabs
  const tabbed = new Set<string>()
  for (const op of plan.operations)
    if (
      op.tool !== undefined &&
      designOperations(plan, op).some(
        (o) =>
          o.kind === 'profile' &&
          // an onion skin holds the offcut as tabs do
          (o.skin !== undefined ||
            o.tabs.positions.mapOr(o.tabs.count.canonical, (q) => q.length) > 0),
      )
    )
      tabbed.add(op.tool)
  const owners: CutOwner[] = map.tools.map((id) => ({
    toolRadius: (plan.tools.get(id)?.diameter.canonical ?? 0) / 2,
    tabs: tabbed.has(id),
  }))
  return Ok({
    ...comparePlanMaps({
      stock: map.stock,
      threshold: args.threshold ?? COMPARE_THRESHOLD_MM,
      reference: maps.reference,
      cut: maps.cut,
      owners,
      through: false,
      limit: Math.min(args.limit ?? PLAN_REGIONS_MAX, PLAN_REGIONS_MAX),
    }),
    source: 'simulation' as const,
    planId,
  })
}

/** What a compare did not look at, for its reader (DF1384); undefined when nothing. */
function notCompared(r: CompareRaw, directions: readonly Direction[]): string | undefined {
  const out: string[] = []
  if (r.fallback !== undefined)
    out.push(
      `Height maps: ${r.fallback}; seen from ${directions.map((d) => STOCK_FACE[d]).join(', ')} only, holes under 2 mm may not show`,
    )
  const what = [
    ...(r.offcuts === undefined ? [] : ['offcuts (waste)']),
    ...(r.otherParts === undefined
      ? []
      : ['other parts in the stock (compare them with their own reference)']),
  ]
  if (what.length > 0) out.push(`Not compared: ${what.join(' and ')}`)
  return out.length === 0 ? undefined : out.join('. ')
}

export const REFERENCE_COMMANDS: readonly AnyCommand[] = [
  referenceImport as AnyCommand,
  referenceUpdate,
  referenceRemove,
  referenceCompare,
]

export const REFERENCE_QUERIES: readonly AnyQueryDef[] = [
  referenceList,
  referenceFind,
  referenceFace,
]
