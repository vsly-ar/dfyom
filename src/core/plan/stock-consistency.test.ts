// @module-tag heavy
// Claims against the simulated cut (architecture review of the material models, recommendation 3):
// for every plan of a corpus (stacked pockets and partial cover, a pattern on a pattern's floor,
// the cut-state scenarios – hand marks, C4's deepened, enlarged and one-way lengthened pocket
// (DF271), DF246's widened Clones,
// DF249's two runs, DF250's added copy and stacked recut – and the enclosure programs):
// (a) every level the planner claims cleared before an operation – its material band's top over
//     its region (P1), its partial cover (P1 with the as-cut removals, P2), the `airDown` levels,
//     a stacked pocket's own start level –
//     lies at or above the simulated cut (T2, `simulateHeightmap`) of what really ran before it:
//     the runs' programs as they were exported, then the plan's earlier operations. The as-cut
//     stamps are not swept: they come from the same as-cut geometry as the claims (DF250's bug
//     would hide in both);
// (b) the conservative field (T1, `StockHeights` as the material check cuts it) is at or above T2
//     everywhere (both as material tops, at the stock's bottom at the lowest).
// (c) SM-5: the Z-dexel kernel (`simulateStock`, the truth the display, Run's start and the Plan
//     simulation read) gives T2's ±z maps byte for byte at every boundary checked
//     (docs/architecture/stock-model.md#byte-equality).
// (d) SM-6: the plan's end swept as three families (the tri-dexel, forced: the corpus is ±z only)
//     keeps the Z family's ±z maps byte for byte, every family sees the same solid (volumes within
//     1 %), and the conservative view (`upper`) is at or above the truth on all six faces
//     (docs/architecture/stock-model.md#the-tri-dexel-sm-6).
// (e) SM-7: the material bands read from the region stack (the flag on, the truth of what ran
//     before each operation: the runs' programs less the rework margin, the plan's earlier
//     operations exact) equal P1's wherever both have a band, and the truth refutes no claim
//     (docs/architecture/stock-model.md#the-region-stack-sm-7).
// (f) DF272: no rapid of the program enters material (T2's grid per ±z face, what ran before it).
// Each recut operation's air feed (the proposal's metric, `stock/air-feed.ts`: fed moves removing
// less than 0.01 mm³/mm, move by move on T2's grid) is printed, not asserted, with each plan pass's
// share (DF271: the walls pass's).
// SM-8: the recut scenarios again with every pocket cleared adaptively, the rework reading the
// truth (`truthSeedFlag` on) and not (off, the "before"): (a)–(e) hold, the air feeds are printed
// side by side (docs/architecture/stock-model.md#adaptive-seeding-sm-8).
// Doc: docs/modes/cut-state.md#testing, docs/conventions/testing.md#stock-oracle
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { recutUnits } from '../design/already-cut'
import { unitOfOperation } from '../design/disabled'
import { toGeometryInput } from '../design/geometry-input'
import { localStock, type StockSize } from '../geometry/face'
import { chainBounds, regionArea, type Region } from '../geometry/2d/model'
import { regionContains } from '../geometry/2d/measure'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { OperationGeometry, Vec2, Vec3 } from '../geometry/model'
import { pocketRegion, regionPocket } from '../geometry/outline'
import { COVER_AREA } from '../geometry/region-stack'
import { holeRegion, rectangle, slotRegion, type MaterialCover } from '../geometry/through-depth'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import type { Move, Toolpath, ToolpathTool } from '../toolpath/model'
import {
  CutGrid,
  simulateHeightmap,
  Z_STEP,
  type CutMap,
  type SimulateInput,
  type SimulateSetup,
} from '../toolpath/simulate'
import { toolProfile } from '../toolpath/tool-profile'
import { faceSetupFrame } from '../stock/query'
import { simulateStock } from '../stock/simulate-stock'
import { addAirFeed, airFeed, cuttingAir, NO_AIR_FEED, type AirFeed } from '../stock/air-feed'
import type { TruthBefore } from '../stock/region-stack'
import { STOCK_CELL, StockHeights } from '../toolpath/stock-heights'
import {
  ENCLOSURE_BOTTOM_NC,
  ENCLOSURE_STOCK,
  ENCLOSURE_TOP_NC,
  parseGcode,
  readGcode,
} from '../toolpath/testing/gcode'
import { fromWcs, setupWcs } from '../toolpath/wcs'
import { setupAlignment } from './alignment'
import { cutTest } from './cut'
import type { CutToolpathEntry } from './in-process-stock'
import { loadPlanDTO, type LoadedPlan } from './plan'
import { planSetup, type PlanSetup } from './plan.fixture'
import { setupDirection, setupRotation } from './setups'
import { regionStackFlag, truthSeedFlag } from './flags'
import { opsOf } from './plan.fixture'
import { uiSource } from '../commands/testing'
import { planMaterialBands } from './through'

const region2d = nodeRegion2d()

// ── Plans and what ran ───────────────────────────────────────────────────────────────────────

/** One plan operation's toolpath as the machine runs it (its setup's WCS). */
interface Entry {
  readonly id: string
  readonly designIds: readonly string[]
  readonly setup: string
  readonly direction: SimulateSetup['direction']
  readonly rotation: SimulateSetup['rotation']
  readonly zero: Vec2
  readonly tool: ToolpathTool
  readonly toolpath: Toolpath
  /** Marked already cut: not in the program (a run before cut it). */
  readonly cut: boolean
}

const BLOCK = {
  name: 'Block',
  shape: 'block' as const,
  length: '80',
  width: '50',
  thickness: '12',
  material: { name: 'Walnut', class: 'hardwood' as const },
}
const PLATE = {
  name: 'Aluminium 85 × 25 × 10',
  shape: 'block' as const,
  length: '85',
  width: '25',
  thickness: '10',
  material: { name: '6063A', class: 'aluminum' as const },
}

