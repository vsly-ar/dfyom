/**
 * Per operation: removal, cut and retained labelled meshes plus its surface table. Each
 * operation is built in its face frame (`u` → x, `v` → y, `n` → z, its stock face at z = 0, the
 * stock as `localStock`) exactly as a top operation, then every vertex is placed into the part
 * frame in float64 (before the float32 mesh I/O). v0.1 contours use the offset-loft; general
 * shapes (v0.3) the labelled prisms of `shape-solids.ts`.
 * Doc: docs/architecture/geometry.md#building-the-solids, #non-top-faces-v02,
 * docs/architecture/shapes.md#geometry-for-shape-operations
 */
import { barMesh, isBar } from './stock-shape'
import { AppError } from '../../shared/errors/app-error'
import { ctx, Err, fail, Ok, type AppResult } from '../../shared/result'
import { arcSegments, contourElements, offsetContour, type ContourLabel } from './contour'
import { faceFrame, localStock, type Direction, type FaceFrame } from './face'
import { regionPocket } from './outline'
import {
  AIR,
  localSolids,
  Table,
  type LocalMesh,
  type LocalSolids as LocalSolidsOf,
  type SurfaceTable,
} from './local-solids'
import { offsetBand, offsetLoft, type LabelledMesh } from './loft'
import {
  CHORD_TOLERANCE,
  EPSILON,
  OVERSHOOT,
  applyPlacement,
  chamferDepth,
  chamferTerraces,
  isAnalyticOperation,
  isLoopChamfer,
  isWallChamfer,
  tabHeightAt,
  type CircleChamferGeometry,
  type AnalyticContour as Contour,
  type AnalyticOperation,
  type AnalyticShape,
  type Level,
  type CutLimit,
  type OperationGeometry,
  type PartGeometryInput,
  type OperationPlane,
  type StockGeometry,
  type Vec2,
  type Vec3,
  placeAt,
} from './model'
import { stockBoxIn } from './plane'
import { tiledBox, type Triangulate } from './prism'
import { shapePocket, shapeProfile } from './shape-solids'
import { loopChamferSolids } from './chamfer-solids'
import { lineSolids } from './line'
import { wallChamferSolids } from './wall-chamfer-solids'
import { analyticTabCentres } from './tab-hold'
import type { Region2dPort } from './2d/port'

export { AIR, type SurfaceTable } from './local-solids'

/**
 * A mesh with its vertices in the part frame: placed from its face frame in float64 before the
 * float32 mesh I/O, so one part-frame value rounds to the same float32 in every mesh and walls of
 * two directions meet as exactly as levels do (docs/architecture/shapes.md#geometry-for-shape-operations).
 */
export interface PlacedMesh {
  readonly mesh: LabelledMesh
}

/** What building needs besides the operation: caps' triangulator, the 2D port for general shapes. */
export interface BuildContext {
  readonly triangulate: Triangulate
  /** Required by general shapes (named, rotated, `on`, blind, tab positions); a host bug without. */
  readonly region2d?: Region2dPort
  /** `CutLimit.uncut` of the operation built. */
  readonly uncut?: readonly number[]
}

type LocalSolids = LocalSolidsOf<AnalyticShape>

/** One operation's solids: (∪ removal − ∪ cut) − ∪ retained. */
export interface OperationSolids {
  readonly id: string
  /** Approach direction (the stock: `+z`). */
  readonly direction: Direction
  /**
   * Where the meshes were built: the face frame of the direction at its stock face, or (SM-10b)
   * a user plane's frame moved to the stock's corner and top seen from the plane.
   */
  readonly frame: FaceFrame
  /** SM-10b: the user plane the operation stands on; absent = an axis face. */
  readonly plane?: string
  readonly surfaces: SurfaceTable
  readonly removal: readonly PlacedMesh[]
  /** Subtracted from the removal (the kept side of a profile slot). */
  readonly cut: readonly PlacedMesh[]
  /** Retained regions (tabs); fillets are built into their loft instead. */
  readonly retained: readonly PlacedMesh[]
  /** Nominal retained regions (no overshoot) for the `dfm.retainedRemoved` check. */
  readonly nominal: readonly NominalRegion[]
  /** Boxes the cut is limited to (`limitedTo`); absent = none. */
  readonly within?: readonly PlacedMesh[]
}

