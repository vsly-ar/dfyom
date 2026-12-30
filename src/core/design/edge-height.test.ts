// DF668: an edge break's bevel at its edge's real height, read from the operations before it:
// a level edge under a facing, an edge on another pocket's floor (and one started from the stock
// top inside it), an edge along a sloped facing (not level: the bevel follows it), a bottom
// edge under a bottom facing; the On override (`levelFrom`); no `dfm.surfaceCutAway` for a bevel
// measured from its real height. Doc: docs/modes/edge-chamfers.md#edge-height-df668
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { evaluatePart, type PartEvaluation } from '../geometry/evaluate'
import { edgeTopAt, edgeTopRange } from '../geometry/edge-top'
import { loadManifold } from '../geometry/manifold'
import type { LoopChamferGeometry } from '../geometry/model'
import type { SolidKernel } from '../geometry/solid-port'
import { designSetup, testStock, type DesignSetup } from './design.fixture'
import { toGeometryInput } from './geometry-input'
import { loadPart } from './load'

const region2d = nodeRegion2d()
let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const setup = () =>
  designSetup({
    stock: testStock('20'),
    services: { region2d, workers: createInProcessWorkers({ region2d: () => Ok(region2d) }) },
  })

const rect = (center: [string, string], length: string, width: string) => ({
  kind: 'rectangle',
  center,
  length,
  width,
  cornerRadius: '0',
})

function input(s: DesignSetup) {
  const { part, stock } = expectOk(loadPart(s.d.doc, s.partId, 'test'))
  return expectOk(toGeometryInput(part, stock, region2d))
}

const chamfer = (s: DesignSetup, id = 'edgeBreak1_edge1') =>
  input(s).operations.find((o) => o.id === id) as LoopChamferGeometry

/** The lowest point of an operation's surfaces. */
function lowest(e: PartEvaluation, operation: string): number {
  let z = Infinity
  e.triangleSurface.forEach((k, t) => {
    if (!e.surfaces[k]!.startsWith(`${operation}.`)) return
    for (const i of e.indices.subarray(3 * t, 3 * t + 3)) z = Math.min(z, e.positions[3 * i + 2]!)
  })
  return z
}

