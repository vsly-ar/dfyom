/**
 * Built-in cutting presets (v0.7 PW12, proposal § Presets, Built-ins): fixed ids, conservative
 * values for a hobby machine with carbide tools, per pass type × tool type × material class;
 * richest for finishing (walls and floor, each with its allowance). Ratios of the tool Ø, so one
 * built-in serves every Ø of its tool type. Read-only; `BUILTIN_REVISION` grows when the values
 * change, so a pass that applied one shows Preset changed.
 * AC6: adaptive clearing built-ins for a flat end mill's clear and rough passes per class
 * (`params.clearing` adaptive), from the same class base through AC3's model.
 * PW15: fluting built-ins at standard sizes (`FLUTING`), per class.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw12,
 * docs/plans/proposal-plan-workbench.md#implementation-pw15,
 * docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes
 */
import { ADAPTIVE_OPTIMAL_LOAD } from '../feeds-speeds/data'
import { equalForceStepdown, rctf } from '../feeds-speeds/formulas'
import type { PresetPassType } from '../library/cutting-preset.dto'
import type { DecorType } from '../plan/passes/model'
import { MATERIAL_CLASS_WORDS, type MaterialClass } from '../library/item'
import type { ToolType } from '../library/tool.dto'
import type { PresetCandidate, PresetRatios } from './candidate'

/** The built-ins' revision (all of them). */
export const BUILTIN_REVISION = 2

/** Built-in ids start with this (a library preset's id is `preset-<uuid>`). */
export const BUILTIN_PREFIX = 'builtin-'

type Base = { readonly vc: number; readonly fz: number; readonly ap: number; readonly ae: number }

/**
 * Per material class, an end mill clearing: surface speed (m/min), chip load ÷ Ø, stepdown ÷ Ø,
 * stepover ÷ Ø. Conservative: below the calculator's middle for an extrusion-frame machine.
 */
const BASE: Readonly<Partial<Record<MaterialClass, Base>>> = {
  softwood: { vc: 300, fz: 0.012, ap: 0.5, ae: 0.4 },
  hardwood: { vc: 250, fz: 0.01, ap: 0.3, ae: 0.35 },
  sheetGood: { vc: 250, fz: 0.01, ap: 0.4, ae: 0.4 },
  plastic: { vc: 200, fz: 0.01, ap: 0.3, ae: 0.35 },
  // DF882: inside the data's surface speed (152–305 m/min) and chip-load bands (≈ 0.004–0.008 × Ø);
  // revision 1's 120 m/min and 0.004 × Ø rubbed (a Ø6.35 at the 3020's 6200 rpm floor)
  aluminum: { vc: 200, fz: 0.006, ap: 0.1, ae: 0.25 },
}

/** Finishing allowances (mm) per class: a metal leaves less. */
const ALLOWANCE: Readonly<Partial<Record<MaterialClass, string>>> = {
  softwood: '0.3 mm',
  hardwood: '0.2 mm',
  sheetGood: '0.2 mm',
  plastic: '0.2 mm',
  aluminum: '0.1 mm',
}

/**
 * The pass types with feed built-ins per class (PW12); the decorative ones have fluting's (PW15),
 * a skin pass takes its profile's feeds.
 */
type FeedPass = Exclude<PresetPassType, DecorType | 'skin'>

const PASS_WORD: Readonly<Record<FeedPass, string>> = {
  rough: 'Roughing',
  clear: 'Clearing',
  profile: 'Profile',
  walls: 'Walls',
  floor: 'Floor',
  drill: 'Drilling',
  chamfer: 'Chamfer',
  engrave: 'Engraving',
}

const TOOL_WORD: Readonly<Record<ToolType, string>> = {
  flatEndMill: 'flat',
  bullNoseEndMill: 'bull nose',
  ballEndMill: 'ball',
  drill: 'drill',
  chamferMill: 'V-bit',
  taperedBallEndMill: 'tapered ball',
  cornerRoundingMill: 'corner rounding',
  brush: 'brush',
}

