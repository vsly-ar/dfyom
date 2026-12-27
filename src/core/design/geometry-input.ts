/**
 * Design part → geometry input: quantities to canonical float64 mm/degrees, `on` to the
 * operation's `direction` and `onZ` (the z of `on` in its face frame, 0 at the stock face),
 * `on` and expression references to `references` and their surfaces' `dependants` (for
 * construction surfaces and `dfm.surfaceCutAway`). Pure; the geometry types are owned by src/core/geometry/model.ts.
 * Doc: docs/modes/design.md#implementation-task-25, docs/architecture/geometry.md#evaluation-rules
 */
import { tabbedLine } from '../geometry/line-profile'
import { collect, Err, fail, Ok, type AppResult } from '../../shared/result'
import type { ProjectDoc } from '../project/document'
import { lineCutter } from './tool-choice'
import type { Quantity } from '../quantity/quantity'
import type { Rational } from '../quantity/rational'
import { definitionOf, requirePort, shapeChains } from './shape'
import { pathLevelProfile } from './shape-items'
import type { EngravingRecord, ShapeItem } from './shape.dto'
import { resolveEngraving } from './engraving/resolve'
import type {
  Contour,
  LinePathLevels,
  Vec2,
  EdgeBreakEdge,
  OperationGeometry,
  OperationPlane,
  LoopChamferGeometry,
  LoopChamferTab,
  PartGeometryInput,
  ProfileSkin as GeometrySkin,
  StockClip,
  StockCornerPocket,
  StockEdgeCut,
  Shape as ShapeGeometry,
  SurfaceReference,
} from '../geometry/model'
import { isLoopChamfer, OVERSHOOT } from '../geometry/model'
import { HEX_ROUGHING_SHARE } from '../geometry/tool-fit'
import {
  faceToFace,
  localStock,
  oppositeDirection,
  stockFaceDirection,
  type Direction,
  type StockSize,
} from '../geometry/face'
import { numberRegion, orientPath, orientRegion } from '../geometry/2d/place'
import { chainLength, chainPointAt } from '../geometry/2d/measure'
import { regionLoops, reverseLoop, signedArea, type Loop, type Region } from '../geometry/2d/model'
import type { ChamferWall } from '../geometry/wall-chamfer'
import {
  loopChamferRegion,
  profileChain,
  profileLoops,
  profileOutlines,
  shapeOutline,
  type Outline,
  type ProfileGeometry,
} from '../geometry/outline'
import { slotBand } from './floor-start'
import { partIndexOf } from './merged-ids'
import { stockCornerPoint, stockEdgeLeft } from '../geometry/stock-edge'
import { resolveProfileTabs } from '../geometry/tab-hold'
import { withTabHolds } from '../geometry/tab-scrap'
import type { Stock } from '../library/stock'
import type { Region2dPort } from '../geometry/2d/port'
import {
  flatDepth,
  chamferDiameter,
  chamferEdgeKind,
  filletEdge,
  circularEdgeDiameter,
  isBottomChamfer,
  isGeneralShape,
  isInlinePath,
  isStockEdgeId,
  lineDepths,
  type BandEdge,
  type LinePath,
  type NamedPlacement,
  type Operation,
  type Part,
  type Point,
  type Shape,
  roughingOwnerId,
  stockFaceUnder,
  leavesSolid,
} from './operation'
import {
  defaultBeforeStaying,
  skinTopDepth,
  tabLifts,
  throughDepths,
  withThroughDepths,
} from '../geometry/through-depth'
import { chamferHole } from './chamfer-recess'
import { chamferTipLimit } from './chamfer-tip-limit'
import type { ChamferRecess } from '../geometry/chamfer-recess'
import { chamferWalls, recessOf } from '../geometry/chamfer-walls'
import { filletRays } from '../geometry/fillet-rays'
import { placeShape } from './placement'
import { cutShapeOf, type CutShape } from './cut-size'
import { relieved } from './relief-tools'
import { inlineGeometry } from './line-inline'
import { workpiecePart } from './workpiece'
import {
  operationBox,
  operationReferences,
  planeAbove,
  surfaceDependants,
  SurfaceTable,
  type SurfaceEntry,
  ofShapeCells,
} from './surfaces'
import { runsPastStock } from './pattern/layout'
import { shapeCentre } from './anchor'
import { CLONES_ID, EDGE_BREAK_ID, instanceOf, ownerOf, stepOf } from './feature'
import { slopeHinge, userPlaneFrame } from './plane'
import {
  contourRange,
  hingeDistance,
  slopeFloor,
  type SlopeFlip,
  type SlopeFloor,
} from '../geometry/slope'
import { EDGE_LEVEL_TOLERANCE, type EdgeTop } from '../geometry/edge-top'
import { edgeHeight } from './edge-height'
import { maxOf } from '../../shared/long-arrays'

const vec2 = (p: Point) => [p[0].canonical, p[1].canonical] as const

/**
 * A shape's geometry: v0.1 rectangles and circles analytically (inputs byte-identical to v0.2);
 * general shapes (named, rotated) placed through the 2D layer (`placeShape`): the numbered region
 * or path relative to the centre of its placed bounding box (docs/architecture/shapes.md#implementation-k3).
 */
function shapeGeometry(
  s: Shape,
  shapes: Part['shapes'],
  port: Region2dPort | undefined,
  /** FR1: the shape the toolpath cuts instead (`cutShapeOf`), placed where `s` is. */
  cut?: CutShape,
): AppResult<ShapeGeometry> {
  if (isGeneralShape(s)) {
    const p = requirePort(port, 'toGeometryInput')
    if (p.isErr()) return p
    const r = placeShape(p.unwrap(), s, shapes, cut)
    if (r.isErr()) return Err(r.unwrapErr())
    const { outline, centre } = r.unwrap()
    // a single-line text: only a Line takes it, one path per stroke (`textPaths`)
    if (outline.kind === 'paths')
      return fail('internal.unexpected', 'a single-line text has no outline', {
        where: 'toGeometryInput',
      })
    // FR1: a named shape's adjustment moves every wall by half of it (numbered again, so its
    // start point and tab positions stay where the nominal's are, up to that half)
    if (cut !== undefined && cut.grow !== 0 && outline.kind === 'region') {
      const grown = p.unwrap().offset(outline.region, -cut.grow)
      if (grown.isErr()) return Err(grown.unwrapErr())
      return Ok({
        center: centre,
        contour: { kind: 'region', region: numberRegion(grown.unwrap()) },
      })
    }
    return Ok({ center: centre, contour: outline })
  }
  return Ok(
    analyticShape(
      s as Extract<Shape, { kind: 'rectangle' | 'circle' }>,
      cut?.shape as Extract<Shape, { kind: 'rectangle' | 'circle' }> | undefined,
    ),
  )
}

function analyticShape(
  s: Extract<Shape, { kind: 'rectangle' | 'circle' }>,
  /** FR1: its sizes at the cut size, about the nominal's centre. */
  cut: Extract<Shape, { kind: 'rectangle' | 'circle' }> = s,
): ShapeGeometry {
  const contour: Contour =
    cut.kind === 'circle'
      ? { kind: 'circle', radius: cut.diameter.canonical / 2 }
      : {
          kind: 'rectangle',
          length: cut.length.canonical,
          width: cut.width.canonical,
          cornerRadius: cut.cornerRadius.canonical,
        }
  // the geometric centre: `center` is the anchor point (design-v0.2.md#placement-anchors)
  return { center: shapeCentre(s), contour }
}

/**
 * The geometry input of a (valid) part. A dangling `on` or a missing drill depth cannot happen
 * after the commands' checks, so it is `internal.unexpected`. `port` places general shapes
 * (v0.3); a part with one and no port fails with `internal.unexpected`. The placed loops are part
 * of the input, so the evaluation hash follows every shape edit.
 */
