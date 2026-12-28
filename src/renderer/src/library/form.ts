// Pure helpers of the library forms (the Library window's item editor and the quick "New tool…" /
// "New machine…" dialogs, which share the form components, L4): defaults per unit system, the
// draft values (the kind's stored values DTO, with the per-type tool fields kept while the type
// changes and a partial acceleration allowed), their validation by the core models as typed (L3),
// the command input built from them (quantities as entered; L5 keeps stored sources), and a
// command error's issues per field. The core validates; the forms only shape what was entered.
// Doc: docs/conventions/ui-library-window.md, docs/architecture/library.md,
// docs/conventions/ui.md#plan-mode-task-37
import type { OperationKind } from '../../../core/design/part.dto'
import {
  followRecommended,
  presetRecommendation,
  type FollowedField,
} from '../../../core/feeds-speeds/preset'
import type { LibraryTabKind, MaterialClass } from '../../../core/library/item'
import { valuesFromDTO, type ItemValuesDTO } from '../../../core/library/library-item'
import { maxStickout, stickoutRange, type ToolLengths } from '../../../core/library/stickout'
import {
  toolFromApi,
  type LibraryItemApiDTO,
  type ToolApiValuesDTO,
} from '../../../core/library/tool-api'
import { LASER_MODULES, type LaserModuleId } from '../../../core/library/laser'
import type { LaserDTO } from '../../../core/library/laser.dto'
import type { MachineValuesDTO } from '../../../core/library/machine.dto'
import { suggestedForm } from '../../../core/library/stock'
import type {
  StockBlockDTO,
  StockForm,
  StockShape,
  StockValuesDTO,
} from '../../../core/library/stock.dto'
import type { WorkholdingType, WorkholdingValuesDTO } from '../../../core/library/workholding.dto'
import { taperedGrooveWidth, taperHeights, Tool } from '../../../core/library/tool'
import type { CuttingPresetDTO, ToolType } from '../../../core/library/tool.dto'
import {
  itemUnitSystem,
  libraryUnit,
  sourceFor,
  valuesInputFromDTO,
} from '../../../core/library/values-input'
import type { UnitSystem } from '../../../core/project/document'
import { parseLiteral } from '../../../core/quantity/parse'
import { Quantity } from '../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import type { QuantityKind, UnitId } from '../../../core/quantity/units'
import type { Issue } from '../../../shared/errors/app-error'
import { laserMessages } from '../messages/laser'
import { libraryMessages } from '../messages/library'
import { Some } from '../../../shared/result'
import type { FieldMessage } from '../ui'

export { libraryUnit }

/** A quantity from a default source (a programming error if it does not parse). */
export function q(kind: QuantityKind, source: string, units: UnitSystem): Quantity {
  return Quantity.parse(source, { kind, defaultUnit: libraryUnit(kind, units) })
    .ok()
    .unwrap()
}

/** A quantity DTO of a known kind (as the library DTO schemas type each field). */
export type QDto<K extends QuantityKind> = QuantityDTO & { readonly kind: K }

/** The DTO of a default source. */
export const qdto = <K extends QuantityKind>(kind: K, source: string, units: UnitSystem): QDto<K> =>
  q(kind, source, units).toDTO() as QDto<K>

/** The quantity of a stored DTO, or undefined when it does not load. */
export function quantityOf(dto: QuantityDTO): Quantity | undefined {
  const r = Quantity.fromDTO(dto)
  return r.isOk() ? r.unwrap() : undefined
}

export type Axis = 'x' | 'y' | 'z'
export const AXES: readonly Axis[] = ['x', 'y', 'z']

// ── draft values ──────────────────────────────────────────────────────────────────────────

/** A tool's values; `cornerRadius` / `pointAngle` stay while the type is another (dropped on save). */
export type ToolDraft = ToolApiValuesDTO
/**
 * A machine's values; `acceleration` and `stepsPerMm` may have some axes only while typing (all or
 * none on save).
 */
export type MachineDraft = Omit<MachineValuesDTO, 'acceleration' | 'stepsPerMm' | 'laser'> & {
  readonly acceleration?: Partial<Record<Axis, QuantityDTO>> | undefined
  readonly stepsPerMm?: Partial<Record<Axis, QuantityDTO>> | undefined
  readonly laser?: LaserDraft | undefined
}
/**
 * A laser head's values (DF234 LZ2): the power and the wavelength may be missing while typing (an
 * issue), the offset may have one axis (an issue: both or neither on save).
 */
export type LaserDraft = Omit<LaserDTO, 'power' | 'wavelength' | 'offset'> & {
  readonly power?: QDto<'power'> | undefined
  readonly wavelength?: QDto<'scalar'> | undefined
  readonly offset?:
    { readonly x?: QDto<'length'> | undefined; readonly y?: QDto<'length'> | undefined } | undefined
}
export type StockDraft = StockValuesDTO
/** A workholding device's values (workholding-library.md § Item model): its type is fixed. */
export type WorkholdingDraft = WorkholdingValuesDTO
export type DraftValues = ToolDraft | MachineDraft | StockDraft | WorkholdingDraft

/** An item's values as the library commands name them (a tool's `maxStickout`, DF945). */
export type ItemApiValues = Exclude<ItemValuesDTO, { kind: 'tool' }> | ToolApiValuesDTO

