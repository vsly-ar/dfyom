// @module-tag heavy
// DF1374: what the panels read of a later tile: its copies' passes, the simulation of one pass in
// it, the touch-off surface that follows tile 1, and the relief of a finish cut on both sides.
// Doc: docs/modes/tiling.md#ui
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { decorRelief } from '../toolpath/decor-relief'
import { toolpathTool } from '../toolpath/inputs'
import type { CutToolpathEntry } from './in-process-stock'
import { machiningDTO } from './passes/roughing'
import { passesHere } from './passes/persisted'
import { loadMachiningPlan } from './plan'
import { planSimInput } from './sim/job'
import { tilePanel, type TilePanel } from './tile-panel.fixture'

let t: TilePanel
beforeAll(async () => {
  t = await tilePanel(true)
  for (const { id } of t.setups()) await t.s.program({ setupId: id })
})

const pathOf = (planOperationId: string) =>
  t.s.query('plan.toolpath.get', { planId: t.planId, planOperationId }) as CutToolpathEntry

describe('a later tile in the panels (DF1374)', () => {
  it('cuts tile 1’s passes on its own copies', () => {
    const plan = t.s.plan(t.planId)
    const [first, second] = plan.setups
    expect(passesHere(plan, first!)).toBe(first!.passes)
    const copy = second!.operations.find((o) => o.tileOf === first!.operations[0]!.id)!
    const own = passesHere(plan, second!).filter((p) => p.targets.some((x) => x.op === copy.id))
    expect(own.map((p) => p.type)).toEqual(['rough', 'clear', 'walls', 'raster'])
    const known = new Set(second!.operations.map((o) => o.id))
    expect(passesHere(plan, second!).every((p) => p.targets.every((x) => known.has(x.op)))).toBe(
      true,
    )
  })

  it('simulates a pass in the tile asked for, and in no other', () => {
    const plan = t.s.plan(t.planId)
    const loaded = expectOk(loadMachiningPlan(plan, 'mm', 'test'))
    const [first, second] = plan.setups
    const of = first!.operations[0]!.id
    const copy = second!.operations.find((o) => o.tileOf === of)!.id
    const played = (passId: string, setupId?: string) => {
      const input = planSimInput(loaded, plan, { kind: 'pass', passId, setupId }, pathOf)
      if (input.kind !== 'ready') throw new Error(input.kind)
      const inScope = input.job.units.filter((u) => u.inScope)
      return [...new Set(inScope.map((u) => `${u.setupId} ${u.planOperationId}`))]
    }
    const pass = (type: string) =>
      first!.passes.find((p) => p.type === type && p.targets[0]!.op === of)!.id
    for (const [type, suffix] of [
      ['rough', '_rough'],
      ['walls', ''],
      ['raster', '_raster'],
    ] as const) {
      expect(played(pass(type))).toEqual([`${first!.id} ${of}${suffix}`])
      expect(played(pass(type), first!.id)).toEqual([`${first!.id} ${of}${suffix}`])
      expect(played(pass(type), second!.id)).toEqual([`${second!.id} ${copy}${suffix}`])
    }
  })

  it('shows the relief of a finish whose strokes the tile cuts at both ends', () => {
    const plan = t.s.plan(t.planId)
    const loaded = expectOk(loadMachiningPlan(plan, 'mm', 'test'))
    for (const setup of machiningDTO(plan).setups) {
      const op = setup.operations.find((o) => o.id.endsWith('_raster'))!
      const relief = decorRelief(
        pathOf(op.id).toolpath!,
        toolpathTool(loaded.tools.get(op.tool!)!, op.tool!),
      )
      expect(relief!.surface).toBeCloseTo(-3, 6)
      expect(relief!.deepest).toBeCloseTo(0.3, 2)
    }
  })

  it('the surface chosen for a pass’s own run follows, its spot does not', async () => {
    const [first] = t.setups()
    const rough = `${first!.operations[0]!.id}_rough`
    const run = (await t.s.query('plan.warning.list', { planId: t.planId })) as {
      zRefs: { planOperationId: string; zRef: { surface: string } }[]
    }
    const { surface } = run.zRefs.find((r) => r.planOperationId === rough)!.zRef
    await t.s.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: rough,
      zRef: { surface, at: ['50 mm', '60 mm'] },
    })
    const refs = machiningDTO(t.s.plan(t.planId)).setups.map(
      (x) => x.operations.find((o) => o.id.endsWith('_rough'))!.zRef,
    )
    expect(refs).toEqual([{ surface, at: [50, 60] }, { surface }, { surface }])
  })
})
