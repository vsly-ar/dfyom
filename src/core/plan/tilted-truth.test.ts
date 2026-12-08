// Stock model SM-10h (docs/architecture/stock-model.md#sm-10h-implemented): a tilted setup reads
// the truth before it. SM-10c's 3+2 plan with a 40 × 30 top pocket 8 mm deep over the plane
// pocket (`cover`) and a second, inner plane pocket of the same tool (`inner`):
// - generation starts each plane operation at the material left (the top pocket's, the outer
//   plane pocket's): SM-11's air feed on the tilted setup against the same plan generated from
//   the stock box (before SM-10h), the same material removed;
// - the link between the plane operations is lowered over the cleared footprint;
// - no rapid of the tilted program (links and travel pass applied) enters the truth (the
//   stock-consistency check, DF272's, in the tilted frame), and the export passes the material
//   check, the travel pass and the holder check.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { frameCutGrid, stockMetrics } from '../stock/plan-metrics'
import { simulateStock } from '../stock/simulate-stock'
import { toGeneratorInputs, toolpathTool } from '../toolpath/inputs'
import type { Toolpath, Vec3 } from '../toolpath/model'
import { generateRequest } from '../toolpath/request'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { simulateTilt, type SimulateSetup } from '../toolpath/simulate'
import { toolProfile } from '../toolpath/tool-profile'
import type { CutToolpathEntry } from './in-process-stock'
import { planOperationInputs } from './inputs'
import { currentSetupTravel } from './material-check'
import { metricsTruthInput } from './metrics'
import { derivePasses } from './passes/derive'
import { tagPasses } from './passes/tag'
import { loadPlan } from './plan'
import { setupTilt } from './setup-frame'
import { currentSetupLinks } from './setup-links'
import { setupDirection } from './setups'
import { TILTED_STOCK, tiltedPlan } from './tilted.fixture'

const ui = uiSource()

/** The truth's cell of the rapid check (mm). */
const CELL = 0.25
/** A rapid probed this deep into the truth's surface is in material (mm): the raster's slack. */
const RAPID_DEPTH = 0.05

