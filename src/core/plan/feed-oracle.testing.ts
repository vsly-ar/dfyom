/**
 * Test-only: the simulator check of feed by engagement (hardening DF165, DF692): a plan's
 * operation cut move by move into the simulated truth before it; on every move fed faster than
 * its rating the chip the real engagement gives may not pass the rated one.
 * Doc: docs/architecture/feeds-speeds.md#feed-by-engagement-hardening-df165
 */
import { expect } from 'vitest'
import { fail, Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, type WorkerPort } from '../commands/jobs'
import type { Services } from '../commands/context'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { simulateStock } from '../stock/simulate-stock'
import { createToolpathCache, type ToolpathCache } from '../toolpath/cache'
import { toGeneratorInputs, toolpathTool } from '../toolpath/inputs'
import type { ArcMove, LineMove, Move, Toolpath, Vec3 } from '../toolpath/model'
import { generateRequest } from '../toolpath/request'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { toFace } from '../toolpath/simulate'
import { fromWcs } from '../toolpath/wcs'
import { arcSweep, feedLength, moveEnd } from '../toolpath/stats'
import { toolProfile } from '../toolpath/tool-profile'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { planSetup, type PlanSetup } from './plan.fixture'
import { addMachine } from './tiling-oracle.testing'
import { setupsOf, type UpstreamEntry } from './truth-before'

export const region2d = nodeRegion2d()
const ui = uiSource()

export interface Built {
  readonly s: PlanSetup
  readonly planId: string
  readonly tasks: string[]
  readonly inputs: () => readonly PlanOperationInput[]
  readonly toolpath: (i: PlanOperationInput) => Toolpath | undefined
  readonly generate: () => Promise<void>
  /** The services of the plan's document, for `exportPlan`. */
  readonly services: Pick<Services, 'workers' | 'region2d'> & { readonly toolpaths: ToolpathCache }
}

export const block = (length = '100', width = '60', thickness = '20') => ({
  name: 'Block',
  shape: 'block' as const,
  length,
  width,
  thickness,
  material: { name: 'Walnut', class: 'hardwood' as const },
})

export const rectangle = (
  cx: string,
  cy: string,
  length: string,
  width: string,
  cornerRadius = '4',
) => ({
  kind: 'rectangle',
  center: [cx, cy],
  length,
  width,
  cornerRadius,
})

export type Run = (name: string, args: object) => Promise<unknown>

export async function built(
  stock: object,
  design: (run: Run, partId: string) => Promise<void>,
  after?: (s: PlanSetup, planId: string) => Promise<void>,
  opts: {
    broken?: string
    failing?: readonly number[]
    travel?: { x: string; y: string; z: string }
  } = {},
): Promise<Built> {
  const inner = createInProcessWorkers({ region2d: () => Ok(region2d) })
  const tasks: string[] = []
  const workers: WorkerPort = {
    run(task, input, ctl) {
      tasks.push(task.name)
      if (task.name === opts.broken || opts.failing?.includes(tasks.length - 1) === true)
        return Promise.resolve(fail('internal.unexpected', 'broken', { where: 'test' }))
      return inner.run(task, input, ctl)
    },
  }
  const toolpaths = createToolpathCache()
  const s = await planSetup({ part: false, services: { region2d, toolpaths, workers }, stock })
  await design((n, a) => s.run(n, a), s.partId)
  await s.run('project.apply', {})
  const planId = await s.create({
    machineLibraryItemId:
      opts.travel === undefined ? s.machineId : await addMachine(s, opts.travel),
  })
  await after?.(s, planId)
  return {
    s,
    planId,
    tasks,
    services: { region2d, toolpaths, workers },
    inputs: () => expectOk(planOperationInputs(s.d.doc, planId, undefined, region2d)),
    toolpath: (i) => toolpaths.get(i.inputHash),
    generate: async () => {
      const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
        .value as { jobId: string }
      const got = expectOk(await s.d.job(jobId).unwrap().result) as {
        operations: { status: string }[]
      }
      if (opts.failing === undefined)
        expect(got.operations.map((o) => o.status)).not.toContain('failed')
    },
  }
}

const setupFrame = (i: PlanOperationInput) =>
  resolveSetupFrame(
    { direction: i.setup.direction, rotation: i.setup.rotation, zero: i.setup.zero },
    stockOf(i),
  )
