/**
 * The engraved pattern feature kind (engraved-patterns.md EP-E, E3): a motif of lines (a preset
 * SVG or the part's named shapes, with their levels) placed once on a face — at a centre and size,
 * or fitted to the boundary less the margin — and cut by one owned Line. The feature owns a
 * read-only shape `<id>_lines` (an engraving record, resolved by engraving/resolve.ts when the
 * Line's geometry is built) and the Line `<id>_line` that grooves it. Boundary and margin are
 * Pattern's (a named closed shape placed by its box centre, else the face). E4: `layout` repeats
 * the motif as a tile on Pattern's lattices (gap ≥ 0), polar tiles may turn `radial`, and
 * `fit: 'clip'` cuts the lines at the boundary less the margin.
 * Doc: docs/modes/engraved-patterns.md#engraved-pattern-feature,
 * docs/modes/engraved-patterns.md#implementation-e3, docs/modes/engraved-patterns.md#implementation-e4
 *
 * Only types come from feature.ts, which registers this kind as built in; the commands are in
 * engraving/commands.ts.
 */
import { z } from 'zod'
import type { Issue, IssuePath } from '../../../shared/errors/app-error'
import { parseWith } from '../../../shared/parse'
import { collect, fail, None, Ok, Some, type AppResult, type Option } from '../../../shared/result'
import type { Region2dPort } from '../../geometry/2d/port'
import type { DfmWarning } from '../../geometry/model'
import { quantityDto, quantityFromDTO } from '../../library/item'
import type { Stock } from '../../library/stock'
import { Quantity } from '../../quantity/quantity'
import type { QuantityDTO } from '../../quantity/quantity.dto'
import { Rational } from '../../quantity/rational'
import { derivedLength } from '../hole'
import type {
  ExpandedOperation,
  ExpansionContext,
  FeatureBase,
  FeatureKindSpec,
  SpanGeometry,
} from '../feature'
import { cutsIntoWarnings } from '../cuts-into'
import { FeatureDtoSchema, type FeatureDTO } from '../feature.dto'
import { lineDeepest, type Anchor, type LineDepth, type Operation, type Point } from '../operation'
import { grooveWidth } from '../../geometry/line'
import { CONNECT_TOLERANCE_MAX } from '../../geometry/line-connect'
import { PLANE_ID_PATTERN } from '../../geometry/plane'
import { foldPlanes, foldRole, foldRolePlane, foldWords, homeFold, planeFold } from '../fold'
import type { ProjectDoc } from '../../project/document'
import { lineCutter } from '../tool-choice'
import {
  faceRect,
  type PatternAlternate,
  type PatternBoundary,
  type PatternSpacing,
} from '../pattern/pattern'
import { shapeFromDTO, type NamedShape } from '../shape'
import {
  ENGRAVING_LATTICES,
  type EngravingRecord,
  type EngravingLattice,
  type ShapeDTO,
  MOTIF_SHAPES_MAX,
} from '../shape.dto'
import { ENGRAVING_PRESET_IDS, engravingPreset } from './presets'
import {
  ENGRAVING_HEAVY_ELEMENTS,
  ENGRAVING_HEAVY_LENGTH,
  engravingCrossings,
  resolveEngraving,
  type ResolvedEngraving,
} from './resolve'

export type EngravingMotif =
  | { readonly kind: 'preset'; readonly preset: string }
  | { readonly kind: 'shapes'; readonly shapeIds: readonly string[] }

/**
 * `whole`: the motif at its size (a lattice: only tiles wholly inside); `boundary` (single only):
 * scaled to fit the boundary less the margin; `clip` (E4): lines cut at the boundary less the
 * margin.
 */
export type EngravingFit = 'whole' | 'boundary' | 'clip'

