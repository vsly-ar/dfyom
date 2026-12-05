/**
 * What the simulation lays and cuts with for a plan (hardening DF227 SM3): the virtual operator
 * lays the first setup's stock at its stock placement (DF198) or centred on the travel, its up
 * face where `run.connection.open { prepare }` puts the work zero, and the spindle holds the
 * setup's first tool. Doc: docs/modes/run-simulation.md#enter-simulation, #implementation-sm3
 *
 * Pure: a loaded plan in, plain data out. Headless.
 */
import type { Machine } from '../../library/machine'
import { setupDirection, setupRotation, setupStockSize } from '../../plan/setups'
import type { LoadedPlan } from '../../plan/plan'
import type { SetupDTO } from '../../plan/plan.dto'
import { setupWorkholding } from '../../plan/workholding/setup'
import { toolpathTool } from '../../toolpath/inputs'
import type { ToolpathTool, Vec3 } from '../../toolpath/model'
import { simulationCell } from './column-map'
import type { SimulationSetup } from './stock-simulation'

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
 * The simulation of a plan on `machine`: its first setup laid (`simulatedStockCorner`), the
 * Balanced cell, the setup's tools, the first one in the spindle. Undefined for a side setup
 * (no column map for it until tri-dexel, SMQ2) or past 255 tools.
 */
export function simulationSetupOf(plan: LoadedPlan, machine: Machine): SimulationSetup | undefined {
  const setup = plan.setups[0]
  if (setup === undefined) return undefined
  const direction = setupDirection(setup)
  if (direction !== '+z' && direction !== '-z') return undefined
  const stock = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const tools = setupTools(plan, setup)
  if (tools.length > 255) return undefined
  return {
    stock,
    direction,
    rotation: setupRotation(setup),
    corner: simulatedStockCorner(plan, machine, setup),
    cell: simulationCell(stock),
    tools,
    ...(tools.length > 0 ? { spindle: 1 } : {}),
  }
}
