// @module-tag heavy
// FR5: outside profiles cloned and side by side. 42 key tags are one profile, one Clones feature
// and one plan operation "× 42", each cut free with its own tabs, one part after the other; read
// off the real toolpath (cut-free.testing.ts). Slots shared with equal tabs hold; a slot that cuts
// into a neighbour or cuts its tabs off stops the toolpath (`plan.neighbourSlot`), and the check
// misses no tab a neighbour's toolpath really cuts off and no gouge (seeded pairs).
// Doc: docs/modes/features.md#outlines-side-by-side-fr5,
// docs/plans/proposal-fits-and-repeats.md#3-outside-profiles
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { toGeometryInput } from '../design/geometry-input'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { localStock } from '../geometry/face'
import type { OperationGeometry } from '../geometry/model'
import { profileChain } from '../geometry/outline'
import { neighbourFindings } from '../geometry/outline-neighbours'
import { resolveProfileTabs } from '../geometry/tab-hold'
import { len, libraryInput } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { cutFree, gouged, type CutOutline } from './cut-free.testing'
import { planFindings } from './evaluate'
import { keptAnswers } from './kept-by-content'
import { planOperationLabel } from './labels'
import { neighbourSearches } from './neighbour-findings'
import { loadPlan } from './plan'
import { flat6, opsOf, planSetup, type PlanSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()
const T = 6
const TAB = 1.5
const D = 3.175

type Profile = Extract<OperationGeometry, { kind: 'profile' }>

async function sheet(length = 280, width = 200) {
  const services = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({
    part: false,
    services,
    stock: {
      name: 'Ply',
      shape: 'block' as const,
      length: String(length),
      width: String(width),
      thickness: String(T),
      material: { name: 'Plywood', class: 'softwood' as const },
    },
  })
  const tool = (
    (await s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: 'Flat 1/8',
        diameter: len(String(D)),
        fluteLength: len('12'),
      }),
    })) as { id: string }
  ).id
  const profile = async (args: object) => {
    const { operationId } = (await s.run('design.profile.add', {
      partId: s.partId,
      side: 'outside',
      ...args,
    })) as { operationId: string }
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: tool },
    })
    return operationId
  }
  return { s, profile }
}

const tag = (center: [number, number]) => ({
  shape: {
    kind: 'rectangle',
    center: center.map(String),
    length: '30',
    width: '12',
    cornerRadius: '3',
  },
  slotWidth: '4',
  tabs: { count: '4', width: '5', thickness: String(TAB) },
})

/** `n` tabs entered where the count rule puts them before any moves (DF1285): these stay. */
function evenly(
  shape: {
    kind: string
    length?: string
    width?: string
    cornerRadius?: string
    diameter?: string
  },
  n: number,
): string[] {
  const [l, w, c] = [shape.length, shape.width, shape.cornerRadius].map(Number)
  const round = shape.kind === 'circle'
  const length = round ? Math.PI * Number(shape.diameter) : 2 * (l! + w!) - (8 - 2 * Math.PI) * c!
  const first = round ? 0 : (l! - 2 * c!) / 2
  return Array.from({ length: n }, (_, i) => ((first + (i * length) / n) % length).toFixed(6))
}

/** The outlines of the plan's part as the oracle reads them (tabs resolved as the generators do). */
function outlines(s: PlanSetup, planId: string): CutOutline[] {
  const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
  const g = expectOk(toGeometryInput(plan.part, plan.stock, region2d))
  return g.operations
    .filter((o): o is Profile => o.kind === 'profile' && o.roughing !== true)
    .map((o) => ({
      id: o.id,
      chain: profileChain(o).chain,
      slotWidth: o.slotWidth,
      tabs: resolveProfileTabs(o, localStock('+z', g.stock)).centres,
      tabWidth: o.tabs.width,
    }))
}

