// Go to coordinates, the move planning (DF128).
// Spec: docs/modes/run-goto.md#the-move-safe-order, #checks
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import {
  goToLengths,
  goToLimits,
  goToMoves,
  goToSafeZ,
  goToSeconds,
  goToTarget,
  goToTopShort,
  goToXYTarget,
  goToZeroTarget,
  machineTopZ,
  type GoToInput,
} from './goto'

// travel 800 × 600 × 100, pull-off 1: the machine top is Z −1
const envelope = { travel: [800, 600, 100] as const, pullOff: 1 }
// work zero at machine (−400, −300, −80): the stock top is Z −80, the safe height Z −75
const wco = [-400, -300, -80] as const
const base: GoToInput = {
  from: [-400, -300, -82], // 2 mm inside the stock, at the work zero XY
  wco,
  target: [0, 0, 0],
  frame: 'work',
  mode: 'absolute',
  safeZ: -75,
  lift: 'safe',
  envelope,
}
const plan = (over: Partial<GoToInput>) => expectOk(goToMoves({ ...base, ...over }))

describe('goToMoves: the safe order', () => {
  it('goes up first: Z alone to the target Z, then X/Y', () => {
    expect(plan({ from: [-450, -350, -70], target: [0, 0, 20] })).toEqual([
      { to: [-450, -350, -60], axis: 'z' },
      { to: [-400, -300, -60], axis: 'xy' },
    ])
  })

  it('goes down last: X/Y at the current Z (above the safe height), then Z', () => {
    expect(plan({ from: [-450, -350, -60], target: [0, 0, 1] })).toEqual([
      { to: [-400, -300, -60], axis: 'xy' },
      { to: [-400, -300, -79], axis: 'z' },
    ])
  })

  it('a held axis is left out of the steps (DF1479)', () => {
    // 33 / 25 / empty: Z is not commanded; the step still has its exact place for the checks
    expect(plan({ target: [33, 25, 999], hold: [false, false, true], lift: 'none' })).toEqual([
      { to: [-367, -275, -82], axis: 'xy', axes: ['x', 'y'] },
    ])
    // empty / 25 / 1: Y alone after Z alone went up
    expect(plan({ target: [999, 25, 1], hold: [true, false, false], lift: 'none' })).toEqual([
      { to: [-400, -300, -79], axis: 'z', axes: ['z'] },
      { to: [-400, -275, -79], axis: 'xy', axes: ['y'] },
    ])
    // the lift the user ticked still goes first, and Z comes back to where it was
    expect(plan({ target: [33, 25, 0], hold: [false, false, true], lift: 'top' })).toEqual([
      { to: [-400, -300, -1], axis: 'z', axes: ['z'] },
      { to: [-367, -275, -1], axis: 'xy', axes: ['x', 'y'] },
      { to: [-367, -275, -82], axis: 'z', axes: ['z'] },
    ])
    for (const mode of ['absolute', 'relative'] as const)
      expect(plan({ target: [1, 2, 3], hold: [true, true, true], mode })).toEqual([])
    // the checks see the axes that move
    expectErrCode(
      goToMoves({ ...base, target: [500, 0, 0], hold: [false, true, true] }),
      'run.travel',
    )
  })

  it('a move that only lowers Z is one step', () => {
    expect(plan({ from: [-400, -300, -60], target: [0, 0, 1] })).toEqual([
      { to: [-400, -300, -79], axis: 'z' },
    ])
  })

  it('from inside the stock: lifts to the safe height before X/Y, then down (three steps)', () => {
    const steps = plan({ from: [-450, -350, -85], target: [0, 0, -2] })
    expect(steps).toEqual([
      { to: [-450, -350, -75], axis: 'z' },
      { to: [-400, -300, -75], axis: 'xy' },
      { to: [-400, -300, -82], axis: 'z' },
    ])
    // X/Y never below max(current, target, safe height)
    expect(steps.find((s) => s.axis === 'xy')!.to[2]).toBe(-75)
  })

  it('a pure X/Y move above the safe height stays at its Z', () => {
    expect(plan({ from: [-450, -350, -50], target: [10, 0, 30] })).toEqual([
      { to: [-390, -300, -50], axis: 'xy' },
    ])
  })

  it('a pure Z move never lifts to the safe height', () => {
    expect(plan({ from: [-400, -300, -85], target: [0, 0, -3] })).toEqual([
      { to: [-400, -300, -83], axis: 'z' },
    ])
  })

  it('"Lift to the top first" raises Z to the machine top before X/Y, whatever the target', () => {
    expect(plan({ from: [-450, -350, -50], target: [0, 0, 1], lift: 'top' })).toEqual([
      { to: [-450, -350, -1], axis: 'z' },
      { to: [-400, -300, -1], axis: 'xy' },
      { to: [-400, -300, -79], axis: 'z' },
    ])
  })

  it('is empty when the target is the position (within 0.001 mm)', () => {
    expect(plan({ from: [-400, -300, -80], target: [0.0005, 0, -0.0009] })).toEqual([])
  })
})

