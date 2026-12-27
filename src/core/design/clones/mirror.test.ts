// Clones mirror (hardening DF126, slice M1): the `mirror` row through the path walk and the
// commands: reflected geometry (asymmetric named shapes, rotated rectangles, tabs), quadrants
// with stable numbers, on-line copies dropped, the reference (part centre, `about` following its
// edits and refusing its removal, `at`), mirror rows last, groups, Clones of Clones, a split
// piece, limits, preview and persistence.
// Spec: docs/modes/clones-mirror.md#slices (M1), docs/modes/clones-mirror.md#implementation-m1
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { uiSource } from '../../commands/testing'
import { chainPointAt, closestOnChains } from '../../geometry/2d/measure'
import type { Loop } from '../../geometry/2d/model'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import type { OperationGeometry } from '../../geometry/model'
import { profileChain, shapeOutline } from '../../geometry/outline'
import { wallBand } from '../../geometry/wall-chamfer'
import { docToFiles, loadProjectFiles } from '../../project/layout'
import { designSetup, type DesignSetup } from '../design.fixture'
import { partGeometryInput } from '../load'
import { clonePath, type MirrorRow, type PathRow, type UV } from './path'

const region2d = nodeRegion2d()
const ui = uiSource()
const preview = (s: DesignSetup, featureId: string) =>
  expectOk(s.d.query('design.clones.preview', { partId: s.partId, featureId }, ui)).value
const setup = () => designSetup({ services: { region2d } })
const ids = (s: DesignSetup) => s.part().operations.map((o) => o.id)
const exact = (q: unknown) => {
  const e = (q as { exact: { num: string; den: string } }).exact
  return Number(e.num) / Number(e.den)
}
const centre = (s: DesignSetup, id: string) => {
  const op = s.op(id) as unknown as { shape?: { center: unknown[] }; center?: unknown[] }
  return (op.shape?.center ?? op.center)!.map(exact)
}
const shapeOf = (s: DesignSetup, id: string) =>
  (s.op(id) as unknown as { shape: Record<string, unknown> }).shape

/** An L (asymmetric in u and v), 20 × 12, its inner corner at (8, 5) of its frame. */
const L_SHAPE = {
  kind: 'path',
  start: ['0', '0'],
  closed: true,
  segments: [
    { kind: 'line', to: ['20', '0'] },
    { kind: 'line', to: ['20', '5'] },
    { kind: 'line', to: ['8', '5'] },
    { kind: 'line', to: ['8', '12'] },
    { kind: 'line', to: ['0', '12'] },
  ],
}

async function withL(s: DesignSetup) {
  await s.run('design.shape.add', { partId: s.partId, items: [L_SHAPE] })
}

const geometry = (s: DesignSetup) =>
  new Map(expectOk(partGeometryInput(s.d.doc, s.partId, region2d)).operations.map((o) => [o.id, o]))

/** The outer loop of a pocket's or profile's placed shape (face frame, mm). */
function outerLoop(op: OperationGeometry | undefined): Loop {
  if (op === undefined || (op.kind !== 'pocket' && op.kind !== 'profile'))
    throw new Error('a pocket or profile expected')
  const o = shapeOutline(op.shape)
  if (o.kind !== 'region') throw new Error('a region expected')
  return o.region.pieces[0]!.outer
}

/** Every vertex of `a` reflected (`flip` across `c`) lies on `b`, and the other way round. */
function expectMirrorImage(a: Loop, b: Loop, flip: 'u' | 'v', c: number) {
  const k = flip === 'u' ? 0 : 1
  const reflect = (p: readonly [number, number]): [number, number] =>
    k === 0 ? [2 * c - p[0], p[1]] : [p[0], 2 * c - p[1]]
  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const)
    for (const e of from.elements)
      expect(closestOnChains([to], reflect(e.a))!.distance).toBeLessThan(0.001)
}