function findingsOf(s: PlanSetup, planId: string) {
  const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
  const g = expectOk(toGeometryInput(plan.part, plan.stock, region2d))
  return neighbourFindings(g.operations, g.stock)
}

const warnings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings

/** The findings between slots, of a plan loaded anew. */
const neighbourSlotOf = (s: PlanSetup, planId: string) =>
  planFindings(
    expectOk(loadPlan(structuredClone(s.d.doc), planId, 'test')),
    undefined,
    region2d,
  ).filter((w) => w.code === 'plan.neighbourSlot')

async function toolpath(s: PlanSetup, planId: string, planOperationId: string) {
  const { jobId } = expectOk(
    await s.d.dispatch(
      'plan.toolpath.generate',
      { planId, planOperationIds: [planOperationId] },
      ui,
    ),
  ).value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  return (s.query('plan.toolpath.get', { planId, planOperationId }) as { toolpath: Toolpath })
    .toolpath
}

describe('42 key tags (FR5 acceptance)', () => {
  it('one profile, one Clones, one plan operation × 42; each cut free with its own tabs', async () => {
    const { s, profile } = await sheet()
    await profile(tag([25, 20]))
    // 30 + 2 × 4 + 4 along u, 12 + 2 × 4 + 4 along v: one slot width of stock between slots
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['profile1'] },
      rows: [{ kind: 'grid', cols: 6, rows: 7, du: '42', dv: '24' }],
    })
    expect(s.part().features?.filter((f) => f.kind === 'clones')).toHaveLength(1)
    expect(s.part().operations.filter((o) => o.kind === 'profile')).toHaveLength(42)
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const ops = opsOf(s.plan(planId))
    expect(ops).toHaveLength(1)
    const [op] = ops
    expect(planOperationLabel(s.plan(planId).design.part, op!.designOperationIds)).toBe(
      'Profile 1 × 42',
    )
    expect(warnings(s, planId).filter((w) => w.severity === 'error')).toEqual([])
    expect(warnings(s, planId).filter((w) => w.code === 'plan.neighbourSlot')).toEqual([])
    const tp = await toolpath(s, planId, op!.id)
    // one part after the other: every part's passes (all its levels) in one run, in path order
    const order = tp.passes.map((p) => p.operationId).filter((x, i, a) => x !== a[i - 1])
    expect(order).toEqual(op!.designOperationIds)
    const parts = outlines(s, planId)
    expect(parts).toHaveLength(42)
    const free = cutFree([tp], parts, { thickness: T, tab: TAB, radius: D / 2 })
    for (const f of free) expect(f, f.id).toEqual({ id: f.id, tabs: 4, uncut: 4 })
    expect(gouged([tp], parts, D / 2)).toEqual([])
  }, 120_000)
})

describe('the search for neighbours is kept (DF1512)', () => {
  it('a feed asks no new one; a wider slot does, with the answer of a fresh one', async () => {
    const { s, profile } = await sheet(200, 60)
    await profile(tag([25, 20]))
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['profile1'] },
      rows: [{ kind: 'offset', count: 3, du: '45', dv: '0' }],
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const asked = () => warnings(s, planId).filter((w) => w.code === 'plan.neighbourSlot')
    expect(asked()).toEqual([])
    const count = async (edit: () => Promise<unknown>) => {
      const before = neighbourSearches()
      await edit()
      asked()
      return neighbourSearches() - before
    }
    const planOperationId = opsOf(s.plan(planId))[0]!.id
    const feed = () =>
      s.run('plan.operation.update', {
        planId,
        planOperationId,
        passes: [{ feeds: { overrides: { plungeRate: '111' } } }],
      })
    expect(await count(feed)).toBe(0)
    const widen = async () => {
      const args = { partId: s.partId, operationId: 'profile1', slotWidth: '7' }
      await s.run('design.profile.update', args)
      await s.run('project.apply', {})
    }
    expect(await count(widen)).toBeGreaterThan(0)
    const kept = asked()
    expect(kept.map((w) => w.rule)).toContain('web')
    keptAnswers.on = false
    const fresh = neighbourSlotOf(s, planId)
    keptAnswers.on = true
    expect(kept.map((w) => w.params)).toEqual(fresh.map((w) => w.params))
  }, 60_000)
})

