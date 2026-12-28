/**
 * The pass types' fields (proposal PW2, persisted from PW4): which strategy keys each pass type
 * owns per operation kind, which of them a target of a shared pass may override, which types
 * cut and which may be shared. Light (no generators), so the persisted schema reads it.
 * Doc: docs/plans/proposal-plan-workbench.md#pass-overrides
 */
import type { OperationKind } from '../../design/part.dto'
import type { FeedField, StrategyDTO } from '../plan.dto'
import { isDecorType, isLaserWorkType, PASS_TYPES, type PassType } from './model'

export type StrategyKey = keyof StrategyDTO

const ROUGH_POCKET: readonly StrategyKey[] = [
  'direction',
  'entry',
  'helixDiameter',
  'rampAngle',
  // PW13
  'helixAngle',
  'order',
  'cornerRadius',
  'clearing',
  'bothWays',
  'breakthrough',
]
// AC7: a profile's slot (its clearing band) may be cleared adaptively
const CUT_PROFILE: readonly StrategyKey[] = [
  'clearing',
  'bothWays',
  'direction',
  'entry',
  'rampAngle',
  'breakthrough',
  'cornerRadius',
]
const WALLS: readonly StrategyKey[] = [
  'finishAllowance',
  'finishStepdown',
  'springPass',
  // PW13: the walls pass's own direction and leads
  'finishDirection',
  'lead',
  'leadRadius',
  // FR1: the walls' size adjustment (docs/modes/fits.md)
  'sizeAdjustment',
]
/**
 * FR2: a helical bore's walls pass (docs/modes/fits.md#bores-fr2): its allowance, the lap's
 * stepdown per turn and the size adjustment.
 */
const BORE_WALLS: readonly StrategyKey[] = ['finishAllowance', 'finishStepdown', 'sizeAdjustment']
/** PW8: a roughing pass's stock to leave on the walls (radial) and the floor (axial). */
const STOCK: readonly StrategyKey[] = ['stockRadial', 'stockAxial']
/** PW14: a decorative pass's keys (Basics first, then More; passes/decor.ts resolves them). */
const RASTER: readonly StrategyKey[] = [
  'depthMax',
  'pitch',
  'scallop',
  'angle',
  'depthMin',
  'boundaryOffset',
  'seed',
]
const CROSSHATCH: readonly StrategyKey[] = [
  'depthMax',
  'pitch',
  'scallop',
  'angle',
  'angle2',
  'depthMin',
  'boundaryOffset',
  'seed',
]
const TEXTURE: readonly StrategyKey[] = [
  'depthMax',
  'depthMin',
  'strokeLength',
  'strokeMin',
  'pitch',
  'angle',
  'overlap',
  'variation',
  'boundaryOffset',
  'seed',
]
/** PW15: the spiral's, radial's, perlée's and fluting's keys (Basics first, then More). */
const SPIRAL: readonly StrategyKey[] = [
  'depthMax',
  'pitch',
  'scallop',
  'centreX',
  'centreY',
  'depthMin',
  'waves',
  'angle',
  'boundaryOffset',
  'seed',
]
const RADIAL: readonly StrategyKey[] = [
  'depthMax',
  'pitch',
  'scallop',
  'centreX',
  'centreY',
  'angle',
  'hub',
  'depthMin',
  'boundaryOffset',
  'seed',
]
const PERLEE: readonly StrategyKey[] = [
  'spotMotion',
  'depthMax',
  'spot',
  'pitch',
  'dwell',
  'angle',
  'boundaryOffset',
]
const FLUTE: readonly StrategyKey[] = ['depthMax', 'pitch', 'angle', 'ramp', 'boundaryOffset']
/** DF1360: a brush pass's keys (docs/modes/surface-finish.md#brushed); its angle is the design's. */
const BRUSH: readonly StrategyKey[] = ['press', 'spacing', 'pattern', 'testStrip']
/** DF280: the slope finish's keys (docs/modes/sloped-floor.md#finishing-the-slope-pass); DF891 its margin. */
const SLOPE: readonly StrategyKey[] = ['scallop', 'angle', 'stockAxial', 'margin', 'marginSides']

/** The skin pass's keys (docs/modes/onion-skin.md#plan). */
const SKIN: readonly StrategyKey[] = ['direction', 'entry', 'rampAngle', 'breakthrough']

