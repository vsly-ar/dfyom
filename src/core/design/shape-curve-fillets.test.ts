// Fillets beside Curves and smoothed arcs (D-se-5): a tangent circle of the fillet's radius against
// the neighbours' resolved runs. Radius exact, tangent (G1) to the resolved outline at both ends,
// within the chord tolerance of the stored curve (point and direction), the kept run part of the
// unfilleted one, refusals with the largest radius that fits, and no slow path.
// Spec: docs/modes/shape-curves.md#4-fillets-beside-curves-and-smoothed-arcs
import { describe, expect, it } from 'vitest'
import { bezierPoint, bezierTangent, type Cubic } from '../geometry/2d/bezier'
import { elementClosest, elementPointAt } from '../geometry/2d/measure'
import { arcRadius, type Element } from '../geometry/2d/model'
import { chainJoins, curveDeviation, sampleCurve } from '../geometry/2d/testing/curve-oracle'
import { CHORD_TOLERANCE, type Vec2 } from '../geometry/model'
import { itemChain, maxCornerRadius, smoothingOf } from './shape-items'
import type { ShapeItem } from './shape.dto'

type Item = ShapeItem<number>
type PathItem = Extract<Item, { kind: 'path' }>
type Seg = PathItem['segments'][number]
type P = [number, number]
const L = (x: number, y: number): Seg => ({ kind: 'line', to: [x, y] })
const B = (c1: P, c2: P, to: P): Seg => ({ kind: 'bezier', c1, c2, to })
const path = (start: P, segments: Seg[], extra: Partial<PathItem> = {}): PathItem => ({
  kind: 'path',
  op: 'add',
  start,
  segments,
  closed: true,
  ...extra,
})

type Issue = { rule: string; path: (string | number)[]; params?: Record<string, unknown> }

function resolve(item: Item): { elements: Element[]; issues: Issue[] } {
  const issues: Issue[] = []
  const c = itemChain(item, 0, issues as never)
  return { elements: c === undefined ? [] : [...c.loop.elements], issues }
}

function chainOf(item: Item): Element[] {
  const r = resolve(item)
  expect(r.issues).toEqual([])
  return r.elements
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1])
const radiusOf = (e: Element) => (e.kind === 'arc' ? arcRadius(e) : Number.NaN)
const angle = (a: Vec2, b: Vec2) =>
  Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]))

/** The fillet arc of radius `r` nearest `corner` and its index in the (cyclic) chain. */
function filletAt(els: Element[], r: number, corner: Vec2): number {
  let best = -1
  let bestD = Infinity
  els.forEach((e, k) => {
    if (e.kind !== 'arc' || Math.abs(arcRadius(e) - r) > 1e-9) return
    const d = dist(elementPointAt(e, 0.5).point, corner)
    if (d < bestD) {
      bestD = d
      best = k
    }
  })
  expect(best).toBeGreaterThanOrEqual(0)
  return best
}

/** Kink (rad) and gap (mm) where the fillet joins the chain before and after it. */
function filletJoins(els: Element[], k: number): { kink: number; gap: number } {
  const n = els.length
  const prev = els[(k - 1 + n) % n]!
  const f = els[k]!
  const next = els[(k + 1) % n]!
  return {
    kink: Math.max(
      angle(elementPointAt(prev, 1).tangent, elementPointAt(f, 0).tangent),
      angle(elementPointAt(f, 1).tangent, elementPointAt(next, 0).tangent),
    ),
    gap: Math.max(dist(prev.b, f.a), dist(f.b, next.a)),
  }
}

