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
import { setupAlignment, setupZero } from '../../plan/alignment'
import { setupDirection, setupRotation, setupStockSize } from '../../plan/setups'
import type { LoadedPlan } from '../../plan/plan'
import type { SetupDTO } from '../../plan/plan.dto'
import { setupWorkholding } from '../../plan/workholding/setup'
import { stockEnvelope } from '../../plan/workholding/envelope'
import { holderSizes } from '../../plan/workholding/findings'
import { toolStickout } from '../../plan/stickout'
import { resolveHolder } from '../../library/holder'
import type { ClearanceSegment } from '../../stock/clearance'
import { toolpathTool } from '../../toolpath/inputs'
import type { ToolpathTool, Vec3 } from '../../toolpath/model'
import { simulationCell } from './column-map'
import type { SimulationLayout, SimulationSetup, TiltedLayout } from './stock-simulation'
import type { SimZeroOn } from './tiles'
import { inProcessCell } from '../../plan/in-process-stock'
import { DIRECTION } from '../../geometry/face'
import { setupFixtureHeight } from '../../plan/posed-size'
import { setupFrameOf } from '../../plan/setup-frame'
import type { SetupFrame } from '../../stock/query'
import { posedBox, tiltedPose, type StockPose } from './stock-pose'

/** The up face lies at least this far (mm) below the travel's top, plus the workholding's clearance. */
export const STOCK_TOP_MARGIN = 5
/**
 * Room over the up face for an air pass of a cut through the stock (docs/modes/run-air-pass.md):
 * the stock's height plus this (mm): the gap, the cut into the spoilboard and the margin to the top.
 */
const AIR_PASS_ROOM = 5
/** The stock's underside stays this far (mm) above the travel's bottom: cuts through it fit. */
const STOCK_BOTTOM_MARGIN = 5

/**
 * Machine Z of the stock's highest point as the virtual operator lays it: low enough for an air
 * pass of a cut through it (`height` mm), as far as the travel goes, and never higher than
 * `STOCK_TOP_MARGIN` + the workholding's clearance below the top.
 */
function laidTopZ(machine: Machine, clearance: number, height: number): number {
  const highest = -STOCK_TOP_MARGIN - clearance
  const pullOff = machine.pullOff.mapOr(1, (q) => q.canonical)
  const lowest = -machine.travel.z.canonical + height + STOCK_BOTTOM_MARGIN
  return Math.min(highest, Math.max(-pullOff - height - AIR_PASS_ROOM, lowest))
}

/**
 * Where the virtual operator lays `setup`'s stock: the setup frame's origin (the up face's
 * front-left corner, on the up face) in machine coordinates, mm. X/Y at the setup's placement
 * (the travel's min end + placement, plan's `[−travel, 0]` frame) or centred on the travel (a
 * tile: its window is, not the longer stock, so the tile is within reach, alpha UXR8); Z at
 * `laidTopZ`.
 */
