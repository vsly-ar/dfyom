// @module-tag heavy
// Part frame PF3 oracles (docs/plans/proposal-stock-and-part.md#implementation-pf3): on a framed
// part the toolpaths use the waste: a pocket's side on the frame is open into it (the tool runs
// past by its reach), a whole-face facing faces the frame plus its overshoot, the waste that
// holds tabs is kept. Nothing is cut in the part beyond the design's removal, waste cuts stay in
// the reach band, and no rapid goes into waste material.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { openReach } from '../geometry/open-sides'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath, Vec3 } from '../toolpath/model'
import { exportPlan } from '../post/plan-export'
import { loadPlan } from './plan'
import { planZReferences } from './z-reference'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

/** The frame on the 100 × 60 × 20 test block: x 20…80, y 10…50. */
const FRAME = { x0: 20, y0: 10, x1: 80, y1: 50 }

/** The export's warnings of the last `plan` (machine checks: the material check's unplanned cuts). */
let lastWarnings: string[] = []
/** The Z reference rule of each tool run of the last `plan`. */
let lastZRefs: string[] = []

type Add = (s: Awaited<ReturnType<typeof planSetup>>) => Promise<unknown>

/** The plan's toolpaths (by design operation kind) of a part built by `build`. */
async function plan(build: Add, framed = true) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc })
  if (framed)
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['60', '40'], at: ['20', '10'] },
    })
  await build(s)
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  const gen = expectOk(await s.d.job(jobId).unwrap().result) as {
    operations: { status: string }[]
  }
  expect(gen.operations.every((o) => o.status === 'generated')).toBe(true)
  const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
  lastZRefs = planZReferences(loaded, region2d).map((r) => r.zRef?.rule ?? 'none')
  lastWarnings = expectOk(await exportPlan(s.d.doc, planId, svc as never)).warnings.map(
    (w) => w.message,
  )
  return loaded.operations.map((o) => {
    const kind = loaded.part.operations.find((d) => d.id === o.designOperationIds[0])!.kind
    const tp = (
      s.query('plan.toolpath.get', { planId, planOperationId: o.id }) as { toolpath: Toolpath }
    ).toolpath
    return { kind, tp, radius: loaded.tools.get(tp.tool)!.diameter.canonical / 2 }
  })
}

/** Every move's end point with its kind, below `z` (stock coordinates, top setup). */
function ends(tp: Toolpath, below: number): { p: Vec3; rapid: boolean }[] {
  return tp.passes.flatMap((p) =>
    p.moves
      .filter((m): m is Extract<typeof m, { to: Vec3 }> => 'to' in m)
      .filter((m) => m.to[2] < below)
      .map((m) => ({ p: m.to, rapid: m.kind === 'rapid' })),
  )
}

/**
 * Rapids below the stock top (z 0) that go where nothing was cut yet: a rapid down into a pocket
 * is fine over a spot an earlier fed move (within the tool's radius) cut at or below it.
 */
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