const rect = (cu: number, cv: number, length: number, width: number, r = 3) => ({
  kind: 'rectangle' as const,
  center: [String(cu), String(cv)],
  length: String(length),
  width: String(width),
  cornerRadius: String(r),
})

/** SM-8: every pocket of the plans made is cleared adaptively (its `clear` pass). */
let adaptivePockets = false

async function start(stock: object) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc, stock })
  return { s, svc }
}

/** A plan of the part under way: its program generated (`exportPlan`), the runs before it. */
class Job {
  /** The programs run so far, in order. */
  readonly runs: Entry[][] = []
  planId = ''

  constructor(
    readonly s: PlanSetup,
    private readonly svc: object,
  ) {}

  async plan(): Promise<void> {
    await this.s.run('project.apply', {})
    if (this.planId === '')
      this.planId = await this.s.create({ machineLibraryItemId: this.s.machineId })
    if (adaptivePockets)
      for (const op of opsOf(this.s.plan(this.planId)))
        // a pocket's; refused for the others (no `clear` pass)
        await this.s.d.dispatch(
          'plan.operation.update',
          {
            planId: this.planId,
            planOperationId: op.id,
            passes: [{ id: `${op.id}.clear`, params: { clearing: 'adaptive' } }],
          },
          uiSource(),
        )
    expectOk(await exportPlan(this.s.d.doc, this.planId, this.svc as never))
  }

  loaded(): LoadedPlan {
    return expectOk(loadPlanDTO(this.s.plan(this.planId), 'mm', 'test'))
  }

  /** Every plan operation's toolpath in machining order (cut ones too, as last generated). */
  entries(): Entry[] {
    const plan = this.loaded()
    const isCut = cutTest(plan.dto.design.part)
    const out: Entry[] = []
    for (const setup of plan.setups)
      for (const op of setup.operations) {
        const got = this.s.query('plan.toolpath.get', {
          planId: this.planId,
          planOperationId: op.id,
        }) as CutToolpathEntry
        const tp = got.toolpath
        const toolId = op.tool ?? tp?.tool
        const tool = toolId === undefined ? undefined : plan.tools.get(toolId)
        if (tp === null || tool === undefined || toolId === undefined) {
          expect(isCut(op), `${op.id} has no toolpath`).toBe(true)
          continue
        }
        out.push({
          id: op.id,
          designIds: op.designOperationIds,
          setup: setup.id,
          direction: setupDirection(setup),
          rotation: setupRotation(setup),
          zero: setupAlignment(plan, setup).zero,
          tool: toolpathTool(tool, toolId),
          toolpath: tp,
          cut: isCut(op),
        })
      }
    return out
  }

  /**
   * The machine runs the program (the operations not cut), then `ids` are marked (by the run, or
   * by hand without `byRun`; `recut` as C4's re-mark).
   */
  async run(ids: string[], opts: { byRun?: boolean; recut?: string[] } = {}): Promise<void> {
    await this.plan()
    this.runs.push(this.entries().filter((e) => !e.cut))
    await this.s.run('design.part.update', {
      partId: this.s.partId,
      alreadyCut: ids,
      ...(opts.byRun === false ? {} : { cutByRun: this.planId }),
      ...(opts.recut === undefined ? {} : { recut: opts.recut }),
    })
    await this.s.run('project.apply', {})
  }
}

// ── Claims (P1, P2) ──────────────────────────────────────────────────────────────────────────

interface Claim {
  readonly op: string
  readonly design: string
  /**
   * `top`: the band's top over the cut's region; `partial`: its partial cover; `start`: a pocket's
   * own `on` level below the stock face (its generator cuts nothing above it).
   */
  readonly kind: 'top' | 'partial' | 'start'
  /** Cleared down to here (z, face frame of `direction`). */
  readonly level: number
  readonly region: Region | 'face'
  readonly direction: SimulateSetup['direction']
  /** An as-cut removal is part of the claim (`airDown`, `PartialCover.asCut`). */
  readonly asCut: boolean
}

/** The region a band's top covers (`materialBands`' target), face frame. */
function targetOf(g: OperationGeometry, stock: StockSize): Region | 'face' | undefined {
  const local = localStock(g.direction ?? '+z', stock)
  const clip = (r: Region) =>
    region2d.intersect(r, rectangle(local.length, local.width)).mapOr(undefined, (x) => x)
  if (g.kind === 'facing')
    return g.region === undefined ? 'face' : clip(pocketRegion(regionPocket(g, g.region)).region)
  if (g.kind === 'pocket') return clip(pocketRegion(g).region)
  if (g.kind === 'profile') return slotRegion(g, stock, region2d)
  if (g.kind === 'drilling') return holeRegion(g, stock, region2d)
  return undefined
}

