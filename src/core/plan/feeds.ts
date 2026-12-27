/**
 * Feeds and speeds of one plan operation: auto mode (calculator, with locks) or a cutting preset
 * (fixed values), entered values, the strategy fallback, the `source` of every field, and the
 * lock state and recommendation per field.
 * Docs: docs/modes/plan-v0.1.md#feeds-and-speeds, docs/modes/plan-v0.1.md#locks-and-auto-mode,
 * docs/architecture/feeds-speeds.md#locked-inputs
 *
 * Total and pure: a field nothing resolves is `None` (a `plan.check` issue in evaluate.ts).
 * Values are float64 in canonical units (rpm, mm/min, mm).
 */
import type { Issue } from '../../shared/errors/app-error'
import { None, Some, type Option } from '../../shared/result'
import type { OperationKind } from '../design/part.dto'
import type { MaterialClass } from '../library/item'
import type { CuttingPreset, Tool } from '../library/tool'
import type { Quantity } from '../quantity/quantity'
import {
  checkCutting,
  cuttingAt,
  finishingAt,
  manyFlutesWarning,
  overBy,
  type FinishingFeed,
  noDataFor,
  suggestCutting,
  type CuttingDisplay,
  type CuttingInput,
  type CuttingSuggestion,
  type CuttingValues,
  type CuttingWarning,
  type CuttingWarningCode,
  type DerivationStep,
  type Engagement,
  type LockedInputs,
  type MachineLimits,
  stickoutFactor,
  TORQUE_SPEED_SHARE,
  torqueSpeed,
  withToolCaps,
} from '../feeds-speeds/suggest'
import { lockIssue, powerLockIssue, type LockIssue, type LockLimits } from '../feeds-speeds/locks'
import type { MaterialRow } from '../feeds-speeds/data'
import { chamferFullDepth, insideArcFeed } from '../feeds-speeds/formulas'
import { helixPlunges } from '../toolpath/drilling'
import { BRUSH_FEED, BRUSH_PLUNGE } from './passes/brush'
import {
  adaptPreset,
  FOLLOWED_FIELDS,
  followsDepth,
  presetRecommendationAt,
  PRESET_TAPER_DEPTH,
  type AdaptedField,
  type PresetValues,
} from '../feeds-speeds/preset'
import type { UnitSystem } from '../project/document'
import {
  DEFAULT_FEEDS_LEVEL,
  factorsOf,
  FEEDS_LEVEL_LABEL,
  FEEDS_LEVELS,
  levelAtLoad,
  nearestLevel,
  type FeedsLevel,
  type LoadFactors,
} from '../feeds-speeds/levels'
import { nameToken } from './finding-key'
import { FEED_FIELDS, type FeedField, type OverridesDTO } from './plan.dto'
import { coverStepover, isCoverPattern } from './passes/cover'
import type { FloorParams, PassShape, WallsParams } from './passes/model'

export type FeedSource = 'override' | 'preset' | 'calculator' | 'strategy'

export interface ResolvedFeed {
  readonly value: number
  readonly unit: 'rpm' | 'mm/min' | 'mm'
  readonly source: FeedSource
  /** The calculator's explanation (`calculator` only). */
  readonly derivation?: readonly DerivationStep[]
  /**
   * A recommended preset's value lowered to the plan machine (`preset` only, DF139): the stored
   * value and why. Doc: docs/architecture/feeds-speeds.md#recommended-presets-on-the-plan-machine-hardening-df139
   */
  readonly adapted?: AdaptedField
}

export type Overrides = Readonly<Partial<Record<FeedField, Quantity>>>

/** Whether a field's lock is shown, and whether it can be pressed (docs: Impossible locks). */
export type LockState =
  | { readonly state: 'hidden' }
  | { readonly state: 'available' }
  | { readonly state: 'unavailable'; readonly rule: LockIssue['rule']; readonly reason: string }

/** Auto mode: on, off (a preset is used), or unavailable (no calculator data) with the reason. */
export type AutoState = 'on' | 'off' | { readonly unavailable: string }

export interface FeedsInput {
  readonly kind: OperationKind
  readonly tool: Tool
  /** The preset used outside auto mode (chosen, else the default by material). */
  readonly preset: Option<CuttingPreset>
  readonly overrides: Overrides
  readonly materialClass: MaterialClass
  readonly machine: Option<MachineLimits>
  /** Auto mode requested: chosen (`auto: true`), or the default when the tool has no preset. */
  readonly auto: boolean
  /** Stored locks (`locked`); only auto mode uses them. */
  readonly locked?: readonly FeedField[]
  /**
   * The stickout the tool runs with (mm): the long-stickout derating's length; absent: not known.
   * Doc: docs/architecture/feeds-speeds.md#long-stickout-hardening-df877-df884
   */
  readonly stickout?: number
  /** The tool's max stickout (mm), or the set one, for the `toolLength` lock rule. */
  readonly reach?: number
  /** Facing: the facing depth (mm), the fallback stepdown. */
  readonly facingDepth?: number
  /** Drilling with an end mill (helix): the resolved helix pitch (mm). */
  readonly helixPitch?: number
  /**
   * Drilling with an end mill (helix): the smallest hole Ø of the operation (mm), for the
   * inside-arc feed the helix circles run at (F13, DF166).
   */
  readonly boreDiameter?: number
  /** DF1539: drilling with a drill: the operation's deepest hole (mm, `deepestHole`). */
  readonly holeDepth?: number
  /** Chamfer (v0.4): the cut's depth below the tool tip (mm), the resolved strategy's `cutDepth`. */
  readonly chamferDepth?: number
  /** DF157: a chamfer cut in levels: one level's depth (mm), F6's `ap` (`passDepth`). */
  readonly chamferPassDepth?: number
  /**
   * DF886: a contoured chamfer's tip offset below the bevel (mm, the resolved `tipOffsetUsed`) and
   * why it is smaller than asked: the F10 step shows the contact range.
   */
  readonly chamferOffset?: { readonly offset: number; readonly limit?: string }
  /**
   * DF141: a chamfer plunged by a chamfer mill into an edge (hole) of this Ø (0: solid, a witness
   * mark): its power is F12 at the plunge rate (feeds-speeds.md § Plunged chamfers).
   */
  readonly chamferPlunge?: { readonly edgeDiameter: number }
  /**
   * DF959: a bevel roughing (`<op>_rough`, a flat end mill): the stepdown and stepover its terraces
   * take without entered ones (mm, `bevelTerraces`). Both then apply, only entered or these: no
   * preset, calculator or level gives them. Doc: docs/modes/edge-chamfers.md#the-roughings-feeds-df959
   */
  readonly terraces?: { readonly stepdown: number; readonly stepover: number }
  /**
   * DF1338: a chamfer in a groove that is still solid: the stepdown (mm) its levels take without an
   * entered one. It then applies, only entered or this.
   * Doc: docs/architecture/feeds-speeds.md#a-chamfer-in-a-solid-slot-hardening-df1338
   */
  readonly slotStepdown?: number
  /** The plan's unit system: the rounding of adapted recommended presets (DF139); default mm. */
  readonly units?: UnitSystem
  /**
   * PW12 follow-up: the preset is an applied cutting preset saved from the calculator
   * (provenance `recommended`): adapted to the plan machine as a recommended tool preset is
   * (DF139: its stepdown fitted to the power), without re-following the calculator. Its copy's
   * rounding could otherwise lift a power-fitted stepdown over the budget.
   * Doc: docs/architecture/feeds-speeds.md#recommended-presets-on-the-plan-machine-hardening-df139
   */
  readonly presetAdapts?: boolean
  /**
   * DF882: the preset is an applied built-in: fitted to the plan as a recommended preset is
   * (`presetAdapts`), and further its feed into the data's chip-load range and its stepdown to
   * the long-stickout limit, so a fresh built-in trips no check of ours the machine can avoid.
   * Doc: docs/architecture/feeds-speeds.md#built-in-presets-fitted-to-the-plan-hardening-df882
   */
  readonly presetFits?: boolean
  /** DF993: a held feed lowers the speed all the way with it (`CuttingInput.keepChip`). */
  readonly keepChip?: boolean
  /**
   * PW6: the values entered for the finishing passes' own feeds (`walls`: spindle speed and feed
   * rate; `floor`: also plunge rate and stepover), applied over their resolution.
   */
  readonly finishOverrides?: Readonly<Partial<Record<'walls' | 'floor', Overrides>>>
  /**
   * PW12: the values of a cutting preset applied to a finishing pass, under its entered ones
   * (source `preset`).
   */
  readonly finishPresets?: Readonly<Partial<Record<'walls' | 'floor', Overrides>>>
  /**
   * PW11: the cutting pass's feeds level (its own, else the machine's default); absent = `normal`,
   * today's numbers. Doc: docs/architecture/feeds-speeds.md#feeds-levels-pw11
   */
  readonly level?: FeedsLevel
  /** Where `level` comes from (absent: the default). */
  readonly levelSource?: LevelSource
  /**
   * AC3: the load slider (25–120 %), which replaces the level's factors when set: the pass's own
   * (`levelSource` `pass`) or adaptive's first load in a metal (`adaptiveStart`).
   * Doc: docs/plans/proposal-adaptive-clearing.md#load-slider-acq1
   */
  readonly load?: number
  /**
   * AC1/AC3: the pocket's clearing pass is adaptive: the calculator rates it at its bounded
   * engagement (F3, the equal-force stepdown) and suggests its optimal load as the stepover.
   * Doc: docs/plans/proposal-adaptive-clearing.md#stepdown-and-feed-the-equal-force-rule
   */
  readonly clearing?: 'adaptive'
  /**
   * DF1070: with `levelSource` `adaptiveStart`, the level the pass would run at as an offset
   * pocket (the machine's default; absent: normal). Its slot values are rated there
   * (`offsetRated`), not at adaptive's start load.
   * Doc: docs/architecture/feeds-speeds.md#load-slider-ac3
   */
  readonly offsetLevel?: FeedsLevel
  /**
   * OP1 (DF1150): the pair that clears a sloped pocket soonest with its slope finish (auto mode,
   * adaptive only): the stepover the calculator rates, and the stepdown, at most its rated one.
   * An entered value replaces its own. `seconds` and `before`: the estimates with it and with the
   * calculator's own pair. Doc: docs/plans/proposal-optimal-paths.md#depth-and-width-by-time-op1
   * OP5 (DF1177), `flat`: a flat pocket's stepover, the times per 1000 mm² of its floor.
   */
  readonly slopePair?: {
    readonly flat?: true
    readonly stepdown?: number
    readonly stepover?: number
    /** OP4 (DF1153): the slope's steps, cut upward in layers of the stepdown (`CuttingParams.stepUp`). */
    readonly stepUp?: number
    readonly seconds: number
    readonly before: number
  }
  /**
   * DF1178: a facing whose rows after the first cut no wider than the stepover, all in climb.
   * `load`: the load (%) their depth is rated at (a metal's adaptive start), else the pass's.
   * Doc: docs/plans/proposal-optimal-paths.md#narrow-facing-rows-df1178
   */
  readonly boundedRows?: { readonly load?: number }
}

/**
 * Where a pass's feeds level comes from: its own, the machine's default, or `normal`; AC3:
 * `adaptiveStart`, adaptive's first load in a metal (50 %) while the pass has none of its own.
 */
export type LevelSource = 'pass' | 'machine' | 'default' | 'adaptiveStart'

/** A pass's feeds level as resolved (PW11). */
export interface ResolvedLevel {
  readonly value: FeedsLevel
  readonly source: LevelSource
  /**
   * The level would have lowered the chip load (rule 1: a level never does, so never into
   * rubbing), so the pass runs at `normal`'s values.
   */
  readonly held?: true
  /**
   * The level's narrower stepover would have thinned the chip (the feed cannot follow: a preset's
   * or the clamped feed), so the stepover stays normal's; the stepdown still follows the level.
   */
  readonly aeHeld?: true
  /**
   * AC3: the load (%) the pass runs at, when set (the slider); `value` is then the level whose
   * stop is nearest.
   */
  readonly load?: number
}

/**
 * AC3: an adaptive pass's feeds beyond the five fields: its optimal load and the slot values its
 * entry (helix, ramp) and any piece cut by offset rings run at.
 * Doc: docs/plans/proposal-adaptive-clearing.md#stepdown-and-feed-the-equal-force-rule
 */
