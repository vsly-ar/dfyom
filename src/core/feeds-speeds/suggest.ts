/**
 * `suggestCutting`: spindle speed, feed rate, plunge rate and stepdown for one operation, with
 * the derivation of every number and the warnings. Total and pure.
 * Doc: docs/architecture/feeds-speeds.md (Inputs and outputs, Engagement, Hobby-machine realism)
 *
 * Float64 throughout (see formulas.ts); values are in canonical units (rpm, mm/min, mm).
 */
import { None, Option, Some } from '../../shared/result'
import { MATERIAL_CLASS_WORDS, type MaterialClass } from '../library/item'
import type { Machine } from '../library/machine'
import type { Rigidity } from '../library/machine.dto'
import { taperedGrooveWidth, taperHeights, type Tool } from '../library/tool'
import { TOOL_TYPE_LABEL } from '../design/tool'
import {
  ADAPTIVE_MIN_LOAD,
  adaptiveOptimalLoad,
  bandOf,
  classFactors,
  DEFAULT_RIGIDITY,
  DIAMETER_BANDS,
  drillFeedRange,
  findDrillRow,
  findRow,
  MATERIAL_DATA,
  pick,
  RIGIDITY_FACTORS,
  speedOf,
  type MaterialRow,
  type Range,
} from './data'
import {
  actf,
  availablePower,
  CHIP_THINNING_CAP,
  chipThinning,
  cuttingPower,
  drillFeed,
  chamferEffectiveDiameter,
  effectiveDiameter,
  equalForceStepdown,
  feedFactor,
  feedRate,
  MACHINING_LOAD_LIMIT,
  materialRemovalRate,
  TOOL_WEAR_FACTOR,
  plungeRate,
  plungedChip,
  plungedRemovalRate,
  rctf,
  rctfInverse,
  spindleSpeed,
  surfaceSpeed,
  taperedStepdown,
} from './formulas'
import {
  DEFAULT_FEEDS_LEVEL,
  factorApFactor,
  factorRangePos,
  factorsOf,
  type FeedsLevel,
  type LoadFactors,
} from './levels'

/**
 * How the tool engages the material (docs/architecture/feeds-speeds.md#engagement-per-strategy).
 * Lengths in mm. `stepover.ae` is the strategy's stepover, `helix.ap` the helix pitch. The
 * stepdown is the calculator's unless locked (`CuttingInput.locked.ap`).
 */
export type Engagement =
  | { readonly kind: 'slot' }
  | { readonly kind: 'stepover'; readonly ae: number }
  | { readonly kind: 'helix'; readonly ap: number }
  /** A hole `depth` mm deep (DF1539: a deep one runs slower); absent = not known, taken as shallow. */
  | { readonly kind: 'drill'; readonly depth?: number }
  /**
   * A chamfer mill cutting `depth` mm below its tip (F10: speed and chip load at De). `plunge`: the
   * cut is a plunge along the tool axis into an edge (hole) of Ø `edgeDiameter` (0: solid), so its
   * power is F12 at the plunge rate, not F6 at the feed rate (hardening DF141,
   * docs/architecture/feeds-speeds.md#plunged-chamfers-hardening-df141).
   */
  | {
      readonly kind: 'chamfer'
      readonly depth: number
      /**
       * DF157: the deepest one pass cuts when the chamfer is cut in levels (DF142, E4a): F6's `ap`
       * (De stays at `depth`); absent = `depth`.
       */
      readonly ap?: number
      readonly plunge?: { readonly edgeDiameter: number }
      /**
       * DF886: the tip runs this far below the bevel (mm): the cone cuts from Ø dt + 2·o·tan(α/2)
       * up to De, the point not at all; with `offsetLimit`, why it is smaller than asked.
       */
      readonly offset?: number
      readonly offsetLimit?: string
    }
  /**
   * A tapered ball end mill cutting a Line `depth` mm deep (F11: speed and chip load at the groove
   * width De there; the stepdown is suggested, docs/architecture/feeds-speeds.md#tapered-ball-end-mills-hardening-df124).
   */
  | { readonly kind: 'taper'; readonly depth: number }
  /**
   * Adaptive clearing (AC3): the radial engagement bounded at the optimal load `ae` along the
   * whole path, so F3 applies and the stepdown follows the equal-force rule (F14). `ae` absent:
   * the calculator's optimal load (per rigidity and material, × the load's a_e factor, raised so
   * the thinned feed fits the machine). Doc: docs/plans/proposal-adaptive-clearing.md#stepdown-and-feed-the-equal-force-rule
   */
  | { readonly kind: 'adaptive'; readonly ae?: number }

/**
 * The radial engagement F3/F6 use: a facing's or an adaptive pass's stepover (`given`, else the
 * engagement's own), at most D; a slot (D) otherwise.
 */
export const engagedWidth = (e: Engagement, D: number, given?: number): number =>
  e.kind === 'stepover'
    ? Math.min(given ?? e.ae, D)
    : e.kind === 'adaptive'
      ? Math.min(given ?? e.ae ?? D, D)
      : D

/**
 * The engagement's fixed axial depth: the helix pitch or the chamfer's pass depth (DF157: one
 * level's, else the chamfer depth); else undefined.
 */
export const fixedAp = (e: Engagement): number | undefined =>
  e.kind === 'helix' ? e.ap : e.kind === 'chamfer' ? (e.ap ?? e.depth) : undefined

/**
 * Locked values: fixed inputs the calculator recommends every other field around, in canonical
 * units (rpm, mm/min, mm). `ap` is a locked stepdown (milling, not helix), `ae` a locked facing
 * stepover (`stepover` engagement only). Doc: docs/architecture/feeds-speeds.md#locked-inputs
 */
export interface LockedInputs {
  readonly n?: number
  readonly vf?: number
  readonly ap?: number
  readonly ae?: number
}

/** Machine values the calculator uses, in canonical units (rpm, mm/min, W). */
export interface MachineLimits {
  readonly minSpeed: number
  readonly maxSpeed: number
  /** `min(maxFeedRate.x, maxFeedRate.y)`. */
  readonly maxFeedXY: number
  readonly maxFeedZ: number
  readonly power: Option<number>
  readonly rigidity: Rigidity
  /** DF860: `maxFeedXY` is the tool's max feed (`withToolCaps`), lower than the machine's. */
  readonly toolFeed?: true
  /** DF876: the machine's own X/Y feed limit when `toolFeed` lowered `maxFeedXY`. */
  readonly machineFeedXY?: number
  /** DF860: `maxFeedZ` is the tool's max plunge rate. */
  readonly toolPlunge?: true
}

/**
 * DF860: the machine's limits with the tool's own caps joined (`maxFeedRate` into the X/Y feed
 * limit, `maxPlungeRate` into the Z one), so everything the calculator holds within the machine
 * is held within the tool too; `toolFeed` / `toolPlunge` mark a limit the tool set. None stays
 * None (no limits to join: the plan's resolution holds the values).
 * Doc: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860
 */
export function withToolCaps(
  machine: Option<MachineLimits>,
  tool: Pick<Tool, 'maxFeedRate' | 'maxPlungeRate'>,
): Option<MachineLimits> {
  if (machine.isNone()) return machine
  const m = machine.unwrap()
  const feed = tool.maxFeedRate.mapOr(Infinity, (q) => q.canonical)
  const plunge = tool.maxPlungeRate.mapOr(Infinity, (q) => q.canonical)
  if (feed >= m.maxFeedXY && plunge >= m.maxFeedZ) return machine
  return Some({
    ...m,
    ...(feed < m.maxFeedXY
      ? { maxFeedXY: feed, toolFeed: true as const, machineFeedXY: m.maxFeedXY }
      : {}),
    ...(plunge < m.maxFeedZ ? { maxFeedZ: plunge, toolPlunge: true as const } : {}),
  })
}

/**
 * DF876: the machine's limits without the tool's X/Y feed cap (its plunge cap kept: it moves no
 * depth); None when the tool set no X/Y cap or the machine's own limit is not known.
 * Doc: docs/architecture/feeds-speeds.md#a-tool-cap-never-deepens-the-cut-hardening-df876
 */
export function withoutToolFeedCap(m: MachineLimits): Option<MachineLimits> {
  if (m.toolFeed !== true || m.machineFeedXY === undefined) return None
  const { toolFeed: _t, machineFeedXY, ...rest } = m
  return Some({ ...rest, maxFeedXY: machineFeedXY })
}

/** DF877: a stickout up to this many diameters keeps the tool maker's depth. */
export const STICKOUT_REFERENCE_DIAMETERS = 3
/**
 * DF884: the reach derate's exponent, `(3·D / L)^1.5`: between the bending stress at the collet
 * (∝ L, breakage) and the tip deflection (∝ L³, finish), fitted to the tool makers' L/D tables.
 */
export const STICKOUT_EXPONENT = 1.5
/** DF884: past this many diameters the derate holds (no maker data; likely a stickout set too long). */
export const STICKOUT_FLOOR_DIAMETERS = 12
/** DF884: the reach factor never goes below its value at 12 × D, 0.125. */
export const STICKOUT_FACTOR_FLOOR =
  (STICKOUT_REFERENCE_DIAMETERS / STICKOUT_FLOOR_DIAMETERS) ** STICKOUT_EXPONENT

/**
 * DF877/DF884: the share of the tool maker's depth (the data's, on a rigid mill) a tool `L` mm out
 * of the collet keeps, Ø `D`: 1 up to 3 × D, else `max(0.125, (3·D / L)^1.5)`. The calculator's
 * stepdown is at most that share of the maker's depth (a limit of the tool's own, beside the
 * machine's rigidity, not multiplied with it).
 * Doc: docs/architecture/feeds-speeds.md#long-stickout-hardening-df877-df884
 */
export function stickoutFactor(D: number, L: number): number {
  const ref = STICKOUT_REFERENCE_DIAMETERS * D
  if (!(D > 0) || !(L > ref)) return 1
  return Math.max(STICKOUT_FACTOR_FLOOR, (ref / L) ** STICKOUT_EXPONENT)
}

export function machineLimits(m: Machine): MachineLimits {
  return {
    minSpeed: m.spindle.minSpeed.mapOr(0, (q) => q.canonical),
    maxSpeed: m.spindle.maxSpeed.canonical,
    maxFeedXY: Math.min(m.maxFeedRate.x.canonical, m.maxFeedRate.y.canonical),
    maxFeedZ: m.maxFeedRate.z.canonical,
    power: m.spindle.power.map((q) => q.canonical),
    rigidity: m.rigidity.unwrapOr(DEFAULT_RIGIDITY),
  }
}

export interface CuttingInput {
  readonly tool: Tool
  readonly materialClass: MaterialClass
  readonly engagement: Engagement
  readonly machine: Option<MachineLimits>
  /** Locked inputs; omitted = none. */
  readonly locked?: LockedInputs
  /**
   * PW11: the feeds level (how much of the rigidity preset to use); omitted = `normal`, today's
   * numbers. Scales the calculator's stepdown and raises the chip load's position (levels.ts).
   */
  readonly level?: FeedsLevel
  /**
   * AC3: the load (25–120 %, the load slider), which replaces the level's factors when set
   * (levels.ts `loadFactors`). Doc: docs/plans/proposal-adaptive-clearing.md#load-slider-acq1
   */
  readonly load?: number
  /**
   * The factors to run at, when the caller set them (plan mode's rubbing guard: a level's chip
   * with normal's depths); omitted = from `level` and `load`.
   */
  readonly factors?: LoadFactors
  /**
   * DF877: the operation's resolved stickout (mm): a long one derates the calculator's own
   * stepdown (`stickoutFactor`); omitted = no derating (no holder known).
   */
  readonly stickout?: number
  /**
   * DF993: a held feed lowers the speed all the way with it, the chip kept (DF56), also in metal:
   * for a finishing pass, whose thinned chip would rub at `torqueSpeed`.
   */
  readonly keepChip?: boolean
}

/** The factors an input runs at (its own, else its load's, else its level's). */
export const factorsFor = (i: Pick<CuttingInput, 'level' | 'load' | 'factors'>): LoadFactors =>
  i.factors ?? factorsOf(i.level, i.load)

/** Whether an input runs at other than normal's factors (its level, load or factors set). */
const scaledInput = (i: CuttingInput): boolean =>
  i.factors !== undefined ||
  i.load !== undefined ||
  (i.level ?? DEFAULT_FEEDS_LEVEL) !== DEFAULT_FEEDS_LEVEL

/** The level and load as derivation inputs (none at normal). */
const scaleInputs = (i: CuttingInput): Record<string, string | number> => ({
  ...((i.level ?? DEFAULT_FEEDS_LEVEL) === DEFAULT_FEEDS_LEVEL || i.load !== undefined
    ? {}
    : { level: i.level! }),
  ...(i.load === undefined ? {} : { load: i.load }),
})

