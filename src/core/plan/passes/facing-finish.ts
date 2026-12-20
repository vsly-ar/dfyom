/**
 * DF988: how a metal face that stays is finished: One way on its clearing and a floor pass whose
 * rows are `FACE_FINISH_STEPOVER` × the tool apart, as the pocket floors that came out even.
 * Doc: docs/modes/plan-v0.1.md#a-face-that-stays-df988
 */
import { fieldContext } from '../../design/operation'
import type { OperationDTO } from '../../design/part.dto'
import type { UnitSystem } from '../../project/document'
import { Quantity } from '../../quantity/quantity'
import type { QuantityDTO } from '../../quantity/quantity.dto'
import { lengthDTO, type LengthDTO, type PlanDTO } from '../plan.dto'

/** The finishing rows' distance ÷ tool diameter: a pocket's clearing (plan-v0.1.md § Pocket). */
export const FACE_FINISH_STEPOVER = 0.4

/** `FACE_FINISH_STEPOVER` of a tool of `diameter` mm, rounded to 0.01 mm or 0.001". */
export function finishStepover(diameter: number, units: UnitSystem): LengthDTO {
  const at = FACE_FINISH_STEPOVER * diameter
  const source =
    units === 'inch'
      ? `${Math.round((at / 25.4) * 1000) / 1000}"`
      : `${Math.round(at * 100) / 100} mm`
  return lengthDTO(Quantity.parse(source, fieldContext('length', units)).unwrap())
}

/**
 * The stepover the finishing level of a face gets with tool copy `id`; undefined without the tool,
 * or when the tool's preset for the stock already steps as little (the floor pass then takes it).
 */
export function toolFinishStepover(
  plan: Pick<PlanDTO, 'snapshots' | 'design'>,
  id: string | undefined,
  units: UnitSystem,
): LengthDTO | undefined {
  const copy = plan.snapshots.find((x) => x.id === id)
  const stock = plan.snapshots.find((x) => x.id === plan.design.part.stock)
  if (copy?.kind !== 'tool' || stock?.kind !== 'stock') return undefined
  const mm = (q: QuantityDTO) => Quantity.fromDTO(q).mapOr(Infinity, (v) => v.canonical)
  const cls = stock.values.material.class
  const preset =
    copy.values.presets.find((p) => p.materialClass === cls) ??
    copy.values.presets.find((p) => p.materialClass === undefined)
  const at = finishStepover(mm(copy.values.diameter), units)
  return preset?.stepover !== undefined && mm(preset.stepover) <= mm(at) ? undefined : at
}

/**
 * Whether the face facing `op` cuts is left as the part's: a flat one, and no facing of the whole
 * same stock face goes deeper.
 */
export function faceStays(op: OperationDTO | undefined, all: readonly OperationDTO[]): boolean {
  if (op?.kind !== 'facing' || op.slope !== undefined) return false
  const depth = (o: typeof op) => Quantity.fromDTO(o.depth).mapOr(0, (q) => q.canonical)
  const on = (o: typeof op) => o.on ?? 'stock.top'
  return !all.some(
    (o) =>
      o.kind === 'facing' &&
      o.id !== op.id &&
      o.region === undefined &&
      on(o) === on(op) &&
      depth(o) > depth(op) + 1e-9,
  )
}