export interface AdaptiveFeeds {
  /** The optimal load a_e (mm): the stepover used. */
  readonly optimalLoad: number
  /** The slot's feed and stepdown at the same load (mm/min, mm), ≤ the values used. */
  readonly slotFeedRate: number
  readonly slotPlungeRate: number
  readonly slotStepdown: number
  /** The stepover offset rings would take in its place (the strategy's, at the level). */
  readonly slotStepover: number
  /** The machine's X/Y feed limit (mm/min), the per-move feed's cap; absent: none known. */
  readonly maxFeed?: number
}

export type FeedWarningCode = CuttingWarningCode | 'feeds.lockInactive' | 'feeds.farAbove'

/** A calculator, lock or final-value warning; joins `plan.warning.list`. */
export interface FeedWarning {
  readonly code: FeedWarningCode
  readonly severity: 'warning' | 'info'
  readonly message: string
  readonly params: Readonly<Record<string, number | string>>
  readonly field?: FeedField
  /** Defaults to `code`; `feeds.lockInactive` carries the lock rule. */
  readonly rule?: string
}

export interface ResolvedFeeds {
  /** Fields that apply to the operation kind (drilling: no stepdown/stepover). */
  readonly applicable: readonly FeedField[]
  readonly fields: Readonly<Record<FeedField, Option<ResolvedFeed>>>
  /** The engagement the calculator sees (facing: the strategy's stepover, or a locked one). */
  readonly engagement: Engagement
  readonly auto: AutoState
  /** Stored locks of applicable fields (active or inactive). */
  readonly locked: readonly FeedField[]
  /** Auto mode only: what each field would be without its own entry. */
  readonly recommended: Readonly<Record<FeedField, Option<number>>>
  readonly locks: Readonly<Record<FeedField, LockState>>
  /** Derived, never stored: feed ÷ (rpm × flutes), mm. */
  readonly chipLoad: Option<number>
  /**
   * Derived at the values that will be used (entered ones included): surface speed, chip load
   * after chip thinning, Q, Pc, spindle load. None without calculator data or speed and feed.
   */
  readonly used: Option<CuttingDisplay>
  /**
   * The finishing pass's own feed (DF74), at the values used; None without a finishing pass or
   * calculator data (the finishing pass then runs at `feedRate`).
   */
  readonly finish: Option<FinishingFeed>
  /**
   * A helical bore's circles (DF166, F13): the feed programmed at the tool centre so the edge at
   * the wall makes the planned chip. None for other operations and pecked bores.
   * Doc: docs/architecture/feeds-speeds.md#formulas
   */
  readonly arc: Option<ArcFeed>
  /**
   * A pocket's or profile's arcs with the material outside them (DF220 A3, F13): the rule their
   * tool-centre feed follows. None for other operations and without a plunge rate.
   * Doc: docs/architecture/feeds-speeds.md#concave-arcs-hardening-df220-a3
   */
  readonly concaveArcs: Option<ConcaveArcsFeed>
  /** Calculator warnings, inactive locks and the final-value check. */
  readonly warnings: readonly FeedWarning[]
  /** PW11: the feeds level these values are at. */
  readonly level: ResolvedLevel
  /** AC3: an adaptive clearing pass's optimal load and slot values (absent: not adaptive). */
  readonly adaptive?: AdaptiveFeeds
  /** DF1178: the stepdown is rated for rows at the stepover; the slot's (mm), for the first row. */
  readonly firstRowStepdown?: number
  /** OP4 (DF1153): a slope's steps (mm), cut upward in layers of the stepdown. */
  readonly stepUp?: number
}

/** The inside-arc feed of a helical bore (F13, DF166), at the values used. */
export interface ArcFeed {
  /** The hole Ø the tool's edge cuts (mm; the smallest of the operation). */
  readonly wallDiameter: number
  /** `(Dw − D) / Dw`: the centre feed's share of `feedRate` before the plunge-rate floor. */
  readonly factor: number
  /** The centre feed the circles run at (mm/min). */
  readonly feedRate: number
  /** The chip at the wall: `feedRate · Dw / (Dw − D) / (n · z)` (mm). */
  readonly edgeChip: number
}

/**
 * The concave-arc rule of a pocket or profile (DF220 A3): an arc with the material outside it
 * and a tool-centre radius r < `belowRadius` feeds its pass's feed × r/(r + R) (F13), at least
 * `floor`.
 */
export interface ConcaveArcsFeed {
  /** 2R = D (mm): arcs of a smaller tool-centre radius slow down. */
  readonly belowRadius: number
  /** The lowest feed they slow to: the plunge rate (mm/min). */
  readonly floor: number
}

/**
 * The helix circles' feed of a bore of Ø `wall` (DF166): None for a pecked bore
 * (`helixPlunges`).
 */
export function arcFeedOf(
  wall: number,
  D: number,
  z: number,
  n: number,
  vf: number,
  vp: number,
): Option<ArcFeed> {
  if (helixPlunges(wall, D) || !(n > 0 && z > 0)) return None
  const feedRate = insideArcFeed(vf, vp, wall, D)
  return Some({
    wallDiameter: wall,
    factor: (wall - D) / wall,
    feedRate,
    edgeChip: (feedRate * wall) / (wall - D) / (n * z),
  })
}

const UNIT: Record<FeedField, ResolvedFeed['unit']> = {
  spindleSpeed: 'rpm',
  feedRate: 'mm/min',
  plungeRate: 'mm/min',
  stepdown: 'mm',
  stepover: 'mm',
}

/** A feed field in words, for visible text ("Feed rate", never `feedRate`; DF43). */
export const FEED_FIELD_LABEL: Readonly<Record<FeedField, string>> = {
  spindleSpeed: 'Spindle speed',
  feedRate: 'Feed rate',
  plungeRate: 'Plunge rate',
  stepdown: 'Stepdown',
  stepover: 'Stepover',
}

/** The calculator input each lockable field feeds. */
const INPUT: Readonly<Record<FeedField, keyof LockedInputs | undefined>> = {
  spindleSpeed: 'n',
  feedRate: 'vf',
  plungeRate: undefined,
  stepdown: 'ap',
  stepover: 'ae',
}

const MILLING: readonly FeedField[] = [
  'spindleSpeed',
  'feedRate',
  'plungeRate',
  'stepdown',
  'stepover',
]
const DRILLING: readonly FeedField[] = ['spindleSpeed', 'feedRate', 'plungeRate']
/** A Line (engraved-patterns.md § Toolpath): depth passes, no stepover (one groove). */
const LINE: readonly FeedField[] = ['spindleSpeed', 'feedRate', 'plungeRate', 'stepdown']

/**
 * Fields that can be locked (docs/modes/plan-v0.1.md#locks-and-auto-mode): the inputs other
 * recommendations depend on. Plunge rate and pocket/profile stepover depend on nothing else.
 */
export function lockableFields(kind: OperationKind): readonly FeedField[] {
  switch (kind) {
    case 'facing':
      return ['spindleSpeed', 'feedRate', 'stepdown', 'stepover']
    case 'pocket':
    case 'profile':
    case 'line':
      return ['spindleSpeed', 'feedRate', 'stepdown']
    // DF1359: a surface finish's spots have no steps
    case 'drilling':
    case 'chamfer':
    case 'surfaceFinish':
      return ['spindleSpeed', 'feedRate']
    case 'mark':
      // DF234 LZ7: no spindle (the laser's power and speed are its pass's)
      return []
  }
}

/**
 * Invariants of `auto`, `presetName` and `locked` (model.invariant): auto and a preset exclude
 * each other; locks only in auto mode, on lockable fields with an entered value, no duplicates.
 */
export function feedModeIssues(
  op: {
    readonly auto?: true | undefined
    readonly presetName?: string | undefined
    readonly locked?: readonly FeedField[] | undefined
    readonly overrides?: OverridesDTO | undefined
  },
  kind: OperationKind,
): Issue[] {
  const issues: Issue[] = []
  if (op.auto === true && op.presetName !== undefined)
    issues.push({
      path: ['auto'],
      rule: 'autoAndPreset',
      message: 'auto mode and a cutting preset exclude each other',
    })
  const locked = op.locked
  if (locked === undefined) return issues
  if (op.auto !== true)
    issues.push({ path: ['locked'], rule: 'lockOutsideAuto', message: 'locks need auto mode' })
  const lockable = lockableFields(kind)
  locked.forEach((f, i) => {
    if (locked.indexOf(f) !== i)
      issues.push({ path: ['locked', i], rule: 'duplicateLock', message: `${f} is locked twice` })
    if (!lockable.includes(f))
      issues.push({ path: ['locked', i], rule: 'notLockable', message: `${f} has no lock` })
    if (op.overrides?.[f] === undefined)
      issues.push({ path: ['locked', i], rule: 'lockWithoutValue', message: `${f} has no value` })
  })
  return issues
}

/**
 * The tool's preset for this plan operation: `presetName` if given (None when the tool has no
 * such preset), else the one for the stock's material class, else one without a class.
 */
export function pickPreset(
  tool: Tool,
  materialClass: MaterialClass,
  presetName: string | undefined,
): Option<CuttingPreset> {
  const find = (f: (p: CuttingPreset) => boolean): Option<CuttingPreset> => {
    const p = tool.presets.find(f)
    return p === undefined ? None : Some(p)
  }
  if (presetName !== undefined) return find((p) => p.name === presetName)
  const byClass = find((p) => p.materialClass.mapOr(false, (c) => c === materialClass))
  return byClass.isSome() ? byClass : find((p) => p.materialClass.isNone())
}

/**
 * DF1426: the default stepover of offset rings (× D). 0.5, the widest that clears any outline
 * (`clearingStep`), is measured and waits for the user's OK: change this number, then the goldens.
 * Doc: docs/plans/proposal-optimal-paths.md#offset-rings-half-the-tool-apart-df1426
 */
export const RING_STEPOVER: number = 0.4

/** The default stepover of offset rings (mm): with a corner radius at most the flat part, 0.4 D at least. */
export function offsetStepover(
  tool: Pick<Tool, 'diameter' | 'cornerRadius'>,
  share = RING_STEPOVER,
): number {
  const D = tool.diameter.canonical
  const flat = D / 2 - tool.cornerRadius.mapOr(0, (r) => r.canonical)
  return Math.max(0.4 * D, Math.min(share * D, flat))
}

/** Strategy fallback (stepdown/stepover only), docs/modes/plan-v0.1.md#pass-strategies-v01. */
function fallback(
  field: 'stepdown' | 'stepover',
  i: Pick<FeedsInput, 'kind' | 'tool' | 'facingDepth' | 'clearing' | 'terraces' | 'slotStepdown'>,
): Option<number> {
  const D = i.tool.diameter.canonical
  if (i.terraces !== undefined) return Some(i.terraces[field])
  if (i.slotStepdown !== undefined && field === 'stepdown') return Some(i.slotStepdown)
  if (i.kind === 'drilling' || i.kind === 'chamfer') return None
  // AC3: adaptive's optimal load without calculator data: the hobby metal default
  if (field === 'stepover')
    return Some(
      i.kind === 'facing'
        ? 0.75 * D
        : i.clearing === 'adaptive'
          ? ADAPTIVE_FALLBACK_LOAD * D
          : offsetStepover(i.tool),
    )
  if (i.kind === 'facing') return i.facingDepth === undefined ? None : Some(i.facingDepth)
  return Some(0.25 * D)
}

const given = (value: number, source: FeedSource, field: FeedField): ResolvedFeed => ({
  value,
  unit: UNIT[field],
  source,
})

/** A preset's stored value of `field` (canonical). */
function storedValue(p: CuttingPreset, field: FeedField): Option<number> {
  switch (field) {
    case 'stepdown':
      return p.stepdown.map((q) => q.canonical)
    case 'stepover':
      return p.stepover.map((q) => q.canonical)
    default:
      return Some(p[field].canonical)
  }
}

/** A preset's values for one operation: stored, or adapted to the plan machine (DF139). */
interface PresetUse {
  readonly value: (field: FeedField) => Option<ResolvedFeed>
  /** A recommended preset's power is above the budget even at the chip-load floor. */
  readonly powerExceeded: boolean
}

