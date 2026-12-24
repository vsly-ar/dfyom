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
import { brushRequest } from '../../toolpath/requests/brush'
import { chamferRequest } from '../../toolpath/requests/chamfer'
import { decorRequest } from '../../toolpath/requests/decor'
import { slopeRequest } from '../../toolpath/requests/slope'
import { drillingRequest } from '../../toolpath/requests/drilling'
import { facingRequest } from '../../toolpath/requests/facing'
import { lineRequest, markRequest } from '../../toolpath/requests/line'
import { pocketRequest } from '../../toolpath/requests/pocket'
import { profileRequest } from '../../toolpath/requests/profile'
import { PASS_FIELDS, type StrategyKey } from './fields'
import type { DerivedPass, PassOfType, PassType } from './model'

export interface PassTypeDef<T extends PassType> {
  readonly type: T
  /** The strategy fields the pass owns, per operation kind it may appear in. */
  readonly fields: Readonly<Partial<Record<OperationKind, readonly StrategyKey[]>>>
  /** Its request generator per kind; none = carried by the operation's generating pass. */
  readonly generate: Readonly<Partial<Record<OperationKind, PassGenerator<PassOfType<T>>>>>
}

export const PASS_REGISTRY: { readonly [T in PassType]: PassTypeDef<T> } = {
  // PW8: machined through its targets' roughing operations (`machiningPlan`), not by itself
  rough: { type: 'rough', fields: PASS_FIELDS.rough, generate: {} },
  clear: {
    type: 'clear',
    fields: PASS_FIELDS.clear,
    generate: { facing: facingRequest, pocket: pocketRequest, profile: profileRequest },
  },
  walls: { type: 'walls', fields: PASS_FIELDS.walls, generate: {} },
  floor: { type: 'floor', fields: PASS_FIELDS.floor, generate: {} },
  profile: { type: 'profile', fields: PASS_FIELDS.profile, generate: { profile: profileRequest } },
  drill: { type: 'drill', fields: PASS_FIELDS.drill, generate: { drilling: drillingRequest } },
  chamfer: { type: 'chamfer', fields: PASS_FIELDS.chamfer, generate: { chamfer: chamferRequest } },
  engrave: { type: 'engrave', fields: PASS_FIELDS.engrave, generate: { line: lineRequest } },
  mark: { type: 'mark', fields: PASS_FIELDS.mark, generate: { chamfer: markRequest } },
  // PW14: machined as its own operation (`<op>_<type>`, passes/roughing.ts `machiningDTO`)
  texture: {
    type: 'texture',
    fields: PASS_FIELDS.texture,
    generate: { pocket: decorRequest, facing: decorRequest },
  },
  raster: {
    type: 'raster',
    fields: PASS_FIELDS.raster,
    generate: { pocket: decorRequest, facing: decorRequest },
  },
  crosshatch: {
    type: 'crosshatch',
    fields: PASS_FIELDS.crosshatch,
    generate: { pocket: decorRequest, facing: decorRequest },
  },
  // PW15
  spiral: {
    type: 'spiral',
    fields: PASS_FIELDS.spiral,
    generate: { pocket: decorRequest, facing: decorRequest },
  },
  radial: {
    type: 'radial',
    fields: PASS_FIELDS.radial,
    generate: { pocket: decorRequest, facing: decorRequest },
  },
  perlee: {
    type: 'perlee',
    fields: PASS_FIELDS.perlee,
    generate: { pocket: decorRequest, facing: decorRequest, surfaceFinish: decorRequest },
  },
  brush: {
    type: 'brush',
    fields: PASS_FIELDS.brush,
    generate: { surfaceFinish: brushRequest },
  },
  flute: {
    type: 'flute',
    fields: PASS_FIELDS.flute,
    generate: { pocket: decorRequest, facing: decorRequest },
  },
  // DF280: the slope finish of a sloped floor (toolpath/requests/slope.ts)
  slope: {
    type: 'slope',
    fields: PASS_FIELDS.slope,
    generate: { pocket: slopeRequest, facing: slopeRequest },
  },
  // machined as `<op>_skin` by a profile pass (passes/skin.ts `expandSkins`), not by itself
  skin: { type: 'skin', fields: PASS_FIELDS.skin, generate: {} },
  // computed without a generator: no tool, no material (plan/laser-marks.ts)
  laserMark: { type: 'laserMark', fields: PASS_FIELDS.laserMark, generate: {} },
  laserLine: { type: 'laserLine', fields: PASS_FIELDS.laserLine, generate: {} },
  laserFill: { type: 'laserFill', fields: PASS_FIELDS.laserFill, generate: {} },
}

/** The strategy fields a pass type owns in an operation of `kind` (the renderer's contract, PW5). */
export { fieldsOf } from './fields'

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
