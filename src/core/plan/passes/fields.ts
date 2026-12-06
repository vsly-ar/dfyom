/**
 * The pass types' fields (proposal PW2, persisted from PW4): which strategy keys each pass type
 * owns per operation kind, which of them a target of a shared pass may override, which types
 * cut and which may be shared. Light (no generators), so the persisted schema reads it.
 * Doc: docs/plans/proposal-plan-workbench.md#pass-overrides
 */
import type { OperationKind } from '../../design/part.dto'
import type { StrategyDTO } from '../plan.dto'
import { PASS_TYPES, type PassType } from './model'

export type StrategyKey = keyof StrategyDTO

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

/** The strategy keys a pass type owns, per operation kind it may appear in. */
export const PASS_FIELDS: {
  readonly [T in PassType]: Readonly<Partial<Record<OperationKind, readonly StrategyKey[]>>>
} = {
  rough: {
    facing: ['direction', 'pattern', 'axis', 'overshoot'],
    pocket: ROUGH_POCKET,
    // DF122 R4: an owned roughing profile
    profile: CUT_PROFILE,
  },
  walls: { pocket: WALLS, profile: WALLS },
  profile: { profile: CUT_PROFILE },
  drill: {
    drilling: ['cycle', 'peckDepth', 'chipBreakBack', 'helixPitch', 'rampAngle', 'breakthrough'],
  },
  chamfer: { chamfer: ['entry', 'rampAngle'] },
  engrave: { line: ['entry', 'rampAngle', 'breakthrough'] },
  // a witness mark (alignment aid S14) is planned as a chamfer-kind operation with a V-bit
  mark: { chamfer: [] },
}

/** The strategy keys a pass type owns in an operation of `kind`. */
export const fieldsOf = (type: PassType, kind: OperationKind): readonly StrategyKey[] =>
  PASS_FIELDS[type][kind] ?? []

/** Every strategy key a pass type owns in any kind (what its persisted `params` may hold). */
export function typeKeys(type: PassType): readonly StrategyKey[] {
  return [...new Set(Object.values(PASS_FIELDS[type]).flat())]
}

/**
 * The keys a target of a shared pass may override (proposal § Pass overrides: depth limits,
 * stock to leave, entry, direction); the rest are pass-wide (a different value means Separate).
 */
export const OVERRIDABLE: { readonly [T in PassType]: readonly StrategyKey[] } = {
  rough: ['direction', 'entry', 'helixDiameter', 'rampAngle', 'breakthrough'],
  walls: ['finishAllowance', 'finishStepdown'],
  profile: ['direction', 'entry', 'rampAngle', 'breakthrough'],
  drill: ['rampAngle', 'breakthrough'],
  chamfer: ['entry', 'rampAngle'],
  engrave: ['entry', 'rampAngle', 'breakthrough'],
  mark: [],
}

/**
 * Whether passes of the type may be shared by several operations (proposal § Pass types): a
 * profile's tabs are per operation, a witness mark is an aid's own.
 */
export const SHAREABLE: { readonly [T in PassType]: boolean } = {
  rough: true,
  walls: true,
  profile: false,
  drill: true,
  chamfer: true,
  engrave: true,
  mark: false,
}

/** The types that cut an operation (every type but `walls`, which its cutting pass carries). */
export const CUT_TYPES: readonly PassType[] = PASS_TYPES.filter((t) => t !== 'walls')
export const isCutType = (t: PassType): boolean => t !== 'walls'
