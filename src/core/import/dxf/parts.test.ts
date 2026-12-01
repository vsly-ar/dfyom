// Several parts in one DXF (IM4): the outlines no loop holds, IQ9's default, the groups per layer
// and per outline (inner loops and open paths go with their outline) and the restricted import.
// Doc: docs/modes/import.md#several-parts-in-one-file
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { importDxf } from '.'
import { defaultParts, infoLayers, outerLoops, partGroups, subImport } from './parts'
import { readableLayerName } from './layer-words'
import { DXF_FIXTURES, parts } from './testing/fixtures'
import { lineE, polylineE, roundedRect, writeDxf } from './testing/write'

const read = (name: string, split: 'layer' | 'loop' = 'loop') =>
  expectOk(importDxf(DXF_FIXTURES[name]!, { split }))

describe('DXF parts', () => {
  it('the tray is one part: its pocket, hole and groove lie in the outline', () => {
    const tray = read('tray-top', 'layer')
    expect(outerLoops(tray).map((o) => o.layer)).toEqual(['CONTORNO_EXTERIOR'])
    expect(defaultParts(tray)).toBe('one')
    const [g, ...rest] = partGroups(read('tray-top'), 'outline')
    expect(rest).toEqual([])
    expect(g!.shapes).toHaveLength(5)
    expect(g!.bounds).toEqual({ min: [-60, -40], max: [60, 40] })
  })

  it('the sheet: a part per layer by the thickness hints, or per outline', () => {
    const sheet = read('parts')
    expect(outerLoops(sheet)).toHaveLength(4)
    expect(defaultParts(sheet)).toBe('layer')
    expect(partGroups(sheet, 'layer').map((g) => [g.name, g.shapes, g.thickness])).toEqual([
      ['Division trasera', [0], 4],
      ['Division larga', [1], 4],
      ['Bloque esquina', [2, 3], 40],
    ])
    expect(partGroups(sheet, 'outline').map((g) => g.name)).toEqual([
      'Division trasera',
      'Division larga',
      'Bloque esquina 1',
      'Bloque esquina 2',
    ])
    const blocks = subImport(sheet, [2, 3])
    expect(blocks.layers.map((l) => [l.name, l.loops, l.shapes])).toEqual([
      ['BLOQUE_ESQUINA_ALTO_40_00', 2, [0, 1]],
    ])
    expect(blocks.report.bounds).toEqual({ min: [105, -15], max: [135, 75] })
  })

  it('outlines of one thickness stay one part as drawn', () => {
    const plates = read('parts')
    const same = {
      ...plates,
      shapes: plates.shapes.slice(0, 2),
      layers: plates.layers.slice(0, 2),
    }
    expect(defaultParts(same)).toBe('one')
  })

  it('information layers make no part and go into none (DF190)', () => {
    // the sheet with a round-over path drawn over the back divider's outline and a dimension line
    const sheet = expectOk(
      importDxf(
        writeDxf({
          ...parts,
          layers: [
            ...parts.layers,
            { name: 'REDONDEAR_R2_00_AMBAS_CARAS', color: 4 },
            { name: 'INFO_COTAS', color: 5 },
          ],
          entities: [
            ...parts.entities,
            polylineE(
              'REDONDEAR_R2_00_AMBAS_CARAS',
              roundedRect([0, 0], 180, 40, 0.001, 1, [false, false, false, false]),
              true,
            ),
            lineE('INFO_COTAS', [-90, 30], [90, 30]),
          ],
        }),
        { split: 'loop' },
      ),
    )
    expect(outerLoops(sheet).map((o) => o.layer)).toEqual([
      'DIVISION_TRASERA_ESPESOR_4_00',
      'DIVISION_LARGA_ESPESOR_4_00',
      'BLOQUE_ESQUINA_ALTO_40_00',
      'BLOQUE_ESQUINA_ALTO_40_00',
    ])
    expect(infoLayers(sheet)).toEqual(['REDONDEAR_R2_00_AMBAS_CARAS', 'INFO_COTAS'])
    const groups = partGroups(sheet, 'layer')
    expect(groups.map((g) => [g.name, g.shapes])).toEqual([
      ['Division trasera', [0]],
      ['Division larga', [1]],
      ['Bloque esquina', [2, 3]],
    ])
  })

  it('readable part names from layer names', () => {
    expect(readableLayerName('DIVISION_TRASERA_ESPESOR_4_00')).toBe('Division trasera')
    expect(readableLayerName('BLOQUE_ESQUINA_ALTO_40_00')).toBe('Bloque esquina')
    expect(readableLayerName('PANEL-H18 back')).toBe('PANEL back')
    expect(readableLayerName('Back panel THICK 18')).toBe('Back panel')
    expect(readableLayerName('DIVISIÓN_DELANTERA_ESPESOR_4_00')).toBe('División delantera')
    // nothing but table words and numbers: the name as it is
    expect(readableLayerName('PROF_17_00')).toBe('PROF_17_00')
    expect(readableLayerName('0')).toBe('0')
  })
})
