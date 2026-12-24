// The polyline fitter of reference sections (DF60 P1): faceted circles, faceted fillets back to
// arcs within the tolerance, sharp corners kept, and the fit staying within the tolerance.
// Spec: docs/modes/reference-tools.md#test-plans (P1 section and fitting)
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../model'
import { fitClosedPolyline, fitOpenPolyline, MIN_ELEMENT } from './fit-polyline'
import { arcRadius, arcSweep, signedArea, type Element } from './model'
import { insideCorners } from '../shape-measure'

const TOL = 0.01
const opts = { tolerance: TOL, cornerAngle: (15 * Math.PI) / 180 }

const circle = (r: number, n: number, c: Vec2 = [3, -2]): Vec2[] =>
  Array.from({ length: n }, (_, k) => {
    const a = (2 * Math.PI * k) / n
    return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]
  })

/** A rectangle (counter-clockwise) with corner radius r, each corner `chords` facets. */
function roundedRect(w: number, h: number, r: number, chords: number): Vec2[] {
  const out: Vec2[] = []
  const corners: [Vec2, number][] = [
    [[w - r, r], -Math.PI / 2],
    [[w - r, h - r], 0],
    [[r, h - r], Math.PI / 2],
    [[r, r], Math.PI],
  ]
  for (const [c, start] of corners)
    for (let k = 0; k <= chords; k++) {
      const a = start + ((Math.PI / 2) * k) / chords
      out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)])
    }
  return out
}

/** Points along a straight edge, so the sides are polylines too. */
function densify(pts: Vec2[], step: number): Vec2[] {
  const out: Vec2[] = []
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length]!
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step))
    for (let k = 0; k < n; k++)
      out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n])
  })
  return out
}

const arcs = (els: readonly Element[]) => els.filter((e) => e.kind === 'arc')

