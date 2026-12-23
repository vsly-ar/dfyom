// DF143: which way "Unlock and back off" jogs. Doc: docs/modes/run-machine.md#unlock-and-back-off-df143
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import {
  backOffMove,
  homeEnd,
  homeFromPressed,
  jogDirection,
  jogIntoSwitch,
  pressedEnd,
  runningJog,
  type QueuedJog,
} from './back-off'

// DF173 G4/G8: switches at both ends of an axis on one pin (the developer's machine)
describe('pressedEnd, homeFromPressed, jogIntoSwitch (DF173)', () => {
  const frame = { travel: [300, 200, 80] as const, homingMask: 0 }

  it('homed near a travel end: that end, whatever the motion', () => {
    expect(pressedEnd(0, { homed: true, mpos: [-2, -100, -40], frame, moving: [-1, 0, 0] })).toBe(1)
    expect(pressedEnd(0, { homed: true, mpos: [-295, -100, -40], frame })).toBe(-1)
    // forced origin, axis homing to −: the travel is [0, 200]
    const neg = { travel: [300, 200, 80] as const, homingMask: 2, forcedOrigin: true }
    expect(pressedEnd(1, { homed: true, mpos: [0, 3, 0], frame: neg })).toBe(-1)
  })

  it('otherwise the motion that closed it; unknown without either', () => {
    expect(pressedEnd(0, { homed: true, mpos: [-150, 0, 0], frame, moving: [1, 0, 0] })).toBe(1)
    expect(pressedEnd(0, { homed: false, mpos: [-2, 0, 0], frame, moving: [-1, 0, 0] })).toBe(-1)
    expect(pressedEnd(0, { homed: false, mpos: [-2, 0, 0], frame })).toBeUndefined()
    expect(
      pressedEnd(0, { homed: true, mpos: [-150, 0, 0], frame, moving: [0, 1, 0] }),
    ).toBeUndefined()
  })

  it('Home only when every pressed switch is at its homing end', () => {
    expect(homeFromPressed(undefined, undefined, 0)).toBe(true)
    expect(homeFromPressed('X', { X: 1 }, 0)).toBe(true)
    expect(homeFromPressed('X', { X: -1 }, 0)).toBe(false)
    expect(homeFromPressed('X', undefined, 0)).toBe(false)
    // X homes to − with $23 bit 0
    expect(homeFromPressed('X', { X: -1 }, 1)).toBe(true)
    expect(homeFromPressed('XZ', { X: 1 }, 0)).toBe(false)
    expect(homeEnd(4, 2)).toBe(-1)
  })

  it('a jog toward a pressed switch at a known end is caught; unknown ends block nothing', () => {
    expect(jogIntoSwitch([1, 0, 0], 'X', { X: 1 })).toEqual({ axis: 'X', end: 1 })
    expect(jogIntoSwitch([-1, 0, 0], 'X', { X: 1 })).toBeUndefined()
    expect(jogIntoSwitch([1, 1, 0], 'XY', { Y: 1 })).toEqual({ axis: 'Y', end: 1 })
    expect(jogIntoSwitch([1, 0, 0], 'X', undefined)).toBeUndefined()
    expect(jogIntoSwitch([1, 0, 0], undefined, { X: 1 })).toBeUndefined()
  })
})

describe('back off a limit switch (DF143)', () => {
  it('reads a jog direction from a relative move or a target', () => {
    expect(jogDirection([-5, 0, 0.0000000001])).toEqual([-1, 0, 0])
    expect(jogDirection([10, 20, -30], [10, 0, 0])).toEqual([0, 1, -1])
  })

  it('backs off against the last jog on each axis it moved, without Pn', () => {
    expect(expectOk(backOffMove([-1, 0, 0], undefined, 3))).toEqual([3, 0, 0])
    expect(expectOk(backOffMove([1, -1, 0], '', 2))).toEqual([-2, 2, 0])
  })

  it('takes the pressed switch from Pn: only that axis backs off', () => {
    // a diagonal jog ran onto the Y switch: only Y moves off it
    expect(expectOk(backOffMove([1, 1, 0], 'Y', 3))).toEqual([0, -3, 0])
    // the probe pin is no limit switch
    expect(expectOk(backOffMove([0, 0, -1], 'PZ', 3))).toEqual([0, 0, 3])
  })

  it('refuses when the direction is unknown', () => {
    const r = expectErrCode(backOffMove([1, 0, 0], 'Y', 3), 'run.state')
    expect(r.issues[0]?.rule).toBe('backOffDirection')
    expect(r.message).toContain('the Y limit switch is pressed')
    expectErrCode(backOffMove([0, 0, 0], undefined, 3), 'run.state')
  })
})

// DF214: a Go to queues Z up, X/Y, Z down; the Z lift ran into the top switch
describe('runningJog and the back-off after a queued move (DF214)', () => {
  const q: QueuedJog[] = [
    { from: [-100, -100, -20], to: [-100, -100, 0], dir: [0, 0, 1], ms: 0 },
    { from: [-100, -100, 0], to: [-150, -120, 0], dir: [-1, -1, 0], ms: 0 },
    { from: [-150, -120, 0], to: [-150, -120, -18], dir: [0, 0, -1], ms: 0 },
  ]

  it('the jog nearest the last reported position ran, not the last one sent', () => {
    expect(runningJog(q, [-100, -100, -4])).toEqual([0, 0, 1])
    expect(runningJog(q, [-120, -108, 0])).toEqual([-1, -1, 0])
    // at a joint: the later jog
    expect(runningJog(q, [-100, -100, 0])).toEqual([-1, -1, 0])
    // one jog: that one; several without a position: unknown
    expect(runningJog(q.slice(0, 1), undefined)).toEqual([0, 0, 1])
    expect(runningJog(q, undefined)).toBeUndefined()
    expect(runningJog([], [0, 0, 0])).toBeUndefined()
  })

  it('the Z lift into the top switch backs off Z− (with or without Pn:Z), never X/Y or up', () => {
    const ran = runningJog(q, [-100, -100, -4])!
    expect(expectOk(backOffMove(ran, undefined, 3))).toEqual([0, 0, -3])
    expect(expectOk(backOffMove(ran, 'Z', 3))).toEqual([0, 0, -3])
    // the old guess (the last jog sent: Z down) would have lifted
    expect(expectOk(backOffMove(q[2]!.dir, 'Z', 3))).toEqual([0, 0, 3])
  })

  it('an X move into the X switch backs off X', () => {
    const ran = runningJog(
      [
        { from: [-10, -50, -5], to: [0, -50, -5], dir: [1, 0, 0], ms: 0 },
        { from: [0, -50, -5], to: [0, -50, -20], dir: [0, 0, -1], ms: 0 },
      ],
      [-3, -50, -5],
    )!
    expect(expectOk(backOffMove(ran, 'X', 3))).toEqual([-3, 0, 0])
    expect(expectOk(backOffMove(ran, undefined, 3))).toEqual([-3, 0, 0])
  })

  it('a pressed switch on an axis the running jog did not move, end unknown: not guessed', () => {
    expectErrCode(backOffMove([1, 0, 0], 'Z', 3), 'run.state')
    // its end known: away from it
    expect(expectOk(backOffMove([1, 0, 0], 'Z', 3, 'test', { Z: 1 }))).toEqual([0, 0, -3])
  })
})
