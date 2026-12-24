/**
 * `GeneratorRequest`: the generator inputs of one plan operation (the `toolpath.generate` worker
 * task's input) and running it. Doc: docs/architecture/workers.md#plan-operation-to-generator-input
 *
 * Built in the host by `toGeneratorInputs` (inputs.ts); run in the worker. Drilling holds one
 * input per hole, in visiting order (chamfers, v0.4 T1, likewise one per chamfer); their toolpaths
 * are joined into one; a partly cleared `regionPocket` holds two (the uncovered part above the
 * cleared level, then the whole region), joined likewise. `regionPocket` and
 * `regionProfile` (v0.3 T1/T2 wiring) carry general shapes; their generators take the 2D port of
 * the worker (`TaskControl.region2d()`). Doc: docs/modes/plan-v0.3.md#wiring-t1-t2
 */
import { z } from 'zod'
import { exactSchema } from '../../shared/exact-schema'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { noSteps, type Steps } from '../workers/steps'
import { generateChamfer } from './chamfer'
import { generateEdgeChamfer, type EdgeChamferInput, type StockHeld } from './edge-chamfer'
import { generateMark, type MarkInput } from './mark'
import { generateLine, type LineInput } from './line'
import { generateDecor, type DecorInput } from './decorative'
import { generateDrilling } from './drilling'
import { generateCover } from './cover'
import { generateFacing } from './facing'
import { generateRegionFacing } from './region-facing'
import type {
  ChamferInput,
  DrillingInput,
  FacingInput,
  GeneratorInput,
  Move,
  Pass,
  PocketInput,
  ProfileInput,
  Toolpath,
} from './model'
import { generatePocket } from './pocket'
import { generateProfile } from './profile'
import { LevelJoins } from './level-joins'
import { generateRegionPocket, type RegionPocketInput } from './region-pocket'
import { afterSide, generateSideClearing, type SideClearingResult } from './side-clearing'
import type { SideTrack } from './side-passes'
import { generateRegionProfile, type RegionProfileInput } from './region-profile'
import {
  ChamferInputSchema,
  DecorInputSchema,
  DrillingInputSchema,
  EdgeChamferInputSchema,
  FacingInputSchema,
  MarkInputSchema,
  LineInputSchema,
  PocketInputSchema,
  ProfileInputSchema,
  RegionPocketInputSchema,
  RegionProfileInputSchema,
} from './schemas'
import { toolpathStats } from './stats'
import { engagementFeeds, type AxisRange, type PassRating } from './engagement-feed'
import { toolpath } from './common'
import { besideStock, freeDescents } from './beside-stock'
import { entryFeed } from './side-passes'
import { faceAxisOf, fromWcs, toWcs, turnToolpath, zeroZ, type SetupWcs } from './wcs'
import { reachSurface, toolProfile } from './tool-profile'
import { clipModeOf, clipRange, clipToolpath, TileClipSchema, type TileClip } from './tile-clip'
import type { Unmachined } from './keep-out'
import type { WidenKept } from './widen-slot'
import { Vec2Schema, Vec3Schema } from '../geometry/schemas'
import type { Vec2 } from '../geometry/model'

/**
 * A clone group (hardening DF146) of a kind cut one operation at a time (facing, pocket, profile,
 * Line, edge chamfer): each instance's own request, generated in turn and joined in path order
 * (each part starts and ends at clearance), every pass named by its design operation.
 * Doc: docs/modes/features.md#implementation-df146
 */
export interface GroupRequest {
  readonly kind: 'group'
  readonly parts: readonly SingleRequest[]
  /** The design operation each part machines (its passes' `operationId`), as `parts`. */
  readonly operationIds: readonly string[]
  /** The parts' unmachined material (WH-D), host side only. */
  readonly unmachined?: readonly Unmachined[]
  /** EB3b: the parts' stock outline lengths held sharp under workholding, host side only. */
  readonly held?: readonly StockHeld[]
  /** Tiling: the tile's clip, applied to the joined toolpath (docs/modes/tiling.md). */
  readonly tile?: TileClip
  /**
   * EB3: `nearest` cuts the parts in shortest-travel order (an edge break's chamfers: from the
   * WCS origin, each next the part starting nearest the last one's end); absent: in turn.
   */
  readonly order?: 'nearest'
}

