// DF274 Fold for patterns: one lattice over the top and a faced plane hinged on its front edge.
// The cells on the plane continue the top's lattice (developed coordinates: same pitch, no phase
// jump; a cell crossing the hinge is split, both halves meeting at it); the plane's portion is an
// owned pocket on the plane that evaluates; the refusals.
// Spec: docs/modes/patterns.md#fold-and-connect-hardening-df274
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { regionArea, type Region } from '../../geometry/2d/model'
import { translateRegion } from '../../geometry/2d/place'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { evaluatePart } from '../../geometry/evaluate'
import { develop, applyRigid, invertRigid } from '../../geometry/fold'
import { loadManifold } from '../../geometry/manifold'
import type { SolidKernel } from '../../geometry/solid-port'
import { designSetup, type DesignSetup } from '../design.fixture'
import { partGeometryInput } from '../load'

const region2d = nodeRegion2d()
let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

/** Top 100 × 60 (30 thick); plane1: the front face turned 30° about its top edge, faced. */
async function folded(): Promise<DesignSetup> {
  const s = await designSetup({ thickness: '30', services: { region2d } })
  await s.run('design.plane.set', { partId: s.partId, face: '-y', hinge: 'vMax', angle: '30' })
  await s.run('design.facing.add', { partId: s.partId, on: 'plane1', depth: '0' })
  return s
}

const GRID = {
  lattice: 'square',
  cell: { kind: 'rectangle', length: '6', width: '6' },
  spacing: { pitch: ['10', '10'] },
  margin: '0',
  fit: 'clip',
  depth: '1',
}

/** A pocket's region in its face (plane) frame. */
const regionOf = (s: DesignSetup, id: string): Region => {
  const g = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
  const op = g.operations.find((o) => o.id === id)!
  if (op.kind !== 'pocket' || op.shape.contour.kind !== 'region') throw new Error('no region')
  return translateRegion(op.shape.contour.region, op.shape.center)
}

interface Box {
  min: [number, number]
  max: [number, number]
}
const box = (pts: readonly (readonly [number, number])[]): Box => ({
  min: [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))],
  max: [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))],
})
const boxes = (r: Region) => r.pieces.map((p) => box(p.outer.elements.flatMap((e) => [e.a, e.b])))

