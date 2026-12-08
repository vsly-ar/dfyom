// design.plane.set (SM-10e): add, update, remove; the record's rules; operations on the plane keep
// it from going and refuse a change they no longer fit. Doc: docs/architecture/stock-model.md#sm-10e-implemented
import { describe, expect, it } from 'vitest'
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
    // a profile is refused on a plane (planeOperation)
    const e = await s.fail(
      'design.profile.add',
      { partId, on: 'plane1', shape: { kind: 'circle', center: ['50', '30'], diameter: '10' } },
      'model.invariant',
    )
    expect(JSON.stringify(e.issues)).toContain('planeOperation')
  })
})