describe('the path walk (path.ts)', () => {
  const offset = (count: number, du: number, skip?: number[]): PathRow => ({
    kind: 'offset',
    count,
    du,
    dv: 0,
    ...(skip ? { skip } : {}),
  })
  const mirror = (flip: 'u' | 'v', c: number, skip?: number[]): PathRow => ({
    kind: 'mirror',
    flip,
    c,
    ...(skip ? { skip } : {}),
  })
  const at = (u: number, v: number): UV => ({ u, v })

  it('two mirror rows give the four quadrants: 1 + 3 → 8 → 16, numbers in order', () => {
    const p = clonePath(at(10, 10), [offset(3, 5), mirror('u', 50), mirror('v', 30)])
    expect(p.lastNumber).toBe(16)
    expect(p.instances).toHaveLength(16)
    // the source's mirror is the first of each mirror row
    expect(p.instances[4]).toMatchObject({ number: 5, at: at(90, 10), flip: { u: true } })
    expect(p.instances[8]).toMatchObject({ number: 9, at: at(10, 50), flip: { v: true } })
    expect(p.instances[12]).toMatchObject({
      number: 13,
      at: at(90, 50),
      flip: { u: true, v: true },
    })
    // a flipped instance is translated after its flip: −u + offset
    expect(p.instances[4]!.offset).toEqual(at(100, 0))
  })

  it('DF1194 FL2: `keep` mirrors the place of the box centre and turns nothing', () => {
    const keep = (flip: 'u' | 'v', c: number): MirrorRow => ({
      kind: 'mirror',
      flip,
      c,
      keep: true,
    })
    // the reference point 10, the box centre 14: 36 from the line, so 86 on the other side
    const p = clonePath(at(10, 10), [keep('u', 50)], undefined, at(14, 12))
    expect(p.instances[1]).toEqual({ number: 2, offset: at(72, 0), at: at(82, 10) })
    // after a flip: the flipped copy's box centre is at 86, across 60 at 34; its flip stays
    const two = clonePath(at(10, 10), [mirror('u', 50), keep('u', 60)], undefined, at(14, 12))
    expect(two.instances.map((i) => [i.at.u, i.flip])).toEqual([
      [10, undefined],
      [90, { u: true }],
      [102, undefined],
      [38, { u: true }],
    ])
    // the box centre on the line: the original itself, symmetric or not
    const on = clonePath(at(10, 10), [keep('u', 14)], undefined, at(14, 12))
    expect(on.onLine).toEqual([2])
    // back on the original: a duplicate
    const back = clonePath(at(10, 10), [keep('u', 50), keep('u', 50)], undefined, at(14, 12))
    expect(back.duplicates).toEqual([3, 4])
  })

  it('a skipped original keeps its mirror skipped (and its number); the row skips its own', () => {
    const p = clonePath(at(10, 10), [offset(3, 5, [1]), mirror('u', 50, [0])])
    expect(p.instances.map((i) => i.number)).toEqual([1, 2, 4, 6, 8])
    // 3 skipped; its mirror 7 too; the row's own skip 0 is the source's mirror, 5
    expect(p.skipped).toEqual([3, 5, 7])
  })

  it('a symmetric source on the line is dropped (onLine), an asymmetric one is kept', () => {
    const on = clonePath(at(50, 10), [mirror('u', 50)], { u: true, v: false })
    expect(on.instances).toHaveLength(1)
    expect(on.onLine).toEqual([2])
    expect(on.rows[0]!.points[0]).toMatchObject({ kind: 'onLine', number: 2 })
    const asym = clonePath(at(50, 10), [mirror('u', 50)])
    expect(asym.instances.map((i) => i.number)).toEqual([1, 2])
    // a mirror image landing on another instance is a duplicate
    const dup = clonePath(at(40, 10), [offset(1, 20), mirror('u', 50)], { u: true, v: false })
    expect(dup.duplicates).toEqual([3, 4])
    expect(dup.instances.map((i) => i.number)).toEqual([1, 2])
  })
})

