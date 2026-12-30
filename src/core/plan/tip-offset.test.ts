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
import { deg, feed, len, libraryInput, num } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

interface OpView {
  id: string
  strategy: Record<string, number | string>
  feeds: Record<string, { value: number } | null>
}

/** A part (3 mm thick) with `cut` (a pocket or a profile) and a 1 × 45° chamfer on its edge. */
async function chamferPlan(
  cut: (s: Awaited<ReturnType<typeof planSetup>>) => Promise<unknown>,
  chamferArgs: object = {},
  toolExtra: object = {},
  thickness = '3',
) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc, stock: testStock(thickness) })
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
      ...toolExtra,
    }),
  })
  const edgeOf = (await cut(s)) as string
  await s.run('design.chamfer.add', { partId: s.partId, edgeOf, width: '1', ...chamferArgs })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const chamfer = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('chamfer1'))!.id
  const view = () =>
    (s.query('plan.operation.list', { planId }) as { operations: OpView[] }).operations.find(
      (o) => o.id === chamfer,
    )!
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  const errors = () => warnings().filter((w) => w.severity === 'error')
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
  return { s, planId, chamfer, view, warnings, errors, lowest }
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

/** A 40 × 24 R3 pocket with a Ø `island` island at its centre: gaps of (24 − island) / 2. */
const ringPocket = (island: string) => async (s: Awaited<ReturnType<typeof planSetup>>) => {
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [
      { kind: 'rectangle', center: ['0', '0'], length: '40', width: '24', cornerRadius: '3' },
      { kind: 'circle', center: ['0', '0'], diameter: island, op: 'subtract' },
    ],
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'named', shapeId: 'shape1', center: ['50', '30'] },
    depth: '2',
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

  it('a shallow bevel’s feed rises with De; the chip stays in the data band and the tool cap holds', async () => {
    const t = await chamferPlan(pocket('2'))
    const codes = t.warnings().map((w) => w.code)
    expect(codes).not.toContain('feeds.chipLoadHigh')
    expect(codes).not.toContain('feeds.rubbing')
    const capped = await chamferPlan(pocket('2'), {}, { maxFeedRate: feed('400') })
    expect(capped.view().feeds['feedRate']!.value).toBeCloseTo(400, 6)
    // DF860: the tool's max feed holds the risen feed
    expect(t.view().feeds['feedRate']!.value).toBeGreaterThan(400)
  })

  it('a narrow gap: both sides bevelled keep 0.5; against a sharp island it is made smaller', async () => {
    // 1.6 mm gaps between the rim and a Ø 20.8 island: both bevelled, the cones' far sides run
    // parallel to the other bevel (0.8 − 0.1 ≥ 0.5)
    const both = await chamferPlan(ringPocket('20.8'))
    expect(both.view().strategy).toMatchObject({ tipOffsetUsed: 0.5 })
    // the rim only: the far side meets the island's plain wall at the face, dt + w + 2·o ≤ 1.6
    const rim = await chamferPlan(ringPocket('20.8'), { loops: [0] })
    expect(rim.view().strategy).toMatchObject({ tipOffsetLimit: 'narrow' })
    expect(Number(rim.view().strategy['tipOffsetUsed'])).toBeCloseTo(0.8 - 0.1 - 0.5, 2)
    // a 0.6 mm gap with the rim only: nothing fits, 0
    const tight = await chamferPlan(ringPocket('22.8'), { loops: [0] })
    expect(tight.view().strategy).toMatchObject({ tipOffsetUsed: 0, tipOffsetLimit: 'narrow' })
  })

  it('a blind pocket floor 0.2 mm under the bevel: 0.1 mm, the tip clear of the floor', async () => {
    const t = await chamferPlan(pocket('1.2'))
    expect(t.view().strategy).toMatchObject({ tipOffsetLimit: 'air' })
    expect(Number(t.view().strategy['tipOffsetUsed'])).toBeCloseTo(0.1, 9)
    expect(await t.lowest()).toBeCloseTo(-1.1, 6)
    // a floor exactly where the asked 0.5 mm would put the tip: 0.2 mm above it
    const at = await chamferPlan(pocket('1.5'))
    expect(at.view().strategy).toMatchObject({ tipOffsetLimit: 'air' })
    expect(await at.lowest()).toBeCloseTo(-1.3, 6)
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

describe('a countersink’s point over a finished floor (DF1683)', () => {
  // Ø7 on a Ø5 edge with a 90° V-bit: plunged, its point goes 3.5 deep; contoured, 1.5
  const V12 = { diameter: len('12'), fluteLength: len('12') }
  const round = (depth: string) => async (s: Awaited<ReturnType<typeof planSetup>>) => {
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['50', '30'], diameter: '5' },
      depth,
    })
    return 'pocket1'
  }
  const hole =
    (depth: string, bottom: string) => async (s: Awaited<ReturnType<typeof planSetup>>) =>
      (
        (await s.run('design.drilling.add', {
          partId: s.partId,
          center: ['50', '30'],
          diameter: '5',
          bottom,
          depth,
        })) as { operationId: string }
      ).operationId

  it.each([
    ['a pocket’s floor', round('3.5'), 'contour', -1.5],
    ['0.1 mm above it', round('3.6'), 'contour', -1.5],
    ['0.2 mm above it', round('3.7'), 'plunge', -3.5],
    ['a flat hole’s bottom', hole('3.5', 'flat'), 'contour', -1.5],
  ] as const)('%s', async (_name, cut, entry, z) => {
    const t = await chamferPlan(cut, {}, V12, '8')
    expect(t.errors()).toEqual([])
    expect(t.view().strategy['entry']).toBe(entry)
    expect(await t.lowest()).toBeCloseTo(z, 6)
  })

  it('a drill point leaves room below the plunge', async () => {
    const t = await chamferPlan(hole('3.5', 'drillPoint'), {}, V12, '8')
    expect(t.view().strategy).toMatchObject({ entry: 'plunge' })
    expect(t.view().strategy['cutDepth']).toBeCloseTo(3.5, 9)
  })

  it('a plunge the user chose stays one', async () => {
    const t = await chamferPlan(round('3.5'), {}, V12, '8')
    await t.s.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: t.chamfer,
      passes: [{ params: { entry: 'plunge' } }],
    })
    expect(t.errors()).toEqual([])
    expect(await t.lowest()).toBeCloseTo(-3.5, 6)
  })
})
