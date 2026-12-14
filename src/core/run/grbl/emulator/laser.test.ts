// The virtual machine's laser mode ($32=1), DF234 LZ1. The expected powers are worked out by hand
// from GRBL 1.1h's rules, not read back from the emulator: FAST accelerates at 100 mm/s², so
// `G1 X50 F600` (10 mm/s) is a 0.1 s, 0.5 mm ramp, 4.9 s at speed and the same ramp down: 5.1 s.
// Spec: docs/architecture/grbl.md#laser-mode-df234-lz1
import { describe, expect, it } from 'vitest'
import { bytes, emulator, outLines, send, settle, statusOf } from '../emulator.fixture'
import type { EmulatorOptions } from './emulator'
import { clampOutput } from './laser'
import type { MotionSegment } from './motion-tap'

const RANGE = { 30: 1000, 31: 0 }

function laser(options: EmulatorOptions = {}) {
  const segments: MotionSegment[] = []
  const emu = emulator({
    ...options,
    settings: { ...RANGE, 32: 1, ...options.settings },
    motionTap: (s) => segments.push(s),
  })
  emu.readOutput()
  const run = (text: string) => {
    expect(send(emu, text).filter((l) => l.startsWith('error'))).toEqual([])
    settle(emu)
    return segments
  }
  return { emu, segments, run }
}

/** S · seconds. */
const energy = (s: MotionSegment) => (s.laser!.mean * (s.t1 - s.t0)) / 1000
const output = (emu: ReturnType<typeof emulator>) => emu.status().spindleSpeed

