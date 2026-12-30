// DF1671: two pockets on one outline (a roughing and a finishing pocket, a slot drawn into a larger
// outline) share their walls. The solid names each piece of a shared wall after one of them, so a
// chamfer along either must take the edge's pieces of both.
// Spec: docs/architecture/geometry.md#edges-before-an-edge-break
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { evaluatePart } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import type { SolidKernel } from '../geometry/solid-port'
import { chamfer, part, pocket, rect, region2d } from './edge-break.fixture'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

/** What becomes of the first chamfer: its bevel, the length and the heights of the runs it breaks. */
async function broken(...features: [string, object][]) {
  const input = await part(...features)
  const e = expectOk(kernel.withSolids((s) => evaluatePart(input, s, undefined, region2d)))
  const r = e.breaks.find((b) => b.operation === 'edgeBreak1_edge1')!
  const runs = r.runs ?? []
  return {
    bevel: r.bevel,
    length: runs.reduce((n, x) => n + x.length, 0),
    heights: [
      ...new Set(runs.flatMap((x) => x.points.map((p) => Math.round(p[2] * 100) / 100 + 0))),
    ],
  }
}

describe('a chamfer along a wall two operations share (DF1671)', () => {
  const shape = rect(50, 30, 40, 20, 4)
  const around = 120 - 8 * 4 + 2 * Math.PI * 4

  it.each(['pocket1', 'pocket2'])(
    'a roughing and a finishing pocket on one outline, along %s: the whole edge',
    async (id) => {
      const r = await broken(pocket(3, shape), pocket(5, shape), chamfer(id))
      expect(r.length).toBeCloseTo(around, 1)
      expect(r).toMatchObject({ bevel: 'loops', heights: [0] })
    },
  )

  it.each([
    ['pocket1', 260],
    ['pocket2', 120],
    ['pocket3', 20],
  ])('in a recess, a small pocket in the corner of a larger one, along %s', async (id, length) => {
    const on = { on: 'pocket1.floor' }
    const r = await broken(
      pocket(2, rect(50, 30, 80, 50)),
      pocket(3, rect(50, 30, 40, 20), on),
      pocket(5, rect(35, 25, 10, 10), on),
      chamfer(id),
    )
    expect(r.length).toBeGreaterThanOrEqual(length - 0.1)
    if (id !== 'pocket3') expect(r.length).toBeCloseTo(length, 1)
    expect(r.heights).toContain(id === 'pocket1' ? 0 : -2)
  })

  it('the wall of a pocket on the other side of the outline is not taken', async () => {
    const deep = pocket(5, rect(40, 30, 20, 20))
    const shallow = pocket(2, rect(60, 30, 20, 20))
    expect((await broken(deep, shallow, chamfer('pocket2'))).length).toBeCloseTo(60, 1)
    expect((await broken(deep, shallow, chamfer('pocket1'))).length).toBeCloseTo(80, 1)
  })

  it('a wall that only crosses the outline from side to side is not taken', async () => {
    const r = await broken(
      pocket(2, rect(15, 30, 30, 70)),
      pocket(5, rect(50, 30, 60, 30)),
      chamfer('pocket2'),
    )
    expect(r.length).toBeCloseTo(180, 1)
  })

  it.each(['pocket2', 'pocket3'])(
    'where another cut lowered a stretch of the shared edge, along %s',
    async (id) => {
      const r = await broken(
        pocket(1, rect(15, 30, 70, 70)),
        pocket(3, rect(50, 30, 40, 20)),
        pocket(5, rect(50, 30, 40, 20)),
        chamfer(id),
      )
      expect(r.length).toBeCloseTo(120, 1)
      expect([...r.heights].sort()).toEqual([-1, 0])
    },
  )

  it.each([
    ['pocket1', 100],
    ['pocket2', 120],
  ])(
    'a shared wall longer than the outline is taken as far as it goes, along %s',
    async (id, l) => {
      const deep = pocket(5, rect(40, 30, 30, 20))
      const shallow = pocket(3, rect(60, 30, 50, 20))
      const r = await broken(deep, shallow, chamfer(id))
      expect(r.length).toBeCloseTo(l, 1)
    },
  )

  // the neighbour's own edge is none of this chamfer's
  it.each([
    ['pocket1', 70, [0]],
    // its own wall under the floor of pocket1 has an edge too, there where the two meet
    ['pocket2', 60, [-3, 0]],
  ])('two pockets that share only part of a wall, along %s', async (id, l, heights) => {
    // side by side, the walls between them on one line from y 25 to 35
    const r = await broken(
      pocket(3, rect(30, 30, 20, 20)),
      pocket(5, rect(50, 30, 20, 10)),
      chamfer(id),
    )
    expect(r.length).toBeCloseTo(l, 1)
    expect([...r.heights].sort((a, b) => a - b)).toEqual(heights)
  })

  it('a deeper pocket inside a shallow one: not the lower edge, also where their walls coincide', async () => {
    const inside = pocket(5, rect(50, 30, 20, 10))
    const atWall = pocket(5, rect(40, 25, 20, 10))
    for (const deep of [inside, atWall]) {
      const r = await broken(pocket(2, rect(50, 30, 40, 20)), deep, chamfer('pocket1'))
      expect(r.length).toBeCloseTo(120, 1)
      expect(r.heights).toEqual([0])
    }
  })

  it('a coincident outline at another height: the edge on the floor above is not the lower cut’s', async () => {
    const top = pocket(2, rect(50, 30, 40, 20))
    const same = pocket(3, rect(50, 30, 40, 20), { on: 'pocket1.floor' })
    // one wall from the top to the lower floor: only the edge at the top
    const r = await broken(top, same, chamfer('pocket1'))
    expect(r).toMatchObject({ heights: [0] })
    expect(r.length).toBeCloseTo(120, 1)
    // where the upper cut goes on beyond it, its floor's edge is the lower one's alone
    const wide = pocket(2, rect(60, 30, 60, 20))
    const upper = await broken(wide, same, chamfer('pocket1'))
    expect(upper.heights).toEqual([0])
    expect(upper.length).toBeCloseTo(160, 1)
  })

  it('an island: its rim is only taken when it is chosen', async () => {
    const ring = {
      name: 'Ring',
      items: [
        { kind: 'rectangle', op: 'add', center: ['0', '0'], length: '60', width: '40' },
        { kind: 'rectangle', op: 'subtract', center: ['0', '0'], length: '20', width: '10' },
      ],
    }
    const shape = { kind: 'named', shapeId: 'shape1', center: ['50', '30'] }
    // the drawn rectangles get corners of the default radius
    const corners = 3 * (8 - 2 * Math.PI)
    for (const [target, length] of [
      [{ loops: [0] }, 200 - corners],
      [{ loops: [1] }, 60 - corners],
      [{}, 260 - 2 * corners],
    ] as const) {
      // two pockets on the ring, as a roughing and a finishing one
      const r = await broken(
        ['shape', ring],
        pocket(3, shape),
        pocket(5, shape),
        chamfer('pocket1', target),
      )
      expect(r.length).toBeCloseTo(length, 1)
      expect(r.heights).toEqual([0])
    }
  })

  it.each(['drill1', 'drill2'])('two holes of one diameter, along %s', async (id) => {
    const hole = (depth: string): [string, object] => [
      'drilling',
      { center: ['50', '30'], diameter: '8', bottom: 'flat', depth },
    ]
    const r = await broken(hole('3'), hole('6'), chamfer(id))
    expect(r.length).toBeGreaterThan(25)
    expect(r.length).toBeLessThan(25.2)
  })
})
