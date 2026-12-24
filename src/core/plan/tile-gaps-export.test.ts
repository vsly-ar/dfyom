// @module-tag heavy
// (tagged for its mock: T1 runs without module isolation)
// DF1373: the guard of a tiled job's export, apart from what makes the copies: a machining view
// without a later tile's copy of a pass is refused, naming the pass and the tile.
// Doc: docs/modes/tiling.md#model
import { afterEach, describe, expect, it, vi } from 'vitest'
import { exportPlan } from '../post/plan-export'
import type { PlanDTO } from './plan.dto'
import { rect, skinSheet } from './skin.fixture'
import { addMachine, addVBit } from './tiling-oracle.testing'

/** What the later tiles' copies are of: these are taken out of the view. */
const dropped = vi.hoisted(() => ({ of: undefined as RegExp | undefined }))
vi.mock('./passes/roughing', async (original) => {
  const real = await original<typeof import('./passes/roughing')>()
  const machiningDTO = (plan: PlanDTO): PlanDTO => {
    const view = real.machiningDTO(plan)
    const { of } = dropped
    if (of === undefined) return view
    return {
      ...view,
      setups: view.setups.map((s) => ({
        ...s,
        operations: s.operations.filter((o) => o.tileOf === undefined || !of.test(o.tileOf)),
      })),
    }
  }
  return { ...real, machiningDTO }
})
afterEach(() => {
  dropped.of = undefined
})

/** A pocket within one stepdown, roughed: the material check has nothing to say about it. */
async function shallow(of?: RegExp) {
  dropped.of = of
  const s = await skinSheet()
  await addVBit(s)
  const { id: tool } = (await s.run('library.tool.add', {
    values: {
      name: 'Big 12',
      type: 'flatEndMill',
      diameter: '12 mm',
      fluteLength: '20 mm',
      overallLength: '60 mm',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })) as { id: string }
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { ...rect([100, 60], 160, 40), cornerRadius: '6.5 mm' },
    depth: '1 mm',
  })
  await s.planIt({ machineLibraryItemId: await addMachine(s, { x: '120', y: '300' }) })
  const { id: setupId, operations } = s.plan(s.planId).setups[0]!
  const tiling = { overlap: '50 mm' }
  await s.run('plan.setup.update', { planId: s.planId, setupId, tiling })
  const planOperationId = operations[0]!.id
  const passes = [{ type: 'rough', tool }]
  await s.run('plan.operation.update', { planId: s.planId, planOperationId, passes })
  const said: (string | undefined)[] = []
  for (const x of s.plan(s.planId).setups) {
    const e = await exportPlan(s.d.doc, s.planId, s.services as never, { setupId: x.id })
    said.push(e.isOk() ? undefined : `${e.unwrapErr().issues[0]!.rule}: ${e.unwrapErr().message}`)
  }
  return said
}

describe('a pass missing in a later tile (DF1373)', () => {
  it('is no gap when each tile has its copy', async () => {
    expect(await shallow()).toEqual([undefined, undefined, undefined])
  })

  it('a roughing: refused by its name in each tile without it', async () => {
    const gap = (k: number) =>
      `tileGap: Pocket 1 · Roughing is cut in tile 1 but missing in Top, tile ${k}: remove it, or remove the tiling`
    expect(await shallow(/_rough$/)).toEqual([undefined, gap(2), gap(3)])
  })

  it('the operation itself: refused too', async () => {
    const [first, second] = await shallow(/^[^_]*$/)
    expect(first).toBeUndefined()
    expect(second).toBe(
      'tileGap: Pocket 1 is cut in tile 1 but missing in Top, tile 2: remove it, or remove the tiling',
    )
  })
})