export function toGeometryInput(
  framed: Part,
  stock: Stock,
  port?: Region2dPort,
  /**
   * The document's snapshots: a Line's specific tool resolves here for its groove's shape
   * (engraved-patterns.md E1); absent or unresolved = the default V-bit.
   */
  snapshots?: ProjectDoc['snapshots'],
): AppResult<PartGeometryInput> {
  // PF1: geometry is made of the workpiece (stock coordinates); no frame = the part itself
  const part = workpiecePart(framed, stock)
  const table = SurfaceTable.build(part.operations, stock, part.shapes, part.planes)
  const operations: OperationGeometry[] = []
  const references: SurfaceReference[] = []
  // SM-10b: each user plane's frame, placed once (float64)
  const planes = new Map(
    (part.planes ?? []).map((p) => [p.id, { id: p.id, frame: userPlaneFrame(p, stock) }]),
  )
  // DF280: the planes sloped floors are parallel to (hinge and angle)
  const slopes = new Map((part.planes ?? []).map((p) => [p.id, p]))
  // DF668: the chamfers measured from their edge's real height (their `on` measures nothing)
  const realHeight = new Set<string>()
  const ctx = {
    built: operations,
    stock,
    planes,
    slopes,
    realHeight,
    ...(snapshots === undefined ? {} : { snapshots }),
  }
  for (const [i, op] of part.operations.entries()) {
    const g = operationGeometry(op, i, table, part.shapes, port, part.operations, ctx)
    if (g.isErr()) return Err(g.unwrapErr())
    operations.push(withRecess(g.unwrap(), op, part.operations, operations, stock, port))
    const refs = operationReferences(op)
    if (refs.isErr()) return Err(refs.unwrapErr().withContext('toGeometryInput'))
    // one entry per (parameter, surface): `z` and `z.max` of one surface are one reference
    const seen = new Set<string>()
    for (const r of refs.unwrap()) {
      const key = `${r.param}\0${r.surface}`
      if (seen.has(key)) continue
      seen.add(key)
      if (r.param === 'on' && realHeight.has(op.id)) continue
      references.push({ operation: op.id, parameter: r.param, surface: r.surface })
    }
  }
  const dependants = surfaceDependants(
    part.operations,
    table,
    references.map((r) => r.surface),
  )
  if (dependants.isErr()) return Err(dependants.unwrapErr().withContext('toGeometryInput'))
  const stockGeometry = {
    length: stock.length.canonical,
    width: stock.width.canonical,
    thickness: stock.thickness.canonical,
  }
  // DF1285: where tabs hold, before anything reads their centres
  const held = withTabHolds(operations, stockGeometry, port, { partOf: partIndexOf })
  for (const [i, op] of part.operations.entries()) {
    // a chamfer round a profile's bottom edge lifts over its tabs: again, where these moved
    if (op.kind !== 'chamfer') continue
    const e = operations.findIndex((o) => o.id === op.edgeOf)
    if (e < 0 || held[e] === operations[e]) continue
    const g = operationGeometry(op, i, table, part.shapes, port, part.operations, {
      ...ctx,
      built: held.slice(0, i),
    })
    if (g.isErr()) return Err(g.unwrapErr())
    held[i] = withRecess(g.unwrap(), op, part.operations, held.slice(0, i), stock, port)
  }
  const depths = throughDepths(held, stockGeometry, port)
  return Ok({
    stock: stockGeometry,
    // through profiles over material an earlier setup cleared (DF50), in the default setup
    // order; their tabs (DF953, DF971) and a skin that stays, on the bottom every setup leaves
    operations: withThroughDepths(
      held,
      depths,
      tabLifts(held, stockGeometry, port, depths, defaultBeforeStaying),
    ),
    references,
    ...(Object.keys(dependants.unwrap()).length === 0 ? {} : { dependants: dependants.unwrap() }),
    ...cloneGroups(part.operations),
    ...edgeBreakGroups(part.operations),
  })
}

/**
 * FR1: pocket or profile `id` of the part as its toolpath cuts it: each size across walls at the
 * middle of its written limits, every wall moved by half of `adjustment` (mm, wanted minus
 * measured; docs/modes/fits.md). Undefined when that is the nominal (nothing written moves it and
 * no adjustment), so plans without either keep their inputs. Built on its own (pockets and
 * profiles read no earlier operation's geometry); through depths are the plan's (`targetGeometry`).
 */
export function cutOperationGeometry(
  framed: Part,
  stock: Stock,
  port: Region2dPort | undefined,
  id: string,
  adjustment: Rational,
): AppResult<OperationGeometry | undefined> {
  // PF1: the workpiece, as toGeometryInput
  const part = workpiecePart(framed, stock)
  const index = part.operations.findIndex((o) => o.id === id)
  const op = part.operations[index]
  if (op === undefined || (op.kind !== 'pocket' && op.kind !== 'profile')) return Ok(undefined)
  const cut = cutShapeOf(op.shape, part.shapes, adjustment)
  if (cut.isErr())
    return Err(cut.unwrapErr().withContext('cutOperationGeometry', { operation: id }))
  if (cut.unwrap() === undefined) return Ok(undefined)
  const table = SurfaceTable.build(part.operations, stock, part.shapes, part.planes)
  const planes = new Map(
    (part.planes ?? []).map((p) => [p.id, { id: p.id, frame: userPlaneFrame(p, stock) }]),
  )
  const slopes = new Map((part.planes ?? []).map((p) => [p.id, p]))
  return operationGeometry(op, index, table, part.shapes, port, part.operations, {
    built: [],
    stock,
    planes,
    slopes,
    cut: cut.unwrap()!,
  })
}

/**
 * Per repeated source operation (an owned role `<n>_<source id>` with n ≥ 2, Clones), the source
 * id and its instances' ids in design order; left out when there are none, so inputs without
 * Clones stay byte-identical. Evaluation subtracts them in clone layers
 * (docs/architecture/geometry.md#clone-layers).
 */
function cloneGroups(ops: readonly Operation[]): { cloneGroups?: string[][] } {
  const ids = new Set(ops.map((o) => o.id))
  const groups = new Map<string, string[]>()
  for (const op of ops) {
    if (op.owner.isNone()) continue
    const { featureId, role } = op.owner.unwrap()
    if (instanceOf(role) < 2) continue
    const source = stepOf(role)
    const key = `${featureId}\0${source}`
    let g = groups.get(key)
    if (g === undefined) groups.set(key, (g = ids.has(source) ? [source] : []))
    g.push(op.id)
  }
  return groups.size === 0 ? {} : { cloneGroups: [...groups.values()] }
}

/** Whether `op` is an edge break's operation or a free chamfer, a copy of one too: no countersink. */
function isEdgeBreak(op: Operation, byId: (id: string) => Operation | undefined): boolean {
  if (op.owner.isNone()) return op.kind === 'chamfer'
  const { featureId, role } = op.owner.unwrap()
  const source = instanceOf(role) < 2 ? undefined : byId(stepOf(role))
  if (source !== undefined) return isEdgeBreak(source, byId)
  return EDGE_BREAK_ID.test(featureId) || /(^|_)edgeBreak[1-9]\d*_/.test(role)
}

/**
 * RE2: the edge breaks (an edge break's operations and free chamfers, not the countersinks of
 * holes) that share one state of the part, group by group: those in a row, and all copies of one
 * Clones feature, whose copies would else each need a state. Left out when there are none, so other
 * inputs stay byte-identical. Doc: docs/architecture/geometry.md#edges-before-an-edge-break
 */
function edgeBreakGroups(ops: readonly Operation[]): { edgeBreaks?: EdgeBreakEdge[][] } {
  const byId = new Map(ops.map((o) => [o.id, o]))
  const isBreak = (op: Operation) => isEdgeBreak(op, (id) => byId.get(id))
  const groups: EdgeBreakEdge[][] = []
  let open: EdgeBreakEdge[] | undefined
  // the feature whose copies the open group collects
  let copies: string | undefined
  for (const op of ops) {
    // removes nothing of its own: a roughing pass, a laser mark
    if (leavesSolid(op) || ('roughing' in op && op.roughing === true)) continue
    const owner = ownerOf(op)
    const copyOf = owner !== undefined && CLONES_ID.test(owner) ? owner : undefined
    if (isBreak(op)) {
      if (open === undefined) groups.push((open = []))
      open.push({
        operation: op.id,
        ...(op.kind !== 'chamfer' || op.levelFrom === undefined ? {} : { level: op.levelFrom }),
        ...(op.kind !== 'chamfer' || op.at === undefined ? {} : { at: op.at }),
      })
      copies = copyOf
    } else if (copyOf === undefined || copyOf !== copies) open = undefined
  }
  return groups.length === 0 ? {} : { edgeBreaks: groups }
}

/**
 * DF280: an operation's sloped floor in its face frame (`{}` when flat or its plane is unknown,
 * which validation reports): the region's (absent: the whole face's) hinge distances give the
 * shallowest point the depth is read at. Doc: docs/modes/sloped-floor.md#model
 */
