// Hardening DF198 SP2's `tileBand` change (z-reference.ts): a deferred operation's paths stop a
// tool radius short of the seam past the tile's later boundary (DF224), so the floor they leave
// ends there too, and no touch-off spot is offered on stock the tile did not cut. Synthetic: a
// 200 × 60 × 20 board on 120 mm of X travel, tiled along X; a facing, then a blind profile with a
// 20 mm slot (a flat floor wide enough for a spot) and a chamfer of the profile with a V-bit.
// Doc: docs/modes/tiling.md#material-past-the-boundary-df224 (Touch-off spots)
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { clipRange } from '../toolpath/tile-clip'
import { planOperationInputs } from './inputs'
import { userTools } from './line-through.fixture'
import { planSetup } from './plan.fixture'
import { addMachine, addVBit, region2d, setCutting } from './tiling-oracle.testing'

interface Run {
  setupId: string
  planOperationId: string
  candidates: { surface: string; at: [number, number] }[]
}

const BOARD = {
  name: 'Board',
  shape: 'block',
  length: '200',
  width: '60',
  thickness: '20',
  material: { name: 'Walnut', class: 'hardwood' },
} as const

async function deferredFloorPlan() {
  const s = await planSetup({ part: false, services: { region2d }, stock: BOARD })
  await addVBit(s)
  const { flat, vbit } = await userTools(s)
  const partId = s.partId
  await s.run('design.facing.add', { partId, depth: '0.5' })
  await s.run('design.profile.add', {
    partId,
    shape: { kind: 'rectangle', center: ['100', '30'], length: '170', width: '30' },
    depth: '4',
    slotWidth: '20',
  })
  await s.run('design.chamfer.add', { partId, edgeOf: 'profile1', width: '1', angle: '90' })
  for (const [operationId, id] of [
    ['facing1', flat],
    ['profile1', flat],
    ['chamfer1', vbit],
  ] as const)
    await s.run('design.operation.tool.set', {
      partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: id },
    })
  await s.run('project.apply', {})
  const planId = await s.create({
    machineLibraryItemId: await addMachine(s, { x: '120', y: '300' }),
  })
  const setupId = s.plan(planId).setups[0]!.id
  await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '50' } })
  await setCutting(s, [planId])
  return { s, planId }
}

describe("a deferred operation's floor in a tile (DF198 SP2, tileBand)", () => {
  it('ends a tool radius short of the seam: no touch-off spot on the next tile’s uncut stock', async () => {
    const { s, planId } = await deferredFloorPlan()
    const setups = s.plan(planId).setups
    expect(setups.map((x) => x.tile?.index)).toEqual([0, 1, 2])
    const runs = (s.query('plan.warning.list', { planId }) as { zRefs: Run[] }).zRefs
    const inputs = expectOk(
      planOperationInputs(
        s.d.doc,
        planId,
        setups.flatMap((x) => x.operations.map((o) => o.id)),
        region2d,
      ),
    )
    for (const [k, setup] of setups.entries()) {
      const mine = runs.filter((r) => r.setupId === setup.id)
      const profile = inputs.find(
        (i) => i.setup.id === setup.id && i.operations.some((o) => o.id === 'profile1'),
      )!
      // the profile follows the facing: deferred, its paths up to the seam less its radius
      const clip = profile.tileClip!
      expect(clip.deferred).toBe(true)
      const R = profile.tool.diameter.canonical / 2
      // tile 1 (and 2) end before their boundary: the floor past it is not cut yet
      if (clip.to !== undefined) expect(clipRange(clip, 'path', R)[1]).toBeLessThan(clip.to)
      // the tile's first run (the flat: facing, then the profile) starts before its own profile:
      // the floor earlier tiles left ends short of this tile's range, so it is no candidate
      // (with the full lead it reached 10 mm into it)
      expect(mine).toHaveLength(2)
      const [first, chamfer] = mine as [Run, Run]
      expect(first.candidates.map((c) => c.surface)).not.toContain('profile1.floor')
      // the V-bit's run comes after the tile's own profile: its floor is offered, in the range
      // the tile cut (WCS: the clip's frame)
      const floor = chamfer.candidates.find((c) => c.surface === 'profile1.floor')
      expect(floor, `tile ${k + 1}`).toBeDefined()
      const [lo, hi] = clipRange(clip, 'path', R)
      expect(floor!.at[0]).toBeGreaterThanOrEqual(lo)
      expect(floor!.at[0]).toBeLessThanOrEqual(hi)
    }
  })
})
