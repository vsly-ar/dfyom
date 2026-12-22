// OP1 (DF1150): the estimate of a slope's roughing and finish, and the pairs of stepdown and
// stepover it offers: inside the rating always, never slower, entered values kept.
// Spec: docs/plans/proposal-optimal-paths.md#depth-and-width-by-time-op1
import { describe, expect, it } from 'vitest'
import { equalForceStepdown, rctf } from './formulas'
import { slopePairs, slopeTime, type SlopePair, type SlopeWork } from './slope-time'

const D = 6
const FREE = { stepdown: true, stepover: true }

/** A seeded sequence of random numbers in [min, max] (mulberry32). */
function random(seed: number) {
  let a = seed
  return (min: number, max: number): number => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return min + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (max - min)
  }
}

const workOf = (x: {
  readonly run: number
  readonly g: number
  readonly above: number
  readonly lane: number
  readonly finish: boolean
}): SlopeWork => ({
  run: x.run,
  fall: x.run * x.g,
  above: x.above,
  leave: x.finish ? 0.2 * Math.hypot(1, x.g) : 0,
  past: 3.2,
  lane: x.lane,
  backFeed: 3000,
  acceleration: 150,
  ...(x.finish
    ? { finish: { rows: 3, lane: x.lane, feedRate: 1200, plungeRate: 300, layer: 0.5 } }
    : {}),
})

/** Random slopes and ratings (seeded). */
function cases(seed: number, n: number) {
  const r = random(seed)
  return Array.from({ length: n }, () => ({
    w: workOf({
      run: r(1, 12),
      g: r(0.1, 2),
      above: r(0, 4),
      lane: r(10, 200),
      finish: r(0, 1) > 0.5,
    }),
    rated: {
      stepdown: r(0.2, 6),
      stepover: r(0.03 * D, 0.45 * D),
      feedRate: r(200, 3000),
      plungeRate: r(50, 600),
    } satisfies SlopePair,
    k: r(0.2, 2),
  }))
}

/** The mean force against the slot's at 1 mm (F14): at most 1 at the rated stepdown. */
const force = (p: SlopePair) => p.stepdown / equalForceStepdown(1, p.stepover / D)
/** The thickest chip (F3), up to the speed and flutes both pairs share. */
const chip = (p: SlopePair) => p.feedRate / rctf(p.stepover, D)

describe('the pairs that clear a slope sooner (OP1)', () => {
  it('never over the rating in depth, mean force or chip, never slower', () => {
    let offered = 0
    for (const { w, rated } of cases(1150, 300)) {
      const today = slopeTime(w, rated).seconds
      for (const p of slopePairs(w, rated, rated, D, FREE)) {
        offered++
        expect(p.stepdown).toBeLessThanOrEqual(rated.stepdown + 1e-9)
        expect(force(p)).toBeLessThanOrEqual(force(rated) * (1 + 1e-9))
        expect(chip(p)).toBeLessThanOrEqual(chip(rated) * (1 + 1e-9))
        expect(p.stepover).toBeGreaterThanOrEqual(rated.stepover - 1e-9)
        expect(p.stepover).toBeLessThanOrEqual(D / 2 + 1e-9)
        expect(p.seconds).toBeLessThan(today)
      }
    }
    expect(offered).toBeGreaterThan(1000)
  })

  it('an entered value is fixed; one over the rating gets no wider stepover', () => {
    let kept = 0
    for (const { w, rated, k } of cases(1151, 300)) {
      const now = { ...rated, stepdown: rated.stepdown * k }
      for (const p of slopePairs(w, rated, now, D, { stepdown: false, stepover: true })) {
        kept++
        expect(k).toBeLessThanOrEqual(1 + 1e-9)
        expect(p.stepdown).toBe(now.stepdown)
        expect(force(p)).toBeLessThanOrEqual(force(rated) * (1 + 1e-9))
      }
      for (const p of slopePairs(w, rated, rated, D, { stepdown: true, stepover: false }))
        expect(p.stepover).toBe(rated.stepover)
    }
    expect(kept).toBeGreaterThan(100)
  })

  it('lower steps cost passes and save the finish layers: both are in the sum', () => {
    const w = workOf({ run: 6, g: 1, above: 0, lane: 46, finish: true })
    const { finish: _, ...bare } = w
    const at = (stepdown: number, x: SlopeWork) =>
      slopeTime(x, { stepdown, stepover: 0.6, feedRate: 700, plungeRate: 110 })
    expect(at(0.7, bare).seconds).toBeGreaterThan(at(1.9, bare).seconds)
    expect(at(0.7, w).seconds - at(0.7, bare).seconds).toBeLessThan(
      at(1.9, w).seconds - at(1.9, bare).seconds,
    )
  })
})
