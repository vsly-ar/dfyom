// The simulated stock's Material looks (hardening DF227 SM4b).
// Doc: docs/modes/run-simulation.md#implementation-sm4b
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MATERIAL_CLASSES } from '../../../core/library/item'
import { FALLBACK, PALETTE_TOKENS, paletteFrom, toLinear } from './colours'
import { simLook, simLookKey, SIM_LOOK_KEYS } from './sim-looks'

const TOKENS = readFileSync(new URL('../ui/tokens.css', import.meta.url), 'utf8')

/** The `--name: value` pairs of the first block that sets `--vp-stock` after `from`. */
function themeValues(from: string): Record<string, string> {
  const at = TOKENS.indexOf(from)
  const end = TOKENS.indexOf('}', TOKENS.indexOf('--vp-mat-steel-cut', at))
  const out: Record<string, string> = {}
  for (const m of TOKENS.slice(at, end).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g))
    out[m[1]!] = m[2]!.trim()
  return out
}

const lum = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!

describe('simLookKey', () => {
  it('maps each Material class, refining sheet goods and plastics by name', () => {
    expect(simLookKey({ class: 'softwood', name: 'Pine' })).toBe('softwood')
    expect(simLookKey({ class: 'hardwood', name: 'Oak' })).toBe('hardwood')
    expect(simLookKey({ class: 'sheetGood', name: 'Birch plywood 18 mm' })).toBe('plywood')
    expect(simLookKey({ class: 'sheetGood', name: 'MDF 12' })).toBe('mdf')
    expect(simLookKey({ class: 'sheetGood', name: 'Particle board' })).toBe('mdf')
    expect(simLookKey({ class: 'sheetGood', name: 'Sheet' })).toBe('plywood')
    expect(simLookKey({ class: 'plastic', name: 'Cast acrylic' })).toBe('acrylic')
    expect(simLookKey({ class: 'plastic', name: 'PMMA clear' })).toBe('acrylic')
    expect(simLookKey({ class: 'plastic', name: 'HDPE' })).toBe('plastic')
    expect(simLookKey({ class: 'aluminum', name: '6061' })).toBe('aluminium')
    expect(simLookKey({ class: 'brass', name: 'CuZn39' })).toBe('brass')
    expect(simLookKey({ class: 'steel', name: 'S235' })).toBe('steel')
    expect(simLookKey({ class: 'other', name: 'Foam' })).toBe('neutral')
    expect(simLookKey(undefined)).toBe('neutral')
  })

  it('gives every class a look', () => {
    for (const c of MATERIAL_CLASSES)
      expect(SIM_LOOK_KEYS).toContain(simLookKey({ class: c, name: '' }))
  })
})

describe('simLook', () => {
  for (const [theme, from] of [
    ['light', '.t-light {'],
    ['dark', ":root[data-theme='dark']"],
  ] as const) {
    it(`${theme}: every look has its tokens, machined lighter than raw`, () => {
      const values = themeValues(from)
      const palette = paletteFrom(values)
      for (const key of SIM_LOOK_KEYS) {
        const look = simLook(key, palette)
        expect(look.raw).not.toEqual(toLinear(FALLBACK))
        expect(look.cut).not.toEqual(toLinear(FALLBACK))
        expect(lum(look.cut), key).toBeGreaterThan(lum(look.raw))
        expect(lum(look.grain), key).toBeLessThan(lum(look.cut))
      }
    })
  }

  it('plywood reads as plywood, aluminium as metal; the neutral look is --vp-stock', () => {
    const palette = paletteFrom(themeValues('.t-light {'))
    const ply = simLook('plywood', palette)
    const alu = simLook('aluminium', palette)
    // wood: warm (red over blue), not metal; aluminium: grey and metallic once cut
    expect(ply.cut[0]).toBeGreaterThan(ply.cut[2] * 1.3)
    expect(ply.cutMetalness).toBe(0)
    expect(alu.cutMetalness).toBe(1)
    expect(Math.abs(alu.cut[0] - alu.cut[2])).toBeLessThan(0.1)
    expect(alu.cutRoughness).toBeLessThan(alu.rawRoughness)
    expect(alu.reflect).toBeGreaterThan(ply.reflect)
    expect(simLook('neutral', palette).raw).toEqual(toLinear(palette.stock))
  })

  it('a missing Material token falls back to --vp-stock, not the token-bug colour', () => {
    const palette = paletteFrom({ [PALETTE_TOKENS.stock]: '#868f8d' })
    expect(simLook('mdf', palette).raw).toEqual(toLinear(palette.stock))
  })
})
