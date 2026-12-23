// @module-tag heavy
// Part frame PF7 oracles (docs/plans/proposal-stock-and-part.md#implementation-pf7): an adaptive
// pocket opened into the waste is cleared adaptively, entered from the waste (a ramp along a
// line outside the frame) or from outside the stock (a plunge in the air). The entry never
// touches the part, nothing is gouged, no rapid goes into material, the export finds no
// unplanned cut, the passes hold the load and the air feed runs only through cleared material.
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../geometry/model'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { createToolpathCache } from '../toolpath/cache'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Toolpath, Vec3 } from '../toolpath/model'
import { openPad, padRegion } from '../toolpath/region-open-entry'
import { rapidsBesideStock } from '../toolpath/testing/beside-stock-oracle'
import { proveAdaptive } from '../toolpath/testing/adaptive-proof'
import { rasterMaterial } from '../toolpath/testing/engagement'
import { exportPlan } from '../post/plan-export'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

/** The pocket (part frame: x 0…16, y 10…30, r 4) on the frame's left side, 6 deep. */
const POCKET = { x: 16, y0: 10, y1: 30, r: 4 }

/**
 * The adaptive pocket's toolpath on a part framed 60 × 40 at `at` (undefined: no frame, the
 * part is the stock), with the export's warnings and the generator's request.
 */
async function plan(at: [string, string] | undefined) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc })
  if (at !== undefined)
    await s.run('design.part.update', { partId: s.partId, frame: { size: ['60', '40'], at } })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['8', '20'], length: '16', width: '20', cornerRadius: '4' },
    depth: '6',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const pocket = opsOf(s.plan(planId)).find((x) => x.designOperationIds.includes('pocket1'))!
  await s.run('plan.operation.update', {
    planId,
    planOperationId: pocket.id,
    passes: [{ id: `${pocket.id}.clear`, params: { clearing: 'adaptive' } }],
  })
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  const gen = expectOk(await s.d.job(jobId).unwrap().result) as {
    operations: { status: string }[]
  }
  expect(gen.operations.every((o) => o.status === 'generated')).toBe(true)
  const warnings = expectOk(await exportPlan(s.d.doc, planId, svc as never)).warnings.map(
    (w) => w.message,
  )
  const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
  const tp = (
    s.query('plan.toolpath.get', { planId, planOperationId: pocket.id }) as { toolpath: Toolpath }
  ).toolpath
  const input = expectOk(planOperationInputs(s.d.doc, planId, [pocket.id], region2d))[0]!
  const req = expectOk(toGeneratorInputs(input, region2d))
  if (req.kind !== 'regionPocket') throw new Error('not a region pocket')
  const tool = loaded.tools.get(tp.tool)!
  return {
    tp,
    warnings: warnings.filter((w) => !w.startsWith('Z headroom not checked')),
    req: req.inputs[0]!,
    R: tool.diameter.canonical / 2,
  }
}

/** Every fed move's end below the top, with its role (`rough`: the roughing's alone). */
function fedEnds(tp: Toolpath, rough = false): { p: Vec3; role: string }[] {
  return tp.passes
    .filter((p) => !rough || p.kind === 'rough')
    .flatMap((p) =>
      p.moves.flatMap((m) =>
        'to' in m && m.kind !== 'rapid' && m.to[2] < -1e-6 ? [{ p: m.to, role: m.role }] : [],
      ),
    )
}

/** Rapids below the top over a spot nothing was cut at or below yet (frame-waste's oracle). */
function rapidsIntoMaterial(tp: Toolpath, R: number): Vec3[] {
  const cut: Vec3[] = []
  const out: Vec3[] = []
  for (const m of tp.passes.flatMap((p) => p.moves)) {
    if (!('to' in m)) continue
    if (m.kind !== 'rapid') {
      cut.push(m.to)
      continue
    }
    const [x, y, z] = m.to
    if (z >= -1e-9) continue
    if (!cut.some((c) => c[2] <= z + 1e-9 && Math.hypot(c[0] - x, c[1] - y) <= R)) out.push(m.to)
  }
  return out
}

/**
 * The part's material a tool disc at `p` cuts (stock frame; the frame at `f`): a point of the
 * disc's rim in the frame but not in the pocket (its open side: the frame's left edge).
 */
