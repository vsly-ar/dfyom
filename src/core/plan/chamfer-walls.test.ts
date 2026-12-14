// @module-tag heavy
// A chamfer tool keeps off every wall that stands around its edge (hardening DF679): the wall of a
// rectangular or a general pocket, the outer wall of a nested recess, a floor fillet, under a
// V-bit, a corner rounding and a ball end mill; a wall that an earlier operation removed refuses
// nothing. The oracle walks the generated moves with the tool's profile past points of the part's
// walls, written here by hand for each design, and knows nothing of the app's rule.
// Spec: docs/modes/hole-slots-and-round-corners.md#the-walls-around-a-chamfer-df679
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { createToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath, ToolpathTool } from '../toolpath/model'
import { toolProfile } from '../toolpath/tool-profile'
import type { PlanWarning } from './checks'
import { evaluateOperation } from './evaluate'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'

const ui = uiSource()
const region2d = nodeRegion2d()

type Vec2 = readonly [number, number]
/** Points of the part's wall (stock frame, the stock top at 0) at one height. */
interface WallPoints {
  readonly z: number
  readonly at: readonly Vec2[]
}
/** A vertical wall from `lo` to `hi` along `at`. */
const wall = (at: readonly Vec2[], lo: number, hi: number): WallPoints[] =>
  Array.from({ length: 21 }, (_, i) => ({ z: lo + ((hi - lo) * i) / 20, at }))
const circle = (c: Vec2, r: number): Vec2[] =>
  Array.from({ length: 360 }, (_, i) => [
    c[0] + r * Math.cos((i * Math.PI) / 180),
    c[1] + r * Math.sin((i * Math.PI) / 180),
  ])
const segment = (a: Vec2, b: Vec2): Vec2[] =>
  Array.from({ length: 201 }, (_, i) => [
    a[0] + ((b[0] - a[0]) * i) / 200,
    a[1] + ((b[1] - a[1]) * i) / 200,
  ])

/** The tool's radius `h` above its tip, from its profile (the widest ρ no higher than `h`). */
function halfWidth(tool: ToolpathTool, h: number): number {
  const p = toolProfile(tool)
  if (h < 0) return 0
  if (p.surface(p.radius) <= h) return p.radius
  let [lo, hi] = [0, p.radius]
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2
    if (p.surface(m) <= h) lo = m
    else hi = m
  }
  return lo
}

type Point = readonly [number, number, number]

/** Visits points of the tip along the fed moves, `n` + 1 a move. */
function walk(tp: Toolpath, n: number, visit: (p: Point) => void): void {
  let from: Point | undefined
  for (const pass of tp.passes)
    for (const m of pass.moves) {
      if (m.kind === 'drill') continue
      const to = m.to
      if (m.kind !== 'rapid' && from !== undefined)
        for (let i = 0; i <= n; i++) {
          const z = from[2] + ((to[2] - from[2]) * i) / n
          if (m.kind === 'arc') {
            const r = Math.hypot(to[0] - m.center[0], to[1] - m.center[1])
            const a0 = Math.atan2(from[1] - m.center[1], from[0] - m.center[0])
            const a1 = Math.atan2(to[1] - m.center[1], to[0] - m.center[0])
            let s = m.cw ? a0 - a1 : a1 - a0
            while (s <= 1e-9) s += 2 * Math.PI
            const a = a0 + ((m.cw ? -s : s) * i) / n
            visit([m.center[0] + r * Math.cos(a), m.center[1] + r * Math.sin(a), z])
          } else
            visit([from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n, z])
        }
      from = to
    }
}

/** The deepest the tool goes into the walls on its fed moves (mm; negative: it stays clear). */
function intoWalls(tp: Toolpath, tool: ToolpathTool, walls: readonly WallPoints[]): number {
  let worst = -Infinity
  walk(tp, 24, (p) => {
    for (const w of walls) {
      if (w.z < p[2]) continue
      const r = halfWidth(tool, w.z - p[2])
      for (const q of w.at) worst = Math.max(worst, r - Math.hypot(q[0] - p[0], q[1] - p[1]))
    }
  })
  return worst
}

type Run = (name: string, args: object) => Promise<unknown>

const vbit = (diameter: string, extra: object = {}) => ({
  name: `V-bit ${diameter}`,
  type: 'chamferMill',
  diameter,
  angle: '90',
  fluteLength: '10',
  ...extra,
})
const rounding = {
  name: 'Round-over R2',
  type: 'cornerRoundingMill',
  diameter: '10',
  cornerRadius: '2',
  tipDiameter: '4',
  fluteLength: '10',
}
const ball = (diameter: string) => ({
  name: `Ball ${diameter}`,
  type: 'ballEndMill',
  diameter,
  fluteLength: '20',
})

