// Signed distance to a mesh (DF60 P5, docs/modes/reference-tools.md#overlay-ui): for a closed
// mesh the sign from the angle-weighted pseudo-normal is right on faces, convex and concave edges
// and corners (and on the medial axis); for an open one the generalized winding number gives it,
// also in front of and behind the mesh's holes.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { MeshBvh, signedDistances } from './mesh-distance'
import { isClosed, weldSoup } from './reference-compare'
import { createStlParser, STL_LIMITS, StlPositions } from './stl'
import { boxSoup, ENCLOSURE_FULL_TRIANGLES, enclosureFullStl } from './stl.testing'

/** The L-shaped prism 0..20 × 0..10 ∪ 0..10 × 10..20, `h` high: one concave edge at (10, 10). */
function lPrism(h: number): number[] {
  const poly: [number, number][] = [
    [0, 0],
    [20, 0],
    [20, 10],
    [10, 10],
    [10, 20],
    [0, 20],
  ]
  const out: number[] = []
  // (0, 0) sees every vertex: a fan triangulates the L
  for (let i = 1; i + 1 < poly.length; i++) {
    const [a, b, c] = [poly[0]!, poly[i]!, poly[i + 1]!]
    out.push(...a, h, ...b, h, ...c, h) // top, counter-clockwise from above
    out.push(...a, 0, ...c, 0, ...b, 0) // bottom, reversed
  }
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!
    const b = poly[(i + 1) % poly.length]!
    out.push(...a, 0, ...b, 0, ...b, h, ...a, 0, ...b, h, ...a, h)
  }
  return out
}

describe('MeshBvh.within', () => {
  const l = new MeshBvh(lPrism(5))

  it('decides as closest does, also at the distance itself', () => {
    // a fixed sequence of points in and round the prism
    let seed = 1
    const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647
    let near = 0
    for (let i = 0; i < 2000; i++) {
      const p = [next() * 40 - 10, next() * 40 - 10, next() * 25 - 10] as const
      const { distance } = l.closest(...p)
      const hint = i % 3 === 0 ? -1 : i % l.triangles
      for (const r of [distance, distance * (1 - 1e-12), distance * (1 + 1e-12), 0.1, 3]) {
        const t = l.within(...p, r, hint)
        expect(t >= 0).toBe(distance <= r)
        if (t >= 0) near++
      }
    }
    expect(near).toBeGreaterThan(2000)
  })

  it('takes a point exactly at the threshold as within it', () => {
    for (const hint of [-1, 0, 5]) {
      expect(l.closest(5, 5, 5.5).distance).toBe(0.5)
      expect(l.within(5, 5, 5.5, 0.5, hint)).toBeGreaterThanOrEqual(0)
      expect(l.within(5, 5, 5.5, 0.4999999, hint)).toBe(-1)
    }
    expect(new MeshBvh([]).within(0, 0, 0, 1)).toBe(-1)
  })
})

describe('MeshBvh skips triangles by their planes and boxes, never a wrong one (DF1409)', () => {
  let seed = 3
  const next = (by: number): number =>
    ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * by
  const point = (by: number): [number, number, number] => [next(by), next(by), next(by)]
  /** Triangles of every kind: large ones, needles, some without area. */
  const soup: number[] = []
  for (let t = 0; t < 120; t++) {
    const [a, b, c] = [point(20), point(20), point(20)]
    const on = 0.5 + next(0.4)
    const thin = [1, 1, 1e-3, 1e-7, 0][t % 5]!
    // the third corner as good as on the edge of the other two
    soup.push(...a, ...b, ...c.map((x, k) => a[k]! + (b[k]! - a[k]!) * on * (1 - thin) + x * thin))
  }
  const mesh = new MeshBvh(soup)
  /** The distance to triangle `t`, near enough, from points all over it. */
  const sampled = (t: number, p: readonly number[]): number => {
    const n = 60
    let best = Infinity
    for (let i = 0; i <= n; i++)
      for (let j = 0; i + j <= n; j++) {
        const at = [0, 1, 2].map(
          (k) =>
            soup[9 * t + k]! +
            ((soup[9 * t + 3 + k]! - soup[9 * t + k]!) * i) / n +
            ((soup[9 * t + 6 + k]! - soup[9 * t + k]!) * j) / n,
        )
        best = Math.min(best, Math.hypot(at[0]! - p[0]!, at[1]! - p[1]!, at[2]! - p[2]!))
      }
    return best
  }

  it('closest is no farther than any point of any triangle, and within agrees', () => {
    for (let i = 0; i < 40; i++) {
      const p = point(25)
      const { distance, triangle } = mesh.closest(...p)
      let least = Infinity
      for (let t = 0; t < mesh.triangles; t++) least = Math.min(least, sampled(t, p))
      expect(distance).toBeLessThanOrEqual(least + 1e-9)
      // the points lie at most an edge / 60 apart
      expect(distance).toBeGreaterThan(least - 1.2)
      expect(mesh.isWithin(triangle, ...p, distance)).toBe(true)
      expect(mesh.within(...p, distance)).toBeGreaterThanOrEqual(0)
      expect(mesh.within(...p, distance * (1 - 1e-9))).toBe(-1)
    }
  })

  it('a clear segment has no point within the distance', () => {
    let clear = 0
    for (let i = 0; i < 3000; i++) {
      const a = point(25)
      const d = point(2)
      const b = [a[0] + d[0], a[1] + d[1], a[2] + d[2]] as const
      const r = 0.05 + Math.abs(next(1))
      if (!mesh.clear(a, b, r)) continue
      clear++
      for (let f = 0; f <= 1; f += 0.05)
        expect(mesh.within(a[0] + f * d[0], a[1] + f * d[1], a[2] + f * d[2], r)).toBe(-1)
    }
    expect(clear).toBeGreaterThan(300)
    expect(new MeshBvh([]).clear([0, 0, 0], [1, 0, 0], 1)).toBe(true)
  })
})

