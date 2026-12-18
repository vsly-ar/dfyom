// design.plane.set (SM-10e): add, update, remove; the record's rules; operations on the plane keep
// it from going and refuse a change they no longer fit. Doc: docs/architecture/stock-model.md#sm-10e-implemented
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { oppositeEdge, PLANE_HINGES } from '../geometry/plane'
import { designSetup } from './design.fixture'

const pocket = (partId: string, depth = '6') => ({
  partId,
  on: 'plane1',
  shape: { kind: 'rectangle', center: ['50', '20'], length: '30', width: '16', cornerRadius: '3' },
  depth,
})

describe('design.plane.set', () => {
  it('adds with the defaults, updates, removes; one undo step each', async () => {
    const s = await designSetup({ thickness: '30' })
    const { partId } = s
    expect(await s.run('design.plane.set', { partId })).toEqual({ planeId: 'plane1' })
    expect(s.part().planes).toEqual([
      {
        id: 'plane1',
        name: 'Plane 1',
        face: '+z',
        hinge: 'vMin',
        angle: expect.objectContaining({ source: '15°' }),
      },
    ])
    await s.run('design.plane.set', { partId, face: '+x', hinge: 'uMax', angle: '30', name: 'B' })
    expect(s.part().planes?.map((p) => p.id)).toEqual(['plane1', 'plane2'])
    await s.run('design.plane.set', { partId, planeId: 'plane2', angle: '20°' })
    expect(s.part().planes?.[1]).toMatchObject({ name: 'B', face: '+x', hinge: 'uMax' })
    expect(s.part().planes?.[1]?.angle.source).toBe('20°')
    await s.undo()
    expect(s.part().planes?.[1]?.angle.source).toBe('30')
    await s.run('design.plane.set', { partId, planeId: 'plane2', remove: true })
    expect(s.part().planes?.map((p) => p.id)).toEqual(['plane1'])
    await s.run('design.plane.set', { partId, planeId: 'plane1', remove: true })
    expect(s.part().planes).toBeUndefined()
    // a new plane after removals takes the next free number
    expect(await s.run('design.plane.set', { partId })).toEqual({ planeId: 'plane1' })
  })

  it('refuses an angle outside (0°, 90°), an unknown plane, remove without an id', async () => {
    const s = await designSetup({ thickness: '30' })
    const { partId } = s
    for (const angle of ['0', '90', '-5'])
      expect(
        (await s.fail('design.plane.set', { partId, angle }, 'input.malformed')).issues,
      ).toEqual([expect.objectContaining({ path: ['angle'], rule: 'planeAngle' })])
    await s.fail('design.plane.set', { partId, planeId: 'plane7', angle: '10' }, 'input.malformed')
    await s.fail('design.plane.set', { partId, remove: true }, 'input.malformed')
    expect(s.part().planes).toBeUndefined()
  })

  it('a plane with a pocket on it cannot go; a steeper angle the pocket no longer fits is refused', async () => {
    const s = await designSetup({ thickness: '30' })
    const { partId } = s
    await s.run('design.plane.set', { partId })
    await s.run('design.pocket.add', pocket(partId))
    await s.fail(
      'design.plane.set',
      { partId, planeId: 'plane1', remove: true },
      'design.referenced',
    )
    // 80°: the plane leaves the 30 mm block 30 / sin 80° ≈ 30.5 mm from the hinge, the pocket's
    // footprint is past it
    await s.fail('design.plane.set', { partId, planeId: 'plane1', angle: '80' }, 'model.invariant')
    await s.run('design.plane.set', { partId, planeId: 'plane1', angle: '10' })
    // DF407: a through profile on a plane holds no tabs (planeOperation); added there it has none
    const e = await s.fail(
      'design.profile.add',
      {
        partId,
        on: 'plane1',
        shape: { kind: 'circle', center: ['50', '30'], diameter: '10' },
        tabs: { count: '4' },
      },
      'model.invariant',
    )
    expect(JSON.stringify(e.issues)).toContain('a through profile on a plane holds no tabs')
    await s.run('design.profile.add', {
      partId,
      on: 'plane1',
      shape: { kind: 'circle', center: ['50', '30'], diameter: '10' },
    })
    expect(s.op('profile1')).toMatchObject({ on: 'plane1', tabs: { count: { source: '0' } } })
    // a blind one's depth stays above the far skin under its own footprint
    await s.fail(
      'design.profile.update',
      { partId, operationId: 'profile1', depth: '40' },
      'model.invariant',
    )
    await s.run('design.profile.update', { partId, operationId: 'profile1', depth: '3' })
  })

  it('DF406: a bolt hole stands on a plane; its depth runs along the plane normal', async () => {
    const s = await designSetup({ thickness: '30' })
    const { partId } = s
    await s.run('design.plane.set', { partId })
    const hole = (args: object) =>
      s.run('design.hole.add', { partId, on: 'plane1', center: ['50', '30'], ...args })
    expect(await hole({ fastener: 'M4' })).toMatchObject({ operationIds: ['hole1_drill'] })
    expect(s.op('hole1_drill')).toMatchObject({ kind: 'drilling', on: 'plane1', bottom: 'through' })
    expect(await hole({ center: ['30', '20'], fastener: 'M4', type: 'counterbore' })).toMatchObject(
      { operationIds: ['hole2_counterbore', 'hole2_drill'] },
    )
    // the drill stands on the counterbore's floor, a face target in the plane frame
    expect(s.op('hole2_counterbore')).toMatchObject({ kind: 'pocket', on: 'plane1' })
    expect(s.op('hole2_drill')).toMatchObject({ on: 'hole2_counterbore.floor' })
    // DF408: a countersink's chamfer on the plane needs the plane faced first
    const sink = { partId, on: 'plane1', center: ['70', '20'], fastener: 'M4', type: 'countersink' }
    const e = await s.fail('design.hole.add', sink, 'model.invariant')
    expect(JSON.stringify(e.issues)).toContain('planeChamferFaced')
  })

  it('DF408: a round edge chamfer stands on a faced plane or a floor on it', async () => {
    const s = await designSetup({ thickness: '30' })
    const { partId } = s
    await s.run('design.plane.set', { partId })
    // a counterbore's drill mouth on its floor: open without facing the plane
    await s.run('design.hole.add', {
      partId,
      on: 'plane1',
      center: ['30', '20'],
      fastener: 'M4',
      type: 'recessedCountersink',
    })
    await s.run('design.facing.add', { partId, on: 'plane1', depth: '0' })
    expect(
      await s.run('design.hole.add', {
        partId,
        on: 'plane1',
        center: ['70', '20'],
        fastener: 'M4',
        type: 'countersink',
      }),
    ).toMatchObject({ operationIds: expect.arrayContaining(['hole2_drill']) })
    const chamfer = s.part().operations.find((o) => o.kind === 'chamfer' && o.on === 'plane1')
    expect(chamfer).toBeDefined()
  })

  it('DF890: toward sets the opposite hinge, both ways; with hinge it is refused; design.part.get carries it', async () => {
    for (const h of PLANE_HINGES) expect(oppositeEdge(oppositeEdge(h))).toBe(h)
    expect(PLANE_HINGES.map(oppositeEdge)).toEqual(['uMax', 'uMin', 'vMax', 'vMin'])
    const s = await designSetup({ thickness: '30' })
    const { partId } = s
    await s.run('design.plane.set', { partId, toward: 'vMin', angle: '20' })
    expect(s.part().planes?.[0]).toMatchObject({ hinge: 'vMax' })
    await s.run('design.plane.set', { partId, planeId: 'plane1', toward: 'uMax' })
    expect(s.part().planes?.[0]).toMatchObject({ hinge: 'uMin' })
    // one undo step
    await s.undo()
    expect(s.part().planes?.[0]).toMatchObject({ hinge: 'vMax' })
    const e = await s.fail(
      'design.plane.set',
      { partId, planeId: 'plane1', toward: 'uMin', hinge: 'uMax' },
      'input.malformed',
    )
    expect(e.issues).toEqual([
      expect.objectContaining({ path: ['toward'], rule: 'towardAndHinge' }),
    ])
    // the record keeps only hinge; the agent's read carries toward beside it
    expect(s.part().planes?.[0]).not.toHaveProperty('toward')
    const got = expectOk(s.d.query('design.part.get', { partId }, { kind: 'ui', id: 'test' }))
      .value as { part: { planes: { hinge: string; toward: string }[] } }
    expect(got.part.planes[0]).toMatchObject({ hinge: 'vMax', toward: 'vMin' })
  })
})