export type GeneratorRequest = SingleRequest | GroupRequest

/** The request of one plan operation over one generator kind. */
export type SingleRequest = (
  | { readonly kind: 'facing'; readonly inputs: readonly FacingInput[] }
  | { readonly kind: 'pocket'; readonly inputs: readonly PocketInput[] }
  | { readonly kind: 'drilling'; readonly inputs: readonly DrillingInput[] }
  | { readonly kind: 'profile'; readonly inputs: readonly ProfileInput[] }
  | { readonly kind: 'regionPocket'; readonly inputs: readonly RegionPocketInput[] }
  | { readonly kind: 'regionProfile'; readonly inputs: readonly RegionProfileInput[] }
  | { readonly kind: 'chamfer'; readonly inputs: readonly ChamferInput[] }
  | { readonly kind: 'edgeChamfer'; readonly inputs: readonly EdgeChamferInput[] }
  | { readonly kind: 'mark'; readonly inputs: readonly MarkInput[] }
  | { readonly kind: 'line'; readonly inputs: readonly LineInput[] }
  // PW14: a decorative pass (texture, raster, crosshatch)
  | { readonly kind: 'decor'; readonly inputs: readonly DecorInput[] }
) & {
  /**
   * The setup's quarter turn (v0.2 task C3) and work zero (alignment phase 1): the inputs are in
   * the face frame, the toolpath is turned and shifted into the setup's WCS after generation.
   * Absent = the face frame is the WCS.
   */
  readonly wcs?: SetupWcs
  /**
   * Material a facing or pocket leaves under workholding (WH-D, face frame), for the
   * `plan.workholding.unmachined` finding; host side only (the worker ignores it).
   */
  readonly unmachined?: readonly Unmachined[]
  /**
   * EB3b: the length of a stock outline's edge per workholding item that its bevel lifts over
   * (it stays sharp there), for the `dfm.edgeBreakHeld` finding; host side only.
   */
  readonly held?: readonly StockHeld[]
  /**
   * DF1162: the inputs are a slope's levels, joined without a lift where the ground between them is
   * proven cut. Doc: docs/plans/proposal-side-entry.md#offset-rings-df1162
   */
  readonly levels?: true
  /**
   * AC7b: an adaptive roughing profile's slot widened into the offcut, with what narrowed it, for
   * the `plan.adaptive.widenFallback` finding; host side only (the worker ignores it).
   * Doc: docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes
   */
  readonly widen?: { readonly kept: readonly WidenKept[] }
  /**
   * Tiling (docs/modes/tiling.md#ownership-and-clipping): the tile's owned range and reach in its
   * WCS; the toolpath is clipped after the turn and shift. Absent = not tiled.
   */
  readonly tile?: TileClip
}

/**
 * DF1157: the request of a trusted setup: every input of it says so. `beside`: the input's
 * `trustBeside` (DF1158); not in a tile, whose range the way out could leave.
 */
export function trusting(
  request: GeneratorRequest,
  beside?: GeneratorInput<unknown, unknown>['trustBeside'],
): GeneratorRequest {
  const near = request.tile === undefined ? beside : undefined
  if (request.kind === 'group')
    return { ...request, parts: request.parts.map((p) => trusting(p, near) as SingleRequest) }
  const inputs = (request.inputs as readonly MillingInput[]).map((i) => ({
    ...i,
    trustSetup: true as const,
    ...(near === undefined ? {} : { trustBeside: near }),
  }))
  return { ...request, inputs } as unknown as SingleRequest
}

const one = <S extends z.ZodType>(s: S) => z.array(s).length(1).readonly()

const wcs = z
  .strictObject({
    rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    size: Vec2Schema,
    // SM-10r: X, Y and, off the face or plane, Z
    zero: z.union([Vec2Schema, Vec3Schema]).exactOptional(),
    lift: z.number().exactOptional(),
  })
  .exactOptional()

