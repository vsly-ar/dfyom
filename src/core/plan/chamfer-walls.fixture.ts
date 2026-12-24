/**
 * The oracle of the chamfer wall tests (hardening DF679, DF709): designs planned and generated, the
 * moves walked with the tool's profile past points of the part's walls written by hand. It knows
 * nothing of the app's rule.
 * Spec: docs/modes/hole-slots-and-round-corners.md#the-walls-around-a-chamfer-df679
 */
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { fakeClock, uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import { createEvaluationScheduler } from '../design/evaluation'
import { runKey } from '../geometry/edge-break-bevels'
import type { PartEdge } from '../geometry/part-edges'
import { chamferEdges } from '../toolpath/requests/chamfer-edges'
import { planOperationInputs } from './inputs'
import { machinedDoc } from './left-out'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { loadManifold } from '../geometry/manifold'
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

export type Vec2 = readonly [number, number]
/** Points of the part's wall (stock frame, the stock top at 0) at one height. */
export interface WallPoints {
  readonly z: number
  readonly at: readonly Vec2[]
}
/** A vertical wall from `lo` to `hi` along `at`. */
export const wall = (at: readonly Vec2[], lo: number, hi: number): WallPoints[] =>
  Array.from({ length: 21 }, (_, i) => ({ z: lo + ((hi - lo) * i) / 20, at }))
export const circle = (c: Vec2, r: number): Vec2[] =>
  Array.from({ length: 360 }, (_, i) => [
    c[0] + r * Math.cos((i * Math.PI) / 180),
    c[1] + r * Math.sin((i * Math.PI) / 180),
  ])
export const segment = (a: Vec2, b: Vec2): Vec2[] =>
  Array.from({ length: 201 }, (_, i) => [
    a[0] + ((b[0] - a[0]) * i) / 200,
    a[1] + ((b[1] - a[1]) * i) / 200,
  ])

/** The tool's radius `h` above its tip, from its profile (the widest ρ no higher than `h`). */
export function halfWidth(tool: ToolpathTool, h: number): number {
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

export type Point = readonly [number, number, number]

/**
 * Visits points of the tip along the fed moves, `least` + 1 a move; `all`: the rapids too, the
 * points at most `step` mm apart.
 */
export function walk(
  tp: Toolpath,
  least: number,
  visit: (p: Point) => void,
  all = false,
  step = 0.25,
): void {
  let from: Point | undefined
  for (const pass of tp.passes)
    for (const m of pass.moves) {
      if (m.kind === 'drill') continue
      const to = m.to
      if ((all || m.kind !== 'rapid') && from !== undefined) {
        const length =
          m.kind === 'arc'
            ? 2 * Math.PI * Math.hypot(to[0] - m.center[0], to[1] - m.center[1])
            : Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2])
        const n = all ? Math.max(least, Math.ceil(length / step)) : least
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
      }
      from = to
    }
}

/** The deepest the tool goes into the walls on its moves, rapids too (mm; negative: it stays clear). */
export function intoWalls(tp: Toolpath, tool: ToolpathTool, walls: readonly WallPoints[]): number {
  let worst = -Infinity
  walk(
    tp,
    24,
    (p) => {
      for (const w of walls) {
        if (w.z < p[2]) continue
        const r = halfWidth(tool, w.z - p[2])
        for (const q of w.at) worst = Math.max(worst, r - Math.hypot(q[0] - p[0], q[1] - p[1]))
      }
    },
    true,
  )
  return worst
}

/**
 * How the surface the moves leave lies over the points `part` of the designed part (DF714): the
 * deepest cut below one and the most left over one (mm; Infinity: the tool never came there).
 */
export function surfaceOver(
  tp: Toolpath,
  tool: ToolpathTool,
  part: readonly Point[],
): { below: number; left: number } {
  const { radius, surface } = toolProfile(tool)
  const cell = (v: number) => Math.floor(v / radius)
  const near = new Map<string, Point[]>()
  walk(
    tp,
    1,
    (p) => {
      const key = `${cell(p[0])},${cell(p[1])}`
      const list = near.get(key)
      if (list === undefined) near.set(key, [p])
      else list.push(p)
    },
    true,
  )
  let [below, left] = [-Infinity, -Infinity]
  for (const [x, y, z] of part) {
    let low = Infinity
    for (const i of [-1, 0, 1])
      for (const j of [-1, 0, 1])
        for (const p of near.get(`${cell(x) + i},${cell(y) + j}`) ?? []) {
          const d = Math.hypot(p[0] - x, p[1] - y)
          if (d < radius - 1e-9) low = Math.min(low, p[2] + surface(d))
        }
    below = Math.max(below, z - low)
    left = Math.max(left, low - z)
  }
  return { below, left }
}

