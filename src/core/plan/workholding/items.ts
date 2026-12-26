/**
 * Workholding items of a plan setup (WH-A): the stored shape (quantities), the kinds with their
 * built-in defaults, the numeric form every check uses (mm in the setup frame), invariants and the
 * one-line summary the inspector and the program header show.
 * Doc: docs/modes/workholding.md#model, docs/modes/workholding.md#frame
 *
 * Pure and headless. Positions are in the setup frame (the setup's WCS): X = u, Y = v, Z0 on the
 * up-facing stock face; the stock occupies [0, L] × [0, W] × [−T, 0].
 */
import { z } from 'zod'
import type { Issue } from '../../../shared/errors/app-error'
import { fieldContext } from '../../design/operation'
import { NAME_MAX, quantityDto } from '../../library/item'
import {
  BASE_TYPES,
  SURFACE_TYPES,
  WORKHOLDING_TYPES,
  type WorkholdingType,
} from '../../library/workholding.dto'
import { Quantity } from '../../quantity/quantity'
import type { UnitSystem } from '../../project/document'
import type { QuantityDTO } from '../../quantity/quantity.dto'

/** As plan.dto.ts' `LengthDTO` (not imported: plan.dto.ts imports this module). */
type LengthDTO = QuantityDTO & { kind: 'length' }

/** The setup item kinds are the library's device types (workholding-library.md § Item model). */
export const WORKHOLDING_KINDS = WORKHOLDING_TYPES
export type WorkholdingKind = WorkholdingType

/** Stock edges seen from above on the machine: left, right, front, back. */
export const EDGES = ['uMin', 'uMax', 'vMin', 'vMax'] as const
export type Edge = (typeof EDGES)[number]
export const EDGE_WORD: Readonly<Record<Edge, string>> = {
  uMin: 'left',
  uMax: 'right',
  vMin: 'front',
  vMax: 'back',
}

export const VISE_AXES = ['u', 'v'] as const
export { BASE_TYPES, SURFACE_TYPES }

/**
 * A bed hole label: column letters and row number ("C3", "AB12"). BH6: a tile copy's bolt pushed
 * past the pattern's front or left end names a row 0, −1, … or a column −A, −B, … ("B-5", "-A2",
 * `offBedSide`), which no bed has (`noBedHole`).
 */
export const BED_HOLE_LABEL = /^-?[A-Z]{1,3}-?[0-9]{1,3}$/

/**
 * The side of the bed a label past the pattern's front / left end names (`shiftedBedHole`):
 * `front` for rows 0, −1, … ("B0", "B-5"), `left` for columns −A, −B, … ("-A2"); else undefined.
 */
export function offBedSide(label: string): 'front' | 'left' | undefined {
  if (label.startsWith('-')) return 'left'
  return /^[A-Z]+(0|-\d+)$/.test(label) ? 'front' : undefined
}

const Len = quantityDto('length')
const Angle = quantityDto('angle')
const Common = {
  id: z.string().regex(/^wh[0-9]{1,6}$/),
  name: z.string().min(1).max(NAME_MAX),
  /**
   * The plan's library copy (snapshot, kind `workholding`) of the device this item was placed
   * from; absent = an own item. The item still stores the device's values, kept equal to the
   * copy by every write (workholding-library.md § Implementation (WL2)).
   */
  copyId: z.string().min(1).max(120).optional(),
}

