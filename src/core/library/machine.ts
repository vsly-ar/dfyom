/**
 * Machine: a 3-axis router or mill on a GRBL-family controller.
 * Doc: docs/architecture/library.md#machine
 */
import { construct, invariants } from '../../shared/model'
import { None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import type { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import type { QuantityKind } from '../quantity/units'
import type { InvariantChecker } from '../../shared/model'
import {
  checkKind,
  checkNameAndNotes,
  checkPositive,
  collectFields,
  lessThan,
  optionalField,
  optionalQuantityDTO,
  optionalQuantityFromDTO,
  quantityFromDTO,
  toOption,
} from './item'
import { checkHolder, holderFromDTO, holderToDTO, type Holder } from './holder'
import { bedFromDTO, bedHoles, bedToDTO, checkBed, frozenBed, type Bed, type BedHole } from './bed'
import { checkLaser, frozenLaser, laserFromDTO, laserToDTO, type Laser } from './laser'
import type {
  FeedsLevel,
  HomingCorner,
  MachineValuesDTO,
  ProbeDTO,
  ProbeKind,
  Rigidity,
  ToolChangeDTO,
  ToolSetterDTO,
  WorkAreaDTO,
} from './machine.dto'
import {
  PLANNER_BLOCKS_MAX,
  PLANNER_BLOCKS_MIN,
  RX_BUFFER_MAX,
  RX_BUFFER_MIN,
  type ControllerBuild,
} from './controller-settings'
import type { QuantityDTO } from '../quantity/quantity.dto'

const AXES = ['x', 'y', 'z'] as const

export interface Axes<T> {
  readonly x: T
  readonly y: T
  readonly z: T
}

export interface Spindle {
  readonly control: 'gcode' | 'manual'
  readonly maxSpeed: Quantity
  readonly minSpeed: Option<Quantity>
  /**
   * The controller's `$30`/`$31` when they differ from the usable range (a speed controller whose
   * PWM mapping needs another range). Only the `$$` settings check and import read them; DFYOM's
   * speeds stay within `minSpeed..maxSpeed`. Doc: docs/architecture/library.md#machine
   */
  readonly controllerMaxSpeed: Option<Quantity>
  readonly controllerMinSpeed: Option<Quantity>
  /** Rated output power (kind `power`); None skips the feeds-and-speeds power check. */
  readonly power: Option<Quantity>
}

/**
 * What probes and how (v0.5 RV4); feeds and the retract unset take the defaults
 * (docs/modes/run-probing.md#probe-settings-rv4).
 */
export interface ProbeSettings {
  readonly kind: ProbeKind
  /** XYZ corner plate: its walls' outer faces out from the stock's edges (length ≥ 0). */
  readonly wallOffsetX: Option<Quantity>
  readonly wallOffsetY: Option<Quantity>
  /** 3D probe: the ball's Ø (length > 0). */
  readonly tipDiameter: Option<Quantity>
  readonly fastFeed: Option<Quantity>
  readonly slowFeed: Option<Quantity>
  /** The lift above the top and the gap kept when stepping out (length > 0). */
  readonly retract: Option<Quantity>
  /**
   * Hardening DF172: an offset 3D probe is mounted on the Z carriage beside the spindle (it shares
   * the probe input and its tip may hang below the bit): Run asks for it to be retracted before a
   * plate probe (docs/modes/run-tool-setter-outline.md#safety).
   */
  readonly carriage3d: boolean
}

const PROBE_QUANTITIES = [
  ['wallOffsetX', 'length', 'nonNegative'],
  ['wallOffsetY', 'length', 'nonNegative'],
  ['tipDiameter', 'length', 'positive'],
  ['fastFeed', 'feedRate', 'positive'],
  ['slowFeed', 'feedRate', 'positive'],
  ['retract', 'length', 'positive'],
] as const

function checkProbe(c: InvariantChecker, p: ProbeSettings) {
  for (const [field, kind, rule] of PROBE_QUANTITIES) {
    const q = p[field]
    if (q.isNone()) continue
    const path = ['probe', field]
    if (rule === 'positive') checkPositive(c, path, q.unwrap(), kind)
    else if (checkKind(c, path, q.unwrap(), kind))
      c.check(
        q.unwrap().exact.compare(Rational.ZERO) >= 0,
        path,
        'nonNegative',
        'must be 0 or more',
        {
          actual: q.unwrap().canonical,
        },
      )
  }
}

function probeFromDTO(dto: ProbeDTO): AppResult<ProbeSettings> {
  return collectFields({
    wallOffsetX: optionalQuantityFromDTO(dto.wallOffsetX, 'probe', 'wallOffsetX'),
    wallOffsetY: optionalQuantityFromDTO(dto.wallOffsetY, 'probe', 'wallOffsetY'),
    tipDiameter: optionalQuantityFromDTO(dto.tipDiameter, 'probe', 'tipDiameter'),
    fastFeed: optionalQuantityFromDTO(dto.fastFeed, 'probe', 'fastFeed'),
    slowFeed: optionalQuantityFromDTO(dto.slowFeed, 'probe', 'slowFeed'),
    retract: optionalQuantityFromDTO(dto.retract, 'probe', 'retract'),
  }).map((q) => ({ kind: dto.kind, ...q, carriage3d: dto.carriage3d === true }))
}

function probeToDTO(p: ProbeSettings): ProbeDTO {
  return {
    kind: p.kind,
    ...optionalQuantityDTO('wallOffsetX', p.wallOffsetX),
    ...optionalQuantityDTO('wallOffsetY', p.wallOffsetY),
    ...optionalQuantityDTO('tipDiameter', p.tipDiameter),
    ...optionalQuantityDTO('fastFeed', p.fastFeed),
    ...optionalQuantityDTO('slowFeed', p.slowFeed),
    ...optionalQuantityDTO('retract', p.retract),
    ...(p.carriage3d ? { carriage3d: true } : {}),
  } as ProbeDTO
}

/** v0.5 RV7: the margin kept inside every marked work area side when unset (mm, Q223). */
export const DEFAULT_WORK_AREA_MARGIN = 2

/** v0.5 RV7: one axis's marked extents (lengths, machine coordinates; min < max when both). */
export interface WorkAreaSide {
  readonly min: Option<Quantity>
  readonly max: Option<Quantity>
}

/** v0.5 RV7: the work area marks per axis (docs/modes/run.md#work-area-rv7). */
export type WorkArea = Partial<Record<'x' | 'y' | 'z', WorkAreaSide>>

function checkWorkArea(c: InvariantChecker, area: WorkArea) {
  for (const axis of AXES) {
    const side = area[axis]
    if (side === undefined) continue
    const min = side.min.isSome() ? side.min.unwrap() : undefined
    const max = side.max.isSome() ? side.max.unwrap() : undefined
    const okMin = min === undefined || checkKind(c, ['workArea', axis, 'min'], min, 'length')
    const okMax = max === undefined || checkKind(c, ['workArea', axis, 'max'], max, 'length')
    if (okMin && okMax && min !== undefined && max !== undefined)
      c.check(lessThan(min, max), ['workArea', axis, 'min'], 'lessThanMax', 'must be below max', {
        max: max.canonical,
        actual: min.canonical,
      })
  }
}

function workAreaFromDTO(dto: WorkAreaDTO): AppResult<WorkArea> {
  const side = (axis: 'x' | 'y' | 'z') => {
    const d = dto[axis]
    if (d === undefined) return Ok(undefined)
    return collectFields({
      min: optionalQuantityFromDTO(d.min, 'workArea', axis, 'min'),
      max: optionalQuantityFromDTO(d.max, 'workArea', axis, 'max'),
    })
  }
  return collectFields({ x: side('x'), y: side('y'), z: side('z') }).map((a) =>
    Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined)),
  )
}

