// The walls around a chamfer, read from the cuts before it (hardening DF679).
// Spec: docs/modes/hole-slots-and-round-corners.md#the-walls-around-a-chamfer-df679
import { describe, expect, it } from 'vitest'
import { chamferWalls, type SlotOf } from './chamfer-walls'
import { nodeRegion2d } from './2d/testing/node-wasm'
import type { OperationGeometry, OperationPlane, Shape } from './model'
import { profileLoops } from './outline'

type Chamfer = Extract<OperationGeometry, { kind: 'chamfer' }>
const stock = { length: 100, width: 60, thickness: 20 }

const rect = (
  center: readonly [number, number],
  length: number,
  width: number,
  cornerRadius = 0,
): Shape => ({ center, contour: { kind: 'rectangle', length, width, cornerRadius } })
const disc = (center: readonly [number, number], radius: number): Shape => ({
  center,
  contour: { kind: 'circle', radius },
})
const pocket = (id: string, shape: Shape, depth: number, over: object = {}): OperationGeometry =>
  ({ kind: 'pocket', id, onZ: 0, shape, depth, floorRadius: 0, ...over }) as OperationGeometry
/** A round chamfer on a Ø10 hole at (50, 30), 4 below the stock's top. */
const round = (over: object = {}): Chamfer =>
  ({
    kind: 'chamfer',
    id: 'cs',
    onZ: -4,
    center: [50, 30],
    edgeOf: 'hole',
    edgeDiameter: 10,
    diameter: 12,
    angle: 90,
    ...over,
  }) as Chamfer
const loop = (shape: Shape, side: 'inside' | 'outside', over: object = {}): Chamfer =>
  ({
    kind: 'chamfer',
    id: 'cs',
    onZ: -4,
    edgeOf: 'edge',
    edge: { shape, side },
    width: 1,
    angle: 90,
    ...over,
  }) as Chamfer
const walls = (op: Chamfer, ...built: OperationGeometry[]) => chamferWalls(op, built, stock).edge
const near = (x: number) => expect.closeTo(x, 6) as number