/** Claims the plan makes, by plan operation; Lines and chamfers (`asCutTops`) are counted apart. */
function claimsOf(plan: LoadedPlan): { claims: Map<string, Claim[]>; skipped: string[] } {
  const stock: StockSize = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const bands = planMaterialBands(plan, region2d)
  const geometry = new Map(
    expectOk(toGeometryInput(plan.part, plan.stock, region2d)).operations.map((g) => [g.id, g]),
  )
  const claims = new Map<string, Claim[]>()
  const skipped: string[] = []
  for (const op of plan.operations)
    for (const design of op.designOperationIds) {
      const b = bands.get(design)
      const g = geometry.get(design)
      if (b === undefined || g === undefined) continue
      const direction = g.direction ?? '+z'
      if ((direction !== '+z' && direction !== '-z') || g.kind === 'line' || g.kind === 'chamfer') {
        skipped.push(`${design} (${g.kind} ${direction})`)
        continue
      }
      const add = (c: Claim) => claims.set(op.id, [...(claims.get(op.id) ?? []), c])
      const base = { op: op.id, design, direction }
      if (b.top !== undefined) {
        const region = targetOf(g, stock)
        if (region !== undefined)
          add({ ...base, kind: 'top', level: b.top, region, asCut: b.airDown === true })
      }
      const p = b.partial
      if (p !== undefined)
        add({ ...base, kind: 'partial', level: p.level, region: p.region, asCut: p.asCut === true })
    }
  // a stacked pocket without a band: its own start
  for (const op of plan.operations)
    for (const design of op.designOperationIds) {
      const g = geometry.get(design)
      if (g?.kind !== 'pocket' || g.onZ > -1e-9 || bands.get(design)?.top !== undefined) continue
      const direction = g.direction ?? '+z'
      const region = targetOf(g, stock)
      if ((direction !== '+z' && direction !== '-z') || region === undefined) continue
      const c: Claim = {
        op: op.id,
        design,
        direction,
        kind: 'start',
        level: g.onZ,
        region,
        asCut: false,
      }
      claims.set(op.id, [...(claims.get(op.id) ?? []), c])
    }
  return { claims, skipped }
}

// ── T2 against the claims ────────────────────────────────────────────────────────────────────

/** Consecutive entries of one setup as `simulateHeightmap`'s setups. */
function simulateSetups(entries: readonly Entry[]): SimulateSetup[] {
  const out: { key: string; setup: SimulateSetup }[] = []
  for (const e of entries) {
    const last = out.at(-1)
    const tp = { tool: e.tool, toolpath: e.toolpath }
    if (last !== undefined && last.key === e.setup) (last.setup.toolpaths as (typeof tp)[]).push(tp)
    else
      out.push({
        key: e.setup,
        setup: { direction: e.direction, rotation: e.rotation, zero: e.zero, toolpaths: [tp] },
      })
  }
  return out.map((x) => x.setup)
}

const stockOf = (plan: LoadedPlan): StockSize => ({
  length: plan.stock.length.canonical,
  width: plan.stock.width.canonical,
  thickness: plan.stock.thickness.canonical,
})

/** The simulation's cell: 0.1 mm on the small test stocks, coarser on larger ones. */
const cellOf = (stock: StockSize) => (stock.length * stock.width <= 10_000 ? 0.1 : 0.25)

interface ClaimResult {
  readonly claim: Claim
  /** Cells checked (centres inside the claim's region eroded by one cell). */
  readonly cells: number
  /** Cells where the simulated material lies above the claim + `Z_STEP`. */
  readonly above: number
  /** The most it lies above the claim (mm; ≤ 0: nowhere). */
  readonly excess: number
}

function checkClaim(map: CutMap, claim: Claim, stock: StockSize): ClaimResult {
  const c = map.cell
  const local = localStock(claim.direction, stock)
  const level = Math.max(-local.thickness, claim.level)
  let inside: (p: Vec2) => boolean
  let i0 = 0
  let i1 = map.nu - 1
  let j0 = 0
  let j1 = map.nv - 1
  if (claim.region === 'face') {
    inside = (p) => p[0] >= c && p[1] >= c && p[0] <= local.length - c && p[1] <= local.width - c
  } else {
    // one cell of tolerance: the region eroded by a cell
    const r = expectOk(region2d.offset(claim.region, c))
    const lo: [number, number] = [Infinity, Infinity]
    const hi: [number, number] = [-Infinity, -Infinity]
    for (const piece of r.pieces) {
      const b = chainBounds(piece.outer.elements)
      if (b === undefined) continue
      lo[0] = Math.min(lo[0], b.min[0])
      lo[1] = Math.min(lo[1], b.min[1])
      hi[0] = Math.max(hi[0], b.max[0])
      hi[1] = Math.max(hi[1], b.max[1])
    }
    if (!(lo[0] <= hi[0])) return { claim, cells: 0, above: 0, excess: -Infinity }
    i0 = Math.max(0, Math.floor(lo[0] / c - 0.5))
    i1 = Math.min(map.nu - 1, Math.ceil(hi[0] / c - 0.5))
    j0 = Math.max(0, Math.floor(lo[1] / c - 0.5))
    j1 = Math.min(map.nv - 1, Math.ceil(hi[1] / c - 0.5))
    inside = (p) => regionContains(r, p)
  }
  let cells = 0
  let above = 0
  let excess = -Infinity
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      if (!inside([(i + 0.5) * c, (j + 0.5) * c])) continue
      cells++
      const d = map.h[j * map.nu + i]! - level
      excess = Math.max(excess, d)
      if (d > Z_STEP) above++
    }
  return { claim, cells, above, excess }
}

// ── The air feed of recut operations (stock oracle) ──────────────────────────────────────────

/** A toolpath from its setup's WCS back in its face frame. */
function faceToolpath(e: Entry, stock: StockSize): Toolpath {
  const wcs = setupWcs(e.direction, e.rotation, stock, e.zero)
  if (wcs === undefined) return e.toolpath
  const xy = (p: Vec2): Vec2 => fromWcs(p, wcs)
  const xyz = (p: Vec3): Vec3 => [...xy([p[0], p[1]]), p[2]]
  const move = (m: Move): Move =>
    m.kind === 'drill'
      ? { ...m, at: xy(m.at) }
      : m.kind === 'arc'
        ? { ...m, to: xyz(m.to), center: xy(m.center) }
        : { ...m, to: xyz(m.to) }
  return {
    ...e.toolpath,
    passes: e.toolpath.passes.map((p) => ({ ...p, moves: p.moves.map(move) })),
  }
}