function workAreaToDTO(area: WorkArea): WorkAreaDTO {
  const out: Record<string, unknown> = {}
  for (const axis of AXES) {
    const side = area[axis]
    if (side === undefined) continue
    out[axis] = { ...optionalQuantityDTO('min', side.min), ...optionalQuantityDTO('max', side.max) }
  }
  return out as WorkAreaDTO
}

/**
 * Hardening DF169: the tool-change position, machine coordinates (G53, lengths in `[−travel, 0]`);
 * Z unset = the top of the Z travel, X and Y both or neither
 * (docs/architecture/grbl.md#tool-change-position-hardening-df166).
 */
export interface ToolChangePosition {
  readonly z: Option<Quantity>
  readonly x: Option<Quantity>
  readonly y: Option<Quantity>
}

/** Where a tool change waits, resolved (machine coordinates, mm): Z, and X Y when set. */
export interface ToolChangeAt {
  readonly z: number
  readonly xy?: readonly [number, number]
}

function checkToolChange(c: InvariantChecker, t: ToolChangePosition, travel: Axes<Quantity>) {
  for (const axis of AXES) {
    const q = t[axis]
    if (q.isNone()) continue
    const path = ['toolChange', axis]
    if (!checkKind(c, path, q.unwrap(), 'length')) continue
    const v = q.unwrap().canonical
    const min = -travel[axis].canonical
    c.check(
      v <= 1e-9 && v >= min - 1e-9,
      path,
      'machineCoordinate',
      `must be a machine coordinate within the ${axis.toUpperCase()} travel, from ${min} to 0 mm`,
      { min, max: 0, actual: v },
    )
  }
  c.check(
    t.x.isSome() === t.y.isSome(),
    ['toolChange', t.x.isSome() ? 'y' : 'x'],
    'bothXY',
    'give both X and Y, or neither',
  )
}

