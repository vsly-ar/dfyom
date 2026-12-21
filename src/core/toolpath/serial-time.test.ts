/**
 * Hardening DF1043: the serial byte-rate limit of the time model. Lines streamed by character
 * counting at 115200 baud; a block cannot start before its line has arrived.
 * Doc: docs/architecture/grbl.md#serial-throughput-df1043
 */
import { describe, expect, it } from 'vitest'
import { formatNumber } from '../post/grbl/format'
import { programTimeline } from '../run/operations'
import type { Pass, Vec3 } from './model'
import {
  DEFAULT_SERIAL,
  LineBytes,
  numberChars,
  PlannerTimer,
  serialLink,
  type PlannerSettings,
  type SerialLink,
} from './motion-time'
import { toolpathStats } from './stats'

const RATES: Vec3 = [5000, 5000, 1000]
const SETTINGS: PlannerSettings = {
  acceleration: [400, 400, 200],
  junctionDeviation: 0.01,
  arcTolerance: 0.002,
}

/** `n` collinear lines of `step` mm along X at `feed`, each `bytes` long on the wire. */
function straight(
  n: number,
  step: number,
  feed: number,
  bytes: number,
  serial: SerialLink | undefined = DEFAULT_SERIAL,
): PlannerTimer {
  const t = new PlannerTimer(RATES, SETTINGS, 1, serial)
  for (let i = 0; i < n; i++) {
    t.send(bytes)
    t.line([i * step, 0, 0], [(i + 1) * step, 0, 0], feed)
  }
  t.stop()
  return t
}

describe('PlannerTimer over a serial link', () => {
  it('does not starve long lines at a low feed (only the first line’s arrival)', () => {
    const t = straight(100, 10, 1000, 20)
    expect(t.totalStarved).toBeCloseTo(20 / DEFAULT_SERIAL.bytesPerSecond, 9)
    // the motion time is the planner's alone
    expect(t.total).toBeCloseTo(straight(100, 10, 1000, 20, undefined).total, 12)
  })

  it('runs short lines at a high feed no faster than their bytes arrive', () => {
    // 0.02 mm lines: the 15-block look-ahead allows √(2·400·14·0.02) ≈ 15 mm/s, 750 lines/s;
    // 24-byte lines arrive at 480/s
    const t = straight(10_000, 0.02, 3000, 24)
    const wire = (10_000 * 24) / DEFAULT_SERIAL.bytesPerSecond
    expect(t.total).toBeLessThan(wire)
    expect(t.total + t.totalStarved).toBeGreaterThan(wire)
    expect(t.total + t.totalStarved).toBeLessThan(wire * 1.01)
    // the same lines at 500 mm/min (417 lines/s) keep up
    expect(straight(10_000, 0.02, 500, 24).totalStarved).toBeLessThan(0.01)
  })

  it('does not starve 0.07 mm lines at any feed: the look-ahead holds them below the link', () => {
    // √(2·400·14·0.07) ≈ 28 mm/s: 400 lines/s, under the 480 a 24-byte line allows
    expect(straight(10_000, 0.07, 6000, 24).totalStarved).toBeLessThan(0.01)
  })

  it("DF1051: toolpathStats times the wait with the planner's RX size (serialLink)", () => {
    expect(serialLink(undefined)).toBe(DEFAULT_SERIAL)
    expect(serialLink(SETTINGS)).toBe(DEFAULT_SERIAL)
    expect(serialLink({ ...SETTINGS, rxBytes: 254 })).toEqual({ ...DEFAULT_SERIAL, rxBytes: 254 })
  })

  it('starves less with a faster link or a larger RX buffer, never more', () => {
    const base = straight(2000, 0.02, 4000, 30).totalStarved
    const fast = straight(2000, 0.02, 4000, 30, { bytesPerSecond: 25_000, rxBytes: 128 })
    const big = straight(2000, 0.02, 4000, 30, { bytesPerSecond: 11_520, rxBytes: 1024 })
    expect(base).toBeGreaterThan(1)
    expect(fast.totalStarved).toBeLessThan(base)
    expect(big.totalStarved).toBeLessThanOrEqual(base + 1e-9)
    expect(
      straight(2000, 0.02, 4000, 30, { bytesPerSecond: 1e12, rxBytes: 128 }).totalStarved,
    ).toBeLessThan(1e-6)
  })

  it('reads ahead while long blocks run: a burst of short lines after them is fed from the buffers', () => {
    // 20 slow 10 mm blocks (1 s each) fill the planner and the RX buffer; then 19 short lines
    // (15 blocks + 4 lines of 30 bytes in RX were already there) start without waiting
    const t = new PlannerTimer(RATES, SETTINGS, 2, DEFAULT_SERIAL)
    let x = 0
    for (let i = 0; i < 20; i++) {
      t.send(30)
      t.line([x, 0, 0], [x + 10, 0, 0], 600, 0)
      x += 10
    }
    for (let i = 0; i < 19; i++) {
      t.send(30)
      t.line([x, 0, 0], [x + 0.05, 0, 0], 3000, 1)
      x += 0.05
    }
    t.stop()
    expect(t.starved[1]).toBe(0)
  })

  it('takes the bytes of lines without moves and puts each wait on its block’s tag', () => {
    const t = new PlannerTimer(RATES, SETTINGS, 2, DEFAULT_SERIAL)
    t.send(DEFAULT_SERIAL.bytesPerSecond) // a second of comments before the first move
    t.send(20)
    t.line([0, 0, 0], [10, 0, 0], 600, 1)
    t.stop()
    expect(t.starved[0]).toBe(0)
    expect(t.starved[1]).toBeCloseTo(1 + 20 / DEFAULT_SERIAL.bytesPerSecond, 9)
  })
})