describe('chamferWalls', () => {
  it('a round recess: the difference of the radii, off its centre less that', () => {
    expect(walls(round(), pocket('a', disc([50, 30], 8), 4))).toEqual([
      { clearance: near(3), height: 4 },
    ])
    expect(walls(round(), pocket('a', disc([51, 30], 8), 4))).toEqual([
      { clearance: near(2), height: 4 },
    ])
  })

  it('none on the stock face, under a whole facing at its floor, or in no other cut', () => {
    expect(walls(round({ onZ: 0 }), pocket('a', disc([50, 30], 8), 4))).toEqual([])
    const facing = { kind: 'facing', id: 'f', depth: 4 } as OperationGeometry
    expect(walls(round(), facing)).toEqual([])
    expect(walls(round(), pocket('hole', disc([50, 30], 5), 9))).toEqual([])
    // the facing takes the recess's top off
    const one = { kind: 'facing', id: 'f', depth: 1 } as OperationGeometry
    expect(walls(round(), one, pocket('a', disc([50, 30], 8), 4))).toEqual([
      { clearance: near(3), height: 3 },
    ])
  })

  it('a nested recess: each wall up to its top; a higher wall no farther hides a lower one', () => {
    const outer = pocket('a', rect([50, 30], 30, 18), 3)
    expect(walls(round(), outer, pocket('b', disc([50, 30], 7), 1, { onZ: -3 }))).toEqual([
      { clearance: near(2), height: 1 },
      { clearance: near(4), height: 4 },
    ])
    expect(walls(round(), outer, pocket('b', rect([50, 30], 30, 18), 1, { onZ: -3 }))).toEqual([
      { clearance: near(4), height: 4 },
    ])
  })

  it('a wall another cut took counts only where it still stands', () => {
    const a = pocket('a', rect([50, 30], 20, 14), 4)
    expect(walls(round(), a)[0]).toEqual({ clearance: near(2), height: 4 })
    // a deeper band along y takes both near walls between x = 35 and 65
    const band = pocket('b', rect([50, 30], 30, 40), 6)
    expect(walls(round(), a, band)[0]).toEqual({ clearance: near(10), height: 4 })
    // one that stops 1.5 above the face leaves them that high
    const high = pocket('b', rect([50, 30], 30, 40), 2.5)
    expect(walls(round(), a, high)).toEqual([
      { clearance: near(2), height: near(1.5) },
      { clearance: near(10), height: 4 },
    ])
    // a roughing takes nothing to its own outline
    expect(walls(round(), a, { ...band, roughing: true } as OperationGeometry)).toEqual([
      { clearance: near(2), height: 4 },
    ])
  })

  it('an open side has no wall; a wall of another face is not seen', () => {
    const open = pocket('a', rect([50, 10], 120, 54), 4)
    expect(walls(round(), open)).toEqual([{ clearance: near(2), height: 4 }])
    expect(walls(round({ center: [50, 10] }), open)).toEqual([{ clearance: near(22), height: 4 }])
    expect(walls(round(), pocket('a', disc([50, 30], 8), 4, { direction: '-z' }))).toEqual([])
  })

  it('the floor fillet comes with its wall', () => {
    expect(walls(round(), pocket('a', disc([50, 30], 8), 4, { floorRadius: 1 }))).toEqual([
      { clearance: near(3), height: 4, fillet: { radius: 1, from: 0 } },
    ])
  })

  it('chosen sides only, and an outside edge with the walls on both its sides', () => {
    const recess = pocket('a', rect([50, 30], 40, 30), 4)
    const shape = rect([50, 34], 20, 14)
    expect(walls(loop(shape, 'inside'), recess)[0]?.clearance).toBeCloseTo(4, 6)
    const front = loop(shape, 'inside')
    const sides = { ...front, edge: { shape, side: 'inside', sides: { sides: [0], count: 4 } } }
    expect(walls(sides as Chamfer, recess)[0]?.clearance).toBeGreaterThan(4.5)
    // the boss's own side has no wall; the recess's lies across the air
    expect(walls(loop(shape, 'outside'), recess)).toEqual([
      { clearance: near(4), height: 4, across: true },
    ])
  })

  it('on a user plane: up through the stock over it, none where it has left the stock', () => {
    const c = Math.SQRT1_2
    // a 45° plane through the stock's front top edge (hinge along x), z up out of it
    const plane: OperationPlane = {
      id: 'p',
      frame: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, c, -c], n: [0, c, c] },
    }
    const at = (v: number) =>
      walls(
        round({ plane, center: [50, v], onZ: -2 }),
        pocket('a', rect([50, v], 40, 16), 2, { plane }),
      )
    expect(at(12)).toEqual([{ clearance: near(3) }])
    // the plane goes out through the stock's back: nothing stands over it there
    expect(at(80)).toEqual([])
  })
})

