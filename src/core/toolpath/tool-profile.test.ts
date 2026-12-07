// The one tool profile (stock model SM-3, docs/architecture/stock-model.md#primitives): properties
// every tool type keeps, and the tapered ball's published widths.
import { describe, expect, it } from 'vitest'
import type { ToolpathTool } from './model'
import { bullNose, chamferMill, drill, endMill, taperedBall } from './testing/fixtures'
import { reachSurface, toolProfile } from './tool-profile'

const ball = (d: number): ToolpathTool => ({ ...bullNose(d, d / 2), type: 'ballEndMill' })

const TOOLS: readonly ToolpathTool[] = [
  endMill(6),
  bullNose(6, 1),
  ball(6),
  drill(5),
  drill(5, 180),
  chamferMill(6),
  chamferMill(10, 60, 1),
  chamferMill(3, 60, 0.4),
  taperedBall(3.175, 0.5, 3.6),
  taperedBall(3.175, 0.5, 3.6, 10),
]

describe('toolProfile', () => {
  it('every tool type: 0 at the tip, rising monotonically, +∞ only beyond the radius', () => {
    for (const tool of TOOLS) {
      const p = toolProfile(tool)
      const surface = reachSurface(p)
      expect(p.radius, tool.id).toBeLessThanOrEqual(tool.diameter / 2)
      expect(surface(0), tool.id).toBe(0)
      let last = 0
      for (let k = 0; k <= 400; k++) {
        const rho = (k / 400) * p.radius
        const h = surface(rho)
        expect(h, `${tool.id} at ${rho}`).toBe(p.surface(rho))
        expect(h, `${tool.id} at ${rho}`).toBeGreaterThanOrEqual(last)
        last = h
      }
      expect(surface(p.radius + 1e-12), tool.id).toBe(p.surface(p.radius + 1e-12))
      expect(surface(p.radius + 1e-9), tool.id).toBe(Infinity)
      if (p.flat) expect(last, tool.id).toBe(0)
    }
  })

  it('flat only where the whole end is flat', () => {
    const flat = TOOLS.filter((t) => toolProfile(t).flat)
    expect(flat).toEqual([endMill(6), drill(5, 180)])
  })

  it('a bull nose and a ball: the corner radius as a quarter circle at the rim', () => {
    expect(toolProfile(bullNose(6, 1)).surface(2)).toBe(0)
    expect(toolProfile(bullNose(6, 1)).surface(3)).toBeCloseTo(1, 12)
    expect(toolProfile(ball(6)).surface(3)).toBeCloseTo(3, 12)
    expect(toolProfile(ball(6)).surface(1.5)).toBeCloseTo(3 - Math.sqrt(9 - 2.25), 12)
  })

  it("a chamfer mill's cone over its tip and a drill's point", () => {
    // 90°: 45° per side, the height equals the distance beyond the tip
    expect(toolProfile(chamferMill(6)).surface(2)).toBeCloseTo(2, 12)
    const tipped = toolProfile(chamferMill(10, 60, 1))
    expect(tipped.surface(0.5)).toBe(0)
    expect(tipped.surface(1.5)).toBeCloseTo(1 / Math.tan(Math.PI / 6), 12)
    const point = toolProfile(drill(5, 118))
    expect(point.surface(2.5)).toBeCloseTo(2.5 / Math.tan((59 * Math.PI) / 180), 12)
  })

  it('a tapered ball end mill: ball, then the tangent cone; cutting radius capped by the flutes (DF124 T1)', () => {
    const t = taperedBall(3.175, 0.5, 3.6)
    const surface = reachSurface(toolProfile(t))
    expect(toolProfile(t).radius).toBeCloseTo(3.175 / 2, 12) // the cone reaches DC at 21.5 < 22 mm
    expect(surface(0)).toBe(0)
    expect(surface(0.1)).toBeCloseTo(0.25 - Math.sqrt(0.25 ** 2 - 0.1 ** 2), 12)
    // tapered-ball-nose.md § The tool: 0.60 mm wide at 1 mm, 0.85 at 3 mm, 1.85 at 11 mm
    const half = (d: number) =>
      (0.5 / Math.cos((3.6 * Math.PI) / 180) + 2 * (d - 0.25) * Math.tan((3.6 * Math.PI) / 180)) / 2
    for (const [d, w] of [
      [1, 0.6],
      [3, 0.85],
      [11, 1.85],
    ] as const) {
      expect(surface(half(d))).toBeCloseTo(d, 9)
      expect(2 * half(d)).toBeCloseTo(w, 2)
    }
    // 10 mm flutes end before the cone reaches DC: the profile ends at the cone's radius there
    const short = taperedBall(3.175, 0.5, 3.6, 10)
    expect(toolProfile(short).radius).toBeCloseTo(half(10), 9)
    expect(reachSurface(toolProfile(short))(half(10) + 0.01)).toBe(Infinity)
  })
})
