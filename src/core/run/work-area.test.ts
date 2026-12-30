// Work area math (v0.5 RV7). Spec: docs/modes/run.md#work-area-rv7
import { describe, expect, it } from 'vitest'
import { expectErrCode } from '../../shared/testing/result'
import { stepsViolation } from './goto'
import {
  limitBounds,
  limitViolation,
  markProblem,
  marksEmpty,
  seekAxisResult,
  seekBackOffMm,
  seekRapidFeed,
  seekRapidMargin,
  seekTravels,
  seekFarFeed,
  seekFeeds,
  seekLeashMm,
  seekMarks,
  seekOrder,
  seekSuggestions,
  travelSuggestions,
  withMark,
  workAreaBounds,
  workAreaSize,
  type WorkAreaMarks,
} from './work-area'

const TRAVEL = [800, 600, 100] as const
/** `$23`: every axis homes to + (the switch sides are the maxes). */
const PLUS = 0
/** `$23` bit 0: X homes to − (its switch side is min, its far side max). */
const X_MINUS = 1

describe('work area (RV7)', () => {
  it('moves each marked far side in by the margin, unmarked sides stay at the travel', () => {
    const marks: WorkAreaMarks = { x: { min: -790, max: -5 }, z: { min: -90 } }
    // homing to +: X max is the switch's side (DF171), X min and Z min move in
    expect(workAreaBounds(TRAVEL, { marks, margin: 2 }, PLUS)).toEqual({
      min: [-788, -600, -88],
      max: [0, 0, 0],
    })
    // X homing to −: X min is the switch's side, X max moves in
    expect(workAreaBounds(TRAVEL, { marks, margin: 2 }, X_MINUS)).toEqual({
      min: [-800, -600, -88],
      max: [-7, 0, 0],
    })
    // never wider than the travel, whatever the mark
    expect(workAreaBounds(TRAVEL, { marks: { y: { min: -700 } }, margin: 0 }, PLUS).min[1]).toBe(
      -600,
    )
    expect(workAreaSize(TRAVEL, { marks, margin: 2 }, PLUS)).toEqual([788, 600, 88])
    expect(workAreaSize(TRAVEL, { marks, margin: 2 }, X_MINUS)).toEqual([793, 600, 88])
    // a margin past the far mark's distance to the switch: nothing left on that axis
    expect(workAreaSize(TRAVEL, { marks: { x: { min: -1 } }, margin: 3 }, PLUS)[0]).toBe(0)
  })

  it('DF171: the switch side is the travel end whatever is marked there; machine 0 is reachable', () => {
    // the developer's machine: travel 303.3, X marked −303.301 … −0.065 at the switch, margin 1
    const travel = [303.3, 200, 80] as const
    const setting = { marks: { x: { min: -303.301, max: -0.065 } }, margin: 1 }
    const workArea = workAreaBounds(travel, setting, PLUS)
    expect(workArea.min[0]).toBeCloseTo(-302.301, 9)
    expect(workArea.max).toEqual([0, 0, 0])
    const limits = { travel, workArea }
    // Go to work zero X0 (machine 0) from −1.159, Z at the work zero −60.205
    expect(limitViolation(limits, [0, 0, -60.205], [-1.159, 0, 0])).toBeUndefined()
    // a 0.1 mm +X jog from −1.159
    expect(limitViolation(limits, [-1.059, 0, 0], [-1.159, 0, 0])).toBeUndefined()
    // the homed position (machine 0 on this firmware, −pull-off on stock GRBL) is inside
    expect(limitViolation(limits, [0, 0, 0])).toBeUndefined()
    expect(limitViolation(limits, [-3, 0, -3])).toBeUndefined()
    // the far side still holds
    expect(limitViolation(limits, [-302.5, 0, 0])).toMatchObject({ min: -302.301, workArea: true })
    // homing to − mirrors it: the switch side is −travel
    const mirrored = workAreaBounds(travel, { marks: { x: { min: -303.2 } }, margin: 1 }, X_MINUS)
    expect(mirrored.min[0]).toBe(-303.3)
  })

  it('checks the travel strictly and the area only for moves that go further out', () => {
    const workArea = workAreaBounds(TRAVEL, { marks: { x: { max: -12 } }, margin: 2 }, X_MINUS)
    const limits = { travel: TRAVEL, workArea }
    expect(limitBounds({ travel: TRAVEL })).toEqual({ min: [-800, -600, -100], max: [0, 0, 0] })
    expect(limitBounds(limits)).toBe(workArea)
    // the travel: a µm of slack, no more
    expect(limitViolation({ travel: TRAVEL }, [0.0000005, 0, 0])).toBeUndefined()
    expect(limitViolation({ travel: TRAVEL }, [0.01, 0, 0])).toMatchObject({ axis: 'x', max: 0 })
    // inside the area
    expect(limitViolation(limits, [-20, -1, -1])).toBeUndefined()
    // outside without a start: refused, marked as the work area
    expect(limitViolation(limits, [-10, 0, 0])).toEqual({
      axis: 'x',
      target: -10,
      min: -800,
      max: -14,
      workArea: true,
    })
    // starting at −2 (outside): moving inward is allowed, further out is not
    expect(limitViolation(limits, [-10, 0, 0], [-2, 0, 0])).toBeUndefined()
    expect(limitViolation(limits, [-1, 0, 0], [-2, 0, 0])).toMatchObject({ workArea: true })
    // out by as much on the other side is refused too
    const both = {
      travel: TRAVEL,
      workArea: { min: [-698, -600, -100], max: [-14, 0, 0] } as const,
    }
    expect(limitViolation(both, [-12, 0, 0], [-700, 0, 0])).toMatchObject({ max: -14 })
    // the travel still wins over a start outside it
    expect(limitViolation(limits, [1, 0, 0], [-2, 0, 0])).toMatchObject({ max: 0 })
  })

  it('chains the start through the steps of a Go to', () => {
    // `$23` bit 2 (Z homes down): Z max is the far side
    const workArea = workAreaBounds(TRAVEL, { marks: { z: { max: -10 } }, margin: 2 }, 4)
    const limits = { travel: TRAVEL, pullOff: 2, workArea }
    // up to −12 then across: fine; up to −5 (above the area) from −50: refused at step 0
    expect(
      stepsViolation(
        [-100, -100, -50],
        [{ to: [-100, -100, -12] }, { to: [-50, -50, -12] }],
        limits,
        't',
        'it',
      ),
    ).toBeUndefined()
    const r = stepsViolation([-100, -100, -50], [{ to: [-100, -100, -5] }], limits, 't', 'Go to')
    expect(r).toBeDefined()
    const e = expectErrCode(r!, 'run.travel')
    expect(e.message).toContain('Z would leave the work area')
    expect(e.toJSON().frames[0]?.data).toMatchObject({ step: 0, workArea: true })
  })

  it('suggests a $13n line from the switch to the far mark, both ways', () => {
    const env = { travel: TRAVEL, homingMask: 0 }
    // homing to +: the far side is min; 790 from the switch at 0, travel 800: lower
    expect(travelSuggestions(env, { x: { min: -790 } })).toEqual([
      { axis: 'x', setting: '$130', reach: 790, travel: 800, kind: 'lower', line: '$130=790.000' },
    ])
    // the near side does not count; under 0.5 mm is not worth it
    expect(travelSuggestions(env, { x: { max: -5 }, y: { min: -599.8 } })).toEqual([])
    // Y homes to − ($23 bit 1): its far side is max, measured from −600
    const front = { travel: TRAVEL, homingMask: 2 }
    expect(travelSuggestions(front, { y: { max: 10 } })[0]).toMatchObject({
      setting: '$131',
      reach: 610,
      kind: 'raise',
      line: '$131=610.000',
    })
  })

  it('sets, clears and guards marks', () => {
    let marks: WorkAreaMarks = {}
    expect(marksEmpty(marks)).toBe(true)
    marks = withMark(marks, 'x', 'min', -700)
    marks = withMark(marks, 'x', 'max', -3)
    expect(marks).toEqual({ x: { min: -700, max: -3 } })
    expect(markProblem(marks, 'x', 'min', -2)).toBe('crossed')
    expect(markProblem(marks, 'x', 'max', -701)).toBe('crossed')
    expect(markProblem(marks, 'x', 'max', -10)).toBeUndefined()
    marks = withMark(marks, 'x', 'min', undefined)
    expect(marks).toEqual({ x: { max: -3 } })
    expect(marksEmpty(withMark(marks, 'x', 'max', undefined))).toBe(true)
  })
})