/** E4: one motif, or tiles at the nodes of one of Pattern's lattices. */
export type EngravingLayout =
  | { readonly kind: 'single' }
  | {
      readonly kind: 'lattice'
      readonly lattice: EngravingLattice
      /** A gap ≥ 0 between the tiles' frames (0: they join), or the pitch. */
      readonly spacing: PatternSpacing
      /** Turns the lattice (tiles included) about `origin`; polar: where the rings start. */
      readonly angle: Quantity
      /** A node (face frame); None = the centre of the boundary less the margin. */
      readonly origin: Option<Point>
      readonly alternate: PatternAlternate
    }

export interface Engraving extends FeatureBase {
  readonly kind: 'engraving'
  readonly motif: EngravingMotif
  /** Where the motif's frame centre goes (face frame); None = the centre of the area. */
  readonly center: Option<Point>
  /** The motif frame's width; None = its own (a preset's SVG width, the shapes' box). */
  readonly size: Option<Quantity>
  /** About the motif's frame centre (each tile's). */
  readonly rotation: Quantity
  /** E4: `single` or a lattice of tiles. */
  readonly layout: EngravingLayout
  /** E4, polar only: each tile turned to face away from the origin (then by `rotation`). */
  readonly radial: boolean
  /** None = the `on` face's rectangle; a named closed shape placed by its box centre (Pattern's). */
  readonly boundary: Option<PatternBoundary>
  /** The uncut border inside the boundary (≥ 0). */
  readonly margin: Quantity
  readonly fit: EngravingFit
  /** The owned Line's depth: constant, start → end, or `{ min, max }` from the levels. */
  readonly depth: LineDepth
  /**
   * DF274 Connect: open lines whose ends lie within this tolerance are joined into one groove
   * (None = off). Doc: docs/modes/engraved-patterns.md#connect
   */
  readonly connect: Option<Quantity>
  /**
   * DF274 Fold: user planes hinged on an edge of `on` the motif continues over (one for now; [] =
   * off), each portion engraved by an owned Line on its plane. Doc: docs/modes/engraved-patterns.md#fold
   */
  readonly fold: readonly string[]
}

export const ownedLinesId = (featureId: string): string => `${featureId}_lines`

/** DF274: the owned shape of a fold plane's portion, `<id>_<plane>Lines`. */
export const foldLinesId = (featureId: string, planeId: string): string =>
  `${featureId}_${planeId}Lines`

/**
 * The fit a motif takes by default: tiles on a lattice are clipped (E4), a single round preset
 * fits its boundary, every other single motif keeps its size (E3, EP-F).
 */
export const defaultFit = (motif: EngravingMotif, layout: EngravingLayout): EngravingFit =>
  layout.kind === 'lattice'
    ? 'clip'
    : motif.kind === 'preset' && engravingPreset(motif.preset)?.kind === 'round'
      ? 'boundary'
      : 'whole'

/** A tile preset's lattice (gap 0), else `single` (E4); `zero` gives the gap and the angle. */
export function defaultLayout(
  motif: EngravingMotif,
  zero: { gap: Quantity; angle: Quantity },
): EngravingLayout {
  const lattice = motif.kind === 'preset' ? engravingPreset(motif.preset)?.lattice : undefined
  return lattice === undefined
    ? { kind: 'single' }
    : {
        kind: 'lattice',
        lattice,
        spacing: { kind: 'gap', gap: zero.gap },
        angle: zero.angle,
        origin: None,
        alternate: 'none',
      }
}

// ── record ─────────────────────────────────────────────────────────────────────────────────

const length = () => quantityDto('length')
const angle = () => quantityDto('angle')

/** A Line depth as stored (operation.ts `LineDepth`'s record). */
const DepthDtoSchema = z.union([
  length(),
  z.object({ start: length(), end: length() }),
  z.object({ min: length(), max: length() }),
])