function withSlope(
  op: {
    readonly slope?: string | undefined
    readonly slopeFlip?: SlopeFlip | undefined
    readonly depth: Quantity
  },
  region: ShapeGeometry | undefined,
  face: { readonly length: number; readonly width: number },
  onZ: number,
  slopes: ReadonlyMap<string, NonNullable<Part['planes']>[number]> | undefined,
): { slope?: SlopeFloor } {
  const plane = op.slope === undefined ? undefined : slopes?.get(op.slope)
  if (plane === undefined) return {}
  const hinge = slopeHinge(op, plane)
  const { dir } = hingeDistance(hinge, face)
  const range: [number, number] =
    region === undefined
      ? [
          Math.min(0, dir[0] * face.length + dir[1] * face.width),
          Math.max(0, dir[0] * face.length + dir[1] * face.width),
        ]
      : contourRange(region.center, region.contour, dir)
  const { gradient, z0 } = slopeFloor(
    hinge,
    plane.angle.canonical,
    face,
    onZ,
    op.depth.canonical,
    range,
  )
  return {
    slope: { gradient, z0, ...(op.depth.canonical < 0 ? { runsOut: true as const } : {}) },
  }
}

/**
 * DF145: a band as a rectangle in the face frame: `width` deep from `edge` across the face,
 * reaching `OVERSHOOT` past the stock on its three stock-edge sides (open sides).
 */
export function bandShape(
  edge: BandEdge,
  width: number,
  face: { readonly length: number; readonly width: number },
): ShapeGeometry {
  const ov = OVERSHOOT
  const [u0, u1, v0, v1] =
    edge === 'front'
      ? [-ov, face.length + ov, -ov, width]
      : edge === 'back'
        ? [-ov, face.length + ov, face.width - width, face.width + ov]
        : edge === 'left'
          ? [-ov, width, -ov, face.width + ov]
          : [face.length - width, face.length + ov, -ov, face.width + ov]
  return {
    center: [(u0 + u1) / 2, (v0 + v1) / 2],
    contour: { kind: 'rectangle', length: u1 - u0, width: v1 - v0, cornerRadius: 0 },
  }
}

/**
 * DF409: a through drilling's, profile's or pocket's material below its plane over its region
 * (mm), as the plan reads it (`extentThrough`); undefined for a blind cut or a named shape.
 */
function planeThrough(op: Operation, plane: string, table: SurfaceTable): number | undefined {
  const through =
    (op.kind === 'drilling' && op.bottom === 'through') ||
    (op.kind === 'profile' && op.depth.isNone()) ||
    (op.kind === 'pocket' && op.through === true)
  const box = through ? operationBox(op) : undefined
  const e = table.get(plane)
  if (box === undefined || e.isNone()) return undefined
  return table.extentThrough(e.unwrap(), box[0], box[1]).toNumber()
}

/**
 * A through profile's onion skin: kept by a skin pass's finished part, else the profile is blind
 * to the skin's top (docs/modes/onion-skin.md#geometry). A roughing profile leaves its owner's
 * skin through `roughingSkin`.
 */
function skinFields(
  op: Extract<Operation, { kind: 'profile' }>,
  extent: number,
): { skin?: GeometrySkin; depth?: number } {
  if (op.skin === undefined || op.roughing === true) return {}
  const skin = { thickness: op.skin.thickness.canonical, pass: op.skin.pass, extent }
  return { skin, ...(op.skin.pass ? {} : { depth: skinTopDepth(skin) }) }
}