export const stockOf = (i: PlanOperationInput) => ({
  length: i.stock.length.canonical,
  width: i.stock.width.canonical,
  thickness: i.stock.thickness.canonical,
})

export interface Cut {
  /** Its feed over the feed the same stretch has without DF165 (`base`). */
  readonly ratio: number
  readonly rated: number
}

/** The toolpath's cutting moves against `base`'s (the same geometry, not split by feed). */
export function ratios(
  tp: Toolpath,
  base: Toolpath,
  rated: (kind: string) => number | undefined,
): Map<LineMove | ArcMove, Cut> {
  const cuts = (t: Toolpath) => {
    const out: { from: Vec3; m: LineMove | ArcMove; kind: string }[] = []
    let at: Vec3 | undefined
    for (const p of t.passes)
      for (const m of p.moves) {
        if (at !== undefined && (m.kind === 'line' || m.kind === 'arc') && m.role === 'cut')
          out.push({ from: at, m, kind: p.kind })
        at = moveEnd(m)
      }
    return out
  }
  // by place, not in order: a tile's re-entry ramps along the first piece, which a raise may
  // have split, so the two toolpaths need not have the same moves there
  const b = cuts(base)
  const at = (from: Vec3, m: LineMove | ArcMove): Vec3 => {
    if (m.kind === 'line')
      return [(from[0] + m.to[0]) / 2, (from[1] + m.to[1]) / 2, (from[2] + m.to[2]) / 2]
    const c = m.center
    const a = Math.atan2(from[1] - c[1], from[0] - c[0]) + arcSweep(from, m) / 2
    const r = Math.hypot(from[0] - c[0], from[1] - c[1])
    return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), from[2]]
  }
  const holds = (from: Vec3, m: LineMove | ArcMove, q: Vec3): boolean => {
    if (Math.abs(m.to[2] - q[2]) > 1e-6 || Math.abs(from[2] - q[2]) > 1e-6) return false
    if (m.kind === 'line') {
      const L = Math.hypot(m.to[0] - from[0], m.to[1] - from[1])
      const d = (p: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1])
      return d(from) + d(m.to) - L < 1e-6
    }
    const c = m.center
    const a0 = Math.atan2(from[1] - c[1], from[0] - c[0])
    const r = Math.hypot(from[0] - c[0], from[1] - c[1])
    if (Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r) > 1e-6) return false
    const sweep = arcSweep(from, m)
    const t = (Math.atan2(q[1] - c[1], q[0] - c[0]) - a0) / sweep
    const turn = Math.abs((2 * Math.PI) / sweep)
    return ((t % turn) + turn) % turn <= 1 + 1e-6
  }
  const out = new Map<LineMove | ArcMove, Cut>()
  for (const c of cuts(tp)) {
    const r = rated(c.kind)
    if (r === undefined || feedLength(c.from, c.m) < 1e-6) continue
    const q = at(c.from, c.m)
    const feeds = b.flatMap((x) =>
      x.kind === c.kind && x.m.kind === c.m.kind && holds(x.from, x.m, q) ? [x.m.feed] : [],
    )
    expect(feeds.length, `no unrated move at ${q.join(',')}`).toBeGreaterThan(0)
    out.set(c.m, { ratio: c.m.feed / Math.min(...feeds), rated: r })
  }
  return out
}

/**
 * The oracle: the operation cut move by move into the simulated truth before it (0.1 mm rays, no
 * margins); along every raised move the engagement read on that truth, one cell lower than it
 * reads, may not need a lower feed than the move has. Returns the raised length (mm) and the
 * places that break it.
 */
