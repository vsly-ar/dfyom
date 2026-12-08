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

  it('SM-10f: a glyph per type, all under the stock and above the foot', () => {
    const n = planeFrame({ id: 'plane1', face: '+z', hinge: 'vMin', angle: 15 }, STOCK).n
    const along = (p: readonly number[]) => p[0]! * n[0] + p[1]! * n[1] + p[2]! * n[2]
    const corners = [0, STOCK.length].flatMap((x) =>
      [0, STOCK.width].flatMap((y) => [0, -STOCK.thickness].map((z) => [x, y, z])),
    )
    const floor = Math.min(...corners.map(along)) - 30
    const counts: number[] = []
    for (const fixture of ['wedge', 'anglePlate', 'sineVise'] as const) {
      const g = fixtureGlyph(
        { plane: 'plane1', fixture, fixtureHeight: qty('length', '30') },
        [PLANE],
        STOCK,
      )!
      counts.push(g.triangles.length / 9)
      for (const p of points(g.triangles)) {
        expect(p[2]!).toBeLessThanOrEqual(-STOCK.thickness + 1e-4)
        expect(along(p)).toBeGreaterThanOrEqual(floor - 1e-4)
      }
    }
    // the wedge one prism; the angle plate two plates and the upright; the sine vise two plates,
    // two rolls (12-gons), the hinge and the gauge-block stack
    expect(counts).toEqual([12, 36, 24 + 2 * (24 + 20) + 24])
  })

  it('SM-10g: the base plate is the top plate’s footprint, straight under it; the plates thin', () => {
    const plane: UserPlaneDTO = { ...PLANE, angle: qty('angle', '12°') }
    const n = planeFrame({ id: 'plane1', face: '+z', hinge: 'vMin', angle: 12 }, STOCK).n
    const g = fixtureGlyph(
      { plane: 'plane1', fixture: 'sineVise', fixtureHeight: qty('length', '30') },
      [plane],
      STOCK,
    )!
    const pts = points(g.triangles)
    // the first prism the top plate, the second the base plate (12 triangles, 36 points each)
    const mean = (ps: number[][]) => [0, 1, 2].map((a) => ps.reduce((s, p) => s + p[a]!, 0) / 36)
    const plate = pts.slice(0, 36)
    const base = pts.slice(36, 72)
    const off = [0, 1, 2].map((a) => mean(base)[a]! - mean(plate)[a]!)
    // the offset is along n: straight under the plate's underside (its middle is half the plate's
    // thickness above that, along the stock's own normal)
    const along = off[0]! * n[0] + off[1]! * n[1] + off[2]! * n[2]
    expect(Math.hypot(...off.map((x, a) => x - along * n[a]!))).toBeLessThan(
      0.5 * 0.03 * 60 * Math.sin((12 * Math.PI) / 180) + 1e-6,
    )
    expect(along).toBeLessThan(-25)
    // the footprint: as long as the plate across the hinge, the plate's tilted width foreshortened
    const span = (ps: number[][], a: number) =>
      Math.max(...ps.map((p) => p[a]!)) - Math.min(...ps.map((p) => p[a]!))
    expect(span(base, 0)).toBeCloseTo(span(plate, 0), 3)
    expect(span(base, 0)).toBeLessThan(STOCK.length)
    // thin plates: under 2 mm here (3 % of the shorter side)
    const thick = (ps: number[][]) =>
      Math.max(...ps.map((p) => p[0]! * n[0] + p[1]! * n[1] + p[2]! * n[2])) -
      Math.min(...ps.map((p) => p[0]! * n[0] + p[1]! * n[1] + p[2]! * n[2]))
    expect(thick(base)).toBeCloseTo(0.03 * 60, 3)
  })
})
