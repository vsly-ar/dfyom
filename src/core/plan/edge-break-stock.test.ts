// @module-tag heavy
// EB3b stock edges through the plan: a 100 × 60 × 12 blank, 1 × 45° on the front and right
// sides of the stock top. On the heightmap of the toolpath the front and right edges are
// bevelled 1 mm, the back and left edges untouched, the front-right corner mitred; the runs leave
// the stock past the unpicked corners. With two toe clamps (left and right) the bevel lifts over
// the right clamp's keep-out (no move in it) and `plan.workholding.edgeHeld` names what stays
// sharp; the exported program streams through the virtual machine.
// Spec: docs/plans/proposal-edge-finishes.md#implementation-eb3b
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { streamProgram } from '../run/grbl/sender.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { chamferMill } from '../toolpath/testing/fixtures'
import { Heightmap } from '../toolpath/testing/oracles'
import type { PlanWarning } from './checks'
import { findingKey, splitDismissed } from './finding-key'
import { loadPlan } from './plan'
import { opsOf, planSetup, type PlanSetup } from './plan.fixture'

const ui = uiSource()
const region2d = nodeRegion2d()

const BLANK = {
  name: 'Blank',
  shape: 'block',
  length: '100',
  width: '60',
  thickness: '12',
  material: { name: 'Oak', class: 'hardwood' },
}

/** Toe clamps on the left and right ends, centred: pads 28 wide, 10 on the stock, Z12 top. */
const CLAMPS = [
  { kind: 'toeClamp', edge: 'uMin', at: '30', width: '28', grip: '10', reach: '18', top: '12' },
  { kind: 'toeClamp', edge: 'uMax', at: '30', width: '28', grip: '10', reach: '18', top: '12' },
]

const services = () => ({
  region2d,
  toolpaths: createToolpathCache(),
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
})

async function frontAndRight(): Promise<{ s: PlanSetup; planId: string; svc: object }> {
  const svc = services()
  const s = await planSetup({ part: false, services: svc, stock: BLANK })
  await s.run('library.tool.add', {
    values: libraryInput({
      name: 'Chamfer 12',
      type: 'chamferMill' as const,
      diameter: len('12'),
      angle: deg('90'),
      fluteLength: len('8'),
      overallLength: len('50'),
      fluteCount: num('2'),
      toolMaterial: 'carbide' as const,
      presets: [],
    }),
  })
  await s.run('design.edgeBreak.add', {
    partId: s.partId,
    width: '1',
    targets: [{ edgeOf: 'stock.top', sides: [0, 1] }],
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId, svc }
}

async function generate(s: PlanSetup, planId: string): Promise<{ id: string; tp: Toolpath }> {
  const op = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('edgeBreak1_edge1'))!
  const { jobId } = expectOk(
    await s.d.dispatch('plan.toolpath.generate', { planId, planOperationIds: [op.id] }, ui),
  ).value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId: op.id }) as {
    toolpath: Toolpath
  }
  return { id: op.id, tp: toolpath }
}

const warnings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings

/** Every feed move's end point and the points between, every `step` mm (lines only). */
function feedPoints(tp: Toolpath, step = 0.5): [number, number, number][] {
  const out: [number, number, number][] = []
  for (const pass of tp.passes) {
    let at: readonly number[] | undefined
    for (const m of pass.moves) {
      if (m.kind === 'drill') continue
      if (m.kind === 'line' && at !== undefined) {
        const d = Math.hypot(m.to[0] - at[0]!, m.to[1] - at[1]!, m.to[2] - at[2]!)
        const n = Math.max(1, Math.ceil(d / step))
        for (let k = 1; k <= n; k++)
          out.push([0, 1, 2].map((i) => at![i]! + ((m.to[i]! - at![i]!) * k) / n) as never)
      } else if (m.kind !== 'rapid') out.push([...m.to] as never)
      at = m.to
    }
  }
  return out
}

