// Spec: docs/architecture/geometry.md#edges-of-the-part
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Element } from './2d/model'
import { nodeRegion2d } from './2d/testing/node-wasm'
import { evaluateStep } from './evaluate'
import type { Direction } from './face'
import { loadManifold } from './manifold'
import type { OperationGeometry, PartGeometryInput, Shape } from './model'
import { edgePoints } from './edge-points'
import { drawnEdges, partEdges, type PartEdge, type SolidEdge } from './part-edges'
import { planeFrame, type PlaneGeometry } from './plane'
import type { SolidKernel } from './solid-port'
import { offShape, surfaceShapes } from './surface-shape'
import { testPart } from './testing/test-part'

let kernel: SolidKernel
const region2d = nodeRegion2d()

beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const STOCK = { length: 100, width: 60, thickness: 20 }
type Kind<K extends OperationGeometry['kind']> = Extract<OperationGeometry, { kind: K }>

const rect = (x: number, y: number, length: number, width: number, cornerRadius = 0): Shape => ({
  center: [x, y],
  contour: { kind: 'rectangle', length, width, cornerRadius },
})
const pocket = (
  id: string,
  shape: Shape,
  depth: number,
  more: Partial<Kind<'pocket'>> = {},
): Kind<'pocket'> => ({ kind: 'pocket', id, onZ: 0, shape, depth, floorRadius: 0, ...more })
const NO_TABS = { count: 0, width: 8, thickness: 3 }
const outline = (shape: Shape, more: Partial<Kind<'profile'>> = {}): Kind<'profile'> => ({
  kind: 'profile',
  id: 'profile1',
  shape,
  side: 'outside',
  slotWidth: 6,
  tabs: NO_TABS,
  ...more,
})
const hole = (depth?: number): Kind<'drilling'> => ({
  kind: 'drilling',
  id: 'drill1',
  onZ: 0,
  center: [50, 30],
  diameter: 8,
  bottom: depth === undefined ? { kind: 'through' } : { kind: 'flat', depth },
})
const line = (ax: number, ay: number, bx: number, by: number): Element => ({
  kind: 'line',
  a: [ax, ay],
  b: [bx, by],
})
/** A 40 × 30 pocket about a round island of radius 5. */
const ISLAND: Shape = {
  center: [50, 30],
  contour: {
    kind: 'region',
    region: {
      pieces: [
        {
          outer: {
            elements: [
              line(-20, -15, 20, -15),
              line(20, -15, 20, 15),
              line(20, 15, -20, 15),
              line(-20, 15, -20, -15),
            ],
          },
          holes: [
            { elements: [{ kind: 'arc', a: [5, 0], b: [5, 0], centre: [0, 0], ccw: false }] },
          ],
        },
      ],
    },
  },
}
/** 40 mm straight, then a quarter arc of radius 10. */
const BENT: Shape = {
  center: [50, 30],
  contour: {
    kind: 'path',
    path: {
      elements: [
        line(-20, 0, 20, 0),
        { kind: 'arc', a: [20, 0], b: [30, 10], centre: [20, 10], ccw: true },
      ],
    },
  },
}

const solidOf = (input: PartGeometryInput) =>
  expectOk(kernel.withSolids((s) => evaluateStep(input, s, undefined, region2d)))
function edgesOf(operations: OperationGeometry[], direction: Direction = '+z'): PartEdge[] {
  const input: PartGeometryInput = { stock: STOCK, operations }
  return partEdges(solidOf(input), input).filter((e) => e.direction === direction)
}
/** The edges along an operation's walls. */
const of = (edges: readonly PartEdge[], owner: string) =>
  edges.filter((e) => e.wall.startsWith(`${owner}.`))
const total = (edges: readonly PartEdge[]) => edges.reduce((sum, e) => sum + e.length, 0)
/** Every height the edges have, highest first (a run's ends are the mesh's, to 1e-6). */
const heights = (edges: readonly PartEdge[]) =>
  [...new Set(edges.flatMap((e) => e.points.map((p) => Math.round(p[2] * 1e6) / 1e6 + 0)))].sort(
    (a, b) => b - a,
  )
