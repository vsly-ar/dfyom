// Rework margin (hardening DF246, the user's 300 × 100 plate, TG 2026-12-07): cloned pockets a run
// cut at 16 × 9.82 mm, 5 deep, then widened to 9.9 (and shortened to 15.5). 0.5.180 cleared every
// level from the top in the old pocket's air (the split of a partly cleared pocket grew a 0.04 mm
// ring into the whole pocket); now the clearing re-clears only the last 0.5 mm above the old floor
// (a Z zero set differently), entered by a rapid down to just above it, and the walls take the
// ring. Heightmap oracle: the run's program, then the recut, against one program of the edited
// design: nothing cut that the design keeps, nothing left over, no rapid into material.
// Doc: docs/modes/cut-state.md#rework-margin-df246
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { REWORK_MARGIN } from '../geometry/through-depth'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { parseGcode } from '../toolpath/testing/gcode'
import { Heightmap, samples, steps } from '../toolpath/testing/oracles'
import type { PlanWarning } from './checks'
import type { PlanDTO } from './plan.dto'
import { planSetup, type PlanSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const STOCK = {
  name: 'Aluminium 85 × 25 × 10',
  shape: 'block' as const,
  length: '85',
  width: '25',
  thickness: '10',
  material: { name: '6063A', class: 'aluminum' as const },
}
const FLOOR = -5

const all = (p: PlanDTO) => p.setups.flatMap((s) => s.operations)
const opOf = (p: PlanDTO, design: string) =>
  all(p).find((o) => o.designOperationIds.includes(design))!

const pocketShape = (length: string, width: string) => ({
  kind: 'rectangle' as const,
  center: ['12.5', '12.5'],
  length,
  width,
  cornerRadius: '3.5',
})

async function setup(shape = pocketShape('16', '9.82')) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc, stock: STOCK })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'stock.top',
    shape,
    depth: '5',
  })
  await s.run('design.clones.add', {
    partId: s.partId,
    source: { operationIds: ['pocket1'] },
    rows: [{ kind: 'offset', count: 2, du: '25', dv: '0' }],
  })
  await s.run('project.apply', {})
  return { s, svc }
}

const widen = async (s: PlanSetup) => {
  await s.run('design.pocket.update', {
    partId: s.partId,
    operationId: 'pocket1',
    shape: pocketShape('15.5', '9.9'),
  })
}

const NEW_FLOOR = -5.7
const deepen = async (s: PlanSetup) => {
  await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', depth: '5.7' })
}
const widenAndDeepen = async (s: PlanSetup) => {
  await widen(s)
  await deepen(s)
}

/** The user's next edit (DF246 follow-up): the run's 15.5 × 9.9 pockets back to 16 long, 5.7 deep. */
const lengthenAndDeepen = async (s: PlanSetup) => {
  await s.run('design.pocket.update', {
    partId: s.partId,
    operationId: 'pocket1',
    shape: pocketShape('16', '9.9'),
    depth: '5.7',
  })
}

/** The run's program, then the edited plan's (`edit` after the run's mark), and the reference. */
async function recut(
  edit: (s: PlanSetup) => Promise<void>,
  shape?: ReturnType<typeof pocketShape>,
) {
  const { s, svc } = await setup(shape)
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const before = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
  await s.run('design.part.update', { partId: s.partId, alreadyCut: ['clones1'], cutByRun: planId })
  await s.run('project.apply', {})
  await edit(s)
  await s.run('project.apply', {})
  const after = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
  const r = await setup(shape)
  await edit(r.s)
  await r.s.run('project.apply', {})
  const id = await r.s.create({ machineLibraryItemId: r.s.machineId })
  const ref = expectOk(await exportPlan(r.s.d.doc, id, r.svc as never)).text
  return { s, planId, before, after, ref }
}

/**
 * DF252: the material check walks the recut pockets over their as-cut claim and finds nothing (no
 * travel or cutting hit, no engagement warning), and the travel pass raised no rapid.
 */
