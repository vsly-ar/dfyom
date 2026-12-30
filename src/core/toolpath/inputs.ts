/**
 * Plan operation → generator inputs: maps a `PlanOperationInput` (models: Part, Stock, Tool,
 * Option<Machine>, ResolvedFeeds) to the plain `GeneratorInput`s of task 2.10, through the plan
 * operation's derived passes and the pass-type registry (Plan workbench PW2). Runs in the host;
 * only its plain output crosses to the worker.
 * Doc: docs/architecture/workers.md#plan-operation-to-generator-input
 */
import { withToolSlot } from '../geometry/line-profile'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import { cutValue } from '../design/cut-size'
import { cutOperationGeometry, toGeometryInput } from '../design/geometry-input'
import { localStock } from '../geometry/face'
import type { Region2dPort } from '../geometry/2d/port'
import { keepable, trapCount } from '../geometry/2d/traps'
import {
  isLoopChamfer,
  isWallChamfer,
  type OperationGeometry,
  type StockGeometry,
} from '../geometry/model'
import { withHoldsOf } from '../geometry/tab-scrap'
import { withTabLift, type MaterialBand } from '../geometry/through-depth'
import type { Tool } from '../library/tool'
import { Rational } from '../quantity/rational'
import type { PlanOperationInput } from '../plan/inputs'
import { derivePasses } from '../plan/passes/derive'
import type { DerivedPass } from '../plan/passes/model'
import { generatorOf } from '../plan/passes/registry'
import { edgeBreakCornerOf, edgeBreakOf } from '../plan/clone-groups'
import type { OperationKind } from '../design/part.dto'
import type { AxisRates, ToolpathTool } from './model'
import type { FacingRows } from './facing'
import type { GeneratorRequest, SingleRequest } from './request'
import { WHERE, type RequestContext } from './requests/context'
import { resolveSetupFrame } from './setup-frame'
import { simulateTilt } from './simulate'
import { tiltedTargets } from './tilt'
import { machinePlanner } from './motion-time'
import { frameWaste } from './requests/waste'
import { partFace } from '../design/workpiece'

/**
 * The plan's tool copy in canonical mm/degrees; corner radius 0 flat, RE bull nose, D/2 ball, the
 * ball's radius of a tapered ball end mill.
 */
export function toolpathTool(tool: Tool, id: string): ToolpathTool {
  const D = tool.diameter.canonical
  const cornerRadius =
    tool.type === 'ballEndMill'
      ? D / 2
      : tool.type === 'bullNoseEndMill'
        ? tool.cornerRadius.mapOr(0, (q) => q.canonical)
        : tool.type === 'taperedBallEndMill'
          ? tool.tipDiameterMm / 2
          : 0
  return {
    id,
    type: tool.type,
    diameter: D,
    cornerRadius,
    fluteLength: tool.fluteLength.canonical,
    ...(tool.type === 'drill' && tool.pointAngle.isSome()
      ? { pointAngle: tool.pointAngle.unwrap().canonical }
      : {}),
    ...(tool.type === 'chamferMill' && tool.angle.isSome()
      ? { angle: tool.angle.unwrap().canonical, tipDiameter: tool.tipDiameterMm }
      : {}),
    ...(tool.type === 'taperedBallEndMill' && tool.taperAngle.isSome()
      ? { tipDiameter: tool.tipDiameterMm, taperAngle: tool.taperAngle.unwrap().canonical }
      : {}),
    // EB6: the pilot and the concave radius
    ...(tool.type === 'cornerRoundingMill' && tool.cornerRadius.isSome()
      ? { tipDiameter: tool.tipDiameterMm, roundRadius: tool.cornerRadius.unwrap().canonical }
      : {}),
  }
}

interface GeometryById {
  readonly stock: StockGeometry
  readonly byId: ReadonlyMap<string, OperationGeometry>
}
const geometryMemo = new WeakMap<
  PlanOperationInput['part'],
  WeakMap<PlanOperationInput['stock'], Map<Region2dPort | undefined, AppResult<GeometryById>>>