function operationGeometry(
  op: Operation,
  index: number,
  table: SurfaceTable,
  shapes: Part['shapes'],
  port: Region2dPort | undefined,
  ops: readonly Operation[],
  ctx: {
    readonly built: readonly OperationGeometry[]
    readonly stock: Stock
    readonly planes: ReadonlyMap<string, OperationPlane>
    readonly slopes?: ReadonlyMap<string, NonNullable<Part['planes']>[number]>
    readonly snapshots?: ProjectDoc['snapshots']
    /** DF668: filled with the chamfers measured from their edge's real height. */
    readonly realHeight?: Set<string>
    /** FR1: a pocket's or profile's shape at its cut size (`cutOperationGeometry`). */
    readonly cut?: CutShape
  },
): AppResult<OperationGeometry> {
  const entry = table.get(op.on)
  if (entry.isNone() || entry.unwrap().owner >= index)
    return bug(op, `on surface ${op.on} does not exist before the operation`)
  const on = entry.unwrap()
  // `+z` is left out, so top-face inputs stay exactly as in v0.1; on a user plane (SM-10b) its
  // frame, positions and `onZ` read in it
  const framed = on.plane === undefined ? undefined : ctx.planes.get(on.plane)
  // DF409: the stock above an unfaced plane its tool cuts through first
  const above = framed === undefined ? 0 : planeAbove(op, index, ops, table)
  const through = framed === undefined ? undefined : planeThrough(op, framed.id, table)
  const plane =
    framed === undefined
      ? undefined
      : {
          ...framed,
          ...(above > 0 ? { above } : {}),
          ...(through === undefined ? {} : { through }),
        }
  const direction: { direction?: Direction; plane?: OperationPlane } = {
    ...(on.direction === '+z' ? {} : { direction: on.direction }),
    ...(plane === undefined ? {} : { plane }),
  }
  const needsPort = () => requirePort(port, 'toGeometryInput')
  switch (op.kind) {
    case 'facing': {
      const base = {
        kind: 'facing',
        id: op.id,
        ...direction,
        depth: flatDepth(op),
      } as const
      const face = localStock(on.direction, {
        length: ctx.stock.length.canonical,
        width: ctx.stock.width.canonical,
        thickness: ctx.stock.thickness.canonical,
      })
      // DF280: a sloped floor over the region (the whole face: from the hinge edge)
      const sloped = (region: ShapeGeometry | undefined) =>
        withSlope(op, region, face, 0, ctx.slopes)
      // DF145: a region only when set, so whole-face inputs stay byte-identical
      if (op.region === undefined) return Ok({ ...base, ...sloped(undefined) })
      if (op.region.kind === 'shape')
        return shapeGeometry(op.region.shape, shapes, port).map((region) => ({
          ...base,
          region,
          ...sloped(region),
        }))
      const band = bandShape(op.region.edge, op.region.width.canonical, face)
      return Ok({ ...base, region: band, ...sloped(band) })
    }
    case 'pocket': {
      // EB3c: an edge break's corner pocket knows its corner and what else cuts the outline
      const corner: AppResult<StockCornerPocket | undefined> =
        op.stockCorner === undefined
          ? Ok(undefined)
          : stockEdgeCuts(on.direction, ops, op.id, table, shapes, port, ctx.stock).map((cuts) => ({
              corner: op.stockCorner!.corner,
              probe: cornerProbe(localStock(on.direction, stockSize(ctx.stock)), op.stockCorner!),
              ...(cuts.length > 0 ? { cuts } : {}),
            }))
      if (corner.isErr()) return Err(corner.unwrapErr())
      const bare = shapeGeometry(op.shape, shapes, port, ctx.cut)
      if (bare.isErr()) return Err(bare.unwrapErr())
      return relieved(op, bare.unwrap(), needsPort, ctx.snapshots).map((outline) => ({
        kind: 'pocket',
        id: op.id,
        ...direction,
        onZ: on.faceZ.toNumber(),
        ...outline,
        // a through pocket (patterns P4): the material below `on`, read fresh
        ...(op.through === true
          ? { depth: on.faceZ.add(table.extent(on.direction)).toNumber(), through: true as const }
          : { depth: flatDepth(op) }),
        floorRadius: op.floorRadius.canonical,
        // DF280: a sloped floor over the outline (its depth is not moved by corner reliefs)
        ...withSlope(
          op,
          bare.unwrap(),
          localStock(on.direction, {
            length: ctx.stock.length.canonical,
            width: ctx.stock.width.canonical,
            thickness: ctx.stock.thickness.canonical,
          }),
          on.faceZ.toNumber(),
          ctx.slopes,
        ),
        ...(op.shape.kind === 'named' && shapes?.get(op.shape.shapeId)?.text !== undefined
          ? { letters: true as const }
          : {}),
        ...(ofShapeCells(op.shape, shapes) ? { cells: true as const } : {}),
        ...(op.shape.kind === 'named' && runsPastStock(shapes?.get(op.shape.shapeId)?.pattern)
          ? { runsOut: true as const }
          : {}),
        ...(op.roughing === true ? { roughing: true as const } : {}),
        ...(roughingOwnerId(op) === undefined ? {} : { roughingOf: roughingOwnerId(op)! }),
        // DF180: a hex recess's main tool (any Clones instance of it too)
        ...(op.roughing === true && op.owner.mapOr(false, (w) => w.role.endsWith('hex_roughing'))
          ? { roughingShare: HEX_ROUGHING_SHARE }
          : {}),
        ...(corner.unwrap() === undefined ? {} : { stockCorner: corner.unwrap()! }),
      }))
    }
    case 'drilling': {
      const base = {
        kind: 'drilling',
        id: op.id,
        ...direction,
        onZ: on.faceZ.toNumber(),
        center: vec2(op.center),
        diameter: op.diameter.canonical,
      } as const
      if (op.bottom === 'through') return Ok({ ...base, bottom: { kind: 'through' } })
      if (op.bottom === 'spot')
        return op.pointAngle.isNone()
          ? bug(op, 'spot angle missing')
          : Ok({
              ...base,
              // DF1294: full diameter at the surface itself, the cone below it (`isSpot`)
              bottom: {
                kind: 'drillPoint',
                depth: 0,
                pointAngle: op.pointAngle.unwrap().canonical,
              },
            })
      if (op.depth.isNone()) return bug(op, 'drill depth missing')
      const depth = op.depth.unwrap().canonical
      if (op.bottom === 'flat') return Ok({ ...base, bottom: { kind: 'flat', depth } })
      if (op.pointAngle.isNone()) return bug(op, 'drill point angle missing')
      return Ok({
        ...base,
        bottom: { kind: 'drillPoint', depth, pointAngle: op.pointAngle.unwrap().canonical },
      })
    }
    case 'profile': {
      const bare = shapeGeometry(op.shape, shapes, port, ctx.cut)
      if (bare.isErr()) return Err(bare.unwrapErr())
      // FR6: a blind profile on an earlier floor starts there; its depth stays below the face
      const floorZ = on.owner >= 0 && on.plane === undefined ? on.faceZ.toNumber() : 0
      // v0.3 fields only when set, so v0.2 inputs (and their hashes) stay byte-identical
      return relieved(op, bare.unwrap(), needsPort, ctx.snapshots).map((outline) => ({
        kind: 'profile',
        id: op.id,
        ...direction,
        ...outline,
        side: op.side,
        slotWidth: op.slotWidth.canonical,
        ...(op.depth.isSome() ? { depth: op.depth.unwrap().canonical - floorZ } : {}),
        ...(floorZ === 0 ? {} : { onZ: floorZ }),
        ...skinFields(op, localStock(on.direction, stockSize(ctx.stock)).thickness),
        tabs: {
          // the kept tab settings of a skinned profile are not built
          count: op.skin === undefined ? op.tabs.count.canonical : 0,
          width: op.tabs.width.canonical,
          thickness: op.tabs.thickness.canonical,
          ...(op.tabs.positions.isSome() && op.skin === undefined
            ? { positions: op.tabs.positions.unwrap().map((q) => q.canonical) }
            : {}),
        },
        // DF122 R4: a roughing profile (removes nothing, cuts no tabs) and its owner
        ...(op.roughing === true ? { roughing: true as const } : {}),
        ...(op.roughingOf === undefined ? {} : { roughingOf: op.roughingOf }),
      }))
    }
    case 'chamfer': {
      // EB3b: a stock face's outline, whole or single sides (an outside edge of the face's
      // rectangle, open past unpicked corners), where it survives in the finished part
      if (isStockEdgeId(op.edgeOf)) {
        const face = localStock(on.direction, stockSize(ctx.stock))
        return stockEdgeCuts(on.direction, ops, op.id, table, shapes, port, ctx.stock).map((cuts) =>
          withEdgeHeight(
            op,
            index,
            table,
            ctx,
            {
              kind: 'chamfer',
              id: op.id,
              ...direction,
              onZ: materialTopZ(op.on, on, ops.slice(0, index), table),
              edgeOf: op.edgeOf,
              edge: {
                shape: {
                  center: [face.length / 2, face.width / 2],
                  contour: {
                    kind: 'rectangle',
                    length: face.length,
                    width: face.width,
                    cornerRadius: 0,
                  },
                },
                side: 'outside',
                stock: {
                  ...(op.sides.isSome() ? { sides: op.sides.unwrap() } : {}),
                  ...(cuts.length > 0 ? { cuts } : {}),
                  // EB3c: the corners the part's corner pockets clip (the bevel follows them)
                  ...withClips(stockClips(on.direction, ops, table, ctx.stock)),
                },
              },
              width: op.width.canonical,
              angle: op.angle.canonical,
              // EB6: a fillet's radius
              ...(op.radius === undefined ? {} : { radius: op.radius.canonical }),
            },
            undefined,
          ),
        )
      }
      const edgeOp = ops.slice(0, index).find((o) => o.id === op.edgeOf)
      // DF147 SL4: one wall of a groove, the side that stays: a through Line's slot, a Line's
      // groove with a depth, a profile `on`'s groove
      if (chamferEdgeKind(edgeOp) === 'wall') {
        const built = ctx.built.find((o) => o.id === op.edgeOf)
        const wall = grooveWall(built, edgeOp, on.faceZ.add(table.extent(on.direction)).toNumber())
        if (built === undefined || wall === undefined)
          return bug(op, `edge ${op.edgeOf} is not an earlier groove of one path`)
        // DF155: on a kept-side facing floor (not the Line's face) the bevel starts there, so the
        // groove's wall below it is that much shorter
        const own = built.kind === 'line' && op.on !== edgeOp?.on
        const onZ = built.kind === 'line' && !own ? built.onZ : on.faceZ.toNumber()
        const drop = built.kind === 'line' ? built.onZ - onZ : 0
        return Ok({
          kind: 'chamfer',
          id: op.id,
          ...direction,
          onZ,
          edgeOf: op.edgeOf,
          wall: {
            ...wall,
            ...(wall.floor === undefined ? {} : { floor: wall.floor - drop }),
            side: op.edgeSide.unwrapOr('left'),
          },
          width: op.width.canonical,
          angle: op.angle.canonical,
        })
      }
      // a general edge (edge-chamfers.md E1, E2): the bevel follows every loop of its shape; on a
      // split piece the source's edge within the piece's cell (`sourceEdge`)
      // EB6: a fillet of a circle pocket's or profile's edge too (no cone case)
      if (
        (chamferEdgeKind(edgeOp) === 'loop' ||
          (op.radius !== undefined && filletEdge(op.edgeOf, ops.slice(0, index)))) &&
        (edgeOp?.kind === 'pocket' || edgeOp?.kind === 'profile')
      ) {
        const source = op.sourceEdge.isSome() ? op.sourceEdge.unwrap() : undefined
        // E4b: a through profile's bottom edge, read in the opposite face's frame (mirrored)
        const under = stockFaceUnder(edgeOp.on, ops)
        const flip = isBottomChamfer(op, edgeOp, ops)
          ? flipOf(under, on.direction, ctx.stock)
          : undefined
        const tabs =
          flip === undefined ? [] : bottomTabs(ctx.built, edgeOp.id, under, flip, ctx.stock)
        // DF668: the edge operation's own face, where its depth is measured from
        const edgeOnZ =
          flip !== undefined
            ? undefined
            : edgeOp.kind === 'pocket'
              ? table.get(edgeOp.on).mapOr<number | undefined>(undefined, (x) => x.faceZ.toNumber())
              : 0
        return shapeGeometry(source?.shape ?? edgeOp.shape, shapes, port).map((s) =>
          withEdgeHeight(
            op,
            index,
            table,
            ctx,
            {
              kind: 'chamfer',
              id: op.id,
              ...direction,
              onZ: materialTopZ(op.on, on, ops.slice(0, index), table),
              edgeOf: op.edgeOf,
              edge: {
                shape: flip === undefined ? s : flipShape(s, flip),
                side: edgeOp.kind === 'profile' && edgeOp.side === 'outside' ? 'outside' : 'inside',
                ...(edgeOp.kind === 'pocket'
                  ? // DF1271: from the far side the wall goes up to the operation's own face
                    edgeOp.through === true || flip !== undefined
                    ? {}
                    : { depth: flatDepth(edgeOp) }
                  : edgeOp.depth.isSome()
                    ? flip !== undefined
                      ? {}
                      : { depth: edgeOp.depth.unwrap().canonical }
                    : // the bevel's tool stays above an onion skin, whoever cuts it later
                      edgeOp.skin === undefined
                      ? {}
                      : {
                          depth: skinTopDepth({
                            thickness: edgeOp.skin.thickness.canonical,
                            pass: edgeOp.skin.pass,
                            extent: localStock(on.direction, stockSize(ctx.stock)).thickness,
                          }),
                        }),
                ...(source === undefined
                  ? {}
                  : { within: { min: vec2(source.within.min), max: vec2(source.within.max) } }),
                // E4a: chosen loops; absent = every loop
                ...(op.loops.isSome() ? { loops: op.loops.unwrap() } : {}),
                // EB3d: single sides of the chosen loop, with the count they were picked at
                ...(op.sides.isSome() && op.sideCount.isSome()
                  ? { sides: { sides: op.sides.unwrap(), count: op.sideCount.unwrap() } }
                  : {}),
                ...(tabs.length > 0 ? { tabs } : {}),
                // patterns P3: the cells' bevels meeting is the pattern's finding (its own chamfer;
                // a separate chamfer on the cells keeps the region-wide check)
                ...(op.owner.isSome() &&
                PATTERN_CHAMFER_ROLES.has(op.owner.unwrap().role) &&
                isPatternShape(source?.shape ?? edgeOp.shape, shapes)
                  ? { pattern: true }
                  : {}),
              },
              width: op.width.canonical,
              angle: op.angle.canonical,
              ...(op.cornerLift ? { cornerLift: true as const } : {}),
              ...(op.radius === undefined ? {} : { radius: op.radius.canonical }),
              ...tipRoom(op, ops, table),
            },
            edgeOnZ,
          ),
        )
      }
      const edge = chamferEdge(ops.slice(0, index), op.edgeOf)
      if (edge === undefined) return bug(op, `edge ${op.edgeOf} is not an earlier round operation`)
      // a round cut's far edge: its centre in the opposite face's frame
      const back = isBottomChamfer(op, edgeOp, ops)
        ? flipOf(stockFaceUnder(edgeOp!.on, ops), on.direction, ctx.stock)
        : undefined
      // the edge's own axis, so both solids are placed by one transform (coaxial)
      const center = back === undefined ? edge.center : flipPoint(back, edge.center)
      return Ok({
        kind: 'chamfer',
        id: op.id,
        ...direction,
        onZ: mouthHeight(op, on, ctx, center, edge.diameter),
        center,
        edgeOf: op.edgeOf,
        edgeDiameter: edge.diameter,
        // the chamfer's diameter from its edge (D45: the width is stored)
        diameter: chamferDiameter(
          op,
          ops.find((o) => o.id === op.edgeOf),
        )!.toNumber(),
        angle: op.angle.canonical,
        ...(op.stepdown.isSome() ? { stepdown: op.stepdown.unwrap().canonical } : {}),
        // DF142: an inside circle profile leaves its core (no levels wider than the cone)
        ...(ops.find((o) => o.id === op.edgeOf)?.kind === 'profile'
          ? { edgeCore: true as const }
          : {}),
        ...tipRoom(op, ops, table),
      })
    }
    case 'line': {
      // DF147 SL4: a Line with a depth whose groove a one-sided chamfer bevels has straight walls
      const walled =
        op.depth.kind !== 'through' &&
        chamferEdgeKind(op) === 'wall' &&
        ops.some((o) => o.kind === 'chamfer' && o.edgeOf === op.id && o.edgeSide.isSome())
      // E3: an engraved pattern's owned shape is many lines (its motif placed in the face frame)
      const placed = collect(
        op.paths.map((p) => {
          // DF147 SL2: an inline Straight / Arc is one open path, as a named shape would be
          if (isInlinePath(p)) {
            const g = inlineGeometry(p)
            if (g === undefined) return bug(op, `paths.0 is a degenerate ${p.kind}`)
            return Ok([{ shape: g, levels: null }])
          }
          const rec = shapes?.get(p.shapeId)?.engraving
          if (rec !== undefined)
            return engravingPaths(p, rec, shapes, port) as AppResult<
              { shape: ShapeGeometry; levels: LinePathLevels | null | undefined }[]
            >
          if (shapes?.get(p.shapeId)?.text?.font.singleLine === true)
            return textPaths(p, shapes, port)
          return shapeGeometry(p, shapes, port).map(
            (g): { shape: ShapeGeometry; levels: LinePathLevels | null | undefined }[] => [
              // E2's `scale` is the placement's (placement.ts `shapeOrientation`)
              { shape: g, levels: undefined },
            ],
          )
        }),
      )
      if (placed.isErr()) return Err(placed.unwrapErr())
      const entries = op.paths.flatMap((p, i) =>
        placed.unwrap()[i]!.map((x) => ({ path: p, ...x })),
      )
      const paths = Ok(entries.map((x) => x.shape))
      // E2: levels only with `{ min, max }`, so constant and start → end inputs stay as they were
      const levels =
        op.depth.kind === 'levels'
          ? entries.map((x) =>
              x.levels !== undefined ? x.levels : linePathLevels(x.path, x.shape, shapes),
            )
          : []
      const cutter = lineCutter(op, ctx.snapshots, walled)
      const g: Extract<OperationGeometry, { kind: 'line' }> = {
        kind: 'line',
        id: op.id,
        ...direction,
        onZ: on.faceZ.toNumber(),
        paths: paths.unwrap(),
        // DF147 SL3: a through Line's depth is the material below `on`, read fresh
        depth: lineDepths(op.depth, on.faceZ.add(table.extent(on.direction)).toNumber()),
        ...(levels.some((l) => l !== null) ? { levels } : {}),
        ...(op.depth.kind === 'levels' && op.blend.isSome()
          ? { blend: op.blend.unwrap().canonical }
          : {}),
        ...(op.within.isSome()
          ? {
              within: {
                min: vec2(op.within.unwrap().min),
                max: vec2(op.within.unwrap().max),
              },
            }
          : {}),
        cutter,
        ...(op.angle !== undefined ? { vAngle: op.angle.canonical } : {}),
        ...(op.depth.kind === 'through' ? { through: true as const } : {}),
        ...(walled ? { walled: true as const } : {}),
        // DF1198: `through` implies it, so today's through Lines keep their geometry
        ...(op.cut === true && op.depth.kind !== 'through' ? { cut: true as const } : {}),
      }
      const tabs = op.tabs
      if (tabs === undefined || !(tabs.count.canonical > 0)) return Ok(g)
      // LC4: held by tabs it is the profile along its loops (engraved-patterns.md § LC-3)
      const held = tabbedLine(g, {
        count: tabs.count.canonical,
        width: tabs.width.canonical,
        thickness: tabs.thickness.canonical,
      })
      if (held !== undefined) return Ok(held)
      // a split piece's loop cut open at the seam holds no tabs; else loops share edges
      return op.within.isSome()
        ? Ok(g)
        : fail('model.invariant', `${op.id}: tabs need closed paths that share no edge`, {
            issues: [
              {
                path: ['operations', op.id, 'tabs'],
                rule: 'lineTabs',
                message: 'tabs need closed paths that share no edge',
              },
            ],
            where: 'toGeometryInput',
          })
    }
    case 'mark': {
      // DF234 LZ7: the shape as placed, a region or (a single-line text, a drawing) open paths;
      // DF1364: or several, each with its own
      const placed: AppResult<ShapeGeometry[]> = isGeneralShape(op.shape)
        ? needsPort().andThen((p) =>
            placeShape(p, op.shape, shapes).map(({ outline, members, centre }) =>
              (members ?? [outline]).flatMap((o): ShapeGeometry[] =>
                o.kind === 'region'
                  ? [{ center: centre, contour: { kind: 'region', region: o.region } }]
                  : shapeChains(o).map((path) => ({
                      center: centre,
                      contour: { kind: 'path', path },
                    })),
              ),
            ),
          )
        : Ok([analyticShape(op.shape as Extract<Shape, { kind: 'rectangle' | 'circle' }>)])
      if (placed.isErr()) return Err(placed.unwrapErr())
      const drawn = placed.unwrap()
      // a fill needs one area; the open paths beside it are traced (laser-work.ts)
      const open = drawn.every((s) => s.contour?.kind === 'path')
      return Ok({
        kind: 'mark',
        id: op.id,
        ...direction,
        onZ: on.faceZ.toNumber(),
        shapes: drawn,
        ...(op.fill && !open ? { fill: true as const } : {}),
        ...(op.fill && open ? { fillOpen: true as const } : {}),
      })
    }
    case 'surfaceFinish': {
      const drawn = op.shape
      const placed: AppResult<ShapeGeometry | undefined> =
        drawn === undefined
          ? Ok(undefined)
          : isGeneralShape(drawn)
            ? needsPort().andThen((p) =>
                placeShape(p, drawn, shapes).map(({ outline, centre }) =>
                  outline.kind === 'region'
                    ? { center: centre, contour: { kind: 'region', region: outline.region } }
                    : { center: centre, contour: { kind: 'region', region: { pieces: [] } } },
                ),
              )
            : Ok(analyticShape(drawn as Extract<Shape, { kind: 'rectangle' | 'circle' }>))
      return placed.map((shape) => ({
        kind: 'surfaceFinish',
        id: op.id,
        ...direction,
        onZ: on.faceZ.toNumber(),
        ...(shape === undefined ? {} : { shape }),
        ...finishFloor(
          on.owner < 0 ? undefined : ctx.built.find((g) => g.id === ops[on.owner]?.id),
        ),
        finish:
          op.finish.kind === 'brushed'
            ? { kind: 'brushed', angle: op.finish.angle.canonical }
            : op.finish,
      }))
    }
  }
}

