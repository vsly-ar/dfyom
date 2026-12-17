// FR6: outside profiles of several outlines and blind profiles that start on a floor, through the
// design commands with the real 2D port: one profile for three separate outlines (tabs counted
// and placed per outline), a shape with a hole still refused, corner reliefs only on one outline;
// a blind profile on a pocket's floor (geometry from the floor down, its slot band on the floor),
// refused where the band reaches past it, for a through cut, and when the pocket moves after it.
// Doc: docs/modes/design-v0.3.md#outlines-and-floors-fr6,
// docs/plans/proposal-fits-and-repeats.md#3-outside-profiles
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { evaluatePart } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import type { OperationGeometry } from '../geometry/model'
import { profileOutlines } from '../geometry/outline'
import { resolveProfileTabs } from '../geometry/tab-hold'
import { regionProfileOperation } from '../toolpath/requests/profile'
import { designSetup, type DesignSetup } from './design.fixture'
import { disabledState } from './disabled'
import { partGeometryInput } from './load'

const region2d = nodeRegion2d()
const setup = () => designSetup({ services: { region2d } })

type Profile = Extract<OperationGeometry, { kind: 'profile' }>

const box = (u: number, length = 20) => ({
  kind: 'rectangle',
  center: [String(u), '0'],
  length: String(length),
  width: '12',
  cornerRadius: '2',
})

/** shape1: three 20 × 12 tags side by side, 10 mm apart. */
async function threeTags(s: DesignSetup) {
  await s.run('design.shape.add', { partId: s.partId, items: [box(-30), box(0), box(30)] })
}

function profile(s: DesignSetup, id: string): Profile {
  const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
  const g = input.operations.find((o) => o.id === id)
  if (g?.kind !== 'profile') throw new Error(`${id}: no profile`)
  return g
}

const named = { kind: 'named', shapeId: 'shape1', center: ['50', '30'] }

const kernel = expectOk(await loadManifold())

function evaluated(s: DesignSetup) {
  const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
  return expectOk(kernel.withSolids((k) => evaluatePart(input, k, undefined, region2d)))
}

describe('several outlines (FR6)', () => {
  it('one outside profile cuts three outlines, four tabs each', async () => {
    const s = await setup()
    await threeTags(s)
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: named,
      side: 'outside',
      slotWidth: '3',
      tabs: { count: '4', width: '3', thickness: '1' },
    })
    const g = profile(s, 'profile1')
    const views = profileOutlines(g)
    expect(views).toHaveLength(3)
    for (const v of views)
      expect(resolveProfileTabs(v, { length: 100, width: 60 }).centres).toHaveLength(4)
    // the 3D model: three parts cut free, each held by its own four tabs
    const e = evaluated(s)
    expect(e.pieces).toBe(1)
    expect(e.surfaces.filter((x) => /^profile1\.tab\[\d+\]\.top$/.test(x))).toHaveLength(12)
  })

  it('tab positions run along the outlines one after the other', async () => {
    const s = await setup()
    await threeTags(s)
    const L = 2 * (20 + 12) - 16 + 4 * Math.PI
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: named,
      side: 'outside',
      slotWidth: '3',
      tabs: {
        width: '3',
        positions: ['10', String(L + 10), String(2 * L + 10), String(2 * L + 30)],
      },
    })
    const views = profileOutlines(profile(s, 'profile1'))
    expect(views.map((v) => v.tabs.positions?.map((p) => Math.round(p * 1000) / 1000))).toEqual([
      [10],
      [10],
      [10, 30],
    ])
    // past the last outline is off the outlines
    const e = await s.fail(
      'design.profile.update',
      {
        partId: s.partId,
        operationId: 'profile1',
        tabs: { positions: ['10', String(3 * L + 1)] },
      },
      'model.invariant',
    )
    expect(e.issues.map((i) => i.rule)).toEqual(['tabOutside'])
  })

  it('a shape with a hole is refused: the holes take an inside profile', async () => {
    const s = await setup()
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [box(0, 40), { kind: 'circle', op: 'subtract', center: ['0', '0'], diameter: '6' }],
    })
    const e = await s.fail(
      'design.profile.add',
      { partId: s.partId, shape: named, side: 'outside' },
      'model.invariant',
    )
    expect(e.issues).toEqual([
      expect.objectContaining({
        rule: 'profileOneLoop',
        message: expect.stringContaining('cut the holes with an inside profile'),
      }),
    ])
  })

  it('inside profiles and grooves still take one loop; reliefs need one outline', async () => {
    const s = await setup()
    await threeTags(s)
    for (const side of ['inside', 'on'])
      expect(
        (
          await s.fail(
            'design.profile.add',
            { partId: s.partId, shape: named, side },
            'model.invariant',
          )
        ).issues.map((i) => i.rule),
      ).toContain('profileOneLoop')
    const e = await s.fail(
      'design.profile.add',
      { partId: s.partId, shape: named, side: 'outside', reliefs: {} },
      'model.invariant',
    )
    expect(e.issues.map((i) => i.rule)).toContain('reliefsOneOutline')
  })
})

