// A cut across the wall that two pockets share, when it is oblique: rounding leaves a film of 1e-7 mm
// there, and the solid library left 5.4 mm³ of material that no operation leaves, with status NoError
// (DF1420). Doc: docs/architecture/geometry.md#building-the-solids
import { expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { regionArea } from '../geometry/2d/model'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { evaluatePart } from '../geometry/evaluate'
import { designSetup } from './design.fixture'
import { partGeometryInput } from './load'
import { testKernel } from './reference-compare.testing'
import { shapeRegion } from './split/layout'

const region2d = nodeRegion2d()

it('a pocket across the shared oblique wall of two others cuts all that it should', async () => {
  const s = await designSetup({ services: { region2d } })
  const kernel = await testKernel()
  const pocket = async (
    depth: string,
    center: string[],
    length: string,
    width: string,
    more = {},
  ) => {
    const shape = { kind: 'rectangle', center, length, width, cornerRadius: '0', ...more }
    await s.run('design.pocket.add', { partId: s.partId, on: 'stock.top', shape, depth })
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    const part = expectOk(kernel.withSolids((p) => evaluatePart(input, p, undefined, region2d)))
    const op = input.operations.at(-1)!
    return {
      volume: part.volume,
      region: shapeRegion((op as typeof op & { kind: 'pocket' }).shape)!,
    }
  }
  const turned = { rotation: '60' }
  // the second starts where the first ends, along 60°
  const a = await pocket('6.63', ['29.666365953162', '22.923730703071'], '17.05', '16.89', {
    ...turned,
    cornerRadius: '3',
  })
  const b = await pocket('12.79', ['37.878867453162', '37.148200558306'], '15.8', '16.89', turned)
  // shallower than both, so it takes only what lies beside them
  const across = await pocket('1.92', ['32.9', '32.29'], '26.94', '5.21')
  const cut = expectOk(
    region2d.union(a.region, b.region).andThen((r) => region2d.difference(across.region, r)),
  )
  // the round corners are flattened within the chord tolerance, hence 0.2 mm³
  expect(Math.abs(b.volume - across.volume - 1.92 * regionArea(cut))).toBeLessThan(0.2)
  expect(kernel.liveObjects()).toBe(0)
})
