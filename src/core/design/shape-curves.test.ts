// Shape curves in the shape model (DF455 Bézier segments, DF458 smooth corners): resolving through
// the real 2D port against the exact curves, the invariants with their item paths, effective
// smoothing on short edges, byte-identical shapes without the new fields, the DTO round trip and
// the design.shape.* commands with the new args.
// Spec: docs/modes/shape-curves.md
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { bezierPoint, bezierEndTangents } from '../geometry/2d/bezier'
import { smoothCornerExtent } from '../geometry/2d/clothoid'
import { elementPointAt } from '../geometry/2d/measure'
import { regionLoops, type Element } from '../geometry/2d/model'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import {
  arcStats,
  chainJoins,
  curveDeviation,
  sampleCurve,
} from '../geometry/2d/testing/curve-oracle'
import { CHORD_TOLERANCE } from '../geometry/model'
import { designSetup } from './design.fixture'
import {
  resolveDefinition,
  resolveShape,
  SHAPE_ELEMENTS_MAX,
  shapeFromDTO,
  shapeSummary,
  shapeToDTO,
  type ShapeDefinition,
} from './shape'
import { itemChain, smoothingOf } from './shape-items'
import { ShapeDtoSchema, ShapeItemDtoSchema, type ShapeDTO, type ShapeItem } from './shape.dto'

const port = nodeRegion2d()
type Item = ShapeItem<number>
type PathItem = Extract<Item, { kind: 'path' }>
type Seg = PathItem['segments'][number]
const L = (x: number, y: number): Seg => ({ kind: 'line', to: [x, y] })
type P = [number, number]
const B = (c1: P, c2: P, to: P): Seg => ({ kind: 'bezier', c1, c2, to })
const path = (start: P, segments: Seg[], extra: Partial<PathItem> = {}): PathItem => ({
  kind: 'path',
  op: 'add',
  start,
  segments,
  closed: true,
  ...extra,
})

/** Issues of one item (rule and parameter path). */
function issuesOf(item: Item): { rule: string; path: string }[] {
  const issues: { rule: string; path: (string | number)[] }[] = []
  itemChain(item, 0, issues as never)
  return issues.map((i) => ({ rule: i.rule, path: i.path.join('.') }))
}

function chainOf(item: Item): Element[] {
  const issues: unknown[] = []
  const c = itemChain(item, 0, issues as never)
  expect(issues).toEqual([])
  return [...c!.loop.elements]
}

const region = (def: ShapeDefinition) => {
  const r = expectOk(resolveShape(port, def))
  if (r.kind !== 'region') throw new Error('region expected')
  return r
}

