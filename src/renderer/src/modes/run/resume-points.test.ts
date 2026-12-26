// @module-tag heavy
// Hardening DF968: the operations Run lists before a run and in "Resume at", against the exported
// program: a pass with its own tool (roughing, decorative) has the program's ids, tool number and
// name, and a resume at each point starts there with that tool.
// Docs: docs/modes/run-layout.md#tools-of-the-setup-df972, docs/modes/run-machine.md#section-resume-m5
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { chamfer, pocket, rect } from '../../../../core/design/edge-break.fixture'
import { planOpLabel } from '../../../../core/plan/labels'
import { machinedPlan, notCutIn } from '../../../../core/plan/left-out'
import { planOf, rim } from '../../../../core/plan/left-out.fixture'
import { createInProcessWorkers } from '../../../../core/commands/jobs'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { len, libraryInput } from '../../../../core/library/library.fixture'
import { addRoughPass, flat6, planSetup } from '../../../../core/plan/plan.fixture'
import { programToolChanges } from '../../../../core/post/export'
import { splitStickout } from '../../../../core/post/grbl/stickout-text'
import { exportPlan } from '../../../../core/post/plan-export'
import { senderProgram } from '../../../../core/run/job'
import { programOperations } from '../../../../core/run/operations'
import { runPlanHash } from '../../../../core/run/plan-hash'
import { createToolpathCache } from '../../../../core/toolpath/cache'
import type { Toolpath } from '../../../../core/toolpath/model'
import { Ok } from '../../../../shared/result'
import { expectOk } from '../../../../shared/testing/result'
import {
  planRunInfo,
  pointAt,
  resumeChanges,
  resumePoints,
  setupLargestToolDiameter,
  withoutIdle,
} from './plan-info'

const region2d = loadRegion2dSync(
  readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')

const FEEDS = { overrides: { spindleSpeed: '10000', feedRate: '300', plungeRate: '100' } }

/** Pocket 1 (Flat 4) and Pocket 2 (Flat 4, roughed by Flat 6, with a texture of its own tool). */
async function ownTools() {
  const s = await planSetup({ part: false })
  for (const x of ['25', '70'])
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: [x, '30'],
        length: '30',
        width: '24',
        cornerRadius: '4',
      },
      depth: '4',
    })
  // the texture's tool
  await s.run('library.tool.add', {
    values: libraryInput({
      ...flat6(),
      name: 'Ball 3',
      type: 'ballEndMill',
      diameter: len('3'),
      presets: [],
    }),
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const setup = s.plan(planId).setups[0]!
  const [first, second] = setup.operations.map((o) => o.id) as [string, string]
  const update = (planOperationId: string, passes: object[]) =>
    s.run('plan.operation.update', { planId, planOperationId, passes })
  for (const id of [first, second]) {
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: id,
      toolLibraryItemId: s.tools.flat4,
    })
    await update(id, [{ feeds: FEEDS }])
  }
  const rough = await addRoughPass(s, planId, [second])
  await update(second, [{ id: rough, tool: s.tools.flat6 }])
  await update(second, [{ type: 'texture', params: { depthMax: '0.4', seed: '42' }, feeds: FEEDS }])
  const services = {
    region2d,
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    toolpaths: createToolpathCache(),
  }
  /** The program's operations, as Run lists them while it runs. */
  const rows = async (resumeFrom?: string, proven: readonly string[] = []) => {
    const e = expectOk(
      await exportPlan(s.d.doc, planId, services as never, {
        setupId: setup.id,
        ...(resumeFrom === undefined ? {} : { resumeFrom, earlier: { proven: new Set(proven) } }),
      }),
    )
    const p = senderProgram(e)
    const ops = programOperations(
      p.lines,
      { ...p, operations: e.operationLines } as never,
      new Float64Array(p.lines.length),
    )
    return {
      rows: ops.map((o) => ({
        id: o.id,
        passId: o.passId,
        n: o.tool?.n,
        name: toolName(o.tool?.name ?? ''),
      })),
      waits: programToolChanges(e).map((t) => ({ n: t.n, name: toolName(t.name) })),
    }
  }
  return { s, planId, setupId: setup.id, first, second, rows, plan: () => s.plan(planId) }
}

const toolName = (text: string) => splitStickout(text).name.split(', ')[0]

