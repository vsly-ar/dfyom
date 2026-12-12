// An edge break through the plan (EB1): its owned chamfers plan and cut exactly as separate
// chamfers on the same edges.
// Spec: docs/plans/proposal-edge-finishes.md#toolpaths-and-tools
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
import { opsOf, planSetup, type PlanSetup } from './plan.fixture'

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
  return { ops: out, errors }
}

describe('an edge break in a plan (EB1)', () => {
  it('its chamfers plan and cut as separate chamfers on the same edges', async () => {
    const broken = await setup()
    await broken.run('design.edgeBreak.add', {
      partId: broken.partId,
      width: '1',
      targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'pocket2' }],
    })
    const a = await cut(broken, ['edgeBreak1_edge1', 'edgeBreak1_edge2'])
    expect(a.errors).toEqual([])

    const separate = await setup()
    for (const edgeOf of ['pocket1', 'pocket2'])
      await separate.run('design.chamfer.add', { partId: separate.partId, edgeOf, width: '1' })
    const b = await cut(separate, ['chamfer1', 'chamfer2'])
    expect(b.errors).toEqual([])

    // the same plan operations (tool, grouping) and the same moves; only design ids differ
    const plain = (x: Awaited<ReturnType<typeof cut>>) =>
      x.ops.map(({ op, toolpath }) => ({
        tool: op.tool,
        designOperations: op.designOperationIds.length,
        passes: toolpath.passes.map((p) => ({ ...p, operationId: undefined })),
      }))
    for (const o of a.ops) expect(o.toolpath.passes.length).toBeGreaterThan(0)
    expect(plain(a)).toEqual(plain(b))
  })
})
