// Hardening DF995 (docs/modes/plan-v0.3.md#across-an-earlier-cut-df995): the generator on the two
// halves of a slot round an earlier cut: across it at depth where it is as wide as the tool's
// path, one half down to the floor before the other where it is not.
import { describe, expect, it } from 'vitest'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Region } from '../geometry/2d/model'
import { noSteps } from '../workers/steps'
import type { Toolpath } from './model'
import { generateRegionPocket, type RegionPocketInput } from './region-pocket'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'

const port = nodeRegion2d()
const tool = endMill(6)
/** x 10–30 and x 50–70 of a 7 wide slot; the earlier cut lies between them. */
const HALVES = port.normalise([rect(10, 10, 20, 7, 3.4), rect(50, 10, 20, 7, 3.4)]).unwrap()
/** An earlier cut from x 24 to 56, `width` wide, along the slot's middle. */
const cut = (width: number, x = 24, length = 32): Region =>
  port.normalise([rect(x, 13.5 - width / 2, length, width)]).unwrap()

const input = (
  across?: RegionPocketInput['operation']['across'],
  order?: 'region',
): RegionPocketInput => ({
  planOperationId: 'op-across',
  tool,
  cutting: cutting(tool, { stepover: 2.4, stepdown: 1 }),
  heights: HEIGHTS,
  stock: { length: 80, width: 30, thickness: 12 },
  operation: { region: HALVES, onZ: 0, depth: 4, ...(across === undefined ? {} : { across }) },
  strategy: {
    entry: 'ramp',
    helixDiameter: 4.8,
    rampAngle: 3,
    finishAllowance: 0.2,
    finishStepdown: 4,
    direction: 'climb',
    ...(order === undefined ? {} : { order }),
  },
  maxFeedRate: RATES,
})
const generate = (i: RegionPocketInput): Toolpath => generateRegionPocket(i, port, noSteps).unwrap()
const rough = (tp: Toolpath) => tp.passes.filter((p) => p.kind === 'rough').flatMap((p) => p.moves)
const lifts = (tp: Toolpath) =>
  rough(tp).filter((m) => m.kind === 'rapid' && m.role === 'traverse').length - 1

describe('the halves round an earlier cut (DF995)', () => {
  it('without the earlier cut the halves take turns, with a lift each time (two pieces)', () => {
    expect(lifts(generate(input()))).toBe(4)
  })

  it('crosses at depth, fed, at most as steep as a ramp', () => {
    const tp = generate(input({ claim: cut(6.8), cleared: cut(6.8) }))
    expect(lifts(tp)).toBe(0)
    let at: readonly number[] | undefined
    let crossed = 0
    for (const m of rough(tp)) {
      if (m.kind === 'drill') continue
      if (at !== undefined && (at[0]! - 40) * (m.to[0] - 40) < 0) {
        crossed++
        expect(m.kind).toBe('line')
        expect(m.to[2]).toBeLessThanOrEqual(0)
        const drop = at[2]! - m.to[2]
        expect(drop).toBeGreaterThanOrEqual(-1e-9)
        expect(drop / Math.abs(m.to[0] - at[0]!)).toBeLessThanOrEqual(Math.tan(Math.PI / 60) + 1e-9)
        if (m.kind === 'line') expect(m.feed).toBe(1200)
      }
      at = m.to
    }
    expect(crossed).toBe(4)
  })

  it.each([
    ['narrower than the tool', { claim: cut(6.8), cleared: cut(5.9) }],
    ['that ends short of the other half', { claim: cut(6.8), cleared: cut(6.8, 24, 18) }],
    ['the stock does not show', { claim: cut(6.8), cleared: { pieces: [] } }],
    ['not read', { claim: cut(6.8) }],
  ])('a cut %s is not crossed: one half to the floor before the other', (_, across) => {
    const tp = generate(input(across))
    expect(lifts(tp)).toBe(1)
    expect(tp.passes).toEqual(generate(input(undefined, 'region')).passes)
  })
})
