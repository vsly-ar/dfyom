// Flat patches and touch-off spots (hardening DF69).
// Spec: docs/modes/z-reference.md#touch-off-spot, docs/modes/z-reference.md#implementation-notes-df69
import { describe, expect, it } from 'vitest'
import { chainBounds, regionArea, regionLoops, type Region } from './2d/model'
import { nodeRegion2d } from './2d/testing/node-wasm'
import { DIRECTIONS, faceFrame, localStock, oppositeDirection, toPartFrame } from './face'
import type { OperationGeometry, Vec2, Vec3 } from './model'
import {
  bridgedPatch,
  erodedPatch,
  FlatPatches,
  solidShare,
  spotFits,
  spotIndex,
  touchOffSpot,
} from './flat-patch'
import { rectangle } from './through-depth'

const port = nodeRegion2d()

/** `spotInArea` as it was before DF1463, in the identity frame: no point is left out. */
function everyPointMeasured(area: Region, clearance: number, grid: number) {
  const loops = regionLoops(area)
  const b = chainBounds(loops.flatMap((l) => l.elements))!
  const k0 = b.min.map((x) => Math.ceil(x / grid - 1e-9)) as [number, number]
  const k1 = b.max.map((x) => Math.floor(x / grid + 1e-9)) as [number, number]
  type Best = { i: number; j: number; v: number }
  const at = (i: number, j: number): Best => {
    const p: [number, number] = [i * grid, j * grid]
    return { i, j, v: port.contains(area, p) ? port.distance(loops, p)!.distance : -1 }
  }
  const mid = [(b.min[0] + b.max[0]) / 2 / grid, (b.min[1] + b.max[1]) / 2 / grid] as const
  const toMid = (a: Best) => Math.hypot(a.i - mid[0], a.j - mid[1])
  const better = (a: Best, c: Best | undefined): boolean => {
    if (c === undefined || a.v > c.v + 1e-3) return true
    if (a.v < c.v - 1e-3) return false
    const m = toMid(a) - toMid(c)
    return Math.abs(m) > 1e-9 ? m < 0 : Math.hypot(a.i, a.j) < Math.hypot(c.i, c.j)
  }
  const step = Math.max(1, Math.ceil(Math.max(k1[0] - k0[0] + 1, k1[1] - k0[1] + 1) / 40))
  const seeds: Best[] = []
  let best: Best | undefined
  for (let i = k0[0]; i <= k1[0]; i += step)
    for (let j = k0[1]; j <= k1[1]; j += step) {
      const c = at(i, j)
      if (c.v >= 0) seeds.push(c)
    }
  if (seeds.length === 0) {
    for (let i = k0[0]; i <= k1[0]; i++)
      for (let j = k0[1]; j <= k1[1]; j++) {
        const c = at(i, j)
        if (step > 1 && c.v >= 0 && better(c, best)) best = c
      }
  } else {
    seeds.sort((a, c) => (better(a, c) ? -1 : better(c, a) ? 1 : 0))
    const floor = seeds[0]!.v - step * grid * Math.SQRT2 - 1e-3
    for (const s of seeds.filter((x) => x.v >= floor).slice(0, 64)) {
      if (better(s, best)) best = s
      if (step === 1) continue
      for (let i = Math.max(k0[0], s.i - step); i <= Math.min(k1[0], s.i + step); i++)
        for (let j = Math.max(k0[1], s.j - step); j <= Math.min(k1[1], s.j + step); j++) {
          const c = at(i, j)
          if (c.v >= 0 && better(c, best)) best = c
        }
    }
  }
  return best && { at: [best.i * grid + 0, best.j * grid + 0], radius: best.v + clearance }
}