/** The stored engraved pattern (`part.features[]`). */
const EngravingDtoSchema = FeatureDtoSchema.extend({
  kind: z.literal('engraving'),
  motif: z.union([
    z.object({ preset: z.string().min(1).max(64) }),
    z.object({ shapeIds: z.array(z.string()).min(1).max(MOTIF_SHAPES_MAX) }),
  ]),
  center: z.tuple([length(), length()]).optional(),
  size: length().optional(),
  rotation: angle().optional(),
  // E4: absent = single
  layout: z
    .object({
      lattice: z.enum(ENGRAVING_LATTICES),
      spacing: z.union([
        z.object({ gap: length() }),
        z.object({ pitch: z.tuple([length(), length()]) }),
      ]),
      angle: angle().optional(),
      origin: z.tuple([length(), length()]).optional(),
      alternate: z.literal('flip').optional(),
    })
    .optional(),
  radial: z.literal(true).optional(),
  boundary: z
    .object({ shapeId: z.string(), center: z.tuple([length(), length()]), rotation: angle() })
    .optional(),
  margin: length(),
  fit: z.enum(['whole', 'boundary', 'clip']).optional(),
  depth: DepthDtoSchema,
  connect: length().optional(),
  fold: z.object({ planes: z.array(z.string()).min(1).max(1) }).optional(),
})

function engravingFromDTO(raw: FeatureDTO): AppResult<Engraving> {
  const parsed = parseWith(EngravingDtoSchema, raw, 'engravingFromDTO')
  if (parsed.isErr()) return parsed
  const d = parsed.unwrap()
  const q = (dto: QuantityDTO, ...path: (string | number)[]) => quantityFromDTO(dto, ...path)
  const opt = (
    dto: QuantityDTO | undefined,
    ...path: (string | number)[]
  ): AppResult<Quantity | undefined> => (dto === undefined ? Ok(undefined) : q(dto, ...path))
  const pair = (
    p: readonly [QuantityDTO, QuantityDTO] | undefined,
    ...path: string[]
  ): AppResult<Point | undefined> =>
    p === undefined
      ? Ok(undefined)
      : collect([q(p[0], ...path, '0'), q(p[1], ...path, '1')]).map(
          (x): Point => [x[0]!, x[1]!] as const,
        )
  const dd = d.depth
  const depth: AppResult<LineDepth> =
    'start' in dd
      ? collect([q(dd.start, 'depth', 'start'), q(dd.end, 'depth', 'end')]).map(
          ([start, end]): LineDepth => ({ kind: 'ramp', start: start!, end: end! }),
        )
      : 'min' in dd
        ? collect([q(dd.min, 'depth', 'min'), q(dd.max, 'depth', 'max')]).map(
            ([min, max]): LineDepth => ({ kind: 'levels', min: min!, max: max! }),
          )
        : q(dd, 'depth').map((v): LineDepth => ({ kind: 'constant', depth: v }))
  const rotation =
    d.rotation === undefined
      ? Quantity.parse('0', { kind: 'angle', defaultUnit: 'deg' })
      : q(d.rotation, 'rotation')
  const bd = d.boundary
  const boundary: AppResult<Quantity[] | undefined> =
    bd === undefined
      ? Ok(undefined)
      : collect([
          q(bd.center[0], 'boundary', 'center', 0),
          q(bd.center[1], 'boundary', 'center', 1),
          q(bd.rotation, 'boundary', 'rotation'),
        ])
  const center = pair(d.center, 'center')
  const size = opt(d.size, 'size')
  const margin = q(d.margin, 'margin')
  const connect = opt(d.connect, 'connect')
  const ld = d.layout
  const layout: AppResult<EngravingLayout> =
    ld === undefined
      ? Ok({ kind: 'single' })
      : collect<unknown>([
          'gap' in ld.spacing
            ? q(ld.spacing.gap, 'layout', 'spacing', 'gap')
            : pair(ld.spacing.pitch, 'layout', 'spacing', 'pitch'),
          ld.angle === undefined
            ? Quantity.parse('0', { kind: 'angle', defaultUnit: 'deg' })
            : q(ld.angle, 'layout', 'angle'),
          pair(ld.origin, 'layout', 'origin'),
        ]).map(([sp, ang, o]): EngravingLayout => ({
          kind: 'lattice',
          lattice: ld.lattice,
          spacing:
            'gap' in ld.spacing
              ? { kind: 'gap', gap: sp as Quantity }
              : { kind: 'pitch', pitch: sp as Point },
          angle: ang as Quantity,
          origin: o === undefined ? None : Some(o as Point),
          alternate: ld.alternate ?? 'none',
        }))
  return collect<unknown>([depth, rotation, boundary, center, size, margin, layout, connect]).map(
    () => {
      const motif: EngravingMotif =
        'preset' in d.motif
          ? { kind: 'preset', preset: d.motif.preset }
          : { kind: 'shapes', shapeIds: [...d.motif.shapeIds] }
      const b = boundary.unwrap()
      const c = center.unwrap()
      const s = size.unwrap()
      return {
        kind: 'engraving' as const,
        id: d.id,
        name: d.name,
        on: d.on,
        motif,
        center: c === undefined ? None : Some(c),
        size: s === undefined ? None : Some(s),
        rotation: rotation.unwrap(),
        layout: layout.unwrap(),
        radial: d.radial === true,
        boundary:
          b === undefined || bd === undefined
            ? None
            : Some({ shapeId: bd.shapeId, center: [b[0]!, b[1]!] as const, rotation: b[2]! }),
        margin: margin.unwrap(),
        fit: d.fit ?? 'whole',
        depth: depth.unwrap(),
        connect: connect.unwrap() === undefined ? None : Some(connect.unwrap()!),
        fold: d.fold?.planes ?? [],
      }
    },
  )
}