/** The air feed's cell (mm): a ring of a few hundredths, as DF246's widening, is material. */
const AIR_CELL = 0.05

/**
 * `op`'s air feed after `before` (`airFeed`: fed moves removing less than 0.01 mm³/mm), move by
 * move on T2's grid (`CutGrid`, exact at the cell centres; the stock oracle's heightmap probe took
 * minutes on whole pockets).
 */
function airOf(before: readonly Entry[], op: Entry, stock: StockSize): Air {
  const local = localStock(op.direction, stock)
  const grid = new CutGrid(local.length, local.width, AIR_CELL)
  for (const e of before)
    if (e.direction === op.direction)
      grid.cut(
        toolProfile(e.tool),
        undefined,
        faceToolpath(e, stock).passes.flatMap((p) => p.moves),
      )
  // pass by pass (DF271: the walls pass's own air), the grid lowered as they go
  const byPass: Record<string, AirFeed> = {}
  let total = NO_AIR_FEED
  let from: Vec3 | undefined
  for (const p of faceToolpath(op, stock).passes) {
    const a = airFeed(grid, toolProfile(op.tool), from, p.moves)
    const key = p.passId ?? p.kind
    byPass[key] = addAirFeed(byPass[key] ?? NO_AIR_FEED, a)
    total = addAirFeed(total, a)
    const last = p.moves.at(-1)
    if (last !== undefined)
      from = last.kind === 'drill' ? [last.at[0], last.at[1], last.retract] : last.to
  }
  return { ...total, byPass }
}

/** An operation's air feed, and per plan pass (`passId`, else the pass kind). */
interface Air extends AirFeed {
  readonly byPass: Readonly<Record<string, AirFeed>>
}

/** (f) A rapid removing more than this (mm, the stock oracle's tolerance) is in material. */
const RAPID_DEPTH = 0.01

/**
 * (f) DF272: every rapid of the program (±z faces) against what really ran before it, on T2's
 * grid per face: the runs, then the program's operations in order, each rapid probed (as a feed
 * move, with a tool 2 × `RAPID_DEPTH` narrower on the diameter: a sliver at the disc's edge is
 * the raster's) before the next feed move cuts. Returns the rapids in material (none: clean).
 */
function rapidsInMaterial(
  ran: readonly Entry[],
  program: readonly Entry[],
  stock: StockSize,
): string[] {
  const out: string[] = []
  for (const direction of ['+z', '-z'] as const) {
    const local = localStock(direction, stock)
    const grid = new CutGrid(local.length, local.width, AIR_CELL)
    const fmt = (p: Vec3) => p.map((n) => n.toFixed(3)).join(',')
    for (const e of ran)
      if (e.direction === direction)
        grid.cut(
          toolProfile(e.tool),
          undefined,
          faceToolpath(e, stock).passes.flatMap((p) => p.moves),
        )
    for (const e of program) {
      if (e.direction !== direction) continue
      const profile = toolProfile(e.tool)
      const slim = toolProfile({ ...e.tool, diameter: e.tool.diameter - 2 * RAPID_DEPTH })
      let at: Vec3 | undefined
      for (const m of faceToolpath(e, stock).passes.flatMap((p) => p.moves)) {
        if (m.kind === 'rapid' && at !== undefined) {
          grid.resetStats()
          grid.cut(slim, at, [{ kind: 'line', to: m.to, feed: 1, role: 'approach' }])
          if (grid.stats.depth > RAPID_DEPTH)
            out.push(`${e.id}: rapid to ${fmt(m.to)} ${grid.stats.depth.toFixed(3)} mm deep`)
          at = m.to
        } else at = grid.cut(profile, at, [m]) ?? at
      }
    }
  }
  return out
}

// ── (e) The region stack against P1 ──────────────────────────────────────────────────────────

interface StackResult {
  /** Design operations whose bands differ (P1 vs the stack), with what differs. */
  readonly differ: readonly string[]
  /** Design operations with a band in both. */
  readonly equal: number
  /** Bands only the stack has (the truth knew more) or only P1 has. */
  readonly onlyStack: readonly string[]
  readonly onlyP1: readonly string[]
  /** Claims the truth refuted (design operation: claim). */
  readonly refuted: readonly string[]
}

const near = (a: number | undefined, b: number | undefined) =>
  a === b || (a !== undefined && b !== undefined && Math.abs(a - b) <= 1e-9)

/** What differs between two bands (empty: equal; partial regions within `COVER_AREA`). */
function bandDiff(a: MaterialCover, b: MaterialCover): string[] {
  const out: string[] = []
  if (!near(a.top, b.top)) out.push(`top ${a.top} vs ${b.top}`)
  if (!near(a.bottom, b.bottom)) out.push(`bottom ${a.bottom} vs ${b.bottom}`)
  if (a.airDown !== b.airDown) out.push(`airDown ${a.airDown} vs ${b.airDown}`)
  const p = a.partial
  const q = b.partial
  if ((p === undefined) !== (q === undefined)) out.push(`partial ${p?.level} vs ${q?.level}`)
  else if (p !== undefined && q !== undefined) {
    if (!near(p.level, q.level)) out.push(`partial level ${p.level} vs ${q.level}`)
    if (p.asCut !== q.asCut) out.push(`partial asCut ${p.asCut} vs ${q.asCut}`)
    const ab = expectOk(region2d.difference(p.region, q.region))
    const ba = expectOk(region2d.difference(q.region, p.region))
    const d = regionArea(ab) + regionArea(ba)
    if (d > COVER_AREA) out.push(`partial region differs by ${d.toFixed(4)} mm²`)
  }
  return out
}

