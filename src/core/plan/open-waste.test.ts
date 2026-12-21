// @module-tag heavy
// SE-e: a pocket's offset rings enter from the air where the waste at its part frame leads there
// (PF7's pad past the stock's edge, DF1066), and the rest of a partly cleared pocket enters from
// what the earlier cut beside it cleared (the stock before the operation confirms it). Proven on
// height fields against the same pocket as before: the part is cut the same, the waste only in
// the pad's slot and never below the pocket's floor, no rapid meets the material, no entry comes
// down in the metal. Where neither holds the toolpath is as before.
// Spec: docs/plans/proposal-side-entry.md#se-e-implementation-notes
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { createToolpathCache } from '../toolpath/cache'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { CuttingParams, Toolpath, ToolpathTool } from '../toolpath/model'
import type { RegionPocketInput } from '../toolpath/region-pocket'
import { generateRequest, type GeneratorRequest } from '../toolpath/request'
import { rapidsBesideStock } from '../toolpath/testing/beside-stock-oracle'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { Field, port } from './passes/slope.fixture'
import { opsOf, planSetup } from './plan.fixture'

/** The 40_clamp's Ø 6.22 one-flute in 6063: its pocket's offset values (as open-edge.test.ts). */
const OFFSET: CuttingParams = {
  spindleSpeed: 15598.2,
  feedRate: 435.81,
  plungeRate: 108.95,
  stepdown: 0.3732,
  stepover: 2.488,
  finishFeedRate: 843.05,
}
const SIZE: [number, number] = [100, 60]
/** PF7's test pocket: 16 × 20 r 4 on the frame's left side (part frame coordinates). */
const PF7 = { kind: 'rectangle', center: ['8', '20'], length: '16', width: '20', cornerRadius: '4' }
/** The frame's size. */
const FRAME: [number, number] = [60, 40]

type Made = {
  request: GeneratorRequest
  inputs: RegionPocketInput[]
  tp: Toolpath
  tool: ToolpathTool
}

/** The framed pocket's plan input (100 × 60 block, Ø 6 flat, offset clearing). */
async function framedInput(at: [string, string], clearing: 'offset' | 'adaptive' = 'offset') {
  const s = await planSetup({ part: false })
  await s.run('design.part.update', {
    partId: s.partId,
    frame: { size: FRAME.map(String), at },
  })
  await s.run('design.pocket.add', { partId: s.partId, shape: PF7, depth: '6' })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const pocket = opsOf(s.plan(planId)).find((x) => x.designOperationIds.includes('pocket1'))!
  await s.run('plan.operation.update', {
    planId,
    planOperationId: pocket.id,
    passes: [{ id: `${pocket.id}.clear`, params: { clearing } }],
  })
  return expectOk(planOperationInputs(s.d.doc, planId, [pocket.id], port))[0]!
}

/** The toolpath now, or as before SE-e (`old`: SE-d's tiled bypass), at the clamp's values. */
function generate(input: Awaited<ReturnType<typeof framedInput>>, old: boolean): Made {
  const request = expectOk(toGeneratorInputs(old ? { ...input, tiled: true } : input, port))
  const inputs = (request as { readonly inputs: readonly RegionPocketInput[] }).inputs.map((i) =>
    i.strategy.clearing === 'adaptive' ? i : { ...i, cutting: OFFSET },
  )
  const tp = expectOk(
    generateRequest({ ...request, inputs } as GeneratorRequest, undefined, () => Ok(port)),
  )
  return { request, inputs, tp, tool: inputs[0]!.tool }
}

/** The roughing's ways down (plunges and ramps). */
const downs = (tp: Toolpath) =>
  tp.passes
    .filter((p) => p.kind === 'rough')
    .flatMap((p) => p.moves)
    .flatMap((m) =>
      m.kind !== 'drill' && m.kind !== 'rapid' && (m.role === 'plunge' || m.role === 'ramp')
        ? [m]
        : [],
    )