function checkClean(s: PlanSetup, planId: string) {
  const view = s.query('plan.warning.list', { planId }) as {
    warnings: PlanWarning[]
    links: { links: { raised: number } | null }[]
  }
  expect(
    view.warnings.filter((w) => w.code.startsWith('plan.travel') || w.code === 'plan.check'),
  ).toEqual([])
  // every setup's toolpaths current: the check ran
  expect(view.links.length).toBeGreaterThan(0)
  expect(view.links.map((l) => l.links?.raised)).toEqual(view.links.map(() => 0))
}

/** Every feed move's end z (a helix or ramp: its samples' lowest). */
const feedEnds = (text: string) =>
  parseGcode(text)
    .flatMap((p) => steps(p.toolpath))
    .filter((st) => st.move.kind !== 'rapid')
    .map((st) => samples(st, 0.5).at(-1)![2])

/**
 * `before` then `after` against `before` with `reference`: gouge and leftover areas (mm²), rapids
 * in material.
 */
function oracle(before: string | readonly string[], after: string, reference: string) {
  const cell = 0.05
  const runs = typeof before === 'string' ? [before] : before
  const hm = new Heightmap(85, 25, cell)
  for (const run of runs) for (const p of parseGcode(run)) hm.sweep(p.tool, p.toolpath, cell)
  let rapidsInMaterial = 0
  for (const p of parseGcode(after)) {
    const slim = { ...p.tool, diameter: p.tool.diameter - 0.02 }
    for (const st of steps(p.toolpath)) {
      const pts = samples(st, cell)
      if (st.move.kind === 'rapid') {
        if (pts.some((q) => hm.probe(slim, q) > 0.01)) rapidsInMaterial++
        continue
      }
      for (const q of pts) hm.stamp(p.tool, q)
    }
  }
  const ref = new Heightmap(85, 25, cell)
  // the runs' pockets may reach beyond the edit (16 of 15.5 mm): what they cut stays cut
  for (const run of runs) for (const p of parseGcode(run)) ref.sweep(p.tool, p.toolpath, cell)
  for (const p of parseGcode(reference)) ref.sweep(p.tool, p.toolpath, cell)
  let gouge = 0
  let left = 0
  for (let i = 0; i < hm.z.length; i++) {
    if (hm.z[i]! < ref.z[i]! - 0.01) gouge++
    if (hm.z[i]! > ref.z[i]! + 0.01) left++
  }
  return { gouge: gouge * cell * cell, left: left * cell * cell, rapidsInMaterial }
}

/** Feed length (mm) of a program. */
const feedLength = (text: string) =>
  parseGcode(text)
    .flatMap((p) => steps(p.toolpath))
    .filter((st) => st.move.kind !== 'rapid')
    .reduce((a, st) => {
      const pts = samples(st, 0.5)
      let l = 0
      for (let i = 1; i < pts.length; i++) {
        const [p, q] = [pts[i - 1]!, pts[i]!]
        l += Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])
      }
      return a + l
    }, 0)

