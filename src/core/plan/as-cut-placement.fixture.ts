// Test-only: the harness of the as-cut placement tests (as-cut-placement*.test.ts, hardening
// DF250, split by topic so they spread over the workers, proposal-test-tiers TT3): the builds,
// the run's program and its mark, the edited plan's, and the heightmap oracle: the run's
// program, then the edited plan's, against one program of the edited design: no gouge, nothing
// left over, no rapid into material. Not app code.
// Doc: docs/modes/cut-state.md#as-cut-placement-frozen-df250
import { expect } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import type { PartDTO } from '../design/part.dto'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { REWORK_MARGIN } from '../geometry/through-depth'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { parseGcode } from '../toolpath/testing/gcode'
import { samples, steps } from '../toolpath/testing/oracles'
import { gcodeSweeps, stockOracle } from '../toolpath/testing/stock-oracle'
import type { PlanWarning } from './checks'
import { planSetup, type PlanSetup } from './plan.fixture'

export const region2d = nodeRegion2d()
export const STOCK = {
  name: 'Aluminium 85 × 25 × 10',
  shape: 'block' as const,
  length: '85',
  width: '25',
  thickness: '10',
  material: { name: '6063A', class: 'aluminum' as const },
}
export const FLOOR = -5

export const rect = (cu: string, cv: string, length: string, width: string, r = '3.5') => ({
  kind: 'rectangle' as const,
  center: [cu, cv],
  length,
  width,
  cornerRadius: r,
})

export type Build = (s: PlanSetup) => Promise<void>

/** A pocket 16 × 9.82, 5 deep, at u 12.5 and one copy 25 mm along u (the user's plate, small). */
export const clonesX2: Build = async (s) => {
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'stock.top',
    shape: rect('12.5', '12.5', '16', '9.82'),
    depth: '5',
  })
  await s.run('design.clones.add', {
    partId: s.partId,
    source: { operationIds: ['pocket1'] },
    rows: [{ kind: 'offset', count: 1, du: '25', dv: '0' }],
  })
}

/** Pocket 1 40 × 20, 3 deep; Pocket 2 16 × 10, 2 deep on its floor. */
export const stacked: Build = async (s) => {
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'stock.top',
    shape: rect('40', '12.5', '40', '20', '3'),
    depth: '3',
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'pocket1.floor',
    shape: rect('40', '12.5', '16', '10', '3'),
    depth: '2',
  })
}

/** A pocket of named Shape 1 (16 × 10), 3 deep. */
export const named: Build = async (s) => {
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [{ ...rect('0', '0', '16', '10', '3'), op: 'add' }],
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'named', shapeId: 'shape1', center: ['40', '12.5'] },
    depth: '3',
  })
}

export async function setup(build: Build) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc, stock: STOCK })
  await build(s)
  await s.run('project.apply', {})
  return { s, svc }
}

export const partOf = (s: PlanSetup): PartDTO => s.d.doc.parts[s.partId]!

/** The run's program and its mark on `cut`, the plan's after `edit`, and the edited design's. */
export async function recut(build: Build, cut: string[], edit: Build) {
  const { s, svc } = await setup(build)
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const before = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
  await s.run('design.part.update', { partId: s.partId, alreadyCut: cut, cutByRun: planId })
  await s.run('project.apply', {})
  await edit(s)
  await s.run('project.apply', {})
  const after = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
  const r = await setup(build)
  await edit(r.s)
  await r.s.run('project.apply', {})
  const id = await r.s.create({ machineLibraryItemId: r.s.machineId })
  const ref = expectOk(await exportPlan(r.s.d.doc, id, r.svc as never)).text
  return { s, planId, before, after, ref }
}

/**
 * `before` then `after` against `before` with `reference`: gouge and leftover areas (mm²), rapids
 * in material (the stock oracle, as rework-margin.test.ts).
 */
export const oracle = (before: string, after: string, reference: string) =>
  stockOracle(
    gcodeSweeps(before),
    gcodeSweeps(after),
    [...gcodeSweeps(before), ...gcodeSweeps(reference)],
    { size: { length: 85, width: 25 } },
  )

/**
 * The highest point below the face of a feed move along the face within 6 mm of `u` (a pocket's
 * clearing; plunges left out): its first level.
 */
export function firstLevelNear(text: string, u: number): number {
  let top = -Infinity
  for (const p of parseGcode(text))
    for (const st of steps(p.toolpath)) {
      if (st.move.kind === 'rapid') continue
      const to = st.move.to
      if (Math.hypot(to[0] - st.from[0], to[1] - st.from[1]) < 1e-6) continue
      for (const q of samples(st, 0.5))
        if (Math.abs(q[0] - u) < 6 && q[2] < -1e-6) top = Math.max(top, q[2])
    }
  return top
}

/**
 * DF271: the highest point a fed move straight down (an entry's plunge) starts from within 6 mm
 * of `u` (−∞: none).
 */
export function plungeTopNear(text: string, u: number): number {
  let top = -Infinity
  for (const p of parseGcode(text))
    for (const st of steps(p.toolpath)) {
      if (st.move.kind === 'rapid') continue
      const to = st.move.to
      if (Math.hypot(to[0] - st.from[0], to[1] - st.from[1]) > 1e-6 || to[2] >= st.from[2]) continue
      if (Math.abs(to[0] - u) < 6) top = Math.max(top, st.from[2])
    }
  return top
}

/** DF252/DF271: the material check finds no travel or engagement hit in the plan. */
export function checkClean(s: PlanSetup, planId: string) {
  const view = s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
  expect(
    view.warnings.filter((w) => w.code.startsWith('plan.travel') || w.code === 'plan.check'),
  ).toEqual([])
}

export const clean = (o: ReturnType<typeof oracle>) => {
  expect(o.gouge).toBe(0)
  expect(o.left).toBeLessThan(0.5)
  expect(o.rapidsInMaterial).toBe(0)
}

export const clonesRows = (count: number, du: string, skip?: number[]) => async (s: PlanSetup) => {
  await s.run('design.clones.update', {
    partId: s.partId,
    featureId: 'clones1',
    rows: [{ kind: 'offset', count, du, dv: '0', ...(skip === undefined ? {} : { skip }) }],
  })
}
export const deepen = async (s: PlanSetup) => {
  await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', depth: '5.7' })
}
/** Above the margin's level: a pocket the run cut is entered over its old air. */
export const MARGIN_TOP = FLOOR + REWORK_MARGIN