export type StepId =
  | 'data'
  | 'rigidity'
  | 'fluteLength'
  | 'power'
  | 'rpmClamp'
  | 'feedClamp'
  | 'cap'
  | 'locked'
  | 'F1'
  | 'F2'
  | 'F3'
  | 'F4'
  | 'F5'
  | 'F8'
  | 'F9'
  | 'F10'
  | 'F11'
  | 'F12'
  | 'taperAp'
  | 'fzScale'
  | 'chipFloor'
  | 'optimalLoad'
  | 'deepHole'
  | 'F14'
  | 'stickout'
  | 'toolCap'
  | 'contactSpeed'
  | 'torque'
  | 'slopeTime'

/** One step of an explanation: rendered as a formula/tooltip, returned verbatim to agents. */
export interface DerivationStep {
  readonly step: StepId
  /** Formula or rule as text, e.g. `n = vc·1000 / (π·Dcalc)`. */
  readonly formula: string
  readonly inputs: Readonly<Record<string, number | string>>
  readonly result: number
  readonly unit: string
  /** Citations of the data row (`data` steps only). */
  readonly sources?: readonly string[]
}

export interface Suggested {
  readonly value: number
  readonly unit: 'rpm' | 'mm/min' | 'mm'
  readonly derivation: readonly DerivationStep[]
}

export type CuttingWarningCode =
  | 'feeds.rpmBelowMachine'
  | 'feeds.feedClamped'
  | 'feeds.rubbing'
  | 'feeds.chipLoadHigh'
  | 'feeds.powerExceeded'
  | 'feeds.powerSkipped'
  | 'feeds.noData'
  | 'feeds.manyFlutes'

export interface CuttingWarning {
  readonly code: CuttingWarningCode
  readonly severity: 'warning' | 'info'
  readonly message: string
  readonly params: Readonly<Record<string, number | string>>
}

/** Derived display values (not suggested fields). */
export interface CuttingDisplay {
  /** Diameter used for F1 (De below the corner radius, else D), mm. */
  readonly dCalc: number
  /** Actual surface speed after clamping, m/min. */
  readonly vc: number
  /** Actual chip load after clamping (fz, mm; drills: fn, mm/rev). */
  readonly fz: number
  /** F3 × F5 (capped); 1 for drills. */
  readonly chipThinning: number
  /** F6 material removal rate, mm³/min (milling only). */
  readonly Q: Option<number>
  /** F7 cutting power, kW (milling only). */
  readonly Pc: Option<number>
  /** Pc / Pavail in %, when the machine power is known. */
  readonly spindleLoad: Option<number>
}

export interface CuttingSuggestion {
  readonly spindleSpeed: Option<Suggested>
  readonly feedRate: Option<Suggested>
  readonly plungeRate: Option<Suggested>
  readonly stepdown: Option<Suggested>
  /** Always None in v0.1: stepover is left to the strategy fallback. */
  readonly stepover: Option<Suggested>
  readonly display: Option<CuttingDisplay>
  readonly warnings: readonly CuttingWarning[]
  /**
   * DF884: the deepest calculator-owned stepdown the tool's reach allows (mm): the maker's depth
   * × `stickoutFactor`, when the stickout derates; the stepdown is at most this. Built-in
   * presets are capped at it.
   */
  readonly stickoutLimit?: number
}

/** Power reduction iterations; Pc is near-linear in ap, so 1–3 suffice in practice. */
const MAX_POWER_ITERATIONS = 30
/** Float slack for "below the data minimum" after clamping arithmetic. */
const EPS = 1e-9

/** Suggest feeds and speeds. `data` is the material table (tests pass a fixture). */
export function suggestCutting(
  input: CuttingInput,
  data: readonly MaterialRow[] = MATERIAL_DATA,
): CuttingSuggestion {
  const found = contextOf(input, data)
  if ('noData' in found) return found.noData
  const { engagement } = input
  if (engagement.kind === 'drill') return drill(found.ctx)
  const uncapped = uncappedDepths(input, data)
  return mill(uncapped === undefined ? found.ctx : { ...found.ctx, uncapped }, engagement)
}

/**
 * DF876: the depths the calculator chooses on the machine's own X/Y limit, when the tool's max
 * feed lowered it; undefined otherwise.
 * Doc: docs/architecture/feeds-speeds.md#a-tool-cap-never-deepens-the-cut-hardening-df876
 */
function uncappedDepths(
  input: CuttingInput,
  data: readonly MaterialRow[],
): Ctx['uncapped'] | undefined {
  const free = input.machine.andThen(withoutToolFeedCap)
  if (free.isNone()) return undefined
  const s = suggestCutting({ ...input, machine: free }, data)
  return {
    ...(s.stepdown.isSome() ? { ap: s.stepdown.unwrap().value } : {}),
    ...(s.stepover.isSome() ? { ae: s.stepover.unwrap().value } : {}),
  }
}

/**
 * DF877/DF884: the tool's reach limit of a calculator-owned depth: `reference` (the same depth
 * with the maker's rigid-mill factor) × `stickoutFactor`; undefined without a derating stickout.
 */
function reachLimit(c: Ctx, reference: number): number | undefined {
  const L = c.input.stickout
  if (L === undefined) return undefined
  const factor = stickoutFactor(c.input.tool.diameter.canonical, L)
  return factor >= 1 ? undefined : reference * factor
}

/** DF877/DF884: the stickout step of a calculator-owned depth `ap`, if the reach limit binds. */
function stickoutStep(c: Ctx, ap: number, reference: number): DerivationStep | undefined {
  const limit = reachLimit(c, reference)
  if (limit === undefined || !(ap > limit)) return undefined
  const L = c.input.stickout!
  const D = c.input.tool.diameter.canonical
  return {
    step: 'stickout',
    formula: `ap ≤ apMaker · max(${num3(STICKOUT_FACTOR_FLOOR)}, (${STICKOUT_REFERENCE_DIAMETERS}·D / L)^${STICKOUT_EXPONENT}) if L > ${STICKOUT_REFERENCE_DIAMETERS}·D`,
    inputs: { ap, apMaker: reference, L, D, ratio: L / D, factor: stickoutFactor(D, L) },
    result: limit,
    unit: 'mm',
  }
}

const num3 = (v: number): string => String(Number(v.toFixed(3)))

/** DF884: the suggestion with the reach limit it was held to (`CuttingSuggestion.stickoutLimit`). */
const withReach = (s: CuttingSuggestion, limit: number | undefined): CuttingSuggestion =>
  limit === undefined ? s : { ...s, stickoutLimit: limit }

/** DF876: the hold of a calculator-owned depth at the uncapped run's, if it is deeper. */
function toolCapStep(ap: number, max: number | undefined): DerivationStep | undefined {
  if (max === undefined || !(ap > max)) return undefined
  return {
    step: 'toolCap',
    formula: "ap ≤ ap without the tool's max feed",
    inputs: { ap, apUncapped: max },
    result: max,
    unit: 'mm',
  }
}

/**
 * DF166 R2: a helix pitch is at most this many of the calculator's slot stepdowns on a machining
 * (metal) row. Doc: docs/architecture/feeds-speeds.md#small-tool-bores-hardening-df166
 */
export const HELIX_PITCH_SLOTS = 2

/**
 * DF166 R2: the default helix pitch's cap on a machining (metal) row: `HELIX_PITCH_SLOTS` × the
 * calculator's own slot stepdown for this tool, material and machine. None for router rows
 * (their slot stepdown is 0.3–1 D, above the 0.25 D default), drills and without data.
 * Doc: docs/architecture/feeds-speeds.md#small-tool-bores-hardening-df166
 */
export function helixPitchCap(
  input: Pick<CuttingInput, 'tool' | 'materialClass' | 'machine'>,
  data: readonly MaterialRow[] = MATERIAL_DATA,
): Option<number> {
  const { tool, materialClass } = input
  if (tool.type !== 'flatEndMill' && tool.type !== 'bullNoseEndMill' && tool.type !== 'ballEndMill')
    return None
  if (materialClass === 'other') return None
  const row = findRow(data, materialClass, tool.toolMaterial.unwrapOr('other'))
  if (row?.chart !== 'machining') return None
  return suggestCutting({ ...input, engagement: { kind: 'slot' } }, data).stepdown.map(
    (s) => HELIX_PITCH_SLOTS * s.value,
  )
}

/** The `feeds.noData` warning when the calculator has no data for this input, else None. */
export function noDataFor(
  input: CuttingInput,
  data: readonly MaterialRow[] = MATERIAL_DATA,
): Option<CuttingWarning> {
  const found = contextOf(input, data)
  return 'noData' in found ? Option.nonNull(found.noData.warnings[0]) : None
}

/**
 * DF1338: the table's stepdown for a slot as a share of the tool's Ø (`apSlot · apFactor`, at the
 * level or load), and that Ø (a chamfer mill's De); None without data.
 * Doc: docs/architecture/feeds-speeds.md#a-chamfer-in-a-solid-slot-hardening-df1338
 */
export function slotShare(
  input: CuttingInput,
  data: readonly MaterialRow[] = MATERIAL_DATA,
): Option<{ readonly factor: number; readonly D: number }> {
  const found = contextOf(input, data)
  if ('noData' in found) return None
  const { row, rigidity, D } = found.ctx
  const apFactor = factorApFactor(
    classFactors(row, rigidity).apFactor,
    classFactors(row, 'rigidMill').apFactor,
    factorsFor(input),
  )
  return Some({ factor: row.apSlot * apFactor, D })
}

/** Tool materials in words for visible text (DF44): never the enum key. */
const TOOL_MATERIAL_WORDS = { carbide: 'carbide', hss: 'HSS', other: 'other' } as const

type Lookup = { readonly ctx: Ctx } | { readonly noData: CuttingSuggestion }

function contextOf(input: CuttingInput, data: readonly MaterialRow[]): Lookup {
  const { tool, materialClass, engagement } = input
  const isDrill = tool.type === 'drill'
  const none = (reason: string, params: Record<string, number | string>): Lookup => ({
    noData: noData(reason, params),
  })
  const isChamfer = tool.type === 'chamferMill'
  // a tapered ball only by its taper engagement (F11): never as a flat end mill of the large end
  // Ø, whose chip load would break the tip
  const isTaper = tool.type === 'taperedBallEndMill'
  if (
    isDrill !== (engagement.kind === 'drill') ||
    isChamfer !== (engagement.kind === 'chamfer') ||
    isTaper !== (engagement.kind === 'taper')
  )
    return none(`a ${engagement.kind} cut does not fit a ${TOOL_TYPE_LABEL[tool.type]}`, {
      engagement: engagement.kind,
      toolType: tool.type,
    })
  if (materialClass === 'other') return none('no data for the material class "other"', {})
  const toolMaterial = tool.toolMaterial.unwrapOr('other')
  if (isDrill) return drillContext(input, data, none)
  if (toolMaterial === 'other')
    return none('tool material is not set (carbide or HSS needed)', { toolMaterial })
  const row = findRow(data, materialClass, toolMaterial)
  if (row === undefined)
    return none(
      `no data for ${TOOL_MATERIAL_WORDS[toolMaterial]} in ${MATERIAL_CLASS_WORDS[materialClass]}`,
      {
        materialClass,
        toolMaterial,
      },
    )
  const speed = speedOf(row)
  if (speed === undefined)
    return none(
      `no speed data for ${TOOL_MATERIAL_WORDS[toolMaterial]} in ${MATERIAL_CLASS_WORDS[materialClass]}`,
      { materialClass },
    )
  // a chamfer mill (F10) or a tapered ball (F11) is treated as a flat end mill of its effective
  // diameter at the depth
  const chamfer =
    engagement.kind === 'chamfer'
      ? chamferStep(tool, engagement.depth, engagement.offset, engagement.offsetLimit)
      : engagement.kind === 'taper'
        ? taperStep(tool, engagement.depth)
        : undefined
  const D = chamfer?.result ?? tool.diameter.canonical
  if (chamfer === undefined && D > 0 && D < MIN_END_MILL_DIAMETER)
    return none(`end mills under ${MIN_END_MILL_DIAMETER} mm need entered values`, {
      diameter: D,
    })
  // below the smallest charted diameter (a chamfer's De: 1/8"; an end mill: 1/16"), that chart's
  // fz scaled by the diameter (fzScale; feeds-speeds.md#small-end-mills-hardening-df39). A row
  // without a 1/16" value (metal, QoL DF371) scales its 1/8" value for end mills in the empty
  // ≤ 3 mm band only: 3–3.175 mm keep the 1/8" value as before
  const emptySmall = chamfer === undefined && row.bands[0]?.fz === undefined
  const chartD =
    chamfer !== undefined || (emptySmall && D <= DIAMETER_BANDS[0])
      ? CHART_MIN_DIAMETER
      : SMALL_CHART_DIAMETER
  const scaled = D > 0 && D < chartD && (!emptySmall || D <= DIAMETER_BANDS[0])
  const band = bandOf(row, scaled ? chartD : D)
  const chart = band?.fz
  if (chart === undefined) return none(`no fz data for a ${D} mm tool`, { diameter: D })
  const factor = D / chartD
  const fzScale = scaled ? { chart, factor, chartDiameter: chartD } : undefined
  const byDiameter =
    fzScale === undefined ? chart : { min: chart.min * factor, max: chart.max * factor }
  // DF951, DF955: a cone's chip has a least thickness its edge can cut, whatever De is
  const floored =
    engagement.kind === 'chamfer'
      ? flooredRange(row, chart, byDiameter, engagement.depth, (2 * D ** 3) / engagement.depth ** 2)
      : engagement.kind === 'taper'
        ? flooredRange(
            row,
            chart,
            byDiameter,
            engagement.depth,
            taperSection(tool, engagement.depth),
          )
        : undefined
  const range = floored?.range ?? byDiameter
  // under it the edge only ploughs; router rows (wood, plastic) have no limit of their own
  const rubbing =
    (isChamfer || isTaper) && row.chart === 'machining'
      ? Math.max(range.min, Math.min(chart.min, RUBBING_CHIP))
      : range.min
  const rigidity = input.machine.mapOr(DEFAULT_RIGIDITY, (m) => m.rigidity)
  const locked = input.locked ?? {}
  // DF981, DF993: a mill in metal at a held feed may take a thinner chip for the torque
  const torqueChip =
    row.chart === 'machining' && plungedEdge(engagement) === undefined
      ? isChamfer
        ? Math.min(chart.min, CHIP_FLOOR)
        : Math.min(rubbing, bandOf(row, CHART_MIN_DIAMETER)?.fz?.min ?? rubbing)
      : undefined
  return {
    ctx: {
      input,
      row,
      speed,
      range,
      rubbing,
      rigidity,
      D,
      locked,
      ...(chamfer && { chamfer }),
      ...(fzScale && { fzScale }),
      ...(floored && { chipFloor: { scaled: byDiameter, ceiling: floored.ceiling } }),
      ...(torqueChip !== undefined && { torqueChip }),
    },
  }
}

