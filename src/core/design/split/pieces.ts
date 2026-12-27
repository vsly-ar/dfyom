/**
 * Mapping a split source part into its pieces (split parts 4a): per non-empty cell a piece part
 * record in its own frame (its blank's front-left top corner) with the source's operations mapped
 * by the doc's table and a generated outline, plus the findings the mapping makes (`cutsFeature`).
 * Pure; the 2D port clips shapes.
 * Doc: docs/modes/split-parts.md#mapping-the-source-into-a-piece,
 * docs/modes/split-parts.md#blanks-and-margins
 */
import { Err, fail, Ok, type AppResult } from '../../../shared/result'
import { markBounds, finishBounds } from '../placed'
import type { Region2dPort } from '../../geometry/2d/port'
import { regionContains } from '../../geometry/2d/measure'
import {
  arcRadius,
  arcSweep,
  chainBounds,
  regionArea,
  type Bounds2,
  type Region,
} from '../../geometry/2d/model'
import { clipWithin, grooveWidth, lineChains, lineMaxDepth } from '../../geometry/line'
import { isLoopChamfer, type DfmWarning, type OperationGeometry } from '../../geometry/model'
import { toGeometryInput } from '../geometry-input'
import type { LoadedPart } from '../load'
import {
  flatDepth,
  fieldContext,
  lineDeepest,
  roughingOperationId,
  roughingOwnerId,
  type Operation,
  placedShapeIds,
  leavesSolid,
} from '../operation'
import type {
  LinePathItemDTO,
  OperationDTO,
  OperationShapeDTO,
  ReliefsDTO,
  PartDTO,
  PointDTO,
  SplitDTO,
} from '../part.dto'
import { orientedShape, shapeDefinition, shapeOrientation } from '../placement'
import { itemToDTO, type AnyShapeDefinition, type ShapeDefinition } from '../shape'
import { itemQuantities, regionItems } from '../shape-import'
import { SHAPE_ITEMS_MAX, type ShapeDTO, type ShapeItemDTO } from '../shape.dto'
import { resolveText } from '../text/resolve'
import { SurfaceTable } from '../surfaces'
import { reliefsToDTO } from '../reliefs'
import { insideCorners, wallOf } from '../../geometry/relief'
import { translateRegion } from '../../geometry/2d/place'
import { oppositeDirection, STOCK_FACE, stockFaceDirection } from '../../geometry/face'
import { operationTools } from '../tool-choice'
import type { UnitSystem } from '../../project/document'
import type { QuantityDTO } from '../../quantity/quantity.dto'
import { parseLiteral } from '../../quantity/parse'
import {
  chainPoints,
  EPS,
  regionBounds,
  rectRegion,
  shapeRegion,
  splitLayout,
  splitNumbers,
  splitNumbersOf,
  type Cell,
  type Layout,
  type Rect,
} from './layout'
import { dowelOperations } from './dowels'
import { keyItems, keyPreviewPoints, planKeys, type KeyPlan, type PathItem } from './keys'
import { lapBounds, lapOperations, lapRect, planLaps, type Lap } from './laps'
import { removals } from './removals'

/** Rounding of computed lengths: 1 µm (exact rationals over 10⁶). */
const MICRO = 1_000_000

/** The design code of every split finding; `params.rule` names the rule (split-parts.md § DFM). */
export const SPLIT_CODE = 'design.split'

export type SplitRule =
  | 'noOutline'
  | 'cutsFeature'
  | 'featureNear'
  | 'thinJoint'
  | 'sliver'
  | 'thinFrame'
  | 'noStock'
  | 'outsideTravel'
  | 'fitsWhole'
  | 'dowelNear'
  | 'dowelFit'
  | 'keyFit'
  | 'splitFramed'
  | 'splitSlope'

export function splitFinding(
  splitId: string,
  rule: SplitRule,
  severity: 'warning' | 'info',
  message: string,
  params: Record<string, number | string | readonly string[] | readonly number[]> = {},
): DfmWarning {
  return {
    code: SPLIT_CODE as DfmWarning['code'],
    severity,
    message,
    operation: splitId,
    params: { rule, ...params },
  }
}

/** One piece as the mapping makes it (ids and the stock snapshot are given when written). */
export interface PiecePlan {
  readonly n: number
  readonly cell: Cell
  /**
   * Blank sizes (mm): the need (bounds + margin per side in X and Y, the band in Z), or the
   * library stock the piece is nested on (4c).
   */
  readonly blank: { readonly length: number; readonly width: number; readonly thickness: number }
  /** The own block's sizes (4a's blank): what a library stock must hold (4c). */
  readonly need: readonly [number, number, number]
  /** Blank thickness above the piece, faced off from the top (4c; 0 on its own block). */
  readonly surplus: number
  /** Source part frame + offset = piece frame (mm). */
  readonly offset: readonly [number, number, number]
  readonly name: string
  readonly operations: OperationDTO[]
  readonly shapes: ShapeDTO[]
}

export interface PiecesResult {
  readonly layout: Layout
  readonly pieces: readonly PiecePlan[]
  readonly findings: readonly DfmWarning[]
  /** The keys on the lines (4b-2; fingers 4d) and why a run has none (half laps' issues too). */
  readonly keys: KeyPlan
  /** The half laps on the lines (4d). */
  readonly laps: readonly Lap[]
  /** The outline's tool Ø (mm) the keys are sized for. */
  readonly outlineTool: number
}

// ── quantities ────────────────────────────────────────────────────────────────────────────

type LengthDTO = QuantityDTO & { kind: 'length' }
type AngleDTO = QuantityDTO & { kind: 'angle' }
const asLength = (q: QuantityDTO) => q as LengthDTO

const round = (mm: number) => Math.round(mm * MICRO) / MICRO

function lengthDTO(mm: number, units: UnitSystem): LengthDTO {
  const n = BigInt(Math.round(mm * MICRO))
  const g = gcd(n < 0n ? -n : n, BigInt(MICRO))
  const num = n / g
  const den = BigInt(MICRO) / g
  const v = Number(num) / Number(den)
  const source = units === 'inch' ? `${+(v / 25.4).toFixed(5)}"` : `${+v.toFixed(4)} mm`
  return {
    kind: 'length',
    source,
    defaultUnit: fieldContext('length', units).defaultUnit,
    exact: { num: num.toString(), den: den.toString() },
  }
}

function angleDTO(deg: number): AngleDTO {
  const n = BigInt(Math.round(deg * MICRO))
  const g = gcd(n < 0n ? -n : n, BigInt(MICRO))
  return {
    kind: 'angle',
    source: `${+deg.toFixed(4)}°`,
    defaultUnit: 'deg',
    exact: { num: (n / g).toString(), den: (BigInt(MICRO) / g).toString() },
  }
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b]
  return a === 0n ? 1n : a
}

const mmOf = (q: QuantityDTO) => Number(BigInt(q.exact.num)) / Number(BigInt(q.exact.den))

/** `q` moved by `delta` mm, exact (the delta rounded to 1 µm). */
function shifted(q: QuantityDTO, delta: number, units: UnitSystem): LengthDTO {
  const d = BigInt(Math.round(delta * MICRO))
  const num = BigInt(q.exact.num) * BigInt(MICRO) + d * BigInt(q.exact.den)
  const den = BigInt(q.exact.den) * BigInt(MICRO)
  const g = gcd(num < 0n ? -num : num, den)
  const exact = { num: (num / g).toString(), den: (den / g).toString() }
  const v = Number(num / g) / Number(den / g)
  const source = units === 'inch' ? `${+(v / 25.4).toFixed(5)}"` : `${+v.toFixed(4)} mm`
  return { kind: 'length', source, defaultUnit: q.defaultUnit, exact }
}

const isQuantity = (v: unknown): v is QuantityDTO =>
  typeof v === 'object' &&
  v !== null &&
  'exact' in v &&
  'source' in v &&
  'kind' in v &&
  'defaultUnit' in v

/**
 * A deep copy with every formula source replaced by its value (piece operations hold resolved
 * values; the source keeps the expressions, split-parts.md § Mapping).
 */
export function literal<T>(value: T, units: UnitSystem): T {
  if (Array.isArray(value)) return value.map((v: unknown) => literal(v, units)) as T
  if (typeof value !== 'object' || value === null) return value
  if (isQuantity(value)) {
    const ok = parseLiteral(value.source, { kind: value.kind, defaultUnit: value.defaultUnit })
    if (ok.isOk()) return { ...value } as T
    const v = mmOf(value)
    const source =
      value.kind === 'length'
        ? lengthDTO(v, units).source
        : value.kind === 'angle'
          ? `${+v.toFixed(4)}°`
          : `${+v.toFixed(6)}`
    return { ...value, source } as T
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) out[k] = literal(v, units)
  return out as T
}

// ── geometry helpers ──────────────────────────────────────────────────────────────────────

type Dir = '+z' | '-z'

