// The touch-off place on the stock top (hardening DF978): a part faced inside a larger stock keeps
// the uncut stock top as its Z reference, so Run names the uncut spot and the faced surface beside
// it. Spec: docs/modes/z-reference.md#the-place-on-the-stock-top-df978
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { programToolChanges } from '../post/export'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { loadMachiningPlan } from './plan'
import { planSetup, type PlanSetup } from './plan.fixture'
import { setupTouchOffs } from './touch-off'

const region2d = nodeRegion2d()

const rect = (x: string, l: string, w: string) => ({
  kind: 'rectangle',
  center: [x, '30'],
  length: l,
  width: w,
  cornerRadius: '3',
})

/**
 * 100 × 60 × 20 block: the left 60 mm faced 0.5 deep (6 mm flat), a pocket on that floor (4 mm
 * flat), an outline pocket with the 6 mm flat again: three tool runs, the first tool twice.
 */
async function partlyFaced(
  region: unknown = { band: { edge: 'left', width: '60' } },
): Promise<{ s: PlanSetup; planId: string }> {
  const s = await planSetup({ part: false, services: { region2d } })
  const partId = s.partId
  await s.run('design.facing.add', {
    partId,
    depth: '0.5',
    ...(region === null ? {} : { region }),
  })
  for (const x of ['15', '42'])
    await s.run('design.pocket.add', {
      partId,
      on: 'facing1.floor',
      shape: rect(x, '16', '20'),
      depth: '3',
      floorRadius: '0',
    })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const tools = [s.tools.flat6, s.tools.flat4, s.tools.flat6]
  for (const [i, design] of ['facing1', 'pocket1', 'pocket2'].entries()) {
    const ops = s.plan(planId).setups[0]!.operations
    const id = ops.find((o) => o.designOperationIds[0] === design)!.id
    await s.run('plan.tool.assign', { planId, planOperationId: id, toolLibraryItemId: tools[i]! })
    await s.run('plan.operation.move', { planId, planOperationId: id, toIndex: i })
  }
  return { s, planId }
}

const exported = async (s: PlanSetup, planId: string) =>
  expectOk(
    await exportPlan(s.d.doc, planId, {
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
      toolpaths: createToolpathCache(),
      region2d,
    }),
  )

describe('the place on the stock top (DF978)', () => {
  it('a part faced inside its stock: the uncut spot, and the faced surface it is not', async () => {
    const { s, planId } = await partlyFaced()
    const e = await exported(s, planId)
    const changes = programToolChanges(e)
    expect(changes.map((c) => c.n)).toEqual([1, 2, 1])
    const faced = { label: 'Facing 1 floor', lower: 0.5 }
    // before the facing nothing is faced; its own cut stays off the spot, for a start inside it
    expect(changes[0]!.place).toEqual({
      at: expect.any(Array) as unknown,
      uncut: true,
      again: { at: changes[0]!.place!.at, uncut: true, faced },
    })
    for (const c of changes.slice(1)) expect(c.place).toMatchObject({ uncut: true, faced })
    // past the facing (its edge at X 60 and the tool) with room for the bit
    for (const c of changes) expect(c.place!.at![0]).toBeGreaterThan(63)
    // the text says nothing of it (grbl.md goldens)
    expect(e.text).not.toMatch(/Touch off Z here|uncut/)
  })

  it('a wholly faced stock: the first tool has no lasting spot, the next none on the top', async () => {
    const { s, planId } = await partlyFaced(null)
    const changes = programToolChanges(await exported(s, planId))
    expect(changes[0]!.place?.uncut).toBe(true)
    expect(changes[0]!.place?.faced).toBeUndefined()
    // a start inside the facing: no uncut spot is left to name
    expect(changes[0]!.place?.again?.at).toBeUndefined()
    // the other runs zero on the floor, which the program itself names (DF69)
    expect(changes.slice(1).map((c) => c.place)).toEqual([undefined, undefined])
  })

  it('the plan says the same places before there is a program', async () => {
    const { s, planId } = await partlyFaced()
    const plan = expectOk(loadMachiningPlan(s.plan(planId), 'mm', 'test'))
    const places = [...setupTouchOffs(plan, plan.setups[0]!, region2d).values()]
    const changes = programToolChanges(await exported(s, planId))
    expect(places).toEqual(
      changes.map(({ place }) => {
        const { again: _, ...now } = place!
        return now
      }),
    )
    const list = s.query('plan.warning.list', { planId }) as { zRefs: { place?: unknown }[] }
    expect(list.zRefs.slice(0, 3).map((r) => r.place)).toEqual(places)
  })
})