export function overfed(
  input: PlanOperationInput,
  before: readonly UpstreamEntry[],
  cuts: Map<LineMove | ArcMove, Cut>,
  tp: Toolpath,
): { raised: number; worst: number; broken: string[] } {
  const stock = stockOf(input)
  const { sweep: face, turn } = setupFrame(input)
  const local = (m: Move): Move =>
    turn === undefined ? m : toFace([m], (q) => fromWcs(q, turn))[0]!
  const tool = toolpathTool(input.tool, input.toolSnapshotId)
  const R = tool.diameter / 2
  const cell = 0.1
  const { model } = expectOk(simulateStock({ stock, cell, setups: setupsOf(before) }))
  model.use(input.setup.direction)
  const material = (x: number, y: number, z: number): boolean => {
    const p = [0, 1, 2].map(
      (a) => face.origin[a]! + x * face.u[a]! + y * face.v[a]! + z * face.n[a]!,
    )
    const ivs = model.intervals('z', Math.floor(p[0]! / cell), Math.floor(p[1]! / cell))
    // some material above the tip's plane, seen along the tool axis
    return ivs.some(([lo, hi]) => (face.n[2] > 0 ? hi > p[2]! + 0.02 : lo < p[2]! - 0.02))
  }
  const probe = R + cell
  /** The engagement (degrees) at p heading along d, the wall read one cell farther off. */
  const engaged = (p: Vec3, d: readonly [number, number]): number => {
    for (let a = 0; a <= 90; a++)
      for (const s of a === 0 ? [0] : [-a, a]) {
        const c = Math.cos((s * Math.PI) / 180)
        const n = Math.sin((s * Math.PI) / 180)
        if (
          !material(
            p[0] + probe * (d[0] * c - d[1] * n),
            p[1] + probe * (d[0] * n + d[1] * c),
            p[2],
          )
        )
          continue
        const w = probe * Math.sin((a * Math.PI) / 180) + cell
        return a === 0 ? 90 : w >= R ? 0 : 90 - (Math.asin(w / R) * 180) / Math.PI
      }
    return 0
  }
  let at: Vec3 | undefined
  let raised = 0
  let worst = 0
  const broken: string[] = []
  const rad = Math.PI / 180
  for (const p of tp.passes)
    for (const wcsMove of p.moves) {
      const m = local(wcsMove)
      const cut = cuts.get(wcsMove as LineMove)
      if (
        cut !== undefined &&
        cut.ratio > 1 + 1e-9 &&
        at !== undefined &&
        (m.kind === 'line' || m.kind === 'arc')
      ) {
        const from = at
        const L = feedLength(from, m)
        raised += L
        const n = Math.max(2, Math.ceil(L / 0.5))
        for (let k = 0; k <= n; k++) {
          const t = k / n
          let q: Vec3
          let d: [number, number]
          if (m.kind === 'line') {
            const dx = m.to[0] - from[0]
            const dy = m.to[1] - from[1]
            q = [from[0] + dx * t, from[1] + dy * t, from[2]]
            d = [dx / L, dy / L]
          } else {
            const c = m.center
            const sweep = arcSweep(from, m)
            const a = Math.atan2(from[1] - c[1], from[0] - c[0]) + sweep * t
            const r = Math.hypot(from[0] - c[0], from[1] - c[1])
            q = [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), from[2]]
            const s = Math.sign(sweep)
            d = [-Math.sin(a) * s, Math.cos(a) * s]
          }
          const chip = (cut.ratio * Math.sin(engaged(q, d) * rad)) / Math.sin(cut.rated * rad)
          worst = Math.max(worst, chip)
          if (chip > 1 + 1e-6)
            broken.push(`${q.map((v) => v.toFixed(2)).join(',')} ×${chip.toFixed(2)}`)
        }
      }
      if (at !== undefined) expectOk(model.sweep(face, toolProfile(tool), at, [m]))
      at = moveEnd(m)
    }
  return { raised, worst, broken }
}

/** The request of an input, its rated engagement, and its toolpath without any rating. */
export function unrated(input: PlanOperationInput) {
  const request = expectOk(toGeneratorInputs(input, region2d))
  type Parts = readonly { cutting: { engagementFeed?: { rated: number } | undefined } }[]
  const strip = (r: { inputs: Parts }) => ({
    ...r,
    inputs: r.inputs.map((i) => ({ ...i, cutting: { ...i.cutting, engagementFeed: undefined } })),
  })
  const singles = (request.kind === 'group' ? request.parts : [request]) as unknown as {
    inputs: Parts
  }[]
  const rated = singles[0]!.inputs[0]!.cutting.engagementFeed?.rated
  expect(rated).toBeDefined()
  const off =
    request.kind === 'group' ? { ...request, parts: singles.map(strip) } : strip(request as never)
  return {
    request,
    base: expectOk(generateRequest(off as never, undefined, () => Ok(region2d))),
    ratedOf: (kind: string) => (kind === 'finish' ? undefined : rated),
  }
}