/** The part-frame z range an operation removes (or bevels), and where it starts. */
interface ZRange {
  readonly dir: Dir
  readonly zlo: number
  readonly zhi: number
  readonly through: boolean
}

const overlaps = (a: Rect, b: Bounds2) =>
  a.x0 < b.max[0] - EPS && a.x1 > b.min[0] + EPS && a.y0 < b.max[1] - EPS && a.y1 > b.min[1] + EPS

const inside = (b: Bounds2, r: Rect) =>
  b.min[0] >= r.x0 - EPS &&
  b.max[0] <= r.x1 + EPS &&
  b.min[1] >= r.y0 - EPS &&
  b.max[1] <= r.y1 + EPS

/** Face-frame point (u, v) of a ±z operation → part-frame (x, y). */
const toPart = (dir: Dir, W: number, p: readonly [number, number]): [number, number] =>
  dir === '+z' ? [p[0], p[1]] : [p[0], W - p[1]]

/** Part-frame bounds of face-frame bounds. */
function partBounds(dir: Dir, W: number, b: Bounds2): Bounds2 {
  if (dir === '+z') return b
  return { min: [b.min[0], W - b.max[1]], max: [b.max[0], W - b.min[1]] }
}

/** cos, sin exact at multiples of 90°. */
function cosSin(deg: number): readonly [number, number] {
  const turn = (((deg % 360) + 360) % 360) / 90
  if (Number.isInteger(turn)) return [[1, 0, -1, 0][turn]!, [0, 1, 0, -1][turn]!]
  const r = (deg * Math.PI) / 180
  return [Math.cos(r), Math.sin(r)]
}

/** The inverse of the shape orientation (mirror x, then rotate): rotate back, then mirror. */
function unorient(
  p: readonly [number, number],
  rotation: number,
  mirror: boolean,
): [number, number] {
  const [c, s] = cosSin(rotation)
  const x = c * p[0] + s * p[1]
  const y = -s * p[0] + c * p[1]
  return [mirror ? -x : x, y]
}

const centreOf = (b: Bounds2): [number, number] => [
  (b.min[0] + b.max[0]) / 2,
  (b.min[1] + b.max[1]) / 2,
]

/**
 * A cell's cut (4e) as a closed path item of the part frame: `intersect` on the piece outline's
 * shape, before its keys. Lengths to 1 µm; an arc's radius rounded up, so it still spans its chord.
 */
function cutItem(cut: Region): PathItem {
  const loop = cut.pieces[0]!.outer
  const P = (p: readonly [number, number]): [number, number] => [micro(p[0]), micro(p[1])]
  const segments: PathItem['segments'] = []
  let at = P(loop.elements[0]!.a)
  for (const e of loop.elements) {
    const to = P(e.b)
    if (Math.hypot(to[0] - at[0], to[1] - at[1]) < 1e-3) continue
    segments.push(
      e.kind === 'line'
        ? { kind: 'line', to }
        : {
            kind: 'arc',
            to,
            radius: Math.ceil(arcRadius(e) * 1e6) / 1e6,
            cw: !e.ccw,
            large: Math.abs(arcSweep(e)) > Math.PI,
          },
    )
    at = to
  }
  return { kind: 'path', op: 'intersect', start: P(loop.elements[0]!.a), segments, closed: true }
}

const micro = (v: number) => Math.round(v * 1e6) / 1e6

/** A rectangle holding any centre (a general cell's drilling is placed by its cut, 4e). */
const bigRect: Rect = { x0: -Infinity, x1: Infinity, y0: -Infinity, y1: Infinity }

/**
 * An operation's part-frame bounds against a cell's cut (4e): `inside` it, `miss` (not within its
 * tool Ø of it) or `cross`.
 */
function cutRelation(
  port: Region2dPort,
  cut: Region,
  b: Bounds2,
  tool: number,
): 'inside' | 'miss' | 'cross' {
  const box = rectRegion({ x0: b.min[0], x1: b.max[0], y0: b.min[1], y1: b.max[1] })
  const out = port.difference(box, cut)
  if (out.isOk() && regionArea(out.unwrap()) < 1e-6) return 'inside'
  const grown = port.offset(cut, -tool)
  const meet = grown.isOk() ? port.intersect(box, grown.unwrap()) : undefined
  if (meet !== undefined && meet.isOk() && regionArea(meet.unwrap()) < 1e-6) return 'miss'
  return 'cross'
}

// ── mapping ───────────────────────────────────────────────────────────────────────────────

interface Ctx {
  readonly loaded: LoadedPart
  readonly port: Region2dPort
  readonly geometry: readonly OperationGeometry[]
  readonly table: SurfaceTable
  readonly T: number
  readonly W: number
  readonly split: ReturnType<typeof splitNumbers>
  readonly units: UnitSystem
  readonly footprintBounds: Bounds2
  /** Every cell of the layout (4e: a drilling goes to the first cut holding its centre). */
  readonly cells: readonly Cell[]
  readonly toolDiameter: (op: Operation) => number
  readonly finding: (op: Operation, key: string, message: string) => void
  /** The source's outline operation id (replaced by `<split>_outline` in each piece). */
  readonly outlineId: string | undefined
}

/**
 * The operation's extent in part-frame z. `bevel`: a loop chamfer's real bevel, from the
 * material top at its edge (`onZ`, below a faced stock face, edge-chamfers.md E2) instead of its
 * `on` face: what the split's findings check (E3); the mapping keeps the `on` face's range.
 */
function zRange(c: Ctx, op: Operation, g: OperationGeometry, bevel = false): ZRange | undefined {
  const dir = g.direction ?? '+z'
  if (dir !== '+z' && dir !== '-z') return undefined
  const entry = c.table.get(op.on)
  if (entry.isNone()) return undefined
  const faceZ =
    bevel && g.kind === 'chamfer' && isLoopChamfer(g) ? g.onZ : entry.unwrap().faceZ.toNumber()
  const zOn = dir === '+z' ? faceZ : -c.T - faceZ
  let depth = 0
  let through = false
  switch (op.kind) {
    case 'facing':
      depth = flatDepth(op)
      break
    case 'pocket':
      depth = flatDepth(op)
      break
    case 'drilling':
      if (op.bottom === 'through') through = true
      else depth = op.depth.mapOr(0, (q) => q.canonical)
      break
    case 'profile':
      if (op.depth.isNone()) through = true
      else depth = op.depth.unwrap().canonical
      break
    case 'chamfer': {
      const half = (op.angle.canonical * Math.PI) / 360
      depth = op.width.canonical / Math.tan(half)
      break
    }
    case 'line': {
      // DF147 SL3: a through Line cuts the stock in two
      if (op.depth.kind === 'through') through = true
      else depth = lineDeepest(op.depth)
      break
    }
  }
  if (dir === '+z') return { dir, zhi: zOn, zlo: through ? -c.T : zOn - depth, through }
  return { dir, zlo: zOn, zhi: through ? 0 : zOn + depth, through }
}

/** Where an operation starts in a piece and how deep it goes there. */
interface ZPlan {
  /** It starts at or beyond the piece's stock face of its direction (`on` becomes that face). */
  readonly fromFace: boolean
  /** It ends at or beyond the opposite face: a through cut in the piece. */
  readonly capped: boolean
  readonly depth: number
}

function zPlan(r: ZRange, zb: number, zt: number): ZPlan | undefined {
  if (r.zlo >= zt - EPS || r.zhi <= zb + EPS) return undefined
  const depth = Math.min(r.zhi, zt) - Math.max(r.zlo, zb)
  if (r.dir === '+z') return { fromFace: r.zhi >= zt - EPS, capped: r.zlo <= zb + EPS, depth }
  return { fromFace: r.zlo <= zb + EPS, capped: r.zhi >= zt - EPS, depth }
}

/**
 * DF234 LZ7 (DF838): a mark has no depth, so `zPlan` (which needs a cut through the band) leaves
 * it out of every piece. It belongs to the band whose face of its direction it lies on or above:
 * zb < z ≤ zt for `+z`, zb ≤ z < zt for `-z` (a mark on a level is the lower band's top).
 */
function markZPlan(r: ZRange, zb: number, zt: number): ZPlan | undefined {
  const z = r.dir === '+z' ? r.zhi : r.zlo
  if (r.dir === '+z' ? z <= zb + EPS || z > zt + EPS : z < zb - EPS || z >= zt - EPS)
    return undefined
  const fromFace = r.dir === '+z' ? z >= zt - EPS : z <= zb + EPS
  return { fromFace, capped: false, depth: 0 }
}

/** Surfaces of piece operations whose floor (bottom, tab tops) is where the source has it. */
function surfaceOwner(on: string): { op: string; role: string } | undefined {
  const m = /^([^.]+)\.(.+)$/.exec(on)
  if (m === null || m[1] === 'stock') return undefined
  return { op: m[1]!, role: m[2]! }
}