describe('fitClosedPolyline', () => {
  it.each([32, 64, 256])('a faceted circle (%i chords) fits to one circle', (n) => {
    const r = 12.5
    const f = fitClosedPolyline(circle(r, n), opts)
    expect(f.circle).toBeDefined()
    // the chords' vertices lie on the circle: the least-squares circle is within the tolerance
    expect(Math.abs(f.circle!.radius - r)).toBeLessThan(TOL)
    expect(f.elements).toHaveLength(2)
    expect(f.maxDeviation).toBeLessThanOrEqual(TOL)
  })

  it('a D shape (a flat whose ends lie on the circle, no vertex along it) is not a circle', () => {
    const r = 3
    // 64 chords of the circle except a flat spanning 90° (x = r cos 45°)
    const pts: Vec2[] = Array.from({ length: 49 }, (_, k) => {
      const a = Math.PI / 4 + ((3 * Math.PI) / 2) * (k / 48)
      return [r * Math.cos(a), r * Math.sin(a)]
    })
    const f = fitClosedPolyline(pts, opts)
    expect(f.circle).toBeUndefined()
    expect(f.corners).toHaveLength(2)
    expect(f.elements.filter((e) => e.kind === 'line')).toHaveLength(1)
    expect(f.maxDeviation).toBeLessThanOrEqual(TOL)
  })

  it('a rounded rectangle r 4 (8 chords per corner) gives four arcs of r 4 ± 0.01', () => {
    const f = fitClosedPolyline(densify(roundedRect(40, 25, 4, 8), 2), opts)
    expect(f.circle).toBeUndefined()
    expect(f.corners).toHaveLength(0)
    const radii = arcs(f.elements).map(arcRadius)
    expect(radii.length).toBeGreaterThanOrEqual(4)
    for (const r of radii) expect(Math.abs(r - 4)).toBeLessThan(TOL)
    // read as a pocket, its smallest inside radius is the fitted 4, not 0
    const c = insideCorners([{ elements: f.elements }], 1)
    expect(Math.min(...c.map((x) => x.radius))).toBeCloseTo(4, 1)
    expect(c.every((x) => x.radius > 0)).toBe(true)
    expect(f.maxDeviation).toBeLessThanOrEqual(TOL)
    expect(f.elements.length).toBeLessThanOrEqual(12)
  })

  it.each([
    [5, 32],
    [3, 24],
    [5, 64],
  ])(
    'a finely faceted fillet R %i (%i chords) after a straight side reads its radius, not half (IM8-1)',
    (r, chords) => {
      // the tray fixture's pocket corners: one chord per side, the fillet's first facets within
      // the tolerance of the side's line, which the greedy fit used to run on into
      const f = fitClosedPolyline(roundedRect(50, 30, r, chords), opts)
      for (const x of arcs(f.elements).map(arcRadius)) expect(Math.abs(x - r)).toBeLessThan(TOL)
      const c = insideCorners([{ elements: f.elements }], 1)
      expect(Math.min(...c.map((x) => x.radius))).toBeCloseTo(r, 2)
      expect(f.maxDeviation).toBeLessThanOrEqual(TOL)
    },
  )

  it.each([24, 48])(
    'a fillet R 5 (%i chords) after a large arc reads its radius (IM8-1, the arc variant)',
    (chords) => {
      // the example's 6 mm recess: a pocket whose top side is a shallow arc R 100 (centre
      // (0, −60)) meeting the vertical sides through R 5 fillets internally tangent to it
      const R = 100
      const r = 5
      const cy = -60 + Math.sqrt((R - r) ** 2 - (40 - r) ** 2)
      const tip = Math.atan2(cy + 60, 40 - r) // direction of the tangent point from both centres
      const pts: Vec2[] = [
        [-40, 0],
        [40, 0],
      ]
      for (let k = 0; k <= chords; k++) {
        const a = (tip * k) / chords
        pts.push([40 - r + r * Math.cos(a), cy + r * Math.sin(a)])
      }
      const big = 120
      for (let k = 1; k < big; k++) {
        const a = tip + ((Math.PI - 2 * tip) * k) / big
        pts.push([R * Math.cos(a), -60 + R * Math.sin(a)])
      }
      for (let k = 0; k <= chords; k++) {
        const a = Math.PI - tip + (tip * k) / chords
        pts.push([-40 + r + r * Math.cos(a), cy + r * Math.sin(a)])
      }
      const f = fitClosedPolyline(pts, opts)
      expect(f.maxDeviation).toBeLessThanOrEqual(TOL)
      const c = insideCorners([{ elements: f.elements }], 1).filter((x) => x.radius > 0)
      expect(Math.min(...c.map((x) => x.radius))).toBeGreaterThan(r - 0.05)
    },
  )

  it('a sharp rectangle keeps four corners and no micro-arc', () => {
    const f = fitClosedPolyline(
      densify(
        [
          [0, 0],
          [30, 0],
          [30, 20],
          [0, 20],
        ],
        1,
      ),
      opts,
    )
    expect(f.corners).toHaveLength(4)
    expect(arcs(f.elements)).toHaveLength(0)
    expect(f.elements).toHaveLength(4)
    expect(insideCorners([{ elements: f.elements }], 1).every((x) => x.radius === 0)).toBe(true)
  })

  it('keeps the direction of the polyline and closes the chain', () => {
    const pts = densify(roundedRect(40, 25, 4, 8), 2).reverse()
    const f = fitClosedPolyline(pts, opts)
    expect(signedArea({ elements: f.elements })).toBeLessThan(0)
    for (let i = 0; i < f.elements.length; i++) {
      const a = f.elements[i]!.b
      const b = f.elements[(i + 1) % f.elements.length]!.a
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(1e-9)
    }
  })

  it('stays within the tolerance on a wavy outline with mixed curvature', () => {
    const pts: Vec2[] = Array.from({ length: 720 }, (_, k) => {
      const a = (2 * Math.PI * k) / 720
      const r = 30 + 2 * Math.sin(3 * a)
      return [r * Math.cos(a), r * Math.sin(a)]
    })
    const f = fitClosedPolyline(pts, opts)
    expect(f.maxDeviation).toBeLessThanOrEqual(TOL)
    expect(f.elements.length).toBeLessThan(pts.length / 4)
  })

  // A strip of facets cut at a slant gives long and short chords in turns (S8's feature-rich
  // heights): each vertex next to a long chord must not be read as a straight side meeting a
  // fillet, or every short chord becomes a tangent break with a sliver arc.
  it.each([
    ['in turns', [3, 0.1]],
    ['long, short, short', [3, 0.05, 0.05]],
  ])('a large arc sampled with long and short chords %s: few elements, no sliver', (_, steps) => {
    const R = 150
    const pts: Vec2[] = []
    let s = -40
    for (let k = 0; s <= 40; k++) {
      pts.push([R * Math.cos(s / R), R * Math.sin(s / R)])
      s += steps[k % steps.length]!
    }
    // closed by two lines through (100, 0): three sharp corners, not a circle
    pts.push([100, 0])
    const f = fitClosedPolyline(pts, opts)
    expect(f.maxDeviation).toBeLessThanOrEqual(TOL)
    expect(f.corners).toHaveLength(3)
    expect(f.elements.length).toBeLessThanOrEqual(6) // two lines and ≤ 4 arcs
    for (const e of f.elements) expect(MIN_ELEMENT).toBeLessThan(len(e))
  })
})

const len = (e: Element) =>
  e.kind === 'line'
    ? Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1])
    : Math.abs(arcSweep(e)) * arcRadius(e)

/** Distance of p from the polyline (its chords). */
function polylineDistance(p: Vec2, pts: readonly Vec2[]): number {
  let best = Infinity
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!
    const b = pts[i + 1]!
    const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
    const l2 = d[0] * d[0] + d[1] * d[1]
    const t =
      l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2))
    best = Math.min(best, Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1]))
  }
  return best
}

