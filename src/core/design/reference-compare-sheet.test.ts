// The compare on sheets (DF1384): what tabs hold is told apart from the part, so material left
// where the reference has a hole or an opening always shows, and frames, slugs and other parts of
// the sheet do not, but are counted. The references are made by Manifold, not by the app.
// Doc: docs/modes/reference-tools.md#waste-and-other-parts-df1384
import Module, { type Manifold, type ManifoldToplevel } from 'manifold-3d/manifold.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { nodeManifoldSource } from '../geometry/testing/node-wasm'
import {
  compare,
  compareSetup,
  importAt,
  SOURCES,
  testKernel,
  type CompareSetup,
} from './reference-compare.testing'
import { compareBoolean, prepareReference, solidPieces } from './reference-compare'
import { expectOk } from '../../shared/testing/result'
import { noSteps } from '../workers/steps'
import { binaryStl, soupOf } from './stl.testing'

const T = 10
let wasm: ManifoldToplevel
beforeAll(async () => {
  const factory = Module as unknown as (o: object) => Promise<ManifoldToplevel>
  wasm = await factory({ wasmBinary: nodeManifoldSource().wasmBinary })
  wasm.setup()
})

type Rect = readonly [x0: number, y0: number, x1: number, y1: number]
/** A block through the stock. */
const block = ([x0, y0, x1, y1]: Rect, by = 0): Manifold =>
  wasm.Manifold.cube([x1 - x0, y1 - y0, T + 2 * by]).translate([x0, y0, -T - by])
const hole = (x: number, y: number, d: number): Manifold =>
  wasm.Manifold.cylinder(T + 2, d / 2, d / 2, 64).translate([x, y, -T - 1])

const sheet = () =>
  compareSetup({
    name: 'Sheet',
    shape: 'block',
    length: '160',
    width: '80',
    thickness: String(T),
    material: { name: '6061-T6', class: 'aluminum' },
  })
let count = 0
async function reference(s: CompareSetup, m: Manifold): Promise<string> {
  const mesh = m.getMesh()
  const path = `/models/sheet${count++}.stl`
  SOURCES[path] = binaryStl(Float32Array.from(soupOf(mesh.vertProperties, mesh.triVerts)))
  const b = m.boundingBox()
  return importAt(s, path, [b.min[0]!, b.min[1]!, b.min[2]!])
}
const rectangle = ([x0, y0, x1, y1]: Rect, cornerRadius = 0) => ({
  kind: 'rectangle',
  center: [String((x0 + x1) / 2), String((y0 + y1) / 2)],
  length: String(x1 - x0),
  width: String(y1 - y0),
  cornerRadius: String(cornerRadius),
})
const TABS = { count: '4', width: '5', thickness: '2' }
const profile = (s: CompareSetup, r: Rect, over: object = {}) =>
  s.run('design.profile.add', {
    partId: s.partId,
    side: 'outside',
    shape: rectangle(r),
    slotWidth: '4',
    tabs: TABS,
    ...over,
  })
const drill = (s: CompareSetup, x: number, y: number, d: number) =>
  s.run('design.drilling.add', {
    partId: s.partId,
    center: [String(x), String(y)],
    diameter: String(d),
    bottom: 'through',
  })

const A: Rect = [10, 10, 60, 50]
const B: Rect = [80, 10, 130, 50]
const area = (r: Rect) => (r[2] - r[0]) * (r[3] - r[1])
/** The volume of a Ø d hole through the stock, and that of what a region reports within 5 %. */
const plug = (d: number) => (Math.PI / 4) * d * d * T
const near = (v: number, want: number) => expect(Math.abs(v / want - 1)).toBeLessThan(0.05)