describe('laser mode: power per segment', () => {
  it('M4 scales power with the speed: the energy is S / F per mm, ramps included', () => {
    const [s] = laser().run('M4 S500\nG1 X50 F600\n')
    expect(s!.t1 - s!.t0).toBeCloseTo(5100, 6)
    expect(energy(s!)).toBeCloseTo((500 * 50) / 10, 6) // 2500, not 500 × 5.1 = 2550
    expect(s!.laser).toMatchObject({ mode: 'M4', s: 500 })
    expect(s!.laser!.mean).toBeCloseTo(2500 / 5.1, 6)
    expect(s!.laser!.peak).toBeCloseTo(500, 6)
    expect(s!.spindleOn).toBe(true)
  })

  it('M3 is constant: S over the whole time, ramps included', () => {
    const [s] = laser().run('M3 S500\nG1 X50 F600\n')
    expect(energy(s!)).toBeCloseTo(500 * 5.1, 6)
    expect(s!.laser).toMatchObject({ mode: 'M3', s: 500, peak: 500 })
    expect(s!.laser!.mean).toBeCloseTo(500, 9)
  })

  it('the output is off in G0, whatever the modal state says', () => {
    for (const m of ['M3', 'M4']) {
      const segments = laser().run(`${m} S500\nG0 X10\nG1 X20 F600\nG0 X30\n`)
      expect(segments.map((s) => s.kind)).toEqual(['rapid', 'feed', 'rapid'])
      for (const s of [segments[0]!, segments[2]!]) {
        expect(s.laser).toEqual({ mode: m, s: 0, mean: 0, peak: 0 })
        expect(s.spindleOn).toBe(false)
        expect(s.spindleRpm).toBe(0)
      }
      expect(segments[1]!.laser!.peak).toBeCloseTo(500, 6)
    }
  })

  it('without M3 or M4 nothing fires', () => {
    const [s] = laser().run('S500\nG1 X50 F600\n')
    expect(s!.laser).toEqual({ mode: 'M5', s: 500, mean: 0, peak: 0 })
  })

  it('a corner slows down and M4 dims with it: the energy per mm stays', () => {
    const segments = laser().run('M4 S500\nG1 X20 F1200\nG1 Y20\nG1 X0\n')
    expect(segments).toHaveLength(3)
    for (const s of segments) expect(energy(s)).toBeCloseTo((500 * 20) / 20, 6)
  })

  it('an arc is power per chord: the energies add up to S / F per mm', () => {
    const segments = laser().run('M4 S500\nG2 X20 I10 F600\n')
    const length = segments.reduce(
      (n, s) => n + Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1]),
      0,
    )
    expect(segments.length).toBeGreaterThan(10)
    expect(length).toBeCloseTo(Math.PI * 10, 1)
    expect(segments.reduce((n, s) => n + energy(s), 0)).toBeCloseTo((500 * length) / 10, 6)
  })

  it('a feed above the max rate never reaches S: half the speed, half the power', () => {
    // F12000 on a 6000 mm/min axis: 100 of 200 mm/s; 1 s ramps of 50 mm, 1 s at speed
    const [s] = laser().run('M4 S1000\nG1 X200 F12000\n')
    expect(s!.t1 - s!.t0).toBeCloseTo(3000, 6)
    expect(s!.laser!.peak).toBeCloseTo(500, 6)
    expect(energy(s!)).toBeCloseTo((1000 * 200) / 200, 6)
  })

  it('a feed override raises M4 past S, up to $30', () => {
    const { emu, run } = laser()
    emu.receive(new Uint8Array([0x91, 0x91, 0x91, 0x91, 0x91])) // 150 %
    const [s] = run('M4 S800\nG1 X50 F600\n')
    // 15 mm/s: 0.15 s ramps of 1.125 mm, 47.75 mm at speed. 800 × 1.5 = 1200 → 1000, met after
    // 0.125 s of each ramp: 2 × (1000 × 0.125 / 2 + 1000 × 0.025) + 1000 × 47.75 / 15
    expect(s!.laser!.peak).toBe(1000)
    expect(energy(s!)).toBeCloseTo(175 + 47750 / 15, 6)
  })

  it('a feed override changes nothing under M3 but the time', () => {
    const { emu, run } = laser()
    emu.receive(new Uint8Array([0x91, 0x91, 0x91, 0x91, 0x91]))
    const [s] = run('M3 S800\nG1 X50 F600\n')
    expect(s!.laser!.mean).toBeCloseTo(800, 9)
  })

  it('the spindle override scales the power, also in the middle of a move', () => {
    const { emu, segments } = laser()
    send(emu, 'M3 S500\nG1 X50 F600\n')
    emu.advance(2000)
    emu.receive(new Uint8Array([0x9b, 0x9b])) // 80 %
    settle(emu)
    expect(segments).toHaveLength(1)
    expect(energy(segments[0]!)).toBeCloseTo(500 * 2 + 400 * 3.1, 6)
    expect(segments[0]!.laser!.peak).toBe(500)
  })

  it('$31 lifts any power above 0: the dim end of an M4 ramp', () => {
    // under 2 mm/s (the first and last 0.02 s) 500 × v / 10 is below 100: 100 instead of 50 mean
    const [s] = laser({ settings: { 31: 100 } }).run('M4 S500\nG1 X50 F600\n')
    expect(energy(s!)).toBeCloseTo(2500 + 2 * 0.02 * 50, 6)
    const dark = laser({ settings: { 31: 100 } }).run('M4 S0\nG1 X50 F600\n')
    expect(dark[0]!.laser!.peak).toBe(0)
  })

  it('a part handed over live and its rest add up to the whole move', () => {
    const { emu, segments } = laser()
    send(emu, 'M4 S500\nG1 X50 F600\n')
    emu.advance(50) // inside the ramp: 0.125 mm
    emu.flushMotion()
    emu.advance(3000)
    emu.flushMotion()
    settle(emu)
    expect(segments.map((s) => s.partial)).toEqual([true, true, false])
    expect(energy(segments[0]!)).toBeCloseTo((500 * 0.125) / 10, 6)
    expect(segments.reduce((n, s) => n + energy(s), 0)).toBeCloseTo(2500, 6)
  })

  it('probing and homing run dark', () => {
    const probe = laser()
    probe.emu.setProbePlate(-5)
    probe.run('M3 S500\nG38.2 Z-10 F100\n')
    expect(probe.segments.length).toBeGreaterThan(0)
    for (const s of probe.segments) expect(s.laser).toMatchObject({ s: 0, mean: 0, peak: 0 })

    const home = laser({ homing: true })
    home.run('$X\nM3 S500\nG1 X-1 F600\n')
    expect(output(home.emu)).toBe(500)
    home.run('$H\n')
    const homing = home.segments.filter((s) => s.kind === 'homing')
    expect(homing.length).toBeGreaterThan(0)
    for (const s of homing) expect(s.laser).toMatchObject({ s: 0, mean: 0, peak: 0 })
    expect(output(home.emu)).toBe(0)
  })

  it('a jog fires with the modal M3 or M4: DFYOM must send M5 first', () => {
    const { emu, segments, run } = laser()
    run('M4 S500\n')
    send(emu, '$J=G91 X50 F600\n')
    settle(emu)
    expect(segments[0]!.kind).toBe('jog')
    expect(energy(segments[0]!)).toBeCloseTo(2500, 6)
    run('M5\n')
    send(emu, '$J=G91 X50 F600\n')
    settle(emu)
    expect(segments[1]!.laser!.peak).toBe(0)
  })
})