export const WorkholdingItemDtoSchema = z.discriminatedUnion('kind', [
  z.object({
    ...Common,
    kind: z.literal('toeClamp'),
    edge: z.enum(EDGES),
    at: Len,
    width: Len,
    grip: Len,
    reach: Len,
    top: Len,
  }),
  z.object({
    ...Common,
    kind: z.literal('vise'),
    axis: z.enum(VISE_AXES),
    protrusion: Len,
    jawLength: Len,
    jawThickness: Len,
    soft: z.boolean(),
  }),
  z.object({
    ...Common,
    kind: z.literal('screw'),
    /** Its own position (setup frame); a bed bolt has `hole` instead (`screwIssues`). */
    center: z.tuple([Len, Len]).optional(),
    /**
     * Hardening DF198 BH4: a bed bolt, in the bed hole with this label (the plan's machine copy);
     * positioned through the setup's placement, sizes default from the bed's bolt.
     * Doc: docs/modes/bed-hole-pattern.md#bed-bolt-a-screw-on-a-hole
     */
    hole: z.string().regex(BED_HOLE_LABEL).optional(),
    /** Required with `center`; a bed bolt without it takes the bed's bolt. */
    headDiameter: Len.optional(),
    /** Required with `center`; a bed bolt without it is derived (`bedBoltTop`). */
    top: Len.optional(),
  }),
  z.object({
    ...Common,
    kind: z.literal('block'),
    center: z.tuple([Len, Len]),
    length: Len,
    width: Len,
    rotation: Angle,
    bottom: Len.optional(),
    top: Len,
  }),
  z.object({
    ...Common,
    kind: z.literal('base'),
    type: z.enum(BASE_TYPES),
    sacrificial: z.boolean(),
  }),
  z.object({ ...Common, kind: z.literal('surface'), type: z.enum(SURFACE_TYPES) }),
])
export type WorkholdingItemDTO = z.output<typeof WorkholdingItemDtoSchema>

/** One item in mm (and degrees), as every check reads it. */
export type ResolvedItem =
  | {
      readonly id: string
      readonly name: string
      readonly kind: 'toeClamp'
      readonly edge: Edge
      readonly at: number
      readonly width: number
      readonly grip: number
      readonly reach: number
      readonly top: number
    }
  | {
      readonly id: string
      readonly name: string
      readonly kind: 'vise'
      readonly axis: 'u' | 'v'
      readonly protrusion: number
      readonly jawLength: number
      readonly jawThickness: number
      readonly soft: boolean
    }
  | {
      readonly id: string
      readonly name: string
      readonly kind: 'screw'
      /** Setup frame; undefined for a bed bolt without a position (`bed.state`): no obstacle. */
      readonly center: readonly [number, number] | undefined
      readonly headDiameter: number
      readonly top: number
      /** A bed bolt (BH4): its hole and how it resolved. */
      readonly bed?: ResolvedBedBolt
    }
  | {
      readonly id: string
      readonly name: string
      readonly kind: 'block'
      readonly center: readonly [number, number]
      readonly length: number
      readonly width: number
      readonly rotation: number
      readonly bottom?: number
      readonly top: number
    }
  | {
      readonly id: string
      readonly name: string
      readonly kind: 'base'
      readonly type: 'spoilboard' | 'fixturePlate'
      readonly sacrificial: boolean
    }
  | {
      readonly id: string
      readonly name: string
      readonly kind: 'surface'
      readonly type: 'tape' | 'vacuum' | 'glue'
    }

const mm = (q: LengthDTO | z.output<typeof Angle>): number =>
  Quantity.fromDTO(q).mapOr(0, (v) => v.canonical)

/**
 * How a bed bolt resolved (bed-hole-pattern.md#bed-bolt-a-screw-on-a-hole): `placed` (its hole is
 * on the machine copy's bed and both placement axes are set), `unplaced` (an axis is not:
 * `plan.workholding.bedUnplaced`) or `noHole` (the bed has no such hole:
 * `plan.workholding.noBedHole`).
 */
export interface ResolvedBedBolt {
  readonly hole: string
  readonly state: 'placed' | 'unplaced' | 'noHole'
  /** The hole's centre (mm, placement frame), unless `noHole`. */
  readonly at?: readonly [number, number]
  /** The placement axes not set (`unplaced`). */
  readonly unplacedAxes: readonly ('x' | 'y')[]
  /** Whether the head Ø and the top come from the bed's bolt (no own value stored). */
  readonly derivedDiameter: boolean
  readonly derivedTop: boolean
  /** Placed: the hole lies under the stock (the bolt goes through it), so it stands on the top. */
  readonly onStock?: boolean
}

/**
 * What a bed bolt resolves against: the holes of the plan's machine copy, its bolt (mm), the
 * setup's placement (mm from the travel's left / front end) and the stock as it sits in the setup.
 */
export interface BedContext {
  readonly holes: ReadonlyMap<string, { readonly x: number; readonly y: number }>
  readonly bolt?: { readonly headDiameter: number; readonly headHeight: number }
  readonly placement: { readonly x?: number | undefined; readonly y?: number | undefined }
  readonly stock: SetupStock
}

