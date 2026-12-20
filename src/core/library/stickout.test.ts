// DF945 TS1: the proposal's worked example and each conflict rule.
// Doc: docs/architecture/library.md#max-and-min-stickout-df945
import { describe, expect, it } from 'vitest'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { flatEndMillValues, len } from './library.fixture'
import {
  maxStickout,
  recommendedStickout,
  stickoutRange,
  stickoutStop,
  toolLengthsOf,
} from './stickout'
import { Tool } from './tool'

const EIGHTH = { diameter: 3.175, shankDiameter: 3.175, fluteLength: 12.7, overallLength: 38.1 }
const QUARTER = { diameter: 6.35, shankDiameter: 6.35, fluteLength: 25.4, overallLength: 63.5 }
const ER11 = Some(25)
const ER20 = Some(40)
const range = (...a: Parameters<typeof stickoutRange>) => {
  const { min, max, stop } = stickoutRange(...a)
  return [min, max, stop.mapOr<number | null>(null, (s) => s)].map((n) =>
    n === null ? null : Number(n.toFixed(3)),
  )
}

describe('max and min stickout (DF945)', () => {
  it.each([
    ['1/8″ in the ER11', EIGHTH, ER11, [13.7, 28.575, 13.1]],
    ['1/8″ in the ER20 goes in whole: no stop', EIGHTH, ER20, [13.7, 28.575, null]],
    ['1/4″ in the ER11 bottoms out', QUARTER, ER11, [38.5, 44.45, 38.5]],
    ['1/4″ in the ER20', QUARTER, ER20, [26.4, 44.45, 23.5]],
  ] as const)('worked example: %s', (_, tool, depth, expected) => {
    expect(range(tool, depth)).toEqual(expected)
  })

  it('no collet depth: no stop, the min is the flutes + 1 mm', () => {
    expect(stickoutStop(QUARTER, None).isNone()).toBe(true)
    expect(range(QUARTER, None)).toEqual([26.4, 44.45, null])
  })

  it('a shank exactly as long as the collet is deep goes in whole', () => {
    expect(stickoutStop(QUARTER, Some(63.5)).isNone()).toBe(true)
  })

  it('entered values win over the computed ones', () => {
    const t = { ...QUARTER, maxStickout: 43, minStickout: 40 }
    expect(maxStickout(t)).toBe(43)
    expect(range(t, ER11)).toEqual([40, 43, 38.5])
  })

  it('the max is at least the flutes: a short shank gives up grip', () => {
    expect(maxStickout({ ...QUARTER, fluteLength: 50 })).toBe(50)
  })

  it('without a shank Ø the grip counts from the cutting Ø', () => {
    expect(maxStickout({ diameter: 6, fluteLength: 20, overallLength: 50 })).toBe(32)
  })

  it('conflict: the flutes + 1 mm give way to the max', () => {
    expect(range({ ...QUARTER, maxStickout: 25 }, ER20)).toEqual([25, 25, 23.5])
  })

  it('conflict: the max gives way to the stop, then the only stickout', () => {
    expect(range({ ...QUARTER, maxStickout: 30 }, ER11)).toEqual([38.5, 38.5, 38.5])
    expect(range(QUARTER, Some(10))).toEqual([53.5, 53.5, 53.5])
    // an entered min below the stop is below what the holder allows too
    expect(range({ ...QUARTER, maxStickout: 30, minStickout: 28 }, ER11)).toEqual([
      38.5, 38.5, 38.5,
    ])
  })

  it('an entered min raises a computed max below it', () => {
    expect(range({ ...QUARTER, minStickout: 50 }, None)).toEqual([50, 50, null])
  })

  it('an entered min wins over the computed stop', () => {
    expect(range({ ...QUARTER, minStickout: 30 }, ER11)).toEqual([30, 44.45, 38.5])
  })

  it('reads a library tool: its stored `stickout` is the max', () => {
    const t = expectOk(
      Tool.fromDTO({
        ...flatEndMillValues(),
        stickout: len('31'),
        minStickout: len('1in'),
        shankDiameter: len('6'),
      }),
    )
    expect(toolLengthsOf(t)).toEqual({
      diameter: 6,
      shankDiameter: 6,
      fluteLength: 20,
      overallLength: 50,
      maxStickout: 31,
      minStickout: 25.4,
    })
  })
})

describe('the recommended stickout (DF945 TS2)', () => {
  const recommend = (
    need: number,
    tool: Parameters<typeof stickoutRange>[0],
    depth: Parameters<typeof stickoutRange>[1] = None,
    units: 'mm' | 'inch' = 'mm',
  ) => {
    const r = recommendedStickout(need, stickoutRange(tool, depth), units)
    return [r.stickout, r.limit]
  }

  // a cut needs its depth + 5 mm: 11 for 6 mm, 31 for 26 mm
  it.each([
    ['1/8″, ER11, 6 mm cut', 11, EIGHTH, ER11, [14, 'min']],
    ['1/8″, ER20, 6 mm cut', 11, EIGHTH, ER20, [14, 'min']],
    ['1/8″, ER11, 26 mm cut: the max, under the need', 31, EIGHTH, ER11, [28.5, 'max']],
    ['1/8″, ER20, 26 mm cut: the max, under the need', 31, EIGHTH, ER20, [28.5, 'max']],
    ['1/4″, ER11, 6 mm cut: where the shank stops', 11, QUARTER, ER11, [39, 'stop']],
    ['1/4″, ER20, 6 mm cut', 11, QUARTER, ER20, [27, 'min']],
    ['1/4″, ER11, 26 mm cut', 31, QUARTER, ER11, [39, 'stop']],
    ['1/4″, ER20, 26 mm cut', 31, QUARTER, ER20, [31, 'need']],
  ] as const)('worked example: %s', (_, need, tool, depth, expected) => {
    expect(recommend(need, tool, depth)).toEqual(expected)
  })

  it('never below the stop, whatever min or max was entered', () => {
    expect(recommend(11, { ...QUARTER, minStickout: 30 }, ER11)).toEqual([39, 'stop'])
    expect(recommend(11, { ...QUARTER, maxStickout: 30 }, ER11)).toEqual([38.5, 'stop'])
    // the max rounds down, the stop up: a stop of 38.55 is not recommended as 38.5
    expect(recommend(11, { ...QUARTER, maxStickout: 38.58 }, Some(24.95))).toEqual([38.6, 'stop'])
  })

  it('rounds up in 1 mm and 1/16″ steps, the max down to 0.1 mm and 0.01″', () => {
    expect(recommend(31.01, QUARTER, ER20)).toEqual([32, 'need'])
    expect(recommend(31.75, QUARTER, ER20, 'inch')).toEqual([31.75, 'need'])
    expect(recommend(31.8, QUARTER, ER20, 'inch')).toEqual([33.3375, 'need'])
    expect(recommend(60, QUARTER, ER20, 'inch')).toEqual([44.45, 'max'])
    expect(recommend(60, QUARTER, ER20)).toEqual([44.4, 'max'])
  })
})
