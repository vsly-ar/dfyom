/**
 * The hole feature kind (v0.4 F3, F4): one round hole with an optional counterbore or countersink
 * at its mouth, sizes from the built-in fastener table, expanded to a drilling (simple), a
 * circular pocket plus a drilling on its floor (counterbore), or a drilling plus a chamfer on its
 * mouth (countersink), or a recess with the drilling and the chamfer on its floor (recessed
 * countersink, hardening H1), or a hex nut recess cut by a main tool and a corner tool on its
 * rest, with the drilling from the face (hex recess, hardening DF180).
 * Doc: docs/modes/design-v0.4.md#hole-feature, docs/modes/hex-recess.md, docs/modes/design-v0.4.md#implementation-f3,
 * docs/modes/design-v0.4.md#implementation-f4,
 * docs/modes/hole-slots-and-round-corners.md#implementation-h1
 *
 * Only types come from feature.ts, which registers this kind as built in (so every reader of a
 * part knows it); the commands are in hole-commands.ts.
 */
import { z } from 'zod'
import type { Issue, IssuePath } from '../../shared/errors/app-error'
import { parseWith } from '../../shared/parse'
import { collect, fail, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import { localStock } from '../geometry/face'
import { chamferTerraces, type DfmWarning } from '../geometry/model'
import { quantityDto, quantityFromDTO } from '../library/item'
import type { UnitSystem } from '../project/document'
import { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import { Tolerance } from '../quantity/tolerance'
import { FASTENER_FITS, FASTENER_TABLE, type FastenerFit, type FastenerRow } from './fastener/data'
import type { ExpandedOperation, ExpansionContext, FeatureBase, FeatureKindSpec } from './feature'
import { FeatureDtoSchema, type FeatureDTO } from './feature.dto'
import { CENTRE_ANCHOR, DEFAULTS, fieldContext, type Point, type Shape } from './operation'
import type { ShapeDTO } from './shape.dto'
import { SurfaceTable } from './surfaces'
import { HOLE_BOTTOMS, type HoleBottomKind } from './part.dto'

/** How a countersink is cut (F7): a chamfer mill, or terraces by the hole's end mill. */
export const CS_METHODS = ['chamfer', 'stepped'] as const
export type CsMethod = (typeof CS_METHODS)[number]

/** Hole types, one `HoleHead` variant each. */
export const HOLE_TYPES = [
  'simple',
  'counterbore',
  'countersink',
  'recessedCountersink',
  'hexRecess',
] as const
export type HoleType = (typeof HOLE_TYPES)[number]

export const HOLE_PURPOSES = ['clearance', 'tapDrill'] as const
export type HolePurpose = (typeof HOLE_PURPOSES)[number]

/** Table keys (`M3`), for the argument and record schemas. */
export const FASTENER_SIZES = FASTENER_TABLE.map((r) => r.size) as [string, ...string[]]

/** What sits at the hole's mouth, by `type`; each variant carries only its own sizes. */
export type HoleHead =
  | { readonly type: 'simple' }
  | { readonly type: 'counterbore'; readonly cbDiameter: Quantity; readonly cbDepth: Quantity }
  | {
      readonly type: 'countersink'
      readonly csDiameter: Quantity
      readonly csAngle: Quantity
      /**
       * Some = `csMethod: stepped` (F7, D41): terraces of at most this height by the hole's own
       * end mill; None = `chamfer` (a chamfer mill, the default).
       */
      readonly csStepdown: Option<Quantity>
    }
  | {
      /**
       * H1 (hole-slots-and-round-corners.md § Recessed countersink type): a recess `cbDiameter` ×
       * `cbDepth` on the face, then the hole and a countersink (`csDiameter` at the recess floor,
       * `csAngle`, chamfer mill only) on the recess floor.
       */
      readonly type: 'recessedCountersink'
      readonly cbDiameter: Quantity
      readonly cbDepth: Quantity
      readonly csDiameter: Quantity
      readonly csAngle: Quantity
    }
  | {
      /**
       * DF180 (hex-recess.md): a hex nut recess `hexAcrossFlats` × `hexDepth` on the face, turned
       * by `hexRotation` (0 = two flats parallel to u), its corners rounded to `hexCornerRadius`
       * and grown by the corner relief. Its roughing by a main tool is Plan's (PW8: the hex
       * pocket's default rough pass).
       */
      readonly type: 'hexRecess'
      readonly hexAcrossFlats: Quantity
      readonly hexDepth: Quantity
      readonly hexRotation: Quantity
      readonly hexCornerRadius: Quantity
    }

export interface Hole extends FeatureBase {
  readonly kind: 'hole'
  /** `[u, v]` of the hole axis in the face frame (anchor: the centre). */
  readonly center: Point
  /** Table key; None = custom. It refills the sizes when chosen, never afterwards on its own. */
  readonly fastener: Option<string>
  readonly purpose: HolePurpose
  readonly fit: FastenerFit
  readonly diameter: Quantity
  readonly bottom: HoleBottomKind
  /** From the face, to full diameter; None for `through`. */
  readonly depth: Option<Quantity>
  /** How far the head sits below the face; only used when defaults are filled. */
  readonly headSink: Quantity
  readonly head: HoleHead
  /**
   * H2 (hole-slots-and-round-corners.md § Slotted holes): a slotted (long) hole, `length` the
   * centre-to-centre travel (> 0) and `rotation` its direction in the face frame (counter-clockwise
   * from +u); None = a round hole (`slotLength` 0).
   */
  readonly slot: Option<HoleSlot>
  /**
   * DF602 (design-v0.4.md § Top-edge chamfer): Some = the owned chamfer `<id>_chamfer` on the
   * hole's top edge (the drilling's mouth, a counterbore's rim); simple and counterbore only, off
   * by default.
   */
  readonly chamfer: Option<HoleChamfer>
}

/** DF602: the hole's top-edge chamfer, sized as the chamfer operation (width at the face, D45). */
export interface HoleChamfer {
  readonly width: Quantity
  readonly angle: Quantity
}

/** DF602: the hole types whose top edge may carry the hole's own chamfer. */
export const holeChamfers = (type: HoleType): boolean => type === 'simple' || type === 'counterbore'

export interface HoleSlot {
  readonly length: Quantity
  readonly rotation: Quantity
}

// ── table values ───────────────────────────────────────────────────────────────────────────

export const fastenerRow = (size: string): FastenerRow | undefined =>
  FASTENER_TABLE.find((r) => r.size === size)

const MM_PER_INCH = Rational.create(254n, 10n).unwrap()
const HALF = Rational.create(1n, 2n).unwrap()

/** Display source of a derived length (exact value kept): mm or inch, at most 4 / 5 decimals. */
function lengthSource(exactMm: Rational, units: UnitSystem): string {
  const inch = units === 'inch'
  const v = inch ? exactMm.div(MM_PER_INCH).unwrap() : exactMm
  const max = inch ? 5 : 4
  const text = v.toFixed(v.decimalDigits(max).unwrapOr(max))
  return inch ? `${text}"` : `${text} mm`
}

/** A length computed from others (exact), shown in the project's units. */
export function derivedLength(
  exactMm: Rational,
  units: UnitSystem,
  tolerance: Quantity['tolerance'] = None,
): AppResult<Quantity> {
  return Quantity.create({
    kind: 'length',
    source: lengthSource(exactMm, units),
    defaultUnit: fieldContext('length', units).defaultUnit,
    exact: exactMm,
    tolerance,
  })
}

const tableLength = (mm: number, units: UnitSystem): AppResult<Quantity> =>
  Quantity.parse(`${mm} mm`, fieldContext('length', units))

/**
 * A recessed countersink's default recess Ø: `csDiameter` + the ledge (1 mm / 0.04″, 0.5 mm each
 * side; hole-slots-and-round-corners.md § Recessed countersink type).
 */
export function recessDiameter(csDiameter: Quantity, units: UnitSystem): AppResult<Quantity> {
  return Quantity.parse(DEFAULTS.recessLedge[units], fieldContext('length', units)).andThen(
    (ledge) => derivedLength(csDiameter.exact.add(ledge.exact), units),
  )
}

/** The sizes the table gives a hole (design-v0.4.md § Fastener table). */
export interface HoleTableSizes {
  readonly diameter: Quantity
  readonly cbDiameter: Quantity
  /** k + `headSink`. */
  readonly cbDepth: Quantity
  /** Countersunk head dk + 2 × `headSink`. */
  readonly csDiameter: Quantity
  /** The countersunk head's angle (90° ISO). */
  readonly csAngle: Quantity
  /** A recessed countersink's recess Ø: `csDiameter` + the ledge (H1). */
  readonly recessDiameter: Quantity
  /** DF180: the hex nut's s + the nut clearance. */
  readonly hexAcrossFlats: Quantity
  /** DF180: the hex nut's m max + `headSink`. */
  readonly hexDepth: Quantity
}

export function holeTableSizes(
  row: FastenerRow,
  purpose: HolePurpose,
  fit: FastenerFit,
  headSink: Quantity,
  units: UnitSystem,
): AppResult<HoleTableSizes> {
  const d = purpose === 'tapDrill' ? row.tapDrill : row.clearance[fit]
  const k = tableLength(row.socketHead.height, units)
  const dk = tableLength(row.countersunkHead.diameter, units)
  const sink2 = headSink.exact.add(headSink.exact)
  return collect([
    tableLength(d, units),
    tableLength(row.counterbore.diameter, units),
    k.andThen((k) => derivedLength(k.exact.add(headSink.exact), units)),
    dk.andThen((dk) => derivedLength(dk.exact.add(sink2), units)),
    Quantity.parse(`${row.countersunkHead.angle}°`, fieldContext('angle', units)),
    Quantity.parse(DEFAULTS.nutClearance[units], fieldContext('length', units)).andThen((c) =>
      tableLength(row.hexNut.acrossFlats, units).andThen((s) =>
        derivedLength(s.exact.add(c.exact), units),
      ),
    ),
    tableLength(row.hexNut.height, units).andThen((m) =>
      derivedLength(m.exact.add(headSink.exact), units),
    ),
  ]).andThen(([diameter, cbDiameter, cbDepth, csDiameter, csAngle, hexAf, hexDepth]) =>
    recessDiameter(csDiameter!, units).map((recess) => ({
      diameter: diameter!,
      cbDiameter: cbDiameter!,
      cbDepth: cbDepth!,
      csDiameter: csDiameter!,
      csAngle: csAngle!,
      recessDiameter: recess,
      hexAcrossFlats: hexAf!,
      hexDepth: hexDepth!,
    })),
  )
}

// ── record ─────────────────────────────────────────────────────────────────────────────────

const length = () => quantityDto('length')

/** The stored hole (`part.features[]`): flat, as the parameters are named. */
const HoleDtoSchema = FeatureDtoSchema.extend({
  kind: z.literal('hole'),
  type: z.enum(HOLE_TYPES),
  fastener: z.enum(FASTENER_SIZES).optional(),
  purpose: z.enum(HOLE_PURPOSES),
  fit: z.enum(FASTENER_FITS),
  center: z.tuple([length(), length()]),
  diameter: length(),
  bottom: z.enum(HOLE_BOTTOMS),
  depth: length().optional(),
  headSink: length(),
  cbDiameter: length().optional(),
  cbDepth: length().optional(),
  csDiameter: length().optional(),
  csAngle: quantityDto('angle').optional(),
  /** F7: stored only when `stepped`, with `csStepdown`. */
  csMethod: z.enum(CS_METHODS).optional(),
  csStepdown: length().optional(),
  /** H2: stored only for a slotted hole, both together. */
  slotLength: length().optional(),
  rotation: quantityDto('angle').optional(),
  /** DF180: a hex recess's sizes. */
  hexAcrossFlats: length().optional(),
  hexDepth: length().optional(),
  hexRotation: quantityDto('angle').optional(),
  hexCornerRadius: length().optional(),
  /** DF602: the top-edge chamfer; absent = none. */
  chamfer: z.object({ width: length(), angle: quantityDto('angle') }).optional(),
})

function holeFromDTO(raw: FeatureDTO): AppResult<Hole> {
  const parsed = parseWith(HoleDtoSchema, raw, 'holeFromDTO')
  if (parsed.isErr()) return parsed
  const d = parsed.unwrap()
  type Dto = z.output<ReturnType<typeof length>> | z.output<ReturnType<typeof quantityDto>>
  const q = (dto: Dto, ...path: (string | number)[]) => quantityFromDTO(dto, ...path)
  const missing = (path: string) =>
    fail('input.malformed', `hole ${d.id}: ${path} is missing`, {
      issues: [{ path: [path], rule: 'required', message: `is required for a ${d.type}` }],
      where: 'holeFromDTO',
    })
  /** A head size: required by its own type (and a recessed countersink), ignored otherwise. */
  const head = (type: HoleType, dto: Dto | undefined, path: string) =>
    d.type !== type && d.type !== 'recessedCountersink'
      ? Ok(undefined)
      : dto === undefined
        ? missing(path)
        : q(dto, path)
  const opt = (dto: Dto | undefined, path: string) =>
    dto === undefined ? Ok(undefined) : q(dto, path)
  /** DF180: a hex recess size, required for that type, ignored otherwise. */
  const hex = (dto: Dto | undefined, path: string) =>
    d.type !== 'hexRecess' ? Ok(undefined) : dto === undefined ? missing(path) : q(dto, path)
  return collect<Quantity | undefined>([
    q(d.center[0], 'center', 0),
    q(d.center[1], 'center', 1),
    q(d.diameter, 'diameter'),
    opt(d.depth, 'depth'),
    q(d.headSink, 'headSink'),
    head('counterbore', d.cbDiameter, 'cbDiameter'),
    head('counterbore', d.cbDepth, 'cbDepth'),
    head('countersink', d.csDiameter, 'csDiameter'),
    head('countersink', d.csAngle, 'csAngle'),
    d.type === 'countersink' && d.csMethod === 'stepped'
      ? head('countersink', d.csStepdown, 'csStepdown')
      : Ok(undefined),
    opt(d.slotLength, 'slotLength'),
    d.slotLength === undefined
      ? Ok(undefined)
      : d.rotation === undefined
        ? missing('rotation')
        : q(d.rotation, 'rotation'),
    hex(d.hexAcrossFlats, 'hexAcrossFlats'),
    hex(d.hexDepth, 'hexDepth'),
    hex(d.hexRotation, 'hexRotation'),
    hex(d.hexCornerRadius, 'hexCornerRadius'),
    opt(d.chamfer?.width, 'chamfer.width'),
    opt(d.chamfer?.angle, 'chamfer.angle'),
  ]).map(
    ([
      u,
      v,
      diameter,
      depth,
      headSink,
      cbDiameter,
      cbDepth,
      csDiameter,
      csAngle,
      step,
      sl,
      rot,
      hexAf,
      hexDepth,
      hexRot,
      hexR,
      chWidth,
      chAngle,
    ]) => ({
      kind: 'hole',
      id: d.id,
      name: d.name,
      on: d.on,
      center: [u!, v!],
      fastener: d.fastener === undefined ? None : Some(d.fastener),
      purpose: d.purpose,
      fit: d.fit,
      diameter: diameter!,
      bottom: d.bottom,
      depth: depth === undefined ? None : Some(depth),
      headSink: headSink!,
      head:
        d.type === 'counterbore'
          ? { type: 'counterbore', cbDiameter: cbDiameter!, cbDepth: cbDepth! }
          : d.type === 'countersink'
            ? {
                type: 'countersink',
                csDiameter: csDiameter!,
                csAngle: csAngle!,
                csStepdown: step === undefined ? None : Some(step),
              }
            : d.type === 'recessedCountersink'
              ? {
                  type: 'recessedCountersink',
                  cbDiameter: cbDiameter!,
                  cbDepth: cbDepth!,
                  csDiameter: csDiameter!,
                  csAngle: csAngle!,
                }
              : d.type === 'hexRecess'
                ? {
                    type: 'hexRecess',
                    hexAcrossFlats: hexAf!,
                    hexDepth: hexDepth!,
                    hexRotation: hexRot!,
                    hexCornerRadius: hexR!,
                  }
                : { type: 'simple' },
      slot: sl === undefined ? None : Some({ length: sl, rotation: rot! }),
      chamfer: chWidth === undefined ? None : Some({ width: chWidth, angle: chAngle! }),
    }),
  )
}

function holeToDTO(h: Hole): FeatureDTO {
  return {
    id: h.id,
    kind: 'hole',
    name: h.name,
    on: h.on,
    type: h.head.type,
    ...(h.fastener.isSome() ? { fastener: h.fastener.unwrap() } : {}),
    purpose: h.purpose,
    fit: h.fit,
    center: [h.center[0].toDTO(), h.center[1].toDTO()],
    diameter: h.diameter.toDTO(),
    bottom: h.bottom,
    ...(h.depth.isSome() ? { depth: h.depth.unwrap().toDTO() } : {}),
    headSink: h.headSink.toDTO(),
    ...(h.head.type === 'counterbore' || h.head.type === 'recessedCountersink'
      ? { cbDiameter: h.head.cbDiameter.toDTO(), cbDepth: h.head.cbDepth.toDTO() }
      : {}),
    ...(h.head.type === 'recessedCountersink'
      ? { csDiameter: h.head.csDiameter.toDTO(), csAngle: h.head.csAngle.toDTO() }
      : {}),
    ...(h.head.type === 'countersink'
      ? {
          csDiameter: h.head.csDiameter.toDTO(),
          csAngle: h.head.csAngle.toDTO(),
          ...(h.head.csStepdown.isSome()
            ? { csMethod: 'stepped', csStepdown: h.head.csStepdown.unwrap().toDTO() }
            : {}),
        }
      : {}),
    ...(h.slot.isSome()
      ? {
          slotLength: h.slot.unwrap().length.toDTO(),
          rotation: h.slot.unwrap().rotation.toDTO(),
        }
      : {}),
    ...(h.head.type === 'hexRecess'
      ? {
          hexAcrossFlats: h.head.hexAcrossFlats.toDTO(),
          hexDepth: h.head.hexDepth.toDTO(),
          hexRotation: h.head.hexRotation.toDTO(),
          hexCornerRadius: h.head.hexCornerRadius.toDTO(),
        }
      : {}),
    ...(h.chamfer.isSome()
      ? {
          chamfer: {
            width: h.chamfer.unwrap().width.toDTO(),
            angle: h.chamfer.unwrap().angle.toDTO(),
          },
        }
      : {}),
  }
}

// ── invariants ─────────────────────────────────────────────────────────────────────────────

const ZERO = Rational.ZERO

/** The parameter table's rules (design-v0.4.md § Checks and DFM), at the feature's fields. */
function holeInvariants(h: Hole): Issue[] {
  const issues: Issue[] = []
  const check = (ok: boolean, path: string, rule: string, message: string, params?: object) => {
    if (!ok)
      issues.push({
        path: [path],
        rule,
        message,
        ...(params === undefined ? {} : { params: params as Record<string, unknown> }),
      })
  }
  const positive = (q: Quantity, path: string) => {
    const ok = q.exact.compare(ZERO) > 0
    check(ok, path, 'positive', 'must be greater than 0', { actual: q.canonical })
    return ok
  }
  positive(h.diameter, 'diameter')
  check(h.headSink.exact.compare(ZERO) >= 0, 'headSink', 'nonNegative', 'must be 0 or more', {
    actual: h.headSink.canonical,
  })
  check(
    h.purpose === 'clearance' || h.head.type === 'simple',
    'purpose',
    'tapDrillSimple',
    'a tap drill hole has no counterbore or countersink',
  )
  const blind = h.bottom !== 'through'
  check(
    blind === h.depth.isSome(),
    'depth',
    blind ? 'required' : 'notForBottom',
    blind ? `is required for a ${h.bottom} bottom` : 'is not used for a through hole',
  )
  const depth: Quantity | undefined =
    blind && h.depth.isSome() && positive(h.depth.unwrap(), 'depth') ? h.depth.unwrap() : undefined
  if (h.chamfer.isSome()) {
    // DF602: the angle's range is the owned chamfer's rule (validate.ts), reported at chamfer.angle
    check(
      holeChamfers(h.head.type),
      'chamfer',
      'notForType',
      'a top-edge chamfer is for simple and counterbore holes (a countersink is one already)',
    )
    const w = h.chamfer.unwrap().width
    check(w.exact.compare(ZERO) > 0, 'chamfer.width', 'positive', 'must be greater than 0', {
      actual: w.canonical,
    })
  }
  if (h.slot.isSome()) {
    // H2: a slot is cut as pockets (flat floor) with a chamfer-mill countersink along its outline
    positive(h.slot.unwrap().length, 'slotLength')
    const notForSlot = (ok: boolean, path: string, message: string) =>
      check(ok, path, 'notForSlot', message)
    notForSlot(
      h.bottom !== 'drillPoint',
      'bottom',
      'a slotted hole has a flat bottom or is through',
    )
    notForSlot(h.purpose !== 'tapDrill', 'purpose', 'a slotted hole is a clearance hole')
    notForSlot(
      h.head.type !== 'countersink' || h.head.csStepdown.isNone(),
      'csMethod',
      'a slotted countersink is cut with a chamfer mill (stepped: round holes only)',
    )
    notForSlot(h.head.type !== 'hexRecess', 'type', 'a hex recess is for round holes only')
  }
  if (h.head.type === 'hexRecess') {
    // DF180 (hex-recess.md § Parameters)
    const { hexAcrossFlats: af, hexDepth, hexCornerRadius: r } = h.head
    check(
      af.exact.compare(h.diameter.exact) > 0,
      'hexAcrossFlats',
      'greaterThanDiameter',
      'must be greater than the hole diameter',
      { min: h.diameter.canonical, actual: af.canonical },
    )
    if (positive(hexDepth, 'hexDepth') && depth !== undefined)
      check(
        hexDepth.exact.compare(depth.exact) < 0,
        'hexDepth',
        'lessThanDepth',
        'must be less than the hole depth',
        { max: depth.canonical, actual: hexDepth.canonical },
      )
    if (positive(r, 'hexCornerRadius'))
      check(
        r.canonical < af.canonical / 4,
        'hexCornerRadius',
        'cornerRadiusRange',
        'must be less than a quarter of the width across flats',
        { max: round3(af.canonical / 4), actual: r.canonical },
      )
  }
  if (h.head.type === 'counterbore') {
    const { cbDiameter, cbDepth } = h.head
    check(
      cbDiameter.exact.compare(h.diameter.exact) > 0,
      'cbDiameter',
      'greaterThanDiameter',
      'must be greater than the hole diameter',
      { min: h.diameter.canonical, actual: cbDiameter.canonical },
    )
    if (positive(cbDepth, 'cbDepth') && depth !== undefined)
      check(
        cbDepth.exact.compare(depth.exact) < 0,
        'cbDepth',
        'lessThanDepth',
        'must be less than the hole depth',
        { max: depth.canonical, actual: cbDepth.canonical },
      )
  }
  if (h.head.type === 'countersink' || h.head.type === 'recessedCountersink') {
    // the angle's range and the stepdown's minimum are the owned chamfer's rules (validate.ts),
    // reported at csAngle / csStepdown by fieldOf
    const { csDiameter, csAngle } = h.head
    const wider = csDiameter.exact.compare(h.diameter.exact) > 0
    check(wider, 'csDiameter', 'greaterThanDiameter', 'must be greater than the hole diameter', {
      min: h.diameter.canonical,
      actual: csDiameter.canonical,
    })
    // H1: the recess is at least as wide as the countersink (equal: the cone cuts the recess
    // floor away, a construction surface of its dependants, construction-surfaces.md)
    let recess = 0
    if (h.head.type === 'recessedCountersink') {
      const { cbDiameter, cbDepth } = h.head
      check(
        cbDiameter.exact.compare(csDiameter.exact) >= 0,
        'cbDiameter',
        'atLeastCsDiameter',
        'must be at least the countersink diameter',
        { min: csDiameter.canonical, actual: cbDiameter.canonical },
      )
      if (positive(cbDepth, 'cbDepth')) recess = cbDepth.canonical
    }
    if (wider && depth !== undefined) {
      // below a recess the cone starts at its floor: cbDepth + cone < depth
      const tan = Math.tan(((csAngle.canonical / 2) * Math.PI) / 180)
      const cone = (csDiameter.canonical - h.diameter.canonical) / 2 / tan
      const room = depth.canonical - recess
      check(
        !(tan > 0) || cone < room,
        'csDiameter',
        'countersinkTooDeep',
        recess > 0
          ? `the countersink cone (${round3(cone)} mm deep) must end above the hole bottom (${round3(room)} mm below the recess floor)`
          : `the countersink cone (${round3(cone)} mm deep) must end above the hole bottom (depth ${depth.canonical} mm)`,
        {
          coneDepth: round3(cone),
          depth: depth.canonical,
          ...(recess > 0 ? { cbDepth: recess } : {}),
          max: Math.floor((h.diameter.canonical + 2 * room * tan) * 1000 + 1e-6) / 1000,
          actual: csDiameter.canonical,
        },
      )
    }
  }
  return issues
}

const round3 = (x: number) => Math.round(x * 1000) / 1000

// ── expansion ──────────────────────────────────────────────────────────────────────────────

/**
 * simple → `drill`; counterbore → `counterbore` (circular pocket) then `drill` on its floor,
 * blind depth `depth − cbDepth`; countersink → `drill` then `countersink`, a chamfer on the
 * drilling's mouth (design-v0.4.md § Expansion). A drill point gets the drilling's
 * default 118°. Larger holes than any drill are still drillings: Plan bores them helically with
 * an end mill (design.md#drilling).
 */
function expandHole(h: Hole, ctx: ExpansionContext): AppResult<readonly ExpandedOperation[]> {
  const pointAngle: AppResult<Option<Quantity>> =
    h.bottom === 'drillPoint'
      ? Quantity.parse(DEFAULTS.pointAngle[ctx.units], fieldContext('angle', ctx.units)).map(Some)
      : Ok(None)
  if (pointAngle.isErr()) return pointAngle
  const tooLong = slotTooLong(h, ctx)
  if (tooLong !== undefined) return tooLong
  const zero = derivedLength(ZERO, ctx.units).unwrap()
  // H2: a slotted hole's bore is a Round rectangle pocket, `slotLength` longer than it is wide
  const slotShape = (width: Quantity): AppResult<Shape> => {
    const slot = h.slot.unwrap()
    return collect([
      derivedLength(slot.length.exact.add(width.exact), ctx.units),
      derivedLength(width.exact.mul(HALF), ctx.units),
    ]).map(([length, cornerRadius]) => ({
      kind: 'rectangle',
      center: h.center,
      anchor: CENTRE_ANCHOR,
      length: length!,
      width,
      cornerRadius: cornerRadius!,
      round: true,
      rotation: Some(slot.rotation),
    }))
  }
  const drill = (on: string, depth: Option<Quantity>, recess?: Quantity): ExpandedOperation => {
    if (h.slot.isNone())
      return {
        role: 'drill',
        operation: {
          kind: 'drilling',
          on,
          center: h.center,
          diameter: h.diameter,
          bottom: h.bottom,
          depth,
          pointAngle: pointAngle.unwrap(),
        },
      }
    // through: a through pocket (patterns.md P4, DF116) whose depth is the material below its
    // face when expanded (the recess floor: cbDepth less); blind: a flat floor at `depth`
    const below = materialBelow(h.on, ctx)
    return {
      role: 'drill',
      operation: {
        kind: 'pocket',
        on,
        shape: slotShape(h.diameter).unwrap(),
        depth: depth.isSome()
          ? depth.unwrap()
          : derivedLength(
              recess === undefined ? below : below.sub(recess.exact),
              ctx.units,
            ).unwrap(),
        floorRadius: zero,
        ...(depth.isNone() ? { through: true } : {}),
      },
    }
  }
  /**
   * DF602: the hole's own top-edge chamfer on `edge` (the drilling, or the counterbore), on the
   * hole's face: the chamfer operation a separate Chamfer makes, cut the same way.
   */
  const topChamfer = (edge: string): ExpandedOperation[] =>
    h.chamfer.isNone() || !holeChamfers(h.head.type)
      ? []
      : [
          {
            role: 'chamfer',
            operation: {
              kind: 'chamfer',
              on: h.on,
              edgeOf: ctx.ownedId(edge),
              width: h.chamfer.unwrap().width,
              angle: h.chamfer.unwrap().angle,
              stepdown: None,
              sourceEdge: None,
              loops: None,
              cornerLift: false,
              edgeSide: None,
              sides: None,
              sideCount: None,
            },
          },
        ]
  if (h.head.type === 'simple') return Ok([drill(h.on, h.depth), ...topChamfer('drill')])
  if (h.head.type === 'hexRecess') return Ok(expandHexRecess(h, h.head, ctx, drill(h.on, h.depth)))
  /** The chamfer on the drilling's mouth, standing on the drilling's own face `on`. */
  const countersink = (
    on: string,
    cs: Quantity,
    angle: Quantity,
    stepdown: Option<Quantity>,
  ): AppResult<ExpandedOperation> =>
    // the chamfer stores its width (D45): (csDiameter − diameter) / 2, exact, with half
    // csDiameter's tolerance (B5: the mill sets the outer circle from the nominal edge)
    halfTolerance(cs.tolerance)
      .andThen((tolerance) =>
        derivedLength(cs.exact.sub(h.diameter.exact).mul(HALF), ctx.units, tolerance),
      )
      .map((width) => ({
        role: 'countersink',
        operation: {
          kind: 'chamfer',
          on,
          edgeOf: ctx.ownedId('drill'),
          width,
          angle,
          stepdown,
          sourceEdge: None,
          loops: None,
          cornerLift: false,
          edgeSide: None,
          sides: None,
          sideCount: None,
        },
      }))
  if (h.head.type === 'countersink') {
    const { csDiameter, csAngle, csStepdown } = h.head
    return countersink(h.on, csDiameter, csAngle, csStepdown).map((cs) => [
      drill(h.on, h.depth),
      cs,
    ])
  }
  const { cbDiameter, cbDepth } = h.head
  const below: AppResult<Option<Quantity>> = h.depth.isNone()
    ? Ok(None)
    : belowTolerance(h.depth.unwrap().tolerance, cbDepth.tolerance)
        .andThen((tolerance) =>
          derivedLength(h.depth.unwrap().exact.sub(cbDepth.exact), ctx.units, tolerance),
        )
        .map(Some)
  if (below.isErr()) return below
  const floor = `${ctx.ownedId('counterbore')}.floor`
  const bore: ExpandedOperation[] = [
    {
      role: 'counterbore',
      operation: {
        kind: 'pocket',
        on: h.on,
        shape: h.slot.isSome()
          ? slotShape(cbDiameter).unwrap()
          : { kind: 'circle', center: h.center, anchor: CENTRE_ANCHOR, diameter: cbDiameter },
        depth: cbDepth,
        floorRadius: zero,
      },
    },
    drill(floor, below.unwrap(), cbDepth),
  ]
  if (h.head.type === 'counterbore') return Ok([...bore, ...topChamfer('counterbore')])
  // H1: the countersink stands on the recess floor too. With cbDiameter = csDiameter it cuts
  // that floor away; the drill and the countersink are its dependants, so it stays a warning-free
  // construction surface (construction-surfaces.md § Check)
  return countersink(floor, h.head.csDiameter, h.head.csAngle, None).map((cs) => [...bore, cs])
}

type HexHead = Extract<HoleHead, { type: 'hexRecess' }>

/** DF180: the owned shape of a hole's hex recess (hex-recess.md § Expansion). */
export const hexShapeId = (featureId: string): string => `${featureId}_hex`

/** 1 − sin 60°, to 1e-12 (the corner relief per unit of corner radius, cnc-code's rule). */
const RELIEF = Rational.create(
  BigInt(Math.round((1 - Math.sqrt(3) / 2) * 1e12)),
  10n ** 12n,
).unwrap()

/**
 * DF180: how much the hexagon grows on every flat so that corners rounded to `cornerRadius` clear
 * a nut's sharp corners: r · (1 − sin 60°) (hex-recess.md HX-B), exact to 1e-12 mm.
 */
export const hexRelief = (cornerRadius: Rational): Rational => cornerRadius.mul(RELIEF)

/**
 * DF180: `hex` (the corner tool's pocket of the owned shape; PW8: Plan roughs it with the main
 * tool first, its default rough pass) and the drilling on the face to its full depth, so no tool
 * run waits for the corner tool (hex-recess.md HX-C, HX-G).
 */
function expandHexRecess(
  h: Hole,
  hex: HexHead,
  ctx: ExpansionContext,
  drill: ExpandedOperation,
): ExpandedOperation[] {
  const shape: Shape = {
    kind: 'named',
    center: h.center,
    anchor: CENTRE_ANCHOR,
    shapeId: hexShapeId(h.id),
    rotation: None,
    mirror: false,
  }
  return [
    {
      role: 'hex',
      operation: {
        kind: 'pocket',
        on: h.on,
        shape,
        depth: hex.hexDepth,
        floorRadius: derivedLength(ZERO, ctx.units).unwrap(),
      },
    },
    drill,
  ]
}

/**
 * DF180: a hex recess's owned shape `<id>_hex`: one hexagon across flats `hexAcrossFlats` + 2 ×
 * the relief, corners rounded to `hexCornerRadius`, turned by `hexRotation`, centred on the shape
 * origin (the pockets place it at the hole centre). Other holes own no shape.
 */
function holeShapes(h: Hole, ctx: ExpansionContext): AppResult<readonly ShapeDTO[]> {
  if (h.head.type !== 'hexRecess') return Ok([])
  const { hexAcrossFlats: af, hexCornerRadius: r, hexRotation } = h.head
  const relief = hexRelief(r.exact)
  return collect([
    derivedLength(af.exact.add(relief).add(relief), ctx.units),
    derivedLength(ZERO, ctx.units),
    Quantity.parse('6', fieldContext('scalar', ctx.units)),
  ]).map(([cut, zero, sides]) => [
    {
      id: hexShapeId(h.id),
      name: `${h.name} · hex`,
      owner: h.id,
      items: [
        {
          kind: 'polygon',
          op: 'add',
          center: [zero!.toDTO(), zero!.toDTO()],
          sides: sides!.toDTO(),
          diameter: cut!.toDTO(),
          across: 'flats',
          cornerRadius: r.toDTO(),
          rotation: hexRotation.toDTO(),
        },
      ],
    },
  ])
}

/**
 * H2: a slot whose outline (its widest: the recess or counterbore, else the bore) is longer than
 * its face in either face direction can never be cut on it: `model.invariant` at `slotLength`
 * (`slotTooLong`, params `overall`, `max` in mm). Partly outside stays a DFM note, as for pockets.
 */
function slotTooLong(h: Hole, ctx: ExpansionContext): AppResult<never> | undefined {
  if (h.slot.isNone()) return undefined
  const { length, rotation } = h.slot.unwrap()
  const width =
    h.head.type === 'counterbore' || h.head.type === 'recessedCountersink'
      ? h.head.cbDiameter.canonical
      : h.diameter.canonical
  const entry = SurfaceTable.of(ctx.before, ctx.stock).get(h.on)
  const face = localStock(entry.isSome() ? entry.unwrap().direction : '+z', {
    length: ctx.stock.length.canonical,
    width: ctx.stock.width.canonical,
    thickness: ctx.stock.thickness.canonical,
  })
  const a = (rotation.canonical * Math.PI) / 180
  const [cos, sin] = [Math.abs(Math.cos(a)), Math.abs(Math.sin(a))]
  const travel = length.canonical
  const fits = (along: number, size: number) => travel * along + width <= size + 1e-9
  if (fits(cos, face.length) && fits(sin, face.width)) return undefined
  const limit = (along: number, size: number) => (along < 1e-12 ? Infinity : (size - width) / along)
  const max = Math.max(0, Math.min(limit(cos, face.length), limit(sin, face.width)))
  return fail('model.invariant', `slotLength: the slot does not fit on its face`, {
    issues: [
      {
        path: ['slotLength'],
        rule: 'slotTooLong',
        message: `the slot (${round3(travel + width)} mm overall) is longer than its face (${round3(face.length)} × ${round3(face.width)} mm)`,
        params: {
          overall: round3(travel + width),
          max: Math.floor(max * 1000 + 1e-6) / 1000,
          actual: travel,
        },
      },
    ],
    where: 'hole.expand',
  })
}

/** The material below `on` when the hole expands (mm, exact): a through slot pocket's depth. */
function materialBelow(on: string, ctx: ExpansionContext): Rational {
  const table = SurfaceTable.of(ctx.before, ctx.stock)
  return table
    .get(on)
    .mapOr(ctx.stock.thickness.exact, (e) => e.faceZ.add(table.extent(e.direction)))
}

/** `csDiameter`'s explicit tolerance halved, for the countersink width (design-v0.4.md § B5). */
function halfTolerance(t: Option<Tolerance>): AppResult<Option<Tolerance>> {
  if (t.isNone()) return Ok(None)
  const { notation, upper, lower } = t.unwrap()
  return Tolerance.create({ notation, upper: upper.mul(HALF), lower: lower.mul(HALF) }).map(Some)
}

/**
 * The tolerance of the drill below a blind counterbore (design-v0.4.md § Tolerances of derived
 * sizes, B5: absolute bottom): the deviations that make the floor's band plus the segment's equal
 * the hole depth's; a zero band at their midpoint when `cbDepth`'s band is the wider. An
 * untoleranced hole depth stays untoleranced.
 */
function belowTolerance(
  depth: Option<Tolerance>,
  cbDepth: Option<Tolerance>,
): AppResult<Option<Tolerance>> {
  if (depth.isNone()) return Ok(None)
  const d = depth.unwrap()
  if (cbDepth.isNone()) return Ok(depth)
  const cb = cbDepth.unwrap()
  let upper = d.upper.sub(cb.upper)
  let lower = d.lower.sub(cb.lower)
  if (upper.compare(lower) < 0) upper = lower = upper.add(lower).mul(HALF)
  return Tolerance.create({ notation: 'deviations', upper, lower }).map(Some)
}

/** Owned operation parameter → hole field (design-v0.4.md#implementation-f3). */
const FIELD_OF: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  // H2: a slotted hole's drill is a pocket (`shape.*`), its counterbore a Round rectangle
  drill: {
    diameter: 'diameter',
    depth: 'depth',
    center: 'center',
    bottom: 'bottom',
    on: 'on',
    'shape.width': 'diameter',
    'shape.length': 'slotLength',
    'shape.cornerRadius': 'diameter',
    'shape.rotation': 'rotation',
    'shape.center': 'center',
  },
  counterbore: {
    depth: 'cbDepth',
    on: 'on',
    'shape.diameter': 'cbDiameter',
    'shape.width': 'cbDiameter',
    'shape.length': 'slotLength',
    'shape.cornerRadius': 'cbDiameter',
    'shape.rotation': 'rotation',
    'shape.center': 'center',
  },
  countersink: { width: 'csDiameter', angle: 'csAngle', stepdown: 'csStepdown', on: 'on' },
  // DF602: the top-edge chamfer's fields are the hole's `chamfer.*`
  chamfer: { width: 'chamfer.width', angle: 'chamfer.angle', on: 'on' },
  // DF180: the hex recess's pockets (the corner tool's and the main tool's)
  hex: { depth: 'hexDepth', on: 'on', shape: 'hexAcrossFlats', 'shape.center': 'center' },
}

function holeFieldOf(role: string, path: IssuePath): IssuePath | undefined {
  const map = FIELD_OF[role]
  if (map === undefined) return undefined
  const two = path.slice(0, 2).join('.')
  const field = (f: string) => f.split('.')
  if (map[two] !== undefined) return [...field(map[two]), ...path.slice(2)]
  const one = String(path[0])
  return map[one] === undefined ? undefined : [...field(map[one]), ...path.slice(1)]
}

function reevaluateHole(
  h: Hole,
  at: (q: Quantity, path: string) => AppResult<Quantity>,
): AppResult<Hole> {
  const head = h.head
  const heads: [string, Quantity][] =
    head.type === 'recessedCountersink'
      ? [
          ['cbDiameter', head.cbDiameter],
          ['cbDepth', head.cbDepth],
          ['csDiameter', head.csDiameter],
          ['csAngle', head.csAngle],
        ]
      : head.type === 'counterbore'
        ? [
            ['cbDiameter', head.cbDiameter],
            ['cbDepth', head.cbDepth],
          ]
        : head.type === 'countersink'
          ? [
              ['csDiameter', head.csDiameter],
              ['csAngle', head.csAngle],
              ...(head.csStepdown.isSome()
                ? [['csStepdown', head.csStepdown.unwrap()] as [string, Quantity]]
                : []),
            ]
          : head.type === 'hexRecess'
            ? [
                ['hexAcrossFlats', head.hexAcrossFlats],
                ['hexDepth', head.hexDepth],
                ['hexRotation', head.hexRotation],
                ['hexCornerRadius', head.hexCornerRadius],
              ]
            : []
  return collect<Quantity | undefined>([
    at(h.center[0], 'center.0'),
    at(h.center[1], 'center.1'),
    at(h.diameter, 'diameter'),
    h.depth.isSome() ? at(h.depth.unwrap(), 'depth') : Ok(undefined),
    at(h.headSink, 'headSink'),
    h.slot.isSome() ? at(h.slot.unwrap().length, 'slotLength') : Ok(undefined),
    h.slot.isSome() ? at(h.slot.unwrap().rotation, 'rotation') : Ok(undefined),
    h.chamfer.isSome() ? at(h.chamfer.unwrap().width, 'chamfer.width') : Ok(undefined),
    h.chamfer.isSome() ? at(h.chamfer.unwrap().angle, 'chamfer.angle') : Ok(undefined),
    ...heads.map(([path, q]) => at(q, path)),
  ]).map(([u, v, diameter, depth, headSink, sl, rot, chW, chA, a, b, c, e]) => ({
    ...h,
    chamfer: chW === undefined ? None : Some({ width: chW, angle: chA! }),
    slot: sl === undefined ? None : Some({ length: sl, rotation: rot! }),
    center: [u!, v!],
    diameter: diameter!,
    depth: depth === undefined ? None : Some(depth),
    headSink: headSink!,
    head:
      head.type === 'counterbore'
        ? { type: 'counterbore', cbDiameter: a!, cbDepth: b! }
        : head.type === 'countersink'
          ? {
              type: 'countersink',
              csDiameter: a!,
              csAngle: b!,
              csStepdown: c === undefined ? None : Some(c),
            }
          : head.type === 'recessedCountersink'
            ? {
                type: 'recessedCountersink',
                cbDiameter: a!,
                cbDepth: b!,
                csDiameter: c!,
                csAngle: e!,
              }
            : head.type === 'hexRecess'
              ? {
                  ...head,
                  hexAcrossFlats: a!,
                  hexDepth: b!,
                  hexRotation: c!,
                  hexCornerRadius: e!,
                }
              : head,
  }))
}

/** The hole's notes: `dfm.countersinkStepped`, then `dfm.holeCustomSize`. */
function holeWarnings(h: Hole, ownedId: (role: string) => string): DfmWarning[] {
  return [...steppedNote(h, ownedId), ...customSizeNotes(h, ownedId)]
}

/** `dfm.countersinkStepped` (info, F7): the cone is cut as terraces, up to one past it. */
function steppedNote(h: Hole, ownedId: (role: string) => string): DfmWarning[] {
  if (h.head.type !== 'countersink' || h.head.csStepdown.isNone()) return []
  const t = chamferTerraces(
    {
      edgeDiameter: h.diameter.canonical,
      diameter: h.head.csDiameter.canonical,
      angle: h.head.csAngle.canonical,
    },
    h.head.csStepdown.unwrap().canonical,
  )
  if (t === undefined) return []
  return [
    {
      code: 'dfm.countersinkStepped',
      severity: 'info',
      message: `stepped countersink: ${t.count} terraces of ${round3(t.height)} mm by the hole's end mill; the cone is cut past by up to one terrace, hidden under the screw head`,
      operation: ownedId('countersink'),
      parameter: 'csMethod',
      params: { stepdown: round3(t.height), terraces: t.count, feature: h.id },
    },
  ]
}

/**
 * `dfm.holeCustomSize` (info): a size that differs from the table row the hole names, on the
 * owned operation that carries it. Params `{ field, table, value }` (mm; csAngle in degrees) plus
 * `fastener`.
 */
function customSizeNotes(h: Hole, ownedId: (role: string) => string): DfmWarning[] {
  if (h.fastener.isNone()) return []
  const size = h.fastener.unwrap()
  const row = fastenerRow(size)
  if (row === undefined) return []
  // the table values are parsed in mm; the unit system only sets display sources
  const table = holeTableSizes(row, h.purpose, h.fit, h.headSink, 'mm')
  if (table.isErr()) return []
  const t = table.unwrap()
  const sizes: [string, string, Quantity, Quantity][] = [
    ['diameter', 'drill', h.diameter, t.diameter],
  ]
  if (h.head.type === 'counterbore')
    sizes.push(
      ['cbDiameter', 'counterbore', h.head.cbDiameter, t.cbDiameter],
      ['cbDepth', 'counterbore', h.head.cbDepth, t.cbDepth],
    )
  // DF180: the nut's recess
  if (h.head.type === 'hexRecess')
    sizes.push(
      ['hexAcrossFlats', 'hex', h.head.hexAcrossFlats, t.hexAcrossFlats],
      ['hexDepth', 'hex', h.head.hexDepth, t.hexDepth],
    )
  // H1: no standard sizes a recess (cbDiameter, cbDepth are the user's), so only the cone counts
  if (h.head.type === 'countersink' || h.head.type === 'recessedCountersink')
    sizes.push(
      ['csDiameter', 'countersink', h.head.csDiameter, t.csDiameter],
      ['csAngle', 'countersink', h.head.csAngle, t.csAngle],
    )
  return sizes
    .filter(([, , value, want]) => !value.exact.equals(want.exact))
    .map(([field, role, value, want]) => {
      const unit = value.kind === 'angle' ? '°' : ' mm'
      return {
        code: 'dfm.holeCustomSize',
        severity: 'info',
        message: `${field} ${value.canonical}${unit} differs from the ${size} table value ${want.canonical}${unit} (custom)`,
        operation: ownedId(role),
        parameter: field,
        params: {
          field,
          table: want.canonical,
          value: value.canonical,
          fastener: size,
          feature: h.id,
        },
      } satisfies DfmWarning
    })
}

export const holeSpec: FeatureKindSpec<Hole> = {
  kind: 'hole',
  idPrefix: 'hole',
  label: 'Bolt hole',
  schema: HoleDtoSchema,
  fromDTO: holeFromDTO,
  toDTO: holeToDTO,
  invariants: holeInvariants,
  expand: expandHole,
  reevaluate: reevaluateHole,
  fieldOf: holeFieldOf,
  warnings: holeWarnings,
  // DF180: a hex recess owns its hexagon `<id>_hex`; other holes own none
  ownedShapes: holeShapes,
  shapesOptional: true,
  // the refill of design.hole.add/update (hole-commands.ts): a new fastener, purpose, fit, head
  // type or headSink rewrites the table sizes in the same command
  pendingFolds: {
    drivers: ['fastener', 'purpose', 'fit', 'headSink', 'type'],
    derived: [
      'diameter',
      'cbDiameter',
      'cbDepth',
      'csDiameter',
      'csAngle',
      'hexAcrossFlats',
      'hexDepth',
    ],
  },
}
