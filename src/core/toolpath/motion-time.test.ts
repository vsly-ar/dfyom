/**
 * Planner-based time estimate (hardening DF220 A7): closed-form trapezoids and corners, the
 * 15-block look-ahead, the virtual machine's time on a program without unknown moves, and the
 * stats' classes. Doc: docs/modes/plan-v0.1.md#time-estimate
 */
import { describe, expect, it } from 'vitest'
import { Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { plannerTime } from '../post/grbl/planner-time.fixture'
import { testMachine } from '../post/post.fixture'
import type { Pass, Vec3 } from './model'
import {
  ASSUMED_ACCELERATION,
  machinePlanner,
  PlannerTimer,
  rapidPathSeconds,
  type PlannerSettings,
} from './motion-time'
import { toolpathStats } from './stats'

const RATES: Vec3 = [5000, 5000, 1000]
const SETTINGS: PlannerSettings = {
  acceleration: [400, 400, 200],
  junctionDeviation: 0.01,
  arcTolerance: 0.002,
}

const timed = (add: (t: PlannerTimer) => void): number => {
  const t = new PlannerTimer(RATES, SETTINGS)
  add(t)
  t.stop()
  return t.total
}

describe('PlannerTimer', () => {
  it('times one block from rest to rest as a trapezoid or a triangle', () => {
    // 100 mm at 3000 mm/min (50 mm/s), 400 mm/s²: cruise L/v plus v/a for the two ramps
    expect(timed((t) => t.line([0, 0, 0], [100, 0, 0], 3000))).toBeCloseTo(100 / 50 + 50 / 400, 9)
    // 1 mm never reaches 50 mm/s: 2√(L/a)
    expect(timed((t) => t.line([0, 0, 0], [1, 0, 0], 3000))).toBeCloseTo(2 * Math.sqrt(1 / 400), 9)
    // a rapid along Z at its own rate and acceleration (1000 mm/min, 200 mm/s²)
    const v = 1000 / 60
    expect(timed((t) => t.line([0, 0, 0], [0, 0, -10], undefined))).toBeCloseTo(10 / v + v / 200, 9)
    // a diagonal rapid is limited by both axes along the move
    const d = timed((t) => t.line([0, 0, 0], [100, 100, 0], undefined))
    expect(d).toBeCloseTo(
      (Math.SQRT2 * 100) / ((5000 / 60) * Math.SQRT2) +
        ((5000 / 60) * Math.SQRT2) / (400 * Math.SQRT2),
      9,
    )
  })

  it('runs through a straight junction and slows at a corner by the junction deviation', () => {
    const one = timed((t) => t.line([0, 0, 0], [100, 0, 0], 3000))
    const two = timed((t) => {
      t.line([0, 0, 0], [50, 0, 0], 3000)
      t.line([50, 0, 0], [100, 0, 0], 3000)
    })
    expect(two).toBeCloseTo(one, 9)
    // 90°: v² = a·δ·sin(θ/2)/(1 − sin(θ/2)), a limited along the junction (400 mm/s² per axis)
    const s = Math.sin(Math.PI / 4)
    const a = 400 * Math.SQRT2
    const vc = Math.sqrt((a * 0.01 * s) / (1 - s))
    const leg = 50 / 50 + (50 - vc) ** 2 / (2 * 400 * 50) + 50 / 800 // cruise, the dip, the start/stop ramp
    const corner = timed((t) => {
      t.line([0, 0, 0], [50, 0, 0], 3000)
      t.line([50, 0, 0], [50, 50, 0], 3000)
    })
    expect(corner).toBeCloseTo(2 * leg, 6)
    expect(corner).toBeGreaterThan(one)
  })

  it('looks ahead 15 blocks only: short chords at a high feed cannot reach it', () => {
    // 200 blocks of 0.05 mm along X at 6000 mm/min: each must stop within the 14 blocks behind it
    // (0.7 mm), so it runs at ≈ √(2·400·0.7) ≈ 24 mm/s instead of 100
    const chords = timed((t) => {
      for (let k = 0; k < 200; k++) t.line([k * 0.05, 0, 0], [(k + 1) * 0.05, 0, 0], 6000)
    })
    const whole = timed((t) => t.line([0, 0, 0], [10, 0, 0], 6000))
    expect(chords).toBeGreaterThan(10 / Math.sqrt(2 * 400 * 0.75))
    expect(chords).toBeLessThan(10 / Math.sqrt(2 * 400 * 0.7) + 0.1)
    expect(whole).toBeLessThan(chords * 0.7)
  })

  it('counts each block in its tag and empties at stop', () => {
    const t = new PlannerTimer(RATES, SETTINGS, 2)
    t.line([0, 0, 0], [100, 0, 0], 3000, 0)
    t.line([100, 0, 0], [100, 100, 0], 3000, 1)
    t.stop()
    const [a, b] = t.seconds
    expect(a! + b!).toBeCloseTo(t.total, 12)
    // the stop: the next block starts from rest (a fresh timer gives the same)
    t.line([100, 100, 0], [0, 100, 0], 3000, 1)
    t.stop()
    expect(t.total - a! - b!).toBeCloseTo(
      timed((u) => u.line([0, 0, 0], [100, 0, 0], 3000)),
      9,
    )
  })

  it('cuts an arc into the chords GRBL does: a full circle takes its circumference', () => {
    // r 20 at 600 mm/min: the chords are short and nearly straight, the circle ≈ 2πr / v
    const circle = timed((t) => t.arc([20, 0, 0], [20, 0, 0], [0, 0], false, 600))
    expect(circle).toBeGreaterThan((2 * Math.PI * 20) / 10)
    expect(circle).toBeLessThan((2 * Math.PI * 20) / 10 + 0.1)
    // a helix: the same circle 2 mm down takes the helix's length
    const helix = timed((t) => t.arc([20, 0, 0], [20, 0, -2], [0, 0], true, 600))
    expect(helix).toBeCloseTo((circle * Math.hypot(2 * Math.PI * 20, 2)) / (2 * Math.PI * 20), 2)
  })

  it('takes the machine copy settings, or the assumed acceleration without them (M11)', () => {
    expect(machinePlanner(testMachine())).toEqual(SETTINGS)
    expect(machinePlanner(testMachine({ acceleration: undefined }))).toEqual({
      ...SETTINGS,
      acceleration: ASSUMED_ACCELERATION,
    })
    // DF1051: the planner blocks and RX size the controller's [OPT:] reported
    const built = testMachine().with({ controllerBuild: Some({ blocks: 35, rxBytes: 254 }) })
    expect(machinePlanner(expectOk(built))).toEqual({
      ...SETTINGS,
      blocks: 35,
      rxBytes: 254,
    })
  })

  it('DF1051: plans with the controller’s blocks: more look-ahead, never slower', () => {
    // 1 mm lines at 4000 mm/min: 15 blocks hold √(2·400·14) ≈ 106 mm/s > 67, 4 blocks do not
    const run = (blocks?: number) => {
      const t = new PlannerTimer(RATES, {
        ...SETTINGS,
        ...(blocks === undefined ? {} : { blocks }),
      })
      for (let i = 0; i < 200; i++) t.line([i * 0.2, 0, 0], [(i + 1) * 0.2, 0, 0], 4000)
      t.stop()
      return t.total
    }
    expect(run(4)).toBeGreaterThan(run())
    expect(run(35)).toBeLessThan(run())
    expect(run(15)).toBe(run())
  })

  it('times a rapid path from rest to rest, or at the max rates without settings', () => {
    const path: Vec3[] = [
      [0, 0, 0],
      [0, 0, 10],
      [50, 0, 10],
    ]
    expect(rapidPathSeconds(path, undefined, SETTINGS)).toBe(0)
    expect(rapidPathSeconds(path, RATES)).toBeCloseTo((10 / 1000 + 50 / 5000) * 60, 9)
    expect(rapidPathSeconds(path, RATES, SETTINGS)).toBeGreaterThan(rapidPathSeconds(path, RATES))
  })
})

describe('against the virtual machine', () => {
  it('matches the emulator on a program it can time whole (corners, arcs, chords, rapids)', async () => {
    const lines = ['G21 G90 G94 G17', 'G0 Z5', 'X10 Y10', 'G1 Z-1 F300', 'X60 F2400']
    for (let k = 0; k < 40; k++) lines.push(`X${(60 + k * 0.1).toFixed(2)} Y${10 + (k % 2) * 0.05}`) // short zigzag chords
    lines.push(
      'X70 Y10',
      'G2 X70 Y30 I0 J10 F1800',
      'G3 X70 Y50 I0 J10',
      'G1 X10 Y50',
      'Y10',
      'G2 X10 Y10 I5 J0 Z-2',
    )
    lines.push('G0 Z5', 'X0 Y0', 'G4 P0.5', 'G0 X30 Y5', 'G1 Z-1 F300', 'X40 Y15 F2000', 'G0 Z5')
    const t = await plannerTime(lines, testMachine())
    // no G53: the replay times every move, from the work zero where the virtual machine starts
    // the run summary counts time to the 5 Hz status poll that sees the end: 0.2 s steps
    expect(t.plannerSeconds - (t.modelSeconds ?? 0)).toBeGreaterThanOrEqual(-1e-9)
    expect(t.plannerSeconds - (t.modelSeconds ?? 0)).toBeLessThanOrEqual(0.2 + 1e-9)
  })
})

describe('toolpathStats with the planner', () => {
  const passes: Pass[] = [
    {
      kind: 'rough',
      moves: [
        { kind: 'rapid', to: [0, 0, 5], role: 'traverse' },
        { kind: 'rapid', to: [0, 0, 1], role: 'approach' },
        { kind: 'line', to: [0, 0, -1], feed: 300, role: 'plunge' },
        { kind: 'line', to: [40, 0, -1], feed: 1200, role: 'cut' },
        { kind: 'arc', to: [40, 20, -1], center: [40, 10], cw: false, feed: 1200, role: 'cut' },
        { kind: 'line', to: [0, 20, -1], feed: 1200, role: 'cut' },
        { kind: 'rapid', to: [0, 20, 5], role: 'retract' },
      ],
    },
  ]

  it('adds the classes up to the total and only adds time to the formula without acceleration', () => {
    const flat = toolpathStats(passes, RATES)
    const s = toolpathStats(passes, RATES, SETTINGS)
    const sum = s.byClass.cutting.seconds + s.byClass.entry.seconds + s.byClass.nonCutting.seconds
    expect(sum).toBeCloseTo(s.estimatedSeconds, 12)
    expect(s.estimatedSeconds).toBeGreaterThan(flat.estimatedSeconds)
    for (const k of ['cutting', 'entry', 'nonCutting'] as const) {
      expect(s.byClass[k].seconds).toBeGreaterThan(flat.byClass[k].seconds)
      expect(s.byClass[k].length).toBe(flat.byClass[k].length)
    }
    expect(s.cutLength).toBe(flat.cutLength)
    // no rates: no planner, as before
    expect(toolpathStats(passes, undefined, SETTINGS)).toEqual(toolpathStats(passes))
  })
})
