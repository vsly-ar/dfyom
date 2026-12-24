// @module-tag heavy
// Plan simulation (v0.7 PW10, docs/plans/proposal-plan-workbench.md#implementation-pw10): the
// job of a scope (every pass before it as the start stock, its own segments timed by the
// planner) and the column map swept along it, against the offline cut map (`simulateHeightmap`,
// the sweep oracle): forward, back, to a time; the frames of a bottom and a turned setup.
import { MOVE_ROLES } from '../../toolpath/model'
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { exportPlan } from '../../post/plan-export'
import { createToolpathCache } from '../../toolpath/cache'
import { simulateHeightmap } from '../../toolpath/simulate'
import type { AsCutStamp, CutToolpathEntry } from '../in-process-stock'
import { loadMachiningPlan } from '../plan'
import { markPlan } from '../laser-marks.fixture'
import { planSetup } from '../plan.fixture'
import { PlanSimulation, segmentAt, tipAt } from './engine'
import {
  planSimInput,
  setupFrames,
  simToolChanges,
  type PlanSimJob,
  type PlanSimOptions,
  type PlanSimScope,
} from './job'

const region2d = nodeRegion2d()

const services = new WeakMap<object, object>()
const svc = (s: object) => services.get(s)!

async function pocketPlan() {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({
    part: false,
    services: svc,
    stock: {
      name: 'Block',
      shape: 'block' as const,
      length: '80',
      width: '50',
      thickness: '12',
      material: { name: 'Walnut', class: 'hardwood' as const },
    },
  })
  await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'facing1.floor',
    shape: {
      kind: 'rectangle',
      center: ['40', '25'],
      length: '40',
      width: '30',
      cornerRadius: '3',
    },
    depth: '6',
  })
  await s.run('project.apply', {})
  services.set(s, svc)
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  // every toolpath generated
  expectOk(await exportPlan(s.d.doc, planId, svc as never))
  const toolpathOf = (planOperationId: string) =>
    s.query('plan.toolpath.get', { planId, planOperationId }) as CutToolpathEntry
  const dto = () => s.plan(planId)
  const loaded = () => expectOk(loadMachiningPlan(dto(), 'mm', 'test'))
  const job = (scope: PlanSimScope, opts?: PlanSimOptions): PlanSimJob => {
    const input = planSimInput(loaded(), dto(), scope, toolpathOf, opts)
    if (input.kind !== 'ready') throw new Error(`not ready: ${JSON.stringify(input)}`)
    return input.job
  }
  const ops = dto().setups[0]!.operations
  return { s, planId, toolpathOf, dto, loaded, job, facing: ops[0]!.id, pocket: ops[1]!.id }
}

/** The +z cut map of `toolpaths` (the setup's), as column tops at `cell`. */
function oracleTops(
  job: PlanSimJob,
  ids: readonly string[],
  toolpathOf: (id: string) => CutToolpathEntry,
  tools: PlanSimJob['tools'],
) {
  const maps = expectOk(
    simulateHeightmap({
      stock: job.stock,
      cell: job.cell,
      setups: [
        {
          direction: '+z',
          rotation: 0,
          toolpaths: ids.map((id, i) => ({ tool: tools[i]!, toolpath: toolpathOf(id).toolpath! })),
        },
      ],
    }),
  )
  return maps[0]!.h.map((h) => job.stock.thickness + h)
}

