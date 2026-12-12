// Stock placement from Run (hardening DF198 SP4): the stock corner from G54, the setup's zero
// and the travel's min ends (default build, forced origin), and the drift from the plan.
// Doc: docs/modes/stock-placement.md#how-it-is-set
import { describe, expect, it } from 'vitest'
import {
  cornerAt,
  followedPlacement,
  placementDrift,
  stockCorner,
  travelMins,
  type StockCornerStatus,
} from './stock-corner'

const status = (over: Partial<StockCornerStatus> = {}): StockCornerStatus => ({
  connection: { state: 'open' },
  homed: true,
  workZero: [-277.2, -150, -40],
  envelope: { travel: [300, 200, 80], homingMask: 0 },
  ...over,
})

describe('stockCorner', () => {
  it('is G54 − travelMin with the zero on the corner (the DF198 board at X 22.8)', () => {
    expect(stockCorner(status(), [0, 0])).toEqual({ x: 22.8, y: 50 })
  })

  it('takes the zero off: the corner lies at G54 − zero', () => {
    expect(stockCorner(status(), [10, 5])).toEqual({ x: 12.8, y: 45 })
  })

  it('measures from 0 on a forced-origin axis homing to − (DF174)', () => {
    const s = status({
      workZero: [40, -150, -40],
      envelope: { travel: [300, 200, 80], homingMask: 1, forcedOrigin: true },
    })
    expect(stockCorner(s, [0, 0])).toEqual({ x: 40, y: 50 })
  })

  it('is unknown until connected, homed, the envelope reported and X/Y zero set', () => {
    expect(stockCorner(status({ connection: { state: 'closed' } }), [0, 0])).toBeUndefined()
    expect(stockCorner(status({ homed: false }), [0, 0])).toBeUndefined()
    expect(stockCorner(status({ envelope: undefined }), [0, 0])).toBeUndefined()
    expect(stockCorner(status({ workZero: [0, 0, -40] }), [0, 0])).toBeUndefined()
  })
})

describe('placementDrift', () => {
  it('names placed axes off by more than 0.5 mm, signed', () => {
    expect(placementDrift({ x: 28.8, y: 41 }, { x: 22.8 })).toEqual([{ axis: 'x', by: 6 }])
    expect(placementDrift({ x: 22.4, y: 41 }, { x: 22.8, y: 42 })).toEqual([{ axis: 'y', by: -1 }])
    expect(placementDrift({ x: 23.3, y: 41 }, { x: 22.8 })).toEqual([])
    expect(placementDrift({ x: 0, y: 0 }, undefined)).toEqual([])
  })
})

describe('followedPlacement and cornerAt (DF620)', () => {
  it('the zeroed axes take the corner, the other keeps its value or stays absent', () => {
    const c = { x: 22.8, y: 50 }
    expect(followedPlacement(c, ['x'], undefined)).toEqual({ x: 22.8 })
    expect(followedPlacement(c, ['y'], { x: 10 })).toEqual({ x: 10, y: 50 })
    expect(followedPlacement(c, ['x', 'y'], { x: 10, y: 3 })).toEqual(c)
  })

  it('is G54 − zero − travelMin, a forced-origin axis measured from 0 (DF174)', () => {
    expect(cornerAt([-277.2, -150], [0, 0], [-300, -200])).toEqual({ x: 22.8, y: 50 })
    expect(cornerAt([-277.2, -150], [10, 5], [-300, -200])).toEqual({ x: 12.8, y: 45 })
    const forced = { travel: [300, 200, 80] as const, homingMask: 1, forcedOrigin: true }
    expect(travelMins(forced)).toEqual([0, -200])
    expect(cornerAt([40, -150], [0, 0], travelMins(forced))).toEqual({ x: 40, y: 50 })
  })
})