/**
 * The floor a surface finish stands on (docs/modes/surface-finish.md#plan): its outline, whose
 * walls the tool keeps clear of, and its fillet. None on a stock face, a whole-face facing or a
 * plane: no walls.
 */
function finishFloor(g: OperationGeometry | undefined): {
  floor?: { shape: ShapeGeometry; radius: number }
} {
  if (g?.kind === 'pocket') return { floor: { shape: g.shape, radius: g.floorRadius } }
  if (g?.kind === 'facing' && g.region !== undefined)
    return { floor: { shape: g.region, radius: 0 } }
  return {}
}

/** A single-line text's strokes on a Line (docs/modes/text.md#geometry), each an open path. */
function textPaths(
  p: NamedPlacement,
  shapes: Part['shapes'],
  port: Region2dPort | undefined,
): AppResult<{ shape: ShapeGeometry; levels: undefined }[]> {
  const pt = requirePort(port, 'toGeometryInput')
  if (pt.isErr()) return pt
  return placeShape(pt.unwrap(), p, shapes).map(({ outline, centre }) =>
    shapeChains(outline).map((path) => ({
      shape: { center: centre, contour: { kind: 'path', path } },
      levels: undefined,
    })),
  )
}

/**
 * An engraved pattern's owned shape on a Line path (engraved-patterns.md E3): its lines placed in
 * the face frame (engraving/resolve.ts), moved by the path's centre (the owned Line's is [0, 0];
 * a Clones copy's is its offset), each with its levels.
 */
