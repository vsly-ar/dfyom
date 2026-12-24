/**
 * The tool of a plan operation with its holder (the tool's own, else the machine's) at the plan's
 * stickout, as the collision check sees it (`toolEnvelope`); the tool alone where no holder is stated.
 * Doc: docs/modes/tool-holder.md#collision-envelope
 */
import type { PlanOperationInput } from '../plan/inputs'
import { toolEnvelope } from '../plan/workholding/envelope'
import { holderSizes } from '../plan/workholding/findings'
import { resolveHolder } from '../library/holder'
import type { HolderPart } from './keep-out'

export function envelopeOf(
  input: Pick<PlanOperationInput, 'tool' | 'machine' | 'stickout'>,
): HolderPart[] {
  const t = input.tool
  return toolEnvelope(
    {
      diameter: t.diameter.canonical,
      ...(t.shankDiameter.isSome() ? { shankDiameter: t.shankDiameter.unwrap().canonical } : {}),
    },
    input.stickout,
    resolveHolder(t, input.machine).mapOr(undefined, holderSizes),
  ).map(({ radius, zFrom }) => ({ radius, zFrom }))
}
