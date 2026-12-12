// @module-tag heavy
// EB3d single sides of cut loops through the plan, on the toolpath's heightmap: an outline's
// front side only runs out cleanly past both convex corners (bevelled to the ends, the left and
// right sides untouched); a pocket rim's one side stops at its concave corners, the cone mitring
// into each neighbour within one width; a rounded pocket's side ramps out along the corner arcs
// up to the face; a fillet of one side is one ring with a corner rounding end mill. The front
// side's program streams through the virtual machine.
// Spec: docs/plans/proposal-edge-finishes.md#implementation-eb3d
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
import { chamferMill, cornerRoundingMill } from '../toolpath/testing/fixtures'
import { Heightmap } from '../toolpath/testing/oracles'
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

const services = () => ({
  region2d,
  toolpaths: createToolpathCache(),
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
})

const tool = (values: Record<string, unknown>) =>
  libraryInput({
    fluteLength: len('8'),
    overallLength: len('50'),
    fluteCount: num('2'),
    toolMaterial: 'carbide' as const,
    presets: [],
    ...values,
  })

const rect = (cx: string, cy: string, l: string, w: string, r = '0') => ({
  kind: 'rectangle',
  center: [cx, cy],
  length: l,
  width: w,
  cornerRadius: r,
})

/** A plan of `edges` (design commands after the chamfer mill is in the library). */
async function setup(
  edges: (s: PlanSetup) => Promise<void>,
  extra?: Record<string, unknown>,
): Promise<{ s: PlanSetup; planId: string; svc: object }> {
  const svc = services()
  const s = await planSetup({ part: false, services: svc, stock: BLANK })
  await s.run('library.tool.add', {
    values: tool({
      name: 'Chamfer 12',
      type: 'chamferMill' as const,
      diameter: len('12'),
      angle: deg('90'),
    }),
  })
  if (extra !== undefined) await s.run('library.tool.add', { values: tool(extra) })
  await edges(s)
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId, svc }
}

async function generate(s: PlanSetup, planId: string): Promise<Toolpath> {
  const op = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('edgeBreak1_edge1'))!
  const { jobId } = expectOk(
    await s.d.dispatch('plan.toolpath.generate', { planId, planOperationIds: [op.id] }, ui),
  ).value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId: op.id }) as {
    toolpath: Toolpath
  }
  return toolpath
}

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

const heightAt = (hm: Heightmap) => (x: number, y: number) =>
  hm.z[Math.floor(y / hm.cell) * hm.nx + Math.floor(x / hm.cell)]!

