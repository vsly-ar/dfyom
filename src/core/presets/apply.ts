/**
 * Applying and saving cutting presets (v0.7 PW12, proposal § Presets): a preset's ratios scaled
 * to the pass's tool and adapted down to the plan machine (spindle range, X/Y and Z max feed;
 * DF139's direction: never up), the ratios of a pass's values for Save as preset, and whether an
 * applied preset changed since (the Update chip). Pure.
 * Doc: docs/plans/proposal-plan-workbench.md#presets, #implementation-pw12
 */
import type { PresetPassType } from '../library/cutting-preset.dto'
import type { Tool } from '../library/tool'
import type { MachineLimits } from '../feeds-speeds/suggest'
import type { FeedField } from '../plan/plan.dto'
import { isDecorType } from '../plan/passes/model'
import type { PresetCandidate, PresetRatios, PresetSource } from './candidate'

/** The feeds fields a preset of each pass type writes (walls and floor: their own, PW6). */
export function presetFields(
  passType: PresetPassType,
  cuttingFields: readonly FeedField[],
): readonly FeedField[] {
  if (passType === 'walls') return ['spindleSpeed', 'feedRate']
  if (passType === 'floor') return ['spindleSpeed', 'feedRate', 'plungeRate', 'stepover']
  // PW15: a decorative pass's generator reads these (toolpath/requests/decor.ts)
  if (isDecorType(passType)) return ['spindleSpeed', 'feedRate', 'plungeRate']
  return cuttingFields
}

/** Plunge ÷ feed when a preset has none (a finishing pass's preset on a cutting pass). */
export const DEFAULT_PLUNGE = 0.5

export interface ScaledValues {
  /** Canonical (rpm, mm/min, mm), rounded as stored presets are; only the fields given. */
  readonly values: Readonly<Partial<Record<FeedField, number>>>
  /** Fields lowered to the plan machine. */
  readonly adapted: readonly FeedField[]
}

/**
 * The preset's values for `tool`: rpm = vc / (π D), feed = fz · D · flutes · rpm (a drill: per
 * revolution), plunge = feed · plunge factor, stepdown = ap · D (at most the flute length),
 * stepover = ae · D (at most 0.9 D; a profile D); then lowered to the machine: rpm into its
 * range (the feed follows, so the chip stays), feed to its X/Y and plunge to its Z max.
 */
export function scaledValues(
  ratios: PresetRatios,
  tool: Tool,
  fields: readonly FeedField[],
  machine?: MachineLimits,
  profile = false,
): ScaledValues {
  const D = tool.diameter.canonical
  const flutes = tool.type === 'drill' ? 1 : tool.fluteCount.canonical
  const adapted: FeedField[] = []
  let n = (ratios.vc * 1000) / (Math.PI * D)
  if (machine !== undefined && n > machine.maxSpeed) {
    n = machine.maxSpeed
    adapted.push('spindleSpeed')
  }
  if (machine !== undefined && n < machine.minSpeed) n = machine.minSpeed
  n = Math.round(n)
  let vf = ratios.fz * D * flutes * n
  if (machine !== undefined && vf > machine.maxFeedXY) {
    vf = machine.maxFeedXY
    adapted.push('feedRate')
  }
  vf = Math.max(1, Math.round(vf))
  let vp = vf * (ratios.plunge ?? DEFAULT_PLUNGE)
  if (machine !== undefined && vp > machine.maxFeedZ) {
    vp = machine.maxFeedZ
    adapted.push('plungeRate')
  }
  vp = Math.max(1, Math.round(vp))
  const out: Partial<Record<FeedField, number>> = {}
  const mm = (v: number) => Math.round(v * 100) / 100
  for (const f of fields) {
    if (f === 'spindleSpeed') out[f] = n
    else if (f === 'feedRate') out[f] = vf
    else if (f === 'plungeRate') out[f] = vp
    else if (f === 'stepdown' && ratios.ap !== undefined)
      out[f] = mm(Math.min(ratios.ap * D, tool.fluteLength.canonical))
    else if (f === 'stepover' && ratios.ae !== undefined)
      out[f] = mm(Math.min(ratios.ae * D, (profile ? 1 : 0.9) * D))
  }
  return { values: out, adapted: adapted.filter((f) => fields.includes(f)) }
}

/** A pass's values (canonical) as ratios of `tool`'s Ø: what Save as preset stores. */
export function ratiosOf(
  values: Readonly<Partial<Record<FeedField, number>>>,
  tool: Tool,
): PresetRatios | undefined {
  const D = tool.diameter.canonical
  const n = values.spindleSpeed
  const vf = values.feedRate
  if (n === undefined || vf === undefined || !(n > 0) || !(vf > 0) || !(D > 0)) return undefined
  const flutes = tool.type === 'drill' ? 1 : tool.fluteCount.canonical
  const r = (v: number, digits = 5) => Number(v.toPrecision(digits))
  return {
    vc: r((Math.PI * D * n) / 1000),
    fz: r(vf / (n * flutes * D)),
    ...(values.plungeRate === undefined ? {} : { plunge: r(values.plungeRate / vf) }),
    ...(values.stepdown === undefined ? {} : { ap: r(values.stepdown / D) }),
    ...(values.stepover === undefined ? {} : { ae: r(values.stepover / D) }),
  }
}

/** The preset a pass applied (its copy's reference, `PassFeedsDTO.preset`). */
export interface AppliedRef {
  readonly id: string
  readonly source: Exclude<PresetSource, 'tool'>
  readonly revision: number
}

/**
 * The applied preset now: `current`, `changed` (written again since: the Update chip) or
 * `missing` (removed from the library, or a library that does not load it).
 */
export function presetState(
  applied: AppliedRef,
  candidates: readonly PresetCandidate[],
): 'current' | 'changed' | 'missing' {
  const now = candidates.find((c) => c.source === applied.source && c.id === applied.id)
  if (now === undefined) return 'missing'
  return now.revision === applied.revision ? 'current' : 'changed'
}
