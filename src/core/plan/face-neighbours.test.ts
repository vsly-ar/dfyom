// DF1462: a cut on a flat face into another part on the stock is refused before anything is
// generated; a slot in the waste between two parts is not
// (docs/plans/proposal-stock-and-part.md#a-cut-on-a-face-into-another-part-df1462).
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

/** 100 × 60 × 20: the frames of Bracket at x 5…45 and Lid at x 55…95 (or `lidAt`), y 10…50. */
async function sheet(lidAt = '55') {
  const s = await planSetup({ part: false, stock: testStock('20'), services: { region2d } })
  const frame = (x: string) => ({ size: ['40', '40'], at: [x, '10'] })
  await s.run('design.part.update', { partId: s.partId, name: 'Bracket', frame: frame('5') })
  const { partId: lid } = (await s.run('design.part.add', {
    name: 'Lid',
    onStockOf: s.partId,
    frame: frame(lidAt),
  })) as { partId: string }
  await s.run('design.pocket.add', { partId: lid, depth: '3', shape: rect(20, 20, 10, 10) })
  /** The cuts refused in a plan of `parts`, and whether generation refuses too. */
  const refused = async (parts: string[]) => {
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId, parts })
    const { warnings } = s.d.query('plan.warning.list', { planId }, uiSource()).unwrap().value as {
      warnings: PlanWarning[]
    }
    const found = warnings.filter((w) => w.rule === 'cutsOtherPart')
    for (const w of found) expect(w.severity).toBe('error')
    const app = overcutApp(s.d.doc, s.library, planId)
    const { jobId } = expectOk(
      await app.d.dispatch('plan.toolpath.generate', { planId }, uiSource()),
    ).value as { jobId: string }
    const result = await app.d.job(jobId).unwrap().result
    const text = JSON.stringify(result.isErr() ? result.unwrapErr().issues : result.unwrap())
    expect(text.includes('"rule":"cutsOtherPart"')).toBe(found.length > 0)
    // once per cut: a roughed pocket has two plan operations, both refused
    const cuts = found.map((w) => `${w.params?.['operation']} into ${w.params?.['partName']}`)
    return [...new Set(cuts)]
  }
  const pocket = (x: number, length: number, more: object = {}) =>
    s.run('design.pocket.add', {
      partId: s.partId,
      depth: '4',
      shape: rect(x, 20, length, 10),
      ...more,
    })
  return Object.assign(s, { lid, refused, pocket, both: [s.partId, lid] })
}

describe('a cut on a face into another part (DF1462)', () => {
  it('a pocket on the top: refused, planned together or with Lid left out', async () => {
    const s = await sheet()
    await s.pocket(65, 12)
    expect(await s.refused([s.partId])).toEqual(['pocket1 into Lid'])
    expect(await s.refused(s.both)).toEqual(['pocket1 into Lid'])
  })

  it('a pocket on the bottom: read where it lies on the stock', async () => {
    const s = await sheet()
    await s.pocket(65, 12, { on: 'stock.bottom' })
    const mirrored = await s.refused([s.partId])
    const t = await sheet()
    await t.pocket(-25, 12, { on: 'stock.bottom' })
    // the bottom's frame runs the other way along one axis: one of the two lies over Lid
    expect([mirrored.length, (await t.refused([t.partId])).length].sort()).toEqual([0, 1])
  })

  it('a through hole from the side crosses Lid; a blind one stops before it', async () => {
    const hole = (depth: object) => async () => {
      const s = await sheet()
      await s.run('design.drilling.add', {
        partId: s.partId,
        on: 'stock.side[3]',
        center: ['20', '10'],
        diameter: '6',
        ...depth,
      })
      return s.refused([s.partId])
    }
    expect(await hole({})()).toEqual(['drill1 into Lid'])
    expect(await hole({ bottom: 'flat', depth: '20' })()).toEqual([])
  })

  // 4 s alone: too near the limit of a busy computer for the quick tier (DF1618)
  it('a slot in the waste between the parts stays allowed', { tags: ['heavy'] }, async () => {
    const s = await sheet()
    // Lid's outline on its frame, x 55…95; the channel fills the gap, x 45…55
    await s.run('design.profile.add', {
      partId: s.lid,
      side: 'outside',
      shape: rect(20, 20, 40, 40),
      slotWidth: '6.3',
    })
    await s.pocket(45, 10)
    expect(await s.refused(s.both)).toEqual([])
    expect(await s.refused([s.partId])).toEqual([])
    // both parts draw it
    await s.run('design.pocket.add', { partId: s.lid, depth: '4', shape: rect(-5, 20, 10, 10) })
    expect(await s.refused(s.both)).toEqual([])
  })

  it('counts a copy beside Lid’s frame by its outline', async () => {
    const s = await sheet()
    await s.run('design.part.update', {
      partId: s.lid,
      frame: { size: ['16', '40'], at: ['79', '10'] },
    })
    await s.run('design.operation.remove', { partId: s.lid, operationId: 'pocket1' })
    const { operationId } = (await s.run('design.profile.add', {
      partId: s.lid,
      side: 'outside',
      shape: rect(8, 20, 16, 16),
      slotWidth: '6.3',
    })) as { operationId: string }
    await s.pocket(52, 8)
    expect(await s.refused(s.both)).toEqual([])
    await s.run('design.clones.add', {
      partId: s.lid,
      source: { operationIds: [operationId] },
      rows: [{ kind: 'offset', count: 1, du: '-25', dv: '0' }],
    })
    expect(await s.refused(s.both)).toEqual(['pocket1 into Lid'])
  })

  it('outlines that share their slot stay allowed', async () => {
    const s = await sheet('51.3')
    for (const partId of s.both)
      await s.run('design.profile.add', {
        partId,
        side: 'outside',
        shape: rect(20, 20, 40, 40),
        slotWidth: '6.3',
      })
    expect(await s.refused(s.both)).toEqual([])
    expect(await s.refused([s.partId])).toEqual([])
  })

  it('counts Lid’s outline, not its frame, and not what falls out of it', async () => {
    const s = await sheet()
    // Lid is x 65…95 of its frame, with a window at x 70…86, y 18…42
    await s.run('design.operation.remove', { partId: s.lid, operationId: 'pocket1' })
    await s.run('design.profile.add', {
      partId: s.lid,
      side: 'outside',
      shape: rect(25, 20, 30, 38),
      slotWidth: '6.3',
    })
    await s.run('design.profile.add', {
      partId: s.lid,
      side: 'inside',
      shape: rect(23, 20, 16, 24),
      slotWidth: '6.3',
    })
    const { operationId } = (await s.pocket(54, 9)) as { operationId: string }
    expect(await s.refused(s.both)).toEqual([])
    const at = (x: number) =>
      s.run('design.pocket.update', { partId: s.partId, operationId, shape: rect(x, 20, 12, 10) })
    await at(73)
    expect(await s.refused(s.both)).toEqual([])
    await at(60)
    expect(await s.refused(s.both)).toEqual([`${operationId} into Lid`])
  })
})