const tile = TileClipSchema.exactOptional()

/**
 * The host-only fields (findings read them in the host; the worker ignores them): in the schema so
 * the strict parse takes them, and the request the seed task returns keeps them.
 */
const unmachined = z
  .array(
    z.strictObject({
      itemId: z.string(),
      area: z.number(),
      bounds: z.tuple([Vec2Schema, Vec2Schema]).readonly(),
    }),
  )
  .readonly()
  .exactOptional()
const held = z
  .array(
    z.strictObject({
      itemId: z.string(),
      length: z.number(),
      places: z.array(z.array(z.number()).readonly()).readonly(),
    }),
  )
  .readonly()
  .exactOptional()
const widen = z
  .strictObject({
    kept: z
      .array(z.strictObject({ kind: z.enum(['item', 'operation', 'aid']), id: z.string() }))
      .readonly(),
  })
  .exactOptional()
/** Every kind's request beside its `kind` and `inputs`. */
const levels = z.literal(true).exactOptional()
const common = { wcs, tile, unmachined, held, widen, levels }

// strict objects throughout (hardening DF1083): a key the types do not know fails the parse
const SingleRequestSchema = exactSchema<SingleRequest>()(
  z.discriminatedUnion('kind', [
    // PW6: a facing with a floor pass holds two (the facing, then its floor level)
    z.strictObject({
      kind: z.literal('facing'),
      inputs: z.array(FacingInputSchema).min(1).max(2).readonly(),
      ...common,
    }),
    z.strictObject({ kind: z.literal('pocket'), inputs: one(PocketInputSchema), ...common }),
    z.strictObject({
      kind: z.literal('drilling'),
      inputs: z.array(DrillingInputSchema).min(1).readonly(),
      ...common,
    }),
    z.strictObject({ kind: z.literal('profile'), inputs: one(ProfileInputSchema), ...common }),
    z.strictObject({
      kind: z.literal('regionPocket'),
      // a partly cleared pocket's two parts, and (PW6) its floor pass after them; DF280: a sloped
      // floor's clearing, one input per level down the slope
      inputs: z.array(RegionPocketInputSchema).min(1).max(1000).readonly(),
      ...common,
    }),
    z.strictObject({
      kind: z.literal('regionProfile'),
      inputs: one(RegionProfileInputSchema),
      ...common,
    }),
    z.strictObject({
      kind: z.literal('chamfer'),
      inputs: z.array(ChamferInputSchema).min(1).readonly(),
      ...common,
    }),
    z.strictObject({
      kind: z.literal('edgeChamfer'),
      inputs: one(EdgeChamferInputSchema),
      ...common,
    }),
    z.strictObject({ kind: z.literal('mark'), inputs: one(MarkInputSchema), ...common }),
    // DF147 SL4: a one-sided chamfer's rings, one Line each
    z.strictObject({
      kind: z.literal('line'),
      inputs: z.array(LineInputSchema).min(1).readonly(),
      ...common,
    }),
    z.strictObject({ kind: z.literal('decor'), inputs: one(DecorInputSchema), ...common }),
  ]),
)

export const GeneratorRequestSchema = exactSchema<GeneratorRequest>()(
  z.union([
    SingleRequestSchema,
    z
      .strictObject({
        kind: z.literal('group'),
        parts: z.array(SingleRequestSchema).min(1).readonly(),
        operationIds: z.array(z.string()).readonly(),
        unmachined,
        held,
        tile,
        order: z.literal('nearest').exactOptional(),
      })
      .refine((g) => g.parts.length === g.operationIds.length, {
        message: 'one operation id per part',
      }),
  ]),
)

/** The 2D port of the worker, loaded on first use; the region generators need it. */
export type PortSource = () => AppResult<Region2dPort>

const noPort: PortSource = () =>
  fail('internal.unexpected', 'no 2D port for a region generator', { where: 'generateRequest' })

/**
 * The toolpath of one plan operation in the setup's WCS; `steps` per level/pass, and per hole
 * for drilling.
 */