/**
 * The preset's values: a recommended preset with a plan machine is adapted down to it (Q211,
 * Q212: only `recommended: true`), a chamfer mill's or tapered ball's first re-followed at the
 * operation's depth (DF189); others give their stored values.
 * Docs: docs/architecture/feeds-speeds.md#recommended-presets-on-the-plan-machine-hardening-df139,
 * docs/architecture/feeds-speeds.md#recommended-presets-at-the-operations-depth-hardening-df189
 */
function presetUse(
  i: FeedsInput,
  engagement: Engagement,
  data?: readonly MaterialRow[],
  /** DF882: a built-in's stepdown limit for the long stickout (DF884: the tool's reach limit). */
  maxStepdown?: () => number | undefined,
): PresetUse {
  const stored = (field: FeedField) =>
    i.preset.andThen((p) => storedValue(p, field)).map((v) => given(v, 'preset', field))
  if (
    i.preset.isNone() ||
    (i.preset.unwrap().recommended !== true && i.presetAdapts !== true && i.presetFits !== true)
  )
    return { value: stored, powerExceeded: false }
  const p = i.preset.unwrap()
  const values: Record<string, number> = {}
  for (const f of FOLLOWED_FIELDS) storedValue(p, f).map((v) => (values[f] = v))
  // DF189: a cone's preset follows the calculator at this operation's depth, where the final-value
  // check judges it (the stored values are for the full cone or 1 mm); the stored ones without data
  if (p.recommended === true && followsDepth(engagement))
    p.materialClass.map((c) => {
      const at =
        data === undefined
          ? presetRecommendationAt(i.tool, c, engagement, i.units ?? 'mm')
          : presetRecommendationAt(i.tool, c, engagement, i.units ?? 'mm', data)
      at.map((r) => Object.assign(values, r))
    })
  const followed = (field: FeedField): Option<ResolvedFeed> => {
    if (field === 'stepover') return stored(field)
    const v = values[field]
    return v === undefined ? None : Some(given(v, 'preset', field))
  }
  if (i.machine.isNone()) return { value: followed, powerExceeded: false }
  const stepdown: Option<number> = values['stepdown'] === undefined ? fallback('stepdown', i) : None
  const stepover = storedValue(p, 'stepover').orElse(() => fallback('stepover', i))
  const fits = i.presetFits === true
  const limit = fits ? maxStepdown?.() : undefined
  const a = adaptPreset(
    values as PresetValues,
    {
      tool: i.tool,
      materialClass: i.materialClass,
      engagement,
      ...(stepdown.isSome() ? { stepdown: stepdown.unwrap() } : {}),
      ...(stepover.isSome() ? { stepover: stepover.unwrap() } : {}),
      ...(fits ? { chipRange: true } : {}),
      ...(limit === undefined ? {} : { maxStepdown: limit }),
      ...(i.keepChip === true ? { keepChip: true } : {}),
    },
    i.machine.unwrap(),
    i.units ?? 'mm',
    ...(data === undefined ? [] : [data]),
  )
  return {
    powerExceeded: a.powerExceeded,
    value: (field) => {
      if (field === 'stepover') return stored(field)
      const v = a.values[field]
      if (v === undefined) return None
      const adapted = a.adapted[field]
      return Some({ ...given(v, 'preset', field), ...(adapted === undefined ? {} : { adapted }) })
    },
  }
}

/** AC3: adaptive's optimal load without calculator data (× D; the hobby metal row). */
const ADAPTIVE_FALLBACK_LOAD = 0.1

/**
 * The calculator's engagement: the strategy's (facing: its stepover, never an entered one; AC3:
 * an adaptive pocket or, AC7, profile at its entered stepover, else the calculator’s optimal load).
 */
function engagementOf(
  i: Pick<
    FeedsInput,
    | 'kind'
    | 'tool'
    | 'helixPitch'
    | 'holeDepth'
    | 'chamferDepth'
    | 'chamferPassDepth'
    | 'chamferPlunge'
    | 'chamferOffset'
    | 'terraces'
  > &
    Partial<Pick<FeedsInput, 'clearing' | 'overrides' | 'slopePair'>>,
): Engagement {
  const D = i.tool.diameter.canonical
  switch (i.kind) {
    case 'facing':
      // DF880: a slope pass's cone on a sloped facing (as a pocket's, below)
      if (conePass(i)) return coneEngagement(i)
      return { kind: 'stepover', ae: 0.75 * D }
    // AC7: a profile's slot cleared adaptively as a pocket
    case 'pocket':
    case 'profile':
      // DF880: a decorative or slope pass's V-bit or tapered ball (a pocket's own cut never takes
      // one) cuts with its cone, as a V-bit Line: F10 or F11 at its depth (`chamferDepth`, the
      // pass's max depth; a slope pass's flank: the full cone), not a slot, which has no data
      if (conePass(i)) return coneEngagement(i)
      if (i.clearing === 'adaptive') {
        const ae = i.overrides?.stepover?.canonical ?? i.slopePair?.stepover
        return ae === undefined ? { kind: 'adaptive' } : { kind: 'adaptive', ae }
      }
      return { kind: 'slot' }
    case 'drilling':
      // DF1294: a spot's V-bit plunges into solid (F10, F12)
      if (i.tool.type === 'chamferMill')
        return {
          kind: 'chamfer',
          depth: i.chamferDepth ?? 0,
          plunge: i.chamferPlunge ?? { edgeDiameter: 0 },
        }
      return i.tool.type === 'drill'
        ? { kind: 'drill', ...(i.holeDepth === undefined ? {} : { depth: i.holeDepth }) }
        : { kind: 'helix', ap: i.helixPitch ?? 0.25 * D }
    case 'chamfer':
      // F10: the effective diameter at the deepest point of the cut (plan-v0.4.md P-D); a stepped
      // chamfer's end mill (F7) as helical boring, one terrace deep; EB6: a fillet's corner
      // rounding end mill or ball end mill as a full slot of its DC (the conservative chip load);
      // DF959: a bevel roughing at the stepdown its terraces take, at most the bevel's depth
      if (i.tool.type === 'cornerRoundingMill' || i.tool.type === 'ballEndMill')
        return { kind: 'slot' }
      return i.tool.type === 'flatEndMill'
        ? { kind: 'helix', ap: terraceDepth(i) ?? i.chamferDepth ?? 0.25 * D }
        : {
            kind: 'chamfer',
            depth: i.chamferDepth ?? 0,
            ...(i.chamferPassDepth === undefined ? {} : { ap: i.chamferPassDepth }),
            ...(i.chamferPlunge === undefined ? {} : { plunge: i.chamferPlunge }),
            ...(i.chamferOffset === undefined
              ? {}
              : {
                  offset: i.chamferOffset.offset,
                  ...(i.chamferOffset.limit === undefined
                    ? {}
                    : { offsetLimit: i.chamferOffset.limit }),
                }),
          }
    case 'line':
      // engraved-patterns.md § Toolpath: a V-bit by F10 at the deepest point, a tapered ball by F11
      // there (tapered-ball-nose.md § Feeds and speeds), else a full slot
      return i.tool.type === 'chamferMill'
        ? { kind: 'chamfer', depth: i.chamferDepth ?? 0 }
        : i.tool.type === 'taperedBallEndMill'
          ? { kind: 'taper', depth: i.chamferDepth ?? 0 }
          : { kind: 'slot' }
    case 'surfaceFinish':
      // DF1359: a spot goes straight down and swirls out in its own track
      return conePass(i) ? coneEngagement(i) : { kind: 'slot' }
    case 'mark':
      // DF234 LZ7: never asked (a mark has no tool); a slot keeps the type total
      return { kind: 'slot' }
  }
}

/** DF959: the depth one terrace of a bevel roughing cuts (mm); undefined for any other pass. */
function terraceDepth(
  i: Pick<FeedsInput, 'terraces' | 'chamferDepth'> & Partial<Pick<FeedsInput, 'overrides'>>,
): number | undefined {
  if (i.terraces === undefined) return undefined
  return Math.min(
    i.overrides?.stepdown?.canonical ?? i.terraces.stepdown,
    i.chamferDepth ?? Infinity,
  )
}

/** DF880: a pocket's or facing's operation cut by a cone: a decorative or slope pass's. */
const conePass = (i: Pick<FeedsInput, 'kind' | 'tool'>): boolean =>
  (i.kind === 'pocket' ||
    i.kind === 'profile' ||
    i.kind === 'facing' ||
    i.kind === 'surfaceFinish') &&
  (i.tool.type === 'chamferMill' || i.tool.type === 'taperedBallEndMill')

/**
 * DF880: the engagement of a V-bit (F10) or tapered ball (F11) on a decorative or slope pass of a
 * pocket or facing: at `chamferDepth`, else the full cone (a V-bit) or a 1 mm Line (a tapered
 * ball), the depths its recommended presets are stored for; a V-bit's F6 `ap` the slope pass's
 * stock to leave (`chamferPassDepth`: it skims the flank, DF157's one level).
 * Doc: docs/architecture/feeds-speeds.md#cones-on-decorative-and-slope-passes-hardening-df880
 */
function coneEngagement(
  i: Pick<FeedsInput, 'tool' | 'chamferDepth' | 'chamferPassDepth'>,
): Engagement {
  const t = i.tool
  if (t.type === 'taperedBallEndMill')
    return { kind: 'taper', depth: i.chamferDepth ?? PRESET_TAPER_DEPTH }
  const angle = t.angle.mapOr(90, (q) => q.canonical)
  return {
    kind: 'chamfer',
    depth: i.chamferDepth ?? chamferFullDepth(t.tipDiameterMm, angle, t.diameter.canonical),
    ...(i.chamferPassDepth === undefined ? {} : { ap: i.chamferPassDepth }),
  }
}

/** The `feeds.noData` warning when the calculator has no data for this tool and stock. */
export function calculatorNoData(
  i: Pick<FeedsInput, 'kind' | 'tool' | 'materialClass' | 'machine'>,
  data?: readonly MaterialRow[],
): Option<CuttingWarning> {
  const input = { ...i, engagement: engagementOf(i) }
  return data === undefined ? noDataFor(input) : noDataFor(input, data)
}

const HIDDEN: LockState = { state: 'hidden' }
/** Coupling warnings the final-value check re-runs on the values used (they replace these). */
const RECHECKED = new Set<FeedWarningCode>([
  'feeds.rubbing',
  'feeds.chipLoadHigh',
  'feeds.powerExceeded',
])

const perField = <T>(f: (field: FeedField) => T): Record<FeedField, T> =>
  Object.fromEntries(MILLING.map((k) => [k, f(k)])) as Record<FeedField, T>

/**
 * Resolves every field of the operation's cutting pass. Auto mode (requested and with data):
 * entered value, else the calculator's recommendation around the active locks (stepover: the
 * strategy's; stepdown: the strategy's when the calculator has none). Otherwise: entered value,
 * else preset, else the strategy fallback (stepdown/stepover). `data` is the material table
 * (tests may pass a fixture). `finish` is None: the finishing feed is the `walls` pass's
 * (`resolvePassFeeds`).
 */
export function resolveFeeds(input: FeedsInput, data?: readonly MaterialRow[]): ResolvedFeeds {
  if (input.tool.type === 'brush') return brushFeeds(input)
  const r = resolveOwn(input, data)
  if (input.boundedRows !== undefined) return narrowRows(r, input, data)
  if (input.clearing !== 'adaptive' || r.adaptive === undefined) return r
  const rated = offsetRated(r, input, data)
  // OP4: an entered stepdown is cut in whole levels
  const stepUp = input.overrides.stepdown === undefined ? input.slopePair?.stepUp : undefined
  return stepUp !== undefined && r.fields.stepdown.mapOr(false, (d) => stepUp < d.value)
    ? { ...rated, stepUp }
    : rated
}

/**
 * A brush's feeds: it cuts no chip, so no calculator and no preset: the values entered, else the
 * spindle off and the brush's own feed within the machine's and the tool's limits.
 * Doc: docs/modes/surface-finish.md#feeds-of-a-brush
 */
