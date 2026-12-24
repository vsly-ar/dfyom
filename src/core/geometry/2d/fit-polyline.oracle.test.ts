// The polyline fit against the outline it was made from, sampled densely both ways (DF1392): a
// straight side stays within the tolerance along its length, a facet of a real arc within the
// tolerance and its own sagitta, and the reported deviation is no less than that.
// Spec: docs/modes/reference-tools.md#how-far-a-fit-may-run-df1392
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../model'
import { fitClosedPolyline } from './fit-polyline'
import { arcRadius, arcSweep, type Element } from './model'

const TOL = 0.01
const opts = { tolerance: TOL, cornerAngle: (15 * Math.PI) / 180 }

/** Seeded random numbers in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** An outline and, per chord (by its first vertex), how far the true curve runs from it. */
interface Source {
  readonly pts: Vec2[]
  readonly sag: number[]
}

/** A polygon with its corners rounded (radius under 0.2: sharp), facets of at most `step` rad. */
function rounded(
  poly: readonly Vec2[],
  radii: readonly number[],
  step: number,
  extra: () => number,
  jitter: () => number,
): Source {
  const n = poly.length
  const corners = poly.map((c, i) => {
    const p = poly[(i + n - 1) % n]!
    const q = poly[(i + 1) % n]!
    const lu = Math.hypot(c[0] - p[0], c[1] - p[1])
    const lv = Math.hypot(q[0] - c[0], q[1] - c[1])
    const u: Vec2 = [(c[0] - p[0]) / lu, (c[1] - p[1]) / lu]
    const v: Vec2 = [(q[0] - c[0]) / lv, (q[1] - c[1]) / lv]
    const turn = Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])
    const t = Math.tan(Math.abs(turn) / 2)
    const r = Math.min(radii[i]!, (0.45 * Math.min(lu, lv)) / t)
    if (r < 0.2 || Math.abs(turn) < 0.02) return { arc: [c], sag: 0 }
    const s = Math.sign(turn)
    const a: Vec2 = [c[0] - u[0] * r * t, c[1] - u[1] * r * t]
    const centre: Vec2 = [a[0] - u[1] * r * s, a[1] + u[0] * r * s]
    const from = Math.atan2(a[1] - centre[1], a[0] - centre[0])
    const k = Math.max(4, Math.ceil(Math.abs(turn) / step))
    const arc = Array.from({ length: k + 1 }, (_, m): Vec2 => {
      const g = from + (turn * m) / k
      return [centre[0] + r * Math.cos(g), centre[1] + r * Math.sin(g)]
    })
    return { arc, sag: r * (1 - Math.cos(turn / k / 2)) }
  })
  const pts: Vec2[] = []
  const sag: number[] = []
  corners.forEach(({ arc, sag: s }, i) => {
    arc.forEach((p, m) => {
      pts.push(p)
      sag.push(m + 1 < arc.length ? s : 0)
    })
    const a = arc[arc.length - 1]!
    const b = corners[(i + 1) % n]!.arc[0]!
    const k = extra()
    for (let m = 1; m < k; m++) {
      const f = m / k
      pts.push([a[0] + (b[0] - a[0]) * f + jitter(), a[1] + (b[1] - a[1]) * f + jitter()])
      sag.push(0)
    }
  })
  return { pts, sag }
}

