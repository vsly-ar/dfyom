// @module-tag heavy
// Stock model SM-10d (docs/architecture/stock-model.md#sm-10d-implemented): the exported program
// of a 3+2 setup streamed headlessly through the virtual machine with the stock laid tilted on its
// fixture; the executed motion swept into the truth through the inverse pose equals Plan's truth
// within a cell; a fixture at a wrong angle shows as a finding; the turned stock probes as it lies.
// STQ10: Run's simulated stock lays the tilted setup live on its fixture (`layTilted`), the motion
// cuts the truth Plan predicts, and the next setup change carries the cut back into the columns.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { loadPlan, type LoadedPlan } from '../../plan/plan'
import { setupTilt } from '../../plan/inputs'
import { setupDirection } from '../../plan/setups'
import { TILTED_STOCK, tiltedPlan } from '../../plan/tilted.fixture'
import { simulateStock } from '../../stock/simulate-stock'
import { toolpathTool } from '../../toolpath/inputs'
import type { Toolpath } from '../../toolpath/model'
import { cutGridSize, simulateTilt, type SimulateSetup } from '../../toolpath/simulate'
import { toolProfile } from '../../toolpath/tool-profile'
import type { MotionSegment } from '../grbl/emulator/motion-tap'
import { streamProgram } from '../grbl/sender.fixture'
import { columnsOf } from './columns'
import { simulationLayoutOf, simulationSetupOf, tiltedLayoutOf, tiltedRunOf } from './plan-setup'
import { PosedStockRun } from './posed-run'
import { StockSimulation } from './stock-simulation'
import { poseFromStock, poseMatrix, posedBox } from './stock-pose'
import { dexelMesh } from '../../stock/dexel-mesh'
import { meshVolume } from '../../stock/mesh'

const CELL = 0.25

async function planned() {
  const t = await tiltedPlan()
  const { jobId } = (await t.run('plan.toolpath.generate', { planId: t.planId })) as {
    jobId: string
  }
  expectOk(await t.d.job(jobId).unwrap().result)
  const plan = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
  const setupId = plan.setups[1]!.id
  expectOk(
    await t.d.dispatch('plan.export', { planId: t.planId, setupId, target: '/out/b.nc' }, t.ui),
  )
  const lines = t.written
    .at(-1)!
    .split('\n')
    .filter((l) => l !== '')
  /** Plan's truth: every setup's toolpaths in its frame; `upTo` setups only, the rest laid empty. */
  const truth = (upTo: number, cell = CELL) => {
    const setups: SimulateSetup[] = plan.setups.map((setup, k) => {
      const s = setupTilt(setup, plan)
      return {
        direction: setupDirection(setup),
        rotation: 0,
        zero: [0, 0],
        ...(s === undefined ? {} : { tilt: simulateTilt(s) }),
        toolpaths:
          k >= upTo
            ? []
            : setup.operations.map((op) => {
                const got = expectOk(
                  t.d.query(
                    'plan.toolpath.get',
                    { planId: t.planId, planOperationId: op.id },
                    t.ui,
                  ),
                ).value as { toolpath: Toolpath }
                return {
                  tool: toolpathTool(plan.tools.get(op.tool!)!, op.tool!),
                  toolpath: got.toolpath,
                }
              }),
      }
    })
    return expectOk(simulateStock({ stock: TILTED_STOCK, cell, setups })).model
  }
  return { t, plan, lines, truth }
}

/** The exported program streamed on the virtual machine with the stock laid by `tiltedRunOf`. */
async function onVirtualMachine(
  plan: LoadedPlan,
  lines: readonly string[],
  start: ReturnType<Awaited<ReturnType<typeof planned>>['truth']>,
  angleError = 0,
) {
  const setup = plan.setups[1]!
  const laid = tiltedRunOf(plan, plan.machine.unwrap(), setup, { angleError })!
  const run = expectOk(
    PosedStockRun.create({
      stock: TILTED_STOCK,
      cell: CELL,
      pose: laid.pose,
      ref: laid.workZero,
      tools: laid.tools,
      spindle: laid.spindle,
      start,
    }),
  )
  const segments: MotionSegment[] = []
  await streamProgram(lines, plan.machine.unwrap(), {
    workOffset: laid.workZero,
    motionTap: (s) => {
      segments.push(s)
      run.segment(s)
    },
  })
  return { run, laid, segments }
}

