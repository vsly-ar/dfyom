// DF1194 FL1: clones of sloped pockets. A mirrored instance's floor is the mirror image of its
// source's (heights and volume against the reflected plane), equal to the same pocket drawn by
// hand on a plane hinged at the opposite edge; a moved one falls the same way; twice mirrored is
// not mirrored; it follows its plane; one centred on the line keeps its copy.
// Spec: docs/modes/clones-mirror.md#edge-cases-and-tests
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { evaluatePart } from '../../geometry/evaluate'
import { loadManifold } from '../../geometry/manifold'
import type { SlopeFloor } from '../../geometry/slope'
import type { SolidKernel } from '../../geometry/solid-port'
import { docToFiles, loadProjectFiles } from '../../project/layout'
import { designSetup, type DesignSetup } from '../design.fixture'
import { partGeometryInput } from '../load'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

type Flip = 'u' | 'v'
type Hinge = 'uMin' | 'uMax' | 'vMin' | 'vMax'
const rect = (u: string, v: string, length = '24', width = '16') => ({
  kind: 'rectangle',
  center: [u, v],
  length,
  width,
  cornerRadius: '0',
})
const mirror = (flip: Flip) => ({ kind: 'mirror', flip })

/** A 100 × 60 block with a pocket at (20, 15) on `plane1`. */
async function setup(hinge: Hinge = 'uMin', extra: object = {}): Promise<DesignSetup> {
  const s = await designSetup({ thickness: '30' })
  await s.run('design.plane.set', { partId: s.partId, hinge, angle: '15°' })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: rect('20', '15'),
    depth: '2',
    slope: 'plane1',
    ...extra,
  })
  return s
}
const clone = (s: DesignSetup, rows: object[], source: object = { operationIds: ['pocket1'] }) =>
  s.run('design.clones.add', { partId: s.partId, source, rows }) as Promise<{
    operationIds: string[]
    warnings: { code: string }[]
  }>

const input = (s: DesignSetup) => expectOk(partGeometryInput(s.d.doc, s.partId))
const slopeOf = (s: DesignSetup, id: string): SlopeFloor => {
  const op = input(s).operations.find((o) => o.id === id)
  if (op?.kind !== 'pocket' || op.slope === undefined) throw new Error(`${id} is not sloped`)
  return op.slope
}
const z = (f: SlopeFloor, u: number, v: number) => f.z0 + f.gradient[0] * u + f.gradient[1] * v
const volume = (s: DesignSetup) =>
  expectOk(kernel.withSolids((solids) => evaluatePart(input(s), solids))).volume

/** `b` is `a` reflected in `axes` about the block's centre. */
function expectReflected(a: SlopeFloor, b: SlopeFloor, axes: string) {
  for (const [u, v] of [
    [8, 7],
    [32, 7],
    [20, 23],
  ] as const)
    expect(z(b, axes.includes('u') ? 100 - u : u, axes.includes('v') ? 60 - v : v)).toBeCloseTo(
      z(a, u, v),
      9,
    )
}

