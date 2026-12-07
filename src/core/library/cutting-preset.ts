/**
 * Cutting preset library item values (v0.7 PW12, kind `cuttingPreset`): one pass's feeds as
 * ratios of the tool Ø and optional params, with the keys it was saved for (pass type, tool,
 * material, machine). The values are scaled to a tool and the plan machine when applied
 * (`src/core/presets/apply.ts`); ranking is `src/core/presets/rank.ts`.
 * Doc: docs/architecture/library.md#cutting-presets-library-kind-v07-pw12
 */
import { construct, invariants, type InvariantChecker } from '../../shared/model'
import type { AppResult, Option } from '../../shared/result'
import type { Quantity } from '../quantity/quantity'
import {
  PRESET_LIMITS,
  type PassPresetValuesDTO,
  type PresetPassType,
  type Provenance,
} from './cutting-preset.dto'
import { checkPositive, checkText, optionalField, optionalQuantityFromDTO, toOption } from './item'
import type { MaterialClass } from './item'
import type { Rigidity } from './machine.dto'
import { PRESET_NAME_MAX, type ToolType } from './tool.dto'

export interface PassPresetProps {
  readonly name: string
  readonly notes: Option<string>
  readonly passType: PresetPassType
  /** Stored items: `user` unless saved as `recommended` or marked `proven`. */
  readonly provenance: Exclude<Provenance, 'builtin'>
  readonly toolType: ToolType
  readonly toolId: Option<string>
  readonly diameter: Option<Quantity>
  readonly fluteCount: Option<number>
  readonly tipAngle: Option<number>
  readonly materialClass: MaterialClass
  readonly materialName: Option<string>
  readonly machineId: Option<string>
  readonly rigidity: Option<Rigidity>
  /** Surface speed, m/min. */
  readonly vc: number
  /** Chip load per tooth ÷ Ø. */
  readonly fz: number
  /** Plunge rate ÷ feed rate. */
  readonly plunge: Option<number>
  /** Stepdown ÷ Ø. */
  readonly ap: Option<number>
  /** Stepover ÷ Ø. */
  readonly ae: Option<number>
  /** Non-feed pass params as entered strings ("0.2 mm", "climb"). */
  readonly params: Readonly<Record<string, string>>
}

export class PassPreset implements PassPresetProps {
  readonly kind = 'cuttingPreset'

  private constructor(
    readonly name: string,
    readonly notes: Option<string>,
    readonly passType: PresetPassType,
    readonly provenance: Exclude<Provenance, 'builtin'>,
    readonly toolType: ToolType,
    readonly toolId: Option<string>,
    readonly diameter: Option<Quantity>,
    readonly fluteCount: Option<number>,
    readonly tipAngle: Option<number>,
    readonly materialClass: MaterialClass,
    readonly materialName: Option<string>,
    readonly machineId: Option<string>,
    readonly rigidity: Option<Rigidity>,
    readonly vc: number,
    readonly fz: number,
    readonly plunge: Option<number>,
    readonly ap: Option<number>,
    readonly ae: Option<number>,
    readonly params: Readonly<Record<string, string>>,
  ) {
    invariants('PassPreset', (c) => {
      checkText(c, ['name'], name, 1, PRESET_NAME_MAX)
      if (notes.isSome()) checkText(c, ['notes'], notes.unwrap(), 0, 4000)
      if (materialName.isSome())
        checkText(c, ['materialName'], materialName.unwrap(), 1, PRESET_NAME_MAX)
      if (diameter.isSome()) checkPositive(c, ['diameter'], diameter.unwrap(), 'length')
      tipAngle.map((a) => range(c, 'tipAngle', a, 180))
      range(c, 'vc', vc, PRESET_LIMITS.vc)
      range(c, 'fz', fz, PRESET_LIMITS.fz)
      plunge.map((v) => range(c, 'plunge', v, PRESET_LIMITS.plunge))
      ap.map((v) => range(c, 'ap', v, PRESET_LIMITS.ap))
      ae.map((v) => range(c, 'ae', v, PRESET_LIMITS.ae))
      const keys = Object.keys(params)
      c.check(
        keys.length <= PRESET_LIMITS.params,
        ['params'],
        'tooMany',
        `at most ${PRESET_LIMITS.params} params`,
        { max: PRESET_LIMITS.params, actual: keys.length },
      )
      for (const k of keys) checkText(c, ['params', k], params[k]!, 1, PRESET_LIMITS.paramText)
    })
    Object.freeze(params)
    Object.freeze(this)
  }

  static create(p: PassPresetProps): AppResult<PassPreset> {
    return construct(
      'PassPreset',
      () =>
        new PassPreset(
          p.name,
          p.notes,
          p.passType,
          p.provenance,
          p.toolType,
          p.toolId,
          p.diameter,
          p.fluteCount,
          p.tipAngle,
          p.materialClass,
          p.materialName,
          p.machineId,
          p.rigidity,
          p.vc,
          p.fz,
          p.plunge,
          p.ap,
          p.ae,
          { ...p.params },
        ),
    )
  }

  /** Load shape-checked values (`parseWith(PassPresetValuesDtoSchema, …)` first). */
  static fromDTO(dto: PassPresetValuesDTO): AppResult<PassPreset> {
    return optionalQuantityFromDTO(dto.diameter, 'diameter').andThen((diameter) =>
      PassPreset.create({
        name: dto.name,
        notes: toOption(dto.notes),
        passType: dto.passType,
        provenance: dto.provenance ?? 'user',
        toolType: dto.toolType,
        toolId: toOption(dto.toolId),
        diameter,
        fluteCount: toOption(dto.fluteCount),
        tipAngle: toOption(dto.tipAngle),
        materialClass: dto.materialClass,
        materialName: toOption(dto.materialName),
        machineId: toOption(dto.machineId),
        rigidity: toOption(dto.rigidity),
        vc: dto.vc,
        fz: dto.fz,
        plunge: toOption(dto.plunge),
        ap: toOption(dto.ap),
        ae: toOption(dto.ae),
        params: dto.params ?? {},
      }),
    )
  }

  /** Schema key order; `provenance` only when not `user`, `params` only when any. */
  toDTO(): PassPresetValuesDTO {
    return {
      kind: 'cuttingPreset',
      name: this.name,
      ...optionalField('notes', this.notes),
      passType: this.passType,
      ...(this.provenance === 'user' ? {} : { provenance: this.provenance }),
      toolType: this.toolType,
      ...optionalField('toolId', this.toolId),
      ...optionalField(
        'diameter',
        this.diameter.map((q) => q.toDTO() as PassPresetValuesDTO['diameter'] & object),
      ),
      ...optionalField('fluteCount', this.fluteCount),
      ...optionalField('tipAngle', this.tipAngle),
      materialClass: this.materialClass,
      ...optionalField('materialName', this.materialName),
      ...optionalField('machineId', this.machineId),
      ...optionalField('rigidity', this.rigidity),
      vc: this.vc,
      fz: this.fz,
      ...optionalField('plunge', this.plunge),
      ...optionalField('ap', this.ap),
      ...optionalField('ae', this.ae),
      ...(Object.keys(this.params).length > 0 ? { params: { ...this.params } } : {}),
    }
  }
}

/** A finite ratio in (0, max]. */
function range(c: InvariantChecker, field: string, v: number, max: number): void {
  c.check(Number.isFinite(v) && v > 0 && v <= max, [field], 'range', `must be > 0 and ≤ ${max}`, {
    max,
    actual: v,
  })
}
