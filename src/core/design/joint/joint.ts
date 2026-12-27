/**
 * The layer joint feature kind (hardening DF185): a V ridge on a wall's top (two step pockets and
 * two bevels that meet at the apex) or the V groove under the next layer (a V-bit Line on the
 * wall's centre line), every loop an offset of the wall's outline, so the two sides line up.
 * Doc: docs/modes/layer-joints.md
 *
 * Only types come from feature.ts, which registers this kind as built in; the command is in
 * commands.ts (`design.joint.set`).
 */
import { z } from 'zod'
import type { Issue, IssuePath } from '../../../shared/errors/app-error'
import { parseWith } from '../../../shared/parse'
import { collect, fail, None, Ok, Some, type AppResult, type Option } from '../../../shared/result'
import type { Region2dPort } from '../../geometry/2d/port'
import { closestOnChains, chainLength, chainSampler } from '../../geometry/2d/measure'
import { regionArea, regionLoops, type Loop, type Region } from '../../geometry/2d/model'
import { translateRegion } from '../../geometry/2d/place'
import { faceToFace, oppositeDirection, STOCK_FACE, type Direction } from '../../geometry/face'
import type { DfmWarning, Vec2 } from '../../geometry/model'
import { quantityDto, quantityFromDTO } from '../../library/item'
import type { Stock } from '../../library/stock'
import type { UnitSystem } from '../../project/document'
import { Quantity } from '../../quantity/quantity'
import { Rational } from '../../quantity/rational'
import type {
  ExpandedOperation,
  ExpansionContext,
  FeatureBase,
  FeatureKindSpec,
  SpanGeometry,
} from '../feature'
import { FeatureDtoSchema, type FeatureDTO } from '../feature.dto'
import { derivedLength } from '../hole'
import { CENTRE_ANCHOR, type Operation, type Shape } from '../operation'
import { OperationIdSchema } from '../part.dto'
import { orientedShape, placeShape, shapeDefinition, shapeOrientation } from '../placement'
import {
  lookupInDtos,
  mapItem,
  shapeFromDTO,
  withOffsetSources,
  type NamedShape,
  type ShapeDefinition,
} from '../shape'
import type { ShapeDTO, ShapeItemDTO } from '../shape.dto'
import { SurfaceTable } from '../surfaces'

export const JOINT_SIDES = ['ridge', 'groove'] as const
export type JointSide = (typeof JOINT_SIDES)[number]

/** The outer step's ring reaches this far past the outline (layer-joints.md § Expansion). */
export const STEP_MARGIN_MM = 8
/** Below this inner glue flat the wall check warns (layer-joints.md § DFM). */
export const JOINT_MIN_FLAT_MM = 0.5
/** The V's included angle, degrees (`jointAngle`). */
export const JOINT_ANGLE_RANGE = [20, 160] as const
/** The wall check samples the inner loop this often (mm), at most `WALL_SAMPLES` points. */
const WALL_STEP_MM = 1
const WALL_SAMPLES = 2000

export interface Joint extends FeatureBase {
  readonly kind: 'joint'
  readonly side: JointSide
  /** The operation whose shape is the wall's outer face (its loop is offset for every cut). */
  readonly outline: string
  /** The operation whose shape is the wall's inner face; only the wall check reads it. */
  readonly inner: Option<string>
  /** The ridge's base width. */
  readonly width: Quantity
  /** The V's included angle (the V-bit's). */
  readonly angle: Quantity
  /** The outer glue flat between the outline and the ridge. */
  readonly flat: Quantity
  /** The groove's extra depth. */
  readonly clearance: Quantity
}

// ── record ─────────────────────────────────────────────────────────────────────────────────

const length = () => quantityDto('length')

const JointDtoSchema = FeatureDtoSchema.extend({
  kind: z.literal('joint'),
  side: z.enum(JOINT_SIDES),
  outline: z.string().max(64),
  inner: OperationIdSchema.optional(),
  width: length(),
  angle: quantityDto('angle'),
  flat: length(),
  clearance: length(),
})

