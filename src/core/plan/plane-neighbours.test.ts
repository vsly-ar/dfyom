// DF1452: a cut on a user plane into another part on the stock is refused before anything is
// generated (docs/plans/proposal-stock-and-part.md#a-user-plane-cut-into-another-part-df1452).
import { describe, expect, it } from 'vitest'
import { testStock } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import type { PlanWarning } from './checks'
import { overcutApp } from './overcut.fixture'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

const rect = (x: number, y: number, length: number, width: number) => ({
  kind: 'rectangle' as const,
  center: [String(x), String(y)],
  length: String(length),
  width: String(width),
  cornerRadius: '3.5',
})

/** 100 × 60 × 20: Bracket at x 5…45, Lid at x 55…95; a plane falls 4° from the left edge. */
async function sheet() {
  const s = await planSetup({ part: false, stock: testStock('20'), services: { region2d } })
  const frame = (x: string) => ({ size: ['40', '40'], at: [x, '10'] })
  await s.run('design.part.update', { partId: s.partId, name: 'Bracket', frame: frame('5') })
  const { partId: lid } = (await s.run('design.part.add', {
    name: 'Lid',
    onStockOf: s.partId,
    frame: frame('55'),
  })) as { partId: string }
  await s.run('design.pocket.add', { partId: lid, depth: '3', shape: rect(20, 20, 10, 10) })
  await s.run('design.plane.set', { partId: s.partId, hinge: 'uMin', angle: '4°' })
  /** The refusals of a plan of `parts`, and why its toolpaths are not generated. */
  const planned = async (parts: string[]) => {
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId, parts })
    const { warnings } = s.d.query('plan.warning.list', { planId }, uiSource()).unwrap().value as {
      warnings: PlanWarning[]
    }
    const app = overcutApp(s.d.doc, s.library, planId)
    const { jobId } = expectOk(
      await app.d.dispatch('plan.toolpath.generate', { planId }, uiSource()),
    ).value as { jobId: string }
    const result = await app.d.job(jobId).unwrap().result
    const text = result.isErr() ? result.unwrapErr().issues : result.unwrap()
    const refused = [...JSON.stringify(text).matchAll(/"rule":"(planeCutsOtherPart)"/g)].map(
      (m) => m[1],
    )
    const found = warnings.filter((w) => w.rule === 'planeCutsOtherPart')
    return { found: found.map((w) => [w.severity, w.params]), refused }
  }
  return Object.assign(s, { lid, planned })
}

describe('a user-plane cut into another part (DF1452)', () => {
  for (const together of [false, true])
    it(`is refused, naming the part (${together ? 'planned together' : 'left out'})`, async () => {
      const s = await sheet()
      await s.run('design.facing.add', { partId: s.partId, on: 'plane1', depth: '0' })
      const r = await s.planned(together ? [s.partId, s.lid] : [s.partId])
      const params = { operation: 'facing1', part: s.lid, partName: 'Lid' }
      expect(r).toEqual({ found: [['error', params]], refused: ['planeCutsOtherPart'] })
    })

  it('a pocket on the plane: refused over Lid, not over its own part', async () => {
    for (const [x, refused] of [
      [60, ['planeCutsOtherPart']],
      [25, []],
    ] as const) {
      const s = await sheet()
      const shape = rect(x, 30, 10, 8)
      await s.run('design.pocket.add', { partId: s.partId, on: 'plane1', depth: '2', shape })
      const r = await s.planned([s.partId])
      expect(r.refused).toEqual(refused)
      expect(r.found).toHaveLength(refused.length)
    }
  })

  it('counts a copy beside the frame of a part planned together', async () => {
    const s = await sheet()
    await s.run('design.part.update', {
      partId: s.lid,
      frame: { size: ['20', '40'], at: ['75', '10'] },
    })
    await s.run('design.operation.remove', { partId: s.lid, operationId: 'pocket1' })
    const { operationId } = (await s.run('design.pocket.add', {
      partId: s.lid,
      depth: '3',
      shape: rect(10, 20, 10, 10),
    })) as { operationId: string }
    const shape = rect(56, 30, 8, 8)
    await s.run('design.pocket.add', { partId: s.partId, on: 'plane1', depth: '2', shape })
    expect((await s.planned([s.partId, s.lid])).refused).toEqual([])
    await s.run('design.clones.add', {
      partId: s.lid,
      source: { operationIds: [operationId] },
      rows: [{ kind: 'offset', count: 1, du: '-30', dv: '0' }],
    })
    expect((await s.planned([s.partId, s.lid])).refused).toEqual(['planeCutsOtherPart'])
  })
})