>()

/**
 * The part's operation geometry by id, mapped once per (part, stock, port): the inputs of one
 * plan share the plan's part and stock models (immutable), and mapping the whole part per plan
 * operation made generating a plan quadratic in operations (hardening P4,
 * docs/research/s6-clone-budgets.md#follow-up-p4).
 */
function partGeometry(input: PlanOperationInput, region2d?: Region2dPort): AppResult<GeometryById> {
  let byStock = geometryMemo.get(input.part)
  if (byStock === undefined) geometryMemo.set(input.part, (byStock = new WeakMap()))
  let byPort = byStock.get(input.stock)
  if (byPort === undefined) byStock.set(input.stock, (byPort = new Map()))
  let r = byPort.get(region2d)
  if (r === undefined) {
    const before = trapCount(region2d)
    r = toGeometryInput(input.part, input.stock, region2d).map((g): GeometryById => ({
      stock: g.stock,
      byId: new Map(g.operations.map((o) => [o.id, o])),
    }))
    // DF630: never a trap's error (shapes.md#traps-of-the-library)
    if (keepable(region2d, before)) byPort.set(region2d, r)
  }
  return r
}

const cutMemo = new WeakMap<
  PlanOperationInput['part'],
  Map<string, { stock: unknown; port: unknown; r: AppResult<OperationGeometry | undefined> }>
>()

/**
 * FR1: design operation `id` as its toolpath cuts it (`cutOperationGeometry`: written limits'
 * middle and the plan operation's size adjustment), undefined when that is its nominal geometry;
 * once per (part, stock, port, operation, adjustment). Doc: docs/modes/fits.md#model
 */
function cutGeometry(
  input: PlanOperationInput,
  region2d: Region2dPort | undefined,
  id: string,
): AppResult<OperationGeometry | undefined> {
  const adjustment = input.sizeAdjustment ?? Rational.ZERO
  let byPart = cutMemo.get(input.part)
  if (byPart === undefined) cutMemo.set(input.part, (byPart = new Map()))
  const key = `${id}\0${adjustment.toString()}`
  const hit = byPart.get(key)
  if (hit !== undefined && hit.stock === input.stock && hit.port === region2d) return hit.r
  const before = trapCount(region2d)
  const r = cutOperationGeometry(input.part, input.stock, region2d, id, adjustment)
  // DF630: never a trap's error (shapes.md#traps-of-the-library)
  if (keepable(region2d, before)) byPart.set(key, { stock: input.stock, port: region2d, r })
  return r
}

/**
 * FR2: a helical bore's cut diameter (mm): the middle of its written limits plus the plan
 * operation's size adjustment; undefined when that is its nominal (a drill cycle, no written
 * asymmetric tolerance and no adjustment: inputs unchanged). A cut size ≤ the nominal's zero is
 * refused as a pocket's (`plan.check` cutSize). Doc: docs/modes/fits.md#bores-fr2
 */
function boreDiameter(
  input: PlanOperationInput,
  op: PlanOperationInput['operations'][number],
): AppResult<number | undefined> {
  if (op.kind !== 'drilling' || input.strategy.kind !== 'drilling') return Ok(undefined)
  if (input.strategy.cycle !== 'helix') return Ok(undefined)
  const adjustment = input.sizeAdjustment ?? Rational.ZERO
  const cut = cutValue(op.diameter, adjustment)
  if (cut.compare(op.diameter.exact) === 0) return Ok(undefined)
  if (cut.num <= 0n)
    return fail('plan.check', 'the size adjustment leaves no size to cut', {
      issues: [
        {
          path: ['strategy', 'sizeAdjustment'],
          rule: 'cutSize',
          message: 'the size adjustment leaves no size to cut',
          params: { nominal: op.diameter.canonical, cut: cut.toNumber() },
        },
      ],
      where: WHERE,
      data: { planOperationId: input.planOperationId, operation: op.id },
    })
  return Ok(cut.toNumber())
}

