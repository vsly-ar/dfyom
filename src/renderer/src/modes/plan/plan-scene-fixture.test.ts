// SM-10e: the tilted setup's fixture glyph: under the stock face opposite the base face, its foot
// parallel to the plane, the fixture height below the stock's lowest corner.
import { describe, expect, it } from 'vitest'
import type { UserPlaneDTO } from '../../../../core/design/part.dto'
import { planeFrame } from '../../../../core/geometry/plane'
import { qty } from '../../../../core/library/library.fixture'
import { fixtureGlyph, nominalFixtureFoot } from './plan-scene-fixture'

const STOCK = { length: 100, width: 60, thickness: 20 }
const PLANE: UserPlaneDTO = {
  id: 'plane1',
  name: 'Plane 1',
  face: '+z',
  hinge: 'vMin',
  angle: qty('angle', '15°'),
}

const points = (f: Float32Array) => {
  const out: number[][] = []
  for (let i = 0; i < f.length; i += 3) out.push([f[i]!, f[i + 1]!, f[i + 2]!])
  return out
}

describe('fixtureGlyph (SM-10e)', () => {
  it('none on an axis setup or an unknown plane', () => {
    expect(fixtureGlyph({}, [PLANE], STOCK)).toBeUndefined()
    expect(fixtureGlyph({ plane: 'plane9' }, [PLANE], STOCK)).toBeUndefined()
  })

  it('a wedge under the bottom, its foot the height below the lowest corner along n', () => {
    const g = fixtureGlyph({ plane: 'plane1', fixtureHeight: qty('length', '30') }, [PLANE], STOCK)!
    expect(g.known).toBe(true)
    expect(g.triangles.length).toBe(12 * 9)
    const n = planeFrame({ id: 'plane1', face: '+z', hinge: 'vMin', angle: 15 }, STOCK).n
    const along = (p: readonly number[]) => p[0]! * n[0] + p[1]! * n[1] + p[2]! * n[2]
    const corners = [0, STOCK.length].flatMap((x) =>
      [0, STOCK.width].flatMap((y) => [0, -STOCK.thickness].map((z) => [x, y, z])),
    )
    const lowest = Math.min(...corners.map(along))
    // the top is the bottom face (z = −T); every other vertex is on the foot
    const foot = (pts: number[][]) =>
      pts.filter((p) => Math.abs(p[2]! + STOCK.thickness) > 1e-4).map(along)
    for (const l of foot(points(g.triangles))) expect(l).toBeCloseTo(lowest - 30, 4)
    // unknown height: a nominal foot, dashed edges
    const u = fixtureGlyph({ plane: 'plane1' }, [PLANE], STOCK)!
    expect(u.known).toBe(false)
    for (const l of foot(points(u.triangles)))
      expect(l).toBeCloseTo(lowest - nominalFixtureFoot(STOCK), 4)
  })
})
