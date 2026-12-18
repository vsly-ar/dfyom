// @module-tag heavy
// A chamfer's tip offset through the plan (hardening DF886): the default 0.5 mm, made smaller by
// the air the earlier cuts left (a blind pocket's floor, a through profile's tabs), the plan's
// depth and the toolpath's lowest Z o below the bevel, the feeds' Why with the contact range, the
// field cleared to 0. Spec: docs/modes/edge-chamfers.md#tip-offset-df886
import { describe, expect, it } from 'vitest'
import { testStock } from '../design/design.fixture'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

interface OpView {
  id: string
  strategy: Record<string, number | string>
}

/** A part 3 mm thick with `cut` (a pocket or a profile) and a 1 × 45° chamfer on its edge. */
async function chamferPlan(cut: (s: Awaited<ReturnType<typeof planSetup>>) => Promise<unknown>) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc, stock: testStock('3') })
  await s.run('library.tool.add', {
    values: libraryInput({
      name: 'V-bit 6',
      type: 'chamferMill' as const,
      diameter: len('6'),
      angle: deg('90'),
      fluteLength: len('8'),
      overallLength: len('50'),
      fluteCount: num('2'),
      toolMaterial: 'carbide' as const,
      presets: [],
    }),
  })
  const edgeOf = (await cut(s)) as string
  await s.run('design.chamfer.add', { partId: s.partId, edgeOf, width: '1' })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const chamfer = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('chamfer1'))!.id
  const view = () =>
    (s.query('plan.operation.list', { planId }) as { operations: OpView[] }).operations.find(
      (o) => o.id === chamfer,
    )!
  const errors = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
      (w) => w.severity === 'error',
    )
  const lowest = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
    const tp = (
      s.query('plan.toolpath.get', { planId, planOperationId: chamfer }) as { toolpath: Toolpath }
    ).toolpath
    return Math.min(
      ...tp.passes.flatMap((p) => p.moves.flatMap((m) => ('to' in m ? [m.to[2]] : []))),
    )
  }
  return { s, planId, chamfer, view, errors, lowest }
}

const pocket = (depth: string) => async (s: Awaited<ReturnType<typeof planSetup>>) => {
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '40',
      width: '24',
      cornerRadius: '3',
    },
    depth,
  })
  return 'pocket1'
}

const outline = (tabThickness: string) => async (s: Awaited<ReturnType<typeof planSetup>>) => {
  await s.run('design.profile.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '60',
      width: '30',
      cornerRadius: '5',
    },
    side: 'outside',
    slotWidth: '6',
    tabs: { count: '4', width: '6', thickness: tabThickness },
  })
  return 'profile1'
}

describe('chamfer tip offset in a plan (DF886)', () => {
  it('a 2 mm deep pocket: 0.5 mm by default, the tip 0.5 below the bevel; 0 turns it off', async () => {
    const t = await chamferPlan(pocket('2'))
    expect(t.errors()).toEqual([])
    const v = t.view()
    expect(v.strategy).toMatchObject({ entry: 'contour', tipOffset: 0.5, tipOffsetUsed: 0.5 })
    expect(v.strategy['tipOffsetLimit']).toBeUndefined()
    expect(v.strategy['cutDepth']).toBeCloseTo(1.5, 9)
    expect(await t.lowest()).toBeCloseTo(-1.5, 6)
    // the feeds' Why: the cone in contact from Ø 1 (2 · 0.5 · tan 45°) up, the speed there
    const f = t.s.query('plan.operation.feeds.get', {
      planId: t.planId,
      planOperationId: t.chamfer,
    }) as {
      inputs: { engagement: Record<string, unknown> }
      fields: Record<string, { derivation: { step: string; inputs: Record<string, unknown> }[] }>
    }
    expect(f.inputs.engagement).toMatchObject({ kind: 'chamfer', offset: 0.5 })
    const steps = f.fields['spindleSpeed']!.derivation
    const f10 = steps.find((d) => d.step === 'F10')!.inputs
    expect(f10['o']).toBe(0.5)
    expect(f10['Dmin']).toBeCloseTo(1, 9)
    expect(steps.some((d) => d.step === 'contactSpeed')).toBe(true)
    await t.s.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: t.chamfer,
      passes: [{ params: { tipOffset: '0 mm' } }],
    })
    expect(t.view().strategy['cutDepth']).toBeCloseTo(1, 9)
    expect(await t.lowest()).toBeCloseTo(-1, 6)
  })

  it('a blind pocket floor 0.2 mm under the bevel: 0.2 mm, the tip at the floor', async () => {
    const t = await chamferPlan(pocket('1.2'))
    expect(t.view().strategy).toMatchObject({ tipOffsetLimit: 'air' })
    expect(Number(t.view().strategy['tipOffsetUsed'])).toBeCloseTo(0.2, 9)
    expect(await t.lowest()).toBeCloseTo(-1.2, 6)
  })

  it('a through outline on tabs: never deeper into a tab than before', async () => {
    // tabs 1.8 thick on 3 mm: their tops 1.2 deep, 0.2 under the bevel
    const t = await chamferPlan(outline('1.8'))
    expect(t.view().strategy).toMatchObject({ tipOffsetLimit: 'air' })
    expect(await t.lowest()).toBeCloseTo(-1.2, 6)
    // tabs reaching above the bevel's bottom: no offset, the tip where it was
    const high = await chamferPlan(outline('2.5'))
    expect(high.view().strategy).toMatchObject({ tipOffsetUsed: 0, tipOffsetLimit: 'air' })
    expect(await high.lowest()).toBeCloseTo(-1, 6)
  })
})