/** The values of a stored item (its meta dropped). */
export function itemValues(item: LibraryItemApiDTO): ItemApiValues {
  // a stock variant's parentId is library bookkeeping, not a value (DF13); a workholding
  // listing's `builtIn` and `isDefault` flags are output only (WL1); a machine's controller `$$`
  // snapshot too (DF231), and its settings backups (DF233); a saved tool's `warnings` (DF1563)
  const {
    id: _id,
    revision: _revision,
    updatedAt: _updatedAt,
    parentId: _parent,
    builtIn: _builtIn,
    isDefault: _isDefault,
    controllerSettings: _controller,
    controllerSettingsBackups: _backups,
    warnings: _warnings,
    ...values
  } = item as LibraryItemApiDTO & {
    builtIn?: true
    isDefault?: true
    controllerSettings?: unknown
    controllerSettingsBackups?: unknown
    warnings?: unknown
  }
  return values as ItemApiValues
}

/** The generalized tool a new tool starts from (the Design tool field's "New tool…", L4). */
export interface ToolPrefill {
  readonly type: ToolType
  readonly diameter: QDto<'length'>
  readonly cornerRadius?: QDto<'length'> | undefined
  /** A chamfer mill's included angle (v0.4 U4). */
  readonly angle?: QDto<'angle'> | undefined
  /** DF541: a longer tool than the library has (the plan's `noFittingTool` fix). */
  readonly fluteLength?: QDto<'length'> | undefined
  readonly overallLength?: QDto<'length'> | undefined
  /** DF642: a corner rounding end mill's pilot (the flat below its radius). */
  readonly tipDiameter?: QDto<'length'> | undefined
}

/**
 * DF642: New tool… for a fillet of `radiusMm`: a corner rounding end mill of that radius (its
 * `cornerRadius`) on a common Ø 6 mm / ¼″ body, wider when the radius needs it (2R + a 2 mm /
 * 1/16″ pilot, rounded up to 1 mm / 1/8″); the pilot is what is left, DC − 2R.
 * Doc: docs/conventions/ui.md#edge-break-inspector-eb2
 */
export function roundingToolPrefill(radiusMm: number, units: UnitSystem): ToolPrefill {
  const mm = units === 'mm'
  const unit = mm ? 1 : 25.4
  const step = mm ? 1 : 25.4 / 8
  const diameter = Math.max(
    mm ? 6 : 6.35,
    Math.ceil((2 * radiusMm + (mm ? 2 : 1.5875)) / step - 1e-9) * step,
  )
  const text = (v: number) => String(Number((v / unit).toFixed(mm ? 3 : 4)))
  return {
    type: 'cornerRoundingMill',
    diameter: qdto('length', text(diameter), units),
    cornerRadius: qdto('length', text(radiusMm), units),
    tipDiameter: qdto('length', text(diameter - 2 * radiusMm), units),
  }
}

/**
 * Typical small router tool (library.md#tool): carbide, 2 flutes; a drill for a drilling; a 90°
 * chamfer mill Ø 12 mm / ½″ for a chamfer, whose flute length covers its cone's slant. The name is
 * empty: the form suggests one (`toolName`) until the user types one.
 */
export function defaultToolValues(
  units: UnitSystem,
  kind?: OperationKind,
  prefill?: ToolPrefill,
): ToolDraft {
  const type: ToolType =
    prefill?.type ??
    (kind === 'drilling' ? 'drill' : kind === 'chamfer' ? 'chamferMill' : 'flatEndMill')
  const drill = type === 'drill'
  const chamfer = type === 'chamferMill'
  const brush = type === 'brush'
  const mm = units === 'mm'
  const [d, re, lcf, oal] = mm
    ? [chamfer ? '12' : '6', '1', drill ? '30' : '20', drill ? '66' : '50']
    : [chamfer ? '1/2' : '1/4', '1/32', drill ? '1' : '3/4', drill ? '2 1/2' : '2']
  const diameter = prefill?.diameter ?? qdto('length', d, units)
  const angle = prefill?.angle ?? qdto('angle', '90', units)
  return {
    kind: 'tool',
    name: '',
    type,
    diameter,
    cornerRadius: prefill?.cornerRadius ?? qdto('length', re, units),
    fluteLength:
      prefill?.fluteLength ??
      (chamfer ? slantLength(diameter, angle, units) : qdto('length', lcf, units)),
    overallLength: prefill?.overallLength ?? qdto('length', oal, units),
    ...(brush ? {} : { fluteCount: qdto('scalar', '2', units) }),
    pointAngle: qdto('angle', '118', units),
    angle,
    ...(brush ? {} : { toolMaterial: 'carbide' as const }),
    presets: [],
    ...(prefill?.tipDiameter === undefined ? {} : { tipDiameter: prefill.tipDiameter }),
  }
}

/**
 * The max and min stickout an empty field stands for, as its placeholder (DF945,
 * library.md#max-and-min-stickout-df945): the max rounded down and the min up to 0.1 mm or 0.01″.
 * The min needs the collet depth of the holder the tool sits in: its own, else every machine's
 * (`machineDepths`, one entry per library machine, undefined when it has none); different ones
 * read "Per machine", as each plan uses its own machine's.
 */