function depthToDTO(d: LineDepth): z.input<typeof DepthDtoSchema> {
  return (
    d.kind === 'constant'
      ? d.depth.toDTO()
      : d.kind === 'ramp'
        ? { start: d.start.toDTO(), end: d.end.toDTO() }
        : d.kind === 'through'
          ? 'through'
          : { min: d.min.toDTO(), max: d.max.toDTO() }
  ) as never
}

function layoutToDTO(l: Extract<EngravingLayout, { kind: 'lattice' }>): unknown {
  return {
    lattice: l.lattice,
    spacing:
      l.spacing.kind === 'gap'
        ? { gap: l.spacing.gap.toDTO() }
        : { pitch: [l.spacing.pitch[0].toDTO(), l.spacing.pitch[1].toDTO()] },
    ...(l.angle.canonical === 0 ? {} : { angle: l.angle.toDTO() }),
    ...(l.origin.isSome()
      ? { origin: [l.origin.unwrap()[0].toDTO(), l.origin.unwrap()[1].toDTO()] }
      : {}),
    ...(l.alternate === 'flip' ? { alternate: 'flip' } : {}),
  }
}

function engravingToDTO(e: Engraving): FeatureDTO {
  return {
    id: e.id,
    kind: 'engraving',
    name: e.name,
    on: e.on,
    motif:
      e.motif.kind === 'preset' ? { preset: e.motif.preset } : { shapeIds: [...e.motif.shapeIds] },
    ...(e.center.isSome()
      ? { center: [e.center.unwrap()[0].toDTO(), e.center.unwrap()[1].toDTO()] }
      : {}),
    ...(e.size.isSome() ? { size: e.size.unwrap().toDTO() } : {}),
    ...(e.rotation.canonical === 0 ? {} : { rotation: e.rotation.toDTO() }),
    ...(e.layout.kind === 'single' ? {} : { layout: layoutToDTO(e.layout) }),
    ...(e.radial ? { radial: true } : {}),
    ...(e.boundary.isSome()
      ? {
          boundary: {
            shapeId: e.boundary.unwrap().shapeId,
            center: [e.boundary.unwrap().center[0].toDTO(), e.boundary.unwrap().center[1].toDTO()],
            rotation: e.boundary.unwrap().rotation.toDTO(),
          },
        }
      : {}),
    margin: e.margin.toDTO(),
    ...(e.fit === 'whole' ? {} : { fit: e.fit }),
    depth: depthToDTO(e.depth),
    ...(e.connect.isSome() ? { connect: e.connect.unwrap().toDTO() } : {}),
    ...(e.fold.length > 0 ? { fold: { planes: [...e.fold] } } : {}),
  }
}