describe('laser mode: standing still', () => {
  it('M4 is dark at a standstill, M3 stays on after a G1 and goes off with G0 and M5', () => {
    const m4 = laser()
    m4.run('M4 S500\nG1 X10 F600\n')
    expect(output(m4.emu)).toBe(0)

    const m3 = laser()
    m3.run('M3 S500\n')
    expect(output(m3.emu)).toBe(0) // power-up motion mode is G0
    m3.run('G1 X10 F600\n')
    expect(output(m3.emu)).toBe(500)
    m3.run('G0 X20\n')
    expect(output(m3.emu)).toBe(0)
    m3.run('G1\n') // no axis words: back in G1, the output comes on without a move
    expect(output(m3.emu)).toBe(500)
    m3.run('G0\n')
    expect(output(m3.emu)).toBe(0)
    m3.run('G1 X20\n') // a move without length sets it as well
    expect(output(m3.emu)).toBe(500)
    m3.run('M5\n')
    expect(output(m3.emu)).toBe(0)
  })

  it('a feed hold: M4 fades with the speed, M3 burns until the stop; then both are off', () => {
    for (const m of ['M4', 'M3']) {
      const { emu, segments } = laser()
      send(emu, `${m} S500\nG1 X50 F600\n`)
      emu.advance(1100) // 0.5 + 10 mm
      emu.receive(bytes('!'))
      emu.advance(50) // half way down to 0
      expect(output(emu)).toBeCloseTo(m === 'M4' ? 250 : 500, 6)
      emu.advance(1000)
      expect(emu.status().state).toBe('Hold:0')
      expect(output(emu)).toBe(0)
      expect(segments).toHaveLength(1)
      expect(segments[0]!.to[0]).toBeCloseTo(11, 9)
      expect(energy(segments[0]!)).toBeCloseTo(m === 'M4' ? (500 * 11) / 10 : 500 * 1.2, 6)
      outLines(emu)
      emu.receive(bytes('~'))
      emu.advance(1000) // no spin-up delay: 0.1 s ramp, then at speed
      expect(outLines(emu)).toContain('[MSG:Restoring spindle]')
      expect(output(emu)).toBeCloseTo(500, 6)
      settle(emu)
      expect(segments[1]!.to[0]).toBeCloseTo(50, 9)
    }
  })

  it('M0 turns an M3 laser off until ~', () => {
    const { emu, run } = laser()
    run('M3 S500\nG1 X10 F600\nM0\n')
    expect(emu.status().state).toBe('Hold:0')
    expect(output(emu)).toBe(0)
  })

  it('the door resumes without the spindle delay', () => {
    const { emu } = laser()
    send(emu, 'M4 S500\nG1 X50 F600\n')
    emu.advance(1000)
    emu.receive(new Uint8Array([0x84]))
    emu.advance(1000)
    expect(output(emu)).toBe(0)
    emu.receive(bytes('~'))
    expect(emu.status().state).toBe('Run')
  })

  it('a soft reset turns it off', () => {
    const { emu } = laser()
    send(emu, 'M3 S500\nG1 X50 F600\n')
    emu.advance(1000)
    emu.receive(new Uint8Array([0x18]))
    expect(output(emu)).toBe(0)
  })

  it('the report shows the output as S, and A: only while it is on', () => {
    const { emu, run } = laser()
    run('M4 S500\n')
    expect(statusOf(emu)).toContain('FS:0,0')
    const reports = Array.from({ length: 25 }, () => statusOf(emu))
    expect(reports.some((r) => r.includes('|Ov:'))).toBe(true)
    expect(reports.some((r) => r.includes('|A:'))).toBe(false)
    send(emu, 'G1 X50 F600\n')
    emu.advance(1000)
    expect(statusOf(emu)).toContain('FS:600,500')
    expect(Array.from({ length: 45 }, () => statusOf(emu)).some((r) => r.includes('|A:C'))).toBe(
      true,
    )
  })
})