/**
 * A bed bolt's top when none is stored (BQ11 (a)): the head height above the stock top when the
 * hole lies under the stock's footprint (`[0, L] × [0, W]`, the bolt goes through a stock hole),
 * else above the spoilboard (`headHeight − T`).
 */
export function bedBoltTop(
  center: readonly [number, number],
  headHeight: number,
  stock: SetupStock,
): { top: number; onStock: boolean } {
  const [u, v] = center
  const onStock = u >= 0 && u <= stock.length && v >= 0 && v <= stock.width
  return { top: onStock ? headHeight : headHeight - stock.thickness, onStock }
}

/**
 * The numeric form of a stored item (a broken quantity reads as 0, which the invariants catch).
 * A bed bolt (`hole`) resolves against `bed`; without it, it has no hole.
 */
export function resolveItem(dto: WorkholdingItemDTO, bed?: BedContext): ResolvedItem {
  const base = { id: dto.id, name: dto.name }
  switch (dto.kind) {
    case 'toeClamp':
      return {
        ...base,
        kind: 'toeClamp',
        edge: dto.edge,
        at: mm(dto.at),
        width: mm(dto.width),
        grip: mm(dto.grip),
        reach: mm(dto.reach),
        top: mm(dto.top),
      }
    case 'vise':
      return {
        ...base,
        kind: 'vise',
        axis: dto.axis,
        protrusion: mm(dto.protrusion),
        jawLength: mm(dto.jawLength),
        jawThickness: mm(dto.jawThickness),
        soft: dto.soft,
      }
    case 'screw':
      if (dto.hole !== undefined) return resolveBedBolt(dto, dto.hole, bed)
      return {
        ...base,
        kind: 'screw',
        center: dto.center === undefined ? undefined : [mm(dto.center[0]), mm(dto.center[1])],
        headDiameter: dto.headDiameter === undefined ? 0 : mm(dto.headDiameter),
        top: dto.top === undefined ? 0 : mm(dto.top),
      }
    case 'block':
      return {
        ...base,
        kind: 'block',
        center: [mm(dto.center[0]), mm(dto.center[1])],
        length: mm(dto.length),
        width: mm(dto.width),
        rotation: mm(dto.rotation),
        ...(dto.bottom === undefined ? {} : { bottom: mm(dto.bottom) }),
        top: mm(dto.top),
      }
    case 'base':
      return { ...base, kind: 'base', type: dto.type, sacrificial: dto.sacrificial }
    case 'surface':
      return { ...base, kind: 'surface', type: dto.type }
  }
}

/** A bed bolt: the hole less the placement (setup frame), sizes from the bed's bolt (BH4). */
function resolveBedBolt(
  dto: Extract<WorkholdingItemDTO, { kind: 'screw' }>,
  hole: string,
  bed: BedContext | undefined,
): ResolvedItem {
  const at = bed?.holes.get(hole)
  const unplacedAxes = (['x', 'y'] as const).filter((a) => bed?.placement[a] === undefined)
  const derivedDiameter = dto.headDiameter === undefined
  const derivedTop = dto.top === undefined
  const headDiameter = derivedDiameter
    ? (bed?.bolt?.headDiameter ?? 0)
    : mm(dto.headDiameter as LengthDTO)
  const headHeight = bed?.bolt?.headHeight ?? 0
  const common = { id: dto.id, name: dto.name, kind: 'screw' as const, headDiameter }
  const flags = { hole, derivedDiameter, derivedTop }
  if (at === undefined || bed === undefined)
    return {
      ...common,
      center: undefined,
      top: derivedTop ? headHeight : mm(dto.top as LengthDTO),
      bed: { ...flags, state: 'noHole', unplacedAxes: [] },
    }
  if (unplacedAxes.length > 0)
    return {
      ...common,
      center: undefined,
      top: derivedTop ? headHeight : mm(dto.top as LengthDTO),
      bed: { ...flags, state: 'unplaced', at: [at.x, at.y], unplacedAxes },
    }
  const center = [at.x - bed.placement.x!, at.y - bed.placement.y!] as const
  const derived = bedBoltTop(center, headHeight, bed.stock)
  return {
    ...common,
    center,
    top: derivedTop ? derived.top : mm(dto.top as LengthDTO),
    bed: {
      ...flags,
      state: 'placed',
      at: [at.x, at.y],
      unplacedAxes: [],
      onStock: derived.onStock,
    },
  }
}

