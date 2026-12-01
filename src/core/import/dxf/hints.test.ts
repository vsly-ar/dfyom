// Layer hints (IM3): numbers and words of a layer name, the role from geometry refined by the name,
// and which rows start unchecked (outside the outline, information, no depth, off).
// Doc: docs/modes/import.md#layer-mapping
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { importDxf } from '.'
import { layerHints } from './hints'
import { nameHint } from './layer-words'
import { DXF_FIXTURES } from './testing/fixtures'

describe('nameHint', () => {
  it.each([
    ['PROF_17_00', { words: ['pocket'], depth: 17 }],
    ['REBAJE_2_00', { words: ['pocket'], depth: 2 }],
    ['DEPTH-3.5', { words: ['pocket'], depth: 3.5 }],
    ['rebaje 2,50', { words: ['pocket'], depth: 2.5 }],
    ['SLOT_DEPTH_4_50', { words: ['pocket'], depth: 4.5 }],
    ['LAYER1_ABAJO_REBAJE_6_00', { words: ['pocket'], depth: 6 }],
    ['MUESCA_EJE_FRESA_PROF_3_00', { words: ['pocket', 'groove'], depth: 3 }],
    ['DIVISION_TRASERA_ESPESOR_4_00', { words: ['thickness'], thickness: 4 }],
    ['BLOQUE_ESQUINA_ALTO_40_00', { words: ['thickness'], thickness: 40 }],
    ['LAYER1_FONDO_H9_00', { words: [], thickness: 9 }],
    ['DIVISIONES_H12.5', { words: [], thickness: 12.5 }],
    ['PASANTE', { words: ['through'] }],
    ['CONTORNO_EXTERIOR', { words: ['outline'] }],
    ['REFERENCIA_FONDO', { words: ['info'] }],
    ['LAYER_1_234', { words: [], depth: 234 }],
    ['LAYER1', { words: [] }],
    ['0', { words: [], depth: 0 }],
    // IM10: a round-over's radius is no depth, nor the decimals of a number glued to a letter
    ['REDONDEAR_R2_00_AMBAS_CARAS', { words: ['roundOver'], radius: 2 }],
    ['ROUND_R1.5', { words: ['roundOver'], radius: 1.5 }],
    ['LAYER1_50', { words: [] }],
    ['LAYER1_PROF_3_00', { words: ['pocket'], depth: 3 }],
  ])('%s', (name, expected) => {
    expect(nameHint(name)).toEqual(expected)
  })
})

describe('layerHints', () => {
  it('a round-over layer is information, a depth of 0 is none (IM10)', () => {
    const dxf = expectOk(importDxf(DXF_FIXTURES['tray-top']!))
    const rename = (from: string, to: string) => ({
      ...dxf,
      layers: dxf.layers.map((l) => (l.name === from ? { ...l, name: to } : l)),
    })
    const round = layerHints(rename('MUESCA_EJE_FRESA_PROF_3_00', 'REDONDEAR_R2_00_AMBAS_CARAS'))
    expect(round.get('REDONDEAR_R2_00_AMBAS_CARAS')).toEqual({
      hint: { role: 'info', from: 'name' },
      checked: false,
      unchecked: 'info',
    })
    const zero = layerHints(rename('MUESCA_EJE_FRESA_PROF_3_00', 'MUESCA_0'))
    expect(zero.get('MUESCA_0')).toEqual({
      hint: { role: 'groove', from: 'geometry' },
      checked: false,
      unchecked: 'noDepth',
    })
  })

  const hints = (fixture: string) =>
    Object.fromEntries(layerHints(expectOk(importDxf(DXF_FIXTURES[fixture]!))))

  it('the tray top: outline, pocket 17, the Ø20 circle drilled, groove 3, the flat unchecked', () => {
    expect(hints('tray-top')).toEqual({
      CONTORNO_EXTERIOR: { hint: { role: 'outline', from: 'geometry' }, checked: true },
      PROF_17_00: { hint: { role: 'pocket', depth: 17, from: 'name' }, checked: true },
      PASANTE: { hint: { role: 'drill', from: 'geometry' }, checked: true },
      MUESCA_EJE_FRESA_PROF_3_00: {
        hint: { role: 'groove', depth: 3, from: 'name' },
        checked: true,
      },
      CARA_SUPERIOR: {
        hint: { role: 'pocket', from: 'geometry' },
        checked: false,
        unchecked: 'noDepth',
      },
    })
  })

  it('the bottom: two pockets from the names', () => {
    const h = hints('tray-bottom')
    expect(h['REBAJE_2_00']?.hint).toEqual({ role: 'pocket', depth: 2, from: 'name' })
    expect(h['REBAJE_6_00']?.hint).toEqual({ role: 'pocket', depth: 6, from: 'name' })
  })

  it('off layers, layers outside the outline and thickness hints start unchecked', () => {
    const e = hints('entities')
    expect(e['HOLES']?.hint.role).toBe('drill')
    expect(e['SLOT_DEPTH_4_50']).toMatchObject({ hint: { depth: 4.5 }, checked: true })
    expect(e['HIDDEN']).toMatchObject({ checked: false, unchecked: 'hidden' })
    const p = hints('parts')
    expect(p['DIVISION_TRASERA_ESPESOR_4_00']).toMatchObject({
      hint: { role: 'outline', thickness: 4 },
      checked: true,
    })
    expect(p['BLOQUE_ESQUINA_ALTO_40_00']).toMatchObject({
      hint: { thickness: 40 },
      checked: false,
      unchecked: 'outside',
    })
  })
})