/** DF234 LZ4: a laser mark's keys; an entered value wins over its laser preset's. */
const LASER_MARK: readonly StrategyKey[] = [
  'laserPreset',
  'power',
  'speed',
  'passes',
  'zStepPerPass',
]

/** LZ6: the laser passes' keys (docs/modes/laser-passes.md#parameters). */
const LASER_LINE: readonly StrategyKey[] = [...LASER_MARK, 'toolOut']
const LASER_FILL: readonly StrategyKey[] = [
  ...LASER_MARK,
  'lineInterval',
  'angle',
  'overscan',
  'bothWays',
  'outline',
  'toolOut',
]

/** The strategy keys a pass type owns, per operation kind it may appear in. */
export const PASS_FIELDS: {
  readonly [T in PassType]: Readonly<Partial<Record<OperationKind, readonly StrategyKey[]>>>
} = {
  // PW8: roughing with a tool of its own before the target's clearing (docs/modes/roughing.md)
  // DF601: a loop chamfer's bevel roughing leaves stock normal to the bevel (BR-C)
  rough: {
    pocket: [...STOCK, ...ROUGH_POCKET],
    profile: [...STOCK, ...CUT_PROFILE],
    chamfer: ['stockAxial'],
  },
  clear: {
    facing: ['direction', 'pattern', 'axis', 'overshoot', 'workAreaClip'],
    pocket: ROUGH_POCKET,
    // a roughing profile's clearing (DF122 R4), in a plan's machining view only (PW8)
    profile: CUT_PROFILE,
  },
  walls: { pocket: WALLS, profile: WALLS, drilling: BORE_WALLS },
  // PW6: floor finishing of a pocket or a facing (an optional pass, added by the user)
  // DF1002: a facing's floor level has its own pattern
  // FP1: a covering pattern's row directions, and whether the rows run both ways; FP2: its centre;
  // FP3: how long its rings stay round
  floor: {
    // FP6: a pocket's own `bothWays` is its adaptive clearing's
    pocket: ['floorPattern', 'floorAllowance', 'angle', 'angle2', 'centreX', 'centreY', 'morph'],
    facing: [
      'floorPattern',
      'floorAllowance',
      'angle',
      'angle2',
      'bothWays',
      'centreX',
      'centreY',
      'morph',
    ],
  },
  profile: { profile: CUT_PROFILE },
  drill: {
    drilling: [
      'cycle',
      'peckDepth',
      'peckDecrement',
      'minPeck',
      'chipBreakBack',
      'helixPitch',
      'rampAngle',
      'breakthrough',
    ],
  },
  // EB7: a fillet's ball end mill rings' scallop (resolved and shown only then)
  // DF886: a V-bit contour's tip offset below the bevel (resolved and shown only then)
  chamfer: { chamfer: ['entry', 'rampAngle', 'scallop', 'tipOffset'] },
  engrave: { line: ['entry', 'rampAngle', 'breakthrough'] },
  // a witness mark (alignment aid S14) is planned as a chamfer-kind operation with a V-bit
  mark: { chamfer: [] },
  // PW14: decorative finishes on a pocket floor or a faced area
  texture: { pocket: TEXTURE, facing: TEXTURE },
  raster: { pocket: RASTER, facing: RASTER },
  crosshatch: { pocket: CROSSHATCH, facing: CROSSHATCH },
  // PW15: decorative finishes 2
  spiral: { pocket: SPIRAL, facing: SPIRAL },
  radial: { pocket: RADIAL, facing: RADIAL },
  perlee: { pocket: PERLEE, facing: PERLEE, surfaceFinish: PERLEE },
  flute: { pocket: FLUTE, facing: FLUTE },
  brush: { surfaceFinish: BRUSH },
  slope: { pocket: SLOPE, facing: SLOPE },
  // absent values are the profile pass's (passes/skin.ts)
  skin: { profile: SKIN },
  // planned as a witness mark's chamfer-kind operation, without a tool
  laserMark: { chamfer: LASER_MARK },
  laserLine: { line: LASER_LINE, profile: LASER_LINE, mark: LASER_LINE },
  laserFill: { pocket: LASER_FILL, facing: LASER_FILL, mark: LASER_FILL },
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
  rough: [
    ...STOCK,
    'direction',
    'entry',
    'helixDiameter',
    'rampAngle',
    'helixAngle',
    'breakthrough',
  ],
  clear: ['direction', 'entry', 'helixDiameter', 'rampAngle', 'helixAngle', 'breakthrough'],
  walls: [
    'finishAllowance',
    'finishStepdown',
    'finishDirection',
    'lead',
    'leadRadius',
    'sizeAdjustment',
  ],
  floor: ['floorAllowance'],
  profile: ['direction', 'entry', 'rampAngle', 'breakthrough'],
  drill: ['rampAngle', 'breakthrough'],
  chamfer: ['entry', 'rampAngle'],
  engrave: ['entry', 'rampAngle', 'breakthrough'],
  mark: [],
  texture: [],
  raster: [],
  crosshatch: [],
  spiral: [],
  radial: [],
  perlee: [],
  flute: [],
  brush: [],
  slope: [],
  skin: ['direction', 'entry', 'rampAngle', 'breakthrough'],
  laserMark: [],
  laserLine: [],
  laserFill: [],
}

