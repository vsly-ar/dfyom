// OP5 (DF1177): the stepover a flat pocket is cleared at soonest, inside the rating always.
// Spec: docs/plans/proposal-optimal-paths.md#flat-pockets-by-time-df1177
import { describe, expect, it } from 'vitest'
import { equalForceStepdown, rctf } from './formulas'
import { flatPair, WIDEST_FLAT, WIDEST_ROUND, type FlatWork } from './flat-time'
import type { SlopePair } from './slope-time'

const D = 6
const FREE = { stepdown: true, stepover: true }
const work = (depth: number, widest = WIDEST_FLAT): FlatWork => ({
  kind: 'flat',
  depth,
  widest,
  backFeed: 3000,
  acceleration: 150,
})
const RATED: SlopePair = { stepdown: 1.9, stepover: 0.09 * D, feedRate: 760, plungeRate: 150 }
/** The mean force of a pair, relative to a slot of the same depth. */
const force = (p: SlopePair) => p.stepdown / equalForceStepdown(1, p.stepover / D)

describe('a flat pocket’s pair by time (DF1177)', () => {
  it('is never over the rated force, chip, depth or widest stepover, and saves 10 %', () => {
    let taken = 0
    for (let depth = 0.5; depth <= 20; depth += 0.7)
      for (let k = 0.03; k <= 0.4; k += 0.013)
        for (const widest of [WIDEST_FLAT, WIDEST_ROUND]) {
          const rated = { ...RATED, stepover: k * D }
          const found = flatPair(work(depth, widest), rated, rated, D, FREE)
          if (found === undefined) continue
          taken++
          const { pair, own } = found
          expect(force(pair)).toBeLessThanOrEqual(force(rated) * (1 + 1e-9))
          expect(pair.stepdown).toBeLessThanOrEqual(rated.stepdown)
          expect(pair.stepover).toBeGreaterThan(rated.stepover)
          expect(pair.stepover).toBeLessThanOrEqual(widest * D + 1e-9)
          expect(pair.feedRate / rctf(pair.stepover, D)).toBeCloseTo(
            rated.feedRate / rctf(rated.stepover, D),
            6,
          )
          expect(pair.seconds).toBeLessThan(0.9 * own.seconds)
        }
    expect(taken).toBeGreaterThan(200)
  })

  it('counts whole levels: the widest stepover only where it does not add one', () => {
    const at = (depth: number) => flatPair(work(depth), RATED, RATED, D, FREE)!.pair
    for (const depth of [3, 6, 6.4, 9]) {
      const { stepdown, stepover } = at(depth)
      const levels = Math.ceil(depth / stepdown - 1e-9)
      // one step wider would take a level more, or is past the widest
      const wider = stepover / D + 0.01
      const deep =
        (RATED.stepdown * equalForceStepdown(1, wider)) / equalForceStepdown(1, RATED.stepover / D)
      expect(wider > WIDEST_FLAT + 1e-9 || Math.ceil(depth / deep) > levels).toBe(true)
    }
  })

  it('an entered stepover stays; an entered stepdown is kept and only widened within the force', () => {
    expect(flatPair(work(6), RATED, RATED, D, { stepdown: true, stepover: false })).toBeUndefined()
    const now = { ...RATED, stepdown: 1 }
    const { pair } = flatPair(work(6), RATED, now, D, { stepdown: false, stepover: true })!
    expect(pair.stepdown).toBe(1)
    expect(pair.stepover).toBeGreaterThan(RATED.stepover)
    expect(force(pair)).toBeLessThanOrEqual(force(RATED) * (1 + 1e-9))
    expect(
      flatPair(work(6), RATED, { ...RATED, stepdown: 5 }, D, { stepdown: false, stepover: true }),
    ).toBeUndefined()
  })
})