function outline(seed: number): Source {
  const rnd = mulberry32(seed)
  const step = [0.05, 0.1, 0.2, 0.35][Math.floor(rnd() * 4)]!
  const split = rnd() < 0.5
  const extra = () => (split && rnd() < 0.6 ? 1 + Math.floor(rnd() * 4) : 1)
  const jitter = () => (split ? (rnd() - 0.5) * 1e-5 : 0)
  if (seed % 4 === 0) {
    // a slot
    const l = 5 + rnd() * 100
    const w = 1 + rnd() * 8
    const poly: Vec2[] = [
      [0, 0],
      [l, 0],
      [l, w],
      [0, w],
    ]
    return rounded(poly, [w, w, w, w], step, extra, jitter)
  }
  const angles = Array.from({ length: 4 + Math.floor(rnd() * 9) }, () => rnd() * 2 * Math.PI)
  angles.sort((a, b) => a - b)
  // near a circle (many shallow turns), a star, or a star with shallow kinks along its sides
  const spread = seed % 4 === 1 ? 0.05 : 0.8
  let poly = angles
    .map((a): Vec2 => {
      const r = 10 + 30 * (1 - spread * rnd())
      return [r * Math.cos(a), r * Math.sin(a)]
    })
    .filter((p, i, all) => {
      const q = all[(i + 1) % all.length]!
      return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1
    })
  if (seed % 4 === 3)
    poly = poly.flatMap((p, i): Vec2[] => {
      const q = poly[(i + 1) % poly.length]!
      const f = 0.2 + rnd() * 0.6
      const h = (rnd() - 0.5) * 0.15
      const d: Vec2 = [q[0] - p[0], q[1] - p[1]]
      return [p, [p[0] + d[0] * f - d[1] * h, p[1] + d[1] * f + d[0] * h]]
    })
  const radii = poly.map(() => (rnd() < 0.5 ? 0 : 0.5 + rnd() * 8))
  return rounded(poly, radii, step, extra, jitter)
}

function toSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
  const l2 = d[0] ** 2 + d[1] ** 2
  const t =
    l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2))
  return Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1])
}

/** Exact distance of `p` from an element. */
function toElement(p: Vec2, e: Element): number {
  if (e.kind === 'line') return toSegment(p, e.a, e.b)
  const sweep = arcSweep(e)
  const from = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
  const turn = 2 * Math.PI
  const at = Math.atan2(p[1] - e.centre[1], p[0] - e.centre[0])
  const rel = ((((at - from) * Math.sign(sweep)) % turn) + turn) % turn
  if (rel <= Math.abs(sweep))
    return Math.abs(Math.hypot(p[0] - e.centre[0], p[1] - e.centre[1]) - arcRadius(e))
  return Math.min(
    Math.hypot(p[0] - e.a[0], p[1] - e.a[1]),
    Math.hypot(p[0] - e.b[0], p[1] - e.b[1]),
  )
}

const between = (a: Vec2, b: Vec2, f: number): Vec2 => [
  a[0] + (b[0] - a[0]) * f,
  a[1] + (b[1] - a[1]) * f,
]

function onElement(e: Element, f: number): Vec2 {
  if (e.kind === 'line') return between(e.a, e.b, f)
  const g = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0]) + arcSweep(e) * f
  const r = arcRadius(e)
  return [e.centre[0] + r * Math.cos(g), e.centre[1] + r * Math.sin(g)]
}

/** The largest distance between the fit and its outline, both ways, past the facets' sagittas. */
function trueDeviation(els: readonly Element[], { pts, sag }: Source): number {
  const n = pts.length
  const steps = (l: number) => Math.max(4, Math.ceil(l / 0.3))
  let worst = 0
  for (const e of els) {
    const l =
      e.kind === 'line'
        ? Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1])
        : Math.abs(arcSweep(e)) * arcRadius(e)
    for (let k = 0, m = steps(l); k <= m; k++) {
      const p = onElement(e, k / m)
      let best = Infinity
      for (let i = 0; i < n; i++)
        best = Math.min(best, toSegment(p, pts[i]!, pts[(i + 1) % n]!) - sag[i]!)
      worst = Math.max(worst, best)
    }
  }
  for (let i = 0; i < n; i++) {
    const a = pts[i]!
    const b = pts[(i + 1) % n]!
    for (let k = 0, m = steps(Math.hypot(b[0] - a[0], b[1] - a[1])); k < m; k++) {
      const p = between(a, b, k / m)
      let best = Infinity
      for (const e of els) best = Math.min(best, toElement(p, e))
      worst = Math.max(worst, best - sag[i]!)
    }
  }
  return worst
}