describe('goToMoves: frames and modes', () => {
  it('work ↔ machine with a non-zero work offset name the same point', () => {
    const from = [-450, -350, -60] as const
    const work = plan({ from, frame: 'work', target: [12, 34, 5] })
    const machine = plan({ from, frame: 'machine', target: [-388, -266, -75] })
    expect(work).toEqual(machine)
    expect(goToTarget({ ...base, target: [12, 34, 5] })).toEqual([-388, -266, -75])
  })

  it('relative: the fields are the distance, the frame does not matter', () => {
    const from = [-450, -350, -60] as const
    const work = plan({ from, mode: 'relative', frame: 'work', target: [10, -5, 0] })
    const machine = plan({ from, mode: 'relative', frame: 'machine', target: [10, -5, 0] })
    expect(work).toEqual([{ to: [-440, -355, -60], axis: 'xy' }])
    expect(machine).toEqual(work)
  })

  it('relative 0 0 0 is already there', () => {
    expect(plan({ mode: 'relative', target: [0, 0, 0] })).toEqual([])
  })
})

describe('goToMoves: the travel', () => {
  it.each([
    ['X above 0', [401, 0, 70], 'x', 1, 0],
    ['X below −travel', [-401, 0, 70], 'x', -801, -800],
    ['Y above 0', [0, 301, 70], 'y', 1, 0],
    ['Y below −travel', [0, -301, 70], 'y', -601, -600],
    ['Z above 0', [0, 0, 80.5], 'z', 0.5, 0],
    ['Z below −travel', [0, 0, -20.5], 'z', -100.5, -100],
  ] as const)('%s: refused with the axis, the end and the travel', (_, target, axis, at, edge) => {
    const e = expectErrCode(
      goToMoves({ ...base, from: [-400, -300, -50], target: [...target] }),
      'run.travel',
    )
    const d = e.frames[0]?.data as { axis: string; target: number; min: number; max: number }
    expect(d.axis).toBe(axis)
    expect(d.target).toBeCloseTo(at, 6)
    expect(at > 0 ? d.max : d.min).toBe(edge)
  })

  it('checks every step: a lift above the travel is refused even when the target is inside', () => {
    expectErrCode(
      goToMoves({ ...base, from: [-450, -350, -85], safeZ: 2, target: [0, 0, -2] }),
      'run.travel',
    )
  })

  it('the edges themselves are inside', () => {
    expect(plan({ frame: 'machine', from: [-1, -1, -1], target: [0, -600, -100] })).toHaveLength(2)
    expect(plan({ frame: 'machine', from: [-1, -1, -1], target: [-800, 0, 0] })).toHaveLength(2)
  })

  it('without a known travel nothing is refused here (the host and GRBL still check)', () => {
    expect(
      goToMoves({ ...base, envelope: undefined, frame: 'machine', target: [5, 0, 0] }).isOk(),
    ).toBe(true)
  })
})

describe('safe height, top, lengths and time', () => {
  it('the safe height: stock top + clearance (5 mm default), capped at the machine top', () => {
    expect(goToSafeZ({ wcoZ: -80, envelope })).toBe(-75)
    expect(goToSafeZ({ wcoZ: -80, clearance: 15, envelope })).toBe(-65)
    // Z zeroed 3 mm below the stock top (DF69): still above the stock top
    expect(goToSafeZ({ wcoZ: -83, zeroLevel: -3, envelope })).toBe(-75)
    expect(goToSafeZ({ wcoZ: -3, envelope })).toBe(-1)
    expect(machineTopZ(envelope)).toBe(-1)
    expect(machineTopZ(undefined)).toBe(-1)
  })

  it('lengths per step and the time at the jog feeds, rounded up', () => {
    const from = [-450, -350, -85] as const
    const steps = plan({ from, target: [0, 0, -2] })
    const lengths = goToLengths(from, steps)
    expect(lengths[0]).toBeCloseTo(10)
    expect(lengths[1]).toBeCloseTo(Math.hypot(50, 50))
    expect(lengths[2]).toBeCloseTo(7)
    // 70.71 mm at 2000 mm/min = 2.12 s, 17 mm at 500 mm/min = 2.04 s
    expect(goToSeconds(from, steps, { xy: 2000, z: 500 })).toBe(5)
  })
})

