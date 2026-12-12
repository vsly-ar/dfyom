// Traps of the 2D library (DF629, D-df629): one trap is retried unchanged and the result is the
// one without it; a second trap on the same call is an error with rule `trap`, never retried with
// a nudged offset or swallowed by a fallback. Doc: docs/architecture/shapes.md#traps-of-the-library
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectErrCode } from '../../../shared/testing/result'
import { rect } from './testing/fixtures'
import { trappingRegion2d } from './testing/trapping'
import { guardRegion2dTraps, isRegion2dTrap } from './traps'

const t = trappingRegion2d()
const square = () => t.port.normalise([rect(0, 0, 40, 30, 4)]).unwrap()

describe('2D library traps', () => {
  it('one trap: the offset is retried as it was, the result unchanged', () => {
    t.reset()
    const want = t.port.offset(square(), 3).unwrap()
    t.reset()
    const r = square()
    const before = t.calls()
    t.trapIf((c) => c === before)
    expect(t.port.offset(r, 3).unwrap()).toEqual(want)
    expect(t.calls() - before).toBe(2)
    expect(t.port.traps()).toBe(0)
  })

  it('two traps: the offset fails with rule trap, no nudged retries', () => {
    t.reset()
    const r = square()
    const before = t.calls()
    const traps = t.port.traps()
    t.trapIf((c) => c === before || c === before + 1)
    const err = expectErrCode(t.port.offset(r, 3), 'geometry.evaluation')
    expect(isRegion2dTrap(err)).toBe(true)
    expect(err.issues[0]?.rule).toBe('trap')
    // the call and its one retry: no stepped, collapse-radius or nudged offsets
    expect(t.calls() - before).toBe(2)
    expect(t.port.traps()).toBe(traps + 1)
    t.reset()
    // the restarted library serves the next call
    expect(t.port.offset(r, 3).isOk()).toBe(true)
  })

  it('guardRegion2dTraps fails a run that swallowed a trap; one without keeps its result', () => {
    t.reset()
    const r = square()
    expect(
      guardRegion2dTraps(t.port, () => t.port.offset(r, 1).map(() => 1), 'test').unwrap(),
    ).toBe(1)
    const before = t.calls()
    t.trapIf((c) => c === before || c === before + 1)
    const swallowing = () => {
      const got = t.port.offset(r, 1)
      return Ok(got.isOk() ? 'offset' : 'fallback')
    }
    const err = expectErrCode(guardRegion2dTraps(t.port, swallowing, 'test'), 'geometry.evaluation')
    expect(isRegion2dTrap(err)).toBe(true)
    t.reset()
  })
})
