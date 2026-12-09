// @module-tag heavy
// Stock model SM-6 (docs/architecture/stock-model.md#the-tri-dexel-sm-6): the tri-dexel truth
// of side setups against an independent oracle (the proposal's: Manifold mesh booleans). The
// oracle shares only the tool profile: each straight move's swept tool is the convex hull of the
// tool's surface at both ends (arcs and helices in 2° chords), subtracted from the stock box in
// the stock frame; it is compared with the truth on the removed volume and, per sampled ray of
// every family, on the material's length and extent along the ray (a thin prism around the ray).
import Module, { type Manifold, type ManifoldToplevel } from 'manifold-3d/manifold.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Direction } from '../geometry/face'
import { nodeManifoldSource } from '../geometry/testing/node-wasm'
import type { Move, Toolpath, ToolpathTool, Vec3 } from '../toolpath/model'
import type { SimulateInput } from '../toolpath/simulate'
import { NO_CLASS_STATS } from '../toolpath/stats'
import { bullNose, endMill } from '../toolpath/testing/fixtures'
import { CROSS_AXES } from './cross-sweep'
import { dexelMesh } from './dexel-mesh'
import { meshVolume } from './mesh'
import { faceSetupFrame, type RayAxis } from './query'
import { simulateStock } from './simulate-stock'
import { lcg, oracleRay as rayOf, oracleSolid } from './testing/manifold-oracle'

let wasm: ManifoldToplevel

beforeAll(async () => {
  const factory = Module as unknown as (o: object) => Promise<ManifoldToplevel>
  wasm = await factory({ wasmBinary: nodeManifoldSource().wasmBinary })
  wasm.setup()
})

const STOCK = { length: 40, width: 30, thickness: 16 }
const CELL = 0.25
const ball = (d: number): ToolpathTool => ({ ...bullNose(d, d / 2), type: 'ballEndMill' })
const tp = (moves: Move[], id: string): Toolpath => ({
  planOperationId: id,
  tool: 't',
  spindleSpeed: 0,
  passes: [{ kind: 'rough', moves }],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})
const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })
const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 1000, role: 'cut' })
const arc = (to: Vec3, center: [number, number], cw = false): Move => ({
  kind: 'arc',
  to,
  center,
  cw,
  feed: 1000,
  role: 'cut',
})

interface Op {
  readonly direction: Direction
  readonly tool: ToolpathTool
  readonly moves: Move[]
}

/** The fixtures: side setups alone and with top and bottom work (moves in each face frame). */
const FIXTURES: readonly { readonly name: string; readonly ops: readonly Op[] }[] = [
  {
    name: 'a pocket in the +x face (flat end, level passes)',
    ops: [
      {
        direction: '+x',
        tool: endMill(6),
        moves: [
          rapid([6, 6, 2]),
          line([6, 6, -2]),
          line([22, 6, -2]),
          line([22, 9, -2]),
          line([6, 9, -2]),
          line([6, 9, -4.5]),
          line([22, 9, -4.5]),
        ],
      },
    ],
  },
  {
    name: 'an undercut: a top pocket, then a −y slot below its floor (material over air)',
    ops: [
      {
        direction: '+z',
        tool: endMill(8),
        moves: [rapid([10, 12, 2]), line([10, 12, -4]), line([30, 12, -4]), line([30, 18, -4])],
      },
      {
        direction: '-y',
        tool: endMill(4),
        moves: [rapid([8, 7, 2]), line([8, 7, -20]), line([32, 7, -20])],
      },
    ],
  },
  {
    name: 'a ball end on the +y face: level arcs and a ramp',
    ops: [
      {
        direction: '+y',
        tool: ball(6),
        moves: [
          rapid([12, 8, 2]),
          line([12, 8, -2]),
          arc([28, 8, -2], [20, 8]),
          arc([12, 8, -2], [20, 8]),
          line([28, 10, -3.5]),
        ],
      },
    ],
  },
  {
    name: 'a bull nose on the −x face: a helix and a plunge, after a bottom facing',
    ops: [
      {
        direction: '-z',
        tool: endMill(10),
        moves: [rapid([-2, 5, 1]), line([-2, 5, -1]), line([42, 5, -1]), line([42, 12, -1])],
      },
      {
        direction: '-x',
        tool: bullNose(6, 1),
        moves: [
          rapid([18, 8, 2]),
          line([18, 8, 0]),
          arc([18, 8, -3], [15, 8], true),
          line([10, 6, -3]),
          line([10, 6, -6]),
        ],
      },
    ],
  },
]

/** The simulation input: one setup per op (rotation 0, no zero: the moves are face-frame). */
function inputOf(ops: readonly Op[]): SimulateInput {
  return {
    stock: STOCK,
    cell: CELL,
    setups: ops.map((o, k) => ({
      direction: o.direction,
      rotation: 0,
      toolpaths: [{ tool: o.tool, toolpath: tp(o.moves, `op${k}`) }],
    })),
  }
}

