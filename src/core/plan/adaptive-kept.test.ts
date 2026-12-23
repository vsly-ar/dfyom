// @module-tag heavy
// DF933: an adaptive pocket the workholding reaches into, or beside whose open side a clamp
// stands, and an open one an earlier operation or run cut part of, are cleared adaptively, not by
// offset rings. Against the same pocket cleared by rings, on height fields: nothing stands that
// they cut, nothing is cut that they keep; no rapid meets material, the load holds, the tool
// keeps the margin from the clamps.
// Spec: docs/plans/proposal-adaptive-clearing.md#workholding-and-open-recuts-df933
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { createToolpathCache } from '../toolpath/cache'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Toolpath, ToolpathTool } from '../toolpath/model'
import { LOOP_MAX_DEG } from '../toolpath/region-adaptive'
import { proveAdaptive } from '../toolpath/testing/adaptive-proof'
import { GeneratorRequestSchema } from '../toolpath/request'
import { rapidsBesideStock } from '../toolpath/testing/beside-stock-oracle'
import { meanForce, measureEngagement, rasterMaterial } from '../toolpath/testing/engagement'
import { samples, steps } from '../toolpath/testing/oracles'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import { Field } from './passes/slope.fixture'
import { opsOf, planSetup } from './plan.fixture'

const port = nodeRegion2d()
const ui = uiSource()
const SIZE: [number, number] = [100, 60]
const MARGIN = 2

type Box = readonly [x0: number, y0: number, x1: number, y1: number]
interface Case {
  readonly pockets: readonly { readonly box: Box; readonly r: number; readonly depth: string }[]
  readonly clamps?: readonly object[]
  /** Where the clamps stand (face frame). */
  readonly stand?: readonly Box[]
  /** The first pocket was cut by a run, then drawn as this. */
  readonly recut?: { readonly box: Box; readonly r: number; readonly depth: string }
}

const drawn = (p: { box: Box; r: number; depth: string }) => {
  const [x0, y0, x1, y1] = p.box
  return {
    shape: {
      kind: 'rectangle',
      center: [`${(x0 + x1) / 2}`, `${(y0 + y1) / 2}`],
      length: `${x1 - x0}`,
      width: `${y1 - y0}`,
      cornerRadius: `${p.r}`,
    },
    depth: p.depth,
  }
}

/** The plan of `c`, its last pocket cleared by `clearing`, generated. */
async function made(c: Case, clearing: 'adaptive' | 'offset') {
  const svc = {
    region2d: port,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(port) }),
  }
  const s = await planSetup({ part: false, services: svc })
  for (const p of c.pockets) await s.run('design.pocket.add', { partId: s.partId, ...drawn(p) })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const ops = () => opsOf(s.plan(planId))
  const idOf = (k: number) => ops().find((x) => x.designOperationIds.includes(`pocket${k}`))!.id
  const last = idOf(c.pockets.length)
  await s.run('plan.operation.update', {
    planId,
    planOperationId: last,
    passes: [
      {
        id: `${last}.clear`,
        params: { clearing },
        // a load of 0.2 D, few levels
        ...(clearing === 'adaptive'
          ? { feeds: { overrides: { stepover: '1.2', stepdown: '2' } } }
          : {}),
      },
    ],
  })
  if (c.clamps !== undefined)
    await s.run('plan.workholding.set', {
      planId,
      setupId: s.plan(planId).setups[0]!.id,
      items: c.clamps,
      margin: `${MARGIN}`,
    })
  const generate = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
    return ops().map(
      (o) =>
        (
          s.query('plan.toolpath.get', { planId, planOperationId: o.id }) as {
            toolpath: Toolpath
          }
        ).toolpath,
    )
  }
  let before: Toolpath[] = []
  if (c.recut !== undefined) {
    before = await generate()
    await s.run('design.part.update', {
      partId: s.partId,
      alreadyCut: ['pocket1'],
      cutByRun: planId,
    })
    await s.run('project.apply', {})
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      ...drawn(c.recut),
    })
    await s.run('project.apply', {})
  }
  const tps = await generate()
  const at = ops().findIndex((o) => o.id === last)
  const input = expectOk(planOperationInputs(s.d.doc, planId, [last], port))[0]!
  const request = expectOk(toGeneratorInputs(input, port))
  if (request.kind !== 'regionPocket') throw new Error('not a region pocket')
  // the worker gets the request through its schema (DF1080)
  expect(GeneratorRequestSchema.parse(request)).toEqual(request)
  const notes = (
    s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
  ).warnings.filter((w) => w.code === 'plan.adaptiveUnused')
  return {
    before: [...before, ...tps.slice(0, at)],
    mine: tps[at]!,
    notes,
    inputs: request.inputs,
    tool: request.inputs[0]!.tool,
  }
}
type Made = Awaited<ReturnType<typeof made>>

const fieldOf = (m: Made) => {
  const f = new Field(0.1, SIZE)
  for (const tp of m.before) f.sweep(tp, m.tool)
  return { f, worst: f.sweep(m.mine, m.tool) }
}
const higher = (a: Field, b: Field): number =>
  a.z.reduce((most, z, i) => Math.max(most, z - b.z[i]!), 0)

/**
 * The least gap between the tool below the retract plane and where the clamps stand (rapids on
 * the plane are lifted over them when the program is linked, WH-C).
 */
