// Several parts in one DXF (IM4): the outlines no loop holds, IQ9's default, the groups per layer
// and per outline (inner loops and open paths go with their outline) and the restricted import.
// Doc: docs/modes/import.md#several-parts-in-one-file
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { importDxf } from '.'
import { defaultParts, outerLoops, partGroups, subImport } from './parts'
import { DXF_FIXTURES } from './testing/fixtures'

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
      ['DIVISION_TRASERA_ESPESOR_4_00', [0], 4],
      ['DIVISION_LARGA_ESPESOR_4_00', [1], 4],
      ['BLOQUE_ESQUINA_ALTO_40_00', [2, 3], 40],
    ])
    expect(partGroups(sheet, 'outline')).toHaveLength(4)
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
})
