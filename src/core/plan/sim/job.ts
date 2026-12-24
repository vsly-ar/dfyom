/**
 * Plan simulation (v0.7 PW10, run-simulation.md SM9 "Plan mode reuse"): what the material-removal
 * simulation of one operation or one pass cuts. The plan as it is machined (`loadMachiningPlan`:
 * a roughing pass is its `<op>_rough` operation) is cut in its machining order (the setups in
 * order, each in sections of its pass order, `machiningSections`/`sectionToolpath`, as the export
 * cuts it), unit by unit (one toolpath pass of one section). The **start stock** is every unit
 * before the scope's first (earlier setups included, the predicate "every pass before this one"),
 * swept offline as the in-process stock is (`simulateHeightmap`, C4's as-cut stamps); the scope's
 * units become straight **segments** in the stock frame (arcs as chords, drill cycles expanded,
 * rapids included as Run sweeps them), timed with GRBL's planner model (`PlannerTimer`, the plan's
 * time estimate). A unit of another operation between two of the scope's (a pass order that takes
 * an operation apart) is cut in no time when the playhead passes it, so the stock is what the
 * machine leaves.
 * Doc: docs/plans/proposal-plan-workbench.md#simulation-in-plan, #implementation-pw10
 *
 * Pure and headless: a loaded plan and the toolpaths in, plain data (structured-cloneable) out.
 */
import { floorPlanOperationId } from '../passes/floor-tool'
import type { Direction, StockSize } from '../../geometry/face'
import type { Vec2 } from '../../geometry/model'
import type { Machine } from '../../library/machine'
import { toolpathTool } from '../../toolpath/inputs'
import type { Move, Pass, Toolpath, ToolpathTool, Vec3 } from '../../toolpath/model'
import { machinePlanner, PlannerTimer, type PlannerSettings } from '../../toolpath/motion-time'
import { simulateTilt, type SimulateInput, type SimulateSetup } from '../../toolpath/simulate'
import { resolveSetupFrame, sideFamilies } from '../../toolpath/setup-frame'
import type { SetupFrame } from '../../stock/query'
import { setupTilt } from '../inputs'
import { arcSweep, expandDrill, feedLength } from '../../toolpath/stats'
import { roleCode } from '../../post/program'
import { fromWcs, setupWcs, toWcs } from '../../toolpath/wcs'
import { simulationCell, type SimPreset } from '../../run/sim/column-map'
import { setupAlignment } from '../alignment'
import { inProcessCell, type AsCutStamp, type CutToolpathEntry } from '../in-process-stock'
import type { LoadedPlan } from '../plan'
import { skinPlanOperationId } from '../passes/skin'
import type { PlanDTO, SetupDTO } from '../plan.dto'
import {
  decorPlanOperationId,
  ownerPlanOperation,
  ownToolOperationIds,
  roughPlanOperationId,
} from '../passes/roughing'
import { isDecorType } from '../passes/model'
import { hasOwnTool } from '../passes/fields'
import { passesHere } from '../passes/persisted'
import { machiningSections, sectionToolpath, type MachiningSection } from '../passes/sections'
import { setupDirection, setupRotation } from '../setups'

/**
 * What the simulation cuts: every pass targeting an operation, one pass (all its targets), or
 * SV2 every unit of a setup in machining order (so its tool changes show).
 * Doc: docs/plans/proposal-plan-simulation.md#scope-and-tool-change-marks
 */
export type PlanSimScope =
  | { readonly kind: 'operation'; readonly planOperationId: string }
  /** `setupId`: the setup that cuts it, for a tiled pass (absent: the one that stores it). */
  | { readonly kind: 'pass'; readonly passId: string; readonly setupId?: string | undefined }
  | { readonly kind: 'setup'; readonly setupId: string }

/**
 * The largest chord error of an arc's chords (mm): a quarter of the cell, below what the grid
 * shows; the time of an arc is the planner's for the arc itself.
 */
export const chordTolerance = (cell: number): number => cell / 4

/** Rates (mm/min) for a plan without a machine copy: the time is only a scale then. */
export const NO_MACHINE_RATES: Vec3 = [3000, 3000, 1000]

