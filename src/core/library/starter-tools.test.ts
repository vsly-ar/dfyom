// Hardening DF310: the starter tools are valid library tools in both unit systems, and a first
// plan made with an empty tool library gets its tools from them on a rebuild. DF540: the starter
// drill's presets give a drilling its feeds in the wood and plastic classes (no calculator data).
// Doc: docs/architecture/library.md#starter-tools-df310
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { buildTestPart, designSetup } from '../design/design.fixture'
import type { PlanDTO } from '../plan/plan.dto'
import { libraryInput, machineValues } from './library.fixture'
import { starterTools } from './starter-tools'

const plywood = {
  name: 'Birch plywood 18',
  shape: 'block',
  length: '100',
  width: '60',
  thickness: '18',
  material: { name: 'Birch plywood', class: 'sheetGood' },
}

/** A plan of the part on a machine with the starter tools added after it. */
async function starterPlan(s: Awaited<ReturnType<typeof designSetup>>, units: 'mm' | 'inch') {
  const { kind: _, ...m } = machineValues()
  const machine = (await s.run('library.machine.add', { values: libraryInput(m) })) as {
    id: string
  }
  const { planId } = (await s.run('plan.create', {
    partId: s.partId,
    machineLibraryItemId: machine.id,
  })) as { planId: string }
  for (const t of starterTools(units)) await s.run('library.tool.add', { values: t.values, units })
  await s.run('plan.rebuild', { planId })
  return planId
}

const toolless = (p: PlanDTO) =>
  p.setups.flatMap((s) => s.operations).filter((o) => o.tool === undefined).length

describe('starterTools (DF310)', () => {
  for (const units of ['mm', 'inch'] as const)
    it(`adds four tools in ${units}`, async () => {
      const s = await designSetup()
      for (const t of starterTools(units))
        await s.run('library.tool.add', { values: t.values, units })
      const { items } = expectOk(s.d.query('library.tool.list', {}, uiSource())).value as {
        items: { name: string; type: string }[]
      }
      expect(items.map((i) => i.type).sort()).toEqual([
        'chamferMill',
        'drill',
        'flatEndMill',
        'flatEndMill',
      ])
    })

  it('gives a first plan made without tools its tools on a rebuild', async () => {
    const s = await designSetup()
    await buildTestPart(s)
    const { kind: _, ...m } = machineValues()
    const machine = (await s.run('library.machine.add', { values: libraryInput(m) })) as {
      id: string
    }
    const { planId } = (await s.run('plan.create', {
      partId: s.partId,
      machineLibraryItemId: machine.id,
    })) as { planId: string }
    const before = toolless(s.d.doc.plans[planId]!)
    expect(before).toBeGreaterThan(0)
    for (const t of starterTools('mm')) await s.run('library.tool.add', { values: t.values })
    await s.run('plan.rebuild', { planId })
    expect(toolless(s.d.doc.plans[planId]!)).toBeLessThan(before)
  })

  for (const [units, cls] of [
    ['mm', 'sheetGood'],
    ['mm', 'softwood'],
    ['mm', 'hardwood'],
    ['mm', 'plastic'],
  ] as const)
    it(`DF540: the starter drill drills a ${cls} part (${units}) with its preset's feeds`, async () => {
      const s = await designSetup({ stock: { ...plywood, material: { name: cls, class: cls } } })
      await s.run('design.drilling.add', { partId: s.partId, center: ['30', '30'], diameter: '6' })
      const planId = await starterPlan(s, units)
      const plan = s.d.doc.plans[planId]!
      const drill = plan.setups.flatMap((x) => x.operations).find((o) => o.tool !== undefined)
      expect(drill, 'the drilling has a tool').toBeDefined()
      const { warnings } = expectOk(s.d.query('plan.warning.list', { planId }, uiSource()))
        .value as { warnings: { severity: string; code: string; rule?: string }[] }
      expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
      expect(warnings.map((w) => w.code)).not.toContain('feeds.noData')
    })

  it('DF542: the starter Flat 6 cuts a 20 mm part out (outline through), its nut clear', async () => {
    const s = await designSetup({ stock: { ...plywood, thickness: '20' } })
    await buildTestPart(s)
    const planId = await starterPlan(s, 'mm')
    const profile = s.d.doc.plans[planId]!.setups.flatMap((x) => x.operations).find((o) =>
      o.designOperationIds.includes('profile1'),
    )!
    expect(profile.tool, 'the outline has a tool').toBeDefined()
    const { warnings } = expectOk(s.d.query('plan.warning.list', { planId }, uiSource())).value as {
      warnings: { severity: string; code: string; rule?: string; planOperationId?: string }[]
    }
    const own = warnings.filter((w) => w.planOperationId === profile.id)
    expect(own.filter((w) => w.severity === 'error')).toEqual([])
    expect(own.map((w) => w.rule)).not.toContain('shortStickout')
  })

  it('DF540: the drill presets are per material class, in the unit system', () => {
    const drill = (units: 'mm' | 'inch') =>
      starterTools(units).find((t) => t.values['type'] === 'drill')!.values['presets'] as {
        materialClass: string
        feedRate: string
      }[]
    expect(drill('mm').map((p) => p.materialClass)).toEqual([
      'softwood',
      'hardwood',
      'sheetGood',
      'plastic',
    ])
    expect(drill('mm').find((p) => p.materialClass === 'sheetGood')!.feedRate).toBe('500')
    // 500 mm/min ≈ 19.7 in/min
    expect(drill('inch').find((p) => p.materialClass === 'sheetGood')!.feedRate).toBe('19.7')
  })
})
