// Hardening DF224 (TG #614): a chamfer under the next tile's uncut ledge. The user's Mirror tray
// (setup 3 of 4, tile 1 of 2) bevelled a joint step with a 90° V-bit: the bevel re-entered at its
// lead's end, 10 mm past the tile boundary, where the step's clearing had stopped at the seam, and
// ramped down into stock still at Z 0. Synthetic: a 200 × 40 × 20 board on 120 mm of X travel, a
// wide 8 mm step (pocket), a 4 mm pocket on its floor and a 1 mm chamfer of that pocket's edge
// (Z −8 under the step). Doc: docs/modes/tiling.md#material-past-the-boundary-df224,
// docs/modes/safe-links.md#material-check-df224
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { toolpathTool, toGeneratorInputs } from '../toolpath/inputs'
import { materialField, materialHits } from '../toolpath/material-check'
import type { Toolpath } from '../toolpath/model'
import { generateRequest } from '../toolpath/request'
import { clipRange } from '../toolpath/tile-clip'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import { currentSetupMaterial, materialFindings } from './material-check'
import { loadPlan } from './plan'
import { userTools } from './line-through.fixture'
import { planSetup } from './plan.fixture'
import { addMachine, addVBit, region2d, setCutting } from './tiling-oracle.testing'

const BOARD = {
  name: 'Board',
  shape: 'block',
  length: '200',
  width: '40',
  thickness: '20',
  material: { name: 'Walnut', class: 'hardwood' },
} as const

const rect = (cx: string, cy: string, l: string, w: string) => ({
  kind: 'rectangle',
  center: [cx, cy],
  length: l,
  width: w,
  cornerRadius: '5',
})

async function ledgePlan() {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc, stock: BOARD })
  await addVBit(s)
  const { flat, vbit } = await userTools(s)
  const partId = s.partId
  await s.run('design.pocket.add', { partId, shape: rect('100', '20', '180', '26'), depth: '8' })
  await s.run('design.pocket.add', {
    partId,
    on: 'pocket1.floor',
    shape: rect('100', '20', '160', '14'),
    depth: '4',
  })
  await s.run('design.chamfer.add', { partId, edgeOf: 'pocket2', width: '1', angle: '90' })
  for (const [operationId, id] of [
    ['pocket1', flat],
    ['pocket2', flat],
    ['chamfer1', vbit],
  ] as const)
    await s.run('design.operation.tool.set', {
      partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: id },
    })
  await s.run('project.apply', {})
  const planId = await s.create({
    machineLibraryItemId: await addMachine(s, { x: '120', y: '300' }),
  })
  const setupId = s.plan(planId).setups[0]!.id
  await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '50' } })
  await setCutting(s, [planId])
  return { s, svc, planId }
}