export function generateRequest(
  request: GeneratorRequest,
  steps: Steps = noSteps,
  region2d: PortSource = noPort,
): AppResult<Toolpath> {
  return generateOn(request, steps, region2d, {})
}

/** What feed by engagement knows of the stock beyond the request. */
interface StockFacts {
  /** Tiling: the range of the tool centre the toolpath is cut to afterwards (WCS). */
  readonly within?: AxisRange
}

function generateOn(
  request: GeneratorRequest,
  steps: Steps,
  region2d: PortSource,
  facts: StockFacts,
): AppResult<Toolpath> {
  const tile = request.tile
  if (tile !== undefined) {
    // tiling: generated whole, then clipped to the tile (the parts of a group are not clipped)
    const { tile: _tile, ...whole0 } = request
    const first = request.kind === 'group' ? request.parts[0] : request
    // DF1359: touch spots go whole to one tile
    const touch = first?.kind === 'decor' && first.inputs[0]?.strategy.spotMotion === 'touch'
    const mode = touch ? 'spots' : clipModeOf(first?.kind ?? 'profile')
    const input = first?.inputs[0]
    const radius = (input?.tool.diameter ?? 0) / 2
    const [lo, hi] = clipRange(tile, mode, radius)
    const whole = generateOn(whole0 as GeneratorRequest, steps, region2d, {
      ...facts,
      within: { axis: tile.axis, lo, hi },
    })
    const entry = unraisedFeed(request)
    const surface = input === undefined ? undefined : reachSurface(toolProfile(input.tool))
    const decorated =
      first?.kind === 'decor' && !['slope', 'brush'].includes(first.inputs[0]!.strategy.pattern)
        ? { decorated: first.inputs[0]!.operation.surface }
        : {}
    // DF987: the clip's own re-entries may stand beside the stock too
    return whole.map((t) => ({
      ...clearOfStock(
        request,
        clipToolpath(t, tile, mode, input?.maxFeedRate, radius, input?.planner, entry, surface),
      ),
      ...decorated,
    }))
  }
  if (request.kind === 'group') return generateGroup(request, steps, region2d, facts)
  const tp = generateLocal(request, steps, region2d, facts)
  const turn = request.wcs
  return tp.map((t) =>
    clearOfStock(
      request,
      turn === undefined
        ? t
        : turnToolpath(t, turn, request.inputs[0]?.maxFeedRate, request.inputs[0]?.planner),
    ),
  )
}

/**
 * DF987: no rapid descent within 1 mm sideways of the stock's side, whichever generator made it
 * (`besideStock`): those go down at the request's plunge feed (the lowest of its inputs'). `tp` is
 * in the setup's WCS; a tilted setup's stock has no upright sides here. DF1157: in a trusted setup
 * the fed descents clear of the stock go at rapid (`freeDescents`), DF1158: those nearer to its
 * side 1 mm clear of it.
 * Doc: docs/modes/safe-links.md#beside-the-stock-df987
 */
function clearOfStock(request: GeneratorRequest, tp: Toolpath): Toolpath {
  const parts = request.kind === 'group' ? request.parts : [request]
  const first = parts[0]
  const inputs = parts.flatMap((p) => p.inputs as readonly MillingInput[])
  const input = inputs[0]
  if (first === undefined || input === undefined) return tp
  if (inputs.some((i) => (i.operation as { plane?: unknown }).plane !== undefined)) return tp
  const { wcs } = first
  const corner = (p: Vec2): Vec2 => (wcs === undefined ? p : toWcs(p, wcs))
  const a = corner([0, 0])
  const b = corner([input.stock.length, input.stock.width])
  const rect = {
    x0: Math.min(a[0], b[0]),
    y0: Math.min(a[1], b[1]),
    x1: Math.max(a[0], b[0]),
    y1: Math.max(a[1], b[1]),
  }
  const top = -zeroZ(wcs?.zero)
  const shifted = (p: Vec2): Vec2 => [p[0] - (wcs?.zero?.[0] ?? 0), p[1] - (wcs?.zero?.[1] ?? 0)]
  const beside = besideStock(
    tp.passes,
    input.tool,
    { rect, top },
    Math.min(...inputs.map((i) => i.cutting.plungeRate)),
  )
  const passes =
    input.trustSetup === true
      ? freeDescents(
          beside,
          input.tool,
          { rect, top, bottom: top - input.stock.thickness },
          input.trustBeside === undefined
            ? undefined
            : {
                // as a side pass goes in
                feed: Math.min(...inputs.map((i) => entryFeed(i.cutting))),
                // the setup's frame has no moved zero, the toolpath has
                blocked: input.trustBeside.map(([lo, hi]) => [shifted(lo), shifted(hi)] as const),
              },
        )
      : beside
  return passes === tp.passes
    ? tp
    : { ...tp, passes: [...passes], stats: toolpathStats(passes, input.maxFeedRate, input.planner) }
}