function toolChangeFromDTO(dto: ToolChangeDTO): AppResult<ToolChangePosition> {
  return collectFields({
    z: optionalQuantityFromDTO(dto.z, 'toolChange', 'z'),
    x: optionalQuantityFromDTO(dto.x, 'toolChange', 'x'),
    y: optionalQuantityFromDTO(dto.y, 'toolChange', 'y'),
  })
}

function toolChangeToDTO(t: ToolChangePosition): ToolChangeDTO {
  return {
    ...optionalQuantityDTO('z', t.z),
    ...optionalQuantityDTO('x', t.x),
    ...optionalQuantityDTO('y', t.y),
  } as ToolChangeDTO
}

/**
 * Hardening DF172 R2: the tool setter spot, machine coordinates (lengths in `[−travel, 0]`)
 * (docs/modes/run-tool-setter-outline.md#model).
 */
export interface ToolSetterSpot {
  readonly x: Quantity
  readonly y: Quantity
}

function checkToolSetter(c: InvariantChecker, t: ToolSetterSpot, travel: Axes<Quantity>) {
  for (const axis of ['x', 'y'] as const) {
    const path = ['toolSetter', axis]
    if (!checkKind(c, path, t[axis], 'length')) continue
    const v = t[axis].canonical
    const min = -travel[axis].canonical
    c.check(
      v <= 1e-9 && v >= min - 1e-9,
      path,
      'machineCoordinate',
      `must be a machine coordinate within the ${axis.toUpperCase()} travel, from ${min} to 0 mm`,
      { min, max: 0, actual: v },
    )
  }
}

function toolSetterFromDTO(dto: ToolSetterDTO): AppResult<ToolSetterSpot> {
  return collectFields({
    x: quantityFromDTO(dto.x, 'toolSetter', 'x'),
    y: quantityFromDTO(dto.y, 'toolSetter', 'y'),
  })
}

export interface MachineProps {
  readonly name: string
  readonly notes: Option<string>
  readonly controller: 'grbl'
  readonly travel: Axes<Quantity>
  readonly maxFeedRate: Axes<Quantity>
  /** Scalar quantities in mm/s² (acceleration is not a v0.1 quantity kind). */
  readonly acceleration: Option<Axes<Quantity>>
  /** GRBL `$11` (length); None = the virtual machine's default. */
  readonly junctionDeviation: Option<Quantity>
  /** GRBL `$12` (length); None = the virtual machine's default. */
  readonly arcTolerance: Option<Quantity>
  /** GRBL `$100–$102`: scalar quantities in steps/mm. */
  readonly stepsPerMm: Option<Axes<Quantity>>
  readonly spindle: Spindle
  readonly programUnits: 'mm' | 'in'
  readonly toolChanger: 'none'
  /** Feeds-and-speeds rigidity preset; None = lowest (`extrusion`). */
  readonly rigidity: Option<Rigidity>
  /** PW11: the passes' default feeds level; None = `normal`. */
  readonly feedsLevel: Option<FeedsLevel>
  /** XY homing corner (`$23`); None = `backRight` (GRBL default). */
  readonly homingCorner: Option<HomingCorner>
  /** Homing pull-off (`$27`, length); None = 1 mm. */
  readonly pullOff: Option<Quantity>
  /** Soft limits (`$20`); None = on. */
  readonly softLimits: Option<boolean>
  /**
   * Spindle nose (where stickout is measured) to the table top with Z homed (length); None =
   * the Z headroom check is skipped (docs/architecture/grbl.md#z-headroom-hardening-df68).
   */
  readonly noseToTable: Option<Quantity>
  /** Spoilboard thickness on the table (length, ≥ 0); None = unknown (Z headroom partly checked). */
  readonly spoilboardThickness: Option<Quantity>
  /**
   * Largest extent of the Z touch plate (length); None = unknown, the touch-off spot then leaves
   * room for the tool only (docs/modes/z-reference.md#touch-off-spot, hardening DF69).
   */
  readonly probePlateSize: Option<Quantity>
  /**
   * Z touch plate thickness (length); None = no plate set, Run offers no "Probe Z"
   * (docs/modes/run-machine.md#probing-and-re-zero-m4, hardening M4).
   */
  readonly probePlateThickness: Option<Quantity>
  /** v0.5 RV4: the probe kind, plate walls, feeds; None = a Z plate with the defaults. */
  readonly probe: Option<ProbeSettings>
  /**
   * Collet nut and spindle body; None = the tool is checked as a cylinder up to infinity (WH-F)
   * (docs/modes/tool-holder.md#model, hardening DF132).
   */
  readonly holder: Option<Holder>
  /** v0.5 RV7: the marked work area; None = the travel only. */
  readonly workArea: Option<WorkArea>
  /** v0.5 RV7: kept inside every marked side (length ≥ 0); None = 2 mm. */
  readonly workAreaMargin: Option<Quantity>
  /** Hardening DF169: where tool changes wait (G53); None = the top of the Z travel. */
  readonly toolChange: Option<ToolChangePosition>
  /** Hardening DF172 R2: the tool setter spot (machine X/Y); None = no setter, no setter flows. */
  readonly toolSetter: Option<ToolSetterSpot>
  /**
   * Hardening DF198 BH1: the bed's bolt hole pattern (placement frame); None = no pattern, every
   * bed-hole flow hidden (docs/modes/bed-hole-pattern.md#machine-field-bed).
   */
  readonly bed: Option<Bed>
  /** DF234 LZ2: the laser head beside the spindle; None = no laser. */
  readonly laser: Option<Laser>
  /**
   * DF1051: the planner blocks and RX size the controller's `$I` `[OPT:]` reported. Bookkeeping,
   * not a value: never in `toDTO`/`fromDTO` (so not in the library's values, the "library changed"
   * compare or the machine key); a plan's copy takes it from its snapshot record
   * (`Snapshot.controllerBuild`). Only the time estimate reads it (`machinePlanner`); absent/None =
   * GRBL's 15 and 128. Doc: docs/architecture/library.md#controller-build-df1051
   */
  readonly controllerBuild?: Option<ControllerBuild>
}

