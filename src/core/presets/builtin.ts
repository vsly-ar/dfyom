/**
 * Built-in cutting presets (v0.7 PW12, proposal § Presets, Built-ins): fixed ids, conservative
 * values for a hobby machine with carbide tools, per pass type × tool type × material class;
 * richest for finishing (walls and floor, each with its allowance). Ratios of the tool Ø, so one
 * built-in serves every Ø of its tool type. Read-only; `BUILTIN_REVISION` grows when the values
 * change, so a pass that applied one shows Preset changed.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw12
 */
import type { PresetPassType } from '../library/cutting-preset.dto'
import { MATERIAL_CLASS_WORDS, type MaterialClass } from '../library/item'
import type { ToolType } from '../library/tool.dto'
import type { PresetCandidate, PresetRatios } from './candidate'

/** The built-ins' revision (all of them). */
export const BUILTIN_REVISION = 1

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
  aluminum: { vc: 120, fz: 0.004, ap: 0.1, ae: 0.25 },
}

/** Finishing allowances (mm) per class: a metal leaves less. */
const ALLOWANCE: Readonly<Partial<Record<MaterialClass, string>>> = {
  softwood: '0.3 mm',
  hardwood: '0.2 mm',
  sheetGood: '0.2 mm',
  plastic: '0.2 mm',
  aluminum: '0.1 mm',
}

const PASS_WORD: Readonly<Record<PresetPassType, string>> = {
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
}

/** The values of a pass type from the class's clearing base. */
function ratiosFor(pass: PresetPassType, b: Base): { ratios: PresetRatios; params?: string } {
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
const TOOLS: Readonly<Record<PresetPassType, readonly ToolType[]>> = {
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

function build(): readonly PresetCandidate[] {
  const out: PresetCandidate[] = []
  for (const pass of Object.keys(TOOLS) as PresetPassType[])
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
  return out
}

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