interface PieceBuild {
  readonly ops: OperationDTO[]
  readonly shapes: ShapeDTO[]
  /** Mapped operation ids → whether their floor surface is intact (not capped). */
  readonly floors: Map<string, boolean>
  /** Mapped operation ids whose `on` is their source `on` (not moved to the stock face). */
  readonly sameOn: Set<string>
  /**
   * Piece operation ids whose shape the split clipped (a crossing pocket or profile, the
   * generated outline from the source's) → the source's shape shifted into the piece: a loop
   * chamfer on them follows that within the cell (edge-chamfers.md E2, `sourceEdge`).
   */
  readonly clipped: Map<string, OperationShapeDTO>
  /** Source operation ids whose shape the split clipped → their corner reliefs in the piece. */
  readonly reliefs: Map<string, ReliefsDTO | undefined>
  nextShape: number
}

/**
 * A shape's items to clip. A text's are its letters' contours: the piece gets them as a plain
 * shape, as Detach makes them (docs/modes/text.md#split-pieces).
 */
function plainItems(c: Ctx, op: Operation, def: AnyShapeDefinition): AppResult<ShapeDefinition> {
  const text = def[0]
  if (text?.kind !== 'text') return Ok(def as ShapeDefinition)
  return resolveText(c.port, text).andThen((r) =>
    r.kind === 'region'
      ? Ok(regionItems(r.region) as ShapeDefinition)
      : fail('internal.unexpected', `${op.id}: a single-line text has no outline`, {
          where: 'clippedShape',
        }),
  )
}

/**
 * The shape of `op` in the piece, clipped to `rect` (part frame) grown by `grow`: a named shape of
 * the piece with the source definition and an `intersect` rectangle; undefined = nothing left.
 */
function clippedShape(
  c: Ctx,
  op: Extract<Operation, { kind: 'pocket' | 'profile' }>,
  g: Extract<OperationGeometry, { kind: 'pocket' | 'profile' }>,
  dir: Dir,
  rect: Rect,
  grow: number,
  delta: readonly [number, number],
  b: PieceBuild,
  extra: readonly PathItem[] = [],
): AppResult<OperationShapeDTO | undefined> {
  const any = shapeDefinition(op.shape, c.loaded.part.shapes)
  if (any.isErr()) return any
  // a pattern's owned shape is clipped by its record (`patternClip`)
  if (any.unwrap()[0]?.kind === 'pattern')
    return fail('internal.unexpected', `${op.id}: a pattern is clipped by patternClip`, {
      where: 'clippedShape',
    })
  const o = shapeOrientation(op.shape)
  const oriented = orientedShape(c.port, any.unwrap(), o)
  if (oriented.isErr()) return oriented
  const def = plainItems(c, op, any.unwrap())
  if (def.isErr()) return def
  if (def.unwrap().length >= SHAPE_ITEMS_MAX) {
    c.finding(op, `detail:${op.id}`, `${op.name} has too many contours to be cut by a split line`)
    return Ok(undefined)
  }
  const origin: [number, number] = [
    g.shape.center[0] - centreOf(oriented.unwrap().bounds)[0],
    g.shape.center[1] - centreOf(oriented.unwrap().bounds)[1],
  ]
  // the rectangle in the face frame, then in the shape frame
  const u0 = rect.x0 - grow
  const u1 = rect.x1 + grow
  const v0 = dir === '+z' ? rect.y0 - grow : c.W - rect.y1 - grow
  const v1 = dir === '+z' ? rect.y1 + grow : c.W - rect.y0 + grow
  // a scaled placement (D2): face-frame lengths are k times the shape frame's
  const k = o.scale ?? 1
  const toShape = (p: readonly [number, number]): [number, number] => {
    const q = unorient([p[0] - origin[0], p[1] - origin[1]], o.rotation, o.mirror)
    return k === 1 ? q : [q[0] / k, q[1] / k]
  }
  const cs = toShape([(u0 + u1) / 2, (v0 + v1) / 2])
  const rot = o.mirror ? o.rotation : -o.rotation
  const cut = {
    kind: 'rectangle' as const,
    op: 'intersect' as const,
    center: [cs[0], cs[1]] as [number, number],
    length: (u1 - u0) / k,
    width: (v1 - v0) / k,
    cornerRadius: 0,
    ...(Math.abs(rot) > 1e-9 ? { rotation: rot } : {}),
  }
  // key items (4b-2) from the face frame into the shape frame
  const framed = extra.map((it) => framePath(it, toShape, o.mirror, k))
  const def2: ShapeDefinition = [...def.unwrap(), cut, ...framed]
  const clipped = orientedShape(c.port, def2, o)
  if (clipped.isErr()) return Ok(undefined)
  const bb = clipped.unwrap().bounds
  if (bb.max[0] - bb.min[0] < EPS || bb.max[1] - bb.min[1] < EPS) return Ok(undefined)
  const centre: [number, number] = [
    origin[0] + delta[0] + centreOf(bb)[0],
    origin[1] + delta[1] + centreOf(bb)[1],
  ]
  if (op.reliefs !== undefined) {
    const outline = clipped.unwrap().shape
    const mid = centreOf(bb)
    const moved =
      outline.kind === 'region' ? translateRegion(outline.region, [-mid[0], -mid[1]]) : undefined
    b.reliefs.set(
      op.id,
      moved === undefined
        ? undefined
        : clippedReliefs(
            op,
            g,
            { ...g, shape: { center: centre, contour: { kind: 'region', region: moved } } },
            delta,
            c.units,
          ),
    )
  }
  // the piece's shape record: the source items (or the inline shape as one item) and the cut
  const s = op.shape
  const L = (mm: number) => lengthDTO(mm, c.units)
  let items: ShapeItemDTO[]
  if (s.kind === 'named') {
    const src = c.loaded.dto.shapes?.find((x) => x.id === s.shapeId)
    if (src === undefined) return Ok(undefined)
    if (src.text === undefined) items = literal(src.items, c.units)
    else {
      const letters = itemQuantities(def.unwrap(), c.units)
      if (letters.isErr()) return Err(letters.unwrapErr())
      items = letters.unwrap().map(itemToDTO)
    }
  } else if (s.kind === 'rectangle')
    items = [
      {
        kind: 'rectangle',
        op: 'add',
        center: [L(0), L(0)],
        length: asLength(s.length.toDTO()),
        width: asLength(s.width.toDTO()),
        cornerRadius: asLength(s.cornerRadius.toDTO()),
      },
    ]
  else
    items = [
      { kind: 'circle', op: 'add', center: [L(0), L(0)], diameter: asLength(s.diameter.toDTO()) },
    ]
  items = literal(items, c.units)
  items.push({
    kind: 'rectangle',
    op: 'intersect',
    center: [L(cs[0]), L(cs[1])],
    length: L(cut.length),
    width: L(cut.width),
    cornerRadius: L(0),
    ...(cut.rotation === undefined ? {} : { rotation: angleDTO(cut.rotation) }),
  })
  for (const it of framed) items.push(pathDTO(it, L))
  const id = `shape${b.nextShape++}`
  b.shapes.push({ id, name: `${op.name} · piece`, items })
  const rotation =
    s.kind !== 'circle' && s.rotation.isSome()
      ? (s.rotation.unwrap().toDTO() as AngleDTO)
      : undefined
  return Ok({
    kind: 'named',
    shapeId: id,
    center: [L(centre[0]), L(centre[1])],
    ...(rotation === undefined ? {} : { rotation: literal(rotation, c.units) }),
    ...(s.kind === 'named' && s.mirror ? { mirror: true as const } : {}),
    ...(s.kind === 'named' && s.scale !== undefined ? { scale: s.scale } : {}),
  })
}

/** Corner points of a piece and its source are one within this (mm). */
const SAME_CORNER = 1e-4

/**
 * The corner reliefs of a clipped shape: the source's relieved corners that are left, by their
 * index in the piece, each T-bone in the wall it has in the source (the clip may shorten it). The
 * corners the cut and its keys make get none.
 * Doc: docs/modes/corner-reliefs.md#split-parts
 */
function clippedReliefs(
  op: Extract<Operation, { kind: 'pocket' | 'profile' }>,
  source: Extract<OperationGeometry, { kind: 'pocket' | 'profile' }>,
  piece: Extract<OperationGeometry, { kind: 'pocket' | 'profile' }>,
  delta: readonly [number, number],
  units: UnitSystem,
): ReliefsDTO | undefined {
  const r = op.reliefs!
  const { relief: _, ...plain } = piece
  const left = insideCorners(plain as typeof piece)
  const own = new Map((r.cornerWalls ?? []).map((w) => [w.corner, w.wall]))
  const kept = insideCorners(source).flatMap((s) => {
    if (r.corners?.includes(s.index) === false) return []
    const at = left.find(
      (p) => Math.hypot(p.at[0] - s.at[0] - delta[0], p.at[1] - s.at[1] - delta[1]) < SAME_CORNER,
    )
    return at === undefined
      ? []
      : [{ corner: at.index, wall: wallOf(s, own.get(s.index) ?? r.tboneWall) }]
  })
  if (kept.length === 0) return undefined
  kept.sort((x, y) => x.corner - y.corner)
  const { corners: _c, cornerWalls: _w, ...rest } = reliefsToDTO(r)
  return literal(
    {
      ...rest,
      corners: kept.map((k) => k.corner),
      ...(r.kind === 'tbone' ? { cornerWalls: kept } : {}),
    },
    units,
  )
}

