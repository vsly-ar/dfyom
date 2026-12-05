// The simulated stock's Material looks (hardening DF227 SM4b): which look a stock's library
// Material gets (its class, refined by its name: plywood or MDF among sheet goods, acrylic among
// plastics), and per look the raw and machined colours (`--vp-mat-*` tokens, both themes; a
// neutral look from `--vp-stock` without a known Material), roughness, metalness, reflections
// and the procedural pattern the shader draws. Pure: no three.js, no DOM.
//
// Ported from the user's own cnc-code project (its `src/renderer/src/render/looks.ts`, the
// Render view's `materialLook`; copying allowed by the user, TG #677, decision D103): the raw vs
// machined split and its colours, roughness and metalness per material group, and the pattern
// kinds (wood, plastic, metal). Added here: plywood (its veneer layers on cut walls) and MDF
// (fibre), and the neutral look. Doc: docs/modes/run-simulation.md#implementation-sm4b
import type { MaterialClass } from '../../../core/library/item'
import { mix, toLinear, type Palette, type PaletteKey, type Rgb } from './colours'

export const SIM_LOOK_KEYS = [
  'softwood',
  'hardwood',
  'plywood',
  'mdf',
  'plastic',
  'acrylic',
  'aluminium',
  'brass',
  'steel',
  'neutral',
] as const
export type SimLookKey = (typeof SIM_LOOK_KEYS)[number]

/** The shader's pattern (`SIM_PATTERN` in `SimStockLayer`). */
export type SimPattern = 'none' | 'wood' | 'plywood' | 'fibre' | 'plastic' | 'metal'
export const SIM_PATTERN_ID: Record<SimPattern, number> = {
  none: 0,
  wood: 1,
  plywood: 2,
  fibre: 3,
  plastic: 4,
  metal: 5,
}

interface Surface {
  readonly roughness: number
  readonly metalness: number
}

interface LookSpec {
  readonly pattern: SimPattern
  readonly raw: Surface
  readonly cut: Surface
  /** Environment reflections' strength: metal needs them (it renders black without). */
  readonly reflect: number
  /** The palette entries of the raw and machined colours (`--vp-mat-*`). */
  readonly tokens: readonly [PaletteKey, PaletteKey] | undefined
}

// roughness and metalness after cnc-code's looks.ts (wood, hardwood, acrylic, plastic, aluminium,
// bronze for brass, mild steel for steel); plywood and MDF as its wood with their own patterns
const LOOKS: Record<SimLookKey, LookSpec> = {
  softwood: {
    pattern: 'wood',
    raw: { roughness: 0.92, metalness: 0 },
    cut: { roughness: 0.72, metalness: 0 },
    reflect: 0.25,
    tokens: ['matSoftwood', 'matSoftwoodCut'],
  },
  hardwood: {
    pattern: 'wood',
    raw: { roughness: 0.88, metalness: 0 },
    cut: { roughness: 0.62, metalness: 0 },
    reflect: 0.25,
    tokens: ['matHardwood', 'matHardwoodCut'],
  },
  plywood: {
    pattern: 'plywood',
    raw: { roughness: 0.85, metalness: 0 },
    cut: { roughness: 0.78, metalness: 0 },
    reflect: 0.25,
    tokens: ['matPlywood', 'matPlywoodCut'],
  },
  mdf: {
    pattern: 'fibre',
    raw: { roughness: 0.8, metalness: 0 },
    cut: { roughness: 0.95, metalness: 0 },
    reflect: 0.2,
    tokens: ['matMdf', 'matMdfCut'],
  },
  plastic: {
    pattern: 'plastic',
    raw: { roughness: 0.45, metalness: 0 },
    cut: { roughness: 0.6, metalness: 0 },
    reflect: 0.4,
    tokens: ['matPlastic', 'matPlasticCut'],
  },
  // opaque here (no transmission: one pass, no scene behind it): glossy sheet, frosted cut
  acrylic: {
    pattern: 'plastic',
    raw: { roughness: 0.08, metalness: 0 },
    cut: { roughness: 0.65, metalness: 0 },
    reflect: 0.7,
    tokens: ['matAcrylic', 'matAcrylicCut'],
  },
  aluminium: {
    pattern: 'metal',
    raw: { roughness: 0.6, metalness: 0.7 },
    cut: { roughness: 0.22, metalness: 1 },
    reflect: 1,
    tokens: ['matAluminium', 'matAluminiumCut'],
  },
  brass: {
    pattern: 'metal',
    raw: { roughness: 0.55, metalness: 0.7 },
    cut: { roughness: 0.25, metalness: 1 },
    reflect: 1,
    tokens: ['matBrass', 'matBrassCut'],
  },
  steel: {
    pattern: 'metal',
    raw: { roughness: 0.8, metalness: 0.4 },
    cut: { roughness: 0.3, metalness: 1 },
    reflect: 1,
    tokens: ['matSteel', 'matSteelCut'],
  },
  neutral: {
    pattern: 'none',
    raw: { roughness: 0.85, metalness: 0 },
    cut: { roughness: 0.85, metalness: 0 },
    reflect: 0.15,
    tokens: undefined,
  },
}