/** Length per face. */
const perFace = (edges: readonly PartEdge[]) => {
  const out: Record<string, number> = {}
  for (const e of edges) out[e.face] = (out[e.face] ?? 0) + e.length
  return out
}

describe('the edges of the part', () => {
  it('finds a rim side by side, exact in length and height', () => {
    const rim = of(edgesOf([pocket('pocket1', rect(50, 30, 40, 20, 4), 5)]), 'pocket1')
    expect(rim.map((e) => [e.wall, e.face, e.element?.kind])).toEqual([
      ...[0, 1, 2, 3].map((i) => [`pocket1.wall[${i}]`, 'stock.top', 'line']),
      ...[0, 1, 2, 3].map((i) => [`pocket1.corner[${i}]`, 'stock.top', 'arc']),
    ])
    expect(total(rim)).toBeCloseTo(2 * (32 + 12) + 8 * Math.PI, 4)
    expect(heights(rim)).toEqual([0])
    const corner = rim[4]!
    expect(corner.ends).toEqual(['pocket1.wall[3]', 'pocket1.wall[0]'])
    // its points lie on the arc itself, not on the mesh's chords
    const centre = corner.element?.kind === 'arc' ? corner.element.centre : [0, 0]
    for (const [u, v] of corner.points)
      expect(Math.hypot(u - centre[0]!, v - centre[1]!)).toBeCloseTo(4, 9)
  })

  it('has the air on the left, seen from the tool', () => {
    const edges = edgesOf([pocket('pocket1', rect(50, 30, 40, 20), 5)])
    const left = (e: PartEdge) => {
      const [a, b] = [e.points[0]!, e.points.at(-1)!]
      return [(a[0] + b[0]) / 2 - (b[1] - a[1]) / 100, (a[1] + b[1]) / 2 + (b[0] - a[0]) / 100]
    }
    for (const e of edges) {
      const [u, v] = left(e)
      const inPocket = Math.abs(u! - 50) < 20 && Math.abs(v! - 30) < 10
      const outside = u! < 0 || u! > 100 || v! < 0 || v! > 60
      expect(e.wall.startsWith('stock') ? outside : inPocket, e.wall).toBe(true)
    }
  })

  it('finds an island and a round mouth as closed runs', () => {
    const island = of(edgesOf([pocket('pocket1', ISLAND, 5)]), 'pocket1')
    expect(island).toHaveLength(5)
    const round = island.find((e) => e.ends === null)!
    expect(round.wall).toBe('pocket1.corner[4]')
    expect(round.length).toBeCloseTo(10 * Math.PI, 4)
    expect(round.points[0]).toEqual(round.points.at(-1))
    for (const d of ['+z', '-z'] as const) {
      const mouth = of(edgesOf([hole()], d), 'drill1')
      expect(mouth).toHaveLength(1)
      expect(mouth[0]!.length).toBeCloseTo(8 * Math.PI, 4)
    }
  })

  it('splits an outline at a step, one run per floor', () => {
    // C5: a 6 mm deep pocket under x < 30, the outline from x = 10
    const edges = of(
      edgesOf([pocket('pocket1', rect(15, 30, 30, 80), 6), outline(rect(50, 30, 80, 40, 3))]),
      'profile1',
    )
    const corners = 3 * Math.PI
    expect(perFace(edges)).toEqual({
      'stock.top': expect.closeTo(2 * 57 + 34 + corners, 4),
      'pocket1.floor': expect.closeTo(2 * 17 + 34 + corners, 4),
    })
    expect(heights(edges.filter((e) => e.face === 'stock.top'))).toEqual([0])
    expect(heights(edges.filter((e) => e.face === 'pocket1.floor'))).toEqual([-6])
    const low = edges.find((e) => e.wall === 'profile1.wall[0]' && e.face === 'pocket1.floor')!
    expect(new Set(low.ends)).toEqual(new Set(['pocket1.wall[1]', 'profile1.corner[0]']))
  })

  it('follows a sloped floor', () => {
    const gradient = [0.2, 0] as const
    const sloped = pocket('pocket1', rect(9, 30, 18.2, 70), 3.64, {
      slope: { gradient, z0: -3.64 },
    })
    const edges = of(edgesOf([sloped, outline(rect(9, 30, 8, 30))]), 'profile1')
    // up the slope from u = 5 to u = 13, and level across it
    expect(heights(edges)).toEqual([-1.04, -2.64])
    expect(edges.map((e) => e.length).sort((a, b) => a - b)).toEqual([
      expect.closeTo(8 * Math.hypot(1, 0.2), 4),
      expect.closeTo(8 * Math.hypot(1, 0.2), 4),
      expect.closeTo(30, 4),
      expect.closeTo(30, 4),
    ])
  })

  it('puts an edge where a cut left it', () => {
    // C3b: a wider pocket lowers the whole rim
    const deep = pocket('pocket1', rect(50, 30, 40, 20), 10)
    const wide = pocket('pocket2', rect(50, 30, 60, 40), 4)
    const rim = of(edgesOf([deep, wide]), 'pocket1')
    expect([heights(rim), perFace(rim)]).toEqual([
      [-4],
      { 'pocket2.floor': expect.closeTo(120, 4) },
    ])
    // C7: a hole from the stock's top, faced 1 mm
    const mouth = of(edgesOf([hole(12), { kind: 'facing', id: 'facing1', depth: 1 }]), 'drill1')
    expect(mouth.map((e) => [e.face, e.ends])).toEqual([['facing1.floor', null]])
    expect(heights(mouth)).toEqual([-1])
    // C10: a pocket from the front lowers the top to −3 along 34 mm of the rim
    const side = pocket('pocket2', rect(47, 18.5, 34, 3), 25, { direction: '-y' })
    const lowered = of(edgesOf([pocket('pocket1', rect(50, 30, 40, 20), 5), side]), 'pocket1')
    expect(perFace(lowered)['pocket2.wall[0]']).toBeCloseTo(34, 4)
    expect(heights(lowered)).toEqual([0, -3])
  })

  it('finds the exit of a cut from below, from the side its face looks to', () => {
    // C4: 17 mm up from the bottom, through the floor of a 5 mm deep pocket
    const operations = [
      pocket('pocket1', rect(50, 30, 40, 20), 5),
      pocket('pocket2', rect(30, 30, 10, 40), 17, { direction: '-z' }),
    ]
    const top = edgesOf(operations)
    expect(perFace(of(top, 'pocket1'))).toEqual({ 'stock.top': expect.closeTo(120, 4) })
    const exit = of(top, 'pocket2')
    expect(exit.map((e) => [e.wall, e.face])).toEqual([['pocket2.wall[1]', 'pocket1.floor']])
    expect([exit[0]!.length, heights(exit)]).toEqual([expect.closeTo(20, 4), [-5]])
    const below = edgesOf(operations, '-z')
    expect(perFace(of(below, 'pocket2'))).toEqual({ 'stock.bottom': expect.closeTo(100, 4) })
    expect(heights(of(below, 'pocket1'))).toEqual([-17])
  })

  it('keeps the bottom edge of a through pocket at the bottom', () => {
    // C9: the pocket starts on a facing's floor
    const operations: OperationGeometry[] = [
      { kind: 'facing', id: 'facing1', depth: 0.5 },
      pocket('pocket1', rect(50, 30, 30, 20), 19.5, { onZ: -0.5, through: true }),
    ]
    expect(perFace(of(edgesOf(operations, '-z'), 'pocket1'))).toEqual({
      'stock.bottom': expect.closeTo(100, 4),
    })
    expect(perFace(of(edgesOf(operations), 'pocket1'))).toEqual({
      'facing1.floor': expect.closeTo(100, 4),
    })
  })

  it('looks at a side face the same way', () => {
    const edges = edgesOf([pocket('pocket1', rect(50, 10, 40, 8), 6, { direction: '-y' })], '-y')
    expect(perFace(of(edges, 'pocket1'))).toEqual({ 'stock.side[0]': expect.closeTo(96, 4) })
    expect(total(of(edges, 'stock'))).toBeCloseTo(2 * (100 + 20), 4)
    expect(heights(edges)).toEqual([0])
  })

  it('offers no edge under material', () => {
    // the pocket's side walls look along x and y, but no tool comes to them from there
    const operations = [pocket('pocket1', rect(50, 30, 40, 20), 5)]
    for (const d of ['+x', '-x', '+y', '-y'] as const)
      expect(
        edgesOf(operations, d).every((e) => e.face.startsWith('stock.side')),
        d,
      ).toBe(true)
  })

  it('takes touching pockets as one opening', () => {
    const left = pocket('pocket1', rect(30, 30, 20, 20), 5)
    // the second starts where the first ends, once exactly and once 0.01 mm to the side
    for (const v of [30, 30.01]) {
      const edges = edgesOf([left, pocket('pocket2', rect(50, v, 20, 20), 5)])
      const rim = [...of(edges, 'pocket1'), ...of(edges, 'pocket2')]
      expect(rim.map((e) => e.wall)).toEqual([
        ...['wall[0]', 'wall[2]', 'wall[3]'].map((w) => `pocket1.${w}`),
        ...['wall[0]', 'wall[1]', 'wall[2]'].map((w) => `pocket2.${w}`),
      ])
      expect(total(rim)).toBeCloseTo(120, 4)
    }
  })

  it('leaves out tabs, offcuts and bevels', () => {
    const tabs = { count: 4, width: 8, thickness: 3 }
    const operations = [outline(rect(50, 30, 80, 40), { tabs })]
    const top = edgesOf(operations)
    expect(top.every((e) => e.wall.startsWith('profile1.wall'))).toBe(true)
    expect(total(top)).toBeCloseTo(240, 4)
    // below, the outline is open where a tab holds it
    const below = edgesOf(operations, '-z')
    expect(total(below)).toBeCloseTo(240 - 4 * 8, 4)
    expect(below.every((e) => e.ends!.some((s) => s.includes('.tab[')))).toBe(true)
  })

  it('tells the sides of a groove from its round ends', () => {
    const groove = outline(BENT, { side: 'on', depth: 3 })
    const edges = of(edgesOf([groove]), 'profile1')
    expect(edges.filter((e) => e.element?.kind === 'line').map((e) => e.length)).toEqual([
      expect.closeTo(40, 4),
      expect.closeTo(40, 4),
    ])
    const arcs = edges.filter((e) => e.element?.kind === 'arc').map((e) => e.length)
    expect(arcs.sort((a, b) => a - b)).toEqual([
      expect.closeTo(3 * Math.PI, 3),
      expect.closeTo(3 * Math.PI, 3),
      expect.closeTo((7 * Math.PI) / 2, 3),
      expect.closeTo((13 * Math.PI) / 2, 3),
    ])
  })

  it('gives the same edges whatever the order of the cuts', () => {
    const operations = [
      pocket('pocket1', rect(15, 30, 30, 80), 6),
      pocket('pocket2', rect(40, 30, 40, 20, 4), 3),
      hole(12),
      outline(rect(50, 30, 80, 40, 3)),
    ]
    const key = (edges: readonly PartEdge[]) =>
      edges.map((e) => `${e.wall} ${e.face} ${e.length.toFixed(3)} ${heights([e])}`).sort()
    expect(key(edgesOf([...operations].reverse()))).toEqual(key(edgesOf(operations)))
  })
})