describe('part frame PF3: the plan uses the waste', () => {
  it('a pocket on the frame edge opens into the waste, within the reach band', async () => {
    // part frame: x 0…10 → stock x 20…30, on the frame's left side
    const ops = await plan((s) =>
      s.run('design.pocket.add', {
        partId: s.partId,
        shape: {
          kind: 'rectangle',
          center: ['5', '20'],
          length: '10',
          width: '12',
          cornerRadius: '4',
        },
        depth: '3',
      }),
    )
    const pocket = ops.find((o) => o.kind === 'pocket')!
    const R = pocket.radius
    const cuts = ends(pocket.tp, -1e-6).filter((e) => !e.rapid)
    expect(cuts.length).toBeGreaterThan(0)
    const minX = Math.min(...cuts.map((e) => e.p[0]))
    // the tool centre runs past the frame edge into the waste…
    expect(minX).toBeLessThan(FRAME.x0)
    // …by no more than the reach band (the tool's edge at most `openReach` past it)
    expect(minX - R).toBeGreaterThanOrEqual(FRAME.x0 - openReach(R, 0.5) - 1e-6)
    // in the part, the tool stays within the pocket (x ≤ 30, y 24…36, its radius inside)
    for (const e of cuts.filter((c) => c.p[0] >= FRAME.x0)) {
      expect(e.p[0] + R).toBeLessThanOrEqual(30 + 1e-6)
      expect(e.p[1] - R).toBeGreaterThanOrEqual(24 - 1e-6)
      expect(e.p[1] + R).toBeLessThanOrEqual(36 + 1e-6)
    }
    expect(rapidsIntoMaterial(pocket.tp, R)).toEqual([])
  }, 120_000)

  it('a pocket on the faced top opens into the waste from the stock face', async () => {
    const ops = await plan(async (s) => {
      await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'facing1.floor',
        shape: {
          kind: 'rectangle',
          center: ['5', '20'],
          length: '10',
          width: '12',
          cornerRadius: '4',
        },
        depth: '3',
      })
    })
    const pocket = ops.find((o) => o.kind === 'pocket')!
    const R = pocket.radius
    const cuts = ends(pocket.tp, -1e-6).filter((e) => !e.rapid)
    const minX = Math.min(...cuts.map((e) => e.p[0]))
    expect(minX).toBeLessThan(FRAME.x0)
    expect(minX - R).toBeGreaterThanOrEqual(FRAME.x0 - openReach(R, 0.5) - 1e-6)
    // the floor stays the pocket's (0.5 + 3); the waste is taken from its own height down, the
    // first level no deeper than a stepdown under the stock face
    expect(Math.min(...cuts.map((e) => e.p[2]))).toBeCloseTo(-3.5, 6)
    const waste = cuts.filter((e) => e.p[0] < FRAME.x0 - 1e-6)
    expect(Math.max(...waste.map((e) => e.p[2]))).toBeGreaterThan(-2.01)
    for (const e of cuts.filter((c) => c.p[0] >= FRAME.x0)) {
      expect(e.p[0] + R).toBeLessThanOrEqual(30 + 1e-6)
      expect(e.p[1] - R).toBeGreaterThanOrEqual(24 - 1e-6)
      expect(e.p[1] + R).toBeLessThanOrEqual(36 + 1e-6)
    }
    expect(rapidsIntoMaterial(pocket.tp, R)).toEqual([])
    // the tools touch off by the rules, never on the largest patch with a warning: the waste's
    // top where it has room (here), else the facing floor (the frame facing is the part's
    // whole-face facing)
    expect(lastZRefs.every((r) => r === 'top' || r === 'facing')).toBe(true)
    // the material check finds no unplanned cut in the waste (links, leads)
    expect(lastWarnings.filter((w) => !w.startsWith('Z headroom not checked'))).toEqual([])
  }, 120_000)

  it('without a frame the same pocket is closed (inside the stock, as before)', async () => {
    const ops = await plan(
      (s) =>
        s.run('design.pocket.add', {
          partId: s.partId,
          shape: {
            kind: 'rectangle',
            center: ['25', '30'],
            length: '10',
            width: '12',
            cornerRadius: '4',
          },
          depth: '3',
        }),
      false,
    )
    const pocket = ops.find((o) => o.kind === 'pocket')!
    const cuts = ends(pocket.tp, -1e-6).filter((e) => !e.rapid)
    expect(Math.min(...cuts.map((e) => e.p[0])) - pocket.radius).toBeGreaterThanOrEqual(20 - 1e-6)
  }, 120_000)

  it('a whole-face facing faces the frame plus its overshoot, not the whole stock', async () => {
    const ops = await plan((s) => s.run('design.facing.add', { partId: s.partId, depth: '0.5' }))
    const facing = ops.find((o) => o.kind === 'facing')!
    const R = facing.radius
    const cuts = ends(facing.tp, -1e-6).filter((e) => !e.rapid)
    const xs = cuts.map((e) => e.p[0])
    const ys = cuts.map((e) => e.p[1])
    // the frame is covered (the tool's edge reaches its sides)…
    expect(Math.min(...xs) - R).toBeLessThanOrEqual(FRAME.x0)
    expect(Math.max(...xs) + R).toBeGreaterThanOrEqual(FRAME.x1)
    expect(Math.min(...ys) - R).toBeLessThanOrEqual(FRAME.y0)
    expect(Math.max(...ys) + R).toBeGreaterThanOrEqual(FRAME.y1)
    // …and the tool's centre no more than its overshoot (1 mm) past them, as past a stock edge
    // (DF176: the rows' ends reach a little further to cover the corners): the waste beyond the
    // reach band stays at the stock's height
    const band = 1 + R
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(FRAME.x0 - band)
    expect(Math.max(...xs)).toBeLessThanOrEqual(FRAME.x1 + band)
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(FRAME.y0 - band)
    expect(Math.max(...ys)).toBeLessThanOrEqual(FRAME.y1 + band)
    // the waste far from the frame is untouched: no cut within 10 mm of the stock edge
    expect(cuts.every((e) => e.p[0] > 10 && e.p[0] < 90)).toBe(true)
    expect(rapidsIntoMaterial(facing.tp, R)).toEqual([])
    expect(lastWarnings.filter((w) => !w.startsWith('Z headroom not checked'))).toEqual([])
  }, 120_000)

  it('a pocket down past the tabs keeps its frame side closed (the waste holds them)', async () => {
    const ops = await plan(async (s) => {
      await s.run('design.profile.add', {
        partId: s.partId,
        shape: {
          kind: 'rectangle',
          center: ['30', '20'],
          length: '60',
          width: '40',
          cornerRadius: '3',
        },
        side: 'outside',
        slotWidth: '8',
        tabs: { count: '4', width: '6', thickness: '3' },
      })
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: {
          kind: 'rectangle',
          center: ['5', '20'],
          length: '10',
          width: '12',
          cornerRadius: '4',
        },
        depth: '18',
      })
      // a shallow one on the right side: its floor stays above the tabs
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: {
          kind: 'rectangle',
          center: ['55', '20'],
          length: '10',
          width: '12',
          cornerRadius: '4',
        },
        depth: '3',
      })
    })
    const [deep, shallow] = ops.filter((o) => o.kind === 'pocket')
    const xsOf = (o: typeof deep) =>
      ends(o!.tp, -1e-6)
        .filter((e) => !e.rapid)
        .map((e) => e.p[0])
    // the deep one stays inside the frame (as without the waste)…
    expect(Math.min(...xsOf(deep)) - deep!.radius).toBeGreaterThanOrEqual(FRAME.x0 - 1e-6)
    // …the shallow one still runs past the frame into the waste
    expect(Math.max(...xsOf(shallow))).toBeGreaterThan(FRAME.x1)
  }, 120_000)
})