function gap(tp: Toolpath, tool: ToolpathTool, stand: readonly Box[]): number {
  let least = Infinity
  for (const s of steps(tp))
    for (const [x, y, z] of samples(s, 0.2)) {
      if (z > 1.9) continue
      for (const [x0, y0, x1, y1] of stand)
        least = Math.min(
          least,
          Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1)) - tool.diameter / 2,
        )
    }
  return least
}

const clamp = (at: number, grip: number, width: number) => ({
  kind: 'toeClamp',
  edge: 'uMin',
  at: `${at}`,
  grip: `${grip}`,
  width: `${width}`,
  reach: '18',
  top: '12',
})
/** `clamp`'s box on the left edge. */
const stands = (at: number, grip: number, width: number): Box => [
  -18,
  at - width / 2,
  grip,
  at + width / 2,
]

const CASES: Record<string, Case> = {
  'closed, a clamp over its side': {
    pockets: [{ box: [8, 8, 48, 48], r: 4, depth: '6' }],
    clamps: [clamp(28, 16, 12)],
    stand: [stands(28, 16, 12)],
  },
  'open, a clamp in its opening': {
    pockets: [{ box: [-5, 6, 34, 54], r: 4, depth: '6' }],
    clamps: [clamp(30, 10, 12)],
    stand: [stands(30, 10, 12)],
  },
  'open, a clamp beside its opening': {
    pockets: [{ box: [-5, 6, 30, 28], r: 4, depth: '6' }],
    clamps: [clamp(43, 10, 14)],
    stand: [stands(43, 10, 14)],
  },
  // the ways from one side of the opening to the other through the air lead past the clamp
  'open, a clamp just over its edge': {
    pockets: [{ box: [-5, 6, 24, 54], r: 4, depth: '6' }],
    clamps: [clamp(30, 2, 12)],
    stand: [stands(30, 2, 12)],
  },
  'open, an earlier pocket over part of it': {
    pockets: [
      { box: [14, 14, 30, 34], r: 4, depth: '6' },
      { box: [-5, 8, 40, 40], r: 4, depth: '9' },
    ],
  },
  'open, cut by a run, then wider and deeper': {
    pockets: [{ box: [-5, 12, 26, 36], r: 4, depth: '5' }],
    recut: { box: [-5, 12, 40, 44], r: 4, depth: '9' },
  },
}

describe('adaptive round workholding, and open pockets cut in part (DF933)', () => {
  it.each(Object.keys(CASES))(
    '%s',
    async (name) => {
      const c = CASES[name]!
      const now = await made(c, 'adaptive')
      const rings = await made(c, 'offset')
      const R = now.tool.diameter / 2
      expect(now.notes).toEqual([])
      expect(now.inputs.every((i) => i.strategy.clearing === 'adaptive')).toBe(true)
      // an open one is entered from outside beside the clamp, not by a helix
      if (name.startsWith('open'))
        expect(
          now.mine.passes.flatMap((p) => p.moves).some((m) => 'role' in m && m.role === 'ramp'),
        ).toBe(false)
      const [a, b] = [fieldOf(now), fieldOf(rings)]
      expect(a.worst).toBeLessThanOrEqual(1e-6)
      expect(higher(a.f, b.f)).toBeLessThanOrEqual(0.01)
      expect(higher(b.f, a.f)).toBeLessThanOrEqual(0.01)
      if (c.recut === undefined && c.pockets.length === 1)
        expect(rapidsBesideStock(now.mine, R, SIZE)).toEqual([])
      if (c.stand !== undefined)
        expect(gap(now.mine, now.tool, c.stand)).toBeGreaterThanOrEqual(MARGIN - 0.01)
      const material = rasterMaterial({
        radius: R,
        bounds: { min: [0, 0], max: SIZE },
        cell: 0.02,
      })
      const sampling = { step: 0.05, angleStep: 1 }
      for (const tp of now.before) measureEngagement(tp, material, sampling)
      const { operation, cutting, strategy } = now.inputs.at(-1)!
      const p = proveAdaptive(now.mine, {
        radius: R,
        optimalLoad: cutting.stepover,
        centre: port.offset(operation.region, R + strategy.finishAllowance).unwrap(),
        bounds: { min: [0, 0], max: SIZE },
        cell: 0.02,
        initial: material.heights(),
        sampling,
      })
      expect(p.passes.samples).toBeGreaterThan(0)
      // DF1306: with a clamp in the opening, a pass that breaks out through the stock's edge from
      // inside turns at its least radius and reads up to 6° over, at a lower feed; elsewhere 4°
      const over = name.includes('in its opening') ? 6 : 4
      expect(p.passes.max, p.explain(p.passes)).toBeLessThanOrEqual(p.limit + over)
      // and no pass goes over the force DF1090 allows
      const list = steps(now.mine)
      let force = 0
      for (const m of p.result.moves) {
        const { move } = list[m.step]!
        if (!p.isPass(m) || !('feed' in move)) continue
        force = Math.max(force, meanForce(m.maxDeg, move.feed, p.limit, cutting.feedRate))
      }
      expect(force).toBeGreaterThan(0.9)
      expect(force).toBeLessThanOrEqual(1.17)
      expect(p.passes.p99).toBeLessThanOrEqual(p.limit + 1)
      expect(p.loop.max, p.explain(p.loop)).toBeLessThanOrEqual(LOOP_MAX_DEG + 4)
      expect(p.rapidsInMaterial).toBe(0)
    },
    300_000,
  )
})