function jointFromDTO(raw: FeatureDTO): AppResult<Joint> {
  const parsed = parseWith(JointDtoSchema, raw, 'jointFromDTO')
  if (parsed.isErr()) return parsed
  const d = parsed.unwrap()
  return collect([
    quantityFromDTO(d.width, 'width'),
    quantityFromDTO(d.angle, 'angle'),
    quantityFromDTO(d.flat, 'flat'),
    quantityFromDTO(d.clearance, 'clearance'),
  ]).map(([width, angle, flat, clearance]) => ({
    id: d.id,
    kind: 'joint',
    name: d.name,
    on: d.on,
    side: d.side,
    outline: d.outline,
    inner: d.inner === undefined ? None : Some(d.inner),
    width: width!,
    angle: angle!,
    flat: flat!,
    clearance: clearance!,
  }))
}

function jointToDTO(j: Joint): FeatureDTO {
  return {
    id: j.id,
    kind: 'joint',
    name: j.name,
    on: j.on,
    side: j.side,
    outline: j.outline,
    ...(j.inner.isSome() ? { inner: j.inner.unwrap() } : {}),
    width: j.width.toDTO(),
    angle: j.angle.toDTO(),
    flat: j.flat.toDTO(),
    clearance: j.clearance.toDTO(),
  }
}

// ── invariants ─────────────────────────────────────────────────────────────────────────────

function jointInvariants(j: Joint): Issue[] {
  const out: Issue[] = []
  if (j.outline === '')
    out.push({
      path: ['outline'],
      rule: 'required',
      message: 'no cut-out profile: name the outline operation',
    })
  if (j.width.canonical <= 0)
    out.push({ path: ['width'], rule: 'positive', message: 'must be greater than 0' })
  const [lo, hi] = JOINT_ANGLE_RANGE
  const a = j.angle.canonical
  if (!(a >= lo && a <= hi))
    out.push({
      path: ['angle'],
      rule: 'jointAngle',
      message: `must be ${lo}°–${hi}°`,
      params: { min: lo, max: hi },
    })
  for (const k of ['flat', 'clearance'] as const)
    if (j[k].canonical < 0)
      out.push({ path: [k], rule: 'nonNegative', message: 'must be 0 or more' })
  return out
}

// ── geometry ───────────────────────────────────────────────────────────────────────────────

/** Height of a sharp V `width` wide at its base with an included `angle` (degrees), mm. */
export function ridgeHeight(width: number, angle: number): number {
  return width / (2 * Math.tan((angle / 2) * (Math.PI / 180)))
}

/** A float mm value as an exact rational to 1e-9 mm (a tangent is not rational). */
const exactMm = (x: number): Rational =>
  Rational.create(BigInt(Math.round(x * 1e9)), 1_000_000_000n).unwrap()

/** The ridge height as an exact length (h = width / 2 at 90°, exactly). */
function heightOf(j: Joint): Rational {
  if (j.angle.exact.equals(Rational.int(90n)))
    return j.width.exact.mul(Rational.create(1n, 2n).unwrap())
  return exactMm(ridgeHeight(j.width.canonical, j.angle.canonical))
}

export const outerStepShapeId = (id: string): string => `${id}_outerStep`
export const innerStepShapeId = (id: string): string => `${id}_innerStep`
export const grooveShapeId = (id: string): string => `${id}_groove`

/** The operation `id` of the part (before or after the block), or undefined. */
function opById(ctx: ExpansionContext, id: string): Operation | undefined {
  return ctx.before.find((o) => o.id === id) ?? ctx.after?.find((o) => o.id === id)
}

const jointError = (path: string, rule: string, message: string) =>
  fail('model.invariant', `layer joint: ${message}`, {
    issues: [{ path: [path], rule, message }],
    where: 'expandJoint',
  })

/** The shape of a pocket or profile that can name a wall face. */
function wallShape(op: Operation | undefined): Shape | undefined {
  if (op?.kind !== 'pocket' && op?.kind !== 'profile') return undefined
  if (op.roughing === true) return undefined
  return op.shape
}

/** Direction of surface `id` among every operation of the part (stock faces too). */
function directionOf(id: string, ctx: ExpansionContext): Direction | undefined {
  const all = [...ctx.before, ...(ctx.after ?? [])]
  return SurfaceTable.of(all, ctx.stock)
    .get(id)
    .mapOr(undefined as Direction | undefined, (e) => e.direction)
}

/** What the outline gives every cut: its shape, and whether the joint's face is the opposite one. */
interface Wall {
  readonly shape: Shape
  readonly from: Direction
  readonly to: Direction
}

