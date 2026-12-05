// The motion tap: the virtual machine's executed segments against its trace (hardening DF227 SM2).
// Spec: docs/modes/run-simulation.md#tests, docs/architecture/grbl.md#motion-tap-df227-sm2
import { describe, expect, it } from 'vitest'
import { bytes, emulator, outLines, send, settle } from '../emulator.fixture'
import type { EmulatorOptions } from './emulator'
import type { MotionSegment } from './motion-tap'
import type { Vec3 } from './planner'

function tapped(options: EmulatorOptions = {}) {
  const segments: MotionSegment[] = []
  const emu = emulator({ ...options, motionTap: (s) => segments.push(s) })
  emu.readOutput()
  return { emu, segments }
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** Distance from `p` to the segment a–b. */
function toSegment(p: Vec3, a: Vec3, b: Vec3): number {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const len2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2
  const t =
    len2 === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / len2),
        )
  return dist(p, [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t])
}

/** Each segment starts where the previous ended, and time runs forward. */
function expectChained(segments: readonly MotionSegment[], start: Vec3) {
  let at = start
  let t = -Infinity
  for (const s of segments) {
    expect(dist(s.from, at)).toBeLessThan(1e-9)
    expect(s.t1).toBeGreaterThanOrEqual(s.t0)
    expect(s.t0).toBeGreaterThanOrEqual(t)
    at = s.to
    t = s.t1
  }
  return at
}

/** Every position the trace sampled lies on the tapped path (the trace is the executed truth). */
function expectTraceOnPath(samples: readonly { mpos: Vec3 }[], segments: readonly MotionSegment[]) {
  for (const { mpos } of samples) {
    const near = Math.min(...segments.map((s) => toSegment(mpos, s.from, s.to)))
    expect(near).toBeLessThan(1e-6)
  }
}

describe('motion tap: program moves (DF227 SM2)', () => {
  it('G0 and G1 blocks become chained segments, rapids flagged, ending where the machine stands', () => {
    const { emu, segments } = tapped()
    send(emu, 'G0 X10 Y5\nG1 X20 F600\nG1 Y15 Z-2\nG0 Z5\n')
    settle(emu)
    expect(segments.map((s) => [s.kind, s.rapid, s.partial])).toEqual([
      ['rapid', true, false],
      ['feed', false, false],
      ['feed', false, false],
      ['rapid', true, false],
    ])
    const end = expectChained(segments, [0, 0, 0])
    expect(end).toEqual([20, 15, 5])
    expect(emu.status().mpos).toEqual(end)
    expectTraceOnPath(emu.trace.samples, segments)
    // the times are the executed ones: each block's end is its trace line's end
    const ends = emu.trace.lines.slice(0, 4).map((l) => l.endedAt)
    expect(segments.map((s) => s.t1)).toEqual(ends)
  })

  it('G2/G3 arcs arrive as $12 chords on the circle (a helix in Z)', () => {
    const { emu, segments } = tapped()
    send(emu, 'G1 X10 F3000\nG2 X20 Y0 Z-1 I5 J0 F1200\nG3 X10 Y0 I-5 J0\n')
    settle(emu)
    const arcs = segments.slice(1)
    expect(arcs.length).toBeGreaterThan(40)
    for (const s of arcs) {
      expect(s.kind).toBe('feed')
      expect(Math.hypot(s.to[0] - 15, s.to[1])).toBeCloseTo(5, 6)
      // the chord's sagitta is about $12 = 0.002 mm (GRBL's chord count rounds its estimate down)
      const mid: Vec3 = [(s.from[0] + s.to[0]) / 2, (s.from[1] + s.to[1]) / 2, 0]
      expect(5 - Math.hypot(mid[0] - 15, mid[1])).toBeLessThan(0.0025)
    }
    // G2 (clockwise) from X10 to X20 goes over the top, and G3 (counter-clockwise) back over it
    const g2 = arcs.filter((s) => s.to[2] < 0 && s.t1 <= emu.trace.lines[1]!.endedAt!)
    const g3 = arcs.filter((s) => s.t0 >= emu.trace.lines[1]!.endedAt!)
    for (const half of [g2, g3]) {
      expect(half.length).toBeGreaterThan(20)
      expect(Math.min(...half.map((s) => s.to[1]))).toBeGreaterThanOrEqual(0)
      expect(Math.max(...half.map((s) => s.to[1]))).toBeCloseTo(5, 2)
    }
    expect(expectChained(segments, [0, 0, 0])).toEqual([10, 0, -1])
    expectTraceOnPath(emu.trace.samples, segments)
  })

  it('a feed override changes the time, not the path', () => {
    const run = (overrides: string) => {
      const { emu, segments } = tapped()
      if (overrides !== '') emu.receive(bytes(overrides))
      send(emu, 'G1 X50 F1200\n')
      settle(emu)
      return segments
    }
    const normal = run('')
    const slow = run('\x92\x92\x92\x92\x92') // 50 %
    expect(slow.map((s) => [s.from, s.to])).toEqual(normal.map((s) => [s.from, s.to]))
    const time = (s: readonly MotionSegment[]) => s[0]!.t1 - s[0]!.t0
    expect(time(slow)).toBeGreaterThan(1.8 * time(normal))
  })
})

