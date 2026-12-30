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
import { setupTouchOffs, unproven } from './touch-off'
import { setupZReferences } from './z-reference'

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
  /** A 6 mm hole in the raw top beside the facing. */
  hole = false,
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
  if (hole)
    await s.run('design.hole.add', {
      partId,
      center: ['85', '30'],
      diameter: '6',
      bottom: 'flat',
      depth: '5',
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
  it('DF1607: the file, the plan and Run name one spot per tool change, off the run’s own cuts', async () => {
    const s = await planSetup({ part: false, services: { region2d } })
    // the first tool cuts the middle, where the usual spot of an uncut face is
    for (const x of ['50', '15'])
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: rect(x, '16', '20'),
        depth: '3',
        floorRadius: '0',
      })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    for (const [i, tool] of [s.tools.flat6, s.tools.flat4].entries())
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: s.plan(planId).setups[0]!.operations[i]!.id,
        toolLibraryItemId: tool,
      })
    const e = await exported(s, planId)
    const plan = expectOk(loadMachiningPlan(s.plan(planId), 'mm', 'test'))
    const setup = plan.setups[0]!
    const refs = [...setupZReferences(plan, setup.id, region2d).values()].map((r) => r.zRef!.at)
    const places = programToolChanges(e).map((c) => c.place!)
    expect(places).toHaveLength(2)
    expect(places.map((p) => p.at)).toEqual(refs)
    // the pocket at X 50 is 16 mm wide: the spot stays clear of it, also for a second start
    expect(Math.abs(refs[0]![0] - 50) > 8 || Math.abs(refs[0]![1] - 30) > 10).toBe(true)
    for (const p of places) {
      expect(p.ifUncut).toBe(true)
      expect(p.again).toBeUndefined()
    }
    // the program goes there before its own tool change
    expect(e.text).toContain(`X${refs[1]![0].toFixed(3).replace(/\.?0+$/, '')} Y`)
  })

  it('a part faced inside its stock: the uncut spot, and the faced surface it is not', async () => {
    const { s, planId } = await partlyFaced()
    const e = await exported(s, planId)
    const changes = programToolChanges(e)
    expect(changes.map((c) => c.n)).toEqual([1, 2, 1])
    const faced = { label: 'Facing 1 floor', lower: 0.5 }
    // before the facing nothing is faced; its own cut stays off the spot, for a start inside it
    expect(changes[0]!.place).toEqual({
      at: expect.any(Array) as unknown,
      ifUncut: true,
      again: { at: changes[0]!.place!.at, ifUncut: true, faced },
    })
    for (const c of changes.slice(1)) expect(c.place).toMatchObject({ ifUncut: true, faced })
    // past the facing (its edge at X 60 and the tool) with room for the bit
    for (const c of changes) expect(c.place!.at![0]).toBeGreaterThan(63)
    // DF996: both pauses after the facing say it, with the spot the program goes to
    const lines = e.text.split('\n')
    const pauses = lines.filter((l) => l.startsWith('M0 ;') && l.includes('zero Z'))
    expect(pauses).toHaveLength(2)
    for (const l of pauses) expect(l).toMatch(/zero Z on stock top if uncut$/)
    const here = lines.filter((l) => l.startsWith('(Touch off Z here'))
    expect(here).toHaveLength(2)
    for (const l of here) {
      const [, x, y] =
        /^\(Touch off Z here, X(\S+) Y(\S+), if uncut: set Z0 on the stock top\)$/.exec(l)!
      expect(Number(x)).toBeGreaterThan(63)
      expect(lines.some((l) => l.replace(/^G0 /, '') === `X${x} Y${y}`)).toBe(true)
    }
    expect(
      lines.filter((l) => l === '(Touch off Z: not on Facing 1 floor, 0.50 lower)'),
    ).toHaveLength(2)
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(70)
  })

  it('DF996: the pause says nothing of a facing that comes later, nor without one', async () => {
    const { s, planId } = await partlyFaced(undefined, true)
    const ops = () => s.plan(planId).setups[0]!.operations
    const hole = ops().at(-1)!.id
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: hole,
      toolLibraryItemId: s.tools.flat4,
    })
    await s.run('plan.operation.move', { planId, planOperationId: hole, toIndex: 0 })
    const { text } = await exported(s, planId)
    const pauses = text.split('\n').filter((l) => l.startsWith('M0 ;') && l.includes('zero Z'))
    // hole (4 mm tool, first) → facing (6 mm) → pocket (4 mm) → pocket (6 mm)
    expect(pauses).toHaveLength(3)
    expect(pauses[0]).toMatch(/then zero Z$/)
    for (const l of pauses.slice(1)) expect(l).toMatch(/zero Z on stock top if uncut$/)
  })

  it('a wholly faced stock: the first tool has no lasting spot, the next none on the top', async () => {
    const { s, planId } = await partlyFaced(null)
    const changes = programToolChanges(await exported(s, planId))
    expect(changes[0]!.place?.ifUncut).toBe(true)
    expect(changes[0]!.place?.faced).toBeUndefined()
    // a start inside the facing: no uncut spot is left to name
    expect(changes[0]!.place?.again?.at).toBeUndefined()
    // the other runs zero on the floor, which the program itself names (DF69)
    expect(changes.slice(1).map((c) => c.place)).toEqual([undefined, undefined])
    const { text } = await exported(s, planId)
    expect(text).not.toContain('uncut')
    const pauses = text.split('\n').filter((l) => l.startsWith('M0 ;') && l.includes('zero Z'))
    expect(pauses).toHaveLength(2)
    for (const l of pauses) expect(l).toMatch(/zero Z on Facing 1 floor$/)
  })

  it('the plan says the same places before there is a program', async () => {
    const { s, planId } = await partlyFaced()
    const plan = expectOk(loadMachiningPlan(s.plan(planId), 'mm', 'test'))
    const places = [...setupTouchOffs(plan, plan.setups[0]!, region2d).values()].map(unproven)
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