/**
 * A clone group's toolpath (DF146): each part in the setup's WCS, in turn, joined; stats over
 * all of them. Each pass names its instance's design operation (position comments, P-E).
 */
function generateGroup(
  request: GroupRequest,
  steps: Steps,
  region2d: PortSource,
  facts: StockFacts,
): AppResult<Toolpath> {
  const made: { tp: Toolpath; operationId: string | undefined }[] = []
  for (const [i, part] of request.parts.entries()) {
    const total = request.parts.length
    const step = steps.step({ done: i, total, label: `instance ${i + 1}/${total}` })
    if (step.isErr()) return Err(step.unwrapErr())
    const tp = generateOn(part, steps, region2d, facts)
    if (tp.isErr()) return Err(tp.unwrapErr().withContext('generateRequest', { instance: i }))
    made.push({ tp: tp.unwrap(), operationId: request.operationIds[i] })
  }
  const first = made[0]?.tp
  const ordered = request.order === 'nearest' ? nearestOrder(made, (m) => m.tp) : made
  const passes: Pass[] = ordered.flatMap(({ tp, operationId }) =>
    tp.passes.map((p) => (operationId === undefined ? p : { ...p, operationId })),
  )
  if (first === undefined)
    return fail('internal.unexpected', 'a clone group without parts', { where: 'generateRequest' })
  const sharp = made.flatMap((m) => m.tp.sharp ?? [])
  const cutEdges = made.flatMap((m) => m.tp.cutEdges ?? [])
  // DF1161: a clone cut by rings throughout is said, whichever it is
  const rings = made.find((m) => m.tp.adaptiveUnused === true)?.tp
  return Ok({
    ...first,
    ...(sharp.length === 0 ? {} : { sharp }),
    ...(cutEdges.length === 0 ? {} : { cutEdges }),
    ...(rings?.adaptiveFallbacks === undefined
      ? {}
      : { adaptiveFallbacks: rings.adaptiveFallbacks, adaptiveUnused: true as const }),
    passes,
    stats: toolpathStats(
      passes,
      request.parts[0]?.inputs[0]?.maxFeedRate,
      request.parts[0]?.inputs[0]?.planner,
    ),
  })
}

/** Where a toolpath starts and ends in XY: its first and last moves' positions (a drill: its spot). */
function travelEnds(tp: Toolpath): { start: Vec2; end: Vec2 } | undefined {
  const at = (m: Move): Vec2 => (m.kind === 'drill' ? m.at : [m.to[0], m.to[1]])
  const moves = tp.passes.flatMap((p) => p.moves)
  const a = moves[0]
  const b = moves.at(-1)
  return a === undefined || b === undefined ? undefined : { start: at(a), end: at(b) }
}

/**
 * EB3: `items` in nearest-neighbour order of their toolpaths' start points: from the WCS origin,
 * each next the one starting nearest where the last ended (ties: the earlier); an item without
 * moves keeps its turn at the end.
 */
