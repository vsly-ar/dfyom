// The plan viewport's travel and reach outline (hardening DF198 SP4): the DF198 board placed at
// X 22.8 on 300 mm of travel (the travel's ends across the stock and beyond, the right 10.8 mm
// tinted), a marked work area's dashed reach, both axes placed (a rectangle), the work zero
// shift, nothing unplaced or without a machine.
// Doc: docs/modes/stock-placement.md#ui-sketch
import { describe, expect, it } from 'vitest'
import { len, machineValues } from '../../../../core/library/library.fixture'
import { Machine } from '../../../../core/library/machine'
import { None, Some } from '../../../../shared/result'
import { expectOk } from '../../../../shared/testing/result'
import { REACH_OVERRUN, reachOutline } from './reach-outline'

const travel = { x: len('300'), y: len('200'), z: len('80') }
const machine = Some(expectOk(Machine.fromDTO({ ...machineValues(), travel })))
const board = [288, 200] as const

describe('reachOutline', () => {
  it('the DF198 board at X 22.8: the travel ends across the stock, the right strip tinted', () => {
    const o = reachOutline({ x: 22.8 }, machine, board, [0, 0])!
    const span = [-REACH_OVERRUN, 200 + REACH_OVERRUN]
    expect(o.travel).toEqual([
      [
        [-22.8, span[0]],
        [-22.8, span[1]],
      ],
      [
        [277.2, span[0]],
        [277.2, span[1]],
      ],
    ])
    // no work area: the reach is the travel, no dashed ends
    expect(o.reach).toEqual([])
    expect(o.out).toHaveLength(1)
    const [x0, y0, x1, y1] = o.out[0]!
    expect([x0, y0, x1, y1].map((v) => +v.toFixed(3))).toEqual([277.2, 0, 288, 200])
  })

  it('a marked work area adds the dashed reach end; the zero shifts everything', () => {
    const marked = Some(
      expectOk(
        Machine.fromDTO({
          ...machineValues(),
          travel,
          workArea: { x: { min: len('-290') } },
          workAreaMargin: len('2'),
        }),
      ),
    )
    // usable X from the left end: 12 … 300; placed at 0, the zero 10 mm in
    const o = reachOutline({ x: 0 }, marked, board, [10, 0])!
    expect(o.reach.map((s) => s[0][0])).toEqual([2])
    expect(o.travel.map((s) => s[0][0])).toEqual([-10, 290])
    // the stock's left 12 mm out of reach, in the WCS from −10
    expect(o.out.map((b) => b.map((v) => +v.toFixed(3)))).toEqual([[-10, 0, 2, 200]])
  })

  it('both axes placed: the travel as a rectangle', () => {
    const o = reachOutline({ x: 0, y: 0 }, machine, board, [0, 0])!
    expect(o.travel).toHaveLength(4)
    expect(o.travel[0]).toEqual([
      [0, 0],
      [0, 200],
    ])
    expect(o.travel[2]).toEqual([
      [0, 0],
      [300, 0],
    ])
    expect(o.out).toEqual([])
  })

  it('nothing when the setup is not placed or the plan has no machine', () => {
    expect(reachOutline(undefined, machine, board, [0, 0])).toBeUndefined()
    expect(reachOutline({}, machine, board, [0, 0])).toBeUndefined()
    expect(reachOutline({ x: 22.8 }, None, board, [0, 0])).toBeUndefined()
  })
})