/** `solids` cutting only inside the boxes of `limit` (part frame), their faces air. */
export function limitedTo(solids: OperationSolids, limit: CutLimit | undefined): OperationSolids {
  if (limit?.within === undefined) return solids
  return {
    ...solids,
    within: limit.within.map((b) => ({ mesh: tiledBox(b.min, b.max, () => AIR) })),
  }
}

/**
 * A retained region at its nominal size: a tab across exactly the slot, or a floor fillet's
 * zone (the prism `zf..zf + f` minus the pocket's own removal, when `minusRemoval`).
 */
export interface NominalRegion {
  /** Region role, e.g. `tab[0]`, `floorFillet`. */
  readonly region: string
  /** The operation parameter that makes it, e.g. `tabs`, `floorRadius`. */
  readonly parameter: string
  readonly mesh: PlacedMesh
  readonly minusRemoval: boolean
  /**
   * Removals of the same direction whose bounds lie inside this shape (u, v of the face frame)
   * cannot reach the region.
   */
  readonly clearInside?: AnalyticShape
}

/** Half the narrowest size: the largest inward offset a contour allows. */
export function inradius(c: Contour): number {
  return c.kind === 'circle' ? c.radius : Math.min(c.length, c.width) / 2
}

/**
 * An `inside` profile whose slot covers the whole opening (the inset left inside the slot is
 * within the chord tolerance): no offcut, so no tabs are built.
 */
export function slotCoversOpening(op: Extract<OperationGeometry, { kind: 'profile' }>): boolean {
  if (!isAnalyticOperation(op)) return false
  return op.side === 'inside' && inradius(op.shape.contour) - op.slotWidth <= CHORD_TOLERANCE
}

/** True if some operation needs the general builders, and so the 2D port. */
export function needsRegion2d(input: PartGeometryInput): boolean {
  return input.operations.some((op) => 'general' in builderOf(op))
}

const key = (l: ContourLabel): string => `${l.role}[${l.index}]`

/**
 * `wall[i]` and `corner[i]` roles of a contour, leaving out elements of zero size
 * (`corner[i]` when `cornerRadius` = 0, walls of zero length). Returns label → face index.
 */
function contourRoles(table: Table, contour: Contour): (l: ContourLabel) => number {
  const index = new Map<string, number>()
  const els = contourElements(contour)
  // design order: walls first, then corners, each by index
  const sorted = [...els].sort(
    (a, b) =>
      (a.label.role === 'wall' ? 0 : 1) - (b.label.role === 'wall' ? 0 : 1) ||
      a.label.index - b.label.index,
  )
  for (const e of sorted) {
    const size = e.kind === 'line' ? Math.hypot(e.to[0] - e.from[0], e.to[1] - e.from[1]) : e.radius
    if (size > EPSILON) index.set(key(e.label), table.add(key(e.label)))
  }
  return (l) => index.get(key(l)) ?? AIR
}

/**
 * The raw stock: a round bar's facets (`barMesh`, DF1532), or a box `0..L × 0..W × −T..0` with `stock.top`, `.bottom`, `.side[0..3]`, every face in tiles of
 * ≈ `FACE_TILE` (each tile its own face id, all mapped to the face's role).
 */
export function stockSolids(stock: StockGeometry): AppResult<OperationSolids> {
  const table = new Table()
  const mesh = isBar(stock)
    ? barMesh(stock, (f) => table.add(f))
    : tiledBox([0, 0, -stock.thickness], [stock.length, stock.width, 0], (f) => table.add(f))
  return Ok(
    placedBy(
      faceFrame('+z', stock),
      '+z',
      result('stock', table, { removal: [{ mesh, at: [0, 0, 0] }] }),
    ),
  )
}

/**
 * The operation's solids: built in the face frame of its direction against the stock seen from
 * there (`localStock`: face rectangle, extent along `n`), then placed by the face frame.
 */
