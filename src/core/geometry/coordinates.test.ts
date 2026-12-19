// The coordinate tool's frames (hardening DF616–DF618): part → work for Top, Bottom, side and
// turned setups, through a DF560 pose, with Run's zero level and machine offset.
// Doc: docs/conventions/ui.md#coordinates-df616df619
import { describe, expect, it } from 'vitest'
import type { Direction } from './face'
import type { Vec3 } from './model'
import { partToScene, pointCoordinates, sceneToPart, type CoordinateContext } from './coordinates'
import { setupFrame, type WcsRotation } from '../toolpath/wcs'

/** 100 × 60 × 20: the part frame spans X 0…100, Y 0…60, Z −20…0. */
const stock = { length: 100, width: 60, thickness: 20 }

const close = (a: Vec3, b: Vec3) => {
  for (let i = 0; i < 3; i++) expect(a[i]).toBeCloseTo(b[i]!, 9)
}

/** The work reading of a part point for a setup, as Plan reads a posed scene (DF560). */
function work(
  direction: Direction,
  part: Vec3,
  opts: { rotation?: WcsRotation; zero?: readonly [number, number] } = {},
): Vec3 {
  const rotation = opts.rotation ?? 0
  const pose = setupFrame(direction, rotation, stock)
  const wcs = setupFrame(direction, rotation, stock, opts.zero)
  // the view hands the tool a scene point; the scene is posed in the setup's default frame
  const scene = partToScene(part, pose)
  const ctx: CoordinateContext = { frame: 'work', pose, wcs }
  const back = sceneToPart(scene, pose)
  close(back, part)
  return pointCoordinates(back, ctx).at
}

describe('pointCoordinates', () => {
  it('Design reads the part frame as it is', () => {
    expect(pointCoordinates([12.5, -3, 0], { frame: 'part' })).toEqual({
      frame: 'part',
      at: [12.5, -3, 0],
    })
  })

  it('Top setup: the top face front-left corner is X0 Y0 Z0, the bottom Z −20', () => {
    close(work('+z', [0, 0, 0]), [0, 0, 0])
    close(work('+z', [100, 60, 0]), [100, 60, 0])
    close(work('+z', [40, 25, -20]), [40, 25, -20])
  })

  it('Top setup with a moved work zero: readings count from it', () => {
    close(work('+z', [50, 30, -5], { zero: [50, 30] }), [0, 0, -5])
  })

  it('Bottom setup (flipped): the bottom face is Z0, the top Z −20, X Y as seen from below', () => {
    // seen from below the part's X runs the same way and its Y is mirrored (front-left stays)
    const corner = work('-z', [0, 60, -20])
    close(corner, [0, 0, 0])
    const top = work('-z', [0, 60, 0])
    expect(top[2]).toBeCloseTo(-20, 9)
    const far = work('-z', [100, 0, -20])
    close(far, [100, 60, 0])
  })

  it('side setups: the up face is Z0, the opposite face minus the stock across it', () => {
    // front face up (−y): Z along −Y, so the back face (Y 60) reads Z −60
    expect(work('-y', [10, 0, -5])[2]).toBeCloseTo(0, 9)
    expect(work('-y', [10, 60, -5])[2]).toBeCloseTo(-60, 9)
    // right face up (+x): the left face reads Z −100
    expect(work('+x', [100, 10, -5])[2]).toBeCloseTo(0, 9)
    expect(work('+x', [0, 10, -5])[2]).toBeCloseTo(-100, 9)
    // every reading lies on the up face's rectangle (non-negative X, Y from the corner)
    for (const d of ['-y', '+y', '+x', '-x'] as const) {
      const [x, y] = work(d, [50, 30, -10])
      expect(x).toBeGreaterThan(0)
      expect(y).toBeGreaterThan(0)
    }
  })

  it('a quarter-turned Top setup turns X and Y: the long side runs along Y (DF560 pose)', () => {
    // turned 90°: the part's back-left corner is the new front-left, the part's X runs along Y
    close(work('+z', [0, 60, 0], { rotation: 90 }), [0, 0, 0])
    close(work('+z', [0, 0, 0], { rotation: 90 }), [60, 0, 0])
    close(work('+z', [100, 60, -20], { rotation: 90 }), [0, 100, -20])
  })

  it('a posed scene reads the scene point less the moved zero (pose and WCS share axes)', () => {
    for (const d of ['+z', '-z', '-y', '+x'] as const) {
      const pose = setupFrame(d, 0, stock)
      const wcs = setupFrame(d, 0, stock, [7, 4])
      const scene: Vec3 = [20, 15, -3]
      const at = pointCoordinates(sceneToPart(scene, pose), { frame: 'work', pose, wcs }).at
      close(at, [13, 11, -3])
    }
  })

  it('Run: Z0 on a lower surface lowers Z; the machine line adds the work offset', () => {
    const ctx: CoordinateContext = {
      frame: 'work',
      wcs: setupFrame('+z', 0, stock),
      zeroLevel: 2,
      machineOffset: [-400, -300, -50],
    }
    const r = pointCoordinates([10, 20, 0], ctx)
    expect(r.at).toEqual([10, 20, -2])
    expect(r.machine).toEqual([-390, -280, -52])
  })

  it('Run without a known offset has no machine line; work without a WCS is the scene', () => {
    const r = pointCoordinates([1, 2, 3], { frame: 'work' })
    expect(r).toEqual({ frame: 'work', at: [1, 2, 3] })
  })

  it('no negative zero or float dust', () => {
    const r = pointCoordinates([-0, 0.1 + 0.2, -1e-12], { frame: 'part' })
    expect(Object.is(r.at[0], -0)).toBe(false)
    expect(r.at[1]).toBe(0.3)
    expect(r.at[2]).toBe(0)
  })

  it("reads Design from the part frame's corner (stock and part PF2)", () => {
    expect(pointCoordinates([22, 19, -4], { frame: 'part', partZero: [12, 9, 0] })).toEqual({
      frame: 'part',
      at: [10, 10, -4],
    })
  })
})