describe('bezier segments resolve (DF455)', () => {
  // a D: a line up the left, a cubic bulging right back down
  const cubic = {
    p0: [0, 40] as P,
    c1: [30, 40] as P,
    c2: [30, 0] as P,
    p3: [0, 0] as P,
  }
  const dShape = path([0, 0], [L(0, 40), B(cubic.c1, cubic.c2, cubic.p3)])

  it('to lines and arcs within the chord tolerance of the exact curve, G1 along the curve', () => {
    const r = region([dShape])
    const loop = regionLoops(r.region)[0]!
    const curvePart = loop.elements.filter(
      (e) => !(e.kind === 'line' && Math.abs(e.a[0]) < 1e-9 && Math.abs(e.b[0]) < 1e-9),
    )
    const dev = curveDeviation(
      sampleCurve((t) => bezierPoint(cubic, t), 2000),
      curvePart,
    )
    expect(dev).toBeLessThanOrEqual(CHORD_TOLERANCE)
    expect(chainJoins(curvePart).kink).toBeLessThanOrEqual(2e-4)
    const s = shapeSummary(r)
    // the area of the exact outline (shoelace over dense samples of the curve, the line closes it)
    const pts = sampleCurve((t) => bezierPoint(cubic, t), 20000)
    let area = 0
    for (let i = 0; i + 1 < pts.length; i++)
      area += (pts[i]![0] * pts[i + 1]![1] - pts[i + 1]![0] * pts[i]![1]) / 2
    // within the chord tolerance along the curve's ≈ 60 mm
    expect(Math.abs(s.area - Math.abs(area))).toBeLessThan(CHORD_TOLERANCE * 60)
    expect(s.bounds.max[0]).toBeCloseTo(22.5, 2) // the cubic's furthest x: 3/4 of the handles
  })

  it('one vertex per bezier: a fillet index counts it as one segment', () => {
    // vertex 1 joins the two lines; vertex 2 is the line/curve join (D-se-5: rounds into the curve)
    const p = path([0, 0], [L(40, 0), L(40, 20), B([30, 40], [10, 40], [0, 20])], {
      fillets: [{ vertex: 1, radius: 3 }],
    })
    expect(issuesOf(p)).toEqual([])
    expect(issuesOf({ ...p, fillets: [{ vertex: 2, radius: 3 }] })).toEqual([])
    // the closing line's vertex 0 next to the curve's end (0, 20) → (0, 0): vertex 3 is the
    // curve/closing line join; a radius too large names the vertex's fillet
    expect(issuesOf({ ...p, fillets: [{ vertex: 3, radius: 3 }] })).toEqual([])
    expect(issuesOf({ ...p, fillets: [{ vertex: 3, radius: 300 }] })).toEqual([
      { rule: 'filletTooLarge', path: 'items.0.fillets.0.radius' },
    ])
  })

  it('a tangentArc after a bezier is tangent to its analytic end tangent', () => {
    const c = B([10, 10], [20, 10], [30, 0])
    const p = path([0, 0], [c, { kind: 'tangentArc', to: [40, -20] }, L(0, -20)])
    const els = chainOf(p)
    const arcEl = els.find((e) => e.a[0] === 30 && e.a[1] === 0)!
    expect(arcEl.kind).toBe('arc')
    const want = bezierEndTangents({ p0: [0, 0], c1: [10, 10], c2: [20, 10], p3: [30, 0] }).end
    const got = elementPointAt(arcEl, 0).tangent
    expect(Math.abs(got[0] * want[1] - got[1] * want[0])).toBeLessThan(1e-12)
  })

  it('a teardrop: one curve whose end is its start is a valid closed path', () => {
    const tear = path([0, 0], [B([40, 30], [-40, 30], [0, 0])])
    const r = region([tear])
    expect(shapeSummary(r).area).toBeGreaterThan(100)
  })

  it('an open path of curves resolves as a path (engraving)', () => {
    const r = expectOk(
      resolveShape(port, [path([0, 0], [B([5, 10], [15, -10], [20, 0])], { closed: false })]),
    )
    expect(r.kind).toBe('path')
  })
})

describe('bezier invariants', () => {
  it('segmentTooShort on the control polygon, not the chord', () => {
    expect(issuesOf(path([0, 0], [L(10, 0), B([10, 0], [10, 0.00002], [10, 0.00003])]))).toEqual([
      { rule: 'segmentTooShort', path: 'items.0.segments.1.to' },
    ])
  })

  it('bezierDegenerate: straight and running back over itself', () => {
    expect(
      issuesOf(path([0, 0], [L(0, 10), B([0, 20], [0, -5], [0, 5])], { closed: false })),
    ).toEqual([{ rule: 'bezierDegenerate', path: 'items.0.segments.1' }])
    // straight ahead without turning back: fine (one line)
    expect(issuesOf(path([0, 0], [B([3, 0], [6, 0], [9, 0])], { closed: false }))).toEqual([])
  })

  it('shapeSelfIntersects: a looping cubic in a closed path', () => {
    const loop = path([0, 0], [B([60, 40], [-10, 40], [50, 0]), L(50, -10), L(0, -10)])
    expect(issuesOf(loop).map((i) => i.rule)).toEqual(['shapeSelfIntersects'])
  })

  it('shapeElementsMax: a shape resolves to at most 20 000 lines and arcs', () => {
    // 19 995 lines and one tight S-curve fitted to ≈ 20 elements: one segment, many elements
    const segs: Seg[] = []
    for (let k = 1; k <= 19_995; k++) segs.push(L(k, k % 2))
    segs.push(B([19_995.6, 3], [19_996.4, -3], [19_997, 1]))
    const r = resolveDefinition(port, [path([0, 0], segs, { closed: false })])
    const e = r.unwrapErr()
    expect(e.issues[0]).toMatchObject({
      rule: 'shapeElementsMax',
      path: ['items', 0, 'segments'],
      params: { max: SHAPE_ELEMENTS_MAX },
    })
  })
})

