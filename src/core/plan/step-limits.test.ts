// DF1401: the part at a step of a plan is cut only in the step's tiles, and not where no tool goes.
// Volumes against hand values. Doc: docs/plans/proposal-part-at-step.md#what-the-tools-do-not-cut-df1401
import { rect, skinSheet, SHEET, type SkinSheet } from './skin.fixture'
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { StepCut } from '../design/part-at-step'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { evaluateStep, type PartAtStep } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import { OperationCache } from '../geometry/operation-cache'
import { stepInput } from '../geometry/part-at-step'
import type { SolidKernel } from '../geometry/solid-port'
import { applyPlacement, type Vec3 } from '../geometry/model'
import type { ToolpathCache } from '../toolpath/cache'
import { stockOf } from './feed-oracle.testing'
import { planOperationInputs } from './inputs'
import { planGeometryInput } from './plan'
import { len, libraryInput } from '../library/library.fixture'
import { flat6 } from './plan.fixture'
import { planStepCuts } from './step-limits'
import { tileBoundary } from './tiling'
import { addMachine, addVBit, setCutting } from './tiling-oracle.testing'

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

  // with toolpaths made, and against them: a tile's own moves reach its boundary and the seam
  it.each([
    ['along Y', 'y', 0],
    ['along Y on a setup turned 90°', 'y', 90],
    ['along X on a setup turned 90°', 'x', 90],
  ] as const)('%s: each cuts the side its toolpath goes over', async (_, axis, rotation) => {
    const s = await skinSheet()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { ...rect([100, 60], 160, 90), cornerRadius: '4 mm' },
      depth: '3 mm',
    })
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId: 'pocket1',
      tool: { kind: 'specific', toolLibraryItemId: s.tools.flat6 },
    })
    await addVBit(s)
    const travel =
      rotation === 0
        ? { x: '300', y: '80' }
        : axis === 'y'
          ? { x: '300', y: '130' }
          : { x: '80', y: '300' }
    await s.planIt({ machineLibraryItemId: await addMachine(s, travel) })
    const setupId = s.plan(s.planId).setups[0]!.id
    if (rotation !== 0) await s.run('plan.setup.update', { planId: s.planId, setupId, rotation })
    await s.run('plan.setup.update', { planId: s.planId, setupId, tiling: { overlap: '20 mm' } })
    const { setups } = s.plan(s.planId)
    expect(setups.length).toBeGreaterThan(1)
    expect(setups[0]!.tile!.axis).toBe(axis)
    await setCutting(s, [s.planId])
    await generate(s)
    // the part's axis the stock is pushed along
    const k = (axis === 'x') === (rotation === 0) ? 0 : 1
    const [from, to] = k === 0 ? [20, 180] : [15, 105]
    const across = k === 0 ? 90 : 160
    let done = 0
    for (const [n, x] of setups.entries()) {
      const own = x.operations.find((o) => o.designOperationIds.includes('pocket1'))!
      const { min, max } = boxOf(part(s, cutsOf(s, own.id)[0]!), 'pocket1.floor')
      expect([min[1 - k], max[1 - k]]).toEqual(k === 0 ? [15, 105] : [20, 180])
      const length = max[k]! - min[k]!
      // less what the round corners it has keep
      const corners = (n === setups.length - 1 ? 4 : 2) * (4 - Math.PI) * 4
      const off = removed(s, own.id) - (length * across - corners) * 3
      expect(Math.abs(off), `tile ${n + 1}`).toBeLessThan(1)
      expect(length, `tile ${n + 1}`).toBeGreaterThan(done)
      done = length
      // its own moves, put back into the part: over the cut's side, past it by the seam and the tool's radius
      const ends = cutPlaces(s, own.id).map((p) => p[k]!)
      const [lo, hi] = [Math.min(...ends) - 3, Math.max(...ends) + 3]
      const last = n === setups.length - 1
      const past = setups[0]!.tile!.seam + 3 + 0.01
      expect(
        lo >= min[k]! - past && hi <= max[k]! + past,
        `tile ${n + 1}: ${lo} … ${hi}, cut ${min[k]} … ${max[k]}`,
      ).toBe(true)
      // the first tile's moves come to its boundary
      if (n === 0) expect(hi - lo).toBeGreaterThan(length - 1)
      if (last) expect([min[k], max[k]]).toEqual([from, to])
    }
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