export function operationSolids(
  op: OperationGeometry,
  stock: StockGeometry,
  context: BuildContext,
): AppResult<OperationSolids> {
  const direction = op.direction ?? '+z'
  if (op.plane !== undefined)
    return planeSolids(op, op.plane, stock, context).mapErr(
      ctx('operationSolids', { operation: op.id, kind: op.kind, plane: op.plane.id }),
    )
  return build(op, localStock(direction, stock), context)
    .map((local) => sloped(op, local))
    .map((local) => placedBy(faceFrame(direction, stock), direction, local))
    .mapErr(ctx('operationSolids', { operation: op.id, kind: op.kind }))
}

/**
 * SM-10b: an operation on a user plane, built as on a face: the stock seen from the plane is a
 * turned box, so the build frame is the plane's frame moved to that box's lowest (u, v) and its
 * highest w (the box's top as the "stock face", z = 0, its depth along `n` the extent). The
 * operation's positions and `onZ` (plane frame, 0 on the plane) shift into it; everything above
 * the floor up to the box's top plus the overshoot is removed, as on a face. Placed in float64.
 * Doc: docs/architecture/stock-model.md#the-user-plane-design
 */
function planeSolids(
  op: OperationGeometry,
  plane: OperationPlane,
  stock: StockGeometry,
  context: BuildContext,
): AppResult<OperationSolids> {
  const box = stockBoxIn(plane.frame, stock)
  const [u0, v0, top] = [box.lo[0], box.lo[1], box.hi[2]]
  const local: StockGeometry = {
    length: box.hi[0] - u0,
    width: box.hi[1] - v0,
    thickness: top - box.lo[2],
  }
  const shift = (p: Vec2): Vec2 => [p[0] - u0, p[1] - v0]
  const shifted = ((): OperationGeometry | undefined => {
    switch (op.kind) {
      case 'facing':
        // everything above the floor: a bevel from the hinge edge
        return op.region === undefined ? { ...op, depth: op.depth + top } : undefined
      case 'pocket':
        return op.through === true
          ? undefined
          : { ...op, onZ: op.onZ - top, shape: { ...op.shape, center: shift(op.shape.center) } }
      case 'drilling':
        return { ...op, onZ: op.onZ - top, center: shift(op.center) }
      case 'chamfer':
        // DF408: a round edge's cone at its mouth (a faced plane or a floor on it)
        return 'center' in op ? { ...op, onZ: op.onZ - top, center: shift(op.center) } : undefined
      case 'profile':
        // DF407: from the box's top down to its depth below the plane (blind), or through the
        // box's bottom; no tabs on a plane (planeRefusal)
        return {
          ...op,
          shape: { ...op.shape, center: shift(op.shape.center) },
          ...(op.depth === undefined ? {} : { depth: op.depth + top }),
        }
      case 'line':
        // DF274: an engraved pattern's Line on a plane (Fold)
        return op.through === true
          ? undefined
          : {
              ...op,
              onZ: op.onZ - top,
              paths: op.paths.map((p) => ({ ...p, center: shift(p.center) })),
              ...(op.within === undefined
                ? {}
                : { within: { min: shift(op.within.min), max: shift(op.within.max) } }),
            }
      default:
        return undefined
    }
  })()
  if (shifted === undefined)
    return fail('internal.unexpected', `${op.id}: this operation cannot stand on a plane`, {
      where: 'operationSolids',
      data: { operationId: op.id, kind: op.kind, plane: plane.id },
    })
  const direction = op.direction ?? '+z'
  return build(shifted, local, context).map((l) => ({
    ...placedBy(placeAt(plane.frame, [u0, v0, top]), direction, l),
    plane: plane.id,
  }))
}

/**
 * DF280: a sloped floor's removal: built flat at the shallowest floor (`zf = onZ − depth`), then
 * every vertex moved along the face normal so `zf` goes onto the sloped plane and the top
 * (`OVERSHOOT`) stays, raised only where the plane rises past it beyond the stock (outside the
 * hinge edge). (u, v) never move: the walls stay vertical, the floor stays planar.
 * Doc: docs/modes/sloped-floor.md#model
 */
