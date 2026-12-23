// DF1292: tabs whose ends lie on or near the joints, corners, arcs and reliefs of an outline made
// of short lines and arcs. Every place evaluates (no `airSurface`), and the tabs leave exactly the
// bands of `generalTabBands`: the volume is checked against the 2D areas, not only the labels.
// Doc: docs/architecture/shapes.md#tab-labels-near-corners-df1292
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { chainLength } from './2d/measure'
import { arc, elementLength, line, regionArea, type Element, type Loop } from './2d/model'
import { numberRegion } from './2d/place'
import { nodeRegion2d } from './2d/testing/node-wasm'
import { evaluatePart } from './evaluate'
import { loadManifold } from './manifold'
import type { OperationGeometry, Shape, StockGeometry, Vec2 } from './model'
import { relieveShape } from './relief'
import type { SolidKernel } from './solid-port'
import { generalTabBands } from './tab-bands'

type Profile = Extract<OperationGeometry, { kind: 'profile' }>
/** A corner of an outline and its fillet radius. */
type Corner = readonly [x: number, y: number, r?: number]

const port = nodeRegion2d()
let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const STOCK: StockGeometry = { length: 60, width: 60, thickness: 6 }
const SLOT = 3.6
const WIDTH = 4
const THICKNESS = 1.5
/** A band goes this far past the slot on the side away from the part (`OVERSHOOT`). */
const OVER = 1

/** The outline through `corners` (counter-clockwise), each rounded by its own radius. */
function outline(corners: readonly Corner[], turn = 0): Loop {
  const at = ([x, y]: Vec2): Vec2 => {
    const [c, s, u, v] = [Math.cos(turn), Math.sin(turn), x - 30, y - 30]
    return [30 + u * c - v * s, 30 + u * s + v * c]
  }
  const n = corners.length
  const ends = corners.map(([x, y, r = 0], i) => {
    const unit = ([a, b]: Corner): Vec2 => {
      const l = Math.hypot(a - x, b - y)
      return [(a - x) / l, (b - y) / l]
    }
    const [u, w] = [unit(corners[(i + n - 1) % n]!), unit(corners[(i + 1) % n]!)]
    const half = Math.acos(u[0] * w[0] + u[1] * w[1]) / 2
    const t = r / Math.tan(half)
    const [mx, my] = [u[0] + w[0], u[1] + w[1]]
    const h = r / Math.sin(half) / (Math.hypot(mx, my) || 1)
    return {
      from: at([x + u[0] * t, y + u[1] * t]),
      to: at([x + w[0] * t, y + w[1] * t]),
      ...(r > 0 && { centre: at([x + mx * h, y + my * h]) }),
      ccw: u[0] * w[1] - u[1] * w[0] < 0,
    }
  })
  const elements = ends.flatMap((e, i): Element[] => [
    ...(e.centre === undefined ? [] : [arc(e.from, e.to, e.centre, e.ccw)]),
    line(e.to, ends[(i + 1) % n]!.from),
  ])
  // from its start point, as an operation numbers it
  return numberRegion({ pieces: [{ outer: { elements }, holes: [] }] }).pieces[0]!.outer
}

/** An oval of short arcs of changing radius, as a curve fitted by an importer. */
function fitted(n: number): Loop {
  const p = (t: number): Vec2 => [30 + 24 * Math.cos(t), 30 + 15 * Math.sin(t)]
  const elements = Array.from({ length: n }, (_, i): Element => {
    const [t0, t1] = [(i * 2 * Math.PI) / n, ((i + 1) * 2 * Math.PI) / n]
    const [a, m, b] = [p(t0), p((t0 + t1) / 2), p(i === n - 1 ? 0 : t1)]
    const [bx, by, mx, my] = [b[0] - a[0], b[1] - a[1], m[0] - a[0], m[1] - a[1]]
    const d = 2 * (mx * by - my * bx)
    const [mm, bb] = [mx * mx + my * my, bx * bx + by * by]
    const c: Vec2 = [a[0] + (by * mm - my * bb) / d, a[1] + (mx * bb - bx * mm) / d]
    return arc(a, b, c, true)
  })
  return numberRegion({ pieces: [{ outer: { elements }, holes: [] }] }).pieces[0]!.outer
}

const star: Corner[] = Array.from({ length: 10 }, (_, i) => {
  const r = i % 2 === 0 ? 24 : 11
  return [30 + r * Math.cos((i * Math.PI) / 5), 30 + r * Math.sin((i * Math.PI) / 5)]
})

/** A shallow notch: sharp corners, a 0.2 mm step and fillets under the slot's width. */
const NOTCH: Corner[] = [
  [10, 10],
  [50, 10],
  [50, 50],
  [10, 50],
  [10, 42],
  [12, 42, 1.8],
  [12, 20, 1.8],
  [10, 20],
]

