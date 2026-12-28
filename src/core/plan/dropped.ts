/**
 * What a rebuild dropped (DF1545): the settings a user made on plan operations whose design
 * operations are gone. Automatic values (default passes, chosen tools) are not listed, and neither
 * are operations that are only off: those are parked with their settings.
 * Doc: docs/modes/plan-v0.1.md#settings-a-rebuild-drops
 */
import type { DroppedSettings } from '../commands/apply'
import type { UnitSystem } from '../project/document'
import { sameValue } from './same-value'
import { planOperationLabel } from './labels'
import type { PassDTO, PlanDTO, PlanOperationDTO } from './plan.dto'
import { roughDefaults } from './passes/persisted'
import { toolFinishStepover } from './passes/facing-finish'

/** The user's settings of one pass on `op`, as `<pass type>.<setting>`. */
function passSettings(
  plan: PlanDTO,
  op: PlanOperationDTO,
  p: PassDTO,
  units: UnitSystem,
): string[] {
  const target = p.targets.find((t) => t.op === op.id)!
  // what the plan itself writes into a new pass (build.ts)
  const auto: Readonly<Record<string, unknown>> =
    p.type === 'rough'
      ? roughDefaults(plan, op)
      : p.type === 'floor'
        ? { floorPattern: 'oneWay' }
        : {}
  const params = { ...p.params, ...target.overrides }
  const out = Object.entries(params).flatMap(([k, v]) =>
    v === undefined || sameValue(v, auto[k]) ? [] : [k],
  )
  const { overrides, ...feeds } = p.feeds ?? {}
  for (const [k, v] of Object.entries(feeds)) if (v !== undefined) out.push(`feeds.${k}`)
  for (const [k, v] of Object.entries(overrides ?? {})) {
    if (v === undefined) continue
    if (
      p.type === 'floor' &&
      k === 'stepover' &&
      sameValue(v, toolFinishStepover(plan, op.tool, units))
    )
      continue
    out.push(`feeds.${k}`)
  }
  if (!p.enabled) out.push('enabled')
  if (p.stickout !== undefined) out.push('stickout')
  if (target.zRef !== undefined) out.push('zRef')
  return out.map((k) => `${p.type}.${k}`)
}

/** The settings `current` had on operations that `rebuilt` no longer has, in plan order. */
export function droppedSettings(
  current: PlanDTO,
  rebuilt: PlanDTO,
  units: UnitSystem,
): DroppedSettings[] {
  const kept = new Set(
    [
      ...rebuilt.setups.flatMap((s) => s.operations),
      ...(rebuilt.parked ?? []).map((p) => p.operation),
    ].flatMap((o) => [o.id, ...o.designOperationIds]),
  )
  const had = [
    ...current.setups.flatMap((s) => s.operations.map((op) => ({ op, passes: s.passes }))),
    ...(current.parked ?? []).map((p) => ({ op: p.operation, passes: p.passes ?? [] })),
  ]
  return had.flatMap(({ op, passes }) => {
    if (op.aid !== undefined || op.tileOf !== undefined || kept.has(op.id)) return []
    // joined another plan operation: its design operation is still cut
    if (op.designOperationIds.some((id) => kept.has(id))) return []
    const settings = [
      ...(op.toolSource === 'plan' ? ['tool'] : []),
      ...(op.stickout === undefined ? [] : ['stickout']),
      ...(op.zRef === undefined ? [] : ['zRef']),
      ...passes
        .filter((p) => p.targets.some((t) => t.op === op.id))
        .flatMap((p) => passSettings(current, op, p, units)),
    ]
    if (settings.length === 0) return []
    // the plan's own copy of the part still names it, unless it was off in the design
    const part = [current.design.part, current.design.taken].find((p) =>
      p.operations.some((o) => o.id === op.designOperationIds[0]),
    )
    return [
      {
        planOperationId: op.id,
        designOperationIds: [...op.designOperationIds],
        operation: part === undefined ? null : planOperationLabel(part, op.designOperationIds),
        settings: [...new Set(settings)],
      },
    ]
  })
}