describe('resumePoints with a pass of its own tool (DF968)', () => {
  it('the program’s operations, tool numbers and names, in its order', async () => {
    const p = await ownTools()
    const points = resumePoints(p.plan(), p.setupId)
    const { rows } = await p.rows()
    const cuts = new Set(rows.map((r) => r.passId))
    // the roughing left the pocket's own clearing nothing to cut, which
    // only the toolpath knows
    expect(points.filter((x) => !cuts.has(x.passId)).map((x) => x.passId)).toEqual([
      `${p.second}.clear`,
    ])
    expect(
      points
        .filter((x) => cuts.has(x.passId))
        .map((x) => ({
          id: x.planOperationId,
          passId: x.passId,
          n: x.tool,
          name: x.toolName,
        })),
    ).toEqual(rows)
    const at = (id: string) => points.find((x) => x.from === id)
    expect(at(`${p.second}_rough`)).toMatchObject({
      label: 'Pocket 2 · roughing',
      tool: 2,
      toolName: 'Flat 6',
    })
    // the pocket's label is on its own cut: the texture's names the pass
    expect(at(`${p.second}_texture`)?.label).toBe('Pocket 2 · Texture')
    expect(new Set(points.map((x) => x.label)).size).toBe(points.length)
    // the scene reads their toolpaths, so a row can show its own
    const info = planRunInfo(p.plan(), p.setupId)
    expect(info.operations).toEqual(expect.arrayContaining(points.map((x) => x.planOperationId)))
  })

  it('the outline trace counts the roughing’s own larger tool (DF994)', async () => {
    const p = await ownTools()
    // both pockets have the Flat 4, the second is roughed by the Flat 6
    expect(setupLargestToolDiameter(p.plan(), p.setupId)).toBe(6)
  })

  it('a resume at each point starts at its pass and waits at its tool', async () => {
    const p = await ownTools()
    const all = (await p.rows()).rows
    const points = resumePoints(p.plan(), p.setupId)
    for (const [i, x] of points.entries()) {
      // everything before it is cut
      const before = points.slice(0, i)
      const done = before.map((y) => y.passId!)
      // (as the run's record proves it: an operation once its every pass is cut)
      const whole = before
        .map((y) => y.planOperationId)
        .filter((id) => !points.slice(i).some((y) => y.planOperationId === id))
      const resumed = await p.rows(x.from, [...done, ...whole])
      expect(resumed.rows, x.label).toEqual(all.filter((r) => !done.includes(r.passId!)))
      expect(resumed.waits[0], x.label).toEqual({ n: x.tool, name: x.toolName })
    }
  })

  it('a run stopped in the roughing: not a removed operation', async () => {
    const p = await ownTools()
    const plan = p.plan()
    const operations = [...new Set(resumePoints(plan, p.setupId).map((x) => x.planOperationId))]
    const lastRun = {
      jobId: 'run-0',
      planId: p.planId,
      setupId: p.setupId,
      outcome: 'stopped' as const,
      planOperationId: `${p.second}_rough`,
      planHash: runPlanHash(plan, p.setupId),
      operations,
    }
    const points = resumePoints(plan, p.setupId)
    expect(pointAt(points, lastRun.planOperationId)).toMatchObject({ tool: 2, toolName: 'Flat 6' })
    // an operation cut in sections is named by its pass, the first one too
    expect(pointAt(points, `${p.second}.clear`)?.from).toBe(p.second)
    expect(pointAt(points, `${p.second}.walls`)?.from).toBe(`${p.second}.walls`)
    expect(pointAt(points, 'planOp-gone')).toBeUndefined()
    expect(resumeChanges(lastRun, plan, p.setupId)).toEqual({
      changed: false,
      removed: false,
      reordered: false,
    })
  })
})

describe('a pass that cuts nothing (DF1160)', () => {
  it('is no point once the toolpath shows it; a resume asked at it keeps it', async () => {
    const p = await ownTools()
    const points = resumePoints(p.plan(), p.setupId)
    const own = points.filter((x) => x.planOperationId === p.first)
    expect(own.map((x) => x.passType)).toEqual(['clear', 'walls'])
    const of = (...types: string[]) =>
      new Map([
        [p.first, { passes: types.map((passId) => ({ passId, moves: [] })) } as never as Toolpath],
      ])
    const walls = own[1]!
    expect(withoutIdle(points, of('clear', 'walls'))).toEqual(points)
    expect(withoutIdle(points, of('clear'))).toEqual(points.filter((x) => x !== walls))
    expect(withoutIdle(points, of('clear'), walls)).toEqual(points)
    // unknown (no current toolpath), or a toolpath that names no passes: all of them
    expect(withoutIdle(points, new Map())).toEqual(points)
    expect(withoutIdle(points, of())).toEqual(points)
  })
})

describe('a chamfer the plan does not cut (DF1166)', () => {
  it('Run lists what the program cuts, and says why a run cannot resume in the rest', async () => {
    const p = await planOf([
      rim,
      // takes its rim away
      pocket(5, rect(50, 30, 60, 40, 3)),
      chamfer('pocket1'),
      pocket(3, rect(92, 52, 10, 10, 3)),
    ])
    const plan = p.d.doc.plans[p.planId]!
    const { evaluation } = await p.evaluate()
    const shown = machinedPlan(plan, notCutIn(evaluation!.breaks))
    const [setup] = plan.setups
    const program = (await p.generate()).map((o) => o.planOperationId)
    expect([...new Set(resumePoints(shown, setup!.id).map((x) => x.planOperationId))]).toEqual(
      program,
    )
    expect(planRunInfo(shown, setup!.id).operations).toEqual(program)
    // a run that still cut it, and stopped in it
    const lastRun = {
      jobId: 'run-0',
      planId: p.planId,
      setupId: setup!.id,
      outcome: 'stopped' as const,
      planOperationId: p.op().id,
      planHash: runPlanHash(plan, setup!.id),
      operations: setup!.operations.map((o) => o.id),
    }
    const name = planOpLabel(plan.design.part, p.op())
    expect(resumeChanges(lastRun, plan, setup!.id, shown)).toEqual({
      changed: false,
      removed: true,
      reordered: false,
      notCut: [name],
      stoppedNotCut: name,
    })
  })
})
