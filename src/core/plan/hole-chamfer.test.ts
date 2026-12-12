// The hole's own top-edge chamfer through the plan (hardening DF602): it is cut exactly as a
// separate chamfer on the same edge, and a cloned hole carries it to every copy (DF603: so does a
// separate chamfer taken into the Clones' source).
// Spec: docs/modes/design-v0.4.md#top-edge-chamfer-df602
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { createInProcessWorkers } from '../commands/jobs'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { opsOf, planSetup, type PlanSetup } from './plan.fixture'

const ui = uiSource()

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

async function setup(): Promise<PlanSetup> {
  const s = await planSetup({
    part: false,
    services: { toolpaths: createToolpathCache(), workers: createInProcessWorkers() },
  })
  await s.run('library.tool.add', { values: libraryInput(chamferMill) })
  return s
}

/** The plan's operation cutting `design`, its toolpath generated, and the plan's errors. */
async function cut(s: PlanSetup, design: string) {
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes(design))!
  const { jobId } = expectOk(
    await s.d.dispatch('plan.toolpath.generate', { planId, planOperationIds: [op.id] }, ui),
  ).value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId: op.id }) as {
    toolpath: Toolpath
  }
  const errors = (
    s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
  ).warnings.filter((w) => w.severity === 'error')
  return { op, toolpath, errors }
}

const hole = (s: PlanSetup, extra: object = {}) =>
  s.run('design.hole.add', {
    partId: s.partId,
    center: ['20', '20'],
    fastener: 'M4',
    type: 'counterbore',
    ...extra,
  })

/** The cutting moves' points (x, y) below the face. */
const cutPoints = (tp: Toolpath) =>
  tp.passes.flatMap((p) =>
    p.moves.flatMap((m) =>
      m.kind !== 'drill' && m.kind !== 'rapid' && m.to[2] < -0.01 ? [m.to] : [],
    ),
  )

describe("the hole's top-edge chamfer in a plan (DF602)", () => {
  it('cuts exactly as a separate chamfer on the counterbore rim', async () => {
    const own = await setup()
    await hole(own, { chamfer: { width: '1' } })
    const a = await cut(own, 'hole1_chamfer')
    expect(a.errors).toEqual([])
    const separate = await setup()
    await hole(separate)
    await separate.run('design.chamfer.add', {
      partId: separate.partId,
      edgeOf: 'hole1_counterbore',
      width: '1',
    })
    const b = await cut(separate, 'chamfer1')
    expect(b.errors).toEqual([])
    expect(a.op.tool).toBeDefined()
    expect(a.toolpath.passes.length).toBeGreaterThan(0)
    // the same moves; only the pass's design operation id differs
    const moves = (tp: Toolpath) => tp.passes.map((p) => ({ ...p, operationId: undefined }))
    expect(moves(a.toolpath)).toEqual(moves(b.toolpath))
  })

  it('a cloned counterbored hole gets the chamfer at every copy, one plan operation', async () => {
    const s = await setup()
    await hole(s, { chamfer: {} })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'hole1' },
      rows: [{ kind: 'offset', count: 3, du: '15', dv: '0' }],
    })
    const { op, toolpath, errors } = await cut(s, 'hole1_chamfer')
    expect(errors).toEqual([])
    expect([...op.designOperationIds].sort()).toEqual([
      'clones1_2_hole1_chamfer',
      'clones1_3_hole1_chamfer',
      'clones1_4_hole1_chamfer',
      'hole1_chamfer',
    ])
    // every copy's rim (M4 counterbore Ø 8 + 2 × 0.5) is cut round its own centre
    const pts = cutPoints(toolpath)
    for (const u of [20, 35, 50, 65]) {
      const near = pts.filter((p) => Math.hypot(p[0] - u, p[1] - 20) < 6)
      expect(near.length, `copy at u ${u}`).toBeGreaterThan(0)
    }
  })

  it('a separate chamfer on a cloned hole is repeated once it is in the Clones source (DF603)', async () => {
    const s = await setup()
    await hole(s)
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'hole1' },
      rows: [{ kind: 'offset', count: 2, du: '15', dv: '0' }],
    })
    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'hole1_counterbore' })
    await s.run('design.clones.update', {
      partId: s.partId,
      featureId: 'clones1',
      source: { featureIds: ['hole1'], operationIds: ['chamfer1'] },
    })
    expect(s.op('clones1_2_chamfer1')).toMatchObject({ edgeOf: 'clones1_2_hole1_counterbore' })
    const { op, errors } = await cut(s, 'chamfer1')
    expect(errors).toEqual([])
    expect([...op.designOperationIds].sort()).toEqual([
      'chamfer1',
      'clones1_2_chamfer1',
      'clones1_3_chamfer1',
    ])
  })
})