describe('a stock outline bevel in a plan (EB3b)', () => {
  it('front and right bevelled, back and left untouched, a mitre at the corner, runs out past the stock', async () => {
    const { s, planId, svc } = await frontAndRight()
    expect(warnings(s, planId).filter((w) => w.severity === 'error')).toEqual([])
    const { tp } = await generate(s, planId)
    expect(tp.passes.length).toBeGreaterThan(0)
    const v = chamferMill(12, 90)
    const hm = new Heightmap(100, 60, 0.1)
    hm.sweep(v, tp, 0.05)
    const at = (x: number, y: number) =>
      hm.z[Math.floor(y / hm.cell) * hm.nx + Math.floor(x / hm.cell)]!
    // the front edge (y = 0) and the right edge (x = 100): 1 deep at the edge, 45° up
    expect(at(50, 0.05)).toBeCloseTo(-0.95, 1)
    expect(at(50, 0.55)).toBeCloseTo(-0.45, 1)
    expect(at(50, 1.2)).toBe(0)
    expect(at(99.95, 30)).toBeCloseTo(-0.95, 1)
    expect(at(98.8, 30)).toBe(0)
    // the bevel runs the full length of each: to the unpicked corners and through the mitre
    expect(at(0.05, 0.05)).toBeCloseTo(-0.95, 1)
    expect(at(99.95, 59.95)).toBeCloseTo(-0.95, 1)
    expect(at(99.95, 0.05)).toBeCloseTo(-0.95, 1)
    // the mitre: on the corner's diagonal the depth is the nearer edge's
    expect(at(99.55, 0.45)).toBeCloseTo(-0.55, 1)
    // nothing cut along the back (y = 60) and the left (x = 0) beyond the run-outs' reach
    for (let x = 1.5; x < 98.5; x += 0.5) expect(at(x, 59.95)).toBe(0)
    for (let y = 1.5; y < 58.5; y += 0.5) expect(at(0.05, y)).toBe(0)
    // open runs: the front run starts in the air left of the stock, the right run ends beyond
    const pts = feedPoints(tp).filter((p) => p[2] < -0.1)
    expect(Math.min(...pts.map((p) => p[0]))).toBeLessThan(-1)
    expect(Math.max(...pts.map((p) => p[1]))).toBeGreaterThan(61)

    // the virtual machine runs the exported program
    const e = expectOk(await exportPlan(s.d.doc, planId, svc as never))
    const machine = loadPlan(s.d.doc, planId, 'test').unwrap().machine.unwrap()
    const run = await streamProgram(e.lines, machine)
    expect(run.lines).toBe(e.lines.length)
  })

  it('with two toe clamps: lifts over the right clamp, no move in a keep-out, the held length named', async () => {
    const { s, planId } = await frontAndRight()
    const setupId = s.plan(planId).setups[0]!.id
    await s.run('plan.workholding.set', { planId, setupId, items: CLAMPS })
    const { id, tp } = await generate(s, planId)
    const all = warnings(s, planId)
    expect(all.filter((w) => w.severity === 'error')).toEqual([])
    expect(all.filter((w) => w.code === 'plan.workholding.collision')).toEqual([])
    const held = all.filter((w) => w.code === 'plan.workholding.edgeHeld')
    expect(held).toHaveLength(1)
    expect(held[0]).toMatchObject({
      severity: 'warning',
      planOperationId: id,
      params: { itemId: 'wh2', operationId: 'edgeBreak1_edge1' },
    })
    // the pad is 28 wide; the margin and the tool's radius widen what stays sharp
    const length = held[0]!.params!['length'] as number
    expect(length).toBeGreaterThan(28)
    expect(length).toBeLessThan(60)
    expect(held[0]!.message).toMatch(
      /\d+(\.\d)? mm of Stock top's edge stays sharp under Toe clamp 2: move the clamp/,
    )
    // DF1407: dismissed, it stays so while the clamp does; moved along the edge it is another one
    const keys = held.map(findingKey)
    const active = () =>
      splitDismissed(warnings(s, planId), keys).active.filter(
        (w) => w.code === 'plan.workholding.edgeHeld',
      )
    const clampAt = async (at: string) => {
      const items = CLAMPS.map((c, i) => ({ ...c, id: `wh${i + 1}`, ...(i === 1 ? { at } : {}) }))
      await s.run('plan.workholding.set', { planId, setupId, items })
      await generate(s, planId)
    }
    await clampAt('30')
    expect(active()).toEqual([])
    await clampAt('24')
    expect(active()).toMatchObject([{ params: { itemId: 'wh2' } }])
    await clampAt('30')
    expect(active()).toEqual([])
    // no cutting point of the tool's axis within its radius of the right pad (x 90..118, y 16..44)
    const R = 6
    const near = feedPoints(tp).filter(
      (p) => p[2] < 12 && p[0] > 90 - R && p[1] > 16 - R && p[1] < 44 + R,
    )
    expect(near).toEqual([])
    // the right side is still bevelled away from the clamp; the front in full
    const hm = new Heightmap(100, 60, 0.1)
    hm.sweep(chamferMill(12, 90), tp, 0.05)
    const at = (x: number, y: number) =>
      hm.z[Math.floor(y / hm.cell) * hm.nx + Math.floor(x / hm.cell)]!
    expect(at(99.95, 5)).toBeCloseTo(-0.95, 1)
    expect(at(99.95, 55)).toBeCloseTo(-0.95, 1)
    expect(at(99.95, 30)).toBe(0)
    expect(at(50, 0.05)).toBeCloseTo(-0.95, 1)
  })
})