function checkAxes(c: InvariantChecker, field: string, a: Axes<Quantity>, kind: QuantityKind) {
  for (const axis of AXES) checkPositive(c, [field, axis], a[axis], kind)
}

/** DF1051: a whole number in `[min, max]` (the `[OPT:]` build values). */
function checkCount(c: InvariantChecker, path: string[], v: number, min: number, max: number) {
  c.check(
    Number.isInteger(v) && v >= min && v <= max,
    path,
    'range',
    `must be a whole number from ${min} to ${max}`,
    { min, max, actual: v },
  )
}

/** `$30`/`$31` as set for the controller: positive max, min ≥ 0 and below the controller's max. */
function checkControllerRange(c: InvariantChecker, spindle: Spindle) {
  const max = spindle.controllerMaxSpeed
  if (max.isSome())
    checkPositive(c, ['spindle', 'controllerMaxSpeed'], max.unwrap(), 'spindleSpeed')
  if (spindle.controllerMinSpeed.isNone()) return
  const min = spindle.controllerMinSpeed.unwrap()
  const path = ['spindle', 'controllerMinSpeed']
  if (!checkKind(c, path, min, 'spindleSpeed')) return
  const nonNegative = min.exact.compare(Rational.ZERO) >= 0
  c.check(nonNegative, path, 'nonNegative', 'must be 0 or more', { actual: min.canonical })
  const top = max.unwrapOr(spindle.maxSpeed)
  if (nonNegative && top.kind === 'spindleSpeed' && top.canonical > 0)
    c.check(
      lessThan(min, top),
      path,
      'lessThanMaxSpeed',
      'must be less than the controller maximum speed',
      { max: top.canonical, actual: min.canonical },
    )
}

export class Machine implements MachineProps {
  readonly kind = 'machine'

