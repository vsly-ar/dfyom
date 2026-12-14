// Holder and shank against the stock as cut (stock model SM-9), the proof's fixtures: an ER11
// nut on a Ø6 set 20 mm out, a 25 mm deep pocket in the floor of a 15 mm cavity – in the cavity's
// middle the nut dips 5 mm into it, clear of every wall (exported, and the independent G-code
// oracle clears the nut against the stock outside the cavity); beside the cavity's wall the nut
// meets the wall (Plan's error, the export refuses). Without a holder the plane rule stays.
// Spec: docs/modes/tool-holder.md#holder-against-the-stock,
// docs/architecture/stock-model.md#holder-and-shank-vs-stock-sm-9
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { libraryInput, machineValues } from '../library/library.fixture'
import { exportPlan, withoutAppVersion } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { planSetup } from './plan.fixture'
import { gcodeClearance } from './workholding/gcode-oracle.testing'

const region2d = nodeRegion2d()
const services = () => ({
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  toolpaths: createToolpathCache(),
  region2d,
})

const STOCK = {
  name: 'Hardwood',
  shape: 'block',
  length: '120',
  width: '100',
  thickness: '40',
  material: { name: 'Oak', class: 'hardwood' },
}

/** The cavity: 80 × 70, 15 deep, X20–100 Y15–85. */
const CAVITY = { center: ['60', '50'], length: '80', width: '70' }

/**
 * The deep pocket (20 × 20, 25 deep) in the cavity's floor: `middle` at the cavity's centre (the
 * nut keeps 17 mm from its walls); `wall` 2 mm from its front wall (the tool 5 mm from it).
 */
const DEEP = { middle: ['60', '50'], wall: ['60', '27'] } as const

async function holderStockCase(
  where: keyof typeof DEEP,
  holder: object | null = { preset: 'er11' },
) {
  const s = await planSetup({ part: false, stock: STOCK, services: services() })
  const pocket = (center: readonly string[], length: string, width: string, depth: string) =>
    s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center, length, width, cornerRadius: '4' },
      depth,
      floorRadius: '0',
    })
  await pocket(CAVITY.center, CAVITY.length, CAVITY.width, '15')
  await pocket(DEEP[where], '20', '20', '25')
  await s.run('project.apply', {})
  const { kind: _, ...m } = machineValues()
  const machineId =
    holder === null
      ? s.machineId
      : (
          (await s.run('library.machine.add', {
            values: { ...libraryInput({ ...m, name: 'ER11 router' }), holder },
          })) as { id: string }
        ).id
  const planId = await s.create({ machineLibraryItemId: machineId })
  const ops = s.plan(planId).setups[0]!.operations
  for (const op of ops)
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: op.id,
      toolLibraryItemId: s.tools.flat6,
    })
  // the deep pocket's tool is set 20 mm out: 5 mm less than its depth
  const deep = s
    .plan(planId)
    .setups[0]!.operations.find((o) =>
      o.designOperationIds.includes(s.d.doc.parts[s.partId]!.operations[1]!.id),
    )!
  await s.run('plan.operation.update', { planId, planOperationId: deep.id, stickout: '20' })
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  const generate = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  }
  return { s, planId, deep: deep.id, warnings, generate }
}

const reachOf = (ws: PlanWarning[], id: string) =>
  ws.filter((w) => w.planOperationId === id && w.rule === 'reach')
const holderOf = (ws: PlanWarning[]) => ws.filter((w) => w.rule === 'holderStock')

/** The stock outside the cavity, its top Z0 (the oracle's boxes; the cavity's corners left out). */
const OUTSIDE = [
  { x: [0, 20], y: [0, 100], top: 0 },
  { x: [100, 120], y: [0, 100], top: 0 },
  { x: [0, 120], y: [0, 15], top: 0 },
  { x: [0, 120], y: [85, 100], top: 0 },
] as const

describe('the ER11 nut dips into a wide cavity (SM-9)', () => {
  it('in the cavity’s middle: a pending warning, then clear; exported, the oracle clears the nut', async () => {
    const { s, planId, deep, warnings, generate } = await holderStockCase('middle')
    // before the toolpaths: the plane rule waits for the truth as a warning (generation goes on)
    expect(reachOf(warnings(), deep)).toEqual([
      expect.objectContaining({
        severity: 'warning',
        params: expect.objectContaining({ depth: 25, stickout: 20, stock: 'pending' }),
      }),
    ])
    expect(reachOf(warnings(), deep)[0]!.message).toMatch(
      /collet nut dips 5 mm below the stock top/,
    )
    await generate()
    const ws = warnings()
    expect(reachOf(ws, deep)).toEqual([])
    expect(holderOf(ws)).toEqual([])
    expect(ws.filter((w) => w.severity === 'error')).toEqual([])
    const text = withoutAppVersion(expectOk(await exportPlan(s.d.doc, planId, services())).text)
    // the oracle: the Ø19 nut 20 mm above the tip keeps clear of the stock outside the cavity
    // (margin 0: only where the nut is below the stock top)
    const nut = gcodeClearance(text, OUTSIDE, [{ radius: 9.5, above: 20 }], 0)
    expect(nut).toBeGreaterThan(1)
    expect(nut).toBeLessThan(Infinity)
  })

  it('beside the cavity’s wall: the nut meets the wall (Plan’s error, the export refuses)', async () => {
    const { s, planId, deep, warnings, generate } = await holderStockCase('wall')
    await generate()
    const ws = warnings()
    expect(reachOf(ws, deep)).toEqual([])
    const hits = holderOf(ws)
    expect(hits).toEqual([
      expect.objectContaining({
        code: 'plan.check',
        severity: 'error',
        planOperationId: deep,
        field: 'stickout',
        params: expect.objectContaining({ part: 'nut', material: 0, neededStickout: 25 }),
      }),
    ])
    expect(hits[0]!.message).toMatch(
      /the collet nut \(ER11, Ø19\) dips to Z-[\d.]+ and meets the stock as cut near X[\d.]+ Y[\d.]+: material up to Z0 lies within 1 mm of it \(tip Z-[\d.]+\).*chuck the tool with at least 26 mm out \(clear of its flutes\)/,
    )
    const err = expectErrCode(await exportPlan(s.d.doc, planId, services()), 'plan.check')
    expect(err.message).toMatch(/^Pocket 2: the collet nut \(ER11, Ø19\)/)
    expect(err.issues).toEqual([
      expect.objectContaining({
        rule: 'holderStock',
        params: expect.objectContaining({ part: 'nut' }),
      }),
    ])
    // chucked 25 mm out: exported
    await s.run('plan.operation.update', { planId, planOperationId: deep, stickout: '25' })
    expectOk(await exportPlan(s.d.doc, planId, services()))
  })

  it('without a holder: the plane rule (an error that blocks generation)', async () => {
    const { s, planId, deep, warnings } = await holderStockCase('middle', null)
    expect(reachOf(warnings(), deep)).toEqual([
      expect.objectContaining({
        severity: 'error',
        message: expect.stringMatching(/pocket depth must be at most the stickout$/),
      }),
    ])
    expectErrCode(await exportPlan(s.d.doc, planId, services()), 'plan.check')
  })
})
