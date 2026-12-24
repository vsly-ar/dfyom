// @module-tag heavy
// DF1346: no rapid of a tiled program goes into stock beside a seam, read at the tool's full radius
// on a 0.1 mm field. The clip read the tool 0.3 mm narrower, so slivers at its rim stayed unseen:
// up to 7 mm of rapid into them; and it did not look at a path's own low crossings, at profiles'
// finishing, or where the first tile's reach ends.
// Doc: docs/modes/tiling.md#re-entry-ramp-and-retrace
import { describe, expect, it } from 'vitest'
import { rapidsIn, tiledPrograms, type SeamCase } from './seam-rapids.fixture'

const rect = (center: [string, string], length: string, width: string, cornerRadius: string) => ({
  kind: 'rectangle',
  center,
  length,
  width,
  cornerRadius,
})
const stacked: SeamCase['features'] = [
  ['pocket', { depth: '3', shape: rect(['50', '30'], '70', '33', '4.5') }],
  ['pocket', { depth: '9', shape: rect(['50', '30'], '50', '30', '3'), on: 'pocket1.floor' }],
]
const round = (x: string, y: string, diameter: string) => ({
  kind: 'circle',
  op: 'subtract',
  center: [x, y],
  diameter,
})
/** Two of the islands stand on a seam. */
const islands: SeamCase['features'] = [
  [
    'shape',
    {
      name: 'Islands',
      items: [
        { ...rect(['0', '0'], '80', '44', '4'), op: 'add' },
        round('-3', '9', '9'),
        round('6', '-8', '12'),
        round('25', '6', '8'),
      ],
    },
  ],
  ['pocket', { depth: '3', shape: { kind: 'named', center: ['50', '30'] } }],
]
/** Waste beside the part that no tile reaches. */
const waste: SeamCase['features'] = [
  ['facing', { depth: '2' }],
  ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(['50', '30'], '40', '40', '4') }],
]
const alongY = { axis: 'y', travel: '45', overlap: '15' } as const
const roughed: SeamCase['features'] = [
  ['pocket', { depth: '6', shape: rect(['50', '30'], '80', '44', '5.5') }],
]
const bevelled: SeamCase['features'] = [
  ...roughed,
  ['chamfer', { edgeOf: 'pocket1', width: '2.5' }],
]
const adaptive = { params: { clearing: 'adaptive' } }

describe('a tiled program’s rapids beside its seams (DF1346)', () => {
  it.each<[string, SeamCase]>([
    ['a pocket on a pocket’s floor', { features: stacked }],
    ['islands on the seam', { features: islands }],
    ['islands on the seam, pushed along Y', { features: islands, ...alongY }],
    ['islands on the seam, adaptive', { features: islands, ...adaptive }],
    ['a facing across the rows', { features: [['facing', { depth: '2' }]] }],
    ['a facing along the rows', { features: [['facing', { depth: '2' }]], ...alongY }],
    [
      'a facing whose ends are out of reach, and a finished profile',
      { features: waste, travel: '45', overlap: '12' },
    ],
    // DF1373: the later tiles' copies of a roughing pass
    ['a roughed pocket', { features: roughed, rough: ['pocket1'] }],
    ['a roughed pocket, pushed along Y', { features: roughed, rough: ['pocket1'], ...alongY }],
    ['a roughed bevel', { features: bevelled, rough: ['chamfer1'] }],
    [
      'a pocket and its bevel, both roughed',
      { features: bevelled, rough: ['pocket1', 'chamfer1'] },
    ],
  ])('%s: none meets stock', async (_, c) => {
    const programs = await tiledPrograms(c)
    expect(programs.length).toBeGreaterThan(1)
    expect(rapidsIn(programs)).toEqual([])
    // DF1388: nor does the export's own check say so, and it looked everywhere
    expect(programs.map((p) => [p.rims, p.gap])).toEqual(programs.map(() => [[], undefined]))
  })
})