describe('goToZeroTarget: the DRO →0 (DF140)', () => {
  // the tool 2 mm inside the stock at work (12, 7, −2); the safe height is work Z 5
  const wpos = [12, 7, -2] as const
  const from = [-388, -293, -82] as const
  it('X: X 0, Y kept, Z up to the safe height; up, then across, never back down', () => {
    const target = goToZeroTarget({ wpos, wco, axis: 'x', safeZ: -75 })
    expect(target).toEqual([0, 7, 5])
    expect(plan({ from, target }).map((s) => s.to)).toEqual([
      [-388, -293, -75],
      [-400, -293, -75],
    ])
  })
  it('XY (DF167, Go to work zero): X 0 and Y 0 together after the lift, Z stays up', () => {
    const target = goToZeroTarget({ wpos, wco, axis: 'xy', safeZ: -75 })
    expect(target).toEqual([0, 0, 5])
    expect(plan({ from, target }).map((s) => s.to)).toEqual([
      [-388, -293, -75],
      [-400, -300, -75],
    ])
  })
  it('Y above the safe height keeps its Z', () => {
    expect(goToZeroTarget({ wpos: [12, 7, 20], wco, axis: 'y', safeZ: -75 })).toEqual([12, 0, 20])
  })
  it('Z: Z alone to the work zero, one step', () => {
    const target = goToZeroTarget({ wpos: [12, 7, 20], wco, axis: 'z', safeZ: -75 })
    expect(target).toEqual([12, 7, 0])
    expect(plan({ from: [-388, -293, -60], target })).toEqual([
      { to: [-388, -293, -80], axis: 'z' },
    ])
  })
})

describe('goToXYTarget: a quick position slot, X and Y only (DF242)', () => {
  const wpos = [12, 7, -2] as const
  const from = [-388, -293, -82] as const
  it('inside the stock: X and Y of the slot, Z up to the safe height, never back down', () => {
    const target = goToXYTarget({ wpos, wco, xy: [-300, -200], safeZ: -75 })
    expect(target).toEqual([100, 100, 5])
    expect(plan({ from, target }).map((s) => s.to)).toEqual([
      [-388, -293, -75],
      [-300, -200, -75],
    ])
  })
  it('above the safe height: Z stays where it is', () => {
    expect(goToXYTarget({ wpos: [12, 7, 20], wco, xy: [-300, -200], safeZ: -75 })).toEqual([
      100, 100, 20,
    ])
  })
})

// DF173 G3: before homing (docs/modes/run.md#work-zero-across-sessions-df167)
describe('go to before homing (DF173 G3)', () => {
  const env = {
    ...envelope,
    softLimits: true,
    workArea: { min: [-700, -500, -90], max: [-10, -10, -5] },
  } as const

  it('limits: homed, the envelope; unhomed, the travel with soft limits only', () => {
    expect(goToLimits({ homed: true, envelope: env })).toBe(env)
    expect(goToLimits({ homed: false, envelope: env })).toEqual({ ...envelope, softLimits: true })
    expect(
      goToLimits({ homed: false, envelope: { ...envelope, softLimits: false } }),
    ).toBeUndefined()
    expect(goToLimits({ homed: false })).toBeUndefined()
  })

  it('the safe height has no machine top unhomed without soft limits', () => {
    expect(goToSafeZ({ wcoZ: 20, unhomed: true })).toBe(25)
    expect(goToSafeZ({ wcoZ: 20 })).toBe(-1)
    expect(goToSafeZ({ wcoZ: 20, unhomed: true, envelope })).toBe(-1)
  })
})

