// Pick edges' screen-space loop snap (proposal-edge-finishes.md EB3): nearest by segment distance
// in px, the tolerance, depth (behind the surface under the pointer, behind the camera), ties to
// the nearer loop, open paths. Doc: docs/conventions/ui.md#pick-edges-eb3
import { describe, expect, it } from 'vitest'
import { nearestLoop, TIE_PX, type ScreenLoop } from './loop-snap'
import { SNAP_PX } from './snap'

/** A square loop on screen, corners (x0, y0)–(x1, y1), at one depth. */
const square = (
  key: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z = 100,
): ScreenLoop => ({
  key,
  points: [
    [x0, y0, z],
    [x1, y0, z],
    [x1, y1, z],
    [x0, y1, z],
  ],
})

describe('nearestLoop (EB3 screen-space loop snap)', () => {
  it('snaps to the segment nearest the pointer, not to a vertex', () => {
    const loops = [square('a', 0, 0, 100, 100), square('b', 200, 0, 300, 100)]
    // 5 px left of a's right side, its middle: far from every vertex
    const s = nearestLoop([95, 50], loops)
    expect(s).toMatchObject({ key: 'a', segment: 1, distance: 5 })
    expect(s?.t).toBeCloseTo(0.5)
    // the closing segment (last point back to the first) counts on a closed loop
    expect(nearestLoop([-3, 50], loops)).toMatchObject({ key: 'a', segment: 3, distance: 3 })
  })

  it('nothing beyond the tolerance (SNAP_PX by default)', () => {
    const loops = [square('a', 0, 0, 100, 100)]
    expect(nearestLoop([50, 50], loops)).toBeNull()
    expect(nearestLoop([100 + SNAP_PX, 50], loops)?.key).toBe('a')
    expect(nearestLoop([100 + SNAP_PX + 1, 50], loops)).toBeNull()
    expect(nearestLoop([112, 50], loops, { tolerancePx: 12 })?.key).toBe('a')
  })

  it('the nearer of two loops wins; within TIE_PX the one nearest the camera', () => {
    const outer = square('outer', 0, 0, 100, 100, 100)
    const inner = square('inner', 6, 6, 94, 94, 90)
    // 1 px from outer, 5 px from inner: outer
    expect(nearestLoop([1, 50], [outer, inner])?.key).toBe('outer')
    // top and bottom of a through outline seen from above: the same line on screen
    const top = square('top', 0, 0, 100, 100, 100)
    const bottom = square('bottom', 0, 0, 100, 100, 112)
    expect(nearestLoop([101, 50], [bottom, top])?.key).toBe('top')
    // a tie by TIE_PX: still the nearer the camera
    const deep = square('deep', 0, 0, 100, 100, 80)
    expect(
      nearestLoop([101 + TIE_PX, 50], [square('near', 0, 0, 100 + TIE_PX, 100, 120), deep])?.key,
    ).toBe('deep')
  })

  it('leaves out segments behind the surface under the pointer and behind the camera', () => {
    const top = square('top', 0, 0, 100, 100, 100)
    const bottom = square('bottom', 0, 0, 100, 100, 112)
    // the pointer over the top face (hit at 101): only the top loop
    expect(nearestLoop([99, 50], [bottom], { maxDepth: 101 })).toBeNull()
    expect(nearestLoop([99, 50], [bottom, top], { maxDepth: 101 })?.key).toBe('top')
    const behind = square('behind', 0, 0, 100, 100, -5)
    expect(nearestLoop([100, 50], [behind])).toBeNull()
  })

  it('an open path has no closing segment', () => {
    const wall: ScreenLoop = {
      key: 'wall',
      open: true,
      points: [
        [0, 0, 50],
        [100, 0, 50],
        [100, 100, 50],
      ],
    }
    expect(nearestLoop([50, 2], [wall])?.key).toBe('wall')
    // near where a closing segment (100,100)→(0,0) would run: nothing
    expect(nearestLoop([50, 52], [wall])).toBeNull()
  })
})