/** (e) P1's bands against the region stack's with the truth of what ran before each operation. */
function stackAgrees(
  plan: LoadedPlan,
  truth: (designOperationId: string) => TruthBefore | undefined,
): StackResult {
  const p1 = planMaterialBands(plan, region2d)
  const refuted: string[] = []
  const was = regionStackFlag.bands
  regionStackFlag.bands = true
  let stack: ReadonlyMap<string, MaterialCover>
  try {
    stack = planMaterialBands(plan, region2d, {
      before: truth,
      refuted: (op, claim) => refuted.push(`${op.id}: ${claim}`),
    })
  } finally {
    regionStackFlag.bands = was
  }
  const differ: string[] = []
  let equal = 0
  for (const [id, a] of p1) {
    const b = stack.get(id)
    if (b === undefined) continue
    const d = bandDiff(a, b)
    if (d.length === 0) equal++
    else differ.push(`${id}: ${d.join(', ')}`)
  }
  return {
    differ,
    equal,
    onlyStack: [...stack.keys()].filter((k) => !p1.has(k)),
    onlyP1: [...p1.keys()].filter((k) => !stack.has(k)),
    refuted,
  }
}

// ── T1 against T2 ────────────────────────────────────────────────────────────────────────────

interface FieldResult {
  readonly direction: string
  readonly cells: number
  /** Cells where T1 lies below T2 by more than `Z_STEP` (T1 not conservative). */
  readonly below: number
  /** The most T1 lies below T2 (mm). */
  readonly worst: number
  readonly where?: Vec2
}

/** T1 (`StockHeights` as the material check cuts it) against T2, per ±z face, at `STOCK_CELL`. */
function fieldsAgree(
  entries: readonly { tool: ToolpathTool; toolpath: Toolpath; direction: Entry['direction'] }[],
  setups: readonly SimulateSetup[],
  stock: StockSize,
): FieldResult[] {
  const maps = expectOk(simulateHeightmap({ stock, cell: STOCK_CELL, setups }))
  const out: FieldResult[] = []
  for (const m of maps) {
    if (m.direction !== '+z' && m.direction !== '-z') continue
    const local = localStock(m.direction, stock)
    const size: Vec2 = [local.length, local.width]
    const f = new StockHeights(size, { minX: 0, minY: 0, maxX: size[0], maxY: size[1] }, STOCK_CELL)
    for (const e of entries)
      if (e.direction === m.direction)
        f.cut(
          e.tool,
          undefined,
          e.toolpath.passes.flatMap((p) => p.moves),
          -Infinity,
        )
    let below = 0
    let worst = 0
    let where: Vec2 | undefined
    for (let j = 0; j < m.nv; j++)
      for (let i = 0; i < m.nu; i++) {
        const p: Vec2 = [(i + 0.5) * m.cell, (j + 0.5) * m.cell]
        const k = f.cellAt(p[0], p[1])
        if (k < 0) continue
        const t1 = Math.max(-local.thickness, f.height(k))
        const d = m.h[j * m.nu + i]! - t1
        if (d > Z_STEP) {
          below++
          if (d > worst) {
            worst = d
            where = p
          }
        }
      }
    out.push({
      direction: m.direction,
      cells: m.nu * m.nv,
      below,
      worst,
      ...(where ? { where } : {}),
    })
  }
  return out
}

// ── The check of one plan ────────────────────────────────────────────────────────────────────

interface Report {
  readonly claims: readonly ClaimResult[]
  readonly skipped: readonly string[]
  readonly air: readonly { op: string; air: Air; seconds: number }[]
  /** (e), absent for programs without a plan. */
  readonly stack?: StackResult
  readonly fields: readonly FieldResult[]
  /** (c): per boundary checked and ±z face, whether the kernel's map equals T2's byte for byte. */
  readonly kernel: readonly KernelResult[]
  /** (d): what the three-family sweep of the end got wrong (empty: nothing). */
  readonly tri: readonly string[]
  /** (f): the program's rapids in material (empty: none). */
  readonly rapids: readonly string[]
}

interface KernelResult {
  readonly at: string
  readonly direction: '+z' | '-z'
  readonly equal: boolean
}

const bytesOf = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)

/** (c) the kernel's ±z maps against T2's (`maps`, of the same input). */
function kernelAgrees(at: string, input: SimulateInput, maps: readonly CutMap[]): KernelResult[] {
  const kernel = expectOk(simulateStock(input)).model.faceMaps()
  const out: KernelResult[] = []
  for (const m of maps) {
    if (m.direction !== '+z' && m.direction !== '-z') continue
    const k = kernel.find((x) => x.direction === m.direction)
    // all corpus stocks are whole numbers of cells: the −z grid is not shifted (one grid)
    const equal =
      k !== undefined &&
      k.origin[0] === 0 &&
      k.origin[1] === 0 &&
      bytesOf(k.h).equals(bytesOf(m.h)) &&
      bytesOf(k.by).equals(bytesOf(m.by))
    out.push({ at, direction: m.direction, equal })
  }
  // and nothing on a face T2 left uncut
  for (const k of kernel)
    if (!maps.some((m) => m.direction === k.direction))
      out.push({ at, direction: k.direction, equal: false })
  return out
}

