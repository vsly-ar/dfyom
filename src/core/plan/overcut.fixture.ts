// Test-only: a plan's document in an app that compares its programs with the design, as the host
// does (docs/architecture/stock-model.md#overcut-check), and generators that cut wrong on purpose.
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { Services } from '../commands/context'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers, type WorkerPort } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../commands/testing'
import { region2d } from '../design/edge-break.fixture'
import { createEvaluationScheduler } from '../design/evaluation'
import { loadManifold } from '../geometry/manifold'
import { createKeptPrograms } from '../post/kept-programs'
import { exportPlan, type PlanExportOptions } from '../post/plan-export'
import type { ProjectDoc } from '../project/document'
import type { OvercutResult } from '../stock/overcut'
import { createToolpathCache } from '../toolpath/cache'
import type { Move, Toolpath, Vec3 } from '../toolpath/model'
import type { GeneratorRequest } from '../toolpath/request'
import { planOvercutTask } from '../workers/tasks'
import type { PlanWarning } from './checks'
import { createOvercutService } from './overcut-service'

/** What is wrong with the generators: the request they get, or the toolpath they return. */
export interface Wrong {
  readonly request?: (r: GeneratorRequest) => GeneratorRequest
  readonly toolpath?: (t: Toolpath) => Toolpath
}

/** The generators take the tool for `by` mm smaller than it is: every wall is cut by / 2 further. */
export const smallerTool = (by: number): Wrong => ({
  request: (r) => {
    const change = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(change)
      if (typeof v !== 'object' || v === null) return v
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) =>
          k === 'tool' && typeof (x as { diameter?: unknown }).diameter === 'number'
            ? [k, { ...(x as object), diameter: (x as { diameter: number }).diameter - by }]
            : [k, change(x)],
        ),
      )
    }
    return change(r) as GeneratorRequest
  },
})

/** Every move this much off its place (mm). */
export const shifted = (by: Vec3): Wrong => ({
  toolpath: (t) => ({
    ...t,
    passes: t.passes.map((p) => ({ ...p, moves: p.moves.map((m) => moved(m, by)) })),
  }),
})

function moved(m: Move, [x, y, z]: Vec3): Move {
  if (m.kind === 'drill') return { ...m, at: [m.at[0] + x, m.at[1] + y], bottom: m.bottom + z }
  const to = [m.to[0] + x, m.to[1] + y, m.to[2] + z] as const
  return m.kind === 'arc' ? { ...m, to, center: [m.center[0] + x, m.center[1] + y] } : { ...m, to }
}

export interface OvercutAppOptions {
  readonly wrong?: Wrong | undefined
  /** Only the toolpaths of tools of this type are wrong. */
  readonly only?: string
  /** Runs instead of the worker's task. */
  readonly measure?: Parameters<typeof createOvercutService>[0]
}

export function overcutApp(
  doc: ProjectDoc,
  library: NonNullable<Services['library']>,
  planId: string,
  { wrong, only, measure }: OvercutAppOptions = {},
) {
  const inner = createInProcessWorkers({ region2d: () => Ok(region2d), solids: loadManifold })
  /** The names of the tasks run, in order. */
  const tasks: string[] = []
  const workers = {
    ...inner,
    async run(task: { name: string }, input: unknown, ctl: never) {
      tasks.push(task.name)
      const type = JSON.stringify(input).includes(`"type":"${only ?? ''}`)
      if (task.name !== 'toolpath.generate' || wrong === undefined || !type)
        return inner.run(task as never, input as never, ctl)
      const r = await inner.run(
        task as never,
        (wrong.request?.(input as GeneratorRequest) ?? input) as never,
        ctl,
      )
      return r.map((t) => wrong.toolpath?.(t as Toolpath) ?? t)
    },
  } as unknown as WorkerPort
  const evaluations = createEvaluationScheduler({ workers, clock: fakeClock(0), region2d })
  const written: string[] = []
  const services: Services = {
    workers,
    region2d,
    library,
    toolpaths: createToolpathCache(),
    programs: createKeptPrograms(),
    evaluations,
    overcut: createOvercutService(
      measure ??
        ((input, signal): ReturnType<typeof inner.run<never, OvercutResult>> =>
          workers.run(planOvercutTask, input, { signal, progress: () => undefined })),
    ),
    exportFiles: {
      write(target, text) {
        written.push(text)
        return Promise.resolve(Ok({ filePath: target }))
      },
    },
  }
  const ui = uiSource()
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc,
    ids: fakeIds(),
    services,
  })
  evaluations.attach(d)
  const overcuts = (all: readonly PlanWarning[]) => all.filter((w) => w.code === 'plan.overcut')
  return {
    d,
    services,
    tasks,
    written,
    evaluate: async () =>
      expectOk(await evaluations.evaluatePlan(planId, new AbortController().signal)),
    /** Generates every toolpath; the job's warnings about overcuts. */
    async generate() {
      const { jobId } = expectOk(await d.dispatch('plan.toolpath.generate', { planId }, ui))
        .value as { jobId: string }
      const done = expectOk(await d.job(jobId).unwrap().result) as {
        operations: { planOperationId: string; status: string }[]
        warnings?: PlanWarning[]
      }
      return {
        failed: done.operations.filter((o) => o.status === 'failed'),
        overcuts: overcuts(done.warnings ?? []),
      }
    },
    listed: () =>
      overcuts(
        (
          expectOk(d.query('plan.warning.list', { planId }, ui)).value as {
            warnings: PlanWarning[]
          }
        ).warnings,
      ),
    /** A setup's program (the first's), as Export and Run get it. */
    export: (opts: PlanExportOptions = {}) =>
      exportPlan(d.doc, planId, services, {
        setupId: d.doc.plans[planId]!.setups[0]!.id,
        ...opts,
      }),
    setups: () => d.doc.plans[planId]!.setups,
    evaluations,
  }
}
