// EB6 fillets, geometry: the removal solid of a round-over is the material outside the round,
// (1 − π/4)·R² per unit of a straight edge, within the chord band; a circle pocket's round by
// Pappus; the profile helpers the solids, rings and terraces share.
// Spec: docs/plans/proposal-edge-finishes.md#implementation-eb6
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { roundLevels } from './chamfer-solids'
import { evaluatePart } from './evaluate'
import { loadManifold } from './manifold'
import {
  CHORD_TOLERANCE,
  edgeProfile,
  profileBottom,
  profileDepth,
  profileReach,
  type LoopChamferGeometry,
  type StockGeometry,
} from './model'
import { nodeRegion2d } from './2d/testing/node-wasm'
import type { SolidKernel } from './solid-port'

let kernel: SolidKernel
const port = nodeRegion2d()

beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const BLANK: StockGeometry = { length: 100, width: 60, thickness: 12 }

const fillet = (edge: LoopChamferGeometry['edge'], R: number): LoopChamferGeometry => ({
  kind: 'chamfer',
  id: 'edgeBreak1_edge1',
  onZ: 0,
  edgeOf: edge.stock === undefined ? 'pocket1' : 'stock.top',
  edge,
  width: R,
  angle: 90,
  radius: R,
})

const volume = (
  ops: LoopChamferGeometry[],
  extra: Parameters<typeof evaluatePart>[0]['operations'] = [],
) =>
  expectOk(
    kernel.withSolids((s) =>
      evaluatePart({ stock: BLANK, operations: [...extra, ...ops] }, s, undefined, port),
    ),
  ).volume

/** Edge length × depth × chord tolerance: the volume a 0.01 mm shift of the round moves. */
const band = (length: number, depth: number) => length * depth * CHORD_TOLERANCE

/** The spandrel (square less quarter round) per unit length: (1 − π/4)·R². */
const spandrel = (R: number) => (1 - Math.PI / 4) * R * R

describe('round-over profile (EB6)', () => {
  it('reach and depth: the round from R at the face to 0 at depth R; the bevel unchanged', () => {
    const round = edgeProfile({ width: 2, angle: 90, radius: 2 })
    expect(profileDepth(round)).toBe(2)
    expect(profileReach(round, 0)).toBeCloseTo(2, 12)
    expect(profileReach(round, 2)).toBeCloseTo(0, 12)
    // at depth R(1 − sin 45°) the round is R(1 − cos 45°) in
    const z = 2 * (1 - Math.SQRT1_2)
    expect(profileReach(round, z)).toBeCloseTo(z, 12)
    const bevel = edgeProfile({ width: 1.5, angle: 90 })
    expect(profileDepth(bevel)).toBeCloseTo(1.5, 12)
    expect(profileReach(bevel, 0.5)).toBeCloseTo(1, 12)
    // with a leave the offset surface comes to 0 at `profileBottom`
    for (const p of [round, bevel])
      expect(profileReach(p, profileBottom(p, 0.2), 0.2)).toBeCloseTo(0, 9)
  })

  it('loft levels follow the round within the chord tolerance (8–14 levels for R ≤ 6 mm)', () => {
    for (const R of [0.5, 1, 2, 4, 6]) {
      const levels = roundLevels(R, 0, 0.04, undefined)
      // bottom (into the air), then the arc from the wall to the face
      const arc = levels.slice(1)
      expect(arc.at(-1)!.z).toBeCloseTo(0, 12)
      expect(arc.at(-1)!.rho).toBeCloseTo(0.04 + R, 12)
      for (let i = 1; i < arc.length; i++) {
        const a = arc[i - 1]!
        const b = arc[i]!
        // the chord's middle lies within the tolerance of the round
        const m = [(a.rho + b.rho) / 2 - 0.04, -(a.z + b.z) / 2]
        const off = R - Math.hypot(R - m[0]!, R - m[1]!)
        expect(off).toBeLessThanOrEqual(CHORD_TOLERANCE + 1e-9)
      }
      expect(arc.length - 1).toBeLessThanOrEqual(14)
    }
  })

  it('a floor above the round cuts the levels there', () => {
    const levels = roundLevels(3, 0, 0.04, -2)
    expect(levels[0]!.z).toBeCloseTo(-2, 12)
    expect(levels.every((l) => l.z >= -2 - 1e-12)).toBe(true)
  })
})

describe('round-over removal solid (EB6)', () => {
  const blank = () => volume([])

  it('a straight round-over: (1 − π/4)·R² × length within the chord band', () => {
    for (const R of [1, 2.5]) {
      const removed =
        blank() -
        volume([
          fillet(
            {
              shape: {
                center: [50, 30],
                contour: { kind: 'rectangle', length: 100, width: 60, cornerRadius: 0 },
              },
              side: 'outside',
              stock: { sides: [2] },
            },
            R,
          ),
        ])
      expect(Math.abs(removed - spandrel(R) * 100)).toBeLessThan(band(100, R))
    }
    expect(kernel.liveObjects()).toBe(0)
  })

  it("a circle pocket's mouth: the spandrel revolved (Pappus), as a loop", () => {
    const R = 2
    const r0 = 10
    const pocket = {
      kind: 'pocket' as const,
      id: 'pocket1',
      onZ: 0,
      depth: 8,
      shape: { center: [50, 30] as const, contour: { kind: 'circle' as const, radius: r0 } },
      floorRadius: 0,
    }
    const edge: LoopChamferGeometry['edge'] = {
      shape: pocket.shape,
      side: 'inside',
      depth: 8,
    }
    const before = volume([], [pocket as never])
    const after = volume([fillet(edge, R)], [pocket as never])
    // the spandrel's centroid is R(10 − 3π)/(12 − 3π) from the wall
    const sBar = (R * (10 - 3 * Math.PI)) / (12 - 3 * Math.PI)
    const analytic = 2 * Math.PI * (r0 + sBar) * spandrel(R)
    expect(Math.abs(before - after - analytic)).toBeLessThan(band(2 * Math.PI * (r0 + R), R))
  })
})