describe('touchOffSpot', () => {
  it('the bucketed search over many holes answers as the plain scan (patterns P1)', () => {
    // a 100 × 60 face with 7 × 5 Ø 4 holes and a 50 × 3 slot: 36 loops besides the outer
    const holes: Region = {
      pieces: [
        ...Array.from({ length: 35 }, (_, k) => {
          const c = [15 + (k % 7) * 12, 8 + Math.floor(k / 7) * 11]
          return circleRegion(c as [number, number], 2).pieces[0]!
        }),
        rectangleAt(25, 55.5, 50, 3).pieces[0]!,
      ],
    }
    const patch = port.difference(rectangle(100, 60), holes).unwrap()
    const loops = regionLoops(patch)
    expect(loops.length).toBe(37)
    const index = spotIndex(port, patch, chainBounds(loops.flatMap((l) => l.elements))!)
    for (let x = -2; x <= 102; x += 1.3)
      for (let y = -2; y <= 62; y += 0.9) {
        const plain = port.contains(patch, [x, y]) ? port.distance(loops, [x, y])!.distance : -1
        expect(index([x, y])).toBeCloseTo(plain, 12)
      }
  })

  it('finds the very spot of the search that measures every point (DF1463)', () => {
    const random = (() => {
      let n = 7
      return () => (n = (n * 16807) % 2147483647) / 2147483647
    })()
    for (let k = 0; k < 40; k++) {
      const [w, h] = [40 + 260 * random(), 40 + 160 * random()]
      const cuts: Region = {
        pieces: Array.from({ length: 1 + Math.floor(random() * 60) }, () => {
          const [x, y] = [random() * w, random() * h]
          return random() < 0.5
            ? circleRegion([x, y], 1 + 6 * random()).pieces[0]!
            : rectangleAt(x, y, 4 + 20 * random(), 4 + 20 * random()).pieces[0]!
        }),
      }
      const patch = cuts.pieces.reduce(
        (left, piece) => port.difference(left, { pieces: [piece] }).unwrap(),
        rectangle(w, h),
      )
      const grid = k % 4 === 0 ? 1.27 : 1
      const clearance = 1 + 3 * random()
      const eroded = erodedPatch(port, patch, clearance)
      const want = eroded && everyPointMeasured(eroded, clearance, grid)
      const got = touchOffSpot(port, patch, clearance, grid)
      expect(got?.at).toEqual(want?.at)
      if (want !== undefined) expect(got!.radius).toBeCloseTo(want.radius, 9)
    }
  })

  it('does not measure the points that cannot win (DF1463)', () => {
    // a sheet of 1200 × 600 with 10 × 5 outlines: a coarse step of 30, seeds all over
    const cuts: Region = {
      pieces: Array.from(
        { length: 50 },
        (_, k) =>
          rectangleAt(60 + (k % 10) * 115, 60 + Math.floor(k / 10) * 115, 90, 90).pieces[0]!,
      ),
    }
    const patch = port.difference(rectangle(1200, 600), cuts).unwrap()
    let measured = 0
    const counting = Object.assign(Object.create(port) as typeof port, {
      contains: (r: Region, p: Vec2) => (measured++, port.contains(r, p)),
    })
    expect(touchOffSpot(counting, patch, 4, 1)).toBeDefined()
    // the lattice is 820 points; every point round the 64 best seeds would be up to 238 000
    expect(measured).toBeLessThan(12_000)
  })

  it('takes the middle of a rectangle on the grid, its distance to the boundary as radius', () => {
    const s = touchOffSpot(port, rectangle(100, 60), 4, 1)!
    expect(s.at).toEqual([50, 30])
    expect(s.radius).toBeCloseTo(30, 6)
  })

  it('rounds to the grid (inch machines: 1.27 mm)', () => {
    const s = touchOffSpot(port, rectangle(100, 60), 4, 1.27)!
    expect(s.at[0] / 1.27).toBeCloseTo(Math.round(s.at[0] / 1.27), 9)
    expect(Math.abs(s.at[1] - 30)).toBeLessThanOrEqual(1.27 / 2)
  })

  it('maps through a rotated frame: the spot is in the WCS', () => {
    // a setup turned 90°: WCS (x, y) = face (y, −x) shifted by the face length
    const frame = {
      toWcs: ([x, y]: readonly [number, number]) => [y, 100 - x] as [number, number],
      fromWcs: ([x, y]: readonly [number, number]) => [100 - y, x] as [number, number],
    }
    const s = touchOffSpot(port, rectangle(100, 60), 4, 1, frame)!
    expect(s.at).toEqual([30, 50])
  })

  it('finds nothing when the clearance swallows the patch', () => {
    expect(touchOffSpot(port, rectangle(6, 6), 4, 1)).toBeUndefined()
    expect(regionArea(rectangle(6, 6))).toBe(36)
  })
})

