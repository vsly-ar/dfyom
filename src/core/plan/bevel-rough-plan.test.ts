// @module-tag heavy
// DF601 through the plan (docs/modes/edge-chamfers.md#roughing-a-wide-bevel-df601): a `rough`
// pass on a loop chamfer machines `<op>_rough` (the flat end mill's terraces, leaving the pass's
// stock) before the chamfer, whose V-bit then only finishes; BR-E's default; the flat end mill
// checks; the outside profile's slot check.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { machiningDTO } from './passes/roughing'
import { addRoughPass, opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

const vbit = (diameter: string) => ({
  name: `V ${diameter}`,
  type: 'chamferMill' as const,
  diameter: len(diameter),
  angle: deg('90'),
  fluteLength: len('10'),
  overallLength: len('50'),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets: [],
})

/**
 * A 40 × 30 pocket 6 deep (or the outline of a 40 × 30 part), its edge chamfered `width` × 45°
 * by a Ø `v` V-bit.
 */
async function bevelPlan(width: string, v = '12', edge: 'pocket' | 'profile' = 'pocket') {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc })
  const vbitId = (
    (await s.run('library.tool.add', { values: libraryInput(vbit(v)) })) as { id: string }
  ).id
  const shape = { kind: 'rectangle', center: ['50', '30'], length: '40', width: '30' }
  if (edge === 'pocket') await s.run('design.pocket.add', { partId: s.partId, shape, depth: '6' })
  else await s.run('design.profile.add', { partId: s.partId, shape, side: 'outside' })
  await s.run('design.chamfer.add', { partId: s.partId, edgeOf: `${edge}1`, width })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const chamfer = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('chamfer1'))!.id
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  const generate = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    return expectOk(await s.d.job(jobId).unwrap().result) as {
      operations: { planOperationId: string; status: string }[]
    }
  }
  const toolpath = (id: string) =>
    (s.query('plan.toolpath.get', { planId, planOperationId: id }) as { toolpath: Toolpath })
      .toolpath
  const roughPasses = () =>
    s
      .plan(planId)
      .setups.flatMap((x) => x.passes)
      .filter((p) => p.type === 'rough')
  return { s, planId, vbitId, chamfer, warnings, generate, toolpath, roughPasses }
}

const zs = (t: Toolpath) =>
  t.passes.flatMap((p) => p.moves.flatMap((m) => ('to' in m ? [m.to[2]] : [])))

describe('bevel roughing in a plan (DF601)', () => {
  it('a rough pass machines <op>_rough in terraces before the V-bit, which only finishes', async () => {
    const t = await bevelPlan('2')
    // 2 mm < (12 − 0)/2: no roughing by default (BR-E)
    expect(t.roughPasses()).toEqual([])
    await addRoughPass(t.s, t.planId, [t.chamfer], { floor: '0.3' })
    const pass = t.roughPasses()[0]!
    expect(pass.tool).toBeDefined()
    const m = machiningDTO(t.s.plan(t.planId))
    const ids = m.setups[0]!.operations.map((o) => o.id)
    const rough = `${t.chamfer}_rough`
    expect(ids.indexOf(rough)).toBe(ids.indexOf(t.chamfer) - 1)
    expect(m.setups[0]!.operations.find((o) => o.id === rough)!.designOperationIds).toEqual([
      'chamfer1',
    ])
    expect(t.warnings().filter((w) => w.severity === 'error')).toEqual([])
    const before = t.toolpath(t.chamfer)
    const run = await t.generate()
    expect(run.operations.find((o) => o.planOperationId === rough)?.status).toBe('generated')
    const terraces = t.toolpath(rough)
    // DF950: steps of at most a tenth of the Ø 6 end mill down to the leave (2 − 0.3·√2 mm)
    expect(new Set(zs(terraces).filter((z) => z < -0.01)).size).toBe(2)
    expect(Math.min(...zs(terraces))).toBeGreaterThan(-2 - 1e-6)
    // the finish no longer starts from the air at full width
    expect(JSON.stringify(t.toolpath(t.chamfer))).not.toBe(JSON.stringify(before))
  })

  it('BR-E: a bevel wider than the V-bit reaches gets its roughing in a new plan', async () => {
    const t = await bevelPlan('4', '6')
    const [pass] = t.roughPasses()
    expect(pass?.targets.map((x) => x.op)).toEqual([t.chamfer])
    expect(pass?.tool).toBeDefined()
  })

  it('a V-bit cannot rough: the pass needs a flat end mill', async () => {
    const t = await bevelPlan('2')
    await addRoughPass(t.s, t.planId, [t.chamfer])
    const pass = t.roughPasses()[0]!
    await t.s.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: t.chamfer,
      passes: [{ id: pass.id, tool: t.vbitId }],
    })
    expect(
      t.warnings().find((w) => w.planOperationId === t.chamfer && w.rule === 'toolType'),
    ).toMatchObject({ severity: 'error', message: expect.stringContaining('bevel roughing') })
  })

  it("BR-F: an end mill wider than the outside profile's slot is flagged", async () => {
    const t = await bevelPlan('2', '12', 'profile')
    const profile = opsOf(t.s.plan(t.planId)).find((o) =>
      o.designOperationIds.includes('profile1'),
    )!.id
    await t.s.run('plan.tool.assign', {
      planId: t.planId,
      planOperationId: profile,
      toolLibraryItemId: t.s.tools.flat4,
    })
    await addRoughPass(t.s, t.planId, [t.chamfer])
    // the automatic choice is the profile's own Ø 4
    const slot = () =>
      t.warnings().find((w) => w.planOperationId === t.chamfer && w.rule === 'roughSlot')
    expect(slot()).toBeUndefined()
    const pass = t.roughPasses()[0]!
    await t.s.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: t.chamfer,
      passes: [{ id: pass.id, tool: t.s.tools.flat6 }],
    })
    expect(slot()).toMatchObject({ severity: 'warning', params: { diameter: 6, slotWidth: 4 } })
  })
})