  private constructor(
    readonly name: string,
    readonly notes: Option<string>,
    readonly controller: 'grbl',
    readonly travel: Axes<Quantity>,
    readonly maxFeedRate: Axes<Quantity>,
    readonly acceleration: Option<Axes<Quantity>>,
    readonly junctionDeviation: Option<Quantity>,
    readonly arcTolerance: Option<Quantity>,
    readonly stepsPerMm: Option<Axes<Quantity>>,
    readonly spindle: Spindle,
    readonly programUnits: 'mm' | 'in',
    readonly toolChanger: 'none',
    readonly rigidity: Option<Rigidity>,
    readonly feedsLevel: Option<FeedsLevel>,
    readonly homingCorner: Option<HomingCorner>,
    readonly pullOff: Option<Quantity>,
    readonly softLimits: Option<boolean>,
    readonly noseToTable: Option<Quantity>,
    readonly spoilboardThickness: Option<Quantity>,
    readonly probePlateSize: Option<Quantity>,
    readonly probePlateThickness: Option<Quantity>,
    readonly probe: Option<ProbeSettings>,
    readonly holder: Option<Holder>,
    readonly workArea: Option<WorkArea>,
    readonly workAreaMargin: Option<Quantity>,
    readonly toolChange: Option<ToolChangePosition>,
    readonly toolSetter: Option<ToolSetterSpot>,
    readonly bed: Option<Bed>,
    readonly laser: Option<Laser>,
    readonly controllerBuild: Option<ControllerBuild>,
  ) {
    invariants('Machine', (c) => {
      checkNameAndNotes(c, name, notes)
      checkAxes(c, 'travel', travel, 'length')
      checkAxes(c, 'maxFeedRate', maxFeedRate, 'feedRate')
      if (acceleration.isSome()) checkAxes(c, 'acceleration', acceleration.unwrap(), 'scalar')
      if (junctionDeviation.isSome())
        checkPositive(c, ['junctionDeviation'], junctionDeviation.unwrap(), 'length')
      if (arcTolerance.isSome()) checkPositive(c, ['arcTolerance'], arcTolerance.unwrap(), 'length')
      if (stepsPerMm.isSome()) checkAxes(c, 'stepsPerMm', stepsPerMm.unwrap(), 'scalar')
      if (controllerBuild.isSome()) {
        const { blocks, rxBytes } = controllerBuild.unwrap()
        if (blocks !== undefined)
          checkCount(
            c,
            ['controllerBuild', 'blocks'],
            blocks,
            PLANNER_BLOCKS_MIN,
            PLANNER_BLOCKS_MAX,
          )
        if (rxBytes !== undefined)
          checkCount(c, ['controllerBuild', 'rxBytes'], rxBytes, RX_BUFFER_MIN, RX_BUFFER_MAX)
      }
      checkPositive(c, ['spindle', 'maxSpeed'], spindle.maxSpeed, 'spindleSpeed')
      if (spindle.minSpeed.isSome()) {
        const min = spindle.minSpeed.unwrap()
        const path = ['spindle', 'minSpeed']
        if (checkKind(c, path, min, 'spindleSpeed')) {
          const nonNegative = min.exact.compare(Rational.ZERO) >= 0
          c.check(nonNegative, path, 'nonNegative', 'must be 0 or more', { actual: min.canonical })
          if (nonNegative && spindle.maxSpeed.kind === 'spindleSpeed')
            c.check(
              lessThan(min, spindle.maxSpeed),
              path,
              'lessThanMaxSpeed',
              'must be less than the maximum speed',
              { max: spindle.maxSpeed.canonical, actual: min.canonical },
            )
        }
      }
      checkControllerRange(c, spindle)
      if (pullOff.isSome()) checkPositive(c, ['pullOff'], pullOff.unwrap(), 'length')
      if (spindle.power.isSome())
        checkPositive(c, ['spindle', 'power'], spindle.power.unwrap(), 'power')
      if (probePlateThickness.isSome())
        checkPositive(c, ['probePlateThickness'], probePlateThickness.unwrap(), 'length')
      if (noseToTable.isSome()) checkPositive(c, ['noseToTable'], noseToTable.unwrap(), 'length')
      if (probePlateSize.isSome())
        checkPositive(c, ['probePlateSize'], probePlateSize.unwrap(), 'length')
      if (probe.isSome()) checkProbe(c, probe.unwrap())
      if (holder.isSome()) checkHolder(c, ['holder'], holder.unwrap())
      if (workArea.isSome()) checkWorkArea(c, workArea.unwrap())
      if (toolChange.isSome()) checkToolChange(c, toolChange.unwrap(), travel)
      if (toolSetter.isSome()) checkToolSetter(c, toolSetter.unwrap(), travel)
      if (bed.isSome()) checkBed(c, ['bed'], bed.unwrap())
      if (laser.isSome()) checkLaser(c, ['laser'], laser.unwrap())
      if (workAreaMargin.isSome()) {
        const margin = workAreaMargin.unwrap()
        if (checkKind(c, ['workAreaMargin'], margin, 'length'))
          c.check(
            margin.exact.compare(Rational.ZERO) >= 0,
            ['workAreaMargin'],
            'nonNegative',
            'must be 0 or more',
            { actual: margin.canonical },
          )
      }
      if (spoilboardThickness.isSome()) {
        const board = spoilboardThickness.unwrap()
        const path = ['spoilboardThickness']
        if (checkKind(c, path, board, 'length')) {
          const nonNegative = board.exact.compare(Rational.ZERO) >= 0
          c.check(nonNegative, path, 'nonNegative', 'must be 0 or more', {
            actual: board.canonical,
          })
          const nose = noseToTable.isSome() ? noseToTable.unwrap() : undefined
          if (nonNegative && nose !== undefined && nose.kind === 'length')
            c.check(
              lessThan(board, nose),
              path,
              'lessThanNoseToTable',
              'must be less than the spindle nose to table distance',
              { max: nose.canonical, actual: board.canonical },
            )
        }
      }
    })
    Object.freeze(travel)
    Object.freeze(maxFeedRate)
    if (acceleration.isSome()) Object.freeze(acceleration.unwrap())
    if (stepsPerMm.isSome()) Object.freeze(stepsPerMm.unwrap())
    if (holder.isSome()) Object.freeze(holder.unwrap())
    if (probe.isSome()) Object.freeze(probe.unwrap())
    if (workArea.isSome()) Object.freeze(workArea.unwrap())
    if (toolChange.isSome()) Object.freeze(toolChange.unwrap())
    if (toolSetter.isSome()) Object.freeze(toolSetter.unwrap())
    Object.freeze(spindle)
    Object.freeze(this)
  }

