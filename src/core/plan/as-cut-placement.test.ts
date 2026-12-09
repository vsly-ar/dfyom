// @module-tag heavy
// As-cut placement frozen at mark time (hardening DF250): a run mark records what the machine
// removed, so its as-cut geometry must land where the run cut it, whatever was edited since.
// Clones: copies added, spacing changed, the source moved, copies skipped and back, another
// source – the as-cut copies keep their positions (instances are stored as values), new or moved
// copies are not cut. What a unit stands on outside itself (a deepened pocket under a cut pocket,
// an edited named shape) moved the as-cut geometry with it before DF250: a stacked recut rapided
// 1 mm into material. Heightmap oracle: the run's program, then the edited plan's, against one
// program of the edited design: no gouge, nothing left over, no rapid into material.
// Doc: docs/modes/cut-state.md#as-cut-placement-frozen-df250
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { cutChangedUnits, placementContext, recutUnits } from '../design/already-cut'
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

const rect = (cu: string, cv: string, length: string, width: string, r = '3.5') => ({
  kind: 'rectangle' as const,
  center: [cu, cv],
  length,
  width,
  cornerRadius: r,
})

type Build = (s: PlanSetup) => Promise<void>

/** A pocket 16 × 9.82, 5 deep, at u 12.5 and one copy 25 mm along u (the user's plate, small). */
const clonesX2: Build = async (s) => {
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
const stacked: Build = async (s) => {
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
const named: Build = async (s) => {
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

async function setup(build: Build) {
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

const partOf = (s: PlanSetup): PartDTO => s.d.doc.parts[s.partId]!

/** The run's program and its mark on `cut`, the plan's after `edit`, and the edited design's. */
async function recut(build: Build, cut: string[], edit: Build) {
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
const oracle = (before: string, after: string, reference: string) =>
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
function firstLevelNear(text: string, u: number): number {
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
function plungeTopNear(text: string, u: number): number {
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
function checkClean(s: PlanSetup, planId: string) {
  const view = s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
  expect(
    view.warnings.filter((w) => w.code.startsWith('plan.travel') || w.code === 'plan.check'),
  ).toEqual([])
}

const clean = (o: ReturnType<typeof oracle>) => {
  expect(o.gouge).toBe(0)
  expect(o.left).toBeLessThan(0.5)
  expect(o.rapidsInMaterial).toBe(0)
}

const clonesRows = (count: number, du: string, skip?: number[]) => async (s: PlanSetup) => {
  await s.run('design.clones.update', {
    partId: s.partId,
    featureId: 'clones1',
    rows: [{ kind: 'offset', count, du, dv: '0', ...(skip === undefined ? {} : { skip }) }],
  })
}
const deepen = async (s: PlanSetup) => {
  await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', depth: '5.7' })
}
/** Above the margin's level: a pocket the run cut is entered over its old air. */
const MARGIN_TOP = FLOOR + REWORK_MARGIN

describe('as-cut Clones placements stay where the run cut them (DF250)', () => {
  it('a copy added after the run (x2 → x3) is cut from the top; the run’s copies are not', async () => {
    const { s, planId, before, after, ref } = await recut(
      clonesX2,
      ['clones1'],
      clonesRows(2, '25'),
    )
    expect(firstLevelNear(after, 62.5)).toBeGreaterThan(-1)
    expect(firstLevelNear(after, 12.5)).toBeLessThanOrEqual(MARGIN_TOP + 1e-6)
    expect(firstLevelNear(after, 37.5)).toBeLessThanOrEqual(MARGIN_TOP + 1e-6)
    // DF271: the run's copies are entered over their old air by the walls too (a rapid to just
    // above the walls level, before: a 7 mm plunge at the plunge feed from the retract plane);
    // the new copy's roughing still enters from the retract plane (DF272: its walls rapid down
    // over its own roughing too)
    for (const u of [12.5, 37.5])
      expect(plungeTopNear(after, u), `u ${u}`).toBeLessThanOrEqual(MARGIN_TOP + 0.5 + 1e-6)
    expect(plungeTopNear(after, 62.5)).toBeGreaterThan(0)
    checkClean(s, planId)
    clean(oracle(before, after, ref))
  }, 180_000)

  it.each<[string, Build, number[]]>([
    ['the spacing changed (the copy moves 5 mm)', clonesRows(1, '20'), [32.5]],
    ['x3 and the spacing changed', clonesRows(2, '18'), [30.5, 48.5]],
    [
      'copies added and the pocket deepened',
      async (s) => {
        await clonesRows(2, '25')(s)
        await deepen(s)
      },
      [62.5],
    ],
  ])(
    '%s: moved and new copies are cut from the top',
    async (_, edit, fresh) => {
      const { before, after, ref } = await recut(clonesX2, ['clones1'], edit)
      for (const u of fresh) expect(firstLevelNear(after, u), `u ${u}`).toBeGreaterThan(-2)
      clean(oracle(before, after, ref))
    },
    180_000,
  )

  it('the source moved: every copy moves with it and is cut against the old pockets', async () => {
    const move = async (s: PlanSetup) => {
      await s.run('design.pocket.update', {
        partId: s.partId,
        operationId: 'pocket1',
        shape: rect('15', '12.5', '16', '9.82'),
      })
    }
    const { before, after, ref } = await recut(clonesX2, ['clones1'], move)
    clean(oracle(before, after, ref))
  }, 180_000)

  it('a copy skipped and back, then deepened: the run’s copy still counts where it was cut', async () => {
    const edit = async (s: PlanSetup) => {
      await clonesRows(1, '25', [0])(s)
      await s.run('project.apply', {})
      await clonesRows(1, '25')(s)
      await deepen(s)
    }
    const { before, after, ref } = await recut(clonesX2, ['clones1'], edit)
    expect(firstLevelNear(after, 37.5)).toBeLessThanOrEqual(MARGIN_TOP + 1e-6)
    clean(oracle(before, after, ref))
  }, 180_000)

  it('the Clones given another source: the new copies are cut, the old ones count as cut', async () => {
    const build: Build = async (s) => {
      await clonesX2(s)
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'stock.top',
        shape: rect('20', '12.5', '12', '9', '3.5'),
        depth: '4',
      })
    }
    const edit = async (s: PlanSetup) => {
      await s.run('design.clones.update', {
        partId: s.partId,
        featureId: 'clones1',
        source: { operationIds: ['pocket2'] },
      })
    }
    const { before, after, ref } = await recut(build, ['clones1'], edit)
    clean(oracle(before, after, ref))
  }, 180_000)
})

describe('what a cut unit stands on (DF250)', () => {
  it('a stacked pocket recut after the pocket under it was deepened: no rapid into its material', async () => {
    // before DF250 the as-cut Pocket 2 was placed on the deepened floor (2 mm lower than the run
    // cut it), its margin rapid went to Z −6 over a floor at −5
    const edit = async (s: PlanSetup) => {
      await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', depth: '5' })
      await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket2', depth: '3' })
    }
    const { s, before, after, ref } = await recut(stacked, ['pocket1', 'pocket2'], edit)
    expect([...recutUnits(partOf(s))].sort()).toEqual(['pocket1', 'pocket2'])
    expect(after).not.toMatch(/^Z-6$/m)
    clean(oracle(before, after, ref))
  }, 180_000)

  it('a stacked pocket left as it was, the pocket under it deepened: changed, cut again', async () => {
    // before DF250 Pocket 2 stayed cut on the deepened floor without a warning (2 mm left), and
    // new work on its floor trusted the missing material
    const edit = async (s: PlanSetup) => {
      await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket1', depth: '6' })
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'pocket2.floor',
        shape: rect('40', '12.5', '8', '6.5', '3'),
        depth: '1',
      })
    }
    const { s, before, after, ref } = await recut(stacked, ['pocket1', 'pocket2'], edit)
    expect(cutChangedUnits(partOf(s)).has('pocket2')).toBe(true)
    clean(oracle(before, after, ref))
  }, 180_000)

  it('a named shape edited after the run: the pocket is changed and cut in full', async () => {
    const edit = async (s: PlanSetup) => {
      await s.run('design.shape.update', {
        partId: s.partId,
        shapeId: 'shape1',
        items: [{ ...rect('0', '0', '20', '12', '3'), op: 'add' }],
      })
    }
    const { s, before, after, ref } = await recut(named, ['pocket1'], edit)
    expect(cutChangedUnits(partOf(s)).has('pocket1')).toBe(true)
    clean(oracle(before, after, ref))
  }, 180_000)

  it('the mark keeps the context; units on stock faces have none (their marks unchanged)', async () => {
    const mark = async (build: Build, cut: string[]) => {
      const { s } = await setup(build)
      const planId = await s.create({ machineLibraryItemId: s.machineId })
      await s.run('design.part.update', { partId: s.partId, alreadyCut: cut, cutByRun: planId })
      return partOf(s)
    }
    expect((await mark(clonesX2, ['clones1'])).alreadyCutMarks!['clones1']!.context).toBeUndefined()
    const part = await mark(stacked, ['pocket1', 'pocket2'])
    const marks = part.alreadyCutMarks!
    expect(marks['pocket1']!.context).toBeUndefined()
    expect(marks['pocket2']!.context).toBe(placementContext(part, [part.operations[1]!]))
    expect(cutChangedUnits(part).size).toBe(0)
    // a mark written before DF250 cannot tell what Pocket 2 stood on: changed (the safe side)
    const { context: _, ...old } = marks['pocket2']!
    const before = { ...part, alreadyCutMarks: { ...marks, pocket2: old } }
    expect([...cutChangedUnits(before)]).toEqual(['pocket2'])
    // a rename or a tool change of the pocket under it leaves Pocket 2 as cut
    const renamed = {
      ...part,
      operations: part.operations.map((o) =>
        o.id === 'pocket1' ? { ...o, name: 'Base', tool: undefined } : o,
      ),
    } as PartDTO
    expect(cutChangedUnits(renamed).has('pocket2')).toBe(false)
  })
})
