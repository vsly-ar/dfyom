/**
 * The pass-type registry (proposal PW2): per pass type, the strategy fields it owns per
 * operation kind and its request generator per kind. `requestOf` (toolpath/inputs.ts) asks it
 * for the generator of each enabled pass, instead of switching on the operation kind. A pass type
 * without a generator for a kind is carried by its operation's generating pass (`walls`: the rough
 * or profile generator cuts the finishing too, as it always did).
 * Doc: docs/plans/proposal-plan-workbench.md#generation-from-a-switch-to-a-registry
 */
import type { OperationKind } from '../../design/part.dto'
import type { PassGenerator } from '../../toolpath/requests/context'
import { chamferRequest } from '../../toolpath/requests/chamfer'
import { drillingRequest } from '../../toolpath/requests/drilling'
import { facingRequest } from '../../toolpath/requests/facing'
import { lineRequest, markRequest } from '../../toolpath/requests/line'
import { pocketRequest } from '../../toolpath/requests/pocket'
import { profileRequest } from '../../toolpath/requests/profile'
import type { StrategyKey } from '../strategy'
import type { DerivedPass, PassOfType, PassType } from './model'

export interface PassTypeDef<T extends PassType> {
  readonly type: T
  /** The strategy fields the pass owns, per operation kind it may appear in. */
  readonly fields: Readonly<Partial<Record<OperationKind, readonly StrategyKey[]>>>
  /** Its request generator per kind; none = carried by the operation's generating pass. */
  readonly generate: Readonly<Partial<Record<OperationKind, PassGenerator<PassOfType<T>>>>>
}

const ROUGH_POCKET: readonly StrategyKey[] = [
  'direction',
  'entry',
  'helixDiameter',
  'rampAngle',
  'cornerRadius',
  'breakthrough',
]
const CUT_PROFILE: readonly StrategyKey[] = [
  'direction',
  'entry',
  'rampAngle',
  'breakthrough',
  'cornerRadius',
]
const WALLS: readonly StrategyKey[] = ['finishAllowance', 'finishStepdown']

export const PASS_REGISTRY: { readonly [T in PassType]: PassTypeDef<T> } = {
  rough: {
    type: 'rough',
    fields: {
      facing: ['direction', 'pattern', 'axis', 'overshoot'],
      pocket: ROUGH_POCKET,
      // DF122 R4: an owned roughing profile
      profile: CUT_PROFILE,
    },
    generate: { facing: facingRequest, pocket: pocketRequest, profile: profileRequest },
  },
  walls: { type: 'walls', fields: { pocket: WALLS, profile: WALLS }, generate: {} },
  profile: {
    type: 'profile',
    fields: { profile: CUT_PROFILE },
    generate: { profile: profileRequest },
  },
  drill: {
    type: 'drill',
    fields: {
      drilling: ['cycle', 'peckDepth', 'chipBreakBack', 'helixPitch', 'rampAngle', 'breakthrough'],
    },
    generate: { drilling: drillingRequest },
  },
  chamfer: {
    type: 'chamfer',
    fields: { chamfer: ['entry', 'rampAngle'] },
    generate: { chamfer: chamferRequest },
  },
  engrave: {
    type: 'engrave',
    fields: { line: ['entry', 'rampAngle', 'breakthrough'] },
    generate: { line: lineRequest },
  },
  // a witness mark (alignment aid S14) is planned as a chamfer-kind operation with a V-bit
  mark: { type: 'mark', fields: { chamfer: [] }, generate: { chamfer: markRequest } },
}

/** The strategy fields a pass type owns in an operation of `kind` (the renderer's contract, PW5). */
export const fieldsOf = (type: PassType, kind: OperationKind): readonly StrategyKey[] =>
  PASS_REGISTRY[type].fields[kind] ?? []

/** The operation kinds a pass type may appear in. */
export const kindsOf = (type: PassType): readonly OperationKind[] =>
  Object.keys(PASS_REGISTRY[type].fields) as OperationKind[]

/** The request generator of `pass` in an operation of `kind`; undefined when it is carried. */
export function generatorOf(
  pass: DerivedPass,
  kind: OperationKind,
): PassGenerator<DerivedPass> | undefined {
  const def = PASS_REGISTRY[pass.type] as PassTypeDef<PassType>
  return def.generate[kind] as PassGenerator<DerivedPass> | undefined
}