// ── invariants ─────────────────────────────────────────────────────────────────────────────

const ZERO = Rational.ZERO

/**
 * Field rules that need no geometry. The depth's are the owned Line's (validate.ts, mapped to
 * `depth` by `fieldOf`); the motif and boundary shapes are checked with the part's shapes
 * (`engravingShapes`), the motif's lines when they resolve (resolve.ts).
 */
function engravingInvariants(e: Engraving): Issue[] {
  const issues: Issue[] = []
  const check = (ok: boolean, path: (string | number)[], rule: string, message: string) => {
    if (!ok) issues.push({ path, rule, message })
  }
  check(e.margin.exact.compare(ZERO) >= 0, ['margin'], 'nonNegative', 'must be 0 or more')
  // DF274: a tolerance over 0 and up to CONNECT_TOLERANCE_MAX (a longer bridge is a groove)
  if (e.connect.isSome()) {
    const c = e.connect.unwrap().canonical
    check(
      c > 0 && c <= CONNECT_TOLERANCE_MAX,
      ['connect'],
      'connectRange',
      `must be over 0 and at most ${CONNECT_TOLERANCE_MAX} mm`,
    )
  }
  if (e.size.isSome())
    check(e.size.unwrap().exact.compare(ZERO) > 0, ['size'], 'positive', 'must be greater than 0')
  // DF274: a fold's plane portion is a Line on the plane (not through)
  for (const id of e.fold)
    check(
      PLANE_ID_PATTERN.test(id),
      ['fold'],
      'unknownPlane',
      `${id} is not a plane id (plane1, …)`,
    )
  const l = e.layout
  if (l.kind === 'lattice') {
    if (l.spacing.kind === 'gap')
      check(
        l.spacing.gap.exact.compare(ZERO) >= 0,
        ['layout', 'spacing', 'gap'],
        'nonNegative',
        'must be 0 or more (0: the tiles join)',
      )
    else
      check(
        l.spacing.pitch.every((x) => x.exact.compare(ZERO) > 0),
        ['layout', 'spacing', 'pitch'],
        'positive',
        'both pitches must be greater than 0',
      )
  }
  check(
    !(e.fit === 'boundary' && l.kind === 'lattice'),
    ['fit'],
    'engravingFitBoundary',
    'fit to the boundary needs layout single; tiles are clipped (clip) or kept whole',
  )
  check(
    !(e.radial && !(l.kind === 'lattice' && l.lattice === 'polar')),
    ['rotation'],
    'engravingRadial',
    'radial rotation needs a polar lattice',
  )
  if (e.motif.kind === 'preset')
    check(
      engravingPreset(e.motif.preset) !== undefined,
      ['motif', 'preset'],
      'unknownPreset',
      `no such preset; one of ${ENGRAVING_PRESET_IDS.join(', ')}`,
    )
  else
    e.motif.shapeIds.forEach((id, k) =>
      check(
        /^shape[1-9]\d*$/.test(id),
        ['motif', 'shapeIds', k],
        'shapeCycle',
        "an engraving's motif is a named shape of the part, not an owned shape",
      ),
    )
  if (e.boundary.isSome())
    check(
      /^shape[1-9]\d*$/.test(e.boundary.unwrap().shapeId),
      ['boundary', 'shapeId'],
      'shapeCycle',
      "an engraving's boundary is a named shape of the part, not an owned shape",
    )
  return issues
}

// ── expansion ──────────────────────────────────────────────────────────────────────────────

