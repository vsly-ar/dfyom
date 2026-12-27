// UXP1: a drill added to the library without a preset gets the calculator's careful values in the
// plan, and no value the user entered is replaced.
// Doc: docs/architecture/feeds-speeds.md#drills-uxp1
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { designSetup } from '../design/design.fixture'
import { libraryInput, machineValues } from '../library/library.fixture'
import type { PlanDTO } from './plan.dto'

interface Field {
  readonly value: number
  readonly source: string
}

async function drilledPlan(
  cls: string,
  preset?: object,
  holes: readonly object[] = [{}],
  pocketDepth?: string,
) {
  const s = await designSetup({
    stock: {
      name: cls,
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: cls, class: cls },
    },
  })
  if (pocketDepth !== undefined)
    await s.run('design.pocket.add', {
      partId: s.partId,
      depth: pocketDepth,
      shape: {
        kind: 'rectangle',
        center: ['20', '30'],
        length: '16',
        width: '16',
        cornerRadius: '3',
      },
    })
  for (const [k, h] of holes.entries())
    await s.run('design.drilling.add', {
      partId: s.partId,
      center: [String(20 + 20 * k), '30'],
      diameter: '3',
      ...h,
    })
  await s.run('library.tool.add', {
    values: {
      name: 'Drill 3',
      type: 'drill',
      diameter: '3',
      fluteLength: '30',
      overallLength: '60',
      fluteCount: '2',
      pointAngle: '118',
      toolMaterial: 'hss',
      presets: preset === undefined ? [] : [preset],
    },
  })
  const { kind: _, ...m } = machineValues()
  const machine = (await s.run('library.machine.add', { values: libraryInput(m) })) as {
    id: string
  }
  const { planId } = (await s.run('plan.create', {
    partId: s.partId,
    machineLibraryItemId: machine.id,
  })) as { planId: string }
  const query = <T>(name: string) => expectOk(s.d.query(name, { planId }, uiSource())).value as T
  const plan = (): PlanDTO => s.d.doc.plans[planId]!
  const opId = plan()
    .setups.flatMap((x) => x.operations)
    .find((o) => o.designOperationIds.some((d) => d !== 'pocket1'))!.id
  return {
    s,
    planId,
    opId,
    holes: () =>
      plan()
        .setups.flatMap((x) => x.operations)
        .find((o) => o.id === opId)!.designOperationIds,
    cycle: () =>
      (
        query<{ operations: { id: string; strategy: { cycle?: string } }[] }>(
          'plan.operation.list',
        ).operations.find((o) => o.id === opId)!.strategy as { cycle?: string }
      ).cycle,
    errors: () =>
      query<{ warnings: { severity: string }[] }>('plan.warning.list').warnings.filter(
        (w) => w.severity === 'error',
      ),
    feeds: () =>
      query<{ operations: { id: string; feeds: Record<string, Field | null> }[] }>(
        'plan.operation.list',
      ).operations.find((o) => o.id === opId)!.feeds,
  }
}

describe('a drill of your own (UXP1)', () => {
  for (const cls of ['sheetGood', 'hardwood', 'aluminum', 'steel'])
    it(`plans in ${cls} without an error`, async () => {
      const p = await drilledPlan(cls)
      expect(p.errors()).toEqual([])
      const f = p.feeds()
      for (const k of ['spindleSpeed', 'feedRate', 'plungeRate'])
        expect(f[k]?.source, k).toBe('calculator')
    })

  it('the deepest hole of the operation sets the speed and feed (DF1539)', async () => {
    // through holes: one from a pocket's floor, 8 mm of material, one from the top, 20 mm
    const low = { on: 'pocket1.floor' }
    const shallow = await drilledPlan('aluminum', undefined, [low], '12')
    const mixed = await drilledPlan('aluminum', undefined, [low, {}], '12')
    expect(mixed.holes()).toHaveLength(2)
    const [a, b] = [shallow.feeds(), mixed.feeds()]
    expect(b['spindleSpeed']!.value).toBeCloseTo(a['spindleSpeed']!.value / 2, 3)
    expect(b['plungeRate']!.value).toBeCloseTo(a['plungeRate']!.value / 4, 3)
    // the deepest one also decides the pecks, not the first
    expect(mixed.cycle()).toBe('peck')
  })

  it("the drill's own preset and entered values stay", async () => {
    const p = await drilledPlan('aluminum', {
      name: 'Mine',
      materialClass: 'aluminum',
      spindleSpeed: '9000',
      feedRate: '270',
      plungeRate: '270',
    })
    expect(p.feeds()['feedRate']).toMatchObject({ value: 270, source: 'preset' })
    await p.s.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: p.opId,
      passes: [{ type: 'drill', feeds: { overrides: { plungeRate: '222' } } }],
    })
    expect(p.feeds()['plungeRate']).toMatchObject({ value: 222, source: 'override' })
    expect(p.feeds()['spindleSpeed']).toMatchObject({ value: 9000, source: 'preset' })
  })
})