describe('mirrored geometry', () => {
  it('an asymmetric named pocket mirrored in u and in v reflects exactly', async () => {
    const s = await setup()
    await withL(s)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['20', '15'], rotation: '30' },
      anchor: { u: 'min', v: 'centre' },
      depth: '3',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [
        { kind: 'mirror', flip: 'u' },
        { kind: 'mirror', flip: 'v', at: '40' },
      ],
    })
    expect(shapeOf(s, 'clones1_2_pocket1')).toMatchObject({ mirror: true, anchor: { u: 'max' } })
    expect(exact(shapeOf(s, 'clones1_2_pocket1')['rotation'])).toBe(-30)
    expect(shapeOf(s, 'clones1_3_pocket1')).toMatchObject({ mirror: true, anchor: { u: 'min' } })
    expect(exact(shapeOf(s, 'clones1_3_pocket1')['rotation'])).toBe(150)
    // both flips: a half turn, not mirrored
    expect(shapeOf(s, 'clones1_4_pocket1')).toMatchObject({ anchor: { u: 'max' } })
    expect(shapeOf(s, 'clones1_4_pocket1')['mirror']).toBeUndefined()
    expect(exact(shapeOf(s, 'clones1_4_pocket1')['rotation'])).toBe(210)
    const g = geometry(s)
    const src = outerLoop(g.get('pocket1'))
    // the stock is 100 × 60: the u line at 50, the v line at 40
    expectMirrorImage(src, outerLoop(g.get('clones1_2_pocket1')), 'u', 50)
    expectMirrorImage(src, outerLoop(g.get('clones1_3_pocket1')), 'v', 40)
    expectMirrorImage(
      outerLoop(g.get('clones1_2_pocket1')),
      outerLoop(g.get('clones1_4_pocket1')),
      'v',
      40,
    )
  })

  it('a rotated rectangle turns the other way and swaps its anchor; a circle moves only', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['10', '12'], length: '16', width: '6', rotation: '20' },
      anchor: { u: 'min', v: 'min' },
      depth: '2',
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['30', '12'], diameter: '6' },
      depth: '2',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1', 'pocket2'] },
      rows: [{ kind: 'mirror', flip: 'v' }],
    })
    expect(shapeOf(s, 'clones1_2_pocket1')).toMatchObject({ anchor: { u: 'min', v: 'max' } })
    expect(exact(shapeOf(s, 'clones1_2_pocket1')['rotation'])).toBe(-20)
    expect(centre(s, 'clones1_2_pocket1')).toEqual([10, 48])
    expect(centre(s, 'clones1_2_pocket2')).toEqual([30, 48])
    const g = geometry(s)
    expectMirrorImage(outerLoop(g.get('pocket1')), outerLoop(g.get('clones1_2_pocket1')), 'v', 30)
  })

  it('an inside profile with tab positions: each tab on the mirror image of its source tab', async () => {
    const s = await setup()
    await withL(s)
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['25', '20'] },
      side: 'inside',
      slotWidth: '3',
      tabs: { width: '3', thickness: '2', positions: ['5', '31'] },
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['profile1'] },
      rows: [
        { kind: 'mirror', flip: 'u' },
        { kind: 'mirror', flip: 'v' },
      ],
    })
    const g = geometry(s)
    const tabPoints = (id: string) => {
      const op = g.get(id)
      if (op?.kind !== 'profile') throw new Error('profile expected')
      const { chain } = profileChain(op)
      return op.tabs.positions!.map((t) => expectOk(chainPointAt(chain, t, true)).point)
    }
    const src = tabPoints('profile1')
    const flips: [string, (p: readonly number[]) => [number, number]][] = [
      ['clones1_2_profile1', (p) => [100 - p[0]!, p[1]!]],
      ['clones1_3_profile1', (p) => [p[0]!, 60 - p[1]!]],
      ['clones1_4_profile1', (p) => [100 - p[0]!, 60 - p[1]!]],
    ]
    for (const [id, f] of flips)
      tabPoints(id).forEach((q, i) => {
        const want = f(src[i]!)
        expect(Math.hypot(q[0] - want[0], q[1] - want[1]), id).toBeLessThan(0.002)
      })
  })

  it('DF147 SL4: a one-sided chamfer keeps the mirror image of its side (a closed loop keeps its)', async () => {
    const s = await setup()
    await s.run('design.line.add', {
      partId: s.partId,
      paths: [{ segment: { start: ['10', '15'], end: ['60', '15'] } }],
      depth: '3',
    })
    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'line1', edgeSide: 'left' })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['80', '15'], length: '10', width: '8' },
      side: 'on',
      depth: '2',
      tabs: { count: '0' },
    })
    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'profile1', edgeSide: 'right' })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['line1', 'chamfer1', 'profile1', 'chamfer2'] },
      rows: [
        { kind: 'mirror', flip: 'v', at: '30' },
        { kind: 'mirror', flip: 'u', at: '50' },
      ],
    })
    const side = (id: string) => (s.op(id) as unknown as { edgeSide: string }).edgeSide
    // one flip: an open path's sides swap; both flips (a half turn): kept
    expect(side('clones1_2_chamfer1')).toBe('right')
    expect(side('clones1_3_chamfer1')).toBe('right')
    expect(side('clones1_4_chamfer1')).toBe('left')
    expect(['clones1_2_chamfer2', 'clones1_3_chamfer2', 'clones1_4_chamfer2'].map(side)).toEqual([
      'right',
      'right',
      'right',
    ])
    // the bevel's band lies on the mirror image of the source's (above the line, then below)
    const g = geometry(s)
    const bandV = (id: string) => {
      const op = g.get(id)
      if (op?.kind !== 'chamfer' || !('wall' in op) || op.wall === undefined)
        throw new Error('a wall chamfer expected')
      const b = wallBand(op.wall, op.width)!.outer
      return b.reduce((t, p) => t + p[1], 0) / b.length
    }
    expect(bandV('chamfer1')).toBeGreaterThan(15)
    expect(bandV('clones1_2_chamfer1')).toBeLessThan(45)
    expect(bandV('clones1_2_chamfer1')).toBeCloseTo(60 - bandV('chamfer1'), 6)
  })
})

