// SM-11: the path metrics (docs/architecture/stock-model.md#optimisation-metrics-sm-11).
import { describe, expect, it } from 'vitest'
import type { Move, Pass, Toolpath } from './model'
import { passesMetrics, pathMetrics, sumPathMetrics } from './metrics'

const line = (
  x: number,
  y: number,
  z = 0,
  role: 'cut' | 'link' = 'cut',
  engagement?: number,
): Move => ({
  kind: 'line',
  to: [x, y, z],
  feed: 600,
  role,
  ...(engagement === undefined ? {} : { engagement }),
})
const rapid = (
  x: number,
  y: number,
  z: number,
  role: 'approach' | 'retract' | 'traverse',
): Move => ({
  kind: 'rapid',
  to: [x, y, z],
  role,
})
const pass = (moves: Move[], extra: Partial<Pass> = {}): Pass => ({
  kind: 'rough',
  moves,
  ...extra,
})

describe('path metrics (SM-11)', () => {
  it('a square counts its three inner corners as sharp turns, per metre of feed', () => {
    const m = passesMetrics([
      pass([rapid(0, 0, 0, 'approach'), line(10, 0), line(10, 10), line(0, 10), line(0, 0)]),
    ])
    expect(m.feed).toBeCloseTo(40)
    expect(m.smoothness.turns).toBe(3)
    expect(m.smoothness.perMetre).toBeCloseTo(3 / 0.04)
    expect(m.smoothness.arcShare).toBe(0)
  })

  it('gentle turns (≤ 30°) and a tangent arc do not count; the arc share is its length', () => {
    // a line along +x, a quarter arc tangent to it (ccw about (10, 5)), a line along +y
    const m = passesMetrics([
      pass([
        rapid(0, 0, 0, 'approach'),
        line(10, 0),
        { kind: 'arc', to: [15, 5, 0], center: [10, 5], cw: false, feed: 600, role: 'cut' },
        line(15, 15),
        // 20° off +y
        line(15 + 10 * Math.sin(Math.PI / 9), 15 + 10 * Math.cos(Math.PI / 9)),
      ]),
    ])
    expect(m.smoothness.turns).toBe(0)
    const arc = (Math.PI / 2) * 5
    expect(m.arcFeed).toBeCloseTo(arc)
    expect(m.smoothness.arcShare).toBeCloseTo(arc / (10 + arc + 10 + 10))
  })

  it('a clockwise arc entered against its tangent is a sharp turn; a rapid breaks the chain', () => {
    const m = passesMetrics([
      pass([
        rapid(0, 0, 0, 'approach'),
        line(10, 0),
        // cw about (10, 5) from (10, 0): heads −x at the start (a 180° turn)
        { kind: 'arc', to: [5, 5, 0], center: [10, 5], cw: true, feed: 600, role: 'cut' },
        rapid(5, 5, 5, 'retract'),
        rapid(50, 5, 5, 'traverse'),
        rapid(50, 5, 0, 'approach'),
        line(50, 20),
      ]),
    ])
    expect(m.smoothness.turns).toBe(1)
    expect(m.continuity.retracts).toBe(1)
    expect(m.continuity.rapids).toBe(4)
    expect(m.traverse).toBeCloseTo(45)
    expect(m.continuity.stayDown).toBe(0)
  })

  it('the stay-down share is the links over links and traverses', () => {
    const m = passesMetrics([
      pass([
        rapid(0, 0, 0, 'approach'),
        line(10, 0),
        line(10, 30, 0, 'link'),
        line(20, 30),
        rapid(20, 30, 5, 'retract'),
        rapid(30, 30, 5, 'traverse'),
      ]),
    ])
    expect(m.continuity.stayDown).toBeCloseTo(30 / 40)
  })

  it('engagement: mean, p95, max by length against the pass limit', () => {
    const moves: Move[] = [rapid(0, 0, 0, 'approach')]
    // 90 mm at 40°, 10 mm at 70° (over a 60° limit)
    for (let k = 1; k <= 9; k++) moves.push(line(10 * k, 0, 0, 'cut', 40))
    moves.push(line(100, 0, 0, 'cut', 70))
    const m = passesMetrics([pass(moves, { engagement: { limit: 60, max: 70, p95: 70 } })])
    expect(m.engagement).not.toBeNull()
    expect(m.engagement!.limit).toBe(60)
    expect(m.engagement!.mean).toBeCloseTo(43)
    expect(m.engagement!.max).toBe(70)
    expect(m.engagement!.p95).toBe(70)
    expect(m.engagement!.over).toBeCloseTo(0.1)
    // no measured moves: none
    expect(passesMetrics([pass([rapid(0, 0, 0, 'approach'), line(5, 0)])]).engagement).toBeNull()
  })

  it('memoised per toolpath; the plan sums', () => {
    const tp: Toolpath = {
      planOperationId: 'a',
      tool: 't',
      spindleSpeed: 1000,
      passes: [pass([rapid(0, 0, 0, 'approach'), line(10, 0), line(10, 10)])],
      stats: {
        cutLength: 20,
        rapidLength: 0,
        estimatedSeconds: 2,
        byClass: {
          cutting: { length: 20, seconds: 2 },
          entry: { length: 0, seconds: 0 },
          nonCutting: { length: 0, seconds: 0 },
        },
      },
    }
    expect(pathMetrics(tp)).toBe(pathMetrics(tp))
    const sum = sumPathMetrics([pathMetrics(tp), pathMetrics(tp)])
    expect(sum.feed).toBeCloseTo(40)
    expect(sum.smoothness.turns).toBe(2)
    expect(sum.smoothness.perMetre).toBeCloseTo(50)
  })
})
