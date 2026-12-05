// Measuring the bed's holes with the spindle (hardening DF198 BH7) on the GRBL emulator: a 3020
// (300 × 200 travel, homing to the back right) whose real holes sit a little off the typed
// pattern (the doc's worked example: first hole 16.8/10, pitch 20; BQ1 open, a fixture). Jog to
// the first hole and to a far hole: the first hole and the pitch come back within 0.01 mm, the
// skew warns past 0.2 mm; refused unhomed, while moving, before the travel is known.
// Doc: docs/modes/bed-hole-pattern.md#implementation-notes-bh7
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { BED_SKEW_TOLERANCE, bedSpot, checkFarHole, type BedSpotStatus } from './bed-measure'
import { bytes, outLines, settle } from './grbl/emulator.fixture'
import { GrblEmulator } from './grbl/emulator/emulator'
import type { TravelFrame } from './grbl/envelope'

const SETTINGS = { 20: 1, 21: 1, 22: 1, 23: 0, 27: 1, 110: 5000, 111: 5000, 112: 1000 }
const SETTINGS_3020 = { ...SETTINGS, 130: 300, 131: 200, 132: 80 }
const ENVELOPE: TravelFrame = { travel: [300, 200, 80], homingMask: 0 }
/** The typed pattern (the doc's worked example). */
const TYPED = { at: [16.8, 10], pitch: [20, 20], count: [15, 10] } as const

function machine(): GrblEmulator {
  const emu = expectOk(GrblEmulator.create({ settings: SETTINGS_3020, homing: true, trace: false }))
  outLines(emu)
  return emu
}

function line(emu: GrblEmulator, text: string): string[] {
  emu.receive(bytes(`${text}\n`))
  settle(emu)
  return outLines(emu)
}

/** The host's view of the emulator: connected, homed after `$H`, the reported travel. */
function status(emu: GrblEmulator, homed: boolean, envelope = true): BedSpotStatus {
  const s = emu.status()
  return {
    connection: { state: 'open' },
    homed,
    state: s.state,
    mpos: s.mpos,
    ...(envelope ? { envelope: ENVELOPE } : {}),
  }
}

/** Jogs (G53) over a hole at `(x, y)` in the placement frame: MPos = travelMin + position. */
function jogOver(emu: GrblEmulator, x: number, y: number): void {
  expect(line(emu, `$J=G21 G53 X${(x - 300).toFixed(3)} Y${(y - 200).toFixed(3)} F3000`)).toContain(
    'ok',
  )
}

describe('BH7 on the emulator: jog to two holes', () => {
  // the real bed: the first hole 0.03 / 0.02 mm off the typed one, the pitch 20.006 along X,
  // and the row rising 0.25 mm over its 14 pitches (a skewed spoilboard)
  const first = [16.83, 10.02] as const
  const realPitch = 20.006

  it('fills the first hole and the pitch within 0.01 mm, and warns about the skew', () => {
    const emu = machine()
    expect(line(emu, '$H')).toContain('ok')
    jogOver(emu, first[0], first[1])
    const spot = bedSpot(status(emu, true))
    expect(spot.refused).toBeUndefined()
    expect(spot.at![0]).toBeCloseTo(first[0], 2)
    expect(spot.at![1]).toBeCloseTo(first[1], 2)
    expect(Math.abs(spot.at![0] - first[0])).toBeLessThan(0.01)
    expect(Math.abs(spot.at![1] - first[1])).toBeLessThan(0.01)

    // Grid 1's first hole is now the measured one; the far hole O1, the last of the first row
    const grid = { ...TYPED, at: spot.at! }
    jogOver(emu, first[0] + 14 * realPitch, first[1] + 0.25)
    const far = bedSpot(status(emu, true))
    const check = checkFarHole(grid, far.at!)
    expect(check.ok).toBe(true)
    if (!check.ok) return
    expect(check.axis).toBe('x')
    expect(check.index).toBe(14)
    expect(Math.abs(check.pitchFit - realPitch)).toBeLessThan(0.01)
    // 14 × 0.006 = 0.084 mm right of where pitch 20 puts it
    expect(check.off[0]).toBeCloseTo(0.084, 2)
    expect(check.skew).toBeCloseTo(0.25, 2)
    expect(check.skewed).toBe(true)
    expect(check.countFit).toBeUndefined()
  })

  it('the first column: the Y pitch, square within the tolerance', () => {
    const emu = machine()
    line(emu, '$H')
    jogOver(emu, first[0], first[1])
    const grid = { ...TYPED, at: bedSpot(status(emu, true)).at! }
    jogOver(emu, first[0] + 0.05, first[1] + 9 * 19.994)
    const check = checkFarHole(grid, bedSpot(status(emu, true)).at!)
    expect(check.ok && check.axis).toBe('y')
    if (!check.ok) return
    expect(check.index).toBe(9)
    expect(Math.abs(check.pitchFit - 19.994)).toBeLessThan(0.01)
    expect(Math.abs(check.skew)).toBeLessThanOrEqual(BED_SKEW_TOLERANCE)
    expect(check.skewed).toBe(false)
  })

  it('is refused unhomed, while moving and before the travel is known', () => {
    const emu = machine()
    // before $H: GRBL in Alarm; the host's position counts from power-up
    expect(bedSpot(status(emu, false))).toEqual({ refused: 'notHomed' })
    expect(bedSpot({ ...status(emu, true), positionUnverified: true })).toEqual({
      refused: 'notHomed',
    })
    line(emu, '$H')
    expect(bedSpot(status(emu, true, false))).toEqual({ refused: 'noTravel' })
    expect(bedSpot({ ...status(emu, true), connection: { state: 'closed' } })).toEqual({
      refused: 'notConnected',
    })
    // mid-jog
    emu.receive(bytes('$J=G21 G53 X-150 F3000\n'))
    emu.advance(200)
    outLines(emu)
    expect(emu.status().state).toBe('Jog')
    expect(bedSpot(status(emu, true))).toEqual({ refused: 'notIdle' })
  })
})

describe('checkFarHole', () => {
  it('takes the nearest hole of the row by the typed pitch, the count it needs', () => {
    const c = checkFarHole(TYPED, [16.8 + 7 * 20 - 0.3, 10])
    expect(c).toEqual({
      ok: true,
      axis: 'x',
      index: 7,
      off: [-0.3, 0],
      pitchFit: 19.957,
      skew: 0,
      skewed: false,
    })
    // a hole past the typed columns: the count that reaches it
    const past = checkFarHole(TYPED, [16.8 + 16 * 20, 10])
    expect(past.ok && past.countFit).toBe(17)
  })

  it('a skew across the column is the X offset', () => {
    const c = checkFarHole(TYPED, [16.8 - 0.3, 10 + 9 * 20])
    expect(c.ok && c.axis).toBe('y')
    expect(c.ok && c.skew).toBe(-0.3)
    expect(c.ok && c.skewed).toBe(true)
  })

  it('refuses the first hole itself and a hole off the first row and column', () => {
    expect(checkFarHole(TYPED, [16.8 + 5, 10 - 3])).toEqual({ ok: false, why: 'first' })
    expect(checkFarHole(TYPED, [16.8 + 60, 10 + 40])).toEqual({ ok: false, why: 'offLine' })
    expect(checkFarHole(TYPED, [16.8 - 40, 10])).toEqual({ ok: false, why: 'offLine' })
  })
})