function sloped(op: OperationGeometry, local: LocalSolids): LocalSolids {
  if ((op.kind !== 'pocket' && op.kind !== 'facing') || op.slope === undefined) return local
  const slope = op.slope
  const zf = (op.kind === 'pocket' ? op.onZ : 0) - op.depth
  const top = OVERSHOOT
  const move = ({ mesh, at }: LocalMesh): LocalMesh => {
    const p = mesh.positions
    const out = new Float64Array(p.length)
    for (let i = 0; i < p.length; i += 3) {
      const u = p[i]! + at[0]
      const v = p[i + 1]! + at[1]
      const z = p[i + 2]! + at[2]
      const floor = slope.z0 + slope.gradient[0] * u + slope.gradient[1] * v
      const roof = Math.max(top, floor + OVERSHOOT)
      const t = (z - zf) / (top - zf)
      out[i] = p[i]!
      out[i + 1] = p[i + 1]!
      out[i + 2] = floor + t * (roof - floor) - at[2]
    }
    return { mesh: { ...mesh, positions: out }, at }
  }
  return { ...local, removal: local.removal.map(move) }
}

/** Solids built in the face frame of a direction, placed into the part. */
export const placedSolids = (
  direction: Direction,
  stock: StockGeometry,
  local: LocalSolids,
): OperationSolids => placedBy(faceFrame(direction, stock), direction, local)

/** Every mesh's vertices placed by `frame` into the part frame (float64). */
function placedBy(frame: FaceFrame, direction: Direction, local: LocalSolids): OperationSolids {
  const place = ({ mesh, at }: LocalMesh): PlacedMesh => {
    const t = placeAt(frame, at)
    const p = mesh.positions
    const positions = new Float64Array(p.length)
    for (let i = 0; i < p.length; i += 3) {
      const q = applyPlacement(t, [p[i]!, p[i + 1]!, p[i + 2]!])
      positions[i] = q[0]
      positions[i + 1] = q[1]
      positions[i + 2] = q[2]
    }
    return { mesh: { ...mesh, positions } }
  }
  return {
    id: local.id,
    direction,
    frame,
    surfaces: local.surfaces,
    removal: local.removal.map(place),
    cut: local.cut.map(place),
    retained: local.retained.map(place),
    nominal: local.nominal.map((r) => ({ ...r, mesh: place(r.mesh) })),
  }
}

type GeneralContext = BuildContext & { readonly region2d: Region2dPort }
/** What makes an operation's solids: a builder of its own, or a general one, which needs the 2D port. */
type Builder =
  | { readonly own: (stock: StockGeometry) => AppResult<LocalSolids> }
  | { readonly general: (c: GeneralContext, stock: StockGeometry) => AppResult<LocalSolids> }

/** The one place that says which operations need the 2D port (`needsRegion2d` asks it too, DF1482). */
function builderOf(op: OperationGeometry): Builder {
  switch (op.kind) {
    case 'facing': {
      if (op.region === undefined) return { own: (stock) => facing(op, stock) }
      // DF145: a region facing removes as a pocket of its region from the face (walls by the
      // pocket's roles; those past the stock edge cut air)
      return builderOf(regionPocket(op, op.region))
    }
    case 'pocket':
      if (isAnalyticOperation(op)) return { own: () => pocket(op) }
      return { general: (c) => shapePocket(op, c, c.uncut) }
    case 'drilling':
      return { own: (stock) => drilling(op, stock) }
    case 'chamfer':
      if (isLoopChamfer(op)) return { general: (c) => loopChamferSolids(op, c) }
      if (isWallChamfer(op)) return { own: (stock) => wallChamferSolids(op, stock) }
      return { own: () => chamfer(op) }
    case 'profile':
      if (isAnalyticOperation(op)) return { own: (stock) => profile(op, stock) }
      return { general: (c, stock) => shapeProfile(op, stock, c) }
    case 'line':
      return { own: () => lineSolids(op) }
    case 'mark':
    case 'surfaceFinish':
      // DF234 LZ7: removes nothing (evaluatePart leaves it out)
      return { own: () => Ok(result(op.id, new Table(), { removal: [] })) }
  }
}

function build(
  op: OperationGeometry,
  stock: StockGeometry,
  context: BuildContext,
): AppResult<LocalSolids> {
  const builder = builderOf(op)
  if ('own' in builder) return builder.own(stock)
  return general(op, context).andThen((c) => builder.general(c, stock))
}