/**
 * A path item with its points mapped by `to` (arcs turn the other way when `mirror`); radii are
 * divided by `scale` (a scaled placement's shape frame, D2).
 */
function framePath(
  it: PathItem,
  to: (p: readonly [number, number]) => [number, number],
  mirror: boolean,
  scale = 1,
): PathItem {
  const r = (x: number) => (scale === 1 ? x : x / scale)
  return {
    ...it,
    start: to(it.start),
    segments: it.segments.map((s) =>
      s.kind === 'arc'
        ? { ...s, to: to(s.to), radius: r(s.radius), cw: mirror ? !s.cw : s.cw }
        : { ...s, to: to(s.to) },
    ),
    ...(it.fillets === undefined || scale === 1
      ? {}
      : { fillets: it.fillets.map((f) => ({ ...f, radius: r(f.radius) })) }),
  }
}

/** A path item as a record. */
function pathDTO(it: PathItem, L: (mm: number) => LengthDTO): ShapeItemDTO {
  const P = (p: readonly [number, number]): [LengthDTO, LengthDTO] => [L(p[0]), L(p[1])]
  return {
    kind: 'path',
    op: it.op,
    start: P(it.start),
    segments: it.segments.map((s) =>
      s.kind === 'arc'
        ? {
            kind: 'arc',
            to: P(s.to),
            radius: L(s.radius),
            cw: s.cw,
            ...(s.large ? { large: true } : {}),
          }
        : { kind: 'line', to: P(s.to) },
    ),
    closed: true,
    ...(it.fillets === undefined
      ? {}
      : { fillets: it.fillets.map((f) => ({ vertex: f.vertex, radius: L(f.radius) })) }),
  }
}

/**
 * The cell rectangle with key items (4b-2) as a named shape of the piece (a source without an
 * outline): shape frame = part frame, placed by its bounds' centre.
 */
function keyedRectangle(
  c: Ctx,
  bb: Bounds2,
  delta: readonly [number, number],
  b: PieceBuild,
  extra: readonly PathItem[],
): AppResult<OperationShapeDTO> {
  const L = (mm: number) => lengthDTO(mm, c.units)
  const centre: [number, number] = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2]
  const rect = {
    kind: 'rectangle' as const,
    op: 'add' as const,
    center: centre,
    length: bb.max[0] - bb.min[0],
    width: bb.max[1] - bb.min[1],
    cornerRadius: 0,
  }
  const resolved = orientedShape(c.port, [rect, ...extra], { rotation: 0, mirror: false })
  if (resolved.isErr()) return resolved
  const at = centreOf(resolved.unwrap().bounds)
  const id = `shape${b.nextShape++}`
  b.shapes.push({
    id,
    name: 'Piece outline · piece',
    items: [
      {
        ...rect,
        center: [L(centre[0]), L(centre[1])],
        length: L(rect.length),
        width: L(rect.width),
        cornerRadius: L(0),
      },
      ...extra.map((it) => pathDTO(it, L)),
    ],
  })
  return Ok({ kind: 'named', shapeId: id, center: [L(at[0] + delta[0]), L(at[1] + delta[1])] })
}

/** The shape shifted by `delta` (face frame), as a record. */
function shiftedShape(
  dto: OperationShapeDTO,
  delta: readonly [number, number],
  units: UnitSystem,
): OperationShapeDTO {
  return {
    ...dto,
    center: [shifted(dto.center[0], delta[0], units), shifted(dto.center[1], delta[1], units)],
  }
}

/** Whether `op` places a pattern's owned shape (patterns P2). */
function placesPattern(c: Ctx, op: Extract<Operation, { kind: 'pocket' | 'profile' }>): boolean {
  return (
    op.shape.kind === 'named' && c.loaded.part.shapes?.get(op.shape.shapeId)?.pattern !== undefined
  )
}

/**
 * A pattern pocket crossing the cell (patterns P2, lifting P1's `patternSplit`): the piece's copy
 * of the owned shape record gets `clip`, the cell rectangle grown by `grow` in the face frame (the
 * owned shape's frame: no rotation, no mirror), so the cells are laid out as in the source and cut
 * there; the pocket keeps its placement, shifted.
 * Doc: docs/modes/patterns.md#implementation-p2
 */
function patternClip(
  c: Ctx,
  op: Extract<Operation, { kind: 'pocket' | 'profile' }>,
  dir: Dir,
  rect: Rect,
  grow: number,
  b: PieceBuild,
): AppResult<void> {
  const id = op.shape.kind === 'named' ? op.shape.shapeId : ''
  const copy = b.shapes.find((s) => s.id === id)
  if (copy?.pattern === undefined)
    return fail('internal.unexpected', `${op.id}: the piece has no copy of ${id}`, {
      where: 'patternClip',
    })
  const u0 = rect.x0 - grow
  const u1 = rect.x1 + grow
  const v0 = dir === '+z' ? rect.y0 - grow : c.W - rect.y1 - grow
  const v1 = dir === '+z' ? rect.y1 + grow : c.W - rect.y0 + grow
  copy.pattern = { ...copy.pattern, clip: { min: [u0, v0], max: [u1, v1] } }
  return Ok(undefined)
}

/** Piece outline: the cell region as a through outside profile on the piece's top. */
function outlineOperation(
  c: Ctx,
  cell: Cell,
  offset: readonly [number, number, number],
  b: PieceBuild,
  outline: Extract<Operation, { kind: 'profile' }> | undefined,
  outlineDto: Extract<OperationDTO, { kind: 'profile' }> | undefined,
  outlineGeometry: Extract<OperationGeometry, { kind: 'profile' }> | undefined,
  keyItemsIn: readonly PathItem[],
  /** The cell grown over its half laps (4d), else the cell's own rectangle and bounds. */
  lap: { readonly rect: Rect; readonly bounds: Bounds2 } | undefined,
): AppResult<OperationDTO> {
  const L = (mm: number) => lengthDTO(mm, c.units)
  const id = `${c.split.id}_outline`
  const delta: [number, number] = [offset[0], offset[1]]
  const rect = lap?.rect ?? cell.rect
  // shape lines (4e): the cut, exact, before the keys
  const keys = cell.cut === undefined ? keyItemsIn : [cutItem(cell.cut), ...keyItemsIn]
  let shape: OperationShapeDTO
  let reliefs: ReliefsDTO | undefined
  if (
    (outline === undefined || outlineDto === undefined || outlineGeometry === undefined) &&
    (keys.length > 0 || lap !== undefined)
  ) {
    const keyed = keyedRectangle(c, lap?.bounds ?? cell.bounds, delta, b, keys)
    if (keyed.isErr()) return keyed
    shape = keyed.unwrap()
  } else if (outline === undefined || outlineDto === undefined || outlineGeometry === undefined) {
    const bb = cell.bounds
    shape = {
      kind: 'rectangle',
      center: [
        L((bb.min[0] + bb.max[0]) / 2 + delta[0]),
        L((bb.min[1] + bb.max[1]) / 2 + delta[1]),
      ],
      length: L(bb.max[0] - bb.min[0]),
      width: L(bb.max[1] - bb.min[1]),
      cornerRadius: L(0),
    }
  } else {
    const whole = inside(c.footprintBounds, rect) && keys.length === 0
    if (whole) {
      shape = shiftedShape(literal(outlineDto.shape, c.units), delta, c.units)
      if (outlineDto.reliefs !== undefined) reliefs = literal(outlineDto.reliefs, c.units)
    } else {
      const clipped = clippedShape(c, outline, outlineGeometry, '+z', rect, 0, delta, b, keys)
      if (clipped.isErr()) return clipped
      if (clipped.unwrap() === undefined)
        return fail('internal.unexpected', `piece ${cell.n} has no outline`, {
          where: 'planPieces',
        })
      shape = clipped.unwrap()!
      reliefs = b.reliefs.get(outline.id)
      b.clipped.set(id, shiftedShape(literal(outlineDto.shape, c.units), delta, c.units))
    }
  }
  const slot = outlineDto?.slotWidth ?? lengthDTO(c.units === 'inch' ? 6.35 : 6, c.units)
  const tabs = outlineDto?.tabs
  return Ok({
    kind: 'profile',
    id,
    name: outline?.name ?? 'Piece outline',
    on: STOCK_FACE['+z'],
    shape,
    side: 'outside',
    slotWidth: literal(slot, c.units),
    tabs: tabs
      ? literal({ count: tabs.count, width: tabs.width, thickness: tabs.thickness }, c.units)
      : {
          count: { kind: 'scalar', source: '4', defaultUnit: '1', exact: { num: '4', den: '1' } },
          width: literal(L(DEFAULTS_MM.tabWidth[c.units]), c.units),
          thickness: literal(L(DEFAULTS_MM.tabThickness[c.units]), c.units),
        },
    ...(outlineDto?.skin === undefined ? {} : { skin: literal(outlineDto.skin, c.units) }),
    ...(reliefs === undefined ? {} : { reliefs }),
    ...(outlineDto?.tool === undefined ? {} : { tool: outlineDto.tool }),
    ...(outlineDto?.toolLocked === undefined ? {} : { toolLocked: outlineDto.toolLocked }),
  })
}

