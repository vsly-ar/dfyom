/**
 * Fits in Plan (FR1): which size adjustment a plan operation cuts its walls with, and the
 * findings of cut sizes (a depth outside its own limits, an edge break off an adjusted wall).
 * Doc: docs/modes/fits.md
 */
import { cutShapeOf, cutValue, depthOutsideLimits, writtenLimits } from '../design/cut-size'
import type { OperationDTO } from '../design/part.dto'
import type { QuantityDTO } from '../quantity/quantity.dto'
import { roughingOwnerId } from '../design/operation'
import { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import type { PlanWarning } from './checks'
import type { LoadedPlan } from './plan'
import type { PlanDTO, PlanOperationDTO } from './plan.dto'
import { boredByEndMill, settingsOf } from './passes/persisted'
import { defaultFinishAllowance } from './strategy'
import { roughedPlanOperation } from './passes/roughing'

const ZERO = Rational.ZERO

/** Above this adjustment (mm) an edge break on the wall changes its width visibly. */
export const EDGE_BREAK_ADJUSTMENT = 0.1

/** `op`'s own size adjustment from its walls pass (exact mm), undefined for none or 0. */
function ownAdjustment(
  plan: Pick<PlanDTO, 'setups' | 'design'>,
  op: PlanOperationDTO,
): Rational | undefined {
  const dto = settingsOf(plan, op).strategy.sizeAdjustment
  if (dto === undefined) return undefined
  const q = Quantity.fromDTO(dto)
  if (q.isErr() || q.unwrap().exact.num === 0n) return undefined
  return q.unwrap().exact
}

/**
 * The size adjustment plan operation `op` cuts its walls with (exact mm, wanted − measured;
 * undefined for none): its walls pass's; a roughing operation's (`<op>_rough`, PW8, or a design
 * roughing pocket) its owner's, so the roughing leaves the allowance on the adjusted wall.
 */
export function planSizeAdjustment(
  plan: Pick<LoadedPlan, 'dto' | 'operations' | 'part'>,
  op: PlanOperationDTO,
): Rational | undefined {
  const owner = roughedPlanOperation(op.id)
  if (owner !== undefined) {
    const o = plan.operations.find((p) => p.id === owner)
    return o === undefined ? undefined : ownAdjustment(plan.dto, o)
  }
  const design = plan.part.operations.find((o) => o.id === op.designOperationIds[0])
  const ownerId = design === undefined ? undefined : roughingOwnerId(design)
  if (ownerId !== undefined) {
    const o = plan.operations.find((p) => p.designOperationIds.includes(ownerId))
    return o === undefined ? undefined : ownAdjustment(plan.dto, o)
  }
  return ownAdjustment(plan.dto, op)
}

/** One size across walls of an inline shape as the walls pass shows it (mm). */
export interface CutSizeRow {
  readonly key: 'diameter' | 'length' | 'width'
  readonly nominal: number
  /** Middle of the written limits + the adjustment. */
  readonly cut: number
  /** The written limits; absent without a written tolerance. */
  readonly limits?: readonly [number, number]
}

/**
 * The cut sizes of a design pocket or profile with an inline shape, or (FR2) a drilling's
 * diameter (the walls pass's Cut size line, docs/modes/fits.md#ui); none for a named shape (its
 * walls move by half the adjustment) or another kind.
 */
export function cutSizeRows(
  d: OperationDTO | undefined,
  adjustment: QuantityDTO | undefined,
): CutSizeRow[] {
  // FR2: a helical bore's diameter (docs/modes/fits.md#bores-fr2)
  const bore = d?.kind === 'drilling'
  if (!bore && ((d?.kind !== 'pocket' && d?.kind !== 'profile') || d.shape.kind === 'named'))
    return []
  const a = adjustment === undefined ? undefined : Quantity.fromDTO(adjustment).ok()
  const adj = a === undefined || a.isNone() ? ZERO : a.unwrap().exact
  const sizes: [CutSizeRow['key'], QuantityDTO][] =
    d.kind === 'drilling'
      ? [['diameter', d.diameter]]
      : d.kind !== 'pocket' && d.kind !== 'profile'
        ? []
        : d.shape.kind === 'circle'
          ? [['diameter', d.shape.diameter]]
          : d.shape.kind === 'rectangle'
            ? [
                ['length', d.shape.length],
                ['width', d.shape.width],
              ]
            : []
  return sizes.flatMap(([key, dto]) => {
    const q = Quantity.fromDTO(dto)
    if (q.isErr()) return []
    const limits = writtenLimits(q.unwrap())
    return [
      {
        key,
        nominal: q.unwrap().canonical,
        cut: cutValue(q.unwrap(), adj).toNumber(),
        ...(limits === undefined
          ? {}
          : { limits: [limits[0].toNumber(), limits[1].toNumber()] as const }),
      },
    ]
  })
}

/**
 * The findings of fits (FR1) on plan operation `op`: a depth whose nominal lies outside its own
 * written limits (cut at the nominal: depths never move), an edge break on a wall adjusted by more
 * than `EDGE_BREAK_ADJUSTMENT` (it follows the nominal edge, so its width changes), and a cut
 * size the adjustment leaves at or below zero.
 */
export function fitFindings(
  plan: Pick<LoadedPlan, 'dto' | 'operations' | 'part' | 'tools' | 'stock' | 'units'>,
  op: PlanOperationDTO,
): PlanWarning[] {
  const out: PlanWarning[] = []
  const adjustment = planSizeAdjustment(plan, op)
  out.push(...boreFindings(plan, op, adjustment))
  for (const id of op.designOperationIds) {
    const d = plan.part.operations.find((o) => o.id === id)
    if (d === undefined) continue
    const depth = depthOutsideLimits(d)
    if (depth !== undefined)
      out.push({
        severity: 'warning',
        code: 'plan.fit.depth',
        rule: 'depthOutsideLimits',
        message: `the depth of ${d.name} (${+depth.nominal.toFixed(4)} mm) lies outside its own limits (${+depth.low.toFixed(4)}–${+depth.high.toFixed(4)} mm): depths are cut at the nominal`,
        planOperationId: op.id,
        field: 'operation',
        params: { operation: d.id, name: d.name, ...depth },
      })
    if ((d.kind === 'pocket' || d.kind === 'profile') && adjustment !== undefined) {
      const cut = cutShapeOf(d.shape, plan.part.shapes, adjustment)
      if (cut.isErr())
        out.push({
          severity: 'error',
          code: 'plan.check',
          rule: 'cutSize',
          message: `the size adjustment leaves no size to cut on ${d.name}`,
          planOperationId: op.id,
          field: 'strategy.sizeAdjustment',
          params: { operation: d.id, adjustment: adjustment.toNumber() },
        })
      const a = Math.abs(adjustment.toNumber())
      const breaks = plan.part.operations.filter((o) => o.kind === 'chamfer' && o.edgeOf === d.id)
      if (a > EDGE_BREAK_ADJUSTMENT + 1e-9 && breaks.length > 0)
        out.push({
          severity: 'info',
          code: 'plan.fit.edgeBreak',
          rule: 'edgeBreakAdjusted',
          message: `${breaks.map((b) => b.name).join(', ')} follow${breaks.length === 1 ? 's' : ''} the nominal edge of ${d.name}: with a size adjustment of ${+adjustment.toNumber().toFixed(4)} mm the width changes by up to ${+(a / 2).toFixed(4)} mm`,
          planOperationId: op.id,
          field: 'strategy.sizeAdjustment',
          params: {
            operation: d.id,
            adjustment: adjustment.toNumber(),
            breaks: breaks.map((b) => b.id).join(', '),
          },
        })
    }
  }
  return out
}

/**
 * FR2: a helical bore's findings (docs/modes/fits.md#bores-fr2): an adjustment leaving no size to
 * cut, and a lap whose end mill leaves it less than the finishing allowance
 * (`plan.fit.boreAllowance`, info). None for a drilled hole or a bore without a walls pass.
 */
function boreFindings(
  plan: Pick<LoadedPlan, 'dto' | 'part' | 'tools' | 'stock' | 'units'>,
  op: PlanOperationDTO,
  adjustment: Rational | undefined,
): PlanWarning[] {
  if (op.tool === undefined || !boredByEndMill(plan.dto, op)) return []
  const tool = plan.tools.get(op.tool)
  if (tool === undefined) return []
  const out: PlanWarning[] = []
  const settings = settingsOf(plan.dto, op)
  const entered = settings.strategy.finishAllowance
  const allowance =
    settings.boreWalls !== true
      ? undefined
      : entered === undefined
        ? defaultFinishAllowance(plan.stock.material.class, plan.units)
        : Quantity.fromDTO(entered)
            .ok()
            .mapOr<number | undefined>(undefined, (q) => q.canonical)
  for (const id of op.designOperationIds) {
    const d = plan.part.operations.find((o) => o.id === id)
    if (d?.kind !== 'drilling') continue
    const cut = cutValue(d.diameter, adjustment ?? ZERO).toNumber()
    if (!(cut > 0)) {
      out.push({
        severity: 'error',
        code: 'plan.check',
        rule: 'cutSize',
        message: `the size adjustment leaves no size to cut on ${d.name}`,
        planOperationId: op.id,
        field: 'strategy.sizeAdjustment',
        params: { operation: d.id, adjustment: adjustment?.toNumber() ?? 0 },
      })
      continue
    }
    // the room between the tool at the centre and the wall: below the allowance the roughing
    // plunges at the centre and the lap cuts the rest (a tool too big for the hole is the tool
    // check's, `boringToolSize`)
    const room = (cut - tool.diameter.canonical) / 2
    if (allowance === undefined || !(allowance > 0) || room <= 0) continue
    if (room < allowance - 1e-9)
      out.push({
        severity: 'info',
        code: 'plan.fit.boreAllowance',
        rule: 'boreAllowance',
        message: `the Ø ${+tool.diameter.canonical.toFixed(4)} mm end mill leaves ${+room.toFixed(4)} mm, not ${+allowance.toFixed(4)} mm, for the lap of ${d.name}: it plunges at the centre and the lap cuts the rest`,
        planOperationId: op.id,
        field: 'strategy.finishAllowance',
        params: { operation: d.id, allowance, lap: room },
      })
  }
  return out
}

/** `fitFindings` of every plan operation (`plan.warning.list`). */
export const planFitFindings = (
  plan: Pick<LoadedPlan, 'dto' | 'operations' | 'part' | 'tools' | 'stock' | 'units'>,
): PlanWarning[] => plan.operations.flatMap((op) => fitFindings(plan, op))