/** A drill's data at its Ø (docs/architecture/feeds-speeds.md#drills-uxp1). */
function drillContext(
  input: CuttingInput,
  data: readonly MaterialRow[],
  none: (reason: string, params: Record<string, number | string>) => Lookup,
): Lookup {
  const { tool, materialClass } = input
  const D = tool.diameter.canonical
  const row = findDrillRow(data, materialClass, tool.toolMaterial.unwrapOr('other'))
  const speed = row && speedOf(row)
  if (row === undefined || speed === undefined)
    return none(
      `no drill data in ${materialClass === 'other' ? 'this material' : MATERIAL_CLASS_WORDS[materialClass]}`,
      { materialClass },
    )
  const range = drillFeedRange(row, D)
  if (range === undefined) return none(`no data for a ${D} mm drill`, { diameter: D })
  const depth = input.engagement.kind === 'drill' ? input.engagement.depth : undefined
  const share = isDeepHole(depth, D) ? DEEP_HOLE_SHARE : 1
  return {
    ctx: {
      input,
      row,
      speed,
      range,
      rubbing: range.min * share * DRILL_RUBBING_SHARE,
      rigidity: input.machine.mapOr(DEFAULT_RIGIDITY, (m) => m.rigidity),
      D,
      locked: input.locked ?? {},
    },
  }
}

/** DF1539: a hole deeper than this many drill Ø is deep: the chart lowers speed and feed there. */
export const DEEP_HOLE_DIAMETERS = 4
/** DF1539: the share of speed and feed per revolution a deep hole keeps ("reduced up to 45-50 %"). */
export const DEEP_HOLE_SHARE = 0.5

/** Whether a hole `depth` mm deep is deep for a drill of Ø `D` (feeds-speeds.md#drills-uxp1). */
export const isDeepHole = (depth: number | undefined, D: number): boolean =>
  depth !== undefined && depth > DEEP_HOLE_DIAMETERS * D + 1e-6

/** A drill's feed may round below the range's low end by this much before it is said to rub. */
const DRILL_RUBBING_SHARE = 0.95

/**
 * The least chip load (mm/tooth) suggested for a chamfer mill (DF951) or tapered ball (DF955): the
 * edge's minimum chip with a margin. Doc: docs/architecture/feeds-speeds.md#chamfer-mills-v04, "Least chip".
 */
export const CHIP_FLOOR = 0.01
/** Chip load (mm/tooth) below which a worn edge only ploughs metal (DF951). */
export const RUBBING_CHIP = 0.007
/**
 * DF981: the share of the spindle's top speed that a speed lowered for a held feed keeps: at
 * constant torque half the speed gives half the rated power.
 * Doc: docs/architecture/feeds-speeds.md#the-speed-at-a-cones-max-feed-hardening-df981
 */
export const TORQUE_SPEED_SHARE = 0.5

/**
 * DF981, DF993: the speed a held feed `vf` (a max feed, a locked one) does not lower a metal cut
 * below: half the spindle's top speed, at most the data's or the preset's speed `n0`, and only
 * while the chip (after thinning `k`) stays at `least` or more.
 * Doc: docs/architecture/feeds-speeds.md#the-speed-of-end-mills-and-locked-feeds-hardening-df993
 */
export const torqueSpeed = (c: {
  readonly n0: number
  readonly maxSpeed: number
  readonly vf: number
  readonly z: number
  readonly k: number
  readonly least: number
}): number => Math.min(c.n0, c.maxSpeed * TORQUE_SPEED_SHARE, c.vf / (c.z * c.k * c.least))
/** Bending stress (N/mm²) allowed in a cone's point at the range's bottom and top (DF951). */
const POINT_STRESS: Range = { min: 2000, max: 2500 }

/**
 * DF951, DF955: a cone's chip load range raised to the least chip its edge cuts, as far as the
 * point holds it: the tooth's force kc·fz·depth, at half the depth, bends the weakest section, of
 * Ø d at the lever l: fz ≤ σ·W / (kc·depth·l), W = π·d³/32; `section` is d³ / (depth·l). A
 * chamfer mill's is at the face (l = depth/2). Undefined where the range scaled by De is not raised.
 */
function flooredRange(
  row: MaterialRow,
  chart: Range,
  scaled: Range,
  depth: number,
  section: number,
): { readonly range: Range; readonly ceiling: number } | undefined {
  if (!(depth > 0)) return undefined
  // u in W·s/mm³ is kc in kN/mm²
  const kc = 1000 * row.u * feedFactor(CHIP_FLOOR)
  const holds = (stress: number) => (stress * Math.PI * section) / (32 * kc)
  const ceiling = holds(POINT_STRESS.min)
  const min = Math.min(CHIP_FLOOR, chart.min, ceiling)
  if (!(min > scaled.min)) return undefined
  const max = Math.min((chart.max * min) / chart.min, holds(POINT_STRESS.max))
  return { range: { min, max: Math.max(scaled.max, max) }, ceiling }
}

/**
 * DF955: a tapered ball's weakest section `depth` mm deep: the least d³ / (depth·l) from the face up
 * to the cone's large end, d the groove width at that height (the ball, then the slim cone) and l
 * its distance from the middle of the depth. A slim cone is weakest above the face: it widens
 * slower than the lever grows. The least is at the face, at the tangent, at the large end, or where
 * its derivative is 0 on the ball or the cone.
 */
function taperSection(tool: Tool, depth: number): number {
  const DC = tool.diameter.canonical
  const dt = tool.tipDiameterMm
  const angle = tool.taperAngle.mapOr(0, (q) => q.canonical)
  const { tangent, largeEnd } = taperHeights(dt, angle, DC)
  const tan = Math.tan((angle * Math.PI) / 180)
  const r = dt / 2
  const b = r + 1.5 * depth
  const ball = (b - Math.sqrt(Math.max(0, b ** 2 - 12 * r * depth))) / 4
  // the cone's width is w0 + 2·tan·x at height x above the tip
  const w0 = dt / Math.cos((angle * Math.PI) / 180) - 2 * r * tan
  const cone = (w0 + 3 * tan * depth) / (4 * tan)
  const at = [depth, tangent, largeEnd, ...(ball < tangent ? [ball] : []), cone]
  return Math.min(
    ...at
      .filter((x) => x >= depth && x <= Math.max(depth, largeEnd))
      .map((x) => taperedGrooveWidth(dt, angle, DC, x) ** 3 / (depth * (x - depth / 2))),
  )
}

/**
 * The smallest charted tool diameter (1/8″, the ≤ 6 mm band's representative,
 * docs/architecture/feeds-speeds.md#chamfer-mills-v04): a chamfer whose De is smaller takes that
 * chip load × De / 3.175 (chip load proportional to the effective diameter).
 */
export const CHART_MIN_DIAMETER = 3.175
/**
 * The smallest charted end-mill diameter (1/16", the ≤ 3 mm band's representative in the router
 * rows): an end mill below it takes that chip load × D / 1.5875 (hardening DF39).
 */
export const SMALL_CHART_DIAMETER = 1.5875
/** End mills below this diameter (mm) get no calculator data: slender tools break (DF39). */
export const MIN_END_MILL_DIAMETER = 1

/**
 * F10: the chamfer mill's effective diameter at `depth` below its tip. DF886: with a tip offset
 * `o` the cone is in contact from Ø dt + 2·o·tan(α/2) (`Dmin`) up to De, and `limit` says why `o`
 * is smaller than asked.
 */
function chamferStep(tool: Tool, depth: number, offset?: number, limit?: string): DerivationStep {
  const DC = tool.diameter.canonical
  const dt = tool.tipDiameterMm
  const angle = tool.angle.mapOr(90, (q) => q.canonical)
  const result = chamferEffectiveDiameter(dt, depth, angle, DC)
  if (offset === undefined || !(offset > 0))
    return {
      step: 'F10',
      formula: 'De = dt + 2·depth·tan(α/2), ≤ DC',
      inputs: { dt, depth, angle, DC, ...(limit === undefined ? {} : { o: 0, limit }) },
      result,
      unit: 'mm',
    }
  return {
    step: 'F10',
    formula: 'De = dt + 2·depth·tan(α/2), ≤ DC; contact from Dmin = dt + 2·o·tan(α/2)',
    inputs: {
      dt,
      depth,
      angle,
      DC,
      o: offset,
      Dmin: chamferEffectiveDiameter(dt, offset, angle, DC),
      ...(limit === undefined ? {} : { limit }),
    },
    result,
    unit: 'mm',
  }
}

/** DF886: the surface speed at a tip-offset chamfer's smallest contact Ø (after F1). */
function contactSpeedStep(chamfer: DerivationStep | undefined, n: number): DerivationStep[] {
  const Dmin = chamfer?.inputs['Dmin']
  if (typeof Dmin !== 'number') return []
  return [
    {
      step: 'contactSpeed',
      formula: 'vc at Dmin = π·Dmin·n / 1000',
      inputs: { Dmin, n },
      result: (Math.PI * Dmin * n) / 1000,
      unit: 'm/min',
    },
  ]
}

/** F11: the tapered ball end mill's effective diameter, the groove width at `depth`. */
function taperStep(tool: Tool, depth: number): DerivationStep {
  const DC = tool.diameter.canonical
  const dt = tool.tipDiameterMm
  const angle = tool.taperAngle.mapOr(0, (q) => q.canonical)
  return {
    step: 'F11',
    formula: 'De = 2·√(d·(dt − d)) if d ≤ h_t, else dt/cos θ + 2·(d − dt/2)·tan θ; ≤ DC',
    inputs: { dt, depth, angle, DC },
    result: taperedGrooveWidth(dt, angle, DC, depth),
    unit: 'mm',
  }
}