/** One machined unit: a toolpath pass of a section, in machining order. */
export interface PlanSimUnit {
  readonly setupId: string
  /** The machining operation (a roughing pass's: `<op>_rough`). */
  readonly planOperationId: string
  /** The machining pass (a roughing pass's: `<op>_rough.<type>`); absent: untagged. */
  readonly passId?: string
  /**
   * DF888: the plan tool it cuts with (its machining operation's, else its toolpath's): a
   * roughing or decorative pass's own tool. '': no tool in the spindle (a laser-only setup, DF1366). Doc: docs/conventions/ui.md#tool-shape-df614-df615
   */
  readonly toolId: string
  /**
   * SV2: the tool's number in its setup's program (`T2`: the order the setup's units first use
   * each tool, as the export numbers them).
   */
  readonly toolNumber: number
  /** Part of the scope (else cut in no time between two of the scope's units). */
  readonly inScope: boolean
  /** Its segments `[from, to)`. */
  readonly from: number
  readonly to: number
  /** Its time span (s). */
  readonly start: number
  readonly end: number
}

/** The simulation of a scope, ready to sweep (`PlanSimulation`). */
export interface PlanSimJob {
  readonly stock: StockSize
  /** The column map's cell (mm). */
  readonly cell: number
  readonly preset: SimPreset
  /** The scope's setup is a bottom setup: the tool cuts from below in the stock frame. */
  readonly fromBelow: boolean
  /**
   * SM-10f: the scope's setup is tilted (a plane's): its WCS in the stock frame. The job then
   * plays on the stock model's truth (`TiltedPlanSimulation`), not the column map, at `cell`
   * (the in-process display's, `inProcessCell`), drawn as the truth's surface.
   */
  readonly tilted?: SetupFrame
  /** The stock frame → the scope setup's WCS, 3 × 4 row by row (`p = R · s + t`). */
  readonly pose: readonly number[]
  /** The start stock's cut (the units before the scope), at `cell`; absent: raw stock. */
  readonly start?: SimulateInput
  /** C4's as-cut stamps of the plan's recut units, lowered into the start stock. */
  readonly stamps: readonly AsCutStamp[]
  /** The tools by their byte in the map (index 0 is byte 1). */
  readonly tools: readonly ToolpathTool[]
  /** Per segment its tip at both ends in the stock frame: `ax ay az bx by bz`. */
  readonly segments: Float64Array
  /** Per segment its tool's byte. */
  readonly tool: Uint8Array
  /** Per segment 1 for a rapid. */
  readonly rapid: Uint8Array
  /**
   * SV4: per segment its move's role code (`roleCode`, the line map's; a drill cycle's moves
   * `drill`), so the Simulation view draws the scope's toolpath with the 3D view's role colours.
   */
  readonly role: Uint8Array
  /** Per segment the time its end is reached (s, from the scope's start). */
  readonly ends: Float64Array
  readonly units: readonly PlanSimUnit[]
  /** The scope's time (s). */
  readonly duration: number
  /**
   * An earlier side setup (±x, ±y) is in the start stock only as far as its columns hold it (SM-6:
   * the tri-dexel's ±z fields, where its cut opens the top or the bottom; material over air shows
   * as solid).
   */
  readonly sides: boolean
  /** A toolpath it cuts is not current (drawn as last generated). */
  readonly outdated: boolean
  /** Equal keys give equal jobs. */
  readonly key: string
}

export type PlanSimInput =
  | { readonly kind: 'ready'; readonly job: PlanSimJob }
  /** A toolpath the simulation needs is not generated yet. */
  | { readonly kind: 'waiting'; readonly missing: readonly string[] }
  /** The scope's setup is a side setup: the column map cannot cut a side face (tri-dexel later). */
  | { readonly kind: 'side' }
  /** Nothing of the scope is machined (no pass, the passes switched off). */
  | { readonly kind: 'empty' }

export interface PlanSimOptions {
  /** The setup's work zero as the window knows it (default: `setupAlignment`'s, without the port). */
  readonly zeroOf?: (setup: SetupDTO) => Vec2
  readonly stamps?: readonly AsCutStamp[]
  readonly preset?: SimPreset
  /**
   * SV5 (the Stock group's **Raw**): the scope cut from the raw blank: no start stock and no
   * as-cut stamps. Default: cut so far. Doc: docs/plans/proposal-plan-simulation.md#stock-as-cut-so-far
   */
  readonly raw?: boolean
}

interface Unit {
  readonly setup: SetupDTO
  readonly setupIndex: number
  /** The section (index among all sections) it belongs to. */
  readonly section: number
  readonly planOperationId: string
  readonly passId: string | undefined
  readonly pass: Pass
  readonly toolpath: Toolpath
  readonly tool: ToolpathTool
  readonly stale: boolean
}