function brushFeeds(i: FeedsInput): ResolvedFeeds {
  const machine = withToolCaps(i.machine, i.tool)
  const limit = (f: (m: MachineLimits) => number) => machine.mapOr(Infinity, f)
  const own: Partial<Record<FeedField, number>> = {
    spindleSpeed: 0,
    feedRate: Math.min(
      BRUSH_FEED,
      limit((m) => m.maxFeedXY),
    ),
    plungeRate: Math.min(
      BRUSH_PLUNGE,
      limit((m) => m.maxFeedZ),
    ),
  }
  const { fields, warnings } = toolCapped(
    perField((f): Option<ResolvedFeed> => {
      const o = i.overrides[f]
      const v = own[f]
      if (v === undefined) return None
      return Some(o === undefined ? given(v, 'strategy', f) : given(o.canonical, 'override', f))
    }),
    i.tool,
  )
  return {
    applicable: DRILLING,
    fields,
    engagement: { kind: 'slot' },
    auto: { unavailable: 'a brush cuts no chip' },
    locked: [],
    recommended: perField<Option<number>>(() => None),
    locks: perField<LockState>(() => HIDDEN),
    chipLoad: None,
    used: None,
    finish: None,
    arc: None,
    concaveArcs: None,
    warnings,
    level: { value: DEFAULT_FEEDS_LEVEL, source: 'default' },
  }
}

/**
 * DF1178: the stepdown of a facing whose entered stepover is under half the tool: adaptive
 * clearing's at that engagement (F14, its limits, a metal's start load), when it is deeper than
 * the slot's and brings no new warning. Speed, stepover and at most the feed stay.
 * Doc: docs/plans/proposal-optimal-paths.md#narrow-facing-rows-df1178
 */
function narrowRows(
  r: ResolvedFeeds,
  i: FeedsInput,
  data: readonly MaterialRow[] | undefined,
): ResolvedFeeds {
  const { stepdown, stepover, feedRate, spindleSpeed } = r.fields
  if (stepdown.isNone() || stepover.isNone() || feedRate.isNone() || spindleSpeed.isNone()) return r
  const slot = stepdown.unwrap()
  const feed = feedRate.unwrap()
  if (slot.source !== 'calculator' || feed.source !== 'calculator') return r
  if (stepover.unwrap().source !== 'override') return r
  if (stepover.unwrap().value >= i.tool.diameter.canonical / 2) return r
  const { boundedRows: _rows, facingDepth: _depth, ...rest } = i
  const deep = resolveOwn(
    {
      ...rest,
      kind: 'pocket',
      clearing: 'adaptive',
      locked: (i.locked ?? []).filter((f) => f !== 'stepover'),
      ...i.boundedRows,
    },
    data,
  )
  const d = deep.fields
  if (d.stepdown.isNone() || d.feedRate.isNone() || d.spindleSpeed.isNone()) return r
  const at = d.stepdown.unwrap()
  if (at.source !== 'calculator' || at.value <= slot.value) return r
  if (Math.abs(d.spindleSpeed.unwrap().value - spindleSpeed.unwrap().value) > 1e-6) return r
  // DF157: many flutes clog in a closed cut; a facing's row is open on one side
  const known = new Set<string>(['feeds.manyFlutes', ...r.warnings.map((w) => w.code)])
  if (deep.warnings.some((w) => !known.has(w.code))) return r
  return {
    ...r,
    fields: {
      ...r.fields,
      stepdown: Some(at),
      ...(d.feedRate.unwrap().value < feed.value ? { feedRate: d.feedRate } : {}),
    },
    recommended: { ...r.recommended, stepdown: Some(at.value) },
    used: deep.used,
    firstRowStepdown: slot.value,
  }
}

/**
 * DF1070: an adaptive pass's slot values (its entry, its floor pass and every piece it cuts by
 * offset rings) are the offset pocket's own rating: the pass resolved as an offset pocket (or
 * profile) of the same tool, material, machine, stickout and level or load (adaptive's start load
 * replaced by `offsetLevel`), by the calculator alone (no preset, entered or locked value but the
 * spindle speed), which rates it as a slot (feeds-speeds.md § Engagement per strategy); at most the values the
 * pass uses (an entered or preset value already lower), the feeds scaled down to the pass's spindle
 * speed when it is lower (the same chip). Without calculator data: the values used, as before.
 * Doc: docs/architecture/feeds-speeds.md#load-slider-ac3
 */
function offsetRated(
  r: ResolvedFeeds,
  i: FeedsInput,
  data: readonly MaterialRow[] | undefined,
): ResolvedFeeds {
  const a = r.adaptive!
  const {
    clearing: _clearing,
    presetAdapts: _adapts,
    presetFits: _fits,
    finishPresets: _finishPresets,
    finishOverrides: _finishOverrides,
    offsetLevel,
    level: _level,
    load: _load,
    levelSource: _source,
    ...rest
  } = i
  const speed = i.overrides.spindleSpeed
  const off = resolveOwn(
    {
      ...rest,
      preset: None,
      overrides: speed === undefined ? {} : { spindleSpeed: speed },
      locked: (i.locked ?? []).filter((f) => f === 'spindleSpeed'),
      auto: true,
      ...(i.levelSource === 'adaptiveStart'
        ? offsetLevel === undefined
          ? {}
          : { level: offsetLevel, levelSource: 'machine' as const }
        : {
            ...(i.level === undefined ? {} : { level: i.level }),
            ...(i.load === undefined ? {} : { load: i.load }),
            ...(i.levelSource === undefined ? {} : { levelSource: i.levelSource }),
          }),
    },
    data,
  )
  const v = (f: FeedField) => off.fields[f].map((x) => x.value)
  const n = r.fields.spindleSpeed.map((x) => x.value)
  const k =
    n.isSome() && v('spindleSpeed').isSome()
      ? Math.min(1, n.unwrap() / v('spindleSpeed').unwrap())
      : 1
  return {
    ...r,
    adaptive: {
      ...a,
      slotFeedRate: v('feedRate').mapOr(a.slotFeedRate, (f) => Math.min(a.slotFeedRate, f * k)),
      slotPlungeRate: v('plungeRate').mapOr(a.slotPlungeRate, (f) =>
        Math.min(a.slotPlungeRate, f * k),
      ),
      slotStepdown: v('stepdown').mapOr(a.slotStepdown, (d) => Math.min(a.slotStepdown, d)),
      slotStepover: v('stepover').mapOr(a.slotStepover, (s) => Math.max(a.optimalLoad, s)),
    },
  }
}

/** `resolveFeeds` without DF1070's offset rating of an adaptive pass's slot values. */
function resolveOwn(input: FeedsInput, data?: readonly MaterialRow[]): ResolvedFeeds {
  // DF860: the tool's caps hold everything the calculator holds within the machine
  const i: FeedsInput = { ...input, machine: withToolCaps(input.machine, input.tool) }
  const level = i.level ?? DEFAULT_FEEDS_LEVEL
  const own: Scale = { level, ...(i.load === undefined ? {} : { load: i.load }) }
  const resolved = resolveAtLevel(i, own, true, data)
  if (level === DEFAULT_FEEDS_LEVEL && i.load === undefined) return resolved
  // rule 1 (proposal § Levels): a level never lowers the chip load, so never into rubbing. A
  // narrower stepover thins the chip where the feed cannot follow (a preset's feed, the feed
  // clamp): then the stepover stays normal's; if the chip is still thinner, all of normal's values.
  // AC3: below the conservative stop a load lowers the chip on purpose (never under the row's
  // minimum), so its reference is normal's depths at the load's chip
  const f = factorsOf(level, i.load)
  const reference: Scale =
    f.chip < 1
      ? { level: DEFAULT_FEEDS_LEVEL, factors: { ap: 1, ae: 1, rangePos: 0, chip: f.chip } }
      : { level: DEFAULT_FEEDS_LEVEL }
  const normal = resolveAtLevel(i, reference, true, data)
  const fzNormal = normal.used.map((u) => u.fz)
  const thinner = (r: ResolvedFeeds): boolean =>
    fzNormal.isSome() && r.used.mapOr(false, (u) => u.fz < fzNormal.unwrap() * (1 - 1e-9))
  if (!thinner(resolved)) return resolved
  const apOnly = resolveAtLevel(i, own, false, data)
  if (!thinner(apOnly)) return { ...apOnly, level: { ...apOnly.level, aeHeld: true } }
  return { ...normal, level: { ...resolved.level, held: true } }
}

/**
 * The level or load a resolution runs at; `factors` set the calculator's directly (the rubbing
 * guard's reference).
 */
interface Scale {
  readonly level: FeedsLevel
  readonly load?: number
  readonly factors?: LoadFactors
}

/** OP1: an adaptive pass's calculated stepdown or stepover held to the pair chosen by time. */
function timed(i: FeedsInput, f: FeedField, r: ResolvedFeed): ResolvedFeed {
  const pair = i.slopePair
  if (pair === undefined || i.clearing !== 'adaptive') return r
  const chosen = f === 'stepdown' ? pair.stepdown : f === 'stepover' ? pair.stepover : undefined
  if (chosen === undefined || (f === 'stepover' && i.overrides.stepover !== undefined)) return r
  const step = (value: number): DerivationStep => ({
    step: 'slopeTime',
    formula:
      pair.flat === true
        ? 'fastest pair within the rated load'
        : pair.stepUp !== undefined
          ? 'fastest pair within the rated load, each layer cut from its low end up the slope, slope finish included'
          : 'fastest pair within the rated load, slope finish included',
    inputs: {
      rated: r.value,
      seconds: pair.seconds,
      before: pair.before,
      ...(pair.stepUp === undefined ? {} : { stepUp: pair.stepUp }),
    },
    result: value,
    unit: 'mm',
  })
  // the stepover is the one the calculator was given (its step would call it entered)
  if (f === 'stepover') return { ...r, derivation: [step(r.value)] }
  const value = Math.min(r.value, chosen)
  return { ...r, value, derivation: [...(r.derivation ?? []), step(value)] }
}

/** The largest stepover a level may raise to (× D): the command's limit for pockets. */
const LEVEL_STEPOVER_CAP = 0.9

