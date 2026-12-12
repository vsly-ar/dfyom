// EB3d single sides of cut loops: an edge break's target on a pocket's rim or a profile's outline
// may name single sides (`sides`, its elements from the loop's start point) of one loop, with the
// loop's element count when picked (`sideCount`, filled in by the command). Refusals: an edge
// without sides, a side the loop does not have, two loops, a bottom edge, a side another break
// has. A shape edit that changes the loop's element count makes it stale, never re-pointed.
// Spec: docs/plans/proposal-edge-finishes.md#implementation-eb3d
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning, LoopChamferGeometry } from '../geometry/model'
import { loopChamferEdgeLoops } from '../geometry/outline'
import { loopSideEnds } from '../geometry/loop-sides'
import { evaluatePart } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import type { SolidKernel } from '../geometry/solid-port'
import { designSetup, testStock, type DesignSetup } from './design.fixture'
import { toGeometryInput } from './geometry-input'
import { loadPart } from './load'

const ui = uiSource()
let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})
const region2d = nodeRegion2d()
const warnings = (s: DesignSetup) =>
  (
    expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: DfmWarning[]
    }
  ).warnings
const stale = (s: DesignSetup) => warnings(s).filter((w) => w.code === 'dfm.edgeBreakStale')

const blank = () =>
  designSetup({
    stock: testStock('12'),
    services: { region2d, workers: createInProcessWorkers({ region2d: () => Ok(region2d) }) },
  })

const refusal = async (s: DesignSetup, args: object) =>
  (
    await s.fail('design.edgeBreak.add', { partId: s.partId, ...args }, 'model.invariant')
  ).issues!.map((i) => i.rule)

/** The geometry input of one operation (its loop chamfer). */
function geometry(s: DesignSetup, id: string): LoopChamferGeometry {
  const { part, stock } = expectOk(loadPart(s.d.doc, s.partId, 'test'))
  const input = expectOk(toGeometryInput(part, stock, region2d))
  return input.operations.find((o) => o.id === id) as LoopChamferGeometry
}

/** The part's volume, with or without its edge breaks' chamfers. */
function volume(s: DesignSetup, breaks = true): number {
  const { part, stock } = expectOk(loadPart(s.d.doc, s.partId, 'test'))
  const input = expectOk(toGeometryInput(part, stock, region2d))
  const ops = input.operations.filter((o) => breaks || !o.id.startsWith('edgeBreak'))
  return expectOk(
    kernel.withSolids((solids) =>
      evaluatePart({ ...input, operations: ops }, solids, undefined, region2d),
    ),
  ).volume
}

/** A 100 × 60 blank with an 80 × 40 outline profile and a 30 × 16 pocket inside it. */
async function part(): Promise<DesignSetup> {
  const s = await blank()
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '30',
      width: '16',
      cornerRadius: '0',
    },
    depth: '4',
  })
  await s.run('design.profile.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '80',
      width: '40',
      cornerRadius: '0',
    },
  })
  return s
}