describe('Plan simulation (PW10): the job', () => {
  it('starts from every pass before the scope and times the scope with the planner', async () => {
    const { job, facing, pocket, toolpathOf } = await pocketPlan()
    const whole = job({ kind: 'operation', planOperationId: facing })
    // the first operation: raw stock, its own segments only
    expect(whole.start).toBeUndefined()
    expect(whole.units.every((u) => u.inScope && u.planOperationId === facing)).toBe(true)
    // the pocket: the facing is its start stock
    const p = job({ kind: 'operation', planOperationId: pocket })
    expect(p.start?.setups).toHaveLength(1)
    expect(p.start?.setups[0]!.toolpaths.map((t) => t.toolpath.planOperationId)).toEqual([facing])
    expect(p.units.map((u) => u.planOperationId).every((id) => id === pocket)).toBe(true)
    // the planner's time: within a few percent of the toolpath's own estimate
    const est = toolpathOf(pocket).toolpath!.stats.estimatedSeconds
    expect(p.duration).toBeGreaterThan(est * 0.95)
    expect(p.duration).toBeLessThan(est * 1.05)
    expect(p.ends.at(-1)).toBeCloseTo(p.duration, 6)
    // ends never go back; units tile the timeline
    for (let k = 1; k < p.ends.length; k++)
      expect(p.ends[k]!).toBeGreaterThanOrEqual(p.ends[k - 1]!)
    expect(p.units[0]!.start).toBe(0)
    expect(p.units.at(-1)!.end).toBeCloseTo(p.duration, 6)
    expect(p.fromBelow).toBe(false)
    expect(p.cell).toBe(0.25)
    // SV4: per segment its move's role, as the line map codes it (a rapid's is a rapid role)
    expect(p.role).toHaveLength(p.ends.length)
    for (let k = 0; k < p.role.length; k++) {
      expect(p.role[k]!).toBeGreaterThan(0)
      if (p.rapid[k] === 1)
        expect(['approach', 'retract', 'traverse', 'drill']).toContain(MOVE_ROLES[p.role[k]! - 1])
    }
    // the same toolpaths: the same key
    expect(job({ kind: 'operation', planOperationId: pocket }).key).toBe(p.key)
    expect(whole.key).not.toBe(p.key)
  }, 120_000)

  it('scopes one pass: the passes before it are the start stock', async () => {
    const { job, dto, pocket } = await pocketPlan()
    const passes = dto().setups[0]!.passes.filter((p) => p.targets.some((t) => t.op === pocket))
    expect(passes.map((p) => p.type)).toEqual(['clear', 'walls'])
    const last = passes.at(-1)!
    const one = job({ kind: 'pass', passId: last.id })
    expect(one.units.every((u) => u.passId === last.id)).toBe(true)
    {
      // the pocket's earlier passes are in the start stock
      const ids = one.start!.setups[0]!.toolpaths.map((t) => t.toolpath.planOperationId)
      expect(ids).toContain(pocket)
    }
  }, 120_000)

  it('SV5: Raw starts from the blank: no start stock, no as-cut stamps; its own key', async () => {
    const { job, pocket, facing } = await pocketPlan()
    const scope = { kind: 'operation', planOperationId: pocket } as const
    // a recut unit's as-cut stamp: the whole face lowered by 1 mm (C4)
    const stamp: AsCutStamp = { unit: 'x', direction: '+z', region: 'face', floor: -1, on: 0 }
    const soFar = job(scope, { stamps: [stamp] })
    expect(soFar.start?.setups[0]!.toolpaths.map((t) => t.toolpath.planOperationId)).toEqual([
      facing,
    ])
    expect(soFar.stamps).toHaveLength(1)
    const raw = job(scope, { stamps: [stamp], raw: true })
    expect(raw.start).toBeUndefined()
    expect(raw.stamps).toEqual([])
    expect(raw.sides).toBe(false)
    // the same segments and clock, laid on another stock
    expect(raw.segments).toEqual(soFar.segments)
    expect(raw.duration).toBe(soFar.duration)
    expect(raw.key).not.toBe(soFar.key)
    expect(job(scope, { raw: true }).key).toBe(job(scope, { raw: true }).key)
  }, 120_000)

  it('waits for a missing toolpath, is empty for an unknown pass', async () => {
    const { loaded, dto, pocket, toolpathOf } = await pocketPlan()
    const without = (id: string) => (id === pocket ? undefined : toolpathOf(id))
    expect(
      planSimInput(loaded(), dto(), { kind: 'operation', planOperationId: pocket }, without),
    ).toEqual({ kind: 'waiting', missing: [pocket] })
    expect(planSimInput(loaded(), dto(), { kind: 'pass', passId: 'nope' }, toolpathOf)).toEqual({
      kind: 'empty',
    })
  }, 120_000)
})

describe('Plan simulation (DF1366): a setup of laser marks only', () => {
  it('plays with no tool in the spindle and cuts nothing, below the surface too', async () => {
    const services = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const p = await markPlan({
      services,
      // the second pass focuses 0.5 mm below the surface
      params: { laserPreset: 'Marks', passes: '2', zStepPerPass: '0.5' },
    })
    expectOk(await exportPlan(p.s.d.doc, p.planId, services as never))
    const toolpathOf = (planOperationId: string) =>
      p.s.query('plan.toolpath.get', { planId: p.planId, planOperationId }) as CutToolpathEntry
    const input = (scope: PlanSimScope) =>
      planSimInput(expectOk(loadMachiningPlan(p.plan(), 'mm', 'test')), p.plan(), scope, toolpathOf)
    const whole = input({ kind: 'setup', setupId: p.topId })
    if (whole.kind !== 'ready') throw new Error(JSON.stringify(whole))
    const { job } = whole
    expect(new Set(job.units.map((u) => u.planOperationId))).toEqual(
      new Set([p.op['mark1'], p.op['mark2']]),
    )
    expect(new Set(job.units.map((u) => u.toolId))).toEqual(new Set(['']))
    expect(simToolChanges(job.units)).toEqual([])
    expect(job.duration).toBeGreaterThan(10)
    const zs = job.segments.filter((_, i) => i % 6 === 5)
    expect(Math.min(...zs)).toBeCloseTo(job.stock.thickness - 0.5, 6)
    const sim = expectOk(PlanSimulation.create(job, 1))
    const raw = expectOk(PlanSimulation.create(job, 1)).tiles(true)
    sim.advance(job.duration)
    expect(sim.tiles(true)).toEqual(raw)
    // a mark after another one: nothing in the start stock either
    const second = input({ kind: 'operation', planOperationId: p.op['mark2']! })
    if (second.kind !== 'ready') throw new Error(JSON.stringify(second))
    expect(second.job.start?.setups.flatMap((x) => x.toolpaths)).toEqual([])
  })
})