/** Largest distance of the elements (sampled every 2 µm) from the polyline. */
function elementsOff(els: readonly Element[], pts: readonly Vec2[]): number {
  let worst = 0
  for (const e of els) {
    const n = Math.max(2, Math.ceil(len(e) / 0.002))
    for (let k = 0; k <= n; k++) {
      let p: Vec2
      if (e.kind === 'line')
        p = [e.a[0] + ((e.b[0] - e.a[0]) * k) / n, e.a[1] + ((e.b[1] - e.a[1]) * k) / n]
      else {
        const r = arcRadius(e)
        const a = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0]) + (arcSweep(e) * k) / n
        p = [e.centre[0] + r * Math.cos(a), e.centre[1] + r * Math.sin(a)]
      }
      worst = Math.max(worst, polylineDistance(p, pts))
    }
  }
  return worst
}

/** A 3 mm line, a turn of radius r through `sweep`, a 3 mm line, sampled every h (a peel's shape). */
function lineArcLine(r: number, sweep: number, h: number): Vec2[] {
  const pts: Vec2[] = []
  for (let x = 0; x < 3 - 1e-9; x += h) pts.push([x, 0])
  const n = Math.max(1, Math.ceil((r * sweep) / h))
  for (let k = 0; k < n; k++) {
    const a = -Math.PI / 2 + (k / n) * sweep
    pts.push([3 + r * Math.cos(a), r + r * Math.sin(a)])
  }
  const end = -Math.PI / 2 + sweep
  const e: Vec2 = [3 + r * Math.cos(end), r + r * Math.sin(end)]
  for (let s = 0; s <= 3 + 1e-9; s += h)
    pts.push([e[0] - s * Math.sin(end), e[1] + s * Math.cos(end)])
  return pts
}

describe('fitOpenPolyline as a path (DF260)', () => {
  const pathOpts = { tolerance: TOL, cornerAngle: 0.6, path: { flatSagitta: TOL / 2 } }

  it('a sampled fit too keeps to a long chord where a line meets a small arc (DF1381)', () => {
    // every vertex was within the tolerance and the biarc 0.07 mm off the straight chord
    const pts = lineArcLine(0.3, Math.PI / 4, 0.1)
    const f = fitOpenPolyline(pts, { tolerance: TOL, cornerAngle: 0.6 })
    expect(f.maxDeviation).toBeLessThanOrEqual(TOL)
    expect(elementsOff(f.elements, pts)).toBeLessThanOrEqual(TOL)
  })

  it.each([0, 0.01, 0.03])(
    'straight sides between fillets stay straight, facets leaning %f rad (DF1381)',
    (lean) => {
      // a narrow slot, 150 long, whose fillets' last facets do not end quite along the sides:
      // the sides bulged by 1.5 mm and crossed each other
      const pts: Vec2[] = []
      const end = (cx: number, from: number) => {
        for (let k = 0; k <= 26; k++) {
          const a = from - lean + ((Math.PI + 2 * lean) * k) / 26
          pts.push([cx + 2.5 * Math.cos(a), 2.5 * Math.sin(a)])
        }
      }
      end(150, -Math.PI / 2)
      end(0, Math.PI / 2)
      const f = fitClosedPolyline(pts, opts)
      expect(elementsOff(f.elements, [...pts, pts[0]!])).toBeLessThanOrEqual(2 * TOL)
      expect(signedArea({ elements: f.elements })).toBeCloseTo(150 * 5 + Math.PI * 2.5 ** 2, -1)
    },
  )

  it.each(
    [0.3, 0.6, 1, 2].flatMap((r) =>
      [0.05, 0.1, 0.2].flatMap((h) => [45, 90, 135].map((deg) => [r, h, deg] as const)),
    ),
  )('keeps every element within the tolerance of the chords: r %s, h %s, %s°', (r, h, deg) => {
    const pts = lineArcLine(r, (deg * Math.PI) / 180, h)
    const f = fitOpenPolyline(pts, pathOpts)
    expect(elementsOff(f.elements, pts)).toBeLessThanOrEqual(TOL + 1e-6)
    expect(f.maxDeviation).toBeLessThanOrEqual(TOL)
    // a chain from the first vertex to the last
    expect(f.elements[0]!.a).toEqual(pts[0])
    expect(f.elements.at(-1)!.b).toEqual(pts.at(-1))
    for (let k = 1; k < f.elements.length; k++)
      expect(f.elements[k]!.a).toEqual(f.elements[k - 1]!.b)
  })

  it('fits flat arcs as their chords, measured: no arc with a sagitta under flatSagitta', () => {
    // a circle of 5 km radius: one long flat arc without the path option
    const pts: Vec2[] = Array.from({ length: 60 }, (_, k) => {
      const a = -Math.PI / 2 + (k * 0.2) / 5000
      return [5000 * Math.cos(a), 5000 + 5000 * Math.sin(a)]
    })
    const f = fitOpenPolyline(pts, pathOpts)
    expect(f.elements.every((e) => e.kind === 'line')).toBe(true)
    expect(elementsOff(f.elements, pts)).toBeLessThanOrEqual(TOL + 1e-6)
  })
})