describe('single sides of cut loops in a plan (EB3d)', () => {
  it("an outline's front side only: clean run-outs past both corners; the virtual machine runs it", async () => {
    const { s, planId, svc } = await setup(async (s) => {
      await s.run('design.profile.add', { partId: s.partId, shape: rect('50', '30', '80', '40') })
      await s.run('design.edgeBreak.add', {
        partId: s.partId,
        width: '1',
        targets: [{ edgeOf: 'profile1', sides: [0] }],
      })
    })
    const tp = await generate(s, planId)
    const hm = new Heightmap(100, 60, 0.1)
    hm.sweep(chamferMill(12, 90), tp, 0.05)
    const at = heightAt(hm)
    // the front edge (y = 10, the part above it): 1 deep at the edge, 45° up
    expect(at(50, 10.05)).toBeCloseTo(-0.95, 1)
    expect(at(50, 10.55)).toBeCloseTo(-0.45, 1)
    expect(at(50, 11.2)).toBe(0)
    // the full length, to both corners
    expect(at(10.05, 10.05)).toBeCloseTo(-0.95, 1)
    expect(at(89.95, 10.05)).toBeCloseTo(-0.95, 1)
    // the left, right and back edges untouched, at the corners too
    for (let y = 11.2; y < 49.9; y += 0.5) {
      expect(at(10.05, y)).toBe(0)
      expect(at(89.95, y)).toBe(0)
    }
    for (let x = 10.1; x < 89.9; x += 0.5) expect(at(x, 49.95)).toBe(0)
    // the run starts and ends in the air beyond the corners
    const pts = feedPoints(tp).filter((p) => p[2] < -0.1)
    expect(Math.min(...pts.map((p) => p[0]))).toBeLessThan(9)
    expect(Math.max(...pts.map((p) => p[0]))).toBeGreaterThan(91)
    expect(Math.max(...pts.map((p) => p[1]))).toBeLessThan(10.01)

    const e = expectOk(await exportPlan(s.d.doc, planId, svc as never))
    const machine = loadPlan(s.d.doc, planId, 'test').unwrap().machine.unwrap()
    const run = await streamProgram(e.lines, machine)
    expect(run.lines).toBe(e.lines.length)
  })

  it("a pocket rim's right side: stops at the concave corners, the mitre within one width", async () => {
    const { s, planId } = await setup(async (s) => {
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: rect('50', '30', '30', '16'),
        depth: '4',
      })
      await s.run('design.edgeBreak.add', {
        partId: s.partId,
        width: '1',
        targets: [{ edgeOf: 'pocket1', sides: [1] }],
      })
    })
    const tp = await generate(s, planId)
    const hm = new Heightmap(100, 60, 0.05)
    hm.sweep(chamferMill(12, 90), tp, 0.05)
    const at = heightAt(hm)
    // the right wall (x = 65, the material beyond): bevelled along its length
    expect(at(65.03, 30)).toBeCloseTo(-0.97, 1)
    expect(at(65.53, 30)).toBeCloseTo(-0.47, 1)
    expect(at(65.03, 22.5)).toBeCloseTo(-0.97, 1)
    expect(at(65.03, 37.5)).toBeCloseTo(-0.97, 1)
    // the cone mitres into the front and back walls' material near the corners...
    expect(at(64.8, 21.97)).toBeLessThan(-0.1)
    expect(at(64.8, 38.03)).toBeLessThan(-0.1)
    // ...within one width (and the tool's step) of the corner, never further
    for (let x = 35.1; x < 63.8; x += 0.25) {
      expect(at(x, 21.97)).toBe(0)
      expect(at(x, 38.03)).toBe(0)
    }
    for (let y = 20; y > 18.5; y -= 0.25) expect(at(64, y)).toBe(0)
    // the left wall untouched
    for (let y = 22.1; y < 37.9; y += 0.5) expect(at(34.97, y)).toBe(0)
    // no move beyond the pocket's corners: it stops there
    const pts = feedPoints(tp).filter((p) => p[2] < -0.1)
    expect(Math.min(...pts.map((p) => p[1]))).toBeGreaterThan(21.9)
    expect(Math.max(...pts.map((p) => p[1]))).toBeLessThan(38.1)
  })

  it("a rounded pocket's front side ramps out along the corner arcs up to the face", async () => {
    const { s, planId } = await setup(async (s) => {
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: rect('50', '30', '30', '16', '3'),
        depth: '4',
      })
      await s.run('design.edgeBreak.add', {
        partId: s.partId,
        width: '1',
        targets: [{ edgeOf: 'pocket1', sides: [0] }],
      })
    })
    const tp = await generate(s, planId)
    const moves = tp.passes.flatMap((p) => p.moves)
    const cuts = moves.filter((m) => m.kind === 'line' || m.kind === 'arc')
    // full depth along the front wall (y = 22, x 38..62)
    const deep = cuts.filter((m) => m.to[2] < -0.99)
    expect(Math.min(...deep.map((m) => m.to[0]))).toBeCloseTo(38, 3)
    expect(Math.max(...deep.map((m) => m.to[0]))).toBeCloseTo(62, 3)
    // at both ends a helical arc along the corner arc, up to the face over 4 mm (1 in 4)
    const ramps = cuts.filter((m) => m.kind === 'arc')
    expect(ramps.map((m) => +m.to[2].toFixed(6))).toEqual([-1, 0])
    expect(ramps[1]!.to[0]).toBeGreaterThan(64.5)
    // it plunges to the face where the ramp in starts (no plunge into the bevel)
    const plunge = moves.find((m) => m.kind === 'line')!
    expect(plunge.to[2]).toBeCloseTo(0, 6)
    expect(plunge.to[0]).toBeLessThan(35.5)
    const hm = new Heightmap(100, 60, 0.05)
    hm.sweep(chamferMill(12, 90), tp, 0.05)
    const at = heightAt(hm)
    expect(at(50, 21.97)).toBeCloseTo(-0.97, 1)
    // the back wall and the far ends of the side walls stay sharp
    for (let x = 40; x < 60; x += 0.5) expect(at(x, 38.03)).toBe(0)
    expect(at(65.03, 30)).toBe(0)
    expect(at(34.97, 30)).toBe(0)
  })

  it("a fillet of an outline's front side: one ring with a corner rounding end mill, run out past both corners", async () => {
    const { s, planId } = await setup(
      async (s) => {
        await s.run('design.profile.add', {
          partId: s.partId,
          shape: rect('50', '30', '80', '40'),
        })
        await s.run('design.edgeBreak.add', {
          partId: s.partId,
          form: 'fillet',
          radius: '2',
          targets: [{ edgeOf: 'profile1', sides: [0] }],
        })
      },
      {
        name: 'Round-over R2',
        type: 'cornerRoundingMill' as const,
        diameter: len('12'),
        cornerRadius: len('2'),
        tipDiameter: len('6'),
      },
    )
    const tp = await generate(s, planId)
    // move ends only (a plunge's points are on the way down)
    const pts = tp.passes
      .flatMap((p) => p.moves)
      .filter((m) => m.kind === 'line' || m.kind === 'arc')
      .filter((m) => m.to[2] < -0.1)
      .map((m) => m.to)
    expect(new Set(pts.map((p) => p[2]!.toFixed(3)))).toEqual(new Set(['-2.000']))
    expect(Math.min(...pts.map((p) => p[0]))).toBeLessThan(9)
    expect(Math.max(...pts.map((p) => p[0]))).toBeGreaterThan(91)
    const hm = new Heightmap(100, 60, 0.05)
    hm.sweep(cornerRoundingMill(12, 2, 6), tp, 0.05)
    const at = heightAt(hm)
    // the round's top at the edge, 2 deep; the right side untouched
    expect(at(50, 10.03)).toBeLessThan(-1.5)
    for (let y = 12.1; y < 49.9; y += 0.5) expect(at(89.97, y)).toBe(0)
  })
})