/** The context of the general builders; without the 2D port a host bug. */
function general(op: OperationGeometry, context: BuildContext): AppResult<GeneralContext> {
  if (context.region2d === undefined)
    return fail('internal.unexpected', `${op.id}: a shape operation needs the 2D port`, {
      where: 'operationSolids',
      data: { operationId: op.id },
    })
  return Ok({ ...context, region2d: context.region2d })
}

const result = localSolids<AnalyticShape>

function facing(
  op: Extract<OperationGeometry, { kind: 'facing' }>,
  stock: StockGeometry,
): AppResult<LocalSolids> {
  const table = new Table()
  // the floor in tiles (later cuts cross it), the faces outside the stock air
  const mesh = tiledBox(
    [-OVERSHOOT, -OVERSHOOT, -op.depth],
    [stock.length + OVERSHOOT, stock.width + OVERSHOOT, OVERSHOOT],
    (f) => (f === 'bottom' ? table.add('floor') : AIR),
  )
  return Ok(result(op.id, table, { removal: [{ mesh, at: [0, 0, 0] }] }))
}

/** Levels (0, ov) → (0, zf + f) → fillet levels φₖ → (f, zf). */
function pocketLevels(zf: number, f: number): Level[] {
  const levels: Level[] = [{ offset: 0, z: OVERSHOOT }]
  if (f <= EPSILON) return [...levels, { offset: 0, z: zf }]
  levels.push({ offset: 0, z: zf + f })
  const n = arcSegments(f, Math.PI / 2)
  for (let k = 1; k <= n; k++) {
    const phi = (k * Math.PI) / (2 * n)
    levels.push({ offset: f * (1 - Math.cos(phi)), z: zf + f * (1 - Math.sin(phi)) })
  }
  return levels
}

function pocket(op: AnalyticOperation<'pocket'>): AppResult<LocalSolids> {
  const table = new Table()
  // a through pocket (patterns P4): no floor, past the opposite face
  const floor = op.through === true ? AIR : table.add('floor')
  const role = contourRoles(table, op.shape.contour)
  const fillet = op.floorRadius > EPSILON ? table.add('floorFillet') : AIR
  const zf = op.onZ - op.depth - (op.through === true ? OVERSHOOT : 0)
  const at: Vec3 = [op.shape.center[0], op.shape.center[1], 0]
  const removal = offsetLoft(op.shape.contour, pocketLevels(zf, op.floorRadius), {
    band: (k, l) => (k === 0 ? role(l) : fillet),
    top: AIR,
    bottom: floor,
  })
  if (removal.isErr() || op.floorRadius <= EPSILON)
    return removal.map((mesh) => result(op.id, table, { removal: [{ mesh, at }] }))
  // nominal fillet zone: the prism zf..zf + f minus this loft (same flattening at offset 0)
  const zone = offsetLoft(
    op.shape.contour,
    [
      { offset: 0, z: zf + op.floorRadius },
      { offset: 0, z: zf },
    ],
    { band: () => AIR, top: AIR, bottom: AIR },
  )
  // the zone lies between the contour and its inset by f: removals inside the inset miss it
  const inset = offsetContour(op.shape.contour, op.floorRadius)
  return zone.map((z) =>
    result(op.id, table, {
      removal: [{ mesh: removal.unwrap(), at }],
      nominal: [
        {
          region: 'floorFillet',
          parameter: 'floorRadius',
          mesh: { mesh: z, at },
          minusRemoval: true,
          ...(inset.isSome() && {
            clearInside: { center: op.shape.center, contour: inset.unwrap() },
          }),
        },
      ],
    }),
  )
}