describe('smooth corners (DF458)', () => {
  const square = (fillet: { radius: number; smooth?: number }) =>
    path([0, 0], [L(40, 0), L(40, 40), L(0, 40)], {
      fillets: [0, 1, 2, 3].map((vertex) => ({ vertex, ...fillet })),
    })

  it('a smoothed fillet keeps its radius as the smallest and grows its extent', () => {
    const els = chainOf(square({ radius: 5, smooth: 0.6 }))
    expect(arcStats(els).minRadius).toBeGreaterThanOrEqual(5 - 1e-3)
    // the first line leaves the corner at the smooth extent, not at r
    const p = smoothCornerExtent(Math.PI / 2, 0.6, 5)
    const bottom = els.find((e) => e.kind === 'line' && e.a[1] === 0 && e.b[1] === 0)!
    expect(bottom.a[0]).toBeCloseTo(p, 9)
    expect(bottom.b[0]).toBeCloseTo(40 - p, 9)
    expect(chainJoins(els).kink).toBeLessThanOrEqual(2e-4)
    // read as a pocket, the smoothed corners are inside corners of radius r (DFM unchanged)
    const r = region([square({ radius: 5, smooth: 0.6 })])
    expect(shapeSummary(r).smallestInsideRadius).toBeCloseTo(5, 3)
    expect(smoothingOf(square({ radius: 5, smooth: 0.6 }))).toEqual(
      [0, 1, 2, 3].map((i) => ({ path: ['fillets', i, 'smooth'], requested: 0.6, effective: 0.6 })),
    )
  })

  it('a pocket keeps r as its smallest inside radius', () => {
    const slot = path([0, 0], [L(30, 0), L(30, 30), L(0, 30)], {
      fillets: [{ vertex: 1, radius: 4, smooth: 1 }],
    })
    const r = region([slot])
    // read as a pocket, the convex corners are the inside ones: the smoothed one is ≥ 4
    expect(shapeSummary(r).smallestInsideRadius).toBe(0) // the sharp corners
    const els = regionLoops(r.region)[0]!.elements
    expect(arcStats(els).minRadius).toBeGreaterThanOrEqual(4 - 1e-3)
  })

  it('too little room lowers the smoothing (shared on a short edge), never an error', () => {
    // a 12 × 40 strip, r 5 at every corner: the 12 mm sides leave 1 mm each corner may grow
    const strip = path([0, 0], [L(12, 0), L(12, 40), L(0, 40)], {
      fillets: [0, 1, 2, 3].map((vertex) => ({ vertex, radius: 5, smooth: 1 })),
    })
    const used = smoothingOf(strip)
    expect(used).toHaveLength(4)
    for (const u of used) {
      expect(u.requested).toBe(1)
      expect(u.effective).toBeGreaterThan(0)
      expect(u.effective).toBeLessThan(1)
      expect(smoothCornerExtent(Math.PI / 2, u.effective, 5)).toBeLessThanOrEqual(6 + 1e-6)
    }
    expect(issuesOf(strip)).toEqual([])
    // the radius alone not fitting stays filletTooLarge
    expect(
      issuesOf({ ...strip, fillets: [{ vertex: 1, radius: 13, smooth: 0.5 }] }).map((i) => i.rule),
    ).toEqual(['filletTooLarge'])
  })

  it('smoothNeedsLines, smoothRange; a fillet beside a smoothed arc (D-se-5)', () => {
    const withArc = path([0, 0], [L(20, 0), { kind: 'arc', to: [20, 20], radius: 15, cw: false }])
    expect(issuesOf({ ...withArc, fillets: [{ vertex: 1, radius: 2, smooth: 0.5 }] })).toEqual([
      { rule: 'smoothNeedsLines', path: 'items.0.fillets.0.smooth' },
    ])
    // a plain fillet there is fine
    expect(issuesOf({ ...withArc, fillets: [{ vertex: 1, radius: 2 }] })).toEqual([])
    expect(issuesOf(square({ radius: 5, smooth: 1.5 }))[0]).toEqual({
      rule: 'smoothRange',
      path: 'items.0.fillets.0.smooth',
    })
    const smoothArc = path(
      [0, 0],
      [L(20, 0), { kind: 'arc', to: [30, 10], radius: 10, cw: false, smooth: 0.5 }, L(30, 30)],
    )
    // the arc ends tangent to the line after it: no corner there
    expect(issuesOf({ ...smoothArc, fillets: [{ vertex: 2, radius: 2 }] })).toEqual([
      { rule: 'filletNoCorner', path: 'items.0.fillets.0.radius' },
    ])
    // a corner beside it is rounded into its transition
    const cornered = path(
      [0, 0],
      [L(20, 0), { kind: 'arc', to: [30, 10], radius: 10, cw: false, smooth: 0.5 }, L(10, 30)],
    )
    expect(issuesOf({ ...cornered, fillets: [{ vertex: 2, radius: 2 }] })).toEqual([])
  })

  it('a smoothed arc keeps its ends and end tangents; its middle radius shrinks', () => {
    // a quarter arc of R 10 between two lines
    const arcSeg = (smooth?: number): Seg => ({
      kind: 'arc',
      to: [30, 10],
      radius: 10,
      cw: false,
      ...(smooth === undefined ? {} : { smooth }),
    })
    const open = { closed: false }
    const plain = chainOf(path([0, 0], [L(20, 0), arcSeg(), L(30, 30)], open))
    const smooth = chainOf(path([0, 0], [L(20, 0), arcSeg(0.8), L(30, 30)], open))
    // the lines are unchanged: same start and end of the arc
    expect(smooth[0]).toEqual(plain[0])
    expect(smooth.find((e) => e.kind === 'line' && e.a[0] === 30)).toEqual(
      plain.find((e) => e.kind === 'line' && e.a[0] === 30),
    )
    expect(chainJoins(smooth).kink).toBeLessThanOrEqual(2e-4)
    const r = arcStats(smooth).minRadius
    expect(r).toBeLessThan(10)
    expect(r).toBeGreaterThan(5)
    // a tangent arc smooths the same way
    const t = chainOf(
      path([0, 0], [L(20, 0), { kind: 'tangentArc', to: [30, 10], smooth: 0.8 }, L(30, 30)], open),
    )
    expect(t.length).toBe(smooth.length)
  })

  it('smoothSweep: arcs of 179° and more are refused', () => {
    const half = path([0, 0], [{ kind: 'arc', to: [20, 0], radius: 10, cw: true, smooth: 0.5 }])
    expect(issuesOf(half)).toEqual([{ rule: 'smoothSweep', path: 'items.0.segments.0.smooth' }])
  })

  it('rectangle and polygon cornerSmooth; a Round rectangle has no room to smooth', () => {
    const rect = (cornerSmooth?: number, cornerRadius = 4, width = 30): Item => ({
      kind: 'rectangle',
      op: 'add',
      center: [0, 0],
      length: 50,
      width,
      cornerRadius,
      ...(cornerSmooth === undefined ? {} : { cornerSmooth }),
    })
    const els = chainOf(rect(0.5))
    expect(arcStats(els).minRadius).toBeGreaterThanOrEqual(4 - 1e-3)
    expect(chainJoins(els).kink).toBeLessThanOrEqual(2e-4)
    expect(smoothingOf(rect(0.5))).toEqual([
      { path: ['cornerSmooth'], requested: 0.5, effective: 0.5 },
    ])
    // Round: r = 15 on a 30 wide rectangle leaves no straight to grow on
    expect(smoothingOf(rect(0.5, 15))[0]!.effective).toBe(0)
    expect(chainOf(rect(0.5, 15))).toEqual(chainOf(rect(undefined, 15)))
    const hex: Item = {
      kind: 'polygon',
      op: 'add',
      center: [0, 0],
      sides: 6,
      diameter: 40,
      cornerRadius: 3,
      cornerSmooth: 1,
    }
    const h = chainOf(hex)
    expect(arcStats(h).minRadius).toBeGreaterThanOrEqual(3 - 1e-3)
    expect(chainJoins(h).kink).toBeLessThanOrEqual(2e-4)
    expect(issuesOf({ ...hex, cornerSmooth: -0.1 })).toEqual([
      { rule: 'smoothRange', path: 'items.0.cornerSmooth' },
    ])
  })

  it('absent or 0 smoothing is byte-identical to today', () => {
    const rect: Item = {
      kind: 'rectangle',
      op: 'add',
      center: [1, 2],
      length: 50,
      width: 30,
      cornerRadius: 4,
      rotation: 20,
    }
    expect(chainOf({ ...rect, cornerSmooth: 0 })).toEqual(chainOf(rect))
    const sq = square({ radius: 5 })
    expect(chainOf(square({ radius: 5, smooth: 0 }))).toEqual(chainOf(sq))
    const a = path([0, 0], [L(20, 0), { kind: 'arc', to: [30, 10], radius: 10, cw: false }])
    const a0 = path(
      [0, 0],
      [L(20, 0), { kind: 'arc', to: [30, 10], radius: 10, cw: false, smooth: 0 }],
    )
    expect(chainOf(a0)).toEqual(chainOf(a))
  })
})