describe('pattern Fold', () => {
  it('continues the lattice over the hinge onto the plane, split cells meeting there', async () => {
    const s = await folded()
    const r = (await s.run('design.pattern.add', {
      partId: s.partId,
      ...GRID,
      fold: 'plane1',
    })) as {
      featureId: string
      operationIds: string[]
      foldCells?: number
    }
    expect(r.operationIds).toEqual(
      expect.arrayContaining(['pattern1_pocket', 'pattern1_plane1Pocket']),
    )
    expect(r.foldCells).toBeGreaterThan(0)
    const d = develop(
      '+z',
      { id: 'plane1', face: '-y', hinge: 'vMax', angle: 30 },
      { length: 100, width: 60, thickness: 30 },
    )
    if (d === 'foldHinge') throw new Error('refused')
    const D = invertRigid(d.back)
    const top = boxes(regionOf(s, 'pattern1_pocket'))
    const onPlane = boxes(regionOf(s, 'pattern1_plane1Pocket')).map((b) =>
      box([applyRigid(D, b.min), applyRigid(D, b.max)]),
    )
    // developed: the plane's cells lie below the hinge (v ≤ 0), the top's above it
    for (const b of onPlane) expect(b.max[1]).toBeLessThanOrEqual(1e-6)
    for (const b of top) expect(b.min[1]).toBeGreaterThanOrEqual(-1e-6)
    // one lattice: cell edges on both sides on the same 10 mm pitch, the phase taken from a
    // whole cell on the top (cut edges at the stock edges or the hinge aside)
    const whole = top.find((b) => b.min[0] > 1e-6 && b.min[1] > 1e-6)!
    const phase = (x: number, ref: number) => (((x - ref) % 10) + 10) % 10
    const near = (x: number) => Math.min(x, 10 - x)
    let checked = 0
    for (const b of onPlane) {
      if (b.min[0] > 1e-6) expect(near(phase(b.min[0], whole.min[0]))).toBeCloseTo(0, 6)
      if (b.max[1] < -1e-6) {
        expect(near(phase(b.min[1], whole.min[1]))).toBeCloseTo(0, 6)
        expect(b.max[1] - b.min[1]).toBeCloseTo(6, 6)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(10)
    // a cell split by the hinge: a top piece starting at v = 0 meets a plane piece ending there,
    // same u span and 6 mm high together
    const topCut = top.filter((b) => Math.abs(b.min[1]) < 1e-6)
    const planeCut = onPlane.filter((b) => Math.abs(b.max[1]) < 1e-6)
    expect(topCut.length).toBeGreaterThan(0)
    expect(planeCut.length).toBe(topCut.length)
    for (const t of topCut) {
      const m = planeCut.find((b) => Math.abs(b.min[0] - t.min[0]) < 1e-6)!
      expect(m.max[0]).toBeCloseTo(t.max[0], 6)
      expect(t.max[1] - m.min[1]).toBeCloseTo(6, 6)
    }
    // the part evaluates; the plane's cells remove their area × depth (1 mm) more than without
    const volume = () => {
      const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
      return expectOk(kernel.withSolids((x) => evaluatePart(input, x, undefined, region2d))).volume
    }
    const withFold = volume()
    const planeArea = regionArea(regionOf(s, 'pattern1_plane1Pocket'))
    await s.run('design.pattern.update', { partId: s.partId, featureId: r.featureId, fold: null })
    // less what the two portions share: the wedge under the hinge (an edge of 60° here), where the
    // cells crossing it (60 mm of them) are cut from both sides
    const removed = volume() - withFold
    expect(removed).toBeLessThan(planeArea)
    expect(removed).toBeGreaterThan(planeArea - 2 * 60 * (1 / Math.sin(Math.PI / 3)))
  })

  it('names the plane portion by the plane, never its id; a renamed plane follows (DF352)', async () => {
    const s = await folded()
    await s.run('design.pattern.add', { partId: s.partId, ...GRID, fold: 'plane1' })
    expect(s.op('pattern1_plane1Pocket').name).toBe('Pattern 1 · Plane 1 pocket')
    await s.run('design.plane.set', { partId: s.partId, planeId: 'plane1', name: 'Front bevel' })
    expect(s.op('pattern1_plane1Pocket').name).toBe('Pattern 1 · Front bevel pocket')
    for (const o of s.part().operations) expect(o.name).not.toMatch(/plane\d/)
  })

  it('refuses an unfaced plane, a plane not on an edge of on, through and a chamfer; null turns it off', async () => {
    const s = await designSetup({ thickness: '30', services: { region2d } })
    const { partId } = s
    await s.run('design.plane.set', { partId, face: '-y', hinge: 'vMax', angle: '30' })
    const rules = async (args: object) =>
      (await s.fail('design.pattern.add', { partId, ...GRID, ...args }, 'model.invariant')).issues
        .map((i) => i.rule)
        .sort()
    expect(await rules({ fold: 'plane1' })).toEqual(['foldUnfaced'])
    await s.run('design.facing.add', { partId, on: 'plane1', depth: '0' })
    expect(await rules({ fold: 'plane1', on: 'stock.bottom' })).toEqual(['foldHinge'])
    expect(await rules({ fold: 'plane1', through: true })).toContain('foldThrough')
    expect(await rules({ fold: 'plane1', chamfer: {} })).toContain('foldChamfer')
    expect(await rules({ fold: 'plane2' })).toEqual(['unknownPlane'])
    const r = (await s.run('design.pattern.add', { partId, ...GRID, fold: 'plane1' })) as {
      featureId: string
    }
    const u = (await s.run('design.pattern.update', {
      partId,
      featureId: r.featureId,
      fold: null,
    })) as { operationIds: string[]; foldCells?: number }
    expect(u.operationIds).not.toContain('pattern1_plane1Pocket')
    expect(u.foldCells).toBeUndefined()
    expect(s.part().shapes?.map((x) => x.id)).not.toContain('pattern1_plane1Cells')
  })
})
