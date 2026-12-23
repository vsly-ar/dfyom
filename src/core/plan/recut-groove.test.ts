// DF1315: a groove an earlier run cut, as heights per cell of the material check's field.
// Spec: docs/modes/safe-links.md#material-check-df224 (Recut units)
import { describe, expect, it } from 'vitest'
import type { LineCutter } from '../geometry/model'
import { cutterTool } from '../toolpath/line'
import type { HeightClaim } from '../toolpath/material-check'
import { STOCK_CELL } from '../toolpath/stock-heights'
import { reachSurface, toolProfile } from '../toolpath/tool-profile'
import { toWcs, type SetupWcs } from '../toolpath/wcs'
import { grooveClaims } from './recut-groove'

type Old = Parameters<typeof grooveClaims>[0]
const FRONT = { wcs: { rotation: 0, size: [100, 60] } as SetupWcs, z0: 0 }
const [A, B] = [
  [20.1, 20.2],
  [50.3, 33.4],
] as const
const groove = (cutter: LineCutter, start: number, end = start, onZ = 0): Old => ({
  onZ,
  paths: [
    {
      center: [0, 0],
      contour: { kind: 'path', path: { elements: [{ kind: 'line', a: A, b: B }] } },
    },
  ],
  depth: { start, end },
  cutter,
})
/** The groove's real height at a point: the lowest the cutter reaches there. */
const real = (g: Old) => {
  const under = reachSurface(toolProfile(cutterTool(g.cutter)))
  const { start, end } = g.depth as { start: number; end: number }
  return (x: number, y: number) => {
    let z = g.onZ
    for (let k = 0; k <= 400; k++) {
      const t = k / 400
      const rho = Math.hypot(x - A[0] - t * (B[0] - A[0]), y - A[1] - t * (B[1] - A[1]))
      z = Math.min(z, g.onZ - start - t * (end - start) + under(rho))
    }
    return z
  }
}
/** Each claimed cell's height and its corners and centre. */
const cells = (c: HeightClaim) =>
  [...c.heights].map((h, n) => {
    const at = [0, 1].map((k) => c.cells[2 * n + k]!) as [number, number]
    const p = [0, 0.5, 1].flatMap((u) =>
      [0, 0.5, 1].map((v) => [(at[0] + u) * STOCK_CELL, (at[1] + v) * STOCK_CELL] as const),
    )
    return { h, at: at.join(), p }
  })

describe('the groove of a run before (DF1315)', () => {
  it.each([
    ['V-bit', { kind: 'vBit', diameter: 6, angle: 60, tipDiameter: 0 }, 3, 3],
    ['V-bit with a tip, a ramp', { kind: 'vBit', diameter: 6, angle: 90, tipDiameter: 1 }, 1, 2.4],
    ['ball, a ramp', { kind: 'ball', diameter: 4 }, 1, 3],
    ['flat', { kind: 'flat', diameter: 5 }, 2, 2],
    ['tapered ball', { kind: 'taperedBall', diameter: 6, tipDiameter: 1, taperAngle: 10 }, 4, 4],
  ] as [string, LineCutter, number, number][])(
    '%s: surely gone is never below what was cut, perhaps gone never above',
    (_, cutter, start, end) => {
      const g = groove(cutter, start, end)
      const z = real(g)
      const { sure, perhaps } = grooveClaims(g, true, FRONT)
      expect(sure.heights.length).toBeGreaterThan(60)
      for (const c of cells(sure))
        expect(c.h).toBeGreaterThanOrEqual(Math.max(...c.p.map((q) => z(...q))) - 1e-3)
      const low = new Map(cells(perhaps).map((c) => [c.at, c]))
      for (const c of low.values())
        expect(c.h).toBeLessThanOrEqual(Math.min(...c.p.map((q) => z(...q))) + 1e-3)
      for (const c of cells(sure)) expect(low.get(c.at)!.h).toBeLessThanOrEqual(c.h)
      // the groove's floor is claimed close to where it is, its ends too
      const deep = Math.max(start, end)
      expect(Math.min(...sure.heights)).toBeLessThan(-deep + 1.3)
      expect(Math.min(...sure.heights)).toBeGreaterThanOrEqual(-deep - 1e-9)
      expect([...sure.on].every((on) => on === sure.on[0])).toBe(true)
    },
  )

  it('nothing is sure when the mark does not say which tool cut it', () => {
    const { sure, perhaps } = grooveClaims(groove({ kind: 'ball', diameter: 4 }, 2), false, FRONT)
    expect(sure.heights).toHaveLength(0)
    expect(perhaps.heights.length).toBeGreaterThan(60)
  })

  it('in the frame of its setup: turned, and by the height of its surface and zero', () => {
    const cutter: LineCutter = { kind: 'ball', diameter: 4 }
    const wcs: SetupWcs = { rotation: 90, size: [100, 60] }
    const { sure } = grooveClaims(groove(cutter, 2, 2, -5), true, { wcs, z0: -1 })
    const lowest = Math.min(...sure.heights)
    expect(lowest).toBeGreaterThanOrEqual(-6)
    expect(lowest).toBeLessThan(-5.7)
    const [x, y] = toWcs([(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], wcs)
    const at = `${Math.floor(x / STOCK_CELL)},${Math.floor(y / STOCK_CELL)}`
    expect(cells(sure).find((c) => c.at === at)?.h).toBeLessThan(-5.7)
  })
})