/**
 * A facing's row geometry (DF176): what its span along and across the rows depends on, for the
 * travel hint of the export and of Plan's span check (DF255); none for other kinds.
 */
export function facingRows(input: PlanOperationInput): { facing?: FacingRows } {
  const s = input.strategy
  if (s.kind !== 'facing') return {}
  const t = toolpathTool(input.tool, input.toolSnapshotId)
  const flatRadius = t.diameter / 2 - t.cornerRadius
  const stepover = input.feeds.fields.stepover
  if (flatRadius <= 0 || stepover.isNone()) return {}
  return {
    facing: {
      overshoot: s.overshoot,
      flatRadius,
      step: Math.min(stepover.unwrap().value, 2 * flatRadius),
    },
  }
}

/** Kinds whose generators cut one operation per request (DF146: a clone group is split). */
export const SINGLE_KINDS: ReadonlySet<OperationKind> = new Set([
  'facing',
  'pocket',
  'profile',
  'line',
])

/**
 * A clone group of a kind cut one operation at a time (DF146): one request per instance, in
 * path order (design order), each with its own material and roughing rest
 * (`PlanOperationInput.instances`).
 */
function groupRequest(
  input: PlanOperationInput,
  region2d: Region2dPort | undefined,
): AppResult<GeneratorRequest> {
  const { material: _m, restAfter: _r, roughingFloor: _f, instances, ...shared } = input
  const parts: SingleRequest[] = []
  const operationIds: string[] = []
  for (const op of input.operations) {
    const one = toGeneratorInputs(
      { ...shared, ...instances?.get(op.id), operations: [op] },
      region2d,
    )
    if (one.isErr()) return Err(one.unwrapErr())
    const r = one.unwrap()
    // FR6: an instance of a profile of several outlines is a group of its outlines
    const own = r.kind === 'group' ? r.parts : [r]
    parts.push(...own)
    operationIds.push(...own.map(() => op.id))
  }
  const unmachined = parts.flatMap((p) => p.unmachined ?? [])
  const held = parts.flatMap((p) => p.held ?? [])
  // EB3: an edge break's chamfers (EB3c: its corner pockets) in shortest-travel order
  // (nearest-neighbour start points)
  const ownerOf = (o: (typeof input.operations)[number]) => edgeBreakOf(o) ?? edgeBreakCornerOf(o)
  const owner = ownerOf(input.operations[0]!)
  const nearest = owner !== undefined && input.operations.every((o) => ownerOf(o) === owner)
  return Ok({
    kind: 'group',
    parts,
    operationIds,
    ...(nearest ? { order: 'nearest' as const } : {}),
    ...(unmachined.length === 0 ? {} : { unmachined }),
    ...(held.length === 0 ? {} : { held }),
  })
}

/**
 * The generator request of one plan operation: one input, except drilling and chamfers (one per
 * hole or chamfer, nearest-neighbour order); a clone group of another kind is a `group` of one
 * request per instance (DF146). Mapper bugs are `internal.unexpected`.
 */
export function toGeneratorInputs(
  input: PlanOperationInput,
  region2d?: Region2dPort,
): AppResult<GeneratorRequest> {
  const clip = input.tileClip
  if (clip === undefined) return requestOf(input, region2d)
  // tiling (docs/modes/tiling.md): the whole operation, clipped to the tile in the worker
  const { tileClip: _clip, ...rest } = input
  return requestOf({ ...rest, tiled: true }, region2d).map((r) => ({ ...r, tile: clip }))
}

/**
 * The design operations of the plan operation as the generators read them (face frame, through
 * depths applied), in its order; an aid's own geometry instead (a registration hole, S14).
 */