/** The plan's toolpaths, made as in the app. */
async function generate(s: SkinSheet): Promise<void> {
  const { jobId } = (await s.run('plan.toolpath.generate', { planId: s.planId })) as {
    jobId: string
  }
  const got = expectOk(await s.d.job(jobId).unwrap().result) as { operations: { status: string }[] }
  expect(got.operations.filter((o) => o.status === 'failed')).toEqual([])
}

/** Where the fed moves of a plan operation end, in the part's frame. */
function cutPlaces(s: SkinSheet, id: string): Vec3[] {
  const services = s.services as { toolpaths: ToolpathCache }
  const i = expectOk(planOperationInputs(s.d.doc, s.planId, undefined, port)).find(
    (x) => x.planOperationId === id,
  )!
  const { direction, rotation, zero } = i.setup
  const { part } = resolveSetupFrame({ direction, rotation, zero }, stockOf(i))
  return services.toolpaths
    .get(i.inputHash)!
    .passes.flatMap((p) => p.moves)
    .filter((m) => m.kind === 'line' || m.kind === 'arc')
    .filter((m) => m.role === 'cut')
    .map((m) => applyPlacement(part, m.to))
}

/** The box of one surface of a part (mm). */
function boxOf(p: PartAtStep, surface: string): { min: number[]; max: number[] } {
  const at = p.surfaces.indexOf(surface)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  p.triangleSurface.forEach((x, t) => {
    if (x !== at) return
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++) {
        const v = p.positions[3 * p.indices[3 * t + c]! + k]!
        min[k] = Math.min(min[k]!, v)
        max[k] = Math.max(max[k]!, v)
      }
  })
  const round = (v: number) => Math.round(v * 1000) / 1000
  return { min: min.map(round), max: max.map(round) }
}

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
    const { presets, ...mill } = flat6()
    const tool = async (d: string) =>
      (
        (await s.run('library.tool.add', {
          values: libraryInput({
            ...mill,
            presets: presets.map((p) => ({ ...p, stepover: len('1') })),
            name: `Flat ${d}`,
            diameter: len(d),
          }),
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
      // of a shape of its own: its sharp corners are a warning, not an error
      const own = (await s.run('design.shape.add', {
        partId: s.partId,
        items: [item(40, 4)],
      })) as { shapeId: string }
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: { kind: 'named', shapeId: own.shapeId, center: ['40 mm', '60 mm'] },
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

  it('follows the tool of its operation, with toolpaths made before and after', async () => {
    // the 4 mm region is a later pocket's too, so no finding tells of it
    const s = await regions('3')
    const { operations } = s.plan(s.planId).setups[0]!
    const of = (d: string) => operations.find((o) => o.designOperationIds.includes(d))!.id
    expect(operations[0]!.id).toBe(of('pocket1'))
    await generate(s)
    const before = cutsOf(s, of('pocket1'))[0]!
    expect(removed(s, of('pocket1'))).toBeCloseTo(30 * 20 * 2, 1)
    const { items } = s.query('library.tool.list', {}) as { items: { id: string; name: string }[] }
    await s.run('plan.tool.assign', {
      planId: s.planId,
      planOperationId: of('pocket1'),
      toolLibraryItemId: items.find((t) => t.name === 'Flat 3')!.id,
    })
    // at once, before its new toolpath, and with it
    expect(removed(s, of('pocket1'))).toBeCloseTo((30 + 4) * 20 * 2, 1)
    await generate(s)
    expect(removed(s, of('pocket1'))).toBeCloseTo((30 + 4) * 20 * 2, 1)
    expect(cutsOf(s, of('pocket1'))[0]).not.toEqual(before)
  })
})