function engravingPaths(
  p: NamedPlacement,
  rec: EngravingRecord,
  shapes: Part['shapes'],
  port: Region2dPort | undefined,
): AppResult<{ shape: ShapeGeometry; levels: LinePathLevels | null }[]> {
  const at: Vec2 = [p.center[0].canonical, p.center[1].canonical]
  return resolveEngraving(rec, shapes, port)
    .mapErr((e) => e.prefixIssues('shapes', p.shapeId))
    .map((r) =>
      r.lines.map((l) => ({
        shape: at[0] === 0 && at[1] === 0 ? l.shape : { ...l.shape, center: at },
        levels: l.levels,
      })),
    )
}

/**
 * A Line path's levels (E2, engraved-patterns.md § Levels on shapes): an open path's per-vertex
 * profile by arc-length fraction, or one level for a closed shape (its items' deepest); null when
 * the shape has no levels (level 1).
 */
function linePathLevels(
  p: LinePath,
  g: ShapeGeometry,
  shapes: Part['shapes'],
): LinePathLevels | null {
  if (isInlinePath(p)) return null
  const items = shapes?.get(p.shapeId)?.items ?? []
  const paths = items.filter((i) => i.kind === 'path' && i.levels !== undefined)
  if (paths.length === 0) return null
  if (g.contour.kind === 'path') {
    const item = definitionOf([paths[0]!])[0] as Extract<ShapeItem<number>, { kind: 'path' }>
    const prof = pathLevelProfile(item)
    return prof === undefined ? null : { kind: 'path', u: prof.u, level: prof.level }
  }
  const all = paths.flatMap((i) => {
    const lv = (i as Extract<ShapeItem<Quantity>, { kind: 'path' }>).levels!
    return typeof lv === 'number' ? [lv] : lv
  })
  return { kind: 'loops', level: maxOf(all) }
}

/** A pattern's own chamfers: its top edges (P3) and its through cells' bottom edges (P5). */
const PATTERN_CHAMFER_ROLES: ReadonlySet<string> = new Set(['chamfer', 'bottomChamfer'])

/** A named shape that is a pattern's owned cells (patterns P3). */
const isPatternShape = (shape: Shape, shapes: Part['shapes']): boolean =>
  shape.kind === 'named' && shapes?.get(shape.shapeId)?.pattern !== undefined

/** The 2D map from a stock face's frame to the opposite face's (E4b). */
type Flip = ReturnType<typeof faceToFace>

function flipOf(edgeOn: string, to: Direction, stock: Stock): Flip | undefined {
  const from = stockFaceDirection(edgeOn)
  return from === undefined ? undefined : faceToFace(from, to, stockSize(stock))
}

const stockSize = (stock: Stock) => ({
  length: stock.length.canonical,
  width: stock.width.canonical,
  thickness: stock.thickness.canonical,
})

const flipPoint = (f: Flip, p: readonly [number, number]): [number, number] => [
  f.m[0][0] * p[0] + f.m[0][1] * p[1] + f.t[0] + 0,
  f.m[1][0] * p[0] + f.m[1][1] * p[1] + f.t[1] + 0,
]

/**
 * A shape read in the opposite face's frame (E4b): its centre moved, its loops mirrored about it
 * (reversed, so outer loops stay counter-clockwise). Opposite faces mirror one axis: a rectangle
 * or a circle keeps its contour.
 */
function flipShape(s: ShapeGeometry, f: Flip): ShapeGeometry {
  const center = flipPoint(f, s.center)
  // [u, v] ↦ [u, −v]: mirror then a half turn; [u, v] ↦ [−u, v]: the mirror alone
  const o = { mirror: true, rotation: f.m[1][1] < 0 ? 180 : 0 }
  const c = s.contour
  if (c.kind === 'region')
    return { center, contour: { kind: 'region', region: orientRegion(c.region, o) } }
  if (c.kind === 'path') return { center, contour: { kind: 'path', path: orientPath(c.path, o) } }
  return { center, contour: c }
}

/**
 * The tabs of the through profile `edgeId` (its geometry among `built`) a bottom chamfer stops
 * short of (E4b): each resolved tab centre as a point on the profile's loop, in the chamfer's
 * face frame, with the tab's width. Empty when the profile builds no tabs.
 */
function bottomTabs(
  built: readonly OperationGeometry[],
  edgeId: string,
  edgeOn: string,
  f: Flip,
  stock: Stock,
): LoopChamferTab[] {
  const g = built.find((o) => o.id === edgeId)
  const d = stockFaceDirection(edgeOn)
  if (g?.kind !== 'profile' || d === undefined || g.tabs.count === 0) return []
  const local = localStock(d, stockSize(stock))
  // FR6: the tabs of every outline
  return profileOutlines(g).flatMap((view) => {
    const { chain } = profileChain(view)
    const length = chainLength(chain)
    if (!(length > 0)) return []
    return resolveProfileTabs(view, local).centres.flatMap((c) => {
      const p = chainPointAt(chain, ((c % length) + length) % length, true)
      return p.isOk() ? [{ at: flipPoint(f, p.unwrap().point), width: g.tabs.width }] : []
    })
  })
}

/**
 * EB3b § Cut away later: the part's operations that take material off the outline of the stock
 * face of `direction`, in its face frame, wherever they are in the design order (the finished
 * part): on that face (or a floor of its direction) a pocket, an inside profile and a region
 * facing (`gone: 'inside'`), an outline profile (`'outside'`); from the opposite face the same
 * when they cut through. Chamfers, Lines, drillings, roughing operations and other faces' cuts
 * leave it (a side face's cut: later, EB8).
 */