/** The parameter of the cubic's point nearest `p` (dense samples, then golden section). */
function nearestT(c: Cubic, p: Vec2): number {
  let t0 = 0
  let best = Infinity
  for (let k = 0; k <= 4000; k++) {
    const d = dist(bezierPoint(c, k / 4000), p)
    if (d < best) {
      best = d
      t0 = k / 4000
    }
  }
  let lo = Math.max(0, t0 - 1 / 4000)
  let hi = Math.min(1, t0 + 1 / 4000)
  for (let k = 0; k < 80; k++) {
    const m1 = lo + (hi - lo) / 3
    const m2 = hi - (hi - lo) / 3
    if (dist(bezierPoint(c, m1), p) < dist(bezierPoint(c, m2), p)) hi = m2
    else lo = m1
  }
  return (lo + hi) / 2
}

/** How far the fillet's end `p` (direction `dir`) is off the cubic, in position and direction. */
function offCurve(c: Cubic, p: Vec2, dir: Vec2): { at: number; by: number; turn: number } {
  const t = nearestT(c, p)
  return { at: t, by: dist(bezierPoint(c, t), p), turn: angle(bezierTangent(c, t), dir) }
}

/** Every point of `els` (sampled) lies on `of` within `tol`. */
function partOf(els: readonly Element[], of: readonly Element[], tol: number) {
  for (const e of els)
    for (let k = 0; k <= 8; k++) {
      const q = elementPointAt(e, k / 8).point
      expect(Math.min(...of.map((o) => dist(elementClosest(o, q), q)))).toBeLessThanOrEqual(tol)
    }
}

/** The bound on the fillet's direction against the stored curve (0.25°; measured ≈ 0.11°). */
const TURN_MAX = (0.25 * Math.PI) / 180

// a 40 × 15 lid with a Bézier arch: vertex 2 (20, 5) line → curve, vertex 3 (−20, 5) curve → line
const ARCH: Cubic = { p0: [20, 5], c1: [12, 20], c2: [-12, 20], p3: [-20, 5] }
const lid = (fillets: PathItem['fillets']) =>
  path([-20, -10], [L(20, -10), L(20, 5), B([12, 20], [-12, 20], [-20, 5])], { fillets })