interface Ctx {
  readonly input: CuttingInput
  readonly row: MaterialRow
  /** Row speed: surface speed `vc` (F1) or chart spindle speed `n`. */
  readonly speed: { readonly field: 'vc' | 'n'; readonly range: Range }
  /** `fz` range of the band (end mill), or a drill's `fn` range at its Ø. */
  readonly range: Range
  /** The chip below which `feeds.rubbing` fires: the range's minimum, or DF951's limit above it. */
  readonly rubbing: number
  /**
   * DF981, DF993: the least chip (mm/tooth) the speed may thin the chip to at a held feed, to keep
   * the spindle's torque; absent where the chip is kept (DF56).
   */
  readonly torqueChip?: number
  readonly rigidity: Rigidity
  /** Tool diameter, or a chamfer mill's effective diameter De (F10). */
  readonly D: number
  readonly locked: LockedInputs
  /** Chamfer or taper engagement: the F10 or F11 step that gave `D`. */
  readonly chamfer?: DerivationStep
  /**
   * D (a chamfer's De) below the smallest charted diameter: the chart's `fz` range and the factor
   * D / chartDiameter (3.175 for a chamfer's De, 1.5875 for an end mill).
   */
  readonly fzScale?: {
    readonly chart: Range
    readonly factor: number
    readonly chartDiameter: number
  }
  /** DF951: the range scaled by De that the least chip raised, and the most the point holds. */
  readonly chipFloor?: { readonly scaled: Range; readonly ceiling: number }
  /** DF876: the depths without the tool's max feed (a cap never deepens the cut). */
  readonly uncapped?: { readonly ap?: number; readonly ae?: number }
}

type MillEngagement = Exclude<Engagement, { kind: 'drill' }>

function mill(c: Ctx, e: MillEngagement): CuttingSuggestion {
  const { tool } = c.input
  const factors = classFactors(c.row, c.rigidity)
  // AC3: adaptive clearing, its engagement bounded (F3, the equal-force stepdown F14)
  if (e.kind === 'adaptive') return adaptiveMill(c, e)
  // Pocket and profile engage as a slot whatever the stepover; facing uses a locked stepover.
  const ae = engagedWidth(e, c.D, c.locked.ae)
  // A fixed stepdown (locked, the helix pitch or the chamfer depth) is used, not suggested.
  const fixed = fixedAp(e) ?? c.locked.ap
  if (fixed !== undefined) return millAt(c, ae, fixed, None).suggestion

  // Calculator-owned stepdown: apSlot × D × apFactor, ≤ fluteLength; reduced to fit the power.
  // A tapered ball: the largest ap ≤ apSlot × apFactor × De(ap), its groove width at ap (F11).
  const fluteLength = tool.fluteLength.canonical
  // PW11: the level scales the rigidity's factor, never past the tool maker's (rigidMill's); AC3:
  // or the load
  const scaled = scaledInput(c.input)
  const apFactor = factorApFactor(
    factors.apFactor,
    classFactors(c.row, 'rigidMill').apFactor,
    factorsFor(c.input),
  )
  const raw =
    e.kind === 'taper'
      ? taperedStepdown(
          tool.tipDiameterMm,
          tool.taperAngle.mapOr(0, (q) => q.canonical),
          tool.diameter.canonical,
          c.row.apSlot * apFactor,
        )
      : c.row.apSlot * c.D * apFactor
  const apSteps: DerivationStep[] = [
    dataStep(c.row, 'apSlot', c.row.apSlot, '× D'),
    e.kind === 'taper'
      ? {
          step: 'taperAp',
          formula: 'largest ap with ap ≤ apSlot · apFactor · De(ap)',
          inputs: {
            apSlot: c.row.apSlot,
            apFactor,
            rigidity: c.rigidity,
            ...scaleInputs(c.input),
            dt: tool.tipDiameterMm,
            angle: tool.taperAngle.mapOr(0, (q) => q.canonical),
          },
          result: raw,
          unit: 'mm',
        }
      : {
          step: 'rigidity',
          formula: !scaled
            ? 'ap = apSlot · D · apFactor'
            : 'ap = apSlot · D · apFactor · level, apFactor · level ≤ rigidMill',
          inputs: {
            apSlot: c.row.apSlot,
            D: c.D,
            apFactor,
            rigidity: c.rigidity,
            ...scaleInputs(c.input),
          },
          result: raw,
          unit: 'mm',
        },
  ]
  let ap = raw
  // DF877/DF884: a long stickout limits the depth to the maker's depth × the reach factor (not a
  // tapered ball: its body thickens upwards)
  const makerAp = c.row.apSlot * c.D * classFactors(c.row, 'rigidMill').apFactor
  const reach = e.kind === 'taper' ? undefined : reachLimit(c, makerAp)
  const long = e.kind === 'taper' ? undefined : stickoutStep(c, ap, makerAp)
  if (long !== undefined) {
    apSteps.push(long)
    ap = long.result
  }
  if (ap > fluteLength) {
    apSteps.push({
      step: 'fluteLength',
      formula: 'ap ≤ fluteLength',
      inputs: { ap, fluteLength },
      result: fluteLength,
      unit: 'mm',
    })
    ap = fluteLength
  }
  const held = toolCapStep(ap, c.uncapped?.ap)
  if (held !== undefined) {
    apSteps.push(held)
    ap = held.result
  }
  return withReach(powerFitted(c, ae, ap, apSteps), reach)
}

/** A calculator-owned stepdown `ap` at width `ae`, reduced until the power fits (F7). */
function powerFitted(
  c: Ctx,
  ae: number,
  ap0: number,
  apSteps: DerivationStep[],
): CuttingSuggestion {
  let ap = ap0
  let result = millAt(c, ae, ap, Some(apSteps))
  if (!result.exceeded) return result.suggestion
  const first = result.pc
  for (let i = 0; i < MAX_POWER_ITERATIONS && result.exceeded; i++) {
    ap = ap * (result.budget / result.pc) * 0.999
    result = millAt(c, ae, ap, Some(apSteps))
  }
  const limit = loadLimit(c.row)
  const reduced: DerivationStep = {
    step: 'power',
    formula:
      limit < 1 ? 'ap reduced until Pc ≤ loadLimit · Pavail' : 'ap reduced until Pc ≤ Pavail',
    inputs:
      limit < 1
        ? { PcBefore: first, Pavail: result.pAvail, loadLimit: limit }
        : { PcBefore: first, Pavail: result.pAvail },
    result: ap,
    unit: 'mm',
  }
  return millAt(c, ae, ap, Some([...apSteps, reduced]), true).suggestion
}

/** Adaptive's stepdown stays this far inside the flute length (mm; chips leave above it). */
export const ADAPTIVE_FLUTE_MARGIN = 0.5

/**
 * Adaptive clearing (AC3, docs/plans/proposal-adaptive-clearing.md#stepdown-and-feed-the-equal-force-rule):
 * 1. the optimal load k = a_e/D: entered or locked, else the rigidity's and material's default ×
 *    the load's a_e factor, raised so the slot feed thinned by F3 fits the machine's X/Y feed
 *    (a narrower load would only be clamped, DF56) and to at least 0.03 D (F3's cap);
 * 2. the slot stepdown at the load (the rigidity's, × the load's a_p factor), then the
 *    equal-force stepdown F14 at k, at most the flute length less 0.5 mm, or a locked one;
 * 3. F1–F9 at a_e = k·D (F3 grants the chip thinning), the power fit on a_p as for a slot.
 * The suggestion's stepover is the optimal load.
 */
function adaptiveMill(c: Ctx, e: Extract<Engagement, { kind: 'adaptive' }>): CuttingSuggestion {
  const { tool, machine } = c.input
  const D = c.D
  const f = factorsFor(c.input)
  const scaled = scaledInput(c.input)
  const factors = classFactors(c.row, c.rigidity)
  const apFactor = factorApFactor(factors.apFactor, classFactors(c.row, 'rigidMill').apFactor, f)
  const apSlot = c.row.apSlot * D * apFactor
  const given = c.locked.ae ?? e.ae
  // the slot at the load: its feed bounds the optimal load (below), its plunge rate is adaptive's
  // (F9 from the slot feed: helices, ramps and plunges are slots)
  const slot = millAt(c, D, apSlot, None).suggestion
  const aeSteps: DerivationStep[] = []
  let k: number
  if (given !== undefined) {
    k = Math.min(given, D) / D
    aeSteps.push(
      c.locked.ae !== undefined
        ? lockedStep('ae', c.locked.ae, 'mm')
        : {
            step: 'optimalLoad',
            formula: 'ae = the stepover entered',
            inputs: { ae: given, D },
            result: k * D,
            unit: 'mm',
          },
    )
  } else {
    const table = adaptiveOptimalLoad(c.row, c.rigidity)
    k = table * f.ae
    aeSteps.push({
      step: 'optimalLoad',
      formula: scaled ? 'ae = optimalLoad · D · level' : 'ae = optimalLoad · D',
      inputs: { optimalLoad: table, D, rigidity: c.rigidity, ...scaleInputs(c.input) },
      result: k * D,
      unit: 'mm',
    })
    // the slot feed thinned by F3 at k must fit the machine (else it is clamped and the chip thins)
    const vfSlot = slot.feedRate.mapOr(0, (v) => v.value)
    if (machine.isSome() && vfSlot > 0) {
      const max = machine.unwrap().maxFeedXY
      const fit = rctfInverse(max / vfSlot)
      if (fit > k + 1e-12) {
        aeSteps.push({
          step: 'feedClamp',
          formula: 'ae raised until vf_slot · RCTF(ae) ≤ min(maxFeedRate.x, .y)',
          inputs: { ae: k * D, vfSlot, maxFeedXY: max },
          result: fit * D,
          unit: 'mm',
        })
        k = fit
      }
    }
    if (k < ADAPTIVE_MIN_LOAD) {
      aeSteps.push({
        step: 'cap',
        formula: `ae ≥ ${ADAPTIVE_MIN_LOAD} · D`,
        inputs: { ae: k * D, D },
        result: ADAPTIVE_MIN_LOAD * D,
        unit: 'mm',
      })
      k = ADAPTIVE_MIN_LOAD
    }
    // DF876: the tool's max feed never widens the load (the feed fit above would)
    const free = c.uncapped?.ae
    if (free !== undefined && k * D > free) {
      aeSteps.push({
        step: 'toolCap',
        formula: "ae ≤ ae without the tool's max feed",
        inputs: { ae: k * D, aeUncapped: free },
        result: free,
        unit: 'mm',
      })
      k = free / D
    }
  }
  const ae = Math.min(1, k) * D
  const stepover = { value: ae, unit: 'mm' as const, derivation: aeSteps }
  const withStepover = (s: CuttingSuggestion): CuttingSuggestion => ({
    ...s,
    stepover: Some(stepover),
    plungeRate:
      s.plungeRate.isSome() &&
      slot.plungeRate.isSome() &&
      slot.plungeRate.unwrap().value < s.plungeRate.unwrap().value
        ? slot.plungeRate
        : s.plungeRate,
  })
  if (c.locked.ap !== undefined) return withStepover(millAt(c, ae, c.locked.ap, None).suggestion)

  const fluteLength = tool.fluteLength.canonical
  const raw = equalForceStepdown(apSlot, ae / D)
  const apSteps: DerivationStep[] = [
    dataStep(c.row, 'apSlot', c.row.apSlot, '× D'),
    {
      step: 'rigidity',
      formula: !scaled
        ? 'apSlot = apSlot · D · apFactor'
        : 'apSlot = apSlot · D · apFactor · level, apFactor · level ≤ rigidMill',
      inputs: { apSlot: c.row.apSlot, D, apFactor, rigidity: c.rigidity, ...scaleInputs(c.input) },
      result: apSlot,
      unit: 'mm',
    },
    {
      step: 'F14',
      formula: 'ap = 2 · apSlot · √((1 − ae/D) / (ae/D)) (equal force with the slot)',
      inputs: { apSlot, ae, D },
      result: raw,
      unit: 'mm',
    },
  ]
  const cap =
    fluteLength > 2 * ADAPTIVE_FLUTE_MARGIN ? fluteLength - ADAPTIVE_FLUTE_MARGIN : fluteLength
  let ap = raw
  // DF877/DF884: a long stickout limits the equal-force depth to the maker's (F14 is linear in
  // the slot depth) × the reach factor
  const makerAp = raw * (classFactors(c.row, 'rigidMill').apFactor / apFactor)
  const reach = reachLimit(c, makerAp)
  const long = stickoutStep(c, ap, makerAp)
  if (long !== undefined) {
    apSteps.push(long)
    ap = long.result
  }
  if (ap > cap) {
    apSteps.push({
      step: 'fluteLength',
      formula: `ap ≤ fluteLength − ${ADAPTIVE_FLUTE_MARGIN}`,
      inputs: { ap, fluteLength },
      result: cap,
      unit: 'mm',
    })
    ap = cap
  }
  const held = toolCapStep(ap, c.uncapped?.ap)
  if (held !== undefined) {
    apSteps.push(held)
    ap = held.result
  }
  return withStepover(withReach(powerFitted(c, ae, ap, apSteps), reach))
}