/**
 * Whether a unit is in `scope`. `persisted` is the plan as stored: its `rough` pass is, in the
 * machining view, its targets' `<op>_rough` operations (a decorative pass: `<op>_<type>`).
 */
function inScope(
  unit: Pick<Unit, 'planOperationId' | 'passId' | 'setup'>,
  scope: PlanSimScope,
  persisted: Pick<PlanDTO, 'setups'>,
): boolean {
  const op = unit.planOperationId
  if (scope.kind === 'setup') return unit.setup.id === scope.setupId
  if (scope.kind === 'operation')
    return op === scope.planOperationId || ownToolOperationIds(scope.planOperationId).includes(op)
  // DF1374: a tiled pass is stored in tile 1 and cut in every tile: only in the setup asked for
  const setup = persisted.setups.find((s) =>
    scope.setupId === undefined
      ? s.passes.some((p) => p.id === scope.passId)
      : s.id === scope.setupId,
  )
  if (setup === undefined || unit.setup.id !== setup.id) return false
  const pass = passesHere(persisted, setup).find((p) => p.id === scope.passId)
  if (pass === undefined) return false
  if (pass.type === 'rough') return pass.targets.some((t) => roughPlanOperationId(t.op) === op)
  // onion skin: a skin pass is its targets' `<op>_skin` operations
  if (pass.type === 'skin') return pass.targets.some((t) => skinPlanOperationId(t.op) === op)
  // FP1: a floor pass with its own tool is its targets' `<op>_floor`
  if (pass.type === 'floor' && pass.tool !== undefined)
    return pass.targets.some((t) => floorPlanOperationId(t.op) === op)
  // PW14: a decorative pass is its targets' `<op>_<type>` operations
  if (isDecorType(pass.type)) {
    const type = pass.type
    return pass.targets.some((t) => decorPlanOperationId(t.op, type) === op)
  }
  return unit.passId === scope.passId
}

/** The setup's stock frame ↔ WCS: `toStock` a WCS tip in the stock frame, and the inverse pose. */
export function setupFrames(
  direction: Direction,
  rotation: 0 | 90 | 180 | 270,
  stock: StockSize,
  zero: Vec2,
): { toStock: (p: Vec3) => Vec3; pose: number[] } | undefined {
  if (direction !== '+z' && direction !== '-z') return undefined
  const wcs = setupWcs(direction, rotation, stock, zero)
  const below = direction === '-z'
  const toStock = (p: Vec3): Vec3 => {
    const [u, v] = wcs === undefined ? [p[0], p[1]] : fromWcs([p[0], p[1]], wcs)
    return below ? [u, stock.width - v, -p[2]] : [u, v, stock.thickness + p[2]]
  }
  const toSetup = (s: Vec3): Vec3 => {
    const u = s[0]
    const v = below ? stock.width - s[1] : s[1]
    const [x, y] = wcs === undefined ? [u, v] : toWcs([u, v], wcs)
    return [x, y, below ? -s[2] : s[2] - stock.thickness]
  }
  const o = toSetup([0, 0, 0])
  const ex = toSetup([1, 0, 0])
  const ey = toSetup([0, 1, 0])
  const ez = toSetup([0, 0, 1])
  const pose: number[] = []
  for (let i = 0; i < 3; i++) pose.push(ex[i]! - o[i]!, ey[i]! - o[i]!, ez[i]! - o[i]!, o[i]!)
  return { toStock, pose }
}

/** SM-10f: a tilted setup's WCS (`frame`, in the stock frame) ↔ the stock frame. */
export function tiltedFrames(frame: SetupFrame): { toStock: (p: Vec3) => Vec3; pose: number[] } {
  const { origin: o, u, v, n } = frame
  const toStock = (p: Vec3): Vec3 => [
    o[0] + p[0] * u[0] + p[1] * v[0] + p[2] * n[0],
    o[1] + p[0] * u[1] + p[1] * v[1] + p[2] * n[1],
    o[2] + p[0] * u[2] + p[1] * v[2] + p[2] * n[2],
  ]
  const pose: number[] = []
  for (const a of [u, v, n]) pose.push(a[0], a[1], a[2], -(a[0] * o[0] + a[1] * o[1] + a[2] * o[2]))
  return { toStock, pose }
}

