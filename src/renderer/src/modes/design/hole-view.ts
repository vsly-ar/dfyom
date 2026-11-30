// The hole inspector's pure model (v0.4 U2): the hole record read for the inspector, the section
// illustration's values (resolved mm, the material below the face, the chosen screw), the size
// fields of a type, the "entered sizes replaced" count of a refill, the custom-size note at its
// field ("ISO for M3: 6.5 mm." with "Use 6.5 mm") and the line naming the sources of the filled
// sizes. Doc: docs/conventions/ui.md#hole-inspector, docs/modes/design-v0.4.md#parameters,
// docs/modes/hex-recess.md#ui (the hex recess's sizes and main tool pass, DF180)
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import { fastenerRow, holeTableSizes } from '../../../../core/design/hole'
import { DEFAULTS } from '../../../../core/design/operation'
import type { DfmWarning } from '../../../../core/geometry/model'
import type { UnitSystem } from '../../../../core/project/document'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type {
  HoleSectionBottom,
  HoleSectionFastener,
  HoleSectionType,
  HoleSectionValues,
} from '../../viewport/hole-section'
import { lengthSource } from '../../messages/dfm'
import { quantityOf, type DesignPart } from './model'

export type HoleType = HoleSectionType
export type HolePurpose = 'clearance' | 'tapDrill'
export type HoleFit = 'close' | 'normal' | 'loose'
/** How a countersink is cut (F7, D41): a chamfer mill, or terraces by the hole's end mill. */
export type CsMethod = 'chamfer' | 'stepped'

/** The size fields of the hole record (quantities). */
export type HoleSizeField =
  | 'diameter'
  | 'depth'
  | 'cbDiameter'
  | 'cbDepth'
  | 'csDiameter'
  | 'csAngle'
  | 'csStepdown'
  | 'headSink'
  | 'hexAcrossFlats'
  | 'hexDepth'
  | 'hexRotation'
  | 'hexCornerRadius'

/** The stored hole as the inspector reads it (the record is flat, design-v0.4.md § F3). */
export interface HoleRecord {
  readonly id: string
  readonly name: string
  readonly on: string
  readonly type: HoleType
  readonly fastener: string | undefined
  readonly purpose: HolePurpose
  readonly fit: HoleFit
  readonly bottom: HoleSectionBottom
  /** Countersink only meaningful; stored `stepped` with `csStepdown` (F7). */
  readonly csMethod: CsMethod
  readonly center: readonly [QuantityDTO, QuantityDTO]
  readonly sizes: Partial<Record<HoleSizeField, QuantityDTO>>
  /** DF180: a hex recess's main tool pass (stored `false` only); absent = on. */
  readonly hexRoughing?: boolean
  /** H2/H3: a slotted hole's travel and direction; undefined = round. */
  readonly slot?: { readonly length: QuantityDTO; readonly rotation: QuantityDTO } | undefined
}

const SIZE_FIELDS: readonly HoleSizeField[] = [
  'diameter',
  'depth',
  'cbDiameter',
  'cbDepth',
  'csDiameter',
  'csAngle',
  'csStepdown',
  'headSink',
  'hexAcrossFlats',
  'hexDepth',
  'hexRotation',
  'hexCornerRadius',
]

export function holeRecord(feature: FeatureDTO): HoleRecord {
  const d = feature as Record<string, unknown>
  const sizes: Partial<Record<HoleSizeField, QuantityDTO>> = {}
  for (const k of SIZE_FIELDS) if (d[k] !== undefined) sizes[k] = d[k] as QuantityDTO
  return {
    id: feature.id,
    name: feature.name,
    on: String(d['on'] ?? 'stock.top'),
    type: (d['type'] as HoleType | undefined) ?? 'simple',
    fastener: typeof d['fastener'] === 'string' ? d['fastener'] : undefined,
    purpose: (d['purpose'] as HolePurpose | undefined) ?? 'clearance',
    fit: (d['fit'] as HoleFit | undefined) ?? 'normal',
    bottom: (d['bottom'] as HoleSectionBottom | undefined) ?? 'through',
    csMethod: d['csMethod'] === 'stepped' ? 'stepped' : 'chamfer',
    hexRoughing: d['hexRoughing'] !== false,
    center: d['center'] as [QuantityDTO, QuantityDTO],
    sizes,
    slot:
      d['slotLength'] === undefined
        ? undefined
        : {
            length: d['slotLength'] as QuantityDTO,
            rotation: (d['rotation'] ?? { kind: 'angle', source: '0°' }) as QuantityDTO,
          },
  }
}