function targetGeometry(
  input: PlanOperationInput,
  byId: ReadonlyMap<string, OperationGeometry>,
  region2d: Region2dPort | undefined,
): AppResult<OperationGeometry[]> {
  const id = input.planOperationId
  const ops: OperationGeometry[] = []
  // alignment aids (S14) carry their own geometry: a registration hole is a through drilling
  // on the stock face, a witness mark has its own generator (`markRequest`)
  const aid = input.aid
  if (aid?.kind === 'hole')
    ops.push({
      kind: 'drilling',
      id: input.operations[0]?.id ?? id,
      onZ: 0,
      center: aid.center,
      diameter: aid.diameter,
      bottom: { kind: 'through' },
    })
  for (const op of aid === undefined ? input.operations : []) {
    // FR1: a pocket or profile at its cut size (absent: the nominal, inputs unchanged)
    const cut =
      op.kind === 'pocket' || op.kind === 'profile'
        ? cutGeometry(input, region2d, op.id)
        : Ok(undefined)
    if (cut.isErr()) return Err(cut.unwrapErr())
    const design = byId.get(op.id)
    const sized = cut.unwrap()
    const nominal =
      sized?.kind === 'profile' && design?.kind === 'profile'
        ? withHoldsOf(sized, design)
        : (sized ?? design)
    // FR2: a helical bore at its cut size (docs/modes/fits.md#bores-fr2); a drill decides its own
    const bore = nominal?.kind === 'drilling' ? boreDiameter(input, op) : Ok(undefined)
    if (bore.isErr()) return Err(bore.unwrapErr())
    const g =
      nominal?.kind === 'drilling' && bore.unwrap() !== undefined
        ? { ...nominal, diameter: bore.unwrap()! }
        : nominal
    // DF1198 LC4: a Line held by tabs is cut as the profile along it, as wide as the tool
    const kind = g?.kind === 'profile' && g.line === true ? 'line' : g?.kind
    if (g === undefined || kind !== input.kind)
      return fail('internal.unexpected', `operation ${op.id} is not a ${input.kind} of the part`, {
        where: WHERE,
        data: { planOperationId: id },
      })
    // one approach direction per setup (E1); a plan-only edit of `on` may break it until a rebuild
    const direction = g.direction ?? '+z'
    // SM-10c: an operation on a user plane belongs to that plane's tilted setup only
    if ((g.plane?.id ?? undefined) !== input.setup.tilt?.plane.id)
      return fail(
        'plan.setup',
        `${op.id} is ${g.plane === undefined ? 'on an axis face' : `on ${g.plane.id}`} but its setup machines ${input.setup.tilt === undefined ? 'an axis face' : input.setup.tilt.plane.id}`,
        {
          issues: [
            {
              path: ['operations', op.id, 'on'],
              rule: 'setupPlane',
              message: 'the operation is not on the plane its setup machines',
              params: {
                ...(g.plane === undefined ? {} : { plane: g.plane.id }),
                ...(input.setup.tilt === undefined
                  ? {}
                  : { setupPlane: input.setup.tilt.plane.id }),
              },
            },
          ],
          where: WHERE,
          data: { planOperationId: id, operation: op.id },
        },
      )
    if (direction !== input.setup.direction)
      return fail(
        'plan.setup',
        `${op.id} is on a ${direction} face but its setup machines the ${input.setup.direction} face`,
        {
          issues: [
            {
              path: ['operations', op.id, 'on'],
              rule: 'setupDirection',
              message: 'the operation is not on the face its setup machines',
              params: { direction, setupDirection: input.setup.direction },
            },
          ],
          where: WHERE,
          data: { planOperationId: id, operation: op.id },
        },
      )
    // generators stay top-down: the operation as read in its face frame, without the direction;
    // a through profile (DF50), hole (DF61) or pocket (patterns P4) cuts the material the plan's
    // earlier setups left (the plan's setup order, not the design's default one)
    const { direction: _, ...local } = g
    if (local.kind === 'profile' || local.kind === 'drilling' || local.kind === 'pocket') {
      const { throughDepth: __, ...rest } = local
      const t = input.throughDepths?.get(op.id)
      const own = t === undefined ? rest : { ...rest, throughDepth: t }
      // a skin's top follows both (DF964)
      ops.push(
        own.kind === 'profile'
          ? withTabLift(
              withToolSlot(own, input.tool.diameter.canonical),
              input.tabLifts?.get(op.id),
            )
          : own,
      )
    } else if (local.kind === 'chamfer' && input.recesses !== undefined) {
      // DF709: the walls the plan's order leaves, as its depths and checks read them
      const { recess: __, ...rest } = local
      const recess = input.recesses.get(op.id)
      ops.push(recess === undefined ? rest : { ...rest, recess })
    } else ops.push(local)
  }
  return Ok(ops)
}