export function nearestOrder<T>(items: readonly T[], toolpath: (x: T) => Toolpath): T[] {
  const ends = items.map((x) => travelEnds(toolpath(x)))
  const left = items.map((_, i) => i).filter((i) => ends[i] !== undefined)
  const out: T[] = []
  let at: Vec2 = [0, 0]
  while (left.length > 0) {
    let best = 0
    let bestD = Infinity
    left.forEach((i, k) => {
      const s = ends[i]!.start
      const d = Math.hypot(s[0] - at[0], s[1] - at[1])
      if (d < bestD - 1e-9) {
        bestD = d
        best = k
      }
    })
    const i = left.splice(best, 1)[0]!
    out.push(items[i]!)
    at = ends[i]!.end
  }
  return [...out, ...items.filter((_, i) => ends[i] === undefined)]
}

/**
 * The toolpaths of one request's inputs as one (each starts and ends at clearance), its
 * spindle speed the first's; stats over all of them.
 */
function joinedParts(
  parts: readonly Toolpath[],
  input: Pick<GeneratorInput<unknown, unknown>, 'maxFeedRate' | 'planner'>,
): Toolpath {
  const first = parts[0]!
  if (parts.length === 1) return first
  const passes = parts.flatMap((t) => t.passes)
  return { ...first, passes, stats: toolpathStats(passes, input.maxFeedRate, input.planner) }
}

/** The toolpath in the face frame (generators are top-down), fed by engagement (DF165). */
function generateLocal(
  request: SingleRequest,
  steps: Steps,
  region2d: PortSource,
  facts: StockFacts,
): AppResult<Toolpath> {
  return generateFaceFrame(request, steps, region2d).map((tp) => byEngagement(request, tp, facts))
}

/** The lowest feed rate DF165 may raise in the request; undefined: it raises none. */
function unraisedFeed(request: GeneratorRequest): number | undefined {
  if (request.kind === 'group') {
    const feeds = request.parts.flatMap((p) => unraisedFeed(p) ?? [])
    return feeds.length === 0 ? undefined : Math.min(...feeds)
  }
  if (!ENGAGEMENT_KINDS.has(request.kind)) return undefined
  const feeds = (request.inputs as readonly MillingInput[]).flatMap((i) =>
    i.cutting.engagementFeed === undefined ? [] : [i.cutting.feedRate],
  )
  return feeds.length === 0 ? undefined : Math.min(...feeds)
}

type MillingInput = GeneratorInput<unknown, unknown> & { readonly operation: object }

/**
 * DF165: the toolpath's cutting moves fed by their measured engagement, when the request's
 * inputs carry a rating (`CuttingParams.engagementFeed`). Each input's passes (in order, as the
 * joins put them) take its rating: rough, through and floor passes `rated`, a profile's finishing passes
 * `finishRated` (a pocket's walls are DF241's). The stats are recomputed.
 * Doc: docs/architecture/feeds-speeds.md#feed-by-engagement-hardening-df165
 */
function byEngagement(request: SingleRequest, tp: Toolpath, facts: StockFacts): Toolpath {
  const { within } = facts
  if (!ENGAGEMENT_KINDS.has(request.kind)) return tp
  const inputs = request.inputs as readonly MillingInput[]
  if (!inputs.some((i) => i.cutting.engagementFeed !== undefined)) return tp
  const first = inputs[0]!
  const profile = request.kind === 'profile' || request.kind === 'regionProfile'
  // the input each pass came from (a joined request's parts, `OWNERS`), else the first
  const owners = OWNERS.get(tp)
  const ratings = tp.passes.map((p, i): PassRating | undefined => {
    const rating = inputs[owners?.[i] ?? 0]?.cutting.engagementFeed
    if (rating === undefined) return undefined
    const rated =
      p.kind === 'finish'
        ? profile
          ? rating.finishRated
          : undefined
        : p.kind === 'rough' || p.kind === 'through' || p.kind === 'floor'
          ? rating.rated
          : undefined
    return rated === undefined ? undefined : { rated }
  })
  const onPlane = inputs.some((i) => (i.operation as { plane?: unknown }).plane !== undefined)
  const max = first.maxFeedRate
  const passes = engagementFeeds(tp.passes, ratings, {
    tool: first.tool,
    ...(onPlane ? {} : { stock: first.stock }),
    ...(within === undefined ? {} : { within: faceRange(within, request.wcs) }),
    ...(max === undefined ? {} : { maxFeed: Math.min(max[0], max[1]) }),
  })
  return { ...tp, passes, stats: toolpathStats(passes, first.maxFeedRate, first.planner) }
}