const MIN_ANCHOR: Anchor = Object.freeze({ u: 'min', v: 'min' })

/**
 * One owned Line on the owned shape, placed at [0, 0] (the resolved lines keep face-frame
 * coordinates; a Clones copy moves them by its offset), with the feature's depth and the Line's
 * default blend.
 */
function expandEngraving(
  e: Engraving,
  ctx: ExpansionContext,
): AppResult<readonly ExpandedOperation[]> {
  const line = (on: string, shapeId: string, zero: Quantity): ExpandedOperation['operation'] => ({
    kind: 'line' as const,
    on,
    paths: [
      {
        kind: 'named' as const,
        center: [zero, zero] as const,
        anchor: MIN_ANCHOR,
        shapeId,
        rotation: None,
        mirror: false,
      },
    ],
    depth: e.depth,
    blend: None,
    within: None,
  })
  return derivedLength(ZERO, ctx.units).map((zero): ExpandedOperation[] => [
    { role: 'line', operation: line(e.on, ownedLinesId(e.id), zero) },
    // DF274: each fold plane's portion, a Line on the plane placing its own owned shape
    ...e.fold.map((planeId): ExpandedOperation => ({
      role: foldRole(planeId, 'Line'),
      operation: line(planeId, foldLinesId(e.id, planeId), zero),
      ...foldWords(planeId, 'line', ctx),
    })),
  ])
}

/** The engraving's owned shape record: its motif and placement as numbers (shape.dto.ts). */
export function engravingRecord(
  e: Engraving,
  before: readonly Operation[],
  stock: Stock,
): EngravingRecord {
  return {
    motif:
      e.motif.kind === 'preset' ? { preset: e.motif.preset } : { shapeIds: [...e.motif.shapeIds] },
    boundary: faceRect(e.on, before, stock),
    ...(e.boundary.isSome()
      ? {
          area: {
            shapeId: e.boundary.unwrap().shapeId,
            center: [
              e.boundary.unwrap().center[0].canonical,
              e.boundary.unwrap().center[1].canonical,
            ],
            rotation: e.boundary.unwrap().rotation.canonical,
          },
        }
      : {}),
    margin: e.margin.canonical,
    ...(e.center.isSome()
      ? { center: [e.center.unwrap()[0].canonical, e.center.unwrap()[1].canonical] }
      : {}),
    ...(e.size.isSome() ? { size: e.size.unwrap().canonical } : {}),
    rotation: e.rotation.canonical,
    ...(e.fit === 'whole' ? {} : { fit: e.fit }),
    ...(e.layout.kind === 'single' ? {} : { layout: layoutRecord(e.layout) }),
    ...(e.radial ? { radial: true as const } : {}),
    ...(e.connect.isSome() ? { connect: e.connect.unwrap().canonical } : {}),
  }
}

function layoutRecord(
  l: Extract<EngravingLayout, { kind: 'lattice' }>,
): NonNullable<EngravingRecord['layout']> {
  return {
    lattice: l.lattice,
    angle: l.angle.canonical,
    ...(l.origin.isSome()
      ? { origin: [l.origin.unwrap()[0].canonical, l.origin.unwrap()[1].canonical] }
      : {}),
    spacing:
      l.spacing.kind === 'gap'
        ? { gap: l.spacing.gap.canonical }
        : { pitch: [l.spacing.pitch[0].canonical, l.spacing.pitch[1].canonical] },
    ...(l.alternate === 'flip' ? { alternate: 'flip' as const } : {}),
  }
}