export function simulatedStockCorner(plan: LoadedPlan, machine: Machine, setup: SetupDTO): Vec3 {
  const size = setupStockSize(plan.stock, setup)
  const at = (axis: 'x' | 'y'): number => {
    const travel = machine.travel[axis].canonical
    const placed = setup.placement?.[axis]
    if (placed !== undefined) return -travel + placed
    const t = setup.tile
    const middle =
      t?.axis === axis
        ? t.start + t.index * (t.window - t.overlap) + t.window / 2
        : size[axis][1] / 2
    return -travel / 2 - middle
  }
  return [at('x'), at('y'), laidTopZ(machine, setupWorkholding(setup, plan).clearance, size.z[1])]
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
  port?: Region2dPort,
): { readonly n: number; readonly tool: ToolpathTool; readonly envelope?: ClearanceSegment[] }[] {
  const out: { n: number; tool: ToolpathTool; envelope?: ClearanceSegment[] }[] = []
  const seen = new Set<string>()
  for (const op of setup.operations) {
    const id = op.tool
    if (id === undefined || seen.has(id)) continue
    const tool = plan.tools.get(id)
    if (tool === undefined) continue
    seen.add(id)
    const stickout = toolStickout(plan, id, port).mapOr(0, (s) => s.stickout)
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
 * Undefined for a side setup (no column map for it until tri-dexel, SMQ2), a tilted setup (SM-10d,
 * STQ10: laid on its fixture instead, `tiltedLayoutOf`) or past 255 tools.
 */
export function simulationLayoutOf(
  plan: LoadedPlan,
  machine: Machine,
  setup: SetupDTO,
  port?: Region2dPort,
): SimulationLayout | undefined {
  const direction = setupDirection(setup)
  // a tilted setup is no column map's: it is laid on its fixture (`tiltedLayoutOf`, STQ10)
  if ((direction !== '+z' && direction !== '-z') || setup.plane !== undefined) return undefined
  const tools = setupTools(plan, setup, port)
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
    zeroOn: simZeroOn(plan, setup, port),
  }
}

/**
 * Hardening DF915: what `setup`'s work zero is on, from the same resolution `setupZero` reads
 * (`setupAlignment`): a part frame's corner (PF4; a side or tilted setup keeps the stock corner),
 * the stock corner (no zero, or one at 0, 0), else `planned` (an offset or an alignment point).
 */
export function simZeroOn(plan: LoadedPlan, setup: SetupDTO, port?: Region2dPort): SimZeroOn {
  if (setup.zero === undefined) return 'stockCorner'
  const a = setupAlignment(plan, setup, port)
  if (a.zeroPart !== undefined) return a.zeroPart
  return Math.abs(a.zero[0]) < 1e-9 && Math.abs(a.zero[1]) < 1e-9 ? 'stockCorner' : 'planned'
}

/**
 * DF410: a plan whose first setup is tilted starts with the raw stock lying flat, top up, as the
 * operator unpacks it (no setup laid, no work zero yet): the Start run check then lays it on the
 * fixture (`tiltedLayoutOf`, `run.simulation.stock { lay }`) as a later tilted setup is laid at
 * its setup change. Undefined past 255 tools.
 */
function rawLayoutOf(
  plan: LoadedPlan,
  machine: Machine,
  setup: SetupDTO,
  port: Region2dPort | undefined,
): SimulationLayout | undefined {
  const tools = setupTools(plan, setup, port)
  if (tools.length > 255) return undefined
  return {
    direction: '+z',
    rotation: 0,
    corner: simulatedStockCorner(plan, machine, { ...setup, direction: '+z', rotation: 0 }),
    tools,
    ...(tools.length > 0 ? { spindle: 1 } : {}),
  }
}

/**
 * The simulation of a plan on `machine`: its first setup laid (`simulationLayoutOf`; DF410 a
 * tilted one's raw stock flat, `rawLayoutOf`), the Balanced cell. Undefined when that setup can't
 * be laid (a side setup, past 255 tools).
 */
export function simulationSetupOf(
  plan: LoadedPlan,
  machine: Machine,
  port?: Region2dPort,
): SimulationSetup | undefined {
  const setup = plan.setups[0]
  if (setup === undefined) return undefined
  const layout =
    simulationLayoutOf(plan, machine, setup, port) ??
    (setup.plane === undefined ? undefined : rawLayoutOf(plan, machine, setup, port))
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

/**
 * Stock model SM-10d: how the virtual operator lays a tilted setup's stock on its fixture
 * (docs/architecture/stock-model.md#sm-10d-implemented): the pose as the flat lay and the
 * fixture's turn about the hinge edge (`tiltedPose`), the posed stock centred on the travel in X/Y
 * (or at its placement), its highest point at `laidTopZ`, and the work zero (G54 MPos) where the setup frame's origin lies (the footprint's lowest
 * (u, v) corner, Z0 on the plane). `angleError` (degrees): the fixture holds the stock that much
 * steeper (negative: flatter) about the same hinge edge, while the work zero stays where the plan
 * puts it (a wrong angle). Undefined for an axis setup.
 */
export function tiltedRunOf(
  plan: LoadedPlan,
  machine: Machine,
  setup: SetupDTO,
  opts: { readonly angleError?: number; readonly port?: Region2dPort } = {},
):
  | {
      readonly pose: StockPose
      /** The setup's WCS in the stock frame (Plan's sweep frame). */
      readonly frame: SetupFrame
      readonly workZero: Vec3
      readonly tools: ReturnType<typeof setupTools>
      readonly spindle: number | undefined
      readonly fixtureHeight: number | undefined
    }
  | undefined {
  // SM-10r: the setup's resolved frame (its WCS in the stock frame) and its tilt as a rigid turn
  const resolved = setupFrameOf(setup, plan, setupZero(plan, setup, opts.port))
  const turn = resolved.tiltTurn
  if (!resolved.tilted || turn === undefined) return undefined
  const stock = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const frame = resolved.wcs
  const up = DIRECTION[resolved.direction].n
  const rad = Math.PI / 180
  const at = (zero: Vec3, error: number) => tiltedPose(frame, zero, turn, up, error * rad)
  // laid with the work zero at the machine origin, then moved
  const b = posedBox(at([0, 0, 0], 0), stock)
  const place = (axis: 0 | 1): number => {
    const name = axis === 0 ? 'x' : 'y'
    const travel = machine.travel[name].canonical
    const placed = setup.placement?.[name]
    return placed === undefined
      ? -travel / 2 - (b.min[axis] + b.max[axis]) / 2
      : -travel + placed - b.min[axis]
  }
  const clearance = setupWorkholding(setup, plan).clearance
  const top = laidTopZ(machine, clearance, b.max[2] - b.min[2])
  const workZero: Vec3 = [place(0), place(1), top - b.max[2]]
  const tools = setupTools(plan, setup, opts.port)
  return {
    pose: at(workZero, opts.angleError ?? 0),
    frame,
    workZero,
    tools,
    spindle: tools.length > 0 ? 1 : undefined,
    fixtureHeight: setupFixtureHeight(setup),
  }
}

/**
 * STQ10: how the virtual operator lays a tilted setup live (`StockSimulation.layTilted`,
 * docs/architecture/stock-model.md#tilted-playback-and-run-live-stq10): `tiltedRunOf`'s exact
 * pose, work zero and tools, the fixture's height and the display cell (`inProcessCell`: the view
 * draws the truth's surface). Undefined for an axis setup or past 255 tools.
 */
export function tiltedLayoutOf(
  plan: LoadedPlan,
  machine: Machine,
  setup: SetupDTO,
  port?: Region2dPort,
): TiltedLayout | undefined {
  const run = tiltedRunOf(plan, machine, setup, port === undefined ? {} : { port })
  if (run === undefined || run.tools.length > 255) return undefined
  const { lay, fixture } = run.pose
  const stock = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  return {
    setupId: setup.id,
    pose: { lay, ...(fixture === undefined ? {} : { fixture }) },
    workZero: run.workZero,
    zeroOn: simZeroOn(plan, setup, port),
    tools: run.tools,
    ...(run.spindle === undefined ? {} : { spindle: run.spindle }),
    ...(run.fixtureHeight === undefined ? {} : { fixtureHeight: run.fixtureHeight }),
    cell: inProcessCell(stock),
  }
}