// DF214: the user's run: an extralong 1/4" tool, homed, only a few mm of Z travel above the stock
describe('goToMoves: the machine top is never passed (DF214)', () => {
  // pull-off 2: the top is machine Z −2; the stock top 3 mm under it, the setup's clearance 10 mm
  const env = { travel: [300, 200, 60] as const, pullOff: 2 }
  const top = machineTopZ(env)
  const stockTop = -5
  const long: GoToInput = {
    from: [-100, -100, -6], // 1 mm into the stock
    wco: [-150, -120, stockTop],
    target: [0, 0, 1],
    frame: 'work',
    mode: 'absolute',
    safeZ: goToSafeZ({ wcoZ: stockTop, clearance: 10, envelope: env }),
    lift: 'top',
    top,
    envelope: env,
  }
  const steps = (over: Partial<GoToInput>) => expectOk(goToMoves({ ...long, ...over }))
  const highest = (s: readonly { to: readonly number[] }[]) => Math.max(...s.map((x) => x.to[2]!))

  it('the top is −pull-off while homed, and GRBL’s default pull-off without an envelope', () => {
    expect(top).toBe(-2)
    expect(machineTopZ(undefined)).toBe(-1)
    // the safe height (stock top + 10) is capped at the top
    expect(long.safeZ).toBe(-2)
  })

  it('"Lift to the top first": up to the top, never higher; X/Y there; then down', () => {
    const s = steps({})
    expect(s).toEqual([
      { to: [-100, -100, -2], axis: 'z' },
      { to: [-150, -120, -2], axis: 'xy' },
      { to: [-150, -120, -4], axis: 'z' },
    ])
    expect(highest(s)).toBeLessThanOrEqual(top)
  })

  it('a safe height above the top (the clearance unreachable) lifts only to the top', () => {
    const s = steps({ lift: 'safe', safeZ: stockTop + 10 })
    expect(highest(s)).toBe(top)
  })

  it('a start above the top (inside the pull-off) is never lifted higher', () => {
    const s = steps({ from: [-100, -100, -1.5] })
    expect(s[0]).toEqual({ to: [-150, -120, -1.5], axis: 'xy' })
    expect(highest(s)).toBe(-1.5)
  })

  it('a target above the top is refused on Z, with the top as its bound', () => {
    const e = expectErrCode(goToMoves({ ...long, target: [0, 0, 4] }), 'run.travel')
    expect(e.message).toContain('above the machine top')
    expect(e.frames[0]?.data).toMatchObject({ axis: 'z', target: -1, max: -2, top: true })
    // the target exactly at the top goes
    expect(highest(steps({ target: [0, 0, 3] }))).toBe(-2)
  })

  it('unticked ("none"): no lift; X/Y at the current Z, then Z to the target', () => {
    expect(steps({ lift: 'none', target: [0, 0, -3] })).toEqual([
      { to: [-150, -120, -6], axis: 'xy' },
      { to: [-150, -120, -8], axis: 'z' },
    ])
  })

  it('unticked with the target higher than the current Z: Z up to the target first, then X/Y', () => {
    expect(steps({ lift: 'none', target: [0, 0, 2] })).toEqual([
      { to: [-100, -100, -3], axis: 'z' },
      { to: [-150, -120, -3], axis: 'xy' },
    ])
  })

  it('not homed (no top): unticked never lifts above the current Z or the target', () => {
    const s = steps({ lift: 'none', top: undefined, envelope: undefined, target: [0, 0, -2] })
    expect(highest(s)).toBe(-6)
  })

  it('goToTopShort: the room under the top when the clearance cannot be reached', () => {
    expect(goToTopShort({ wcoZ: stockTop, clearance: 10, top })).toEqual({
      above: 3,
      clearance: 10,
    })
    expect(goToTopShort({ wcoZ: stockTop, clearance: 3, top })).toBeUndefined()
    expect(goToTopShort({ wcoZ: stockTop, top: undefined })).toBeUndefined()
    // a Z zero on a lower surface: the stock top is above it
    expect(goToTopShort({ wcoZ: -8, zeroLevel: -3, clearance: 10, top })).toEqual({
      above: 3,
      clearance: 10,
    })
  })
})

describe('Z not set for the tool waiting (DF1199)', () => {
  const at = {
    from: [-100, -100, -20] as const,
    wco: [-400, -300, -60] as const,
    mode: 'absolute' as const,
    safeZ: -1,
    lift: 'none' as const,
    top: -1,
    workZUnset: true,
  }
  it('never comes down to a work Z; up, across, machine and relative targets are as typed', () => {
    const r = goToMoves({ ...at, frame: 'work', target: [0, 0, 5] })
    expect(expectErrCode(r, 'run.travel').frames[0]?.data).toMatchObject({
      axis: 'z',
      zUnset: true,
    })
    // the shown Z typed back, rounded to the display
    expect(goToMoves({ ...at, frame: 'work', target: [0, 0, 39.996] }).isOk()).toBe(true)
    expect(goToMoves({ ...at, frame: 'work', target: [0, 0, 45] }).isOk()).toBe(true)
    expect(goToMoves({ ...at, frame: 'machine', target: [-100, -100, -55] }).isOk()).toBe(true)
    expect(goToMoves({ ...at, frame: 'work', mode: 'relative', target: [0, 0, -5] }).isOk()).toBe(
      true,
    )
    expect(goToMoves({ ...at, workZUnset: false, frame: 'work', target: [0, 0, 5] }).isOk()).toBe(
      true,
    )
  })
  it('the safe height is the machine top: the stock top is unknown to this tool', () => {
    const envelope = { travel: [800, 600, 100] as const, pullOff: 1, homingMask: 0 }
    expect(goToSafeZ({ wcoZ: -60, clearance: 10, envelope })).toBe(-50)
    expect(goToSafeZ({ wcoZ: -60, clearance: 10, envelope, workZUnset: true })).toBe(-1)
    expect(goToTopShort({ wcoZ: -5, clearance: 10, top: -1, workZUnset: true })).toBeUndefined()
  })
})