/** A stock's library Material (`StockMaterial`): its class and its name. */
export interface SimMaterialRef {
  readonly class: MaterialClass
  readonly name: string
}

/**
 * The look of a stock's Material: by class, a sheet good's or plastic's name refining it (MDF,
 * HDF, particle board → MDF, else plywood; acrylic, PMMA, Plexiglas, Perspex → acrylic). `other`
 * and no Material: the neutral look.
 */
export function simLookKey(material: SimMaterialRef | undefined): SimLookKey {
  if (material === undefined) return 'neutral'
  const name = material.name.toLowerCase()
  switch (material.class) {
    case 'softwood':
      return 'softwood'
    case 'hardwood':
      return 'hardwood'
    case 'sheetGood':
      return /\b(mdf|hdf|particle|chipboard)/.test(name) ? 'mdf' : 'plywood'
    case 'plastic':
      return /acryl|pmma|plexi|perspex/.test(name) ? 'acrylic' : 'plastic'
    case 'aluminum':
      return 'aluminium'
    case 'brass':
      return 'brass'
    case 'steel':
      return 'steel'
    case 'other':
      return 'neutral'
  }
}

/** What the shader gets for a look (colours linear). */
export interface SimLook {
  readonly key: SimLookKey
  readonly pattern: number
  readonly raw: Rgb
  readonly cut: Rgb
  /** The pattern's second colour: latewood and glue lines (the machined colour darker). */
  readonly grain: Rgb
  readonly rawRoughness: number
  readonly cutRoughness: number
  readonly rawMetalness: number
  readonly cutMetalness: number
  readonly reflect: number
}

/** How far the neutral look's machined colour goes towards white (SM4's `simColours`). */
export const NEUTRAL_MACHINED_MIX = 0.45

export function simLook(key: SimLookKey, palette: Palette): SimLook {
  const spec = LOOKS[key]
  let raw: Rgb
  let cut: Rgb
  if (spec.tokens === undefined) {
    const stock = palette.stock
    const grey = 0.2126 * stock[0] + 0.7152 * stock[1] + 0.0722 * stock[2]
    raw = stock
    cut = mix(mix(stock, [grey, grey, grey], 0.5), [1, 1, 1], NEUTRAL_MACHINED_MIX)
  } else {
    raw = palette[spec.tokens[0]]
    cut = palette[spec.tokens[1]]
  }
  return {
    key,
    pattern: SIM_PATTERN_ID[spec.pattern],
    raw: toLinear(raw),
    cut: toLinear(cut),
    grain: toLinear(mix(cut, [0, 0, 0], key === 'plywood' ? 0.45 : 0.22)),
    rawRoughness: spec.raw.roughness,
    cutRoughness: spec.cut.roughness,
    rawMetalness: spec.raw.metalness,
    cutMetalness: spec.cut.metalness,
    reflect: spec.reflect,
  }
}