export function stickoutPlaceholders(
  v: ToolDraft,
  machineDepths: readonly (number | undefined)[],
  units: UnitSystem,
): { readonly max: string; readonly min: string } {
  const m = libraryMessages.tool
  const mm = (q: QuantityDTO | undefined) =>
    q === undefined ? undefined : quantityOf(q)?.canonical
  const diameter = mm(v.diameter)
  const fluteLength = mm(v.fluteLength)
  const overallLength = mm(v.overallLength)
  const depths = new Set(v.holder === undefined ? machineDepths : [mm(v.holder.colletDepth)])
  const depth = depths.size === 1 ? [...depths][0] : undefined
  const lengths: ToolLengths | undefined =
    diameter === undefined || fluteLength === undefined || overallLength === undefined
      ? undefined
      : {
          diameter,
          fluteLength,
          overallLength,
          shankDiameter: mm(v.shankDiameter),
          maxStickout: mm(v.maxStickout),
          minStickout: mm(v.minStickout),
        }
  const step = units === 'mm' ? 0.1 : 0.254
  const text = (value: number, round: (n: number) => number) =>
    m.computed(lengthText(round(value / step) * step, units, 1))
  const down = (n: number) => Math.floor(n + 1e-6)
  const up = (n: number) => Math.ceil(n - 1e-6)
  const known = lengths !== undefined && depth !== undefined
  return {
    max:
      lengths === undefined
        ? m.computed(undefined)
        : text(known ? stickoutRange(lengths, Some(depth)).max : maxStickout(lengths), down),
    min:
      depths.size > 1
        ? m.minPerMachine
        : depth === undefined
          ? m.minNoDepth
          : lengths === undefined
            ? m.computed(undefined)
            : text(stickoutRange(lengths, Some(depth)).min, up),
  }
}

/** Each library machine's collet depth (mm; undefined: none entered), for the min's placeholder. */
export const machineColletDepths = (
  machines: readonly LibraryItemApiDTO[],
): (number | undefined)[] =>
  machines.flatMap((i) => {
    if (i.kind !== 'machine') return []
    const q = i.holder?.colletDepth
    return [q === undefined ? undefined : quantityOf(q)?.canonical]
  })

/**
 * A pointed chamfer mill's cutting edge (the cone's slant from tip to DC, design-v0.4.md
 * Implementation C1), rounded up to 0.5 mm or 1/16″ so a chamfer the tool can plunge also fits.
 */
export function slantLength(
  diameter: QuantityDTO,
  angle: QuantityDTO,
  units: UnitSystem,
): QDto<'length'> {
  const d = quantityOf(diameter)?.canonical ?? 12
  const a = quantityOf(angle)?.canonical ?? 90
  const mm = d / 2 / Math.sin(((a / 2) * Math.PI) / 180)
  const source =
    units === 'mm'
      ? String(Math.ceil(mm * 2 - 1e-9) / 2)
      : String(Math.ceil((mm / 25.4) * 16 - 1e-9) / 16)
  return qdto('length', source, units)
}

/**
 * DF1607: a chamfer mill's flute length follows its diameter and angle while it is still the one
 * worked out from them (`slantLength`); a length the user typed stays.
 */
export function withConeFlutes(before: ToolDraft, after: ToolDraft, units: UnitSystem): ToolDraft {
  if (before.type !== 'chamferMill' || after.type !== 'chamferMill') return after
  if (before.angle === undefined || after.angle === undefined) return after
  if (after.fluteLength.source !== before.fluteLength.source) return after
  if (before.fluteLength.source !== slantLength(before.diameter, before.angle, units).source)
    return after
  const fluteLength = slantLength(after.diameter, after.angle, units)
  return fluteLength.source === after.fluteLength.source ? after : { ...after, fluteLength }
}

/** A hobby router with a trim router (dial spindle), lowest rigidity; gCode units follow `units`. */
export function defaultMachineValues(units: UnitSystem): MachineDraft {
  const [t, tz, f, fz] = units === 'mm' ? ['400', '100', '3000', '1000'] : ['16', '4', '120', '40']
  return {
    kind: 'machine',
    name: libraryMessages.machine.defaultName,
    controller: 'grbl',
    travel: {
      x: qdto('length', t, units),
      y: qdto('length', t, units),
      z: qdto('length', tz, units),
    },
    maxFeedRate: {
      x: qdto('feedRate', f, units),
      y: qdto('feedRate', f, units),
      z: qdto('feedRate', fz, units),
    },
    spindle: { control: 'manual', maxSpeed: qdto('spindleSpeed', '30000', units) },
    rigidity: 'extrusion',
    programUnits: units === 'mm' ? 'mm' : 'in',
    toolChanger: 'none',
  }
}

/**
 * A new laser head (DF234 LZ2): a known module's confirmed values, else only a name. What has to be
 * measured (offset, focus, the signal) stays unset.
 */
export function newLaser(units: UnitSystem, module?: LaserModuleId): LaserDraft {
  if (module === undefined) return { name: laserMessages.otherName, presets: [] }
  const p = LASER_MODULES[module]
  const bare = (source: string, unit: string) =>
    units === 'mm' || unit !== ' mm' ? source.replace(unit, '') : source
  return {
    name: p.name,
    power: qdto('power', bare(p.power, ' W'), units),
    wavelength: qdto('scalar', p.wavelength, units),
    spotSize: qdto('length', bare(p.spotSize, ' mm'), units),
    ...(p.pointer ? { pointer: true } : {}),
    presets: [],
  }
}

