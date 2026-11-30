// The hex nut recess hole type (hardening DF180): the main tool's roughing pocket, the corner
// tool's pocket on its rest and the drilling from the face; the owned hexagon (corner relief,
// rotation); sizes from the ISO 4032 nut table; refusals; `hexRoughing: false`; the main tool
// following the hole's end mill; a Clones of a hex recess hole. DF182: readable operation names;
// cloned recesses (touching, at the stock edge) cut no piece free and a loose piece is never
// blamed on a roughing; the corner tool's flute check.
// Spec: docs/modes/hex-recess.md
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { evaluatePart } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning } from '../geometry/model'
import type { SolidKernel } from '../geometry/solid-port'
import { len, libraryInput } from '../library/library.fixture'
import { flat6 } from '../plan/plan.fixture'
import { designSetup as baseSetup, type DesignSetup } from './design.fixture'
import { FASTENER_TABLE } from './fastener/data'
import { partGeometryInput } from './load'

const exact = (q: unknown) => {
  const e = (q as { exact: { num: string; den: string } }).exact
  return Number(e.num) / Number(e.den)
}
const feature = (s: DesignSetup, id = 'hole1') =>
  s.part().features!.find((f) => f.id === id) as Record<string, unknown>
const shape = (s: DesignSetup, id = 'hole1_hex') =>
  s.part().shapes?.find((x) => x.id === id) as unknown as {
    owner: string
    items: Record<string, unknown>[]
  }
const rules = (e: { issues: readonly { path: readonly unknown[]; rule: string }[] }) =>
  e.issues.map((i) => [i.path.join('.'), i.rule])

async function addHole(s: DesignSetup, args: object = {}) {
  return (await s.run('design.hole.add', {
    partId: s.partId,
    center: ['30', '30'],
    type: 'hexRecess',
    fastener: 'M5',
    ...args,
  })) as { featureId: string; operationIds: string[]; warnings: DfmWarning[] }
}
const update = (s: DesignSetup, args: object) =>
  s.run('design.hole.update', { partId: s.partId, featureId: 'hole1', ...args })

const region2d = nodeRegion2d()
const designSetup = (opts: { units?: 'mm' | 'inch' } = {}) =>
  baseSetup({ ...opts, services: { region2d } })

/** 1 − sin 60°: the corner relief per unit of corner radius. */
const RELIEF = 1 - Math.sqrt(3) / 2