const OUTLINES: Record<string, Loop> = {
  'a shallow notch with small fillets, turned': outline(NOTCH, 0.3),
  // 0.2 mm, and as high as the slot is wide
  'small steps': outline([
    [10, 10],
    [50, 10],
    [50, 30],
    [49.8, 30],
    [49.8, 34],
    [46.2, 34],
    [46.2, 50],
    [10, 50],
  ]),
  'an L with fillets of all sizes, turned': outline(
    [
      [10, 10, 3],
      [50, 10, 0.5],
      [50, 22, 1],
      [22, 22, 1.8],
      [22, 50, 6],
      [10, 50, 0.3],
    ],
    0.3,
  ),
  'a star of acute corners': outline(star),
  'fitted arcs': fitted(9),
}

const profile = (shape: Shape, side: Profile['side'], positions: readonly number[]): Profile => ({
  kind: 'profile',
  id: 'profile1',
  shape,
  side,
  slotWidth: SLOT,
  tabs: { count: 0, width: WIDTH, thickness: THICKNESS, positions },
})
const shapeOf = (outer: Loop): Shape => ({
  center: [0, 0],
  contour: { kind: 'region', region: { pieces: [{ outer, holes: [] }] } },
})
const evaluate = (op: Profile) =>
  kernel.withSolids((s) => evaluatePart({ stock: STOCK, operations: [op] }, s, undefined, port))

const said = (e: ReturnType<typeof evaluate>) => (e.isErr() ? e.unwrapErr().message : 'ok')

/** Tab centres with an end on every joint of the loop and a little off it. */
function atJoints(loop: Loop, offs: readonly number[]): number[] {
  const length = chainLength(loop)
  const out: number[] = []
  let s = 0
  for (const e of loop.elements) {
    for (const end of [-WIDTH / 2, WIDTH / 2])
      for (const off of offs) out.push((s + end + off + length) % length)
    s += elementLength(e)
  }
  return out
}

/** The positions in groups of one evaluation each: tabs far enough apart not to meet. */
function groups(positions: readonly number[], length: number): number[][] {
  const apart = WIDTH + 2 * (SLOT + OVER)
  const out: number[][] = []
  for (const p of positions) {
    const free = out.find((g) =>
      g.every((q) => Math.min(Math.abs(p - q), length - Math.abs(p - q)) >= apart),
    )
    if (free === undefined) out.push([p])
    else free.push(p)
  }
  return out
}

const OFFS = [0, 1e-5, 0.05, 0.6, -0.05]

describe('tabs at the joints of an outline', () => {
  describe.each(Object.entries(OUTLINES))('%s', (_, loop) => {
    it.each(['outside', 'inside', 'on'] as const)('%s', (side) => {
      const shape = shapeOf(loop)
      const region = { pieces: [{ outer: loop, holes: [] }] }
      const bare = expectOk(evaluate(profile(shape, side, []))).volume
      const [lo, hi] = {
        outside: [-SLOT, 0],
        inside: [0, SLOT],
        on: [-SLOT / 2, SLOT / 2],
      }[side] as [number, number]
      const offset = (d: number) => (d === 0 ? region : expectOk(port.offset(region, d)))
      const slot = expectOk(port.difference(offset(lo), offset(hi)))
      /** What the tabs leave of the slot: their bands joined, two may meet across a corner. */
      const areaOf = (at: readonly number[]): number => {
        const [l, h] = [side === 'inside' ? 1e-3 : OVER, side === 'outside' ? 1e-3 : OVER]
        const bands = generalTabBands(loop, at, WIDTH, lo - l, hi + h).flat()
        const joined = expectOk(port.normalise(bands.map((b) => b.loop)))
        return regionArea(expectOk(port.intersect(joined, slot)))
      }
      for (const g of groups(atJoints(loop, OFFS), chainLength(loop))) {
        const e = evaluate(profile(shape, side, g))
        expect(said(e), `${side} at ${g.join(', ')}`).toBe('ok')
        const tabs = areaOf(g) * THICKNESS
        // the chords of arcs, 0.01 mm off at most
        expect(
          Math.abs(expectOk(e).volume - bare - tabs),
          `${side} at ${g.join(', ')}`,
        ).toBeLessThan(0.12 * g.length)
      }
    })
  })

  it.each([
    ['outside', 'dogbone'],
    ['outside', 'tbone'],
    ['inside', 'dogbone'],
    ['inside', 'tbone'],
  ] as const)('%s, with %s reliefs', (side, kind) => {
    const loop = outline(NOTCH.map(([x, y]) => [x, y]))
    const { shape, relief } = expectOk(
      relieveShape(
        shapeOf(loop),
        'profile',
        side === 'outside' ? -1 : 1,
        { kind, wall: 'longer', clearance: 0.05, toolRadius: 1.5 },
        () => Ok(port),
      ),
    )
    expect(relief.corners.length).toBeGreaterThan(0)
    for (const g of groups(atJoints(loop, OFFS), chainLength(loop))) {
      const e = evaluate({ ...profile(shape, side, g), relief })
      expect(said(e), `${side} at ${g.join(', ')}`).toBe('ok')
    }
  })
})
