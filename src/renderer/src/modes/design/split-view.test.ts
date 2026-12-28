// The exploded split preview's view model (split parts 4a polish): grid cells pulled along the cut
// normals, the handles in the gaps, snapping and the findings of a cut; the editor's args with
// dowels (4b: a removed level drops its holes, the later ones renumbered); the Test fit clearances;
// shape lines (4e: args, no drag handle, findings by index, the curved line's seed).
// Spec: docs/conventions/ui.md#split-part-split-parts-4a, docs/modes/split-parts.md#implementation-4e
import { describe, expect, it } from 'vitest'
import { easeEmphasized } from '../../viewport/SplitLayer'
import type { SplitDTO } from '../../../../core/design/part.dto'
import {
  curvedLineSeed,
  cutFindings,
  cutShift,
  explodeGap,
  explodedCells,
  firstSplit,
  libraryStockViews,
  snapCut,
  splitArgs,
  splitCuts,
  stocksHolding,
  stocksOfClass,
  testFitClearances,
  withoutLevel,
  type SplitCut,
} from './split-view'

const S = { L: 250, W: 200, T: 80 }
const line = (axis: 'x' | 'y', at: number, index = 0): SplitCut => ({
  kind: 'line',
  index,
  axis,
  at,
})
const level = (at: number, index = 0): SplitCut => ({ kind: 'level', index, axis: 'z', at })

describe('the first cut of Split part… (DF1642)', () => {
  const first = (length: number, width: number, thickness: number) => {
    const { lines, levels } = firstSplit({ length, width, thickness }, 'mm')
    return { lines, levels }
  }
  it('a level through a block, a line across the longer side of a sheet', () => {
    expect(first(250, 177, 80)).toEqual({ lines: [], levels: ['-40 mm'] })
    expect(first(600, 400, 18)).toEqual({ lines: [{ axis: 'x', at: '300 mm' }], levels: [] })
    expect(first(300, 650, 18)).toEqual({ lines: [{ axis: 'y', at: '325 mm' }], levels: [] })
  })
})

describe('exploded split preview', () => {
  it('one level: two cells pulled apart along Z, the handle in the middle of the gap', () => {
    const cuts = [level(-40)]
    const cells = explodedCells(cuts, S, 10)
    expect(cells.map((c) => [c.min, c.max, c.offset])).toEqual([
      [
        [0, 0, -80],
        [250, 200, -40],
        [0, 0, -5],
      ],
      [
        [0, 0, -40],
        [250, 200, 0],
        [0, 0, 5],
      ],
    ])
    expect(cutShift(cuts, cuts[0]!, S, 10)).toBe(0)
  })

  it('a level and two lines: eight cells, each pulled away from the middle on every axis', () => {
    const cuts = [line('x', 125), line('y', 100, 1), level(-40)]
    const cells = explodedCells(cuts, S, 10)
    expect(cells).toHaveLength(8)
    for (const c of cells)
      for (const i of [0, 1, 2]) {
        const mid = (c.min[i]! + c.max[i]!) / 2
        const centre = i === 0 ? 125 : i === 1 ? 100 : -40
        expect(Math.sign(c.offset[i]!)).toBe(Math.sign(mid - centre))
        expect(Math.abs(c.offset[i]!)).toBe(5)
      }
  })

  it('two lines on one axis: the handles sit in their own gaps', () => {
    const cuts = [line('x', 200, 0), line('x', 50, 1)]
    const offsets = explodedCells(cuts, S, 10).map((c) => c.offset[0])
    expect(offsets).toEqual([-10, 0, 10])
    expect(cutShift(cuts, cuts[1]!, S, 10)).toBe(-5)
    expect(cutShift(cuts, cuts[0]!, S, 10)).toBe(5)
  })

  it('a cut on or past the stock edge cuts nothing', () => {
    expect(explodedCells([line('x', 0), line('y', 250)], S, 10)).toHaveLength(1)
  })

  it('the gap is a few % of the part, 4–30 mm', () => {
    expect(explodeGap(S)).toBe(15)
    expect(explodeGap({ L: 20, W: 20, T: 5 })).toBe(4)
    expect(explodeGap({ L: 2000, W: 100, T: 5 })).toBe(30)
  })

  it('snaps to whole millimetres and the part middle, inside the stock; free with snap off', () => {
    expect(snapCut(87.4, 'y', S, true, 3)).toBe(87)
    expect(snapCut(98.2, 'y', S, true, 3)).toBe(100)
    expect(snapCut(-40.8, 'z', S, true, 1)).toBe(-40)
    expect(snapCut(-44.6, 'z', S, true, 1)).toBe(-45)
    expect(snapCut(98.234, 'y', S, false, 3)).toBe(98.23)
    expect(snapCut(-5, 'x', S, true, 3)).toBe(1)
    expect(snapCut(300, 'x', S, true, 3)).toBe(249)
    expect(snapCut(5, 'z', S, true, 1)).toBe(-1)
  })

  it("a cut's findings: its glue face and the features near it", () => {
    const w = (params: Record<string, unknown>) => ({ code: 'design.split', params })
    const ws = [
      w({ rule: 'thinJoint', axis: 'x', at: 125 }),
      w({ rule: 'thinJoint', level: -40 }),
      w({ rule: 'featureNear', nearX: [125], nearY: [], nearZ: [-40] }),
      w({ rule: 'noStock', piece: 1 }),
      { code: 'tool.tooLarge', params: { at: 125 } },
    ]
    expect(cutFindings(ws, line('x', 125))).toEqual([ws[0], ws[2]])
    expect(cutFindings(ws, line('y', 125))).toEqual([])
    expect(cutFindings(ws, level(-40))).toEqual([ws[1], ws[2]])
  })

  it('eases like --ease-emphasized: 0 and 1 at the ends, most of the way early', () => {
    expect(easeEmphasized(0)).toBeCloseTo(0, 5)
    expect(easeEmphasized(1)).toBeCloseTo(1, 5)
    expect(easeEmphasized(0.3)).toBeGreaterThan(0.6)
  })
})

