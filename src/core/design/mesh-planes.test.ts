// The finder of flat tilted faces on meshes whose planes are known by hand: angles, directions,
// and what it refuses. Doc: docs/modes/reference-tools.md#4-slopes
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import {
  faceTriangles,
  meshPlanes,
  STEEP_MAX,
  type MeshPlane,
  type PlaneOptions,
} from './mesh-planes'
import { gridLines, heightFieldSoup } from './stl.testing'

const HEIGHT = 20
/** The body's top (z = 20) at the face. */
const DOWN = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -HEIGHT, 1]
const OPTIONS: PlaneOptions = {
  minArea: 1,
  limit: 64,
  fit: { tolerance: 0.01, cornerAngle: 15 },
}
const planes = (soup: readonly number[], o: Partial<PlaneOptions> = {}): readonly MeshPlane[] =>
  expectOk(meshPlanes(Float32Array.from(soup), DOWN, { ...OPTIONS, ...o }))
const reasons = (found: readonly MeshPlane[]) => [...new Set(found.map((f) => f.refusal))]
const rad = (deg: number) => (deg * Math.PI) / 180

/** 60 × 30 mm: level at the top to x = 20, down at `angle` over `run` mm, level again. */
const ramp = (angle: number, run: number) =>
  heightFieldSoup([0, 20, 20 + run, 60], [0, 30], (x) =>
    x <= 20 ? HEIGHT : HEIGHT - Math.min(x - 20, run) * Math.tan(rad(angle)),
  )
/** Turned about z by quarter turns, back into the first quadrant. */
const turned = (soup: readonly number[], quarters: number): number[] => {
  let s = [...soup]
  for (let q = 0; q < quarters; q++) {
    const h = Math.max(...s.filter((_, i) => i % 3 === 1))
    s = s.flatMap((_, i) => (i % 3 === 0 ? [h - s[i + 1]!, s[i]!, s[i + 2]!] : []))
  }
  return s
}