function resolveAtLevel(
  i: FeedsInput,
  scale: Scale,
  withAe: boolean,
  data?: readonly MaterialRow[],
): ResolvedFeeds {
  const { level } = scale
  // DF880: a decorative or slope pass's cone cuts at its speed, feed and plunge only (its
  // generator reads those, toolpath/requests/decor.ts), as a chamfer
  // DF959: a bevel roughing's terraces have a stepdown and a stepover
  const applicable =
    i.terraces !== undefined
      ? MILLING
      : i.slotStepdown !== undefined
        ? LINE
        : i.kind === 'drilling' || i.kind === 'chamfer' || i.kind === 'surfaceFinish' || conePass(i)
          ? DRILLING
          : i.kind === 'line'
            ? LINE
            : MILLING
  /** DF959, DF1338: the terraces' steps and a solid slot's, which only an entry changes. */
  const terraced = (f: FeedField): boolean =>
    (i.terraces !== undefined && (f === 'stepdown' || f === 'stepover')) ||
    (i.slotStepdown !== undefined && f === 'stepdown')
  const noData = calculatorNoData(i, data)
  const auto: AutoState = noData.isSome()
    ? { unavailable: noData.unwrap().message }
    : i.auto
      ? 'on'
      : 'off'
  // PW11: the level scales the stepover and a preset's or default stepdown (the calculator's
  // stepdown through `CuttingInput.level`); a raise only where the calculator owns the cut (auto
  // mode), a lowering everywhere; entered and locked values stay
  const factors = scale.factors ?? factorsOf(level, scale.load)
  const D = i.tool.diameter.canonical
  const aeScale = !withAe ? 1 : auto === 'on' ? factors.ae : Math.min(1, factors.ae)
  const apScale = Math.min(1, factors.ap)
  const scaleAe = (v: number): number =>
    aeScale === 1 ? v : Math.min(v * aeScale, Math.max(v, LEVEL_STEPOVER_CAP * D))
  /** DF1426: a level never raises the rings' default over half the tool (`clearingStep`). */
  const ringAe = (v: number): number => Math.min(scaleAe(v), Math.max(v, D / 2))
  const plain = engagementOf(i)
  const engagement: Engagement =
    plain.kind === 'stepover' ? { kind: 'stepover', ae: scaleAe(plain.ae) } : plain
  // AC3: an adaptive pass's optimal load comes from the calculator, which scales it itself
  const adaptive = engagement.kind === 'adaptive'
  const rings = (i.kind === 'pocket' || i.kind === 'profile') && !adaptive
  const base: CuttingInput = {
    tool: i.tool,
    materialClass: i.materialClass,
    engagement,
    machine: i.machine,
    ...(i.stickout === undefined ? {} : { stickout: i.stickout }),
    ...(i.keepChip === true ? { keepChip: true } : {}),
    ...(level === DEFAULT_FEEDS_LEVEL ? {} : { level }),
    ...(scale.load === undefined ? {} : { load: scale.load }),
    ...(scale.factors !== undefined
      ? { factors: adaptive && !withAe ? { ...scale.factors, ae: 1 } : scale.factors }
      : adaptive && !withAe
        ? { factors: { ...factors, ae: 1 } }
        : {}),
  }
  const run = (locked: LockedInputs): CuttingSuggestion =>
    data === undefined
      ? suggestCutting({ ...base, locked })
      : suggestCutting({ ...base, locked }, data)
  /** A preset's or the strategy's stepdown or stepover at the level. */
  const leveled = (f: FeedField, r: ResolvedFeed): ResolvedFeed =>
    f === 'stepover'
      ? { ...r, value: (rings && r.source === 'strategy' ? ringAe : scaleAe)(r.value) }
      : // a facing's default stepdown is its depth: one level, kept
        f === 'stepdown' && !(i.kind === 'facing' && r.source === 'strategy')
        ? { ...r, value: r.value * apScale }
        : r
  const locked = [...new Set(i.locked ?? [])].filter((f) => applicable.includes(f))
  const entered = (f: FeedField): Option<ResolvedFeed> => {
    const o = i.overrides[f]
    return o === undefined ? None : Some(given(o.canonical, 'override', f))
  }
  const strategy = (f: FeedField): Option<ResolvedFeed> =>
    f === 'stepover' && adaptive && noData.isNone()
      ? // AC3: adaptive's default stepover is the calculator's optimal load at the level
        run({}).stepover.map((v) => ({ ...given(v.value, 'strategy', f) }))
      : f === 'stepdown' || f === 'stepover'
        ? fallback(f, i).map((v) => {
            const r = given(v, 'strategy', f)
            return terraced(f) ? r : leveled(f, r)
          })
        : None
  const or = (a: Option<ResolvedFeed>, b: () => Option<ResolvedFeed>) => (a.isSome() ? a : b())
  const warnings: FeedWarning[] = []

  let fields: Record<FeedField, Option<ResolvedFeed>>
  let recommended = perField<Option<number>>(() => None)
  let locks = perField<LockState>(() => HIDDEN)
  let lockEngagement = engagement

  let presetPowerExceeded = false
  /** The locks the calculator used, for the final-value check (DF993). */
  let held: LockedInputs = {}
  if (auto !== 'on') {
    // DF882: a built-in's stepdown no deeper than the reach limit DF877/DF884 warn past
    const preset = presetUse(i, engagement, data, () => stickoutLimit(i, () => run({})))
    presetPowerExceeded = preset.powerExceeded
    const presetValue = (f: FeedField) =>
      terraced(f) ? None : preset.value(f).map((r) => leveled(f, r))
    fields = perField((f) =>
      applicable.includes(f) ? or(entered(f), () => or(presetValue(f), () => strategy(f))) : None,
    )
    if (i.auto && noData.isSome()) {
      // as before locks: the missing data matters when it leaves a field without a value
      if (applicable.some((f) => fields[f].isNone())) warnings.push(noData.unwrap())
      for (const f of locked)
        warnings.push(inactive(f, 'noData', 'the calculator has no data for this tool and stock.'))
    }
  } else {
    const lockable = lockableFields(i.kind)
    const limits: LockLimits = {
      tool: i.tool,
      machine: i.machine,
      drill: engagement.kind === 'drill',
      ...(i.reach === undefined ? {} : { maxStickout: i.reach }),
    }
    // Stored locks: active unless a rule breaks them now (then inactive, with a warning).
    const active: Record<string, number> = {}
    const broken = new Map<FeedField, LockIssue>()
    for (const f of locked) {
      const key = INPUT[f]
      if (key === undefined || !lockable.includes(f)) continue
      const v = i.overrides[f]?.canonical
      const why = lockIssue(key, v, limits)
      if (why.isSome()) broken.set(f, why.unwrap())
      // DF860: a locked feed above the tool's cap enters the calculator as the cap
      else if (v !== undefined) active[key] = key === 'vf' ? Math.min(v, capOf(i.tool).feed) : v
    }
    held = active
    const s = run(active)
    if (active['ae'] !== undefined && engagement.kind === 'stepover')
      lockEngagement = { kind: 'stepover', ae: active['ae'] }
    const recommendation = (sugg: CuttingSuggestion, f: FeedField): Option<ResolvedFeed> => {
      if (terraced(f)) return strategy(f)
      // AC3: adaptive's stepover is the calculator's optimal load
      if (f === 'stepover' && !(adaptive && sugg.stepover.isSome())) return strategy(f)
      const calc = sugg[f].map((v): ResolvedFeed =>
        timed(i, f, {
          value: v.value,
          unit: UNIT[f],
          source: 'calculator',
          derivation: v.derivation,
        }),
      )
      return f === 'stepdown' ? or(calc, () => strategy(f)) : calc
    }
    fields = perField((f) =>
      applicable.includes(f) ? or(entered(f), () => recommendation(s, f)) : None,
    )
    recommended = perField((f) => {
      if (!applicable.includes(f)) return None
      const key = INPUT[f]
      if (key !== undefined && active[key] !== undefined) {
        const { [key]: _own, ...others } = active
        return recommendation(run(others), f).map((r) => r.value)
      }
      return recommendation(s, f).map((r) => r.value)
    })
    locks = perField((f): LockState => {
      const key = INPUT[f]
      if (!applicable.includes(f) || key === undefined || !lockable.includes(f)) return HIDDEN
      if (locked.includes(f)) {
        const why = broken.get(f)
        return why === undefined ? { state: 'available' } : unavailable(why)
      }
      const v = fields[f].map((r) => r.value).unwrapOr(undefined as unknown as number)
      const why = lockIssue(key, v, limits)
      if (why.isSome()) return unavailable(why.unwrap())
      const power = powerLockIssue({ ...base, locked: { ...active, [key]: v } }, data)
      return power.isSome() ? unavailable(power.unwrap()) : { state: 'available' }
    })
    // The calculator's warnings matter only when it supplies a value.
    const used = applicable.some((f) => fields[f].mapOr(false, (v) => v.source === 'calculator'))
    if (used) warnings.push(...s.warnings.filter((w) => !RECHECKED.has(w.code)))
    for (const [f, why] of broken) warnings.push(inactive(f, why.rule, why.reason, why.params))
  }

  // DF860: the tool's caps hold every value, entered and preset ones included
  const capped = toolCapped(fields, i.tool)
  fields = capped.fields
  warnings.push(...capped.warnings)

  // TP4: a preset's or entered values clog as the calculator's do (its own warning is not repeated)
  if (!warnings.some((w) => w.code === 'feeds.manyFlutes'))
    manyFlutesWarning({ ...base, locked: held }, data).map((w) => warnings.push(w))

  // Final-value check on the values that will be used, entered ones included.
  const value = (f: FeedField) => fields[f].map((r) => r.value)
  let used: Option<CuttingDisplay> = None
  const values = valuesUsed(noData.isNone(), fields)
  if (values !== undefined) {
    const check: CuttingInput = { ...base, locked: held }
    const checked =
      data === undefined ? checkCutting(check, values) : checkCutting(check, values, data)
    // DF139: an adapted recommended preset's own values still above the budget at the chip-load
    // floor; an entered value warns as before
    const ownValues = !applicable.some((f) =>
      fields[f].mapOr(false, (v) => v.source === 'override'),
    )
    warnings.push(
      ...(presetPowerExceeded && ownValues ? checked.map(adaptedPowerWarning) : checked),
    )
    used = data === undefined ? cuttingAt(base, values) : cuttingAt(base, values, data)
  }

  const flutes = i.tool.fluteCount.canonical
  const arc =
    i.kind === 'drilling' &&
    engagement.kind === 'helix' &&
    i.boreDiameter !== undefined &&
    value('spindleSpeed').isSome() &&
    value('feedRate').isSome()
      ? arcFeedOf(
          i.boreDiameter,
          i.tool.diameter.canonical,
          flutes,
          value('spindleSpeed').unwrap(),
          value('feedRate').unwrap(),
          value('plungeRate').unwrapOr(value('feedRate').unwrap()),
        )
      : None
  // DF220 A3: the generators slow concave arcs of pockets and profiles (toolpath/path.ts)
  const concaveArcs: Option<ConcaveArcsFeed> =
    (i.kind === 'pocket' || i.kind === 'profile') && value('plungeRate').isSome()
      ? Some({ belowRadius: i.tool.diameter.canonical, floor: value('plungeRate').unwrap() })
      : None
  const chipLoad =
    fields.spindleSpeed.isSome() && fields.feedRate.isSome() && flutes > 0
      ? Some(fields.feedRate.unwrap().value / (fields.spindleSpeed.unwrap().value * flutes))
      : None
  return {
    applicable,
    fields,
    engagement: lockEngagement,
    auto,
    locked: auto === 'on' || i.auto ? locked : [],
    recommended,
    locks,
    chipLoad,
    used,
    finish: None,
    arc,
    concaveArcs,
    warnings,
    level: {
      value: scale.load === undefined ? level : nearestLevel(scale.load),
      source: i.levelSource ?? 'default',
      ...(scale.load === undefined ? {} : { load: scale.load }),
    },
    ...(adaptive ? adaptiveFeedsOf(fields, i.machine, ringAe(offsetStepover(i.tool))) : {}),
  }
}

/**
 * AC3: an adaptive pass's optimal load and slot values: here the values used (`resolveFeeds` then
 * rates them as the offset pocket's, DF1070 `offsetRated`); the slot stepover at least the
 * strategy's at the level.
 */
function adaptiveFeedsOf(
  fields: Readonly<Record<FeedField, Option<ResolvedFeed>>>,
  machine: Option<MachineLimits>,
  offsetStepover: number,
): { adaptive?: AdaptiveFeeds } {
  const value = (f: FeedField) => fields[f].map((r) => r.value)
  const feed = value('feedRate')
  const plunge = value('plungeRate')
  const stepdown = value('stepdown')
  const stepover = value('stepover')
  if (feed.isNone() || plunge.isNone() || stepdown.isNone() || stepover.isNone()) return {}
  return {
    adaptive: {
      optimalLoad: stepover.unwrap(),
      slotFeedRate: feed.unwrap(),
      slotPlungeRate: plunge.unwrap(),
      slotStepdown: stepdown.unwrap(),
      slotStepover: Math.max(stepover.unwrap(), offsetStepover),
      ...(machine.isSome() ? { maxFeed: machine.unwrap().maxFeedXY } : {}),
    },
  }
}

/**
 * One level of the level chart (PW11): the cutting pass's stepdown, stepover, feed and spindle
 * load at that level, and its removal rate `rate` (stepdown × stepover × feed rate over the fields
 * the kind has, mm³/min; a drilling: its feed) that scales the pass's time. Canonical units.
 */
export interface LevelRow {
  readonly level: FeedsLevel
  readonly stepdown: Option<number>
  readonly stepover: Option<number>
  readonly feedRate: Option<number>
  readonly spindleLoad: Option<number>
  readonly rate: Option<number>
  /** The level would lower the chip load, so it runs at normal's values (rule 1). */
  readonly held: boolean
}

/**
 * The cutting pass's values at each of the four levels (PW11, the level's (i) chart), from the
 * same resolution that makes the gCode (`resolveFeeds` with the level replaced).
 */