// DF709
describe('an edge that is not one level closed loop', () => {
  const run = (op: Chamfer, built: OperationGeometry[], cut?: (id: string) => boolean) =>
    chamferWalls(op, built, stock, cut).edge
  const oneSide = (shape: Shape, count: number, side: 'inside' | 'outside' = 'inside') =>
    loop(shape, side, { edge: { shape, side, sides: { sides: [0], count } } })

  it("a plan's order: what a later cut leaves over the edge is a wall on it", () => {
    // two pockets share the hole's recess; one of them is made after the chamfer
    const left = pocket('a', rect([45, 30], 30, 30), 4)
    const right = pocket('b', rect([60, 30], 20, 30), 4)
    expect(run(round(), [left, right])).toEqual([{ clearance: near(10), height: 4 }])
    const hole = round({ center: [58, 30] })
    expect(run(hole, [left, right], (id) => id !== 'b')[0]).toEqual({
      clearance: 0,
      height: 4,
    })
    // an edge that only the later cut opens
    expect(run(round({ center: [66, 30] }), [left, right], (id) => id !== 'b')).toEqual([
      { clearance: 0, height: 4 },
    ])
    // the edge's own cut is always made
    const own = pocket('hole', disc([50, 30], 5), 9)
    expect(run(round(), [left, right, own], (id) => id !== 'hole')).toEqual(
      run(round(), [left, right, own]),
    )
  })

  it('an edge across a step: the step is a wall at the end of the lower part', () => {
    const shape = rect([50, 30], 20, 20)
    const line = (z: number, x0: number, x1: number, y: number) =>
      Array.from({ length: 21 }, (_, i) => [x0 + ((x1 - x0) * i) / 20, y, z] as const)
    const op = loop(shape, 'inside', {
      onZ: 0,
      edge: {
        shape,
        side: 'inside',
        top: { chains: [line(0, 40, 49.99, 20), line(-4, 50.01, 60, 20)] },
      },
    })
    const step = { kind: 'facing', id: 'f', depth: 4, region: rect([75, 30], 50, 62) }
    const found = run(op, [step as OperationGeometry])
    expect(found[0]!.clearance).toBeLessThan(0.02)
    expect(found[0]!.height).toBeCloseTo(4, 6)
  })

  it('on a slope the edge is read at its lowest, and the slope beside it is no wall', () => {
    // a slope that starts at the top's height: 0 at v = 0, 0.2 per mm beyond; its wall at u = 20
    const z = (v: number) => -0.2 * v
    const slope = { gradient: [0, -0.2], z0: 0 }
    const shape = rect([50, 30], 40, 20)
    const ring: [number, number][] = []
    for (let i = 0; i <= 40; i++) ring.push([30 + i, 20])
    for (let i = 0; i <= 20; i++) ring.push([70, 20 + i])
    for (let i = 0; i <= 40; i++) ring.push([70 - i, 40])
    for (let i = 0; i <= 20; i++) ring.push([30, 40 - i])
    const op = loop(shape, 'inside', {
      onZ: z(20),
      edge: { shape, side: 'inside', top: { chains: [ring.map(([u, v]) => [u, v, z(v)])] } },
    })
    const band = { kind: 'facing', id: 'f', depth: 0, region: rect([61, 30], 82, 62), slope }
    const found = run(op, [band as unknown as OperationGeometry])
    expect(found.length).toBeGreaterThan(0)
    expect(Math.min(...found.map((w) => w.clearance))).toBeCloseTo(10, 6)
    // the band's wall from the edge's lowest point up
    expect(Math.max(...found.map((w) => w.height!))).toBeCloseTo(8, 6)
  })

  it('single sides: what lies beside and ahead of the ramp, each with its place on it', () => {
    const shape = rect([50, 30], 24, 20, 2)
    const outer = pocket('a', rect([50, 30], 30, 40), 4)
    const found = run(oneSide(shape, 8), [outer])
    const ramps = found.filter((w) => w.ramp !== undefined)
    expect(ramps.some((w) => w.ahead === undefined)).toBe(true)
    expect(ramps.some((w) => w.ahead !== undefined)).toBe(true)
    // a quarter turn round the corner, then straight beside the wall 3 off
    const straight = ramps.find((w) => w.ahead === undefined && Math.abs(w.clearance - 3) < 1e-6)!
    expect(straight.ramp!.along).toBeGreaterThan(2)
    expect(straight.ramp!.turn).toBeGreaterThan(1)
  })

  it('a run-out past a convex corner: the walls ahead, by how far the tool runs on', () => {
    const shape = rect([50, 30], 20, 10)
    const outer = pocket('a', rect([50, 30], 40, 40), 4)
    const ahead = run(oneSide(shape, 4, 'outside'), [outer]).filter((w) => w.ahead?.runOut === true)
    expect(ahead.some((w) => Math.abs(w.ahead!.along - 10) < 1e-6)).toBe(true)
  })

  // the user's plate: the faced band ends at the wall the cut-off leaves, 0.2 above stands beyond it
  it("a groove's own cut is air: no wall on its kept side, the stock across it is one", () => {
    const groove = (over: object = {}): Chamfer =>
      ({
        kind: 'chamfer',
        id: 'cs',
        onZ: -0.2,
        edgeOf: 'line1',
        wall: {
          elements: [{ kind: 'line', a: [0, 25], b: [100, 25] }],
          halfWidth: 3,
          side: 'right',
          ...over,
        },
        width: 1,
        angle: 90,
      }) as Chamfer
    const band = {
      kind: 'facing',
      id: 'f',
      depth: 0.2,
      region: rect([50, 10.5], 102, 23),
    } as OperationGeometry
    expect(run(groove(), [band])).toEqual([{ clearance: near(6), height: 0.2, across: true }])
    // closed round an island: the groove from 18 to 24 and from 36 to 42, both its walls known
    const ring = {
      closed: true,
      elements: [
        [
          [40, 20],
          [60, 20],
        ],
        [
          [60, 20],
          [60, 40],
        ],
        [
          [60, 40],
          [40, 40],
        ],
        [
          [40, 40],
          [40, 20],
        ],
      ].map(([a, b]) => ({ kind: 'line', a, b })),
      side: 'right',
    }
    const around = pocket('a', rect([50, 30], 34, 34), 0.2)
    const outer = run(groove(ring), [around])
    // from its outer wall (17 to 63) to the pocket's, 4 more each way; the island is taken down
    expect(outer).toEqual([{ clearance: near(4), height: 0.2 }])
  })
})