/**
 * A slotted hole's end-to-end length (mm): the travel + the diameter (H3's Overall read-out);
 * undefined for a round hole or an unresolved size.
 */
export function slotOverall(h: Pick<HoleRecord, 'slot' | 'sizes'>): number | undefined {
  const travel = mm(h.slot?.length)
  const d = mm(h.sizes.diameter)
  return travel === undefined || d === undefined ? undefined : travel + d
}

/**
 * The slot length a hole gets when Slotted is switched on: twice its diameter (an M5 clearance
 * hole: 11 mm), in the project's units.
 */
export function defaultSlotLength(h: Pick<HoleRecord, 'sizes'>, units: UnitSystem): string {
  return lengthSource(2 * (mm(h.sizes.diameter) ?? 6), units)
}

/**
 * The size fields shown for a type and bottom, in the inspector's order (head sink apart, and the
 * stepped countersink's stepdown, which follows its method control).
 */
export function sizeFields(h: Pick<HoleRecord, 'type' | 'bottom'>): HoleSizeField[] {
  const fields: HoleSizeField[] = ['diameter']
  if (h.bottom !== 'through') fields.push('depth')
  if (h.type === 'counterbore') fields.push('cbDiameter', 'cbDepth')
  if (h.type === 'countersink') fields.push('csDiameter', 'csAngle')
  // H1: Recess Ø / depth, then the countersink on the recess floor
  if (h.type === 'recessedCountersink')
    fields.push('cbDiameter', 'cbDepth', 'csDiameter', 'csAngle')
  // DF180: across flats and depth from the nut, then the user's rotation and corner radius
  if (h.type === 'hexRecess')
    fields.push('hexAcrossFlats', 'hexDepth', 'hexRotation', 'hexCornerRadius')
  return fields
}

/** A row of `design.fastener.list` (mm). */
export interface FastenerListRow {
  readonly size: string
  readonly nominal: number
  readonly tapDrill: number
  readonly clearance: Readonly<Record<HoleFit, number>>
  readonly socketHead: { readonly diameter: number; readonly height: number }
  readonly counterbore: { readonly diameter: number }
  readonly countersunkHead: {
    readonly diameter: number
    readonly angle: number
    readonly source: string
  }
  /** ISO 4032 (DF180). */
  readonly hexNut?: { readonly acrossFlats: number; readonly height: number }
}

export interface FastenerSourceRef {
  readonly key: string
  readonly ref: string
}

export interface FastenerList {
  readonly rows: readonly FastenerListRow[]
  readonly sources: readonly FastenerSourceRef[]
}

const mm = (q: QuantityDTO | undefined): number | undefined => {
  if (q === undefined) return undefined
  const v = quantityOf(q)?.canonical
  return v !== undefined && Number.isFinite(v) ? v : undefined
}

/**
 * Material below the hole's face along its axis: the stock's extent in the face's direction plus
 * the face's (non-positive) level; undefined when the part or the face is not known.
 */
export function stockBelow(
  part: Pick<DesignPart, 'loaded' | 'table'>,
  on: string,
): number | undefined {
  const stock = part.loaded?.stock
  const entry = part.table?.get(on)
  if (stock === undefined || entry === undefined || entry.isNone()) return undefined
  const e = entry.unwrap()
  const axis = e.direction[1]
  const extent =
    axis === 'z'
      ? stock.thickness.canonical
      : axis === 'x'
        ? stock.length.canonical
        : stock.width.canonical
  return extent + e.faceZ.toNumber()
}