/** An operation's design geometry as it is to be cut, in the face frame, `lift` above its Z0. */
export interface CutTargets {
  readonly ops: readonly OperationGeometry[]
  /** A tilted setup's: what its Z values are below the plane's (`TiltedTargets.lift`), else 0. */
  readonly lift: number
}

/**
 * The design geometry `input` is to cut, as its generator is given it (cut sizes, through depths,
 * a tilted setup's frame): what the check of standing material (DF1115) reads the stock against.
 */
export function cutTargets(input: PlanOperationInput, port?: Region2dPort): AppResult<CutTargets> {
  return partGeometry(input, port).andThen(({ byId, stock }) =>
    targetGeometry(input, byId, port).andThen((ops): AppResult<CutTargets> => {
      const tilt = input.setup.tilt
      if (tilt === undefined) return Ok({ ops, lift: 0 })
      return tiltedTargets(ops, tilt, stock, input.planeFaced, input.tiltTruth).map((t) => ({
        ops: t.ops,
        lift: t.lift,
      }))
    }),
  )
}

/** The geometry a pass targets, in the plan operation's order (an aid: the aid's own). */
function targetsOf(pass: DerivedPass, ops: readonly OperationGeometry[]): OperationGeometry[] {
  if (pass.targets.some((t) => t.kind === 'aid')) return [...ops]
  const ids = new Set(pass.targets.map((t) => t.id))
  return ops.filter((o) => ids.has(o.id))
}

/**
 * The request of one plan operation: the generator of its one enabled generating pass (the
 * registry's, by operation kind) over that pass's targets; the passes it carries (`walls`) are
 * cut by the same call. A clone group is split before (`groupRequest`).
 */