describe('start on a floor (FR6)', () => {
  /** pocket1: 60 × 40 × 5 deep; profile1: a 30 × 20 outline on its floor, 2 deep. */
  async function onFloor(s: DesignSetup, outline = { length: '30', width: '20' }) {
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '60',
        width: '40',
        cornerRadius: '4',
      },
      depth: '5',
    })
    return s.run('design.profile.add', {
      partId: s.partId,
      on: 'pocket1.floor',
      shape: { kind: 'rectangle', center: ['50', '30'], ...outline, cornerRadius: '3' },
      side: 'outside',
      slotWidth: '4',
      depth: '2',
    })
  }

  it('a blind profile starts on a pocket floor: its cut runs from there', async () => {
    const s = await setup()
    await onFloor(s)
    expect(s.op('profile1')).toMatchObject({ on: 'pocket1.floor', depth: { source: '2' } })
    const g = profile(s, 'profile1')
    expect(g.onZ).toBe(-5)
    expect(g.depth).toBe(7)
    // the toolpath's operation: from the floor, 2 deep
    expect(regionProfileOperation(g, { length: 100, width: 60, thickness: 20 })).toMatchObject({
      onZ: -5,
      depth: 2,
      through: false,
    })
    // its floor is a surface 7 mm below the top
    const e = evaluated(s)
    expect(e.pieces).toBe(1)
    expect(e.surfaces).toContain('profile1.floor')
  })

  it('refuses a slot that reaches past the floor', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '60',
        width: '40',
        cornerRadius: '4',
      },
      depth: '5',
    })
    const e = await s.fail(
      'design.profile.add',
      {
        partId: s.partId,
        on: 'pocket1.floor',
        // 54 + 2 × 4 = 62 mm across the slot: 1 mm past each end wall
        shape: {
          kind: 'rectangle',
          center: ['50', '30'],
          length: '54',
          width: '20',
          cornerRadius: '3',
        },
        side: 'outside',
        slotWidth: '4',
        depth: '2',
      },
      'model.invariant',
    )
    expect(e.issues).toEqual([
      expect.objectContaining({
        path: ['on'],
        rule: 'slotOffFloor',
        message: expect.stringContaining('reaches past pocket1.floor'),
      }),
    ])
  })

  it('a through cut, and the floor pocket moved after it, are refused', async () => {
    const s = await setup()
    await onFloor(s)
    const through = await s.fail(
      'design.profile.update',
      { partId: s.partId, operationId: 'profile1', depth: null },
      'model.invariant',
    )
    expect(through.issues).toEqual([
      expect.objectContaining({
        rule: 'onSurface',
        message: expect.stringContaining('only a blind profile starts on a floor'),
      }),
    ])
    // switched off with the pocket (DF106), and it depends on the pocket's floor (`on` is a
    // reference): the pocket cannot move after it
    expect([...disabledState(s.part(), ['pocket1']).dependants]).toEqual(['profile1'])
    await s.fail(
      'design.operation.move',
      { partId: s.partId, operationId: 'pocket1', toIndex: 1 },
      'design.referenced',
    )
  })

  it('a floor too thin for the depth is refused', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '60',
        width: '40',
        cornerRadius: '4',
      },
      depth: '15',
    })
    const e = await s.fail(
      'design.profile.add',
      {
        partId: s.partId,
        on: 'pocket1.floor',
        shape: {
          kind: 'rectangle',
          center: ['50', '30'],
          length: '30',
          width: '20',
          cornerRadius: '3',
        },
        side: 'outside',
        slotWidth: '4',
        depth: '6',
      },
      'model.invariant',
    )
    expect(e.issues.map((i) => [i.path.join('.'), i.rule])).toEqual([['depth', 'aboveStockBottom']])
  })
})