describe('spotFits', () => {
  it('accepts points of the eroded patch only', () => {
    expect(spotFits(port, rectangle(100, 60), 4, [10, 10])).toBe(true)
    expect(spotFits(port, rectangle(100, 60), 4, [2, 10])).toBe(false)
  })
})

// DF670: a touch plate lies across holes smaller than half of it
// Spec: docs/modes/z-reference.md#bridged-touch-off-df670
describe('bridgedPatch and solidShare (DF670)', () => {
  /** A 99 × 54 face with Ø `d` holes on a `pitch` grid starting at `pitch / 2`. */
  const drilled = (d: number, pitch: number): Region => {
    const holes: Region['pieces'][number][] = []
    for (let x = pitch / 2; x < 99; x += pitch)
      for (let y = pitch / 2; y < 54; y += pitch) holes.push(circleRegion([x, y], d / 2).pieces[0]!)
    return port.difference(rectangle(99, 54), { pieces: holes }).unwrap()
  }

  it('fills M5/M6 holes (Ø6) for a 25 mm plate, so its spot area comes back', () => {
    const patch = drilled(6, 9)
    // no spot clear of every hole for a Ø6 tool + 1 mm
    expect(touchOffSpot(port, patch, 4, 1)).toBeUndefined()
    const filled = bridgedPatch(patch, 12.5)!
    expect(filled.pieces).toHaveLength(1)
    expect(filled.pieces[0]!.holes).toHaveLength(0)
    expect(regionArea(filled)).toBeCloseTo(99 * 54, 3)
    // the plate's footprint at a cell corner rests mostly on material (1 − π·3² / 9²)
    const share = solidShare(port, patch, [54, 27], 12.5)
    expect(share).toBeGreaterThan(0.5)
    expect(share).toBeLessThan(0.9)
  })

  it('keeps a pocket larger than half the plate: nothing to bridge', () => {
    const patch = port.difference(rectangle(100, 60), rectangleAt(30, 20, 40, 20)).unwrap()
    expect(bridgedPatch(patch, 12.5)).toBeUndefined()
    // a small hole beside it is filled, the pocket stays
    const both = port.difference(patch, circleRegion([10, 10], 3)).unwrap()
    const filled = bridgedPatch(both, 12.5)!
    expect(filled.pieces[0]!.holes).toHaveLength(1)
    expect(regionArea(filled)).toBeCloseTo(6000 - 800, 3)
  })

  it('a solid face carries the whole plate; a spot over a hole less', () => {
    expect(solidShare(port, rectangle(100, 60), [50, 30], 10)).toBeCloseTo(1, 2)
    const holed = port.difference(rectangle(100, 60), circleRegion([50, 30], 5)).unwrap()
    expect(solidShare(port, holed, [50, 30], 10)).toBeCloseTo(0.75, 2)
  })
})

function circleRegion(c: [number, number], r: number): Region {
  return port
    .normalise([
      {
        elements: [
          { kind: 'arc', a: [c[0] + r, c[1]], b: [c[0] - r, c[1]], centre: c, ccw: true },
          { kind: 'arc', a: [c[0] - r, c[1]], b: [c[0] + r, c[1]], centre: c, ccw: true },
        ],
      },
    ])
    .unwrap()
}