describe('a 3+2 setup on the virtual machine (SM-10d)', () => {
  it('cuts what Plan predicts within a cell; a wrong angle is a finding; the tilted stock probes as it lies', async () => {
    const { plan, lines, truth } = await planned()
    const predicted = truth(2)
    const before = truth(1)

    // the exact lay: the work zero on the plane at the footprint's corner, the hinge level
    const exact = await onVirtualMachine(plan, lines, before)
    expect(exact.segments.length).toBeGreaterThan(100)
    const verified = exact.run.verify(predicted)
    // no ray of any family differs by more than a cell (measured: none differs at all)
    expect(verified.difference.equal).toBe(true)
    expect(verified.difference.max).toBeLessThanOrEqual(CELL)
    expect(verified.findings).toEqual([])
    // the pocket was cut: the run removed the plane pocket's volume from the start
    const cut = before.volume() - exact.run.truth().volume()
    expect(cut).toBeGreaterThan(2500)

    // the fixture 2° steeper about the same hinge edge (the work zero where the plan puts it):
    // the pocket lands deeper and turned; the verification says so
    const wrong = await onVirtualMachine(plan, lines, before, 2)
    const off = wrong.run.verify(predicted)
    expect(off.difference.equal).toBe(false)
    const finding = off.findings.find((f) => f.kind === 'offPlan')
    expect(finding).toMatchObject({ kind: 'offPlan' })
    expect(finding!.kind === 'offPlan' && finding!.volume).toBeGreaterThan(100)
    // 1° flatter too
    const flatter = await onVirtualMachine(plan, lines, before, -1)
    expect(flatter.run.verify(predicted).findings.map((f) => f.kind)).toContain('offPlan')

    // "As cut so far" with the tilted cut: the column map's top over the plane pocket is its floor
    const [nu, nv] = cutGridSize(TILTED_STOCK.length, TILTED_STOCK.width, CELL)
    const columns = columnsOf(predicted, nu, nv, TILTED_STOCK.thickness)!
    const k = (x: number, y: number) => Math.floor(y / CELL) * nu + Math.floor(x / CELL)
    const a = (15 * Math.PI) / 180
    const floor = TILTED_STOCK.thickness - 20 * Math.sin(a) - 6 / Math.cos(a)
    expect(Math.abs(columns.top[k(50, 20 * Math.cos(a))]! - floor)).toBeLessThan(2 * CELL)
    // the top pocket (axis setup) too
    expect(columns.top[k(20, 48)]).toBeCloseTo(TILTED_STOCK.thickness - 3, 3)

    // the probe scene: a tool lowered onto the tilted top face touches at its tilted height
    const tool = toolProfile(toolpathTool(plan.tools.values().next().value!, 't'))
    const top = poseFromStock(exact.laid.pose, [80, 50, TILTED_STOCK.thickness])
    expect(exact.run.touches(tool, [top[0], top[1], top[2] - 0.3])).toBe(true)
    expect(exact.run.touches(tool, [top[0], top[1], top[2] + 2])).toBe(false)
    // beside the stock, low: no fixture height known, nothing to touch
    const beside = poseFromStock(exact.laid.pose, [TILTED_STOCK.length + 20, 30, 0])
    expect(exact.run.touches(tool, beside)).toBe(false)
  }, 300_000)

  it('STQ10: Run lays the tilted setup live; its cut is Plan’s; a setup change carries it back', async () => {
    const { plan, lines, truth } = await planned()
    const machine = plan.machine.unwrap()
    const [axis, tilted] = plan.setups
    const first = simulationSetupOf(plan, machine)!
    const sim = new StockSimulation(first)
    // the axis setup's cut as the start (as Run's "As cut so far" lays it on the map's grid)
    const before = truth(1)
    const start = columnsOf(before, sim.map.nu, sim.map.nv, TILTED_STOCK.thickness)
    // the map's own grid: the truth at its cell
    expect(sim.cell).toBe(CELL)
    expect(sim.setStart(start)).toBe(true)

    // the setup change to the tilted setup: laid on its fixture, once
    const layout = tiltedLayoutOf(plan, machine, tilted!)!
    expect(layout.cell).toBe(0.5)
    expect(sim.layTilted(layout)).toBe(true)
    expect(sim.layTilted(layout)).toBe(false)
    expect(sim.tilted).toBe(true)
    expect(sim.fromBelow).toBe(false)
    expect(sim.workZero).toEqual(layout.workZero)
    expect(sim.pose()).toEqual(poseMatrix(layout.pose))
    expect(sim.box()).toEqual(posedBox(layout.pose, TILTED_STOCK))
    // the stock's tilted top probes where it lies (the surface under a point of it)
    const top = poseFromStock(layout.pose, [80, 50, TILTED_STOCK.thickness])
    expect(sim.surfaceUnder(top, 0.1)).toBeCloseTo(top[2], 0)

    // the exported program on the virtual machine, its motion cutting the simulated stock
    await streamProgram(lines, machine, {
      workOffset: layout.workZero,
      motionTap: (seg) => sim.segment(seg, layout.workZero),
    })
    const summary = sim.summary()
    expect(summary).toMatchObject({ tilted: true, cell: 0.5, findings: [] })
    // the removal is the tilted setup's in Plan's truth at the same cell, within 1 %
    const plannedCut = truth(1, 0.5).volume() - truth(2, 0.5).volume()
    expect(Math.abs(summary.removedVolume - plannedCut) / plannedCut).toBeLessThan(0.01)
    // the drawn surface is Plan's truth after the setup at the same cell, within 1 %
    const live = meshVolume(sim.mesh()!)
    const predicted = meshVolume(dexelMesh(truth(2, 0.5)))
    expect(Math.abs(live - predicted) / predicted).toBeLessThan(0.01)

    // the next setup change (back to the axis setup): off the fixture, the cut in the columns
    expect(sim.lay(simulationLayoutOf(plan, machine, axis!)!)).toBe(true)
    expect(sim.tilted).toBe(false)
    expect(sim.mesh()).toBeUndefined()
    const k = (x: number, y: number) =>
      Math.floor(y / sim.cell) * sim.map.nu + Math.floor(x / sim.cell)
    const a = (15 * Math.PI) / 180
    const floor = TILTED_STOCK.thickness - 20 * Math.sin(a) - 6 / Math.cos(a)
    expect(Math.abs(sim.map.top[k(50, 20 * Math.cos(a))]! - floor)).toBeLessThan(1)
    // the axis setup's top pocket kept
    expect(sim.map.top[k(20, 48)]).toBeCloseTo(TILTED_STOCK.thickness - 3, 3)
    // the removal counts on
    expect(sim.summary().removedVolume).toBeCloseTo(summary.removedVolume, 3)
  }, 300_000)
})