function engravingShapes(e: Engraving, ctx: ExpansionContext): AppResult<readonly ShapeDTO[]> {
  const issue = (path: (string | number)[], rule: string, message: string, shapeId: string) =>
    fail('input.malformed', `shape ${shapeId}: ${message}`, {
      issues: [{ path, rule, message }],
      data: { shapeId },
    })
  const find = (id: string) => ctx.shapes.find((s) => s.id === id && s.owner === undefined)
  const noShape = "no such shape; design_shape_list lists the part's shapes"
  if (e.motif.kind === 'shapes')
    for (const [k, id] of e.motif.shapeIds.entries())
      if (find(id) === undefined)
        return issue(['motif', 'shapeIds', k], 'unknownShape', noShape, id)
  if (e.boundary.isSome()) {
    const id = e.boundary.unwrap().shapeId
    const b = find(id)
    if (b === undefined) return issue(['boundary', 'shapeId'], 'unknownShape', noShape, id)
    if (b.items.some((i) => i.kind === 'path' && i.closed === false))
      return issue(
        ['boundary', 'shapeId'],
        'engravingBoundaryOpen',
        'the boundary must be a closed shape',
        id,
      )
  }
  const folds = foldPlanes(e.on, e.fold, ctx)
  if (folds.isErr()) return folds
  const record = engravingRecord(e, ctx.before, ctx.stock)
  const f = folds.unwrap()
  return Ok([
    {
      id: ownedLinesId(e.id),
      name: `${e.name} · lines`,
      items: [],
      owner: e.id,
      engraving: f.length === 0 ? record : { ...record, fold: homeFold(f[0]!.development) },
    },
    // DF274: each plane's portion in the plane frame
    ...f.map(({ planeId, development: d }): ShapeDTO => ({
      id: foldLinesId(e.id, planeId),
      name: `${e.name} · lines on ${planeId}`,
      items: [],
      owner: e.id,
      engraving: { ...record, boundary: d.planeRect, fold: planeFold(d) },
    })),
  ])
}

// ── checks ─────────────────────────────────────────────────────────────────────────────────

/** Owned Line parameter → engraving field. */
function engravingFieldOf(role: string, path: IssuePath): IssuePath | undefined {
  const onPlane = foldRolePlane(role) !== undefined
  if (role !== 'line' && !onPlane) return undefined
  const head = String(path[0])
  // DF274: a fold Line's surface is the fold's plane
  if (head === 'on' && onPlane) return ['fold']
  if (head === 'depth' || head === 'on') return [head, ...path.slice(1)]
  // the owned shape's resolution names the engraving's own fields (resolve.ts)
  if (head === 'shapes') return path.slice(2)
  if (head === 'paths') return ['motif']
  return undefined
}

/**
 * What an engraving's owned shape resolves to (cached), from the part's shape records: the lines
 * and the facts; undefined when it does not resolve. The add/update result, the findings, the
 * inspector's read-out and the viewport.
 */
export function engravingResolved(
  featureId: string,
  shapes: readonly ShapeDTO[],
  port: Region2dPort | undefined,
  /** DF274: a fold plane's portion instead of the `on` face's. */
  planeId?: string,
): ResolvedEngraving | undefined {
  const id = planeId === undefined ? ownedLinesId(featureId) : foldLinesId(featureId, planeId)
  const own = shapes.find((s) => s.id === id)
  const rec = own?.engraving
  if (rec === undefined) return undefined
  const ids = new Set([
    ...('shapeIds' in rec.motif ? rec.motif.shapeIds : []),
    ...(rec.area === undefined ? [] : [rec.area.shapeId]),
  ])
  const loaded = new Map<string, NamedShape>()
  for (const s of shapes)
    if (ids.has(s.id)) {
      const n = shapeFromDTO(s)
      if (n.isErr()) return undefined
      loaded.set(s.id, n.unwrap())
    }
  const r = resolveEngraving(rec, loaded, port)
  return r.isOk() ? r.unwrap() : undefined
}

/**
 * `dfm.engravingEmpty` (no line inside the boundary less the margin: the margin leaves nothing,
 * or the motif sits wholly outside it) and `dfm.engravingHeavy` (info: more than
 * `ENGRAVING_HEAVY_ELEMENTS` lines and arcs or `ENGRAVING_HEAVY_LENGTH` mm); `operation` = the
 * feature id. The Line's own findings (`dfm.lineTooDeep`, `dfm.lineShallow`) come from the owned
 * Line.
 */
