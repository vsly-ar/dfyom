// The beam over the point and back (DF1230 LS2): the signs, the way (up first, across, staying up),
// the travel before anything moves, and the side after an arrival, a stop and an unknown end.
// The closed loop on the emulator: host/laser-aim.test.ts. Doc: docs/modes/run-laser.md#over-the-point
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import {
  aimAfter,
  aimMove,
  beamAt,
  beamZeroValues,
  firedHere,
  SPINDLE_AIM,
  type LaserAim,
  type XY,
} from './laser-aim'

const OFFSET: XY = [0, -42.5]
const envelope = { travel: [300, 200, 80], homingMask: 0, pullOff: 1 } as const
type Args = Parameters<typeof aimMove>[0]
const args: Args = {
  aim: SPINDLE_AIM,
  to: 'beam',
  offset: OFFSET,
  from: [-100, -90, -40],
  wco: [-120, -100, -45],
  envelope,
}
const move = (over: Partial<Args> = {}) => expectOk(aimMove({ ...args, ...over }))!
const BEAM: LaserAim = { at: 'beam', offset: OFFSET }

describe('the signs', () => {
  it('the beam comes to where the spindle was, and the spindle back to it', () => {
    const there = move()
    expect(there.point).toEqual([-100, -90])
    // a laser in front of the spindle: the spindle goes back
    expect(there.target).toEqual([-100, -47.5])
    expect(beamAt(there.target, OFFSET)).toEqual([-100, -90])
    const back = move({ aim: BEAM, to: 'spindle', from: [-100, -47.5, -38] })
    expect(back.target).toEqual([-100, -90])
  })

  it('back by the offset it went by, although the stored one was edited', () => {
    const back = move({ aim: BEAM, to: 'spindle', from: [-90, -47.5, -38], offset: [1, -40] })
    expect(back.target).toEqual([-90, -90])
  })

  it('zero at beam: the spindle stands at −offset, never at −0', () => {
    expect(beamZeroValues(OFFSET)).toEqual([0, 42.5])
    expect(Object.is(beamZeroValues([0, 0])[0], -0)).toBe(false)
  })
})

describe('the way', () => {
  it('up to the safe height, across, and it stays up', () => {
    // stock top at −45, 5 mm clearance: the safe height is −40, a setup's 12 mm: −33
    expect(move({ from: [-100, -90, -60] }).steps).toEqual([
      { to: [-100, -90, -40], axis: 'z' },
      { to: [-100, -47.5, -40], axis: 'xy' },
    ])
    expect(move({ clearance: 12 }).steps.map((s) => s.to[2])).toEqual([-33, -33])
    // higher already: not down
    expect(move({ from: [-100, -90, -10] }).steps).toEqual([{ to: [-100, -47.5, -10], axis: 'xy' }])
  })

  it('to the machine top while the safe height is another tool’s', () => {
    expect(move({ workZUnset: true }).steps[0]!.to[2]).toBe(-1)
  })

  it('the same side again: no move', () => {
    expect(expectOk(aimMove({ ...args, aim: BEAM }))).toBeUndefined()
    expect(expectOk(aimMove({ ...args, to: 'spindle' }))).toBeUndefined()
  })

  it('refused before anything moves when a step leaves the travel or the work area', () => {
    const e = expectErrCode(aimMove({ ...args, from: [-100, -20, -40] }), 'run.travel')
    expect(e.frames[0]?.data).toMatchObject({ axis: 'y', step: 0 })
    const workArea = { min: [-300, -200, -80], max: [-1, -60, -1] } as const
    expectErrCode(aimMove({ ...args, envelope: { ...envelope, workArea } }), 'run.travel')
  })
})

describe('the side afterwards', () => {
  const from = args.from
  it('changes only by an arrival', () => {
    const m = move()
    expect(aimAfter(SPINDLE_AIM, m, from, [-100, -47.5, -40])).toEqual(BEAM)
    // stopped while it went up
    expect(aimAfter(SPINDLE_AIM, m, from, [-100, -90, -39])).toEqual(SPINDLE_AIM)
    // stopped on the way, or nobody knows where
    const between = { at: 'between', point: [-100, -90] }
    expect(aimAfter(SPINDLE_AIM, m, from, [-100, -60, -40])).toEqual(between)
    expect(aimAfter(SPINDLE_AIM, m, from, undefined)).toEqual(between)
  })

  it('half way: either side then goes for the same point, wherever it was stopped', () => {
    const aim: LaserAim = { at: 'between', point: [-100, -90] }
    const at = [-100, -60, -40] as const
    expect(move({ aim, from: at }).target).toEqual([-100, -47.5])
    expect(move({ aim, from: at, to: 'spindle' }).target).toEqual([-100, -90])
  })
})

it('fired here: within 0.05 mm of the last cross', () => {
  expect(firedHere(undefined, [0, 0])).toBe(false)
  expect(firedHere([10, 10, -5], [10.03, 10.03, -9])).toBe(true)
  expect(firedHere([10, 10, -5], [10.05, 10.05, -5])).toBe(false)
})