describe('motion tap: motion cut short', () => {
  it('a feed hold mid-block yields a partial segment to the stop; the resume continues from it', () => {
    const { emu, segments } = tapped()
    send(emu, 'G1 X100 F600\n')
    emu.advance(2000)
    emu.receive(bytes('!'))
    settle(emu)
    expect(emu.status().state).toBe('Hold:0')
    expect(segments).toHaveLength(1)
    const held = segments[0]!
    expect(held.partial).toBe(true)
    expect(held.to).toEqual(emu.status().mpos)
    expect(held.to[0]).toBeGreaterThan(15)
    expect(held.to[0]).toBeLessThan(25)
    emu.advance(5000) // held: no motion, no segment
    expect(segments).toHaveLength(1)
    emu.receive(bytes('~'))
    settle(emu)
    expect(segments).toHaveLength(2)
    expect(segments[1]).toMatchObject({ from: held.to, to: [100, 0, 0], partial: false })
    // the resumed segment starts when the motion did, not when the hold stopped it
    expect(segments[1]!.t0).toBeGreaterThanOrEqual(held.t1 + 5000)
    expectTraceOnPath(emu.trace.samples, segments)
  })

  it('a soft reset mid-block stops the segment where the machine was (ALARM:3), not at the block end', () => {
    const { emu, segments } = tapped()
    send(emu, 'M3 S500\nG1 X100 F600\nG1 Y50\n')
    emu.advance(1500)
    const at = emu.status().mpos
    emu.receive(bytes('\x18'))
    expect(outLines(emu)).toContain('ALARM:3')
    settle(emu)
    expect(segments).toHaveLength(1)
    expect(segments[0]).toMatchObject({ to: at, partial: true, spindleOn: true })
    expect(emu.status().mpos).toEqual(at)
    expectTraceOnPath(emu.trace.samples, segments)
  })

  it('a soft-limit alarm stops the segment where the deceleration ended', () => {
    const { emu, segments } = tapped({ homing: true, position: [-500, -500, -10] })
    send(emu, '$X\nG1 X-400 F3000\nG1 X100\n') // X100 is outside [-1000, 0]
    settle(emu)
    expect(emu.status().state).toBe('Alarm')
    const end = expectChained(segments, [-500, -500, -10])
    expect(end).toEqual(emu.status().mpos)
  })
})

