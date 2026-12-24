/**
 * The truth before a plan operation (stock model SM-8, adaptive seeding): the simulations a pass
 * that reads the truth is seeded from (`toolpath.seed`), split as SM-7's `TruthBefore` – the
 * plan's earlier operations not yet cut (exact) and what runs cut (the cut operations' own
 * toolpaths, C4's as-cut stamps; counted `REWORK_MARGIN` higher by the reader). Pure, headless.
 * Doc: docs/architecture/stock-model.md#adaptive-seeding-sm-8
 */
import type { StockSize } from '../geometry/face'
import type { Toolpath } from '../toolpath/model'
import { toolpathTool } from '../toolpath/inputs'
import {
  SIMULATE_CELL_MIN,
  simulateTilt,
  type SimulateInput,
  type SimulateSetup,
} from '../toolpath/simulate'
import type { AsCutStamp } from './in-process-stock'
import type { PlanOperationInput } from './inputs'

/** Most rays of the seed's truth per face: its cell grows past `SIMULATE_CELL_MIN` above it. */
export const SEED_CELLS_MAX = 1_000_000

/**
 * The seed's truth cell (mm): 0.1 mm, coarser so a face stays within `SEED_CELLS_MAX` rays (a
 * 300 × 200 mm stock: 0.25 mm). Its contours lie within a cell of the cut, inward.
 */
export function seedCell(stock: StockSize): number {
  const fit = Math.sqrt((stock.length * stock.width) / SEED_CELLS_MAX)
  return Math.max(SIMULATE_CELL_MIN, Math.ceil(fit * 20) / 20)
}

/** An earlier operation and its toolpath (setup WCS, as cached). */
export interface UpstreamEntry {
  readonly input: PlanOperationInput
  readonly toolpath: Toolpath
}

/** The setups of `entries`, one per run of consecutive operations of one setup. */
export const setupsOf = (entries: readonly UpstreamEntry[]): SimulateSetup[] =>
  setupGroups(entries).map((x) => x.setup)

/** `setupsOf` with the id of each one's plan setup. */
export function setupGroups(
  entries: readonly UpstreamEntry[],
): { readonly id: string; readonly setup: SimulateSetup }[] {
  const out: {
    id: string
    setup: SimulateSetup & { toolpaths: SimulateSetup['toolpaths'][number][] }
  }[] = []
  for (const { input, toolpath } of entries) {
    const tp = { tool: toolpathTool(input.tool, input.toolSnapshotId), toolpath }
    const last = out.at(-1)
    if (last !== undefined && last.id === input.setup.id) last.setup.toolpaths.push(tp)
    else
      out.push({
        id: input.setup.id,
        setup: {
          direction: input.setup.direction,
          rotation: input.setup.rotation,
          zero: input.setup.zero,
          // SM-10c: a tilted setup sweeps in its frame
          ...(input.setup.tilt === undefined ? {} : { tilt: simulateTilt(input.setup.tilt) }),
          toolpaths: [tp],
        },
      })
  }
  return out
}

/**
 * The simulations of the truth before an operation, from the operations before it in machining
 * order (`earlier`) and the plan's as-cut stamps: `plan` sweeps the ones not yet cut, `runs` the
 * cut ones and lowers the stamps in; each absent when it has nothing.
 */
export function truthBeforeInput(
  earlier: readonly UpstreamEntry[],
  stamps: readonly AsCutStamp[],
  stock: StockSize,
): { plan?: SimulateInput; runs?: SimulateInput } {
  const cell = seedCell(stock)
  const plan = setupsOf(earlier.filter((e) => e.input.cut !== true))
  const runs = setupsOf(earlier.filter((e) => e.input.cut === true))
  // a stamp's face needs its map even with no cut toolpath there
  for (const st of stamps)
    if (!runs.some((s) => s.direction === st.direction))
      runs.push({ direction: st.direction, rotation: 0, zero: [0, 0], toolpaths: [] })
  return {
    ...(plan.length === 0 ? {} : { plan: { stock, cell, setups: plan } }),
    ...(runs.length === 0 ? {} : { runs: { stock, cell, setups: runs } }),
  }
}
