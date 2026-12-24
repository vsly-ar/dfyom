// A plan of pockets, holes and an outline with tabs, held by toe clamps, in an app that evaluates
// its part: what the Plan window asks after an edit (docs/plans/proposal-plan-worker.md#measured).
// Used by kept-answers.test.ts, lane-check.test.ts (small), plan-queries.perf.ts and
// plan-check.perf.ts (large).
import { Ok } from '../../shared/result'
import { createTestLogger } from '../../shared/testing/logger'
import { expectOk } from '../../shared/testing/result'
import type { Services } from '../commands/context'
import { createInProcessWorkers, type WorkerPort } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { designSetup } from '../design/design.fixture'
import { createEvaluationScheduler } from '../design/evaluation'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { loadManifold } from '../geometry/manifold'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanOperationDTO } from './plan.dto'

export const port = nodeRegion2d()
export const ui = uiSource()

const tool = (name: string, diameter: string, rpm: string, feed: string) => ({
  name,
  type: 'flatEndMill',
  diameter,
  fluteLength: '25',
  overallLength: '60',
  fluteCount: '2',
  toolMaterial: 'carbide',
  presets: [
    {
      name: 'alu',
      materialClass: 'aluminum',
      spindleSpeed: rpm,
      feedRate: feed,
      plungeRate: '200',
      stepdown: '1',
      stepover: String(Number(diameter) / 2),
    },
  ],
})

export const machineInput = (more: object = {}) => ({
  name: 'M',
  controller: 'grbl',
  travel: { x: '800', y: '800', z: '150' },
  maxFeedRate: { x: '5000', y: '5000', z: '1000' },
  spindle: { control: 'manual', maxSpeed: '30000' },
  programUnits: 'mm',
  toolChanger: 'none',
  ...more,
})

export const clamps = (top = '12', at = '60') => [
  { kind: 'toeClamp', edge: 'uMin', at, top },
  { kind: 'toeClamp', edge: 'uMax', at, top },
  { kind: 'toeClamp', edge: 'vMin', at: '100', top },
  { kind: 'toeClamp', edge: 'vMax', at: '100', top },
]

/** The size of the part (mm) and how much is cut in it. */
export interface Size {
  readonly pockets: number
  readonly drills: number
  readonly length: number
  readonly width: number
}

/** `workers`: a real pool (plan-check.perf.ts); absent, in this process. */
export async function queryPlan(
  { pockets, drills, length, width }: Size,
  workers: WorkerPort = createInProcessWorkers({
    region2d: () => Ok(port),
    solids: loadManifold,
  }),
) {
  const app = { trustSetup: false }
  const log = createTestLogger()
  // nothing waits: an evaluation is asked for (`evaluate`), never started by the clock
  const evaluations = createEvaluationScheduler({
    workers,
    region2d: port,
    timers: { set: () => 0, clear: () => {} },
  })
  const toolpaths = createToolpathCache(undefined, () => app.trustSetup)
  const s = await designSetup({
    stock: {
      name: 'plate',
      shape: 'block',
      length: `${length}`,
      width: `${width}`,
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
    services: { workers, evaluations, toolpaths, region2d: port, log },
  })
  const services: Services = {
    workers,
    evaluations,
    toolpaths,
    region2d: port,
    library: s.library,
    log,
  }
  const add = async (kind: string, values: object) =>
    ((await s.run(`library.${kind}.add`, { values })) as { id: string }).id
  const tools = {
    flat6: await add('tool', tool('Flat 6', '6', '18000', '800')),
    flat4: await add('tool', tool('Flat 4', '4', '18000', '600')),
    drill6: await add('tool', {
      name: 'Drill 6',
      type: 'drill',
      diameter: '6',
      fluteLength: '30',
      overallLength: '66',
      fluteCount: '2',
      pointAngle: '118',
      presets: [
        {
          name: 'a',
          materialClass: 'aluminum',
          spindleSpeed: '3000',
          feedRate: '150',
          plungeRate: '150',
        },
      ],
    }),
  }
  const machineId = await add('machine', machineInput())
  const { partId } = s
  await s.run('design.facing.add', { partId, depth: '0.5' })
  // pockets on a grid clear of the outline and the row of holes in front
  const cols = Math.ceil(Math.sqrt(pockets * 1.4))
  const rows = Math.ceil(pockets / cols)
  const cell = [(length - 60) / cols, (width - 60) / rows] as const
  for (let i = 0; i < pockets; i++) {
    const center = [
      (30 + cell[0] * ((i % cols) + 0.5)).toFixed(3),
      (30 + cell[1] * (Math.floor(i / cols) + 0.5)).toFixed(3),
    ]
    const [l, w] = [Math.min(cell[0] - 12, 60).toFixed(2), Math.min(cell[1] - 12, 45).toFixed(2)]
    await s.run('design.pocket.add', {
      partId,
      shape:
        i % 3 === 2
          ? { kind: 'circle', center, diameter: Math.min(+l, +w).toFixed(2) }
          : { kind: 'rectangle', center, length: l, width: w, cornerRadius: '4' },
      depth: String(4 + (i % 5) * 1.5),
    })
  }
  for (let i = 0; i < drills; i++)
    await s.run('design.drilling.add', {
      partId,
      center: [(20 + (i * (length - 40)) / Math.max(1, drills - 1)).toFixed(3), '15'],
      diameter: '6',
      depth: String(8 + (i % 4) * 2),
      bottom: 'drillPoint',
    })
  await s.run('design.profile.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: [`${length / 2}`, `${width / 2}`],
      length: `${length - 20}`,
      width: `${width - 20}`,
      cornerRadius: '8',
    },
    slotWidth: '6',
    tabs: { count: '4', width: '8', thickness: '3' },
  })
  await s.run('project.apply', {})
  const { planId } = (await s.run('plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })) as { planId: string }
  const plan = () => s.d.doc.plans[planId]!
  const setupId = plan().setups[0]!.id
  await s.run('plan.workholding.set', { planId, setupId, items: clamps() })
  await s.run('project.apply', {})
  evaluations.attach(s.d)
  const ops = (): PlanOperationDTO[] => plan().setups.flatMap((x) => x.operations)
  return {
    ...s,
    app,
    log,
    services,
    tools,
    machineId,
    planId,
    setupId,
    add,
    plan,
    ops,
    pocketOps: () => ops().filter((o) => o.designOperationIds[0]!.startsWith('pocket')),
    query: (name: string, args: object = {}) =>
      expectOk(s.d.query(name, { planId, ...args }, ui)).value,
    feed: (op: string, feedRate: number) =>
      s.run('plan.operation.update', {
        planId,
        planOperationId: op,
        passes: [{ feeds: { overrides: { feedRate: `${feedRate}` } } }],
      }),
    evaluate: async () =>
      expectOk(await evaluations.evaluatePlan(planId, new AbortController().signal)),
    generate: async () => {
      const { jobId } = (await s.run('plan.toolpath.generate', { planId, skipErrors: true })) as {
        jobId: string
      }
      return expectOk(await s.d.job(jobId).unwrap().result) as {
        operations: { status: string; planOperationId: string }[]
      }
    },
  }
}
export type QueryPlan = Awaited<ReturnType<typeof queryPlan>>