describe('meshPlanes', () => {
  it.each([
    [1, 30],
    [7.5, 30],
    [15, 30],
    [33.3, 25],
    [45, 15],
    [60, 10],
    [78, 4],
  ])('a slope of %d° between two level faces: its angle, depths and region', (angle, run) => {
    const found = planes(ramp(angle, run))
    expect(found).toHaveLength(1)
    const f = found[0]!
    expect(f.refusal).toBeUndefined()
    expect(f.plane!.hinge).toBe('uMin')
    expect(f.plane!.angle).toBeCloseTo(angle, 2)
    expect(f.top).toBeCloseTo(0, 4)
    expect(f.bottom).toBeCloseTo(run * Math.tan(rad(angle)), 3)
    expect(f.loops).toHaveLength(1)
    expect(f.loops[0]!.bounds.min).toEqual([expect.closeTo(20, 4), expect.closeTo(0, 4)])
    expect(f.loops[0]!.bounds.max).toEqual([expect.closeTo(20 + run, 4), expect.closeTo(30, 4)])
  })

  it('falls towards each of the four edges', () => {
    expect([0, 1, 2, 3].map((q) => planes(turned(ramp(15, 30), q))[0]!.plane)).toEqual([
      { hinge: 'uMin', angle: 15 },
      { hinge: 'vMin', angle: 15 },
      { hinge: 'uMax', angle: 15 },
      { hinge: 'vMax', angle: 15 },
    ])
  })

  it('both sides of a ridge and of a valley, and a saw of many slopes', () => {
    const ridge = planes(heightFieldSoup([0, 30, 60], [0, 30], (x) => 10 + (x === 30 ? 6 : 0)))
    expect(ridge.map((f) => f.plane!.hinge).sort()).toEqual(['uMax', 'uMin'])
    const saw = planes(heightFieldSoup(gridLines(0, 60, 6), [0, 30], (x) => 15 + (x % 20 ? 1 : 0)))
    expect(saw).toHaveLength(6)
    expect(reasons(saw)).toEqual([undefined])
  })

  it('a bevel at both sides of a wide top is two slopes', () => {
    const f = planes(heightFieldSoup([0, 10, 50, 60], [0, 30], (x) => (x % 60 ? HEIGHT : 17)))
    expect(reasons(f)).toEqual([undefined])
    expect(f).toHaveLength(2)
  })

  it('a slope that ends in a rounded foot stays a slope, the round does not become one', () => {
    // 20° down to a fillet of 5 mm that runs out level
    const [a, r] = [rad(20), 5]
    const foot = 40
    const arc = gridLines(0, 1, 10).map((k) => a * (1 - k))
    const xs = [0, ...arc.map((t) => foot - r * Math.sin(t)), 60]
    const z = (x: number) => {
      const start = foot - r * Math.sin(a)
      const low = 5
      if (x >= foot) return low
      if (x >= start) return low + r - Math.sqrt(r * r - (foot - x) ** 2)
      return low + r * (1 - Math.cos(a)) + (start - x) * Math.tan(a)
    }
    const f = planes(heightFieldSoup(xs, [0, 30], z))
    expect(f[0]!.refusal).toBeUndefined()
    expect(f[0]!.plane).toEqual({ hinge: 'uMin', angle: 20 })
    expect(f.slice(1).every((x) => x.refusal === 'curved')).toBe(true)
  })

  describe('a curved surface is not a plane', () => {
    const crown = (r: number) => (x: number) => HEIGHT - r + Math.sqrt(r * r - (x - 30) ** 2)
    it.each([12, 24, 60, 400])('a crown of radius 40 in %d facets', (n) => {
      const f = planes(heightFieldSoup(gridLines(0, 60, n), [0, 30], crown(40)))
      expect(f.length).toBeGreaterThan(3)
      expect(reasons(f)).toEqual(['curved'])
    })
    it('a flat crown of radius 400, a hollow and a wave', () => {
      const xs = gridLines(0, 60, 40)
      expect(reasons(planes(heightFieldSoup(xs, [0, 30], crown(400))))).toEqual(['curved'])
      const hollow = (x: number) => 30 - crown(40)(x)
      expect(reasons(planes(heightFieldSoup(xs, [0, 30], hollow)))).toEqual(['curved'])
      const wave = (x: number) => 15 + 3 * Math.sin(x / 6)
      expect(reasons(planes(heightFieldSoup(xs, [0, 30], wave)))).toEqual(['curved'])
    })
    it('a dome and a saddle', () => {
      const [xs, ys] = [gridLines(0, 60, 30), gridLines(0, 60, 30)]
      const dome = (x: number, y: number) =>
        HEIGHT - 60 + Math.sqrt(3600 - (x - 30) ** 2 - (y - 30) ** 2)
      expect(reasons(planes(heightFieldSoup(xs, ys, dome)))).toEqual(['curved'])
      const saddle = (x: number, y: number) => 12 + ((x - 30) ** 2 - (y - 30) ** 2) / 150
      expect(reasons(planes(heightFieldSoup(xs, ys, saddle)))).toEqual(['curved'])
    })
    it('a cone', () => {
      // facets that all have one tilt: a frustum of 24 sides, r 25 at the foot and 10 at the top
      const at = (r: number, z: number, k: number) => [
        30 + r * Math.cos((k * Math.PI) / 12),
        30 + r * Math.sin((k * Math.PI) / 12),
        z,
      ]
      const soup = Array.from({ length: 24 }, (_, k) => {
        const [a, b, c, d] = [at(25, 5, k), at(25, 5, k + 1), at(10, 20, k + 1), at(10, 20, k)]
        const [mid, low] = [
          [30, 30, 20],
          [30, 30, 5],
        ]
        return [a, b, c, a, c, d, d, c, mid, b, a, low].flat()
      }).flat() as number[]
      expect(reasons(planes(soup))).toEqual(['curved'])
    })
  })

  it('refuses a slope askew to the edges, one nearly upright and one that is covered', () => {
    const askew = heightFieldSoup([0, 60], [0, 30], (x, y) => 18 - 0.1 * x - 0.05 * y)
    expect(reasons(planes(askew))).toEqual(['askew'])
    expect(reasons(planes(ramp(STEEP_MAX + 5, 1)))).toEqual(['steep'])
    // the same slope with a plate floating over half of it
    const plate = heightFieldSoup([25, 60], [0, 30], () => 1).map((x, i) =>
      i % 3 === 2 ? x + 25 : x,
    )
    expect(reasons(planes([...ramp(15, 30), ...plate]))).toEqual(['covered'])
  })

  it('a slope beside a hole in the mesh is not judged', () => {
    const soup = ramp(15, 30)
    const flat = soup.slice()
    // drop the level top's two triangles: the slope's upper edge has no neighbour
    const open = Array.from({ length: flat.length / 9 }, (_, t) => flat.slice(9 * t, 9 * t + 9))
      .filter((t) => !(t[2] === HEIGHT && t[5] === HEIGHT && t[8] === HEIGHT))
      .flat()
    expect(reasons(planes(open))).toEqual(['open'])
  })

  it('one triangle asks for its own face, whatever it is', () => {
    const soup = ramp(15, 30)
    const answers = new Set(
      Array.from({ length: soup.length / 9 }, (_, triangle) => {
        const f = planes(soup, { triangle })
        expect(f).toHaveLength(1)
        return f[0]!.refusal ?? 'slope'
      }),
    )
    expect([...answers].sort()).toEqual(['away', 'level', 'slope', 'upright'])
  })
})

describe('faceTriangles: the face under the pointer', () => {
  it('takes the joined triangles of one plane, not another face in the same plane', () => {
    // two level tops at the same height, divided by a dip
    const soup = heightFieldSoup([0, 10, 20, 30, 40, 50], [0, 10, 20], (x) =>
      x === 20 || x === 30 ? 5 : 10,
    )
    const top = Array.from({ length: soup.length / 9 }, (_, t) => t).filter((t) =>
      [2, 5, 8].every((k) => soup[t * 9 + k] === 10),
    )
    expect(top).toHaveLength(8)
    const face = faceTriangles(soup, top[0]!, 0.01)
    expect(face.sort((a, b) => a - b)).toEqual(top.slice(0, 4))
    expect(faceTriangles(soup, 1e6, 0.01)).toEqual([])
  })
})
