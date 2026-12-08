// DF274 Fold for engraved patterns: diagonal tiles over the top and a faced plane hinged on its
// front edge. Lines crossing the hinge continue on the plane (developed: one run ends where the
// other starts) at the same level (a level step on the hinge blended before the cut); the plane's
// portion is an owned Line on the plane that evaluates; null turns it off.
// Spec: docs/modes/engraved-patterns.md#fold
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { evaluatePart } from '../../geometry/evaluate'
import { applyRigid, develop, invertRigid } from '../../geometry/fold'
import { loadManifold } from '../../geometry/manifold'
import type { Vec2 } from '../../geometry/model'
import type { SolidKernel } from '../../geometry/solid-port'
import { designSetup, type DesignSetup } from '../design.fixture'
import { partGeometryInput } from '../load'
import { engravingResolved } from './engraving'
import type { EngravingLine } from './resolve'

const region2d = nodeRegion2d()
let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

async function folded(): Promise<DesignSetup> {
  const s = await designSetup({ thickness: '30', services: { region2d } })
  await s.run('design.plane.set', { partId: s.partId, face: '-y', hinge: 'vMax', angle: '30' })
  await s.run('design.facing.add', { partId: s.partId, on: 'plane1', depth: '0' })
  return s
}

/** A diagonal 10 × 10 stroke (levels added below): tiled, its chains meet at every joint. */
async function stroke(s: DesignSetup): Promise<string> {
  const { shapeId } = (await s.run('design.shape.add', {
    partId: s.partId,
    items: [
      {
        kind: 'path',
        op: 'add',
        closed: false,
        start: ['0', '0'],
        segments: [{ kind: 'line', to: ['10', '10'] }],
      },
    ],
  })) as { shapeId: string }
  return shapeId
}

/** The open lines' ends with their levels. */
function ends(lines: readonly EngravingLine[], map: (p: Vec2) => Vec2 = (p) => p) {
  return lines.flatMap((l) => {
    const c = l.shape.contour
    if (c.kind !== 'path') return []
    const els = c.path.elements
    const lv = l.levels
    const at = (k: 0 | 1) =>
      lv === null ? 1 : lv.kind === 'loops' ? lv.level : k === 0 ? lv.level[0]! : lv.level.at(-1)!
    return [
      { p: map(els[0]!.a), level: at(0) },
      { p: map(els.at(-1)!.b), level: at(1) },
    ]
  })
}

describe('engraved pattern Fold', () => {
  it('continues lines over the hinge at the same level; the plane Line evaluates', async () => {
    const s = await folded()
    const shapeId = await stroke(s)
    const r = (await s.run('design.engraving.add', {
      partId: s.partId,
      motif: { shapeIds: [shapeId] },
      layout: { lattice: 'square', spacing: { pitch: ['10', '10'] }, origin: ['45', '-5'] },
      margin: '0',
      depth: { min: '0.2', max: '1' },
      fold: 'plane1',
    })) as { featureId: string; operationIds: string[]; foldLines?: number }
    expect(r.operationIds).toEqual(
      expect.arrayContaining(['engraving1_line', 'engraving1_plane1Line']),
    )
    expect(r.foldLines).toBeGreaterThan(0)
    // levels come from an SVG import (E2): set on the stored shape here, 0.2 → 1, so the chains
    // step 1 → 0.2 at every joint
    const shapes = (s.part().shapes ?? []).map((x) =>
      x.id === shapeId
        ? { ...x, items: x.items.map((i) => (i.kind === 'path' ? { ...i, levels: [0.2, 1] } : i)) }
        : x,
    )
    const top = engravingResolved(r.featureId, shapes, region2d)!
    const plane = engravingResolved(r.featureId, shapes, region2d, 'plane1')!
    const d = develop(
      '+z',
      { id: 'plane1', face: '-y', hinge: 'vMax', angle: 30 },
      { length: 100, width: 60, thickness: 30 },
    )
    if (d === 'foldHinge') throw new Error('refused')
    const D = invertRigid(d.back)
    // on the hinge, away from the stock's corners
    const atHinge = (e: { p: Vec2 }) =>
      Math.abs(e.p[1]) < 1e-6 && e.p[0] > 1e-6 && e.p[0] < 100 - 1e-6
    const topEnds = ends(top.lines).filter(atHinge)
    const planeEnds = ends(plane.lines, (p) => applyRigid(D, p)).filter(atHinge)
    // the diagonal chains cross the hinge at their joints (u = 50 ± 10k inside the top)
    expect(topEnds.length).toBeGreaterThan(3)
    expect(planeEnds.length).toBe(topEnds.length)
    for (const t of topEnds) {
      const m = planeEnds.find((e) => Math.abs(e.p[0] - t.p[0]) < 1e-6)!
      expect(m, `no plane run at u ${t.p[0]}`).toBeDefined()
      // the step at the joint (1 → 0.2) blended: both runs at its middle, the same level
      expect(m.level).toBeCloseTo(t.level, 9)
      expect(t.level).toBeCloseTo(0.6, 2)
    }
    const g = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    expect(g.operations.find((o) => o.id === 'engraving1_plane1Line')?.plane?.id).toBe('plane1')
    expectOk(kernel.withSolids((x) => evaluatePart(g, x, undefined, region2d)))
    const u = (await s.run('design.engraving.update', {
      partId: s.partId,
      featureId: r.featureId,
      fold: null,
    })) as { operationIds: string[]; foldLines?: number }
    expect(u.operationIds).not.toContain('engraving1_plane1Line')
    expect(u.foldLines).toBeUndefined()
  })

  it('refuses an unfaced plane', async () => {
    const s = await designSetup({ thickness: '30', services: { region2d } })
    await s.run('design.plane.set', { partId: s.partId, face: '-y', hinge: 'vMax', angle: '30' })
    const e = await s.fail(
      'design.engraving.add',
      { partId: s.partId, fold: 'plane1' },
      'model.invariant',
    )
    expect(e.issues.map((i) => [i.path, i.rule])).toEqual([[['fold'], 'foldUnfaced']])
  })
})