function wallOf(j: Joint, ctx: ExpansionContext): AppResult<Wall> {
  const op = opById(ctx, j.outline)
  if (op === undefined) return jointError('outline', 'jointOutline', `${j.outline} does not exist`)
  const shape = wallShape(op)
  if (shape === undefined)
    return jointError('outline', 'jointOutline', `${j.outline} is not a pocket or profile`)
  if (shape.kind === 'named') {
    if (shape.scale !== undefined && shape.scale !== 1)
      return jointError('outline', 'jointOutline', `${j.outline} is scaled; place it at scale 1`)
    const rec = ctx.shapes.find((s) => s.id === shape.shapeId)
    if (rec === undefined || rec.owner !== undefined)
      return jointError('outline', 'jointOutline', `${j.outline}'s shape is not a named shape`)
  }
  if (j.inner.isSome() && wallShape(opById(ctx, j.inner.unwrap())) === undefined)
    return jointError('inner', 'jointInner', `${j.inner.unwrap()} is not a pocket or profile`)
  const from = directionOf(op!.on, ctx)
  const to = directionOf(j.on, ctx)
  if (from === undefined || to === undefined || (to !== from && to !== oppositeDirection(from)))
    return jointError(
      'on',
      'jointFace',
      `the joint's face must face as ${j.outline} does, or the opposite way`,
    )
  return Ok({ shape, from, to })
}

/**
 * The items of the outline's loop offset inward by `d` mm (outward for d < 0), in the outline's
 * shape frame: an offset item of a named shape (it follows the shape's edits), else the offset
 * rectangle or circle.
 */
function offsetItems(
  s: Shape,
  d: Rational,
  op: 'add' | 'subtract',
  units: UnitSystem,
): AppResult<ShapeItemDTO> {
  const L = (r: Rational) => derivedLength(r, units).map((q) => q.toDTO())
  const zero = Rational.ZERO
  const twice = d.add(d)
  if (s.kind === 'named') {
    const inward = d.compare(zero) >= 0
    return L(inward ? d : d.neg()).map((distance): ShapeItemDTO => ({
      kind: 'offset',
      op,
      shapeId: s.shapeId,
      distance,
      direction: inward ? 'inward' : 'outward',
    }))
  }
  if (s.kind === 'circle')
    return collect([L(zero), L(s.diameter.exact.sub(twice))]).map(
      ([z, diameter]): ShapeItemDTO => ({
        kind: 'circle',
        op,
        center: [z!, z!],
        diameter: diameter!,
      }),
    )
  const r = s.cornerRadius.exact.sub(d)
  return collect([
    L(zero),
    L(s.length.exact.sub(twice)),
    L(s.width.exact.sub(twice)),
    L(r.compare(zero) < 0 ? zero : r),
  ]).map(([z, len, wid, cr]): ShapeItemDTO => ({
    kind: 'rectangle',
    op,
    center: [z!, z!],
    length: len!,
    width: wid!,
    cornerRadius: cr!,
  }))
}

/** The owned shapes' items by id (layer-joints.md § Expansion), in the outline's shape frame. */
function ownedItems(
  j: Joint,
  wall: Wall,
  units: UnitSystem,
  band: number | undefined,
): AppResult<{ id: string; name: string; items: ShapeItemDTO[] }[]> {
  const flat = j.flat.exact
  const inner = flat.add(j.width.exact)
  const margin = Rational.int(BigInt(-STEP_MARGIN_MM))
  const one = (id: string, name: string, items: AppResult<ShapeItemDTO>[]) =>
    collect(items).map((list) => ({ id, name: `${j.name} · ${name}`, items: list }))
  if (j.side === 'groove') {
    const centre = flat.add(j.width.exact.mul(Rational.create(1n, 2n).unwrap()))
    return collect([
      one(grooveShapeId(j.id), 'groove', [offsetItems(wall.shape, centre, 'add', units)]),
    ])
  }
  return collect([
    one(outerStepShapeId(j.id), 'outer step', [
      offsetItems(wall.shape, margin, 'add', units),
      offsetItems(wall.shape, flat, 'subtract', units),
    ]),
    // DF187: on a ring only the band of wall top inside the ridge (the opening cuts the rest)
    one(innerStepShapeId(j.id), 'inner step', [
      offsetItems(wall.shape, inner, 'add', units),
      ...(band === undefined
        ? []
        : [offsetItems(wall.shape, inner.add(exactMm(band)), 'subtract', units)]),
    ]),
  ])
}