describe('rework margin (DF246)', () => {
  it("the user's widened clones: clearing only the margin above the old floor, the walls take the ring", async () => {
    const { s, svc } = await setup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const before = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
    // the run cut every clone (C2's mark keeps the as-cut geometry, C4)
    await s.run('design.part.update', {
      partId: s.partId,
      alreadyCut: ['clones1'],
      cutByRun: planId,
    })
    await s.run('project.apply', {})
    await widen(s)
    await s.run('project.apply', {})
    const plan = s.plan(planId)
    const pocket = opOf(plan, 'pocket1').id
    const after = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
    // no feed move above the margin's level (the old pocket's air above it is skipped); the
    // clearing and the walls reach the floor
    const feeds = parseGcode(after)
      .flatMap((p) => steps(p.toolpath))
      .filter((st) => st.move.kind !== 'rapid')
      .map((st) => samples(st, 0.5).at(-1)![2])
    expect(Math.max(...feeds)).toBeLessThanOrEqual(FLOOR + REWORK_MARGIN + 1e-6)
    expect(Math.min(...feeds)).toBeCloseTo(FLOOR, 6)
    // three clones, each cleared over the margin then walled
    expect(after.match(/^G1 Z-4\.5 F/gm)?.length).toBe(3)
    // down fast: a rapid to 0.5 mm above the margin's level, the entry's feed only from there
    expect(after).toMatch(/^Z-4\nG1 Z-4\.5 F[\d.]+$/m)
    expect(after).not.toMatch(/^G1 Z0 F/m)
    checkClean(s, planId)
    // Plan shows where the clearing starts
    const list = s.query('plan.operation.list', { planId }) as {
      operations: { id: string; rework: number | null }[]
    }
    expect(list.operations.find((o) => o.id === pocket)?.rework).toBeCloseTo(
      -FLOOR - REWORK_MARGIN,
      6,
    )
    // the result is the edited design, cut from the run's pockets
    const ref = await (async () => {
      const r = await setup()
      await widen(r.s)
      await r.s.run('project.apply', {})
      const id = await r.s.create({ machineLibraryItemId: r.s.machineId })
      return expectOk(await exportPlan(r.s.d.doc, id, r.svc as never)).text
    })()
    const o = oracle(before, after, ref)
    expect(o.gouge).toBe(0)
    expect(o.left).toBeLessThan(0.5)
    expect(o.rapidsInMaterial).toBe(0)
    // far less work than cutting the pockets again from the top
    expect(feedLength(after)).toBeLessThan(feedLength(ref) * 0.4)
  }, 180_000)

  // DF246 follow-up (the user's next run, TG 2026-12-07: "now I made the pockets a bit deeper
  // and it started the usual slow helix down through the air")
  it.each([
    ['deepened', deepen],
    ['widened (within the allowance) and deepened', widenAndDeepen],
  ])(
    '%s clones: down fast to the margin, then the margin and the new depth',
    async (_, edit) => {
      const { s, planId, before, after, ref } = await recut(edit)
      const ends = feedEnds(after)
      expect(Math.max(...ends)).toBeLessThanOrEqual(FLOOR + REWORK_MARGIN + 1e-6)
      expect(Math.min(...ends)).toBeCloseTo(NEW_FLOOR, 6)
      expect(after).toMatch(/^Z-4\nG1 Z-4\.5( F[\d.]+)?$/m)
      expect(after).not.toMatch(/^G1 Z0 F/m)
      checkClean(s, planId)
      const list = s.query('plan.operation.list', { planId }) as {
        operations: { rework: number | null }[]
      }
      expect(list.operations.some((o) => Math.abs((o.rework ?? 0) - 4.5) < 1e-6)).toBe(true)
      const o = oracle(before, after, ref)
      expect(o.gouge).toBe(0)
      expect(o.left).toBeLessThan(0.5)
      expect(o.rapidsInMaterial).toBe(0)
      expect(feedLength(after)).toBeLessThan(feedLength(ref) * 0.5)
    },
    180_000,
  )

  it("the user's lengthened and deepened clones: rings clipped to the added ends above the margin", async () => {
    // the run cut 15.5 × 9.9 (the widened clones); now 16 long (0.25 mm per end, more than the
    // walls' allowance) and 5.7 deep. 0.5.189 found no split that skips nothing and cleared every
    // pocket from the top
    const { s, planId, before, after, ref } = await recut(
      lengthenAndDeepen,
      pocketShape('15.5', '9.9'),
    )
    expect(after).not.toMatch(/^G1 Z0 F/m)
    checkClean(s, planId)
    // the whole region from the margin's level down, entered by a rapid to just above it
    expect(after.match(/^Z-4\nG1 Z-4\.5( F[\d.]+)?$/gm)?.length).toBe(3)
    expect(Math.min(...feedEnds(after))).toBeCloseTo(NEW_FLOOR, 6)
    const o = oracle(before, after, ref)
    expect(o.gouge).toBe(0)
    expect(o.left).toBeLessThan(0.5)
    expect(o.rapidsInMaterial).toBe(0)
    // above the margin only the clipped rings at the ends (and their links): a fraction of the
    // whole pocket's levels
    const above = (text: string) =>
      parseGcode(text)
        .flatMap((p) => steps(p.toolpath))
        .filter((st) => st.move.kind !== 'rapid')
        .filter((st) => samples(st, 0.5).every((q) => q[2] > FLOOR + REWORK_MARGIN + 1e-6))
        .reduce((a, st) => {
          const pts = samples(st, 0.5)
          let l = 0
          for (let i = 1; i < pts.length; i++)
            l += Math.hypot(...([0, 1, 2] as const).map((k) => pts[i]![k] - pts[i - 1]![k]))
          return a + l
        }, 0)
    expect(above(after)).toBeLessThan(above(ref) * 0.3)
    expect(feedLength(after)).toBeLessThan(feedLength(ref) * 0.6)
  }, 180_000)

  // DF249: the user's real sequence – a run cut 16 × 9.82, a second run 15.5 × 9.9 (the recut
  // replaced the mark), then the edit to 16 × 9.9 × 5.7. Against both runs (the mark keeps the
  // earlier run) the longer ends lie within the walls' allowance: nothing above the margin
  it("the user's two runs, then lengthened and deepened: the union of the runs leaves only the margin", async () => {
    const { s, svc } = await setup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const run1 = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
    await s.run('design.part.update', {
      partId: s.partId,
      alreadyCut: ['clones1'],
      cutByRun: planId,
    })
    await s.run('project.apply', {})
    await widen(s)
    await s.run('project.apply', {})
    const run2 = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
    // the second run finishes the recut and marks it anew (C4), keeping the first run (DF249)
    await s.run('design.part.update', {
      partId: s.partId,
      alreadyCut: ['clones1'],
      cutByRun: planId,
      recut: ['clones1'],
    })
    const mark = s.d.doc.parts[s.partId]!.alreadyCutMarks!['clones1']!
    expect(mark.earlier?.length).toBe(1)
    await s.run('project.apply', {})
    await lengthenAndDeepen(s)
    await s.run('project.apply', {})
    const after = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
    // every feed ends at or below the margin's level: no clipped end runs above it any more
    expect(Math.max(...feedEnds(after))).toBeLessThanOrEqual(FLOOR + REWORK_MARGIN + 1e-6)
    expect(Math.min(...feedEnds(after))).toBeCloseTo(NEW_FLOOR, 6)
    expect(after.match(/^Z-4\nG1 Z-4\.5( F[\d.]+)?$/gm)?.length).toBe(3)
    checkClean(s, planId)
    const r = await setup()
    await lengthenAndDeepen(r.s)
    await r.s.run('project.apply', {})
    const id = await r.s.create({ machineLibraryItemId: r.s.machineId })
    const ref = expectOk(await exportPlan(r.s.d.doc, id, r.svc as never)).text
    const o = oracle([run1, run2], after, ref)
    expect(o.gouge).toBe(0)
    expect(o.left).toBeLessThan(0.5)
    expect(o.rapidsInMaterial).toBe(0)
    // against the latest run alone (DF246 follow-up) the ends were cut above the margin
    const latest = await recut(lengthenAndDeepen, pocketShape('15.5', '9.9'))
    expect(feedLength(after)).toBeLessThan(feedLength(latest.after))
  }, 240_000)

  it('an operation that is not recut keeps its clearing from the top and no rework', async () => {
    const { s, svc } = await setup()
    await widen(s)
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const text = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
    expect(text).toMatch(/^G1 Z0 F/m)
    const list = s.query('plan.operation.list', { planId }) as {
      operations: { rework: number | null }[]
    }
    expect(list.operations.every((o) => o.rework === null)).toBe(true)
  }, 120_000)
})