describe('MeshBvh.signedDistance', () => {
  const box = new MeshBvh(boxSoup(20, 10, 5))

  it('is negative inside, positive outside, the distance to the nearest face', () => {
    expect(box.signedDistance(10, 5, 2)).toBeCloseTo(-2)
    expect(box.signedDistance(10, 5, 7)).toBeCloseTo(2)
    expect(box.signedDistance(-1, 5, 2.5)).toBeCloseTo(1)
    expect(box.signedDistance(19.5, 5, 2.5)).toBeCloseTo(-0.5)
  })

  it('takes the sign right near convex edges and corners', () => {
    expect(box.signedDistance(21, 11, 2.5)).toBeCloseTo(Math.SQRT2)
    expect(box.signedDistance(21, 11, 6)).toBeCloseTo(Math.sqrt(3))
    expect(box.signedDistance(-1, -1, -1)).toBeCloseTo(Math.sqrt(3))
    expect(box.signedDistance(0.1, 0.1, 0.1)).toBeCloseTo(-0.1)
  })

  it('agrees with inside-the-box for points all around it', () => {
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 30 - 5
    for (let i = 0; i < 500; i++) {
      const [x, y, z] = [rnd(), rnd() / 2, rnd() / 4]
      const inside = x > 0 && x < 20 && y > 0 && y < 10 && z > 0 && z < 5
      const d = box.signedDistance(x, y, z)
      if (Math.abs(d) > 1e-6) expect(d < 0).toBe(inside)
    }
  })

  it('takes the sign right at a concave edge', () => {
    const l = new MeshBvh(lPrism(5))
    // nearest the concave edge from inside: the edge's pseudo-normal points into the notch
    expect(l.signedDistance(9, 9, 2.5)).toBeCloseTo(-Math.SQRT2)
    expect(l.signedDistance(11, 11, 2.5)).toBeCloseTo(1)
    expect(l.signedDistance(15, 15, 2.5)).toBeCloseTo(5)
  })

  it('on the medial axis (equally near two faces) the sign is still inside', () => {
    expect(box.signedDistance(10, 5, 2.5)).toBeCloseTo(-2.5)
    expect(box.signedDistance(5, 5, 2.5)).toBeCloseTo(-2.5)
  })

  it('signedDistances: one per vertex', () => {
    expect([...signedDistances(box, [10, 5, 2, 10, 5, 6])].map((d) => +d.toFixed(5))).toEqual([
      -2, 1,
    ])
  })
})

/** The enclosure's triangles (soup, as the STL lies: bottom at z 0, centred in x/y). */
function enclosureSoup(): Float32Array {
  const bytes = enclosureFullStl()
  const keep = new StlPositions(ENCLOSURE_FULL_TRIANGLES)
  const p = expectOk(createStlParser(bytes.length, STL_LIMITS, keep.add))
  expectOk(p.push(bytes))
  expectOk(p.finish())
  return keep.positions()
}

/**
 * `soup` with a hole: without the triangles wholly within `r` of `c` (`all`) or with any corner
 * there (`any`).
 */