describe('compare on a sheet with tabs (DF1384)', () => {
  it('a hole left out shows, and only that; the frame and its tabs are waste', async () => {
    const s = await sheet()
    await reference(s, block(A).subtract(hole(30, 30, 4)))
    await profile(s, A)
    const missing = await compare(s)
    expect(missing.regions.map((r) => r.kind)).toContain('extra')
    near(missing.stats.extraVolume, plug(4))
    expect(missing.stats.maxExtra).toBeGreaterThan(1)
    await drill(s, 30, 30, 4)
    const done = await compare(s)
    expect(done.regions).toEqual([])
    expect(done.offcuts?.count).toBe(1)
    expect(done.otherParts).toBeUndefined()
    expect(done.note).toBe('Not compared: offcuts (waste)')
    // the frame with its tabs (160 mm³), not the part
    expect(Math.abs(done.stats.partVolume - (area(A) * T - plug(4)))).toBeLessThan(2)
  })

  it('several parts: each is compared, the others are counted as such and not as waste', async () => {
    const s = await sheet()
    await profile(s, A)
    await profile(s, B)
    await drill(s, 30, 30, 4)
    const first = await reference(s, block(A).subtract(hole(30, 30, 4)))
    const second = await reference(s, block(B).subtract(hole(100, 30, 4)))
    const a = await compare(s, { referenceId: first })
    expect(a.regions).toEqual([])
    expect(a.otherParts?.count).toBe(1)
    near(a.otherParts!.volume, area(B) * T)
    expect(a.note).toContain('other parts')
    const b = await compare(s, { referenceId: second })
    near(b.stats.extraVolume, plug(4))
    expect(b.stats.partVolume - b.stats.referenceVolume).toBeCloseTo(b.stats.extraVolume, 0)
    // both bodies in one reference: nothing is another part
    const s2 = await sheet()
    await profile(s2, A)
    await profile(s2, B)
    await reference(
      s2,
      block(A)
        .add(block(B))
        .subtract(hole(100, 30, 4)),
    )
    const both = await compare(s2)
    expect(both.otherParts).toBeUndefined()
    near(both.stats.extraVolume, plug(4))
  })

  it('a slug of a cut-out is waste, an opening not cut is extra', async () => {
    const opening: Rect = [25, 20, 45, 40]
    const body = block(A).subtract(block(opening, 1))
    const s = await sheet()
    await reference(s, body)
    await profile(s, A)
    const missing = await compare(s)
    near(missing.stats.extraVolume, area(opening) * T)
    await profile(s, opening, { side: 'inside' })
    const done = await compare(s)
    // the corners the slot's tool cannot reach are the design's own, all else is waste
    expect(done.stats.extraVolume).toBeLessThan(10)
    expect(done.offcuts?.count).toBe(2)
  })

  it('a part nested in the slug of another: each against its own reference', async () => {
    const outer: Rect = [10, 5, 90, 75]
    const opening: Rect = [20, 15, 80, 65]
    const inner: Rect = [35, 25, 65, 55]
    const s = await sheet()
    await profile(s, outer)
    await profile(s, opening, { side: 'inside' })
    await profile(s, inner)
    const ring = await reference(s, block(outer).subtract(block(opening, 1)))
    const nested = await reference(s, block(inner).subtract(hole(50, 40, 6)))
    const a = await compare(s, { referenceId: ring })
    expect(a.stats.extraVolume).toBeLessThan(10)
    near(a.otherParts!.volume, area(inner) * T)
    const b = await compare(s, { referenceId: nested })
    near(b.stats.extraVolume, plug(6))
    near(b.otherParts!.volume, (area(outer) - area(opening)) * T)
  })

  it('a hole in an ear the outline leaves out is reported, with the frame it lies in', async () => {
    const s = await sheet()
    await profile(s, A)
    const ear: Rect = [60, 20, 80, 40]
    await reference(
      s,
      block(A)
        .add(block(ear))
        .subtract(hole(72, 30, 4)),
    )
    const r = await compare(s)
    expect(r.stats.missingVolume).toBeGreaterThan(0)
    const at = r.regions.filter((g) => g.kind === 'extra')
    expect(at.length).toBeGreaterThan(0)
    expect(at.some((g) => Math.hypot(g.at[0]! - 72, g.at[1]! - 30) < 2.1)).toBe(true)
    expect(r.offcuts?.volume ?? 0).toBeLessThan(200)
  })

  it('a hole that opens on the outline is measured by its mouth', async () => {
    const side = wasm.Manifold.cylinder(6, 2, 2, 64)
      .rotate([-90, 0, 0])
      .translate([30, 9, -T / 2])
    for (const tabs of [TABS, { ...TABS, count: '0' }]) {
      const s = await sheet()
      await profile(s, A, { tabs })
      await reference(s, block(A).subtract(side))
      const r = await compare(s)
      near(r.stats.extraVolume, Math.PI * 4 * 5)
      expect(r.stats.maxExtra).toBeGreaterThan(1.5)
    }
  })

  it('a thin deep hole is not noise', async () => {
    const s = await compareSetup({
      name: 'Bar',
      shape: 'block',
      length: '60',
      width: '40',
      thickness: '30',
      material: { name: '6061-T6', class: 'aluminum' },
    })
    const bar = wasm.Manifold.cube([60, 40, 30]).translate([0, 0, -30])
    const thin = wasm.Manifold.cylinder(32, 0.3, 0.3, 32).translate([20, 20, -31])
    await reference(s, bar.subtract(thin))
    const r = await compare(s)
    // it deviates at its ends, but is one hole (DF1398)
    expect(r.regions).toHaveLength(1)
    expect(r.regions[0]!.maxDev).toBeGreaterThan(0.15)
    near(r.regions[0]!.volume, 16 * 0.3 ** 2 * Math.sin(Math.PI / 16) * 30)
    expect(r.below.volume).toBe(0)
  })

  it('profiles from the bottom and pieces without tabs are told apart the same way', async () => {
    const s = await sheet()
    // the bottom face's frame runs the other way along one axis; the part's rectangle is centred
    const mid: Rect = [55, 20, 105, 60]
    await profile(s, mid, { on: 'stock.bottom' })
    await reference(s, block(mid).subtract(hole(80, 40, 4)))
    const r = await compare(s)
    near(r.stats.extraVolume, plug(4))
    expect(r.offcuts?.count).toBe(1)
    const free = await sheet()
    await profile(free, A, { tabs: { ...TABS, count: '0' } })
    await profile(free, B, { tabs: { ...TABS, count: '0' } })
    await reference(free, block(A).subtract(hole(30, 30, 4)))
    const q = await compare(free)
    near(q.stats.extraVolume, plug(4))
    expect(q.otherParts?.count).toBe(1)
  })
})