export type Run = (name: string, args: object) => Promise<unknown>

export const vbit = (diameter: string, extra: object = {}) => ({
  name: `V-bit ${diameter}`,
  type: 'chamferMill',
  diameter,
  angle: '90',
  fluteLength: '10',
  ...extra,
})
export const rounding = {
  name: 'Round-over R2',
  type: 'cornerRoundingMill',
  diameter: '10',
  cornerRadius: '2',
  tipDiameter: '4',
  fluteLength: '10',
}
/** A corner rounding end mill of DC `diameter`, its round `radius` over a pilot of Ø `tip`. */
export const roundingMill = (diameter: number, radius: number, tip: number) => ({
  ...rounding,
  name: `Round-over R${radius} Ø${diameter}`,
  diameter: String(diameter),
  cornerRadius: String(radius),
  tipDiameter: String(tip),
})
export const ball = (diameter: string) => ({
  name: `Ball ${diameter}`,
  type: 'ballEndMill',
  diameter,
  fluteLength: '20',
})

/** A design by `build`, planned, `tool` on the chamfer `op`: the errors, and its toolpath if any. */
export async function cut(
  op: string,
  tool: object,
  build: (run: Run, partId: string) => Promise<unknown>,
  params: object = {},
  /** Changes the plan after the tool is set. */
  change?: (s: Awaited<ReturnType<typeof planSetup>>, planId: string) => Promise<unknown>,
  /** Without the part's evaluation: the rules of before RE7. */
  evaluated = true,
  thickness = '20',
  solids: typeof loadManifold = loadManifold,
) {
  // RE7: the walls around an edge are those of the evaluated part
  const workers = createInProcessWorkers({ region2d: () => Ok(region2d), solids })
  const evaluations = createEvaluationScheduler({ workers, clock: fakeClock(0), region2d })
  const s = await planSetup({
    part: false,
    stock: testStock(thickness),
    services: {
      region2d,
      toolpaths: createToolpathCache(),
      workers,
      ...(evaluated ? { evaluations } : {}),
    },
  })
  if (evaluated) evaluations.attach(s.d)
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
  await change?.(s, planId)
  const found = (
    s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
  ).warnings.filter((w) => w.planOperationId === planOp.id)
  const errors = found.filter((w) => w.severity === 'error').map((w) => w.rule)
  const warnings = found.filter((w) => w.severity === 'warning')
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
  if (out.isErr()) return { errors, warnings, mill, strategy }
  const { jobId } = out.unwrap().value as { jobId: string }
  const job = await s.d.job(jobId).unwrap().result
  if (job.isErr()) return { errors, warnings, mill, strategy }
  const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId: planOp.id }) as {
    toolpath: Toolpath | null
  }
  // a chamfer the plan leaves out has none
  if (toolpath === null) return { errors, warnings, mill, strategy }
  const planOperationId = planOp.id
  /** RE7: how much of the edge stays sharp (mm). */
  const sharp = (toolpath.sharp ?? []).reduce((n, x) => n + x.length, 0)
  return {
    errors,
    warnings,
    mill,
    strategy,
    toolpath,
    sharp,
    setup: s,
    planId,
    planOperationId,
    evaluations,
  }
}

export const pocket = (
  run: Run,
  partId: string,
  shape: object,
  depth: string,
  extra: object = {},
) => run('design.pocket.add', { partId, shape, depth, ...extra })
export const rect = (center: Vec2, length: string, width: string, extra: object = {}) => ({
  kind: 'rectangle',
  center: center.map(String),
  length,
  width,
  ...extra,
})
export const round = (center: Vec2, diameter: string) => ({
  kind: 'circle',
  center: center.map(String),
  diameter,
})
/** An M4 countersink (Ø4.5 → Ø9.36) on `on` at (50, 30). */
export const m4 = (run: Run, partId: string, on: string, extra: object = {}) =>
  run('design.hole.add', {
    partId,
    type: 'countersink',
    fastener: 'M4',
    on,
    center: ['50', '30'],
    ...extra,
  })

/** DF1336: the runs along the walls of chamfer `op` whose bevel cannot be made. */
export function unmadeRuns(r: Awaited<ReturnType<typeof cut>>, op: string): readonly PartEdge[] {
  const { evaluation } = r.evaluations!.planState!(r.setup!.d.doc, r.planId!)
  const kept = new Set(evaluation!.breaks.find((b) => b.operation === op)!.runs!.map(runKey))
  const own = r
    .setup!.plan(r.planId!)
    .design.part.operations.find((o) => o.id === op && o.kind === 'chamfer') as { edgeOf: string }
  const walls = new Set(
    evaluation!.breaks.find((b) => b.operation === op)!.runs!.map((x) => x.direction),
  )
  return evaluation!.edges
    .find((g) => g.operations.includes(op))!
    .runs!.filter(
      (x) => walls.has(x.direction) && x.wall.startsWith(`${own.edgeOf}.`) && !kept.has(runKey(x)),
    )
}