describe('numbering, on-line copies and limits', () => {
  it('quadrants (8 → 16) keep their ids after a skip', async () => {
    const s = await setup()
    await s.run('design.drilling.add', {
      partId: s.partId,
      center: ['10', '10'],
      diameter: '3',
    })
    const rows = (skip?: number[]) => [
      { kind: 'offset', count: 3, du: '8', dv: '0', ...(skip ? { skip } : {}) },
      { kind: 'mirror', flip: 'u' },
      { kind: 'mirror', flip: 'v' },
    ]
    const out = (await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['drill1'] },
      rows: rows(),
    })) as { operationIds: string[] }
    expect(out.operationIds).toHaveLength(15)
    expect(centre(s, 'clones1_16_drill1')).toEqual([100 - 34, 60 - 10])
    await s.run('design.clones.update', { partId: s.partId, featureId: 'clones1', rows: rows([1]) })
    // 3 skipped, and its mirrors 7, 11 and 15
    const numbers = ids(s)
      .filter((id) => id.startsWith('clones1_'))
      .map((id) => Number(id.split('_')[1]))
    expect(numbers).toEqual([2, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16])
    expect(centre(s, 'clones1_16_drill1')).toEqual([100 - 34, 60 - 10])
  })

  it('a hole on the line is dropped silently; an asymmetric shape on it is mirrored', async () => {
    const s = await setup()
    await withL(s)
    await s.run('design.drilling.add', { partId: s.partId, center: ['50', '10'], diameter: '3' })
    const r = (await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['drill1'] },
      rows: [
        { kind: 'offset', count: 1, du: '0', dv: '20' },
        { kind: 'mirror', flip: 'u' },
      ],
    })) as { operationIds: string[]; warnings: { code: string }[] }
    expect(r.operationIds).toEqual(['clones1_2_drill1'])
    expect(r.warnings.map((w) => w.code)).not.toContain('dfm.cloneDuplicate')
    expect(preview(s, 'clones1')).toMatchObject({ onLine: [3, 4] })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['50', '45'] },
      depth: '2',
    })
    const named = (await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'mirror', flip: 'u' }],
    })) as { operationIds: string[]; warnings: { code: string; params?: object }[] }
    expect(named.operationIds).toEqual(['clones2_2_pocket1'])
    expect(named.warnings).toContainEqual(
      expect.objectContaining({ code: 'dfm.cloneOverlap', operation: 'clones2' }),
    )
  })

  it('1 + 49 clones then a mirror is the most', async () => {
    const s = await setup()
    await s.run('design.drilling.add', { partId: s.partId, center: ['2', '2'], diameter: '0.5' })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['drill1'] },
      rows: [
        { kind: 'grid', cols: 10, rows: 5, du: '0.8', dv: '0.8' },
        { kind: 'mirror', flip: 'u' },
      ],
    })
    expect(ids(s).filter((id) => id.startsWith('clones1_'))).toHaveLength(99)
    const e = await s.fail(
      'design.clones.update',
      {
        partId: s.partId,
        featureId: 'clones1',
        rows: [
          { kind: 'grid', cols: 10, rows: 5, du: '0.8', dv: '0.8' },
          { kind: 'offset', count: 1, du: '0', dv: '5' },
          { kind: 'mirror', flip: 'u' },
        ],
      },
      'model.invariant',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'clonesLimit' })
  })
})