function requestOf(
  input: PlanOperationInput,
  region2d?: Region2dPort,
): AppResult<GeneratorRequest> {
  const id = input.planOperationId
  const geometry = partGeometry(input, region2d)
  if (geometry.isErr()) return Err(geometry.unwrapErr().withContext(WHERE, { planOperationId: id }))
  const { byId, stock: partStock } = geometry.unwrap()
  const resolved = targetGeometry(input, byId, region2d)
  if (resolved.isErr()) return Err(resolved.unwrapErr())
  // SM-10c: on a tilted setup, in its frame from the stock top over each region
  const tilt = input.setup.tilt
  const tilted =
    tilt === undefined
      ? undefined
      : tiltedTargets(resolved.unwrap(), tilt, partStock, input.planeFaced, input.tiltTruth)
  if (tilted?.isErr() === true) return Err(tilted.unwrapErr())
  const lifted = tilted?.unwrap()
  const ops = lifted?.ops ?? resolved.unwrap()
  if (
    input.aid === undefined &&
    ops.length > 1 &&
    (SINGLE_KINDS.has(input.kind) ||
      ops.some(
        (o) =>
          o.kind === 'chamfer' &&
          (isLoopChamfer(o) ||
            isWallChamfer(o) ||
            // DF1168: a round mouth cut along its real edges
            (input.strategy.kind === 'chamfer' && input.strategy.alongEdges?.includes(o.id))),
      ))
  )
    return groupRequest(input, region2d)
  const passes = derivePasses(input)
  const kind = input.strategy.kind
  const generating = passes.filter((p) => p.enabled && generatorOf(p, kind) !== undefined)
  const pass = generating[0]
  const generate = pass === undefined ? undefined : generatorOf(pass, kind)
  if (pass === undefined || generate === undefined || generating.length > 1)
    return fail('internal.unexpected', 'a plan operation is generated by exactly one pass', {
      where: WHERE,
      data: { planOperationId: id, passes: generating.map((p) => p.id) },
    })
  // the stock as seen in the setup: face rectangle on X/Y, extent along `n` as the thickness
  // (a tilted setup's: its footprint, from the request's Z0 down to the deepest material)
  const stock: StockGeometry = lifted?.stock ?? localStock(input.setup.direction, partStock)
  // SM-10r: the setup's resolved frame gives the WCS turn (a tilted operation's lift on top)
  const frame = resolveSetupFrame(
    {
      direction: input.setup.direction,
      rotation: input.setup.rotation,
      zero: input.setup.zero,
      ...(tilt === undefined ? {} : { tilt: simulateTilt(tilt) }),
    },
    partStock,
  )
  const wcs =
    lifted === undefined
      ? frame.turn
      : { ...(frame.turn ?? { rotation: 0 as const, size: frame.size }), lift: lifted.lift }
  const tool = toolpathTool(input.tool, pass.tool)
  const machine = input.machine.isSome() ? input.machine.unwrap() : undefined
  const maxFeedRate: AxisRates | undefined =
    machine === undefined
      ? undefined
      : [
          machine.maxFeedRate.x.canonical,
          machine.maxFeedRate.y.canonical,
          machine.maxFeedRate.z.canonical,
        ]
  const planner = machine === undefined ? undefined : machinePlanner(machine)
  // the material earlier cuts left (DF61): milled cuts skip the passes wholly in air
  // (the band only: a pocket's partial coverage is resolved by its generator)
  const band: MaterialBand = {
    ...(input.material?.top === undefined ? {} : { top: input.material.top }),
    // DF246: a recut's as-cut column above the top is air (pocket entries rapid down to it)
    ...(input.material?.top !== undefined && input.material.airDown === true
      ? { airDown: true as const }
      : {}),
    ...(input.material?.bottom === undefined ? {} : { bottom: input.material.bottom }),
  }
  // PF3: a framed part's waste on the top or bottom (not on a tilted setup)
  const waste =
    lifted === undefined
      ? frameWaste(
          // PF6: in a plan of several parts, the operation's own part's frame
          partFace(input.partFrame ?? input.part.frame, input.stock, input.setup.direction),
          input.setup.direction,
          byId.values(),
          partStock,
          // PF6 (DF917): the other parts' frames on the stock, kept out of
          (input.otherFrames ?? []).flatMap((f) => {
            const r = partFace(f, input.stock, input.setup.direction)
            return r === undefined ? [] : [r]
          }),
          region2d,
          input.earlierCuts,
        )
      : undefined
  const ctx: RequestContext = {
    input,
    region2d,
    id,
    targets: targetsOf(pass, ops),
    partOperations: byId,
    ...(waste === undefined ? {} : { waste }),
    stock,
    wcs,
    turned: wcs === undefined ? {} : { wcs },
    tool,
    machine,
    base: {
      planOperationId: id,
      tool,
      heights: {
        // a tilted request's Z0 is `lift` above the plane
        clearanceHeight: input.setup.clearanceHeight - (lifted?.lift ?? 0),
        retractHeight: input.setup.retractHeight,
      },
      stock,
      ...(maxFeedRate === undefined ? {} : { maxFeedRate }),
      ...(planner === undefined ? {} : { planner }),
    },
    band,
    material: Object.keys(band).length === 0 ? {} : { material: band },
  }
  return generate(ctx, pass, passes)
}
