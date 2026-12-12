// The hole's top-edge chamfer (hardening DF602): off by default; `chamfer: {}` adds the owned
// chamfer `<id>_chamfer` with the chamfer's defaults on the drilling's mouth or the counterbore's
// rim; `null` removes it; refused for the countersink types; issues at `chamfer.*`; persisted;
// carried by Clones. Spec: docs/modes/design-v0.4.md#top-edge-chamfer-df602
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { designSetup, type DesignSetup } from './design.fixture'
import { loadPart } from './load'

const ids = (s: DesignSetup) => s.part().operations.map((o) => o.id)
const exact = (q: unknown) => {
  const e = (q as { exact: { num: string; den: string } }).exact
  return Number(e.num) / Number(e.den)
}
const field = (s: DesignSetup, id: string, f: string) =>
  (s.op(id) as unknown as Record<string, unknown>)[f]
const add = (s: DesignSetup, args: object) =>
  s.run('design.hole.add', { partId: s.partId, center: ['30', '30'], fastener: 'M4', ...args })
const update = (s: DesignSetup, args: object) =>
  s.run('design.hole.update', { partId: s.partId, featureId: 'hole1', ...args })

describe("the hole's top-edge chamfer (DF602)", () => {
  it('is off by default; {} chamfers the drilling mouth 0.5 × 90°; null removes it', async () => {
    const s = await designSetup()
    await add(s, {})
    expect(ids(s)).toEqual(['hole1_drill'])
    await update(s, { chamfer: {} })
    expect(ids(s)).toEqual(['hole1_drill', 'hole1_chamfer'])
    expect(s.op('hole1_chamfer')).toMatchObject({
      kind: 'chamfer',
      on: 'stock.top',
      edgeOf: 'hole1_drill',
    })
    expect(exact(field(s, 'hole1_chamfer', 'width'))).toBe(0.5)
    expect(exact(field(s, 'hole1_chamfer', 'angle'))).toBe(90)
    // a new width keeps the angle
    await update(s, { chamfer: { width: '1' } })
    expect(exact(field(s, 'hole1_chamfer', 'width'))).toBe(1)
    expect(exact(field(s, 'hole1_chamfer', 'angle'))).toBe(90)
    await update(s, { chamfer: null })
    expect(ids(s)).toEqual(['hole1_drill'])
    await s.undo()
    expect(ids(s)).toEqual(['hole1_drill', 'hole1_chamfer'])
  })

  it("a counterbore's chamfer is on its rim, after the drill; persisted", async () => {
    const s = await designSetup()
    await add(s, { type: 'counterbore', chamfer: { width: '0.8', angle: '60' } })
    expect(ids(s)).toEqual(['hole1_counterbore', 'hole1_drill', 'hole1_chamfer'])
    expect(s.op('hole1_chamfer')).toMatchObject({ edgeOf: 'hole1_counterbore', on: 'stock.top' })
    const f = s.part().features!.find((x) => x.id === 'hole1') as Record<string, unknown>
    expect(f['chamfer']).toBeDefined()
    const loaded = expectOk(loadPart(s.d.doc, s.partId, 'test'))
    const hole = loaded.features[0]!.feature as unknown as { chamfer: { isSome(): boolean } }
    expect(hole.chamfer.isSome()).toBe(true)
  })

  it('is refused on a countersink; a type change to one drops it', async () => {
    const s = await designSetup()
    const e = await s.fail(
      'design.hole.add',
      { partId: s.partId, center: ['30', '30'], fastener: 'M4', type: 'countersink', chamfer: {} },
      'model.invariant',
    )
    expect(e.issues.map((i) => [i.path.join('.'), i.rule])).toContainEqual([
      'chamfer',
      'notForType',
    ])
    await add(s, { chamfer: {} })
    await update(s, { type: 'countersink' })
    expect(ids(s)).toEqual(['hole1_drill', 'hole1_countersink'])
    await update(s, { type: 'simple' })
    expect(ids(s)).toEqual(['hole1_drill'])
  })

  it("the chamfer's rules are reported at the hole's chamfer fields", async () => {
    const s = await designSetup()
    await add(s, {})
    const e = await s.fail(
      'design.hole.update',
      { partId: s.partId, featureId: 'hole1', chamfer: { angle: '150' } },
      'model.invariant',
    )
    expect(e.issues.map((i) => i.path.join('.'))).toContain('chamfer.angle')
    const w = await s.fail(
      'design.hole.update',
      { partId: s.partId, featureId: 'hole1', chamfer: { width: '0' } },
      'model.invariant',
    )
    expect(w.issues.map((i) => [i.path.join('.'), i.rule])).toContainEqual([
      'chamfer.width',
      'positive',
    ])
  })

  it('Clones of the hole carry its chamfer, each on its own copy', async () => {
    const s = await designSetup()
    await add(s, { type: 'counterbore', chamfer: {} })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'hole1' },
      rows: [{ kind: 'offset', count: 2, du: '15', dv: '0' }],
    })
    expect(s.op('clones1_2_hole1_chamfer')).toMatchObject({
      kind: 'chamfer',
      edgeOf: 'clones1_2_hole1_counterbore',
    })
    expect(s.op('clones1_3_hole1_chamfer')).toMatchObject({
      edgeOf: 'clones1_3_hole1_counterbore',
    })
    // the source follows: a new width reaches every copy
    await update(s, { chamfer: { width: '1' } })
    expect(exact(field(s, 'clones1_3_hole1_chamfer', 'width'))).toBe(1)
  })
})
