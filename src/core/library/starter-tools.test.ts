// Hardening DF310: the starter tools are valid library tools in both unit systems, and a first
// plan made with an empty tool library gets its tools from them on a rebuild.
// Doc: docs/architecture/library.md#starter-tools-df310
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { buildTestPart, designSetup } from '../design/design.fixture'
import type { PlanDTO } from '../plan/plan.dto'
import { libraryInput, machineValues } from './library.fixture'
import { starterTools } from './starter-tools'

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
})