/**
 * Whether passes of the type may be shared by several operations (proposal § Pass types): a
 * profile's tabs are per operation, a witness mark is an aid's own.
 */
export const SHAREABLE: { readonly [T in PassType]: boolean } = {
  rough: true,
  clear: true,
  walls: true,
  floor: true,
  profile: false,
  drill: true,
  chamfer: true,
  engrave: true,
  mark: false,
  // PW14: one operation's own (a shared decorative pass is later, see the PW14 notes)
  texture: false,
  raster: false,
  crosshatch: false,
  spiral: false,
  radial: false,
  perlee: false,
  flute: false,
  brush: false,
  slope: false,
  // one tool run over every skinned profile of the setup
  skin: true,
  laserMark: false,
  laserLine: false,
  laserFill: false,
}

/**
 * The finishing types (`walls`, `floor`, PW6): each finishes after the operation's cutting pass,
 * which its generator carries, with its own params and feed overrides.
 */
export const FINISH_TYPES: readonly PassType[] = ['walls', 'floor']
export const isFinishType = (t: PassType): boolean => t === 'walls' || t === 'floor'

/**
 * The types that cut an operation with its own tool (every type but the finishing ones and, PW8,
 * `rough`, PW14, the decorative ones and `skin`, whose tool is their own and which an operation may
 * have or not; LZ6, the laser's, which has none).
 */
export const isCutType = (t: PassType): boolean =>
  !isFinishType(t) && !ownsTool(t) && !isLaserWorkType(t)

/** The types with a tool of their own (PW8 `rough`, PW14 the decorative ones; `skin` may have). */
export const ownsTool = (t: PassType): boolean => t === 'rough' || t === 'skin' || isDecorType(t)

/** FP1: whether `p` is a tool run of its own: those types, and a floor pass with a tool. */
export const hasOwnTool = (p: {
  readonly type: PassType
  readonly tool?: string | undefined
}): boolean => ownsTool(p.type) || (p.type === 'floor' && p.tool !== undefined)
export const CUT_TYPES: readonly PassType[] = PASS_TYPES.filter(isCutType)

/**
 * DF1635: whether `p` waits for a tool: only its own can cut it (a roughing, a decorative or a
 * slope finish; a skin and a floor pass fall back on the operation's). It is not machined, and must
 * never count as the cut a check asks for.
 * Doc: docs/modes/plan-v0.4.md#a-pass-without-a-tool-df1635
 */
export const lacksTool = (p: {
  readonly type: PassType
  readonly tool?: string | undefined
}): boolean => p.tool === undefined && (p.type === 'rough' || isDecorType(p.type))

/**
 * The feeds fields a finishing pass may enter its own value for (PW6, `feeds.overrides`): its
 * spindle speed and feed rate; a floor pass also its plunge rate and stepover. The rest are its
 * cutting pass's.
 */
export const FINISH_FEED_FIELDS: {
  readonly [T in 'walls' | 'floor']: readonly FeedField[]
} = {
  // the finishing ring plunges at its cutting pass's plunge rate
  walls: ['spindleSpeed', 'feedRate'],
  floor: ['spindleSpeed', 'feedRate', 'plungeRate', 'stepover'],
}