/** (d) the end swept into three families against the Z family alone. */
function triAgrees(input: SimulateInput): string[] {
  const z = expectOk(simulateStock(input, { families: 'z' })).model
  const tri = expectOk(simulateStock(input, { families: 'xyz' })).model
  const out: string[] = []
  const zMaps = z.faceMaps()
  for (const m of tri.faceMaps()) {
    const k = zMaps.find((x) => x.direction === m.direction)
    if (
      k === undefined ||
      !bytesOf(k.h).equals(bytesOf(m.h)) ||
      !bytesOf(k.by).equals(bytesOf(m.by))
    )
      out.push(`${m.direction} map differs from the Z family's`)
  }
  const v = tri.volume()
  for (const [axis, fv] of [
    ['z', tri.z.volume()],
    ['x', tri.x!.volume()],
    ['y', tri.y!.volume()],
  ] as const)
    if (Math.abs(fv - v) > 0.01 * v) out.push(`the ${axis} family's volume ${fv} vs ${v}`)
  for (const d of ['+z', '-z', '+x', '-x', '+y', '-y'] as const) {
    const f = faceSetupFrame(d, input.stock)
    const s = tri.heightField(f, { mode: 'sample' })!
    const u = tri.heightField(f, { mode: 'upper' })!
    let below = 0
    for (let k = 0; k < s.h.length; k++) if (u.h[k]! < s.h[k]! - 1e-6) below++
    if (below > 0) out.push(`upper below the truth on ${d} at ${below} cells`)
  }
  return out
}

function check(job: Job): Report {
  const plan = job.loaded()
  const stock = stockOf(plan)
  const all = job.entries()
  const ran = job.runs.flat()
  const program = all.filter((e) => !e.cut)
  const { claims, skipped } = claimsOf(plan)
  const units = recutUnits(plan.dto.design.part)
  const cell = cellOf(stock)
  const results: ClaimResult[] = []
  const kernel: KernelResult[] = []
  const air: { op: string; air: Air; seconds: number }[] = []
  // (e) the truth before each design operation: the runs (less the rework margin) and the plan's
  // earlier operations (exact), each swept on the uncut stock
  const runs = expectOk(simulateStock({ stock, cell, setups: simulateSetups(ran) })).model
  const truthOf = new Map<string, TruthBefore>()
  const truth = (designId: string): TruthBefore | undefined => {
    const op = plan.operations.find((o) => o.designOperationIds.includes(designId))
    if (op === undefined) return undefined
    let t = truthOf.get(op.id)
    if (t === undefined) {
      const at = program.findIndex((e) => e.id === op.id)
      const before = at < 0 ? program : program.slice(0, at)
      const setups = simulateSetups(before)
      t = {
        runs,
        ...(setups.length === 0
          ? {}
          : { plan: expectOk(simulateStock({ stock, cell, setups })).model }),
      }
      truthOf.set(op.id, t)
    }
    return t
  }
  const stack = stackAgrees(plan, truth)
  for (const op of plan.operations) {
    const at = program.findIndex((e) => e.id === op.id)
    const earlier = [...ran, ...(at < 0 ? program : program.slice(0, at))]
    const own = claims.get(op.id) ?? []
    if (own.length > 0) {
      const input = { stock, cell, setups: simulateSetups(earlier) }
      const maps = expectOk(simulateHeightmap(input))
      kernel.push(...kernelAgrees(`before ${op.id}`, input, maps))
      for (const claim of own) {
        const map = maps.find((m) => m.direction === claim.direction)
        if (map === undefined) {
          // nothing ran on this face: the raw stock
          results.push({ claim, cells: 1, above: claim.level < 0 ? 1 : 0, excess: -claim.level })
          continue
        }
        results.push(checkClaim(map, claim, stock))
      }
    }
    const entry = program[at]
    const recut = op.designOperationIds.some((d) =>
      units.has(unitOfOperation(plan.dto.design.part, d)),
    )
    if (entry !== undefined && recut && (entry.direction === '+z' || entry.direction === '-z'))
      air.push({
        op: op.designOperationIds.join('+'),
        air: airOf(earlier, entry, stock),
        seconds: entry.toolpath.stats.estimatedSeconds,
      })
  }
  const done = [...ran, ...program]
  const fields = fieldsAgree(
    done.map((e) => ({ ...e, toolpath: faceToolpath(e, stock) })),
    simulateSetups(done),
    stock,
  )
  const final = { stock, cell, setups: simulateSetups(done) }
  kernel.push(...kernelAgrees('the end', final, expectOk(simulateHeightmap(final))))
  return {
    claims: results,
    skipped,
    air,
    stack,
    fields,
    kernel,
    tri: triAgrees(final),
    rapids: rapidsInMaterial(ran, program, stock),
  }
}

function print(name: string, r: Report): void {
  const lines = [`stock consistency: ${name}`]
  for (const c of r.claims)
    lines.push(
      `  (a) ${c.claim.design} ${c.claim.kind}${c.claim.asCut ? ' asCut' : ''} ` +
        `z ${c.claim.level.toFixed(3)}: ${c.cells} cells, ${c.above} above, ` +
        `max excess ${c.excess === -Infinity ? '–' : c.excess.toFixed(3)}`,
    )
  if (r.claims.length === 0) lines.push('  (a) no claims')
  if (r.skipped.length > 0) lines.push(`  (a) not checked: ${r.skipped.join(', ')}`)
  for (const f of r.fields)
    lines.push(
      `  (b) ${f.direction}: ${f.below} of ${f.cells} cells T1 < T2` +
        (f.below > 0
          ? ` (worst ${f.worst.toFixed(3)} at ${f.where!.map((x) => x.toFixed(2))})`
          : ''),
    )
  const equal = r.kernel.filter((k) => k.equal).length
  lines.push(`  (c) kernel ±z maps byte-equal: ${equal} of ${r.kernel.length}`)
  lines.push(`  (d) three families: ${r.tri.length === 0 ? 'agree' : r.tri.join('; ')}`)
  lines.push(`  (f) rapids in material: ${r.rapids.length === 0 ? 'none' : r.rapids.join('; ')}`)
  const st = r.stack
  if (st !== undefined)
    lines.push(
      `  (e) region stack vs P1: ${st.equal} equal, ${st.differ.length} differ` +
        (st.differ.length > 0 ? ` (${st.differ.join('; ')})` : '') +
        `; stack only: ${st.onlyStack.join(', ') || '–'}; P1 only: ${st.onlyP1.join(', ') || '–'}` +
        `; refuted: ${st.refuted.join(', ') || '–'}`,
    )
  for (const a of r.air)
    lines.push(
      `  air feed of recut ${a.op}: ${a.air.air.toFixed(1)} of ${a.air.feed.toFixed(1)} mm ` +
        `(${((a.air.air / Math.max(a.air.feed, 1e-9)) * 100).toFixed(1)} %), ` +
        `at cutting feed ${cuttingAir(a.air).toFixed(1)} mm (` +
        Object.entries(a.air.byPass)
          .map(([k, v]) => `${k} ${cuttingAir(v).toFixed(1)}`)
          .join(', ') +
        `), ${a.seconds.toFixed(1)} s`,
    )
  console.log(lines.join('\n'))
}

