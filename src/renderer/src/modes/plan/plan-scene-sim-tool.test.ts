// @module-tag heavy
// DF614, DF888: the Simulation view's tool is the tool of the playhead's unit: a roughing pass
// with its own flat end mill shows that end mill (not the generic cone, not the finishing tool),
// at its operation's stickout, with the holder rule of every tool (SVQ3: no holder, no nut).
// Doc: docs/conventions/ui.md#tool-shape-df614-df615
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../../shared/result'
import { expectOk } from '../../../../shared/testing/result'
import { createInProcessWorkers } from '../../../../core/commands/jobs'
import { nodeRegion2d } from '../../../../core/geometry/2d/testing/node-wasm'
import { resolveHolder } from '../../../../core/library/holder'
import { len, libraryInput } from '../../../../core/library/library.fixture'
import type { ToolShape } from '../../../../core/library/tool-shape'
import { exportPlan } from '../../../../core/post/plan-export'
import { createToolpathCache } from '../../../../core/toolpath/cache'
import type { CutToolpathEntry } from '../../../../core/plan/in-process-stock'
import { loadMachiningPlan } from '../../../../core/plan/plan'
import { flat6, opsOf, planSetup } from '../../../../core/plan/plan.fixture'
import { planSimInput } from '../../../../core/plan/sim/job'
import { loadedPlanOf } from './model'
import { playheadUnit, unitToolShape } from './plan-scene-sim-tool'

describe('playheadUnit (DF614)', () => {
  const units = [
    { planOperationId: 'facing', inScope: false, start: 0 },
    { planOperationId: 'pocket', inScope: true, start: 0 },
    { planOperationId: 'pocket', inScope: true, start: 40 },
    { planOperationId: 'chamfer', inScope: true, start: 90 },
  ]
  it('the last scope unit started by the playhead; the first at 0; none without a scope', () => {
    expect(playheadUnit(units, 0)).toBe(units[1])
    expect(playheadUnit(units, 89.9)).toBe(units[2])
    expect(playheadUnit(units, 90)).toBe(units[3])
    expect(playheadUnit(units, 500)).toBe(units[3])
    expect(playheadUnit([units[0]!], 3)).toBeUndefined()
  })
})

/** A flat end: the profile's tip row reaches the cutting radius at height 0. */
const flatEnd = (s: ToolShape): boolean =>
  s.flutes.some(([r, z]) => z === 0 && Math.abs(r - s.cuttingRadius) < 1e-9)

describe('unitToolShape (DF888)', () => {
  it('a pocket roughed by its own Ø 8 flat end mill: each unit draws its own tool', async () => {
    const region2d = nodeRegion2d()
    const svc = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const s = await planSetup({
      part: false,
      services: svc,
      stock: {
        name: 'Lid',
        shape: 'block' as const,
        length: '80',
        width: '50',
        thickness: '12',
        material: { name: 'Walnut', class: 'hardwood' as const },
      },
    })
    const add = (values: object) => s.run('library.tool.add', { values: libraryInput(values) })
    await add({
      ...flat6(),
      name: 'Flat 3',
      diameter: len('3'),
      fluteLength: len('12'),
      presets: [],
    })
    await add({ ...flat6(), name: 'Flat 8', diameter: len('8') })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['40', '25'],
        length: '60',
        width: '40',
        cornerRadius: '1.5',
      },
      depth: '8',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const pocket = opsOf(s.plan(planId))[0]!.id
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket,
      stickout: '20',
      passes: [{ type: 'rough' }],
    })
    expectOk(await exportPlan(s.d.doc, planId, svc as never))
    const dto = s.plan(planId)
    const input = planSimInput(
      expectOk(loadMachiningPlan(dto, 'mm', 'test')),
      dto,
      { kind: 'operation', planOperationId: pocket },
      (id) => s.query('plan.toolpath.get', { planId, planOperationId: id }) as CutToolpathEntry,
    )
    if (input.kind !== 'ready') throw new Error(`not ready: ${input.kind}`)
    const units = input.job.units.filter((u) => u.inScope)
    const rough = units.filter((u) => u.planOperationId === `${pocket}_rough`)
    const finish = units.filter((u) => u.planOperationId === pocket)
    expect(rough.length).toBeGreaterThan(0)
    expect(finish.length).toBeGreaterThan(0)

    const loaded = loadedPlanOf(s.d.doc, dto)!
    const shapes = units.map((u) => {
      // the generic marker only for a tool that does not load: never here
      const shape = unitToolShape(s.d.doc, dto, u)
      expect(shape, u.planOperationId).toBeDefined()
      const tool = loaded.tools.get(u.toolId)!
      // SVQ3: the nut exactly when a holder resolves (the tool's, else the machine's)
      expect(shape!.nut !== undefined).toBe(resolveHolder(tool, loaded.machine).isSome())
      return shape!
    })
    // the roughing draws its Ø 8, the pocket its Ø 3; both flat, never the pointed cone
    for (const [i, u] of units.entries())
      expect(shapes[i]!.cuttingRadius, u.planOperationId).toBe(rough.includes(u) ? 4 : 1.5)
    expect(shapes.every(flatEnd)).toBe(true)
    // each tool at its own stickout in the plan (DF945): the pocket's is set, the Ø 8 of the
    // roughing has the recommended one (its 25 mm flutes + 1 mm)
    for (const [i, u] of units.entries())
      expect(shapes[i]!.length, u.planOperationId).toBe(rough.includes(u) ? 26 : 20)
    // the playhead walks from the roughing's tool to the pocket's at the tool change
    const atStart = playheadUnit(input.job.units, 0)!
    const atEnd = playheadUnit(input.job.units, input.job.duration)!
    expect(unitToolShape(s.d.doc, dto, atStart)!.cuttingRadius).toBe(4)
    expect(unitToolShape(s.d.doc, dto, atEnd)!.cuttingRadius).toBe(1.5)
  })
})