// ── defaults ─────────────────────────────────────────────────────────────────────────────────

/** Built-in defaults (workholding.md § Model) as entered, per unit system. */
export const ITEM_DEFAULTS = {
  width: { mm: '30 mm', inch: '1.25"' },
  grip: { mm: '10 mm', inch: '0.375"' },
  reach: { mm: '50 mm', inch: '2"' },
  top: { mm: '25 mm', inch: '1"' },
  protrusion: { mm: '5 mm', inch: '0.2"' },
  jawLength: { mm: '150 mm', inch: '6"' },
  jawThickness: { mm: '20 mm', inch: '0.75"' },
  headDiameter: { mm: '8 mm', inch: '5/16"' },
  screwTop: { mm: '0', inch: '0' },
  rotation: '0 deg',
  margin: { mm: '2 mm', inch: '0.08"' },
} as const

/** The default margin around every obstacle (mm or inch source). */
export function defaultMargin(units: UnitSystem): LengthDTO {
  return Quantity.parse(ITEM_DEFAULTS.margin[units], fieldContext('length', units))
    .unwrap()
    .toDTO() as LengthDTO
}

export const KIND_NAMES: Readonly<Record<WorkholdingKind, string>> = {
  toeClamp: 'Toe clamp',
  vise: 'Vise',
  screw: 'Screw',
  block: 'Block',
  base: 'Spoilboard',
  surface: 'Tape',
}

/** "Toe clamp 2": the kind's word and the lowest number not used by an item of that kind. */
export function defaultItemName(
  kind: WorkholdingKind,
  taken: readonly string[],
  extra?: string,
): string {
  const word =
    kind === 'base' && extra === 'fixturePlate'
      ? 'Fixture plate'
      : kind === 'surface' && extra === 'vacuum'
        ? 'Vacuum'
        : kind === 'surface' && extra === 'glue'
          ? 'Glue'
          : KIND_NAMES[kind]
  // one of a kind per setup: no number
  if (kind === 'vise' || kind === 'base' || kind === 'surface') return word
  const names = new Set(taken)
  let n = 1
  while (names.has(`${word} ${n}`)) n++
  return `${word} ${n}`
}

/** The next free item id of a plan (`wh1`, `wh2`, … unique across its setups). */
export function nextItemId(used: Iterable<string>): string {
  let max = 0
  for (const id of used) {
    const n = /^wh([0-9]+)$/.exec(id)
    if (n !== null) max = Math.max(max, Number(n[1]))
  }
  return `wh${max + 1}`
}

// ── invariants ───────────────────────────────────────────────────────────────────────────────

/** The stock as it sits in the setup: extents along X, Y and Z (mm). */
export interface SetupStock {
  readonly length: number
  readonly width: number
  readonly thickness: number
}

/** Length along an edge: `uMin`/`uMax` run along Y, `vMin`/`vMax` along X. */
export const edgeLength = (edge: Edge, s: SetupStock): number =>
  edge === 'uMin' || edge === 'uMax' ? s.width : s.length
/** The stock extent across an edge. */
export const acrossEdge = (edge: Edge, s: SetupStock): number =>
  edge === 'uMin' || edge === 'uMax' ? s.length : s.width

/**
 * Model invariants of a setup's items (`model.invariant`, paths `workholding.<n>.<param>`): sizes
 * > 0, a toe clamp's `at` on its edge and `grip` below the stock extent across it, `top` above
 * `bottom`, at most one vise, one base and one surface.
 */
