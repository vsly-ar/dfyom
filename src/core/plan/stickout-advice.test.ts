// The remedy of a tool that is not far enough out (hardening DF945; DF707: never one that puts the
// collet on the flutes; DF138 F2: never one past its max).
// Spec: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
import { describe, expect, it } from 'vitest'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { len } from '../library/library.fixture'
import { Quantity } from '../quantity/quantity'
import { stickoutRemedy, usableStickout } from './checks'

const mm = (v: string) => expectOk(Quantity.fromDTO(len(v)))
const usable = (fluteLength: string, overallLength: string, max?: string) =>
  usableStickout({
    diameter: mm('3'),
    shankDiameter: Some(mm('3')),
    fluteLength: mm(fluteLength),
    overallLength: mm(overallLength),
    stickout: max === undefined ? None : Some(mm(max)),
    minStickout: None,
  })

describe('stickoutRemedy', () => {
  it('the recommended stickout, when a shorter one was set and the recommended one clears it', () => {
    expect(stickoutRemedy(20, usable('12', '45'), 22)).toEqual({
      text: 'use the recommended stickout, 22 mm',
      tooLong: false,
    })
    // it would not clear it: the length
    expect(stickoutRemedy(25, usable('12', '45'), 22).text).toBe(
      'set the stickout to at least 25 mm',
    )
  })

  it('never below the need, never on the flutes', () => {
    expect(stickoutRemedy(20, usable('12', '45')).text).toBe('set the stickout to at least 20 mm')
    expect(stickoutRemedy(8, usable('12.7', '45')).text).toBe(
      'set the stickout to at least 13.7 mm',
    )
    expect(stickoutRemedy(8, undefined).text).toBe('set the stickout to at least 8 mm')
    // computed max 30 − 9 mm grip = 24 (its flutes): the flutes + 1 give way
    expect(stickoutRemedy(10, usable('24', '30')).text).toContain('at least 24 mm')
  })

  it('past the max, computed or entered: the tool does not go that far', () => {
    expect(stickoutRemedy(37, usable('12', '45'))).toEqual({
      text: 'the tool goes at most 36 mm out',
      tooLong: true,
    })
    expect(stickoutRemedy(30, usable('12', '45', '28'))).toEqual({
      text: 'the tool goes at most 28 mm out',
      tooLong: true,
    })
  })
})