/** (a) and (b) hold; prints the report. */
function expectConsistent(name: string, r: Report): void {
  print(name, r)
  for (const c of r.claims)
    expect(
      { above: c.above, excess: c.excess <= Z_STEP ? 'ok' : c.excess },
      `${name}: ${c.claim.design} ${c.claim.kind} at ${c.claim.level}`,
    ).toEqual({ above: 0, excess: 'ok' })
  for (const f of r.fields)
    expect(
      { below: f.below, worst: f.worst, where: f.where },
      `${name}: T1 ≥ T2 on ${f.direction}`,
    ).toEqual({ below: 0, worst: 0, where: undefined })
  expect(
    r.kernel.filter((k) => !k.equal).map((k) => `${k.at} ${k.direction}`),
    `${name}: the kernel's maps`,
  ).toEqual([])
  expect(r.tri, `${name}: the three families`).toEqual([])
  expect(r.rapids, `${name}: rapids in material`).toEqual([])
  if (r.stack !== undefined) {
    expect(r.stack.differ, `${name}: the region stack vs P1`).toEqual([])
    expect(r.stack.refuted, `${name}: claims the truth refutes`).toEqual([])
  }
}

// ── Scenarios ────────────────────────────────────────────────────────────────────────────────

type Scenario = () => Promise<Job>

/** Facing 1 and Pocket 1 (40 × 30 R3, 6 deep under the faced top): cut-difference.test.ts's part. */
async function blockWithPocket() {
  const { s, svc } = await start(BLOCK)
  await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'facing1.floor',
    shape: rect(40, 25, 40, 30),
    depth: '6',
  })
  return new Job(s, svc)
}

/** The user's plate (rework-margin.test.ts): a 16 × 9.82 pocket 5 deep, x3 by Clones. */
async function plate(length = 16, width = 9.82) {
  const { s, svc } = await start(PLATE)
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'stock.top',
    shape: rect(12.5, 12.5, length, width, 3.5),
    depth: '5',
  })
  await s.run('design.clones.add', {
    partId: s.partId,
    source: { operationIds: ['pocket1'] },
    rows: [{ kind: 'offset', count: 2, du: '25', dv: '0' }],
  })
  return new Job(s, svc)
}

const pocketUpdate = (job: Job, operationId: string, args: object) =>
  job.s.run('design.pocket.update', { partId: job.s.partId, operationId, ...args })

const SCENARIOS: Record<string, Scenario> = {
  'stacked pockets and a partial cover (DF61)': async () => {
    const job = await blockWithPocket()
    const { s } = job
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'pocket1.floor',
      shape: rect(35, 25, 20, 10),
      depth: '3',
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'facing1.floor',
      shape: rect(62, 25, 24, 20),
      depth: '8',
    })
    await job.plan()
    return job
  },
  'a pattern on a pattern’s floor (golden pattern-lace-stack)': async () => {
    const { s, svc } = await start(BLOCK)
    await s.run('design.pattern.add', {
      partId: s.partId,
      name: 'Grid',
      lattice: 'square',
      cell: { kind: 'rectangle', length: '30', width: '30', cornerRadius: '4' },
      spacing: { gap: '6' },
      origin: ['22', '25'],
      margin: '4',
      depth: '3',
    })
    await s.run('design.pattern.add', {
      partId: s.partId,
      name: 'Lace',
      on: 'pattern1_pocket.floor',
      lattice: 'hex',
      cell: { kind: 'circle', diameter: '5' },
      spacing: { gap: '1.5' },
      margin: '1.5',
      depth: '1.5',
    })
    const job = new Job(s, svc)
    await job.plan()
    return job
  },
  'cut by hand, then a pocket in the cut pocket’s floor (C1)': async () => {
    const job = await blockWithPocket()
    await job.run(['facing1', 'pocket1'], { byRun: false })
    await job.s.run('design.pocket.add', {
      partId: job.s.partId,
      on: 'pocket1.floor',
      shape: rect(35, 25, 20, 10),
      depth: '3',
    })
    await job.plan()
    return job
  },
  'run, then Pocket 1 deepened 6 → 8 (C4)': async () => {
    const job = await blockWithPocket()
    await job.run(['facing1', 'pocket1'])
    await pocketUpdate(job, 'pocket1', { depth: '8' })
    await job.plan()
    return job
  },
  'run, then Pocket 1 enlarged by 5 mm a side (C4)': async () => {
    const job = await blockWithPocket()
    await job.run(['facing1', 'pocket1'])
    await pocketUpdate(job, 'pocket1', { shape: rect(40, 25, 50, 40) })
    await job.plan()
    return job
  },
  'run, then Pocket 1 lengthened by 10 mm one way (C4, DF271)': async () => {
    const job = await blockWithPocket()
    await job.run(['facing1', 'pocket1'])
    await pocketUpdate(job, 'pocket1', { shape: rect(45, 25, 50, 30) })
    await job.plan()
    return job
  },
  'the user’s plate: clones widened after the run (DF246)': async () => {
    const job = await plate()
    await job.run(['clones1'])
    await pocketUpdate(job, 'pocket1', { shape: rect(12.5, 12.5, 15.5, 9.9, 3.5) })
    await job.plan()
    return job
  },
  'the user’s two runs, then lengthened and deepened (DF249)': async () => {
    const job = await plate()
    await job.run(['clones1'])
    await pocketUpdate(job, 'pocket1', { shape: rect(12.5, 12.5, 15.5, 9.9, 3.5) })
    await job.run(['clones1'], { recut: ['clones1'] })
    await pocketUpdate(job, 'pocket1', { shape: rect(12.5, 12.5, 16, 9.9, 3.5), depth: '5.7' })
    await job.plan()
    return job
  },
  'Clones x2 → x3 after the run (DF250)': async () => {
    const { s, svc } = await start(PLATE)
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'stock.top',
      shape: rect(12.5, 12.5, 16, 9.82, 3.5),
      depth: '5',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'offset', count: 1, du: '25', dv: '0' }],
    })
    const job = new Job(s, svc)
    await job.run(['clones1'])
    await s.run('design.clones.update', {
      partId: s.partId,
      featureId: 'clones1',
      rows: [{ kind: 'offset', count: 2, du: '25', dv: '0' }],
    })
    await job.plan()
    return job
  },
  ...stackedRecut(),
}