describe('laser mode: what stops the path', () => {
  /** Lowest speed (mm/min) around the joint of two 20 mm moves at F600. */
  const atJoint = (program: string, settings = {}) => {
    const { emu } = laser({ settings })
    send(emu, program)
    let low = Infinity
    for (let t = 0; t < 4500; t += 5) {
      emu.advance(5)
      const s = emu.status()
      if (s.mpos[0] > 15 && s.mpos[0] < 25) low = Math.min(low, s.rate)
    }
    return low
  }

  it('an S on the motion line does not; alone on a line it does, under M4 as under M3', () => {
    for (const m of ['M3', 'M4']) {
      expect(atJoint(`${m} S500\nG1 X20 F600\nG1 X40 S200\n`)).toBeCloseTo(600, 6)
      expect(atJoint(`${m} S500\nG1 X20 F600\nS200\nG1 X40\n`)).toBeLessThan(30)
    }
  })

  it('with $32=0 an S on the motion line stops it, as before', () => {
    expect(atJoint('M3 S500\nG1 X20 F600\nG1 X40 S200\n', { 32: 0 })).toBeLessThan(30)
  })

  it('each move keeps its own S', () => {
    const segments = laser().run('M4\nG1 X20 F600 S500\nG1 X40 S200\nG1 X60 S0\n')
    expect(segments.map((s) => s.laser!.s)).toEqual([500, 200, 0])
    expect(segments.map(energy).map((e) => Math.round(e * 1e6) / 1e6)).toEqual([1000, 400, 0])
  })
})

describe('laser mode: the setting', () => {
  it('needs a variable-spindle build: else error:17, also for $32=0', () => {
    const emu = emulator({ build: { letters: 'M', blocks: 15, rx: 128 } })
    emu.readOutput()
    expect(send(emu, '$32=1\n')).toEqual(['error:17'])
    expect(send(emu, '$32=0\n')).toEqual(['error:17'])
    expect(send(emulator(), '$32=1\n').at(-1)).toBe('ok')
  })

  it('off, a segment carries no laser field and the spindle turns through G0 as before', () => {
    const { run } = laser({ settings: { 32: 0 } })
    const segments = run('M3 S500\nG0 X10\nG1 X20 F600\n')
    for (const s of segments) {
      expect('laser' in s).toBe(false)
      expect(s).toMatchObject({ spindleOn: true, spindleRpm: 500 })
    }
  })

  it('switched off with M4 on, the output is a spindle again', () => {
    const { emu, run } = laser()
    run('M4 S500\n')
    expect(output(emu)).toBe(0)
    run('$32=0\n')
    expect(output(emu)).toBe(500)
  })

  it('clamps as GRBL: $30 at the top, $31 for anything above 0', () => {
    const range = { min: 100, max: 1000 }
    expect([0, 1, 100, 101, 1000, 1200].map((s) => clampOutput(s, range))).toEqual([
      0, 100, 100, 101, 1000, 1000,
    ])
    expect(clampOutput(0, { min: 1000, max: 1000 })).toBe(1000)
  })
})
