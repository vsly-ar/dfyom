// v0.7 PW16: the entry geometry the generators and the (i) sketches share.
import { describe, expect, it } from 'vitest'
import { helixTurnDrop, helixTurns, rampRun } from './entry-geometry'

describe('entry geometry', () => {
  it('runs a ramp drop ÷ tan angle', () => {
    expect(rampRun(1, 45)).toBeCloseTo(1)
    expect(rampRun(1.5, 3)).toBeCloseTo(1.5 / Math.tan((3 * Math.PI) / 180))
    expect(rampRun(1, 0)).toBe(Infinity)
  })

  it('descends 2πr · tan angle per helix turn', () => {
    expect(helixTurnDrop(1.5, 3)).toBeCloseTo(2 * Math.PI * 1.5 * Math.tan((3 * Math.PI) / 180))
  })

  it('takes whole turns, at least one, none steeper than the angle', () => {
    const tan = Math.tan((3 * Math.PI) / 180)
    const per = helixTurnDrop(1.5, 3)
    expect(helixTurns(per, 1.5, tan)).toBe(1)
    expect(helixTurns(per * 1.01, 1.5, tan)).toBe(2)
    expect(helixTurns(0.001, 1.5, tan)).toBe(1)
    expect(helixTurns(3 * per, 1.5, tan)).toBe(3)
  })
})