/** A design by `build`, planned, `tool` on the chamfer `op`: the errors, and its toolpath if any. */
async function cut(
  op: string,
  tool: object,
  build: (run: Run, partId: string) => Promise<unknown>,
  params: object = {},
) {
  const s = await planSetup({
    part: false,
    stock: testStock('20'),
    services: {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    },
  })
  const { id } = (await s.run('library.tool.add', {
    values: { overallLength: '100', fluteCount: '2', toolMaterial: 'carbide', ...tool },
  })) as { id: string }
  await build(s.run, s.partId)
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const planOp = s
    .plan(planId)
    .setups.flatMap((x) => x.operations)
    .find((o) => o.designOperationIds.includes(op))!
  await s.run('plan.tool.assign', { planId, planOperationId: planOp.id, toolLibraryItemId: id })
  await s.run('plan.operation.update', {
    planId,
    planOperationId: planOp.id,
    passes: [
      {
        params,
        feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } },
      },
    ],
  })
  const errors = (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
    .filter((w) => w.planOperationId === planOp.id && w.severity === 'error')
    .map((w) => w.rule)
  const used = s
    .plan(planId)
    .setups.flatMap((x) => x.operations)
    .find((o) => o.id === planOp.id)!
  const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
  const mill = toolpathTool(plan.tools.get(used.tool!)!, used.tool!)
  const { strategy } = evaluateOperation(plan, used, undefined, undefined, region2d)
  const out = await s.d.dispatch(
    'plan.toolpath.generate',
    { planId, planOperationIds: [planOp.id] },
    ui,
  )
  if (out.isErr()) return { errors, mill, strategy }
  const { jobId } = out.unwrap().value as { jobId: string }
  const job = await s.d.job(jobId).unwrap().result
  if (job.isErr()) return { errors, mill, strategy }
  const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId: planOp.id }) as {
    toolpath: Toolpath
  }
  return { errors, mill, strategy, toolpath }
}

const pocket = (run: Run, partId: string, shape: object, depth: string, extra: object = {}) =>
  run('design.pocket.add', { partId, shape, depth, ...extra })
const rect = (center: Vec2, length: string, width: string, extra: object = {}) => ({
  kind: 'rectangle',
  center: center.map(String),
  length,
  width,
  ...extra,
})
const round = (center: Vec2, diameter: string) => ({
  kind: 'circle',
  center: center.map(String),
  diameter,
})
/** An M4 countersink (Ø4.5 → Ø9.36) on `on` at (50, 30). */
const m4 = (run: Run, partId: string, on: string, extra: object = {}) =>
  run('design.hole.add', {
    partId,
    type: 'countersink',
    fastener: 'M4',
    on,
    center: ['50', '30'],
    ...extra,
  })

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
 * (docs/plans/hardening-log.md, DF679).
 */
const CASES: {
  readonly name: string
  readonly op: string
  readonly refused: object
  readonly fits: object
  readonly build: (run: Run, partId: string) => Promise<unknown>
  readonly walls: readonly WallPoints[]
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
  },
  {
    name: 'a corner rounding end mill',
    op: 'edgeBreak1_edge1',
    refused: rounding,
    fits: smallRounding,
    build: inner(round([50, 30], '20'), round([50, 30], '25'), { form: 'fillet', radius: '2' }),
    walls: wall(circle([50, 30], 12.5), -4, 0),
  },
  {
    name: 'a ball end mill',
    op: 'edgeBreak1_edge1',
    refused: ball('6'),
    fits: ball('3'),
    build: inner(round([50, 30], '20'), round([50, 30], '26'), { form: 'fillet', radius: '2' }),
    walls: wall(circle([50, 30], 13), -4, 0),
  },
  {
    name: 'a pocket off the centre of its recess',
    op: 'edgeBreak1_edge1',
    refused: vbit('12'),
    fits: vbit('5.9'),
    build: inner(rect([50, 32], '20', '20', r3), rect([50, 30], '40', '30', r3), { width: '1' }),
    walls: wall(segment([35, 45], [65, 45]), -4, 0),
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
  },
]

describe('the walls around a chamfer (DF679)', () => {
  for (const c of CASES)
    it(`${c.name}: refuses the tool that would cut it, cuts clear with the one that fits`, async () => {
      const no = await cut(c.op, c.refused, c.build)
      expect(no.errors).toContain('recess')
      expect(no.toolpath).toBeUndefined()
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
      expect(z.at(-1)).toBeCloseTo(-5.72, 6)
      if (r.strategy.kind !== 'chamfer') throw new Error('no chamfer')
      expect(r.strategy.cutDepth).toBeCloseTo(3.72, 6)
      // no level deeper than the cutting edge less its cusp: the body stays out of the material
      const steps = [...z].sort((a, b) => b - a).map((x, i, all) => (all[i - 1] ?? -2) - x)
      expect(Math.max(...steps)).toBeLessThanOrEqual(3.175 / 2 + 1e-6)
      // the feeds see the deepest level
      expect(r.strategy.passDepth).toBeCloseTo(Math.max(...steps), 6)
    },
  )

  it('a plain countersink keeps its equal levels', async () => {
    const r = await cut('hole1_countersink', quarter, async (run, p) => {
      await run('design.hole.add', {
        partId: p,
        type: 'countersink',
        fastener: 'M6',
        fit: 'close',
        center: ['50', '30'],
      })
    })
    expect(r.errors).toEqual([])
    expect(depths(r.toolpath!).map((z) => +z.toFixed(4))).toEqual([-1.24, -2.48, -3.72])
  })
})