function rectangleAt(x: number, y: number, w: number, h: number): Region {
  const r = rectangle(w, h)
  return {
    pieces: r.pieces.map((p) => ({
      outer: {
        elements: p.outer.elements.map((e) => ({
          ...e,
          a: [e.a[0] + x, e.a[1] + y] as [number, number],
          b: [e.b[0] + x, e.b[1] + y] as [number, number],
        })),
      },
      holes: [],
    })),
  } as Region
}

// DF952: an outline whose slot runs off the stock takes the stock's side there
// Spec: docs/modes/z-reference.md#cuts-from-the-sides-df952
describe('cuts from the sides', () => {
  const STOCK = { length: 100, width: 60, thickness: 20 }
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  /** A 6 (along the edge) × 8 pocket, 4 deep, centred `t` along the edge `at` of axis `axis`. */
  const pocket = (
    direction: (typeof DIRECTIONS)[number],
    axis: 0 | 1,
    at: number,
    t: number,
  ): OperationGeometry => ({
    id: 'pocket1',
    kind: 'pocket',
    direction,
    shape: {
      center: axis === 0 ? [at, t] : [t, at],
      contour: {
        kind: 'rectangle',
        length: axis === 0 ? 8 : 6,
        width: axis === 0 ? 6 : 8,
        cornerRadius: 0.5,
      },
    },
    depth: 4,
    floorRadius: 0,
    onZ: 0,
  })

  const pairs = DIRECTIONS.flatMap((cut) =>
    DIRECTIONS.filter((s) => s !== cut && s !== oppositeDirection(cut)).map((s) => [cut, s]),
  ) as [(typeof DIRECTIONS)[number], (typeof DIRECTIONS)[number]][]

  it.each(pairs)('a pocket in %s over the edge takes its strip of %s', (cut, side) => {
    const c = faceFrame(cut, STOCK)
    const s = faceFrame(side, STOCK)
    const size = localStock(cut, STOCK)
    const axis = dot(s.n, c.u) !== 0 ? 0 : 1
    const up = dot(s.n, axis === 0 ? c.u : c.v) > 0
    const edge = up ? (axis === 0 ? size.length : size.width) : 0
    const along = axis === 0 ? size.width : size.length
    const patches = new FlatPatches(STOCK, port, DIRECTIONS)
    const whole = regionArea(patches.stockFace(side)!.patch)
    patches.apply(pocket(cut, axis, edge, 5), false)
    const left = patches.stockFace(side)!
    expect(left.takenBy).toEqual(['pocket1'])
    expect(whole - regionArea(left.patch)).toBeCloseTo(6 * 4, 6)
    // where it lies: 2 below the cut's face at its middle; nothing gone at the other end
    const seen = (t: number): Vec2 => {
      const p = toPartFrame(c, axis === 0 ? [edge, t, -2] : [t, edge, -2])
      const d: Vec3 = [p[0] - s.origin[0], p[1] - s.origin[1], p[2] - s.origin[2]]
      return [dot(d, s.u), dot(d, s.v)]
    }
    expect(port.contains(left.patch, seen(5))).toBe(false)
    expect(port.contains(left.patch, seen(along - 5))).toBe(true)
    // the other three sides of the pocket's face are whole
    const others = DIRECTIONS.filter((d) => ![cut, side, oppositeDirection(cut)].includes(d))
    for (const d of others) expect(patches.stockFace(d)!.takenBy).toEqual([])
  })

  it('a cut up to the side takes it, one that leaves a wall does not', () => {
    const patches = new FlatPatches(STOCK, port, DIRECTIONS)
    patches.apply(pocket('+z', 0, 4, 30), false)
    expect(patches.stockFace('-x')!.takenBy).toEqual(['pocket1'])
    const short = new FlatPatches(STOCK, port, DIRECTIONS)
    short.apply(pocket('+z', 0, 4.1, 30), false)
    expect(short.stockFace('-x')!.takenBy).toEqual([])
  })
})