describe('hex recess: expansion', () => {
  it('M5: the main tool roughs the hexagon, the corner tool cuts its rest, then the hole', async () => {
    const s = await designSetup()
    const out = await addHole(s)
    expect(out.operationIds).toEqual(['hole1_hex_roughing', 'hole1_hex', 'hole1_drill'])
    const rough = s.op('hole1_hex_roughing') as Record<string, unknown>
    expect(rough).toMatchObject({
      kind: 'pocket',
      on: 'stock.top',
      roughing: true,
      roughingOf: 'hole1_hex',
      shape: { kind: 'named', shapeId: 'hole1_hex' },
    })
    expect(exact((rough['leave'] as Record<string, unknown>)['wall'])).toBe(0)
    expect(exact((rough['leave'] as Record<string, unknown>)['floor'])).toBe(0)
    const hex = s.op('hole1_hex') as Record<string, unknown>
    expect(hex).toMatchObject({ kind: 'pocket', on: 'stock.top', shape: { shapeId: 'hole1_hex' } })
    expect(hex['roughing']).toBeUndefined()
    expect(exact((hex['roughingPass'] as Record<string, unknown>)['wall'])).toBe(0)
    // ISO 4032 M5: m 4.7 + headSink 0.2
    expect(exact(hex['depth'])).toBeCloseTo(4.9, 12)
    // the hole from the face, to its full depth (no wait for the corner tool, HX-G)
    expect(s.op('hole1_drill')).toMatchObject({
      kind: 'drilling',
      on: 'stock.top',
      bottom: 'through',
      diameter: { source: '5.5 mm' },
    })
    expect(feature(s)).toMatchObject({
      type: 'hexRecess',
      fastener: 'M5',
      hexRotation: { source: '0°' },
      hexCornerRadius: { source: '0.8 mm' },
    })
    expect(exact(feature(s)['hexAcrossFlats'])).toBeCloseTo(8.2, 12)
    expect(feature(s)['hexRoughing']).toBeUndefined()
    expect(out.warnings.filter((w) => w.code === 'dfm.holeCustomSize')).toEqual([])
  })

  it('the owned hexagon: across flats grown by the corner relief, corners at the radius', async () => {
    const s = await designSetup()
    await addHole(s, { hexRotation: '15°', hexCornerRadius: '1' })
    const sh = shape(s)
    expect(sh.owner).toBe('hole1')
    expect(sh.items).toHaveLength(1)
    const item = sh.items[0]!
    expect(item).toMatchObject({ kind: 'polygon', op: 'add', across: 'flats' })
    expect(exact(item['sides'])).toBe(6)
    expect(exact(item['diameter'])).toBeCloseTo(8.2 + 2 * RELIEF, 9)
    expect(exact(item['cornerRadius'])).toBe(1)
    expect(exact(item['rotation'])).toBe(15)
  })

  it.each(['M3', 'M4', 'M5', 'M6', 'M8', 'M10', 'M12'])(
    '%s: sizes from the ISO 4032 nut',
    async (size) => {
      const row = FASTENER_TABLE.find((r) => r.size === size)!
      const s = await designSetup()
      await addHole(s, { fastener: size })
      const f = feature(s)
      expect(exact(f['diameter'])).toBeCloseTo(row.clearance.normal, 12)
      expect(exact(f['hexAcrossFlats'])).toBeCloseTo(row.hexNut.acrossFlats + 0.2, 12)
      expect(exact(f['hexDepth'])).toBeCloseTo(row.hexNut.height + 0.2, 12)
    },
  )

  it('inch project: 0.008" clearance and a 1/32" corner radius', async () => {
    const s = await designSetup({ units: 'inch' })
    await addHole(s, { center: ['1', '1'] })
    const f = feature(s)
    expect(f['hexCornerRadius']).toMatchObject({ source: '1/32"' })
    expect(exact(f['hexAcrossFlats'])).toBeCloseTo(8 + 0.008 * 25.4, 9)
  })

  it('hexRoughing false: one pocket cut by its own tool, stored as false', async () => {
    const s = await designSetup()
    const out = await addHole(s, { hexRoughing: false })
    expect(out.operationIds).toEqual(['hole1_hex', 'hole1_drill'])
    expect((s.op('hole1_hex') as Record<string, unknown>)['roughingPass']).toBeUndefined()
    expect(feature(s)['hexRoughing']).toBe(false)
    await update(s, { hexRoughing: true })
    expect(s.part().operations.map((o) => o.id)).toEqual([
      'hole1_hex_roughing',
      'hole1_hex',
      'hole1_drill',
    ])
    expect(feature(s)['hexRoughing']).toBeUndefined()
  })

  it('a blind hole: the drilling still goes from the face to the hole depth', async () => {
    const s = await designSetup()
    await addHole(s, { bottom: 'flat', depth: '10' })
    expect(exact(s.op('hole1_drill')['depth' as never])).toBe(10)
    expect(s.op('hole1_drill')).toMatchObject({ on: 'stock.top', bottom: 'flat' })
  })
})

describe('hex recess: edits', () => {
  it('a new fastener refills across flats and depth, never rotation or corner radius', async () => {
    const s = await designSetup()
    await addHole(s, { hexRotation: '30°', hexCornerRadius: '0.5' })
    await update(s, { fastener: 'M6' })
    const f = feature(s)
    expect(exact(f['hexAcrossFlats'])).toBeCloseTo(10.2, 12)
    expect(exact(f['hexDepth'])).toBeCloseTo(5.4, 12)
    expect(f['hexRotation']).toMatchObject({ source: '30°' })
    expect(f['hexCornerRadius']).toMatchObject({ source: '0.5' })
  })

  it('a hand-edited across flats shows the custom-size note on the hex pocket', async () => {
    const s = await designSetup()
    const out = (await addHole(s, { hexAcrossFlats: '8.4' })) as { warnings: DfmWarning[] }
    const notes = out.warnings.filter((w) => w.code === 'dfm.holeCustomSize')
    expect(notes).toEqual([
      expect.objectContaining({
        operation: 'hole1_hex',
        parameter: 'hexAcrossFlats',
        params: expect.objectContaining({ table: 8.2, value: 8.4 }),
      }),
    ])
  })

  it('changing the type away removes the pockets and the owned hexagon', async () => {
    const s = await designSetup()
    await addHole(s)
    await update(s, { type: 'simple' })
    expect(s.part().operations.map((o) => o.id)).toEqual(['hole1_drill'])
    expect(s.part().shapes ?? []).toEqual([])
    await s.undo()
    expect(shape(s)).toBeDefined()
    expect(s.part().operations.map((o) => o.id)).toEqual([
      'hole1_hex_roughing',
      'hole1_hex',
      'hole1_drill',
    ])
  })
})