describe('single sides of cut loops (EB3d)', () => {
  it("an outline's front side: its loop, the side and the loop's element count", async () => {
    const s = await part()
    const out = (await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '1',
      targets: [{ edgeOf: 'profile1', sides: [0] }],
    })) as { featureId: string; operationIds: string[] }
    expect(out.operationIds).toEqual(['edgeBreak1_edge1'])
    expect(s.part().features![0]).toMatchObject({
      targets: [{ n: 1, edgeOf: 'profile1', loops: [0], sides: [0], sideCount: 4 }],
    })
    expect(s.op('edgeBreak1_edge1')).toMatchObject({
      kind: 'chamfer',
      edgeOf: 'profile1',
      loops: [0],
      sides: [0],
      sideCount: 4,
    })
    expect(warnings(s).filter((w) => w.operation.startsWith('edgeBreak'))).toEqual([])
    // the front side only; its two ends are the outline's convex corners
    const g = geometry(s, 'edgeBreak1_edge1')
    expect(g.edge.sides).toEqual({ sides: [0], count: 4 })
    const [loop] = loopChamferEdgeLoops(g)
    expect(loop!.elements!.filter((f) => f)).toHaveLength(1)
    expect(loopSideEnds(g).map((e) => e.kind)).toEqual(['convex', 'convex'])
  })

  it("a pocket rim's side ends at concave corners; a rounded corner's ends are tangent", async () => {
    const s = await part()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'pocket1', sides: [1] }],
    })
    expect(loopSideEnds(geometry(s, 'edgeBreak1_edge1')).map((e) => e.kind)).toEqual([
      'concave',
      'concave',
    ])
    // a rounded rectangle: 8 elements, its sides tangent to the corner arcs
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['30', '30'],
        length: '10',
        width: '10',
        cornerRadius: '2',
      },
      depth: '3',
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'pocket2', sides: [0] }],
    })
    expect(s.part().features![1]).toMatchObject({ targets: [{ sides: [0], sideCount: 8 }] })
    expect(loopSideEnds(geometry(s, 'edgeBreak2_edge1')).map((e) => e.kind)).toEqual([
      'tangent',
      'tangent',
    ])
  })

  it('refuses sides of a drilling, a side the loop lacks, two loops and a bottom edge', async () => {
    const s = await part()
    await s.run('design.drilling.add', {
      partId: s.partId,
      center: ['20', '20'],
      diameter: '5',
    })
    expect(await refusal(s, { targets: [{ edgeOf: 'drill1', sides: [0] }] })).toContain(
      'chamferSides',
    )
    expect(await refusal(s, { targets: [{ edgeOf: 'profile1', sides: [4] }] })).toContain(
      'chamferSides',
    )
    expect(
      await refusal(s, { targets: [{ edgeOf: 'profile1', loops: [0, 1], sides: [1] }] }),
    ).toContain('chamferSidesLoop')
    // the through profile's bottom edge on the stock's bottom face
    expect(
      await refusal(s, { on: 'stock.bottom', targets: [{ edgeOf: 'profile1', sides: [0] }] }),
    ).toContain('chamferSides')
  })

  it('two breaks share a loop on other sides; the same side or the whole loop is refused', async () => {
    const s = await part()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'profile1', sides: [0, 1] }],
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      form: 'fillet',
      radius: '1',
      targets: [{ edgeOf: 'profile1', sides: [2] }],
    })
    expect(s.op('edgeBreak2_edge1')).toMatchObject({ sides: [2], sideCount: 4 })
    expect(warnings(s).filter((w) => w.code === 'dfm.chamferMeets')).toEqual([])
    expect(await refusal(s, { targets: [{ edgeOf: 'profile1', sides: [1, 3] }] })).toContain(
      'edgeFinished',
    )
    expect(await refusal(s, { targets: [{ edgeOf: 'profile1' }] })).toContain('edgeFinished')
  })

  it("is stale when the shape's element count changes, and again valid when it comes back", async () => {
    const s = await part()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'pocket1', sides: [1] }],
    })
    expect(stale(s)).toEqual([])
    // the same count (a longer pocket): the side follows its element
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '36',
        width: '16',
        cornerRadius: '0',
      },
    })
    expect(stale(s)).toEqual([])
    // rounded corners: 8 elements, never re-pointed
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '36',
        width: '16',
        cornerRadius: '3',
      },
    })
    const w = stale(s)
    expect(w).toHaveLength(1)
    expect(w[0]!.message).toBe(
      "Chamfer 1: Pocket 1's loop has 8 sides now (4 when picked): pick its sides again",
    )
    expect(w[0]!.params).toMatchObject({ sides: [1], sideCount: 4, count: 8 })
    // nothing of the stale loop is cut
    expect(loopChamferEdgeLoops(geometry(s, 'edgeBreak1_edge1'))[0]!.chosen).toBe(false)
    // an update of the edge break keeps the count it was picked at
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak1',
      width: '0.8',
    })
    expect(stale(s)).toHaveLength(1)
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '36',
        width: '16',
        cornerRadius: '0',
      },
    })
    expect(stale(s)).toEqual([])
  })

  it("removes the bevel along the chosen side only: w²/2 × its length, a mitre's cone beyond", async () => {
    const s = await part()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '1',
      targets: [{ edgeOf: 'profile1', sides: [0] }],
    })
    // the outline's front side, 80 mm: run out past both corners, nothing more
    expect(Math.abs(volume(s, false) - volume(s) - 0.5 * 80)).toBeLessThan(0.5)
    const t = await part()
    await t.run('design.edgeBreak.add', {
      partId: t.partId,
      width: '1',
      targets: [{ edgeOf: 'pocket1', sides: [1] }],
    })
    // the pocket's right side, 16 mm, and at each corner the cone's half (π/6·w³) in the material
    // beyond the side's end: the mitre into the neighbour, within one width
    const removed = volume(t, false) - volume(t)
    expect(Math.abs(removed - (0.5 * 16 + (2 * Math.PI) / 6))).toBeLessThan(0.1)
    expect(kernel.liveObjects()).toBe(0)
  })
})
