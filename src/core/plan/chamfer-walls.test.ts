// @module-tag heavy
// A chamfer tool keeps off every wall that stands around its edge (hardening DF679): the wall of a
// rectangular or a general pocket, the outer wall of a nested recess, a floor fillet, under a
// V-bit, a corner rounding and a ball end mill; a wall that an earlier operation removed refuses
// nothing. The oracle walks the generated moves with the tool's profile past points of the part's
// walls, written here by hand for each design, and knows nothing of the app's rule.
// Spec: docs/modes/hole-slots-and-round-corners.md#the-walls-around-a-chamfer-df679
import { describe, expect, it } from 'vitest'
import type { Toolpath, ToolpathTool } from '../toolpath/model'
import { toolProfile } from '../toolpath/tool-profile'
import {
  ball,
  circle,
  cut,
  intoWalls,
  m4,
  pocket,
  rect,
  round,
  rounding,
  segment,
  vbit,
  walk,
  wall,
  type Run,
  type Vec2,
  type WallPoints,
} from './chamfer-walls.fixture'

const inner = (shape: object, at: object, edge: object) => async (run: Run, p: string) => {
  await pocket(run, p, at, '4')
  await pocket(run, p, shape, '4', { on: 'pocket1.floor' })
  await run('design.edgeBreak.add', { partId: p, targets: [{ edgeOf: 'pocket2' }], ...edge })
}
const smallRounding = { ...rounding, name: 'Round-over R2 Ø8', diameter: '8' }
const r3 = { cornerRadius: '3' }
/** The wall of a round recess of radius 14.2 with a 2 mm floor fillet, its floor at −4. */
const filleted = Array.from({ length: 21 }, (_, i): WallPoints => {
  const y = i / 10
  return { z: y - 4, at: circle([50, 30], 14.2 - (2 - Math.sqrt(4 - (2 - y) ** 2))) }
})

/**
 * Each: the chamfer's operation, a tool that does not fit, one that does, the design and its walls.
 * Before DF679 the app cut all of them with the first tool, 0.5 to 2.5 mm into the wall
 * (docs/plans/archive/log-2026-12.md, DF679).
 */
const CASES: {
  readonly name: string
  readonly op: string
  readonly refused: object
  readonly fits: object
  readonly build: (run: Run, partId: string) => Promise<unknown>
  readonly walls: readonly WallPoints[]
  /** RE7: how much of the edge the first tool leaves sharp; absent: it is refused. */
  readonly sharp?: number
}[] = [
  {
    name: 'a rectangular pocket',
    op: 'hole1_countersink',
    refused: vbit('16'),
    fits: vbit('10'),
    build: async (run, p) => {
      await pocket(run, p, rect([50, 25.5], '40', '20', r3), '4')
      await m4(run, p, 'pocket1.floor')
    },
    walls: wall(segment([40, 35.5], [60, 35.5]), -4, 0),
  },
  {
    name: 'a turned rectangular pocket',
    op: 'hole1_countersink',
    refused: vbit('16'),
    fits: vbit('10'),
    build: async (run, p) => {
      // turned 45° about (50, 30): its sides 5.5 from the hole
      await pocket(run, p, rect([50, 30], '11', '30', { ...r3, rotation: '45' }), '4')
      await m4(run, p, 'pocket1.floor')
    },
    walls: wall(
      [1, -1].flatMap((s) => {
        const [x, y] = [50 + s * 5.5 * Math.SQRT1_2, 30 + s * 5.5 * Math.SQRT1_2]
        return segment([x - 5, y + 5], [x + 5, y - 5])
      }),
      -4,
      0,
    ),
  },
  {
    name: "a nested recess's outer wall",
    op: 'hole1_countersink',
    refused: vbit('16'),
    fits: vbit('12'),
    build: async (run, p) => {
      await pocket(run, p, round([50, 30], '13'), '4')
      await pocket(run, p, round([50, 30], '12.8'), '0.5', { on: 'pocket1.floor' })
      await m4(run, p, 'pocket2.floor')
    },
    walls: wall(circle([50, 30], 6.5), -4, 0),
  },
  {
    name: 'a floor fillet',
    op: 'edgeBreak1_edge1',
    refused: rounding,
    fits: smallRounding,
    build: async (run, p) => {
      await pocket(run, p, round([50, 30], '28.4'), '4', { floorRadius: '2' })
      await pocket(run, p, round([50, 30], '20'), '4', { on: 'pocket1.floor' })
      await run('design.edgeBreak.add', {
        partId: p,
        form: 'fillet',
        radius: '2',
        targets: [{ edgeOf: 'pocket2' }],
      })
    },
    walls: filleted,
    sharp: 62.8,
  },
  {
    name: 'a corner rounding end mill',
    op: 'edgeBreak1_edge1',
    refused: rounding,
    fits: smallRounding,
    build: inner(round([50, 30], '20'), round([50, 30], '25'), { form: 'fillet', radius: '2' }),
    walls: wall(circle([50, 30], 12.5), -4, 0),
    sharp: 62.8,
  },
  {
    name: 'a ball end mill',
    op: 'edgeBreak1_edge1',
    refused: ball('6'),
    fits: ball('3'),
    build: inner(round([50, 30], '20'), round([50, 30], '26'), { form: 'fillet', radius: '2' }),
    walls: wall(circle([50, 30], 13), -4, 0),
    sharp: 62.8,
  },
  {
    name: 'a pocket off the centre of its recess',
    op: 'edgeBreak1_edge1',
    refused: vbit('12'),
    fits: vbit('5.9'),
    build: inner(rect([50, 32], '20', '20', r3), rect([50, 30], '40', '30', r3), { width: '1' }),
    walls: wall(segment([35, 45], [65, 45]), -4, 0),
    // the back side and part of its corners
    sharp: 21.3,
  },
  {
    name: 'the end of a corner lift',
    op: 'edgeBreak1_edge1',
    refused: vbit('8'),
    fits: vbit('5.9'),
    build: inner(
      rect([50, 30], '20', '20', { cornerRadius: '0' }),
      rect([50, 30], '30', '30', r3),
      { width: '2', cornerLift: true },
    ),
    walls: wall(segment([38, 45], [62, 45]), -4, 0),
    // the lifts of the four corners
    sharp: 11.3,
  },
]

