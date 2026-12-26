// The regions of the compare (DF1398): one boolean piece can hold several deviations that hang
// together by a film under the threshold. Each region has the size of what deviates, the film
// counts as noise, and a thin but real deviation stays one region with its whole volume.
// Doc: docs/modes/reference-tools.md#one-region-per-deviation-df1398
import Module, { type Manifold, type ManifoldToplevel } from 'manifold-3d/manifold.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok, type AppResult } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { Solid, SolidKernel, SolidPort } from '../geometry/solid-port'
import { nodeManifoldSource } from '../geometry/testing/node-wasm'
import { noSteps } from '../workers/steps'
import { compareBoolean, prepareReference, type ComparePiece } from './reference-compare'
import { testKernel } from './reference-compare.testing'
import { soupOf } from './stl.testing'

const T = 10
const THRESHOLD = 0.1
let wasm: ManifoldToplevel
beforeAll(async () => {
  const factory = Module as unknown as (o: object) => Promise<ManifoldToplevel>
  wasm = await factory({ wasmBinary: nodeManifoldSource().wasmBinary })
  wasm.setup()
})

/** A box from z0 up to z1. */
const box = (x0: number, y0: number, x1: number, y1: number, z0: number, z1: number): Manifold =>
  wasm.Manifold.cube([x1 - x0, y1 - y0, z1 - z0]).translate([x0, y0, z0])
const pin = (x: number, y: number, d: number, z0: number, z1: number): Manifold =>
  wasm.Manifold.cylinder(z1 - z0, d / 2, d / 2, 64).translate([x, y, z0])

