/**
 * Passes (proposal PW2): what Plan produces from the operations Design produces. A pass has a
 * type, the operations it targets, its tool, params and feeds. Until passes are persisted (PW4)
 * every pass is derived from a plan operation's flat strategy on each evaluation (`derive.ts`).
 * Doc: docs/plans/proposal-plan-workbench.md#pass-model-core-headless
 */
import type { PassFeeds } from '../feeds'
import type { DecorStrategy } from '../../toolpath/decorative'
import type { FloorPattern } from '../plan.dto'
import type { ResolvedStrategy } from '../strategy'

/**
 * The pass types of today's operation kinds (proposal § Pass types; `mark` for witness marks).
 * PW8: `clear` is an operation's own clearing (a pocket's, a facing's); `rough` clears the bulk
 * before it with a larger tool of its own (roughing, docs/modes/roughing.md).
 */
export const PASS_TYPES = [
  'rough',
  'clear',
  'walls',
  'floor',
  'profile',
  'drill',
  'chamfer',
  'engrave',
  'mark',
  // PW14: decorative finishes on a pocket floor or a faced area, each with its own tool
  'texture',
  'raster',
  'crosshatch',
  // PW15: decorative finishes 2
  'spiral',
  'radial',
  'perlee',
  'flute',
  // DF1360: a brushed surface finish (docs/modes/surface-finish.md#brushed)
  'brush',
  // DF280: the finish of a sloped floor (docs/modes/sloped-floor.md#finishing-the-slope-pass)
  'slope',
  // the skins of onion-skinned profiles, last in their setup (docs/modes/onion-skin.md#plan)
  'skin',
  // DF234 LZ4: a witness mark by the laser head, after everything the spindle cuts in the setup
  // (docs/modes/alignment.md#laser-witness-marks)
  'laserMark',
  // LZ6: an operation's lines or outline, and the hatch of its area, by the laser head
  // (docs/modes/laser-passes.md)
  'laserLine',
  'laserFill',
] as const
export type PassType = (typeof PASS_TYPES)[number]

/** The laser passes of a design operation (docs/modes/laser-passes.md), not a witness mark's. */
export const LASER_WORK_TYPES = ['laserLine', 'laserFill'] as const
export type LaserWorkType = (typeof LASER_WORK_TYPES)[number]
export const isLaserWorkType = (t: string): t is LaserWorkType =>
  (LASER_WORK_TYPES as readonly string[]).includes(t)

/** Every pass the laser head draws: after everything the spindle cuts in its setup. */
export const isLaserType = (t: string): t is LaserWorkType | 'laserMark' =>
  t === 'laserMark' || isLaserWorkType(t)

/**
 * PW14: the own-tool surface passes, machined as their own operation `<op>_<type>`: the
 * decorative pass types (docs/plans/proposal-plan-workbench.md#decorative-finishes; PW15 adds
 * spiral, radial, perlée and fluting) and, DF280, the slope finish of a sloped floor
 * (docs/modes/sloped-floor.md#finishing-the-slope-pass), which shares their machinery.
 */
export const DECOR_TYPES = [
  'texture',
  'raster',
  'crosshatch',
  'spiral',
  'radial',
  'perlee',
  'flute',
  'brush',
  'slope',
] as const
export type DecorType = (typeof DECOR_TYPES)[number]
export const isDecorType = (t: string): t is DecorType =>
  (DECOR_TYPES as readonly string[]).includes(t)

/**
 * What a pass cuts: a design operation, or a plan-only alignment aid (its plan operation's id).
 * One per pass today; a shared pass (one roughing over several pockets) will list several.
 */
export type OperationRef =
  | { readonly kind: 'operation'; readonly id: string }
  | { readonly kind: 'aid'; readonly id: string }

type Resolved<K extends ResolvedStrategy['kind']> = Extract<ResolvedStrategy, { kind: K }>
type FinishKeys =
  | 'finishAllowance'
  | 'finishStepdown'
  | 'springPass'
  | 'floorAllowance'
  | 'floorPattern'
  | 'finishDirection'
  | 'lead'
  | 'leadRadius'
  | 'sizeAdjustment'

/**
 * Wall finishing: the stock the rough pass leaves on the walls, the finishing levels, (PW6)
 * the spring pass and (PW13) its own direction and leads.
 */
export type WallsParams = Pick<
  Resolved<'pocket'>,
  | 'finishAllowance'
  | 'finishStepdown'
  | 'finishDirection'
  | 'lead'
  | 'leadRadius'
  | 'sizeAdjustment'