describe('edge height (DF668)', () => {
  it('a level edge: a pocket under a top facing is bevelled at the faced height', async () => {
    const s = await setup()
    await s.run('design.facing.add', { partId: s.partId, depth: '1.5' })
    // started from the stock top, though the facing took it away
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'stock.top',
      shape: rect(['50', '30'], '30', '20'),
      depth: '6',
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [{ edgeOf: 'pocket1' }] })
    const g = chamfer(s)
    expect(g.onZ).toBeCloseTo(-1.5, 9)
    expect(g.edge.top).toBeUndefined()
    // the floor stays where the pocket cut it: 6 below the stock top
    expect(g.onZ - g.edge.depth!).toBeCloseTo(-6, 9)
  })

  it('an edge on a pocket floor, and one started from the stock top inside that pocket', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: rect(['50', '30'], '60', '40'),
      depth: '5',
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'pocket1.floor',
      shape: rect(['40', '30'], '16', '10'),
      depth: '3',
    })
    // its depth measured from the stock top, its rim on Pocket 1's floor all the same
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'stock.top',
      shape: rect(['65', '30'], '10', '10'),
      depth: '8',
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [{ edgeOf: 'pocket2' }] })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [{ edgeOf: 'pocket3' }] })
    const a = chamfer(s, 'edgeBreak1_edge1')
    expect(a.onZ).toBeCloseTo(-5, 9)
    expect(a.edge.depth).toBeCloseTo(3, 9)
    const b = chamfer(s, 'edgeBreak2_edge1')
    expect(b.onZ).toBeCloseTo(-5, 9)
    expect(b.edge.depth).toBeCloseTo(3, 9)
    expect(b.edge.top).toBeUndefined()
  })

  it('a sloped edge: an outline under a sloped facing follows the slope', async () => {
    const s = await setup()
    await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '5°' })
    await s.run('design.facing.add', { partId: s.partId, depth: '1', slope: 'plane1' })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: rect(['50', '30'], '80', '40'),
      side: 'outside',
      tabs: { count: '0' },
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '1',
      targets: [{ edgeOf: 'profile1' }],
    })
    const g = chamfer(s)
    const top = g.edge.top!
    expect(top).toBeDefined()
    // the floor falls away from the front edge (v = 0): 1 mm there, tan 5° per mm beyond
    const t = Math.tan((5 * Math.PI) / 180)
    const [lo, hi] = edgeTopRange(top)
    expect(hi).toBeCloseTo(-1 - 10 * t, 3)
    expect(lo).toBeCloseTo(-1 - 50 * t, 3)
    expect(g.onZ).toBeCloseTo(hi, 9)
    expect(edgeTopAt(top, [10, 30])).toBeCloseTo(-1 - 30 * t, 3)
    // the bevel's solid follows it: the kernel takes the shifted mesh
    const all = input(s)
    const volume = (ops: typeof all.operations) =>
      expectOk(
        kernel.withSolids((solids) =>
          evaluatePart({ ...all, operations: ops }, solids, undefined, region2d),
        ),
      ).volume
    const removed =
      volume(all.operations.filter((o) => o.id !== 'edgeBreak1_edge1')) - volume(all.operations)
    // 240 mm of edge, a 1 × 45° bevel (0.5 mm² across) all along it
    expect(removed).toBeGreaterThan(0.9 * 120)
    expect(removed).toBeLessThan(1.1 * 120)
  })

  // DF709: the tool followed the other cut's floor, down its wall
  it('no edge, no height: a stock outline past a step, a rim through a pocket as deep', async () => {
    const s = await setup()
    await s.run('design.facing.add', {
      partId: s.partId,
      depth: '4',
      region: { band: { edge: 'right', width: '40' } },
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [{ edgeOf: 'stock.top' }] })
    expect(chamfer(s).onZ).toBeCloseTo(0, 9)
    expect(chamfer(s).edge.top).toBeUndefined()

    const rims = async (first: string, second: string) => {
      const t = await setup()
      for (const [x, depth] of [
        ['40', first],
        ['60', second],
      ] as const)
        await t.run('design.pocket.add', {
          partId: t.partId,
          shape: rect([x, '30'], '30', x === '40' ? '30' : '20'),
          depth,
        })
      await t.run('design.edgeBreak.add', {
        partId: t.partId,
        width: '0.5',
        targets: [{ edgeOf: 'pocket1' }],
      })
      return chamfer(t).edge.top
    }
    expect(await rims('3', '6')).toBeUndefined()
    expect(await rims('4', '4')).toBeUndefined()
    // a shallower pocket leaves a real edge on its floor
    expect(edgeTopRange((await rims('6', '3'))!)).toEqual([-3, 0])
  })

  it('a bottom edge: a through outline under a bottom facing, from below', async () => {
    const s = await setup()
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.8' })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: rect(['50', '30'], '80', '40'),
      side: 'outside',
      tabs: { count: '0' },
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      on: 'stock.bottom',
      targets: [{ edgeOf: 'profile1' }],
    })
    const g = chamfer(s)
    expect(g.direction).toBe('-z')
    expect(g.onZ).toBeCloseTo(-0.8, 9)
    expect(g.edge.top).toBeUndefined()
  })

  it('DF669: a bottom edge picked after a top edge is cut from below, at its height', async () => {
    const s = await setup()
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.8' })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: rect(['50', '30'], '20', '10'),
      depth: '3',
    })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: rect(['50', '30'], '80', '40'),
      side: 'outside',
      tabs: { count: '0' },
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'profile1', on: 'stock.bottom' }],
    })
    expect(s.op('edgeBreak1_edge2')).toMatchObject({ on: 'stock.bottom', edgeOf: 'profile1' })
    const top = chamfer(s, 'edgeBreak1_edge1')
    expect(top.direction).toBeUndefined()
    expect(top.onZ).toBeCloseTo(0, 9)
    const bottom = chamfer(s, 'edgeBreak1_edge2')
    expect(bottom.direction).toBe('-z')
    expect(bottom.onZ).toBeCloseTo(-0.8, 9)
  })

  it('On (levelFrom) measures the bevel from a surface instead', async () => {
    const s = await setup()
    await s.run('design.facing.add', { partId: s.partId, depth: '1.5' })
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'stock.top',
      shape: rect(['50', '30'], '30', '20'),
      depth: '6',
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      levelFrom: 'stock.top',
      targets: [{ edgeOf: 'pocket1' }],
    })
    expect(s.op('edgeBreak1_edge1')).toMatchObject({ levelFrom: 'stock.top' })
    expect(chamfer(s).onZ).toBeCloseTo(0, 9)
  })

  it('no cut-away warning for a bevel measured from its real height', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: rect(['50', '30'], '40', '30'),
      depth: '3',
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'pocket1.floor',
      shape: rect(['50', '30'], '10', '10'),
      depth: '4',
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [{ edgeOf: 'pocket2' }] })
    // a deeper pocket from the stock top over Pocket 1 takes its floor away
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'stock.top',
      shape: rect(['50', '30'], '40', '30'),
      depth: '4',
    })
    const e = expectOk(
      kernel.withSolids((solids) => evaluatePart(input(s), solids, undefined, region2d)),
    )
    const cut = e.warnings.filter((w) => w.code === 'dfm.surfaceCutAway')
    expect(cut.map((w) => w.operation)).toEqual(['pocket2'])
  })

  it.each([
    ['sharp', ['13', '20']],
    ['square', ['15', '20']],
  ])(
    'a %s corner of the material on an outline a shallower pocket shares is at the edge (DF1670)',
    async (_, back) => {
      const s = await setup()
      const { shapeId } = (await s.run('design.shape.add', {
        partId: s.partId,
        name: 'Notched',
        items: [
          {
            kind: 'path',
            start: ['0', '0'],
            closed: true,
            segments: [['30', '0'], ['30', '20'], ['17', '20'], ['15', '8'], back, ['0', '20']].map(
              (to) => ({ kind: 'line', to }),
            ),
          },
        ],
      })) as { shapeId: string }
      const shape = { kind: 'named', shapeId, center: ['50', '30'] }
      await s.run('design.pocket.add', { partId: s.partId, shape, depth: '3' })
      await s.run('design.pocket.add', { partId: s.partId, shape, depth: '3.3' })
      await s.run('design.edgeBreak.add', {
        partId: s.partId,
        width: '0.5',
        targets: [{ edgeOf: 'pocket2' }],
      })
      const g = chamfer(s)
      expect(g.onZ).toBeCloseTo(0, 9)
      // read beside the corner, the height was the shallower pocket's floor
      expect(g.edge.top).toBeUndefined()
      const e = expectOk(
        kernel.withSolids((solids) => evaluatePart(input(s), solids, undefined, region2d)),
      )
      expect(e.breaks[0]!.bevel).toBe('loops')
      expect(lowest(e, 'edgeBreak1_edge1')).toBeCloseTo(-0.5, 1)
    },
  )
})
