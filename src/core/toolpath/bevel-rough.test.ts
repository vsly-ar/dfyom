// @module-tag heavy
// DF601: a wide bevel roughed with a flat end mill in Z levels (terraces), then finished by the
// V-bit, which drops the inner rings that meet nothing the roughing left: swept on a heightmap
// against the bevel (no gouge, the leave kept by the roughing, nothing left after the V-bit),
// inside and outside edges, the V-bit's cut against its cut alone, the refusals and the request
// schema. Doc: docs/modes/edge-chamfers.md#roughing-a-wide-bevel-df601
import { describe, expect, it } from 'vitest'
import { numberRegion } from '../geometry/2d/place'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { regionLoops, type Region } from '../geometry/2d/model'
import type { Vec2 } from '../geometry/model'
import { roundedRectLoop } from '../geometry/testing/shape-regions'
import type { Toolpath, ToolpathTool } from './model'
import {
  bevelRoughPasses,
  edgeChamferPasses,
  generateEdgeChamfer,
  type BevelRough,
  type EdgeChamferInput,
  type EdgeChamferOperation,
} from './edge-chamfer'
import { GeneratorRequestSchema } from './request'
import { chamferMill, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { Heightmap } from './testing/oracles'
import { violations } from './testing/rules'

const port = nodeRegion2d()
const stock = { length: 70, width: 50, thickness: 20 }

/** A 44 × 30 R4 pocket at (13..57, 10..40): its rim bevelled 4 mm × 45°. */
const POCKET: Region = numberRegion({
  pieces: [{ outer: roundedRectLoop(13, 10, 57, 40, 4), holes: [] }],
})
/** A 40 × 26 R2 part at (15..55, 12..38), profiled outside: its outline bevelled. */
const PART: Region = numberRegion({
  pieces: [{ outer: roundedRectLoop(15, 12, 55, 38, 2), holes: [] }],
})

const ROUGH: BevelRough = { stepdown: 1.5, stepover: 2.4, leave: 0.2 }
/** A 90° V-bit with a 3 mm cutting edge: a 4 mm bevel takes it two levels alone. */
const VBIT = chamferMill(6, 90, 0)
const FLAT = endMill(6)

const op = (side: 'inside' | 'outside', width = 4): EdgeChamferOperation => ({
  kind: 'chamfer',
  id: 'chamfer1',
  onZ: 0,
  edgeOf: side === 'inside' ? 'pocket1' : 'profile1',
  edge: {
    shape: {
      center: [0, 0],
      contour: { kind: 'region', region: side === 'inside' ? POCKET : PART },
    },
    side,
  },
  width,
  angle: 90,
})

const input = (
  side: 'inside' | 'outside',
  tool: ToolpathTool,
  strategy: Partial<EdgeChamferInput['strategy']> = {},
  width = 4,
): EdgeChamferInput => ({
  planOperationId: 'op-chamfer1',
  tool,
  cutting: { spindleSpeed: 16000, feedRate: 800, plungeRate: 200 },
  heights: HEIGHTS,
  stock,
  operation: op(side, width),
  strategy: { direction: 'climb', ...strategy },
  maxFeedRate: RATES,
})

/** The edge region and whether a point is material (inside: outside the pocket; outside: in the part). */
const edgeOf = (side: 'inside' | 'outside') => {
  const r = side === 'inside' ? POCKET : PART
  return {
    material: (p: Vec2) => port.contains(r, p) === (side === 'outside'),
    distance: (p: Vec2) => port.distance(regionLoops(r), p)!.distance,
  }
}

/**
 * The heightmap after `paths` against the 45° bevel: the least and the most above it, and the
 * least above it where the tools cut (below the face).
 */
function against(side: 'inside' | 'outside', width: number, paths: [Toolpath, ToolpathTool][]) {
  const map = new Heightmap(stock.length, stock.width, 0.08)
  map.z.fill(0)
  for (const [tp, tool] of paths) map.sweep(tool, tp, 0.04)
  const e = edgeOf(side)
  let least = Infinity
  let most = -Infinity
  let cut = Infinity
  for (let a = 0; a < map.nx; a++)
    for (let b = 0; b < map.ny; b++) {
      const p = map.center(a, b)
      if (!e.material(p)) continue
      const d = e.distance(p)
      if (d > width + 1) continue
      const bevel = d >= width ? 0 : -(width - d)
      const h = map.z[b * map.nx + a]!
      const above = h - bevel
      least = Math.min(least, above)
      if (h < -1e-6) cut = Math.min(cut, above)
      most = Math.max(most, above)
    }
  return { least, most, cut }
}

/** The volume `paths` remove from the stock top (mm³), on the heightmap. */
function removed(paths: [Toolpath, ToolpathTool][]): number {
  const map = new Heightmap(stock.length, stock.width, 0.08)
  map.z.fill(0)
  for (const [tp, tool] of paths) map.sweep(tool, tp, 0.04)
  return -map.z.reduce((a, z) => a + z, 0) * map.cell * map.cell
}

describe('bevelRoughPasses (DF601)', () => {
  it('equal levels down to the leave, each ring a stepover in, the last at the terrace', () => {
    const levels = bevelRoughPasses({ width: 4, angle: 90 }, 3, ROUGH)
    // h = 4, L = 0.2 √2: levels down to 4 − 0.283 in ≤ 1.5 mm steps: three, the last of which
    // (at the leave of the edge) reaches nothing and is left out
    const L = 0.2 * Math.SQRT2
    expect(levels.map((l) => l[0]!.depth)).toEqual(
      [1, 2].map((k) => expect.closeTo(((4 - L) * k) / 3, 9)),
    )
    for (const l of levels) {
      const c = 4 - l[0]!.depth - L
      // the bevel ring: its tool edge c into the material (offset R − c)
      expect(l.at(-1)!.offset).toBeCloseTo(3 - c, 9)
      expect(l.at(-1)!.bevel).toBe(true)
      // the first ring engages at most a stepover
      expect(3 - l[0]!.offset).toBeLessThanOrEqual(ROUGH.stepover + 1e-9)
    }
    // nothing to rough within the leave
    expect(bevelRoughPasses({ width: 0.2, angle: 90 }, 3, ROUGH)).toEqual([])
  })
})

describe('a bevel roughed with a flat end mill, finished by the V-bit (DF601)', () => {
  for (const side of ['inside', 'outside'] as const)
    it(`${side} edge: the roughing keeps the leave, the V-bit finishes the bevel, cutting less`, () => {
      const rough = generateEdgeChamfer(input(side, FLAT, { rough: ROUGH }), port).unwrap()
      expect(rough.passes.every((p) => p.kind === 'rough')).toBe(true)
      expect(
        violations(rough, {
          feedRate: 800,
          plungeRate: 200,
          verticalAtMostPlunge: true,
          retractZ: HEIGHTS.retractHeight,
          clearanceZ: HEIGHTS.clearanceHeight,
          targetZ: -bevelRoughPasses({ width: 4, angle: 90 }, 3, ROUGH).at(-1)![0]!.depth,
          contains: () => true,
        }),
      ).toEqual([])
      // after the roughing: where it cut, never closer to the bevel than the leave (vertical:
      // L / t = 0.2 √2 at 45°, less a cell), and steps of at most a stepdown plus the leave
      const r = against(side, 4, [[rough, FLAT]])
      expect(r.least).toBeGreaterThanOrEqual(0)
      expect(r.cut).toBeGreaterThanOrEqual(0.2 * Math.SQRT2 - 0.1)
      expect(r.most).toBeLessThanOrEqual(1.5 + 0.2 * Math.SQRT2 + 0.1)

      const after = generateEdgeChamfer(
        input(side, VBIT, { roughed: { ...ROUGH, diameter: 6 } }),
        port,
      ).unwrap()
      const alone = generateEdgeChamfer(input(side, VBIT), port).unwrap()
      const f = against(side, 4, [
        [rough, FLAT],
        [after, VBIT],
      ])
      expect(f.least).toBeGreaterThanOrEqual(-1e-6)
      expect(f.most).toBeLessThanOrEqual(0.12)
      // the V-bit alone: two levels of rings; after the roughing only its bevel rings
      expect(edgeChamferPasses({ width: 4, angle: 90 }, VBIT).flat().length).toBeGreaterThan(2)
      const rings = (tp: Toolpath) =>
        tp.passes.flatMap((p) => p.moves).filter((m) => 'role' in m && m.role === 'plunge').length
      expect(rings(after)).toBeLessThan(rings(alone))
      expect(after.stats.cutLength).toBeLessThan(alone.stats.cutLength)
      // what the V-bit removes: the whole bevel alone, the roughing's steps after it
      const byVbit = removed([[alone, VBIT]])
      const roughed = removed([[rough, FLAT]])
      const left = removed([
        [rough, FLAT],
        [after, VBIT],
      ])
      expect(left - roughed).toBeLessThan(0.4 * byVbit)
      console.log(
        `DF601 ${side} 4 × 45° bevel: V-bit alone ${alone.stats.cutLength.toFixed(0)} mm, ${alone.stats.estimatedSeconds.toFixed(1)} s; Ø 6 roughing ${rough.stats.cutLength.toFixed(0)} mm, ${rough.stats.estimatedSeconds.toFixed(1)} s, then the V-bit ${after.stats.cutLength.toFixed(0)} mm, ${after.stats.estimatedSeconds.toFixed(1)} s; the V-bit removes ${(left - roughed).toFixed(0)} of ${byVbit.toFixed(0)} mm³`,
      )
    }, 60_000)

  it('refuses a V-bit for the roughing, and an end mill wider than the air beside the edge', () => {
    const rules = (i: EdgeChamferInput) =>
      generateEdgeChamfer(i, port)
        .unwrapErr()
        .issues.map((x) => x.rule)
    expect(rules(input('inside', VBIT, { rough: ROUGH }))).toContain('toolType')
    // a Ø 32 end mill does not fit the 30 mm wide pocket
    const wide = endMill(32)
    expect(generateEdgeChamfer(input('inside', wide, { rough: ROUGH }), port).isErr()).toBe(true)
  })

  it('goes through the request schema (the worker keeps rough and roughed)', () => {
    const a = input('inside', FLAT, { rough: ROUGH })
    const b = input('inside', VBIT, { roughed: { ...ROUGH, diameter: 6 } })
    for (const i of [a, b]) {
      const parsed = GeneratorRequestSchema.parse({ kind: 'edgeChamfer', inputs: [i] })
      expect(parsed).toEqual({ kind: 'edgeChamfer', inputs: [i] })
    }
  })
})