function gouges(p: Vec3, R: number, f: Vec2, size: Vec2 = [60, 40]): boolean {
  const inPocket = (x: number, y: number) => {
    const y0 = f[1] + POCKET.y0
    const y1 = f[1] + POCKET.y1
    const x1 = f[0] + POCKET.x
    if (x > x1 || y < y0 || y > y1) return false
    // the open side's corners are cut away; the closed ones are rounded
    const cx = x1 - POCKET.r
    const cy = y < y0 + POCKET.r ? y0 + POCKET.r : y > y1 - POCKET.r ? y1 - POCKET.r : y
    return x <= cx || Math.hypot(x - cx, y - cy) <= POCKET.r
  }
  const inFrame = (x: number, y: number) =>
    x > f[0] && x < f[0] + size[0] && y > f[1] && y < f[1] + size[1]
  for (let k = 0; k < 64; k++) {
    const t = (k / 64) * 2 * Math.PI
    const x = p[0] + (R - 1e-3) * Math.cos(t)
    const y = p[1] + (R - 1e-3) * Math.sin(t)
    if (inFrame(x, y) && !inPocket(x + 1e-3, y)) return true
  }
  return false
}

const CELL = 0.05
const SAMPLING = { step: 0.05, angleStep: 1 }

/**
 * The engagement oracle on the roughing, the stock's outside air from the start; the entries'
 * lines count as the bore.
 */
function prove(r: Awaited<ReturnType<typeof plan>>) {
  const op = r.req.operation
  const a = r.req.strategy.finishAllowance
  const from = op.entryFrom!
  const roots = region2d.offset(op.region, r.R + a).unwrap()
  const got = openPad(region2d, roots, {
    ...from,
    radius: r.R,
    allowance: a,
    climb: true,
    plunge: false,
  })!
  const centre = region2d
    .union(op.region, padRegion(region2d, got.pad).unwrap())
    .andThen((u) => region2d.offset(u, r.R + a))
    .unwrap()
  const bounds = { min: [-12, 5] as Vec2, max: [55, 55] as Vec2 }
  const raster = rasterMaterial({ radius: r.R, bounds, cell: CELL })
  const initial = raster.heights()
  const nu = Math.ceil((bounds.max[0] - bounds.min[0]) / CELL)
  for (let i = 0; i < initial.length; i++) {
    const x = bounds.min[0] + ((i % nu) + 0.5) * CELL
    if (x < 0) initial[i] = -1000
  }
  const ramps = r.tp.passes
    .flatMap((p) => p.moves)
    .filter((m) => m.kind === 'line' && m.role === 'ramp')
  const lines: [Vec2, Vec2][] = [[got.entry.a, got.entry.b]]
  return {
    proof: proveAdaptive(r.tp, {
      radius: r.R,
      optimalLoad: r.req.cutting.stepover,
      centre,
      bounds,
      cell: CELL,
      initial,
      sampling: SAMPLING,
      entries: lines,
    }),
    ramps,
  }
}

