// @module-tag heavy
// Lines, levels and pieces have ids (C3, SP4, DF1457, DF1458): whatever changes in the split or
// the part, a plan, a name and a blank stay with their piece. The 610 mm panel, its outline from
// x 5 to 605. Spec: docs/modes/split-parts.md#a-piece-keeps-its-plans
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { createDispatcher } from '../../commands/dispatcher'
import { createAppRegistry } from '../../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../../commands/testing'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { exportPlan } from '../../post/plan-export'
import type { ProjectDoc } from '../../project/document'
import { docToFiles, loadProjectFiles } from '../../project/layout'
import { planSetup } from '../../plan/plan.fixture'
import { createToolpathCache } from '../../toolpath/cache'
import { createInProcessWorkers } from '../../commands/jobs'
import { Ok } from '../../../shared/result'
import type { PartDTO, SplitDTO } from '../part.dto'
import { PANEL_STOCK, panelCommands } from './split.fixture'

const region2d = nodeRegion2d()

const pieces = (doc: ProjectDoc): PartDTO[] =>
  Object.values(doc.parts)
    .filter((p) => p.derivedFrom !== undefined)
    .sort((a, b) => a.derivedFrom!.index - b.derivedFrom!.index)

const mm = (q: { exact: { num: string; den: string } }) =>
  Number(BigInt(q.exact.num)) / Number(BigInt(q.exact.den))

async function panel(...at: string[]) {
  const services = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, stock: PANEL_STOCK, services })
  for (const [name, args] of panelCommands(s.partId)) await s.run(name, args)
  const cut = (x: string[], levels: string[] = [], more: object = {}) => ({
    partId: s.partId,
    split: { lines: x.map((v) => ({ axis: 'x' as const, at: v })), levels, ...more },
  })
  const set = (...x: string[]) => s.run('design.split.set', cut(x))
  await set(...at)
  return {
    s,
    services,
    cut,
    set,
    /** [id, number, name] of each piece from left to right (and up). */
    row: () =>
      pieces(s.d.doc)
        .map((p) => ({ p, at: p.offset!.map((q) => -mm(q)) }))
        .sort((a, b) => a.at[0]! - b.at[0]! || a.at[2]! - b.at[2]!)
        .map(({ p }) => [p.id, p.derivedFrom!.index, p.name] as const),
    split: () => s.part().split!,
    planOf: (partId: string) => s.create({ partId, machineLibraryItemId: s.machineId }),
  }
}

const lineIdsOf = (split: SplitDTO) => split.lines.map((l) => l.id)

describe('ids of lines and levels', () => {
  it('stay with a moved line, and a number is not given twice', async () => {
    const t = await panel('200', '400')
    expect(lineIdsOf(t.split())).toEqual(['cut1', 'cut2'])
    await t.set('200', '430')
    expect(lineIdsOf(t.split())).toEqual(['cut1', 'cut2'])
    // in any order
    await t.set('430', '200')
    expect(lineIdsOf(t.split())).toEqual(['cut2', 'cut1'])
    await t.set('430')
    expect(lineIdsOf(t.split())).toEqual(['cut2'])
    await t.set('100', '430')
    expect(lineIdsOf(t.split())).toEqual(['cut3', 'cut2'])
    await t.s.run('design.split.set', { partId: t.s.partId, split: null })
    await t.s.run('design.split.set', t.cut(['305'], ['-6', '-12']))
    expect(lineIdsOf(t.split())).toEqual(['cut4'])
    expect(t.split().levelIds).toEqual(['level1', 'level2'])
    await t.s.run('design.split.set', t.cut(['305'], ['-12']))
    expect(t.split().levelIds).toEqual(['level2'])
    await t.s.run('design.split.set', t.cut(['305'], ['-12', '-5']))
    expect(t.split().levelIds).toEqual(['level2', 'level3'])
  })
})

