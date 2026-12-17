// DF813 (FR9): an operation that depends on a cut of another direction goes to a later setup of
// its own direction when there is one, not to a new one. The typical-parts example (a top pocket,
// an outline cut from the stock bottom, an edge break on that outline's top edge) gives two setups,
// Bottom then Top, with every operation kept; the E4b case without a later setup ("Bottom 2") stays.
// Spec: docs/plans/proposal-fits-and-repeats.md#6-the-four-bugs
import { describe, expect, it } from 'vitest'
import { planSetup } from './plan.fixture'

const PLY = {
  name: 'Ply',
  shape: 'block',
  length: '160',
  width: '110',
  thickness: '18',
  material: { name: 'Birch ply', class: 'sheetGood' },
}

/** The DF813 example: a top pocket, an outline from the bottom, a fillet on its top edge. */
async function twoSided() {
  const s = await planSetup({ part: false, stock: PLY })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['80', '55'],
      length: '60',
      width: '40',
      cornerRadius: '4',
    },
    depth: '5',
  })
  await s.run('design.profile.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['80', '55'],
      length: '140',
      width: '90',
      cornerRadius: '6',
    },
    on: 'stock.bottom',
    slotWidth: '8',
    tabs: { count: '4', width: '8', thickness: '3' },
  })
  const outline = s.part().operations.find((o) => o.kind === 'profile')!.id
  await s.run('design.edgeBreak.add', {
    partId: s.partId,
    form: 'fillet',
    radius: '2',
    targets: [{ edgeOf: outline, on: 'stock.top' }],
  })
  await s.run('project.apply', {})
  return { s, outline }
}

describe('setups of operations that depend on another direction (DF813)', () => {
  it('the edge break on the outline from the bottom goes to the later Top setup: two setups', async () => {
    const { s, outline } = await twoSided()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = s.plan(planId)
    expect(plan.setups.map((x) => x.name)).toEqual(['Bottom', 'Top'])
    const ids = (i: number) => plan.setups[i]!.operations.flatMap((o) => o.designOperationIds)
    expect(ids(0)).toEqual([outline])
    // nothing dropped: the pocket and the edge break in the Top setup, every plan operation once
    expect(ids(1).sort()).toEqual(['edgeBreak1_edge1', 'pocket1'])
    expect(plan.setups.flatMap((x) => x.operations)).toHaveLength(3)
  })
})
