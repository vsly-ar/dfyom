/**
 * Derived passes (proposal PW2): the passes today's flat strategy of a plan operation implies,
 * computed on every evaluation and never stored. A pocket gives `rough` + `walls`, a profile
 * `profile` + `walls` (a roughing profile `rough` + `walls`), a facing `rough`, a drilling
 * `drill`, a chamfer `chamfer`, a Line `engrave`, a witness mark `mark`. The `walls` pass is
 * disabled when the finishing allowance is 0.
 * Doc: docs/plans/proposal-plan-workbench.md#pass-model-core-headless
 */
import type { PlanOperationInput } from '../inputs'
import type { DerivedPass, OperationRef } from './model'

/** What derivation reads of a plan operation's input. */
export type DeriveInput = Pick<
  PlanOperationInput,
  'planOperationId' | 'operations' | 'strategy' | 'aid' | 'toolSnapshotId' | 'feeds'
>

/**
 * The passes of one plan operation, in cutting order. Each targets every design operation of
 * the plan operation (several for grouped drillings, chamfers and clone groups), or the aid.
 */
export function derivePasses(input: DeriveInput): readonly DerivedPass[] {
  const s = input.strategy
  const targets: readonly OperationRef[] =
    input.aid === undefined
      ? input.operations.map((o) => ({ kind: 'operation', id: o.id }))
      : [{ kind: 'aid', id: input.planOperationId }]
  const common = { enabled: true, targets, tool: input.toolSnapshotId, feeds: input.feeds }
  if (input.aid?.kind === 'mark')
    return [{ ...common, id: 'mark', type: 'mark', params: { kind: 'mark' } }]
  switch (s.kind) {
    case 'facing':
      return [{ ...common, id: 'rough', type: 'rough', params: s }]
    case 'pocket':
    case 'profile': {
      const { finishAllowance, finishStepdown, ...main } = s
      const walls: DerivedPass = {
        ...common,
        id: 'walls',
        type: 'walls',
        enabled: finishAllowance !== 0,
        params: { finishAllowance, finishStepdown },
      }
      const op = input.operations[0]
      const roughing = op?.kind === 'profile' && op.roughing === true
      if (main.kind === 'profile' && !roughing)
        return [{ ...common, id: 'profile', type: 'profile', params: main }, walls]
      return [{ ...common, id: 'rough', type: 'rough', params: main }, walls]
    }
    case 'drilling':
      return [{ ...common, id: 'drill', type: 'drill', params: s }]
    case 'chamfer':
      return [{ ...common, id: 'chamfer', type: 'chamfer', params: s }]
    case 'line':
      return [{ ...common, id: 'engrave', type: 'engrave', params: s }]
  }
}