describe('a fillet beside a Bézier (D-se-5)', () => {
  for (const r of [0.5, 3, 8, 16]) {
    it(`R ${r}: radius exact, G1 on the outline, on the curve within the chord tolerance`, () => {
      const els = chainOf(
        lid([
          { vertex: 2, radius: r },
          { vertex: 3, radius: r },
        ]),
      )
      expect(chainJoins(els).gap).toBeLessThan(1e-9)
      for (const [corner, curveEnd] of [
        [[20, 5], 'a'],
        [[-20, 5], 'b'],
      ] as const) {
        const k = filletAt(els, r, corner)
        const f = els[k]!
        expect(Math.abs(radiusOf(f) - r)).toBeLessThan(1e-9)
        const j = filletJoins(els, k)
        expect(j.kink).toBeLessThan(1e-9)
        expect(j.gap).toBeLessThan(1e-9)
        // the end on the curve: on it within the chord tolerance, along it within 0.25°
        const onCurve = curveEnd === 'a' ? f.b : f.a
        const dir = elementPointAt(f, curveEnd === 'a' ? 1 : 0).tangent
        const off = offCurve(ARCH, onCurve, dir)
        expect(off.by).toBeLessThanOrEqual(CHORD_TOLERANCE)
        expect(off.turn).toBeLessThan(TURN_MAX)
        // the line end: on the line, along it
        const onLine = curveEnd === 'a' ? f.a : f.b
        expect(Math.abs(onLine[0] - corner[0])).toBeLessThan(1e-9)
      }
      // the kept curve stays within the chord tolerance of the stored one (both ways)
      const ta = nearestT(ARCH, els[filletAt(els, r, [20, 5])]!.b)
      const tb = nearestT(ARCH, els[filletAt(els, r, [-20, 5])]!.a)
      const kept = els.slice(filletAt(els, r, [20, 5]) + 1, filletAt(els, r, [-20, 5]))
      expect(kept.length).toBeGreaterThan(0)
      expect(
        curveDeviation(
          sampleCurve((t) => bezierPoint(ARCH, ta + (tb - ta) * t), 1000),
          kept,
        ),
      ).toBeLessThanOrEqual(CHORD_TOLERANCE)
      partOf(kept, chainOf(lid([])), 1e-9)
      // the fillet circle stays off the curve's removed part (no gouge beyond the tolerance)
      for (const corner of [
        [20, 5],
        [-20, 5],
      ] as const) {
        const f = els[filletAt(els, r, corner)]!
        if (f.kind !== 'arc') throw new Error('arc expected')
        const pts = sampleCurve((t) => bezierPoint(ARCH, t), 2000)
        const inside = Math.min(...pts.map((q) => dist(q, f.centre)))
        expect(inside).toBeGreaterThan(r - CHORD_TOLERANCE)
      }
    })
  }

  it('a large fillet reaches past the fitted arc next to the corner', () => {
    const sharp = chainOf(lid([]))
    const els = chainOf(lid([{ vertex: 2, radius: 16 }]))
    // the curve's elements: arcs other than the fillet
    const onCurve = (e: Element) => e.kind === 'arc' && Math.abs(arcRadius(e) - 16) > 1e-9
    const before = sharp.filter(onCurve).length
    const after = els.filter(onCurve).length
    expect(after).toBeLessThan(before)
  })

  it('between two Béziers, and two fillets on one Curve share it', () => {
    // a lens of two curves meeting at sharp corners (0, 0) and (40, 0)
    const lens = (fillets: PathItem['fillets']) =>
      path([0, 0], [B([10, -12], [30, -12], [40, 0]), B([30, 12], [10, 12], [0, 0])], {
        fillets,
      })
    const cubics: Cubic[] = [
      { p0: [0, 0], c1: [10, -12], c2: [30, -12], p3: [40, 0] },
      { p0: [40, 0], c1: [30, 12], c2: [10, 12], p3: [0, 0] },
    ]
    const els = chainOf(
      lens([
        { vertex: 0, radius: 4 },
        { vertex: 1, radius: 4 },
      ]),
    )
    for (const corner of [
      [0, 0],
      [40, 0],
    ] as const) {
      const k = filletAt(els, 4, corner)
      const f = els[k]!
      expect(filletJoins(els, k).kink).toBeLessThan(1e-9)
      const [inCurve, outCurve] = corner[0] === 0 ? [cubics[1]!, cubics[0]!] : cubics
      const a = offCurve(inCurve!, f.a, elementPointAt(f, 0).tangent)
      const b = offCurve(outCurve!, f.b, elementPointAt(f, 1).tangent)
      expect(Math.max(a.by, b.by)).toBeLessThanOrEqual(CHORD_TOLERANCE)
      expect(Math.max(a.turn, b.turn)).toBeLessThan(TURN_MAX)
    }
  })

  it('refuses only when no circle fits: filletTooLarge with the largest radius that fits', () => {
    const r = resolve(lid([{ vertex: 2, radius: 40 }]))
    expect(r.issues.map((i) => [i.rule, i.path.join('.')])).toEqual([
      ['filletTooLarge', 'items.0.fillets.0.radius'],
    ])
    const max = r.issues[0]!.params!['max'] as number
    expect(max).toBeGreaterThan(8)
    expect(max).toBeLessThan(40)
    expect(resolve(lid([{ vertex: 2, radius: max }])).issues).toEqual([])
    expect(resolve(lid([{ vertex: 2, radius: max + 1e-3 }])).issues[0]?.rule).toBe('filletTooLarge')
    // the editor's bisection agrees
    expect(maxCornerRadius(lid([]), 2)).toBeCloseTo(max, 4)
  })

  it('a smooth join (tangent curve and line) has no corner to round', () => {
    const p = path([0, 0], [L(20, 0), B([30, 0], [30, 20], [20, 20]), L(0, 20)], {
      fillets: [{ vertex: 2, radius: 2 }],
    })
    expect(resolve(p).issues.map((i) => i.rule)).toEqual(['filletNoCorner'])
  })

  it("a fillet's Smoothing still needs lines on both sides", () => {
    expect(resolve(lid([{ vertex: 2, radius: 3, smooth: 0.5 }])).issues.map((i) => i.rule)).toEqual(
      ['smoothNeedsLines'],
    )
  })
})