/** The inner step's band is a multiple of this (mm), so small edits do not change it. */
const BAND_STEP_MM = 0.5
/** The band reaches at least this far past the wall's widest place into the opening (mm). */
const BAND_MARGIN_MM = 1
/**
 * DF199: the band is at least this wide (mm), the outer step's margin: the end mill that clears
 * the outer step (a 1/4″ or 6 mm one) fits it, overhanging into the opening (layer-joints.md
 * § Rings).
 */
const BAND_MIN_WIDTH_MM = STEP_MARGIN_MM

/**
 * DF187 (layer-joints.md § Rings): the width of the inner step's band when through openings
 * (through inside profiles cut from the outline's face) take away everything inside the ridge
 * beyond it, so the step need not pocket the inside the opening cuts out anyway; at least
 * `BAND_MIN_WIDTH_MM` (DF199: the overhang lies in the opening). Undefined
 * (the whole inside, as before) without the 2D port, for a groove, without such an opening, or
 * when material is left inside past the band (a tray's cavity: its pocket starts on the step's
 * floor).
 */
function innerBand(j: Joint, wall: Wall, ctx: ExpansionContext): number | undefined {
  const port = ctx.region2d
  if (port === undefined || j.side !== 'ridge') return undefined
  const shapes = loadedShapes(ctx.shapes)
  const outer = placedLoops(port, opById(ctx, j.outline), shapes)
  if (outer === undefined || outer.length === 0) return undefined
  const openings = [...ctx.before, ...(ctx.after ?? [])].filter(
    (o) =>
      o.kind === 'profile' &&
      o.side === 'inside' &&
      o.depth.isNone() &&
      o.roughing !== true &&
      directionOf(o.on, ctx) === wall.from,
  )
  if (openings.length === 0) return undefined
  let cut: Region | undefined
  for (const o of openings) {
    const loops = placedLoops(port, o, shapes)
    if (loops === undefined) continue
    const r = port.normalise(loops)
    if (r.isErr()) return undefined
    const u = cut === undefined ? r : port.union(cut, r.unwrap())
    if (u.isErr()) return undefined
    cut = u.unwrap()
  }
  if (cut === undefined) return undefined
  const outline = port.normalise(outer)
  if (outline.isErr()) return undefined
  const inner = j.flat.canonical + j.width.canonical
  const ridgeIn = port.offset(outline.unwrap(), inner)
  if (ridgeIn.isErr()) return undefined
  const left = port.difference(ridgeIn.unwrap(), cut)
  if (left.isErr() || regionArea(left.unwrap()) < AREA_EPS) return undefined
  // the band reaches the wall top's farthest place from the outline (and a margin past it)
  const boundary = regionLoops(left.unwrap())
  const total = boundary.reduce((sum, l) => sum + chainLength(l), 0)
  const step = Math.max(WALL_STEP_MM, total / WALL_SAMPLES)
  let far = inner
  for (const loop of boundary) {
    const len = chainLength(loop)
    const at = chainSampler(loop, true)
    for (let d = 0; d < len; d += step) {
      const p = at(d)
      if (p.isErr()) continue
      const c = closestOnChains(outer, p.unwrap().point)
      if (c !== undefined) far = Math.max(far, c.distance)
    }
  }
  const band = Math.ceil((far - inner + BAND_MARGIN_MM - 1e-6) / BAND_STEP_MM) * BAND_STEP_MM
  // only when the openings take every place past the band, and the band leaves a core
  const core = port.offset(outline.unwrap(), inner + band)
  if (core.isErr() || regionArea(core.unwrap()) < AREA_EPS) return undefined
  const rest = port.difference(core.unwrap(), cut)
  if (rest.isErr() || regionArea(rest.unwrap()) > AREA_EPS) return undefined
  if (band >= BAND_MIN_WIDTH_MM) return band
  // DF199: widened into the opening, so a usual end mill fits it. Everything past `band` is
  // opening (checked above), so the overhang never reaches material that stays; when it leaves
  // no core at least 2 × the margin wide, the band reaches across the opening: the whole inside
  const narrow = port.offset(outline.unwrap(), inner + BAND_MIN_WIDTH_MM + BAND_MARGIN_MM)
  if (narrow.isErr() || regionArea(narrow.unwrap()) < AREA_EPS) return undefined
  return BAND_MIN_WIDTH_MM
}

/** Areas below this (mm²) count as empty (boolean slivers). */
const AREA_EPS = 1e-3

