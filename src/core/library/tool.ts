/**
 * Tool (ISO 13399 symbols) with per-type invariants, and its feeds-and-speeds presets.
 * Doc: docs/architecture/library.md#tool
 *
 * Machine limits and the calculator (task 2.12) are not here: plan mode checks them.
 */
import { construct, invariants } from '../../shared/model'
import { collect, fail, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import {
  checkKind,
  checkNameAndNotes,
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
import { checkHolder, holderFromDTO, holderToDTO, type Holder } from './holder'
import {
  CHAMFER_MILL_ANGLE,
  COATING_MAX,
  PRESET_NAME_MAX,
  TAPER_ANGLE,
  type BrushWire,
  type CuttingPresetDTO,
  type ToolMaterial,
  type ToolType,
  type ToolValuesDTO,
} from './tool.dto'

export interface CuttingPresetProps {
  readonly name: string
  /** None = any material. */
  readonly materialClass: Option<MaterialClass>
  readonly spindleSpeed: Quantity
  readonly feedRate: Quantity
  readonly plungeRate: Quantity
  readonly stepdown: Option<Quantity>
  readonly stepover: Option<Quantity>
  /** Follows the calculator (library.md#recommended-presets); needs a material class. */
  readonly recommended?: boolean
}

/** One feeds-and-speeds preset; rules that need the tool (stepover ≤ DC, unique name) are Tool's. */
export class CuttingPreset implements CuttingPresetProps {
  private constructor(
    readonly name: string,
    readonly materialClass: Option<MaterialClass>,
    readonly spindleSpeed: Quantity,
    readonly feedRate: Quantity,
    readonly plungeRate: Quantity,
    readonly stepdown: Option<Quantity>,
    readonly stepover: Option<Quantity>,
    readonly recommended: boolean,
  ) {
    invariants('CuttingPreset', (c) => {
      checkText(c, ['name'], name, 1, PRESET_NAME_MAX)
      checkPositive(c, ['spindleSpeed'], spindleSpeed, 'spindleSpeed')
      checkPositive(c, ['feedRate'], feedRate, 'feedRate')
      checkPositive(c, ['plungeRate'], plungeRate, 'feedRate')
      if (stepdown.isSome()) checkPositive(c, ['stepdown'], stepdown.unwrap(), 'length')
      if (stepover.isSome()) checkPositive(c, ['stepover'], stepover.unwrap(), 'length')
      c.check(
        !recommended || materialClass.isSome(),
        ['recommended'],
        'recommendedNeedsClass',
        'needs a material class to follow the calculator',
      )
    })
    Object.freeze(this)
  }

  static create(p: CuttingPresetProps): AppResult<CuttingPreset> {
    return construct(
      'CuttingPreset',
      () =>
        new CuttingPreset(
          p.name,
          p.materialClass,
          p.spindleSpeed,
          p.feedRate,
          p.plungeRate,
          p.stepdown,
          p.stepover,
          p.recommended ?? false,
        ),
    )
  }

  static fromDTO(dto: CuttingPresetDTO): AppResult<CuttingPreset> {
    return collectFields({
      spindleSpeed: quantityFromDTO(dto.spindleSpeed, 'spindleSpeed'),
      feedRate: quantityFromDTO(dto.feedRate, 'feedRate'),
      plungeRate: quantityFromDTO(dto.plungeRate, 'plungeRate'),
      stepdown: optionalQuantityFromDTO(dto.stepdown, 'stepdown'),
      stepover: optionalQuantityFromDTO(dto.stepover, 'stepover'),
    }).andThen((q) =>
      CuttingPreset.create({
        name: dto.name,
        materialClass: toOption(dto.materialClass),
        recommended: dto.recommended === true,
        ...q,
      }),
    )
  }

  toDTO(): CuttingPresetDTO {
    return {
      name: this.name,
      ...optionalField('materialClass', this.materialClass),
      spindleSpeed: this.spindleSpeed.toDTO(),
      feedRate: this.feedRate.toDTO(),
      plungeRate: this.plungeRate.toDTO(),
      ...optionalQuantityDTO('stepdown', this.stepdown),
      ...optionalQuantityDTO('stepover', this.stepover),
      ...(this.recommended ? { recommended: true } : {}),
    } as CuttingPresetDTO // quantity kinds are model invariants
  }
}

export interface ToolProps {
  readonly name: string
  readonly notes: Option<string>
  readonly type: ToolType
  readonly diameter: Quantity
  /** Bull nose only; flat (0) and ball (DC/2) are derived – see `effectiveCornerRadius`. */
  readonly cornerRadius: Option<Quantity>
  readonly fluteLength: Quantity
  readonly overallLength: Quantity
  /** The max stickout (DF945): the farthest out it may go; stored under its old name. */
  readonly stickout: Option<Quantity>
  /** The farthest in it can go; None = computed (`stickoutRange`). */
  readonly minStickout: Option<Quantity>
  readonly shankDiameter: Option<Quantity>
  /** 1 for a brush, which has none: neither given nor stored there. */
  readonly fluteCount: Quantity
  /** Drill only. */
  readonly pointAngle: Option<Quantity>
  /** Chamfer mill only (required): included angle, 10°–150°. */
  readonly angle: Option<Quantity>
  /**
   * Chamfer mill: smallest cutting diameter, 0 ≤ tip < DC; None = pointed (0). Tapered ball end
   * mill (required): the ball Ø, 0 < tip < DC.
   */
  readonly tipDiameter: Option<Quantity>
  /** Tapered ball end mill only (required): angle of one side to the axis, 0.5°–30°. */
  readonly taperAngle: Option<Quantity>
  readonly toolMaterial: Option<ToolMaterial>
  readonly coating: Option<string>
  /**
   * The tool's own collet nut and spindle body (an extension or a reducing holder); None = the
   * machine's holder (`resolveHolder`, docs/modes/tool-holder.md#model, hardening DF132 H6).
   */
  readonly holder: Option<Holder>
  readonly presets: readonly CuttingPreset[]
  /**
   * DF860: hard ceilings of every feed and plunge with this tool (mm/min); None = no cap of its
   * own. Doc: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860
   */
  readonly maxFeedRate: Option<Quantity>
  readonly maxPlungeRate: Option<Quantity>
  /** Brush only (docs/architecture/library.md#brush): the maker's speed limit, None = unknown. */
  readonly maxSpeed: Option<Quantity>
  readonly wire: Option<BrushWire>
  readonly wireDiameter: Option<Quantity>
}

/** The props `Tool.create` takes as None when left out. */
type LateProps =
  'minStickout' | 'maxFeedRate' | 'maxPlungeRate' | 'maxSpeed' | 'wire' | 'wireDiameter'

const TWO = Rational.int(2n)

/** NOF: every type but a brush needs one; a brush has none and counts as 1 (library.md#brush). */
function fluteCountFromDTO(dto: ToolValuesDTO): AppResult<Quantity> {
  const { fluteCount, type } = dto
  if (type !== 'brush' && fluteCount !== undefined) return quantityFromDTO(fluteCount, 'fluteCount')
  if (type === 'brush' && fluteCount === undefined)
    return Quantity.parse('1', { kind: 'scalar', defaultUnit: '1' })
  return fail('model.invariant', 'Tool: invalid flute count', {
    where: 'Tool',
    issues: [
      type === 'brush'
        ? { path: ['fluteCount'], rule: 'notAllowed', message: 'a brush has no flutes' }
        : { path: ['fluteCount'], rule: 'required', message: 'is required (a brush has none)' },
    ],
  })
}

/** A tapered ball end mill's cone, measured up from the tip (mm). */
export interface TaperHeights {
  /** h_t = r (1 − sin θ): where the cone meets the ball, tangent. */
  readonly tangent: number
  /** The cone's radius there, r cos θ. */
  readonly tangentRadius: number
  /** h_D = h_t + (DC/2 − r cos θ) / tan θ: where the cone reaches the large end Ø DC. */
  readonly largeEnd: number
}

/**
 * The cone heights of a ball of Ø `tipDiameter` under a cone of `taperAngle` degrees per side,
 * tangent to it, widening to Ø `diameter` (docs/modes/tapered-ball-nose.md#the-tool).
 */
export function taperHeights(
  tipDiameter: number,
  taperAngle: number,
  diameter: number,
): TaperHeights {
  const r = tipDiameter / 2
  const theta = (taperAngle * Math.PI) / 180
  const tangent = r * (1 - Math.sin(theta))
  const tangentRadius = r * Math.cos(theta)
  return {
    tangent,
    tangentRadius,
    largeEnd: tangent + (diameter / 2 - tangentRadius) / Math.tan(theta),
  }
}

/**
 * The width of a straight groove a tapered ball end mill cuts `depth` mm deep in one pass
 * (docs/modes/tapered-ball-nose.md#the-tool): the ball alone 2 √(d (2r − d)) up to the tangent
 * height h_t, then 2 r / cos θ + 2 (d − r) tan θ, capped at the large end Ø `diameter`. The same
 * number is the F11 effective diameter (docs/architecture/feeds-speeds.md#tapered-ball-end-mills-hardening-df124).
 */
export function taperedGrooveWidth(
  tipDiameter: number,
  taperAngle: number,
  diameter: number,
  depth: number,
): number {
  if (!(depth > 0)) return 0
  const r = tipDiameter / 2
  const theta = (taperAngle * Math.PI) / 180
  const { tangent } = taperHeights(tipDiameter, taperAngle, diameter)
  const w =
    depth <= tangent
      ? 2 * Math.sqrt(depth * (2 * r - depth))
      : (2 * r) / Math.cos(theta) + 2 * (depth - r) * Math.tan(theta)
  return Math.min(diameter, w)
}

export class Tool implements ToolProps {
  readonly kind = 'tool'

  private constructor(
    readonly name: string,
    readonly notes: Option<string>,
    readonly type: ToolType,
    readonly diameter: Quantity,
    readonly cornerRadius: Option<Quantity>,
    readonly fluteLength: Quantity,
    readonly overallLength: Quantity,
    readonly stickout: Option<Quantity>,
    readonly minStickout: Option<Quantity>,
    readonly shankDiameter: Option<Quantity>,
    readonly fluteCount: Quantity,
    readonly pointAngle: Option<Quantity>,
    readonly angle: Option<Quantity>,
    readonly tipDiameter: Option<Quantity>,
    readonly taperAngle: Option<Quantity>,
    readonly toolMaterial: Option<ToolMaterial>,
    readonly coating: Option<string>,
    readonly holder: Option<Holder>,
    readonly presets: readonly CuttingPreset[],
    readonly maxFeedRate: Option<Quantity>,
    readonly maxPlungeRate: Option<Quantity>,
    readonly maxSpeed: Option<Quantity>,
    readonly wire: Option<BrushWire>,
    readonly wireDiameter: Option<Quantity>,
  ) {
    invariants('Tool', (c) => {
      checkNameAndNotes(c, name, notes)
      checkPositive(c, ['diameter'], diameter, 'length')
      if (type === 'bullNoseEndMill') {
        c.check(cornerRadius.isSome(), ['cornerRadius'], 'required', 'is required for a bull nose')
        if (
          cornerRadius.isSome() &&
          checkKind(c, ['cornerRadius'], cornerRadius.unwrap(), 'length')
        ) {
          const re = cornerRadius.unwrap()
          c.check(
            re.exact.compare(Rational.ZERO) > 0 && re.exact.mul(TWO).compare(diameter.exact) < 0,
            ['cornerRadius'],
            'range',
            'must be greater than 0 and less than half the diameter',
            { min: 0, max: diameter.canonical / 2, actual: re.canonical },
          )
        }
      } else if (type === 'cornerRoundingMill') {
        // EB6: the concave radius it forms; the pilot (tip) and the radius fit within DC
        c.check(
          cornerRadius.isSome(),
          ['cornerRadius'],
          'required',
          'is required for a corner rounding end mill (the radius it forms)',
        )
        if (
          cornerRadius.isSome() &&
          checkKind(c, ['cornerRadius'], cornerRadius.unwrap(), 'length')
        ) {
          const r = cornerRadius.unwrap()
          const dt = tipDiameter.mapOr(Rational.ZERO, (q) => q.exact)
          c.check(
            r.exact.compare(Rational.ZERO) > 0 &&
              (diameter.kind !== 'length' || dt.add(r.exact.mul(TWO)).compare(diameter.exact) <= 0),
            ['cornerRadius'],
            'range',
            'must be greater than 0 and at most (diameter − tip diameter) / 2',
            {
              min: 0,
              max: (diameter.canonical - tipDiameter.mapOr(0, (q) => q.canonical)) / 2,
              actual: r.canonical,
            },
          )
        }
      } else {
        c.check(
          cornerRadius.isNone(),
          ['cornerRadius'],
          'notAllowed',
          'is only stored for a bull nose end mill (flat = 0, ball = diameter/2) or a corner rounding end mill',
        )
      }
      checkPositive(c, ['fluteLength'], fluteLength, 'length')
      checkPositive(c, ['overallLength'], overallLength, 'length')
      if (stickout.isSome()) checkPositive(c, ['maxStickout'], stickout.unwrap(), 'length')
      if (minStickout.isSome()) checkPositive(c, ['minStickout'], minStickout.unwrap(), 'length')
      if (shankDiameter.isSome())
        checkPositive(c, ['shankDiameter'], shankDiameter.unwrap(), 'length')
      if (checkKind(c, ['fluteCount'], fluteCount, 'scalar')) {
        c.check(
          fluteCount.exact.den === 1n && fluteCount.exact.num >= 1n,
          ['fluteCount'],
          'integer',
          'must be a whole number of at least 1',
          { min: 1, actual: fluteCount.canonical },
        )
      }
      if (type === 'drill') {
        c.check(pointAngle.isSome(), ['pointAngle'], 'required', 'is required for a drill')
        if (pointAngle.isSome() && checkKind(c, ['pointAngle'], pointAngle.unwrap(), 'angle')) {
          const sig = pointAngle.unwrap().canonical
          c.check(sig > 0 && sig < 180, ['pointAngle'], 'range', 'must be between 0° and 180°', {
            min: 0,
            max: 180,
            actual: sig,
          })
        }
      } else {
        c.check(pointAngle.isNone(), ['pointAngle'], 'notAllowed', 'is only stored for a drill')
      }
      if (type === 'chamferMill') {
        c.check(angle.isSome(), ['angle'], 'required', 'is required for a chamfer mill')
        if (angle.isSome() && checkKind(c, ['angle'], angle.unwrap(), 'angle')) {
          const a = angle.unwrap().canonical
          const { min, max } = CHAMFER_MILL_ANGLE
          c.check(a >= min && a <= max, ['angle'], 'range', `must be between ${min}° and ${max}°`, {
            min,
            max,
            actual: a,
          })
        }
        if (tipDiameter.isSome() && checkKind(c, ['tipDiameter'], tipDiameter.unwrap(), 'length')) {
          const dt = tipDiameter.unwrap()
          c.check(
            dt.exact.compare(Rational.ZERO) >= 0 &&
              (diameter.kind !== 'length' || dt.exact.compare(diameter.exact) < 0),
            ['tipDiameter'],
            'range',
            'must be at least 0 and less than the diameter',
            { min: 0, max: diameter.canonical, actual: dt.canonical },
          )
        }
      } else {
        c.check(angle.isNone(), ['angle'], 'notAllowed', 'is only stored for a chamfer mill')
      }
      // EB6: a corner rounding end mill's pilot (the flat below the radius), ≥ 0
      if (
        type === 'cornerRoundingMill' &&
        tipDiameter.isSome() &&
        checkKind(c, ['tipDiameter'], tipDiameter.unwrap(), 'length')
      )
        c.check(
          tipDiameter.unwrap().exact.compare(Rational.ZERO) >= 0,
          ['tipDiameter'],
          'range',
          'must be at least 0',
          { min: 0, actual: tipDiameter.unwrap().canonical },
        )
      // docs/modes/tapered-ball-nose.md#tool-model: the ball Ø and the angle per side
      if (type === 'taperedBallEndMill') {
        c.check(
          tipDiameter.isSome(),
          ['tipDiameter'],
          'required',
          'is required for a tapered ball end mill (the ball Ø)',
        )
        if (tipDiameter.isSome() && checkKind(c, ['tipDiameter'], tipDiameter.unwrap(), 'length')) {
          const dt = tipDiameter.unwrap()
          c.check(
            dt.exact.compare(Rational.ZERO) > 0 &&
              (diameter.kind !== 'length' || dt.exact.compare(diameter.exact) < 0),
            ['tipDiameter'],
            'range',
            'must be greater than 0 and less than the diameter (the large end of the cone)',
            { min: 0, max: diameter.canonical, actual: dt.canonical },
          )
        }
        c.check(
          taperAngle.isSome(),
          ['taperAngle'],
          'required',
          'is required for a tapered ball end mill (the angle per side)',
        )
        if (taperAngle.isSome() && checkKind(c, ['taperAngle'], taperAngle.unwrap(), 'angle')) {
          const a = taperAngle.unwrap().canonical
          const { min, max } = TAPER_ANGLE
          c.check(
            a >= min && a <= max,
            ['taperAngle'],
            'range',
            `must be between ${min}° and ${max}° per side (half the included angle)`,
            { min, max, actual: a },
          )
        }
      } else {
        if (type !== 'chamferMill' && type !== 'cornerRoundingMill')
          c.check(
            tipDiameter.isNone(),
            ['tipDiameter'],
            'notAllowed',
            'is only stored for a chamfer mill, a tapered ball or a corner rounding end mill',
          )
        c.check(
          taperAngle.isNone(),
          ['taperAngle'],
          'notAllowed',
          'is only stored for a tapered ball end mill',
        )
      }
      if (coating.isSome()) checkText(c, ['coating'], coating.unwrap(), 0, COATING_MAX)
      if (holder.isSome()) checkHolder(c, ['holder'], holder.unwrap())
      if (maxFeedRate.isSome()) checkPositive(c, ['maxFeedRate'], maxFeedRate.unwrap(), 'feedRate')
      if (maxPlungeRate.isSome())
        checkPositive(c, ['maxPlungeRate'], maxPlungeRate.unwrap(), 'feedRate')

      // docs/architecture/library.md#brush
      if (type === 'brush') {
        c.check(presets.length === 0, ['presets'], 'notAllowed', 'a brush has no cutting presets')
        if (maxSpeed.isSome()) checkPositive(c, ['maxSpeed'], maxSpeed.unwrap(), 'spindleSpeed')
        if (
          wireDiameter.isSome() &&
          checkKind(c, ['wireDiameter'], wireDiameter.unwrap(), 'length') &&
          diameter.kind === 'length'
        )
          c.check(
            wireDiameter.unwrap().exact.compare(Rational.ZERO) > 0 &&
              lessThan(wireDiameter.unwrap(), diameter),
            ['wireDiameter'],
            'range',
            'must be greater than 0 and less than the brush diameter',
            { min: 0, max: diameter.canonical, actual: wireDiameter.unwrap().canonical },
          )
      } else
        for (const [field, value] of [
          ['maxSpeed', maxSpeed.isNone()],
          ['wire', wire.isNone()],
          ['wireDiameter', wireDiameter.isNone()],
        ] as const)
          c.check(value, [field], 'notAllowed', 'is only stored for a brush')

      // Cross-field rules (kinds compared only when both are lengths).
      const lengths = (...qs: Quantity[]) => qs.every((q) => q.kind === 'length')
      if (lengths(fluteLength, overallLength))
        c.check(
          lessThan(fluteLength, overallLength),
          ['overallLength'],
          'greaterThanFluteLength',
          'must be greater than the flute length',
          { min: fluteLength.canonical, actual: overallLength.canonical },
        )
      for (const [field, value] of [
        ['maxStickout', stickout],
        ['minStickout', minStickout],
      ] as const)
        if (value.isSome() && lengths(value.unwrap(), overallLength))
          c.check(
            lessThan(value.unwrap(), overallLength),
            [field],
            'lessThanOverallLength',
            'must be less than the overall length',
            { max: overallLength.canonical, actual: value.unwrap().canonical },
          )
      if (
        stickout.isSome() &&
        minStickout.isSome() &&
        lengths(stickout.unwrap(), minStickout.unwrap())
      )
        c.check(
          minStickout.unwrap().exact.compare(stickout.unwrap().exact) <= 0,
          ['minStickout'],
          'atMostMaxStickout',
          'must not exceed the max stickout',
          { max: stickout.unwrap().canonical, actual: minStickout.unwrap().canonical },
        )
      const seen = new Set<string>()
      presets.forEach((p, i) => {
        if (p.stepover.isSome() && lengths(diameter))
          c.check(
            p.stepover.unwrap().exact.compare(diameter.exact) <= 0,
            ['presets', i, 'stepover'],
            'atMostDiameter',
            'must not exceed the tool diameter',
            { max: diameter.canonical, actual: p.stepover.unwrap().canonical },
          )
        c.check(!seen.has(p.name), ['presets', i, 'name'], 'unique', 'is used by another preset', {
          actual: p.name,
        })
        seen.add(p.name)
      })
    })
    Object.freeze(presets)
    if (holder.isSome()) Object.freeze(holder.unwrap())
    Object.freeze(this)
  }

  static create(
    p: Omit<ToolProps, LateProps> & Partial<Pick<ToolProps, LateProps>>,
  ): AppResult<Tool> {
    return construct(
      'Tool',
      () =>
        new Tool(
          p.name,
          p.notes,
          p.type,
          p.diameter,
          p.cornerRadius,
          p.fluteLength,
          p.overallLength,
          p.stickout,
          p.minStickout ?? None,
          p.shankDiameter,
          p.fluteCount,
          p.pointAngle,
          p.angle,
          p.tipDiameter,
          p.taperAngle,
          p.toolMaterial,
          p.coating,
          p.holder.map((h) => ({ ...h })),
          [...p.presets],
          p.maxFeedRate ?? None,
          p.maxPlungeRate ?? None,
          p.maxSpeed ?? None,
          p.wire ?? None,
          p.wireDiameter ?? None,
        ),
    )
  }

  /** Load shape-checked values (`parseWith(ToolValuesDtoSchema, …)` first). */
  static fromDTO(dto: ToolValuesDTO): AppResult<Tool> {
    const presets = collect(
      dto.presets.map((p, i) =>
        CuttingPreset.fromDTO(p).mapErr((e) => e.prefixIssues('presets', i)),
      ),
    )
    return collectFields({
      diameter: quantityFromDTO(dto.diameter, 'diameter'),
      cornerRadius: optionalQuantityFromDTO(dto.cornerRadius, 'cornerRadius'),
      fluteLength: quantityFromDTO(dto.fluteLength, 'fluteLength'),
      overallLength: quantityFromDTO(dto.overallLength, 'overallLength'),
      stickout: optionalQuantityFromDTO(dto.stickout, 'maxStickout'),
      minStickout: optionalQuantityFromDTO(dto.minStickout, 'minStickout'),
      shankDiameter: optionalQuantityFromDTO(dto.shankDiameter, 'shankDiameter'),
      fluteCount: fluteCountFromDTO(dto),
      pointAngle: optionalQuantityFromDTO(dto.pointAngle, 'pointAngle'),
      angle: optionalQuantityFromDTO(dto.angle, 'angle'),
      tipDiameter: optionalQuantityFromDTO(dto.tipDiameter, 'tipDiameter'),
      taperAngle: optionalQuantityFromDTO(dto.taperAngle, 'taperAngle'),
      holder:
        dto.holder === undefined
          ? Ok<Option<Holder>>(None)
          : holderFromDTO(dto.holder, 'holder').map((h) => Some(h)),
      presets,
      maxFeedRate: optionalQuantityFromDTO(dto.maxFeedRate, 'maxFeedRate'),
      maxPlungeRate: optionalQuantityFromDTO(dto.maxPlungeRate, 'maxPlungeRate'),
      maxSpeed: optionalQuantityFromDTO(dto.maxSpeed, 'maxSpeed'),
      wireDiameter: optionalQuantityFromDTO(dto.wireDiameter, 'wireDiameter'),
    }).andThen((q) =>
      Tool.create({
        name: dto.name,
        notes: toOption(dto.notes),
        type: dto.type,
        toolMaterial: toOption(dto.toolMaterial),
        coating: toOption(dto.coating),
        wire: toOption(dto.wire),
        ...q,
      }),
    )
  }

  /**
   * RE as used for tip geometry: stored for bull nose, 0 for flat and drill, DC/2 for ball, the
   * ball's radius (tip Ø / 2) for a tapered ball end mill.
   */
  get effectiveCornerRadius(): Rational {
    if (this.type === 'ballEndMill') return this.diameter.exact.div(TWO).unwrap()
    if (this.type === 'taperedBallEndMill')
      return this.tipDiameter.mapOr(Rational.ZERO, (q) => q.exact.div(TWO).unwrap())
    // EB6: a corner rounding end mill's radius is concave; its tip is flat
    if (this.type === 'cornerRoundingMill') return Rational.ZERO
    return this.cornerRadius.isSome() ? this.cornerRadius.unwrap().exact : Rational.ZERO
  }

  /**
   * Tapered ball end mill: the cone's heights above the tip (mm, `taperHeights`); None for other
   * types.
   */
  get taper(): Option<TaperHeights> {
    if (this.type !== 'taperedBallEndMill' || this.taperAngle.isNone()) return None
    return Some(
      taperHeights(this.tipDiameterMm, this.taperAngle.unwrap().canonical, this.diameter.canonical),
    )
  }

  /**
   * Chamfer mill: the tip diameter in mm (0 when pointed); tapered ball: the ball Ø; corner
   * rounding end mill: its pilot (EB6); else 0.
   */
  get tipDiameterMm(): number {
    return this.tipDiameter.mapOr(0, (q) => q.canonical)
  }

  with(patch: Partial<ToolProps>): AppResult<Tool> {
    return Tool.create({ ...this.props(), ...patch })
  }

  toDTO(): ToolValuesDTO {
    // Quantity kinds are model invariants, so the kind-specific DTO type holds.
    return {
      kind: 'tool',
      name: this.name,
      ...optionalField('notes', this.notes),
      type: this.type,
      diameter: this.diameter.toDTO(),
      ...optionalQuantityDTO('cornerRadius', this.cornerRadius),
      fluteLength: this.fluteLength.toDTO(),
      overallLength: this.overallLength.toDTO(),
      ...optionalQuantityDTO('stickout', this.stickout),
      ...optionalQuantityDTO('minStickout', this.minStickout),
      ...optionalQuantityDTO('shankDiameter', this.shankDiameter),
      ...(this.type === 'brush' ? {} : { fluteCount: this.fluteCount.toDTO() }),
      ...optionalQuantityDTO('pointAngle', this.pointAngle),
      ...optionalQuantityDTO('angle', this.angle),
      ...optionalQuantityDTO('tipDiameter', this.tipDiameter),
      ...optionalQuantityDTO('taperAngle', this.taperAngle),
      ...optionalField('toolMaterial', this.toolMaterial),
      ...optionalField('coating', this.coating),
      ...optionalField('holder', this.holder.map(holderToDTO)),
      presets: this.presets.map((p) => p.toDTO()),
      ...optionalQuantityDTO('maxFeedRate', this.maxFeedRate),
      ...optionalQuantityDTO('maxPlungeRate', this.maxPlungeRate),
      ...optionalQuantityDTO('maxSpeed', this.maxSpeed),
      ...optionalField('wire', this.wire),
      ...optionalQuantityDTO('wireDiameter', this.wireDiameter),
    } as ToolValuesDTO
  }

  private props(): ToolProps {
    return { ...this }
  }
}