/** What vertices cleaned away may add to a fit's own measure (mm). */
const CLEANED = 1e-4

describe('a fit stays at its outline (DF1392)', () => {
  it('a wall in two pieces after a shallow corner stays straight', () => {
    // two walls 3.7 mm apart, each with a vertex along it and a long side leaning 10° at one end:
    // the walls became arcs of R 3.8 and R 13, 0.88 mm off, and the fit said 0.01
    const pts: Vec2[] = [
      [0, 0],
      [0, -2.73],
      [0, -7.81],
      [1.2, -10.4],
      [3.7, -10.4],
      [3.7, -6.7],
      [3.7, -4.1],
      [3.7, 0.65],
      [0.2, 25],
      [-4, 25],
    ]
    const f = fitClosedPolyline(pts, opts)
    const off = trueDeviation(f.elements, { pts, sag: pts.map(() => 0) })
    expect(off).toBeLessThanOrEqual(TOL)
    expect(f.elements.every((e) => e.kind === 'line')).toBe(true)
  })

  it.each([
    [2, 0.048],
    [3, 0.108],
  ])('a flat of %i facets on a fine circle is no circle (%f mm lost)', (wide) => {
    const n = 64
    const pts = Array.from({ length: n - wide + 1 }, (_, k): Vec2 => {
      const a = (2 * Math.PI * (k + wide)) / n
      return [10 * Math.cos(a), 10 * Math.sin(a)]
    })
    const facet = 10 * (1 - Math.cos(Math.PI / n))
    const sag = pts.map((_, i) => (i + 1 < pts.length ? facet : 0))
    const f = fitClosedPolyline(pts, opts)
    expect(f.circle).toBeUndefined()
    // the flat's own facet's worth is allowed in doubt, no more
    expect(trueDeviation(f.elements, { pts, sag })).toBeLessThanOrEqual(TOL + facet)
  })

  it('a densely sampled arc is not cleaned away vertex by vertex', () => {
    // 1 µm apart on R 20: each vertex is on the chord of its neighbours, the arc is not
    const n = 15708
    const pts = Array.from({ length: n + 1 }, (_, k): Vec2 => {
      const a = ((Math.PI / 4) * k) / n
      return [20 * Math.cos(a), 20 * Math.sin(a)]
    })
    pts.push([0, 0])
    const f = fitClosedPolyline(pts, opts)
    expect(f.elements.filter((e) => e.kind === 'arc').length).toBeGreaterThan(0)
    for (const e of f.elements)
      if (e.kind === 'arc') expect(Math.abs(arcRadius(e) - 20)).toBeLessThan(0.1)
    expect(f.elements.length).toBeLessThanOrEqual(5)
  })

  it.each([8, 12, 16, 32, 64])('a circle of %i facets stays one circle', (n) => {
    const pts = Array.from({ length: n }, (_, k): Vec2 => {
      const a = (2 * Math.PI * k) / n
      return [15 * Math.cos(a), 15 * Math.sin(a)]
    })
    expect(fitClosedPolyline(pts, opts).circle?.radius).toBeCloseTo(15, 6)
  })

  it('random slots and outlines, fillets and split sides: within the tolerance all along', () => {
    let arcs = 0
    for (let seed = 0; seed < 160; seed++) {
      const source = outline(seed)
      const f = fitClosedPolyline(source.pts, opts)
      const off = trueDeviation(f.elements, source)
      expect(off, `seed ${seed}`).toBeLessThanOrEqual(TOL + CLEANED)
      expect(f.maxDeviation).toBeLessThanOrEqual(TOL)
      arcs += f.elements.filter((e) => e.kind === 'arc').length
    }
    // the fillets are arcs still
    expect(arcs).toBeGreaterThan(300)
  })
})