/** The part's named shapes (and the owned ones given) as loaded models, by id. */
function loadedShapes(
  dtos: readonly ShapeDTO[],
  extra: readonly ShapeDTO[] = [],
): ReadonlyMap<string, NamedShape> {
  const out = new Map<string, NamedShape>()
  for (const s of [...dtos.filter((x) => !extra.some((e) => e.id === x.id)), ...extra]) {
    const n = shapeFromDTO(s)
    if (n.isOk()) out.set(s.id, n.unwrap())
  }
  return out
}

const angleQ = (deg: Rational): Quantity =>
  Quantity.create({
    kind: 'angle',
    source: `${deg.toFixed(deg.decimalDigits(6).unwrapOr(6))}°`,
    defaultUnit: 'deg',
    exact: deg,
    tolerance: None,
  }).unwrap()

/**
 * Where an owned shape goes (layer-joints.md § Model, Placement): placed as the outline's shape,
 * anchored at its centre on the point the outline's shape frame puts it (read from both resolved
 * shapes with the port; without it, the outline's anchor point), and mirrored onto the opposite
 * face when the joint is there.
 */
function ownedPlacement(
  j: Joint,
  wall: Wall,
  owned: { id: string; items: ShapeItemDTO[] },
  ctx: ExpansionContext,
): AppResult<Shape> {
  const src = wall.shape
  const rotation = src.kind === 'circle' ? None : src.rotation
  const mirror = src.kind === 'named' && src.mirror
  let center = src.center
  let anchor = src.anchor
  const port = ctx.region2d
  if (port !== undefined) {
    const centre = ownedCentre(port, src, owned, ctx.shapes)
    if (centre.isErr()) return centre
    const c = centre.unwrap()
    const same =
      src.anchor.u === 'centre' &&
      src.anchor.v === 'centre' &&
      Math.abs(c[0] - src.center[0].canonical) < 1e-9 &&
      Math.abs(c[1] - src.center[1].canonical) < 1e-9
    if (!same) {
      const pt = collect([
        derivedLength(exactMm(c[0]), ctx.units),
        derivedLength(exactMm(c[1]), ctx.units),
      ])
      if (pt.isErr()) return pt
      center = [pt.unwrap()[0]!, pt.unwrap()[1]!]
      anchor = CENTRE_ANCHOR
    }
  }
  if (wall.to === wall.from)
    return Ok({ kind: 'named', center, anchor, shapeId: owned.id, rotation, mirror })
  // the opposite face: (u, v) mirrored as E4b mirrors a bottom chamfer's edge
  const f = faceToFace(wall.from, wall.to, {
    length: ctx.stock.length.canonical,
    width: ctx.stock.width.canonical,
    thickness: ctx.stock.thickness.canonical,
  })
  const p: Vec2 = [center[0].canonical, center[1].canonical]
  const q: Vec2 = [
    f.m[0][0] * p[0] + f.m[0][1] * p[1] + f.t[0] + 0,
    f.m[1][0] * p[0] + f.m[1][1] * p[1] + f.t[1] + 0,
  ]
  const pt = collect([
    derivedLength(exactMm(q[0]), ctx.units),
    derivedLength(exactMm(q[1]), ctx.units),
  ])
  if (pt.isErr()) return pt
  const r = (rotation as Option<Quantity>).mapOr(Rational.ZERO, (x) => x.exact)
  // v flipped: mirror then a half turn (180° − r); u flipped: the mirror alone (−r)
  const turned = f.m[1][1] < 0 ? Rational.int(180n).sub(r) : r.neg()
  const flipAnchor = (a: Shape['anchor']): Shape['anchor'] => {
    const swap = (x: 'min' | 'centre' | 'max') => (x === 'min' ? 'max' : x === 'max' ? 'min' : x)
    return f.m[1][1] < 0 ? { u: a.u, v: swap(a.v) } : { u: swap(a.u), v: a.v }
  }
  return Ok({
    kind: 'named',
    center: [pt.unwrap()[0]!, pt.unwrap()[1]!],
    anchor: flipAnchor(anchor),
    shapeId: owned.id,
    rotation: turned.equals(Rational.ZERO) ? None : Some(angleQ(turned)),
    mirror: !mirror,
  })
}