/** Tab defaults in mm (design.md: 6 mm / 1/4", 2 mm / 1/16"). */
const DEFAULTS_MM = {
  tabWidth: { mm: 6, inch: 6.35 },
  tabThickness: { mm: 2, inch: 1.5875 },
} as const

/** Maps one source operation into a piece; undefined = not in the piece. */
function mapOperation(
  c: Ctx,
  i: number,
  cell: Cell,
  offset: readonly [number, number, number],
  blankW: number,
  b: PieceBuild,
  surplus = 0,
): AppResult<OperationDTO | undefined> {
  const op = c.loaded.part.operations[i]!
  const g = c.geometry[i]!
  const src = c.loaded.dto.operations[i]!
  const r = zRange(c, op, g)
  if (r === undefined) return Ok(undefined)
  const z = leavesSolid(op)
    ? markZPlan(r, cell.band.zb, cell.band.zt)
    : zPlan(r, cell.band.zb, cell.band.zt)
  if (z === undefined) return Ok(undefined)
  const dir = r.dir
  const delta: [number, number] =
    dir === '+z' ? [offset[0], offset[1]] : [offset[0], blankW - c.W - offset[1]]
  // `on`: the piece's stock face when it starts beyond it, else the source surface if intact
  let on: string | undefined = src.on
  if (z.fromFace) on = STOCK_FACE[dir]
  else {
    const owner = surfaceOwner(src.on ?? STOCK_FACE[dir])
    const intact =
      owner !== undefined && !owner.role.startsWith('tab[') && b.floors.get(owner.op) === true
    if (!intact) {
      c.finding(op, `on:${op.id}`, `${op.name} starts on a face the piece does not have`)
      return Ok(undefined)
    }
  }
  const base = literal(src, c.units) as OperationDTO & Record<string, unknown>
  delete base['featureId']
  delete base['featureRole']
  const L = (mm: number) => lengthDTO(mm, c.units)
  const depthChanged = z.fromFace || z.capped
  // from the piece's top on a thicker blank (4c): from the blank's top, the surplus deeper
  const zDepth = z.depth + (dir === '+z' && z.fromFace ? surplus : 0)
  let out: OperationDTO
  switch (base.kind) {
    case 'line': {
      // engraved-patterns.md § Split pieces: shifted; one crossing the cell is cut at the cell
      // grown by the groove's half width (`within`), so the pieces' grooves add up to the source's
      const cutByLevel =
        z.capped || (dir === '+z' ? r.zhi > cell.band.zt + EPS : r.zlo < cell.band.zb - EPS)
      if (cutByLevel) {
        c.finding(op, `level:${op.id}`, `${op.name} is a Line cut by a split level`)
        return Ok(undefined)
      }
      const gl = g as Extract<OperationGeometry, { kind: 'line' }>
      const lines = lineChains(gl).lines
      const lb = chainBounds(lines.flatMap((l) => l.elements))
      if (lb === undefined) return Ok(undefined)
      const half = grooveWidth(gl.cutter, lineMaxDepth(gl)) / 2
      const groove = partBounds(dir, c.W, {
        min: [lb.min[0] - half, lb.min[1] - half],
        max: [lb.max[0] + half, lb.max[1] + half],
      })
      if (!overlaps(cell.rect, groove)) return Ok(undefined)
      const vsCut = cell.cut === undefined ? undefined : cutRelation(c.port, cell.cut, groove, 0)
      if (vsCut === 'miss') return Ok(undefined)
      const sh = (q: PointDTO): PointDTO => [
        shifted(q[0], delta[0], c.units),
        shifted(q[1], delta[1], c.units),
      ]
      const paths = base.paths.map((p): LinePathItemDTO => {
        // DF147 SL2: an inline Straight / Arc moves by its points
        if ('segment' in p)
          return { segment: { start: sh(p.segment.start), end: sh(p.segment.end) } }
        if ('arc' in p)
          return { arc: { start: sh(p.arc.start), through: sh(p.arc.through), end: sh(p.arc.end) } }
        return { ...p, ...shiftedShape(p, delta, c.units) } as typeof p
      })
      const rect = cell.rect
      const grown: Rect = {
        x0: rect.x0 - half,
        x1: rect.x1 + half,
        y0: rect.y0 - half,
        y1: rect.y1 + half,
      }
      const lineOn = on ?? base.on
      if (vsCut === undefined ? inside(partBounds(dir, c.W, lb), grown) : vsCut === 'inside') {
        out = { ...base, on: lineOn, paths }
        break
      }
      // the grown cell in the source face frame, as patternClip
      const u0 = grown.x0
      const u1 = grown.x1
      const v0 = dir === '+z' ? grown.y0 : c.W - grown.y1
      const v1 = dir === '+z' ? grown.y1 : c.W - grown.y0
      if (clipWithin(lines, { min: [u0, v0], max: [u1, v1] }).length === 0) return Ok(undefined)
      out = {
        ...base,
        on: lineOn,
        paths,
        within: {
          min: [L(u0 + delta[0]), L(v0 + delta[1])],
          max: [L(u1 + delta[0]), L(v1 + delta[1])],
        },
      }
      break
    }
    case 'mark': {
      // DF234 LZ7: a mark goes to the piece that holds it whole; one across a split line is left
      // out with a finding (docs/modes/design-mark.md#model)
      const mb = partBounds(dir, c.W, markBounds(g as Extract<OperationGeometry, { kind: 'mark' }>))
      if (!overlaps(cell.rect, mb)) return Ok(undefined)
      if (!inside(mb, cell.rect) || cell.cut !== undefined) {
        c.finding(op, `mark:${op.id}`, `${op.name} lies across a split: add it to the pieces`)
        return Ok(undefined)
      }
      out = { ...base, on: on ?? base.on, shape: shiftedShape(base.shape, delta, c.units) }
      break
    }
    case 'surfaceFinish': {
      // DF1359: as a mark; a whole face too, when the piece holds all of it
      const fb = partBounds(
        dir,
        c.W,
        finishBounds(g as Extract<OperationGeometry, { kind: 'surfaceFinish' }>, {
          length: c.loaded.stock.length.canonical,
          width: c.W,
          thickness: c.T,
        }),
      )
      if (!overlaps(cell.rect, fb)) return Ok(undefined)
      if (!inside(fb, cell.rect) || cell.cut !== undefined) {
        c.finding(op, `finish:${op.id}`, `${op.name} lies across a split: add it to the pieces`)
        return Ok(undefined)
      }
      out = {
        ...base,
        on: on ?? base.on,
        ...(base.shape === undefined ? {} : { shape: shiftedShape(base.shape, delta, c.units) }),
      }
      break
    }
    case 'facing':
      // DF145: a region facing is not carried to the pieces (its region is in the part's frame)
      if (base.region !== undefined) {
        c.finding(op, `region:${op.id}`, `${op.name} faces a region: face the pieces instead`)
        return Ok(undefined)
      }
      out = { ...base, on, ...(depthChanged ? { depth: L(zDepth) } : {}) }
      break
    case 'drilling': {
      const centre = toPart(dir, c.W, [
        g.kind === 'drilling' ? g.center[0] : 0,
        g.kind === 'drilling' ? g.center[1] : 0,
      ])
      if (cell.cut !== undefined) {
        // shape lines (4e): the first cell of the band whose cut holds the centre; a centre on a
        // line (a cut holds its boundary) goes to the piece past it in +X, else +Y, as in 4a
        const owner = [
          [1e-3, 0],
          [0, 1e-3],
          [-1e-3, 0],
          [0, -1e-3],
          [0, 0],
        ]
          .map(([dx, dy]) =>
            c.cells.find(
              (k) =>
                k.iz === cell.iz &&
                k.cut !== undefined &&
                regionContains(k.cut, [centre[0] + dx!, centre[1] + dy!]),
            ),
          )
          .find((k) => k !== undefined)
        if (owner !== cell) return Ok(undefined)
      }
      const { x0, x1, y0, y1 } = cell.cut === undefined ? cell.rect : bigRect
      const lastX = Math.abs(x1 - c.loaded.stock.length.canonical) < EPS
      const lastY = Math.abs(y1 - c.W) < EPS
      const inX =
        centre[0] >= x0 - EPS && (centre[0] < x1 - EPS || (lastX && centre[0] <= x1 + EPS))
      const inY =
        centre[1] >= y0 - EPS && (centre[1] < y1 - EPS || (lastY && centre[1] <= y1 + EPS))
      if (!inX || !inY) return Ok(undefined)
      const d: OperationDTO & { kind: 'drilling' } = {
        ...base,
        on: on!,
        center: [
          shifted(base.center[0], delta[0], c.units),
          shifted(base.center[1], delta[1], c.units),
        ],
      }
      if (z.capped) {
        d.bottom = 'through'
        delete d.depth
        delete d.pointAngle
      } else if (z.fromFace) d.depth = L(zDepth)
      out = d
      break
    }
    case 'pocket':
    case 'profile': {
      const gs = g as Extract<OperationGeometry, { kind: 'pocket' | 'profile' }>
      const opS = op as Extract<Operation, { kind: 'pocket' | 'profile' }>
      const region = shapeBounds(gs)
      const bounds = region === undefined ? undefined : partBounds(dir, c.W, region)
      if (bounds !== undefined && !overlaps(cell.rect, bounds)) return Ok(undefined)
      // shape lines (4e): by the bounds against the cut; a crossing one clips to the cut's bounds
      const vsCut =
        cell.cut === undefined || bounds === undefined
          ? undefined
          : cutRelation(c.port, cell.cut, bounds, c.toolDiameter(op))
      if (vsCut === 'miss') return Ok(undefined)
      let shape: OperationShapeDTO
      if (
        bounds !== undefined &&
        (vsCut === undefined ? inside(bounds, cell.rect) : vsCut === 'inside')
      )
        shape = shiftedShape(base.shape, delta, c.units)
      else {
        const open = gs.shape.contour.kind === 'path'
        if (open) {
          c.finding(op, `open:${op.id}`, `${op.name} is an open path crossed by a split line`)
          return Ok(undefined)
        }
        if (placesPattern(c, opS)) {
          const clip = patternClip(c, opS, dir, cell.rect, c.toolDiameter(op), b)
          if (clip.isErr()) return clip
          shape = shiftedShape(base.shape, delta, c.units)
        } else {
          const clipped = clippedShape(c, opS, gs, dir, cell.rect, c.toolDiameter(op), delta, b)
          if (clipped.isErr()) return clipped
          if (clipped.unwrap() === undefined) return Ok(undefined)
          shape = clipped.unwrap()!
        }
        b.clipped.set(op.id, shiftedShape(base.shape, delta, c.units))
        // a clipped shape has corners of its own; a pattern's stay all of them
        if (base.reliefs !== undefined && !placesPattern(c, opS)) {
          const reliefs = b.reliefs.get(op.id)
          if (reliefs === undefined) delete base.reliefs
          else base.reliefs = reliefs
        }
      }
      if (base.kind === 'pocket' && z.capped) {
        // a pocket through the piece: a pocket must end above the stock bottom, so it becomes a
        // through inside profile; its core is waste held by tabs (one tool Ø slot)
        const fr = mmOf(base.floorRadius)
        if (
          fr > 0 &&
          (r.dir === '+z' ? r.zlo + fr > cell.band.zb + EPS : r.zhi - fr < cell.band.zt - EPS)
        )
          c.finding(op, `fillet:${op.id}`, `${op.name}'s floor fillet is cut by a split level`)
        const { depth: _d, floorRadius: _f, ...rest } = base
        out = {
          ...rest,
          kind: 'profile',
          on: STOCK_FACE[dir],
          shape,
          side: 'inside',
          slotWidth: L(c.toolDiameter(op)),
          tabs: {
            count: { kind: 'scalar', source: '4', defaultUnit: '1', exact: { num: '4', den: '1' } },
            width: L(DEFAULTS_MM.tabWidth[c.units]),
            thickness: L(DEFAULTS_MM.tabThickness[c.units]),
          },
        }
      } else if (base.kind === 'pocket') {
        const p: OperationDTO & { kind: 'pocket' } = { ...base, on: on!, shape }
        if (depthChanged) p.depth = L(zDepth)
        const fr = mmOf(base.floorRadius)
        if (z.capped && fr > 0) {
          p.floorRadius = L(0)
          if (r.dir === '+z' ? r.zlo + fr > cell.band.zb + EPS : r.zhi - fr < cell.band.zt - EPS)
            c.finding(op, `fillet:${op.id}`, `${op.name}'s floor fillet is cut by a split level`)
        } else if (fr > z.depth + EPS) {
          p.floorRadius = L(z.depth)
          c.finding(op, `fillet:${op.id}`, `${op.name}'s floor fillet is cut by a split level`)
        }
        out = p
      } else {
        const p: OperationDTO & { kind: 'profile' } = { ...base, on, shape }
        // through the piece: from its stock face (a through profile starts on one)
        if (z.capped) {
          delete p.depth
          p.on = STOCK_FACE[dir]
        } else if (z.fromFace && p.depth !== undefined) p.depth = L(zDepth)
        if (p.tabs.positions !== undefined && shape !== base.shape) {
          const { positions: _, ...tabs } = p.tabs
          p.tabs = tabs
        }
        out = p
      }
      break
    }
    case 'chamfer': {
      // with its edge, on the same face; a cone cut by a level stays whole in the upper piece.
      // The source's outline is the piece's generated one (edge-chamfers.md E2)
      const edgeOf = base.edgeOf === c.outlineId ? `${c.split.id}_outline` : base.edgeOf
      const edge = b.ops.find((o) => o.id === edgeOf)
      // at the piece's own stock face (its top piece): kept with its edge there (E2)
      // E4b: a bottom chamfer of a through profile cut from the opposite face
      const bottom =
        edge?.kind === 'profile' &&
        edge.depth === undefined &&
        stockFaceDirection(edge.on ?? 'stock.top') === oppositeDirection(dir)
      const atFace =
        z.fromFace &&
        (r.dir === '+z' ? r.zhi <= cell.band.zt + EPS : r.zlo >= cell.band.zb - EPS) &&
        edge !== undefined &&
        ((edge.on ?? STOCK_FACE[dir]) === STOCK_FACE[dir] || bottom)
      if (!atFace && (z.fromFace || !b.sameOn.has(edgeOf))) return Ok(undefined)
      // a loop chamfer's bevel lies on the faced top (E3: its real range, not its `on` face's)
      const rb = g.kind === 'chamfer' && isLoopChamfer(g) ? (zRange(c, op, g, true) ?? r) : r
      if (
        z.capped ||
        (r.dir === '+z' ? rb.zlo < cell.band.zb - EPS : rb.zhi > cell.band.zt + EPS) ||
        (rb !== r && (rb.zhi > cell.band.zt + EPS || rb.zlo < cell.band.zb - EPS))
      )
        c.finding(op, `cone:${op.id}`, `${op.name} is cut by a split level`)
      const ch: OperationDTO & { kind: 'chamfer' } = {
        ...base,
        edgeOf,
        on: atFace ? STOCK_FACE[dir] : on!,
      }
      // a loop chamfer on a clipped edge bevels the source's edge within the cell only, never
      // the split line or a key (E2)
      const source = b.clipped.get(edgeOf)
      if (source !== undefined) {
        const { x0, x1, y0, y1 } = cell.rect
        const v0 = dir === '+z' ? y0 : c.W - y1
        const v1 = dir === '+z' ? y1 : c.W - y0
        ch.sourceEdge = {
          shape: source,
          within: {
            min: [L(x0 + delta[0]), L(v0 + delta[1])],
            max: [L(x1 + delta[0]), L(v1 + delta[1])],
          },
        }
      }
      out = ch
      break
    }
  }
  b.floors.set(op.id, !z.capped)
  if (!z.fromFace) b.sameOn.add(op.id)
  return Ok(out)
}

