// The machine form's bed hole helpers (hardening DF198 BH1): a new pattern sized to the travel,
// the paste parser, left-out labels and their following when the holes are renamed.
// Spec: docs/modes/bed-hole-pattern.md#implementation-notes-bh1
import { describe, expect, it } from 'vitest'
import type { BedDTO } from '../../../core/library/bed.dto'
import {
  draftPatternMm,
  draftWorkArea,
  holeListText,
  newBed,
  nextGrid,
  parseHoleList,
  parseLabels,
  toggledLabel,
  withOmitFollowing,
} from './bed-form'
import { defaultMachineValues, qdto } from './form'

const mm = (s: string) => qdto('length', s, 'mm')
const sources = (points: readonly (readonly [{ source: string }, { source: string }])[]) =>
  points.map(([x, y]) => `${x.source},${y.source}`)

describe('bed form helpers', () => {
  it('a new pattern fills the travel with 20 mm (1 in) holes, at most 100 per axis', () => {
    const bed = newBed({ x: mm('300'), y: mm('200') }, 'mm')
    expect(bed.grids[0]?.count).toEqual([15, 10])
    expect(bed.grids[0]?.at[0].source).toBe('10')
    expect(bed.thread).toBe('M6')
    expect(newBed({ x: mm('5000'), y: mm('10') }, 'mm').grids[0]?.count).toEqual([100, 1])
    const inch = newBed({ x: qdto('length', '12', 'inch'), y: qdto('length', '8', 'inch') }, 'inch')
    expect(inch.grids[0]?.count).toEqual([12, 8])
    expect(inch.grids[0]?.pitch[0].source).toBe('1')
  })

  it('another grid starts half a pitch further in with the same pitch and counts', () => {
    const bed = newBed({ x: mm('300'), y: mm('200') }, 'mm')
    const g = nextGrid(bed, { x: mm('300'), y: mm('200') }, 'mm')
    expect(g.at.map((q) => q.source)).toEqual(['20', '20'])
    expect(g.count).toEqual([15, 10])
  })

  it('the draft pattern in mm; undefined while a value does not hold', () => {
    const bed = newBed({ x: mm('300'), y: mm('200') }, 'mm')
    expect(draftPatternMm(bed)?.grids[0]).toEqual({
      at: [10, 10],
      pitch: [20, 20],
      count: [15, 10],
    })
    const bad = { ...bed, grids: [{ ...bed.grids[0]!, count: [0, 10] }] } as BedDTO
    expect(draftPatternMm(bad)).toBeUndefined()
  })

  it('parses x, y / x; y / tab / space lines with units; skips a header, blanks and comments', () => {
    const r = parseHoleList('X,Y\n10, 20\n\n# a comment\n1 in; 30\n40\t50\n60 70\n-5 -5', 'mm')
    expect(r.badLines).toEqual([])
    expect(sources(r.points)).toEqual(['10,20', '1 in,30', '40,50', '60,70', '-5,-5'])
    expect(r.points[1]?.[0].exact).toEqual({ num: '127', den: '5' })
    expect(parseHoleList('10, 20\n10\n1, 2, 3\nx, 3', 'mm').badLines).toEqual([2, 3, 4])
    // inches: bare numbers in inches, a mixed number with a comma separator
    expect(sources(parseHoleList('1 1/2, 2', 'inch').points)).toEqual(['1 1/2,2'])
  })

  it('the extra holes as text, read back the same', () => {
    const extra: BedDTO['extra'] = [[mm('5'), mm('7.5')]]
    expect(holeListText(extra, 'mm')).toBe('5, 7.5')
    expect(holeListText(extra, 'inch')).toBe('5 mm, 7.5 mm')
    expect(sources(parseHoleList(holeListText(extra, 'inch'), 'inch').points)).toEqual([
      '5 mm,7.5 mm',
    ])
  })

  it('left-out labels: upper case, unique; a click toggles', () => {
    expect(parseLabels(' b2, C3 d4;b2 ')).toEqual(['B2', 'C3', 'D4'])
    expect(toggledLabel(['B2'], 'C3')).toEqual(['B2', 'C3'])
    expect(toggledLabel(['B2', 'C3'], 'B2')).toEqual(['C3'])
  })

  it('left-out holes keep their place when the holes are renamed; gone holes drop out', () => {
    const bed: BedDTO = { ...newBed({ x: mm('300'), y: mm('200') }, 'mm'), omit: ['B2', 'O10'] }
    const withExtra = withOmitFollowing(bed, { ...bed, extra: [[mm('5'), mm('5')]] })
    expect(withExtra.omit).toEqual(['C3', 'P11'])
    const fewer = withOmitFollowing(bed, {
      ...bed,
      grids: [{ ...bed.grids[0]!, count: [10, 10] }],
    })
    expect(fewer.omit).toEqual(['B2'])
    const none = withOmitFollowing(bed, { ...bed, grids: [{ ...bed.grids[0]!, count: [1, 1] }] })
    expect(none).not.toHaveProperty('omit')
    // an edit of the list itself is kept as typed
    expect(withOmitFollowing(bed, { ...bed, omit: ['A1'] }).omit).toEqual(['A1'])
  })

  it('the marked work area as usable ranges from the travel ends; none unmarked', () => {
    const values = defaultMachineValues('mm')
    expect(draftWorkArea(values)).toBeUndefined()
    const marked = {
      ...values,
      workArea: { x: { min: mm('-300') } },
    }
    const area = draftWorkArea(marked)
    expect(area?.x[0]).toBeCloseTo(102)
    expect(area?.y).toEqual([0, 400])
  })
})