  static create(p: MachineProps): AppResult<Machine> {
    const copy = <T>(a: Axes<T>): Axes<T> => ({ x: a.x, y: a.y, z: a.z })
    return construct(
      'Machine',
      () =>
        new Machine(
          p.name,
          p.notes,
          p.controller,
          copy(p.travel),
          copy(p.maxFeedRate),
          p.acceleration.map(copy),
          p.junctionDeviation,
          p.arcTolerance,
          p.stepsPerMm.map(copy),
          { ...p.spindle },
          p.programUnits,
          p.toolChanger,
          p.rigidity,
          p.feedsLevel,
          p.homingCorner,
          p.pullOff,
          p.softLimits,
          p.noseToTable,
          p.spoilboardThickness,
          p.probePlateSize,
          p.probePlateThickness,
          p.probe.map((x) => ({ ...x })),
          p.holder.map((h) => ({ ...h })),
          p.workArea.map((a) => ({ ...a })),
          p.workAreaMargin,
          p.toolChange.map((t) => ({ ...t })),
          p.toolSetter.map((t) => ({ ...t })),
          p.bed.map(frozenBed),
          p.laser.map(frozenLaser),
          (p.controllerBuild ?? (None as Option<ControllerBuild>)).map((b) =>
            Object.freeze({ ...b }),
          ),
        ),
    )
  }