describe('the edges as drawn (DF1188)', () => {
  const PLANE: PlaneGeometry = { id: 'plane1', face: '+z', hinge: 'uMin', angle: 15 }
  const drawn = (operations: OperationGeometry[], exact = true): SolidEdge[] => {
    const input: PartGeometryInput = { stock: STOCK, operations }
    return drawnEdges(solidOf(input), exact ? input : undefined)
  }
  const at = (edges: readonly SolidEdge[], a: string, b: string) =>
    edges.filter((e) => e.surfaces.includes(a) && e.surfaces.includes(b))
  const kinds = (edges: readonly SolidEdge[]) => edges.map((e) => e.kind).sort()
  const points = (e: SolidEdge, kind: string) =>
    edgePoints(e)
      .filter((p) => p.kind === kind)
      .map((p) => p.at.map((x) => Math.round(x * 1e6) / 1e6 + 0))

  it('has the stock box and a pocket: rim, floor and upright edges', () => {
    const edges = drawn([pocket('pocket1', rect(50, 30, 40, 20, 4), 5)])
    const own = edges.filter((e) => e.surfaces.some((s) => s.startsWith('pocket1')))
    expect(edges.length - own.length).toBe(12)
    // a line and an arc per side and corner, at the rim and the floor; tangent joins are no edges
    expect(kinds(own)).toEqual([...Array(8).fill('arc'), ...Array(8).fill('line')])
  })

  it.each([true, false])('reads a corner arc and a side (exact shapes: %s)', (exact) => {
    const digits = exact ? 6 : 1
    const edges = drawn([pocket('pocket1', rect(50, 30, 40, 20, 4), 5)], exact)
    const side = at(edges, 'pocket1.wall[0]', 'stock.top')[0]!
    expect(points(side, 'midpoint')[0]![0]).toBeCloseTo(50, digits)
    expect(points(side, 'end')).toHaveLength(2)
    const arc = at(edges, 'pocket1.corner[0]', 'stock.top')[0]!
    const [centre] = points(arc, 'centre')
    expect(Math.abs(centre![0]! - 50)).toBeCloseTo(16, digits)
    expect(Math.abs(centre![1]! - 30)).toBeCloseTo(6, digits)
    expect(centre![2]).toBeCloseTo(0, 6)
    // a quarter: its quadrants are its ends, and one point is offered once
    expect(points(arc, 'quadrant')).toEqual([])
    const [m] = points(arc, 'midpoint')
    expect(Math.hypot(m![0]! - centre![0]!, m![1]! - centre![1]!)).toBeCloseTo(4, exact ? 6 : 1)
  })

  it('gives a hole its centre and four quadrants', () => {
    const [mouth] = at(drawn([hole(12)]), 'stock.top', 'drill1.wall')
    expect(mouth).toMatchObject({ closed: true, kind: 'arc' })
    expect(edgePoints(mouth!).map((p) => p.kind)).toEqual(['centre', ...Array(4).fill('quadrant')])
    expect(points(mouth!, 'centre')).toEqual([[50, 30, 0]])
    expect(points(mouth!, 'quadrant').sort()).toEqual([
      [46, 30, 0],
      [50, 26, 0],
      [50, 34, 0],
      [54, 30, 0],
    ])
  })

  it('splits a groove into its sides and round ends', () => {
    const edges = drawn([outline(BENT, { side: 'on', depth: 3 })])
    const rim = edges.filter(
      (e) => e.surfaces.includes('stock.top') && e.surfaces.some((s) => s.startsWith('profile1')),
    )
    expect(kinds(rim)).toEqual(['arc', 'arc', 'arc', 'arc', 'line', 'line'])
  })

  it.each([true, false])('starts no edge inside a side of a closed groove (exact: %s)', (exact) => {
    const edges = drawn([outline(rect(50, 30, 40, 20, 5), { side: 'on', depth: 3 })], exact)
    const rim = edges.filter(
      (e) => e.surfaces.includes('stock.top') && e.surfaces.some((s) => s.startsWith('profile1')),
    )
    expect(kinds(rim)).toEqual([...Array(8).fill('arc'), ...Array(8).fill('line')])
    const mids = rim.filter((e) => e.kind === 'line').flatMap((e) => points(e, 'midpoint'))
    expect(mids.every(([x, y]) => Math.abs(x! - 50) < 0.02 || Math.abs(y! - 30) < 0.02)).toBe(true)
  })

  it('reads edges of a pocket on a slope and on a side', () => {
    const on = { direction: PLANE.face, plane: { id: PLANE.id, frame: planeFrame(PLANE, STOCK) } }
    const sloped = drawn([
      { kind: 'facing', id: 'facing1', ...on, depth: 0 },
      pocket('pocket1', rect(40, 30, 30, 20, 3), 5, on),
    ])
    const arc = at(sloped, 'pocket1.corner[0]', 'pocket1.floor')[0]!
    expect(arc.round?.radius).toBeCloseTo(3, 6)
    const side = drawn([pocket('pocket1', rect(50, 10, 40, 8, 2), 6, { direction: '-y' })])
    const corner = at(side, 'pocket1.corner[0]', 'stock.side[0]')[0]!
    expect(corner.round?.centre[1]).toBeCloseTo(0, 6)
    expect(corner.round?.radius).toBeCloseTo(2, 6)
  })

  it('reads the mesh, not a part that changed since', () => {
    const cut = (length: number, depth: number): PartGeometryInput => ({
      stock: STOCK,
      operations: [pocket('pocket1', rect(50, 30, length, 20, 4), depth)],
    })
    const edges = drawnEdges(solidOf(cut(40, 5)), cut(50, 9))
    const floor = at(edges, 'pocket1.wall[1]', 'pocket1.floor')[0]!
    for (const [x, , z] of floor.points) {
      expect(x).toBeCloseTo(70, 4)
      expect(z).toBeCloseTo(-5, 4)
    }
  })

  it('follows a hole through a sloped floor', () => {
    const cut = drawn([
      pocket('pocket1', rect(50, 30, 40, 40), 14, { slope: { gradient: [0.2, 0], z0: -20 } }),
      hole(),
    ])
    const [ellipse] = at(cut, 'pocket1.floor', 'drill1.wall')
    expect(ellipse).toMatchObject({ kind: 'curve', closed: true })
    expect(edgePoints(ellipse!)).toEqual([])
  })
})