describe('a shared slot (FR5)', () => {
  it('equal tags 4 mm apart share one slot; their equal tabs join them and hold', async () => {
    const { s, profile } = await sheet(200, 60)
    await profile(tag([25, 20]))
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['profile1'] },
      rows: [{ kind: 'offset', count: 3, du: '34', dv: '0' }],
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    expect(warnings(s, planId).filter((w) => w.code === 'plan.neighbourSlot')).toEqual([])
    const tp = await toolpath(s, planId, opsOf(s.plan(planId))[0]!.id)
    const parts = outlines(s, planId)
    for (const f of cutFree([tp], parts, { thickness: T, tab: TAB, radius: D / 2 }))
      expect(f.tabs, f.id).toBe(4)
    expect(gouged([tp], parts, D / 2)).toEqual([])
  }, 60_000)

  it('counted tabs keep off a neighbour’s slot (DF1285)', async () => {
    const { s, profile } = await sheet(200, 60)
    await profile(tag([25, 20]))
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['profile1'] },
      rows: [{ kind: 'offset', count: 1, du: '34', dv: '6' }],
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    expect(warnings(s, planId).filter((w) => w.code === 'plan.neighbourSlot')).toEqual([])
    const tp = await toolpath(s, planId, opsOf(s.plan(planId))[0]!.id)
    const parts = outlines(s, planId)
    for (const f of cutFree([tp], parts, { thickness: T, tab: TAB, radius: D / 2 }))
      expect(f.tabs, f.id).toBe(4)
    expect(gouged([tp], parts, D / 2)).toEqual([])
  }, 60_000)

  it('a row that cuts tabs off or cuts into the neighbour stops the toolpath', async () => {
    const { s, profile } = await sheet(200, 60)
    const t = tag([25, 20])
    // entered: counted tabs would move away
    await profile({ ...t, tabs: { ...t.tabs, positions: evenly(t.shape, 4) } })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['profile1'] },
      // shifted 6 mm along v: the slot runs over the neighbour's end tab, beside its own
      rows: [{ kind: 'offset', count: 1, du: '34', dv: '6' }],
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const op = opsOf(s.plan(planId))[0]!
    const errors = () =>
      warnings(s, planId).filter((w) => w.code === 'plan.neighbourSlot' && w.severity === 'error')
    expect(errors()).toEqual([
      expect.objectContaining({
        rule: 'tabs',
        planOperationId: op.id,
        params: expect.objectContaining({ cut: 1, count: 4 }),
      }),
      expect.objectContaining({ rule: 'tabs', planOperationId: op.id }),
    ])
    const { jobId } = expectOk(
      await s.d.dispatch('plan.toolpath.generate', { planId, planOperationIds: [op.id] }, ui),
    ).value as { jobId: string }
    const result = await s.d.job(jobId).unwrap().result
    expect(result.isErr()).toBe(true)
    expect(result.unwrapErr().message).toContain('tabs of')
    // 2 mm apart: each slot cuts into the other part
    await s.run('design.clones.update', {
      partId: s.partId,
      featureId: 'clones1',
      rows: [{ kind: 'offset', count: 1, du: '32', dv: '0' }],
    })
    await s.run('project.apply', {})
    await s.run('plan.rebuild', { planId })
    expect(errors().map((w) => w.rule)).toEqual(['into', 'into'])
  }, 60_000)
})

