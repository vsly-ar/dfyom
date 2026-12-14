import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { Ok } from '../../shared/result'
import { arc, line, regionArea, regionLoops, signedArea, type Element } from './2d/model'
import { nodeRegion2d } from './2d/testing/node-wasm'
import { closedChainCrossing } from './2d/crossings'
import { insideCorners } from './shape-measure'
import { shapeOutline } from './outline'
import {
  relieveShape,
  reliefLoops,
  sharpCorners,
  type ReliefOptions,
  type ReliefSense,
} from './relief'
import type { Shape, Vec2 } from './model'

const port = nodeRegion2d()
const rectangle = (length: number, width: number, cornerRadius = 0): Shape => ({
  center: [50, 40],
  contour: { kind: 'rectangle', length, width, cornerRadius },
})
const region = (elements: readonly Element[], holes: readonly Element[][] = []): Shape => ({
  center: [50, 40],
  contour: {
    kind: 'region',
    region: { pieces: [{ outer: { elements }, holes: holes.map((h) => ({ elements: h })) }] },
  },
})
const polygon = (...p: Vec2[]) => p.map((a, i) => line(a, p[(i + 1) % p.length]!))
const L = region(polygon([-20, -15], [20, -15], [20, 0], [0, 0], [0, 15], [-20, 15]))

function relieve(
  shape: Shape,
  opts: Partial<ReliefOptions> = {},
  op: 'pocket' | 'profile' = 'pocket',
  sense: ReliefSense = 1,
  joins = true,
) {
  const o = { kind: 'dogbone', wall: 'longer', clearance: 0.05, toolRadius: 3, ...opts } as const
  const got = expectOk(
    relieveShape(shape, op, sense, o, () => {
      if (!joins) throw new Error('the 2D library was needed')
      return Ok(port)
    }),
  )
  const out = shapeOutline({ ...got.shape, center: [0, 0] })
  if (out.kind !== 'region') throw new Error('no region')
  return { ...got, region: out.region }
}

/** The cutter can go to every relief: its centre region is one piece per pocket and holds them. */
function reachable(r: ReturnType<typeof relieve>, pieces = 1) {
  const centres = expectOk(port.offset(r.region, r.relief.toolRadius!))
  expect(centres.pieces).toHaveLength(pieces)
  for (const c of r.relief.corners) expect(port.contains(centres, c.centre)).toBe(true)
}

const D = region([line([-15, 0], [15, 0]), arc([15, 0], [-15, 0], [0, 0], true)])
const triangle = region(polygon([-20, -12], [20, -12], [0, 22.64]))

describe('corner reliefs', () => {
  it.each([1.5, 3, 3.175])('relieves a rectangle for a cutter of radius %s', (toolRadius) => {
    for (const kind of ['dogbone', 'tbone'] as const) {
      const r = relieve(rectangle(40, 20), { kind, toolRadius }, 'pocket', 1, false)
      expect(r.relief.corners.map((c) => c.index)).toEqual([0, 1, 2, 3])
      expect(insideCorners(regionLoops(r.region), 1).every((c) => c.radius >= toolRadius)).toBe(
        true,
      )
      for (const c of [
        [-20, -10],
        [20, -10],
        [20, 10],
        [-20, 10],
      ] as const)
        expect(port.contains(r.region, c)).toBe(true)
      reachable(r)
      const R = toolRadius + 0.05
      // a quarter and the two half squares' corners of a dogbone lie in the pocket; half a T-bone
      const extra = kind === 'tbone' ? (Math.PI * R * R) / 2 : (Math.PI * R * R) / 2 - R * R
      expect(regionArea(r.region)).toBeCloseTo(800 + 4 * extra, 6)
    }
  })

  it.each([
    ['acute corners', triangle],
    ['a curved wall', D],
    ['an L', L],
  ])('keeps the cutter’s way into %s', (_, shape) => {
    for (const kind of ['dogbone', 'tbone'] as const)
      for (const clearance of [0, 0.05, 0.4])
        for (const toolRadius of [1.5, 3, 3.175]) {
          const r = relieve(shape, { kind, clearance, toolRadius })
          reachable(r)
          for (const l of regionLoops(r.region)) {
            expect(closedChainCrossing(l.elements)).toBeUndefined()
            expect(signedArea(l)).toBeGreaterThan(0)
          }
          for (const c of r.relief.corners) expect(port.contains(r.region, c.at)).toBe(true)
          expect(regionArea(expectOk(port.difference(reliefLess(shape), r.region)))).toBeLessThan(
            1e-3,
          )
        }
  })

  it('joins dogbones that meet on a short wall', () => {
    for (const width of [6.2, 7, 8, 8.6]) {
      const r = relieve(rectangle(30, width))
      reachable(r)
      for (const c of r.relief.corners) expect(port.contains(r.region, c.at)).toBe(true)
    }
  })

  it('relieves only the concave corner of an outside outline', () => {
    for (const kind of ['dogbone', 'tbone'] as const) {
      const r = relieve(L, { kind }, 'profile', -1, false)
      expect(r.relief.corners.map((c) => c.index)).toEqual([3])
      expect(regionArea(r.region)).toBeLessThan(900)
      expect(insideCorners(regionLoops(r.region), -1).every((c) => c.radius >= 3)).toBe(true)
    }
  })

  it('leaves islands, rounded corners and picked-out corners alone', () => {
    const island = region(polygon([-30, -20], [30, -20], [30, 20], [-30, 20]), [
      polygon([-5, -5], [-5, 5], [5, 5], [5, -5]),
    ])
    expect(relieve(island).relief.corners.map((c) => c.index)).toEqual([0, 1, 2, 3])
    // an L-shaped island's own notch neither
    const notched = region(polygon([-30, -20], [30, -20], [30, 20], [-30, 20]), [
      polygon([-8, -8], [-8, 8], [0, 8], [0, 0], [8, 0], [8, -8]),
    ])
    expect(relieve(notched).relief.corners.map((c) => c.index)).toEqual([0, 1, 2, 3])
    expect(relieve(rectangle(40, 20, 1)).relief.corners).toEqual([])
    const picked = relieve(rectangle(40, 20), { corners: [1, 7] })
    expect(picked.relief.corners.map((c) => c.index)).toEqual([1])
    expect(picked.relief.missing).toEqual([7])
    expect(sharpCorners(reliefLoops(rectangle(40, 20), 'pocket'), 1)[1]!.at).toEqual([20, -10])
  })

  it('runs a T-bone along the wall it is given', () => {
    const at = (wall: ReliefOptions['wall']) =>
      relieve(rectangle(40, 20), { kind: 'tbone', wall, corners: [1] }).relief.corners[0]!
    expect(at('longer')).toMatchObject({ wall: 'a', centre: [20 - 3.05, -10] })
    expect(at('shorter')).toMatchObject({ wall: 'b', centre: [20, -10 + 3.05] })
    expect(at('a').wall).toBe('a')
    expect(at('b').wall).toBe('b')
  })

  it('relieves nothing without a tool', () => {
    const { toolRadius: _, ...none } = {
      kind: 'dogbone',
      wall: 'longer',
      clearance: 0,
      toolRadius: 0,
    } as const
    const bare = rectangle(40, 20)
    const got = expectOk(relieveShape(bare, 'pocket', 1, none, () => Ok(port)))
    expect(got.shape).toBe(bare)
    expect(got.relief.corners).toEqual([])
  })
})

function reliefLess(shape: Shape) {
  const o = shapeOutline({ ...shape, center: [0, 0] })
  if (o.kind !== 'region') throw new Error('no region')
  return o.region
}
