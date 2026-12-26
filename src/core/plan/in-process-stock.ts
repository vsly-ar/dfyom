/**
 * The in-process stock display (hardening DF135, cut-state slice C5): the material left after a
 * plan's already-cut operations, for the Plan and Run viewports. The removal is the stock model's
 * truth (SM-5: `simulateStock`, the Z-dexel kernel on deviation.md's cut map numbers) of the cut
 * operations' own toolpaths, in machining order over every setup, with C4's as-cut stamps; the
 * surface is the truth's own (SM-10f, `stock/dexel-mesh.ts`), a closed solid in the part frame. Pure and headless: the compute worker runs it (`stock.inProcess`, SM-5) on the
 * toolpaths the host holds.
 * Doc: docs/modes/cut-state.md#in-process-stock-display-c5
 */
import { localStock, type Direction, type StockSize } from '../geometry/face'
import type { Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import type { StockGeometry, Vec2 } from '../geometry/model'
import { pocketRegion, regionPocket } from '../geometry/outline'
import { holeRegion, isOpening, openingRegion, slotRegion } from '../geometry/through-depth'
import { recutUnits } from '../design/already-cut'
import { isSpot } from '../design/spot'
import type { Toolpath } from '../toolpath/model'
import { toolpathTool } from '../toolpath/inputs'
import {
  SIMULATE_CELL,
  simulateTilt,
  type SimulateInput,
  type SimulateSetup,
} from '../toolpath/simulate'
import { frameNumbers, resolveSetupFrame, sideFamilies } from '../toolpath/setup-frame'
import { setupTilt } from './inputs'
import { setupAlignment } from './alignment'
import { asCutRemovals } from './as-cut'
import { cutTest } from './cut'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { setupDirection, setupRotation } from './setups'

/** Most cells of the display map (per direction): the cell grows past 0.5 mm above it. */
export const IN_PROCESS_CELLS_MAX = 150_000

/** A cut operation's toolpath as the window read it (`plan.toolpath.get`). */
export interface CutToolpathEntry {
  readonly toolpath: Toolpath | null
  readonly stale: boolean
}

/** What the display can draw for a plan right now. */
export type InProcessStockInput =
  /** No operation of the plan is already cut: the stock is the raw blank. */
  | { readonly kind: 'none' }
  /** A cut operation has no toolpath yet: nothing is drawn until it is generated. */
  | { readonly kind: 'waiting'; readonly missing: readonly string[] }
  | {
      readonly kind: 'ready'
      readonly simulate: SimulateInput
      /** The cut plan operations, in machining order. */
      readonly operations: readonly string[]
      /** C4 follow-up: the recut units' as-cut removals, stamped into the truth (`ZDexel.stamp`). */
      readonly stamps: readonly AsCutStamp[]
      /** The recut units the stamps belong to. */
      readonly recut: readonly string[]
      /** Some cut operation is in a side setup (±x, ±y): the solid is the tri-dexel's (SM-6). */
      readonly sides: boolean
      /** Some cut toolpath is stale (drawn as last generated, as Plan draws outdated toolpaths). */
      readonly outdated: boolean
      /** Equal keys give equal maps (the window's cache). */
      readonly key: string
    }

/** The display cell (mm): 0.5 mm, coarser so a map stays within `IN_PROCESS_CELLS_MAX`. */
export function inProcessCell(stock: StockSize): number {
  const fit = Math.sqrt((stock.length * stock.width) / IN_PROCESS_CELLS_MAX)
  return Math.max(SIMULATE_CELL, Math.ceil(fit * 20) / 20)
}

/**
 * The simulated cut's input for the plan's in-process stock: the toolpaths of its already-cut
 * operations (the plan's design copy, `cutTest`) per setup in machining order, in the setups'
 * WCS. `toolpathOf` reads the window's toolpaths; `zeroOf` the setup's work zero as the window
 * knows it (default: `setupAlignment`'s, without the 2D port).
 */
export function inProcessStockInput(
  plan: LoadedPlan,
  toolpathOf: (planOperationId: string) => CutToolpathEntry | undefined,
  zeroOf?: (setup: SetupDTO) => Vec2,
  stamps: readonly AsCutStamp[] = [],
  /**
   * SM-10e: the stock after this plan operation: it and every operation before it in machining
   * order count as cut (Plan's Simulation view of a tilted setup shows the truth it leaves).
   */
  through?: string,
): InProcessStockInput {
  const cutBefore = cutTest(plan.dto.design.part)
  const order = plan.setups.flatMap((s) => s.operations.map((o) => o.id))
  const upTo = through === undefined ? -1 : order.indexOf(through)
  const done = new Set(upTo < 0 ? [] : order.slice(0, upTo + 1))
  const isCut = (op: Parameters<typeof cutBefore>[0] & { readonly id: string }) =>
    done.has(op.id) || cutBefore(op)
  const stock: StockSize = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const setups: SimulateSetup[] = []
  const operations: string[] = []
  const missing: string[] = []
  const keys: string[] = []
  let outdated = false
  for (const setup of plan.setups) {
    const cut = setup.operations.filter(isCut)
    if (cut.length === 0) continue
    const zero = zeroOf?.(setup) ?? setupAlignment(plan, setup).zero
    const direction = setupDirection(setup)
    const rotation = setupRotation(setup)
    const toolpaths: SimulateSetup['toolpaths'][number][] = []
    for (const op of cut) {
      operations.push(op.id)
      const entry = toolpathOf(op.id)
      const tp = entry?.toolpath ?? null
      if (entry?.stale === true) outdated = true
      const toolId = op.tool ?? tp?.tool
      const tool = toolId === undefined ? undefined : plan.tools.get(toolId)
      if (tp === null || tool === undefined || toolId === undefined) {
        missing.push(op.id)
        continue
      }
      toolpaths.push({ tool: toolpathTool(tool, toolId), toolpath: tp })
      keys.push(`${op.id}:${toolId}:${toolpathSignature(tp)}`)
    }
    // SM-10c: a tilted setup sweeps in its frame
    const tilt = setupTilt(setup, plan)
    setups.push({
      direction,
      rotation,
      zero,
      ...(tilt === undefined ? {} : { tilt: simulateTilt(tilt) }),
      toolpaths,
    })
    // SM-10r: the setup's resolved frame by its twelve numbers (a plane's angle moves it too)
    const frame = resolveSetupFrame(setups.at(-1)!, stock)
    keys.push(`${setup.id}:${frame.tilted ? 'walk' : 'face'}:${frameNumbers(frame.wcs).join(',')}`)
  }
  if (operations.length === 0 && stamps.length === 0) return { kind: 'none' }
  if (missing.length > 0) return { kind: 'waiting', missing }
  // a stamp's face needs its map even with no cut toolpath there
  for (const st of stamps)
    if (!setups.some((s) => s.direction === st.direction))
      setups.push({ direction: st.direction, rotation: 0, zero: [0, 0], toolpaths: [] })
  if (stamps.length > 0) keys.push(`asCut:${JSON.stringify(stamps)}`)
  const cell = inProcessCell(stock)
  return {
    kind: 'ready',
    simulate: { stock, cell, setups },
    operations,
    stamps,
    recut: [...new Set(stamps.map((st) => st.unit))],
    sides: sideFamilies(setups, stock),
    outdated,
    key: [plan.dto.id, stock.length, stock.width, stock.thickness, cell, ...keys].join('|'),
  }
}

/**
 * A recut unit's as-cut removal as the display draws it (DF135 C4 follow-up): a region of a ±z
 * face (its face frame) or the whole face, lowered to `floor` (z in that frame, ≤ 0).
 */
export interface AsCutStamp {
  readonly unit: string
  readonly direction: '+z' | '-z'
  readonly region: Region | 'face'
  readonly floor: number
  /**
   * z of the surface it stands on (that frame; 0 the stock face): the material check trusts a
   * stamp on another cut's floor only where that cut is known (DF252).
   */
  readonly on: number
}

/** `AsCutStamp` on any axis face: what the material check reads (DF1316). */
export type AsCutClaim = Omit<AsCutStamp, 'direction'> & { readonly direction: Direction }

/**
 * The stamps of the plan's recut units (DF135 C4 follow-up): the regions C4 counts as removed
 * (`asCutRemovals`) – a facing's face, a pocket's region inset by its floor fillet, a blind
 * profile's slot, a blind hole's disc, an opening's interior through – each to its floor. As-cut
 * chamfers and Lines have no region (their material shows as still there, the safe side); side
 * faces have no map, so only the material check asks for theirs (`sides`, DF1316). Empty without the 2D port or recut units.
 * Doc: docs/modes/cut-state.md#in-process-stock-display-c5
 */
export function asCutStamps(plan: LoadedPlan, port: Region2dPort | undefined): AsCutStamp[]
export function asCutStamps(
  plan: LoadedPlan,
  port: Region2dPort | undefined,
  sides: true,
): AsCutClaim[]
export function asCutStamps(
  plan: LoadedPlan,
  port: Region2dPort | undefined,
  sides = false,
): AsCutClaim[] {
  if (port === undefined || recutUnits(plan.dto.design.part).size === 0) return []
  const stock: StockGeometry = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const out: AsCutClaim[] = []
  for (const { geometry: g, unit } of asCutRemovals(plan, port)) {
    const direction = g.direction ?? '+z'
    if (!sides && direction !== '+z' && direction !== '-z') continue
    const add = (region: Region | 'face' | undefined, floor: number, on = 0) => {
      if (region !== undefined && floor < 0) out.push({ unit, direction, region, floor, on })
    }
    if (g.kind === 'facing')
      add(
        // DF145: a region facing stamps its region
        g.region === undefined ? 'face' : pocketRegion(regionPocket(g, g.region)).region,
        -g.depth,
      )
    else if (g.kind === 'pocket' && g.roughing !== true) {
      const r = pocketRegion(g).region
      add(
        g.floorRadius > 0 ? port.offset(r, g.floorRadius).mapOr(undefined, (x) => x) : r,
        g.onZ - g.depth,
        g.onZ,
      )
    } else if (g.kind === 'profile' && g.depth !== undefined && g.roughing !== true)
      add(slotRegion(g, stock, port), -g.depth)
    else if (isOpening(g))
      add(openingRegion(g, stock, port), -localStock(direction, stock).thickness)
    // a spot clears no width down to a level (DF1294)
    else if (g.kind === 'drilling' && g.bottom.kind !== 'through' && !isSpot(g))
      add(holeRegion(g, stock, port), g.onZ - g.bottom.depth, g.onZ)
  }
  return out
}

/** A cheap identity of a toolpath's moves (counts, lengths and time at full precision). */
function toolpathSignature(tp: Toolpath): string {
  let moves = 0
  for (const p of tp.passes) moves += p.moves.length
  const s = tp.stats
  return `${tp.passes.length}/${moves}/${s.cutLength}/${s.rapidLength}/${s.estimatedSeconds}`
}

// The solid and its sweep live in the stock model (`stock/mesh.ts`), so the compute worker's
// tasks reach them without the plan modules (no import cycle through `as-cut`).
export {
  inProcessStock,
  inProcessStockMesh,
  meshVolume,
  type InProcessStockMesh,
} from '../stock/mesh'