describe('a piece keeps its plans, name and blank', () => {
  it('a line in front of a planned piece: it keeps id, number and plan; undo', async () => {
    const t = await panel('305')
    const [left, right] = t.row()
    const planId = await t.planOf(right![0])
    const record = t.s.d.doc.parts[right![0]]
    await t.set('100', '305')
    const row = t.row()
    // the larger half of the left piece stays it, the other is new
    expect(row.map((r) => r[1])).toEqual([3, 1, 2])
    expect(row[1]![0]).toBe(left![0])
    expect(row[2]).toEqual(right)
    expect(t.split().numbers).toEqual([3, 1, 2])
    // nothing of the piece changed: its plan is current
    expect(t.s.d.doc.parts[right![0]]).toEqual(record)
    expect(t.s.plan(planId).design.part.id).toBe(right![0])
    await t.s.undo()
    expect(t.row()).toEqual([left, right])
    expect(t.split().numbers).toBeUndefined()
    // the number was used
    await t.set('305', '100')
    expect(t.row().map((r) => r[1])).toEqual([4, 1, 2])
  })

  it('a removed line hands no piece to another; the smaller one goes with confirm', async () => {
    const t = await panel('200', '400')
    const [a, b, c] = t.row()
    const plans = [await t.planOf(a![0]), await t.planOf(b![0]), await t.planOf(c![0])]
    const e = await t.s.fail('design.split.set', t.cut(['400']), 'input.malformed')
    // 5…200 is smaller than 200…400
    expect(e.issues).toMatchObject([
      { rule: 'pieceHasPlans', params: { pieces: [a![0]], plans: [plans[0]] } },
    ])
    await t.s.run('design.split.set', { ...t.cut(['400']), confirm: true })
    expect(t.row()).toEqual([b, c])
    expect(Object.keys(t.s.d.doc.plans)).toEqual(plans.slice(1))
    expect(t.split().numbers).toEqual([2, 3])
  })

  it('a line moved far, also past another: the pieces are told by the sides of the lines', async () => {
    const t = await panel('200', '400')
    const [a, b, c] = t.row()
    await t.planOf(b![0])
    await t.set('60', '400')
    expect(t.row()).toEqual([a, b, c])
    await t.set('60', '100')
    expect(t.row()).toEqual([a, b, c])
  })

  it('names and chosen blanks stay (DF1458)', async () => {
    const t = await panel('305')
    const board = (await t.s.run('library.stock.add', {
      values: { ...PANEL_STOCK, name: 'Half board', length: '420', width: '430' },
    })) as { id: string }
    const [left, right] = t.row()
    await t.s.run('design.part.update', {
      partId: right![0],
      name: 'Right half',
      blank: { stockLibraryItemId: board.id },
    })
    const choice = t.s.d.doc.parts[right![0]]!.blank
    await t.set('100', '305')
    expect(t.row()[2]).toEqual([right![0], 2, 'Right half'])
    expect(t.s.d.doc.parts[right![0]]!.blank).toEqual(choice)
    expect(t.s.d.doc.parts[left![0]]!.blank?.choice).toBeUndefined()
  })

  it('pieces with nothing of their own are numbered by position', async () => {
    const t = await panel('305')
    await t.set('100', '305')
    expect(t.row().map((r) => [r[1], r[2]])).toEqual([
      [1, 'Bracket · 1'],
      [2, 'Bracket · 2'],
      [3, 'Bracket · 3'],
    ])
    expect(t.split().numbers).toBeUndefined()
  })

  it('an edit of the outline that empties a piece in front leaves the others', async () => {
    const t = await panel('100', '305')
    const [, middle, right] = t.row()
    const planId = await t.planOf(middle![0])
    await t.s.run('design.profile.update', {
      partId: t.s.partId,
      operationId: 'profile1',
      shape: {
        kind: 'rectangle',
        center: ['355', '205'],
        length: '490',
        width: '400',
        cornerRadius: '3',
      },
    })
    expect(t.row()).toEqual([middle, right])
    expect(t.s.d.doc.plans[planId]).toBeDefined()
  })

  it('a level added under a planned piece', async () => {
    const t = await panel('305')
    const [left, right] = t.row()
    await t.planOf(right![0])
    await t.s.run('design.split.set', t.cut(['305'], ['-12']))
    const row = t.row()
    expect(row).toHaveLength(4)
    // the 12 mm above the level are the larger halves
    expect(row[1]).toEqual(left)
    expect(row[3]).toEqual(right)
    expect([row[0]![1], row[2]![1]].sort()).toEqual([3, 4])
  })

  it('the program says "Piece 2 of Bracket", without a count that is not one', async () => {
    const t = await panel('305')
    const planId = await t.planOf(t.row()[1]![0])
    const header = async () => {
      const e = expectOk(
        await exportPlan(t.s.d.doc, planId, t.services as never, {
          setupId: t.s.plan(planId).setups[0]!.id,
        }),
      )
      return e.lines.filter((l) => l.includes('Piece'))
    }
    expect((await header()).join()).toContain('Piece 2 of 2 of Bracket')
    await t.set('100', '305')
    expect((await header()).join()).toMatch(/Piece 2 of Bracket/)
  })
})

describe('a split made before the ids, of a part that is its stock', () => {
  it('an edit of the part writes no ids and changes nothing else; the next split does', async () => {
    const t = await panel('200', '400')
    const old = structuredClone(t.s.d.doc) as ProjectDoc
    const split = old.parts[t.s.partId]!.split as { levelIds?: unknown; lines: { id?: string }[] }
    delete split.levelIds
    for (const l of split.lines) delete l.id
    delete (old as { lastIds?: unknown }).lastIds
    const ids = fakeIds()
    for (let i = 0; i < 100; i++) ids.next('part')
    const d = createDispatcher({
      registry: expectOk(createAppRegistry()),
      doc: expectOk(loadProjectFiles(expectOk(docToFiles(old)))),
      ids,
      clock: fakeClock(Date.UTC(2026, 11, 27, 10)),
      services: t.services,
    })
    const run = async (name: string, args: object) =>
      expectOk(await d.dispatch(name, args, uiSource()))
    const { partId } = t.s
    await run('design.part.update', { partId, name: 'Panel' })
    await run('design.drilling.add', { partId, center: ['300', '60'], diameter: '8' })
    expect(d.doc.parts[partId]!.split).toEqual(split)
    expect(pieces(d.doc).map((p) => [p.id, p.name])).toEqual([
      [t.row()[0]![0], 'Panel · 1'],
      [t.row()[1]![0], 'Panel · 2'],
      [t.row()[2]![0], 'Panel · 3'],
    ])
    await run('design.split.set', t.cut(['200', '400', '500']))
    expect(lineIdsOf(d.doc.parts[partId]!.split!)).toEqual(['cut1', 'cut2', 'cut3'])
  })
})