function stockEdgeCuts(
  direction: Direction,
  ops: readonly Operation[],
  self: string,
  table: SurfaceTable,
  shapes: Part['shapes'],
  port: Region2dPort | undefined,
  stock: Stock,
): AppResult<StockEdgeCut[]> {
  const out: StockEdgeCut[] = []
  const face = localStock(direction, stockSize(stock))
  for (const o of ops) {
    if (o.id === self) continue
    // EB3c: a corner pocket clips the outline (`stockClips`), the bevel follows it
    if (o.kind === 'pocket' && o.stockCorner !== undefined) continue
    const e = table.get(o.on)
    if (e.isNone() || e.unwrap().plane !== undefined) continue
    const d = e.unwrap().direction
    const same = d === direction
    const opposite = d === oppositeDirection(direction)
    if (!same && !opposite) continue
    let gone: StockEdgeCut['gone'] | undefined
    let shape: Shape | undefined
    let band: ShapeGeometry | undefined
    if (o.kind === 'pocket' && o.roughing !== true && (same || o.through === true)) {
      gone = 'inside'
      shape = o.shape
    } else if (
      o.kind === 'profile' &&
      o.roughing !== true &&
      o.side !== 'on' &&
      (same || o.depth.isNone())
    ) {
      gone = o.side === 'outside' ? 'outside' : 'inside'
      shape = o.shape
    } else if (o.kind === 'facing' && same && o.region !== undefined) {
      gone = 'inside'
      if (o.region.kind === 'shape') shape = o.region.shape
      else band = bandShape(o.region.edge, o.region.width.canonical, face)
    }
    if (gone === undefined) continue
    const g = band !== undefined ? Ok(band) : shapeGeometry(shape!, shapes, port)
    if (g.isErr()) return Err(g.unwrapErr())
    const flip = same ? undefined : faceToFace(d, direction, stockSize(stock))
    out.push({
      by: o.id,
      gone,
      shape: flip === undefined ? g.unwrap() : flipShape(g.unwrap(), flip),
    })
  }
  return Ok(out)
}

/**
 * EB3c: the vertical corners of the stock face of `direction` the part's corner pockets clip (an
 * edge break's `corners`, wherever in the design order: the finished part), in its face frame:
 * a corner pocket on that face, or through from the opposite face (its corner mirrored).
 */
export function stockClips(
  direction: Direction,
  ops: readonly Operation[],
  table: SurfaceTable,
  stock: Stock,
): StockClip[] {
  const size = stockSize(stock)
  const face = localStock(direction, size)
  const out: StockClip[] = []
  for (const o of ops) {
    if (o.kind !== 'pocket' || o.stockCorner === undefined) continue
    const e = table.get(o.on)
    if (e.isNone() || e.unwrap().plane !== undefined) continue
    const d = e.unwrap().direction
    const same = d === direction
    if (!same && !(d === oppositeDirection(direction) && o.through === true)) continue
    let k = o.stockCorner.corner
    if (!same) {
      const from = localStock(d, size)
      const at: Vec2 = stockCornerPoint(from.length, from.width, k)
      const q = flipPoint(faceToFace(d, direction, size), at)
      k = [0, 1, 2, 3].reduce((best, j) => {
        const p = stockCornerPoint(face.length, face.width, j)
        const b = stockCornerPoint(face.length, face.width, best)
        return Math.hypot(p[0] - q[0], p[1] - q[1]) < Math.hypot(b[0] - q[0], b[1] - q[1])
          ? j
          : best
      }, 0)
    }
    if (out.some((c) => c.corner === k)) continue
    out.push({
      corner: k,
      size: o.stockCorner.size,
      ...(o.stockCorner.round === true ? { round: true as const } : {}),
    })
  }
  return out.sort((a, b) => a.corner - b.corner)
}

const withClips = (clips: StockClip[]): { clips?: StockClip[] } =>
  clips.length > 0 ? { clips } : {}

/** EB3c: a point of a corner's wedge (a quarter of the setback in from the corner, both ways). */
function cornerProbe(
  face: { readonly length: number; readonly width: number },
  c: { readonly corner: number; readonly size: number },
): Vec2 {
  const p = stockCornerPoint(face.length, face.width, c.corner)
  const d = c.size / 4
  return [p[0] + (p[0] > face.length / 2 ? -d : d), p[1] + (p[1] > face.width / 2 ? -d : d)]
}

/**
 * EB3d: the loops of a pocket's or an inside or outside profile's edge as its loop chamfer sees
 * them (`loopChamferRegion`: a pocket's rim and islands, an outside profile's outline only), in
 * the face frame, each in the shape's own element order from its start point: the side ids of a
 * cut loop (`sides`, `sideCount`) index their elements. Pick edges draws them side by side; the
 * edge break command counts them. Undefined for any other operation.
 */
export function cutEdgeLoops(
  edge: Operation,
  shapes: Part['shapes'],
  port: Region2dPort | undefined,
): AppResult<Loop[] | undefined> {
  if (edge.kind !== 'pocket' && edge.kind !== 'profile') return Ok(undefined)
  if (edge.kind === 'profile' && edge.side === 'on') return Ok(undefined)
  return shapeGeometry(edge.shape, shapes, port).map((shape) =>
    regionLoops(
      loopChamferRegion({
        edge: {
          shape,
          side: edge.kind === 'profile' && edge.side === 'outside' ? 'outside' : 'inside',
        },
      }),
    ),
  )
}

/**
 * EB3b (Pick edges, "Chamfer all edges"): the sides 0–3 (front, right, back, left) of stock face
 * `face`'s outline the finished part still has some of, in order; every side when nothing cuts.
 */
export function stockSidesLeft(
  face: 'stock.top' | 'stock.bottom',
  ops: readonly Operation[],
  table: SurfaceTable,
  shapes: Part['shapes'],
  port: Region2dPort | undefined,
  stock: Stock,
): AppResult<number[]> {
  const on = table.get(face)
  if (on.isNone()) return Ok([0, 1, 2, 3])
  const direction = on.unwrap().direction
  const size = localStock(direction, stockSize(stock))
  return stockEdgeCuts(direction, ops, '', table, shapes, port, stock).map((cuts) => [
    ...new Set(
      stockEdgeLeft({
        edge: {
          shape: {
            center: [size.length / 2, size.width / 2],
            contour: { kind: 'rectangle', length: size.length, width: size.width, cornerRadius: 0 },
          },
          side: 'outside',
          stock: cuts.length > 0 ? { cuts } : {},
        },
      }).map((x) => x.side),
    ),
  ])
}

/**
 * DF668: a loop chamfer at its edge's real height. `levelFrom` (an edge break's On) measures the
 * bevel from that surface; else the material's top along the edge (`edgeHeight`): level, one
 * height; not level, its highest point with the heights as `edge.top`; unknown (on a user plane,
 * every sample in a through cut), the face `g` was built at (the earlier rule). A blind edge's
 * depth (`edge.depth`, below `onZ`) keeps its floor where the edge operation cut it (`edgeOnZ`
 * minus its depth). A chamfer measured from its real height is added to `ctx.realHeight`: its
 * `on` measures nothing, so it is no reference of a construction surface.
 * Doc: docs/modes/edge-chamfers.md#edge-height-df668
 */
function withEdgeHeight(
  op: Extract<Operation, { kind: 'chamfer' }>,
  index: number,
  table: SurfaceTable,
  ctx: { readonly built: readonly OperationGeometry[]; readonly realHeight?: Set<string> },
  g: LoopChamferGeometry,
  edgeOnZ: number | undefined,
): LoopChamferGeometry {
  let onZ: number | undefined
  let top: EdgeTop | undefined
  // On applies to the bevels of its own direction; another face's keep their real height
  const level =
    op.levelFrom === undefined
      ? undefined
      : table.get(op.levelFrom).mapOr<SurfaceEntry | undefined>(undefined, (x) => x)
  if (level !== undefined && level.owner < index && level.direction === (g.direction ?? '+z'))
    onZ = level.faceZ.toNumber()
  else {
    // the surface On names measures only bevels of its direction
    const h = edgeHeight(g, ctx.built)
    if (h.kind === 'level') onZ = h.z
    else if (h.kind === 'varying') {
      onZ = h.max
      top = h.top
    }
  }
  if (onZ === undefined) return g
  ctx.realHeight?.add(op.id)
  const depth = g.edge.depth
  const floor = depth === undefined || edgeOnZ === undefined ? undefined : edgeOnZ - depth
  return {
    ...g,
    onZ,
    edge: {
      ...g.edge,
      ...(depth === undefined
        ? {}
        : { depth: floor === undefined ? depth : Math.max(onZ - floor, MIN_EDGE_DEPTH) }),
      ...(top === undefined ? {} : { top }),
    },
  }
}

