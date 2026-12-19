// The layer joint (DF185) on its own fixture, an oval tray's wall: an 80 × 44 obround cut out
// (profile1) round a cavity 6 mm in (pocket1, an offset of the outline). The ridge's two steps
// and two bevels (offsets of the outline, owned shapes), its height and evaluation; the groove's
// V-bit Line on the opposite face; the wall check; following the outline; issues at the fields.
// Doc: docs/modes/layer-joints.md#tests
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { uiSource } from '../../commands/testing'
import { evaluatePart, type PartEvaluation } from '../../geometry/evaluate'
import { loadManifold } from '../../geometry/manifold'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import type { DfmWarning } from '../../geometry/model'
import type { SolidKernel } from '../../geometry/solid-port'
import { designSetup, type DesignSetup } from '../design.fixture'
import { partGeometryInput } from '../load'
import { PartDtoSchema } from '../part.dto'
import { ShapeDtoSchema } from '../shape.dto'
import { ridgeHeight } from './joint'

const region2d = nodeRegion2d()
const ui = uiSource()

interface Result {
  featureId: string
  operationIds: string[]
  height?: number
  warnings: DfmWarning[]
}

/** The tray: facing1, the outline shape1 and the cavity shape2 (6 in), pocket1, profile1. */
async function tray(): Promise<DesignSetup> {
  const s = await designSetup({ services: { region2d } })
  await s.run('design.facing.add', { partId: s.partId, depth: '1' })
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [{ kind: 'obround', op: 'add', center: ['0', '0'], length: '80', width: '44' }],
  })
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [{ kind: 'offset', op: 'add', shapeId: 'shape1', distance: '6', direction: 'inward' }],
  })
  const at = { center: ['50', '30'] }
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'facing1.floor',
    depth: '10',
    shape: { kind: 'named', shapeId: 'shape2', ...at },
  })
  await s.run('design.profile.add', {
    partId: s.partId,
    side: 'outside',
    shape: { kind: 'named', shapeId: 'shape1', ...at },
  })
  return s
}

/**
 * A ring (DF187, IM10's layers 2 and 3): the tray's outline with a through opening 6 mm in
 * (profile2 on shape2) instead of the cavity pocket; the joint before the opening when given.
 * `width`: the obround's (44); `facing`: the facing's depth (1).
 */
async function ring(joint?: object, opts: { width?: string; facing?: string } = {}) {
  const s = await designSetup({ services: { region2d } })
  await s.run('design.facing.add', { partId: s.partId, depth: opts.facing ?? '1' })
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [
      {
        kind: 'obround',
        op: 'add',
        center: ['0', '0'],
        length: '80',
        width: opts.width ?? '44',
      },
    ],
  })
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [{ kind: 'offset', op: 'add', shapeId: 'shape1', distance: '6', direction: 'inward' }],
  })
  const at = { center: ['50', '30'] }
  await s.run('design.profile.add', {
    partId: s.partId,
    side: 'outside',
    shape: { kind: 'named', shapeId: 'shape1', ...at },
  })
  if (joint !== undefined) await set(s, joint)
  await s.run('design.profile.add', {
    partId: s.partId,
    side: 'inside',
    shape: { kind: 'named', shapeId: 'shape2', ...at },
  })
  return s
}

const set = async (s: DesignSetup, args: object) =>
  (await s.run('design.joint.set', { partId: s.partId, ...args })) as Result

const codes = (s: DesignSetup) =>
  (
    expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: DfmWarning[]
    }
  ).warnings

const src = (q: unknown) => (q as { source: string }).source