/**
 * DF250's stacked recut (as-cut-placement.test.ts): Pocket 1 40 × 20, 3 deep; Pocket 2 16 × 10, 2
 * deep on its floor; both run, then Pocket 1 deepened to 5 and Pocket 2 to 3. Before DF250 Pocket
 * 2's as-cut geometry moved down with Pocket 1's floor: its claim 2 mm below what the run cut.
 */
function stackedRecut(): Record<string, Scenario> {
  return {
    'a stacked pocket recut after the pocket under it was deepened (DF250)': async () => {
      const { s, svc } = await start(PLATE)
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'stock.top',
        shape: rect(40, 12.5, 40, 20),
        depth: '3',
      })
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'pocket1.floor',
        shape: rect(40, 12.5, 16, 10),
        depth: '2',
      })
      const job = new Job(s, svc)
      await job.run(['pocket1', 'pocket2'])
      await pocketUpdate(job, 'pocket1', { depth: '5' })
      await pocketUpdate(job, 'pocket2', { depth: '3' })
      await job.plan()
      return job
    },
  }
}

// ≈ 0.3–1.6 s per plan alone (≈ 9 s the file): small parts generated and exported up to three
// times, one simulation per operation with claims; up to 6× that under load
describe('planner claims against the simulated cut', () => {
  it.each(Object.entries(SCENARIOS))(
    '%s',
    async (name, scenario) => {
      const job = await scenario()
      expectConsistent(name, check(job))
    },
    180_000,
  )

  // SM-8: the recut scenarios with adaptive pockets, the rework seeded from the truth and not
  const RECUT = Object.entries(SCENARIOS).filter(([name]) => /C4|DF24|DF250/.test(name))
  it.each(RECUT)(
    'adaptive, seeded and not: %s',
    async (name, scenario) => {
      const run = async (seed: boolean) => {
        const was = [adaptivePockets, truthSeedFlag.adaptive] as const
        adaptivePockets = true
        truthSeedFlag.adaptive = seed
        try {
          return check(await scenario())
        } finally {
          ;[adaptivePockets, truthSeedFlag.adaptive] = was
        }
      }
      const after = await run(true)
      expectConsistent(`${name}, adaptive`, after)
      const before = await run(false)
      const roles = (a: AirFeed) =>
        Object.entries(a.byRole)
          .map(([r, v]) => `${r} ${v.toFixed(1)}`)
          .join(', ')
      const ratio = (a: AirFeed) =>
        `${a.air.toFixed(1)} of ${a.feed.toFixed(1)} mm, at cutting feed ${cuttingAir(a).toFixed(1)} (${roles(a)})`
      console.log(
        [`SM-8 air feed, ${name}:`]
          .concat(
            after.air.map((a, k) => {
              const b = before.air[k]
              const t = (x: { seconds: number }) => `${x.seconds.toFixed(1)} s`
              return (
                `  ${a.op}: seeded ${ratio(a.air)}, ${t(a)}; ` +
                `P3 ${b === undefined ? '–' : `${ratio(b.air)}, ${t(b)}`}`
              )
            }),
          )
          .join('\n'),
      )
    },
    180_000,
  )

  // ≈ 6 s alone (≈ 4 s of it (d)'s three-family sweeps): two 250 × 200 programs, no plan (no
  // claims): (b), (c) and (d)
  it('the enclosure programs: T1 ≥ T2', { timeout: 180_000 }, () => {
    for (const url of [ENCLOSURE_TOP_NC, ENCLOSURE_BOTTOM_NC]) {
      const programs = parseGcode(readGcode(url))
      const entries = programs.map((p) => ({
        tool: p.tool,
        toolpath: p.toolpath,
        direction: '+z' as const,
      }))
      const setups: SimulateSetup[] = [{ direction: '+z', rotation: 0, toolpaths: programs }]
      const fields = fieldsAgree(entries, setups, ENCLOSURE_STOCK)
      const input = { stock: ENCLOSURE_STOCK, cell: STOCK_CELL, setups }
      const kernel = kernelAgrees('the end', input, expectOk(simulateHeightmap(input)))
      // (f) not checked here: the plan corpus checks the rapids (these are exported programs)
      const r: Report = {
        claims: [],
        skipped: [],
        air: [],
        fields,
        kernel,
        tri: triAgrees(input),
        rapids: [],
      }
      expectConsistent(String(url).split('/').at(-1)!, r)
    }
  })
})