/**
 * RE8: how the surface that `r`'s toolpath leaves lies over the evaluated part beside the edges of
 * chamfer `op`, `width` wide: the deepest cut below it anywhere the tool reaches, and the most left
 * on the bevel further than `ends` from the ends of its runs (mm). `unmade`: only beside the runs
 * whose bevel cannot be made (DF1336).
 */
export function overPart(
  r: Awaited<ReturnType<typeof cut>>,
  op: string,
  width: number,
  ends = Infinity,
  unmade = false,
): { below: number; left: number; at: Point; leftAt: Point } {
  const doc = machinedDoc(r.setup!.d.doc, r.planId!, { evaluations: r.evaluations! })
  const input = expectOk(planOperationInputs(doc, r.planId!, [r.planOperationId!], region2d)).find(
    (i) => i.planOperationId === r.planOperationId,
  )!
  const { length, width: across, thickness } = input.stock
  const stock = {
    length: length.canonical,
    width: across.canonical,
    thickness: thickness.canonical,
  }
  const kept = input.edges!.get(op)!
  const runs = unmade ? unmadeRuns(r, op) : kept
  const { part } = chamferEdges(runs, input.partMesh!, [], '+z', stock, r.mill.diameter + width)
  const top = (x: number, y: number): number => {
    let z = -Infinity
    for (let k = 0; k < part.length; k += 9) {
      const p = (i: number) => part[k + i]!
      const area = (p(3) - p(0)) * (p(7) - p(1)) - (p(4) - p(1)) * (p(6) - p(0))
      if (Math.abs(area) < 1e-9) continue
      const u = ((x - p(0)) * (p(7) - p(1)) - (y - p(1)) * (p(6) - p(0))) / area
      const v = ((p(3) - p(0)) * (y - p(1)) - (p(4) - p(1)) * (x - p(0))) / area
      if (u < 0 || v < 0 || u + v > 1) continue
      z = Math.max(z, p(2) + u * (p(5) - p(2)) + v * (p(8) - p(2)))
    }
    return z
  }
  const points: { p: Point; bevel: boolean }[] = []
  const tips = runs.flatMap((e) => (e.ends === null ? [] : [e.points[0]!, e.points.at(-1)!]))
  for (const e of runs)
    for (let i = 0; i + 1 < e.points.length; i++) {
      const [a, b] = [e.points[i]!, e.points[i + 1]!]
      const l = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (l < 1e-6) continue
      const into = [(b[1] - a[1]) / l, -(b[0] - a[0]) / l] as const
      const n = Math.max(1, Math.ceil(l / 0.7))
      for (let k = 0; k < n; k++)
        for (let d = 0.03; d < width + 1.5; d += width / 7) {
          const u = (k + 0.5) / n
          const x = a[0] + (b[0] - a[0]) * u + into[0] * d
          const y = a[1] + (b[1] - a[1]) * u + into[1] * d
          const z = top(x, y)
          if (z === -Infinity) continue
          const far = tips.every((t) => Math.hypot(t[0] - x, t[1] - y) > ends)
          points.push({ p: [x, y, z], bevel: d < width - 0.03 && far })
        }
    }
  const cell = r.mill.diameter / 2
  const { surface, radius } = toolProfile(r.mill)
  const near = new Map<string, Point[]>()
  walk(
    r.toolpath!,
    1,
    (p) => {
      const key = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`
      const list = near.get(key)
      if (list === undefined) near.set(key, [p])
      else list.push(p)
    },
    true,
    0.04,
  )
  const out = {
    below: -Infinity,
    left: -Infinity,
    at: [0, 0, 0] as Point,
    leftAt: [0, 0, 0] as Point,
  }
  for (const { p, bevel } of points) {
    let low = Infinity
    for (const i of [-1, 0, 1])
      for (const j of [-1, 0, 1])
        for (const t of near.get(`${Math.floor(p[0] / cell) + i},${Math.floor(p[1] / cell) + j}`) ??
          []) {
          const d = Math.hypot(t[0] - p[0], t[1] - p[1])
          if (d < radius - 1e-9) low = Math.min(low, t[2] + surface(d))
        }
    if (p[2] - low > out.below) [out.below, out.at] = [p[2] - low, p]
    if (bevel && low - p[2] > out.left) [out.left, out.leftAt] = [low - p[2], p]
  }
  return out
}