  /** Load shape-checked values (`parseWith(MachineValuesDtoSchema, …)` first). */
  static fromDTO(dto: MachineValuesDTO): AppResult<Machine> {
    return collectFields({
      travel: axesFromDTO(dto.travel, 'travel'),
      maxFeedRate: axesFromDTO(dto.maxFeedRate, 'maxFeedRate'),
      acceleration:
        dto.acceleration === undefined
          ? Ok(None)
          : axesFromDTO(dto.acceleration, 'acceleration').map((a) => Some(a)),
      junctionDeviation: optionalQuantityFromDTO(dto.junctionDeviation, 'junctionDeviation'),
      arcTolerance: optionalQuantityFromDTO(dto.arcTolerance, 'arcTolerance'),
      stepsPerMm:
        dto.stepsPerMm === undefined
          ? Ok(None)
          : axesFromDTO(dto.stepsPerMm, 'stepsPerMm').map((a) => Some(a)),
      maxSpeed: quantityFromDTO(dto.spindle.maxSpeed, 'spindle', 'maxSpeed'),
      minSpeed: optionalQuantityFromDTO(dto.spindle.minSpeed, 'spindle', 'minSpeed'),
      controllerMaxSpeed: optionalQuantityFromDTO(
        dto.spindle.controllerMaxSpeed,
        'spindle',
        'controllerMaxSpeed',
      ),
      controllerMinSpeed: optionalQuantityFromDTO(
        dto.spindle.controllerMinSpeed,
        'spindle',
        'controllerMinSpeed',
      ),
      power: optionalQuantityFromDTO(dto.spindle.power, 'spindle', 'power'),
      pullOff: optionalQuantityFromDTO(dto.pullOff, 'pullOff'),
      noseToTable: optionalQuantityFromDTO(dto.noseToTable, 'noseToTable'),
      spoilboardThickness: optionalQuantityFromDTO(dto.spoilboardThickness, 'spoilboardThickness'),
      probePlateSize: optionalQuantityFromDTO(dto.probePlateSize, 'probePlateSize'),
      probePlateThickness: optionalQuantityFromDTO(dto.probePlateThickness, 'probePlateThickness'),
      probe: dto.probe === undefined ? Ok(None) : probeFromDTO(dto.probe).map((p) => Some(p)),
      holder:
        dto.holder === undefined
          ? Ok(None)
          : holderFromDTO(dto.holder, 'holder').map((h) => Some(h)),
      workArea:
        dto.workArea === undefined ? Ok(None) : workAreaFromDTO(dto.workArea).map((a) => Some(a)),
      workAreaMargin: optionalQuantityFromDTO(dto.workAreaMargin, 'workAreaMargin'),
      toolChange:
        dto.toolChange === undefined
          ? Ok(None)
          : toolChangeFromDTO(dto.toolChange).map((t) => Some(t)),
      toolSetter:
        dto.toolSetter === undefined
          ? Ok(None)
          : toolSetterFromDTO(dto.toolSetter).map((t) => Some(t)),
      bed: dto.bed === undefined ? Ok(None) : bedFromDTO(dto.bed, 'bed').map((b) => Some(b)),
      laser:
        dto.laser === undefined ? Ok(None) : laserFromDTO(dto.laser, 'laser').map((l) => Some(l)),
    }).andThen((q) =>
      Machine.create({
        name: dto.name,
        notes: toOption(dto.notes),
        controller: dto.controller,
        travel: q.travel,
        maxFeedRate: q.maxFeedRate,
        acceleration: q.acceleration,
        junctionDeviation: q.junctionDeviation,
        arcTolerance: q.arcTolerance,
        stepsPerMm: q.stepsPerMm,
        spindle: {
          control: dto.spindle.control,
          maxSpeed: q.maxSpeed,
          minSpeed: q.minSpeed,
          controllerMaxSpeed: q.controllerMaxSpeed,
          controllerMinSpeed: q.controllerMinSpeed,
          power: q.power,
        },
        programUnits: dto.programUnits,
        toolChanger: dto.toolChanger,
        rigidity: toOption(dto.rigidity),
        feedsLevel: toOption(dto.feedsLevel),
        homingCorner: toOption(dto.homingCorner),
        pullOff: q.pullOff,
        softLimits: toOption(dto.softLimits),
        noseToTable: q.noseToTable,
        spoilboardThickness: q.spoilboardThickness,
        probePlateSize: q.probePlateSize,
        probePlateThickness: q.probePlateThickness,
        probe: q.probe,
        holder: q.holder,
        workArea: q.workArea,
        workAreaMargin: q.workAreaMargin,
        toolChange: q.toolChange,
        toolSetter: q.toolSetter,
        bed: q.bed,
        laser: q.laser,
      }),
    )
  }

  with(patch: Partial<MachineProps>): AppResult<Machine> {
    return Machine.create({ ...this.props(), ...patch })
  }

  toDTO(): MachineValuesDTO {
    // Quantity kinds are model invariants, so the kind-specific DTO type holds.
    return {
      kind: 'machine',
      name: this.name,
      ...optionalField('notes', this.notes),
      controller: this.controller,
      travel: axesToDTO(this.travel),
      maxFeedRate: axesToDTO(this.maxFeedRate),
      ...optionalField('acceleration', this.acceleration.map(axesToDTO)),
      ...optionalQuantityDTO('junctionDeviation', this.junctionDeviation),
      ...optionalQuantityDTO('arcTolerance', this.arcTolerance),
      ...optionalField('stepsPerMm', this.stepsPerMm.map(axesToDTO)),
      spindle: {
        control: this.spindle.control,
        maxSpeed: this.spindle.maxSpeed.toDTO(),
        ...optionalQuantityDTO('minSpeed', this.spindle.minSpeed),
        ...optionalQuantityDTO('controllerMaxSpeed', this.spindle.controllerMaxSpeed),
        ...optionalQuantityDTO('controllerMinSpeed', this.spindle.controllerMinSpeed),
        ...optionalQuantityDTO('power', this.spindle.power),
      },
      programUnits: this.programUnits,
      toolChanger: this.toolChanger,
      ...optionalField('rigidity', this.rigidity),
      ...optionalField('feedsLevel', this.feedsLevel),
      ...optionalField('homingCorner', this.homingCorner),
      ...optionalQuantityDTO('pullOff', this.pullOff),
      ...optionalField('softLimits', this.softLimits),
      ...optionalQuantityDTO('noseToTable', this.noseToTable),
      ...optionalQuantityDTO('spoilboardThickness', this.spoilboardThickness),
      ...optionalQuantityDTO('probePlateSize', this.probePlateSize),
      ...optionalQuantityDTO('probePlateThickness', this.probePlateThickness),
      ...optionalField('probe', this.probe.map(probeToDTO)),
      ...optionalField('holder', this.holder.map(holderToDTO)),
      ...optionalField('workArea', this.workArea.map(workAreaToDTO)),
      ...optionalQuantityDTO('workAreaMargin', this.workAreaMargin),
      ...optionalField('toolChange', this.toolChange.map(toolChangeToDTO)),
      ...optionalField(
        'toolSetter',
        this.toolSetter.map((t) => ({ x: t.x.toDTO(), y: t.y.toDTO() })),
      ),
      ...optionalField('bed', this.bed.map(bedToDTO)),
      ...optionalField('laser', this.laser.map(laserToDTO)),
    } as MachineValuesDTO
  }