describe('the shapes of surfaces', () => {
  const plane: PlaneGeometry = { id: 'plane1', face: '+z', hinge: 'uMin', angle: 15 }
  const on = { direction: plane.face, plane: { id: plane.id, frame: planeFrame(plane, STOCK) } }
  const parts: [string, PartGeometryInput][] = [
    ['the test part', testPart()],
    ...(
      [
        ['a region with an island', [pocket('pocket1', ISLAND, 5)]],
        ['a groove', [outline(BENT, { side: 'on', depth: 3 })]],
        ['a blind outline', [outline(rect(50, 30, 60, 30, 4), { depth: 3 })]],
        [
          'a round outline inside',
          [
            outline(
              { center: [50, 30], contour: { kind: 'circle', radius: 15 } },
              { side: 'inside' },
            ),
          ],
        ],
        [
          'a user plane',
          [
            { kind: 'facing', id: 'facing1', ...on, depth: 0 },
            pocket('pocket1', rect(40, 30, 30, 20, 3), 5, on),
          ],
        ],
        ['a side face', [pocket('pocket1', rect(50, 10, 40, 8, 2), 6, { direction: '+x' })]],
      ] satisfies [string, OperationGeometry[]][]
    ).map(([name, operations]): [string, PartGeometryInput] => [
      name,
      { stock: STOCK, operations },
    ]),
  ]
  it.each(parts)('hold every point of the mesh: %s', (_, input) => {
    const mesh = solidOf(input)
    const shapes = surfaceShapes(input)
    const known = new Set<string>()
    let worst = 0
    mesh.triangleSurface.forEach((s, t) => {
      const list = shapes(mesh.surfaces[s]!)
      if (list.length === 0) return
      known.add(mesh.surfaces[s]!)
      for (let k = 0; k < 3; k++) {
        const i = 3 * mesh.indices[3 * t + k]!
        const p = [mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!] as const
        worst = Math.max(worst, Math.min(...list.map((q) => offShape(p, q))))
      }
    })
    // round walls are chords within 0.01 mm
    expect(worst).toBeLessThan(0.0101)
    const unknown = mesh.surfaces.filter((s) => !known.has(s))
    expect(unknown.filter((s) => !/floorFillet|\.bottom$|offcut|\.tab\[/.test(s))).toEqual([])
  })
})