/** A share entered in percent ("20" → 20 %). */
export const percentDto = (source: string): QDto<'scalar'> =>
  Quantity.parse(source, { kind: 'scalar', defaultUnit: '%' }).unwrap().toDTO() as QDto<'scalar'>

/** A share as a percent number ("0.3", "30%" → "30"), for a cell whose unit is %. */
export function percentText(dto: QuantityDTO | undefined): string | undefined {
  const q = dto === undefined ? undefined : quantityOf(dto)
  return q === undefined ? undefined : String(Number((q.canonical * 100).toFixed(4)))
}

/**
 * DF358 (UX audit 2026-12-08 2 #13): a new stock's material when the library has none to follow:
 * birch plywood (a sheet good), the hobby shop's common stock, not aluminium.
 */
export const DEFAULT_STOCK_MATERIAL: StockDraft['material'] = {
  name: 'Birch plywood',
  class: 'sheetGood',
}

/**
 * The stock setup's new block: 100 × 60 × 20 mm (4 × 2½ × ¾″) of `material` (the library's most
 * used, `commonMaterial`; else birch plywood, DF358).
 */
export function defaultStockValues(
  units: UnitSystem,
  material: StockDraft['material'] = DEFAULT_STOCK_MATERIAL,
): StockDraft {
  const [l, w, t] = units === 'mm' ? ['100', '60', '20'] : ['4', '2 1/2', '3/4']
  return {
    kind: 'stock',
    // DF1530: empty, so the suggested name follows the sizes and the material (`stockNames`)
    name: '',
    shape: 'block',
    length: qdto('length', l, units),
    width: qdto('length', w, units),
    thickness: qdto('length', t, units),
    material,
  }
}

/**
 * DF358 / QoL DF366: the material of a new stock without anything to start from: the library's most
 * used (`commonMaterial`), else birch plywood. The Library's New stock and a new part's Stock dialog
 * (without a remembered `lastStock`) both use it, so they agree.
 */
export function newStockMaterial(
  items: readonly { readonly material?: StockDraft['material'] | undefined }[],
): StockDraft['material'] {
  return commonMaterial(items) ?? DEFAULT_STOCK_MATERIAL
}

/** DF358: the material most of the library's stock items use (the first such on a tie). */
export function commonMaterial(
  items: readonly { readonly material?: StockDraft['material'] | undefined }[],
): StockDraft['material'] | undefined {
  const counts = new Map<string, { material: StockDraft['material']; n: number }>()
  for (const i of items) {
    if (i.material === undefined) continue
    const key = `${i.material.class}\u0000${i.material.name}`
    const c = counts.get(key)
    if (c === undefined) counts.set(key, { material: i.material, n: 1 })
    else c.n++
  }
  let best: { material: StockDraft['material']; n: number } | undefined
  for (const c of counts.values()) if (best === undefined || c.n > best.n) best = c
  return best?.material
}

/**
 * A new workholding device of `type` with the built-in item's sizes (workholding-library.md §
 * Built-in items; a block 50 × 20 × 20 mm, 2 × 3/4 × 3/4″, which has no built-in).
 */
export function defaultWorkholdingValues(
  type: WorkholdingType,
  units: UnitSystem,
): WorkholdingDraft {
  const mm = units === 'mm'
  const len = (metric: string, inch: string) => qdto('length', mm ? metric : inch, units)
  const base = {
    kind: 'workholding' as const,
    name: libraryMessages.workholding.defaultNames[type],
    type,
  }
  switch (type) {
    case 'toeClamp':
      return {
        ...base,
        width: len('30', '1 1/4'),
        length: len('60', '2 1/2'),
        top: len('25', '1'),
        gripMin: len('5', '3/16'),
        gripMax: len('15', '5/8'),
      }
    case 'vise':
      return { ...base, jawWidth: len('150', '6'), jawThickness: len('20', '3/4'), soft: false }
    case 'screw':
      return { ...base, headDiameter: len('8', '5/16'), headHeight: len('0', '0') }
    case 'block':
      return { ...base, length: len('50', '2'), width: len('20', '3/4'), height: len('20', '3/4') }
    case 'base':
      return { ...base, baseType: 'spoilboard', sacrificial: true }
    case 'surface':
      return { ...base, surfaceType: 'tape' }
  }
}

export function defaultValues(
  kind: LibraryTabKind,
  units: UnitSystem,
  type: WorkholdingType = 'toeClamp',
): DraftValues {
  return kind === 'tool'
    ? defaultToolValues(units)
    : kind === 'machine'
      ? defaultMachineValues(units)
      : kind === 'stock'
        ? defaultStockValues(units)
        : defaultWorkholdingValues(type, units)
}

// ── tapered ball end mill read-outs (tapered-ball-nose.md § Library window, DF124 T3) ─────────

/** A length in the window's units, at most `places` decimals (one more for inches): "0.25 mm". */
function lengthText(mm: number, units: UnitSystem, places: number): string {
  return units === 'inch'
    ? `${Number((mm / 25.4).toFixed(places + 1))}"`
    : `${Number(mm.toFixed(places))} mm`
}

/** Q153: the hint shows when the cone reaches the large end beyond 1.5 × LCF or before LCF / 2. */
export const CONE_MISMATCH = { over: 1.5, under: 0.5 } as const

/**
 * DF124 T3 follow-up: the depth of the groove width read-out (mm): 1 mm, 0.04″ (1.016 mm) in inches.
 */