/** The values of a pass type from the class's clearing base. */
function ratiosFor(pass: FeedPass, b: Base): { ratios: PresetRatios; params?: string } {
  switch (pass) {
    case 'rough':
      return {
        ratios: { vc: b.vc, fz: b.fz, plunge: 0.3, ap: b.ap, ae: Math.min(0.45, b.ae + 0.05) },
      }
    case 'clear':
      return { ratios: { vc: b.vc, fz: b.fz, plunge: 0.3, ap: b.ap, ae: b.ae } }
    case 'profile':
      // a full-width slot: shallower
      return { ratios: { vc: b.vc, fz: b.fz * 0.9, plunge: 0.3, ap: b.ap * 0.75 } }
    case 'walls':
      // a light radial cut: the chip thins, so the feed may stay; a little slower for the finish
      return { ratios: { vc: b.vc, fz: b.fz * 0.8 }, params: 'finishAllowance' }
    case 'floor':
      return {
        ratios: { vc: b.vc, fz: b.fz * 0.8, plunge: 0.3, ae: Math.min(0.3, b.ae) },
        params: 'floorAllowance',
      }
    case 'drill':
      // per revolution ÷ Ø, slower surface speed
      return { ratios: { vc: b.vc * 0.4, fz: b.fz * 2, plunge: 1 } }
    case 'chamfer':
    case 'engrave':
      return { ratios: { vc: b.vc * 0.8, fz: b.fz * 0.6, plunge: 0.3, ap: 0.1, ae: 0.2 } }
  }
}