  /**
   * v0.5 RV7: the usable length of an axis (mm): the travel, less each marked work area side and
   * the margin (docs/modes/run.md#work-area-rv7); the travel without marks. Hardening DF171: the
   * side at the homing switch (X+ / Y+ unless the homing corner is left / front; Z+ always) is
   * the travel's end, whatever is marked there (work-area.ts `workAreaBounds`).
   */
  usableTravel(axis: 'x' | 'y' | 'z'): number {
    const [lo, hi] = this.usableRange(axis)
    return Math.max(0, hi - lo)
  }

  /**
   * Hardening DF198: the usable stretch of an axis (`usableTravel`) as `[lo, hi]` mm measured from
   * the travel's min (left, front, bottom) end, `[0, travel]` without marks. Plan assumes the
   * default `[−travel, 0]` frame, as `usableTravel` (docs/modes/stock-placement.md#model).
   */
  usableRange(axis: 'x' | 'y' | 'z'): [number, number] {
    const travel = this.travel[axis].canonical
    const side = this.workArea.isSome() ? this.workArea.unwrap()[axis] : undefined
    if (side === undefined) return [0, travel]
    const margin = this.workAreaMargin.mapOr(DEFAULT_WORK_AREA_MARGIN, (q) => q.canonical)
    const corner = this.homingCorner.unwrapOr('backRight')
    const homesMinus =
      (axis === 'x' && corner.endsWith('Left')) || (axis === 'y' && corner.startsWith('front'))
    const lo = homesMinus
      ? -travel
      : Math.max(
          -travel,
          side.min.mapOr(-Infinity, (q) => q.canonical + margin),
        )
    const hi = homesMinus
      ? Math.min(
          0,
          side.max.mapOr(Infinity, (q) => q.canonical - margin),
        )
      : 0
    return [lo + travel, hi + travel]
  }

  /**
   * Hardening DF169: where a tool change waits (machine coordinates, mm): the set Z, else the top
   * of the Z travel (−pull-off, where `$H` leaves Z); X Y only when set
   * (docs/architecture/grbl.md#tool-change-position-hardening-df166). A Z max work-area mark is
   * the homing switch's side and bounds nothing (DF171).
   */
  toolChangeAt(): ToolChangeAt {
    const t = this.toolChange.isSome() ? this.toolChange.unwrap() : undefined
    const set = t?.z.isSome() === true ? t.z.unwrap().canonical : undefined
    const top = -this.pullOff.mapOr(1, (q) => q.canonical)
    const z = set ?? Math.max(-this.travel.z.canonical, top)
    if (t === undefined || t.x.isNone() || t.y.isNone()) return { z }
    return { z, xy: [t.x.unwrap().canonical, t.y.unwrap().canonical] }
  }

  /** Hardening DF172 R2: the tool setter spot (machine X/Y, mm), undefined when unset. */
  toolSetterAt(): readonly [number, number] | undefined {
    if (this.toolSetter.isNone()) return undefined
    const t = this.toolSetter.unwrap()
    return [t.x.canonical, t.y.canonical]
  }

  /** Hardening DF198 BH1: the bed's holes with their labels (mm, placement frame); none unset. */
  bedHoles(): BedHole[] {
    return bedHoles(this.bed)
  }

  private props(): MachineProps {
    return { ...this }
  }
}

function axesFromDTO(a: Axes<QuantityDTO>, field: string): AppResult<Axes<Quantity>> {
  return collectFields({
    x: quantityFromDTO(a.x, field, 'x'),
    y: quantityFromDTO(a.y, field, 'y'),
    z: quantityFromDTO(a.z, field, 'z'),
  })
}

const axesToDTO = (a: Axes<Quantity>): Axes<QuantityDTO> => ({
  x: a.x.toDTO(),
  y: a.y.toDTO(),
  z: a.z.toDTO(),
})
