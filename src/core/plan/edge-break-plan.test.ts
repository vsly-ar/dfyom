// An edge break through the plan (EB1, EB2): its owned chamfers share one plan operation ("Top
// chamfers · 2 edges": one tool, one pass list) whose moves are the separate chamfers' moves, and
// its rough pass (DF601) roughs its chamfers together.
// Spec: docs/plans/proposal-edge-finishes.md#plan-passes
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { planOpLabel } from './labels'
import { machiningDTO } from './passes/roughing'
import { addRoughPass, opsOf, planSetup, type PlanSetup } from './plan.fixture'

const ui = uiSource()
const region2d = nodeRegion2d()

const chamferMill = {
  name: 'Chamfer 12',
  type: 'chamferMill' as const,
  diameter: len('12'),
  angle: deg('90'),
  fluteLength: len('8'),
  overallLength: len('50'),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets: [],
}

/** A circle and a rectangle pocket from the stock top. */
async function setup(): Promise<PlanSetup> {
  const s = await planSetup({
    part: false,
    // loop chamfers offset their outlines (E1)
    services: {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    },
  })
  await s.run('library.tool.add', { values: libraryInput(chamferMill) })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'circle', center: ['20', '20'], diameter: '10' },
    depth: '3',
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['60', '30'], length: '20', width: '12' },
    depth: '4',
  })
  return s
}

/** Each design chamfer's plan operation and generated toolpath; the plan's errors. */
async function cut(s: PlanSetup, designIds: readonly string[]) {
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const ops = designIds.map((design) =>
    opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes(design))!,
  )
  const { jobId } = expectOk(
    await s.d.dispatch(
      'plan.toolpath.generate',
      { planId, planOperationIds: opsOf(s.plan(planId)).map((o) => o.id) },
      ui,
    ),
  ).value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const out = ops.map((op) => {
    const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId: op.id }) as {
      toolpath: Toolpath
    }
    return { op, toolpath }
  })
  const mine = new Set(out.map((o) => o.op.id))
  const errors = (
    s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
  ).warnings.filter((w) => w.severity === 'error' && mine.has(w.planOperationId ?? ''))
  return { ops: out, errors, planId }
}