describe('layer joint (DF185)', () => {
  let kernel: SolidKernel
  beforeAll(async () => {
    kernel = expectOk(await loadManifold())
  })
  const evaluate = (s: DesignSetup): PartEvaluation => {
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    return expectOk(kernel.withSolids((solids) => evaluatePart(input, solids, undefined, region2d)))
  }

  it('h = width / (2 tan(angle / 2)): 2 for the 4 mm 90° ridge', () => {
    expect(ridgeHeight(4, 90)).toBeCloseTo(2, 12)
    expect(ridgeHeight(4, 60)).toBeCloseTo(2 * Math.sqrt(3), 9)
  })

  it('a ridge: two steps h deep and two bevels width / 2 wide, offsets of the outline', async () => {
    const s = await tray()
    const r = await set(s, { side: 'ridge', inner: 'pocket1' })
    expect(r.featureId).toBe('joint1')
    expect(r.operationIds).toEqual([
      'joint1_outerStep',
      'joint1_innerStep',
      'joint1_outerBevel',
      'joint1_innerBevel',
    ])
    expect(r.height).toBe(2)
    // B27: the operation names read the role as words, the ids keep the key
    expect(r.operationIds.map((id) => s.op(id).name)).toEqual([
      'Layer joint 1 · outer step',
      'Layer joint 1 · inner step',
      'Layer joint 1 · outer bevel',
      'Layer joint 1 · inner bevel',
    ])
    const outer = s.op('joint1_outerStep') as { on: string; depth: unknown; shape: object }
    // the outline's face, the cut-out profile by default
    expect(outer.on).toBe('facing1.floor')
    expect(src(outer.depth)).toBe('2 mm')
    expect(outer.shape).toMatchObject({ kind: 'named', shapeId: 'joint1_outerStep' })
    const bevel = s.op('joint1_outerBevel') as { edgeOf: string; loops: number[]; width: unknown }
    expect(bevel).toMatchObject({ edgeOf: 'joint1_outerStep', loops: [1] })
    expect(src(bevel.width)).toBe('2 mm')
    const shapes = s.part().shapes ?? []
    const items = (id: string) =>
      shapes
        .find((x) => x.id === id)!
        .items.map((i) => {
          const o = i as { kind: string; op: string; direction?: string; distance?: unknown }
          return `${o.op} ${o.kind} ${o.direction ?? ''} ${o.distance ? src(o.distance) : ''}`
        })
    expect(items('joint1_outerStep')).toEqual([
      'add offset outward 8 mm',
      'subtract offset inward 1 mm',
    ])
    expect(items('joint1_innerStep')).toEqual(['add offset inward 5 mm'])
    expect(shapes.find((x) => x.id === 'joint1_innerStep')!.owner).toBe('joint1')
    // the wall is 6: an inner glue flat of 1, no warning
    expect(codes(s).map((w) => w.code)).not.toContain('dfm.jointWallThin')
    const e = evaluate(s)
    expect(e.surfaces).toEqual(
      expect.arrayContaining(['joint1_outerBevel.bevel', 'joint1_innerBevel.bevel']),
    )
  })

  it('the ridge cut equals the hand-built one (pockets and chamfers on the same loops)', async () => {
    const auto = await tray()
    await set(auto, { side: 'ridge', inner: 'pocket1' })
    const hand = await tray()
    const shape = (items: object[]) => hand.run('design.shape.add', { partId: hand.partId, items })
    const off = (op: string, direction: string, distance: string) => ({
      kind: 'offset',
      op,
      shapeId: 'shape1',
      distance,
      direction,
    })
    await shape([off('add', 'outward', '8'), off('subtract', 'inward', '1')])
    await shape([off('add', 'inward', '5')])
    const step = (shapeId: string) =>
      hand.run('design.pocket.add', {
        partId: hand.partId,
        on: 'facing1.floor',
        depth: '2',
        shape: { kind: 'named', shapeId, center: ['50', '30'] },
      })
    await step('shape3')
    await step('shape4')
    const chamfer = (args: object) =>
      hand.run('design.chamfer.add', { partId: hand.partId, width: '2', angle: '90', ...args })
    await chamfer({ edgeOf: 'pocket2', loops: [1] })
    await chamfer({ edgeOf: 'pocket3' })
    const a = evaluate(auto)
    const b = evaluate(hand)
    expect(Math.abs(a.volume - b.volume)).toBeLessThan(1e-3 * b.volume)
  })

  // DF187: the inside of a ring is cut through, so the inner step pockets only a band of the
  // wall top (to 1 mm past the wall's widest place, in 0.5 mm steps), not the whole inside;
  // DF199: at least 8 mm wide, overhanging into the opening
  const innerItems = (s: DesignSetup) =>
    (s.part().shapes ?? [])
      .find((x) => x.id === 'joint1_innerStep')!
      .items.map((i) => {
        const o = i as { op: string; direction?: string; distance?: unknown }
        return `${o.op} ${o.direction ?? ''} ${o.distance ? src(o.distance) : ''}`
      })

  it('a ring: the inner step is a band along the wall, its bevel on the outer loop (DF187)', async () => {
    const s = await ring()
    await set(s, { side: 'ridge' })
    // the wall is 6: the band from 5 (flat + width) to 7 (1 mm into the opening), widened to
    // 8 mm (DF199): 5 to 13, 7 mm into the opening
    expect(innerItems(s)).toEqual(['add inward 5 mm', 'subtract inward 13 mm'])
    expect(s.op('joint1_innerBevel')).toMatchObject({ edgeOf: 'joint1_innerStep', loops: [0] })
    // the part is what the whole-inside step made: the opening takes the rest
    const whole = await ring()
    const shape = (items: object[]) =>
      whole.run('design.shape.add', { partId: whole.partId, items })
    const off = (op: string, direction: string, distance: string) => ({
      kind: 'offset',
      op,
      shapeId: 'shape1',
      distance,
      direction,
    })
    await shape([off('add', 'outward', '8'), off('subtract', 'inward', '1')])
    await shape([off('add', 'inward', '5')])
    for (const shapeId of ['shape3', 'shape4'])
      await whole.run('design.pocket.add', {
        partId: whole.partId,
        on: 'facing1.floor',
        depth: '2',
        shape: { kind: 'named', shapeId, center: ['50', '30'] },
      })
    const chamfer = (args: object) =>
      whole.run('design.chamfer.add', { partId: whole.partId, width: '2', angle: '90', ...args })
    await chamfer({ edgeOf: 'pocket1', loops: [1] })
    await chamfer({ edgeOf: 'pocket2' })
    // the same ring; only the opening's slug (inside the 6 mm tool's kerf: a 56 × 20 obround,
    // a loose piece the evaluation counts) keeps the 2 mm the whole-inside step took off its
    // top, but for its outer 1 mm the band takes (13 in: a 54 × 18 obround keeps it)
    const a = evaluate(s)
    const b = evaluate(whole)
    const slugTop = 36 * 18 + Math.PI * 9 ** 2
    expect(a.volume - b.volume).toBeCloseTo(2 * slugTop, -1)
    expect(a.pieces).toBe(b.pieces)
    expect(a.surfaces).toEqual(expect.arrayContaining(['joint1_innerBevel.bevel']))
  })

  it('a ring follows its opening: added after the joint, then removed (DF187)', async () => {
    const s = await ring({ side: 'ridge' })
    expect(innerItems(s)).toEqual(['add inward 5 mm', 'subtract inward 13 mm'])
    await s.run('design.operation.remove', { partId: s.partId, operationId: 'profile2' })
    expect(innerItems(s)).toEqual(['add inward 5 mm '.trimEnd()])
    expect((s.op('joint1_innerBevel') as { loops?: unknown }).loops).toBeUndefined()
  })

  // DF199 (jewellery box layer 2): the step 13 mm below the stock top (a facing 11 deep); the
  // library's only end mill reaching it is a long 1/4″ one, beside a short 8 mm one
  it('a deep ring step gets the long 1/4″ end mill: the band fits it, no tool findings (DF199)', async () => {
    const s = await ring(undefined, { facing: '11' })
    const tool = (name: string, diameter: string, fluteLength: string, stickout: string) =>
      s.run('library.tool.add', {
        values: {
          name,
          type: 'flatEndMill',
          diameter,
          fluteLength,
          overallLength: '75',
          fluteCount: '1',
          maxStickout: stickout,
        },
      }) as Promise<{ id: string }>
    const long = await tool('1/4 long', '6.35', '25', '40')
    await tool('8 short', '8', '8', '10')
    await set(s, { side: 'ridge' })
    expect(innerItems(s)).toEqual(['add inward 5 mm', 'subtract inward 13 mm'])
    await s.run('project.apply', {})
    const t = s.op('joint1_innerStep').tool
    expect(t?.kind).toBe('specific')
    const snap = t?.kind === 'specific' ? s.d.doc.snapshots[t.snapshotId] : undefined
    expect(snap).toMatchObject({ libraryItemId: long.id })
    const step = codes(s).filter((w) => w.operation === 'joint1_innerStep')
    expect(step.map((w) => w.code)).toEqual([])
  })

  it('the widened band stays in the opening: the finished ring is the 2 mm band one (DF199)', async () => {
    const s = await ring({ side: 'ridge' })
    // the DF187 band (5 to 7) by hand, in place of the joint's inner step
    const narrow = await ring()
    const shape = (items: object[]) =>
      narrow.run('design.shape.add', { partId: narrow.partId, items })
    const off = (op: string, direction: string, distance: string) => ({
      kind: 'offset',
      op,
      shapeId: 'shape1',
      distance,
      direction,
    })
    await shape([off('add', 'outward', '8'), off('subtract', 'inward', '1')])
    await shape([off('add', 'inward', '5'), off('subtract', 'inward', '7')])
    for (const shapeId of ['shape3', 'shape4'])
      await narrow.run('design.pocket.add', {
        partId: narrow.partId,
        on: 'facing1.floor',
        depth: '2',
        shape: { kind: 'named', shapeId, center: ['50', '30'] },
      })
    const chamfer = (args: object) =>
      narrow.run('design.chamfer.add', { partId: narrow.partId, width: '2', angle: '90', ...args })
    await chamfer({ edgeOf: 'pocket1', loops: [1] })
    await chamfer({ edgeOf: 'pocket2', loops: [0] })
    // only the slug differs: the wider band takes 2 mm off its outer 1 mm (from 12 to 13 in)
    const a = evaluate(s)
    const b = evaluate(narrow)
    const rim = 36 * 20 + Math.PI * 10 ** 2 - (36 * 18 + Math.PI * 9 ** 2)
    expect(b.volume - a.volume).toBeCloseTo(2 * rim, 0)
    expect(a.pieces).toBe(b.pieces)
  })

  it('a narrow opening: the widened band would cross it, so the step takes the whole inside (DF199)', async () => {
    // a 26 wide obround: the opening is 14 wide, the inside of the ridge 16; an 8 mm band from
    // each side leaves no core
    const s = await ring({ side: 'ridge' }, { width: '26' })
    expect(innerItems(s)).toEqual(['add inward 5 mm'])
    expect((s.op('joint1_innerBevel') as { loops?: unknown }).loops).toBeUndefined()
    // 30 wide: a 4 mm core is left, the band is 8 mm
    const wide = await ring({ side: 'ridge' }, { width: '30' })
    expect(innerItems(wide)).toEqual(['add inward 5 mm', 'subtract inward 13 mm'])
  })

  it('a tray keeps the whole inside: a small through hole leaves the cavity floor (DF187)', async () => {
    const s = await tray()
    await s.run('design.profile.add', {
      partId: s.partId,
      side: 'inside',
      shape: { kind: 'circle', center: ['50', '30'], diameter: '6' },
    })
    await set(s, { side: 'ridge', inner: 'pocket1' })
    expect(innerItems(s)).toEqual(['add inward 5 mm'])
  })

  it('a groove: a V-bit Line of the angle on the opposite face, h + clearance deep', async () => {
    const s = await tray()
    const r = await set(s, { side: 'groove' })
    expect(r.operationIds).toEqual(['joint1_groove'])
    const line = s.op('joint1_groove') as {
      kind: string
      on: string
      angle: unknown
      depth: unknown
      paths: { mirror: boolean; center: unknown[] }[]
    }
    expect(line.kind).toBe('line')
    expect(line.on).toBe('stock.bottom')
    expect(src(line.angle)).toBe('90°')
    expect(src(line.depth)).toBe('2.2 mm')
    // mirrored onto the bottom face: v → W − v (60 − 30)
    expect(line.paths[0]!.mirror).toBe(true)
    expect(line.paths[0]!.center.map((q) => parseFloat(src(q)))).toEqual([50, 30])
    const g = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    const op = g.operations.find((o) => o.id === 'joint1_groove')
    expect(op).toMatchObject({ kind: 'line', vAngle: 90 })
    // the groove centre line is 3 in from the outline (flat + width / 2)
    const items = (s.part().shapes ?? []).find((x) => x.id === 'joint1_groove')!.items
    expect(items).toHaveLength(1)
    expect(src((items[0] as { distance: unknown }).distance)).toBe('3 mm')
  })

  it('the owned offset shapes store and load: the part passes its file schema (IM10)', async () => {
    const s = await tray()
    await set(s, { side: 'ridge' })
    await set(s, { side: 'groove' })
    const owned = (s.part().shapes ?? []).filter((x) => x.owner !== undefined)
    expect(owned.map((x) => x.id)).toEqual([
      'joint1_outerStep',
      'joint1_innerStep',
      'joint2_groove',
    ])
    // IM10: save refused a project with a joint ("a named shape has items; an owned shape …")
    for (const shape of s.part().shapes ?? [])
      expect(ShapeDtoSchema.safeParse(shape).error).toBeUndefined()
    expect(PartDtoSchema.safeParse(s.part()).error).toBeUndefined()
  })

  it('dfm.jointWallThin: the inner glue flat under 0.5 mm', async () => {
    const s = await tray()
    await set(s, { side: 'ridge', inner: 'pocket1', width: '4.8' })
    const w = codes(s).find((x) => x.code === 'dfm.jointWallThin')
    expect(w).toMatchObject({ operation: 'joint1', parameter: 'width' })
    expect(w!.params).toMatchObject({ wall: 6, innerFlat: 0.2 })
    await set(s, { featureId: 'joint1', width: '4.5' })
    expect(codes(s).map((x) => x.code)).not.toContain('dfm.jointWallThin')
  })

  it('follows the outline: a moved cut-out moves the steps', async () => {
    const s = await tray()
    await set(s, { side: 'ridge' })
    await s.run('design.profile.update', {
      partId: s.partId,
      operationId: 'profile1',
      shape: { kind: 'named', shapeId: 'shape1', center: ['45', '30'] },
    })
    const outer = s.op('joint1_outerStep') as { shape: { center: unknown[] } }
    expect(outer.shape.center.map((q) => parseFloat(src(q)))).toEqual([45, 30])
  })

  it('removing the outline while the joint names it is refused', async () => {
    const s = await tray()
    await set(s, { side: 'ridge' })
    const e = await s.fail(
      'design.operation.remove',
      { partId: s.partId, operationId: 'profile1' },
      'input.malformed',
    )
    expect(JSON.stringify(e)).toMatch(/layer joint: profile1 does not exist/)
  })

  it('issues at the fields: no outline, a bad angle', async () => {
    const s = await designSetup({ services: { region2d } })
    const e = await s.fail('design.joint.set', { partId: s.partId }, 'model.invariant')
    expect(e.issues?.map((i) => i.path.join('.'))).toContain('outline')
    const t = await tray()
    const a = await t.fail('design.joint.set', { partId: t.partId, angle: '10' }, 'model.invariant')
    expect(a.issues?.map((i) => i.rule)).toContain('jointAngle')
  })
})
