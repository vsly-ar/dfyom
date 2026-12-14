// The walls around a chamfer, read from the cuts before it (hardening DF679).
// Spec: docs/modes/hole-slots-and-round-corners.md#the-walls-around-a-chamfer-df679
import { describe, expect, it } from 'vitest'
import { chamferWalls } from './chamfer-walls'
import type { OperationGeometry, OperationPlane, Shape } from './model'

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
