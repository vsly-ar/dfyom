// design.duplicate (QoL DF365): an independent copy beside the original, named "<name> copy";
// holes as features; refusals; one undo step. Doc: docs/modes/design.md#duplicate-df365
import { describe, expect, it } from 'vitest'
import { besideBox, BESIDE_GAP_MM } from './beside'
import { copyName } from './duplicate'
import { designSetup } from './design.fixture'
import { NAME_MAX } from '../library/item'
import { uiSource } from '../commands/testing'
import { expectOk } from '../../shared/testing/result'

const rect = (center: [string, string], length = '20', width = '10') => ({
  kind: 'rectangle',
  center,
  length,
  width,
  cornerRadius: '1',
})
const mm = (q: { exact: { num: string; den: string } }) => Number(q.exact.num) / Number(q.exact.den)

describe('copyName', () => {
  it('counts on from the base name and stays within the name limit', () => {
    expect(copyName('Pocket 1', new Set())).toBe('Pocket 1 copy')
    expect(copyName('Pocket 1', new Set(['Pocket 1 copy']))).toBe('Pocket 1 copy 2')
    expect(copyName('Pocket 1 copy', new Set(['Pocket 1 copy']))).toBe('Pocket 1 copy 2')
    expect(copyName('x'.repeat(200), new Set()).length).toBeLessThanOrEqual(NAME_MAX)
  })
})

describe('besideBox', () => {
  const box = { min: [10, 10], max: [30, 20] } as const
  it('steps along +u, then −u, +v, −v; skips taken places; same place when nothing fits', () => {
    expect(besideBox(box, [100, 60], [], 5)).toEqual([25, 0])
    expect(besideBox(box, [100, 60], [{ min: [36, 0], max: [60, 60] }], 5)).toEqual([0, 15])
    expect(besideBox(box, [32, 22], [], 5)).toEqual([0, 0])
    // nothing clear: the first place on the face
    expect(besideBox(box, [100, 22], [{ min: [0, 0], max: [100, 22] }], 5)).toEqual([25, 0])
  })
})

describe('design.duplicate', () => {
  it('copies a pocket beside it under a new id and name; one undo step', async () => {
    const s = await designSetup()
    const { partId } = s
    await s.run('design.pocket.add', { partId, shape: rect(['20', '30']), depth: '4' })
    expect(await s.run('design.duplicate', { partId, id: 'pocket1' })).toMatchObject({
      id: 'pocket2',
    })
    const copy = s.op('pocket2')
    expect(copy).toMatchObject({ name: 'Pocket 1 copy', depth: { source: '4' } })
    if (copy.kind !== 'pocket') throw new Error('pocket')
    expect(mm(copy.shape.center[0])).toBe(20 + 20 + BESIDE_GAP_MM.mm)
    expect(mm(copy.shape.center[1])).toBe(30)
    // independent: editing the original leaves the copy
    await s.run('design.pocket.update', { partId, operationId: 'pocket1', depth: '6' })
    expect(s.op('pocket2')).toMatchObject({ depth: { source: '4' } })
    await s.undo()
    await s.undo()
    expect(s.part().operations.map((o) => o.id)).toEqual(['pocket1'])
  })

  it('takes a given offset; copies a hole feature with its operations', async () => {
    const s = await designSetup()
    const { partId } = s
    await s.run('design.drilling.add', { partId, center: ['10', '10'], diameter: '5' })
    await s.run('design.duplicate', { partId, id: 'drill1', offset: [0, 20] })
    expect(s.op('drill2')).toMatchObject({ name: 'Drilling 1 copy' })
    const drill = s.op('drill2')
    if (drill.kind !== 'drilling') throw new Error('drilling')
    expect([mm(drill.center[0]), mm(drill.center[1])]).toEqual([10, 30])
    await s.run('design.hole.add', { partId, center: ['50', '30'] })
    // an owned operation stands for its feature
    const r = (await s.run('design.duplicate', { partId, id: 'hole1_drill' })) as { id: string }
    expect(r.id).toBe('hole2')
    const hole = s.part().features?.find((f) => f.id === 'hole2')
    expect(hole?.name).toBe('Bolt hole 1 copy')
    expect(s.part().operations.some((o) => o.featureId === 'hole2')).toBe(true)
  })

  it('refuses facings and features without a centre', async () => {
    const s = await designSetup()
    const { partId } = s
    await s.run('design.facing.add', { partId })
    expect(
      (await s.fail('design.duplicate', { partId, id: 'facing1' }, 'input.malformed')).issues,
    ).toEqual([expect.objectContaining({ path: ['id'], rule: 'notDuplicable' })])
    await s.fail('design.duplicate', { partId, id: 'pocket9' }, 'input.malformed')
  })

  // FR5: docs/modes/design.md#duplicate-df365
  it('copies an outside profile one slot width of stock beyond its slot, clear of other outlines', async () => {
    const s = await designSetup()
    const { partId } = s
    const tag = (center: [string, string]) => ({
      partId,
      shape: rect(center, '30', '12'),
      side: 'outside',
      slotWidth: '4',
    })
    await s.run('design.profile.add', tag(['21', '12']))
    await s.run('design.duplicate', { partId, id: 'profile1' })
    const at = (id: string) => {
      const o = s.op(id)
      if (o.kind !== 'profile') throw new Error('profile')
      return [mm(o.shape.center[0]), mm(o.shape.center[1])]
    }
    // 30 + 2 × 4 (the slots) + 4 (the web): the slots 4 mm apart
    expect(at('profile2')).toEqual([21 + 42, 12])
    const source = s.op('profile1')
    if (source.kind !== 'profile') throw new Error('profile')
    expect(s.op('profile2')).toMatchObject({ name: 'Profile 1 copy', tabs: source.tabs })
    // the next copy of the first skips the second: above it
    await s.run('design.duplicate', { partId, id: 'profile1' })
    expect(at('profile3')).toEqual([21, 12 + 24])
    const { warnings } = expectOk(s.d.query('design.warning.list', { partId }, uiSource()))
      .value as { warnings: { code: string }[] }
    const codes = warnings.map((w) => w.code)
    expect(codes.filter((c) => c.startsWith('dfm.slot'))).toEqual([])
  })
})