/** The section illustration's values from the stored hole (resolved quantities, mm). */
export function sectionValues(
  h: HoleRecord,
  part: Pick<DesignPart, 'loaded' | 'table'>,
  rows: readonly FastenerListRow[],
  invalid: readonly string[] = [],
): HoleSectionValues {
  const row = h.fastener === undefined ? undefined : rows.find((r) => r.size === h.fastener)
  const fastener: HoleSectionFastener | undefined =
    row === undefined
      ? undefined
      : {
          size: row.size,
          nominal: row.nominal,
          socketHead: row.socketHead,
          countersunkHead: row.countersunkHead,
          ...(row.hexNut === undefined ? {} : { hexNut: row.hexNut }),
        }
  return {
    type: h.type,
    purpose: h.purpose,
    diameter: mm(h.sizes.diameter) ?? 1,
    bottom: h.bottom,
    depth: mm(h.sizes.depth),
    cbDiameter: mm(h.sizes.cbDiameter),
    cbDepth: mm(h.sizes.cbDepth),
    csDiameter: mm(h.sizes.csDiameter),
    csAngle: mm(h.sizes.csAngle),
    csStepdown: h.csMethod === 'stepped' ? mm(h.sizes.csStepdown) : undefined,
    hexAcrossFlats: mm(h.sizes.hexAcrossFlats),
    hexDepth: mm(h.sizes.hexDepth),
    headSink: mm(h.sizes.headSink) ?? 0,
    slotLength: mm(h.slot?.length),
    stockDepth: stockBelow(part, h.on),
    fastener,
    invalid,
  }
}

/** What a refill is asked with: the hole's choices after the edit. */
export interface RefillChoice {
  readonly type: HoleType
  readonly fastener: string | undefined
  readonly purpose: HolePurpose
  readonly fit: HoleFit
}

/**
 * How many sizes a refill will overwrite that the user had entered (the toast's count), worked out
 * before the command from the same table the core refills from: sizes of the new type that exist
 * now, differ from the new table value, and were entered – not the previous fastener's table value
 * (`custom`: the fields with a `dfm.holeCustomSize` note), or, without a fastener, anything but the
 * core default diameter and the starting head sizes (`headDefaults`).
 */
export function enteredSizesReplaced(
  h: HoleRecord,
  next: RefillChoice,
  custom: ReadonlySet<string>,
  units: UnitSystem,
): number {
  const row = next.fastener === undefined ? undefined : fastenerRow(next.fastener)
  const sink = h.sizes.headSink === undefined ? undefined : quantityOf(h.sizes.headSink)
  if (row === undefined || sink === undefined) return 0
  const table = holeTableSizes(row, next.purpose, next.fit, sink, units)
  if (table.isErr()) return 0
  const t = table.unwrap()
  const recessed = next.type === 'recessedCountersink'
  // a recess: its Ø is refilled (csDiameter + the ledge), its depth never (H1)
  type TableField = Exclude<keyof typeof t, 'recessDiameter'>
  const fields = sizeFields({ type: next.type, bottom: 'through' }).filter(
    (k) => !(recessed && k === 'cbDepth') && k !== 'hexRotation' && k !== 'hexCornerRadius',
  ) as TableField[]
  const tableOf = (k: TableField) => (recessed && k === 'cbDiameter' ? t.recessDiameter : t[k])
  return fields.filter((k) => {
    const was = h.sizes[k]
    if (was === undefined) return false
    const q = quantityOf(was)
    if (q === undefined || q.exact.equals(tableOf(k).exact)) return false
    if (h.fastener !== undefined) return custom.has(k)
    if (k === 'diameter') return was.source !== DEFAULTS.holeDiameter[units]
    // the inspector's own starting head sizes are not entered either
    return h.type === 'simple' || headDefaults(h, h.type, units)[k] !== was.source
  }).length
}