const compare = async (part: Manifold, reference: Manifold, kernel?: SolidKernel) => {
  const [p, r] = [part.getMesh(), reference.getMesh()]
  return expectOk(
    compareBoolean(
      kernel ?? (await testKernel()),
      prepareReference(
        Float32Array.from(soupOf(r.vertProperties, r.triVerts)),
        [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      ),
      {
        positions: p.vertProperties,
        indices: p.triVerts,
        triangleSurface: new Uint32Array(p.triVerts.length / 3),
      },
      THRESHOLD,
      noSteps,
    ),
  )
}
/** A kernel whose first cut with a union of boxes takes nothing away, and how many of them it made. */
const faulty = (kernel: SolidKernel) => {
  const cuts = { n: 0 }
  const port = (s: SolidPort): SolidPort => {
    let cover: Solid | undefined
    return {
      ...s,
      scope: (fn) => s.scope((k) => fn(port(k))),
      union: (x) => s.union(x).map((u) => (cover = u)),
      subtract: (a, b) => (b === cover && cuts.n++ === 0 ? Ok(a) : s.subtract(a, b)),
    }
  }
  const wrong: SolidKernel = Object.create(kernel, {
    withSolids: {
      value: <R>(fn: (s: SolidPort) => AppResult<R>) => kernel.withSolids((s) => fn(port(s))),
    },
  }) as SolidKernel
  return { wrong, cuts }
}
/** Regions, films and noise are together what the solids differ by: nothing twice, nothing lost. */
const complete = (c: Awaited<ReturnType<typeof compare>>) => {
  const { extraVolume, missingVolume, partVolume, referenceVolume } = c.stats
  expect(extraVolume - missingVolume + c.below.volume).toBeCloseTo(partVolume - referenceVolume, 1)
  const listed = c.pieces.reduce((x, g) => x + (g.kind === 'extra' ? g.volume : -g.volume), 0)
  expect(listed).toBeCloseTo(extraVolume - missingVolume, 6)
}
const near = (v: number, want: number, within = 0.05) =>
  expect(Math.abs(v / want - 1), `${v} for ${want}`).toBeLessThan(within)
const size = (g: ComparePiece) => [0, 1, 2].map((c) => g.bounds[1][c]! - g.bounds[0][c]!)
const area = (d: number) => (Math.PI / 4) * d * d

describe('regions have the size of what deviates (DF1398)', () => {
  it('a hole left out under a film: the hole alone, the film as noise', async () => {
    const film = 0.05
    const c = await compare(
      box(0, 0, 100, 60, -T, film),
      box(0, 0, 100, 60, -T, 0).subtract(pin(30, 30, 2, -T - 1, 1)),
    )
    expect(c.pieces).toHaveLength(1)
    complete(c)
    const [g] = c.pieces
    expect(g!.kind).toBe('extra')
    near(g!.maxDev, 1)
    near(g!.volume, area(2) * T, 0.15)
    for (const x of size(g!).slice(0, 2)) expect(x).toBeLessThan(5)
    near(c.below.volume, 100 * 60 * film)
    near(c.stats.extraVolume, g!.volume, 1e-6)
  })

  it('a deep hole left out nearer to the outline than to its own mouth, under a film (DF1422)', async () => {
    // from most of its wall the closest own surface is the part's side, 0.07 off as well
    const c = await compare(
      box(0, 0, 100, 60, 0, 20),
      box(0.07, 0, 100.07, 60, 0, 19.94).subtract(pin(8, 8, 3, 1.5, 21)),
    )
    expect(c.pieces).toHaveLength(1)
    const [g] = c.pieces
    expect(g!.kind).toBe('extra')
    near(g!.maxDev, 1.5)
    near(g!.volume, area(3) * 18.44)
  })

  it('chords of a round wall: a notch in it left out is its own region', async () => {
    const R = 30
    const disc = (n: number) => wasm.Manifold.cylinder(T, R, R, n).translate([0, 0, -T])
    // the reference's chords lie up to 0.064 inside the design's circle
    const c = await compare(disc(480), disc(48).subtract(box(R - 1, -1, R + 1, 1, -T - 1, 1)))
    const chords = Math.PI * R * R - 24 * R * R * Math.sin(Math.PI / 24)
    expect(c.pieces).toHaveLength(1)
    complete(c)
    const [g] = c.pieces
    near(g!.volume, 2 * T, 0.1)
    expect(size(g!)[1]).toBeLessThan(5)
    near(c.below.volume, chords * T, 0.1)
  })

  it('a floor 0.15 mm too high with a hole in it stays one region of the right volume', async () => {
    const high = 0.15
    const block = box(0, 0, 100, 60, -T, 0)
    const pocket = (floor: number) => box(10, 10, 90, 50, floor, 1)
    const through = pin(30, 30, 6, -T - 1, 1)
    const reference = block.subtract(pocket(-5)).subtract(through)
    // the hole is there
    const open = await compare(block.subtract(pocket(-5 + high)).subtract(through), reference)
    expect(open.pieces).toHaveLength(1)
    complete(open)
    near(open.pieces[0]!.maxDev, high, 0.01)
    near(open.pieces[0]!.volume, (80 * 40 - area(6)) * high, 0.01)
    expect(size(open.pieces[0]!)[0]).toBeCloseTo(80, 3)
    expect(size(open.pieces[0]!)[1]).toBeCloseTo(40, 3)
    expect(open.below.volume).toBeLessThan(0.01)
    // the hole is left out too: all of it deviates, without a gap
    const shut = await compare(block.subtract(pocket(-5 + high)), reference)
    expect(shut.pieces).toHaveLength(1)
    complete(shut)
    near(shut.pieces[0]!.maxDev, 3, 0.05)
    near(shut.pieces[0]!.volume, 80 * 40 * high + area(6) * 5, 0.01)
    expect(shut.below.volume).toBeLessThan(0.01)
  })

  it('a hollow piece keeps its void: skins all round a block with a hole left out', async () => {
    // the design is a film larger on every side, so its extra is a shell round the reference
    const film = 0.05
    const block = box(0, 0, 60, 40, -T, 0)
    const c = await compare(
      box(-film, -film, 60 + film, 40 + film, -T - film, film),
      block.subtract(box(20, 20, 23, 23, -T, 0)),
    )
    expect(c.pieces).toHaveLength(1)
    complete(c)
    near(c.pieces[0]!.volume, 9 * T, 0.05)
    near(c.below.volume, 2 * film * (60 * 40 + 60 * T + 40 * T), 0.05)
  })

  it('a floor just over the threshold too deep, with ribs across it, is one region', async () => {
    const [deep, block] = [0.11, box(0, 0, 100, 60, -T, 0)]
    const pocket = (floor: number) =>
      box(10, 10, 90, 50, floor, 1).subtract(box(10, 29, 85, 31, -T, 1))
    const c = await compare(block.subtract(pocket(-5 - deep)), block.subtract(pocket(-5)))
    expect(c.pieces).toHaveLength(1)
    complete(c)
    const [g] = c.pieces
    expect(g!.kind).toBe('missing')
    near(g!.maxDev, deep, 0.01)
    near(g!.volume, (80 * 40 - 75 * 2) * deep, 0.01)
    expect(size(g!)[0]).toBeCloseTo(80, 3)
    expect(size(g!)[2]).toBeCloseTo(deep, 3)
    expect(c.below.volume).toBeLessThan(0.01)
  })

  it('chamfers cut too small and a hole left out near them: a region each', async () => {
    const film = 0.05
    const [L, W] = [100, 60]
    /** The plate with its top edge chamfered by `c`. */
    const plate = (c: number, top: number) =>
      wasm.Manifold.hull([box(0, 0, L, W, -T, top - c), box(c, c, L - c, W - c, -T, top)])
    const c = await compare(plate(0.1, film), plate(0.5, 0).subtract(pin(4, 30, 1.2, -T - 1, 1)))
    expect(c.pieces).toHaveLength(2)
    complete(c)
    const [edge, hole] = [...c.pieces].sort((a, b) => b.volume - a.volume)
    // round the plate, only as deep as the chamfer
    expect(size(edge!)[0]).toBeCloseTo(L, 3)
    expect(size(edge!)[2]).toBeLessThan(1.5)
    expect(edge!.maxDev).toBeLessThan(0.4)
    // with the film within reach of its deviation
    near(edge!.volume, ((0.5 ** 2 - 0.1 ** 2) / 2 + 0.5 * film) * 2 * (L + W), 0.2)
    near(hole!.maxDev, 0.6)
    near(hole!.volume, area(1.2) * T, 0.15)
    expect(size(hole!)[0]).toBeLessThan(3.5)
    near(c.below.volume, L * W * film, 0.1)
  })

  it('regions that mirror each other have the same volume, whatever the kernel makes of a cut (DF1409)', async () => {
    // a slot with holes on it and bores across it, moved a little: the kernel's cuts were off by
    // 0.11 mm³ on one side (2 to 36 mm³ in real parts)
    const [W, D, H] = [60, 30, 8]
    let part = box(0, 0, W, D, -H, 0).subtract(box(8, 10, 52, 15, -H - 1, 1))
    for (const x of [12, 24, 36, 48]) {
      const bore = wasm.Manifold.cylinder(D + 2, 2.5, 2.5, 32).rotate([-90, 0, 0])
      const hole = wasm.Manifold.cylinder(H + 2, 3, 3, 32)
      part = part.subtract(bore.translate([x, -1, 3 - H]))
      part = part.subtract(hole.translate([x, 10, -H - 1]))
    }
    const c = await compare(part, part.translate([0, 0.15, 0]))
    const [a, b] = c.pieces.map((g) => g.volume).sort((x, y) => y - x)
    expect(a).toBeCloseTo(b!, 2)
  })

  it('a cut that the kernel gets wrong is made again from the piece made the other way (DF1409)', async () => {
    const [part, reference] = [
      box(0, 0, 60, 40, -T, 0.05),
      box(0, 0, 60, 40, -T, 0).subtract(pin(30, 20, 2, -T - 1, 1)),
    ]
    const right = await compare(part, reference)
    const { wrong, cuts } = faulty(await testKernel())
    const again = await compare(part, reference, wrong)
    expect(cuts.n).toBe(2)
    expect(right.pieces).toHaveLength(1)
    expect({ ...again.pieces[0], volume: 0 }).toEqual({ ...right.pieces[0], volume: 0 })
    expect(again.pieces[0]!.volume).toBeCloseTo(right.pieces[0]!.volume, 9)
    expect(again.below.volume).toBeCloseTo(right.below.volume, 3)
  })
})
