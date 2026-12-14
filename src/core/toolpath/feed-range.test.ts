// The feed factors a generated toolpath really uses (hardening DF403).
// Spec: docs/architecture/feeds-speeds.md#factor-range-in-the-feeds-tab-hardening-df403
import { describe, expect, it } from 'vitest'
import { feedRange } from './feed-range'
import type { FeedRole, Move, Pass, Toolpath } from './model'
import { toolpathStats } from './stats'

const line = (x: number, feed: number, role: FeedRole = 'cut', z = -1): Move => ({
  kind: 'line',
  to: [x, 0, z],
  feed,
  role,
})
const start: Move = { kind: 'rapid', to: [0, 0, -1], role: 'traverse' }
const path = (...passes: Pass[]): Toolpath => ({
  planOperationId: 'op',
  tool: 't',
  spindleSpeed: 18000,
  passes,
  stats: toolpathStats(passes),
})

describe('feedRange (DF403)', () => {
  it('the lowest and highest factor and the share of the length fed faster', () => {
    const tp = path({
      kind: 'rough',
      passId: 'clear',
      moves: [start, line(60, 1000), line(90, 1500), line(100, 600)],
    })
    expect(feedRange(tp, 'clear', 1000)).toEqual({ min: 0.6, max: 1.5, raised: 0.3 })
  })

  it('measures an arc along its curve', () => {
    const half: Move = {
      kind: 'arc',
      to: [20, 0, -1],
      center: [10, 0],
      cw: true,
      feed: 1200,
      role: 'cut',
    }
    const tp = path({
      kind: 'rough',
      passId: 'clear',
      moves: [start, half, line(20 + 10 * Math.PI, 1000)],
    })
    expect(feedRange(tp, 'clear', 1000)!.raised).toBeCloseTo(0.5, 9)
  })

  it('leaves out moves with feeds of their own: entries, leads, links, tab lifts', () => {
    const tp = path({
      kind: 'rough',
      passId: 'clear',
      moves: [
        start,
        line(5, 200, 'ramp', -2),
        line(10, 300, 'leadIn', -2),
        line(40, 1000, 'cut', -2),
        line(41, 250, 'cut', -1),
        line(50, 4000, 'link', -1),
      ],
    })
    expect(feedRange(tp, 'clear', 1000)).toEqual({ min: 1, max: 1, raised: 0 })
  })

  it('counts only the asked pass; an untagged one follows the pass before it', () => {
    const tp = path(
      { kind: 'rough', passId: 'clear', moves: [start, line(10, 1000)] },
      { kind: 'rough', moves: [line(20, 1250)] },
      { kind: 'finish', passId: 'walls', moves: [line(30, 3000)] },
    )
    expect(feedRange(tp, 'clear', 1000)).toEqual({ min: 1, max: 1.25, raised: 0.5 })
    expect(feedRange(tp, 'floor', 1000)).toBeUndefined()
    expect(feedRange(tp, 'clear', 0)).toBeUndefined()
  })

  it('float noise on the rated feed is × 1', () => {
    const tp = path({ kind: 'rough', passId: 'clear', moves: [start, line(10, 1000.0001)] })
    expect(feedRange(tp, 'clear', 1000)).toEqual({ min: 1, max: 1, raised: 0 })
  })
})