/** A move as the timer and the sweep take it (drill cycles expanded). */
interface TimedMove {
  readonly from: Vec3
  readonly m: Exclude<Move, { kind: 'drill' }>
  readonly on: boolean
  readonly tool: string
}

/**
 * The simulation of `scope` in `plan` (the machining view, `loadMachiningPlan`); `persisted` is
 * the stored plan (its pass ids); `toolpathOf` reads a machining operation's toolpath.
 */
export function planSimInput(
  plan: LoadedPlan,
  persisted: Pick<PlanDTO, 'setups'>,
  scope: PlanSimScope,
  toolpathOf: (planOperationId: string) => CutToolpathEntry | undefined,
  opts: PlanSimOptions = {},
): PlanSimInput {
  const stock: StockSize = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const machine = plan.machine.isSome() ? plan.machine.unwrap() : undefined
  // ── every unit in machining order ─────────────────────────────────────────────────────────
  const units: Unit[] = []
  /** Sections without a toolpath (or tool), by their index in `units`' order. */
  const missing: { at: number; id: string }[] = []
  let sectionIndex = 0
  plan.setups.forEach((setup, setupIndex) => {
    const ops = new Map(setup.operations.map((o) => [o.id, o]))
    // DF1374: a tile copy's passes are tile 1's, by their stored ids
    const stored = persisted.setups.find((s) => s.id === setup.id)
    const here =
      setup.tile === undefined || stored === undefined ? [] : passesHere(persisted, stored)
    const passesOf = (section: MachiningSection): MachiningSection['passes'] =>
      section.passes.length > 0
        ? section.passes
        : here.filter(
            (p) =>
              p.enabled &&
              p.targets.some((t) => t.op === section.planOperationId) &&
              !hasOwnTool(p),
          )
    for (const section of machiningSections(setup)) {
      const k = sectionIndex++
      const op = ops.get(section.planOperationId)
      if (op === undefined) continue
      const entry = toolpathOf(op.id)
      const tp = entry?.toolpath ?? null
      const toolId = op.tool ?? tp?.tool
      const t = toolId === undefined ? undefined : plan.tools.get(toolId)
      // DF1366: the laser of a setup that mills nothing runs with no tool in the spindle
      const bare = tp?.tool === ''
      if (tp === null || toolId === undefined || (t === undefined && !bare)) {
        // a placeholder per pass of the section, so the scope still finds it
        const passes = passesOf(section)
        for (const p of passes.length === 0 ? [undefined] : passes) {
          missing.push({ at: units.length, id: op.id })
          units.push({
            setup,
            setupIndex,
            section: k,
            planOperationId: op.id,
            passId: p?.id,
            pass: { kind: 'rough', moves: [] },
            toolpath: NO_TOOLPATH,
            tool: NO_TOOL,
            stale: true,
          })
        }
        continue
      }
      const cut = sectionToolpath(tp, section, machine)
      const passes = passesOf(section)
      const byType = new Map(passes.map((p) => [p.type as string, p.id]))
      const tool = t === undefined ? NO_TOOL : toolpathTool(t, toolId)
      let previous: string | undefined = passes[0]?.id
      for (const pass of cut.passes) {
        // a pass tagged with no type follows the one before it (as `sectionToolpath`)
        const passId = pass.passId === undefined ? previous : (byType.get(pass.passId) ?? previous)
        previous = passId
        units.push({
          setup,
          setupIndex,
          section: k,
          planOperationId: op.id,
          passId,
          pass,
          toolpath: cut,
          tool,
          stale: entry?.stale === true,
        })
      }
    }
  })
  const marks = units.map((u) => inScope(u, scope, persisted))
  const first = marks.indexOf(true)
  if (first < 0) return { kind: 'empty' }
  const last = marks.lastIndexOf(true)
  const needed = [...new Set(missing.filter((x) => x.at <= last).map((x) => x.id))]
  if (needed.length > 0) return { kind: 'waiting', missing: needed }
  const home = units[first]!.setup
  const zeroOf = (s: SetupDTO): Vec2 => opts.zeroOf?.(s) ?? setupAlignment(plan, s).zero
  // SM-10f: a tilted setup plays on the truth in its WCS (STQ10: the column map holds no tilted
  // cut), at the in-process display's cell
  const homeTilt = home.plane === undefined ? undefined : setupTilt(home, plan)
  const tilted =
    homeTilt === undefined
      ? undefined
      : resolveSetupFrame(
          {
            direction: setupDirection(home),
            rotation: setupRotation(home),
            zero: zeroOf(home),
            tilt: simulateTilt(homeTilt),
          },
          stock,
        ).sweep
  const frames =
    tilted !== undefined
      ? tiltedFrames(tilted)
      : home.plane !== undefined
        ? undefined
        : setupFrames(setupDirection(home), setupRotation(home), stock, zeroOf(home))
  if (frames === undefined) return { kind: 'side' }
  const preset = opts.preset ?? 'balanced'
  const cell = tilted !== undefined ? inProcessCell(stock) : simulationCell(stock, preset)

  // ── the start stock: the units before the scope's first, by setup, a section's passes together
  const setups: SimulateSetup[] = []
  let at = opts.raw === true ? first : 0
  while (at < first) {
    const setup = units[at]!.setup
    const toolpaths: SimulateSetup['toolpaths'][number][] = []
    while (at < first && units[at]!.setup === setup) {
      const u0 = units[at]!
      const passes: Pass[] = []
      while (at < first && units[at]!.section === u0.section) passes.push(units[at++]!.pass)
      if (sweeps(u0.tool)) toolpaths.push({ tool: u0.tool, toolpath: { ...u0.toolpath, passes } })
    }
    const direction = setupDirection(setup)
    // SM-10c: an earlier tilted setup sweeps in its frame (into every family, as a side setup)
    const tilt = setupTilt(setup, plan)
    setups.push({
      direction,
      rotation: setupRotation(setup),
      zero: zeroOf(setup),
      ...(tilt === undefined ? {} : { tilt: simulateTilt(tilt) }),
      toolpaths,
    })
  }
  const stamps = opts.raw === true ? [] : (opts.stamps ?? [])
  for (const st of stamps)
    if (!setups.some((s) => s.direction === st.direction))
      setups.push({ direction: st.direction, rotation: 0, zero: [0, 0], toolpaths: [] })
  // SM-10r: the families from the setups' resolved frames
  const sides = sideFamilies(setups, stock)

  // ── the scope's segments in the stock frame ─────────────────────────────────────────────────
  const toolIds: string[] = []
  const tools: ToolpathTool[] = []
  const toolByte = (t: ToolpathTool): number => {
    let k = toolIds.indexOf(t.id)
    if (k < 0) {
      k = toolIds.push(t.id) - 1
      tools.push(t)
    }
    return Math.min(255, k + 1)
  }
  for (const s of setups) for (const tp of s.toolpaths) toolByte(tp.tool)
  const seg: number[] = []
  const segTool: number[] = []
  const segRapid: number[] = []
  const segRole: number[] = []
  /** The role code of the move being pushed (a drill cycle's expanded moves: `drill`). */
  let code = 0
  /** Per segment the move it came from (a move's time is split over its chords by length). */
  const segMove: number[] = []
  const segLen: number[] = []
  const moves: TimedMove[] = []
  const chord = chordTolerance(cell)
  const plans: { from: number; to: number; unit: Unit; on: boolean }[] = []
  let pos: Vec3 | undefined
  let lastTool: string | undefined
  for (let k = first; k <= last; k++) {
    const unit = units[k]!
    if (unit.setup !== home) continue
    const on = marks[k]!
    const from = seg.length / 6
    // a tool change: the tool comes back from the tool-change position (not simulated)
    if (lastTool !== undefined && lastTool !== unit.tool.id) pos = undefined
    lastTool = unit.tool.id
    const byte = toolByte(unit.tool)
    const push = (a: Vec3, b: Vec3, rapid: boolean, move: number) => {
      const sa = frames.toStock(a)
      const sb = frames.toStock(b)
      seg.push(sa[0], sa[1], sa[2], sb[0], sb[1], sb[2])
      segTool.push(byte)
      segRapid.push(rapid ? 1 : 0)
      segRole.push(code)
      segMove.push(move)
      segLen.push(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]))
    }
    const visit = (m: Move): void => {
      if (m.kind === 'drill') {
        pos ??= [m.at[0], m.at[1], m.retract]
        for (const e of expandDrill(m)) {
          code = roleCode('drill')
          visitOne(e)
        }
        pos = [m.at[0], m.at[1], m.retract]
        return
      }
      code = roleCode(m.role)
      visitOne(m)
    }
    const visitOne = (m: Exclude<Move, { kind: 'drill' }>): void => {
      if (pos === undefined) {
        pos = m.to
        return
      }
      const move = moves.push({ from: pos, m, on, tool: unit.tool.id }) - 1
      if (m.kind !== 'arc') push(pos, m.to, m.kind === 'rapid', move)
      else {
        const a = pos
        const sweep = arcSweep(a, m)
        const [cx, cy] = m.center
        const r = Math.hypot(a[0] - cx, a[1] - cy)
        const a0 = Math.atan2(a[1] - cy, a[0] - cx)
        const maxAngle = r <= chord ? Math.PI : 2 * Math.acos(Math.max(-1, 1 - chord / r))
        const n = Math.max(1, Math.ceil(Math.abs(sweep) / maxAngle))
        let prev: Vec3 = a
        for (let i = 1; i <= n; i++) {
          const t = i / n
          const q: Vec3 =
            i === n
              ? m.to
              : [
                  cx + r * Math.cos(a0 + sweep * t),
                  cy + r * Math.sin(a0 + sweep * t),
                  a[2] + (m.to[2] - a[2]) * t,
                ]
          push(prev, q, false, move)
          prev = q
        }
      }
      pos = m.to
    }
    for (const m of unit.pass.moves) visit(m)
    plans.push({ from, to: seg.length / 6, unit, on })
  }

  // ── the times: each move's, split over its chords by length ─────────────────────────────────
  const seconds = moveTimes(moves, machine)
  const n = seg.length / 6
  const moveLen = new Float64Array(moves.length)
  for (let k = 0; k < n; k++) moveLen[segMove[k]!] = moveLen[segMove[k]!]! + segLen[k]!
  const ends = new Float64Array(n)
  let t = 0
  for (let k = 0; k < n; k++) {
    const mv = segMove[k]!
    const len = moveLen[mv]!
    // (a move without length is one chord: a dwell's time)
    t += len > 0 ? (seconds[mv]! * segLen[k]!) / len : seconds[mv]!
    ends[k] = t
  }
  // SV2: the tools' numbers in the home setup's program (the export's: first use)
  const numbers = new Map<string, number>()
  for (const u of units)
    if (u.setup === home && u.tool.id !== '' && !numbers.has(u.tool.id))
      numbers.set(u.tool.id, numbers.size + 1)
  const out: PlanSimUnit[] = plans.map((p) => ({
    setupId: p.unit.setup.id,
    planOperationId: p.unit.planOperationId,
    ...(p.unit.passId === undefined ? {} : { passId: p.unit.passId }),
    toolId: p.unit.tool.id,
    toolNumber: numbers.get(p.unit.tool.id) ?? 0,
    inScope: p.on,
    from: p.from,
    to: p.to,
    start: p.from === 0 ? 0 : ends[p.from - 1]!,
    end: p.to === 0 ? 0 : ends[p.to - 1]!,
  }))
  const reached = units.slice(0, last + 1)
  const key = [
    scope.kind === 'operation'
      ? `op:${scope.planOperationId}`
      : scope.kind === 'pass'
        ? `pass:${scope.passId}:${scope.setupId ?? ''}`
        : `setup:${scope.setupId}`,
    stock.length,
    stock.width,
    stock.thickness,
    cell,
    frames.pose.join(','),
    ...reached.map(
      (u) =>
        `${u.setup.id}:${u.planOperationId}:${u.passId ?? ''}:${u.tool.id}:${u.toolpath.stats.estimatedSeconds}:${u.pass.moves.length}`,
    ),
    stamps.length === 0 ? '' : JSON.stringify(stamps),
    opts.raw === true ? 'raw' : '',
  ].join('|')
  return {
    kind: 'ready',
    job: {
      stock,
      cell,
      preset,
      fromBelow: tilted === undefined && setupDirection(home) === '-z',
      ...(tilted === undefined ? {} : { tilted }),
      pose: frames.pose,
      ...(setups.length === 0 ? {} : { start: { stock, cell, setups } }),
      stamps,
      tools,
      segments: Float64Array.from(seg),
      tool: Uint8Array.from(segTool),
      rapid: Uint8Array.from(segRapid),
      role: Uint8Array.from(segRole),
      ends,
      units: out,
      duration: t,
      // SM-10f: a tilted job starts from the truth itself, every family
      sides: tilted === undefined && sides,
      outdated: reached.some((u) => u.stale),
      key,
    },
  }
}