describe('an edge break in a plan (EB1, EB2)', () => {
  it('one plan operation for its edges, cutting what separate chamfers cut', async () => {
    const broken = await setup()
    await broken.run('design.edgeBreak.add', {
      partId: broken.partId,
      name: 'Top chamfers',
      width: '1',
      targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'pocket2' }],
    })
    const a = await cut(broken, ['edgeBreak1_edge1', 'edgeBreak1_edge2'])
    expect(a.errors).toEqual([])
    // EB-F: one plan operation, one tool, its label naming the edge break
    expect(a.ops[0]!.op.id).toBe(a.ops[1]!.op.id)
    const group = a.ops[0]!.op
    expect(group.designOperationIds).toEqual(['edgeBreak1_edge1', 'edgeBreak1_edge2'])
    expect(group.tool).toBeDefined()
    const plan = broken.plan(a.planId)
    expect(planOpLabel(plan.design.part, group)).toBe('Top chamfers · 2 edges')

    const separate = await setup()
    for (const edgeOf of ['pocket1', 'pocket2'])
      await separate.run('design.chamfer.add', { partId: separate.partId, edgeOf, width: '1' })
    const b = await cut(separate, ['chamfer1', 'chamfer2'])
    expect(b.errors).toEqual([])
    expect(b.ops[0]!.op.id).not.toBe(b.ops[1]!.op.id)
    expect(b.ops[0]!.op.tool).toBe(group.tool)

    // the group's moves are the separate chamfers' moves, edge after edge (here the design order
    // is the shortest travel too, EB3)
    const moves = (passes: Toolpath['passes']) =>
      passes.map((p) => ({ ...p, operationId: undefined }))
    expect(a.ops[0]!.toolpath.passes.length).toBeGreaterThan(0)
    expect(moves(a.ops[0]!.toolpath.passes)).toEqual(moves(b.ops.flatMap((o) => o.toolpath.passes)))
    // each pass still names its own chamfer (position comments, findings)
    expect(new Set(a.ops[0]!.toolpath.passes.map((p) => p.operationId))).toEqual(
      new Set(['edgeBreak1_edge1', 'edgeBreak1_edge2']),
    )
  })

  it('EB3: cuts its edges in shortest-travel order, not design order', async () => {
    const s = await setup()
    // a third pocket between the two, added last: design order 1 (20,20), 2 (60,30), 3 (40,25)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['40', '25'], diameter: '8' },
      depth: '3',
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'pocket2' }, { edgeOf: 'pocket1' }, { edgeOf: 'pocket3' }],
    })
    const ids = ['edgeBreak1_edge1', 'edgeBreak1_edge2', 'edgeBreak1_edge3']
    const a = await cut(s, ids)
    expect(a.errors).toEqual([])
    const order = a.ops[0]!.toolpath.passes.map((p) => p.operationId).filter(
      (x, i, all) => x !== all[i - 1],
    )
    // from the work zero: pocket1's edge, then pocket3's, then pocket2's (each nearest the last)
    expect(order).toEqual(['edgeBreak1_edge2', 'edgeBreak1_edge3', 'edgeBreak1_edge1'])
  })

  it('EB5: a Clones source edge is one plan operation over every copy, in shortest-travel order', async () => {
    const s = await setup()
    // pocket1 (20, 20) on a 2 × 2 grid: copies 2 (50, 20), 3 (20, 40), 4 (50, 40)
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'grid', cols: 2, rows: 2, du: '30', dv: '20' }],
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      name: 'Top chamfers',
      targets: [{ edgeOf: 'pocket1' }],
    })
    const ids = [
      'edgeBreak1_edge1',
      'edgeBreak1_edge1_clones1n2',
      'edgeBreak1_edge1_clones1n3',
      'edgeBreak1_edge1_clones1n4',
    ]
    const a = await cut(s, ids)
    expect(a.errors).toEqual([])
    expect(new Set(a.ops.map((o) => o.op.id)).size).toBe(1)
    const group = a.ops[0]!.op
    expect(group.designOperationIds).toEqual(ids)
    expect(planOpLabel(s.plan(a.planId).design.part, group)).toBe('Top chamfers · 4 edges')
    const order = a.ops[0]!.toolpath.passes.map((p) => p.operationId).filter(
      (x, i, all) => x !== all[i - 1],
    )
    // from the work zero: the source, then the nearest copy each time (3 above it, 4, then 2)
    expect(order).toEqual([ids[0], ids[2], ids[3], ids[1]])
  })

  it('its rough pass (DF601) roughs its chamfers in one roughing operation', async () => {
    const s = await setup()
    await s.run('library.tool.add', {
      values: libraryInput({
        name: 'Flat 3',
        type: 'flatEndMill' as const,
        diameter: len('3'),
        fluteLength: len('12'),
        overallLength: len('50'),
        fluteCount: num('2'),
        toolMaterial: 'carbide' as const,
        presets: [],
      }),
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['25', '45'], length: '16', width: '10' },
      depth: '4',
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      width: '1',
      targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'pocket2' }, { edgeOf: 'pocket3' }],
    })
    const { ops, errors, planId } = await cut(s, ['edgeBreak1_edge1'])
    expect(errors).toEqual([])
    const group = ops[0]!.op
    expect(group.designOperationIds).toHaveLength(3)
    await addRoughPass(s, planId, [group.id], { floor: '0.3' })
    const rough = machiningDTO(s.plan(planId))
      .setups.flatMap((x) => x.operations)
      .find((o) => o.id === `${group.id}_rough`)
    // the two rectangles' bevels and the circle's (DF954)
    expect(rough?.designOperationIds).toEqual([
      'edgeBreak1_edge1',
      'edgeBreak1_edge2',
      'edgeBreak1_edge3',
    ])
    const warnings = (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] })
      .warnings
    expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    const run = expectOk(await s.d.job(jobId).unwrap().result) as {
      operations: { planOperationId: string; status: string }[]
    }
    expect(run.operations.find((o) => o.planOperationId === rough!.id)?.status).toBe('generated')
    expect(run.operations.find((o) => o.planOperationId === group.id)?.status).toBe('generated')
  })
})