describe('Plan simulation (SV2): the Setup scope and its tool changes', () => {
  it('plays every unit of a two-tool setup and marks the change', async () => {
    const t = await pocketPlan()
    const { s, planId, facing, pocket } = t
    // the facing with the Ø 6, the pocket with the Ø 4: one change between them
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: facing,
      toolLibraryItemId: s.tools.flat6,
    })
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: pocket,
      toolLibraryItemId: s.tools.flat4,
    })
    expectOk(await exportPlan(s.d.doc, planId, svc(s) as never))
    const setupId = t.dto().setups[0]!.id
    const whole = t.job({ kind: 'setup', setupId })
    // every unit, in machining order, raw stock at the start
    expect(whole.start).toBeUndefined()
    expect(whole.units.every((u) => u.inScope && u.setupId === setupId)).toBe(true)
    const ops = whole.units.map((u) => u.planOperationId)
    expect(ops[0]).toBe(facing)
    expect(ops.at(-1)).toBe(pocket)
    // T1 the facing's tool, T2 the pocket's (the export's numbers)
    expect(
      new Set(whole.units.filter((u) => u.planOperationId === facing).map((u) => u.toolNumber)),
    ).toEqual(new Set([1]))
    expect(
      new Set(whole.units.filter((u) => u.planOperationId === pocket).map((u) => u.toolNumber)),
    ).toEqual(new Set([2]))
    // one change, where the pocket's first unit starts
    const changes = simToolChanges(whole.units)
    expect(changes).toHaveLength(1)
    const first = whole.units.findIndex((u) => u.planOperationId === pocket)
    expect(changes[0]).toMatchObject({ unit: first, toolNumber: 2, at: whole.units[first]!.start })
    expect(changes[0]!.at).toBeGreaterThan(0)
    expect(changes[0]!.at).toBeLessThan(whole.duration)
    // the setup's time is its operations' times
    const op = (id: string) => t.job({ kind: 'operation', planOperationId: id }).duration
    expect(whole.duration).toBeCloseTo(op(facing) + op(pocket), 3)
    expect(whole.key).not.toBe(t.job({ kind: 'operation', planOperationId: facing }).key)
    // one operation: no change inside it
    expect(simToolChanges(t.job({ kind: 'operation', planOperationId: pocket }).units)).toEqual([])
    expect(
      planSimInput(t.loaded(), t.dto(), { kind: 'setup', setupId: 'nope' }, t.toolpathOf),
    ).toEqual({ kind: 'empty' })
  }, 120_000)
})