describe('a fillet beside a smoothed arc (D-se-5)', () => {
  // the arched lid of the UX report: the arch a smoothed arc, sharp where it meets the sides
  const arched = (fillets: PathItem['fillets'], smooth = 0.5) =>
    path(
      [-20, -10],
      [L(20, -10), L(20, 5), { kind: 'arc', to: [-20, 5], radius: 30, cw: false, smooth }],
      { fillets },
    )

  for (const r of [1, 4]) {
    it(`R ${r}: consumes the transition; radius exact, G1, the rest of the arc as smoothed`, () => {
      const els = chainOf(
        arched([
          { vertex: 2, radius: r },
          { vertex: 3, radius: r },
        ]),
      )
      const sharp = chainOf(arched([]))
      for (const corner of [
        [20, 5],
        [-20, 5],
      ] as const) {
        const k = filletAt(els, r, corner)
        expect(Math.abs(radiusOf(els[k]!) - r)).toBeLessThan(1e-9)
        const j = filletJoins(els, k)
        expect(j.kink).toBeLessThan(1e-9)
        expect(j.gap).toBeLessThan(1e-9)
        // its ends on the smoothed outline
        partOf(
          [els[k]!].map((f) => ({ kind: 'line', a: f.a, b: f.a }) as Element),
          sharp,
          1e-9,
        )
        partOf(
          [els[k]!].map((f) => ({ kind: 'line', a: f.b, b: f.b }) as Element),
          sharp,
          1e-9,
        )
      }
      const kept = els.slice(filletAt(els, r, [20, 5]) + 1, filletAt(els, r, [-20, 5]))
      partOf(kept, sharp, 1e-9)
      // the arc keeps its smoothing
      expect(
        smoothingOf(
          arched([
            { vertex: 2, radius: r },
            { vertex: 3, radius: r },
          ]),
        ),
      ).toEqual([{ path: ['segments', 2, 'smooth'], requested: 0.5, effective: 0.5 }])
    })
  }

  it('Smoothing beside a filleted corner is no longer refused', () => {
    for (const s of [0.1, 1])
      expect(resolve(arched([{ vertex: 2, radius: 3 }], s)).issues).toEqual([])
  })
})

describe('no slow path', () => {
  it('a 200-curve zigzag with a fillet at every corner resolves within 3× its sharp time', () => {
    const segs: Seg[] = []
    for (let k = 0; k < 200; k++) {
      const x = (k + 1) * 4
      const y = k % 2 === 0 ? 6 : 0
      segs.push(B([x - 3, y + 1], [x - 1, y - 1], [x, y]))
    }
    segs.push(L(800, -20), L(0, -20))
    const open = path([0, 0], segs)
    const fillets = Array.from({ length: 199 }, (_, k) => ({ vertex: k + 1, radius: 0.3 }))
    const time = (item: Item) => {
      const t0 = performance.now()
      for (let k = 0; k < 3; k++) resolve(item)
      return (performance.now() - t0) / 3
    }
    time(open) // warm the fit memo
    const sharp = time(open)
    const filleted = time({ ...open, fillets })
    expect(resolve({ ...open, fillets }).issues).toEqual([])
    expect(filleted).toBeLessThan(Math.max(3 * sharp, 50))
  })

  it('a refused fillet beside a long run finds its max quickly', () => {
    const t0 = performance.now()
    const r = resolve(lid([{ vertex: 2, radius: 500 }]))
    expect(r.issues[0]?.rule).toBe('filletTooLarge')
    expect(performance.now() - t0).toBeLessThan(200)
  })
})