describe('work area calibration (DF221)', () => {
  it('feeds: the lowest of 1000, half the max rate and $25 (at least 100); slow 60', () => {
    const a = { '120': 200, '121': 200, '122': 200 }
    expect(seekFeeds({ ...a, '110': 6000, '25': 500 }, 0)).toEqual({ fast: 500, slow: 60 })
    expect(seekFeeds({ ...a, '110': 1200, '25': 2000 }, 0)).toEqual({ fast: 600, slow: 60 })
    expect(seekFeeds({ ...a, '112': 5000 }, 2)).toEqual({ fast: 1000, slow: 60 })
    expect(seekFeeds({ '110': 5000, '25': 20 }, 0)).toEqual({ fast: 100, slow: 60 })
    expect(seekFeeds({ '111': 80 }, 1)).toEqual({ fast: 40, slow: 40 })
  })

  it('back-off: max(3 × pull-off, stopping distance v²/2a + latency + pull-off) (DF237)', () => {
    // stock GRBL: 500 mm/min, 10 mm/s²: 3.47 mm to stop + 0.83 mm late = 4.3 mm past
    expect(seekBackOffMm({ '120': 10 }, 0, 500, 1)).toBeCloseTo(1 + 3.472 + 0.833, 2)
    expect(seekBackOffMm({ '120': 10 }, 0, 500, 3)).toBe(9)
    // no $12n: the stock 10 mm/s²; a stiff machine: 3 × pull-off
    expect(seekBackOffMm({}, 1, 500, 1)).toBeCloseTo(5.31, 2)
    expect(seekBackOffMm({ '122': 500 }, 2, 500, 1)).toBe(3)
  })

  it('leash: v²/2a + 100 ms; the back-off covers it, a rapid keeps it within half its margin (DF1658)', () => {
    expect(seekLeashMm({ '120': 10 }, 0, 500)).toBeCloseTo(3.472 + 0.833, 2)
    // the fastest fast feed on a stiff and on a stock machine
    expect(seekLeashMm({ '120': 200 }, 0, 1000)).toBeCloseTo(0.694 + 1.667, 2)
    expect(seekLeashMm({}, 0, 1000)).toBeCloseTo(13.89 + 1.667, 2)
    const settings = { '110': 6000, '120': 200, '25': 500 }
    const rapid = seekRapidFeed(settings, 0, 40)
    expect(seekLeashMm(settings, 0, rapid)).toBeCloseTo(20, 6)
    for (const feed of [60, 500, 1000, rapid])
      expect(seekBackOffMm(settings, 0, feed, 1)).toBeGreaterThan(seekLeashMm(settings, 0, feed))
  })

  it('toward a far switch: at most 3 mm past it at the axis’s own $12n, at least 100 mm/min (DF1681)', () => {
    const s = { '110': 6000, '111': 6000, '120': 200, '121': 10, '25': 1000 }
    expect(seekFarFeed(s, 0)).toBeCloseTo(1200, 6)
    expect(seekFarFeed(s, 1)).toBeCloseTo(408.6, 1)
    for (const i of [0, 1])
      for (const feed of [seekFarFeed(s, i), seekFeeds(s, i).fast])
        expect(seekLeashMm(s, i, feed)).toBeLessThanOrEqual(3 + 1e-9)
    // the axis's own rate is the limit; no $11n: the fast feed
    expect(seekFarFeed({ ...s, '110': 900 }, 0)).toBe(900)
    expect(seekFarFeed({ '120': 200, '25': 500 }, 0)).toBe(500)
    // so slow to stop that 100 mm/min goes further: it stays at that, and the back-off covers it
    const slow = { ...s, '120': 0.3 }
    expect(seekFarFeed(slow, 0)).toBe(100)
    expect(seekLeashMm(slow, 0, 100)).toBeCloseTo(4.8, 1)
    expect(seekBackOffMm(slow, 0, 100, 1)).toBeGreaterThan(4.8)
    expect(seekLeashMm({ '120': 0.5 }, 0, 100)).toBeLessThan(3)
  })

  it('takes Z first, then X and Y', () => {
    expect(seekOrder(['y', 'x', 'z'])).toEqual(['z', 'x', 'y'])
    expect(seekOrder(['y'])).toEqual(['y'])
  })

  it('suggests the far marks and the $13n lines, skipping an axis that lost steps', () => {
    const x = seekAxisResult('x', 0.01, -782.3, 0.02)
    const y = seekAxisResult('y', 0.01, -590, 0.5)
    expect(x).toMatchObject({ travel: 782.31, lostSteps: false })
    expect(x.shift).toBeCloseTo(0.01)
    expect(y.lostSteps).toBe(true)
    expect(seekAxisResult('z', 0, -90, undefined, 9)).toMatchObject({ lostSteps: true, shift: 9 })
    // homing to +: the far side is min; Y's old mark stays, Z's too
    const current: WorkAreaMarks = { y: { min: -500 }, z: { min: -80 } }
    expect(seekMarks(current, [x, y], PLUS)).toEqual({
      x: { min: -782.3 },
      y: { min: -500 },
      z: { min: -80 },
    })
    // X homing to −: its far side is max
    expect(seekMarks({}, [seekAxisResult('x', -800.01, -10, -800)], X_MINUS)).toEqual({
      x: { max: -10 },
    })
    // the bound (the far touch less the margin) from the switch's travel end against $130
    const env = { travel: TRAVEL, homingMask: PLUS }
    expect(seekSuggestions(env, [x, y], 2)).toEqual([
      expect.objectContaining({ setting: '$130', kind: 'lower', line: '$130=780.300' }),
    ])
    expect(seekSuggestions(env, [seekAxisResult('x', 0, -803.3, 0)], 2)).toEqual([
      expect.objectContaining({ kind: 'raise', line: '$130=801.300' }),
    ])
    // within 0.5 mm of $130: no line
    expect(seekSuggestions(env, [seekAxisResult('x', 0, -802.2, 0)], 2)).toEqual([])
  })
})