/**
 * DF122 R5: the roughing operations of the source in a piece. A piece that keeps an operation with
 * roughing keeps its roughing, right before it, as `syncRoughing` writes it: the owner's mapped
 * geometry (its clipped shape, capped depth, a pocket turned through profile), the roughing's own
 * name, tool, tolerance and stock to leave. A pattern's pair (the piece has no features) becomes a
 * plain pair: the pocket gets `roughingPass` (the roughing's margins) and the roughing
 * `<pocket>_roughing` with `roughingOf`. A roughing whose owner the piece leaves out is left out.
 * Doc: docs/modes/roughing.md#implementation-r5
 */
function pieceRoughing(loaded: LoadedPart, ops: OperationDTO[]): void {
  loaded.part.operations.forEach((op, i) => {
    const ownerId = roughingOwnerId(op)
    if (ownerId === undefined) return
    const at = ops.findIndex((o) => o.id === ownerId)
    const owner = ops[at]
    if (owner === undefined || (owner.kind !== 'pocket' && owner.kind !== 'profile')) return
    const src = literal(loaded.dto.operations[i]!, loaded.units) as Record<string, unknown>
    const leave = src['leave'] as Record<string, unknown> | undefined
    let margins = owner.roughingPass ?? leave ?? {}
    // a pocket turned through profile (a level caps it): its skin must be > 0, so a floor margin
    // of 0 falls back to the default skin
    if (
      owner.kind === 'profile' &&
      owner.depth === undefined &&
      margins['floor'] !== undefined &&
      mmOf(margins['floor'] as QuantityDTO) <= 0
    ) {
      const { floor: _f, ...rest } = margins
      margins = rest
    }
    const withPass = { ...owner, roughingPass: margins } as OperationDTO
    const identity = {
      id: roughingOperationId(ownerId),
      name: src['name'],
      ...(src['generalTolerance'] === undefined
        ? {}
        : { generalTolerance: src['generalTolerance'] }),
      ...(src['tool'] === undefined ? {} : { tool: src['tool'] }),
      ...(src['toolLocked'] === undefined ? {} : { toolLocked: src['toolLocked'] }),
      roughing: true,
      roughingOf: ownerId,
      ...(Object.keys(margins).length === 0 ? {} : { leave: margins }),
    }
    const g = owner as Record<string, unknown>
    const geometry =
      owner.kind === 'pocket'
        ? {
            kind: 'pocket',
            on: g['on'],
            shape: g['shape'],
            depth: g['depth'],
            floorRadius: g['floorRadius'],
            ...(g['through'] === true ? { through: true } : {}),
            reliefs: g['reliefs'],
          }
        : {
            kind: 'profile',
            on: g['on'],
            shape: g['shape'],
            ...(g['depth'] === undefined ? {} : { depth: g['depth'] }),
            side: g['side'],
            slotWidth: g['slotWidth'],
            tabs: g['tabs'],
            reliefs: g['reliefs'],
          }
    const roughing = Object.fromEntries(
      Object.entries({ ...geometry, ...identity }).filter(([, v]) => v !== undefined),
    )
    ops.splice(at, 1, roughing as unknown as OperationDTO, withPass)
  })
}

