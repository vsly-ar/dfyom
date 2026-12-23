// @module-tag heavy
// Recut operations checked against their as-cut claim (hardening DF252): the material check and
// the travel pass hold the recut units' as-cut removals (P1 bands, P2 partial cover) as lowered
// cells, conservatively, and walk the recut operations like any other. A wrong claim (DF250: the
// as-cut geometry placed lower than the run cut it) is no longer caught only by a test oracle:
// the rework rapid into what the claim calls air meets the material the field knows of.
// Doc: docs/modes/safe-links.md#material-check-df224 (Recut units)
import { describe, expect, it, vi } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { claimField, materialField, type FieldClaim } from '../toolpath/material-check'
import type { PlanWarning } from './checks'
import { planSetup, type PlanSetup } from './plan.fixture'

// a test-only wrong claim: Pocket 2's as-cut removal placed `drop` mm lower than the run cut it
// (what DF250's placement guard prevents; injected here so the check is tested on its own). The
// material bands (through.ts) keep the true claim: the toolpath rapids to what the run left and the
// checked field alone is wrong. With the bands wrong too the pocket is recut from Pocket 1's floor,
// which is safe and rightly exported
const wrong = vi.hoisted(() => ({ drop: 0 }))
const forBands = () => /[/\\]through\.ts/.test(new Error().stack ?? '')
vi.mock('./as-cut', async (actual) => {
  const m = await actual<typeof import('./as-cut')>()
  return {
    ...m,
    asCutRemovals: (...args: Parameters<typeof m.asCutRemovals>) => {
      const drop = forBands() ? 0 : wrong.drop
      return m
        .asCutRemovals(...args)
        .map((r) =>
          drop !== 0 && r.geometry.id === 'pocket2#asCut' && r.geometry.kind === 'pocket'
            ? { ...r, geometry: { ...r.geometry, onZ: r.geometry.onZ - drop } }
            : r,
        )
    },
  }
})

const region2d = nodeRegion2d()
const STOCK = {
  name: 'Aluminium 85 × 25 × 10',
  shape: 'block' as const,
  length: '85',
  width: '25',
  thickness: '10',
  material: { name: '6063A', class: 'aluminum' as const },
}

const rect = (cu: string, cv: string, length: string, width: string) => ({
  kind: 'rectangle' as const,
  center: [cu, cv],
  length,
  width,
  cornerRadius: '3',
})

/** Pocket 1 40 × 20, 3 deep; Pocket 2 16 × 10, 2 deep on its floor; both cut by a run. */
async function stackedRun(on = 'stock.top') {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({
    part: false,
    services: svc,
    stock: on === 'stock.top' ? STOCK : { ...STOCK, width: '10', thickness: '25' },
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on,
    shape: rect('40', '12.5', '40', '20'),
    depth: '3',
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'pocket1.floor',
    shape: rect('40', '12.5', '16', '10'),
    depth: '2',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  expectOk(await exportPlan(s.d.doc, planId, svc as never))
  await s.run('design.part.update', {
    partId: s.partId,
    alreadyCut: ['pocket1', 'pocket2'],
    cutByRun: planId,
  })
  await s.run('project.apply', {})
  // Pocket 2 deepened 1 mm: recut from its as-cut floor (−5), Pocket 1 stays cut
  await s.run('design.pocket.update', { partId: s.partId, operationId: 'pocket2', depth: '3' })
  await s.run('project.apply', {})
  return { s, svc, planId }
}

const travelFindings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
    (w) => w.code.startsWith('plan.travel') || w.code === 'plan.check',
  )

describe('recut operations are checked against their as-cut claim (DF252)', () => {
  // DF1316: on a side face as on the top
  it.each(['stock.top', 'stock.side[0]'])(
    'a correct stacked recut on %s: down fast to the margin, the check walks it and finds nothing',
    async (on) => {
      wrong.drop = 0
      const { s, svc, planId } = await stackedRun(on)
      const text = expectOk(await exportPlan(s.d.doc, planId, svc as never)).text
      // Pocket 2's rework rapid to 0.5 mm above its margin level (floor −5 + 0.5)
      expect(text).toMatch(/^Z-4\nG1 Z-4\.5( F[\d.]+)?$/m)
      expect(travelFindings(s, planId)).toEqual([])
    },
    180_000,
  )

  it.each(['stock.top', 'stock.side[0]'])(
    'a wrong claim on %s (Pocket 2 placed 2 mm too deep) is refused by the export and shown in Plan',
    async (on) => {
      wrong.drop = 2
      try {
        const { s, svc, planId } = await stackedRun(on)
        const r = await exportPlan(s.d.doc, planId, svc as never)
        expect(r.isErr()).toBe(true)
        const e = r.unwrapErr()
        expect(e.code).toBe('plan.travel.collision')
        // the claim stands on Z −5, 2 mm below Pocket 1's floor as its cut leaves it (−3): the field
        // does not trust it, and the rework rapid the claim allows meets that floor
        expect(e.message).toMatch(
          /^Pocket 2: a rapid at X [\d.]+ Y [\d.]+ Z -4 passes material up to Z -3;/,
        )
        const found = travelFindings(s, planId)
        expect(found.map((w) => [w.code, w.severity])).toContainEqual(['plan.travel', 'error'])
      } finally {
        wrong.drop = 0
      }
    },
    180_000,
  )
})

describe('claimField (DF252)', () => {
  const field = () => materialField([20, 10], [0, 0], [], 1)
  /** Cells (i, j) of the box [i0, i1] × [j0, j1]. */
  const box = (i0: number, i1: number, j0: number, j1: number) => {
    const out: number[] = []
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) out.push(i, j)
    return Int32Array.from(out)
  }
  const at = (f: ReturnType<typeof field>, i: number, j: number) =>
    f.top[(j - f.j0) * f.nx + (i - f.i0)]!

  it('lowers its cells to the floor + margin only', () => {
    const f = field()
    claimField(f, [{ on: 0, floor: -5, margin: 0.5, cells: box(4, 8, 4, 8) }], [])
    expect(at(f, 6, 6)).toBe(-4.5)
    expect(at(f, 3, 6)).toBe(0)
  })

  it('a claim on another surface only where that surface is cut (within the margin)', () => {
    const base: FieldClaim = { on: 0, floor: -3, margin: 0.5, cells: box(2, 16, 2, 16) }
    const right: FieldClaim = { on: -3, floor: -5, margin: 0.5, cells: box(6, 10, 6, 10) }
    const low: FieldClaim = { on: -5, floor: -7, margin: 0.5, cells: box(6, 10, 6, 10) }
    // stacked on the claim under it (listed first or after: the same)
    const f = field()
    claimField(f, [right, base], [])
    expect(at(f, 8, 8)).toBe(-4.5)
    // placed 2 mm lower than what it stands on was cut: the field keeps the base's claim
    const g = field()
    claimField(g, [base, low], [])
    expect(at(g, 8, 8)).toBe(-2.5)
    // nothing under it cut: not trusted at all
    const h = field()
    claimField(h, [right], [])
    expect(at(h, 8, 8)).toBe(0)
  })
})
