// The run scene's bed holes in the machine frame (hardening DF198 BH2): the doc's worked example
// on a 3020's 300 × 200 travel, on both homing corners of the default build and a forced origin
// homing to −; work coordinates less the work zero; holes past the travel left out; the pattern
// from the library machine, else the plan's copy.
// Spec: docs/modes/bed-hole-pattern.md#tests (Run: the scene's rings)
import { describe, expect, it } from 'vitest'
import { exampleBedValues, len } from '../../../../core/library/library.fixture'
import { homingMaskOf } from '../../../../core/run/grbl/envelope'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { machineBedHoles } from './plan-info'
import { runBedOverlay } from './run-bed'

const lib = { id: 'm1', bed: exampleBedValues() }
const bed = machineBedHoles(undefined, [lib], 'm1')!
const travel = [300, 200, 80] as const
const at = (o: ReturnType<typeof runBedOverlay>, i: number) =>
  o!.holes[i]!.map((v) => +v.toFixed(3))
/** B2 is the 17th hole (front row first, 15 a row); O10 the last. */
const B2 = 16

describe('runBedOverlay', () => {
  it('reads the pattern: 150 holes of Ø 6.5', () => {
    expect(bed.holes).toHaveLength(150)
    expect(bed.diameter).toBe(6.5)
    expect(bed.holes[B2]).toEqual({ label: 'B2', x: 36.8, y: 30 })
  })

  it('default build, back-right corner: the travel spans [−t, 0], B2 at MPos (−263.2, −170)', () => {
    const env = { travel, homingMask: homingMaskOf('backRight') }
    const o = runBedOverlay(bed, env, [0, 0, 0], -12)!
    expect(o.holes).toHaveLength(150)
    expect(at(o, B2)).toEqual([-263.2, -170])
    expect(at(o, 149)).toEqual([-3.2, -10])
    expect(o.radius).toBe(3.25)
    expect(o.z).toBe(-12)
    expect(o.lines).toEqual([])
  })

  it('default build, front-left corner: the same machine positions (the frame is the travel)', () => {
    const env = { travel, homingMask: homingMaskOf('frontLeft') }
    const o = runBedOverlay(bed, env, [0, 0, 0], 0)!
    expect(at(o, B2)).toEqual([-263.2, -170])
  })

  it('forced origin homing to −: X/Y span [0, t], B2 at MPos (36.8, 30)', () => {
    const env = { travel, homingMask: homingMaskOf('frontLeft'), forcedOrigin: true }
    const o = runBedOverlay(bed, env, [0, 0, 0], 0)!
    expect(at(o, B2)).toEqual([36.8, 30])
    // forced origin homing to + (back right) keeps [−t, 0]
    const plus = runBedOverlay(
      bed,
      { travel, homingMask: homingMaskOf('backRight'), forcedOrigin: true },
      [0, 0, 0],
      0,
    )!
    expect(at(plus, B2)).toEqual([-263.2, -170])
  })

  it('work coordinates: less the work zero (the stock corner at B2 less (14, 13))', () => {
    // the DF198 stock placed at X 22.8, Y 17: its corner at MPos (−277.2, −183)
    const o = runBedOverlay(bed, { travel }, [-277.2, -183, -40], 0)!
    expect(at(o, B2)).toEqual([14, 13])
  })

  it('BH5: the holes carrying a bolt filled where the rings are; none past the travel', () => {
    const o = runBedOverlay(bed, { travel }, [-277.2, -183, -40], 0, true, [
      [36.8, 30],
      [400, 30],
    ])!
    expect(o.filled).toEqual([[expect.closeTo(14, 9), expect.closeTo(13, 9)]])
    expect(runBedOverlay(bed, { travel }, [0, 0, 0], 0)!.filled).toBeUndefined()
  })

  it('a simulated stock drawn: no pass through it (`through: false`); else absent', () => {
    expect(runBedOverlay(bed, { travel }, [0, 0, 0], 0, false)!.through).toBe(false)
    expect(runBedOverlay(bed, { travel }, [0, 0, 0], 0)!.through).toBeUndefined()
  })

  it('holes past the travel are left out; none inside, or no pattern or envelope: nothing', () => {
    const short = runBedOverlay(bed, { travel: [200, 200, 80] }, [0, 0, 0], 0)!
    // columns A…J (X 16.8 … 196.8) remain
    expect(short.holes).toHaveLength(100)
    expect(runBedOverlay(bed, { travel: [10, 200, 80] }, [0, 0, 0], 0)).toBeUndefined()
    expect(runBedOverlay(undefined, { travel }, [0, 0, 0], 0)).toBeUndefined()
    expect(runBedOverlay(bed, undefined, [0, 0, 0], 0)).toBeUndefined()
  })
})

describe('machineBedHoles', () => {
  it('the library machine first, else the plan’s copy; none without a readable pattern', () => {
    const plan = {
      machine: 'snap',
      snapshots: [{ id: 'snap', libraryItemId: 'gone', values: { bed: exampleBedValues() } }],
    } as unknown as PlanDTO
    expect(machineBedHoles(plan, [], undefined)?.holes).toHaveLength(150)
    const own = { id: 'm2', bed: { ...exampleBedValues(), omit: ['A1'] } }
    const linked = {
      ...plan,
      snapshots: [{ ...plan.snapshots[0]!, libraryItemId: 'm2' }],
    } as unknown as PlanDTO
    expect(machineBedHoles(linked, [own], undefined)?.holes).toHaveLength(149)
    expect(machineBedHoles(undefined, [{ id: 'm1' }], 'm1')).toBeUndefined()
    expect(
      machineBedHoles(undefined, [{ id: 'm1', bed: { grids: [], holeDiameter: len('6') } }], 'm1'),
    ).toBeUndefined()
  })
})
