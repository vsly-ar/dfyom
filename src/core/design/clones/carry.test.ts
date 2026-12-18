// DF685: a Clones source of several items moves to another face as one: changing one item's On
// moves the others standing on the Clones' face with it (their own update commands, one undo
// step); items on a member's surface follow their member; the instances and the Clones' `on`
// follow.
// Spec: docs/modes/features.md#editing-the-source
import { describe, expect, it } from 'vitest'
import { designSetup, type DesignSetup } from '../design.fixture'

const on = (s: DesignSetup, id: string) => s.op(id).on

/** A top facing, then a counterbored hole, a pocket and a drilling on its floor, cloned as one. */
async function group() {
  const s = await designSetup()
  await s.run('design.facing.add', { partId: s.partId, depth: '1' })
  await s.run('design.hole.add', {
    partId: s.partId,
    on: 'stock.top',
    center: ['20', '20'],
    fastener: 'M4',
    type: 'counterbore',
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'stock.top',
    shape: { kind: 'rectangle', center: ['40', '20'], length: '10', width: '8' },
    depth: '2',
  })
  await s.run('design.drilling.add', {
    partId: s.partId,
    on: 'pocket1.floor',
    center: ['40', '20'],
    diameter: '3',
    bottom: 'flat',
    depth: '2',
  })
  const DRILL = s.part().operations.at(-1)!.id
  await s.run('design.clones.add', {
    partId: s.partId,
    source: { featureIds: ['hole1'], operationIds: ['pocket1', DRILL] },
    rows: [{ kind: 'offset', count: 1, du: '0', dv: '25' }],
  })
  return s
}

describe('a Clones source moves to another face as one (DF685)', () => {
  it('a member feature moved: the plain operations on the old face go with it, one undo step', async () => {
    const s = await group()
    expect(on(s, 'pocket1')).toBe('stock.top')
    await s.run('design.hole.update', {
      partId: s.partId,
      featureId: 'hole1',
      on: 'facing1.floor',
    })
    expect(on(s, 'hole1_counterbore')).toBe('facing1.floor')
    expect(on(s, 'pocket1')).toBe('facing1.floor')
    // on a member's surface: follows its member
    expect(
      s.part().operations.find((o) => o.kind === 'drilling' && o.featureId === undefined)!.on,
    ).toBe('pocket1.floor')
    expect(on(s, 'clones1_2_pocket1')).toBe('facing1.floor')
    expect(on(s, 'clones1_2_hole1_counterbore')).toBe('facing1.floor')
    expect(s.part().features!.find((f) => f.id === 'clones1')!.on).toBe('facing1.floor')
    await s.undo()
    expect(on(s, 'hole1_counterbore')).toBe('stock.top')
    expect(on(s, 'pocket1')).toBe('stock.top')
    expect(s.part().features!.find((f) => f.id === 'clones1')!.on).toBe('stock.top')
  })

  it('a plain operation moved: the member feature goes with it', async () => {
    const s = await group()
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      on: 'facing1.floor',
    })
    expect(s.part().features!.find((f) => f.id === 'hole1')!.on).toBe('facing1.floor')
    expect(on(s, 'clones1_2_hole1_counterbore')).toBe('facing1.floor')
    expect(s.part().features!.find((f) => f.id === 'clones1')!.on).toBe('facing1.floor')
  })
})