const NO_TOOLPATH: Toolpath = {
  planOperationId: '',
  tool: '',
  spindleSpeed: 0,
  passes: [],
  stats: {
    cutLength: 0,
    rapidLength: 0,
    estimatedSeconds: 0,
    byClass: {
      cutting: { length: 0, seconds: 0 },
      entry: { length: 0, seconds: 0 },
      nonCutting: { length: 0, seconds: 0 },
    },
  },
}

/**
 * Whether a unit's tool cuts what it passes: not the empty spindle of a setup that only lasers
 * (DF1366), whose program Z counts from the focus, at the surface or below it.
 */
export const sweeps = (tool: Pick<ToolpathTool, 'id'>): boolean => tool.id !== ''

const NO_TOOL: ToolpathTool = {
  id: '',
  type: 'flatEndMill',
  diameter: 1,
  cornerRadius: 0,
  fluteLength: 1,
}

/**
 * Each move's seconds: the scope's moves through GRBL's planner with the machine's acceleration
 * (one tag per move; the planner empties where the machine stops: a tool change, a unit cut in no
 * time), else at their feeds and the slowest axis's rate; a move outside the scope takes none.
 */
function moveTimes(moves: readonly TimedMove[], machine: Machine | undefined): Float64Array {
  const out = new Float64Array(moves.length)
  const rates: Vec3 =
    machine === undefined
      ? NO_MACHINE_RATES
      : [
          machine.maxFeedRate.x.canonical,
          machine.maxFeedRate.y.canonical,
          machine.maxFeedRate.z.canonical,
        ]
  const planner: PlannerSettings | undefined =
    machine === undefined ? undefined : machinePlanner(machine)
  if (planner === undefined) {
    moves.forEach(({ from, m, on }, k) => {
      if (on) out[k] = plainSeconds(from, m, rates)
    })
    return out
  }
  const timer = new PlannerTimer(rates, planner, Math.max(1, moves.length))
  let previous: TimedMove | undefined
  moves.forEach((mv, k) => {
    const { from, m, on } = mv
    if (!on) return
    if (previous !== undefined && (!previous.on || previous.tool !== mv.tool)) timer.stop()
    if (m.kind === 'dwell') timer.wait(m.seconds, k)
    else if (m.kind === 'arc') timer.arc(from, m.to, m.center, m.cw, m.feed, k)
    else timer.line(from, m.to, m.kind === 'rapid' ? undefined : m.feed, k)
    previous = mv
  })
  timer.stop()
  for (let k = 0; k < moves.length; k++) out[k] = timer.seconds[k]!
  return out
}

