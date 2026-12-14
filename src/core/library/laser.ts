/**
 * Laser head: a laser module mounted beside the spindle, with its presets; the machine's optional
 * `laser` field (DF234 LZ2). The offsets are measured values: None = never measured, not 0.
 * Doc: docs/architecture/library.md#laser-head
 */
import type { InvariantChecker } from '../../shared/model'
import { collect, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import { Quantity } from '../quantity/quantity'
import type { QuantityDTO } from '../quantity/quantity.dto'
import {
  checkKind,
  checkPositive,
  checkText,
  collectFields,
  lessThan,
  optionalField,
  optionalQuantityDTO,
  optionalQuantityFromDTO,
  quantityFromDTO,
  toOption,
  type MaterialClass,
} from './item'
import {
  LASER_PASSES_MAX,
  LASER_TEXT_MAX,
  type LaserAirOutput,
  type LaserDTO,
  type LaserPresetDTO,
  type LaserWiring,
} from './laser.dto'

export interface LaserPreset {
  readonly name: string
  readonly materialClass: Option<MaterialClass>
  /** The surface in the user's words ("anodised", "marking spray"). */
  readonly finish: Option<string>
  /** Share of full power, 0 < p ≤ 1 (entered as 30%). */
  readonly power: Quantity
  readonly speed: Quantity
  readonly passes: number
  readonly lineInterval: Option<Quantity>
  /** None = 0°. */
  readonly angle: Option<Quantity>
  /** None = 0. */
  readonly zStepPerPass: Option<Quantity>
  readonly airAssist: boolean
}

export interface Laser {
  readonly name: string
  /** Optical output (kind `power`). */
  readonly power: Quantity
  /** Scalar, nm. */
  readonly wavelength: Quantity
  readonly spotSize: Option<Quantity>
  /** Beam axis minus spindle axis, machine X/Y; None = never measured. */
  readonly offset: Option<{ readonly x: Quantity; readonly y: Quantity }>
  /** Focal point below the spindle nose, any sign; None = never measured. */
  readonly focusBelowNose: Option<Quantity>
  readonly focusDistance: Option<Quantity>
  /** `$30`/`$31` in laser mode (scalars). */
  readonly control: { readonly maxS: Quantity; readonly minS: Quantity }
  readonly wiring: LaserWiring
  /** The user measured a separate signal; only with `ownOutput`. */
  readonly separateSignalConfirmed: boolean
  readonly airAssist: Option<LaserAirOutput>
  readonly pointer: boolean
  readonly presets: readonly LaserPreset[]
}

/** nm: deep ultraviolet to the far infrared of a CO2 laser, with room. */
export const WAVELENGTH_RANGE = { min: 100, max: 20_000 } as const
const DEFAULT_CONTROL = { maxS: '1000', minS: '0' } as const

const scalar = (source: string): QuantityDTO =>
  Quantity.parse(source, { kind: 'scalar', defaultUnit: '1' }).unwrap().toDTO()

/**
 * Whether a change of head must ask to switch the other device off: always, unless the laser has
 * a signal of its own **and** the user measured it (choosing `ownOutput` is not enough).
 * Doc: docs/plans/proposal-laser.md#21-wiring-a-separate-signal-not-a-separate-connector
 */
export const laserNeedsPowerCheck = (
  laser: Pick<Laser, 'wiring' | 'separateSignalConfirmed'>,
): boolean => !(laser.wiring === 'ownOutput' && laser.separateSignalConfirmed)

type Path = readonly (string | number)[]

function checkNonNegative(c: InvariantChecker, path: Path, q: Quantity): boolean {
  c.check(q.canonical >= 0, path, 'nonNegative', 'must be 0 or more', { actual: q.canonical })
  return q.canonical >= 0
}

function checkPreset(c: InvariantChecker, path: Path, p: LaserPreset, air: boolean): void {
  checkText(c, [...path, 'name'], p.name, 1, LASER_TEXT_MAX)
  if (p.finish.isSome()) checkText(c, [...path, 'finish'], p.finish.unwrap(), 1, LASER_TEXT_MAX)
  checkPositive(c, [...path, 'power'], p.power, 'scalar')
  if (p.power.kind === 'scalar')
    c.check(
      p.power.canonical <= 1,
      [...path, 'power'],
      'atMostFull',
      'must be at most 100% (30% or 0.3)',
      { max: 1, actual: p.power.canonical },
    )
  checkPositive(c, [...path, 'speed'], p.speed, 'feedRate')
  c.check(
    Number.isInteger(p.passes) && p.passes >= 1 && p.passes <= LASER_PASSES_MAX,
    [...path, 'passes'],
    'passCount',
    `must be a whole number from 1 to ${LASER_PASSES_MAX}`,
    { min: 1, max: LASER_PASSES_MAX, actual: p.passes },
  )
  if (p.lineInterval.isSome())
    checkPositive(c, [...path, 'lineInterval'], p.lineInterval.unwrap(), 'length')
  if (p.angle.isSome()) checkKind(c, [...path, 'angle'], p.angle.unwrap(), 'angle')
  if (p.zStepPerPass.isSome()) {
    const z = p.zStepPerPass.unwrap()
    if (checkKind(c, [...path, 'zStepPerPass'], z, 'length'))
      checkNonNegative(c, [...path, 'zStepPerPass'], z)
  }
  c.check(
    !p.airAssist || air,
    [...path, 'airAssist'],
    'airNeedsOutput',
    'needs an air assist output on the laser',
  )
}

/** The laser's rules, inside a model constructor's `invariants()` body, below `path`. */
export function checkLaser(c: InvariantChecker, path: Path, l: Laser): void {
  checkText(c, [...path, 'name'], l.name, 1, LASER_TEXT_MAX)
  checkPositive(c, [...path, 'power'], l.power, 'power')
  if (checkKind(c, [...path, 'wavelength'], l.wavelength, 'scalar')) {
    const { min, max } = WAVELENGTH_RANGE
    const nm = l.wavelength.canonical
    c.check(
      nm >= min && nm <= max,
      [...path, 'wavelength'],
      'wavelengthRange',
      `must be ${min} to ${max} nm`,
      { min, max, actual: nm },
    )
  }
  if (l.spotSize.isSome()) checkPositive(c, [...path, 'spotSize'], l.spotSize.unwrap(), 'length')
  if (l.offset.isSome()) {
    checkKind(c, [...path, 'offset', 'x'], l.offset.unwrap().x, 'length')
    checkKind(c, [...path, 'offset', 'y'], l.offset.unwrap().y, 'length')
  }
  if (l.focusBelowNose.isSome())
    checkKind(c, [...path, 'focusBelowNose'], l.focusBelowNose.unwrap(), 'length')
  if (l.focusDistance.isSome())
    checkPositive(c, [...path, 'focusDistance'], l.focusDistance.unwrap(), 'length')
  const { maxS, minS } = l.control
  checkPositive(c, [...path, 'control', 'maxS'], maxS, 'scalar')
  const minPath = [...path, 'control', 'minS']
  if (checkKind(c, minPath, minS, 'scalar') && checkNonNegative(c, minPath, minS))
    c.check(lessThan(minS, maxS), minPath, 'lessThanMaxS', 'must be less than the maximum S', {
      max: maxS.canonical,
      actual: minS.canonical,
    })
  c.check(
    !l.separateSignalConfirmed || l.wiring === 'ownOutput',
    [...path, 'separateSignalConfirmed'],
    'signalNeedsOwnOutput',
    'only for a laser on an output of its own',
  )
  const seen = new Set<string>()
  l.presets.forEach((p, i) => {
    const at = [...path, 'presets', i]
    checkPreset(c, at, p, l.airAssist.isSome())
    c.check(!seen.has(p.name), [...at, 'name'], 'uniqueName', 'must be unique', { name: p.name })
    seen.add(p.name)
  })
}

function presetFromDTO(dto: LaserPresetDTO, ...path: (string | number)[]): AppResult<LaserPreset> {
  return collectFields({
    power: quantityFromDTO(dto.power, ...path, 'power'),
    speed: quantityFromDTO(dto.speed, ...path, 'speed'),
    lineInterval: optionalQuantityFromDTO(dto.lineInterval, ...path, 'lineInterval'),
    angle: optionalQuantityFromDTO(dto.angle, ...path, 'angle'),
    zStepPerPass: optionalQuantityFromDTO(dto.zStepPerPass, ...path, 'zStepPerPass'),
  }).map((q) => ({
    name: dto.name,
    materialClass: toOption(dto.materialClass),
    finish: toOption(dto.finish),
    passes: dto.passes,
    airAssist: dto.airAssist === true,
    ...q,
  }))
}

/** The laser of shape-checked values; left-out `control`, `wiring` and `presets` get defaults. */
export function laserFromDTO(dto: LaserDTO, ...path: (string | number)[]): AppResult<Laser> {
  return collectFields({
    power: quantityFromDTO(dto.power, ...path, 'power'),
    wavelength: quantityFromDTO(dto.wavelength, ...path, 'wavelength'),
    spotSize: optionalQuantityFromDTO(dto.spotSize, ...path, 'spotSize'),
    offset:
      dto.offset === undefined
        ? Ok(None)
        : collectFields({
            x: quantityFromDTO(dto.offset.x, ...path, 'offset', 'x'),
            y: quantityFromDTO(dto.offset.y, ...path, 'offset', 'y'),
          }).map((o) => Some(o)),
    focusBelowNose: optionalQuantityFromDTO(dto.focusBelowNose, ...path, 'focusBelowNose'),
    focusDistance: optionalQuantityFromDTO(dto.focusDistance, ...path, 'focusDistance'),
    control: collectFields({
      maxS: quantityFromDTO(
        dto.control?.maxS ?? scalar(DEFAULT_CONTROL.maxS),
        ...path,
        'control',
        'maxS',
      ),
      minS: quantityFromDTO(
        dto.control?.minS ?? scalar(DEFAULT_CONTROL.minS),
        ...path,
        'control',
        'minS',
      ),
    }),
    presets: collect((dto.presets ?? []).map((p, i) => presetFromDTO(p, ...path, 'presets', i))),
  }).map((q) => ({
    name: dto.name,
    wiring: dto.wiring ?? 'sharedPwm',
    separateSignalConfirmed: dto.separateSignalConfirmed === true,
    airAssist: toOption(dto.airAssist),
    pointer: dto.pointer === true,
    ...q,
  }))
}

const presetToDTO = (p: LaserPreset): LaserPresetDTO =>
  ({
    name: p.name,
    ...optionalField('materialClass', p.materialClass),
    ...optionalField('finish', p.finish),
    power: p.power.toDTO(),
    speed: p.speed.toDTO(),
    passes: p.passes,
    ...optionalQuantityDTO('lineInterval', p.lineInterval),
    ...optionalQuantityDTO('angle', p.angle),
    ...optionalQuantityDTO('zStepPerPass', p.zStepPerPass),
    ...(p.airAssist ? { airAssist: true } : {}),
  }) as LaserPresetDTO

export function laserToDTO(l: Laser): LaserDTO {
  // the quantities' kinds are model invariants, so the DTO's kinds hold
  return {
    name: l.name,
    power: l.power.toDTO(),
    wavelength: l.wavelength.toDTO(),
    ...optionalQuantityDTO('spotSize', l.spotSize),
    ...optionalField(
      'offset',
      l.offset.map((o) => ({ x: o.x.toDTO(), y: o.y.toDTO() })),
    ),
    ...optionalQuantityDTO('focusBelowNose', l.focusBelowNose),
    ...optionalQuantityDTO('focusDistance', l.focusDistance),
    control: { maxS: l.control.maxS.toDTO(), minS: l.control.minS.toDTO() },
    wiring: l.wiring,
    ...(l.separateSignalConfirmed ? { separateSignalConfirmed: true } : {}),
    ...optionalField('airAssist', l.airAssist),
    ...(l.pointer ? { pointer: true } : {}),
    presets: l.presets.map(presetToDTO),
  } as LaserDTO
}

/** A frozen copy, for a model that holds the laser. */
export const frozenLaser = (l: Laser): Laser =>
  Object.freeze({
    ...l,
    offset: l.offset.map((o) => Object.freeze({ ...o })),
    control: Object.freeze({ ...l.control }),
    presets: Object.freeze(l.presets.map((p) => Object.freeze({ ...p }))),
  })

/**
 * Starting points for a new laser head: only values the maker states without contradiction
 * (sources: docs/plans/proposal-laser.md#the-users-module-laser-tree-r2). Offsets, focus and wiring stay unset.
 */
export const LASER_MODULES = {
  laserTreeR2: {
    name: 'LASER TREE R2',
    power: '2 W',
    wavelength: '1064',
    spotSize: '0.03 mm',
    pointer: true,
  },
} as const
export type LaserModuleId = keyof typeof LASER_MODULES
