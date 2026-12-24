// DF1401: the part at a step of a plan is cut only in the step's tiles, and not where no tool goes.
// Volumes against hand values. Doc: docs/plans/proposal-part-at-step.md#what-the-tools-do-not-cut-df1401
import { rect, skinSheet, SHEET, type SkinSheet } from './skin.fixture'
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { StepCut } from '../design/part-at-step'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { evaluateStep, type PartAtStep } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import { OperationCache } from '../geometry/operation-cache'
import { stepInput } from '../geometry/part-at-step'
import type { SolidKernel } from '../geometry/solid-port'
import { planGeometryInput } from './plan'
import { len, libraryInput } from '../library/library.fixture'
import { flat6 } from './plan.fixture'
import { planStepCuts } from './step-limits'
import { tileBoundary } from './tiling'
import { addMachine } from './tiling-oracle.testing'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const port = nodeRegion2d()
const STOCK = SHEET.length * SHEET.width * SHEET.thickness
const cache = new OperationCache()

const cutsOf = (s: SkinSheet, at: string): readonly StepCut[] =>
  planStepCuts(s.d.doc, s.planId, at, s.services)!

function part(s: SkinSheet, cut: StepCut): PartAtStep {
  const whole = expectOk(planGeometryInput(s.d.doc, s.planId, port))
  const input = stepInput(whole, cut.operationIds, [], false, cut.limits)
  return expectOk(kernel.withSolids((k) => evaluateStep(input, k, undefined, port, cache)))
}

/** What the step at `at` has cut away (mm³). */
const removed = (s: SkinSheet, at: string): number => STOCK - part(s, cutsOf(s, at)[0]!).volume

async function tiled(s: SkinSheet, axis: 'x' | 'y' = 'x') {
  await s.planIt({
    machineLibraryItemId: await addMachine(
      s,
      axis === 'x' ? { x: '120', y: '300' } : { x: '300', y: '80' },
    ),
  })
  await s.run('plan.setup.update', {
    planId: s.planId,
    setupId: s.plan(s.planId).setups[0]!.id,
    tiling: { overlap: '20 mm' },
  })
  const { setups } = s.plan(s.planId)
  expect(setups.length).toBeGreaterThan(1)
  return setups
}

describe('the tiles of a step', () => {
  it('cut a pocket up to their boundary, the last one all of it', async () => {
    const s = await skinSheet()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: rect([100, 60], 180, 40),
      depth: '3 mm',
    })
    const setups = await tiled(s)
    setups.forEach((x, k) => {
      const to = k === setups.length - 1 ? 190 : tileBoundary(x.tile!, k)
      const own = x.operations.find((o) => o.designOperationIds.includes('pocket1'))!
      expect(removed(s, own.id), `tile ${k + 1}`).toBeCloseTo((to - 10) * 40 * 3, 0)
      expect(removed(s, x.id), `setup ${k + 1}`).toBeCloseTo((to - 10) * 40 * 3, 0)
    })
    // the neighbours are made ready as they will be asked for
    const [first, next] = setups.map((x) => x.id)
    expect(cutsOf(s, first!)[1]).toEqual(cutsOf(s, next!)[0])
    // the face the cut ends at belongs to the pocket, and is none of its walls
    const faces = part(s, cutsOf(s, first!)[0]!).surfaces.filter((f) => f.startsWith('pocket1.'))
    expect(faces.sort()).toEqual(
      ['air', 'floor', 'wall[0]', 'wall[2]', 'wall[3]'].map((r) => `pocket1.${r}`),
    )
  })

  it('push along Y as well', async () => {
    const s = await skinSheet()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: rect([100, 60], 40, 100),
      depth: '3 mm',
    })
    const [first] = await tiled(s, 'y')
    expect(removed(s, first!.id)).toBeCloseTo((tileBoundary(first!.tile!, 0) - 10) * 40 * 3, 0)
  })

  it('cut a chamfer and a through outline up to the boundary, at every step', async () => {
    const s = await skinSheet()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: rect([100, 60], 140, 40),
      depth: '3 mm',
    })
    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'pocket1', width: '0.5 mm' })
    await s.outline([100, 60], 170, 90, { skin: null, tabs: { count: '4' } })
    const setups = await tiled(s)
    const { volume } = part(s, { operationIds: ['pocket1', 'chamfer1', 'profile1'] })
    let last = STOCK
    for (const o of setups.flatMap((x) => x.operations)) {
      const left = part(s, cutsOf(s, o.id)[0]!).volume
      expect(left, o.id).toBeLessThanOrEqual(last + 1e-6)
      last = left
    }
    expect(last).toBeCloseTo(volume, 3)
    expect(STOCK - part(s, cutsOf(s, setups[0]!.id)[0]!).volume).toBeLessThan(STOCK - volume)
  })

  it('cut a hole whole, in the tile that owns its centre', async () => {
    const s = await skinSheet()
    for (const x of ['30 mm', '170 mm'])
      await s.run('design.drilling.add', {
        partId: s.partId,
        center: [x, '60 mm'],
        diameter: '6 mm',
      })
    const setups = await tiled(s)
    expect(cutsOf(s, setups[0]!.id)[0]).toEqual({ operationIds: ['drill1'] })
    expect(cutsOf(s, setups.at(-1)!.id)[0]).toEqual({ operationIds: ['drill1', 'drill2'] })
  })
})

