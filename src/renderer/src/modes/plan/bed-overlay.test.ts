// The plan viewport's bed holes (hardening DF198 BH2): the doc's worked example on a 300 × 200
// travel with the DF198 board (288 × 200, 12 thick) placed at X 22.8, Y 17: placed on both axes,
// the holes at `hole − placement` on the spoilboard top (B2 under the stock hole (14, 13)); on one
// axis, the columns or rows as lines across the stock; the work zero shift; the travel clip;
// nothing unplaced, without a machine or a pattern.
// Spec: docs/modes/bed-hole-pattern.md#2-see-the-bed
import { describe, expect, it } from 'vitest'
import { exampleBedValues, len, machineValues } from '../../../../core/library/library.fixture'
import { Machine } from '../../../../core/library/machine'
import { None, Some } from '../../../../shared/result'
import { expectOk } from '../../../../shared/testing/result'
import { discVertices, RING_SEGMENTS, ringVertices } from '../../viewport/BedLayer'
import { bedOverlay } from './bed-overlay'
import { REACH_OVERRUN } from './reach-outline'

const travel = { x: len('300'), y: len('200'), z: len('80') }
const machineWith = (patch: object) =>
  Some(expectOk(Machine.fromDTO({ ...machineValues(), travel, bed: exampleBedValues(), ...patch })))
const machine = machineWith({})
const board = [288, 200] as const
const r3 = (p: readonly number[]) => p.map((v) => +v.toFixed(3))

describe('bedOverlay', () => {
  it('placed on both axes: every hole at hole − placement, B2 under the stock hole (14, 13)', () => {
    const o = bedOverlay({ x: 22.8, y: 17 }, machine, board, 12, [0, 0])!
    expect(o.holes).toHaveLength(150)
    expect(r3(o.holes[16]!)).toEqual([14, 13])
    // O2 sits under the stock's other bolt column, 260 mm to the right
    expect(r3(o.holes[29]!)).toEqual([274, 13])
    expect(o.radius).toBe(3.25)
    expect(o.z).toBe(-12)
    expect(o.lines).toEqual([])
  })

  it('BH3: the matched holes marked through the placement and the zero', () => {
    const o = bedOverlay({ x: 22.8, y: 17 }, machine, board, 12, [0, 10], [{ x: 36.8, y: 30 }])!
    expect(o.marked!.map(r3)).toEqual([[14, 3]])
    expect(bedOverlay({ x: 22.8, y: 17 }, machine, board, 12, [0, 0])!.marked).toBeUndefined()
  })

  it('the work zero shifts the holes into the WCS', () => {
    const o = bedOverlay({ x: 22.8, y: 17 }, machine, board, 12, [144, 100])!
    expect(r3(o.holes[16]!)).toEqual([-130, -87])
  })

  it('X placed only: the 15 columns as lines across the stock and past it', () => {
    const o = bedOverlay({ x: 22.8 }, machine, board, 12, [0, 0])!
    expect(o.holes).toEqual([])
    expect(o.lines).toHaveLength(15)
    expect(o.lines[1]!.map(r3)).toEqual([
      [14, -REACH_OVERRUN],
      [14, 200 + REACH_OVERRUN],
    ])
  })

  it('Y placed only: the 10 rows as lines across the stock and past it', () => {
    const o = bedOverlay({ y: 17 }, machine, board, 12, [0, 0])!
    expect(o.holes).toEqual([])
    expect(o.lines).toHaveLength(10)
    expect(o.lines[1]!.map(r3)).toEqual([
      [-REACH_OVERRUN, 13],
      [288 + REACH_OVERRUN, 13],
    ])
  })

  it('clipped to the travel: a shorter X travel drops the columns past it', () => {
    const short = machineWith({ travel: { ...travel, x: len('200') } })
    expect(bedOverlay({ x: 0, y: 0 }, short, board, 12, [0, 0])!.holes).toHaveLength(100)
    expect(bedOverlay({ x: 0 }, short, board, 12, [0, 0])!.lines).toHaveLength(10)
  })

  it('nothing unplaced, without a machine or without a pattern', () => {
    expect(bedOverlay(undefined, machine, board, 12, [0, 0])).toBeUndefined()
    expect(bedOverlay({}, machine, board, 12, [0, 0])).toBeUndefined()
    expect(bedOverlay({ x: 0, y: 0 }, None, board, 12, [0, 0])).toBeUndefined()
    const plain = Some(expectOk(Machine.fromDTO({ ...machineValues(), travel })))
    expect(bedOverlay({ x: 0, y: 0 }, plain, board, 12, [0, 0])).toBeUndefined()
  })
})

describe('ringVertices', () => {
  it('a closed ring of the radius around each hole, just over the spoilboard top', () => {
    const v = ringVertices({ holes: [[10, 20]], radius: 3, z: -12 })
    expect(v).toHaveLength(RING_SEGMENTS * 6)
    expect(r3([v[0]!, v[1]!])).toEqual([13, 20])
    expect(r3([v[v.length - 3]!, v[v.length - 2]!])).toEqual([13, 20])
    expect(v[2]).toBeGreaterThan(-12)
    expect(v[2]).toBeLessThan(-11.9)
  })
})

describe('discVertices (BH5: a hole carrying a bolt)', () => {
  it('a fan of triangles from the centre to the ring, just over the spoilboard top', () => {
    const v = discVertices({ radius: 3, z: -12 }, [[10, 20]])
    expect(v).toHaveLength(RING_SEGMENTS * 9)
    expect(r3([v[0]!, v[1]!])).toEqual([10, 20])
    expect(r3([v[3]!, v[4]!])).toEqual([13, 20])
    expect(v[2]).toBeGreaterThan(-12)
    expect(discVertices({ radius: 3, z: 0 }, [])).toHaveLength(0)
  })
})
