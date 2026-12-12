// EB3c vertical stock corners: a corners target of Stock top expands to one through corner pocket
// per corner (a 45° cut or a fillet's arc, grown into the air), the top bevel follows the clipped
// outline, refusals, the stale finding and the removed volume.
// Spec: docs/plans/proposal-edge-finishes.md#implementation-eb3c
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning, OperationGeometry } from '../geometry/model'
import type { ErrorCode } from '../../shared/errors/codes'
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

/** The 100 × 60 × 12 blank. */
const blank = () =>
  designSetup({
    stock: testStock('12'),
    services: { region2d, workers: createInProcessWorkers({ region2d: () => Ok(region2d) }) },
  })

const refusal = async (s: DesignSetup, args: object, code: ErrorCode = 'model.invariant') =>
  (await s.fail('design.edgeBreak.add', { partId: s.partId, ...args }, code)).issues!.map(
    (i) => i.rule,
  )

function input(s: DesignSetup) {
  const { part, stock } = expectOk(loadPart(s.d.doc, s.partId, 'test'))
  return expectOk(toGeometryInput(part, stock, region2d))
}

/** The part's volume, without the operations whose id starts with `drop`. */
function volume(s: DesignSetup, drop?: string): number {
  const i = input(s)
  const ops = i.operations.filter((o) => drop === undefined || !o.id.startsWith(drop))
  return expectOk(
    kernel.withSolids((solids) =>
      evaluatePart({ ...i, operations: ops }, solids, undefined, region2d),
    ),
  ).volume
}

describe('vertical stock corners (EB3c)', () => {
  it('four corners: one through corner pocket each, the shared owned shape, readable names', async () => {
    const s = await blank()
    const out = (await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '3',
      targets: [{ edgeOf: 'stock.top', corners: [3, 0, 2, 1] }],
    })) as { featureId: string; operationIds: string[] }
    expect(out.operationIds).toEqual([
      'edgeBreak1_edge1_frontLeft',
      'edgeBreak1_edge1_frontRight',
      'edgeBreak1_edge1_backRight',
      'edgeBreak1_edge1_backLeft',
    ])
    expect(s.part().features![0]).toMatchObject({
      on: 'stock.top',
      targets: [{ n: 1, edgeOf: 'stock.top', corners: [0, 1, 2, 3] }],
    })
    expect(s.op('edgeBreak1_edge1_backRight')).toMatchObject({
      kind: 'pocket',
      on: 'stock.top',
      through: true,
      stockCorner: { corner: 2, size: 3 },
      shape: { kind: 'named', shapeId: 'edgeBreak1_corner' },
    })
    expect((s.part().shapes ?? []).map((x) => x.id)).toContain('edgeBreak1_corner')
    expect(warnings(s)).toEqual([])
  })

  it('an update adds corners to an empty edge break (Pick edges)', async () => {
    const s = await blank()
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: 'edgeBreak1',
      on: 'stock.top',
      targets: [{ edgeOf: 'stock.top', corners: [0] }],
    })
    expect(s.part().features![0]).toMatchObject({ targets: [{ corners: [0] }] })
    expect(s.op('edgeBreak1_edge1_frontLeft')).toMatchObject({ kind: 'pocket' })
  })

  it('removes 3 × 3 / 2 × 12 per corner; a fillet a corner of (1 − π/4) R² × 12', async () => {
    const s = await blank()
    const whole = volume(s)
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '3',
      targets: [{ edgeOf: 'stock.top', corners: [0, 1, 2, 3] }],
    })
    expect(Math.abs(whole - volume(s) - 4 * 4.5 * 12)).toBeLessThan(0.5)
    const f = await blank()
    await f.run('design.edgeBreak.add', {
      partId: f.partId,
      form: 'fillet',
      radius: '4',
      targets: [{ edgeOf: 'stock.top', corners: [1] }],
    })
    expect(Math.abs(whole - volume(f) - (1 - Math.PI / 4) * 16 * 12)).toBeLessThan(0.5)
  })

  it('a top bevel on Stock top follows the clipped corners', async () => {
    const s = await blank()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '3',
      targets: [{ edgeOf: 'stock.top', corners: [0, 1, 2, 3] }],
    })
    const clipped = volume(s)
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '1',
      targets: [{ edgeOf: 'stock.top' }],
    })
    const bevel = input(s).operations.find((o) => o.id === 'edgeBreak2_edge1')!
    expect(bevel).toMatchObject({
      edge: {
        stock: {
          clips: [
            { corner: 0, size: 3 },
            { corner: 1, size: 3 },
            { corner: 2, size: 3 },
            { corner: 3, size: 3 },
          ],
        },
      },
    })
    // a 1 × 45° bevel along the octagon: w²/2 · P − w³/3 · Σ tan(θ/2), 8 turns of 45°
    const P = 2 * (100 - 6) + 2 * (60 - 6) + 4 * 3 * Math.SQRT2
    const removed = 0.5 * P - (8 * Math.tan(Math.PI / 8)) / 3
    expect(Math.abs(clipped - volume(s) - removed)).toBeLessThan(0.3)
  })

  it('refuses corners off Stock top, mixed with sides, twice, too big, and a corner cut already', async () => {
    const s = await blank()
    expect(await refusal(s, { targets: [{ edgeOf: 'stock.bottom', corners: [0] }] })).toContain(
      'edgeBreakCorners',
    )
    expect(
      await refusal(s, { targets: [{ edgeOf: 'stock.top', sides: [0], corners: [0] }] }),
    ).toContain('edgeBreakCorners')
    expect(
      await refusal(s, { width: '30', targets: [{ edgeOf: 'stock.top', corners: [0] }] }),
    ).toContain('edgeBreakCorners')
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'stock.top', corners: [0, 1] }],
    })
    expect(await refusal(s, { targets: [{ edgeOf: 'stock.top', corners: [1, 2] }] })).toContain(
      'edgeFinished',
    )
    // the stock top's outline is another target: a bevel and corners together
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'stock.top', corners: [2, 3] }],
    })
  })

  it('a corner in an outline profile offcut is a stale finding', async () => {
    const s = await blank()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'stock.top', corners: [0] }],
    })
    const g = input(s).operations.find((o) => o.id === 'edgeBreak1_edge1_frontLeft') as Extract<
      OperationGeometry,
      { kind: 'pocket' }
    >
    expect(g.stockCorner).toMatchObject({ corner: 0 })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '80', width: '40' },
    })
    const st = warnings(s).filter((w) => w.code === 'dfm.edgeBreakStale')
    expect(st.map((w) => w.message)).toEqual([
      "Chamfer 1: Stock top's front-left corner is cut away by Profile 1",
    ])
  })
})