describe('rings open into the waste at a part frame (SE-e, DF1066)', () => {
  it('the frame near the stock edge: each leaf entered from the air through the pad, the part as before', async () => {
    const at: [number, number] = [2, 10]
    const input = await framedInput(['2', '10'])
    const [now, old] = [generate(input, false), generate(input, true)]
    expect(now.inputs.map((i) => i.operation.fromEdge)).toEqual([true])
    const R = now.tool.diameter / 2
    const [a, b] = [new Field(0.1, SIZE), new Field(0.1, SIZE)]
    // no rapid meets the material
    expect(a.sweep(now.tp, now.tool)).toBeLessThanOrEqual(1e-6)
    b.sweep(old.tp, old.tool)
    const inFrame = (u: number, v: number) =>
      u > at[0] && u < at[0] + FRAME[0] && v > at[1] && v < at[1] + FRAME[1]
    for (let j = 0; j < a.n[1]; j++)
      for (let i = 0; i < a.n[0]; i++) {
        const u = (i + 0.5) * a.cell
        const v = (j + 0.5) * a.cell
        const [za, zb] = [a.at(u, v), b.at(u, v)]
        // nothing stands that was cut before
        expect(za - zb).toBeLessThanOrEqual(0.01)
        // the part is cut as before; the waste no deeper than the pocket's floor
        if (inFrame(u, v)) expect(zb - za).toBeLessThanOrEqual(0.01)
        else expect(za).toBeGreaterThanOrEqual(-6 - 0.01)
      }
    expect(rapidsBesideStock(now.tp, R, SIZE)).toEqual([])
    // before: a helix, then ramps inside, every level in the metal; now every way down is a
    // plunge with its disc past the stock's edge
    expect(downs(old.tp).length).toBeGreaterThan(10)
    const d = downs(now.tp)
    expect(d.length).toBeGreaterThanOrEqual(16)
    for (const m of d) {
      expect(m.role).toBe('plunge')
      expect(m.to[0] + R).toBeLessThan(0)
    }
    // planner model of the 3020 (150/150/100 mm/s², 3000 mm/min, 35 blocks): 350.6 s → 367.1 s
    expect(now.tp.stats.estimatedSeconds).toBeLessThan(1.08 * old.tp.stats.estimatedSeconds)
  }, 120_000)

  it.each([
    ['far from the stock edge (offset): the waste is metal, the leaf keeps its entry', 'offset'],
    ['adaptive with room: PF7 as before', 'adaptive'],
  ] as const)(
    '%s',
    async (_name, clearing) => {
      const input = await framedInput(['20', '10'], clearing)
      const [now, old] = [generate(input, false), generate(input, true)]
      expect(now.inputs[0]!.operation.fromEdge).toBe(true)
      expect(now.tp).toEqual(old.tp)
    },
    120_000,
  )
})

describe('the rest beside an earlier cut (SE-e)', () => {
  /**
   * A 20 × 16 pocket 8 deep, then a 20 × 10 one 4 deep whose left end lies in it: the second's
   * rest is one piece beside the first.
   */
  async function besidePlan() {
    const svc = {
      region2d: port,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
    }
    const s = await planSetup({ part: false, services: svc })
    const deep = {
      kind: 'rectangle',
      center: ['40', '30'],
      length: '20',
      width: '16',
      cornerRadius: '4',
    }
    const beside = {
      kind: 'rectangle',
      center: ['56', '30'],
      length: '20',
      width: '10',
      cornerRadius: '3',
    }
    await s.run('design.pocket.add', { partId: s.partId, shape: deep, depth: '8' })
    await s.run('design.pocket.add', { partId: s.partId, shape: beside, depth: '4' })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const ops = opsOf(s.plan(planId))
    const first = ops.find((x) => x.designOperationIds.includes('pocket1'))!
    const second = ops.find((x) => x.designOperationIds.includes('pocket2'))!
    const ui = uiSource()
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
    const tpOf = (id: string) =>
      (s.query('plan.toolpath.get', { planId, planOperationId: id }) as { toolpath: Toolpath })
        .toolpath
    const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
    const tool = (id: string): ToolpathTool => {
      const t = loaded.tools.get(tpOf(id).tool)!
      return {
        type: 'flatEndMill',
        diameter: t.diameter.canonical,
        cornerRadius: 0,
      } as ToolpathTool
    }
    const input = expectOk(planOperationInputs(s.d.doc, planId, [second.id], port))[0]!
    // as before: the request without the stock read (nothing confirmed beside it)
    const old = expectOk(
      generateRequest(expectOk(toGeneratorInputs(input, port)), undefined, () => Ok(port)),
    )
    return { first: tpOf(first.id), now: tpOf(second.id), old, tool: tool(second.id), input }
  }

  it('enters every level from the deeper pocket, the stock cut as before', async () => {
    const r = await besidePlan()
    // the rest is marked to enter beside the earlier cut
    const req = expectOk(toGeneratorInputs(r.input, port))
    const ins = (req as { inputs: readonly RegionPocketInput[] }).inputs
    expect(ins.some((i) => i.operation.beside !== undefined)).toBe(true)
    const R = r.tool.diameter / 2
    const [a, b] = [new Field(0.1, SIZE), new Field(0.1, SIZE)]
    expect(a.sweep(r.first, r.tool)).toBeLessThanOrEqual(1e-6)
    b.sweep(r.first, r.tool)
    const after = new Field(0.1, SIZE)
    after.sweep(r.first, r.tool)
    // every way down of the rest comes down where the first pocket cleared below it
    const d = downs(r.now)
    expect(d.length).toBeGreaterThan(0)
    for (const m of d) {
      expect(m.role).toBe('plunge')
      for (let k = 0; k < 32; k++) {
        const t = (k / 32) * 2 * Math.PI
        const u = m.to[0] + (R - 0.05) * Math.cos(t)
        const v = m.to[1] + (R - 0.05) * Math.sin(t)
        expect(after.at(u, v)).toBeLessThanOrEqual(m.to[2] + 0.01)
      }
    }
    // before: entered in the metal
    expect(downs(r.old).some((m) => m.role !== 'plunge')).toBe(true)
    // no rapid meets the material; the same stock after both
    expect(a.sweep(r.now, r.tool)).toBeLessThanOrEqual(1e-6)
    b.sweep(r.old, r.tool)
    for (let k = 0; k < a.z.length; k++)
      expect(Math.abs(a.z[k]! - b.z[k]!)).toBeLessThanOrEqual(0.01)
  }, 300_000)
})