function holed(
  soup: ArrayLike<number>,
  c: readonly number[],
  r: number,
  mode: 'all' | 'any',
): Float64Array {
  const out: number[] = []
  for (let t = 0; t < soup.length / 9; t++) {
    let inside = 0
    for (let k = 0; k < 3; k++) {
      const o = 9 * t + 3 * k
      if (Math.hypot(soup[o]! - c[0]!, soup[o + 1]! - c[1]!, soup[o + 2]! - c[2]!) < r) inside++
    }
    const gone = mode === 'all' ? inside === 3 : inside > 0
    if (!gone) for (let i = 0; i < 9; i++) out.push(soup[9 * t + i]!)
  }
  return Float64Array.from(out)
}

describe('MeshBvh.signedDistance on an open mesh (DF60: the sign near holes)', () => {
  // the box without its +x wall: an opening at x = 20
  const soup = boxSoup(20, 10, 5).slice(0, 9 * 10)
  const open = new MeshBvh(soup)
  const reversed = soup.slice()
  for (let t = 0; t < reversed.length / 9; t++)
    for (let a = 0; a < 3; a++) {
      const i = 9 * t + 3 + a
      const j = 9 * t + 6 + a
      ;[reversed[i], reversed[j]] = [reversed[j]!, reversed[i]!]
    }

  it('the winding number: 1 inside, 0 far outside, ½ in the opening', () => {
    expect(open.windingNumber(5, 5, 2.5)).toBeGreaterThan(0.9)
    expect(Math.abs(open.windingNumber(-30, 5, 2.5))).toBeLessThan(0.01)
    expect(open.windingNumber(20, 5, 2.5)).toBeCloseTo(0.5, 2)
    // far away the root's dipole stands for its triangles: still about 0 for a closed box
    expect(new MeshBvh(boxSoup(20, 10, 5)).windingNumber(300, 200, 100)).toBeCloseTo(0, 6)
  })

  it('in front of the opening is outside, just behind it inside', () => {
    expect(open.signedDistance(21, 5, 2.5, true)).toBeCloseTo(Math.hypot(1, 2.5))
    expect(open.signedDistance(19, 5, 2.5, true)).toBeCloseTo(-2.5)
    expect(open.signedDistance(19.5, 0.5, 0.5, true)).toBeCloseTo(-0.5)
    expect(open.signedDistance(10, 5, 1, true)).toBeCloseTo(-1)
    expect(open.signedDistance(10, 5, 6, true)).toBeCloseTo(1)
    expect([...signedDistances(open, [21, 5, 2.5, 19, 5, 2.5], true)].map(Math.sign)).toEqual([
      1, -1,
    ])
  })

  it('an inside-out open mesh gives the same signs', () => {
    const inv = new MeshBvh(reversed)
    expect(inv.signedDistance(21, 5, 2.5, true)).toBeGreaterThan(0)
    expect(inv.signedDistance(19, 5, 2.5, true)).toBeLessThan(0)
  })

  it('the enclosure with holes at a foot hole: signs as the closed mesh gives them', () => {
    const soup = enclosureSoup()
    const closed = weldSoup(Float64Array.from(soup))
    expect(isClosed(closed)).toBe(true)
    const truth = new MeshBvh(closed.positions, closed.triangles)
    // the countersink's mouth (bottom face and cone; the pseudo-normal got 5 points wrong) and
    // the bore wall (1 wrong); the foot hole at (88.53, 44.27), Ø 2.447, mouth Ø 4.861
    for (const [c, r, mode] of [
      [[88.53 + 2.43, 44.27, 0], 1.5, 'all'],
      [[88.53 + 1.22, 44.27, 1.5], 0.5, 'any'],
    ] as const) {
      const m = weldSoup(holed(soup, c, r, mode))
      expect(isClosed(m)).toBe(false)
      const open = new MeshBvh(m.positions, m.triangles)
      let wrong = 0
      let n = 0
      for (let i = -8; i <= 8; i++)
        for (let j = -8; j <= 8; j++)
          for (let k = -8; k <= 8; k++) {
            const [x, y, z] = [c[0] + i * 0.25, c[1] + j * 0.25, c[2] + k * 0.25]
            const d = truth.signedDistance(x, y, z)
            if (Math.abs(d) < 0.1) continue
            n++
            if (Math.sign(open.signedDistance(x, y, z, true)) !== Math.sign(d)) wrong++
          }
      expect(n).toBeGreaterThan(4000)
      expect(wrong).toBe(0)
    }
  })
})