/** The standard family behind a size field's table value ("ISO", "DIN"). */
const STANDARD_OF: Readonly<Record<string, string>> = {
  diameter: 'ISO',
  cbDiameter: 'DIN',
  cbDepth: 'ISO',
  csDiameter: 'ISO',
  csAngle: 'ISO',
  hexAcrossFlats: 'ISO',
  hexDepth: 'ISO',
}

/**
 * `dfm.holeCustomSize` at its field: "ISO for M3: 6.5 mm." and the fix's value (the table's, as
 * the table writes it: `<n> mm` in either unit system, `<n>°` for the angle).
 */
export function customSizeNote(
  w: DfmWarning,
  units: UnitSystem,
): { text: string; source: string } | undefined {
  if (w.code !== 'dfm.holeCustomSize') return undefined
  const table = w.params['table']
  const field = String(w.params['field'] ?? w.parameter)
  const fastener = w.params['fastener']
  if (typeof table !== 'number' || typeof fastener !== 'string') return undefined
  const angle = field === 'csAngle'
  const source = angle ? `${+table.toFixed(4)}°` : `${+table.toFixed(4)} mm`
  const shown = angle
    ? source
    : units === 'inch'
      ? `${+(table / 25.4).toFixed(4)}" (${source})`
      : source
  return { text: `${STANDARD_OF[field] ?? 'ISO'} for ${fastener}: ${shown}.`, source }
}

/** The sources of the filled sizes, in field order: `[standard key, what it gave]`. */
export function fastenerSources(
  h: Pick<HoleRecord, 'type' | 'purpose' | 'fit' | 'fastener'>,
  rows: readonly FastenerListRow[],
): [string, string][] {
  const row = rows.find((r) => r.size === h.fastener)
  if (row === undefined) return []
  const out: [string, string][] = [
    h.purpose === 'tapDrill' ? ['ISO 2306', 'tap drill'] : ['ISO 273', h.fit],
  ]
  if (h.type === 'counterbore') out.push(['ISO 4762', 'head'], ['DIN 974-1', 'counterbore'])
  if (h.type === 'countersink' || h.type === 'recessedCountersink')
    out.push([row.countersunkHead.source, 'head'])
  if (h.type === 'hexRecess') out.push(['ISO 4032', 'nut'])
  return out
}

/**
 * Starting head sizes for a hole without a fastener that gets a head (the core requires them
 * then): a counterbore 1.8 × the diameter wide and one diameter deep, a countersink twice the
 * diameter wide (90° from the core) – kept within half a blind hole's depth, or half the
 * material below the face (`below`, `stockBelow`) for a through hole: a 6 mm hole in a 6 mm
 * board got a counterbore to the stock bottom, which the core refuses (X2). In the project's
 * units.
 */
export function headDefaults(
  h: HoleRecord,
  type: Exclude<HoleType, 'simple'>,
  units: UnitSystem,
  below?: number,
): Record<string, string> {
  return startingHead(
    mm(h.sizes.diameter) ?? 6,
    h.bottom === 'through' ? below : mm(h.sizes.depth),
    type,
    units,
  )
}

/**
 * The starting head sizes that follow a Diameter or Depth edit (X2-8): while a hole without a
 * fastener still has the head `headDefaults` gave it, the edit sends the head that fits the new
 * values with it (one update), as the core's derived sizes follow a new head sink. Before, a
 * countersink started at twice the 6 mm default (12 mm) kept that width when the diameter became
 * 2.447 mm, so a Depth typed before the countersink Ø (3.944 mm) left no room for its cone: the
 * core refused the depth (`countersinkTooDeep`, at Countersink Ø) and the field read the 7.22 mm
 * Bottom → Flat had filled. Empty when the head was entered or comes from a fastener.
 */