describe('the walls around a chamfer (DF679)', () => {
  for (const c of CASES)
    it(`${c.name}: refuses the tool that would cut it, cuts clear with the one that fits`, async () => {
      const no = await cut(c.op, c.refused, c.build)
      if (c.sharp !== undefined) {
        // RE7: along an edge the stretch beside the wall stays sharp, the rest is cut
        expect(no.errors).toEqual([])
        expect(no.sharp).toBeCloseTo(c.sharp, 0)
        expect(intoWalls(no.toolpath!, no.mill, c.walls)).toBeLessThanOrEqual(0.02)
      } else {
        expect(no.errors).toContain('recess')
        expect(no.toolpath).toBeUndefined()
      }
      const yes = await cut(c.op, c.fits, c.build)
      expect(yes.errors).toEqual([])
      expect(intoWalls(yes.toolpath!, yes.mill, c.walls)).toBeLessThanOrEqual(0.011)
    })

  // DF710: the generator got the nearest wall only, so its ring stayed on the edge
  it("a contour moves in for a nested recess's outer wall, not only for the nearest one", async () => {
    const nested = CASES.find((c) => c.name === "a nested recess's outer wall")!
    const r = await cut(nested.op, vbit('12'), nested.build, { entry: 'contour' })
    expect(r.errors).toEqual([])
    expect(r.strategy).toMatchObject({ kind: 'chamfer', entry: 'contour' })
    expect(intoWalls(r.toolpath!, r.mill, nested.walls)).toBeLessThanOrEqual(0.011)
  })

  it('a wall that an earlier pocket took, or that lies off the stock, refuses nothing', async () => {
    const gone = await cut('hole1_countersink', vbit('12'), async (run, p) => {
      await pocket(run, p, round([50, 30], '10.36'), '2')
      await pocket(run, p, rect([50, 30], '30', '30', r3), '2')
      await m4(run, p, 'pocket1.floor')
    })
    expect(gone.errors).toEqual([])
    expect(gone.toolpath).toBeDefined()
    // a band open at the front: 5.5 to its wall, the hole's chamfer 0.8 from the stock's edge
    const open = await cut('hole1_countersink', vbit('10'), async (run, p) => {
      await pocket(run, p, rect([50, 1], '100', '20', r3), '2')
      await run('design.hole.add', {
        partId: p,
        type: 'countersink',
        fastener: 'M4',
        on: 'pocket1.floor',
        center: ['50', '5.5'],
      })
    })
    expect(open.errors).toEqual([])
    expect(open.toolpath).toBeDefined()
  })
})

/** The lowest the tool's surface comes over `q` on the fed moves (∞: never over it). */
function cutDownTo(tp: Toolpath, tool: ToolpathTool, q: Vec2): number {
  const p = toolProfile(tool)
  let low = Infinity
  walk(tp, 2880, ([x, y, z]) => {
    const r = Math.hypot(q[0] - x, q[1] - y)
    if (r <= p.radius) low = Math.min(low, z + p.surface(r))
  })
  return low
}

