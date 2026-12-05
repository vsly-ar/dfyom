// Adopted from cnc-code `src/ui/explain/scale.test.ts` (as-is).
import { describe, expect, it } from 'vitest'
import {
  bandHeights,
  fmtNum,
  linearScale,
  niceDomain,
  niceStep,
  niceTicks,
  spreadLabels,
} from './scale'

describe('chart scales', () => {
  it('maps a domain onto a range, also reversed (y up)', () => {
    const x = linearScale([0, 10], [20, 220])
    expect(x(0)).toBe(20)
    expect(x(5)).toBe(120)
    expect(x(10)).toBe(220)
    const y = linearScale([0, 2], [100, 0])
    expect(y(0.5)).toBe(75)
  })

  it('maps a zero-width domain to the start of the range', () => {
    expect(linearScale([3, 3], [0, 100])(3)).toBe(0)
  })

  it('picks 1, 2 or 5 steps', () => {
    expect(niceStep(10, 5)).toBe(2)
    expect(niceStep(1, 5)).toBe(0.2)
    expect(niceStep(24000, 5)).toBe(5000)
    expect(niceStep(0.3, 4)).toBe(0.1)
    expect(niceStep(0, 5)).toBe(1)
  })

  it('makes round ticks inside the range', () => {
    expect(niceTicks(0, 1)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1])
    expect(niceTicks(0, 12, 4)).toEqual([0, 5, 10])
    expect(niceTicks(8000, 24000, 4)).toEqual([10000, 15000, 20000])
    expect(niceTicks(1, 0)).toEqual(niceTicks(0, 1))
  })

  it('grows a domain to round steps', () => {
    expect(niceDomain([0.12, 0.83])).toEqual([0, 1])
    expect(niceDomain([3])).toEqual([0, 3])
    expect(niceDomain([])).toEqual([0, 1])
    expect(niceDomain([0])).toEqual([-1, 1])
  })

  it('formats numbers without trailing zeros', () => {
    expect(fmtNum(0.5)).toBe('0.5')
    expect(fmtNum(1 / 3)).toBe('0.333')
    expect(fmtNum(12, 1)).toBe('12')
  })
})

const minGap = (xs: number[]) => Math.min(...xs.slice(1).map((x, i) => x - xs[i]!))

describe('spreadLabels', () => {
  it("doesn't move labels that are already apart", () => {
    expect(spreadLabels([0, 20, 50], 11)).toEqual([0, 20, 50])
    expect(spreadLabels([5], 11)).toEqual([5])
    expect(spreadLabels([], 11)).toEqual([])
  })

  it('spreads two labels on one spot evenly around it', () => {
    expect(spreadLabels([10, 10], 12)).toEqual([4, 16])
  })

  it('keeps order and the size apart, moving as little as it can', () => {
    // The inlay screenshot: gap, start, glue a few px apart.
    const out = spreadLabels([4, 14, 20], 13)
    expect(minGap(out)).toBeCloseTo(13)
    expect(out[0]).toBeLessThan(out[1]!)
    // Least squared shift: the block's middle stays where the wanted middle was.
    expect(out.reduce((a, b) => a + b) / 3).toBeCloseTo((4 + 14 + 20) / 3)
  })

  it('moves only the crowded ones', () => {
    const out = spreadLabels([0, 50, 52, 100], 10)
    expect(out[0]).toBe(0)
    expect(out[3]).toBe(100)
    expect(out[1]).toBeCloseTo(46)
    expect(out[2]).toBeCloseTo(56)
  })

  it('merges a block that runs into the next one', () => {
    const out = spreadLabels([0, 0, 0, 12], 10)
    expect(minGap(out)).toBeCloseTo(10)
    expect(out.reduce((a, b) => a + b)).toBeCloseTo(12)
  })

  it('stays inside the bounds', () => {
    expect(spreadLabels([0, 0], 10, [0, 100])).toEqual([0, 10])
    expect(spreadLabels([100, 100], 10, [0, 100])).toEqual([90, 100])
    const out = spreadLabels([30, 40, 90], 20, [0, 100])
    expect(out[2]).toBeLessThanOrEqual(100)
    expect(minGap(out)).toBeCloseTo(20)
  })

  it('centres the labels when the bounds are too short for them', () => {
    expect(spreadLabels([0, 0, 0], 10, [0, 10])).toEqual([-5, 5, 15])
  })
})

describe('bandHeights', () => {
  it('draws bands to scale when none is thin', () => {
    const r = bandHeights([1, 2, 1], 100, 10)
    expect(r.heights).toEqual([25, 50, 25])
    expect(r.exaggerated).toBe(false)
  })

  it('stretches a thin band to the minimum and squeezes the others, keeping the total', () => {
    // The inlay screenshot's depths: back 7.5, gap 1, start 1.5, glue 0.5, base 2.
    const r = bandHeights([7.5, 1, 1.5, 0.5, 2], 90, 8)
    expect(r.exaggerated).toBe(true)
    for (const h of r.heights) expect(h).toBeGreaterThanOrEqual(8 - 1e-9)
    expect(r.heights.reduce((a, b) => a + b)).toBeCloseTo(90)
    // The rest keep their proportions.
    expect(r.heights[0]! / r.heights[4]!).toBeCloseTo(7.5 / 2)
    // Order of size kept between stretched and free bands.
    expect(r.heights[0]).toBeGreaterThan(r.heights[2]!)
  })

  it('stretches in rounds when squeezing makes another band too thin', () => {
    // 3 is 21 px to scale, but drops below 20 once the 1 is stretched.
    const r = bandHeights([10, 1, 3], 100, 20)
    expect(r.heights[1]).toBeCloseTo(20)
    expect(r.heights[2]).toBeCloseTo(20)
    expect(r.heights[0]).toBeCloseTo(60)
  })

  it('shares the total evenly when even the minimum does not fit', () => {
    const r = bandHeights([10, 1, 1], 30, 20)
    expect(r.heights).toEqual([10, 10, 10])
    expect(r.exaggerated).toBe(true)
  })

  it('draws a zero or negative band as nothing, and says nothing about it', () => {
    const r = bandHeights([2, 0, 2], 100, 10)
    expect(r.heights).toEqual([50, 0, 50])
    expect(r.exaggerated).toBe(false)
    expect(bandHeights([-1, 1], 10, 2).heights).toEqual([0, 10])
  })

  it('gives all zeros for no depth at all', () => {
    expect(bandHeights([0, 0], 10, 2)).toEqual({ heights: [0, 0], exaggerated: false })
  })
})