/**
 * The slot values an adaptive pass's entry (helix, ramp) and any piece cut by offset rings run
 * at (AC3): the calculator's slot feed and stepdown at the same load. None without data.
 */
export function adaptiveSlot(
  input: CuttingInput,
  data: readonly MaterialRow[] = MATERIAL_DATA,
): Option<{ readonly feedRate: number; readonly plungeRate: number; readonly stepdown: number }> {
  const s = suggestCutting({ ...input, engagement: { kind: 'slot' }, locked: {} }, data)
  if (s.feedRate.isNone() || s.stepdown.isNone() || s.plungeRate.isNone()) return None
  return Some({
    feedRate: s.feedRate.unwrap().value,
    plungeRate: s.plungeRate.unwrap().value,
    stepdown: s.stepdown.unwrap().value,
  })
}

interface MillResult {
  readonly suggestion: CuttingSuggestion
  readonly pc: number
  /** Available power (kW). */
  readonly pAvail: number
  /** The power a suggestion may use: `loadLimit · pAvail` (kW). */
  readonly budget: number
  readonly exceeded: boolean
}

/**
 * F7 for the row (kW). Machining rows (metals, DF131) add Machinery's Handbook feed factor `C` at
 * the chip `fz` (after thinning) and the tool-wear factor `W`; router rows keep `Q·u/60 000`
 * (their `u` is already aluminium's, an upper bound). Doc: feeds-speeds.md#hobby-metal-cutting-hardening-df131
 */
export function rowCuttingPower(row: MaterialRow, Q: number, fz: number): number {
  const pc = cuttingPower(Q, row.u)
  return row.chart === 'machining' ? pc * feedFactor(fz) * TOOL_WEAR_FACTOR : pc
}

/** Share of the available power a suggestion for `row` may use (machining rows: 0.8, DF131). */
export const loadLimit = (row: MaterialRow): number =>
  row.chart === 'machining' ? MACHINING_LOAD_LIMIT : 1

/**
 * Position of the speed within the row's range: machining rows (metals) take the top for every
 * machine class (DF131: a low speed is not the safe side on a router spindle); router rows keep the
 * rigidity's `rangePos` (their `n` is a single chart speed).
 */
const speedPos = (c: Ctx): number =>
  c.row.chart === 'machining' ? 1 : RIGIDITY_FACTORS[c.rigidity].rangePos

/** SF4: how far a value is over its limit, in words: "by 20 %", from twice the limit "7.1 times". */
export const overBy = (ratio: number): string =>
  ratio < 2 ? `by ${Math.max(1, Math.round((ratio - 1) * 100))} %` : `${ratio.toFixed(1)} times`

/** `feeds.powerExceeded` params: Pc and the power allowed (and the load limit when below 1). */
const powerParams = (row: MaterialRow, pc: number, budget: number): Record<string, number> =>
  loadLimit(row) < 1
    ? { cuttingPower: pc, availablePower: budget, loadLimit: loadLimit(row) }
    : { cuttingPower: pc, availablePower: budget }

/** Machine classes on which 3+ flutes in an aluminium slot clog (router frames, DF131). */
const ROUTER_CLASSES: ReadonlySet<Rigidity> = new Set([
  'extrusion',
  'hobby',
  'prosumer',
  'fixedGantry',
])

/**
 * The one rule for tools whose flutes pack with aluminium chips in a closed cut (a slot, a helix, a
 * bore): 3 or more flutes on a router-class machine, whatever presets the tool has. The warning
 * `feeds.manyFlutes` and every automatic choice of a tool ask it, so the app never suggests a tool
 * it then warns about (alpha TP4, SF10). Without a machine: a router (the default rigidity).
 * Doc: docs/architecture/feeds-speeds.md#hobby-metal-cutting-hardening-df131
 */
export const clogsInClosedCut = (
  tool: Pick<Tool, 'type' | 'fluteCount'>,
  materialClass: MaterialClass,
  rigidity: Rigidity = DEFAULT_RIGIDITY,
): boolean =>
  materialClass === 'aluminum' &&
  tool.type !== 'chamferMill' &&
  tool.type !== 'drill' &&
  tool.type !== 'brush' &&
  tool.fluteCount.canonical >= 3 &&
  ROUTER_CLASSES.has(rigidity)

/**
 * `feeds.manyFlutes` (DF131): 3 or more flutes slotting aluminium on a router-class machine pack
 * the flutes with chips (re-cut chips, welding, a jump in load); 1–2 flutes clear them.
 * DF157: only for an end mill in a closed cut: not a chamfer mill (its cone cuts an edge, the
 * chips leave over the open side), not a stepover pass narrower than the tool (facing: one side
 * open). Doc: docs/architecture/feeds-speeds.md#hobby-metal-cutting-hardening-df131
 */
function manyFlutes(c: Ctx, z: number): CuttingWarning | undefined {
  const e = c.input.engagement
  if (!clogsInClosedCut(c.input.tool, c.row.materialClass, c.rigidity)) return undefined
  // AC3: an adaptive pass keeps the warning (its helix entry is a slot)
  if (e.kind === 'stepover' && engagedWidth(e, c.D, c.locked.ae) < c.D - 1e-9) return undefined
  return warn(
    'feeds.manyFlutes',
    `A ${z}-flute end mill clogs with aluminium chips in a slot on this machine: use a 1 or 2 flute end mill, with air or a drop of cutting fluid.`,
    { flutes: z },
  )
}

/**
 * `feeds.manyFlutes` for `input` whatever gives its values: a preset or entered ones clog as the
 * calculator's do (TP4). None without calculator data.
 */
export function manyFlutesWarning(
  input: CuttingInput,
  data: readonly MaterialRow[] = MATERIAL_DATA,
): Option<CuttingWarning> {
  const found = contextOf(input, data)
  if ('noData' in found) return None
  return Option.nonNull(manyFlutes(found.ctx, input.tool.fluteCount.canonical))
}

/** "the spindle" or "80 % of the spindle's power" for power messages. */
const spindleWords = (row: MaterialRow): string =>
  loadLimit(row) < 1
    ? `${Math.round(loadLimit(row) * 100)} % of the spindle's power`
    : 'the spindle'

/**
 * One milling evaluation at stepdown `ap` (`apSteps` Some = calculator-owned). Locked `n`/`vf`
 * replace their recommendation (docs/architecture/feeds-speeds.md#locked-inputs). With a fixed
 * stepdown, a power excess reduces an unlocked feed (n kept, fz drops); a locked one only warns.
 */
/**
 * The corner radius F4 and F5 apply: a tapered ball is a flat end mill of Ø De (F11), its ball
 * already in De, so 0; else the tool's. The suggestion and the final-value check must share it
 * (DF189: the check applied the ball again and flagged the calculator's own feed as rubbing).
 */
function cornerRadiusOf(tool: Tool, e: Engagement): number {
  return e.kind === 'taper' ? 0 : tool.effectiveCornerRadius.toNumber()
}