describe('clones of sloped pockets (DF1194)', () => {
  it.each(['uMin', 'uMax', 'vMin', 'vMax'] as const)(
    'hinge %s: mirrored in u, in v and in both, each floor is the reflected one',
    async (hinge) => {
      const s = await setup(hinge)
      const one = 100 * 60 * 30 - volume(s)
      const r = await clone(s, [mirror('u'), mirror('v')])
      expect(r.operationIds).toEqual([
        'clones1_2_pocket1',
        'clones1_3_pocket1',
        'clones1_4_pocket1',
      ])
      const src = slopeOf(s, 'pocket1')
      for (const id of r.operationIds) {
        const flip = (s.op(id) as { slopeFlip?: string }).slopeFlip
        expect(flip, id).toBeDefined()
        expectReflected(src, slopeOf(s, id), flip!)
      }
      expect(
        new Set(r.operationIds.map((id) => (s.op(id) as { slopeFlip?: string }).slopeFlip)),
      ).toEqual(new Set(['u', 'v', 'uv']))
      expect(100 * 60 * 30 - volume(s)).toBeCloseTo(4 * one, 2)
    },
  )

  it('equals the pocket drawn by hand on a plane hinged at the opposite edge', async () => {
    const s = await setup()
    await clone(s, [mirror('u')])
    const hand = await setup()
    await hand.run('design.plane.set', { partId: hand.partId, hinge: 'uMax', angle: '15°' })
    await hand.run('design.pocket.add', {
      partId: hand.partId,
      shape: rect('80', '15'),
      depth: '2',
      slope: 'plane2',
    })
    const a = slopeOf(s, 'clones1_2_pocket1')
    const b = slopeOf(hand, 'pocket2')
    expect(a.gradient[0]).toBeCloseTo(b.gradient[0], 12)
    expect(a.gradient[1]).toBeCloseTo(b.gradient[1], 12)
    expect(a.z0).toBeCloseTo(b.z0, 9)
    expect(volume(s)).toBeCloseTo(volume(hand), 6)
  })

  it('a slope that runs out in the surface (DF1196) runs out on the mirrored side', async () => {
    const s = await setup('uMin', { depth: '-2' })
    const one = 100 * 60 * 30 - volume(s)
    expect(one).toBeGreaterThan(1)
    const r = await clone(s, [mirror('u')])
    expect(r.operationIds).toEqual(['clones1_2_pocket1'])
    expectReflected(slopeOf(s, 'pocket1'), slopeOf(s, 'clones1_2_pocket1'), 'u')
    expect(100 * 60 * 30 - volume(s)).toBeCloseTo(2 * one, 3)
  })

  it('a moved clone falls as its source, from the same depth', async () => {
    const s = await setup()
    await clone(s, [{ kind: 'offset', count: 1, du: '40', dv: '10' }])
    expect(s.op('clones1_2_pocket1')).not.toHaveProperty('slopeFlip')
    expect(z(slopeOf(s, 'clones1_2_pocket1'), 60, 25)).toBeCloseTo(
      z(slopeOf(s, 'pocket1'), 20, 15),
      9,
    )
  })

  it('a clone of a clone mirrored twice in u is not mirrored; the project loads back', async () => {
    const s = await setup()
    await clone(s, [mirror('u')])
    await clone(s, [{ ...mirror('u'), at: '46' }], { featureIds: ['clones1'] })
    expect(s.op('clones2_2_pocket1')).toMatchObject({ slopeFlip: 'u' })
    expect(s.op('clones2_2_clones1_2_pocket1')).toMatchObject({ slope: 'plane1' })
    expect(s.op('clones2_2_clones1_2_pocket1')).not.toHaveProperty('slopeFlip')
    await s.run('design.clones.update', {
      partId: s.partId,
      featureId: 'clones2',
      rows: [mirror('v')],
    })
    expect(s.op('clones2_2_clones1_2_pocket1')).toMatchObject({ slopeFlip: 'uv' })
    expect(expectOk(loadProjectFiles(expectOk(docToFiles(s.d.doc))))).toEqual(s.d.doc)
  })

  it('follows its plane: the angle and the hinge change both', async () => {
    const s = await setup()
    await clone(s, [mirror('u')])
    for (const change of [{ angle: '10°' }, { hinge: 'uMax' }, { hinge: 'vMin' }]) {
      await s.run('design.plane.set', { partId: s.partId, planeId: 'plane1', ...change })
      expectReflected(slopeOf(s, 'pocket1'), slopeOf(s, 'clones1_2_pocket1'), 'u')
    }
    // the source made flat: its copy too
    await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', slope: null })
    expect(s.op('clones1_2_pocket1')).not.toHaveProperty('slope')
    expect(s.op('clones1_2_pocket1')).not.toHaveProperty('slopeFlip')
  })

  it('centred on the line: kept and told as an overlap across the fall, dropped along it', async () => {
    const s = await setup('uMin', { shape: rect('50', '15') })
    const r = await clone(s, [mirror('u')])
    expect(r.operationIds).toEqual(['clones1_2_pocket1'])
    expect(r.warnings.map((w) => w.code)).toContain('dfm.cloneOverlap')
    // the plane turned to fall along the line: the copy is the original
    await s.run('design.plane.set', { partId: s.partId, planeId: 'plane1', hinge: 'vMin' })
    expect(s.part().operations.map((o) => o.id)).toEqual(['pocket1'])
    await s.run('design.plane.set', { partId: s.partId, planeId: 'plane1', hinge: 'uMin' })
    expect(s.part().operations.map((o) => o.id)).toEqual(['pocket1', 'clones1_2_pocket1'])
  })

  it('a breakout through the stock bottom is mirrored', async () => {
    const s = await setup('uMin', { depth: '25' })
    const one = 100 * 60 * 30 - volume(s)
    await clone(s, [mirror('u')])
    expect(100 * 60 * 30 - volume(s)).toBeCloseTo(2 * one, 2)
  })

  it('no command takes the mirrored slope: it is the expansion’s', async () => {
    const s = await setup()
    await clone(s, [mirror('u')])
    await s.fail(
      'design.pocket.update',
      { partId: s.partId, operationId: 'pocket1', slopeFlip: 'u' },
      'input.malformed',
    )
  })
})
