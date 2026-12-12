// The Place tabs dialog's layouts (DF676): sides named by facing, spacing to a count, tabs per
// side, and the overlap check. Doc: docs/conventions/ui.md#place-tabs-dialog-df676
import { describe, expect, it } from 'vitest'
import type { Loop } from '../../../../core/geometry/2d/model'
import { chainLength } from '../../../../core/geometry/2d/measure'
import {
  layoutSettings,
  sidePositions,
  spacingCount,
  straightSides,
  tabsOverlap,
} from './place-tabs-model'
import type { ProfileTabs } from './tabs-model'

const loop = (pts: [number, number][]): Loop => ({
  elements: pts.map((a, i) => ({ kind: 'line' as const, a, b: pts[(i + 1) % pts.length]! })),
})

// a 40 × 20 rectangle, counter-clockwise from the origin (length 120)
const square = loop([
  [0, 0],
  [40, 0],
  [40, 20],
  [0, 20],
])

const tabs = (chain: Loop = square): ProfileTabs => ({
  chain,
  closed: true,
  length: chainLength(chain),
  side: 'outside',
  slotWidth: 6,
  width: 8,
  centres: [],
  entered: false,
  allowed: true,
})

describe('place tabs model', () => {
  it('names a rectangle’s sides by the way they face', () => {
    const s = straightSides(tabs(), 8)
    expect(s.map((x) => [x.element, x.facing, x.from, x.length, x.ordinal])).toEqual([
      [0, 'front', 0, 40, undefined],
      [1, 'right', 40, 20, undefined],
      [2, 'back', 60, 40, undefined],
      [3, 'left', 100, 20, undefined],
    ])
  })

  it('names the sides the same way on a clockwise loop', () => {
    const cw = loop([
      [0, 0],
      [0, 20],
      [40, 20],
      [40, 0],
    ])
    expect(straightSides(tabs(cw), 8).map((x) => x.facing)).toEqual([
      'left',
      'back',
      'right',
      'front',
    ])
  })

  it('skips sides shorter than two tab widths, numbers repeats and slanted ones', () => {
    // an L: two fronts, a short step, a slanted corner cut
    const l = loop([
      [0, 0],
      [30, 0],
      [30, 5],
      [60, 5],
      [60, 30],
      [40, 40],
      [0, 40],
    ])
    const s = straightSides(tabs(l), 4)
    expect(s.map((x) => [x.facing, x.ordinal])).toEqual([
      ['front', 1],
      ['front', 2],
      ['right', undefined],
      ['slanted', 1],
      ['back', undefined],
      ['left', undefined],
    ])
  })

  it('turns a spacing into a count', () => {
    expect(spacingCount(120, 30)).toBe(4)
    expect(spacingCount(120, 50)).toBe(2)
    expect(spacingCount(120, 500)).toBe(1)
    expect(spacingCount(120, 0)).toBe(1)
  })

  it('places tabs evenly on the chosen sides', () => {
    const s = straightSides(tabs(), 8)
    expect(sidePositions(s, [0, 2], 2)).toEqual([10, 30, 70, 90])
    expect(sidePositions(s, [1], 1)).toEqual([50])
    expect(sidePositions(s, [], 3)).toEqual([])
  })

  it('maps each layout to tab settings', () => {
    const t = tabs()
    expect(layoutSettings(t, { kind: 'evenly', count: 3 }, 6)).toEqual({ count: 3, width: 6 })
    expect(layoutSettings(t, { kind: 'spacing', every: 40 }, 6)).toEqual({ count: 3, width: 6 })
    expect(layoutSettings(t, { kind: 'sides', sides: [0], perSide: 2 }, 6)).toEqual({
      positions: [10, 30],
      width: 6,
    })
    expect(layoutSettings(t, { kind: 'custom', positions: [5] }, 6)).toEqual({
      positions: [5],
      width: 6,
    })
  })

  it('finds tabs closer than a tab width, round the start point too', () => {
    expect(tabsOverlap([10, 30], 8, 120)).toBe(false)
    expect(tabsOverlap([10, 15], 8, 120)).toBe(true)
    expect(tabsOverlap([2, 117], 8, 120)).toBe(true)
    expect(tabsOverlap([10, 18], 8, 120)).toBe(false)
  })
})