function millAt(
  c: Ctx,
  ae: number,
  ap: number,
  apSteps: Option<DerivationStep[]>,
  powerReduced = false,
): MillResult {
  const { tool, machine, engagement } = c.input
  const { D, row, locked: L } = c
  const warnings: CuttingWarning[] = []
  // PW11: the level raises the chip load's position, at most the range's top
  const pos = factorRangePos(classFactors(row, c.rigidity).fzPos, factorsFor(c.input))
  const RE = cornerRadiusOf(tool, engagement)
  const z = tool.fluteCount.canonical

  // Chip load: F3 × F5, capped.
  const fz = pick(c.range, pos)
  const radial = rctf(ae, D)
  const axial = actf(RE, ap)
  const k = chipThinning(radial, axial)
  const fzSteps: DerivationStep[] = [
    // a chart rpm skips F1, so the chamfer's De (it picked the fz band) shows here
    ...(c.chamfer !== undefined && c.speed.field === 'n' ? [c.chamfer] : []),
    ...(c.fzScale === undefined
      ? [dataStep(row, 'fz', fz, 'mm', c.range)]
      : [
          dataStep(row, 'fz', pick(c.fzScale.chart, pos), 'mm', c.fzScale.chart),
          {
            step: 'fzScale' as const,
            formula:
              c.chamfer === undefined
                ? `fz = fz(${c.fzScale.chartDiameter} mm) · D / ${c.fzScale.chartDiameter}`
                : `fz = fz(${c.fzScale.chartDiameter} mm) · De / ${c.fzScale.chartDiameter}`,
            inputs:
              c.chamfer === undefined
                ? { fz: pick(c.fzScale.chart, pos), D, factor: c.fzScale.factor }
                : { fz: pick(c.fzScale.chart, pos), De: D, factor: c.fzScale.factor },
            result: pick(c.chipFloor?.scaled ?? c.range, pos),
            unit: 'mm',
          },
        ]),
    ...(c.chipFloor === undefined
      ? []
      : [
          {
            step: 'chipFloor' as const,
            formula: `fz ≥ least chip the edge cuts, ≤ ${
              engagement.kind === 'taper' ? 'σ·W / (kc·depth·l)' : '2·σ·W / (kc·depth²)'
            } the point holds`,
            inputs: {
              fz: pick(c.chipFloor.scaled, pos),
              floor: CHIP_FLOOR,
              ceiling: c.chipFloor.ceiling,
              min: c.range.min,
              max: c.range.max,
            },
            result: fz,
            unit: 'mm',
          },
        ]),
    {
      step: 'F3',
      formula: 'RCTF = 1 / (2·√((ae/D)·(1 − ae/D))) if ae < D/2, else 1',
      inputs: { ae, D, engagement: engagement.kind },
      result: radial,
      unit: '×',
    },
    {
      step: 'F5',
      formula: 'ACTF = 1 / sin κ, cos κ = (RE − ap)/RE if ap < RE, else 1',
      inputs: { RE, ap },
      result: axial,
      unit: '×',
    },
  ]
  if (radial * axial > CHIP_THINNING_CAP)
    fzSteps.push({
      step: 'cap',
      formula: `RCTF · ACTF ≤ ${CHIP_THINNING_CAP}`,
      inputs: { RCTF: radial, ACTF: axial },
      result: k,
      unit: '×',
    })
  const fzProg = fz * k

  // Spindle speed: locked; or following a locked feed (data chip load); or F4 → F1 → clamp.
  const dCalc = effectiveDiameter(D, RE, ap)
  // DF981, DF993: what keeps the spindle's torque at a held feed (a locked speed is the user's)
  const least = c.input.keepChip === true ? undefined : c.torqueChip
  const f4: DerivationStep | undefined =
    c.chamfer ??
    (RE > 0
      ? {
          step: 'F4',
          formula: 'De = D − 2·RE + 2·√(ap·(2·RE − ap)) if ap < RE, else D',
          inputs: { D, RE, ap },
          result: dCalc,
          unit: 'mm',
        }
      : undefined)
  let n: number
  let nSteps: DerivationStep[]
  if (L.n !== undefined) {
    n = L.n
    nSteps = [lockedStep('n', L.n, 'rpm')]
  } else if (L.vf !== undefined) {
    const keep = L.vf / (z * fzProg)
    nSteps = [
      {
        step: 'F2',
        formula: 'n = vf / (z · fz · RCTF · ACTF)',
        inputs: { vf: L.vf, z, fz, factor: k },
        result: keep,
        unit: 'rpm',
      },
    ]
    let wanted = keep
    if (least !== undefined && machine.isSome()) {
      const { maxSpeed } = machine.unwrap()
      const { n0 } = dataSpeed(c, speedPos(c), dCalc, f4)
      const torque = torqueSpeed({ n0, maxSpeed, vf: L.vf, z, k, least })
      if (torque > Math.max(keep, machine.unwrap().minSpeed)) {
        wanted = torque
        nSteps.push({
          step: 'torque',
          formula: `n ≥ min(n, ${TORQUE_SPEED_SHARE} · maxSpeed, vf / (z · k · fzLeast))`,
          inputs: { vf: L.vf, z, n: n0, maxSpeed, k, fzLeast: least },
          result: torque,
          unit: 'rpm',
        })
      }
    }
    n = clampToSpindle(wanted, machine, nSteps)
  } else {
    const speed = dataSpeed(c, speedPos(c), dCalc, f4)
    nSteps = speed.steps
    n = clampRpm(speed.n0, machine, nSteps, warnings)
    // DF886: the point no longer cuts: the slowest edge in contact
    nSteps.push(...contactSpeedStep(c.chamfer, n))
  }

  // Feed rate: locked; or F2 → clamp (an unlocked n is lowered to keep fz while ≥ minSpeed).
  let vf: number
  let vfSteps: DerivationStep[]
  if (L.vf !== undefined) {
    vf = L.vf
    vfSteps = [lockedStep('vf', L.vf, 'mm/min')]
  } else {
    const vf0 = feedRate(n, z, fzProg)
    vfSteps = [
      {
        step: 'F2',
        formula: 'vf = n · z · fz · RCTF · ACTF',
        inputs: { n, z, fz, factor: k },
        result: vf0,
        unit: 'mm/min',
      },
    ]
    vf = vf0
    if (machine.isSome() && vf0 > machine.unwrap().maxFeedXY) {
      const m = machine.unwrap()
      vf = m.maxFeedXY
      const n0 = n
      let forTorque = false
      if (L.n === undefined) {
        const keep = vf / (z * fzProg)
        n = Math.max(keep, m.minSpeed)
        // DF981: not below half the spindle's top speed while the chip stays thick enough to cut
        const torque =
          least === undefined ? 0 : torqueSpeed({ n0, maxSpeed: m.maxSpeed, vf, z, k, least })
        if (torque > n) {
          n = torque
          forTorque = true
        }
        vfSteps.push({
          step: 'feedClamp',
          formula: 'vf = min(maxFeedRate.x, .y); n = vf / (z · fz_prog), ≥ minSpeed',
          inputs: { vf: vf0, maxFeedXY: m.maxFeedXY, nKeepingFz: keep, minSpeed: m.minSpeed },
          result: vf,
          unit: 'mm/min',
        })
        nSteps.push({
          step: 'feedClamp',
          ...(forTorque
            ? {
                formula: `n = vf / (z · fz_prog), ≥ min(n, ${TORQUE_SPEED_SHARE} · maxSpeed, vf / (z · k · fzLeast))`,
                inputs: { vf, z, fzProg, n: n0, maxSpeed: m.maxSpeed, k, fzLeast: least! },
              }
            : {
                formula: 'n = vf / (z · fz_prog), ≥ minSpeed',
                inputs: { vf, z, fzProg, minSpeed: m.minSpeed },
              }),
          result: n,
          unit: 'rpm',
        })
      } else {
        vfSteps.push({
          step: 'feedClamp',
          formula: 'vf = min(maxFeedRate.x, .y); n locked, fz drops',
          inputs: { vf: vf0, maxFeedXY: m.maxFeedXY },
          result: vf,
          unit: 'mm/min',
        })
      }
      warnings.push(
        ...feedClampedWarning(
          m.toolFeed === true
            ? "Feed rate limited to the tool's max feed"
            : 'Feed rate limited to the machine maximum (X/Y)',
          false,
          {
            vf0,
            vf,
            max: m.maxFeedXY,
            n0,
            n,
            perRev: z,
            locked: L.n !== undefined,
            forTorque,
            ownLimit: m.toolFeed !== true,
          },
        ),
      )
    }
  }

  // Power: F6, F7 against the budget (loadLimit · Pavail); with a fixed stepdown an unlocked feed
  // absorbs an excess.
  const power = machine.andThen((m) => m.power)
  const pAvail = power.isSome()
    ? availablePower(power.unwrap(), n, machine.unwrap().maxSpeed)
    : Infinity
  const limit = loadLimit(row)
  const budget = pAvail * limit
  // a plunged chamfer (F12, DF141) cuts at the plunge rate: its power is checked below, on it
  const edge = plungedEdge(engagement)
  const angle = tool.angle.mapOr(90, (q) => q.canonical)
  const powerAt = (feed: number): { Q: number; pc: number } => {
    const q = materialRemovalRate(ae, ap, feed)
    return { Q: q, pc: rowCuttingPower(row, q, feed / (n * z * k)) }
  }
  const plungePowerAt = (plunge: number): { Q: number; pc: number } => {
    const q = plungedRemovalRate(D, edge ?? 0, plunge)
    return { Q: q, pc: rowCuttingPower(row, q, plungedChip(plunge, n, z, angle)) }
  }
  let { Q, pc } = powerAt(vf)
  let exceeded = edge === undefined && pc > budget * (1 + EPS)
  let feedReduced = false
  if (exceeded && apSteps.isNone() && L.vf === undefined) {
    const before = vf
    const pcBefore = pc
    // the feed factor C grows as the chip thins, so a few rounds may be needed
    for (let i = 0; i < MAX_POWER_ITERATIONS && pc > budget * (1 + EPS); i++) {
      vf = vf * (budget / pc) * 0.999
      ;({ Q, pc } = powerAt(vf))
    }
    vfSteps.push({
      step: 'power',
      formula:
        limit < 1
          ? 'vf reduced until Pc ≤ loadLimit · Pavail (n kept)'
          : 'vf reduced until Pc ≤ Pavail (n kept)',
      inputs:
        limit < 1
          ? { vf: before, PcBefore: pcBefore, Pavail: pAvail, loadLimit: limit }
          : { vf: before, PcBefore: pcBefore, Pavail: pAvail },
      result: vf,
      unit: 'mm/min',
    })
    exceeded = false
    feedReduced = true
  }

  const fzActual = vf / (n * z * k)
  warnings.push(...chipLoadWarnings(fzActual, c.range, false, rubbingAt(c, machine, vf, L)))

  // Plunge: F9 → clamp to Z.
  const pr0 = plungeRate(row.kPlunge, vf)
  const prSteps: DerivationStep[] = [
    dataStep(row, 'kPlunge', row.kPlunge, '×'),
    {
      step: 'F9',
      formula: 'plungeRate = kPlunge · vf',
      inputs: { kPlunge: row.kPlunge, vf },
      result: pr0,
      unit: 'mm/min',
    },
  ]
  let pr = clampZ(pr0, machine, prSteps)
  let plungeReduced = false
  if (edge !== undefined) {
    ;({ Q, pc } = plungePowerAt(pr))
    prSteps.push({
      step: 'F12',
      formula: 'Q = π/4 · (De² − d²) · plungeRate; h = plungeRate / (n · z) · sin(α/2)',
      inputs: { De: D, d: edge, plungeRate: pr, n, z, angle },
      result: Q,
      unit: 'mm³/min',
    })
    if (pc > budget * (1 + EPS)) {
      const before = pr
      const pcBefore = pc
      for (let i = 0; i < MAX_POWER_ITERATIONS && pc > budget * (1 + EPS); i++) {
        pr = pr * (budget / pc) * 0.999
        ;({ Q, pc } = plungePowerAt(pr))
      }
      prSteps.push({
        step: 'power',
        formula:
          limit < 1
            ? 'plungeRate reduced until Pc ≤ loadLimit · Pavail (n kept)'
            : 'plungeRate reduced until Pc ≤ Pavail (n kept)',
        inputs:
          limit < 1
            ? { plungeRate: before, PcBefore: pcBefore, Pavail: pAvail, loadLimit: limit }
            : { plungeRate: before, PcBefore: pcBefore, Pavail: pAvail },
        result: pr,
        unit: 'mm/min',
      })
      plungeReduced = true
    }
  }

  let spindleLoad: Option<number> = None
  if (power.isSome()) spindleLoad = Some((pc / pAvail) * 100)
  else
    warnings.push({
      code: 'feeds.powerSkipped',
      severity: 'info',
      message: 'Machine spindle power is not set, so the power check is skipped.',
      params: {},
    })
  if (exceeded || powerReduced || feedReduced || plungeReduced)
    warnings.push(
      warn(
        'feeds.powerExceeded',
        powerReduced
          ? `Cutting power exceeds ${spindleWords(row)}: suggested stepdown reduced to fit.`
          : feedReduced
            ? `Cutting power exceeds ${spindleWords(row)}: suggested feed rate reduced to fit.`
            : plungeReduced
              ? `Cutting power exceeds ${spindleWords(row)}: suggested plunge rate reduced to fit.`
              : `Cutting power exceeds ${spindleWords(row)}: reduce stepdown or stepover.`,
        powerParams(row, pc, budget),
      ),
    )
  const flutes = manyFlutes(c, z)
  if (flutes !== undefined) warnings.push(flutes)

  const feedDerivation = [...nSteps, ...fzSteps, ...vfSteps]
  return {
    pc,
    pAvail,
    budget,
    exceeded,
    suggestion: {
      spindleSpeed: Some({ value: n, unit: 'rpm', derivation: nSteps }),
      feedRate: Some({ value: vf, unit: 'mm/min', derivation: feedDerivation }),
      plungeRate: Some({ value: pr, unit: 'mm/min', derivation: [...feedDerivation, ...prSteps] }),
      stepdown: apSteps.map((steps) => ({ value: ap, unit: 'mm' as const, derivation: steps })),
      stepover: None,
      display: Some({
        dCalc,
        vc: surfaceSpeed(n, dCalc),
        fz: fzActual,
        chipThinning: k,
        Q: Some(Q),
        Pc: Some(pc),
        spindleLoad,
      }),
      warnings,
    },
  }
}

/**
 * Drilling: F1 with the drill diameter at the low end of the speed range (a faster drill only heats
 * more), F8, plungeRate = feedRate; no power check.
 * Doc: docs/architecture/feeds-speeds.md#drills-uxp1
 */
function drill(c: Ctx): CuttingSuggestion {
  const { machine } = c.input
  const { D, row, locked: L } = c
  const warnings: CuttingWarning[] = []
  const pos = factorRangePos(RIGIDITY_FACTORS[c.rigidity].rangePos, factorsFor(c.input))
  const chartFn = pick(c.range, pos)
  const e = c.input.engagement
  const depth = e.kind === 'drill' && isDeepHole(e.depth, D) ? e.depth : undefined
  /** DF1539: a deep hole's share of the chart's value, as a step that says why it is lower. */
  const deepStep = (symbol: 'n' | 'fn', from: number, unit: string): DerivationStep => ({
    step: 'deepHole',
    formula: `${symbol} × ${DEEP_HOLE_SHARE}: hole deeper than ${DEEP_HOLE_DIAMETERS} × Ø`,
    inputs: { [symbol]: from, depth: depth ?? 0, D },
    result: from * DEEP_HOLE_SHARE,
    unit,
    sources: row.sources.map((s) => s.ref),
  })
  const fn = depth === undefined ? chartFn : chartFn * DEEP_HOLE_SHARE
  const fnSteps = [
    dataStep(row, 'fn', chartFn, 'mm/rev', c.range),
    ...(depth === undefined ? [] : [deepStep('fn', chartFn, 'mm/rev')]),
  ]
  let n: number
  let nSteps: DerivationStep[]
  if (L.n !== undefined) {
    n = L.n
    nSteps = [lockedStep('n', L.n, 'rpm')]
  } else if (L.vf !== undefined) {
    // the chart's own feed per revolution, also in a deep hole: half of it would double the speed
    const n0 = L.vf / chartFn
    nSteps = [
      dataStep(row, 'fn', chartFn, 'mm/rev', c.range),
      {
        step: 'F8',
        formula: 'n = vf / fn',
        inputs: { vf: L.vf, fn: chartFn },
        result: n0,
        unit: 'rpm',
      },
    ]
    n = clampToSpindle(n0, machine, nSteps)
  } else {
    const speed = dataSpeed(c, 0, D, undefined)
    nSteps = speed.steps
    if (depth !== undefined) nSteps.push(deepStep('n', speed.n0, 'rpm'))
    const n0 = depth === undefined ? speed.n0 : speed.n0 * DEEP_HOLE_SHARE
    // the spindle's minimum is too fast only above the top of the speed range
    const tooFast: CuttingWarning[] = []
    n = clampRpm(n0, machine, nSteps, tooFast)
    if (surfaceSpeed(n, D) > c.speed.range.max * (1 + EPS))
      warnings.push(
        ...tooFast.map((w) => ({
          ...w,
          message:
            'Spindle speed below the machine minimum: the drill turns too fast (heat, wear). Consider a smaller drill, or a helical bore with an end mill.',
        })),
      )
  }
  let vf: number
  let vfSteps: DerivationStep[]
  if (L.vf !== undefined) {
    vf = L.vf
    vfSteps = [lockedStep('vf', L.vf, 'mm/min')]
  } else {
    const vf0 = drillFeed(fn, n)
    vfSteps = [
      ...fnSteps,
      { step: 'F8', formula: 'vf = fn · n', inputs: { fn, n }, result: vf0, unit: 'mm/min' },
    ]
    vf = vf0
    if (machine.isSome() && vf0 > machine.unwrap().maxFeedZ) {
      const m = machine.unwrap()
      vf = m.maxFeedZ
      const n0 = n
      if (L.n === undefined) {
        const keep = vf / fn
        n = Math.max(keep, m.minSpeed)
        vfSteps.push({
          step: 'feedClamp',
          formula: 'vf = maxFeedRate.z; n = vf / fn, ≥ minSpeed',
          inputs: { vf: vf0, maxFeedZ: m.maxFeedZ, nKeepingFn: keep, minSpeed: m.minSpeed },
          result: vf,
          unit: 'mm/min',
        })
        nSteps.push({
          step: 'feedClamp',
          formula: 'n = vf / fn, ≥ minSpeed',
          inputs: { vf, fn, minSpeed: m.minSpeed },
          result: n,
          unit: 'rpm',
        })
      } else {
        vfSteps.push({
          step: 'feedClamp',
          formula: 'vf = maxFeedRate.z; n locked, fn drops',
          inputs: { vf: vf0, maxFeedZ: m.maxFeedZ },
          result: vf,
          unit: 'mm/min',
        })
      }
      warnings.push(
        ...feedClampedWarning(
          m.toolPlunge === true
            ? "Drilling feed limited to the tool's max plunge rate"
            : 'Drilling feed limited to the machine maximum (Z)',
          true,
          {
            vf0,
            vf,
            max: m.maxFeedZ,
            n0,
            n,
            perRev: 1,
            locked: L.n !== undefined,
          },
        ),
      )
    }
  }
  const fnActual = vf / n
  warnings.push(...chipLoadWarnings(fnActual, c.range, true, c.rubbing))
  const derivation = [...nSteps, ...vfSteps]
  const feed: Suggested = { value: vf, unit: 'mm/min', derivation }
  return {
    spindleSpeed: Some({ value: n, unit: 'rpm', derivation: nSteps }),
    feedRate: Some(feed),
    plungeRate: Some(feed),
    stepdown: None,
    stepover: None,
    display: Some({
      dCalc: D,
      vc: surfaceSpeed(n, D),
      fz: fnActual,
      chipThinning: 1,
      Q: None,
      Pc: None,
      spindleLoad: None,
    }),
    warnings,
  }
}