describe('the reference', () => {
  /** A Ø 4 hole at (20, 30) (drill1) and a Ø 6 reference hole at (60, 30) (drill2). */
  async function holes() {
    const s = await setup()
    await s.run('design.drilling.add', { partId: s.partId, center: ['20', '30'], diameter: '4' })
    await s.run('design.drilling.add', { partId: s.partId, center: ['60', '30'], diameter: '6' })
    return s
  }

  it('follows the referenced operation (one undo step) and refuses its removal', async () => {
    const s = await holes()
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['drill1'] },
      rows: [{ kind: 'mirror', flip: 'u', about: 'drill2' }],
    })
    expect(centre(s, 'clones1_2_drill1')).toEqual([100, 30])
    await s.run('design.drilling.update', {
      partId: s.partId,
      operationId: 'drill2',
      center: ['55', '30'],
    })
    expect(centre(s, 'clones1_2_drill1')).toEqual([90, 30])
    await s.undo()
    expect(centre(s, 'clones1_2_drill1')).toEqual([100, 30])
    expect(centre(s, 'drill2')).toEqual([60, 30])
    const e = await s.fail(
      'design.operation.remove',
      { partId: s.partId, operationId: 'drill2' },
      'model.invariant',
    )
    expect(e.message).toContain('change mirror row 1 of Drilling 1 clones first')
    // `at`, then the reference can go
    await s.run('design.clones.update', {
      partId: s.partId,
      featureId: 'clones1',
      rows: [{ kind: 'mirror', flip: 'u', at: '30' }],
    })
    expect(centre(s, 'clones1_2_drill1')).toEqual([40, 30])
    await s.run('design.operation.remove', { partId: s.partId, operationId: 'drill2' })
  })

  it('a feature reference: a Clones span is its whole footprint', async () => {
    const s = await holes()
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['drill2'] },
      rows: [{ kind: 'offset', count: 1, du: '0', dv: '-20' }],
    })
    // clones1 spans (60, 10) to (60, 30): its centre is (60, 20)
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['drill1'] },
      rows: [{ kind: 'mirror', flip: 'v', about: 'clones1' }],
    })
    expect(centre(s, 'clones2_2_drill1')).toEqual([20, 10])
  })

  it('takes a reference after the Clones; refuses its own clone, an unknown one, about with at', async () => {
    const s = await holes()
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['drill1'] },
      rows: [{ kind: 'offset', count: 1, du: '5', dv: '0' }],
    })
    await s.run('design.drilling.add', { partId: s.partId, center: ['60', '45'], diameter: '2' })
    const refused = async (
      row: object,
      rule: string,
      code: 'model.invariant' | 'input.malformed' = 'model.invariant',
    ) => {
      const e = await s.fail(
        'design.clones.update',
        { partId: s.partId, featureId: 'clones1', rows: [row] },
        code,
      )
      expect(e.issues[0], JSON.stringify(e.issues)).toMatchObject({ rule })
      return e
    }
    // drill3 comes after the Clones in design order: read as a value, followed as any reference
    await s.run('design.clones.update', {
      partId: s.partId,
      featureId: 'clones1',
      rows: [{ kind: 'mirror', flip: 'v', about: 'drill3' }],
    })
    expect(centre(s, 'clones1_2_drill1')).toEqual([20, 60])
    await s.run('design.drilling.update', {
      partId: s.partId,
      operationId: 'drill3',
      center: ['60', '40'],
    })
    expect(centre(s, 'clones1_2_drill1')).toEqual([20, 50])
    const own = await refused(
      { kind: 'mirror', flip: 'u', about: 'clones1_2_drill1' },
      'clonesMirrorRef',
    )
    expect(own.issues[0]!.message).toContain('one of its own clones')
    await refused({ kind: 'mirror', flip: 'u', about: 'nothing1' }, 'clonesMirrorRef')
    await refused(
      { kind: 'mirror', flip: 'u', about: 'drill2', at: '3' },
      'oneOf',
      'input.malformed',
    )
    const e = await s.fail(
      'design.clones.update',
      {
        partId: s.partId,
        featureId: 'clones1',
        rows: [
          { kind: 'mirror', flip: 'u' },
          { kind: 'offset', count: 1, du: '5', dv: '0' },
        ],
      },
      'model.invariant',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'clonesMirrorLast', path: ['rows', 1, 'kind'] })
    expect(e.issues[0]!.message).toContain('move the mirror rows to the end')
  })
})