describe('part frame PF7: adaptive clearing enters from the waste', () => {
  it('from the waste: a ramp outside the frame, adaptive passes, no gouge', async () => {
    const r = await plan(['20', '10'])
    expect(r.req.operation.entryFrom).toBeDefined()
    expect(r.tp.adaptiveFallbacks).toBeUndefined()
    const fed = fedEnds(r.tp, true)
    const ramps = fed.filter((e) => e.role === 'ramp')
    expect(ramps.length).toBeGreaterThan(0)
    // the entry's tool stays in the waste: its disc outside the frame (x 20)
    for (const e of ramps) expect(e.p[0] + r.R).toBeLessThanOrEqual(20 + 1e-6)
    // no plunge, no helix: the roughing's levels are entered by the ramp alone
    expect(fed.some((e) => e.role === 'plunge')).toBe(false)
    // DF934: after each ramp the floor is flattened back to the line's start, then a link (not a
    // cut) runs back over it to where the ramp ended
    const moves = r.tp.passes.flatMap((p) => p.moves).filter((m) => 'to' in m)
    const afterRamps = moves.flatMap((m, i) =>
      m.role === 'ramp' && moves[i + 1]?.role !== 'ramp' ? [moves[i + 1]!, moves[i + 2]!] : [],
    )
    expect(afterRamps.length).toBeGreaterThan(0)
    for (let k = 0; k < afterRamps.length; k += 2)
      expect([afterRamps[k]!.role, afterRamps[k + 1]!.role]).toEqual(['cut', 'link'])
    for (const e of fedEnds(r.tp)) expect(gouges(e.p, r.R, [20, 10]), JSON.stringify(e)).toBe(false)
    expect(rapidsIntoMaterial(r.tp, r.R)).toEqual([])
    expect(r.warnings).toEqual([])
    const { proof } = prove(r)
    // the passes hold the load (AC1's bounds); the links cut nothing (the air feed runs through
    // the cleared waste and the entry's slot only; AC1's bounds: a graze at the raster's rim).
    // Measured 2026-12-19: passes p99 within the limit, links p99 0°, max 10°
    expect(proof.passes.p99).toBeLessThanOrEqual(proof.limit + 1)
    expect(proof.passes.max, proof.explain(proof.passes)).toBeLessThanOrEqual(proof.limit + 4)
    expect(proof.links.p99).toBeLessThanOrEqual(1)
    expect(proof.links.max, proof.explain(proof.links)).toBeLessThanOrEqual(proof.limit)
    expect(proof.rapidsInMaterial).toBe(0)
  }, 300_000)

  it('the stock edge near the frame: a plunge outside the stock', async () => {
    const r = await plan(['1', '10'])
    expect(r.tp.adaptiveFallbacks).toBeUndefined()
    const fed = fedEnds(r.tp, true)
    const plunges = fed.filter((e) => e.role === 'plunge')
    expect(plunges.length).toBeGreaterThan(0)
    // the plunge's disc lies past the stock's edge (x 0): in the air
    for (const e of plunges) expect(e.p[0] + r.R).toBeLessThan(0)
    expect(fed.some((e) => e.role === 'ramp')).toBe(false)
    for (const e of fedEnds(r.tp)) expect(gouges(e.p, r.R, [1, 10]), JSON.stringify(e)).toBe(false)
    expect(rapidsIntoMaterial(r.tp, r.R)).toEqual([])
    expect(r.warnings).toEqual([])
    const { proof } = prove(r)
    expect(proof.passes.p99).toBeLessThanOrEqual(proof.limit + 1)
    expect(proof.passes.max, proof.explain(proof.passes)).toBeLessThanOrEqual(proof.limit + 4)
    expect(proof.links.p99).toBeLessThanOrEqual(1)
    expect(proof.links.max, proof.explain(proof.links)).toBeLessThanOrEqual(proof.limit)
    expect(proof.rapidsInMaterial).toBe(0)
    expect(proof.bore.samples).toBe(0)
  }, 300_000)

  it('without a frame (DF931, AC2b): the stock-edge pocket enters from outside the stock', async () => {
    const r = await plan(undefined)
    // the frame is the stock face (100 × 60): its pad lies in the air past the edge
    expect(r.req.operation.entryFrom).toEqual({
      frame: { length: 100, width: 60 },
      stock: { length: 100, width: 60 },
    })
    expect(r.tp.adaptiveFallbacks).toBeUndefined()
    const fed = fedEnds(r.tp, true)
    const plunges = fed.filter((e) => e.role === 'plunge')
    expect(plunges.length).toBeGreaterThan(0)
    // the plunge's disc lies past the stock's edge (x 0): in the air, never into the part
    for (const e of plunges) expect(e.p[0] + r.R).toBeLessThan(0)
    expect(fed.some((e) => e.role === 'ramp')).toBe(false)
    for (const e of fedEnds(r.tp))
      expect(gouges(e.p, r.R, [0, 0], [100, 60]), JSON.stringify(e)).toBe(false)
    // DF987: down beside the stock's standing side at the feed, or in a column it has cleared
    expect(rapidsBesideStock(r.tp, r.R, [100, 60])).toEqual([])
    expect(rapidsIntoMaterial(r.tp, r.R)).toEqual([])
    expect(r.warnings).toEqual([])
    const { proof } = prove(r)
    expect(proof.passes.p99).toBeLessThanOrEqual(proof.limit + 1)
    expect(proof.passes.max, proof.explain(proof.passes)).toBeLessThanOrEqual(proof.limit + 4)
    expect(proof.links.p99).toBeLessThanOrEqual(1)
    expect(proof.links.max, proof.explain(proof.links)).toBeLessThanOrEqual(proof.limit)
    expect(proof.rapidsInMaterial).toBe(0)
    expect(proof.bore.samples).toBe(0)
  }, 300_000)
})
