// DF1372: on a tiled setup the decorative and surface finish passes are cut in every tile, in tile
// 1's order; read off each tile's exported program. They were cut in tile 1 alone.
// Doc: docs/modes/tiling.md#model
import { describe, expect, it } from 'vitest'
import { rect, skinSheet, type SkinSheet } from './skin.fixture'
import { addMachine, addVBit } from './tiling-oracle.testing'

const tiled = async (s: SkinSheet) => {
  await s.planIt({ machineLibraryItemId: await addMachine(s, { x: '120', y: '300' }) })
  const tile = () =>
    s.run('plan.setup.update', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[0]!.id,
      tiling: { overlap: '50 mm' },
    })
  await tile()
  return s.plan(s.planId).setups
}

/** The operation comments of a tile's program, in order, with the feed moves under each. */
const cuts = async (s: SkinSheet, setupId: string) => {
  const { lines } = await s.program({ setupId })
  const out: [string, number][] = []
  for (const l of lines) {
    const name = /^\((Facing 1|Surface finish 1|Pocket 1|Tile mark \d)[^:]*\)$/.exec(l)?.[1]
    if (name !== undefined) out.push([name, 0])
    else if (/G[123] |^[XY]/.test(l) && out.length > 0) out.at(-1)![1]++
  }
  return out
}

describe('decorative passes in tiles (DF1372)', () => {
  it('a swirled finish: in every tile, after its facing and before the tile’s marks', async () => {
    const s = await skinSheet()
    await addVBit(s)
    await s.run('design.facing.add', { partId: s.partId, depth: '0.5 mm' })
    await s.run('design.surfaceFinish.add', { partId: s.partId, on: 'facing1.floor' })
    const setups = await tiled(s)
    expect(setups).toHaveLength(3)
    for (const [k, { id }] of setups.entries()) {
      const at = await cuts(s, id)
      const names = at.map(([n]) => n)
      expect(names.slice(0, 2)).toEqual(['Facing 1', 'Surface finish 1'])
      expect(at[1]![1]).toBeGreaterThan(500)
      expect(names.slice(2).every((n) => n.startsWith('Tile mark'))).toBe(true)
      expect(names.length > 2).toBe(k < 2)
    }
  })

  it('a pocket’s texture: in the tiles its floor reaches', async () => {
    const s = await skinSheet()
    await addVBit(s)
    await s.run('library.tool.add', {
      values: {
        name: 'Ball 6',
        type: 'ballEndMill',
        diameter: '6 mm',
        fluteLength: '20 mm',
        overallLength: '50 mm',
        fluteCount: '2',
        toolMaterial: 'carbide',
      },
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { ...rect([100, 60], 160, 40), cornerRadius: '6 mm' },
      depth: '2 mm',
    })
    await tiled(s)
    const pocket = s.plan(s.planId).setups[0]!.operations[0]!.id
    await s.run('plan.operation.update', {
      planId: s.planId,
      planOperationId: pocket,
      passes: [{ type: 'texture' }],
    })
    for (const { id } of s.plan(s.planId).setups) {
      const at = (await cuts(s, id)).filter(([n]) => n === 'Pocket 1')
      expect(at).toHaveLength(2)
      for (const [, n] of at) expect(n).toBeGreaterThan(20)
    }
  })
})
