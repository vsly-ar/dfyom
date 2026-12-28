// DF1191: a new item starts from the defaults, at the default place or the nearest free one.
// Doc: docs/modes/design.md#where-a-new-item-goes-df1191
import { describe, expect, it } from 'vitest'
import type { AddPlace } from '../../../../core/design/beside'
import { designSetup } from '../../../../core/design/design.fixture'
import { nodeRegion2d } from '../../../../core/geometry/2d/testing/node-wasm'
import {
  addPlace,
  borderTaken,
  placedAddArgs,
  placedLine,
  seenFloor,
  textCentre,
  type AddKind,
} from './add-place'
import { addArgs, designPart } from './model'

const ROOM = { length: 100, width: 60, thickness: 20 }

async function setup() {
  const s = await designSetup({ services: { region2d: nodeRegion2d() } })
  const { partId } = s
  const place = (on = 'stock.top') => addPlace(designPart(s.d.doc, partId)!, on, ROOM, undefined)
  const args = (kind: 'pocket' | 'drilling' | 'profile' | 'mark', on?: string) =>
    placedAddArgs(kind, ROOM, 'mm', undefined, place(on))
  return { ...s, place, args }
}
const num = (q: string) => parseFloat(q)
const centre = (a: Record<string, unknown>) =>
  ((a['center'] ?? (a['shape'] as { center: string[] }).center) as string[]).map(num)

describe('placedAddArgs (DF1191)', () => {
  it('an empty face takes the plain defaults', async () => {
    const { args } = await setup()
    for (const kind of ['pocket', 'drilling', 'profile'] as const)
      expect(args(kind)).toEqual(addArgs(kind, ROOM, 'mm'))
  })

  it('a second hole takes the default values clear of the first, not its values', async () => {
    const { args, run, partId } = await setup()
    await run('design.hole.add', {
      partId,
      center: args('drilling')['center'],
      type: 'counterbore',
      fastener: 'M4',
    })
    const next = args('drilling')
    expect(next['diameter']).toBe('6 mm')
    expect(centre(next)).not.toEqual([25, 20])
  })

  it('holes added one after another never share a place', async () => {
    const { args, run, partId, part } = await setup()
    for (let i = 0; i < 12; i++)
      await run('design.hole.add', { partId, center: args('drilling')['center'] })
    const at = part().operations.map((o) => (o.kind === 'drilling' ? o.center : []))
    const mm = at.map((c) => c.map((q) => Number(q.exact.num) / Number(q.exact.den)))
    for (const [i, a] of mm.entries())
      for (const b of mm.slice(i + 1))
        expect(Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!)).toBeGreaterThan(6 + 4.9)
  })

  // the bug: a named shape needs the 2D geometry; without it no outline was known and the copy of
  // the last hole landed exactly on it
  it('a part with a named shape and no 2D geometry yet still keeps holes apart', async () => {
    const { args, run, partId, place } = await setup()
    await run('design.shape.add', {
      partId,
      items: [{ kind: 'rectangle', center: ['0', '0'], length: '20', width: '10' }],
    })
    await run('design.pocket.add', {
      partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['70', '30'] },
      depth: '3',
    })
    await run('design.hole.add', { partId, center: args('drilling')['center'] })
    expect(place()!.cuts).toHaveLength(2)
    expect(centre(args('drilling'))).not.toEqual([25, 20])
  })

  it('a pocket too large for the room left is halved, its depth stays', async () => {
    const { args, run, partId } = await setup()
    await run('design.pocket.add', { partId, ...args('pocket') })
    const second = args('pocket')
    expect(second['depth']).toBe('5 mm')
    expect(num((second['shape'] as { length: string }).length)).toBe(17)
    const [x, y] = centre(second)
    expect(Math.abs(x! - 50) > 25 + 4.9 || Math.abs(y! - 30) > 15 + 4.9).toBe(true)
  })

  it('a pocket made small to fit keeps its corner radius: Round never comes on by itself', async () => {
    const { run, partId, part, place } = await setup()
    await run('design.pocket.add', {
      partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '64', width: '46' },
      depth: '6',
    })
    const crowded = placedAddArgs('pocket', ROOM, 'mm', undefined, place())
    const { length, width } = crowded['shape'] as { length: string; width: string }
    expect(num(length)).toBeLessThan(33)
    expect(Math.min(num(length), num(width))).toBeGreaterThanOrEqual(8)
    await run('design.pocket.add', { partId, ...crowded })
    expect(part().operations).toHaveLength(2)
    const op = part().operations.at(-1)!
    expect('shape' in op && op.shape?.kind === 'rectangle' && op.shape.round).toBeUndefined()
  })

  it('on a pocket’s floor the place is inside that pocket', async () => {
    const { args, run, partId } = await setup()
    await run('design.pocket.add', {
      partId,
      shape: { kind: 'rectangle', center: ['80', '40'], length: '30', width: '30' },
      depth: '5',
    })
    const [x, y] = centre(args('drilling', 'pocket1.floor'))
    expect(x).toBeGreaterThan(65)
    expect(y).toBeGreaterThan(25)
  })

  it('a second profile, line and text do not lie on the first', async () => {
    const { args, run, partId, place } = await setup()
    await run('design.profile.add', { partId, ...args('profile') })
    expect(args('profile')['shape']).not.toEqual(addArgs('profile', ROOM, 'mm')['shape'])
    expect(borderTaken(place(), [76, 36])).toBe(true)
    expect(borderTaken(place(), [100, 60])).toBe(false)

    const line = placedLine(ROOM, 'mm', place())
    await run('design.line.add', { partId, paths: [line] })
    expect(placedLine(ROOM, 'mm', place())).not.toEqual(line)

    expect(textCentre(ROOM, 'mm', placeOnEmpty())).toBeUndefined()
    await run('design.drilling.add', { partId, center: ['50', '30'], diameter: '6' })
    expect(textCentre(ROOM, 'mm', place())).toBeDefined()
  })
})

const placeOnEmpty = (): AddPlace => ({
  area: { min: [0, 0], max: [100, 60] },
  cuts: [],
})

// DF1594: a text on a face cut away in the middle lay in the air
describe('seenFloor (DF1594)', () => {
  const big = (partId: string, extra: object = {}) => ({
    partId,
    shape: { kind: 'rectangle', center: ['50', '30'], length: '90', width: '50' },
    depth: '4',
    ...extra,
  })
  const seen = (s: Awaited<ReturnType<typeof setup>>, kind: AddKind) =>
    seenFloor(designPart(s.d.doc, s.partId)!, kind, ROOM, nodeRegion2d())

  it('no room on the top: the floor in the middle, for every kind with a place', async () => {
    const s = await setup()
    await s.run('design.pocket.add', big(s.partId))
    for (const kind of ['pocket', 'drilling', 'mark', 'text', 'fill'] as const)
      expect(seen(s, kind), kind).toBe('pocket1.floor')
  })

  it('room beside the pocket: the top', async () => {
    const s = await setup()
    const shape = { kind: 'rectangle', center: ['50', '30'], length: '24', width: '20' }
    await s.run('design.pocket.add', big(s.partId, { shape }))
    for (const kind of ['pocket', 'drilling', 'mark', 'text', 'fill'] as const)
      expect(seen(s, kind), kind).toBeUndefined()
  })

  it('an empty face, and one cut through: the top', async () => {
    const s = await setup()
    expect(seen(s, 'fill')).toBeUndefined()
    await s.run('design.pocket.add', big(s.partId))
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      through: true,
    })
    expect(seen(s, 'text')).toBeUndefined()
  })
})
