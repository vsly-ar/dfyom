// @module-tag heavy
// DF629 (D-df629): a 2D-library trap during a toolpath generation (out of memory or stack under
// load) never changes the toolpath. The AC7 inside slot (region-profile-adaptive.test.ts, where
// DF628's injected traps gave a different Ok toolpath): one trap at any of the sampled library
// calls gives the identical toolpath (the call is retried once on the restarted library), two in
// a row an error with rule `trap` (no nudged offset, smaller corner radius or narrower entry
// search). 21 generations, ≈ 3 s idle: heavy.
// Doc: docs/architecture/shapes.md#traps-of-the-library
import { describe, expect, it } from 'vitest'
import { expectErrCode } from '../../shared/testing/result'
import { rect } from '../geometry/2d/testing/fixtures'
import { trappingRegion2d } from '../geometry/2d/testing/trapping'
import { isRegion2dTrap } from '../geometry/2d/traps'
import { roundCorners } from './corner-rounding'
import { generateRegionProfile, type RegionProfileInput } from './region-profile'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'

const t = trappingRegion2d()
const D6 = endMill(6)
const PART = rect(20, 20, 24, 18, 4)

const inp: RegionProfileInput = {
  planOperationId: 'op-profile-traps',
  tool: D6,
  cutting: cutting(D6, { stepover: 0.6, stepdown: 1.5 }),
  heights: HEIGHTS,
  stock: { length: 64, width: 58, thickness: 3 },
  operation: {
    chain: PART,
    closed: true,
    side: 'inside',
    slotWidth: 16,
    onZ: 0,
    depth: 3,
    through: false,
    tabs: { positions: [], width: 6, thickness: 1.5 },
  },
  strategy: {
    entry: 'ramp',
    rampAngle: 3,
    breakthrough: 0.5,
    finishAllowance: 0.2,
    direction: 'climb',
    leadRadius: 3,
    clearing: 'adaptive',
  },
  maxFeedRate: RATES,
}

/** The generation with the library calls `at` … `at + count − 1` trapping. */
function withTraps(at: number, count: number) {
  t.reset()
  t.trapIf((c) => c >= at && c < at + count)
  const out = generateRegionProfile(inp, t.port)
  t.reset()
  return out
}

describe('DF629: 2D-library traps during a generation', () => {
  t.reset()
  const want = generateRegionProfile(inp, t.port).unwrap()
  const calls = t.calls()
  /** Ten calls spread over the generation (≈ 110 calls). */
  const sampled = Array.from({ length: 10 }, (_, k) => Math.floor(((k + 0.5) * calls) / 10))

  it('one trap: the identical toolpath', () => {
    for (const at of sampled) expect(withTraps(at, 1).unwrap(), `trap at ${at}`).toEqual(want)
  })

  it('two traps in a row: an error with rule trap, never another toolpath', () => {
    for (const at of sampled) {
      const err = expectErrCode(withTraps(at, 2), 'geometry.evaluation')
      expect(isRegion2dTrap(err), `traps at ${at}: ${err.message}`).toBe(true)
    }
  })

  it('roundCorners fails on a trap rather than trying a smaller radius', () => {
    const region = t.port.normalise([rect(0, 0, 40, 20)]).unwrap()
    const before = t.calls()
    t.trapIf((c) => c === before || c === before + 1)
    const err = expectErrCode(
      roundCorners(t.port, region, 1, { kind: 'free' }),
      'geometry.evaluation',
    )
    t.reset()
    expect(isRegion2dTrap(err)).toBe(true)
  })
})