/**
 * Slack of the chip load range for values rounded to whole rpm and mm/min (hardening DF138 F5):
 * a recommended 2,743 mm/min gave 0.076194 mm against the data minimum 0.0762 and warned.
 */
const ROUNDING = 1e-3

/** `feeds.rubbing` below the data range (or `rubbing`, DF951), `feeds.chipLoadHigh` above it. */
function chipLoadWarnings(
  actual: number,
  range: Range,
  isDrill: boolean,
  rubbing = range.min,
): CuttingWarning[] {
  if (actual < rubbing * (1 - ROUNDING))
    return [
      isDrill
        ? warn('feeds.rubbing', 'Feed per revolution is below the data minimum: the drill rubs.', {
            feedPerRev: actual,
            minimum: range.min,
          })
        : warn(
            'feeds.rubbing',
            'Chips are thinner than the data minimum: the tool rubs and heats.',
            {
              chipLoad: actual,
              minimum: rubbing,
            },
          ),
    ]
  if (actual > range.max * (1 + ROUNDING))
    return [
      isDrill
        ? warn(
            'feeds.chipLoadHigh',
            `Feed per revolution exceeds the data maximum ${overBy(actual / range.max)}: the drill may break.`,
            { feedPerRev: actual, maximum: range.max },
          )
        : warn(
            'feeds.chipLoadHigh',
            `Chip load exceeds the data maximum ${overBy(actual / range.max)}: the tool may break or chatter.`,
            { chipLoad: actual, maximum: range.max },
          ),
    ]
  return []
}

/** The coarsest step a preset's feed is rounded down by (0.1 in/min, mm/min). */
const FEED_STEP = 2.54

/**
 * The chip below which `feeds.rubbing` fires at feed `vf`: the thinner one the calculator itself
 * takes for the torque where the feed is held (DF981: at the max feed; DF993: locked, the speed
 * left to the calculator), else the cut's own.
 */
const rubbingAt = (
  c: { readonly rubbing: number; readonly torqueChip?: number },
  machine: Option<MachineLimits>,
  vf: number,
  locked: LockedInputs = {},
): number =>
  c.torqueChip !== undefined &&
  ((locked.vf !== undefined && locked.n === undefined) ||
    machine.mapOr(false, (m) => vf >= m.maxFeedXY * (1 - ROUNDING) - FEED_STEP))
    ? Math.min(c.rubbing, c.torqueChip)
    : c.rubbing

/** The values that will be run (canonical units); `ap`/`ae` omitted when not milling. */
export interface CuttingValues {
  readonly n: number
  readonly vf: number
  readonly ap?: number
  readonly ae?: number
  /** Plunge rate: the cutting feed of a plunged chamfer (F12, DF141); unused otherwise. */
  readonly vp?: number
}

/** A plunged chamfer's edge Ø (F12, DF141); undefined for every other cut. */
export const plungedEdge = (e: Engagement): number | undefined =>
  e.kind === 'chamfer' ? e.plunge?.edgeDiameter : undefined

/** A final-value warning on the field to change. */
export interface CheckWarning extends CuttingWarning {
  readonly field: 'feedRate' | 'stepdown' | 'plungeRate'
  /** SF4 `powerFarExceeded`: over twice the available power; else the code is the rule. */
  readonly rule?: string
}

/**
 * The final-value check's model of a cut (chip load and power at given values), shared with the
 * recommended-preset adaptation so an adapted value is judged exactly as the check judges it
 * (docs/architecture/feeds-speeds.md#recommended-presets-on-the-plan-machine-hardening-df139).
 */
export interface CheckModel {
  readonly row: MaterialRow
  /** `fz` (milling, mm/tooth) or `fn` (drilling, mm/rev) range of the band. */
  readonly range: Range
  /** The chip below which the cut rubs (DF951); the range's minimum for most cuts. */
  readonly rubbing: number
  /**
   * DF981, DF993: the least chip (mm/tooth) the speed may thin the chip to at a held feed, to keep
   * the spindle's torque; absent where the chip is kept (DF56).
   */
  readonly torqueChip?: number
  readonly isDrill: boolean
  /** The axial engagement fixed by the strategy (helix pitch, chamfer depth); else the stepdown. */
  readonly fixedAp: number | undefined
  /** A plunged chamfer (DF141): its power is F12 at `values.vp` (None without it). */
  readonly plunged: boolean
  /** Chip thinning F3 × F5 (capped) at `values`; 1 for drilling. */
  chipThinning(values: CuttingValues): number
  /** The chip after thinning (milling) or feed per revolution (drilling) at `values`. */
  chipLoad(values: CuttingValues): number
  /**
   * F7 and its budget (`loadLimit · Pavail` at `values.n`, kW) at `values`; None for drilling,
   * without an axial engagement or without the machine's spindle power.
   */
  power(values: CuttingValues): Option<{ readonly pc: number; readonly budget: number }>
}

/** The check model of `input` (its `locked` ignored); None without data. */
export function checkModel(
  input: CuttingInput,
  data: readonly MaterialRow[] = MATERIAL_DATA,
): Option<CheckModel> {
  const found = contextOf(input, data)
  if ('noData' in found) return None
  const c = found.ctx
  const { tool, machine, engagement: e } = input
  const isDrill = e.kind === 'drill'
  const D = c.D
  const RE = cornerRadiusOf(tool, e)
  const z = tool.fluteCount.canonical
  const ae = (v: CuttingValues) => engagedWidth(e, D, v.ae)
  const apOf = (v: CuttingValues) => fixedAp(e) ?? v.ap
  const k = (v: CuttingValues): number => {
    if (isDrill) return 1
    const ap = apOf(v)
    return chipThinning(rctf(ae(v), D), ap === undefined ? 1 : actf(RE, ap))
  }
  const chipLoad = (v: CuttingValues) => (isDrill ? v.vf / v.n : v.vf / (v.n * z * k(v)))
  const spindle = machine.andThen((m) => m.power.map((p) => ({ p, max: m.maxSpeed })))
  const edge = plungedEdge(e)
  const angle = tool.angle.mapOr(90, (q) => q.canonical)
  return Some({
    row: c.row,
    range: c.range,
    rubbing: c.rubbing,
    ...(c.torqueChip !== undefined && { torqueChip: c.torqueChip }),
    isDrill,
    fixedAp: fixedAp(e),
    plunged: edge !== undefined,
    chipThinning: k,
    chipLoad,
    power: (v) => {
      const ap = apOf(v)
      if (isDrill || ap === undefined || spindle.isNone()) return None
      if (edge !== undefined && v.vp === undefined) return None
      const { p, max } = spindle.unwrap()
      return Some({
        pc:
          edge !== undefined
            ? rowCuttingPower(
                c.row,
                plungedRemovalRate(D, edge, v.vp!),
                plungedChip(v.vp!, v.n, z, angle),
              )
            : rowCuttingPower(c.row, materialRemovalRate(ae(v), ap, v.vf), chipLoad(v)),
        budget: availablePower(p, v.n, max) * loadLimit(c.row),
      })
    },
  })
}

/**
 * Final-value check (docs/architecture/feeds-speeds.md#final-value-check): chip load against
 * the data range and cutting power, on the values that will be used, entered ones included.
 * Of `input.locked` only whether the feed alone is (DF993, `rubbingAt`). No data → no warnings (the calculator reports `feeds.noData`).
 * Spindle range and feed limits are the plan's machine checks (`plan.machine`).
 */
export function checkCutting(
  input: CuttingInput,
  values: CuttingValues,
  data: readonly MaterialRow[] = MATERIAL_DATA,
): readonly CheckWarning[] {
  const found = checkModel(input, data)
  if (found.isNone() || !(values.n > 0) || !(values.vf > 0)) return []
  const m = found.unwrap()
  const on =
    (field: CheckWarning['field']) =>
    (w: CuttingWarning): CheckWarning => ({ ...w, field })
  const out: CheckWarning[] = chipLoadWarnings(
    m.chipLoad(values),
    m.range,
    m.isDrill,
    rubbingAt(m, input.machine, values.vf, input.locked),
  ).map(on('feedRate'))
  m.power(values).map(({ pc, budget }) => {
    if (pc > budget * (1 + EPS))
      out.push({
        ...warn(
          'feeds.powerExceeded',
          `Cutting power exceeds ${spindleWords(m.row)} ${overBy(pc / budget)}: ${
            pc > 2 * budget ? 'the spindle stalls or the tool breaks. Reduce' : 'reduce'
          } ${m.plunged ? 'the plunge rate' : 'stepdown, stepover or feed'}.`,
          powerParams(m.row, pc, budget),
        ),
        // SF4: a finding of its own, so a dismissed small excess does not hide a large one
        ...(pc > 2 * budget ? { rule: 'powerFarExceeded' } : {}),
        field: m.plunged ? 'plungeRate' : m.fixedAp === undefined ? 'stepdown' : 'feedRate',
      })
  })
  return out
}

/** Relative tolerance of the power comparison (the final-value check's). */
export const CHECK_EPS = EPS

/**
 * The derived display values (surface speed, chip load after chip thinning, Q, Pc, spindle load)
 * at the values that will be used, entered ones included, as `checkCutting` sees them
 * (docs/architecture/feeds-speeds.md#final-value-check). None without data or without positive
 * `n` and `vf`. Q and Pc need a stepdown (milling only); spindle load the machine's power.
 */
export function cuttingAt(
  input: CuttingInput,
  values: CuttingValues,
  data: readonly MaterialRow[] = MATERIAL_DATA,
): Option<CuttingDisplay> {
  const found = contextOf(input, data)
  if ('noData' in found || !(values.n > 0) || !(values.vf > 0)) return None
  const c = found.ctx
  const { tool, machine, engagement: e } = input
  const D = c.D
  if (e.kind === 'drill')
    return Some({
      dCalc: D,
      vc: surfaceSpeed(values.n, D),
      fz: values.vf / values.n,
      chipThinning: 1,
      Q: None,
      Pc: None,
      spindleLoad: None,
    })
  const ae = engagedWidth(e, D, values.ae)
  const ap = fixedAp(e) ?? values.ap
  const RE = cornerRadiusOf(tool, e)
  const z = tool.fluteCount.canonical
  const k = chipThinning(rctf(ae, D), ap === undefined ? 1 : actf(RE, ap))
  const dCalc = ap === undefined ? D : effectiveDiameter(D, RE, ap)
  const fz = values.vf / (values.n * z * k)
  // a plunged chamfer cuts at the plunge rate (F12, DF141)
  const edge = plungedEdge(e)
  const angle = tool.angle.mapOr(90, (q) => q.canonical)
  const Q: Option<number> =
    edge !== undefined
      ? Option.nonNull(values.vp).map((vp) => plungedRemovalRate(D, edge, vp))
      : ap === undefined
        ? None
        : Some(materialRemovalRate(ae, ap, values.vf))
  const Pc: Option<number> = Q.map((q) =>
    rowCuttingPower(
      c.row,
      q,
      edge !== undefined ? plungedChip(values.vp!, values.n, z, angle) : fz,
    ),
  )
  const spindleLoad: Option<number> = machine.andThen((m) =>
    Pc.andThen((pc) => m.power.map((p) => (pc / availablePower(p, values.n, m.maxSpeed)) * 100)),
  )
  return Some({
    dCalc,
    vc: surfaceSpeed(values.n, dCalc),
    fz,
    chipThinning: k,
    Q,
    Pc,
    spindleLoad,
  })
}

