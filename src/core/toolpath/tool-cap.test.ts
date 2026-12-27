// Spec: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860 (3. Toolpath): every fed
// move at most the tool's max feed, plunges and drill cycles at most its max plunge rate.
import { describe, expect, it } from 'vitest'
import type { Move, Toolpath } from './model'
import { toolpathStats } from './stats'
import { capToolFeeds, moveCap } from './tool-cap'

const moves: Move[] = [
  { kind: 'rapid', to: [0, 0, 5], role: 'approach' },
  { kind: 'line', to: [0, 0, -2], feed: 400, role: 'plunge' },
  { kind: 'line', to: [20, 0, -2], feed: 750, role: 'cut' },
  { kind: 'arc', to: [20, 10, -2], center: [20, 5], cw: true, feed: 600, role: 'cut' },
  // straight down without the plunge role (a re-entry)
  { kind: 'line', to: [20, 10, -4], feed: 700, role: 'link' },
  // a ramp: down along X, a cutting feed
  { kind: 'line', to: [30, 10, -5], feed: 520, role: 'ramp' },
  { kind: 'rapid', to: [30, 10, 5], role: 'retract' },
  { kind: 'drill', at: [40, 10], top: 0, bottom: -5, cycle: 'simple', retract: 5, feed: 300 },
]
const tp = (ms: readonly Move[]): Toolpath => {
  const passes = [{ kind: 'rough' as const, moves: ms }]
  return {
    planOperationId: 'op',
    tool: 't',
    spindleSpeed: 18000,
    passes,
    stats: toolpathStats(passes),
  }
}
const feeds = (t: Toolpath) =>
  t.passes.flatMap((p) => p.moves.map((m) => ('feed' in m ? m.feed : null)))

describe('capToolFeeds (DF860)', () => {
  it('holds every fed move at the feed cap, plunges and drill cycles at the plunge cap', () => {
    const out = capToolFeeds(tp(moves), { feed: 500, plunge: 150 })
    expect(feeds(out)).toEqual([null, 150, 500, 500, 150, 500, null, 150])
    // the time follows the slower feeds
    expect(out.stats.estimatedSeconds).toBeGreaterThan(tp(moves).stats.estimatedSeconds)
  })

  it('a plunge cap alone is at most the feed; the feed cap holds plunges too', () => {
    expect(feeds(capToolFeeds(tp(moves), { feed: 350 }))).toEqual([
      null,
      350,
      350,
      350,
      350,
      350,
      null,
      300,
    ])
    expect(moveCap(moves[1]!, [0, 0, 5], { plunge: 900, feed: 200 })).toBe(200)
  })

  it('a rise and a link run at the machine’s Z rate at most; a falling and a level cut keep their feed (SL11)', () => {
    const slope: Move[] = [
      { kind: 'line', to: [0, 0, -4], feed: 400, role: 'plunge' },
      { kind: 'line', to: [3, 0, 0], feed: 2000, role: 'cut' },
      { kind: 'line', to: [6, 0, -4], feed: 2000, role: 'cut' },
      { kind: 'line', to: [9, 0, -4], feed: 2000, role: 'cut' },
      // half a circle of radius 5, up by π · 5
      {
        kind: 'arc',
        to: [9, 10, -4 + Math.PI * 5],
        center: [9, 5],
        cw: false,
        feed: 2000,
        role: 'cut',
      },
      // a link down at 45°
      { kind: 'line', to: [19, 10, -14 + Math.PI * 5], feed: 5000, role: 'link' },
    ]
    const out = feeds(capToolFeeds(tp(slope), {}, [5000, 5000, 800]))
    // 4 up on a way of 5; 45° up
    const want = [400, 1000, 2000, 2000, 800 * Math.SQRT2, 800 * Math.SQRT2]
    want.forEach((f, i) => expect(out[i]).toBeCloseTo(f, 6))
    const t = tp(slope)
    expect(capToolFeeds(t, {}, [5000, 5000, 4000])).toBe(t)
  })

  it('returns the same toolpath without caps or with nothing above them', () => {
    const t = tp(moves)
    expect(capToolFeeds(t, {})).toBe(t)
    expect(capToolFeeds(t, { feed: 5000, plunge: 1000 })).toBe(t)
  })
})