/** A WCS range of the tool centre in the face frame (quarter turns and shifts only). */
function faceRange(r: AxisRange, wcs: SetupWcs | undefined): AxisRange {
  if (wcs === undefined) return r
  const axis = faceAxisOf(r.axis === 0 ? 'x' : 'y', wcs.rotation) === 'x' ? 0 : 1
  const at = (v: number) => fromWcs(r.axis === 0 ? [v, 0] : [0, v], wcs)[axis]
  const [a, b] = [at(r.lo), at(r.hi)]
  return { axis, lo: Math.min(a, b), hi: Math.max(a, b) }
}

/** DF165: a joined toolpath's input index per pass (facing with its floor, region pocket parts). */
const OWNERS = new WeakMap<Toolpath, readonly number[]>()

/** DF1151: a toolpath without the retract that ends it: the next one goes on from there. */
function withoutRetract(tp: Toolpath): Toolpath {
  const end = tp.passes.at(-1)!
  const fed = end.moves.findLastIndex((m) => m.kind !== 'rapid')
  return {
    ...tp,
    passes: [...tp.passes.slice(0, -1), { ...end, moves: end.moves.slice(0, fed + 1) }],
  }
}

/** `joinedParts`, remembering each pass's input (`OWNERS`). */
function joinedOwned(
  parts: readonly { readonly tp: Toolpath; readonly input: number }[],
  input: Pick<GeneratorInput<unknown, unknown>, 'maxFeedRate' | 'planner'>,
): Toolpath {
  const tp = joinedParts(
    parts.map((p) => p.tp),
    input,
  )
  OWNERS.set(
    tp,
    parts.flatMap((p) => p.tp.passes.map(() => p.input)),
  )
  return tp
}

const ENGAGEMENT_KINDS: ReadonlySet<SingleRequest['kind']> = new Set([
  'facing',
  'pocket',
  'profile',
  'regionPocket',
  'regionProfile',
])