function drilling(
  op: Extract<OperationGeometry, { kind: 'drilling' }>,
  stock: StockGeometry,
): AppResult<LocalSolids> {
  const table = new Table()
  const wall = table.add('wall')
  const bottom = op.bottom.kind === 'through' ? AIR : table.add('bottom')
  const r = op.diameter / 2
  const levels: Level[] = [{ offset: 0, z: OVERSHOOT }]
  switch (op.bottom.kind) {
    case 'through':
      levels.push({ offset: 0, z: -stock.thickness - OVERSHOOT })
      break
    case 'flat':
      levels.push({ offset: 0, z: op.onZ - op.bottom.depth })
      break
    case 'drillPoint': {
      const zf = op.onZ - op.bottom.depth
      const half = (op.bottom.pointAngle / 2) * (Math.PI / 180)
      levels.push({ offset: 0, z: zf }, { offset: r, z: zf - r / Math.tan(half) })
      break
    }
  }
  return offsetLoft({ kind: 'circle', radius: r }, levels, {
    band: (k) => (k === 0 ? wall : bottom),
    top: AIR,
    bottom,
  }).map((mesh) =>
    result(op.id, table, {
      removal: [{ mesh, at: [op.center[0], op.center[1], 0] }],
    }),
  )
}

/**
 * How far a chamfer's cone runs on past the edge diameter, into the edge operation's empty
 * removal (mm): more than both rings' chord sagitta, so the cone meets the edge's wall inside
 * the hole and leaves no film of stock.
 */
export const CHAMFER_RUN_IN = 4 * CHORD_TOLERANCE

/**
 * A chamfer (v0.4): the cone frustum from the face (`diameter`) down past the edge's diameter,
 * or, stepped (F7), the terraces the end mill cuts (`chamferTerraces`, a stack of cylinders),
 * built around the edge's axis in the same face frame as the edge, so both are placed by the same
 * float64 transform (coaxial). Above the face a cylinder of `diameter` up to the overshoot (the
 * mouth's column is the edge's own removal); the bottom cap lies inside the edge's removal, but is
 * labelled `cone`: a cone reaching a blind edge's floor ends on it (DF183).
 * Doc: docs/modes/design-v0.4.md#implementation-c2
 */
function chamfer(op: CircleChamferGeometry): AppResult<LocalSolids> {
  const table = new Table()
  const cone = table.add('cone')
  const R = op.diameter / 2
  const runIn = Math.min(CHAMFER_RUN_IN, op.edgeDiameter / 4)
  const tan = Math.tan(((op.angle / 2) * Math.PI) / 180)
  const terraces = op.stepdown === undefined ? undefined : chamferTerraces(op, op.stepdown)
  const levels: Level[] = [
    { offset: 0, z: OVERSHOOT },
    { offset: 0, z: op.onZ },
  ]
  if (terraces === undefined)
    levels.push({
      offset: R - op.edgeDiameter / 2 + runIn,
      z: op.onZ - chamferDepth(op) - runIn / tan,
    })
  else {
    // F7: per terrace its wall down to its floor, then the floor in to the next wall; the last
    // floor (at the cone depth) runs on into the hole
    terraces.radii.forEach((r, k) => {
      const floor = op.onZ - (k + 1) * terraces.height
      levels.push({ offset: R - r, z: floor })
      const next = terraces.radii[k + 1]
      levels.push({
        offset: next === undefined ? R - op.edgeDiameter / 2 + runIn : R - next,
        z: floor,
      })
    })
  }
  return offsetLoft({ kind: 'circle', radius: R }, levels, {
    band: () => cone,
    top: AIR,
    // DF183: the cap lies in the edge's removal, except where the cone reaches a blind edge's
    // floor (`dfm.chamferTooDeep`): there it ends in the material, so it is the cone's too
    bottom: cone,
  }).map((mesh) =>
    result(op.id, table, { removal: [{ mesh, at: [op.center[0], op.center[1], 0] }] }),
  )
}

