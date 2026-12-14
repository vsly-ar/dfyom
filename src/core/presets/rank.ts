/**
 * Relevance of cutting presets for one pass (v0.7 PW12, proposal § Presets, Relevance score):
 * hard filters (pass type family, tool type, tip angle), then points for tool, material, machine,
 * provenance and recency. Pure; the Presets tab and `plan.operation.feeds.get` rank with it.
 * Doc: docs/plans/proposal-plan-workbench.md#presets, #implementation-pw12
 */
import type { PresetPassType } from '../library/cutting-preset.dto'
import type { MaterialClass } from '../library/item'
import type { Rigidity } from '../library/machine.dto'
import type { ToolType } from '../library/tool.dto'
import type { PresetCandidate } from './candidate'

/** The pass a preset is ranked for. */
export interface RankContext {
  readonly passType: PresetPassType
  readonly toolType: ToolType
  /** The tool copy's library item. */
  readonly toolId?: string
  /** mm. */
  readonly diameter: number
  readonly fluteCount: number
  readonly tipAngle?: number
  readonly materialClass: MaterialClass
  readonly materialName?: string
  readonly machineId?: string
  readonly rigidity?: Rigidity
  /**
   * AC6: the pass takes the clearing strategy (a pocket's clear or rough pass; AC7: a profile's
   * cutting or rough pass, its slot cleared adaptively): an adaptive preset (`params.clearing`
   * adaptive, its feed raised for chip thinning) applies only there, never to a facing, a drilling
   * or a chamfer.
   */
  readonly takesClearing?: boolean
  /** ms since the epoch (recency). */
  readonly now: number
}

/** How a preset's keys match the pass (the row's match chips). */
export interface PresetMatch {
  /** `same`: the exact tool; `similar`: Ø within ±25 %; `other`: another Ø; `any`: no Ø key. */
  readonly tool: 'same' | 'similar' | 'other' | 'any'
  /** `same`: class and name; `class`: same class; `neighbour`: a neighbouring class. */
  readonly material: 'same' | 'class' | 'neighbour' | 'other' | 'any'
  readonly machine?: 'same' | 'rigidity'
  /** Saved for this pass type (else for another of its family). */
  readonly passType: boolean
}

export interface RankedPreset {
  readonly candidate: PresetCandidate
  readonly score: number
  readonly match: PresetMatch
}

/**
 * Pass type families: a preset applies within its family (a walls preset to a floor pass), not
 * across (proposal: "hard filters (pass type family …)").
 */
export const PASS_FAMILY: Readonly<Record<PresetPassType, string>> = {
  rough: 'bulk',
  clear: 'bulk',
  profile: 'bulk',
  walls: 'finish',
  floor: 'finish',
  drill: 'drill',
  chamfer: 'v',
  engrave: 'v',
  // PW15: a decorative pass's presets carry its pattern's params: each type its own family
  texture: 'texture',
  raster: 'raster',
  crosshatch: 'crosshatch',
  spiral: 'spiral',
  radial: 'radial',
  perlee: 'perlee',
  flute: 'flute',
  // DF280: the slope finish (no presets yet: its feeds are its tool's)
  slope: 'slope',
  // a skin pass cuts as a profile does
  skin: 'bulk',
}

/** The pass types whose feeds are the operation's cutting feeds (a tool preset applies there). */
const CUTTING: readonly PresetPassType[] = [
  'clear',
  'profile',
  'drill',
  'chamfer',
  'engrave',
  'skin',
]

/** Material classes cut much alike (the `neighbour` points). */
const NEIGHBOURS: Readonly<Record<MaterialClass, readonly MaterialClass[]>> = {
  softwood: ['hardwood', 'sheetGood'],
  hardwood: ['softwood', 'sheetGood'],
  sheetGood: ['softwood', 'hardwood'],
  plastic: [],
  aluminum: ['brass'],
  brass: ['aluminum'],
  steel: [],
  other: [],
}

/** Points (proposal § Presets). */
export const POINTS = {
  toolExact: 40,
  diameter: 25,
  flutes: 5,
  materialExact: 25,
  materialClass: 15,
  materialNeighbour: 5,
  machineSame: 15,
  machineRigidity: 8,
  provenance: { proven: 10, user: 6, builtin: 4, recommended: 2 },
  recency: 5,
  /** Days for recency points to halve. */
  halfLife: 90,
} as const