/** The owned shape's box centre in the outline's face frame (placement.ts `placeShape`). */
function ownedCentre(
  port: Region2dPort,
  src: Shape,
  owned: { id: string; items: ShapeItemDTO[] },
  shapes: readonly ShapeDTO[],
): AppResult<Vec2> {
  const loaded = loadedShapes(shapes)
  const srcDef = shapeDefinition(src, loaded)
  if (srcDef.isErr()) return srcDef
  const rec = shapeFromDTO({ id: owned.id, name: owned.id, items: owned.items } as ShapeDTO)
  if (rec.isErr()) return rec
  const ownDef: ShapeDefinition = withOffsetSources(
    rec.unwrap().items.map((it) => mapNumbers(it)),
    lookupInDtos(shapes),
  )
  const o = shapeOrientation(src)
  return collect([orientedShape(port, srcDef.unwrap(), o), orientedShape(port, ownDef, o)])
    .mapErr((e) => e.prefixIssues('outline'))
    .map(([s, own]) => {
      const mid = (b: { min: Vec2; max: Vec2 }): Vec2 => [
        (b.min[0] + b.max[0]) / 2,
        (b.min[1] + b.max[1]) / 2,
      ]
      const size: Vec2 = [s!.bounds.max[0] - s!.bounds.min[0], s!.bounds.max[1] - s!.bounds.min[1]]
      const half = (p: 'min' | 'centre' | 'max', e: number) =>
        p === 'min' ? -e / 2 : p === 'max' ? e / 2 : 0
      const centre: Vec2 = [
        src.center[0].canonical - half(src.anchor.u, size[0]),
        src.center[1].canonical - half(src.anchor.v, size[1]),
      ]
      const ms = mid(s!.bounds)
      const mo = mid(own!.bounds)
      return [centre[0] - ms[0] + mo[0], centre[1] - ms[1] + mo[1]] as Vec2
    })
}

/** A shape item's quantities as the resolver's numbers. */
const mapNumbers = (item: NamedShape['items'][number]): ShapeDefinition[number] =>
  mapItem(item, (q: Quantity) => q.canonical)

// ── expansion ──────────────────────────────────────────────────────────────────────────────

/**
 * `ridge`: the two step pockets h deep and the two bevels `width` / 2 wide that meet at the apex;
 * `groove`: the V-bit Line on the centre line, h + `clearance` deep (layer-joints.md § Expansion).
 */
function expandJoint(j: Joint, ctx: ExpansionContext): AppResult<readonly ExpandedOperation[]> {
  const wall = wallOf(j, ctx)
  if (wall.isErr()) return wall
  const band = innerBand(j, wall.unwrap(), ctx)
  const items = ownedItems(j, wall.unwrap(), ctx.units, band)
  if (items.isErr()) return items
  const placed = collect(items.unwrap().map((o) => ownedPlacement(j, wall.unwrap(), o, ctx)))
  if (placed.isErr()) return placed
  const [first, second] = placed.unwrap()
  const h = heightOf(j)
  if (j.side === 'groove')
    return derivedLength(h.add(j.clearance.exact), ctx.units).map((depth) => [
      {
        role: 'groove',
        operation: {
          kind: 'line',
          on: j.on,
          paths: [first as Extract<Shape, { kind: 'named' }>],
          depth: { kind: 'constant', depth },
          blend: None,
          within: None,
          angle: j.angle,
        },
      },
    ])
  return collect([
    derivedLength(h, ctx.units),
    derivedLength(j.width.exact.mul(Rational.create(1n, 2n).unwrap()), ctx.units),
    derivedLength(Rational.ZERO, ctx.units),
  ]).map(([depth, bevel, zero]): ExpandedOperation[] => {
    const step = (shape: Shape): ExpandedOperation['operation'] => ({
      kind: 'pocket',
      on: j.on,
      shape,
      depth: depth!,
      floorRadius: zero!,
    })
    const chamfer = (
      role: string,
      loops: Option<readonly number[]>,
    ): ExpandedOperation['operation'] => ({
      kind: 'chamfer',
      on: j.on,
      edgeOf: ctx.ownedId(role),
      width: bevel!,
      angle: j.angle,
      stepdown: None,
      sourceEdge: None,
      loops,
      cornerLift: false,
      edgeSide: None,
      sides: None,
      sideCount: None,
    })
    return [
      { role: 'outerStep', operation: step(first!) },
      { role: 'innerStep', operation: step(second!) },
      // the outer step's inner loop: the ridge's outer base (its outer loop is in the waste)
      { role: 'outerBevel', operation: chamfer('outerStep', Some([1])) },
      // a band's outer loop only (DF187: its inner loop lies in the opening)
      {
        role: 'innerBevel',
        operation: chamfer('innerStep', band === undefined ? None : Some([0])),
      },
    ]
  })
}