function profile(op: AnalyticOperation<'profile'>, stock: StockGeometry): AppResult<LocalSolids> {
  const table = new Table()
  const offcut = table.add('offcut')
  const shape = op.shape.contour
  const role = contourRoles(table, shape)
  const T = stock.thickness
  const at: Vec3 = [op.shape.center[0], op.shape.center[1], 0]
  const s = op.slotWidth
  const outside = op.side === 'outside'

  // removal prism: −T − ov..ov, inscribed; kept-side prism: −T − 2ov..2ov, circumscribed
  const removalLevels = [
    { offset: 0, z: OVERSHOOT },
    { offset: 0, z: -T - OVERSHOOT },
  ]
  const cutLevels = [
    { offset: 0, z: 2 * OVERSHOOT },
    { offset: 0, z: -T - 2 * OVERSHOOT },
  ]
  const prism = (c: Contour, levels: Level[], face: (l: ContourLabel) => number, cut: boolean) =>
    offsetLoft(
      c,
      levels,
      { band: (_k, l) => face(l), top: AIR, bottom: AIR },
      cut ? 'circumscribed' : 'inscribed',
    )

  // inside profile whose slot covers the opening (an inset within the chord tolerance counts):
  // no offcut, and nothing for tabs to hold
  const covers = slotCoversOpening(op)
  const tabCount = covers ? 0 : op.tabs.count
  const offset = (d: number): AppResult<Contour> =>
    offsetContour(shape, d).okOr(
      new AppError('geometry.evaluation', 'profile offset passes the shape center', {
        issues: [
          {
            path: ['slotWidth'],
            rule: 'loftInvalid',
            message: 'offset passes the shape center',
            params: { offset: d },
          },
        ],
        where: 'operationSolids',
      }),
    )

  const tabTable = Array.from({ length: tabCount }, (_, i) => ({
    top: table.add(`tab[${i}].top`),
    end: [table.add(`tab[${i}].end[0]`), table.add(`tab[${i}].end[1]`)] as const,
  }))

  const removal = outside
    ? offset(-s).andThen((c) => prism(c, removalLevels, () => offcut, false))
    : prism(shape, removalLevels, role, false)
  if (removal.isErr()) return Err(removal.unwrapErr())

  const cut: LocalMesh[] = []
  if (outside || !covers) {
    const kept = outside
      ? prism(shape, cutLevels, role, true)
      : offset(s).andThen((c) => prism(c, cutLevels, () => offcut, true))
    if (kept.isErr()) return Err(kept.unwrapErr())
    cut.push({ mesh: kept.unwrap(), at })
  }

  // tabs: offset bands across the slot plus ov on both sides, up from below the stock bottom to
  // the tab top above the material left under the slot (`throughDepth`, DF50)
  // DF965: each tab's own top (`tabHeightAt`)
  const tabTopAt = (i: number) => -(op.throughDepth ?? T) + tabHeightAt(op, i)
  const room = inradius(shape)
  const inner = outside ? Math.min(OVERSHOOT, room / 2) : s + Math.min(OVERSHOOT, (room - s) / 2)
  const outer = outside ? -s - OVERSHOOT : -OVERSHOOT
  const retained: LocalMesh[] = []
  const nominal: LocalSolids['nominal'][number][] = []
  // the count rule's centres, tabs over free sides moved (design-v0.4.md#tabs-relocate-off-free-sides-tb1)
  const { centres } = analyticTabCentres(op, stock, tabCount)
  for (let i = 0; i < tabCount; i++) {
    const c = centres[i]!
    const tabTop = tabTopAt(i)
    const along = { from: c - op.tabs.width / 2, to: c + op.tabs.width / 2 }
    const band = offsetBand(
      shape,
      { ...along, inner, outer, bottom: -T - 2 * OVERSHOOT, top: tabTop },
      { top: tabTable[i]!.top, bottom: AIR, side: AIR, end: tabTable[i]!.end },
    )
    // nominal tab: exactly across the slot, from the bottom of the material left under it (the
    // stock bottom unless an earlier setup cleared some, DF50, DF953) to the tab top
    const exact = offsetBand(
      shape,
      {
        ...along,
        inner: outside ? 0 : s,
        outer: outside ? -s : 0,
        bottom: tabTop - op.tabs.thickness,
        top: tabTop,
      },
      { top: AIR, bottom: AIR, side: AIR, end: [AIR, AIR] },
    )
    const both = band.andThen((b) => exact.map((e) => [b, e] as const))
    if (both.isErr()) return Err(both.unwrapErr().withContext('tab', { index: i }))
    const [b, e] = both.unwrap()
    retained.push({ mesh: b, at })
    nominal.push({
      region: `tab[${i}]`,
      parameter: 'tabs',
      mesh: { mesh: e, at },
      minusRemoval: false,
    })
  }
  return Ok(
    result(op.id, table, { removal: [{ mesh: removal.unwrap(), at }], cut, retained, nominal }),
  )
}