export const GROOVE_READ_DEPTH = { mm: 1, inch: 1.016 } as const

/**
 * The read-outs of a tapered ball end mill's fields, as field notes (empty for other types or
 * values that do not load): the ball's radius at the tip, the included angle at the taper angle,
 * where the cone reaches the large end (`taperHeights`) at the large end, and the Q153 hint at the
 * flute length when cone and flutes do not fit (a hint, never an error: real bits differ).
 * DF124 T3 follow-up: the large end also reads out the width of a groove cut 1 mm (0.04″) deep,
 * from the core's `taperedGrooveWidth` (the Line's and the engraved pattern's formula).
 */
export function taperedNotes(
  v: ToolDraft,
  units: UnitSystem,
): Readonly<
  Partial<Record<'tipDiameter' | 'taperAngle' | 'diameter' | 'fluteLength', FieldMessage[]>>
> {
  if (v.type !== 'taperedBallEndMill') return {}
  const m = libraryMessages.tool
  const tip = v.tipDiameter === undefined ? undefined : quantityOf(v.tipDiameter)?.canonical
  const a = v.taperAngle === undefined ? undefined : quantityOf(v.taperAngle)?.canonical
  const dc = quantityOf(v.diameter)?.canonical
  const lcf = quantityOf(v.fluteLength)?.canonical
  const note = (id: string, text: string): FieldMessage[] => [{ id, severity: 'note', text }]
  const deg = (x: number) => String(Number(x.toFixed(2)))
  const out: Partial<
    Record<'tipDiameter' | 'taperAngle' | 'diameter' | 'fluteLength', FieldMessage[]>
  > = {}
  if (tip !== undefined && tip > 0)
    out.tipDiameter = note('ballRadius', m.ballRadius(lengthText(tip / 2, units, 3)))
  if (a !== undefined && a > 0) out.taperAngle = note('included', m.included(deg(2 * a)))
  // the cone needs a ball smaller than the large end and an angle in range (else the field errors)
  if (tip === undefined || a === undefined || dc === undefined || !(a > 0 && a < 90 && tip < dc))
    return out
  const h = taperHeights(tip, a, dc).largeEnd
  const depth = GROOVE_READ_DEPTH[units]
  out.diameter = [
    ...note('coneReaches', m.coneReaches(lengthText(dc, units, 3), lengthText(h, units, 1))),
    ...note(
      'grooveWidth',
      m.grooveWidth(
        lengthText(taperedGrooveWidth(tip, a, dc, depth), units, 2),
        lengthText(depth, units, 1),
      ),
    ),
  ]
  if (
    lcf !== undefined &&
    lcf > 0 &&
    (h > CONE_MISMATCH.over * lcf || h < CONE_MISMATCH.under * lcf)
  )
    out.fluteLength = [
      {
        id: 'coneMismatch',
        severity: 'info',
        text: m.coneMismatch(lengthText(h, units, 1), lengthText(lcf, units, 1), deg(a)),
      },
    ]
  return out
}

/** Names compare trimmed and case-insensitively (ui-library-window.md § Names, DF47). */
const nameKey = (name: string) => name.trim().toLocaleLowerCase()

/** True if `name` repeats one of `taken` (the kind's other items). */
export function nameTaken(name: string, taken: readonly string[]): boolean {
  const key = nameKey(name)
  return key !== '' && taken.some((t) => nameKey(t) === key)
}

/**
 * `base`, or with the first free " (2)", " (3)" … suffix when another item has it, so a suggested
 * name never repeats one (DF47: "Flat 6 (2)"); within the name limit.
 */