describe('groups, Clones of Clones, split pieces, preview and persistence', () => {
  it('a group: the drilling on the pocket floor lands on the mirrored pocket floor', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['20', '20'], diameter: '10' },
      depth: '3',
    })
    await s.run('design.drilling.add', {
      partId: s.partId,
      on: 'pocket1.floor',
      center: ['22', '20'],
      diameter: '3',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1', 'drill1'] },
      rows: [{ kind: 'mirror', flip: 'u' }],
    })
    expect(centre(s, 'clones1_2_pocket1')).toEqual([80, 20])
    expect(centre(s, 'clones1_2_drill1')).toEqual([78, 20])
    expect(s.op('clones1_2_drill1')).toMatchObject({ on: 'clones1_2_pocket1.floor' })
    const p = preview(s, 'clones1') as {
      instances: { n: number; mirrored?: object }[]
      rows: { mirror?: object }[]
    }
    expect(p.instances).toEqual([
      expect.objectContaining({ n: 1 }),
      expect.objectContaining({ n: 2, mirrored: { u: true } }),
    ])
    expect(p.rows[0]).toMatchObject({ mirror: { flip: 'u', c: 50 } })
    // persistence: the stored row round-trips
    expect(s.part().features?.[0]).toMatchObject({ rows: [{ kind: 'mirror', flip: 'u' }] })
    expect(expectOk(loadProjectFiles(expectOk(docToFiles(s.d.doc))))).toEqual(s.d.doc)
  })

  it('DF1194 FL2: `keep` moves a group with an asymmetric shape unturned', async () => {
    const s = await setup()
    await withL(s)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['20', '20'], rotation: '30°' },
      depth: '3',
    })
    await s.run('design.drilling.add', {
      partId: s.partId,
      on: 'pocket1.floor',
      center: ['17', '19'],
      diameter: '3',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1', 'drill1'] },
      rows: [{ kind: 'mirror', flip: 'u', keep: true }],
    })
    const g = geometry(s)
    const a = outerLoop(g.get('pocket1')).elements.map((e) => e.a)
    const b = outerLoop(g.get('clones1_2_pocket1')).elements.map((e) => e.a)
    const du = b[0]![0] - a[0]![0]
    // every vertex by the same amount, the box centre mirrored about the part's centre
    a.forEach((p, i) => {
      expect(b[i]![0] - p[0]).toBeCloseTo(du, 3)
      expect(b[i]![1]).toBeCloseTo(p[1], 6)
    })
    const mid = (l: readonly (readonly [number, number])[]) =>
      (Math.min(...l.map((p) => p[0])) + Math.max(...l.map((p) => p[0]))) / 2
    expect(mid(a) + mid(b)).toBeCloseTo(100, 2)
    // the group keeps its layout; nothing says "mirrored"
    expect(centre(s, 'clones1_2_drill1')[0]! - 17).toBeCloseTo(du, 3)
    const [from, to] = [shapeOf(s, 'pocket1'), shapeOf(s, 'clones1_2_pocket1')]
    expect([to['mirror'], to['rotation']]).toEqual([from['mirror'], from['rotation']])
    const p = preview(s, 'clones1') as { instances: { mirrored?: object }[] }
    expect(p.instances[1]!.mirrored).toBeUndefined()
    expect(s.part().features?.[0]).toMatchObject({ rows: [{ flip: 'u', keep: true }] })
    expect(expectOk(loadProjectFiles(expectOk(docToFiles(s.d.doc))))).toEqual(s.d.doc)
  })

  it('Clones of Clones: an outer mirror mirrors the inner instances; an inner one is repeated', async () => {
    const s = await setup()
    await s.run('design.drilling.add', { partId: s.partId, center: ['10', '10'], diameter: '3' })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['drill1'] },
      rows: [{ kind: 'offset', count: 2, du: '10', dv: '0' }],
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureIds: ['clones1'] },
      rows: [{ kind: 'mirror', flip: 'v' }],
    })
    expect(centre(s, 'clones2_2_clones1_3_drill1')).toEqual([30, 50])
    await s.run('design.clones.update', {
      partId: s.partId,
      featureId: 'clones1',
      rows: [
        { kind: 'offset', count: 1, du: '10', dv: '0' },
        { kind: 'mirror', flip: 'u' },
      ],
    })
    expect(centre(s, 'clones1_4_drill1')).toEqual([80, 10])
    expect(centre(s, 'clones2_2_clones1_4_drill1')).toEqual([80, 50])
  })

  it('a split piece takes a mirrored named instance as any operation', async () => {
    const s = await setup()
    await withL(s)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['20', '30'] },
      depth: '2',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'mirror', flip: 'u' }],
    })
    await s.run('design.split.set', {
      partId: s.partId,
      split: { lines: [{ axis: 'x', at: '50' }] },
    })
    const pieces = Object.values(s.d.doc.parts)
      .filter((p) => p.derivedFrom?.partId === s.partId)
      .sort((a, b) => a.derivedFrom!.index - b.derivedFrom!.index)
    expect(pieces).toHaveLength(2)
    const inPiece = pieces[1]!.operations.find((o) => o.id === 'clones1_2_pocket1')
    expect(inPiece).toMatchObject({ shape: { kind: 'named', mirror: true } })
    // the piece's pocket is the whole part's mirrored pocket moved by the piece's offset
    const whole = outerLoop(geometry(s).get('clones1_2_pocket1'))
    const piece = outerLoop(
      expectOk(partGeometryInput(s.d.doc, pieces[1]!.id, region2d)).operations.find(
        (o) => o.id === 'clones1_2_pocket1',
      ),
    )
    const d = [
      piece.elements[0]!.a[0] - whole.elements[0]!.a[0],
      piece.elements[0]!.a[1] - whole.elements[0]!.a[1],
    ]
    expect(piece.elements).toHaveLength(whole.elements.length)
    piece.elements.forEach((e, i) => {
      expect(e.a[0] - whole.elements[i]!.a[0]).toBeCloseTo(d[0]!, 6)
      expect(e.a[1] - whole.elements[i]!.a[1]).toBeCloseTo(d[1]!, 6)
    })
  })
})

