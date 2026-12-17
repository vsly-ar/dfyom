// @module-tag heavy
// FR6 acceptance, read off the real toolpaths: one shape with three separate outlines is one
// profile and one plan operation, each part cut free with its own four tabs, one after the other
// and nothing else cut (cut-free.testing.ts); a blind outline on a pocket floor 5 mm down starts
// cutting there, not at the stock top.
// Doc: docs/modes/design-v0.3.md#outlines-and-floors-fr6,
// docs/plans/proposal-fits-and-repeats.md#3-outside-profiles
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { toGeometryInput } from '../design/geometry-input'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { localStock } from '../geometry/face'
import { profileChain, profileOutlines } from '../geometry/outline'
import { resolveProfileTabs } from '../geometry/tab-hold'
import { len, libraryInput } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { cutFree, gouged, type CutOutline } from './cut-free.testing'
import { loadPlan } from './plan'
import { flat6, opsOf, planSetup, type PlanSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()
const T = 6
const TAB = 1.5
const D = 3.175

async function sheet() {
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
      length: '160',
      width: '80',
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
  const toolOf = (operationId: string) =>
    s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: tool },
    })
  return { s, toolOf }
}

const warnings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings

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

/** Each outline of the plan's profiles as the oracle reads it (tabs resolved per outline). */
function outlines(s: PlanSetup, planId: string): CutOutline[] {
  const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
  const g = expectOk(toGeometryInput(plan.part, plan.stock, region2d))
  return g.operations.flatMap((o) =>
    o.kind !== 'profile' || o.roughing === true
      ? []
      : profileOutlines(o).map((v, i) => ({
          id: `${o.id}#${i}`,
          chain: profileChain(v).chain,
          slotWidth: v.slotWidth,
          tabs: resolveProfileTabs(v, localStock('+z', g.stock)).centres,
          tabWidth: v.tabs.width,
        })),
  )
}

const tag = (u: number) => ({
  kind: 'rectangle',
  center: [String(u), '0'],
  length: '30',
  width: '12',
  cornerRadius: '3',
})

describe('three outlines in one shape (FR6 acceptance)', () => {
  it('one profile, one plan operation; each part cut free with its own four tabs', async () => {
    const { s, toolOf } = await sheet()
    await s.run('design.shape.add', { partId: s.partId, items: [tag(-42), tag(0), tag(42)] })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['80', '40'] },
      side: 'outside',
      slotWidth: '4',
      tabs: { count: '4', width: '5', thickness: String(TAB) },
    })
    await toolOf('profile1')
    expect(s.part().operations.filter((o) => o.kind === 'profile')).toHaveLength(1)
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const ops = opsOf(s.plan(planId))
    expect(ops).toHaveLength(1)
    expect(warnings(s, planId).filter((w) => w.severity === 'error')).toEqual([])
    const tp = await toolpath(s, planId, ops[0]!.id)
    const parts = outlines(s, planId)
    expect(parts).toHaveLength(3)
    for (const f of cutFree([tp], parts, { thickness: T, tab: TAB, radius: D / 2 }))
      expect(f, f.id).toEqual({ id: f.id, tabs: 4, uncut: 4 })
    expect(gouged([tp], parts, D / 2)).toEqual([])
    // one part after the other: the cut (below the top) is three runs, left to right
    const deep = tp.passes
      .flatMap((p) => p.moves)
      .flatMap((m) => ('to' in m && m.to[2] < -T + TAB + 1e-6 ? [m.to] : []))
    // the left part's slot ends at 57, the middle one's runs 61 to 99, the right one's from 103
    const sides = deep.map((to) => (to[0] < 59 ? -1 : to[0] > 101 ? 1 : 0))
    expect(sides.filter((x, i) => x !== sides[i - 1])).toEqual([-1, 0, 1])
  }, 120_000)
})

describe('a blind outline on a floor (FR6 acceptance)', () => {
  it('starts cutting on the floor 5 mm down, not at the stock top', async () => {
    const { s, toolOf } = await sheet()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['80', '40'],
        length: '80',
        width: '50',
        cornerRadius: '4',
      },
      depth: '5',
    })
    await s.run('design.profile.add', {
      partId: s.partId,
      on: 'pocket1.floor',
      shape: {
        kind: 'rectangle',
        center: ['80', '40'],
        length: '40',
        width: '20',
        cornerRadius: '3',
      },
      side: 'outside',
      slotWidth: '6',
      depth: '0.8',
    })
    await toolOf('pocket1')
    await toolOf('profile1')
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    expect(warnings(s, planId).filter((w) => w.severity === 'error')).toEqual([])
    const op = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('profile1'))!
    const tp = await toolpath(s, planId, op.id)
    const zs = tp.passes
      .flatMap((p) => p.moves)
      .flatMap((m) => (m.kind !== 'rapid' && 'to' in m ? [m.to[2]] : []))
    // down to 5.8 below the top, and no feed move between the top and the floor
    expect(Math.min(...zs)).toBeCloseTo(-5.8, 6)
    expect(zs.filter((z) => z < -1e-6 && z > -5 + 1e-6)).toEqual([])
  }, 120_000)
})