// ── The oracle (stock/testing/manifold-oracle.ts) ────────────────────────────────────────────

/**
 * Along a ray (mm). The truth is never deeper than the cut: it may hold less material than the
 * oracle only by the oracle's own error (~0.003 mm of the tool and chords per wall the ray crosses,
 * more where it grazes a wall). It may hold more where
 * it is conservative: helix chords taken `CHORD_TOL` narrower, a shaped tool's sloped piece at
 * its highest tip (`Z_STEP` along the axis, more across it near the tip), multiplied on a ray
 * that grazes a curved wall.
 */
const DEEPER_TOL = 0.03
const SHALLOW_TOL = 0.15

/** The stock left by the ops (Manifold), and the removed volume. */
const oracle = (ops: readonly Op[]) =>
  oracleSolid(
    wasm,
    STOCK,
    ops.map((o) => ({ frame: faceSetupFrame(o.direction, STOCK), tool: o.tool, moves: o.moves })),
  )
const oracleRay = (solid: Manifold, axis: RayAxis, centre: readonly [number, number]) =>
  rayOf(wasm, STOCK, solid, axis, centre)

describe('the tri-dexel against the Manifold oracle (side setups)', () => {
  for (const fx of FIXTURES)
    it(
      fx.name,
      () => {
        const sim = expectOk(simulateStock(inputOf(fx.ops)))
        const model = sim.model
        expect(model.families.map((f) => f.axis)).toEqual(['z', 'x', 'y'])
        const { solid, removed, lo, hi } = oracle(fx.ops)
        const box = STOCK.length * STOCK.width * STOCK.thickness
        // the removed volume, per family and their mean
        const families = {
          z: box - model.z.volume(),
          x: box - model.x!.volume(),
          y: box - model.y!.volume(),
        }
        for (const [axis, v] of Object.entries(families))
          expect(
            Math.abs(v - removed) / removed,
            `${axis} removed ${v} vs ${removed}`,
          ).toBeLessThan(0.03)
        expect(Math.abs(box - model.volume() - removed) / removed).toBeLessThan(0.02)
        // SM-10f: the drawn surface removes what the solid does (within 0.2 % measured)
        const drawn = box - meshVolume(dexelMesh(model))
        expect(Math.abs(drawn - removed) / removed, `drawn ${drawn} vs ${removed}`).toBeLessThan(
          0.01,
        )
        // rays of every family: those the cut reached, and a few elsewhere
        const next = lcg(fx.name.length * 7919)
        let checked = 0
        let touched = 0
        for (const fam of model.families) {
          const [fp, fq] = CROSS_AXES[fam.axis]
          // most rays through the removed material's box (a cell past it), a few anywhere
          const pick = (n: number, axis: number, near: boolean) => {
            if (!near) return Math.floor(next() * n)
            const k0 = Math.max(0, Math.floor(lo[axis]! / CELL) - 1)
            const k1 = Math.min(n - 1, Math.ceil(hi[axis]! / CELL) + 1)
            return k0 + Math.floor(next() * (k1 - k0 + 1))
          }
          for (let n = 0; n < 60; n++) {
            const near = n % 6 !== 0
            const i = pick(fam.nu, fp, near)
            const j = pick(fam.nv, fq, near)
            const ivs = model.intervals(fam.axis, i, j)
            const len = ivs.reduce((s, [a, b]) => s + b - a, 0)
            const centre = [(i + 0.5) * CELL, (j + 0.5) * CELL] as const
            const [p, q] = CROSS_AXES[fam.axis]
            const sizes = [STOCK.length, STOCK.width, STOCK.thickness]
            // a border ray's centre may lie past the stock: the oracle has nothing there
            if (centre[0] > sizes[p]! || centre[1] > sizes[q]!) continue
            const o = oracleRay(solid, fam.axis, centre)
            const full = sizes[['x', 'y', 'z'].indexOf(fam.axis)]!
            if (o.length < full - 1e-6) touched++
            checked++
            const where = `${fam.axis} ray (${i}, ${j}) at ${centre.join(', ')}: ${JSON.stringify(ivs)} vs ${JSON.stringify(o)}`
            expect(o.length - len, where).toBeLessThan(DEEPER_TOL)
            expect(len - o.length, where).toBeLessThan(SHALLOW_TOL)
            if (ivs.length > 0) {
              expect(Math.abs(ivs[0]![0] - o.lo), where).toBeLessThan(SHALLOW_TOL)
              expect(Math.abs(ivs.at(-1)![1] - o.hi), where).toBeLessThan(SHALLOW_TOL)
            }
          }
        }
        expect(checked).toBeGreaterThan(100)
        expect(touched).toBeGreaterThan(0)
        solid.delete()
      },
      120_000,
    )
})
