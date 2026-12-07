// XY bounds of moves: arcs by their swept extent, never their whole circle (hardening DF251).
// Doc: docs/modes/safe-links.md#material-check-df224
import { describe, expect, it } from 'vitest'
import type { Move, Vec3 } from './model'
import { movesBounds, segsBounds } from './span'

const arc = (to: Vec3, center: [number, number], cw: boolean): Move => ({
  kind: 'arc',
  to,
  center,
  cw,
  feed: 1000,
  role: 'cut',
})

function close(b: ReturnType<typeof movesBounds>, lo: [number, number], hi: [number, number]) {
  expect(b).toBeDefined()
  for (const k of [0, 1] as const) {
    expect(b!.lo[k]).toBeCloseTo(lo[k], 9)
    expect(b!.hi[k]).toBeCloseTo(hi[k], 9)
  }
}

describe('movesBounds (DF251)', () => {
  it('a short arc of 5 m radius spans its ends and its bulge, not its circle', () => {
    const c: [number, number] = [-Math.sqrt(5000 * 5000 - 20 * 20), 30]
    const b = movesBounds([arc([0, 50, 0], c, false)], [0, 10, 0])
    // the bulge: the +X extreme at Y 30, its sagitta 5000 − √(5000² − 20²) ≈ 0.04 mm
    close(b, [0, 10], [c[0] + 5000, 50])
    expect(b!.hi[0]).toBeLessThan(0.05)
  })

  it('an arc crossing each axis extreme reaches it, in either direction', () => {
    // quarter arcs of radius 10 about the origin, each centred on one extreme
    const r = 10
    const s = Math.SQRT1_2 * r
    // +X: from (s, −s) ccw to (s, s)
    close(movesBounds([arc([s, s, 0], [0, 0], false)], [s, -s, 0]), [s, -s], [r, s])
    // +Y: from (s, s) ccw to (−s, s)
    close(movesBounds([arc([-s, s, 0], [0, 0], false)], [s, s, 0]), [-s, s], [s, r])
    // −X: from (−s, s) ccw to (−s, −s)
    close(movesBounds([arc([-s, -s, 0], [0, 0], false)], [-s, s, 0]), [-r, -s], [-s, s])
    // −Y: from (−s, −s) ccw to (s, −s)
    close(movesBounds([arc([s, -s, 0], [0, 0], false)], [-s, -s, 0]), [-s, -r], [s, -s])
    // cw: from (s, s) to (s, −s) crosses +X
    close(movesBounds([arc([s, -s, 0], [0, 0], true)], [s, s, 0]), [s, -s], [r, s])
    // cw the long way from (s, −s) to (s, s): every extreme but +X
    close(movesBounds([arc([s, s, 0], [0, 0], true)], [s, -s, 0]), [-r, -r], [s, r])
  })

  it('a full circle (start = end) spans its whole circle', () => {
    close(movesBounds([arc([65, 30, -2], [50, 30], true)], [65, 30, 0]), [35, 15], [65, 45])
  })

  it('an arc from an unknown position counts its end; a drill cycle its spot', () => {
    close(movesBounds([arc([5, 5, 0], [5000, 0], true)]), [5, 5], [5, 5])
    const drill: Move = {
      kind: 'drill',
      at: [3, 4],
      top: 0,
      bottom: -5,
      cycle: 'simple',
      retract: 2,
      feed: 100,
    }
    close(movesBounds([drill]), [3, 4], [3, 4])
    expect(movesBounds([])).toBeUndefined()
  })
})

describe('segsBounds (stock model SM-3)', () => {
  it("a ring's arcs by what they sweep, a whole circle whole", () => {
    const b = segsBounds([
      { kind: 'arc', center: [0, 0], radius: 2, start: 0, sweep: Math.PI / 2 },
    ])!
    expect(b.min[0]).toBeCloseTo(0, 12)
    expect(b.min[1]).toBeCloseTo(0, 12)
    expect(b.max).toEqual([2, 2])
    // over the −X extreme, from 135° to 225°
    const west = segsBounds([
      { kind: 'arc', center: [10, 0], radius: 1, start: (3 * Math.PI) / 4, sweep: Math.PI / 2 },
    ])!
    expect(west.min[0]).toBe(9)
    expect(west.max[0]).toBeCloseTo(10 - Math.SQRT1_2, 12)
    const circle = segsBounds([
      { kind: 'arc', center: [1, 1], radius: 3, start: 1, sweep: -2 * Math.PI },
    ])!
    expect(circle).toEqual({ min: [-2, -2], max: [4, 4] })
    expect(segsBounds([{ kind: 'line', from: [3, -1], to: [-2, 4] }])).toEqual({
      min: [-2, -1],
      max: [3, 4],
    })
    expect(segsBounds([])).toBeUndefined()
  })
})
