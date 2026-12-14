// The lift of a fillet's tool on a sloped face (DF714) against cases worked out by hand, and the
// walls ahead of a run that stops at an inside corner.
// Spec: docs/modes/edge-chamfers.md#a-fillet-on-a-slope-df714
import { describe, expect, it } from 'vitest'
import type { ChamferRecess, FilletRay } from './chamfer-recess'
import { FILLET_LIFT, filletHit, filletLift, type FilletTool } from './fillet-tool'

const FAR = 1e6
const ballMill = (diameter: number): FilletTool => ({ diameter, shape: 'ball' })
const mill = (diameter: number, tipDiameter: number): FilletTool => ({
  diameter,
  tipDiameter,
  shape: 'rounding',
})
const flat = (diameter: number): FilletTool => ({ diameter, shape: 'flat' })

/**
 * An edge along y at x = 0, the material at x > 0, its face rising `alongEdge` per mm of y and
 * `across` per mm of x.
 */
function edge(alongEdge: number, across: number, over: Partial<FilletRay> = {}): FilletRay[] {
  return Array.from({ length: 161 }, (_, i) => {
    const y = -20 + i * 0.25
    const face = alongEdge * y
    return {
      at: [0, y],
      into: [1, 0],
      edge: face,
      up: 0,
      room: 16,
      from: 0,
      to: 16,
      face,
      rise: across,
      steep: Math.hypot(alongEdge, across),
      ...over,
    }
  })
}
const recess = (slope: readonly FilletRay[]): ChamferRecess => ({
  clearance: FAR,
  height: 0,
  slope,
})

describe('filletLift', () => {
  it('a level face: no lift', () => {
    const at = filletLift(edge(0, 0), 2, mill(10, 4))([-2, 0])!
    // the round's own height under the shoulder: R down from the face
    expect(at.z).toBeCloseTo(-2, 2)
  })

  it('a corner rounding end mill on a climbing edge rides on the rim of its shoulder', () => {
    // its axis 2 mm in the air, the shoulder reaches the face from 2 mm in: 4 mm of the 5 mm radius
    // are across the edge, √(5² − 4²) along it
    const at = filletLift(edge(0.1, 0), 2, mill(10, 4))([-2, 0])!
    expect(Math.abs(at.z + 2 - 0.1 * 3)).toBeLessThan(0.02)
    expect(at.beyond).toBeGreaterThanOrEqual(2)
  })

  it('a ball that rests on a climbing face beyond the round', () => {
    // a plane of slope s under a ball of radius r: r (√(1 + s²) − 1) above the place below its tip
    const s = 0.3
    const at = filletLift(edge(s, 0), 1, ballMill(6))([1, 0])!
    expect(at.z).toBeCloseTo(3 * (Math.sqrt(1 + s * s) - 1), 2)
  })

  it('leaves the roughing’s stock on top; nothing far from the part', () => {
    const rays = edge(0.1, 0)
    const bare = filletLift(rays, 4, flat(6))([1, 0])!
    expect(filletLift(rays, 4, flat(6), 0.2)([1, 0])!.z).toBeCloseTo(bare.z + 0.2, 9)
    expect(filletLift(rays, 4, flat(6))([-3.5, 0])).toBeUndefined()
  })

  it('beside a ramp only the face beyond the round stands', () => {
    const at = filletLift(edge(0, 0, { up: 1 }), 2, ballMill(2))
    expect(at([0.5, 0])).toBeUndefined()
    expect(at([2.5, 0])!.z).toBeCloseTo(0, 2)
  })
})

describe('filletHit on a slope', () => {
  // the lift of a Ø10 R2, pilot Ø4: slope × √(5² − 4²) = slope × 3
  const limit = FILLET_LIFT / 3

  it('a corner rounding end mill is refused when it would be lifted by more than 0.1 mm', () => {
    expect(filletHit(recess(edge(limit * 0.9, 0)), 2, mill(10, 4))).toBeUndefined()
    expect(filletHit(recess(edge(limit * 1.1, 0)), 2, mill(10, 4))).toBeDefined()
  })

  it('a ball end mill never is', () => {
    expect(filletHit(recess(edge(0.5, 0.3)), 2, ballMill(6))).toBeUndefined()
  })

  it('a face that falls away from the edge lifts nothing', () => {
    expect(filletHit(recess(edge(0, -0.3)), 2, mill(10, 4))).toBeUndefined()
    expect(filletHit(recess(edge(0, 0.3)), 2, mill(10, 4))).toBeDefined()
  })

  it('a place the axis never comes beside, and the top of a ramp, do not count', () => {
    expect(filletHit(recess(edge(0.3, 0, { room: 1 })), 2, mill(10, 4))).toBeUndefined()
    expect(filletHit(recess(edge(0.3, 0, { up: 2 })), 2, mill(10, 4))).toBeUndefined()
  })
})

describe('a wall ahead of a run that stops at a corner', () => {
  // Ø10 R2, pilot Ø4: the axis 2 mm in the air, the shoulder 5 mm wide
  const ahead = (along: number, over: object = {}): ChamferRecess => ({
    clearance: along,
    height: 4,
    ahead: { along, from: -20, to: 20, ...over },
  })
  const hit = (r: ChamferRecess, tool = mill(10, 4)) => filletHit(r, 2, tool) !== undefined

  it('a sharp inside corner: it stops its axis’ distance from the edge before it', () => {
    const corner = { room: 0, short: 1 }
    expect(hit(ahead(4))).toBe(true)
    expect(hit(ahead(3.1, { corner }))).toBe(false)
    expect(hit(ahead(2.9, { corner }))).toBe(true)
  })

  it('a round one: only what the axis is farther out than its radius', () => {
    const corner = { room: 1.5, short: 1 }
    expect(hit(ahead(4.6, { corner }))).toBe(false)
    expect(hit(ahead(4.4, { corner }))).toBe(true)
    expect(hit(ahead(4.6, { corner: { room: 2, short: 1 } }))).toBe(true)
  })

  it('a ramp round a corner that the axis cannot enter is not there', () => {
    const ramp = (room: number): ChamferRecess => ({
      clearance: 1,
      height: 4,
      ramp: { along: 0, turn: 0, room },
    })
    expect(hit(ramp(1))).toBe(false)
    expect(hit(ramp(2))).toBe(true)
  })

  it('a run-out: a ball’s rings in the material begin it no later than the edge ends', () => {
    // Ø6 ball, R 3: runs out by 3 + 3 + 1 mm, and is 3 mm wide
    const out = (along: number) => filletHit(ahead(along, { runOut: true }), 3, ballMill(6))
    expect(out(10.1)).toBeUndefined()
    expect(out(9.9)).toBeDefined()
  })
})