describe('Plan simulation (PW10): the sweep', () => {
  it('matches the offline cut map at the end (the sweep oracle)', async () => {
    const { job, facing, pocket, toolpathOf } = await pocketPlan()
    const p = job({ kind: 'operation', planOperationId: pocket })
    const sim = expectOk(PlanSimulation.create(p, 1))
    // at the start: the faced stock
    const k = (x: number, y: number) => Math.floor(y / p.cell) * sim.map.nu + Math.floor(x / p.cell)
    expect(sim.map.top[k(40, 25)]).toBeCloseTo(11.5, 2)
    expect(sim.advance(p.duration)).toBe(true)
    expect(sim.time).toBe(p.duration)
    expect(sim.map.top[k(40, 25)]).toBeCloseTo(5.5, 2) // the pocket's floor
    expect(sim.map.top[k(5, 5)]).toBeCloseTo(11.5, 2) // the faced top
    // the oracle: the facing and the pocket swept offline on the same grid
    const tools = [
      ...new Set([...(p.start?.setups[0]!.toolpaths.map((t) => t.tool) ?? []), ...p.tools]),
    ]
    const toolOf = (id: string) =>
      tools.find((t) => t.id === toolpathOf(id).toolpath!.tool) ?? tools[0]!
    const oracle = oracleTops(p, [facing, pocket], toolpathOf, [toolOf(facing), toolOf(pocket)])
    let off = 0
    let worst = 0
    for (let c = 0; c < oracle.length; c++) {
      const d = Math.abs(oracle[c]! - sim.map.top[c]!)
      if (d > 0.05) off++
      worst = Math.max(worst, d)
    }
    // the chords and the arcs differ along the walls by a cell at most
    expect(off / oracle.length).toBeLessThan(0.01)
    expect(worst).toBeLessThan(0.5)
  }, 120_000)

  it('goes back by laying the start stock again, and to any time', async () => {
    const { job, pocket } = await pocketPlan()
    const p = job({ kind: 'operation', planOperationId: pocket })
    const half = p.duration / 2
    const fresh = expectOk(PlanSimulation.create(p, 1))
    fresh.advance(half)
    const back = expectOk(PlanSimulation.create(p, 2))
    back.advance(p.duration)
    back.advance(half)
    expect(back.time).toBe(half)
    expect(Array.from(back.map.top)).toEqual(Array.from(fresh.map.top))
    // in steps: the same as at once
    const steps = expectOk(PlanSimulation.create(p, 3))
    for (let t = 0; t <= half; t += half / 7) steps.advance(t)
    steps.advance(half)
    let off = 0
    for (let c = 0; c < fresh.map.top.length; c++)
      if (Math.abs(fresh.map.top[c]! - steps.map.top[c]!) > 1e-4) off++
    expect(off).toBe(0)
    // a deadline stops it early; it goes on from there
    const slow = expectOk(PlanSimulation.create(p, 4))
    expect(slow.advance(p.duration, () => true)).toBe(false)
    expect(slow.time).toBeLessThan(p.duration)
    while (!slow.advance(p.duration, () => false));
    expect(slow.time).toBe(p.duration)
  }, 120_000)

  it('sends Run tile messages: all at first, then only the changed tiles', async () => {
    const { job, pocket } = await pocketPlan()
    const p = job({ kind: 'operation', planOperationId: pocket })
    const sim = expectOk(PlanSimulation.create(p, 7))
    const all = sim.tiles(true)!
    expect(all.full).toBe(true)
    expect(all.tiles).toHaveLength(sim.map.tilesU * sim.map.tilesV)
    expect(all.header).toMatchObject({ id: 7, cell: p.cell, fromBelow: false })
    expect(sim.tiles()).toBeUndefined()
    sim.advance(p.duration / 3)
    const some = sim.tiles()!
    expect(some.full).toBe(false)
    expect(some.tiles.length).toBeGreaterThan(0)
  }, 120_000)

  it('places the tool tip along the segments', async () => {
    const { job, pocket } = await pocketPlan()
    const p = job({ kind: 'operation', planOperationId: pocket })
    expect(segmentAt(p.ends, 0)).toBe(segmentAt(p.ends, 0))
    const end = tipAt(p, p.duration)!
    const s = p.segments
    const n = p.ends.length
    expect(end.at).toEqual([s[6 * n - 3], s[6 * n - 2], s[6 * n - 1]])
    expect(end.tool).toBeGreaterThan(0)
  }, 120_000)
})

describe('Plan simulation (PW10): the frames', () => {
  const stock = { length: 80, width: 50, thickness: 12 }
  const apply = (pose: readonly number[], s: readonly number[]) =>
    [0, 1, 2].map(
      (i) =>
        pose[4 * i]! * s[0]! +
        pose[4 * i + 1]! * s[1]! +
        pose[4 * i + 2]! * s[2]! +
        pose[4 * i + 3]!,
    )

  it('turns WCS tips into the stock frame and back (top, bottom, turned, moved zero)', () => {
    for (const direction of ['+z', '-z'] as const)
      for (const rotation of [0, 90, 180, 270] as const) {
        const f = setupFrames(direction, rotation, stock, [7, 3])!
        for (const p of [
          [0, 0, 0],
          [12.5, -4, -3],
          [30, 20, 5],
        ] as const) {
          const s = f.toStock(p)
          const back = apply(f.pose, s)
          back.forEach((v, i) => expect(v).toBeCloseTo(p[i]!, 9))
        }
      }
    // the top setup's Z0 is the stock's top; the bottom's is its bottom, cutting upwards
    expect(setupFrames('+z', 0, stock, [0, 0])!.toStock([1, 2, -3])).toEqual([1, 2, 9])
    expect(setupFrames('-z', 0, stock, [0, 0])!.toStock([1, 2, -3])).toEqual([1, 48, 3])
    expect(setupFrames('+x', 0, stock, [0, 0])).toBeUndefined()
  })
})