describe('LineBytes', () => {
  it('counts a number’s characters as the post writes it', () => {
    for (const v of [0, 1, -1, 0.5, 0.05, -0.0004, 0.0005, 12.3456, 99.9996, 100, 1234.5, -0.1])
      for (const d of [1, 3]) expect(numberChars(v, d), `${v} ${d}`).toBe(formatNumber(v, d).length)
  })

  it('counts the bytes of the post’s lines (modal motion word, changed axes, F when it changes)', () => {
    const b = new LineBytes()
    // the first line writes every word: "G1 X50.7 Y22.3 Z-1 F4572"
    expect(b.move([50.7, 22.3, -1], 4572)).toBe('G1 X50.7 Y22.3 Z-1 F4572'.length + 1)
    expect(b.move([50.7, 24, -1], 4572)).toBe('Y24'.length + 1)
    expect(b.move([45.534, 24, -1], 5000)).toBe('X45.534 F5000'.length + 1)
    const arc = { from: [45.534, 24, -1] as Vec3, center: [45.534, 22], cw: false }
    expect(b.move([43.534, 22, -1], 1524, arc)).toBe('G3 X43.534 Y22 I0 J-2 F1524'.length + 1)
    expect(b.move([43.534, 22, 5], undefined)).toBe('G0 Z5'.length + 1)
  })
})

describe('toolpathStats and the program timeline with the serial link', () => {
  const zigzag = (n: number, step: number, feed: number): Pass => ({
    kind: 'rough',
    moves: [
      { kind: 'rapid', to: [0, 0, 5], role: 'traverse' },
      { kind: 'line', to: [0, 0, -1], feed: 300, role: 'plunge' },
      ...Array.from({ length: n }, (_, i) => ({
        kind: 'line' as const,
        to: [(i + 1) * step, i % 2 === 0 ? 0.001 : 0, -1] as Vec3,
        feed,
        role: 'cut' as const,
      })),
    ],
  })

  // 0.005 mm lines of about 14 bytes: the look-ahead allows ≈ 1500 lines/s, the link ≈ 820
  it('reports the waits beside the estimate, only with the planner', () => {
    const slow = toolpathStats([zigzag(2000, 0.005, 150)], RATES, SETTINGS)
    const fast = toolpathStats([zigzag(2000, 0.005, 4000)], RATES, SETTINGS)
    expect(slow.starvedSeconds).toBeLessThan(0.05)
    expect(fast.starvedSeconds).toBeGreaterThan(0.5)
    // the estimate itself is the planner's, as before
    expect(fast.estimatedSeconds).toBeCloseTo(
      fast.byClass.cutting.seconds + fast.byClass.entry.seconds + fast.byClass.nonCutting.seconds,
      9,
    )
    expect(toolpathStats([zigzag(10, 0.1, 4000)], RATES)).not.toHaveProperty('starvedSeconds')
  })

  it("DF1051: times the wait with the controller's RX size; its blocks run the lines sooner", () => {
    const passes = [zigzag(2000, 0.005, 4000)]
    const base = toolpathStats(passes, RATES, SETTINGS)
    const wait = base.starvedSeconds ?? 0
    expect(wait).toBeGreaterThan(0.5)
    // a 254-byte buffer: the same motion, no more waiting
    const rx = toolpathStats(passes, RATES, { ...SETTINGS, rxBytes: 254 })
    expect(rx.estimatedSeconds).toBeCloseTo(base.estimatedSeconds, 9)
    expect(rx.starvedSeconds).toBeLessThanOrEqual(wait + 1e-9)
    // 35 blocks plan faster, so the lines wait longer for the link; motion and wait together no
    // longer than before
    const big = toolpathStats(passes, RATES, { ...SETTINGS, blocks: 35, rxBytes: 254 })
    expect(big.estimatedSeconds).toBeLessThan(base.estimatedSeconds)
    expect(big.estimatedSeconds + (big.starvedSeconds ?? 0)).toBeLessThanOrEqual(
      base.estimatedSeconds + wait + 1e-9,
    )
    // an explicit link still wins over the planner's
    const given = toolpathStats(
      [zigzag(2000, 0.005, 4000)],
      RATES,
      { ...SETTINGS, rxBytes: 254 },
      DEFAULT_SERIAL,
    )
    expect(given.starvedSeconds).toBeCloseTo(wait, 9)
  })

  it('times a program’s text with its own bytes: each line’s time includes its wait', () => {
    const lines = ['G21 G90', 'G0 Z5', 'G1 Z-1 F300', 'F4000']
    for (let i = 1; i <= 2000; i++)
      lines.push(`X${(i * 0.005).toFixed(3)} Y${i % 2 === 0 ? 0 : 0.001}`)
    const timing = { maxRate: RATES, planner: SETTINGS }
    const plain = programTimeline(lines, timing)
    const streamed = programTimeline(lines, { ...timing, serial: DEFAULT_SERIAL })
    const end = (t: Float64Array) => t[t.length - 1]!
    const bytes = lines.slice(4).reduce((a, l) => a + l.length + 1, 0)
    expect(end(streamed)).toBeGreaterThan(end(plain) + 0.5)
    // the cutting lines take their bytes' time on the wire, less what the RX buffer and the
    // planner read ahead during the plunge (128 bytes and 15 lines of 14)
    const cutting = end(streamed) - streamed[3]!
    expect(cutting).toBeGreaterThan((bytes - 128 - 15 * 14) / DEFAULT_SERIAL.bytesPerSecond)
    expect(cutting).toBeLessThan((bytes / DEFAULT_SERIAL.bytesPerSecond) * 1.02)
  })
})