export function itemIssues(items: readonly ResolvedItem[], stock: SetupStock): Issue[] {
  const out: Issue[] = []
  const at = (n: number, param: string) => ['workholding', n, param]
  const positive = (n: number, param: string, v: number) => {
    if (!(v > 0)) out.push({ path: at(n, param), rule: 'positive', message: 'must be > 0' })
  }
  const nonNegative = (n: number, param: string, v: number) => {
    if (!(v >= 0)) out.push({ path: at(n, param), rule: 'nonNegative', message: 'must be ≥ 0' })
  }
  const once = new Map<string, number>()
  items.forEach((item, n) => {
    if (item.kind === 'vise' || item.kind === 'base' || item.kind === 'surface') {
      const seen = once.get(item.kind) ?? 0
      once.set(item.kind, seen + 1)
      if (seen > 0)
        out.push({
          path: at(n, 'kind'),
          rule: 'onePerSetup',
          message: `at most one ${KIND_NAMES[item.kind].toLowerCase()} per setup`,
        })
    }
    switch (item.kind) {
      case 'toeClamp': {
        positive(n, 'width', item.width)
        positive(n, 'grip', item.grip)
        nonNegative(n, 'reach', item.reach)
        positive(n, 'top', item.top)
        const len = edgeLength(item.edge, stock)
        if (!(item.at >= 0 && item.at <= len))
          out.push({
            path: at(n, 'at'),
            rule: 'onEdge',
            message: `must be within the edge (0 to ${round(len)} mm)`,
            params: { max: len },
          })
        const across = acrossEdge(item.edge, stock)
        if (item.grip >= across)
          out.push({
            path: at(n, 'grip'),
            rule: 'belowStock',
            message: `must be less than the stock across the edge (${round(across)} mm)`,
            params: { max: across },
          })
        break
      }
      case 'vise':
        nonNegative(n, 'protrusion', item.protrusion)
        positive(n, 'jawLength', item.jawLength)
        positive(n, 'jawThickness', item.jawThickness)
        if (item.protrusion >= stock.thickness)
          out.push({
            path: at(n, 'protrusion'),
            rule: 'belowStock',
            message: `must be less than the stock thickness (${round(stock.thickness)} mm)`,
          })
        break
      case 'screw':
        // a bed bolt's sizes may come from the bed's bolt, and its top may lie below Z0 (a bolt
        // in the spoilboard beside a thick stock): the bed's invariants and the finding cover it
        if (item.bed === undefined || !item.bed.derivedDiameter)
          positive(n, 'headDiameter', item.headDiameter)
        if (item.bed === undefined) nonNegative(n, 'top', item.top)
        break
      case 'block':
        positive(n, 'length', item.length)
        positive(n, 'width', item.width)
        if (!(item.top > (item.bottom ?? -stock.thickness)))
          out.push({ path: at(n, 'top'), rule: 'aboveBottom', message: 'must be above bottom' })
        break
      case 'base':
      case 'surface':
        break
    }
  })
  return out
}

/**
 * A screw's form (`model.invariant`, paths `workholding.<n>.<param>`): its own `center` or a bed
 * `hole`, not both (rule `oneOf`) and not neither (`required`); with `center` its head Ø and top
 * (`required`). Doc: docs/modes/bed-hole-pattern.md#bed-bolt-a-screw-on-a-hole
 */
export function screwIssues(items: readonly WorkholdingItemDTO[]): Issue[] {
  const out: Issue[] = []
  items.forEach((item, n) => {
    if (item.kind !== 'screw') return
    const at = (param: string) => ['workholding', n, param]
    if (item.center !== undefined && item.hole !== undefined)
      out.push({ path: at('hole'), rule: 'oneOf', message: 'give center or hole, not both' })
    else if (item.center === undefined && item.hole === undefined)
      out.push({ path: at('center'), rule: 'required', message: 'a screw needs center or hole' })
    else if (item.center !== undefined)
      for (const param of ['headDiameter', 'top'] as const)
        if (item[param] === undefined)
          out.push({ path: at(param), rule: 'required', message: `a screw needs ${param}` })
  })
  return out
}

const round = (v: number) => Math.round(v * 1000) / 1000

// ── text ─────────────────────────────────────────────────────────────────────────────────────

/** A length for the summary and header: in the program's / project's unit, trimmed. */
export function lengthText(mmValue: number, units: 'mm' | 'in'): string {
  const v = units === 'in' ? mmValue / 25.4 : mmValue
  const d = units === 'in' ? 3 : 1
  const s = (Math.round(v * 10 ** d) / 10 ** d).toFixed(d)
  return s.replace(/\.?0+$/, '') || '0'
}