> & {
  readonly springPass?: 'on'
}
/** Floor finishing (PW6): the stock the cutting pass leaves on the floor for it (mm). */
export interface FloorParams {
  readonly floorAllowance: number
  /** DF1002: a facing's floor level's pattern when set (absent: the clearing's). */
  readonly floorPattern?: FloorPattern
  /** FP1: with a covering pattern (docs/modes/covering-finish.md). */
  readonly angle?: number
  readonly angle2?: number
  readonly bothWays?: 'on' | 'off'
  /** FP2: the rings' centre from the middle of the face (mm, machine axes). */
  readonly centreX?: number
  readonly centreY?: number
  /** FP3: how long outline rings stay round. */
  readonly morph?: number
}
/** A covering pattern's own params: its floor pass's alone. */
type CoverKeys = 'angle' | 'angle2' | 'bothWays' | 'centreX' | 'centreY' | 'morph'
/** Clearing: a facing's, a pocket's or (in a plan's machining view) a roughing profile's choices. */
export type ClearParams =
  | Omit<Resolved<'facing'>, FinishKeys | CoverKeys>
  | Omit<Resolved<'pocket'>, FinishKeys | Exclude<CoverKeys, 'bothWays'>>
  | Omit<Resolved<'profile'>, FinishKeys>
/**
 * Roughing (PW8): its own tool clears the bulk of each target, leaving the stock to leave; the
 * target's clearing then cuts only the rest. It is machined through the target's roughing
 * operation in the plan's machining view (`machiningPlan`), so it never generates by itself.
 */
export interface RoughParams {
  readonly kind: 'rough'
}
/** The skin pass: machined through `<op>_skin` in the machining view, never by itself. */
export interface SkinParams {
  readonly kind: 'skin'
}
export type ProfileParams = Omit<Resolved<'profile'>, FinishKeys>
export type DrillParams = Resolved<'drilling'>
export type ChamferParams = Resolved<'chamfer'>
export type EngraveParams = Resolved<'line'>
/** A witness mark has no params (alignment aid, S14). */
export type MarkParams = { readonly kind: 'mark' }
/**
 * A laser mark's params are resolved in its own lane (`laserMark`, plan/laser-marks.ts), never by
 * a toolpath generator: it has no tool.
 */
export type LaserMarkParams = { readonly kind: 'laser' }
/** PW14: a decorative pass's resolved params (its seed included). */
export type DecorParams = DecorStrategy

interface PassOf<T extends PassType, P> {
  /** Stable within its plan operation: a derived pass takes its type as id. */
  readonly id: string
  readonly type: T
  readonly enabled: boolean
  readonly targets: readonly OperationRef[]
  /** Tool snapshot id (the plan operation's tool until per-pass tools, PW7). */
  readonly tool: string
  /** Resolved values (defaults included), canonical mm and degrees. */
  readonly params: P
  /**
   * The pass's own resolved feeds (PW3, `resolvePassFeeds`): the operation's resolution for the
   * pass that cuts it, the DF74 finishing feed for `walls`.
   */
  readonly feeds: PassFeeds
}

export type DerivedPass =
  | PassOf<'rough', RoughParams>
  | PassOf<'clear', ClearParams>
  | PassOf<'walls', WallsParams>
  | PassOf<'floor', FloorParams>
  | PassOf<'profile', ProfileParams>
  | PassOf<'drill', DrillParams>
  | PassOf<'chamfer', ChamferParams>
  | PassOf<'engrave', EngraveParams>
  | PassOf<'mark', MarkParams>
  | PassOf<'texture', DecorParams>
  | PassOf<'raster', DecorParams>
  | PassOf<'crosshatch', DecorParams>
  | PassOf<'spiral', DecorParams>
  | PassOf<'radial', DecorParams>
  | PassOf<'perlee', DecorParams>
  | PassOf<'flute', DecorParams>
  | PassOf<'brush', DecorParams>
  | PassOf<'slope', DecorParams>
  | PassOf<'skin', SkinParams>
  | PassOf<'laserMark', LaserMarkParams>
  | PassOf<'laserLine', LaserMarkParams>
  | PassOf<'laserFill', LaserMarkParams>

export type PassOfType<T extends PassType> = Extract<DerivedPass, { type: T }>

/** A pass without its feeds: what feeds resolution reads (PW3) and derivation starts from. */
export type PassShape = DerivedPass extends infer P
  ? P extends DerivedPass
    ? Omit<P, 'feeds'>
    : never
  : never