describe('hex recess: refusals', () => {
  it('sizes: across flats over the hole, depth above the bottom, corner radius in range', async () => {
    const s = await designSetup()
    const base = { partId: s.partId, center: ['30', '30'], type: 'hexRecess', fastener: 'M5' }
    const narrow = await s.fail(
      'design.hole.add',
      { ...base, hexAcrossFlats: '5' },
      'model.invariant',
    )
    expect(rules(narrow)).toContainEqual(['hexAcrossFlats', 'greaterThanDiameter'])
    const deep = await s.fail(
      'design.hole.add',
      { ...base, bottom: 'flat', depth: '4', hexDepth: '5' },
      'model.invariant',
    )
    expect(rules(deep)).toContainEqual(['hexDepth', 'lessThanDepth'])
    const round = await s.fail(
      'design.hole.add',
      { ...base, hexCornerRadius: '2.5' },
      'model.invariant',
    )
    expect(rules(round)).toContainEqual(['hexCornerRadius', 'cornerRadiusRange'])
    const slot = await s.fail('design.hole.add', { ...base, slotLength: '5' }, 'model.invariant')
    expect(rules(slot)).toContainEqual(['type', 'notForSlot'])
  })

  it('hex sizes with another type, and a tap drill hole, are refused', async () => {
    const s = await designSetup()
    const e = await s.fail(
      'design.hole.add',
      { partId: s.partId, center: ['30', '30'], fastener: 'M5', hexDepth: '3' },
      'model.invariant',
    )
    expect(rules(e)).toEqual([['hexDepth', 'notForType']])
    const tap = await s.fail(
      'design.hole.add',
      {
        partId: s.partId,
        center: ['30', '30'],
        fastener: 'M5',
        type: 'hexRecess',
        purpose: 'tapDrill',
      },
      'model.invariant',
    )
    expect(rules(tap)).toContainEqual(['purpose', 'tapDrillSimple'])
  })
})

describe('hex recess: tools', () => {
  it('the main tool follows the hole end mill when it fits; the corner tool fits the corners', async () => {
    const s = await designSetup()
    const add = async (name: string, d: string) =>
      (
        (await s.run('library.tool.add', {
          values: libraryInput({
            ...flat6(),
            name,
            diameter: len(d),
            presets: [],
          }),
        })) as { id: string }
      ).id
    const eighth = await add('Flat 1/8', '1/8"')
    const sixteenth = await add('Flat 1/16', '1/16"')
    await add('Flat 1/4', '1/4"')
    await addHole(s)
    await s.run('project.apply', {})
    const item = (id: string) => {
      const t = s.op(id).tool
      return t?.kind === 'specific' ? s.d.doc.snapshots[t.snapshotId]!.libraryItemId : t
    }
    // the Ø5.5 hole bores with the 1/8" (between 2.75 and 5.5); the hexagon's main tool takes it
    expect(item('hole1_drill')).toBe(eighth)
    expect(item('hole1_hex_roughing')).toBe(eighth)
    // the corner radius 0.8 takes the 1/16" (r 0.794)
    expect(item('hole1_hex')).toBe(sixteenth)
  })
})

describe('hex recess: Clones', () => {
  it('a Clones of a hex recess hole: instance roughings rough their own corner pockets', async () => {
    const s = await designSetup()
    await addHole(s, { center: ['20', '30'] })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'hole1' },
      rows: [{ kind: 'offset', count: 2, du: '20', dv: '0' }],
    })
    const ids = s.part().operations.map((o) => o.id)
    // step-major instances (features.md § Plan and cut order): roughings, corner pockets, drills
    expect(ids).toEqual([
      'hole1_hex_roughing',
      'hole1_hex',
      'hole1_drill',
      'clones1_2_hole1_hex_roughing',
      'clones1_3_hole1_hex_roughing',
      'clones1_2_hole1_hex',
      'clones1_3_hole1_hex',
      'clones1_2_hole1_drill',
      'clones1_3_hole1_drill',
    ])
    expect(s.op('clones1_2_hole1_hex_roughing')).toMatchObject({
      roughing: true,
      roughingOf: 'clones1_2_hole1_hex',
      shape: { shapeId: 'hole1_hex' },
    })
  })
})