export function followingHead(
  h: HoleRecord,
  edit: { readonly diameter?: number; readonly depth?: number },
  units: UnitSystem,
  below?: number,
): Record<string, string> {
  if (h.fastener !== undefined || h.type === 'simple') return {}
  const d = mm(h.sizes.diameter) ?? 6
  const depth = mm(h.sizes.depth)
  const material = (x: number | undefined) => (h.bottom === 'through' ? below : x)
  const now = startingHead(d, material(depth), h.type, units)
  if (Object.entries(now).some(([k, v]) => h.sizes[k as HoleSizeField]?.source !== v)) return {}
  const ok = (x: number | undefined) => x !== undefined && Number.isFinite(x) && x > 0
  if (
    (edit.diameter !== undefined && !ok(edit.diameter)) ||
    (edit.depth !== undefined && !ok(edit.depth))
  )
    return {}
  const next = startingHead(edit.diameter ?? d, material(edit.depth ?? depth), h.type, units)
  return Object.fromEntries(
    Object.entries(next).filter(([k, v]) => h.sizes[k as HoleSizeField]?.source !== v),
  )
}

/** `headDefaults` from numbers: the diameter and the material its head must leave room in (mm). */
function startingHead(
  d: number,
  depth: number | undefined,
  type: Exclude<HoleType, 'simple'>,
  units: UnitSystem,
): Record<string, string> {
  const room = depth === undefined ? Infinity : depth * 0.5
  if (type === 'counterbore')
    return {
      cbDiameter: lengthSource(1.8 * d, units),
      cbDepth: lengthSource(Math.min(d, room), units),
    }
  // H1: the core gives the recess (csDiameter + 1 mm, 2 mm deep); here the cone and, in thin
  // material, a recess that leaves the cone room (both within half of it)
  if (type === 'recessedCountersink') {
    const recess = Math.min(2, room / 2)
    return {
      csDiameter: lengthSource(d + 2 * Math.min(d / 2, room / 2), units),
      ...(recess < 2 ? { cbDepth: lengthSource(recess, units) } : {}),
    }
  }
  // DF180: a nut about 1.6 × the bolt wide and 0.8 × as high (ISO 4032's proportions)
  if (type === 'hexRecess')
    return {
      hexAcrossFlats: lengthSource(1.6 * d, units),
      hexDepth: lengthSource(Math.min(0.8 * d, room), units),
    }
  // a 90° cone is as deep as its overhang
  return { csDiameter: lengthSource(d + 2 * Math.min(d / 2, room), units) }
}

/** Default depth when a hole becomes blind: the diameter, below the head's step for a head. */
export function blindDepth(h: HoleRecord): number {
  const d = mm(h.sizes.diameter) ?? 6
  const cone = () =>
    ((mm(h.sizes.csDiameter) ?? d) - d) /
    2 /
    Math.tan(((mm(h.sizes.csAngle) ?? 90) * Math.PI) / 360)
  const step =
    h.type === 'counterbore'
      ? (mm(h.sizes.cbDepth) ?? 0)
      : h.type === 'countersink'
        ? cone()
        : h.type === 'recessedCountersink'
          ? (mm(h.sizes.cbDepth) ?? 0) + cone()
          : h.type === 'hexRecess'
            ? (mm(h.sizes.hexDepth) ?? 0)
            : 0
  return step + Math.max(d, 1)
}

/**
 * What the Tools group says under a stepped countersink's tool field (F7, D41): the hole's end
 * mill cuts it (`same`), it takes that tool on Apply (`pending`: a role has no tool yet), or it
 * has its own end mill and the plan changes tools (`other`, a locked choice). Undefined unless
 * the hole is a stepped countersink.
 */
export function sharedToolNote<T extends { featureRole?: string | undefined; tool?: unknown }>(
  h: Pick<HoleRecord, 'type' | 'csMethod'>,
  owned: readonly T[],
  same: (a: NonNullable<T['tool']>, b: NonNullable<T['tool']>) => boolean,
): 'same' | 'pending' | 'other' | undefined {
  if (h.type !== 'countersink' || h.csMethod !== 'stepped') return undefined
  const cs = owned.find((o) => o.featureRole === 'countersink')?.tool
  const drill = owned.find((o) => o.featureRole === 'drill')?.tool
  if (cs == null || drill == null) return 'pending'
  return same(cs, drill) ? 'same' : 'other'
}