export function feedsLevels(i: FeedsInput, data?: readonly MaterialRow[]): LevelRow[] {
  // AC3: each level at its own stop (a load set on the pass is not the chart's)
  const { load: _load, ...atLevel } = i
  return FEEDS_LEVELS.map((level) => {
    const rows = i.boundedRows === undefined ? {} : { boundedRows: {} }
    const r = resolveFeeds({ ...atLevel, ...rows, level }, data)
    const value = (f: FeedField): Option<number> =>
      r.applicable.includes(f) ? r.fields[f].map((v) => v.value) : None
    const feed = value('feedRate')
    const depths = [value('stepdown'), value('stepover')].flatMap((o) => o.mapOr([], (v) => [v]))
    return {
      level,
      stepdown: value('stepdown'),
      stepover: value('stepover'),
      feedRate: feed,
      spindleLoad: r.used.andThen((u): Option<number> => u.spindleLoad),
      rate: feed.map((vf) => depths.reduce((a, v) => a * v, vf)),
      held: r.level.held === true,
    }
  })
}

/**
 * A pass's time at another level (PW11): its feed time scaled by the removal rates (the path is
 * as long as the volume over stepdown × stepover, run at the feed), its other time kept.
 * `seconds` the pass's time now, `feedShare` its share run at feed (0–1), `rate`/`rateNow` the
 * levels' rates. Undefined without both rates.
 */
export function levelSeconds(
  seconds: number,
  feedShare: number,
  rateNow: number | undefined,
  rate: number | undefined,
): number | undefined {
  if (rateNow === undefined || rate === undefined || !(rateNow > 0) || !(rate > 0)) return undefined
  const share = Math.min(1, Math.max(0, feedShare))
  return seconds * (1 - share) + seconds * share * (rateNow / rate)
}

/** The values the final-value check sees: speed and feed resolved, with calculator data. */
function valuesUsed(
  hasData: boolean,
  fields: Readonly<Record<FeedField, Option<ResolvedFeed>>>,
): CuttingValues | undefined {
  const value = (f: FeedField) => fields[f].map((r) => r.value)
  if (!hasData || value('spindleSpeed').isNone() || value('feedRate').isNone()) return undefined
  const ap = value('stepdown')
  const ae = value('stepover')
  const vp = value('plungeRate')
  return {
    n: value('spindleSpeed').unwrap(),
    vf: value('feedRate').unwrap(),
    ...(ap.isSome() ? { ap: ap.unwrap() } : {}),
    ...(ae.isSome() ? { ae: ae.unwrap() } : {}),
    // a plunged chamfer cuts at the plunge rate (F12, DF141)
    ...(vp.isSome() ? { vp: vp.unwrap() } : {}),
  }
}

/**
 * One factor behind a pass's feeds and its effect (proposal § Data and the "why"), e.g.
 * `{ factor: 'Plan machine', effect: 'Feed rate 2286 → 1500 mm/min (X/Y max feed)' }`. Canonical
 * units; shown under Why with the feeds level (PW11).
 */
export interface WhyFactor {
  readonly factor: string
  readonly effect: string
}

/**
 * One pass's resolved feeds (PW3): `ResolvedFeeds` with the pass's id and the factors behind
 * them. Doc: docs/plans/proposal-plan-workbench.md#per-pass-feeds
 */
export interface PassFeeds extends ResolvedFeeds {
  /** The pass's id within its plan operation (a derived pass: its type). */
  readonly pass: string
  readonly why: readonly WhyFactor[]
}

/** An operation's feeds: as one (`plan.operation.feeds.get`, findings) and per pass. */
export interface OperationFeeds {
  /**
   * The cutting pass's feeds with the `walls` pass's `finish` and warnings joined: the
   * operation's view until passes are shown (PW5).
   */
  readonly feeds: ResolvedFeeds
  /** One per pass, in the passes' order. */
  readonly passes: readonly PassFeeds[]
}

/**
 * Feeds per pass (PW3, proposal § Per-pass feeds), from the operation's inputs (per-pass inputs
 * are PW4's): every cutting pass resolves as the operation (`resolveFeeds`, at the operation's
 * engagement and with its preset, overrides and locks; spindle speed is shared until PW6); a
 * `walls` pass takes the DF74 finishing feed as its feed rate, at the values the cutting pass
 * uses and its own allowance and finish stepdown, with the `finishRubbing` check. A walls pass
 * without data or allowance runs at the cutting pass's feed rate.
 * Doc: docs/architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74
 */
export function resolvePassFeeds(
  input: FeedsInput,
  passes: readonly PassShape[],
  data?: readonly MaterialRow[],
): OperationFeeds {
  const i: FeedsInput = { ...input, machine: withToolCaps(input.machine, input.tool) }
  const resolved = resolveFeeds(i, data)
  const main = { ...resolved, warnings: [...resolved.warnings, ...farAboveOwn(i, resolved, data)] }
  const mainWhy = whyOf(i, main)
  const out = passes.map((p): PassFeeds => {
    if (p.type === 'walls') {
      const own = wallsFeeds(i, main, p.id, p.enabled ? p.params : undefined, data, mainWhy)
      const under = entered(own, i.finishPresets?.walls, i.tool, 'preset')
      const f = rubbingAsEntered(entered(under, i.finishOverrides?.walls, i.tool), own, i)
      return p.enabled ? farAboveFinish(f, [own, under], 'Walls pass') : f
    }
    if (p.type === 'floor') {
      const own = floorFeeds(main, p.id, p.params, mainWhy, i.tool)
      const under = entered(own, i.finishPresets?.floor, i.tool, 'preset')
      const f = entered(under, i.finishOverrides?.floor, i.tool)
      return p.enabled ? farAboveFinish(f, [own, under], 'Floor pass') : f
    }
    return { ...main, pass: p.id, why: mainWhy }
  })
  const walls = out.find((f) => f.finish.isSome())
  // DF860: a finishing pass's own entry held at the tool's cap is said on the operation too
  const capped = out.flatMap((f, k) =>
    f === walls || (passes[k]?.type !== 'walls' && passes[k]?.type !== 'floor')
      ? []
      : f.warnings.filter(
          (w) =>
            w.rule === 'toolMaxFeed' || w.rule === 'toolMaxPlunge' || w.code === 'feeds.farAbove',
        ),
  )
  const joined = [...main.warnings, ...(walls?.warnings ?? []), ...capped]
  return {
    feeds:
      walls === undefined
        ? { ...main, warnings: joined }
        : { ...main, finish: walls.finish, warnings: joined },
    passes: out,
  }
}

/**
 * SF4: an entered value more than this many times the suggested one warns. DF131's cut, stopped for
 * tearing the metal, ran at 2.1 × the stepdown the calculator gives now.
 * Doc: docs/architecture/feeds-speeds.md#entered-values-far-above-the-suggestion-sf4
 */
export const FAR_ABOVE = 2

/** What can go wrong at too high a value of a field. */
const FAR_ABOVE_RISK: Readonly<Record<FeedField | 'helixPitch', string>> = {
  spindleSpeed: 'the tool may burn or overheat',
  feedRate: 'the tool may break',
  plungeRate: 'the tool may break as it goes down',
  stepdown: 'the tool may break',
  stepover: 'the tool may break',
  helixPitch: 'the tool may break as it goes down',
}

/**
 * SF4 `feeds.farAbove`: `value` was entered and is over `FAR_ABOVE` × `suggested`; undefined below.
 * A warning, never an error: a proven value stays usable and can be dismissed. Its `scope` holds
 * the value, so another far value brings a dismissed warning back.
 */
export function farAbove(
  field: FeedField | 'helixPitch',
  value: number,
  suggested: number,
  pass?: string,
): FeedWarning | undefined {
  if (!(suggested > 0) || !(value > FAR_ABOVE * suggested * (1 + 1e-9))) return undefined
  const label = field === 'helixPitch' ? 'Helix pitch' : FEED_FIELD_LABEL[field]
  const unit = field === 'helixPitch' ? 'mm' : UNIT[field]
  const digits = unit === 'mm' ? 3 : 0
  const times = value / suggested
  return {
    code: 'feeds.farAbove',
    severity: 'warning',
    message: `${pass === undefined ? '' : `${pass}: `}${label} ${num(value, digits)} ${unit} is ${num(times, 1)} × the suggested ${num(suggested, digits)} ${unit}: ${FAR_ABOVE_RISK[field]}.`,
    params: { value, suggested, times, scope: nameToken(pass ?? '', String(value)) },
    ...(field === 'helixPitch' ? {} : { field }),
  }
}

/**
 * SF4: `farAbove` for a cutting pass's entered values. The suggestion is the largest of what the
 * calculator gives on its own, around the pass's other entered values, and the preset in use: a
 * value is far only when nothing in the plan speaks for it. An adaptive pass's stepdown is
 * suggested at its entered stepover only (the equal-force rule); that stepover is a risk of its
 * own only at a preset's stepdown, which does not follow it. A pocket's rings may be as wide as
 * the tool, so their stepover is not compared.
 */
function farAboveOwn(
  i: FeedsInput,
  r: ResolvedFeeds,
  data: readonly MaterialRow[] | undefined,
): FeedWarning[] {
  if (i.tool.type === 'brush') return []
  const source = (f: FeedField) => r.fields[f].mapOr(undefined, (v) => v.source)
  const typed = r.applicable.filter((f) => source(f) === 'override')
  const adaptive = i.clearing === 'adaptive'
  const terraces = i.terraces !== undefined
  const judged = typed.filter(
    (f) => f !== 'stepover' || terraces || (adaptive && source('stepdown') === 'preset'),
  )
  if (judged.length === 0) return []
  const calculated = (locked: readonly FeedField[]) =>
    resolveOwn(
      {
        ...i,
        preset: None,
        auto: true,
        overrides: Object.fromEntries(locked.map((f) => [f, i.overrides[f]!])),
        locked,
      },
      data,
    )
  const alone = calculated([])
  const preset = i.auto ? undefined : resolveOwn({ ...i, overrides: {}, locked: [] }, data)
  /** Whether a strategy's default of `f` is a suggestion: a bevel's or slot's steps, a load. */
  const steps = (f: FeedField, x: ResolvedFeeds): boolean =>
    f === 'stepdown'
      ? terraces || i.slotStepdown !== undefined
      : f === 'stepover' && (terraces || x.auto === 'on')
  const own = (f: FeedField, x: ResolvedFeeds | undefined): number =>
    x === undefined
      ? 0
      : x.fields[f].mapOr(0, (v) => (v.source !== 'strategy' || steps(f, x) ? v.value : 0))
  return judged.flatMap((f) => {
    const value = r.fields[f].unwrap().value
    const at =
      adaptive && f === 'stepdown' && typed.includes('stepover') ? calculated(['stepover']) : alone
    const first = Math.max(own(f, at), own(f, preset))
    // the usual case ends here: near the suggestion
    if (farAbove(f, value, first) === undefined) return []
    const others = typed.filter((o) => o !== f)
    const around = others.length === 0 ? 0 : own(f, calculated(others))
    const w = farAbove(f, value, Math.max(first, around))
    return w === undefined ? [] : [w]
  })
}

/** SF4: `f` with `farAbove` for a finishing pass's entered values, against `own` ones. */
function farAboveFinish(f: PassFeeds, own: readonly PassFeeds[], pass: string): PassFeeds {
  const found = FEED_FIELDS.flatMap((field) => {
    // a finishing stepover is a question of the surface, not of the tool
    if (field === 'stepover') return []
    if (!f.fields[field].mapOr(false, (v) => v.source === 'override')) return []
    const suggested = Math.max(...own.map((o) => o.fields[field].mapOr(0, (v) => v.value)))
    const w = farAbove(field, f.fields[field].unwrap().value, suggested, pass)
    return w === undefined ? [] : [w]
  })
  return found.length === 0 ? f : { ...f, warnings: [...f.warnings, ...found] }
}

/** A finishing pass's resolution with its own entries, recommendations and locks hidden. */
const finishShared = (main: ResolvedFeeds, pass: string, why: readonly WhyFactor[]): PassFeeds => ({
  ...main,
  recommended: perField<Option<number>>(() => None),
  locks: perField<LockState>(() => HIDDEN),
  locked: [],
  used: None,
  arc: None,
  warnings: [],
  pass,
  why,
})

/**
 * PW6: a `floor` pass's feeds: the cutting pass's values at the floor allowance as its
 * stepdown (one level), until its own calculator engagement (with the feeds levels, PW11).
 */
