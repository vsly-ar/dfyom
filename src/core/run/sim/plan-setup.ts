/**
 * What the simulation lays and cuts with for a plan (hardening DF227 SM3): the virtual operator
 * lays the first setup's stock at its stock placement (DF198) or centred on the travel, its up
 * face where `run.connection.open { prepare }` puts the work zero, and the spindle holds the
 * setup's first tool. SM6: a setup change lays the next setup's stock on the same cut stock
 * (`simulationLayoutOf`). Doc: docs/modes/run-simulation.md#enter-simulation,
 * #implementation-sm3, #implementation-sm6
 *
 * Pure: a loaded plan in, plain data out. Headless.
 */
import type { Region2dPort } from '../../geometry/2d/port'
import type { Machine } from '../../library/machine'
import { setupZero } from '../../plan/alignment'
import { setupDirection, setupRotation, setupStockSize } from '../../plan/setups'
import type { LoadedPlan } from '../../plan/plan'
import type { SetupDTO } from '../../plan/plan.dto'
import { setupWorkholding } from '../../plan/workholding/setup'
import { toolpathTool } from '../../toolpath/inputs'
import type { ToolpathTool, Vec3 } from '../../toolpath/model'
import { simulationCell } from './column-map'
import type { SimulationLayout, SimulationSetup } from './stock-simulation'

/** The up face lies this far (mm) below the travel's top, plus the workholding's clearance. */
export const STOCK_TOP_MARGIN = 5

/**
 * Where the virtual operator lays `setup`'s stock: the setup frame's origin (the up face's
 * front-left corner, on the up face) in machine coordinates, mm. X/Y at the setup's placement
 * (the travel's min end + placement, plan's `[−travel, 0]` frame) or centred on the travel; Z at
 * `STOCK_TOP_MARGIN` + the workholding's clearance below the travel's top.
 */
export function simulatedStockCorner(plan: LoadedPlan, machine: Machine, setup: SetupDTO): Vec3 {
  const size = setupStockSize(plan.stock, setup)
  const at = (axis: 'x' | 'y'): number => {
    const travel = machine.travel[axis].canonical
    const placed = setup.placement?.[axis]
    return placed === undefined ? -travel / 2 - size[axis][1] / 2 : -travel + placed
  }
  return [at('x'), at('y'), -STOCK_TOP_MARGIN - setupWorkholding(setup, plan.stock).clearance]
}

/** A setup's tools by the `T` numbers its program gives them: 1, 2, … in order of first use. */
export function setupTools(
  plan: LoadedPlan,
  setup: SetupDTO,
): { readonly n: number; readonly tool: ToolpathTool }[] {
  const out: { n: number; tool: ToolpathTool }[] = []
  const seen = new Set<string>()
  for (const op of setup.operations) {
    const id = op.tool
    if (id === undefined || seen.has(id)) continue
    const tool = plan.tools.get(id)
    if (tool === undefined) continue
    seen.add(id)
    out.push({ n: out.length + 1, tool: toolpathTool(tool, id) })
  }
  return out
}

/**
 * DF227 SM6: how the virtual operator lays `setup`'s stock (docs/modes/run-simulation.md
 * #setup-changes-carry-the-stock): its orientation, `simulatedStockCorner` (`placed` when the
 * setup has a stock placement on both axes), a tile's push, its tools by `T` with the first one,
 * and its work zero on the laid stock (the corner plus the setup's zero, as `prepareWorkZero`).
 * Undefined for a side setup (no column map for it until tri-dexel, SMQ2) or past 255 tools.
 */
export function simulationLayoutOf(
  plan: LoadedPlan,
  machine: Machine,
  setup: SetupDTO,
  port?: Region2dPort,
): SimulationLayout | undefined {
  const direction = setupDirection(setup)
  if (direction !== '+z' && direction !== '-z') return undefined
  const tools = setupTools(plan, setup)
  if (tools.length > 255) return undefined
  const corner = simulatedStockCorner(plan, machine, setup)
  const zero = setupZero(plan, setup, port)
  const t = setup.tile
  return {
    setupId: setup.id,
    direction,
    rotation: setupRotation(setup),
    corner,
    ...(setup.placement?.x !== undefined && setup.placement.y !== undefined
      ? { placed: true as const }
      : {}),
    ...(t === undefined || t.window - t.overlap <= 0
      ? {}
      : {
          tile: {
            group: `${t.group}:${direction}:${setupRotation(setup)}`,
            index: t.index,
            axis: t.axis,
            step: t.window - t.overlap,
          },
        }),
    tools,
    ...(tools.length > 0 ? { spindle: 1 } : {}),
    workZero: [corner[0] + zero[0], corner[1] + zero[1], corner[2]],
  }
}

/**
 * The simulation of a plan on `machine`: its first setup laid (`simulationLayoutOf`), the
 * Balanced cell. Undefined when that setup can't be laid (a side setup, past 255 tools).
 */
export function simulationSetupOf(
  plan: LoadedPlan,
  machine: Machine,
  port?: Region2dPort,
): SimulationSetup | undefined {
  const setup = plan.setups[0]
  if (setup === undefined) return undefined
  const layout = simulationLayoutOf(plan, machine, setup, port)
  if (layout === undefined) return undefined
  const stock = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  // SM7: the plan, so the compare finds the design the stock is cut to
  return { ...layout, stock, cell: simulationCell(stock), planId: plan.dto.id }
}
//SM6END