/** Which tool types each pass type has built-ins for. */
const TOOLS: Readonly<Record<FeedPass, readonly ToolType[]>> = {
  rough: ['flatEndMill', 'bullNoseEndMill'],
  clear: ['flatEndMill', 'bullNoseEndMill'],
  profile: ['flatEndMill'],
  walls: ['flatEndMill', 'bullNoseEndMill', 'ballEndMill'],
  floor: ['flatEndMill', 'bullNoseEndMill', 'ballEndMill'],
  drill: ['drill'],
  chamfer: ['chamferMill'],
  engrave: ['chamferMill', 'taperedBallEndMill', 'ballEndMill'],
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** AC6: the pass types and tool type with adaptive built-ins. */
const ADAPTIVE_PASSES: readonly PresetPassType[] = ['clear', 'rough']
const ADAPTIVE_TOOL: ToolType = 'flatEndMill'
/** AC6: an adaptive built-in's stepdown at most this × Ø (and the flute length, when applied). */
export const ADAPTIVE_MAX_AP = 1.5

/**
 * AC6: a class's adaptive values from its clearing base through AC3's model, at Normal (the load
 * slider and adaptive's 50 % start in metals scale them as any preset): the optimal load from
 * the hobby row of `ADAPTIVE_OPTIMAL_LOAD` (metals vs router materials); the chip load raised by
 * F3 `rctf` so the thickest chip is the base's slot chip; the F14 equal-force stepdown from the
 * base's, at most `ADAPTIVE_MAX_AP` × Ø; the plunge ratio lowered by the same factor, so the
 * helix entry plunges at the base's rate.
 */
export function adaptiveRatios(cls: MaterialClass, b: Base): PresetRatios {
  const metal = cls === 'aluminum' || cls === 'brass' || cls === 'steel'
  const k = ADAPTIVE_OPTIMAL_LOAD.hobby[metal ? 'machining' : 'router']
  const thin = rctf(k, 1)
  return roundRatios({
    vc: b.vc,
    fz: b.fz * thin,
    plunge: 0.3 / thin,
    ap: Math.min(ADAPTIVE_MAX_AP, equalForceStepdown(b.ap, k)),
    ae: k,
  })
}

const ADAPTIVE_WORD: Readonly<Partial<Record<PresetPassType, string>>> = {
  clear: 'Adaptive clearing',
  rough: 'Adaptive roughing',
}

function build(): readonly PresetCandidate[] {
  const out: PresetCandidate[] = []
  for (const pass of Object.keys(TOOLS) as FeedPass[])
    for (const toolType of TOOLS[pass])
      for (const [cls, base] of Object.entries(BASE) as [MaterialClass, Base][]) {
        const { ratios, params } = ratiosFor(pass, base)
        const allowance = ALLOWANCE[cls]
        out.push({
          id: `${BUILTIN_PREFIX}${pass}-${toolType}-${cls}`.toLowerCase(),
          source: 'builtin',
          name: `${PASS_WORD[pass]} · ${capital(MATERIAL_CLASS_WORDS[cls])} · ${TOOL_WORD[toolType]}`,
          provenance: 'builtin',
          revision: BUILTIN_REVISION,
          key: { passType: pass, toolType, materialClass: cls },
          ratios: roundRatios(ratios),
          ...(params === undefined || allowance === undefined
            ? {}
            : { params: { [params]: allowance } }),
        })
      }
  for (const pass of ADAPTIVE_PASSES)
    for (const [cls, base] of Object.entries(BASE) as [MaterialClass, Base][])
      out.push({
        id: `${BUILTIN_PREFIX}${pass}-adaptive-${ADAPTIVE_TOOL}-${cls}`.toLowerCase(),
        source: 'builtin',
        name: `${ADAPTIVE_WORD[pass]} · ${capital(MATERIAL_CLASS_WORDS[cls])} · ${TOOL_WORD[ADAPTIVE_TOOL]}`,
        provenance: 'builtin',
        revision: BUILTIN_REVISION,
        key: { passType: pass, toolType: ADAPTIVE_TOOL, materialClass: cls },
        ratios: adaptiveRatios(cls, base),
        params: { clearing: 'adaptive' },
      })
  // PW15: fluting at standard sizes per class, with an engraving's conservative feeds
  for (const f of FLUTING)
    for (const [cls, base] of Object.entries(BASE) as [MaterialClass, Base][]) {
      const tool = f.toolType === 'chamferMill' ? `V-bit ${f.tipAngle}°` : `ball ${f.size}`
      out.push({
        id: `${BUILTIN_PREFIX}flute-${f.id}-${cls}`.toLowerCase(),
        source: 'builtin',
        name: `Fluting ${f.pitch} × ${f.depth} mm · ${capital(MATERIAL_CLASS_WORDS[cls])} · ${tool}`,
        provenance: 'builtin',
        revision: BUILTIN_REVISION,
        key: {
          passType: 'flute',
          toolType: f.toolType,
          ...(f.diameter === undefined ? {} : { diameter: f.diameter }),
          ...(f.tipAngle === undefined ? {} : { tipAngle: f.tipAngle }),
          materialClass: cls,
        },
        ratios: roundRatios({ vc: base.vc * 0.8, fz: base.fz * 0.6, plunge: 0.3 }),
        params: { pitch: `${f.pitch} mm`, depthMax: `${f.depth} mm`, ramp: `${f.ramp} mm` },
      })
    }
  return out
}

/**
 * PW15: the fluting built-ins' sizes (pitch, depth and ramp in mm): a 1/8", 1/4" and 1/2" (core
 * box) ball at about 60 % of its radius deep with a land of a quarter to a half of the flute's
 * width, a 90° and a 60° V-bit; ramps about 1.5 pitches long. A ball's Ø keys the ranking (±25 %
 * scores), a V-bit's angle filters it.
 */
const FLUTING: readonly {
  readonly id: string
  readonly toolType: ToolType
  readonly size?: string
  readonly diameter?: number
  readonly tipAngle?: number
  readonly pitch: number
  readonly depth: number
  readonly ramp: number
}[] = [
  {
    id: 'ball-3',
    toolType: 'ballEndMill',
    size: '1/8"',
    diameter: 3.175,
    pitch: 4,
    depth: 1,
    ramp: 6,
  },
  {
    id: 'ball-6',
    toolType: 'ballEndMill',
    size: '1/4"',
    diameter: 6.35,
    pitch: 8,
    depth: 2,
    ramp: 12,
  },
  {
    id: 'ball-12',
    toolType: 'ballEndMill',
    size: '1/2"',
    diameter: 12.7,
    pitch: 16,
    depth: 4,
    ramp: 24,
  },
  { id: 'v90', toolType: 'chamferMill', tipAngle: 90, pitch: 5, depth: 1.5, ramp: 8 },
  { id: 'v60', toolType: 'chamferMill', tipAngle: 60, pitch: 4, depth: 2, ramp: 8 },
]

function roundRatios(r: PresetRatios): PresetRatios {
  const n = (v: number) => Number(v.toPrecision(4))
  return {
    vc: n(r.vc),
    fz: n(r.fz),
    ...(r.plunge === undefined ? {} : { plunge: n(r.plunge) }),
    ...(r.ap === undefined ? {} : { ap: n(r.ap) }),
    ...(r.ae === undefined ? {} : { ae: n(r.ae) }),
  }
}

/** Every built-in preset (frozen, the same array each call). */
export const BUILTIN_PRESETS: readonly PresetCandidate[] = Object.freeze(build())

export const isBuiltinPreset = (id: string): boolean => id.startsWith(BUILTIN_PREFIX)