describe('the slots of profiles (DF1128)', () => {
  const port = nodeRegion2d()
  const slots: SlotOf = (o) => {
    const { region } = profileLoops(o)
    const grown = port.offset(region, o.side === 'outside' ? -o.slotWidth : o.slotWidth).unwrap()
    return o.side === 'outside'
      ? port.difference(grown, region).unwrap()
      : port.difference(region, grown).unwrap()
  }
  const profile = (id: string, shape: Shape, over: object = {}): OperationGeometry =>
    ({
      kind: 'profile',
      id,
      shape,
      side: 'outside',
      slotWidth: 6,
      tabs: { count: 0, width: 4, thickness: 2 },
      ...over,
    }) as OperationGeometry
  const part = rect([50, 30], 40, 20)
  const edge = loop(part, 'outside')
  // faced 4 deep up to 1 mm beyond the part
  const faced = pocket('face', rect([50, 30], 42, 22), 4)
  const run = (over: object = {}, cut?: (id: string) => boolean, op: Chamfer = edge) =>
    chamferWalls(op, [faced, profile('edge', part, over)], stock, cut, slots).edge

  it("the edge's own slot takes the wall beside it, up to its far side", () => {
    expect(run()).toEqual([{ clearance: near(6), height: 4, across: true }])
  })

  it('a slot that the plan does not cut before the chamfer takes nothing', () => {
    const strip = [{ clearance: near(1), height: 4, across: true }]
    expect(run({}, (id) => id !== 'edge')).toEqual(strip)
    expect(run({ roughing: true })).toEqual(strip)
    expect(chamferWalls(edge, [faced, profile('edge', part)], stock).edge).toEqual(strip)
    expect(
      chamferWalls(edge, [faced, profile('edge', part)], stock, undefined, () => undefined).edge,
    ).toEqual(strip)
  })

  it('a blind slot, a skin and tabs: air only down to where all of the slot is cut', () => {
    const at = (over: object) => run(over).map((w) => [w.clearance, w.height])
    expect(at({ depth: 5 })).toEqual([[near(6), 4]])
    // 2 mm of the strip are left above the edge
    expect(at({ depth: 2 })).toEqual([
      [near(1), 2],
      [near(6), 4],
    ])
    expect(at({ tabs: { count: 4, width: 4, thickness: 2 } })).toEqual([[near(6), 4]])
    expect(at({ tabs: { count: 4, width: 4, thickness: 18 } })).toEqual([
      [near(1), 2],
      [near(6), 4],
    ])
    expect(at({ tabs: { count: 0, positions: [3], width: 4, thickness: 18 } })).toEqual([
      [near(1), 2],
      [near(6), 4],
    ])
  })

  it("another profile's slot counts like the edge's own, on the same face only", () => {
    // a pocket's rim 1 mm inside the part: the strip beyond the faced region is 2 mm from it
    const rim = loop(rect([50, 30], 38, 18), 'inside')
    const own = pocket('edge', rect([50, 30], 38, 18), 9)
    const beside = (over: object = {}, cut?: (id: string) => boolean) =>
      chamferWalls(rim, [faced, own, profile('p', part, over)], stock, cut, slots).edge
    expect(beside()).toEqual([{ clearance: near(7), height: 4 }])
    const strip = [{ clearance: near(2), height: 4 }]
    expect(beside({}, (id) => id !== 'p')).toEqual(strip)
    expect(beside({ direction: '-z' })).toEqual(strip)
  })

  it('an inside profile leaves its slug: its own slot never counts', () => {
    const opening = loop(part, 'inside')
    const own = profile('edge', part, { side: 'inside', slotWidth: 3 })
    expect(chamferWalls(opening, [faced, own], stock, undefined, slots).edge).toEqual([
      { clearance: near(1), height: 4 },
    ])
  })
})