describe('DTO and commands', () => {
  const ui = uiSource()
  const items = [
    {
      kind: 'path',
      start: ['0', '0'],
      segments: [
        { kind: 'line', to: ['40', '0'] },
        { kind: 'line', to: ['40', '20'] },
        { kind: 'bezier', c1: ['30', '35'], c2: ['10', '35'], to: ['0', '20'] },
        { kind: 'arc', to: ['0', '0'], radius: '15', cw: true, smooth: '0.5' },
      ],
      fillets: [{ vertex: 1, radius: '3', smooth: '50 %' }],
    },
    {
      kind: 'rectangle',
      op: 'subtract',
      center: ['20', '8'],
      length: '10',
      width: '6',
      cornerRadius: '2',
      cornerSmooth: '0.3',
    },
    {
      kind: 'polygon',
      op: 'subtract',
      center: ['8', '10'],
      sides: '6',
      diameter: '5',
      cornerRadius: '0.5',
      cornerSmooth: '1',
    },
  ]

  it('design.shape.add takes bezier and smooth args; the DTO round-trips', async () => {
    const s = await designSetup({ services: { region2d: port } })
    await s.run('design.shape.add', { partId: s.partId, items })
    const dto = s.part().shapes![0]! as ShapeDTO
    expect(ShapeDtoSchema.safeParse(dto).success).toBe(true)
    const seg = dto.items[0]!.kind === 'path' ? dto.items[0]!.segments[2]! : undefined
    expect(seg).toMatchObject({ kind: 'bezier', c1: [{ source: '30' }, { source: '35' }] })
    const model = expectOk(shapeFromDTO(dto))
    expect(shapeToDTO(model)).toEqual(dto)
    for (const it of dto.items) expect(ShapeItemDtoSchema.safeParse(it).success).toBe(true)
    // smoothing is a scalar: "50 %" is 0.5
    const f = model.items[0]!.kind === 'path' ? model.items[0]!.fillets![0]!.smooth : undefined
    expect(f?.canonical).toBeCloseTo(0.5, 12)
    const got = expectOk(s.d.query('design.shape.get', { partId: s.partId, shapeId: 'shape1' }, ui))
      .value as { resolved?: { area: number; elements: number } }
    expect(got.resolved?.area).toBeGreaterThan(500)
  })

  it('refuses a bad curve with its item path; item.update edits a control point', async () => {
    const s = await designSetup({ services: { region2d: port } })
    await s.run('design.shape.add', { partId: s.partId, items })
    const e = await s.fail(
      'design.shape.item.update',
      {
        partId: s.partId,
        shapeId: 'shape1',
        index: 0,
        fillets: [{ vertex: 2, radius: '200' }],
      },
      'model.invariant',
    )
    expect(e.issues.map((i) => [i.rule, i.path.join('.')])).toContainEqual([
      'filletTooLarge',
      'items.0.fillets.0.radius',
    ])
    const segs = [...items[0]!.segments!]
    segs[2] = { kind: 'bezier', c1: ['30', '45'], c2: ['10', '45'], to: ['0', '20'] }
    await s.run('design.shape.item.update', {
      partId: s.partId,
      shapeId: 'shape1',
      index: 0,
      segments: segs,
    })
    const dto = s.part().shapes![0]!
    const seg = dto.items[0]!.kind === 'path' ? dto.items[0]!.segments[2]! : undefined
    expect(seg?.kind === 'bezier' && seg.c1[1].source).toBe('45')
    // the fillet's smooth stays
    expect(dto.items[0]!.kind === 'path' && dto.items[0]!.fillets![0]!.smooth?.source).toBe('50 %')
  })

  it('item.update sets a rectangle’s and a polygon’s cornerSmooth (the Shape Editor field, DF458)', async () => {
    const s = await designSetup({ services: { region2d: port } })
    await s.run('design.shape.add', { partId: s.partId, items })
    for (const index of [1, 2])
      await s.run('design.shape.item.update', {
        partId: s.partId,
        shapeId: 'shape1',
        index,
        cornerSmooth: '30%',
      })
    const dto = s.part().shapes![0]!
    for (const index of [1, 2]) {
      const it = dto.items[index]!
      expect('cornerSmooth' in it && it.cornerSmooth?.source).toBe('30%')
    }
  })
})