describe('a bevel in levels beside a wall (DF680)', () => {
  const quarter = vbit('1/4"', { name: 'V-bit 1/4' })
  const depths = (tp: Toolpath) => [
    ...new Set(
      tp.passes
        .flatMap((p) => p.moves)
        .flatMap((m) =>
          (m.kind === 'line' || m.kind === 'arc') && m.role === 'cut' ? [m.to[2]] : [],
        ),
    ),
  ]

  // M6: hole Ø6.4, countersink Ø13.84, recess Ø14.84 × 2
  it.each([
    ['round', {}, [0, 1], undefined],
    ['slotted', { slotLength: '10' }, [0, 1], undefined],
    ['in a recess as wide as the countersink', { cbDiameter: '13.84' }, [0, 1], 6.92],
  ] as const)(
    'M6 with the 1/4" V-bit, %s: the designed cone, the wall untouched',
    async (_name, hole, dir, wide) => {
      const recess = wide ?? 7.42
      const r = await cut('hole1_countersink', quarter, async (run, p) => {
        await run('design.hole.add', {
          partId: p,
          type: 'recessedCountersink',
          fastener: 'M6',
          fit: 'close',
          center: ['50', '30'],
          ...hole,
        })
      })
      expect(r.errors).toEqual([])
      const at = (rho: number): Vec2 => [50 + dir[0] * rho, 30 + dir[1] * rho]
      for (let i = 0; i <= 60; i++) {
        const rho = 3.2 + (3.72 * i) / 60
        // the cone: from 3.72 below the recess floor at the hole up to the floor at the rim
        const z = -2 - 3.72 + (rho - 3.2)
        expect(Math.abs(cutDownTo(r.toolpath!, r.mill, at(rho)) - z), `at ${rho}`).toBeLessThan(
          0.02,
        )
      }
      // the wall and everything outside it: never below the face
      for (const out of [0.011, 0.1, 0.5, 1, 2])
        expect(cutDownTo(r.toolpath!, r.mill, at(recess + out))).toBeGreaterThanOrEqual(0)
      const z = depths(r.toolpath!)
      // DF886: the deepest level's point 0.5 mm below the bevel, in the hole
      expect(Math.min(...z)).toBeCloseTo(-6.22, 6)
      // DF950: after it the last position, its widest part over the rim, under the recess's wall
      // at most half of what the wall leaves (none: the wall as wide as the countersink)
      const over = z.at(-1)! + 3.175 - -2
      expect(over).toBeCloseTo(Math.min(0.3175, (recess - 6.92) / 2), 6)
      if (r.strategy.kind !== 'chamfer') throw new Error('no chamfer')
      expect(r.strategy.cutDepth).toBeCloseTo(4.22, 6)
      // the feeds see one of the levels the bevel would be cut in from the top, no deeper than the
      // cutting edge less its cusp
      expect(r.strategy.passDepth).toBeLessThanOrEqual(3.175 / 2 + 1e-6)
      expect(r.strategy.passDepth).toBeGreaterThanOrEqual(3.72 / 3 - 1e-6)
    },
  )

  it('a plain countersink, not roughed: layers down in the hole, then up the cone (DF950)', async () => {
    const r = await cut(
      'hole1_countersink',
      quarter,
      async (run, p) => {
        await run('design.hole.add', {
          partId: p,
          type: 'countersink',
          fastener: 'M6',
          fit: 'close',
          center: ['50', '30'],
        })
      },
      {},
      async (s, planId) => {
        // without the roughing it gets (DF954)
        const pass = s
          .plan(planId)
          .setups.flatMap((x) => x.passes)
          .find((x) => x.type === 'rough')!
        await s.run('plan.operation.update', {
          planId,
          planOperationId: pass.targets[0]!.op,
          passes: [{ type: 'rough', remove: true }],
        })
      },
    )
    expect(r.errors).toEqual([])
    // the point 0.5 mm below the bevel's line, in the hole, at 3.72 · √(i / 5); then with the cone's
    // widest part 0.1 of its height over the face. The third layer goes over 0.5 mm across with the
    // cone full, so it takes two passes (DF1343)
    const z = [1, 2, 3, 4, 5].map((i) => -0.5 - 3.72 * Math.sqrt(i / 5))
    z.splice(2, 0, (z[1]! + z[2]!) / 2)
    expect(depths(r.toolpath!).map((v) => +v.toFixed(4))).toEqual(
      [...z, -3.175 * 0.9].map((v) => +v.toFixed(4)),
    )
  })
})