describe('a tilted setup reads the truth before it (SM-10h)', () => {
  it('starts at the material left, lowers its link and keeps its rapids out of the truth', async () => {
    const t = await tiltedPlan({ cover: true, inner: true })
    // a stickout that reaches the tilted clearance from the floor: the cleared footprint counts
    // (`StockHeights.clear`), as on an axis setup
    const first = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
    await t.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: first.setups[1]!.operations[0]!.id,
      stickout: '35',
    })
    const { jobId } = (await t.run('plan.toolpath.generate', { planId: t.planId })) as {
      jobId: string
    }
    expectOk(await t.d.job(jobId).unwrap().result)
    const plan = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
    const entry = (planOperationId: string) =>
      expectOk(t.d.query('plan.toolpath.get', { planId: t.planId, planOperationId }, ui))
        .value as CutToolpathEntry
    const inputs = expectOk(planOperationInputs(t.d.doc, t.planId))
    const tiltedOps = inputs.filter((i) => i.setup.tilt !== undefined)
    expect(tiltedOps.length).toBe(2)

    // the same tilted operations generated from the stock box (before SM-10h)
    const boxed = new Map<string, Toolpath>()
    for (const input of tiltedOps) {
      const tp = expectOk(generateRequest(expectOk(toGeneratorInputs(input))))
      boxed.set(input.planOperationId, tagPasses(tp, derivePasses(input), input.strategy.kind))
    }
    const now = metricsTruthInput(plan, entry)
    const before = metricsTruthInput(plan, (id) =>
      boxed.has(id) ? { toolpath: boxed.get(id)!, stale: false } : entry(id),
    )
    if (now.kind !== 'ready' || before.kind !== 'ready') throw new Error('not ready')
    const m = expectOk(stockMetrics(now.input))
    const b = expectOk(stockMetrics(before.input))
    // every operation measured, the tilted ones too (SM-11 on a tilted setup)
    expect(m.operations.map((o) => o.planOperationId).sort()).toEqual(
      inputs.map((i) => i.planOperationId).sort(),
    )
    const rows: string[] = []
    const lineTop = (tp: Toolpath) =>
      Math.max(
        ...tp.passes.flatMap((p) => p.moves.flatMap((x) => (x.kind === 'line' ? [x.to[2]] : []))),
      )
    for (const input of tiltedOps) {
      const id = input.planOperationId
      const a = m.operations.find((o) => o.planOperationId === id)!
      const o = b.operations.find((x) => x.planOperationId === id)!
      rows.push(
        `${id}: air ${o.air.air.toFixed(0)} of ${o.air.feed.toFixed(0)} mm (${o.air.seconds.toFixed(1)} s) → ${a.air.air.toFixed(0)} of ${a.air.feed.toFixed(0)} mm (${a.air.seconds.toFixed(1)} s); removed ${o.removed.toFixed(1)} → ${a.removed.toFixed(1)} mm³`,
      )
      // far less air, the same material removed
      expect(a.air.air).toBeLessThan(o.air.air / 3)
      expect(Math.abs(a.removed - o.removed)).toBeLessThan(0.01 * o.removed)
      expect(a.load).not.toBeNull()
      // the first fed move starts lower than from the stock box over the region
      expect(lineTop(entry(id).toolpath!)).toBeLessThan(lineTop(boxed.get(id)!) - 3)
    }
    console.log(`SM-10h air feed of the tilted operations (box → truth):\n${rows.join('\n')}`)
    expect(m.volume).toBeCloseTo(b.volume, 3)

    // the link between the two plane operations is lowered over the cleared footprint
    const setupDTO = t.d.doc.plans[t.planId]!.setups[1]!
    const travel = currentSetupTravel(plan, inputs, t.toolpaths, setupDTO)
    expect(travel.truth).toBeDefined()
    const links = currentSetupLinks(
      inputs,
      t.toolpaths,
      setupDTO,
      plan.stock,
      plan.machine,
      travel,
    )!
    expect(links.collisions).toEqual([])
    expect(links.summary.low).toBe(1)
    const link = links.links[0]!
    expect(link.level).toBeLessThan(5)
    expect(link.fullSeconds - link.seconds).toBeGreaterThan(1)
    console.log(
      `SM-10h link: level ${link.level.toFixed(2)} (clearance ${tiltedOps[0]!.setup.clearanceHeight.toFixed(2)}), ${link.fullLength.toFixed(1)} → ${link.length.toFixed(1)} mm, ${(link.fullSeconds - link.seconds).toFixed(2)} s saved`,
    )

    // no rapid of the tilted program enters the truth: the axis setup's cut, then the program's
    // moves in order on a grid in the tilted WCS (DF272's check, `frameCutGrid`)
    const setups: SimulateSetup[] = plan.setups.slice(0, 1).map((setup) => ({
      direction: setupDirection(setup),
      rotation: 0,
      zero: [0, 0],
      toolpaths: setup.operations.map((op) => ({
        tool: toolpathTool(plan.tools.get(op.tool!)!, op.tool!),
        toolpath: entry(op.id).toolpath!,
      })),
    }))
    const truth = expectOk(
      simulateStock({ stock: TILTED_STOCK, cell: CELL, setups }, { families: 'xyz' }),
    ).model
    const tilt = setupTilt(plan.setups[1]!, plan)!
    const frame = resolveSetupFrame(
      { direction: '+z', rotation: 0, tilt: simulateTilt(tilt) },
      TILTED_STOCK,
    )
    const grid = frameCutGrid(truth, frame.wcs)!
    const bad: string[] = []
    let rapids = 0
    for (const [i, input] of tiltedOps.entries()) {
      const tool = toolpathTool(input.tool, input.toolSnapshotId)
      const profile = toolProfile(tool)
      const slim = toolProfile({ ...tool, diameter: tool.diameter - 2 * RAPID_DEPTH })
      let at: Vec3 | undefined
      for (const mv of links.toolpaths[i]!.passes.flatMap((p) => p.moves)) {
        if (mv.kind === 'rapid' && at !== undefined) {
          rapids++
          grid.resetStats()
          grid.cut(slim, at, [{ kind: 'line', to: mv.to, feed: 1, role: 'approach' }])
          if (grid.stats.depth > RAPID_DEPTH)
            bad.push(`${input.planOperationId}: rapid to ${mv.to.join(',')} ${grid.stats.depth}`)
          at = mv.to
        } else at = grid.cut(profile, at, [mv]) ?? at
      }
    }
    expect(rapids).toBeGreaterThan(4)
    expect(bad).toEqual([])
    // the check sees material: a rapid down into the plane beside the pockets is in it
    const probe = frameCutGrid(truth, frame.wcs)!
    const slim = toolProfile({ ...toolpathTool(tiltedOps[0]!.tool, 't'), diameter: 5.9 })
    probe.cut(slim, [80, 30, 20], [{ kind: 'line', to: [80, 30, -2], feed: 1, role: 'approach' }])
    expect(probe.stats.depth).toBeGreaterThan(2)

    // exported: the material check, the travel pass and the holder check on the truth pass
    const out = expectOk(
      await t.d.dispatch(
        'plan.export',
        { planId: t.planId, setupId: setupDTO.id, target: '/out/h.nc' },
        ui,
      ),
    )
    expect(out.value).toMatchObject({ filePath: '/out/h.nc' })
    const zs = [...t.written.at(-1)!.matchAll(/Z(-?\d+(?:\.\d+)?)/g)].map((x) => Number(x[1]))
    expect(Math.min(...zs)).toBeCloseTo(-10, 3)
  }, 240_000)
})