describe('DF1206: a mirror row without a reference is about the part’s centre', () => {
  /** The 100 × 60 × 20 block with a 60 × 40 part at [10, 5]: its centre is (30, 20) of the part. */
  async function framed(center: [string, string], on = 'stock.top') {
    const s = await setup()
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['60', '40'], at: ['10', '5'] },
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      on,
      shape: { kind: 'rectangle', center, length: '10', width: '8' },
      depth: '3',
    })
    return s
  }
  const rows = [
    { kind: 'mirror', flip: 'u' },
    { kind: 'mirror', flip: 'v' },
  ]
  const draft = (s: DesignSetup, r: object[]) =>
    expectOk(
      s.d.query(
        'design.clones.preview',
        { partId: s.partId, source: { operationIds: ['pocket1'] }, rows: r },
        ui,
      ),
    ).value as {
      instances: { at: [number, number] }[]
      rows: { mirror?: object }[]
      warnings: { code: string }[]
    }
  const add = (s: DesignSetup, r: object[]) =>
    s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: r,
    }) as Promise<{ warnings: { code: string }[] }>

  it.each(['stock.top', 'stock.bottom'])(
    'off-centre in its stock, on %s: draft, stored path and clones agree in u and v',
    async (on) => {
      const s = await framed(['12', '10'], on)
      const four = [
        [12, 10],
        [48, 10],
        [12, 30],
        [48, 30],
      ]
      const before = draft(s, rows)
      expect(before.rows.map((r) => r.mirror)).toEqual([
        { flip: 'u', c: 30 },
        { flip: 'v', c: 20 },
      ])
      expect(before.instances.map((i) => i.at)).toEqual(four)
      await add(s, rows)
      expect(preview(s, 'clones1')).toMatchObject({ rows: before.rows })
      expect(
        ['pocket1', 'clones1_2_pocket1', 'clones1_3_pocket1', 'clones1_4_pocket1'].map((id) =>
          centre(s, id),
        ),
      ).toEqual(four)
    },
  )

  it.each(['stock.top', 'stock.bottom'])(
    'the overlap check on %s reads the clones where they are cut',
    async (on) => {
      for (const [center, flip, overlap] of [
        [['27', '10'], 'u', true],
        [['12', '18'], 'v', true],
        // about the stock's centre this one would land on itself
        [['40', '10'], 'u', false],
        [['12', '25'], 'v', false],
      ] as const) {
        const s = await framed([...center], on)
        const row = [{ kind: 'mirror', flip }]
        const codes = (w: { code: string }[]) =>
          w.map((x) => x.code).filter((c) => c.startsWith('dfm.clone'))
        const want = overlap ? ['dfm.cloneOverlap'] : []
        expect(codes(draft(s, row).warnings)).toEqual(want)
        expect(codes((await add(s, row)).warnings)).toEqual(want)
      }
    },
  )
})