function shapeBounds(
  g: Extract<OperationGeometry, { kind: 'pocket' | 'profile' }>,
): Bounds2 | undefined {
  if (g.shape.contour.kind === 'path') {
    const b = chainBounds(g.shape.contour.path.elements)
    const c = g.shape.center
    return b === undefined
      ? undefined
      : { min: [b.min[0] + c[0], b.min[1] + c[1]], max: [b.max[0] + c[0], b.max[1] + c[1]] }
  }
  const r = shapeRegion(g.shape)
  return r === undefined ? undefined : regionBounds(r)
}

/**
 * The keys of a split (4b-2) on the source's layout: sized for the outline's tool (the chosen
 * one, else its slot; 6 mm / 1/4" without an outline), clear of the removals between the facings.
 */
function keysOf(
  loaded: LoadedPart,
  geometry: readonly OperationGeometry[],
  layout: Layout,
  split: SplitDTO,
  toolDiameter: (op: Operation) => number,
): { readonly keys: KeyPlan; readonly laps: readonly Lap[]; readonly outlineTool: number } {
  const T = loaded.stock.thickness.canonical
  const at = layout.footprint.outline
  const rs = removals(loaded, geometry, at)
  let top = 0
  let bottom = -T
  for (const r of rs)
    if (r.mode === 'all') {
      if (r.dir === '+z') top = Math.min(top, r.zlo)
      else bottom = Math.max(bottom, r.zhi)
    }
  const outlineTool =
    at === undefined
      ? loaded.units === 'inch'
        ? 6.35
        : 6
      : toolDiameter(loaded.part.operations[at]!)
  const W = loaded.stock.width.canonical
  const keys = planKeys(layout, split, rs, W, outlineTool, top, bottom)
  const laps = planLaps(layout, split, rs, W, outlineTool, top, bottom)
  return {
    keys: { keys: keys.keys, issues: [...keys.issues, ...laps.issues] },
    laps: laps.laps,
    outlineTool,
  }
}

/**
 * The keys of a split on a loaded source part (4b-2), for the Split section's preview and
 * read-out; the pieces themselves come from `planPieces`.
 */
export function splitKeys(
  loaded: LoadedPart,
  split: SplitDTO,
  port: Region2dPort,
): AppResult<{
  readonly keys: KeyPlan
  readonly laps: readonly Lap[]
  readonly outlineTool: number
  /** The source's outline operation (its index), if it has one. */
  readonly outline: number | undefined
  /** Each piece's need by its number (4c): what a library stock must hold. */
  readonly needs: ReadonlyMap<number, readonly [number, number, number]>
  /** With a shape line (4e): each piece's footprint in the top view, by its number (part frame). */
  readonly outlines?: ReadonlyMap<number, readonly (readonly [number, number])[]>
  /** With a shape line (4e): every line's path as points, by its index in `split.lines`. */
  readonly paths?: ReadonlyMap<number, readonly (readonly [number, number])[]>
}> {
  const input = toGeometryInput(loaded.part, loaded.stock, port)
  if (input.isErr()) return Err(input.unwrapErr().withContext('splitKeys'))
  const geometry = input.unwrap().operations
  const stock = {
    length: loaded.stock.length.canonical,
    width: loaded.stock.width.canonical,
    thickness: loaded.stock.thickness.canonical,
  }
  const numbers = splitNumbersOf(port, split, loaded.dto.shapes, stock)
  if (numbers.isErr()) return Err(numbers.unwrapErr().withContext('splitKeys'))
  const layout = splitLayout(port, numbers.unwrap(), stock, loaded.part.operations, geometry)
  if (layout.isErr()) return Err(layout.unwrapErr().withContext('splitKeys'))
  const tools = operationTools(loaded.part.operations, loaded.snapshots ?? {})
  const k = keysOf(
    loaded,
    geometry,
    layout.unwrap(),
    split,
    (op) => tools[op.id]?.tool.diameter ?? (op.kind === 'profile' ? op.slotWidth.canonical : 6),
  )
  const margin = splitNumbers(split).margin
  const paths = layout.unwrap().paths
  return Ok({
    ...k,
    ...(paths === undefined
      ? {}
      : {
          outlines: new Map(
            layout.unwrap().cells.flatMap((c) => {
              const outer = c.region.pieces[0]?.outer
              return outer === undefined ? [] : [[c.n, chainPoints(outer.elements)] as const]
            }),
          ),
          paths: new Map(paths.map((p) => [p.index, chainPoints(p.path.elements)] as const)),
        }),
    outline: layout.unwrap().footprint.outline,
    needs: new Map(
      layout.unwrap().cells.map((c) => [c.n, cellNeed(c, k.keys, k.laps, margin).need]),
    ),
  })
}

/**
 * A cell's extent (with the knobs it carries, which reach past it: the male is the lower piece,
 * towards +x or +y) and its need: the own block's sizes, 4a's blank (4c).
 */
function cellNeed(cell: Cell, keys: KeyPlan, laps: readonly Lap[], margin: number) {
  const knobs = keys.keys.filter((k) => k.male === cell)
  const reach = (axis: 'x' | 'y') =>
    Math.max(0, ...knobs.filter((k) => k.axis === axis && !k.frame).map((k) => k.at + k.size.depth))
  // half laps (4d): the male's tongue past the line, the female's back over it
  const lap = lapRect(cell, laps)
  const grownMin = (v: number, r: number, cellR: number) => (r < cellR - EPS ? Math.min(v, r) : v)
  const grownMax = (v: number, r: number, cellR: number) => (r > cellR + EPS ? Math.max(v, r) : v)
  let bx0 = round(grownMin(cell.bounds.min[0], lap.x0, cell.rect.x0))
  let by0 = round(grownMin(cell.bounds.min[1], lap.y0, cell.rect.y0))
  let bx1 = round(grownMax(Math.max(cell.bounds.max[0], reach('x')), lap.x1, cell.rect.x1))
  let by1 = round(grownMax(Math.max(cell.bounds.max[1], reach('y')), lap.y1, cell.rect.y1))
  // knobs on a path's segment (4e) reach any way: their outlines' bounds
  for (const k of knobs)
    if (k.frame !== undefined)
      for (const p of keyPreviewPoints(k)) {
        bx0 = Math.min(bx0, round(p[0]))
        by0 = Math.min(by0, round(p[1]))
        bx1 = Math.max(bx1, round(p[0]))
        by1 = Math.max(by1, round(p[1]))
      }
  const need = [
    round(bx1 - bx0 + 2 * margin),
    round(by1 - by0 + 2 * margin),
    round(cell.band.zt - cell.band.zb),
  ] as const
  return { bx0, by0, bx1, by1, need }
}

/** The default piece name, "<source> · <n>". */
export const pieceName = (source: string, n: number): string => `${source} · ${n}`

/**
 * Every piece of `split` on the loaded source part, mapped; findings of the mapping. `port`
 * clips shapes (required: the layout intersects regions).
 */