function engravingWarnings(
  e: Engraving,
  _ops: readonly Operation[],
  _stock: Stock,
  _units: unknown,
  shapes: readonly ShapeDTO[],
  geometry: SpanGeometry,
): DfmWarning[] {
  const r = engravingResolved(e.id, shapes, geometry.region2d)
  if (r === undefined) return []
  const { area, bounds, elements, length } = r.facts
  const outside =
    area === undefined ||
    bounds === undefined ||
    bounds.max[0] < area.min[0] ||
    bounds.min[0] > area.max[0] ||
    bounds.max[1] < area.min[1] ||
    bounds.min[1] > area.max[1]
  const out: DfmWarning[] = []
  if (outside)
    out.push({
      code: 'dfm.engravingEmpty',
      severity: 'warning',
      message: `${e.name}: no line lies inside the boundary less the margin; make the margin smaller or move the motif`,
      operation: e.id,
      parameter: 'margin',
      params: { feature: e.id },
    })
  if (elements > ENGRAVING_HEAVY_ELEMENTS || length > ENGRAVING_HEAVY_LENGTH)
    out.push({
      code: 'dfm.engravingHeavy',
      severity: 'info',
      message: `${e.name}: ${elements} lines and arcs (${Math.round(length)} mm): the part updates more slowly`,
      operation: e.id,
      parameter: 'motif',
      params: { feature: e.id, elements, length: Math.round(length) },
    })
  // DF350: grooves that cut into another feature's walls or area on the face
  out.push(...cutsIntoWarnings(e, 'grooves', _ops, geometry))
  return out
}

/**
 * Results of `design.engraving.add/update` (engraved-patterns.md § Agent API): lines, length,
 * size, tiles, crossings, and `maxWidth`, the owned Line's groove at its deepest (the read-out's
 * groove width, `grooveWidth`).
 */
function engravingResult(
  e: Engraving,
  shapes: readonly ShapeDTO[],
  port: Region2dPort | undefined,
  owned: {
    readonly operations: readonly Operation[]
    readonly snapshots?: ProjectDoc['snapshots']
  },
): Record<string, number> {
  const r = engravingResolved(e.id, shapes, port)
  if (r === undefined) return {}
  const line = owned.operations.find((o) => o.id === `${e.id}_line`)
  const maxWidth =
    line?.kind === 'line'
      ? grooveWidth(lineCutter(line, owned.snapshots), lineDeepest(line.depth))
      : undefined
  return {
    ...(maxWidth === undefined ? {} : { maxWidth: Math.round(maxWidth * 100) / 100 }),
    lines: r.facts.lines,
    length: Math.round(r.facts.length * 10) / 10,
    size: Math.round(r.facts.size * 100) / 100,
    ...(e.layout.kind === 'lattice' ? { tiles: r.facts.tiles } : {}),
    crossings: engravingCrossings(r.lines),
    ...(r.facts.joined === undefined ? {} : { joined: r.facts.joined }),
    // DF274: the lines on the fold's planes
    ...(e.fold.length > 0
      ? {
          foldLines: e.fold.reduce(
            (n, planeId) => n + (engravingResolved(e.id, shapes, port, planeId)?.facts.lines ?? 0),
            0,
          ),
        }
      : {}),
  }
}

export const engravingSpec: FeatureKindSpec<Engraving> = {
  kind: 'engraving',
  idPrefix: 'engraving',
  label: 'Engraved pattern',
  fromDTO: engravingFromDTO,
  toDTO: engravingToDTO,
  invariants: engravingInvariants,
  expand: expandEngraving,
  ownedShapes: engravingShapes,
  fieldOf: engravingFieldOf,
  spanWarnings: engravingWarnings,
  resultOf: engravingResult,
}