/** A move's time without acceleration: at its feed, a rapid at the slowest axis's rate. */
function plainSeconds(from: Vec3, m: TimedMove['m'], rates: Vec3): number {
  if (m.kind === 'dwell') return m.seconds
  if (m.kind !== 'rapid') return (feedLength(from, m) / m.feed) * 60
  return Math.max(...[0, 1, 2].map((i) => Math.abs(m.to[i]! - from[i]!) / rates[i]!)) * 60
}

/** SV2: a tool change on the scrubber: the unit where the tool differs from the unit's before. */
export interface PlanSimToolChange {
  /** The time the new tool starts (s; no change time counted). */
  readonly at: number
  /** The unit (index in `units`) that starts with the new tool. */
  readonly unit: number
  readonly toolId: string
  readonly toolNumber: number
}

/**
 * SV2: the tool changes of a job's units: each unit whose tool differs from the unit's before it
 * (the scope's and those cut in no time between them; the first unit is no change).
 * Doc: docs/plans/proposal-plan-simulation.md#scope-and-tool-change-marks
 */
export function simToolChanges(
  units: readonly Pick<PlanSimUnit, 'toolId' | 'toolNumber' | 'start'>[],
): PlanSimToolChange[] {
  const out: PlanSimToolChange[] = []
  for (let k = 1; k < units.length; k++) {
    const u = units[k]!
    if (u.toolId === units[k - 1]!.toolId) continue
    out.push({ at: u.start, unit: k, toolId: u.toolId, toolNumber: u.toolNumber })
  }
  return out
}

/**
 * The owner of a roughing or decorative machining operation (`<op>_rough`, `<op>_texture` →
 * `<op>`), else the id itself.
 */
export function simOwner(planOperationId: string): string {
  return ownerPlanOperation(planOperationId) ?? planOperationId
}