describe('hex recess: names and clone geometry (DF182)', () => {
  let kernel: SolidKernel
  beforeAll(async () => {
    kernel = expectOk(await loadManifold())
  })
  const evaluate = (s: DesignSetup) => {
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    return expectOk(kernel.withSolids((solids) => evaluatePart(input, solids, undefined, region2d)))
  }
  const loose = (s: DesignSetup) => evaluate(s).warnings.filter((w) => w.code === 'dfm.loosePiece')

  it('the owned operations read "hex recess roughing" and "hex recess"; old default names follow', async () => {
    const s = await designSetup()
    await addHole(s)
    expect(s.op('hole1_hex_roughing').name).toBe('Bolt hole 1 · hex recess roughing')
    expect(s.op('hole1_hex').name).toBe('Bolt hole 1 · hex recess')
    // a name stored before DF182 (the raw role key) is still a default name: it follows the hole
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'hole1_hex_roughing',
      name: 'Bolt hole 1 · hex_roughing',
    })
    await update(s, { name: 'Nut trap' })
    expect(s.op('hole1_hex_roughing').name).toBe('Nut trap · hex recess roughing')
    expect(s.op('hole1_hex').name).toBe('Nut trap · hex recess')
  })

  it('37 cloned M5 recesses, touching each other and running off the stock edge: nothing loose', async () => {
    const s = await designSetup()
    // across flats 8.2 + relief: 8.41 mm; 8.4 mm apart the walls between them are cut away, and
    // the last column of the 6 × 6 grid lies past the 100 mm stock's right edge, the 37th past
    // its back edge
    await addHole(s, { center: ['54', '6'] })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'hole1' },
      rows: [
        { kind: 'grid', cols: 6, rows: 6, du: '8.4', dv: '9.5' },
        { kind: 'offset', count: 1, du: '0', dv: '9.5' },
      ],
    })
    expect(s.part().operations.filter((o) => o.id.endsWith('_hex_roughing'))).toHaveLength(37)
    expect(loose(s)).toEqual([])
  })

  it('a real loose piece (a ring of overlapping through holes) never names a roughing', async () => {
    const s = await designSetup()
    await addHole(s, { center: ['30', '30'] })
    // 36 holes 3.5 mm apart round a Ø 40 circle: the drills cut the disc inside free
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'hole1' },
      rows: [{ kind: 'arc', radius: '20', angle: '0', arc: '360', step: '10' }],
    })
    const w = loose(s)
    expect(w).toHaveLength(1)
    const ids = [w[0]!.operation, ...(w[0]!.params['operations'] as string[])]
    expect(ids.some((id) => id.endsWith('_hex_roughing'))).toBe(false)
    expect(w[0]!.operation).toBe('hole1_hex')
  })

  it("the corner tool's flute check: 5 mm flutes do not cut 4.9 mm walls with 0.5 mm spare", async () => {
    // the developer's 1/16" (5 mm flutes, 3/16" shank) on the corners of an M5 recess: the
    // corners go to the recess floor, so the flutes must cut the full 4.9 mm like any wall
    const s = await designSetup()
    const sixteenth = (
      (await s.run('library.tool.add', {
        values: libraryInput({
          ...flat6(),
          name: 'Flat 1/16',
          diameter: len('1/16"'),
          fluteLength: len('5'),
          shankDiameter: len('3/16"'),
          presets: [],
        }),
      })) as { id: string }
    ).id
    await addHole(s)
    const out = (await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId: 'hole1_hex',
      tool: { kind: 'specific', toolLibraryItemId: sixteenth },
    })) as { warnings: DfmWarning[] }
    const unfit = out.warnings.find(
      (w) => w.code === 'dfm.toolUnfit' && w.operation === 'hole1_hex',
    )
    expect(unfit?.params).toMatchObject({ rule: 'flutes', fluteLength: 5, depth: 4.9, margin: 0.5 })
    // 5.4 mm flutes would do: depth ≤ flute length − 0.5
    await update(s, { hexDepth: '4.5' })
    const after = (
      s.d.query('design.warning.list', { partId: s.partId }, { kind: 'ui' } as never) as {
        unwrap(): { value: { warnings: DfmWarning[] } }
      }
    ).unwrap().value.warnings
    expect(after.filter((w) => w.code === 'dfm.toolUnfit' && w.operation === 'hole1_hex')).toEqual(
      [],
    )
  })
})