export function uniqueName(base: string, taken: readonly string[]): string {
  if (!nameTaken(base, taken)) return base
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`
    const name = `${base.slice(0, 120 - suffix.length)}${suffix}`
    if (!nameTaken(name, taken)) return name
  }
}

/**
 * The suggested name: short type and diameter as entered ("Flat 6", "Drill 1/4"); a chamfer mill
 * with its angle ("Chamfer 90° Ø12", ui.md § Chamfer mill in the Library window); made unique
 * among `taken`, the other tools' names ("Flat 6 (2)", DF47).
 */
export function toolName(
  v: Pick<ToolDraft, 'type' | 'diameter' | 'angle' | 'tipDiameter' | 'taperAngle'>,
  taken: readonly string[] = [],
): string {
  const short = libraryMessages.tool.shortTypes[v.type]
  const d = v.diameter.source.trim()
  if (v.type === 'taperedBallEndMill') {
    // as vendors and the G-code comment name it: "Tapered ball R0.25 3.6°" (tapered-ball-nose.md
    // § Implementation (T3)); the radius in the unit the tip was entered in
    const tip = v.tipDiameter === undefined ? undefined : quantityOf(v.tipDiameter)
    const a = v.taperAngle === undefined ? undefined : quantityOf(v.taperAngle)?.canonical
    if (tip === undefined || a === undefined) return uniqueName(`${short} ${d}`, taken)
    const inch = v.tipDiameter?.defaultUnit === 'in'
    const r = tip.canonical / 2 / (inch ? 25.4 : 1)
    return uniqueName(
      `${short} R${Number(r.toFixed(inch ? 4 : 3))} ${Number(a.toFixed(2))}°`,
      taken,
    )
  }
  if (v.type !== 'chamferMill') return uniqueName(`${short} ${d}`, taken)
  const a = v.angle === undefined ? undefined : quantityOf(v.angle)?.canonical
  return uniqueName(
    a === undefined ? `${short} Ø${d}` : `${short} ${Number(a.toFixed(2))}° Ø${d}`,
    taken,
  )
}

/** The form a stock is listed and named by: the picked one, else the suggested one (DF1531). */
export const formOf = (
  v: StockDraft | (Omit<StockBlockDTO, 'form'> & { readonly form?: StockForm | undefined }),
): StockForm =>
  v.form ??
  (v.shape === 'roundBar'
    ? 'roundBar'
    : suggestedForm(
        [v.length, v.width, v.thickness].map((q) => quantityOf(q)?.canonical ?? 0),
        v.material.class,
      ))

/** A stock's sizes as entered: "600 × 400 × 18", a round bar "Ø 50 × 300" (DF1532). */
export const stockSizeText = (v: StockDraft): string =>
  v.shape === 'roundBar'
    ? libraryMessages.stock.barSize(v.diameter.source.trim(), v.length.source.trim())
    : [v.length, v.width, v.thickness].map((q) => q.source.trim()).join(' × ')

/** The draft with another shape: the bar's diameter is the block's thickness, and back (DF1532). */
export function withShape(v: StockDraft, shape: StockShape): StockDraft {
  if (v.shape === shape) return v
  const { kind, name, length, material } = v
  const common = {
    kind,
    name,
    ...(v.notes === undefined ? {} : { notes: v.notes }),
    length,
    material,
  }
  return v.shape === 'roundBar'
    ? { ...common, shape: 'block', width: v.diameter, thickness: v.diameter }
    : { ...common, shape: 'roundBar', diameter: v.thickness, axis: 'x' }
}

/**
 * DF1530: names for a stock from its sizes and material, the automatic one first (as Design's
 * Stock dialog names a block, DF96: "Sheet good Birch plywood 600 × 400 × 18"), then without the
 * class, with its form (DF1531), then by thickness ("Birch plywood 18 mm"); none repeats one of `taken` (DF47).
 */
export function stockNames(v: StockDraft, taken: readonly string[] = []): string[] {
  const { name: material, class: cls } = v.material
  const size = stockSizeText(v)
  const m = libraryMessages.stock
  const plain = material.trim()
  const names = [
    m.defaultName(libraryMessages.classes[cls], cls, plain, size),
    ...(plain === ''
      ? []
      : [
          `${plain} ${size}`,
          m.withForm(plain, m.forms[formOf(v)], size),
          v.shape === 'roundBar'
            ? m.byDiameter(plain, quantityText(v.diameter))
            : m.byThickness(plain, quantityText(v.thickness)),
        ]),
  ]
  return [...new Set(names)].map((n) => uniqueName(n.slice(0, 120), taken))
}

/** The suggested name of a draft that has one (`autoName`): a tool's or a stock's. */
export function suggestedName(v: DraftValues, taken: readonly string[] = []): string | undefined {
  if (v.kind === 'tool') return toolName(v, taken)
  return v.kind === 'stock' ? stockNames(v, taken)[0] : undefined
}

/** The tool with another type; a bull nose, drill or chamfer mill gets its RE / SIG / angle if none. */
export function withToolType(v: ToolDraft, type: ToolType, units: UnitSystem): ToolDraft {
  const angle = v.angle ?? qdto('angle', '90', units)
  return {
    ...v,
    type,
    // becoming a chamfer mill: the flute length is its cutting edge, the cone's slant (U4)
    ...(type === 'chamferMill' && v.type !== 'chamferMill'
      ? { fluteLength: slantLength(v.diameter, angle, units) }
      : {}),
    // becoming a tapered ball end mill: a typical R0.25 / 0.01″-radius tip at 3.6° per side
    // (tapered-ball-nose.md § Implementation (T1)); a chamfer mill's tip stays optional
    ...(type === 'taperedBallEndMill' && {
      tipDiameter: v.tipDiameter ?? qdto('length', units === 'mm' ? '0.5' : '0.02', units),
      taperAngle: v.taperAngle ?? qdto('angle', '3.6', units),
    }),
    // … on the usual 1/8″ shank, its large end the shank, with the usual 20 mm / 3/4″ flutes, so
    // the cone fits the flutes (§ Implementation (T3)); the shank the user gave stays
    ...(type === 'taperedBallEndMill' &&
      v.type !== 'taperedBallEndMill' &&
      (() => {
        const shank = v.shankDiameter ?? qdto('length', units === 'mm' ? '3.175' : '1/8', units)
        return {
          shankDiameter: shank,
          diameter: shank,
          fluteLength: qdto('length', units === 'mm' ? '20' : '3/4', units),
        }
      })()),
    cornerRadius: v.cornerRadius ?? qdto('length', units === 'mm' ? '1' : '1/32', units),
    pointAngle: v.pointAngle ?? qdto('angle', '118', units),
    angle,
    // a brush has no flutes (dropped on save); a cutter that was one gets the usual two
    ...(type === 'brush' ? {} : { fluteCount: v.fluteCount ?? qdto('scalar', '2', units) }),
  }
}

/** "Flat 6 copy" (Duplicate), within the name limit; "Flat 6 copy (2)" if taken (DF47). */
export function copyName(name: string, taken: readonly string[] = []): string {
  return uniqueName(`${name} ${libraryMessages.copySuffix}`.slice(0, 120), taken)
}

/**
 * The values the library stores: the suggested name when it is empty (`autoName`; unique among
 * `taken`, the kind's other names), a tool's per-type fields only for their type, empty notes
 * dropped, a machine's acceleration all or none (some axes only: an issue at `acceleration`).
 */
export function cleanValues(
  values: DraftValues,
  autoName = false,
  taken: readonly string[] = [],
): { values: ItemApiValues; issues: Issue[] } {
  const issues: Issue[] = []
  const notes = values.notes?.trim() === '' ? undefined : values.notes
  if (values.kind === 'tool') {
    const {
      cornerRadius,
      pointAngle,
      angle,
      tipDiameter,
      taperAngle,
      coating,
      fluteCount,
      toolMaterial,
      maxSpeed,
      wire,
      wireDiameter,
      ...rest
    } = values
    const brush = values.type === 'brush'
    const name =
      autoName && values.name.trim() === '' ? toolName(values, taken) : values.name.trim()
    return {
      values: {
        ...rest,
        name,
        notes,
        ...(values.type === 'bullNoseEndMill' ? { cornerRadius } : {}),
        ...(values.type === 'cornerRoundingMill' ? { cornerRadius, tipDiameter } : {}),
        ...(values.type === 'drill' ? { pointAngle } : {}),
        ...(values.type === 'chamferMill' ? { angle, tipDiameter } : {}),
        ...(values.type === 'taperedBallEndMill' ? { tipDiameter, taperAngle } : {}),
        ...(!brush && coating?.trim() ? { coating: coating.trim() } : {}),
        ...(brush
          ? { presets: [], maxSpeed, wire, wireDiameter }
          : { fluteCount, ...(toolMaterial === undefined ? {} : { toolMaterial }) }),
      } as ToolDraft,
      issues,
    }
  }
  if (values.kind === 'machine') {
    const { acceleration, stepsPerMm, laser, ...rest } = values
    /** The group when all three axes are set; an issue when only some are. */
    const allOrNone = (
      field: 'acceleration' | 'stepsPerMm',
      group: Partial<Record<Axis, QuantityDTO>> | undefined,
      message: string,
    ) => {
      const set = AXES.filter((a) => group?.[a] !== undefined)
      if (set.length > 0 && set.length < 3) issues.push({ path: [field], rule: 'allAxes', message })
      return set.length === 3 ? { [field]: group } : {}
    }
    return {
      values: {
        ...rest,
        name: values.name.trim(),
        notes,
        ...allOrNone('acceleration', acceleration, libraryMessages.machine.accelerationAll),
        ...allOrNone('stepsPerMm', stepsPerMm, libraryMessages.machine.stepsPerMmAll),
        ...cleanLaser(laser, issues),
      } as MachineValuesDTO,
      issues,
    }
  }
  if (values.kind === 'workholding') {
    // empty texts are no value; `default` is stored only when true (WL1)
    const { stud, thread, default: isDefault, ...rest } = values
    return {
      values: {
        ...rest,
        name: values.name.trim(),
        notes,
        ...(stud?.trim() ? { stud: stud.trim() } : {}),
        ...(thread?.trim() ? { thread: thread.trim() } : {}),
        ...(isDefault === true ? { default: true } : {}),
      },
      issues,
    }
  }
  const name = values.name.trim()
  return {
    values: {
      ...values,
      name: autoName && name === '' ? (suggestedName(values, taken) ?? '') : name,
      notes,
    },
    issues,
  }
}

/** The laser head as stored, with the draft's own issues; none while a required value is missing. */
function cleanLaser(laser: LaserDraft | undefined, issues: Issue[]): { laser?: LaserDTO } {
  if (laser === undefined) return {}
  const { offset, power, wavelength, ...rest } = laser
  for (const [field, v] of Object.entries({ power, wavelength }))
    if (v === undefined)
      issues.push({
        path: ['laser', field],
        rule: 'required',
        message: laserMessages.required[field as 'power' | 'wavelength'],
      })
  const { x, y } = offset ?? {}
  if ((x === undefined) !== (y === undefined))
    issues.push({ path: ['laser', 'offset'], rule: 'bothXY', message: laserMessages.offsetBoth })
  if (power === undefined || wavelength === undefined) return {}
  const presets = (rest.presets ?? []).map((p) => ({
    ...p,
    name: p.name.trim(),
    finish: p.finish?.trim() ? p.finish.trim() : undefined,
  }))
  return {
    laser: {
      ...rest,
      name: rest.name.trim(),
      power,
      wavelength,
      presets,
      ...(x !== undefined && y !== undefined ? { offset: { x, y } } : {}),
    },
  }
}

/** Every issue of the values as the core model sees them (paths below the values, no prefix). */
export function draftIssues(values: DraftValues, autoName = false): Issue[] {
  const clean = cleanValues(values, autoName)
  const model = valuesFromDTO(
    clean.values.kind === 'tool' ? toolFromApi(clean.values) : clean.values,
  )
  const follow =
    clean.values.kind === 'tool' ? followRecommended(clean.values, 'mm').issues : ([] as Issue[])
  return [...clean.issues, ...(model.isErr() ? model.unwrapErr().issues : []), ...follow]
}

// ── recommended presets (library.md#recommended-presets) ─────────────────────────────────

/** The draft with its recommended presets following the calculator (unchanged if none follow). */
export function followDraft(values: ToolDraft, units: UnitSystem): ToolDraft {
  const clean = toolFromApi(cleanValues(values, true).values as ToolDraft)
  const followed = followRecommended({ ...clean, presets: values.presets }, units).values
  return followed.presets === values.presets ? values : { ...values, presets: followed.presets }
}

/** Whether a preset of the draft can follow the calculator, else the reason shown. */
export function followState(
  values: ToolDraft,
  materialClass: MaterialClass | undefined,
): { ok: true } | { ok: false; reason: string; short: string } {
  const m = libraryMessages.tool.presets
  if (materialClass === undefined)
    return { ok: false, reason: m.recommendedNoClass, short: m.recommendedNoClassShort }
  const tool = Tool.fromDTO({
    ...toolFromApi(cleanValues(values, true).values as ToolDraft),
    presets: [],
  })
  if (tool.isErr())
    return { ok: false, reason: m.recommendedBadTool, short: m.recommendedBadToolShort }
  const rec = presetRecommendation(tool.unwrap(), materialClass)
  return rec.isErr()
    ? { ok: false, reason: rec.unwrapErr(), short: m.recommendedNoDataShort }
    : { ok: true }
}

/**
 * The preset with `patch` applied; typing another value into a followed field of a recommended
 * preset ends the following (the flag is dropped, the values stay).
 */
export function patchPreset(
  p: CuttingPresetDTO,
  patch: Partial<CuttingPresetDTO>,
): CuttingPresetDTO {
  const next = { ...p, ...patch } as CuttingPresetDTO
  const followed: readonly FollowedField[] = ['spindleSpeed', 'feedRate', 'plungeRate', 'stepdown']
  const edited = followed.some((f) => f in patch && !sameQuantity(patch[f], p[f]))
  if (p.recommended !== true || !edited || 'recommended' in patch) return next
  const { recommended: _r, ...rest } = next
  return rest
}

function sameQuantity(a: QuantityDTO | undefined, b: QuantityDTO | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.exact.num === b.exact.num && a.exact.den === b.exact.den
}

/**
 * `library.<kind>.add` / `.update` args `values` and `units`: a stored item keeps its own unit
 * system (unchanged sources stay byte for byte, L5), a new one uses the window's.
 */
export function commandInput(
  values: DraftValues,
  opts: {
    readonly units: UnitSystem
    readonly base?: object | undefined
    readonly autoName?: boolean
    /** The kind's other names: a suggested name avoids them (DF47). */
    readonly taken?: readonly string[]
  },
): { values: Record<string, unknown>; units: UnitSystem } {
  const units = opts.base === undefined ? opts.units : itemUnitSystem(opts.base, opts.units)
  const clean = cleanValues(values, opts.autoName ?? false, opts.taken ?? []).values
  return { values: valuesInputFromDTO(clean, units), units }
}

/**
 * The quantity as a field in `units` shows it: a bare source entered in the other unit system gets
 * its unit written out (`1/4` in inches → `1/4 in`, then "· 6.35 mm"), so it never reads as a
 * number in the window's unit (L5).
 */
export function displayQuantity(
  dto: QuantityDTO | undefined,
  units: UnitSystem,
): Quantity | undefined {
  if (dto === undefined) return undefined
  const unit = libraryUnit(dto.kind, units)
  if (dto.defaultUnit === unit) return quantityOf(dto)
  const r = Quantity.parse(sourceFor(dto, units), { kind: dto.kind, defaultUnit: unit })
  return r.isOk() ? r.unwrap() : undefined
}

const UNIT_TEXT: Readonly<Record<string, string>> = { in: '"', '1': '' }

/** Whether `source` writes its own unit ("6 mm"), so that a unit suffix beside it would mislead. */
export function writesUnit(source: string, kind: QuantityKind, defaultUnit: UnitId): boolean {
  const parsed = parseLiteral(source, { kind, defaultUnit })
  return parsed.isOk() && parsed.unwrap().nominal.unit.isSome()
}

/** A table cell's text: the source with its bare-number unit ("6 mm", `1/4"`, "18000 rpm"). */
export function quantityText(dto: QuantityDTO | undefined): string {
  if (dto === undefined) return '–'
  const source = dto.source.trim()
  const parsed = parseLiteral(source, { kind: dto.kind, defaultUnit: dto.defaultUnit })
  // the source writes its unit (or does not parse): as entered
  if (parsed.isErr() || parsed.unwrap().nominal.unit.isSome()) return source
  return `${source}${UNIT_TEXT[dto.defaultUnit] ?? ` ${dto.defaultUnit}`}`
}

// ── issues ────────────────────────────────────────────────────────────────────────────────

/** The field key of an issue (path below `values`, dotted; a command's or the model's). */
const keyOf = (i: Issue): string => {
  const path = i.path[0] === 'values' ? i.path.slice(1) : i.path
  return path.join('.')
}

/** Issues at a form field (`spindle.maxSpeed`), including those below it. */
export function issuesAt(issues: readonly Issue[], field: string): Issue[] {
  return issues.filter((i) => {
    const k = keyOf(i)
    return k === field || k.startsWith(`${field}.`)
  })
}

/** Issues no form field shows (for the summary at the top of the form). */
export function unmatchedIssues(issues: readonly Issue[], fields: readonly string[]): Issue[] {
  return issues.filter((i) => !fields.some((f) => issuesAt([i], f).length > 0))
}