describe('a chamfer under the next tile’s uncut ledge (DF224)', () => {
  it('stops at the boundary, is named, and every tile exports clean', async () => {
    const { s, svc, planId } = await ledgePlan()
    const setups = s.plan(planId).setups
    expect(setups.map((x) => x.tile?.index)).toEqual([0, 1, 2])
    const all = expectOk(
      planOperationInputs(
        s.d.doc,
        planId,
        setups.flatMap((x) => x.operations.map((o) => o.id)),
        region2d,
      ),
    )
    const tile1 = all.filter((i) => i.setup.id === setups[0]!.id && i.tileClip !== undefined)
    const bevel = tile1.find((i) => i.operations.some((o) => o.id === 'chamfer1'))!
    const clip = bevel.tileClip!
    // the first operation keeps its lead; the later ones are deferred past the boundary
    expect(tile1.map((i) => i.tileClip?.deferred === true)).toEqual([false, true, true])
    const R = bevel.tool.diameter.canonical / 2
    const hi = clipRange(clip, 'path', R)[1]
    expect(hi).toBeCloseTo(clip.to! + clip.seam - R, 9)

    // every program passes the material check; tile 1's bevel stays before its seam
    for (const setup of setups)
      expectOk(await exportPlan(s.d.doc, planId, svc as never, { setupId: setup.id }))
    const cut = svc.toolpaths.last(planId, bevel.planOperationId)!.toolpath
    const xs = cut.passes.flatMap((p) => p.moves).map((m) => (m.kind === 'drill' ? m.at : m.to)[0])
    expect(Math.max(...xs)).toBeLessThanOrEqual(hi + 1e-6)

    const warnings = (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] })
      .warnings
    const deferred = warnings.filter((w) => w.rule === 'leadDeferred')
    expect(deferred.map((w) => [w.severity, w.params['setupId']])).toEqual([
      ['info', setups[0]!.id],
      ['info', setups[1]!.id],
    ])
    expect(deferred[0]!.message).toMatch(/stops .*at its boundary \(X [\d.]+ mm\)/)
    // DF225 T1: Plan runs the export's material check per setup once its toolpaths are current
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    const every = expectOk(planOperationInputs(s.d.doc, planId, undefined, region2d))
    for (const setup of plan.setups)
      expect(expectOk(currentSetupMaterial(plan, every, svc.toolpaths, setup, undefined)!)).toEqual(
        {
          hits: [],
          engagements: [],
          rims: { contacts: [], unknown: [] },
          standing: [],
        },
      )
    expect(
      warnings.filter((w) => w.code.startsWith('plan.travel') || w.rule === 'cutIntoMaterial'),
    ).toEqual([])
  })

  it('the old clip (the lead past the boundary) is caught by the material check', async () => {
    const { s, planId } = await ledgePlan()
    const setup = s.plan(planId).setups[0]!
    const inputs = expectOk(
      planOperationInputs(
        s.d.doc,
        planId,
        setup.operations.map((o) => o.id),
        region2d,
      ),
    ).filter((i) => i.tileClip !== undefined)
    // tile 1 as before DF224: every operation with its lead
    const old = inputs.map((i) => ({ ...i, tileClip: { ...i.tileClip!, deferred: false } }))
    const paths: Toolpath[] = old.map((i) =>
      expectOk(
        generateRequest(expectOk(toGeneratorInputs(i, region2d)), undefined, () => Ok(region2d)),
      ),
    )
    const ops = old.map((i, k) => ({
      tool: toolpathTool(i.tool, i.toolSnapshotId),
      toolpath: paths[k]!,
    }))
    const zero = old[0]!.setup.zero ?? [0, 0]
    const field = materialField([200, 40], [-zero[0], -zero[1]], paths, 4)
    const hits = expectOk(materialHits(field, ops))
    expect(hits.map((h) => [h.index, h.kind])).toEqual([[2, 'cut']])
    expect(hits[0]!.material).toBeCloseTo(0, 6)
    // the V-bit's bevel under the ledge, as Plan's finding (DF225 T1)
    const findings = materialFindings(setup.id, old, Ok({ hits, engagements: [], standing: [] }))
    expect(findings.map((f) => [f.code, f.severity, f.rule, f.planOperationId])).toEqual([
      ['plan.check', 'error', 'cutIntoMaterial', old[2]!.planOperationId],
    ])
    expect(findings[0]!.params).toMatchObject({ setupId: setup.id, role: 'cut', material: 0 })
    // with DF224's clip the same field finds nothing
    const now = inputs.map((i) =>
      expectOk(
        generateRequest(expectOk(toGeneratorInputs(i, region2d)), undefined, () => Ok(region2d)),
      ),
    )
    const fresh = materialField([200, 40], [-zero[0], -zero[1]], now, 4)
    expect(
      expectOk(
        materialHits(
          fresh,
          inputs.map((i, k) => ({
            tool: toolpathTool(i.tool, i.toolSnapshotId),
            toolpath: now[k]!,
          })),
        ),
      ),
    ).toEqual([])
  })
})
