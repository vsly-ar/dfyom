// Plans of parts with chamfers in an app that evaluates them (RE4, RE6): left-out.test.ts and Run's
// list (resume-points.test.ts).
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { Services } from '../commands/context'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import { pocket, rect, region2d } from '../design/edge-break.fixture'
import { createEvaluationScheduler } from '../design/evaluation'
import { loadManifold } from '../geometry/manifold'
import { deg, len, libraryInput, machineValues } from '../library/library.fixture'
import type { Rigidity } from '../library/machine.dto'
import { exportPlan, type ExportFiles } from '../post/plan-export'
import { runPlanHash } from '../run/plan-hash'
import type { LastCutEdges, LastRun, MachineService } from '../run/service'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import { flat6, planSetup } from './plan.fixture'
import { addMachine } from './tiling-oracle.testing'

export const ui = uiSource()
export const CHAMFER = 'edgeBreak1_edge1'
type Outcome = { planOperationId: string; status: string }
export type Features = [string, object][]

export const rim = pocket(5, rect(50, 30, 40, 20, 3))
export const step: Features = [
  ['facing', { depth: '0.4' }],
  pocket(6, rect(15, 30, 30, 80, 3), { on: 'facing1.floor' }),
  ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40) }],
]
export const on = (levelFrom: string, [kind, args]: [string, object]): [string, object] => [
  kind,
  { ...args, levelFrom },
]
export const slope = (angle: number): Features => [
  ['plane.set', { hinge: 'uMin', angle: `${angle}°` }],
  ['pocket', { depth: '0', slope: 'plane1', shape: rect(8, 30, 16.2, 70, 3) }],
  ['pocket', { depth: '17', shape: rect(8, 30, 10, 20, 3) }],
]

/** A plan of a part made of `features`, in an app with (or without) the part's evaluation. */
export async function planOf(
  features: Features,
  {
    evaluated = true,
    mill = true,
    tools = [],
    thickness = '20',
    rigidity,
    travel,
    solids = loadManifold,
  }: {
    evaluated?: boolean
    mill?: boolean
    tools?: readonly object[]
    thickness?: string
    /** Another machine rigidity than the test machine's. */
    rigidity?: Rigidity
    /** Another machine travel in X (mm): narrower than the stock, the plan can be tiled. */
    travel?: string
    solids?: typeof loadManifold
  } = {},
) {
  const s = await planSetup({ part: false, stock: testStock(thickness), services: { region2d } })
  if (mill)
    await s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: 'Chamfer 12',
        type: 'chamferMill',
        diameter: len('12'),
        angle: deg('90'),
        fluteLength: len('8'),
      }),
    })
  for (const values of tools) await s.run('library.tool.add', { values: libraryInput(values) })
  for (const [kind, args] of features)
    await s.run(kind.includes('.') ? `design.${kind}` : `design.${kind}.add`, {
      partId: s.partId,
      ...args,
    })
  await s.run('project.apply', {})
  let { machineId } = s
  if (rigidity !== undefined) {
    const { kind: _, ...values } = machineValues()
    const added = await s.run('library.machine.add', {
      values: libraryInput({ ...values, name: rigidity, rigidity }),
    })
    machineId = (added as { id: string }).id
  }
  if (travel !== undefined) machineId = await addMachine(s, { x: travel, y: '300' })
  const planId = await s.create({ machineLibraryItemId: machineId })
  const workers = createInProcessWorkers({ region2d: () => Ok(region2d), solids })
  // DF1167: what the machine says of its last run (`ran`)
  let last: (LastCutEdges & Partial<LastRun>) | undefined
  const machine = {
    lastCutEdges: () => last,
    status: () => ({ lastRun: last }),
  } as unknown as MachineService
  const evaluations = createEvaluationScheduler({ workers, clock: fakeClock(0), region2d })
  const written: string[] = []
  const files: ExportFiles = {
    write(target, text) {
      written.push(text)
      return Promise.resolve(Ok({ filePath: target }))
    },
  }
  const services: Services = {
    workers,
    region2d,
    library: s.library,
    toolpaths: createToolpathCache(),
    exportFiles: files,
    ...(evaluated ? { machine, evaluations } : {}),
  }
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: s.d.doc,
    revision: s.d.revision,
    ids: fakeIds(),
    services,
  })
  evaluations.attach(d)
  const toolpaths = createToolpathCache()
  const query = (name: string, args: object = {}) =>
    expectOk(d.query(name, { planId, ...args }, ui)).value
  const run = async (name: string, args: object = {}) =>
    expectOk(await d.dispatch(name, { planId, ...args }, ui)).value
  return {
    d,
    services,
    planId,
    partId: s.partId,
    evaluations,
    workers,
    query,
    run,
    /** The plan operation that has the chamfer. */
    op: () =>
      d.doc.plans[planId]!.setups.flatMap((x) => x.operations).find((o) =>
        o.designOperationIds.includes(CHAMFER),
      )!,
    evaluate: async () =>
      expectOk(await evaluations.evaluatePlan(planId, new AbortController().signal)),
    /** The operations' outcomes. */
    async generate() {
      const { jobId } = (await run('plan.toolpath.generate')) as { jobId: string }
      const done = await d.job(jobId).unwrap().result
      return (expectOk(done) as { operations: Outcome[] }).operations
    },
    async export() {
      const setups = d.doc.plans[planId]!.setups
      for (const x of setups)
        await run('plan.export', { setupId: x.id, target: `/out/${written.length}.nc` })
      return written.splice(0)
    },
    /**
     * One setup's program (of several, the chamfer's, else the first); `ran`: as the machine's last run has it,
     * run to the end, or as `end` says.
     */
    async program(ran = false, end: Partial<LastRun> = {}) {
      const { setups } = d.doc.plans[planId]!
      const own = setups.find((x) =>
        x.operations.some((o) => o.designOperationIds.includes(CHAMFER)),
      )
      const of = setups.length > 1 ? { setupId: (own ?? setups[0]!).id } : {}
      const services = { workers, region2d, toolpaths, ...(evaluated ? { evaluations } : {}) }
      const e = expectOk(await exportPlan(d.doc, planId, services, of))
      const planHash = runPlanHash(d.doc.plans[planId]!, e.setupId)
      const finished = setups
        .find((x) => x.id === e.setupId)!
        .operations.filter((o) => !cutTest(d.doc.plans[planId]!.design.part)(o))
        .map((o) => o.id)
      const about = { planId, setupId: e.setupId, planHash, edges: e.cutEdges }
      if (ran) last = { ...about, outcome: 'done', real: true, finished, ...end }
      return e
    },
    /** One setup's program, or why there is none. */
    exported() {
      const { setups } = d.doc.plans[planId]!
      const own = setups.find((x) =>
        x.operations.some((o) => o.designOperationIds.includes(CHAMFER)),
      )
      const services = { workers, region2d, toolpaths, ...(evaluated ? { evaluations } : {}) }
      return exportPlan(d.doc, planId, services, { setupId: own!.id })
    },
    exportedSetup: (setupId: string) => {
      const services = { workers, region2d, toolpaths, ...(evaluated ? { evaluations } : {}) }
      return exportPlan(d.doc, planId, services, { setupId })
    },
    findings: () => (query('plan.warning.list') as { warnings: PlanWarning[] }).warnings,
  }
}