export function planPieces(
  loaded: LoadedPart,
  split: SplitDTO,
  port: Region2dPort,
  /**
   * The blank of piece `n` of `need` (4c: a library stock that holds it, turned or not);
   * undefined or absent = the own block of the need.
   */
  blankOf?: (
    n: number,
    need: readonly [number, number, number],
  ) => readonly [number, number, number] | undefined,
): AppResult<PiecesResult> {
  const where = 'planPieces'
  const input = toGeometryInput(loaded.part, loaded.stock, port)
  if (input.isErr()) return Err(input.unwrapErr().withContext(where))
  const geometry = input.unwrap().operations
  const stock = {
    length: loaded.stock.length.canonical,
    width: loaded.stock.width.canonical,
    thickness: loaded.stock.thickness.canonical,
  }
  const nums = splitNumbersOf(port, split, loaded.dto.shapes, stock)
  if (nums.isErr()) return Err(nums.unwrapErr().withContext(where))
  const numbers = nums.unwrap()
  const layout = splitLayout(port, numbers, stock, loaded.part.operations, geometry)
  if (layout.isErr()) return Err(layout.unwrapErr().withContext(where))
  const fb = regionBounds(layout.unwrap().footprint.region) ?? {
    min: [0, 0],
    max: [stock.length, stock.width],
  }
  const tools = operationTools(loaded.part.operations, loaded.snapshots ?? {})
  const findings = new Map<string, DfmWarning>()
  const c: Ctx = {
    loaded,
    port,
    geometry,
    table: SurfaceTable.build(loaded.part.operations, loaded.stock, loaded.part.shapes),
    T: stock.thickness,
    W: stock.width,
    split: numbers,
    units: loaded.units,
    footprintBounds: fb,
    cells: layout.unwrap().cells,
    outlineId: (() => {
      const at = layout.unwrap().footprint.outline
      return at === undefined ? undefined : loaded.part.operations[at]?.id
    })(),
    toolDiameter: (op) =>
      tools[op.id]?.tool.diameter ?? (op.kind === 'profile' ? op.slotWidth.canonical : 6),
    finding: (op, key, message) => {
      if (!findings.has(key))
        findings.set(
          key,
          splitFinding(numbers.id, 'cutsFeature', 'warning', message, {
            operationId: op.id,
            reason: key.slice(0, key.indexOf(':')),
          }),
        )
    },
  }
  const L = layout.unwrap()
  const outlineAt = L.footprint.outline
  const outline =
    outlineAt === undefined
      ? undefined
      : (loaded.part.operations[outlineAt] as Extract<Operation, { kind: 'profile' }>)
  const outlineDto =
    outlineAt === undefined
      ? undefined
      : (loaded.dto.operations[outlineAt] as Extract<OperationDTO, { kind: 'profile' }>)
  const outlineGeometry =
    outlineAt === undefined
      ? undefined
      : (geometry[outlineAt] as Extract<OperationGeometry, { kind: 'profile' }>)
  const shapeMax = Math.max(
    0,
    ...(loaded.dto.shapes ?? [])
      .filter((s) => s.owner === undefined)
      .map((s) => Number(s.id.slice('shape'.length))),
  )
  // keys on the lines (4b-2)
  const { keys, laps, outlineTool } = keysOf(loaded, geometry, L, split, c.toolDiameter)
  const pieces: PiecePlan[] = []
  const detached = new Set(split.detached ?? [])
  for (const cell of L.cells) {
    // a detached piece (4d) is a plain part now: the source no longer makes it
    if (detached.has(cell.n)) continue
    const m = numbers.margin
    const knobs = keys.keys.filter((k) => k.male === cell)
    const sockets = keys.keys.filter((k) => k.female === cell)
    const items = [
      ...knobs.flatMap((k) => keyItems(k, 'male')),
      ...sockets.flatMap((k) => keyItems(k, 'female')),
    ]
    const { bx0, by0, bx1, by1, need } = cellNeed(cell, keys, laps, m)
    const mine = laps.filter((l) => l.male === cell || l.female === cell)
    const lap =
      mine.length === 0
        ? undefined
        : { rect: lapRect(cell, mine), bounds: lapBounds(cell, mine, fb) }
    const size = blankOf?.(cell.n, need) ?? need
    const blank = { length: round(size[0]), width: round(size[1]), thickness: round(size[2]) }
    // centred in X and Y; the piece's bottom on the blank's bottom, the surplus above (4c)
    const surplus = Math.max(0, round(blank.thickness - need[2]))
    const offset = [
      round((blank.length - (bx1 - bx0)) / 2 - bx0),
      round((blank.width - (by1 - by0)) / 2 - by0),
      round(-cell.band.zt - surplus),
    ] as const
    const b: PieceBuild = {
      ops: [],
      shapes: literal(loaded.dto.shapes ?? [], loaded.units),
      floors: new Map(),
      sameOn: new Set(),
      clipped: new Map(),
      reliefs: new Map(),
      nextShape: shapeMax + 1,
    }
    for (let i = 0; i < loaded.part.operations.length; i++) {
      if (i === outlineAt) {
        const o = outlineOperation(
          c,
          cell,
          offset,
          b,
          outline,
          outlineDto,
          outlineGeometry,
          items,
          lap,
        )
        if (o.isErr()) return Err(o.unwrapErr())
        b.ops.push(o.unwrap())
        continue
      }
      // DF122 R5: a roughing operation follows its owner into the piece (below)
      if (roughingOwnerId(loaded.part.operations[i]!) !== undefined) continue
      const mapped = mapOperation(c, i, cell, offset, blank.width, b, surplus)
      if (mapped.isErr()) return Err(mapped.unwrapErr().withContext(where, { piece: cell.n }))
      if (mapped.unwrap() !== undefined) b.ops.push(mapped.unwrap()!)
    }
    pieceRoughing(loaded, b.ops)
    if (outlineAt === undefined) {
      const o = outlineOperation(c, cell, offset, b, undefined, undefined, undefined, items, lap)
      if (o.isErr()) return Err(o.unwrapErr())
      b.ops.push(o.unwrap())
    }
    // owned shapes (patterns P2) only where the piece places them: a piece has no features
    const placed = new Set(
      b.ops.flatMap((o) => placedShapeIds(o as OperationDTO).map(({ id }) => id)),
    )
    for (let k = b.shapes.length - 1; k >= 0; k--)
      if (b.shapes[k]!.owner !== undefined && !placed.has(b.shapes[k]!.id)) b.shapes.splice(k, 1)
    // dowel holes (4b): drilled before the piece is cut free
    const dowels = dowelOperations(
      port,
      L,
      split,
      cell,
      offset,
      blank.width,
      (mm) => lengthDTO(mm, loaded.units),
      surplus,
    )
    // half lap pockets (4d): cut before the piece is cut free, as the dowel holes
    const lapOps = lapOperations(
      mine,
      cell,
      numbers.id,
      offset,
      blank.width,
      (mm) => lengthDTO(mm, loaded.units),
      surplus,
    )
    if (dowels.length + lapOps.length > 0) {
      const at = b.ops.findIndex((o) => o.id === `${numbers.id}_outline`)
      b.ops.splice(at < 0 ? b.ops.length : at, 0, ...dowels, ...lapOps)
    }
    // the surplus (4c): faced off by a mapped top facing (it goes the surplus deeper), else by a
    // generated facing first
    const topFacing = b.ops.some(
      (o) => o.kind === 'facing' && (o.on ?? STOCK_FACE['+z']) === STOCK_FACE['+z'],
    )
    if (surplus > EPS && !topFacing)
      b.ops.unshift({
        kind: 'facing',
        id: `${numbers.id}_glueFace`,
        name: cell.band.zt >= -EPS ? 'Top face' : 'Glue face',
        on: STOCK_FACE['+z'],
        depth: lengthDTO(surplus, loaded.units),
      })
    pieces.push({
      n: cell.n,
      cell,
      blank,
      need,
      surplus,
      offset,
      name: pieceName(loaded.part.name, cell.n),
      operations: b.ops,
      shapes: b.shapes,
    })
  }
  return Ok({ layout: L, pieces, findings: [...findings.values()], keys, laps, outlineTool })
}

/** The piece part record (without the id and stock, which the writer gives). */
export function pieceRecord(
  plan: PiecePlan,
  source: PartDTO,
  split: SplitDTO,
  units: UnitSystem,
): Omit<PartDTO, 'id' | 'stock'> {
  return {
    name: plan.name,
    ...(source.generalTolerance === undefined ? {} : { generalTolerance: source.generalTolerance }),
    ...(plan.shapes.length === 0 ? {} : { shapes: plan.shapes }),
    operations: plan.operations,
    derivedFrom: { partId: source.id, splitId: split.id, index: plan.n },
    offset: [
      lengthDTO(plan.offset[0], units),
      lengthDTO(plan.offset[1], units),
      lengthDTO(plan.offset[2], units),
    ],
  }
}

export { lengthDTO }