describe('the centre of a mark and of a finish', () => {
  // an L about its lower left corner at (12, 14): its box is 20 × 12, its centre (22, 20)
  const placed = {
    shape: { kind: 'named', shapeId: 'shape1', center: ['12', '14'] },
    anchor: { u: 'min', v: 'min' },
  }
  const twin = async (s: DesignSetup, source: string, row: object) => {
    const r = (await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: [source] },
      rows: [{ kind: 'mirror', flip: 'u', ...row }],
    })) as { operationIds: string[] }
    return centre(s, r.operationIds[0]!)
  }

  it('a mirror line about a mark or a finish goes through it, not through the part', async () => {
    const s = await setup()
    await withL(s)
    const pocket = async (v: string) =>
      (
        (await s.run('design.pocket.add', {
          partId: s.partId,
          shape: { kind: 'circle', center: ['40', v], diameter: '6' },
          depth: '2',
        })) as { operationId: string }
      ).operationId
    const mark = (await s.run('design.mark.add', { partId: s.partId, ...placed })) as {
      operationId: string
    }
    expect(await twin(s, await pocket('15'), { about: mark.operationId })).toEqual([4, 15])
    const finish = (await s.run('design.surfaceFinish.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['24', '45'], diameter: '10' },
    })) as { operationId: string }
    expect(await twin(s, await pocket('45'), { about: finish.operationId })).toEqual([8, 45])
    // a finish of a whole pocket floor has the pocket's centre
    const under = (await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['70', '30'], diameter: '16' },
      depth: '3',
    })) as { operationId: string }
    const floor = (await s.run('design.surfaceFinish.add', {
      partId: s.partId,
      on: `${under.operationId}.floor`,
    })) as { operationId: string }
    expect(await twin(s, await pocket('30'), { about: floor.operationId })).toEqual([100, 30])
  })

  it('a mark mirrored by place only moves by the centre of its box', async () => {
    const s = await setup()
    await withL(s)
    const mark = (await s.run('design.mark.add', { partId: s.partId, ...placed })) as {
      operationId: string
    }
    // the centre 22 goes to 78, so the corner goes from 12 to 68
    expect(await twin(s, mark.operationId, { at: '50', keep: true })).toEqual([68, 14])
  })
})