/** Seeded uniform numbers in [0, 1) (mulberry32). */
function random(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('outlines side by side: nothing the toolpaths cut off is missed (FR5, seeded)', () => {
  it('every tab a neighbour cuts off and every gouge is a finding', async () => {
    const r = random(5)
    const pick = <X>(xs: readonly X[]): X => xs[Math.floor(r() * xs.length)]!
    const round = (x: number) => Math.round(x * 10) / 10
    let seen = { tabs: 0, into: 0, clean: 0 }
    for (let k = 0; k < 24; k++) {
      const { s, profile } = await sheet(160, 100)
      const shape = (center: [number, number]) => {
        if (r() < 0.3) {
          const d = round(10 + r() * 16)
          return {
            size: [d, d],
            shape: { kind: 'circle', center: center.map(String), diameter: String(d) },
          }
        }
        const [l, w] = [round(14 + r() * 20), round(8 + r() * 12)]
        const cornerRadius = String(round(r() * 3))
        return {
          size: [l, w],
          shape: {
            kind: 'rectangle',
            center: center.map(String),
            length: String(l),
            width: String(w),
            cornerRadius,
          },
        }
      }
      const slot = () => String(pick([4, 5]))
      const tabs = () => ({
        count: String(pick([2, 3, 4])),
        width: String(pick([4, 5, 6])),
        thickness: String(TAB),
      })
      const a = shape([50, 50])
      const gap = round(1 + r() * 10)
      const b0 = shape([0, 0])
      const du = round((a.size[0]! + b0.size[0]!) / 2 + gap)
      const dv = round((r() - 0.5) * 16)
      const b = shape([50 + du, 50 + dv])
      b.size = b0.size
      if (b0.shape.kind === 'circle')
        b.shape = { ...b0.shape, center: [String(50 + du), String(50 + dv)] }
      else b.shape = { ...b0.shape, center: [String(50 + du), String(50 + dv)] }
      // entered positions: the same with the other profile switched off below
      for (const { shape: own } of [a, b]) {
        const [slotWidth, t] = [slot(), tabs()]
        await profile({
          shape: own,
          slotWidth,
          tabs: { ...t, positions: evenly(own, Number(t.count)) },
        })
      }
      await s.run('project.apply', {})
      const planId = await s.create({ machineLibraryItemId: s.machineId })
      const found = findingsOf(s, planId)
      const parts = outlines(s, planId)
      // each outline's own toolpath, the other switched off (its finding would stop it)
      const paths: Toolpath[] = []
      for (const off of ['profile2', 'profile1']) {
        await s.run('design.part.update', { partId: s.partId, disabled: [off] })
        await s.run('project.apply', {})
        await s.run('plan.rebuild', { planId })
        paths.push(await toolpath(s, planId, opsOf(s.plan(planId))[0]!.id))
      }
      const free = cutFree(paths, parts, { thickness: T, tab: TAB, radius: D / 2 })
      const hit = gouged(paths, parts, D / 2)
      const label = JSON.stringify({ k, a: a.shape, b: b.shape, found, free, hit })
      for (const f of free) {
        const count = parts.find((p) => p.id === f.id)!.tabs.length
        if (f.tabs < count)
          expect(
            found.some((x) => x.kind === 'tabs' || x.kind === 'into'),
            label,
          ).toBe(true)
      }
      if (hit.length > 0)
        expect(
          found.some((x) => x.kind === 'into'),
          label,
        ).toBe(true)
      if (found.some((x) => x.kind === 'into')) seen = { ...seen, into: seen.into + 1 }
      else if (found.some((x) => x.kind === 'tabs')) seen = { ...seen, tabs: seen.tabs + 1 }
      else seen = { ...seen, clean: seen.clean + 1 }
    }
    // the seed reaches every kind of pair
    expect(seen.into, JSON.stringify(seen)).toBeGreaterThan(0)
    expect(seen.tabs, JSON.stringify(seen)).toBeGreaterThan(0)
    expect(seen.clean, JSON.stringify(seen)).toBeGreaterThan(0)
  }, 300_000)
})
