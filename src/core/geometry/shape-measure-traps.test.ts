// DF631: a shape measure outlives the run that made it (cached per port and region), so its lazy
// answers (`fits`, `narrowest`, `rest`) keep nothing read through a 2D-library trap: a trap's
// fallback ("fits", no rest material) is not what the next read answers once the library
// recovers. Doc: docs/architecture/shapes.md#traps-of-the-library
import { describe, expect, it } from 'vitest'
import { numberRegion } from './2d/place'
import { dumbbell, hole, rect } from './2d/testing/fixtures'
import { nodeRegion2d } from './2d/testing/node-wasm'
import { trappingRegion2d } from './2d/testing/trapping'
import { shapeMeasure } from './shape-measure'
import { regionPocket } from './testing/shape-regions'

/** Two Ø30 discs joined by a 6 mm neck: an Ø8 tool leaves rest material in the neck. */
const pocket = () =>
  regionPocket('pocket1', numberRegion({ pieces: [{ outer: dumbbell(3), holes: [] }] }), 5)

/** A 40 mm square frame of 10 mm walls: narrowest about 12 (its corners), though its bounds would allow 40. */
const frame = () =>
  regionPocket(
    'pocket2',
    numberRegion({ pieces: [{ outer: rect(0, 0, 40, 40), holes: [hole(rect(10, 10, 20, 20))] }] }),
    5,
  )

describe('DF631: shape measure memos and 2D-library traps', () => {
  it('fits and rest read through a trap are not kept', () => {
    const want = shapeMeasure(nodeRegion2d(), pocket())!
    expect(want.fits(20)).toBe(false)
    expect(want.rest(4).length).toBeGreaterThan(0)
    const t = trappingRegion2d()
    const m = shapeMeasure(t.port, pocket())!
    t.trapIf(() => true)
    // the harmless side of each answer
    expect(m.fits(20)).toBe(true)
    expect(m.rest(4)).toEqual([])
    t.trapIf(undefined)
    expect(t.port.traps()).toBeGreaterThan(0)
    expect(m.fits(20)).toBe(false)
    // (`place` holds a function: another one per measure)
    const said = (x: typeof m) => x.rest(4).map(({ area, at }) => ({ area, at }))
    expect(said(m)).toEqual(said(want))
  })

  it('narrowest read through a trap is not kept', () => {
    const want = shapeMeasure(nodeRegion2d(), frame())!.narrowest()
    expect(want).toBeLessThan(20)
    const t = trappingRegion2d()
    const m = shapeMeasure(t.port, frame())!
    t.trapIf(() => true)
    expect(m.narrowest()).toBeGreaterThan(30)
    t.trapIf(undefined)
    expect(m.narrowest()).toBe(want)
  })
})