/**
 * The finishing pass warns below this share of the data minimum (DF74): a light finishing cut
 * between it and the minimum is left alone, the research case (0.055 of 0.127 mm) is below it.
 * Doc: docs/architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74
 */
const FINISH_RUBBING_FRACTION = 0.5

/**
 * DF1589: the least finishing chip in sheet goods (mm/tooth). The charts' minimum there (0.127 mm
 * for a 1/4" tool) is a slotting value; a router's light finishing pass cuts well far below it.
 * Doc: docs/architecture/feeds-speeds.md#finishing-in-sheet-goods-hardening-df1589
 */
export const SHEET_FINISH_CHIP = 0.03

/** The finishing pass's feed and chip at the values used (DF74). */
export interface FinishingFeed {
  /** Radial engagement: the finishing allowance (mm, at most D). */
  readonly allowance: number
  /** `vf · kf / kr`, at most the machine's X/Y max feed (mm/min). */
  readonly feedRate: number
  /** `kf`: F3 at the allowance × F5 at the finish stepdown, capped. */
  readonly chipThinning: number
  /** Chip after chip thinning at `feedRate` (mm/tooth). */
  readonly fz: number
  /** The machine's feed limit held `feedRate` below the chip-load-keeping feed. */
  readonly clamped: boolean
  /** A real chip (mm/tooth): the data range's minimum; in sheet goods `rubsBelow` (DF1589). */
  readonly minimum: number
  /** The finishing pass rubs below this chip (mm/tooth). */
  readonly rubsBelow: number
  /** DF1010: the least chip a held feed may leave in metal (`CheckModel.torqueChip`). */
  readonly torqueChip?: number
}

/**
 * The finishing pass's own feed (docs/architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74):
 * the feed that keeps the chip load of the values used at the radial engagement `allowance`
 * (axial `finishAp`), at most the machine's X/Y feed limit. None without data, without positive
 * `n` and `vf`, for drills, chamfer and taper engagements, or without an allowance.
 */
export function finishingAt(
  input: CuttingInput,
  values: CuttingValues,
  allowance: number,
  finishAp: number,
  data: readonly MaterialRow[] = MATERIAL_DATA,
): Option<FinishingFeed> {
  const e = input.engagement
  if (e.kind === 'drill' || e.kind === 'chamfer' || e.kind === 'taper' || !(allowance > 0))
    return None
  const found = contextOf(input, data)
  if ('noData' in found || !(values.n > 0) || !(values.vf > 0)) return None
  const c = found.ctx
  const D = c.D
  const RE = input.tool.effectiveCornerRadius.toNumber()
  const z = input.tool.fluteCount.canonical
  if (!(z > 0)) return None
  const ae = engagedWidth(e, D, values.ae)
  const ap = fixedAp(e) ?? values.ap
  const kr = chipThinning(rctf(ae, D), ap === undefined ? 1 : actf(RE, ap))
  const kf = chipThinning(rctf(Math.min(allowance, D), D), actf(RE, finishAp))
  const keeping = (values.vf * kf) / kr
  // DF131, machining rows (metals): no faster than the roughing pass removes material (Q = ae·ap·vf),
  // so the finishing pass's mean cutting force and power stay those of the roughing pass
  const roughQ = ap === undefined ? undefined : ae * ap * values.vf
  const finishArea = Math.min(allowance, D) * finishAp
  const wanted =
    c.row.chart === 'machining' && roughQ !== undefined && finishArea > 0
      ? Math.min(keeping, roughQ / finishArea)
      : keeping
  const max = input.machine.mapOr(Infinity, (m) => m.maxFeedXY)
  const feedRate = Math.min(wanted, max)
  const sheet = c.row.materialClass === 'sheetGood'
  const half = FINISH_RUBBING_FRACTION * c.range.min
  const rubsBelow = sheet ? Math.min(SHEET_FINISH_CHIP, half) : half
  return Some({
    allowance: Math.min(allowance, D),
    feedRate,
    chipThinning: kf,
    fz: feedRate / (values.n * z * kf),
    clamped: wanted > max * (1 + EPS),
    minimum: sheet ? rubsBelow : c.range.min,
    rubsBelow,
    ...(c.torqueChip !== undefined && { torqueChip: c.torqueChip }),
  })
}

const lockedStep = (field: 'n' | 'vf' | 'ae', value: number, unit: string): DerivationStep => ({
  step: 'locked',
  formula: `${field} locked by the user`,
  inputs: { [field]: value },
  result: value,
  unit,
})

/** Clamp to the spindle range without the calculator's rpm warnings (a locked feed's n). */
function clampToSpindle(
  n0: number,
  machine: Option<MachineLimits>,
  steps: DerivationStep[],
): number {
  if (machine.isNone()) return n0
  const { minSpeed, maxSpeed } = machine.unwrap()
  const n = Math.min(maxSpeed, Math.max(minSpeed, n0))
  if (n !== n0)
    steps.push(
      clampStep('rpmClamp', 'minSpeed ≤ n ≤ maxSpeed', { n: n0, minSpeed, maxSpeed }, n, 'rpm'),
    )
  return n
}

/**
 * Spindle speed before clamping: F1 from the row's `vc` at `dCalc` (after the F4 step, if any),
 * or the chart spindle speed `n` (router-bit charts; F4 then only affects the actual vc shown).
 */
function dataSpeed(
  c: Ctx,
  pos: number,
  dCalc: number,
  f4: DerivationStep | undefined,
): { n0: number; steps: DerivationStep[] } {
  const { field, range } = c.speed
  const value = pick(range, pos)
  if (field === 'n') return { n0: value, steps: [dataStep(c.row, 'n', value, 'rpm', range)] }
  const n0 = spindleSpeed(value, dCalc)
  const steps = [
    c.row.drillFeedShare !== undefined
      ? {
          ...dataStep(c.row, 'vc', value, 'm/min', range),
          formula: 'vc = min (the low end of the range)',
        }
      : c.row.chart === 'machining'
        ? {
            ...dataStep(c.row, 'vc', value, 'm/min', range),
            formula: 'vc = max (the top of the range)',
          }
        : dataStep(c.row, 'vc', value, 'm/min', range),
  ]
  if (f4 !== undefined) steps.push(f4)
  steps.push({
    step: 'F1',
    formula: 'n = vc·1000 / (π·Dcalc)',
    inputs: { vc: value, Dcalc: dCalc },
    result: n0,
    unit: 'rpm',
  })
  return { n0, steps }
}

function clampRpm(
  n0: number,
  machine: Option<MachineLimits>,
  steps: DerivationStep[],
  warnings: CuttingWarning[],
): number {
  if (machine.isNone()) return n0
  const { minSpeed, maxSpeed } = machine.unwrap()
  if (n0 > maxSpeed) {
    // DF571: the spindle's maximum is where the suggestion starts (the chip load at the rpm the
    // machine has; only the surface speed is lower): the step shows it, no finding
    steps.push(clampStep('rpmClamp', 'n ≤ spindle.maxSpeed', { n: n0, maxSpeed }, maxSpeed, 'rpm'))
    return maxSpeed
  }
  if (n0 < minSpeed) {
    steps.push(clampStep('rpmClamp', 'n ≥ spindle.minSpeed', { n: n0, minSpeed }, minSpeed, 'rpm'))
    warnings.push(
      warn(
        'feeds.rpmBelowMachine',
        'Spindle speed below the machine minimum: surface speed too high (heat, wear). Consider a smaller tool or fewer flutes.',
        { suggested: n0, minSpeed },
      ),
    )
    return minSpeed
  }
  return n0
}

function clampZ(v: number, machine: Option<MachineLimits>, steps: DerivationStep[]): number {
  if (machine.isNone() || v <= machine.unwrap().maxFeedZ) return v
  const { maxFeedZ } = machine.unwrap()
  steps.push(
    clampStep('feedClamp', 'plungeRate ≤ maxFeedRate.z', { v, maxFeedZ }, maxFeedZ, 'mm/min'),
  )
  // DF571: a slower plunge compromises nothing: the step shows it, no finding
  return maxFeedZ
}

const clampStep = (
  step: StepId,
  formula: string,
  inputs: Record<string, number>,
  result: number,
  unit: string,
): DerivationStep => ({ step, formula, inputs, result, unit })

function dataStep(
  row: MaterialRow,
  field: 'vc' | 'n' | 'fz' | 'fn' | 'apSlot' | 'kPlunge',
  result: number,
  unit: string,
  range?: Range,
): DerivationStep {
  const inputs: Record<string, number | string> = {
    field,
    materialClass: row.materialClass,
    toolMaterial: row.toolMaterial,
  }
  if (range !== undefined) Object.assign(inputs, { min: range.min, max: range.max })
  const estimated = row.estimated?.includes(field) === true
  return {
    step: 'data',
    formula:
      range === undefined
        ? `${field} from the material table`
        : `${field} = min + rangePos · (max − min)`,
    inputs: estimated ? { ...inputs, estimated: 'yes' } : inputs,
    result,
    unit,
    sources: row.sources.filter((s) => s.fields.includes(field)).map((s) => s.ref),
  }
}

/**
 * `feeds.feedClamped` of a feed the machine caps (hardening DF56): says whether the spindle speed
 * came down with the feed and kept the chip load, stopped at the machine minimum or is locked,
 * and by how much the chip load drops then. `perRev`: flutes (milling) or 1 (drilling, `fn`).
 * Doc: docs/architecture/feeds-speeds.md#feed-clamp-and-chip-load-hardening-df56
 */
function feedClampedWarning(
  lead: string,
  isDrill: boolean,
  c: {
    readonly vf0: number
    readonly vf: number
    readonly max: number
    readonly n0: number
    readonly n: number
    readonly perRev: number
    readonly locked: boolean
    /** DF981: the speed was held up for the spindle's torque, the chip thinned instead. */
    readonly forTorque?: boolean
    /** The limit is the machine's own, not the tool's. */
    readonly ownLimit?: boolean
  },
): CuttingWarning[] {
  const before = c.vf0 / (c.n0 * c.perRev)
  const after = c.vf / (c.n * c.perRev)
  const drop = Math.max(0, (1 - after / before) * 100)
  const what = isDrill ? 'feed per revolution' : 'chip load'
  const kept = drop < 0.5
  const ending = kept
    ? `spindle speed lowered with it, so the ${what} stays`
    : c.locked
      ? `the spindle speed is locked, so the ${what} drops by ${Math.round(drop)} %`
      : c.forTorque === true
        ? `the spindle speed stays up for its torque, so the ${what} drops by ${Math.round(drop)} % (still enough to cut)`
        : `the spindle speed stops at the machine minimum, so the ${what} drops by ${Math.round(drop)} %`
  // DF571: the chip load kept is working within the machine (the steps show it): no finding; a
  // dropped one is a warning (feeds.rubbing follows when it falls below the data range)
  if (kept) return []
  // DF993: nor is the calculator's own thinner chip within the machine's limit
  if (c.forTorque === true && c.ownLimit === true) return []
  const w = warn('feeds.feedClamped', `${lead}; ${ending}.`, {
    suggested: c.vf0,
    maxFeedRate: c.max,
    spindleSpeed: c.n,
    suggestedSpindleSpeed: c.n0,
    chipLoad: after,
    suggestedChipLoad: before,
    chipLoadDrop: drop,
  })
  // DF981: the calculator's own choice, the chip still above the least one: a note
  return [c.forTorque === true ? { ...w, severity: 'info' } : w]
}

const warn = (
  code: CuttingWarningCode,
  message: string,
  params: Record<string, number | string>,
): CuttingWarning => ({ code, severity: 'warning', message, params })

function noData(reason: string, params: Record<string, number | string>): CuttingSuggestion {
  return {
    spindleSpeed: None,
    feedRate: None,
    plungeRate: None,
    stepdown: None,
    stepover: None,
    display: None,
    warnings: [warn('feeds.noData', `No feeds-and-speeds data: ${reason}.`, params)],
  }
}