function floorFeeds(
  main: ResolvedFeeds,
  pass: string,
  { floorAllowance: allowance, floorPattern }: FloorParams,
  mainWhy: readonly WhyFactor[],
  tool: Tool,
): PassFeeds {
  // FP1: a covering pattern's stepover is a finish's, whatever the clearing steps
  const cover = isCoverPattern(floorPattern) && main.fields.stepover.isSome()
  const own = cover
    ? coverStepover({
        diameter: tool.diameter.canonical,
        cornerRadius: tool.cornerRadius.mapOr(0, (q) => q.canonical),
      })
    : undefined
  // AC3: after an adaptive clearing the floor is cut by offset rings: at the slot values
  const { adaptive: a, ...shared } = finishShared(main, pass, [
    ...mainWhy,
    { factor: 'Floor pass', effect: `Stepdown ${num(allowance, 3)} mm: the floor allowance` },
    ...(own === undefined
      ? []
      : [{ factor: 'Pattern', effect: `Stepover ${num(own, 3)} mm: 40 % of the tool Ø` }]),
  ])
  const slot = (f: Option<ResolvedFeed>, value: number | undefined): Option<ResolvedFeed> =>
    value === undefined ? f : f.map((r) => ({ value, unit: r.unit, source: r.source }))
  return {
    ...shared,
    finish: None,
    fields: {
      ...main.fields,
      feedRate: slot(main.fields.feedRate, a?.slotFeedRate),
      plungeRate: slot(main.fields.plungeRate, a?.slotPlungeRate),
      stepover:
        own === undefined
          ? slot(main.fields.stepover, a?.slotStepover)
          : Some({ value: own, unit: 'mm', source: 'strategy' }),
      stepdown: main.fields.stepdown.isSome()
        ? Some({ value: allowance, unit: 'mm', source: 'strategy' })
        : main.fields.stepdown,
    },
  }
}

/**
 * PW6: a finishing pass's feeds with the values entered for it (source `override`), its chip
 * load recomputed; unchanged without any. PW12: also a preset's values applied to it (`preset`).
 */
function entered(
  f: PassFeeds,
  values: Overrides | undefined,
  tool: Tool,
  source: 'override' | 'preset' = 'override',
): PassFeeds {
  if (values === undefined || Object.keys(values).length === 0) return f
  const fields: Record<FeedField, Option<ResolvedFeed>> = { ...f.fields }
  const why: WhyFactor[] = [...f.why]
  for (const field of FEED_FIELDS) {
    const q = values[field]
    if (q === undefined || f.fields[field].isNone()) continue
    fields[field] = Some({ value: q.canonical, unit: UNIT[field], source })
    why.push({
      factor: source === 'preset' ? 'Preset' : 'Entered',
      effect: FEED_FIELD_LABEL[field],
    })
  }
  // DF860: a finishing pass's own entry or preset is held at the tool's cap too
  const held = toolCapped(fields, tool)
  const n = held.fields.spindleSpeed.map((v) => v.value).unwrapOr(0)
  const vf = held.fields.feedRate.map((v) => v.value).unwrapOr(0)
  const z = tool.fluteCount.canonical
  return {
    ...f,
    fields: held.fields,
    why,
    warnings: [...f.warnings, ...held.warnings],
    chipLoad: n > 0 && z > 0 ? Some(vf / (n * z)) : f.chipLoad,
  }
}

/** DF860: the tool's caps (mm/min; Infinity: none). */
export function capOf(tool: Pick<Tool, 'maxFeedRate' | 'maxPlungeRate'>): {
  readonly feed: number
  readonly plunge: number
} {
  return {
    feed: tool.maxFeedRate.mapOr(Infinity, (q) => q.canonical),
    plunge: tool.maxPlungeRate.mapOr(Infinity, (q) => q.canonical),
  }
}

/**
 * DF860: `fields` with the feed rate held at the tool's `maxFeedRate` and the plunge rate at its
 * `maxPlungeRate` (also at `maxFeedRate`), and a `feeds.feedClamped` finding (rule `toolMaxFeed`,
 * `toolMaxPlunge`) for each entered (a warning) or preset (a note) value held; a calculator's or
 * strategy's value is held without one (the calculator already works within the caps).
 * Doc: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860
 */
function toolCapped(
  fields: Readonly<Record<FeedField, Option<ResolvedFeed>>>,
  tool: Pick<Tool, 'maxFeedRate' | 'maxPlungeRate'>,
): { fields: Record<FeedField, Option<ResolvedFeed>>; warnings: FeedWarning[] } {
  const cap = capOf(tool)
  const out: Record<FeedField, Option<ResolvedFeed>> = { ...fields }
  const warnings: FeedWarning[] = []
  const hold = (field: 'feedRate' | 'plungeRate', max: number, rule: string) => {
    const r = fields[field]
    if (r.isNone() || !(r.unwrap().value > max * (1 + 1e-9))) return
    const v = r.unwrap()
    out[field] = Some({ ...v, value: max })
    if (v.source !== 'override' && v.source !== 'preset') return
    const what = field === 'feedRate' ? 'feed rate' : 'plunge rate'
    const of = field === 'feedRate' ? 'max feed' : 'max plunge rate'
    warnings.push({
      code: 'feeds.feedClamped',
      severity: v.source === 'override' ? 'warning' : 'info',
      message:
        v.source === 'override'
          ? `The entered ${what} (${num(v.value, 1)} mm/min) runs at the tool's ${of}, ${num(max, 1)} mm/min.`
          : `The preset's ${what} (${num(v.value, 1)} mm/min) runs at the tool's ${of}, ${num(max, 1)} mm/min.`,
      params: { value: v.value, max },
      field,
      rule,
    })
  }
  hold('feedRate', cap.feed, 'toolMaxFeed')
  hold('plungeRate', Math.min(cap.plunge, cap.feed), 'toolMaxPlunge')
  return { fields: out, warnings }
}

/** A `walls` pass's feeds: the cutting pass's, its feed rate the DF74 finishing feed. */
function wallsFeeds(
  i: FeedsInput,
  main: ResolvedFeeds,
  pass: string,
  params: WallsParams | undefined,
  data: readonly MaterialRow[] | undefined,
  mainWhy: readonly WhyFactor[],
): PassFeeds {
  // no recommendations or locks of its own; entered values come on top (PW6, `entered`)
  const shared = finishShared(main, pass, mainWhy)
  if (params === undefined || !(params.finishAllowance > 0))
    return { ...shared, why: [...mainWhy, { factor: 'Finishing pass', effect: 'off' }] }
  const values = valuesUsed(typeof main.auto !== 'object', main.fields)
  const base: CuttingInput = {
    tool: i.tool,
    materialClass: i.materialClass,
    engagement: engagementOf(i),
    machine: i.machine,
  }
  const finishAt = (v: CuttingValues): Option<FinishingFeed> =>
    data === undefined
      ? finishingAt(base, v, params.finishAllowance, params.finishStepdown)
      : finishingAt(base, v, params.finishAllowance, params.finishStepdown, data)
  let finish: Option<FinishingFeed> = values === undefined ? None : finishAt(values)
  // DF993: at the max feed the thinned finishing chip has no room for the speed that keeps the
  // spindle's torque: the pass runs at the speed the feed alone gives
  let n = values?.n ?? 0
  if (values !== undefined && finish.mapOr(false, (f) => f.clamped)) {
    const slow = resolveFeeds({ ...i, keepChip: true }, data).fields.spindleSpeed
    if (slow.mapOr(false, (v) => v.value < n)) {
      n = slow.unwrap().value
      finish = finishAt({ ...values, n })
    }
  }
  if (finish.isNone() || values === undefined)
    return {
      ...shared,
      why: [
        ...mainWhy,
        { factor: 'Finishing pass', effect: 'no calculator data: the cutting feed rate' },
      ],
    }
  const f = finish.unwrap()
  const flutes = i.tool.fluteCount.canonical
  const why: WhyFactor[] = [
    ...mainWhy,
    {
      factor: 'Finishing pass',
      effect:
        `Feed rate ${num(f.feedRate, 1)} mm/min: chip thinning ${num(f.chipThinning, 2)}× ` +
        `at the ${num(f.allowance, 3)} mm allowance`,
    },
  ]
  if (n < values.n)
    why.push({ factor: 'Chip load', effect: `Spindle speed ${num(n, 0)} rpm: the thinned chip` })
  if (f.clamped)
    why.push({ factor: 'Machine limit', effect: `feed capped at ${num(f.feedRate, 0)} mm/min` })
  return {
    ...shared,
    fields: {
      ...main.fields,
      ...(n < values.n
        ? { spindleSpeed: main.fields.spindleSpeed.map((r) => ({ ...r, value: n })) }
        : {}),
      feedRate: Some({ value: f.feedRate, unit: 'mm/min', source: 'calculator' }),
    },
    chipLoad: flutes > 0 ? Some(f.feedRate / (n * flutes)) : None,
    finish,
    // DF74: whether the feed limit makes the finishing pass rub
    warnings: finishRubs(f) ? [finishRubbing(f, n, i.tool, i.machine)] : [],
    why,
  }
}

/**
 * DF1010: in metal the `finishRubbing` finding of a finishing pass with its own entered or preset
 * values (`f`; `own` without them) is judged at those, so entering its fix clears it.
 * Doc: docs/architecture/feeds-speeds.md#the-finishing-passs-speed-fix-in-metal-hardening-df1010
 */
function rubbingAsEntered(f: PassFeeds, own: PassFeeds, i: FeedsInput): PassFeeds {
  if (f === own || own.finish.isNone()) return f
  const finish = own.finish.unwrap()
  if (finish.torqueChip === undefined) return f
  const n = f.fields.spindleSpeed.mapOr(0, (v) => v.value)
  const vf = f.fields.feedRate.mapOr(0, (v) => v.value)
  if (!(n > 0 && vf > 0)) return f
  const fz = vf / (n * i.tool.fluteCount.canonical * finish.chipThinning)
  const at: FinishingFeed = { ...finish, feedRate: vf, fz }
  return {
    ...f,
    warnings: [
      ...f.warnings.filter((w) => w.rule !== 'finishRubbing'),
      ...(finishRubs(at) ? [finishRubbing(at, n, i.tool, i.machine, finish.feedRate)] : []),
    ],
  }
}

const REASON: Readonly<Record<AdaptedField['reason'], string>> = {
  spindleRange: 'spindle range',
  maxFeedRate: 'X/Y max feed',
  maxFeedRateZ: 'Z max feed',
  power: 'spindle power',
  chipLoad: 'chip load',
  stickout: 'long stickout',
}

/** Derivation steps that limit a calculator value, as Why factors. */
const LIMIT_STEP: Readonly<Partial<Record<DerivationStep['step'], string>>> = {
  rigidity: 'Machine rigidity',
  fluteLength: 'Flute length',
  power: 'Spindle power',
  rpmClamp: 'Spindle range',
  feedClamp: 'Machine limit',
  cap: 'Cap',
  // DF877, DF876
  stickout: 'Long stickout',
  toolCap: 'Tool max feed',
  // DF993
  torque: 'Spindle torque',
}

/**
 * DF877/DF884: the tool's reach limit for the long stickout (the maker's depth × the reach
 * factor, `CuttingSuggestion.stickoutLimit`); undefined when the stickout does not derate.
 */
function stickoutLimit(i: FeedsInput, calculator: () => CuttingSuggestion): number | undefined {
  const L = i.stickout
  if (L === undefined || stickoutFactor(i.tool.diameter.canonical, L) >= 1) return undefined
  const c = calculator()
  return c.stepdown.isSome() ? c.stickoutLimit : undefined
}

/** DF860: `value` (mm/min) is one of the tool's caps. */
function atToolCap(tool: Tool, value: number, unit: string): boolean {
  if (unit !== 'mm/min') return false
  const cap = capOf(tool)
  const near = (c: number) => Number.isFinite(c) && Math.abs(value - c) <= 1e-6 * c
  return near(cap.feed) || near(cap.plunge)
}