/** Tip angles within this many degrees are the same tool geometry. */
const TIP_ANGLE_TOLERANCE = 0.5

const DAY_MS = 86_400_000

/** AC6: a preset that switches its pass to adaptive clearing (its feeds are adaptive's). */
export const isAdaptivePreset = (c: PresetCandidate): boolean =>
  c.params?.['clearing'] === 'adaptive'

/** Whether `c` may apply to the pass at all (the hard filters). */
export function presetApplies(c: PresetCandidate, ctx: RankContext): boolean {
  const k = c.key
  if (k.passType === undefined) {
    if (!CUTTING.includes(ctx.passType)) return false
  } else if (PASS_FAMILY[k.passType] !== PASS_FAMILY[ctx.passType]) return false
  if (k.toolType !== ctx.toolType) return false
  if (
    k.tipAngle !== undefined &&
    ctx.tipAngle !== undefined &&
    Math.abs(k.tipAngle - ctx.tipAngle) > TIP_ANGLE_TOLERANCE
  )
    return false
  // a tool's own presets are for that tool only
  if (c.source === 'tool' && k.toolId !== ctx.toolId) return false
  if (isAdaptivePreset(c) && ctx.takesClearing !== true) return false
  return true
}

/** The score and match chips of a preset that applies. */
export function scorePreset(c: PresetCandidate, ctx: RankContext): RankedPreset {
  const k = c.key
  let score = 0
  let tool: PresetMatch['tool'] = 'any'
  if (k.toolId !== undefined && k.toolId === ctx.toolId) {
    score += POINTS.toolExact
    tool = 'same'
  } else {
    if (k.diameter !== undefined) {
      const off = Math.abs(k.diameter - ctx.diameter) / ctx.diameter
      if (off <= 0.25) {
        score += POINTS.diameter * (1 - off / 0.25)
        tool = 'similar'
      } else tool = 'other'
    }
    if (k.fluteCount !== undefined && k.fluteCount === ctx.fluteCount) score += POINTS.flutes
  }
  let material: PresetMatch['material'] = 'any'
  if (k.materialClass !== undefined) {
    if (k.materialClass === ctx.materialClass) {
      const named = k.materialName !== undefined && k.materialName === ctx.materialName
      score += named ? POINTS.materialExact : POINTS.materialClass
      material = named ? 'same' : 'class'
    } else if (NEIGHBOURS[ctx.materialClass].includes(k.materialClass)) {
      score += POINTS.materialNeighbour
      material = 'neighbour'
    } else material = 'other'
  }
  let machine: PresetMatch['machine']
  if (k.machineId !== undefined && k.machineId === ctx.machineId) {
    score += POINTS.machineSame
    machine = 'same'
  } else if (k.rigidity !== undefined && k.rigidity === ctx.rigidity) {
    score += POINTS.machineRigidity
    machine = 'rigidity'
  }
  score += POINTS.provenance[c.provenance]
  if (c.updatedAt !== undefined) {
    const age = (ctx.now - Date.parse(c.updatedAt)) / DAY_MS
    if (Number.isFinite(age))
      score += POINTS.recency * Math.pow(0.5, Math.max(0, age) / POINTS.halfLife)
  }
  return {
    candidate: c,
    score: Math.round(score * 100) / 100,
    match: {
      tool,
      material,
      ...(machine === undefined ? {} : { machine }),
      passType: k.passType === undefined || k.passType === ctx.passType,
    },
  }
}

/**
 * The presets that apply to the pass, best first: by score, then those saved for this pass type,
 * then by name.
 */
export function rankPresets(
  candidates: readonly PresetCandidate[],
  ctx: RankContext,
): RankedPreset[] {
  return candidates
    .filter((c) => presetApplies(c, ctx))
    .map((c) => scorePreset(c, ctx))
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.match.passType) - Number(a.match.passType) ||
        // AC6: adaptive stays opt-in: on a tie, the preset that keeps the pass's strategy first
        Number(isAdaptivePreset(a.candidate)) - Number(isAdaptivePreset(b.candidate)) ||
        a.candidate.name.localeCompare(b.candidate.name),
    )
}

/** The list's first rows (then More). */
export const PRESETS_SHOWN = 8
