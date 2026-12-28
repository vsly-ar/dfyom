// What a Line's grooves take off a level surface (DF1620): never less than the tool sweeps there,
// and a free place that a tool could touch off on stays.
// Spec: docs/modes/z-reference.md#grooves-df1620
import { describe, expect, it } from 'vitest'
import { chainBounds, line, regionArea, regionLoops, type Region } from './2d/model'
import { regionContains } from './2d/measure'
import { nodeRegion2d } from './2d/testing/node-wasm'
import { FlatPatches, standing } from './flat-patch'
import { grooveBand, stampedBand, widestGroove, type Stretch } from './groove-band'
import type { LineCutter, LineGeometry, OperationGeometry, Shape, Vec2 } from './model'

const port = nodeRegion2d()
const STOCK = { length: 100, width: 60, thickness: 10 }
const V90: LineCutter = { kind: 'vBit', diameter: 6, angle: 90, tipDiameter: 0 }
const BALL: LineCutter = { kind: 'ball', diameter: 6 } as LineCutter
const FLAT: LineCutter = { kind: 'flat', diameter: 3 }

const segment = (a: Vec2, b: Vec2): Shape => ({
  center: [0, 0],
  contour: { kind: 'path', path: { elements: [line(a, b)] } },
})
const groove = (
  paths: Shape[],
  depth: number | [number, number],
  cutter: LineCutter,
  more: Partial<LineGeometry> = {},
): LineGeometry => ({
  ...{ kind: 'line', id: 'line1', onZ: 0, paths, cutter },
  depth:
    typeof depth === 'number' ? { start: depth, end: depth } : { start: depth[0], end: depth[1] },
  ...more,
})
const across = segment([20, 30], [80, 30])
const width = (r: Region): number => {
  const b = chainBounds(regionLoops(r).flatMap((l) => l.elements))!
  return b.max[1] - b.min[1]
}
/** Distance from `p` to the stretch's centre line, less its half width. */
const clear = (p: Vec2, { a, b, r }: Stretch): number => {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
  const l2 = d[0] ** 2 + d[1] ** 2
  const t = l2 === 0 ? 0 : ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2
  const u = Math.max(0, Math.min(1, t))
  return Math.hypot(p[0] - a[0] - u * d[0], p[1] - a[1] - u * d[1]) - r
}

describe('the band of a groove', () => {
  it('is as wide as the tool is at the surface', () => {
    expect(width(grooveBand(groove([across], 1, V90), 0, port))).toBeCloseTo(2, 3)
    expect(width(grooveBand(groove([across], 1, BALL), 0, port))).toBeCloseTo(2 * Math.sqrt(5), 3)
    expect(width(grooveBand(groove([across], 1, FLAT), 0, port))).toBeCloseTo(3, 3)
    expect(widestGroove(groove([across], 1, V90), 0)).toBeCloseTo(2, 6)
  })

  it('narrows on a floor below the face, and is nothing under its bottom', () => {
    expect(width(grooveBand(groove([across], 2, V90), -1.5, port))).toBeCloseTo(1, 3)
    expect(grooveBand(groove([across], 2, V90), -3, port).pieces).toEqual([])
  })

  it('follows a depth that changes along the line', () => {
    const band = grooveBand(groove([across], [0.5, 2.5], V90), 0, port)
    expect(regionContains(band, [79, 32.2])).toBe(true)
    expect(regionContains(band, [22, 32.2])).toBe(false)
    expect(regionContains(band, [22, 30.4])).toBe(true)
  })

  it('stamped on cells: all of the stretches, and no more than about a cell round them', () => {
    let seed = 7
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    for (let round = 0; round < 6; round++) {
      const stretches = Array.from({ length: 4 + round * 12 }, (): Stretch => {
        const a: Vec2 = [next() * 60, next() * 40]
        return { a, b: [a[0] + next() * 20 - 10, a[1] + next() * 20 - 10], r: 0.1 + next() }
      })
      const band = stampedBand(stretches)
      for (let i = 0; i < 1500; i++) {
        const p: Vec2 = [next() * 64 - 2, next() * 44 - 2]
        const gap = Math.min(...stretches.map((s) => clear(p, s)))
        if (gap <= 0) expect(regionContains(band, p), `${p.join()} is cut`).toBe(true)
        // room for a tool of any size: a clear disc of 2 mm and more
        if (gap >= 2) expect(regionContains(band, p), `${p.join()} is free`).toBe(false)
      }
      // a region of the library: loops that never cross
      const again = port.normalise(regionLoops(band)).unwrapOr({ pieces: [] })
      expect(regionArea(again)).toBeCloseTo(regionArea(band), 3)
    }
  })
})

describe('the flat patches', () => {
  const dense = Array.from({ length: 40 }, (_, i) => segment([0, i * 1.5], [100, i * 1.5]))
  const top = (ops: readonly OperationGeometry[]) => {
    const p = new FlatPatches(STOCK, port, ['+z', '-z'])
    for (const op of ops) p.apply(op, true)
    return { p, face: p.of('+z').find((s) => s.owner === undefined) }
  }

  it('lose the groove, the face stands', () => {
    const { p, face } = top([groove([across], 1, V90)])
    expect(regionContains(face!.patch, [50, 30])).toBe(false)
    expect(regionArea(standing(face!))).toBeCloseTo(6000, 3)
    expect(face!.spoiled?.widest).toBeCloseTo(2, 6)
    expect(p.stockFace('+z')).toMatchObject({ takenBy: [] })
    expect(regionArea(p.stockFace('+z')!.patch)).toBeCloseTo(6000, 3)
  })

  it('a face with lines all over still counts as there', () => {
    const { p, face } = top([groove(dense, 0.6, V90)])
    expect(regionArea(face!.patch)).toBeLessThan(100)
    expect(regionArea(p.stockFace('+z')!.patch)).toBeCloseTo(6000, 3)
  })

  it('a through line opens both faces', () => {
    const { p } = top([groove([across], 10, FLAT, { through: true })])
    for (const d of ['+z', '-z'] as const)
      expect(regionContains(p.of(d)[0]!.patch, [50, 30]), d).toBe(false)
  })

  it('a floor cut after the groove has the groove where it is deeper', () => {
    const facing: OperationGeometry = { kind: 'facing', id: 'f', depth: 0.5 }
    const { p } = top([groove([across], 2, V90), facing])
    const floor = p.of('+z').find((s) => s.owner === 'f')!
    expect(regionContains(floor.patch, [50, 31.4])).toBe(false)
    expect(regionContains(floor.patch, [50, 31.7])).toBe(true)
  })

  it('a sloped pocket takes each surface where it goes below it', () => {
    // from 0.5 deep at the left to 4.5 at the right over 40 mm
    const pocket = {
      ...{ kind: 'pocket', id: 'p', onZ: 0, depth: 0.5, floorRadius: 0 },
      shape: {
        center: [50, 30],
        contour: { kind: 'rectangle', length: 40, width: 20, cornerRadius: 0 },
      },
      slope: { gradient: [-0.1, 0], z0: 2.5 },
    } as unknown as OperationGeometry
    const facing: OperationGeometry = { kind: 'facing', id: 'f', depth: 2 }
    const { p } = top([facing, pocket])
    const floor = p.of('+z').find((s) => s.owner === 'f')!
    expect(regionContains(floor.patch, [40, 30])).toBe(true)
    expect(regionContains(floor.patch, [50, 30])).toBe(false)
  })
})