/** The factors behind the cutting pass's feeds: their source, locks, adaptation and limits. */
function whyOf(i: FeedsInput, r: ResolvedFeeds): readonly WhyFactor[] {
  const out: WhyFactor[] = []
  // PW11: the level first ("Level conservative · a_p 0.6× · a_e 0.75×"); AC3: or the load
  // ("Load 50 % · a_p 0.5× · a_e 0.63× · chip load 0.71 of its position")
  const load = r.level.load
  if (load !== undefined) {
    const f = factorsOf(r.level.value, load)
    const stop = levelAtLoad(load)
    const of = r.level.source === 'adaptiveStart' ? ' (adaptive start)' : ''
    out.push({
      factor: `Load ${load} %${stop === undefined ? '' : ` · ${FEEDS_LEVEL_LABEL[stop].toLowerCase()}`}${of}`,
      effect:
        r.level.held === true
          ? 'held at normal: it would thin the chip'
          : [
              `a_p ${num(f.ap, 2)}×`,
              r.level.aeHeld === true ? 'a_e kept: it would thin the chip' : `a_e ${num(f.ae, 2)}×`,
              ...(f.rangePos > 0 ? [`chip load +${num(f.rangePos, 3)} of its range`] : []),
              ...(f.chip < 1 ? [`chip load lowered: ${num(f.chip, 2)} of its position`] : []),
            ].join(' · '),
    })
  } else if (r.level.value !== DEFAULT_FEEDS_LEVEL) {
    const f = factorsOf(r.level.value)
    const of = r.level.source === 'machine' ? ' (machine)' : ''
    out.push({
      factor: `Level ${FEEDS_LEVEL_LABEL[r.level.value].toLowerCase()}${of}`,
      effect:
        r.level.held === true
          ? 'held at normal: it would thin the chip'
          : [
              `a_p ${f.ap}×`,
              r.level.aeHeld === true ? 'a_e kept: it would thin the chip' : `a_e ${f.ae}×`,
              ...(f.rangePos > 0 ? [`chip load +${f.rangePos} of its range`] : []),
            ].join(' · '),
    })
  }
  const fields = r.applicable.flatMap((f) => r.fields[f].mapOr([], (v) => [{ f, v }]))
  const has = (s: FeedSource) => fields.some(({ v }) => v.source === s)
  if (has('calculator')) out.push({ factor: 'Calculator', effect: `${i.materialClass} data` })
  // AC3: adaptive's bounded engagement and equal-force stepdown
  if (r.adaptive !== undefined) {
    const D = i.tool.diameter.canonical
    const thinning = r.used.mapOr(undefined, (u) => u.chipThinning)
    out.push({
      factor: 'Adaptive',
      effect: [
        `a_e ${num(r.adaptive.optimalLoad / D, 3)} D`,
        ...(thinning !== undefined && thinning > 1 ? [`chip thinning ×${num(thinning, 2)}`] : []),
      ].join(' · '),
    })
    const f14 = r.fields.stepdown.mapOr(undefined, (v) =>
      v.source === 'calculator' ? v.derivation?.find((d) => d.step === 'F14') : undefined,
    )
    const apSlot = f14?.inputs['apSlot']
    if (f14 !== undefined && typeof apSlot === 'number' && apSlot > 0)
      out.push({
        factor: 'Equal force',
        effect: `a_p ${num(f14.result, 2)} mm (${num(f14.result / apSlot, 1)} × slot)`,
      })
  }
  if (has('preset'))
    i.preset.map((p) =>
      out.push({
        factor: `Preset ${p.name}`,
        effect:
          p.recommended !== true
            ? 'stored values'
            : followsDepth(engagementOf(i))
              ? 'recommended, at the cut depth'
              : 'recommended',
      }),
    )
  for (const { f, v } of fields) {
    const label = FEED_FIELD_LABEL[f]
    if (v.source === 'override')
      out.push({ factor: r.locked.includes(f) ? 'Locked' : 'Entered', effect: label })
    if (v.source === 'strategy')
      out.push({ factor: 'Default', effect: `${label} ${num(v.value, 3)} ${v.unit}` })
    if (v.adapted !== undefined)
      out.push({
        factor: 'Plan machine',
        effect:
          `${label} ${num(v.adapted.from, 1)} → ${num(v.value, 1)} ${v.unit} ` +
          `(${REASON[v.adapted.reason]})`,
      })
    for (const step of v.derivation ?? []) {
      // DF860: a feed clamp at the tool's own cap (`withToolCaps`) is the tool's limit
      const factor =
        step.step === 'feedClamp' && atToolCap(i.tool, step.result, step.unit)
          ? 'Tool max feed'
          : LIMIT_STEP[step.step]
      // a step of this field's own value (a feed's derivation also holds its speed's steps)
      if (factor !== undefined && step.unit === v.unit)
        out.push({
          factor,
          effect: `${label} ${num(step.result, v.unit === 'mm' ? 3 : 0)} ${step.unit}`,
        })
    }
  }
  // PW11 (Why shown): each factor once
  return out.filter(
    (w, k) => out.findIndex((o) => o.factor === w.factor && o.effect === w.effect) === k,
  )
}

/**
 * The finishing pass warns below this share of the data minimum (DF74): a light finishing cut
 * between it and the minimum is left alone, the research case (0.055 of 0.127 mm) is below it.
 * Doc: docs/architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74
 */
export const FINISH_RUBBING_FRACTION = 0.5

/** DF74: the feed limit makes the finishing pass rub. */
const finishRubs = (f: FinishingFeed): boolean =>
  f.clamped && f.fz < FINISH_RUBBING_FRACTION * f.minimum * (1 - 1e-9)

/** A number for a message: at most `digits` decimals, trailing zeros dropped. */
const num = (v: number, digits: number): string => String(Number(v.toFixed(digits)))

/**
 * `feeds.rubbing` rule `finishRubbing` (DF74): the machine's feed limit holds the finishing feed
 * below the one that keeps the chip load, and the finishing chip falls below the data minimum.
 * The message names the fixes that work at the values used: a larger allowance, a lower locked
 * spindle speed (metal, DF1010: the finishing pass's own, `finishSpeed`), fewer flutes at this
 * speed. `maxFeed` is the limit, `f.feedRate` the feed that runs. Without any (DF571) it is a note
 * naming the X/Y feed limit that would make a real chip.
 * Doc: docs/architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74
 */
function finishRubbing(
  f: FinishingFeed,
  n: number,
  tool: Tool,
  machine: Option<MachineLimits>,
  maxFeed: number = f.feedRate,
): FeedWarning {
  const D = tool.diameter.canonical
  const z = tool.fluteCount.canonical
  const params: Record<string, number> = {
    chipLoad: f.fz,
    minimum: f.minimum,
    finishAllowance: f.allowance,
    finishFeedRate: f.feedRate,
    maxFeedRate: maxFeed,
  }
  const fixes: string[] = []
  // F3 inverted: the radial engagement whose thinning still leaves the minimum at this feed
  const k = maxFeed / (n * z * f.minimum)
  if (k > 1) {
    const a = Math.ceil(((D * (1 - Math.sqrt(1 - 1 / (k * k)))) / 2) * 10) / 10
    if (a < D / 2) {
      params['allowanceForMinimum'] = a
      fixes.push(`a finishing allowance of at least ${num(a, 1)} mm`)
    }
  }
  const nMin = Math.floor(maxFeed / (z * f.chipThinning * f.minimum) / 10) * 10
  if (f.torqueChip !== undefined) {
    finishSpeed(f, n, z, maxFeed, f.torqueChip, machine).map((own) => {
      params['finishSpindleSpeed'] = own
      fixes.push(`a spindle speed of ${own} rpm for the finishing pass`)
    })
  } else if (nMin >= machine.mapOr(0, (m) => m.minSpeed) && nMin > 0) {
    params['spindleSpeedForMinimum'] = nMin
    fixes.push(`a spindle speed of at most ${nMin} rpm`)
  }
  const zMax = Math.floor((z * f.fz) / f.minimum + 1e-9)
  if (zMax >= 1 && zMax < z) {
    params['flutesForMinimum'] = zMax
    fixes.push(`a tool with ${zMax} ${zMax === 1 ? 'flute' : 'flutes'} at this spindle speed`)
  }
  const list =
    fixes.length <= 1
      ? (fixes[0] ?? '')
      : `${fixes.slice(0, -1).join(', ')} or ${fixes[fixes.length - 1]!}`
  // DF571 (UX audit 2026-12-10 3 § C): with no setting that helps, the rub is the most this tool
  // and machine can do: a note naming what would help (a faster X/Y feed), not a standing warning
  const need = Math.ceil((n * z * f.chipThinning * f.minimum) / 100) * 100
  if (fixes.length === 0) params['feedRateForMinimum'] = need
  // DF877 (wording): the tool's own max feed binds, not the machine's X/Y limit
  const toolCap =
    machine.mapOr(false, (m) => m.toolFeed === true) && atToolCap(tool, maxFeed, 'mm/min')
  if (toolCap) params['toolMaxFeed'] = maxFeed
  const fix =
    list.length > 0
      ? ` ${list[0]!.toUpperCase()}${list.slice(1)} makes a real chip.`
      : toolCap
        ? ` Nothing better at the tool's max feed: ${need} mm/min would make a real chip at this ` +
          `spindle speed.`
        : ` Nothing better with this tool on this machine: an X/Y feed limit of ${need} mm/min ` +
          `would make a real chip at this spindle speed.`
  const limit = toolCap
    ? `the tool's max feed ${num(maxFeed, 0)} mm/min`
    : `the machine's ${num(maxFeed, 0)} mm/min feed limit (X/Y)`
  return {
    code: 'feeds.rubbing',
    rule: 'finishRubbing',
    severity: fixes.length === 0 ? 'info' : 'warning',
    field: 'spindleSpeed',
    message:
      `Finishing pass rubs: radial chip thinning at the ${num(f.allowance, 3)} mm finishing ` +
      `allowance leaves ${num(f.fz, 3)} mm chips, under the ${num(f.minimum, 3)} mm minimum, and ` +
      `${limit} stops a faster finishing feed.` +
      fix,
    params,
  }
}

/**
 * DF1010: the finishing pass's own speed that ends the rubbing in metal: half the spindle's top
 * speed (`torqueSpeed`'s floor, DF981, DF993) when the chip has room for it; None when only a
 * speed below that would do.
 * Doc: docs/architecture/feeds-speeds.md#the-finishing-passs-speed-fix-in-metal-hardening-df1010
 */
function finishSpeed(
  f: FinishingFeed,
  n: number,
  z: number,
  vf: number,
  torqueChip: number,
  machine: Option<MachineLimits>,
): Option<number> {
  if (machine.isNone()) return None
  const { minSpeed, maxSpeed } = machine.unwrap()
  // the chip the finding itself accepts
  const least = Math.max(torqueChip, FINISH_RUBBING_FRACTION * f.minimum)
  const own = Math.floor(torqueSpeed({ n0: n, maxSpeed, vf, z, k: f.chipThinning, least }))
  const floor = Math.floor(maxSpeed * TORQUE_SPEED_SHARE)
  return own >= floor && own >= minSpeed && own < n ? Some(own) : None
}

/**
 * DF139: `feeds.powerExceeded` on an adapted recommended preset: the adaptation already lowered
 * the stepdown and the feed as far as they go, so the fix is another tool or a shallower cut.
 */
function adaptedPowerWarning<W extends FeedWarning>(w: W): W {
  if (w.code !== 'feeds.powerExceeded') return w
  const share = w.params['loadLimit']
  const spindle =
    typeof share === 'number' && share < 1
      ? `${Math.round(share * 100)} % of the spindle's power`
      : 'the spindle'
  const over = overBy(Number(w.params['cuttingPower']) / Number(w.params['availablePower']))
  return {
    ...w,
    message: `Cutting power exceeds ${spindle} ${over} even with the preset adapted: use a smaller tool or a shallower cut.`,
  }
}

const unavailable = (why: LockIssue): LockState => ({
  state: 'unavailable',
  rule: why.rule,
  reason: why.reason,
})

function inactive(
  field: FeedField,
  rule: string,
  reason: string,
  params: Readonly<Record<string, number | string>> = {},
): FeedWarning {
  return {
    code: 'feeds.lockInactive',
    severity: 'warning',
    message: `${FEED_FIELD_LABEL[field]} lock is inactive: ${reason}`,
    params: { ...params, reason: rule },
    field,
    rule,
  }
}
