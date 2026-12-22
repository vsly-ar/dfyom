// @module-tag heavy
// DF1158: in a trusted setup the entries of a pocket open at the stock's edge go down at rapid 1 mm
// clear of its side and in at the link feed, whole requests through the generator.
// Spec: docs/modes/safe-links.md#nothing-but-the-setup-df1157
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { holderBoxes } from '../../toolpath/generate'
import { materialCheck, materialField } from '../../toolpath/material-check'
import type { Toolpath } from '../../toolpath/model'
import { generateRequest, trusting, type GeneratorRequest } from '../../toolpath/request'
import { HOLDER_REACH } from '../../toolpath/side-passes'
import { moveEnd } from '../../toolpath/stats'
import type { Box } from '../../toolpath/beside-stock'
import { port, sloped } from './slope.fixture'

const SIZE = [80, 50] as const
const make = (r: GeneratorRequest): Toolpath =>
  expectOk(generateRequest(r, undefined, () => Ok(port)))

/** The straight descents at a feed to below the stock's top, and the cuts' ends in order. */
function read(tp: Toolpath) {
  let at: readonly [number, number, number] = [0, 0, 99]
  let fed = 0
  const cuts: string[] = []
  for (const m of tp.passes.flatMap((p) => p.moves)) {
    const to = moveEnd(m)
    if (
      m.kind === 'line' &&
      to[2] < at[2] - 1e-6 &&
      Math.hypot(to[0] - at[0], to[1] - at[1]) < 1e-6
    )
      fed++
    if (m.kind !== 'drill' && m.kind !== 'rapid' && m.role === 'cut') cuts.push(to.join())
    at = to
  }
  return { fed, cuts }
}

describe('entries beside the stock in a trusted setup (DF1158)', () => {
  it('go round at rapid: the same cuts, sooner, no rapid near the stock; not near workholding or in a tile', async () => {
    // open at the front edge, cut by offset rings: they start in the air in front
    const x = await sloped([{ center: ['40', '6'], length: '40', width: '12.02', depth: '4' }])
    const id = x.ops()[0]!.id
    // a plunge as slow as in aluminium: at a fast one the way round gains nothing
    const overrides = { ...x.feeds.overrides, plungeRate: '100' }
    await x.update(id, { passes: [{ type: 'clear', params: {}, feeds: { overrides } }] })
    const request = x.request(id)
    const cutter = x.toolpath(id).cutter
    const off = make(request)
    const plain = make(trusting(request))
    const on = make(trusting(request, []))
    expect(read(on).cuts).toEqual(read(off).cuts)
    expect(read(plain).fed).toBeGreaterThan(0)
    expect(read(on).fed).toBeLessThan(read(plain).fed)
    expect(on.stats.estimatedSeconds).toBeLessThan(plain.stats.estimatedSeconds)
    const field = materialField([...SIZE], [0, 0], [on], 3)
    expect(expectOk(materialCheck(field, [{ tool: cutter, toolpath: on }])).hits).toEqual([])

    // a moved zero shifts the toolpath, not the workholding's footprints
    const moved = {
      ...request,
      wcs: { rotation: 0, size: SIZE, zero: [30, 20] },
    } as unknown as GeneratorRequest
    const front: Box = [
      [0, -10],
      [80, 0],
    ]
    expect(make(trusting(moved, [front])).passes).toEqual(make(trusting(moved)).passes)
    expect(
      make(
        trusting(moved, [
          [
            [-30, -30],
            [50, -21],
          ],
        ]),
      ).passes,
    ).toEqual(make(trusting(moved, [])).passes)
    expect(make(trusting(moved, [])).passes).not.toEqual(make(trusting(moved)).passes)

    // the way out could leave a tile's range
    const tiled = { ...request, tile: {} } as unknown as GeneratorRequest
    const inputs = (trusting(tiled, []) as unknown as { inputs: object[] }).inputs
    expect(inputs.every((i) => 'trustSetup' in i && !('trustBeside' in i))).toBe(true)
  }, 120_000)

  it('only where the workholding is known: facings and pockets, the holder clear of each item', () => {
    const footprint = { kind: 'circle', center: [10, 20], radius: 3 } as const
    const keepOut = { zones: [{ itemId: 'a', footprint, zMax: 5 }], margin: 2 }
    const by = 3 + 2 + HOLDER_REACH
    expect(holderBoxes({ kind: 'pocket' })).toEqual([])
    expect(holderBoxes({ kind: 'facing', keepOut })).toEqual([
      [
        [10 - by, 20 - by],
        [10 + by, 20 + by],
      ],
    ])
    // the others are not told of it: their entries stay fed
    expect(holderBoxes({ kind: 'profile' })).toBeUndefined()
    expect(holderBoxes({ kind: 'chamfer', keepOut })).toBeUndefined()
  })
})