describe('motion tap: jogs, probes, homing', () => {
  it('a jog is tapped as kind jog; its cancel stops it part-way and drops the queued jog', () => {
    const { emu, segments } = tapped()
    send(emu, '$J=G91 X50 F600\n$J=G91 Y50 F600\n')
    emu.advance(1000)
    emu.receive(bytes('\x85'))
    settle(emu)
    expect(emu.status().state).toBe('Idle')
    expect(segments).toHaveLength(1)
    expect(segments[0]).toMatchObject({ kind: 'jog', rapid: false, partial: true })
    expect(segments[0]!.to).toEqual(emu.status().mpos)
    expect(segments[0]!.to[0]).toBeLessThan(15)
    expect(segments[0]!.to[1]).toBe(0)
    // a whole jog ends at its target
    send(emu, '$J=G91 Z-3 F600\n')
    settle(emu)
    expect(segments[1]).toMatchObject({ kind: 'jog', partial: false })
    expect(segments[1]!.to[2]).toBeCloseTo(-3, 9)
  })

  it('a probe move stops at the contact (plus its deceleration), never at its target', () => {
    const { emu, segments } = tapped({ probePlate: -20 })
    send(emu, 'G38.2 Z-30 F100\n')
    settle(emu)
    expect(outLines(emu)).toContain('[PRB:0.000,0.000,-20.000:1]')
    // DF227 SM5: split at the contact, the deceleration past it marked overtravel
    expect(segments).toHaveLength(2)
    const [approach, s] = segments as [MotionSegment, MotionSegment]
    expect(approach).toMatchObject({ kind: 'probe', partial: true, from: [0, 0, 0] })
    expect(approach.overtravel).toBeUndefined()
    expect(approach.to[2]).toBeCloseTo(-20, 6)
    expect(s).toMatchObject({ kind: 'probe', partial: true, overtravel: true, from: approach.to })
    expect(s.to[2]).toBeLessThanOrEqual(-20)
    expect(s.to[2]).toBeGreaterThan(-20.05)
    expect(s.to).toEqual(emu.status().mpos)
    // a miss runs the whole move
    const miss = tapped({ probePlate: -50 })
    send(miss.emu, 'G38.3 Z-10 F200\n')
    settle(miss.emu)
    expect(miss.segments).toMatchObject([{ kind: 'probe', partial: false, to: [0, 0, -10] }])
  })

  it('homing is tapped piece by piece (X and Y stop at different times), then anchored at the homed position', () => {
    const { emu, segments } = tapped({ homing: true, position: [-300, -600, -100] })
    send(emu, '$H\n')
    settle(emu)
    expect(segments.every((s) => s.kind === 'homing' && !s.rapid)).toBe(true)
    const end = expectChained(segments, [-300, -600, -100])
    expect(end).toEqual([-1, -1, -1])
    expect(emu.status().mpos).toEqual([-1, -1, -1])
    // Z first, alone; then X and Y together until X (300 mm off) reaches its switch, Y on alone
    expect(segments[0]).toMatchObject({ from: [-300, -600, -100], to: [-300, -600, 0] })
    const xyTogether = segments.find((s) => s.from[0] !== s.to[0] && s.from[1] !== s.to[1])
    const yAlone = segments.find((s) => s.from[0] === s.to[0] && s.from[1] !== s.to[1])
    expect(xyTogether?.to[0]).toBe(0)
    expect(yAlone).toBeDefined()
    // every piece is straight: the trace's samples lie on it
    expectTraceOnPath(emu.trace.samples, segments)
    // the next move starts from the homed position
    send(emu, 'G0 X-10\n')
    settle(emu)
    expect(segments.at(-1)).toMatchObject({ from: [-1, -1, -1], kind: 'rapid' })
  })

  it('a reset during homing (ALARM:6) taps the cycle up to where it stopped', () => {
    const { emu, segments } = tapped({ homing: true, position: [-300, -600, -100] })
    send(emu, '$H\n')
    emu.advance(15_000)
    const at = emu.status().mpos
    emu.receive(bytes('\x18'))
    expect(outLines(emu)).toContain('ALARM:6')
    expect(expectChained(segments, [-300, -600, -100])).toEqual(at)
    expect(segments.at(-1)?.partial).toBe(true)
  })
})

describe('motion tap: spindle, tool and costs', () => {
  it('carries the spindle state, the rpm, the modal T and the tool length', () => {
    const { emu, segments } = tapped()
    emu.setToolLength(3)
    send(emu, 'M3 S800\nT2 G1 X10 F600\nM5\nG1 X20\n')
    settle(emu)
    expect(segments.map((s) => [s.spindleOn, s.spindleRpm, s.tool])).toEqual([
      [true, 800, 2],
      [false, 0, 2],
    ])
    expect(segments[0]!.tipOffset).toEqual([0, 0, -3])
  })

  it('a door stops the spindle only once the motion has (the deceleration still cuts)', () => {
    const { emu, segments } = tapped()
    send(emu, 'M3 S800\nG1 X100 F600\n')
    emu.advance(1000)
    emu.receive(bytes('\x84'))
    settle(emu)
    expect(segments).toMatchObject([{ spindleOn: true, partial: true }])
  })

  it('flushMotion hands over the running part of a long block; the rest follows at its end', () => {
    const { emu, segments } = tapped()
    send(emu, 'G1 X100 F600\n')
    emu.advance(3000)
    emu.flushMotion()
    expect(segments).toHaveLength(1)
    expect(segments[0]).toMatchObject({ partial: true, to: emu.status().mpos })
    emu.flushMotion() // nothing moved since
    expect(segments).toHaveLength(1)
    settle(emu)
    expect(segments[1]).toMatchObject({ from: segments[0]!.to, to: [100, 0, 0], partial: false })
  })

  it('check mode ($C) executes no motion, so taps none', () => {
    const { emu, segments } = tapped()
    send(emu, '$C\nG0 X10\nG1 Y10 F600\nG2 X20 Y10 I5 J0\n')
    settle(emu)
    expect(segments).toEqual([])
  })

  it('without a tap nothing is recorded; a tap set later starts where the machine is', () => {
    const emu = emulator()
    send(emu, 'G1 X100 F600\n')
    emu.advance(2000)
    const segments: MotionSegment[] = []
    emu.setMotionTap((s) => segments.push(s))
    const from = emu.status().mpos
    settle(emu)
    expect(segments).toMatchObject([{ from, to: [100, 0, 0] }])
    emu.setMotionTap(undefined)
    send(emu, 'G0 X0\n')
    settle(emu)
    expect(segments).toHaveLength(1)
  })
})
