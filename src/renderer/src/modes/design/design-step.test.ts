// The step each Design selection stands for and the state a pick is made on (hardening DF1126), on
// a part built through the real commands. Doc: docs/plans/proposal-part-at-step.md#design
import { describe, expect, it } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import type { PickRequestState } from '../../state/ui-store'
import { designStep, pickedFor } from './design-step'
import { faceSelectionId } from './face-selection'
import { designPart } from './model'

const FIXTURE = ['facing1', 'pocket1', 'drill1', 'drill2', 'drill3', 'drill4', 'profile1']

/** facing1, pocket1, drill1 to 4, profile1 (the fixture), a counterbored hole, 2 clones of a pocket, a chamfer, a mark, a facing. */
async function part() {
  const s = await planSetup()
  const { partId } = s
  await s.run('design.hole.add', {
    partId,
    center: ['10', '10'],
    type: 'counterbore',
    fastener: 'M3',
  })
  await s.run('design.pocket.add', {
    partId,
    shape: { kind: 'circle', center: ['20', '50'], diameter: '6' },
    depth: '2',
  })
  await s.run('design.clones.add', {
    partId,
    source: { operationIds: ['pocket2'] },
    rows: [{ kind: 'offset', count: 2, du: '10', dv: '0' }],
  })
  await s.run('design.edgeBreak.add', { partId, targets: [{ edgeOf: 'pocket1' }] })
  await s.run('design.mark.add', {
    partId,
    shape: { kind: 'circle', center: ['70', '50'], diameter: '6' },
  })
  await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: '0.5' })
  return { s, partId, part: () => designPart(s.d.doc, partId)! }
}

describe('the step of a Design selection (DF1126)', () => {
  it('an item with all it owns, a nested one, a copy, a floor; none for the stock', async () => {
    const t = await part()
    const p = t.part()
    const all = p.dto.operations.map((o) => o.id)
    const cuts = p.dto.operations.filter((o) => o.kind !== 'mark').map((o) => o.id)
    /** The cuts up to and with `id`. */
    const upTo = (id: string) => cuts.slice(0, cuts.indexOf(id) + 1)
    const step = (...ids: string[]) => designStep(p, ids)?.operationIds
    const copies = all.filter((id) => id.startsWith('clones1_'))
    expect(copies).toHaveLength(2)

    expect(step(all[0]!)).toEqual([all[0]])
    // a hole and either of its operations: both
    for (const id of ['hole1', 'hole1_counterbore', 'hole1_drill'])
      expect(step(id)).toEqual(upTo('hole1_drill'))
    // the source alone, its Clones, one copy and a copy's operation: all copies
    expect(step('pocket2')).toEqual(upTo('pocket2'))
    for (const id of ['clones1', 'clones1_2', copies[0]!, faceSelectionId(`${copies[1]!}.floor`)])
      expect(step(id)).toEqual(upTo(copies[1]!))
    expect(step(faceSelectionId('pocket1.floor'))).toEqual(upTo('pocket1'))
    const chamfer = all.find((id) => id.startsWith('edgeBreak1_'))!
    expect(step('edgeBreak1')).toEqual(upTo(chamfer))
    // a mark cuts nothing, but is there from its place on
    expect(designStep(p, ['mark1'])).toMatchObject({ operationIds: upTo(chamfer) })
    expect([...designStep(p, ['mark1'])!.marks]).toEqual(['mark1'])
    expect(designStep(p, ['edgeBreak1'])!.marks.size).toBe(0)
    // both sides are one order; several items: the last of them
    expect(step('facing2')).toEqual(cuts)
    expect(step('hole1', 'pocket1')).toEqual(upTo('hole1_drill'))

    for (const none of [faceSelectionId('stock.top'), 'gone']) expect(step(none)).toBeUndefined()
    expect(designStep(p, [])).toBeUndefined()

    // walking the list and starting a pick are made ready
    expect(designStep(p, ['hole1'])!.warmUp).toEqual([upTo('pocket2'), upTo('profile1')])
  })

  it('leaves switched-off operations out, also at their own step', async () => {
    const t = await part()
    await t.s.run('design.part.update', { partId: t.partId, disabled: ['hole1'] })
    const p = t.part()
    expect(designStep(p, ['hole1'])!.operationIds).toEqual(FIXTURE)
    expect(designStep(p, ['pocket2'])!.operationIds).toEqual([...FIXTURE, 'pocket2'])
  })

  it('a pick is made on the part before its item; corners on the item itself', async () => {
    const p = (await part()).part()
    const pick = (over: Partial<PickRequestState>) =>
      pickedFor({ owner: '', field: '', eligible: new Set(), onPick: () => {}, ...over })
    const state = (over: Partial<PickRequestState>) => {
      const f = pick(over)
      return f && designStep(p, [f.item], f.at)?.operationIds
    }
    expect(state({ owner: 'facing1:on' })).toEqual([])
    expect(state({ owner: 'pocket1:on' })).toEqual(['facing1'])
    expect(state({ owner: 'hole1:on' })).toEqual(FIXTURE)
    expect(state({ owner: 'pocket2:shape.center.0' })!.at(-1)).toBe('hole1_drill')
    // a Clones comes after its source
    expect(state({ owner: 'clones:clones1:0:about' })!.at(-1)).toBe('pocket2')
    expect(state({ owner: 'edgeBreak1:targets', edgeBreak: 'edgeBreak1' })!.at(-1)).toMatch(
      /^clones1_/,
    )
    expect(state({ owner: 'pocket1:reliefs', cornersOf: 'pocket1' })).toEqual([
      'facing1',
      'pocket1',
    ])
    // a Clones not made yet
    expect(state({ owner: 'clones:draft:0:about' })).toBeUndefined()
  })
})
