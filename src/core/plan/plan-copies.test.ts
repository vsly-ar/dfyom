// @module-tag heavy
// DIR1: a part planned alone keeps out of the copies (Clones) another part on its stock has beside
// its frame, as out of the frame itself. Oracles: the overcut check of the generated programs (its
// `otherPart` rule), and the tool's disc along every move against the copy's box.
// Spec: docs/plans/proposal-stock-and-part.md#copies-outside-the-frame-dir1
import { describe, expect, it } from 'vitest'
import type { DfmWarning } from '../geometry/model'
import { testStock } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Toolpath } from '../toolpath/model'
import { overcutApp } from './overcut.fixture'
import { loadPlan } from './plan'
import { partIndexOf } from './plan-parts'
import { planSetup } from './plan.fixture'
import { planStale } from './snapshot'

const region2d = nodeRegion2d()

const rect = (x: number, y: number, length: number, width: number, r = 0) => ({
  kind: 'rectangle' as const,
  center: [String(x), String(y)],
  length: String(length),
  width: String(width),
  cornerRadius: String(r),
})

/** The copy's box (stock coordinates): the Lid moved by [-35, 0]. */
const COPY = { x0: 40, y0: 30, x1: 60, y1: 50 }

/**
 * The 100 × 60 × 20 block with Bracket (33 × 40 at [5, 10]) and Lid (20 × 20 at [75, 30]). The Lid
 * has an outline and a pocket and, with `copies`, one copy of both 2 mm right of Bracket's frame,
 * where Bracket's facing and its pocket on that side run into the waste.
 */
async function sheet(copies = true) {
  const s = await planSetup({ part: false, stock: testStock('20'), services: { region2d } })
  await s.run('design.part.update', {
    partId: s.partId,
    name: 'Bracket',
    frame: { size: ['33', '40'], at: ['5', '10'] },
  })
  const { partId: lid } = (await s.run('design.part.add', {
    name: 'Lid',
    onStockOf: s.partId,
    frame: { size: ['20', '20'], at: ['75', '30'] },
  })) as { partId: string }
  await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'facing1.floor',
    depth: '4',
    shape: rect(28, 28, 10, 14, 3.5),
  })
  await s.run('design.pocket.add', { partId: lid, depth: '3', shape: rect(10, 10, 10, 10, 3.5) })
  await s.run('design.profile.add', { partId: lid, side: 'outside', shape: rect(10, 10, 20, 20) })
  const clone = () =>
    s.run('design.clones.add', {
      partId: lid,
      source: { operationIds: ['pocket1', 'profile1'] },
      rows: [{ kind: 'offset', count: 1, du: '-35', dv: '0' }],
    })
  if (copies) await clone()
  await s.run('project.apply', {})
  return Object.assign(s, { lid, clone })
}

/** How deep (mm) the tool's disc goes below the stock top over `COPY`, moves sampled at 0.25 mm. */
function depthIn(tp: Toolpath, R: number): number {
  let deepest = 0
  let at: readonly number[] | undefined
  for (const m of tp.passes.flatMap((p) => p.moves)) {
    if (!('to' in m)) continue
    const from = at ?? m.to
    at = m.to
    const n = Math.max(1, Math.ceil(Math.hypot(m.to[0] - from[0]!, m.to[1] - from[1]!) / 0.25))
    for (let i = 0; i <= n; i++) {
      const [x, y, z] = [0, 1, 2].map((k) => from[k]! + ((m.to[k]! - from[k]!) * i) / n)
      const dx = Math.max(COPY.x0 - x!, x! - COPY.x1, 0)
      const dy = Math.max(COPY.y0 - y!, y! - COPY.y1, 0)
      if (Math.hypot(dx, dy) < R - 1e-3) deepest = Math.max(deepest, -z!)
    }
  }
  return deepest
}

describe('a part planned alone beside a neighbour’s copies (DIR1)', () => {
  it('the facing and the pocket open into the waste keep out of the copy', async () => {
    const s = await sheet()
    const planId = await s.create({ machineLibraryItemId: s.machineId, parts: [s.partId] })
    const app = overcutApp(s.d.doc, s.library, planId)
    expect(await app.generate()).toEqual({ failed: [], overcuts: [] })
    const plan = loadPlan(app.d.doc, planId, 'test').unwrap()
    expect(plan.operations.length).toBeGreaterThanOrEqual(2)
    for (const o of plan.operations) {
      const { toolpath } = app.d
        .query('plan.toolpath.get', { planId, planOperationId: o.id }, { kind: 'ui' } as never)
        .unwrap().value as { toolpath: Toolpath }
      const R = plan.tools.get(toolpath.tool)!.diameter.canonical / 2
      expect(depthIn(toolpath, R)).toBe(0)
    }
  })

  it('planned together: each part keeps out of the other’s copies too (DF1451)', async () => {
    const s = await sheet()
    const planId = await s.create({ machineLibraryItemId: s.machineId, parts: [s.partId, s.lid] })
    const app = overcutApp(s.d.doc, s.library, planId)
    const result = await app.generate()
    const plan = loadPlan(app.d.doc, planId, 'test').unwrap()
    const bracket = plan.operations.filter((o) => partIndexOf(o.designOperationIds[0]!) === 0)
    expect(bracket.length).toBeGreaterThanOrEqual(2)
    for (const o of bracket) {
      const { toolpath } = app.d
        .query('plan.toolpath.get', { planId, planOperationId: o.id }, { kind: 'ui' } as never)
        .unwrap().value as { toolpath: Toolpath }
      const R = plan.tools.get(toolpath.tool)!.diameter.canonical / 2
      expect(depthIn(toolpath, R)).toBe(0)
    }
    expect(result).toEqual({ failed: [], overcuts: [] })
  })

  it('copies made later make the neighbour’s plan out of date', async () => {
    const s = await sheet(false)
    const planId = await s.create({ machineLibraryItemId: s.machineId, parts: [s.partId] })
    const stale = () => planStale(s.d.doc.plans[planId]!, s.d.doc, undefined, region2d)
    expect(s.d.doc.plans[planId]!.design.others).toHaveLength(1)
    expect(stale().partChanged).toEqual([])
    await s.clone()
    expect(stale().partChanged).toContain('others')
    // the next Apply takes them: the frame, and the copy by its outline
    await s.run('project.apply', {})
    expect(stale().partChanged).toEqual([])
    const others = s.d.doc.plans[planId]!.design.others!
    expect(others.map((o) => [o.id, o.name])).toEqual([
      [s.lid, 'Lid'],
      [s.lid, 'Lid'],
    ])
    expect(others[1]!.frame).toMatchObject({
      size: [{ source: '20' }, { source: '20' }],
      at: [{ source: '40' }, { source: '30' }],
    })
  })

  it('Design warns where a cut is drawn into the copy', async () => {
    const s = await sheet()
    const codes = () =>
      (
        s.d.query('design.warning.list', { partId: s.partId }, { kind: 'ui' } as never).unwrap()
          .value as { warnings: DfmWarning[] }
      ).warnings
        .filter((w) => w.code === 'dfm.cutsOtherPart')
        .map((w) => [w.operation, w.params['part']])
    expect(codes()).toEqual([])
    // part frame x 40 = stock x 45, in the copy
    await s.run('design.drilling.add', { partId: s.partId, center: ['40', '30'], diameter: '5' })
    expect(codes()).toEqual([['drill1', s.lid]])
  })
})