describe('a region no tool goes to', () => {
  async function regions(second?: string) {
    const s = await skinSheet()
    const item = (x: number, w: number) => ({ ...rect([x, 60], w, 20) })
    const { shapeId } = (await s.run('design.shape.add', {
      partId: s.partId,
      items: [item(40, 4), item(100, 30)],
    })) as { shapeId: string }
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId, center: ['76.5 mm', '60 mm'] },
      depth: '2 mm',
    })
    const tool = async (d: string) =>
      (
        (await s.run('library.tool.add', {
          values: libraryInput({ ...flat6(), name: `Flat ${d}`, diameter: len(d) }),
        })) as { id: string }
      ).id
    const use = async (operationId: string, d: string) =>
      s.run('design.operation.tool.set', {
        partId: s.partId,
        operationId,
        tool: { kind: 'specific', toolLibraryItemId: await tool(d) },
      })
    await use('pocket1', '6')
    if (second !== undefined) {
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: rect([40, 60], 4, 20),
        depth: '2 mm',
      })
      await use('pocket2', second)
    }
    await s.planIt()
    return s
  }

  it('is left, and the walls of the others keep their numbers', async () => {
    const s = await regions()
    expect(s.findings('plan.restMaterial').map((w) => w.rule)).toContain('regionUncut')
    const [setup] = s.plan(s.planId).setups
    const at = setup!.operations[0]!.id
    expect(removed(s, at)).toBeCloseTo(30 * 20 * 2, 1)
    const of = (cut: StepCut) => part(s, cut).surfaces.filter((f) => f.startsWith('pocket1.wall['))
    const [cut] = cutsOf(s, at)
    const all = of({ operationIds: cut!.operationIds })
    expect(all).toHaveLength(8)
    expect(of(cut!)).toHaveLength(4)
    expect(all).toEqual(expect.arrayContaining(of(cut!)))
  })

  it('is cut from the operation on whose tool goes there', async () => {
    const s = await regions('3')
    expect(s.findings('plan.restMaterial').map((w) => w.rule)).not.toContain('regionUncut')
    const [setup] = s.plan(s.planId).setups
    const id = (d: string) => setup!.operations.find((o) => o.designOperationIds.includes(d))!.id
    const both = (30 + 4) * 20 * 2
    const order = setup!.operations.map((o) => o.designOperationIds[0])
    const first = order[0]!
    expect(removed(s, id(first))).toBeCloseTo((first === 'pocket1' ? 30 : 4) * 20 * 2, 1)
    expect(removed(s, setup!.id)).toBeCloseTo(both, 1)
  })
})
