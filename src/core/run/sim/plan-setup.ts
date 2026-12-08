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
import { stockEnvelope } from '../../plan/workholding/envelope'
import { holderSizes } from '../../plan/workholding/findings'
import { stickoutOf } from '../../plan/evaluate'
import { resolveHolder } from '../../library/holder'
import type { ClearanceSegment } from '../../stock/clearance'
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
  return [at('x'), at('y'), -STOCK_TOP_MARGIN - setupWorkholding(setup, plan).clearance]
}

/**
 * A setup's tools by the `T` numbers its program gives them: 1, 2, … in order of first use. SM-9:
 * each with the parts above its flutes the stock must not touch (`stockEnvelope`: its holder, the
 * tool's own or the machine's, at the shortest stickout the setup's operations give it: the
 * virtual operator chucks it as the plan says, and the shortest one checks the most).
 */
export function setupTools(
  plan: LoadedPlan,
  setup: SetupDTO,
): { readonly n: number; readonly tool: ToolpathTool; readonly envelope?: ClearanceSegment[] }[] {
  const out: { n: number; tool: ToolpathTool; envelope?: ClearanceSegment[] }[] = []
  const seen = new Set<string>()
  for (const op of setup.operations) {
    const id = op.tool
    if (id === undefined || seen.has(id)) continue
    const tool = plan.tools.get(id)
    if (tool === undefined) continue
    seen.add(id)
    const stickout = Math.min(
      ...setup.operations.filter((o) => o.tool === id).map((o) => stickoutOf(o, tool)),
    )
    const envelope = stockEnvelope(
      {
        diameter: tool.diameter.canonical,
        ...(tool.shankDiameter.isSome()
          ? { shankDiameter: tool.shankDiameter.unwrap().canonical }
          : {}),
        fluteLength: tool.fluteLength.canonical,
      },
      stickout,
      resolveHolder(tool, plan.machine).mapOr(undefined, holderSizes),
    )
    out.push({
      n: out.length + 1,
      tool: toolpathTool(tool, id),
      ...(envelope.length === 0 ? {} : { envelope }),
    })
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