/**
 * RE4: the height of a round edge's mouth: a cut after the hole (a facing, a pocket round it) has
 * lowered it below the face the chamfer stands on. Not level, or not known: that face.
 */
function mouthHeight(
  op: Extract<Operation, { kind: 'chamfer' }>,
  on: SurfaceEntry,
  ctx: { readonly built: readonly OperationGeometry[]; readonly realHeight?: Set<string> },
  center: Vec2,
  diameter: number,
): number {
  const face = on.faceZ.toNumber()
  if (on.plane !== undefined || op.levelFrom !== undefined) return face
  const h = edgeHeight(
    {
      edgeOf: op.edgeOf,
      edge: {
        shape: { center, contour: { kind: 'circle', radius: diameter / 2 } },
        side: 'inside',
      },
      direction: on.direction,
    },
    ctx.built,
  )
  if (h.kind !== 'level' || Math.abs(h.z - face) <= EDGE_LEVEL_TOLERANCE) return face
  ctx.realHeight?.add(op.id)
  return h.z
}

/** DF668: the least wall a blind edge keeps below its real height (mm). */
const MIN_EDGE_DEPTH = 1e-3

/**
 * Where a loop chamfer's bevel sits (edge-chamfers.md E2): the face of `on`, or, when `on` is a
 * stock face that earlier facings of its direction cut down, the deepest such floor: the top of
 * the material along the edge (a part's outline profiled from `stock.top` after a top facing).
 */
function materialTopZ(
  onId: string,
  on: { readonly faceZ: { toNumber(): number }; readonly direction: Direction },
  before: readonly Operation[],
  table: SurfaceTable,
): number {
  let z = on.faceZ.toNumber()
  if (!onId.startsWith('stock.')) return z
  for (const f of before) {
    if (f.kind !== 'facing') continue
    const floor = table.get(`${f.id}.floor`)
    if (floor.isNone() || floor.unwrap().direction !== on.direction) continue
    z = Math.min(z, floor.unwrap().faceZ.toNumber())
  }
  return z
}

/**
 * The circular edge a chamfer bevels (design-v0.4.md § Chamfer operation): the mouth of the
 * drilling, circle pocket or inside circle profile `edgeOf` among `before`, as its axis `[u, v]` and diameter (float64
 * mm, as that operation's own geometry input). Undefined: no such round operation.
 */
export function chamferEdge(
  before: readonly Operation[],
  edgeOf: string,
): { center: readonly [number, number]; diameter: number } | undefined {
  const e = before.find((o) => o.id === edgeOf)
  const diameter = circularEdgeDiameter(e)
  if (e === undefined || diameter === undefined) return undefined
  if (e.kind === 'drilling') return { center: vec2(e.center), diameter: diameter.canonical }
  if (e.kind === 'pocket' || e.kind === 'profile')
    return { center: shapeCentre(e.shape), diameter: diameter.canonical }
  return undefined
}

/** DF678: a chamfer's tip limit in a through hole, as a geometry field (absent without one). */
function tipRoom(
  op: Extract<Operation, { kind: 'chamfer' }>,
  ops: readonly Operation[],
  table: SurfaceTable,
): { tipLimit?: number } {
  const tipLimit = chamferTipLimit(op, ops, table)
  return tipLimit === undefined ? {} : { tipLimit }
}

/** DF429, DF679: `g` with the walls around it that the operations `built` before it left. */
function withRecess(
  g: OperationGeometry,
  op: Operation,
  ops: readonly Operation[],
  built: readonly OperationGeometry[],
  stock: Stock,
  port: Region2dPort | undefined,
): OperationGeometry {
  const recess = chamferRecess(g, op, ops, built, stockSize(stock), port)
  return recess === undefined || g.kind !== 'chamfer' ? g : { ...g, recess }
}

/**
 * The walls around the chamfer `op` (its geometry `g`) that the operations `built` before it left;
 * undefined without any. `cut`: those of them a plan makes before it (`chamferWalls`). Without the
 * 2D layer (`port`) no profile's slot is known, and what it cut counts as standing (DF1128).
 */
export function chamferRecess(
  g: OperationGeometry,
  op: Operation,
  ops: readonly Operation[],
  built: readonly OperationGeometry[],
  stock: StockSize,
  port: Region2dPort | undefined,
  cut?: (id: string) => boolean,
): ChamferRecess | undefined {
  // a stepped chamfer's end mill stays within its chamfer
  if (g.kind !== 'chamfer' || op.kind !== 'chamfer' || op.stepdown.isSome()) return undefined
  const recess = recessOf(
    chamferWalls(g, built, stock, cut, port === undefined ? undefined : (o) => slotOf(o, port)),
    chamferHole(op, ops),
    filletRays(g, built, stock),
  )
  if (recess === undefined || isLoopChamfer(g) || g.plane !== undefined) return recess
  // DF1168, DF1299 (grooves): a hole's own countersink has no edges in the evaluation
  return isEdgeBreak(op, (id) => ops.find((o) => o.id === id))
    ? { ...recess, followed: true }
    : recess
}

/** The slot band of a profile (DF1128), kept per geometry input; undefined where it fails. */
function slotOf(o: ProfileGeometry, port: Region2dPort): Region | undefined {
  const known = slotsOf.get(o)
  if (known?.port === port) return known.band
  const { closed, region, chains } = profileLoops(o)
  const outline: Outline = closed
    ? { kind: 'region', region }
    : { kind: 'path', path: chains[0] ?? { elements: [] } }
  const band = slotBand(port, outline, o.side, o.slotWidth)
  if (band.isErr()) return undefined
  slotsOf.set(o, { port, band: band.unwrap() })
  return band.unwrap()
}
const slotsOf = new WeakMap<ProfileGeometry, { port: Region2dPort; band: Region }>()

function bug(op: Operation, message: string): AppResult<never> {
  return fail('internal.unexpected', message, {
    where: 'toGeometryInput',
    data: { operationId: op.id },
  })
}

/**
 * DF147 SL4: the groove a one-sided chamfer bevels, without its side: a through Line's slot (one
 * element, open ends led out), a Line's groove with a depth (one element, capped ends, its
 * shallowest depth the floor), a profile `on`'s groove (its path, or its loop counter-clockwise;
 * the slot width; a blind depth or the height above its tabs the floor). `material`: the stock
 * below the face. Undefined when `built` is not such a groove.
 * Doc: docs/modes/engraved-patterns.md#implementation-sl3sl4
 */
export function grooveWall(
  built: OperationGeometry | undefined,
  edge: Operation | undefined,
  material: number,
): Omit<ChamferWall, 'side'> | undefined {
  if (built?.kind === 'line') {
    const outline = shapeOutline(built.paths[0]!)
    const element = outline.kind === 'path' ? outline.path.elements[0] : undefined
    if (element === undefined || built.paths.length !== 1 || 'min' in built.depth) return undefined
    const halfWidth = built.cutter.diameter / 2
    if (built.through === true) return { elements: [element], halfWidth }
    return {
      elements: [element],
      halfWidth,
      capped: true,
      floor: Math.min(built.depth.start, built.depth.end),
    }
  }
  if (built?.kind !== 'profile' || built.side !== 'on' || edge?.kind !== 'profile') return undefined
  const { chain, closed } = profileChain(built)
  if (chain.elements.length === 0) return undefined
  const loop = closed && signedArea(chain) < 0 ? reverseLoop(chain) : chain
  const tabs =
    closed &&
    built.depth === undefined &&
    (built.tabs.positions !== undefined ? built.tabs.positions.length > 0 : built.tabs.count > 0)
  const floor =
    built.depth !== undefined ? built.depth : tabs ? material - built.tabs.thickness : undefined
  return {
    elements: loop.elements,
    ...(closed ? { closed: true as const } : {}),
    halfWidth: built.slotWidth / 2,
    capped: true,
    ...(floor === undefined ? {} : { floor }),
  }
}