describe('the seek rapids (DF267)', () => {
  it('margin max(10 mm, 10 % of the travel)', () => {
    expect(seekRapidMargin(50)).toBe(10)
    expect(seekRapidMargin(100)).toBe(10)
    expect(seekRapidMargin(400)).toBe(40)
  })

  it('expects the smaller travel, searches up to the larger', () => {
    expect(seekTravels(400, undefined)).toEqual({ expected: 400, search: 400 })
    expect(seekTravels(400, 300)).toEqual({ expected: 300, search: 400 })
    expect(seekTravels(303.3, 304.3)).toEqual({ expected: 303.3, search: 304.3 })
    expect(seekTravels(400, 0)).toEqual({ expected: 400, search: 400 })
  })

  it('a rapid whose stop (v²/2a + 0.1 s) takes at most half the margin, within $11n, at least the fast feed', () => {
    const stop = (feed: number, a: number) => {
      const v = feed / 60
      return (v * v) / (2 * a) + v * 0.1
    }
    // $110=6000, $120=200, margin 40: ≈ 4299 mm/min
    const f = seekRapidFeed({ '110': 6000, '120': 200, '25': 500 }, 0, 40)
    expect(stop(f, 200)).toBeCloseTo(20, 6)
    expect(f).toBeLessThan(6000)
    // a high acceleration: the max rate caps it
    expect(seekRapidFeed({ '110': 3000, '120': 2000, '25': 500 }, 0, 40)).toBe(3000)
    // stock GRBL acceleration, 5 mm to stop; a margin of nothing: never below the fast feed
    expect(seekRapidFeed({ '110': 6000, '120': 10, '25': 1000 }, 0, 10)).toBeCloseTo(543, 0)
    expect(seekRapidFeed({ '110': 6000, '120': 10, '25': 300 }, 0, 0)).toBe(300)
    // no $11n: no rapid, the fast feed
    expect(seekRapidFeed({ '120': 200, '25': 500 }, 0, 40)).toBe(500)
  })
})