function jointShapes(j: Joint, ctx: ExpansionContext): AppResult<readonly ShapeDTO[]> {
  const wall = wallOf(j, ctx)
  if (wall.isErr()) return wall
  return ownedItems(j, wall.unwrap(), ctx.units, innerBand(j, wall.unwrap(), ctx)).map((list) =>
    list.map((o): ShapeDTO => ({ id: o.id, name: o.name, owner: j.id, items: o.items })),
  )
}

/** Owned operation parameter → joint field (layer-joints.md § Expansion). */
const FIELD_OF: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  outerStep: { depth: 'width', shape: 'flat', on: 'on' },
  innerStep: { depth: 'width', shape: 'flat', on: 'on' },
  outerBevel: { width: 'width', angle: 'angle', on: 'on' },
  innerBevel: { width: 'width', angle: 'angle', on: 'on' },
  groove: { depth: 'clearance', paths: 'flat', on: 'on', tool: 'angle' },
}

function jointFieldOf(role: string, path: IssuePath): IssuePath | undefined {
  const field = FIELD_OF[role]?.[String(path[0])]
  return field === undefined ? undefined : [field]
}

function jointResult(j: Joint): Record<string, number> {
  return { height: Math.round(ridgeHeight(j.width.canonical, j.angle.canonical) * 1e4) / 1e4 }
}

// ── DFM: the wall check ────────────────────────────────────────────────────────────────────

/** The loops of an operation's shape placed in its face frame, or undefined. */
function placedLoops(
  port: Region2dPort,
  op: Operation | undefined,
  shapes: ReadonlyMap<string, NamedShape>,
): Loop[] | undefined {
  const s = wallShape(op)
  if (s === undefined) return undefined
  const placed = placeShape(port, s, shapes)
  if (placed.isErr()) return undefined
  const { outline, centre } = placed.unwrap()
  if (outline.kind !== 'region') return undefined
  return regionLoops(translateRegion(outline.region, centre))
}

/**
 * The wall's thinnest place: the shortest distance from the inner loops to the outline's loops,
 * sampled every `WALL_STEP_MM` along the inner loops; undefined when either does not place.
 */
export function thinnestWall(
  port: Region2dPort,
  outline: Operation | undefined,
  inner: Operation | undefined,
  shapes: ReadonlyMap<string, NamedShape>,
): { readonly wall: number; readonly at: Vec2 } | undefined {
  const outer = placedLoops(port, outline, shapes)
  const inside = placedLoops(port, inner, shapes)
  if (outer === undefined || inside === undefined || outer.length === 0) return undefined
  const total = inside.reduce((s, l) => s + chainLength(l), 0)
  const step = Math.max(WALL_STEP_MM, total / WALL_SAMPLES)
  let best: { wall: number; at: Vec2 } | undefined
  for (const loop of inside) {
    const len = chainLength(loop)
    const at = chainSampler(loop, true)
    for (let s = 0; s < len; s += step) {
      const p = at(s)
      if (p.isErr()) continue
      const c = closestOnChains(outer, p.unwrap().point)
      if (c !== undefined && (best === undefined || c.distance < best.wall))
        best = { wall: c.distance, at: p.unwrap().point }
    }
  }
  return best
}

/**
 * The inner glue flat (mm) the joint leaves on the wall's thinnest place (the inspector's
 * read-out): undefined without an inner wall or when either face does not place.
 */
export function jointInnerFlat(
  port: Region2dPort,
  ops: readonly Operation[],
  shapes: readonly ShapeDTO[],
  j: { readonly outline: string; readonly inner: string | undefined; width: number; flat: number },
): number | undefined {
  if (j.inner === undefined) return undefined
  const thin = thinnestWall(
    port,
    ops.find((o) => o.id === j.outline),
    ops.find((o) => o.id === j.inner),
    loadedShapes(shapes),
  )
  return thin === undefined ? undefined : thin.wall - j.flat - j.width
}