/** The toolpath in the face frame as the generators make it. */
function generateFaceFrame(
  request: SingleRequest,
  steps: Steps,
  region2d: PortSource,
): AppResult<Toolpath> {
  switch (request.kind) {
    case 'facing': {
      // DF145: a region facing needs the 2D port; a whole-face one keeps its rows; PW6: its
      // floor pass (a second input) joined after it
      const parts: { tp: Toolpath; input: number }[] = []
      for (const [i, input] of request.inputs.entries()) {
        const tp =
          input.cover !== undefined
            ? generateCover(input, input.cover, region2d, steps)
            : input.operation.region === undefined
              ? generateFacing(input, steps)
              : region2d().andThen((port) => generateRegionFacing(input, port, steps))
        if (tp.isErr()) return tp
        parts.push({ tp: tp.unwrap(), input: i })
      }
      return Ok(joinedOwned(parts, request.inputs[0]!))
    }
    case 'pocket':
      return generatePocket(request.inputs[0]!, steps)
    case 'profile':
      return generateProfile(request.inputs[0]!, steps)
    case 'drilling':
      return joined(request.inputs, generateDrilling, 'hole', steps)
    case 'chamfer':
      return joined(request.inputs, generateChamfer, 'chamfer', steps)
    case 'mark':
      return generateMark(request.inputs[0]!, steps)
    case 'line':
      // DF147 SL4: a one-sided chamfer's rings, joined
      return request.inputs.length === 1
        ? generateLine(request.inputs[0]!, steps)
        : joined(request.inputs, generateLine, 'chamfer', steps)
    case 'edgeChamfer': {
      const input = request.inputs[0]!
      return region2d().andThen((port) => generateEdgeChamfer(input, port, steps))
    }
    case 'regionPocket':
      return region2d().andThen((port) => {
        // a partly cleared pocket (DF61 follow-up): the uncovered part above the cleared level,
        // then the whole region below it, as one toolpath
        const parts: { tp: Toolpath; input: number }[] = []
        // SE-c: where the walls' ring after side passes must cut (they cut their level whole)
        let keep: Region | undefined
        // SE-d: the clearing before cut its walls itself
        let walls = false
        // DF1151: where the side passes before stopped, while nothing has moved since
        let track: SideTrack | undefined
        // DF1162: likewise for the levels cleared by rings
        const joining =
          request.levels === true ? LevelJoins.of(port, request.inputs[0]!) : undefined
        if (joining?.isErr() === true) return Err(joining.unwrapErr())
        const joins = joining?.unwrap()
        for (const [i, input] of request.inputs.entries()) {
          // DF280 slice 2: an input over air only cuts nothing
          if (input.operation.air === true) continue
          // FP6: a covering pattern beside what stands
          if (input.cover !== undefined) {
            const tp = generateCover(input, input.cover, () => Ok(port), steps)
            if (tp.isErr()) return tp
            parts.push({ tp: tp.unwrap(), input: i })
            continue
          }
          if (walls && input.operation.afterSide === true) {
            walls = false
            continue
          }
          const after = afterSide(input, keep, port)
          if (after.isErr()) return Err(after.unwrapErr())
          const made: AppResult<SideClearingResult> =
            input.operation.side === undefined
              ? generateRegionPocket(after.unwrap(), port, steps).map((tp) => ({ toolpaths: [tp] }))
              : generateSideClearing(input, input.operation.side, port, steps, track)
          if (made.isErr()) return Err(made.unwrapErr())
          const { toolpaths, joined } = made.unwrap()
          for (const cut of toolpaths) {
            const kept = joins?.next(cut, input)
            if (kept?.isErr() === true) return Err(kept.unwrapErr())
            const { tp, on } = kept?.unwrap() ?? { tp: cut, on: false }
            if (on || joined?.has(cut) === true) {
              const last = parts.findLastIndex((p) => p.tp.passes.length > 0)
              parts[last] = { ...parts[last]!, tp: withoutRetract(parts[last]!.tp) }
            }
            parts.push({ tp, input: i })
          }
          if (toolpaths.some((tp) => tp.passes.length > 0)) track = made.unwrap().track
          keep = made.unwrap().keep
          walls = made.unwrap().walls === true
        }
        return Ok(
          parts.length === 0
            ? toolpath(request.inputs[0]!, [])
            : joinedOwned(parts, request.inputs[0]!),
        )
      })
    case 'regionProfile': {
      const input = request.inputs[0]!
      return region2d().andThen((port) => generateRegionProfile(input, port, steps))
    }
    case 'decor':
      return generateDecor(request.inputs[0]!, steps)
  }
}

/**
 * One toolpath per hole (or chamfer), joined: passes concatenated (each starts and ends at
 * clearance), stats recomputed over all of them.
 */
function joined<
  I extends GeneratorInput<{ readonly id: string }, unknown, { spindleSpeed: number }>,
>(
  inputs: readonly I[],
  generate: (input: I, steps: Steps) => AppResult<Toolpath>,
  what: 'hole' | 'chamfer',
  steps: Steps,
): AppResult<Toolpath> {
  const first = inputs[0]
  if (first === undefined)
    return fail('internal.unexpected', `request without a ${what}`, { where: 'generateRequest' })
  const passes: Pass[] = []
  for (const [i, input] of inputs.entries()) {
    const step = steps.step({
      done: i,
      total: inputs.length,
      label: `${what} ${i + 1}/${inputs.length}`,
    })
    if (step.isErr()) return Err(step.unwrapErr())
    const tp = generate(input, steps)
    if (tp.isErr()) return Err(tp.unwrapErr().withContext('generateRequest', { [what]: i }))
    // each pass names its hole or chamfer (clone position comments, plan-v0.4.md P-E)
    passes.push(...tp.unwrap().passes.map((p) => ({ ...p, operationId: input.operation.id })))
  }
  return Ok({
    planOperationId: first.planOperationId,
    tool: first.tool.id,
    spindleSpeed: first.cutting.spindleSpeed,
    passes,
    stats: toolpathStats(passes, first.maxFeedRate, first.planner),
  })
}
