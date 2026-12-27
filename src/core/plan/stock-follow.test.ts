// @module-tag heavy
// Hardening DF697: a plan's stock copy follows its part's stock. Every way of changing the stock
// reaches a draft plan on Apply (and on Rebuild), a plan past draft shows it as changed, a copy
// updated from the library in the plan alone stays and is never flagged as the design's change, a
// stock the part does not fit blocks the plan with the reason, and what derives from the stock
// (toolpaths, program, a block standing on the table) is made again.
// Spec: docs/modes/plan-v0.1.md#the-plans-stock-copy-df697
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createDispatcher } from '../commands/dispatcher'
import { inProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../commands/testing'
import { designSetup, testStock } from '../design/design.fixture'
import { PANEL_STOCK, panelCommands } from '../design/split/split.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { createToolpathCache } from '../toolpath/cache'
import { planOperationInputs } from './inputs'
import type { PlanDTO } from './plan.dto'
import { addMachine } from './tiling-oracle.testing'
import { planSetup, stale as staleList, type PlanSetup, type Stale } from './plan.fixture'

const ui = uiSource()

interface StockStale {
  state: 'changed' | 'planOnly'
  plan: number[]
  design: number[]
}
const stale = (s: PlanSetup, planId: string) =>
  staleList(s, planId) as Stale & { stock: StockStale | null; pendingApply: boolean }

type Applied = { plans: { planId: string; status: string; reason?: string }[] }
const apply = async (s: PlanSetup) => (await s.run('project.apply', {})) as Applied
const pending = (s: PlanSetup) =>
  (s.query('project.pending.get', {}) as { count: number; changes: object[] }).changes

const stockOf = (plan: PlanDTO) => plan.snapshots.find((x) => x.id === plan.design.part.stock)!
const sizeOf = (snapshot: { values: object }) => {
  const v = snapshot.values as Record<'length' | 'width' | 'thickness', { source: string }>
  return [v.length, v.width, v.thickness].map((q) => parseFloat(q.source))
}
const planSize = (s: PlanSetup, planId: string) => sizeOf(stockOf(s.plan(planId)))
const partStock = (s: PlanSetup) => s.d.doc.snapshots[s.part().stock]!

const restock = (s: PlanSetup, stock: object) =>
  s.run('design.part.update', { partId: s.partId, stock })
async function changeLibraryStock(s: PlanSetup, values: object) {
  const id = partStock(s).libraryItemId!
  const item = s.query('library.stock.get', { id }) as { revision: number }
  await s.run('library.stock.update', { id, revision: item.revision, values })
}

describe('a draft plan takes the part’s current stock on Apply', () => {
  const ways: [string, (s: PlanSetup) => Promise<unknown>, number[]][] = [
    ['a partial stock', (s) => restock(s, { thickness: '30' }), [100, 60, 30]],
    ['an own block', (s) => restock(s, { ...testStock('25'), length: '120' }), [120, 60, 25]],
    [
      'a linked library block',
      async (s) => {
        const { id } = (await s.run('library.stock.add', {
          values: { ...testStock('28'), name: 'Other block' },
        })) as { id: string }
        await s.run('design.part.update', { partId: s.partId, stockLibraryItemId: id })
      },
      [100, 60, 28],
    ],
    [
      'design.snapshot.update',
      async (s) => {
        await changeLibraryStock(s, testStock('26'))
        await s.run('design.snapshot.update', { snapshotId: s.part().stock })
      },
      [100, 60, 26],
    ],
  ]
  it.each(ways)('%s', async (_name, change, size) => {
    const s = await planSetup()
    const planId = await s.create()
    await change(s)
    expect(planSize(s, planId)).toEqual([100, 60, 20])
    expect(stale(s, planId)).toMatchObject({ pendingApply: true, stock: { state: 'changed' } })
    expect((await apply(s)).plans).toEqual([{ planId, status: 'rebuilt' }])
    expect(planSize(s, planId)).toEqual(size)
    expect(stockOf(s.plan(planId)).values).toEqual(partStock(s).values)
    expect(stockOf(s.plan(planId)).libraryItemId).toBe(partStock(s).libraryItemId)
    expect(stale(s, planId)).toMatchObject({ pendingApply: false, stock: null, partChanged: [] })
    expect(pending(s)).toEqual([])
  })

  it('the material alone', async () => {
    const s = await planSetup()
    const planId = await s.create()
    await restock(s, { material: { name: 'Birch', class: 'hardwood' } })
    expect((await apply(s)).plans).toEqual([{ planId, status: 'rebuilt' }])
    expect(stockOf(s.plan(planId)).values).toMatchObject({ material: { class: 'hardwood' } })
  })

  it('a moved split line: each piece’s plan takes its new blank', async () => {
    const s = await designSetup({ stock: PANEL_STOCK, services: { region2d: nodeRegion2d() } })
    for (const [name, args] of panelCommands(s.partId)) await s.run(name, args)
    const split = (at: string) =>
      s.run('design.split.set', {
        partId: s.partId,
        split: { lines: [{ axis: 'x', at }], margin: '5' },
        confirm: true,
      })
    await split('300')
    for (const p of Object.values(s.d.doc.parts).filter((x) => x.derivedFrom !== undefined))
      await s.run('plan.create', { partId: p.id })
    await split('250')
    await s.run('project.apply', {})
    const sizes = Object.values(s.d.doc.plans).map((p) => {
      const part = s.d.doc.parts[p.design.partId]!
      expect(sizeOf(stockOf(p))).toEqual(sizeOf(s.d.doc.snapshots[part.stock]!))
      return sizeOf(stockOf(p)).slice(0, 2)
    })
    expect(sizes).toEqual([
      [255, 410],
      [365, 410],
    ])
  })

  it('undo and redo: the stock change, and its Apply', async () => {
    const s = await planSetup()
    const planId = await s.create()
    await restock(s, { thickness: '30' })
    await s.undo()
    expect(stale(s, planId)).toMatchObject({ pendingApply: false, stock: null })
    await s.redo()
    expect(stale(s, planId)).toMatchObject({ pendingApply: true })
    await apply(s)
    await s.undo() // the Apply
    expect(planSize(s, planId)).toEqual([100, 60, 20])
    expect(stale(s, planId)).toMatchObject({ pendingApply: true, stock: { state: 'changed' } })
    await s.redo()
    expect(planSize(s, planId)).toEqual([100, 60, 30])
    expect(stale(s, planId)).toMatchObject({ pendingApply: false, stock: null })
  })
})

describe('a project that already has such a plan (saved before DF697)', () => {
  it('opening it marks the plan pending; Apply takes the stock', async () => {
    const s = await planSetup()
    const planId = await s.create()
    const doc = structuredClone(s.d.doc) as typeof s.d.doc
    const id = doc.parts[s.partId]!.stock
    const other = await planSetup({ stock: testStock('30') })
    doc.snapshots[id] = { ...partStock(other), id, libraryItemId: partStock(s).libraryItemId }
    const d = createDispatcher({
      registry: expectOk(createAppRegistry()),
      doc,
      ids: fakeIds(),
      clock: fakeClock(0),
      services: { workers: inProcessWorkers },
    })
    const waits = expectOk(d.query('project.pending.get', {}, ui)).value as {
      changes: { kind: string }[]
    }
    expect(waits.changes.filter((c) => c.kind === 'plan')).toEqual([
      expect.objectContaining({ kind: 'plan', planId, field: 'design' }),
    ])
    expectOk(await d.dispatch('project.apply', {}, ui))
    expect(sizeOf(stockOf(d.doc.plans[planId]!))).toEqual([100, 60, 30])
  })
})

describe('a plan past draft keeps its stock and shows the change', () => {
  it.each(['settledDesign', 'finalized', 'inUse'] as const)('%s', async (status) => {
    const s = await planSetup()
    const planId = await s.create()
    await s.toStatus(planId, status)
    const before = s.plan(planId)
    await restock(s, { thickness: '30' })
    expect((await apply(s)).plans).toEqual([])
    expect(s.plan(planId)).toEqual(before)
    expect(stale(s, planId)).toMatchObject({
      pendingApply: false,
      partChanged: ['stock'],
      rebuildBlocked: null,
      stock: { state: 'changed', plan: [100, 60, 20], design: [100, 60, 30] },
    })
  })

  it('plan.rebuild and the way back to draft take the new stock', async () => {
    for (const [name, args] of [
      ['plan.rebuild', {}],
      ['plan.status.set', { status: 'draft' }],
    ] as const) {
      const s = await planSetup()
      const planId = await s.create()
      await s.toStatus(planId, 'settledDesign')
      await restock(s, { thickness: '30' })
      await s.run(name, { planId, ...args })
      expect(planSize(s, planId), name).toEqual([100, 60, 30])
      expect(stale(s, planId), name).toMatchObject({ partChanged: [], stock: null })
    }
  })
})

// hardening DF702
describe('the changed stock where a plan is exported or started', () => {
  type Finding = { code: string; severity: string; rule: string; message: string; params: object }
  async function exporting() {
    const s = await planSetup({
      services: {
        toolpaths: createToolpathCache(),
        region2d: nodeRegion2d(),
        exportFiles: { write: (filePath: string) => Promise.resolve(Ok({ filePath })) },
      },
    })
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const drill = s.plan(planId).setups[0]!.operations[1]!.tool
    for (const op of s.plan(planId).setups[0]!.operations.filter((o) => o.tool === drill))
      await s.run('plan.operation.update', {
        planId,
        planOperationId: op.id,
        passes: [
          { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
        ],
      })
    const only = (r: unknown) =>
      (r as { warnings: Finding[] }).warnings.filter((w) => w.code === 'plan.stockChanged')
    const listed = () => only(s.query('plan.warning.list', { planId }))
    const exported = async () =>
      only(await s.run('plan.export', { planId, target: '/out/plan.nc', confirm: true }))
    return { s, planId, listed, exported }
  }

  it.each([
    ['settledDesign', 'rebuild the plan to take it'],
    ['finalized', 'set the plan back to settled design and rebuild it'],
    ['inUse', 'duplicate the plan and rebuild the copy'],
  ] as const)('%s: a warning with both sizes and the way out', async (status, way) => {
    const { s, planId, listed, exported } = await exporting()
    await s.toStatus(planId, status)
    expect(listed()).toEqual([])
    expect(await exported()).toEqual([])
    await restock(s, { thickness: '30' })
    const [w] = listed()
    expect(w).toMatchObject({
      severity: 'warning',
      rule: 'stockSize',
      params: { status, planThickness: 20, designThickness: 30 },
    })
    expect(w!.message).toContain('100 × 60 × 20 mm')
    expect(w!.message).toContain('100 × 60 × 30 mm')
    expect(w!.message).toContain(way)
    expect(await exported()).toEqual([w])
  })

  it('the same size, another material: its own rule', async () => {
    const { s, planId, listed, exported } = await exporting()
    await s.toStatus(planId, 'finalized')
    await restock(s, { material: { name: 'Birch', class: 'hardwood' } })
    expect(listed()).toMatchObject([{ rule: 'stockValues' }])
    expect(await exported()).toEqual(listed())
  })

  it('a draft says nothing while it can follow, and why when it cannot', async () => {
    const { s, listed, exported } = await exporting()
    await restock(s, { thickness: '22' })
    expect(listed()).toEqual([])
    // the flat hole is 12 mm deep
    await restock(s, { thickness: '10' })
    const [w] = await exported()
    expect(w).toMatchObject({
      rule: 'stockSize',
      params: { planThickness: 20, designThickness: 10 },
    })
    expect(w!.message).toContain("the part doesn't fit its new stock")
    expect(listed()).toEqual([w])
  })

  it('a copy updated in the plan alone is no fault', async () => {
    const { s, planId, listed, exported } = await exporting()
    await s.toStatus(planId, 'settledDesign')
    await changeLibraryStock(s, testStock('21'))
    await s.run('plan.libraryItem.update', { planId, snapshotId: s.part().stock })
    expect(stale(s, planId).stock).toMatchObject({ state: 'planOnly' })
    expect(listed()).toEqual([])
    expect(await exported()).toEqual([])
  })
})

describe('a stock copy updated from the library in the plan alone', () => {
  async function refreshed(status: 'draft' | 'settledDesign') {
    const s = await planSetup()
    const planId = await s.create()
    await s.toStatus(planId, status)
    await changeLibraryStock(s, testStock('30'))
    if (status === 'draft') await apply(s)
    else
      await s.run('plan.libraryItem.update', {
        planId,
        snapshotId: s.plan(planId).design.part.stock,
      })
    expect(planSize(s, planId)).toEqual([100, 60, 30])
    return { s, planId }
  }

  it.each(['draft', 'settledDesign'] as const)(
    '%s: no pending change, not stale, but told apart with both sizes',
    async (status) => {
      const { s, planId } = await refreshed(status)
      expect(pending(s)).toEqual([])
      expect(stale(s, planId)).toMatchObject({
        pendingApply: false,
        partChanged: [],
        stock: { state: 'planOnly', plan: [100, 60, 30], design: [100, 60, 20] },
      })
    },
  )

  it('a rebuild for another design change keeps it', async () => {
    const { s, planId } = await refreshed('draft')
    await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', depth: '6' })
    expect((await apply(s)).plans).toEqual([{ planId, status: 'rebuilt' }])
    expect(planSize(s, planId)).toEqual([100, 60, 30])
    expect(stale(s, planId).stock).toMatchObject({ state: 'planOnly' })
    expect(pending(s)).toEqual([])
  })

  it('a later stock change in the design wins', async () => {
    const { s, planId } = await refreshed('draft')
    await restock(s, { thickness: '25' })
    await apply(s)
    expect(planSize(s, planId)).toEqual([100, 60, 25])
    expect(stale(s, planId).stock).toBeNull()
    expect(pending(s)).toEqual([])
  })

  it('the design catching up with the library ends it, and a change back is followed', async () => {
    const { s, planId } = await refreshed('draft')
    await s.run('design.snapshot.update', { snapshotId: s.part().stock })
    expect(stale(s, planId).stock).toBeNull()
    await apply(s)
    await restock(s, { thickness: '20' })
    await apply(s)
    expect(planSize(s, planId)).toEqual([100, 60, 20])
  })

  it('saved before DF697: the part’s stock on the next Apply, the library’s on the one after', async () => {
    const { s, planId } = await refreshed('draft')
    const doc = structuredClone(s.d.doc) as typeof s.d.doc
    delete (doc.plans[planId]!.design as { stock?: unknown }).stock
    const d = createDispatcher({
      registry: expectOk(createAppRegistry()),
      doc,
      ids: fakeIds(),
      clock: fakeClock(0),
      services: { workers: inProcessWorkers, library: s.library },
    })
    const size = () => sizeOf(stockOf(d.doc.plans[planId]!))
    expectOk(await d.dispatch('project.apply', {}, ui))
    expect(size()).toEqual([100, 60, 20])
    expectOk(await d.dispatch('project.apply', {}, ui))
    expect(size()).toEqual([100, 60, 30])
    expectOk(await d.dispatch('project.apply', {}, ui))
    expect(size()).toEqual([100, 60, 30])
  })
})

describe('a stock the part does not fit', () => {
  it('blocks the draft with the reason; it stays stale, and follows once it fits', async () => {
    const s = await planSetup()
    const planId = await s.create()
    const before = s.plan(planId)
    await restock(s, { thickness: '10' }) // drill2 is 12.5 mm deep
    expect((await apply(s)).plans).toEqual([
      { planId, status: 'blocked', reason: expect.stringContaining('rebuildBlocked') },
    ])
    expect(s.plan(planId)).toEqual(before)
    const now = stale(s, planId)
    expect(now).toMatchObject({ partChanged: ['stock'], stock: { state: 'changed' } })
    expect(now.rebuildBlocked).toContain("the part doesn't fit its new stock")
    expect(now.rebuildBlocked).toContain('Drilling 2 depth: must end above the stock bottom')
    const { warnings } = s.query('plan.warning.list', { planId }) as {
      warnings: { code: string }[]
    }
    expect(warnings.map((w) => w.code)).toContain('plan.rebuildBlocked')
    await restock(s, { thickness: '15' })
    await apply(s)
    expect(planSize(s, planId)).toEqual([100, 60, 15])
  })
})

describe('what derives from the stock', () => {
  it('toolpaths are made again and the program is for the new thickness', async () => {
    const written: string[] = []
    const cache = createToolpathCache()
    const s = await planSetup({
      services: {
        toolpaths: cache,
        region2d: nodeRegion2d(),
        exportFiles: {
          write: (filePath: string, text: string) => {
            written.push(text)
            return Promise.resolve(Ok({ filePath }))
          },
        },
      },
    })
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const ops = s.plan(planId).setups[0]!.operations
    for (const op of ops.filter((o) => o.tool === ops[1]!.tool))
      await s.run('plan.operation.update', {
        planId,
        planOperationId: op.id,
        passes: [
          { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
        ],
      })
    const run = async () =>
      (await s.run('plan.export', { planId, target: '/out/plan.nc', confirm: true })) as {
        regenerated: string[]
      }
    const hashes = () =>
      expectOk(planOperationInputs(s.d.doc, planId, undefined, nodeRegion2d())).map(
        (i) => i.inputHash,
      )
    const deepest = (text: string) =>
      Math.min(...[...text.matchAll(/Z(-?[\d.]+)/g)].map((m) => Number(m[1])))
    await run()
    const old = hashes()
    expect((await run()).regenerated).toEqual([])
    await restock(s, { thickness: '22' })
    const r = await run() // applies first
    expect(r.regenerated).toEqual(ops.map((o) => o.id))
    for (const [i, h] of hashes().entries()) expect(h).not.toBe(old[i])
    const [first, , last] = written
    expect(first).toContain('(Stock X 100 Y 60 Z 20 mm')
    expect(last).toContain('(Stock X 100 Y 60 Z 22 mm')
    // the through cuts go to the new bottom
    expect(deepest(first!)).toBeLessThan(-20)
    expect(deepest(first!)).toBeGreaterThan(-25)
    expect(deepest(last!)).toBeCloseTo(deepest(first!) - 2, 3)
  })

  it('a block standing on the table keeps its height; an item off the new stock blocks', async () => {
    const s = await planSetup()
    const planId = await s.create()
    const setupId = s.plan(planId).setups[0]!.id
    const top = () => {
      const item = s.plan(planId).setups[0]!.workholding!.find((w) => w.kind === 'block')!
      return parseFloat((item as unknown as { top: { source: string } }).top.source)
    }
    await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [
        { kind: 'block', center: ['-30', '30'], length: '20', width: '20', top: '-8' },
        { kind: 'toeClamp', edge: 'uMin', at: '50' },
      ],
    })
    await restock(s, { thickness: '15' })
    await apply(s)
    expect(top()).toBe(-3) // 12 mm high: 15 - 12 below the new top
    await restock(s, { thickness: '20' })
    await apply(s)
    expect(top()).toBe(-8)
    await restock(s, { width: '45' })
    const outcome = await apply(s)
    expect(outcome.plans[0]).toMatchObject({ status: 'blocked' })
    expect(outcome.plans[0]!.reason).toContain('must be within the edge (0 to 45 mm)')
    expect(stale(s, planId).rebuildBlocked).toContain('must be within the edge (0 to 45 mm)')
    expect(pending(s)).toEqual([])
  })

  it('tiles: a longer stock is cut whole or named as unreached, never silently short', async () => {
    const s = await planSetup({
      part: false,
      services: { region2d: nodeRegion2d() },
      stock: { ...testStock('20'), length: '200' },
    })
    await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
    const planId = await s.create({
      machineLibraryItemId: await addMachine(s, { x: '120', y: '300' }),
    })
    const setupId = s.plan(planId).setups[0]!.id
    await s.run('plan.setup.update', { planId, setupId, tiling: { overlap: '20' } })
    const tiles = s.plan(planId).setups.length
    expect(tiles).toBeGreaterThan(1)
    const unreached = () =>
      (
        s.query('plan.warning.list', { planId }) as { warnings: { rule?: string }[] }
      ).warnings.filter((w) => w.rule === 'unreached')
    expect(unreached()).toEqual([])
    await restock(s, { length: '400' })
    expect((await apply(s)).plans).toEqual([{ planId, status: 'rebuilt' }])
    expect(planSize(s, planId)).toEqual([400, 60, 20])
    expect(s.plan(planId).setups).toHaveLength(tiles)
    expect(unreached()).toEqual([expect.objectContaining({ severity: 'warning' })])
  })
})