/** `dfm.jointWallThin`: the inner glue flat under `JOINT_MIN_FLAT_MM` (layer-joints.md § DFM). */
function jointWarnings(
  j: Joint,
  ops: readonly Operation[],
  stock: Stock,
  _units: UnitSystem,
  shapes: readonly ShapeDTO[],
  geometry: SpanGeometry,
): readonly DfmWarning[] {
  const port = geometry.region2d
  if (port === undefined || j.inner.isNone()) return []
  const outline = ops.find((o) => o.id === j.outline)
  const inner = ops.find((o) => o.id === j.inner.unwrap())
  if (outline === undefined || inner === undefined) return []
  const table = SurfaceTable.of(ops, stock)
  const dir = (id: string) =>
    table.get(id).mapOr(undefined as Direction | undefined, (e) => e.direction)
  const from = dir(outline.on)
  if (from === undefined || dir(inner.on) !== from) return []
  const thin = thinnestWall(port, outline, inner, loadedShapes(shapes))
  if (thin === undefined) return []
  const width = j.width.canonical
  const flat = j.flat.canonical
  const innerFlat = thin.wall - flat - width
  if (innerFlat >= JOINT_MIN_FLAT_MM - 1e-6) return []
  // the marker on the joint's face (mirrored onto the opposite face for a groove there)
  const to = dir(j.on)
  let at = thin.at
  if (to !== undefined && to !== from) {
    const f = faceToFace(from, to, {
      length: stock.length.canonical,
      width: stock.width.canonical,
      thickness: stock.thickness.canonical,
    })
    at = [
      f.m[0][0] * at[0] + f.m[0][1] * at[1] + f.t[0] + 0,
      f.m[1][0] * at[0] + f.m[1][1] * at[1] + f.t[1] + 0,
    ]
  }
  const r2 = (x: number) => Math.round(x * 100) / 100
  const fits = Math.floor((thin.wall - flat - JOINT_MIN_FLAT_MM) * 100) / 100
  return [
    {
      code: 'dfm.jointWallThin',
      severity: 'warning',
      message:
        innerFlat < 0
          ? `${j.id}: the ${j.side} breaks into the inside: the wall is ${r2(thin.wall)} mm, the glue flat and the ${j.side} take ${r2(flat + width)} mm`
          : `${j.id}: the inner glue flat is ${r2(innerFlat)} mm (wall ${r2(thin.wall)} mm), under ${JOINT_MIN_FLAT_MM} mm`,
      operation: j.id,
      parameter: 'width',
      params: {
        wall: r2(thin.wall),
        innerFlat: r2(innerFlat),
        side: j.side,
        at: [r2(at[0]), r2(at[1])],
        feature: j.id,
      },
      ...(fits > 0 ? { suggestion: { relation: 'atMost', value: fits } } : {}),
    },
  ]
}

// ── the kind ───────────────────────────────────────────────────────────────────────────────

/** The default `on` of a joint: the last facing floor of the side's direction, else that stock face. */
export function jointDefaultOn(
  side: JointSide,
  outline: Operation | undefined,
  ops: readonly Operation[],
  stock: Stock,
): string | undefined {
  if (outline === undefined) return undefined
  const table = SurfaceTable.of(ops, stock)
  const from = table.get(outline.on).mapOr(undefined as Direction | undefined, (e) => e.direction)
  if (from === undefined) return undefined
  const dir = side === 'ridge' ? from : oppositeDirection(from)
  const facing = ops.findLast(
    (o) =>
      o.kind === 'facing' &&
      table.get(o.on).mapOr(false, (e) => e.direction === dir) &&
      table.get(`${o.id}.floor`).isSome(),
  )
  return facing === undefined ? STOCK_FACE[dir] : `${facing.id}.floor`
}

/** The part's cut-out: the last through outside profile that is no roughing and owned by none. */
export function defaultOutline(ops: readonly Operation[]): Operation | undefined {
  return ops.findLast(
    (o) =>
      o.kind === 'profile' &&
      o.side === 'outside' &&
      o.depth.isNone() &&
      o.roughing !== true &&
      o.owner.isNone(),
  )
}

export const jointSpec: FeatureKindSpec<Joint> = {
  kind: 'joint',
  idPrefix: 'joint',
  label: 'Layer joint',
  schema: JointDtoSchema,
  fromDTO: jointFromDTO,
  toDTO: jointToDTO,
  invariants: jointInvariants,
  expand: expandJoint,
  ownedShapes: jointShapes,
  fieldOf: jointFieldOf,
  spanWarnings: jointWarnings,
  resultOf: (j) => jointResult(j),
  // the outline may come after the block (the cut-out is cut last)
  readsAfter: () => true,
}