const NO_TABS = { ...TABS, count: '0' }
/** A tessellated block with rounded corners (`n` chords a turn); `last` is the radius at x1, y1. */
const rounded = ([x0, y0, x1, y1]: Rect, r: number, n: number, last = r): Manifold => {
  const post = (x: number, y: number, by: number) =>
    wasm.Manifold.cylinder(T, by, by, n).translate([x, y, -T])
  return wasm.Manifold.hull([
    post(x0 + r, y0 + r, r),
    post(x1 - r, y0 + r, r),
    post(x0 + r, y1 - r, r),
    post(x1 - last, y1 - last, last),
  ])
}

// The sizes are found by a search: with them the boolean leaves slivers at the slot's far side
describe('leftovers of the booleans are not material (DF1393, DF1394)', () => {
  it.each([
    ['no tabs', [12.078, 12.407, 147.846, 67.922], 25.924, 84, NO_TABS, 1],
    ['tabs', [12.348, 12.407, 147.503, 67.505], 17.349, 164, TABS, 1],
    // the slot is wider than the sheet's margin: the frame falls into four corners
    ['a frame of four loose corners', [3.075, 3.773, 156.177, 76.085], 24.2, 156, NO_TABS, 4],
    ['a frame of four corners on tabs', [3.11, 3.919, 156.869, 76.312], 23.86, 52, TABS, 4],
  ] as const)('rounded corners that are right: %s', async (_, r, radius, n, tabs, offcuts) => {
    const s = await sheet()
    await reference(s, rounded(r, radius, n))
    await profile(s, r, { tabs, slotWidth: '6', shape: rectangle(r, radius) })
    const c = await compare(s)
    expect(c.regions).toEqual([])
    expect(c.stats.maxExtra).toBe(0)
    expect(c.offcuts?.count).toBe(offcuts)
  })

  it('long slanted walls: the slivers are larger there', async () => {
    const [length, width, turn] = [120.003, 73.407, 29.933]
    const at = [124.09, 100.721] as const
    for (const tabs of [TABS, NO_TABS]) {
      const s = await compareSetup({
        name: 'Thick',
        shape: 'block',
        length: '250',
        width: '200',
        thickness: '40',
        material: { name: '6061-T6', class: 'aluminum' },
      })
      const body = wasm.Manifold.cube([length, width, 40])
        .translate([-length / 2, -width / 2, -40])
        .rotate([0, 0, turn])
        .translate([at[0], at[1], 0])
      await reference(s, body)
      const shape = {
        ...rectangle([0, 0, length, width]),
        center: at.map(String),
        rotation: `${turn}°`,
      }
      await profile(s, A, { tabs, slotWidth: '6', shape })
      const c = await compare(s)
      expect(c.regions).toEqual([])
      expect(c.offcuts?.count).toBe(1)
    }
  })

  it('one corner that is wrong is reported, alone and with its own deviation', async () => {
    const r: Rect = [12.348, 12.407, 147.503, 67.505]
    const [radius, wrong] = [17.349, 27.349]
    for (const tabs of [TABS, NO_TABS]) {
      const s = await sheet()
      await reference(s, rounded(r, radius, 164, wrong))
      await profile(s, r, { tabs, slotWidth: '6', shape: rectangle(r, radius) })
      const c = await compare(s)
      expect(c.regions).toHaveLength(1)
      const [g] = c.regions
      expect(g!.kind).toBe('extra')
      // from the middle of the design's arc to that of the reference's
      expect(Math.abs(g!.maxDev - (Math.SQRT2 - 1) * (wrong - radius))).toBeLessThan(0.02)
      expect(g!.at[0]).toBeGreaterThan(r[2] - wrong)
      expect(g!.at[1]).toBeGreaterThan(r[3] - wrong)
      near(g!.volume, (1 - Math.PI / 4) * (wrong ** 2 - radius ** 2) * T)
    }
  })

  it('what lies over a slot that starts lower is compared', async () => {
    const low = -3
    const grown = ([x0, y0, x1, y1]: Rect, by: number): Rect => [x0 - by, y0 - by, x1 + by, y1 + by]
    const ring = ([x0, y0, x1, y1]: Rect) => [
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ] as [number, number][],
    ]
    const slot = block(grown(A, 4), 1)
      .subtract(block(A, 2))
      .translate([0, 0, low - 1])
    const part = wasm.Manifold.cube([160, 80, T]).translate([0, 0, -T]).subtract(slot).getMesh()
    const ref = block(A).getMesh()
    const soup = Float32Array.from(soupOf(ref.vertProperties, ref.triVerts))
    const c = expectOk(
      compareBoolean(
        await testKernel(),
        prepareReference(soup, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        {
          positions: part.vertProperties,
          indices: part.triVerts,
          triangleSurface: new Uint32Array(part.triVerts.length / 3),
        },
        0.1,
        noSteps,
        {
          waste: {
            loops: [
              {
                wall: ring(grown(A, 1e-3)),
                far: ring(grown(A, 4)),
                outside: true,
                slot: [-T, low],
              },
            ],
          },
        },
      ),
    )
    const over = (area(grown(A, 4)) - area(A)) * -low
    near(c.stats.extraVolume, over)
    expect(c.stats.maxExtra).toBeGreaterThan(3.9)
    // the frame round it
    expect(c.offcuts?.count).toBe(1)
    near(c.offcuts!.volume, (160 * 80 - area(grown(A, 4))) * T)
  })

  it('a sliver without volume is a piece of its own, a real void part of its block', () => {
    /** A box's shell, turned inside out for a void. */
    const shell = (at: number, size: readonly [number, number, number], inward: boolean) => {
      const { vertProperties, triVerts } = wasm.Manifold.cube([...size])
        .translate([at, at, at])
        .getMesh()
      return {
        p: [...vertProperties],
        ix: inward ? [...triVerts].reverse() : [...triVerts],
      }
    }
    const pieces = (inner: { p: number[]; ix: number[] }) => {
      const outer = shell(0, [40, 40, 40], false)
      const base = outer.p.length / 3
      return solidPieces(
        Float32Array.from([...outer.p, ...inner.p]),
        Uint32Array.from([...outer.ix, ...inner.ix.map((v) => v + base)]),
      ).n
    }
    expect(pieces(shell(10, [20, 20, 20], true))).toBe(1)
    expect(pieces(shell(10, [6, 1, 1e-5], true))).toBe(2)
  })
})