describe('split editor args with dowels (4b)', () => {
  it('removing a level drops its holes and renumbers the later levels', () => {
    const args = {
      lines: [],
      levels: ['-60 mm', '-40 mm', '-20 mm'],
      margin: '5 mm',
      dowels: {
        diameter: '6 mm',
        depth: '16 mm',
        holes: [
          { level: 0, at: ['10 mm', '10 mm'] as const },
          { level: 1, at: ['20 mm', '20 mm'] as const },
          { level: 2, at: ['30 mm', '30 mm'] as const },
        ],
      },
    }
    expect(withoutLevel(args, 1)).toEqual({
      ...args,
      levels: ['-60 mm', '-20 mm'],
      dowels: {
        ...args.dowels,
        holes: [
          { level: 0, at: ['10 mm', '10 mm'] },
          { level: 1, at: ['30 mm', '30 mm'] },
        ],
      },
    })
    // without dowels only the level goes
    const { dowels: _, ...butt } = args
    expect(withoutLevel(butt, 0)).toEqual({ ...butt, levels: ['-40 mm', '-20 mm'] })
  })
})

describe('split lines as shapes (4e)', () => {
  const q = (v: number) => ({
    kind: 'length' as const,
    source: `${v} mm`,
    defaultUnit: 'mm' as const,
    exact: { num: String(v), den: '1' },
  })
  const split = {
    id: 'split1',
    lines: [{ axis: 'y', at: q(605) }, { shape: 'shape1' }],
    levels: [],
    margin: q(5),
    joint: { kind: 'puzzle' },
  } as unknown as SplitDTO

  it('args keep a shape line by its shape; it has no drag handle', () => {
    expect(splitArgs(split).lines).toEqual([{ axis: 'y', at: '605 mm' }, { shape: 'shape1' }])
    expect(splitCuts(split)).toEqual([{ kind: 'line', index: 0, axis: 'y', at: 605 }])
  })

  it("a shape line's findings by its index", () => {
    const w = (params: Record<string, unknown>) => ({ code: 'design.split', params })
    const ws = [
      w({ rule: 'keyFit', reason: 'curved', line: 1, shapeId: 'shape1' }),
      w({ rule: 'featureNear', nearX: [], nearY: [], nearZ: [], nearLines: [1] }),
      w({ rule: 'keyFit', reason: 'near', axis: 'y', at: 605, line: 0 }),
    ]
    const cut = { kind: 'line', index: 1, axis: 'x', at: Number.NaN, shape: 'shape1' } as const
    expect(cutFindings(ws, cut)).toEqual([ws[0], ws[1]])
    expect(cutFindings(ws, line('y', 605))).toEqual([ws[2]])
  })

  it('the curved line seed runs edge to edge along Y with tangent arcs', () => {
    const seed = curvedLineSeed(1210, 1210, 'mm')
    expect(seed.start).toEqual(['605 mm', '0 mm'])
    expect(seed.segments.at(-1)).toEqual({ kind: 'line', to: ['605 mm', '1210 mm'] })
    expect(seed.segments.filter((x) => x.kind === 'arc')).toHaveLength(4)
    expect(seed.closed).toBe(false)
  })
})

describe('Test fit clearances (4b-3)', () => {
  it('offers the clearance and it ± 0.05 mm, within the range, distinct', () => {
    expect(testFitClearances(0.15, 1)).toEqual([0.1, 0.15, 0.2])
    expect(testFitClearances(0.02, 1)).toEqual([0, 0.02, 0.07])
    expect(testFitClearances(0, 1)).toEqual([0, 0.05])
    expect(testFitClearances(1, 1)).toEqual([0.95, 1])
  })
})

describe('library stocks for blanks and Split to fit (4c)', () => {
  const q = (v: number) => ({ exact: { num: String(v * 10), den: '10' } })
  const item = (
    id: string,
    l: number,
    w: number,
    t: number,
    cls = 'hardwood',
    shape = 'block',
  ) => ({
    kind: 'stock',
    shape,
    id,
    name: id,
    length: q(l),
    width: q(w),
    thickness: q(t),
    material: { name: 'Oak', class: cls },
  })
  const stocks = libraryStockViews([
    item('big', 300, 300, 40),
    item('board', 200, 100.1, 40),
    item('ply', 140, 100, 40, 'sheetGood'),
    item('rod', 50, 50, 50, 'hardwood', 'round'),
  ])

  it('reads block stocks only, in mm', () => {
    expect(stocks.map((s) => [s.id, s.size])).toEqual([
      ['big', [300, 300, 40]],
      ['board', [200, 100.1, 40]],
      ['ply', [140, 100, 40]],
    ])
  })

  it('lists the class smallest first; those holding a need, turned when needed', () => {
    expect(stocksOfClass(stocks, 'hardwood').map((s) => s.id)).toEqual(['board', 'big'])
    expect(
      stocksHolding(stocks, [100, 134.75, 40], 'hardwood').map((h) => [h.stock.id, h.turned]),
    ).toEqual([
      ['board', true],
      ['big', false],
    ])
    expect(stocksHolding(stocks, [100, 134.75, 41], 'hardwood')).toEqual([])
  })
})
