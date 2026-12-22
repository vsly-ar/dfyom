// @module-tag heavy
// A bevel on a sloped face (hardening DF1129): the V-bit stands upright and follows the edge's height,
// so it cuts too deep where the face climbs. Accepted: at most 0.1 mm below the designed part, point
// by point; refused: it would have cut more, and nothing is generated.
// Spec: docs/modes/edge-chamfers.md#a-bevel-on-a-slope-df1129
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OVERCUT_LIMIT } from '../geometry/bevel-slope'
import * as rays from '../geometry/fillet-rays'
import { cut, pocket, rect, surfaceOver, vbit, type Point, type Run } from './chamfer-walls.fixture'

const EDGE = 'edgeBreak1_edge1'
const tan = (deg: number) => Math.tan((deg * Math.PI) / 180)

/** A 30 × 20 pocket at (50, 25) in a face that falls away from the front edge, its rim bevelled. */
const rim = (deg: number, width: number, target: object) => async (run: Run, partId: string) => {
  if (deg > 0) await run('design.plane.set', { partId, hinge: 'vMin', angle: `${deg}°` })
  await run('design.facing.add', { partId, depth: '0.5', ...(deg > 0 && { slope: 'plane1' }) })
  const shape = rect([50, 25], '30', '20', { cornerRadius: '3' })
  await pocket(run, partId, shape, '18', { on: 'stock.top' })
  const targets = [{ edgeOf: 'pocket1', ...target }]
  await run('design.edgeBreak.add', { partId, width: String(width), targets })
}

/** The designed part across the sides of the rim that a case bevels: the bevel, then the face. */
const SIDES = {
  along: { at: [65, 25], into: [1, 0] },
  high: { at: [50, 15], into: [0, -1] },
  low: { at: [50, 35], into: [0, 1] },
} as const
const part = (sides: readonly (keyof typeof SIDES)[], deg: number, w: number): Point[] =>
  sides.flatMap((side) => {
    const { at, into } = SIDES[side]
    const face = (y: number) => -0.5 - tan(deg) * y
    return Array.from({ length: 120 }, (_, i): Point => {
      const x = 0.05 * (i + 1)
      const [px, py] = [at[0] + into[0] * x, at[1] + into[1] * x]
      return [px, py, Math.min(face(py), x < w - 1e-9 ? face(at[1]) - (w - x) : Infinity)]
    })
  })

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a bevel on a pocket’s rim in a sloped face (DF1129)', () => {
  const all = ['along', 'high', 'low'] as const
  // sides of the rim as the design numbers them, round corners between
  const LOW = { sides: [4], sideCount: 8 }
  it.each([
    { deg: 0, w: 2, d: '6', target: {}, sides: all, fits: true },
    { deg: 5, w: 0.5, d: '6', target: {}, sides: all, fits: true },
    { deg: 10, w: 0.5, d: '6', target: {}, sides: all, fits: true },
    { deg: 20, w: 0.5, d: '6', target: LOW, sides: ['low'] as const, fits: true },
    { deg: 20, w: 0.5, d: '6', target: {}, sides: all, fits: false },
    { deg: 10, w: 2, d: '6', target: {}, sides: all, fits: false },
    { deg: 10, w: 2, d: '3', target: {}, sides: all, fits: false },
    { deg: 40, w: 0.5, d: '6', target: {}, sides: all, fits: false },
  ])('$deg°, $w mm, V-bit $d, $sides: fits $fits', async (c) => {
    const build = rim(c.deg, c.w, c.target)
    const points = part(c.sides, c.deg, c.w)
    const own = await cut(EDGE, vbit(c.d), build)
    if (c.fits) {
      expect(own.errors).toEqual([])
      const { below } = surfaceOver(own.toolpath!, own.mill, points)
      expect(below).toBeLessThan(OVERCUT_LIMIT + 0.01)
      return
    }
    expect(own.errors).toEqual(['slope'])
    expect(own.toolpath).toBeUndefined()
    // with the rule taken away the tool cuts too deep
    vi.spyOn(rays, 'filletRays').mockReturnValue(undefined)
    const free = await cut(EDGE, vbit(c.d), build)
    expect(surfaceOver(free.toolpath!, free.mill, points).below).toBeGreaterThan(OVERCUT_LIMIT)
  })
})