/** Half the extents along X and Y of the box around a block, turned by its rotation (mm). */
export function blockHalfExtents(block: {
  readonly length: number
  readonly width: number
  readonly rotation: number
}): readonly [number, number] {
  const a = (block.rotation * Math.PI) / 180
  const [c, s] = [Math.abs(Math.cos(a)), Math.abs(Math.sin(a))]
  return [(block.length * c + block.width * s) / 2, (block.length * s + block.width * c) / 2]
}

/**
 * A block's left-front corner in the setup frame (of the box around it when turned): what the
 * inspector's fields and the summary give, while `center` is stored (DF1431).
 * Doc: docs/modes/workholding.md#measured-from-df125
 */
export function blockCorner(
  block: Extract<ResolvedItem, { kind: 'block' }>,
): readonly [number, number] {
  const [hx, hy] = blockHalfExtents(block)
  return [block.center[0] - hx, block.center[1] - hy]
}

/**
 * One line per item, as the inspector lists it and the program header writes it:
 * "front X125 grip 10 top Z12" (toe clamp: the edge, its position as a machine coordinate).
 * Positions are the setup-frame values (as the items are entered) less `zero`: the inspector
 * and `plan.workholding.set` pass none (setup frame, beside the fields), the program header
 * the setup's work zero, so its lines are in the WCS like every other coordinate of the
 * program (DF81, docs/modes/alignment.md S12). With `thickness` (the stock's T, mm) heights read
 * from the stock bottom, "top 37 above bottom" (the inspector's "Heights from: Bottom", DF125,
 * docs/modes/workholding.md#measured-from-df125).
 */
export function itemSummary(
  item: ResolvedItem,
  units: 'mm' | 'in',
  zero: readonly [number, number] = [0, 0],
  thickness?: number,
): string {
  const l = (v: number) => lengthText(v, units)
  const [zx, zy] = zero
  const top = (z: number) =>
    thickness === undefined ? `top Z${l(z)}` : `top ${l(z + thickness)} above bottom`
  switch (item.kind) {
    case 'toeClamp': {
      const alongY = item.edge === 'uMin' || item.edge === 'uMax'
      const at = item.at - (alongY ? zy : zx)
      return `${EDGE_WORD[item.edge]} ${alongY ? 'Y' : 'X'}${l(at)} grip ${l(item.grip)} ${top(item.top)}`
    }
    case 'vise':
      return `${item.soft ? 'soft jaws' : 'jaws'} along ${item.axis === 'u' ? 'X' : 'Y'}, stock ${l(item.protrusion)} above them`
    case 'screw': {
      const head = `head ${l(item.headDiameter)}`
      if (item.center === undefined)
        return item.bed === undefined
          ? head
          : `in ${item.bed.hole} (${item.bed.state !== 'noHole' ? 'not placed' : offBedSide(item.bed.hole) === undefined ? 'no such hole' : 'off the bed'}) ${head}`
      const at = `X${l(item.center[0] - zx)} Y${l(item.center[1] - zy)}`
      return `${item.bed === undefined ? '' : `in ${item.bed.hole} `}${at} ${head} ${top(item.top)}`
    }
    case 'block': {
      const [x, y] = blockCorner(item)
      return `corner X${l(x - zx)} Y${l(y - zy)} ${l(item.length)} x ${l(item.width)} ${top(item.top)}`
    }
    case 'base':
      return item.type === 'spoilboard' ? 'spoilboard (sacrificial)' : 'fixture plate'
    case 'surface':
      return item.type === 'tape' ? 'double-sided tape' : item.type
  }
}

/**
 * The setup holds the stock's bottom face (a `surface` item: tape, vacuum or glue; W5): pieces cut
 * free stay held, so the loose-piece findings of that setup are left out.
 * Doc: docs/modes/workholding.md#held-pieces-and-screws-in-the-part-w5
 */
export const holdsOnSurface = (setup: {
  readonly workholding?: readonly { readonly kind: WorkholdingKind }[] | undefined
}): boolean => (setup.workholding ?? []).some((i) => i.kind === 'surface')
