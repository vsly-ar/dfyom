import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, type WorkerPort } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { planOperationInputs } from './inputs'
import { opsOf, planSetup } from './plan.fixture'
import { Field } from './passes/slope.fixture'

// OP6 (DF1155), DF1426: docs/plans/proposal-optimal-paths.md#optimize-op6

const port = nodeRegion2d()
const ui = uiSource()
type Result = {
  before: number
  seconds: number
  trials: number
  state: string
  apply: { passes: object[] } | null
}

async function pocketPlan(size = ['40', '23'], depth = '1') {
  const cache = createToolpathCache(undefined, () => true)
  const own = createInProcessWorkers({ region2d: () => Ok(port) })
  // counts the toolpaths made, and does something before the one asked for
  let left = Infinity
  let then: () => Promise<unknown> = () => Promise.resolve()
  const workers: WorkerPort = {
    run: async (task, input, ctl) => {
      if (task.name === 'toolpath.generate' && --left === 0) await then()
      return own.run(task, input, ctl)
    },
  }
  const s = await planSetup({
    part: false,
    services: {
      region2d: port,
      toolpaths: cache,
      workers,
    },
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: size[0],
      width: size[1],
      cornerRadius: '4',
    },
    depth,
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = opsOf(s.plan(planId)).at(-1)!.id
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: op,
    toolLibraryItemId: s.tools.flat6,
  })
  const clear = (feeds: object, params: object = {}) =>
    s.run('plan.operation.update', {
      planId,
      planOperationId: op,
      passes: [{ type: 'clear', feeds, params }],
    })
  await clear({ auto: true })
  /** `at`: something done once that many more toolpaths were asked for. */
  const optimize = async (
    args: object = {},
    at?: { readonly toolpath: number; readonly then: (jobId: string) => Promise<unknown> },
  ) => {
    let jobId = ''
    if (at !== undefined) {
      left = at.toolpath
      then = () => at.then(jobId)
    }
    ;({ jobId } = (await s.run('plan.operation.optimize', {
      planId,
      planOperationId: op,
      ...args,
    })) as { jobId: string })
    return await s.d.job(jobId).unwrap().result
  }
  /** The operation's toolpath as the plan is now. */
  const generated = async (): Promise<Toolpath> => {
    const { jobId } = (await s.run('plan.toolpath.generate', { planId })) as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
    const input = expectOk(planOperationInputs(s.d.doc, planId, [op], port))[0]!
    return cache.get(input.inputHash)!
  }
  return { s, planId, op, clear, optimize, generated }
}

const FLAT6 = {
  id: 't',
  type: 'flatEndMill',
  diameter: 6,
  cornerRadius: 0,
  fluteLength: 20,
} as const

/** What stands after the toolpath, over the stock's top face. */
const fieldOf = (tp: Toolpath): Field => {
  const f = new Field(0.2, [100, 60])
  expect(f.sweep(tp, FLAT6)).toBeLessThanOrEqual(1e-6)
  return f
}

/** The largest height difference (mm). */
const apart = (a: Field, b: Field): number =>
  a.z.reduce((most, z, i) => Math.max(most, Math.abs(z - b.z[i]!)), 0)

describe('plan.operation.optimize', () => {
  it('finds quicker values, changes nothing, and Apply gives the time it named', async () => {
    const t = await pocketPlan()
    // the clearing entered: only the rings are searched (fewer toolpaths to make here)
    await t.clear({ auto: true }, { clearing: 'offset' })
    const before = await t.generated()
    const doc = t.s.d.doc
    const r = expectOk(await t.optimize()) as Result
    expect(t.s.d.doc).toBe(doc)
    expect(r.state).toBe('done')
    expect(r.before).toBeCloseTo(before.stats.estimatedSeconds, 6)
    expect(r.seconds).toBeLessThan(0.95 * r.before)
    // the same again
    expect(expectOk(await t.optimize())).toEqual(r)

    await t.s.run('plan.operation.update', r.apply!)
    const after = await t.generated()
    expect(after.stats.estimatedSeconds).toBeCloseTo(r.seconds, 6)
    // nothing stands that was cut before, and nothing is cut that was not
    const [a, b] = [fieldOf(after), fieldOf(before)]
    expect(apart(a, b)).toBeLessThanOrEqual(0.01)
    // one undo step
    expectOk(await t.s.d.dispatch('history.undo', {}, ui))
    expect(t.s.d.doc.plans).toEqual(doc.plans)
  })

  it('keeps what the user entered, and says when nothing is quicker', async () => {
    const t = await pocketPlan()
    await t.clear({ auto: true, overrides: { stepover: '2 mm' } }, { entry: 'helix' })
    expect(expectOk(await t.optimize())).toMatchObject({ trials: 0, state: 'done', apply: null })
  })

  it('keeps the best so far when aborted, and nothing when the plan is edited', async () => {
    const t = await pocketPlan()
    const abort = (jobId: string) => t.s.d.dispatch('job.abort', { jobId }, ui)
    const stopped = expectOk(await t.optimize({}, { toolpath: 5, then: abort })) as Result
    expect(stopped.state).toBe('stopped')
    expect(stopped.trials).toBeLessThan(10)
    expect(stopped.seconds).toBeLessThan(stopped.before)
    await t.s.run('plan.operation.update', stopped.apply!)

    await t.clear({ auto: true, overrides: { stepover: null } }, { clearing: null, entry: null })
    const edit = () => t.clear({ auto: true, overrides: { stepover: '2 mm' } })
    expect(expectOk(await t.optimize({}, { toolpath: 4, then: edit }))).toMatchObject({
      state: 'edited',
      apply: null,
    })
  })

  it('refuses what has no clearing to search', async () => {
    const t = await pocketPlan()
    const { jobId } = (await t.s.run('plan.operation.optimize', {
      planId: t.planId,
      planOperationId: 'planOp-999',
    })) as { jobId: string }
    expectErrCode(await t.s.d.job(jobId).unwrap().result, 'input.malformed')
  })
})

describe('the default stepover of offset rings (DF1426)', () => {
  it('is half the tool, and clears what 0.4 D clears, sooner', async () => {
    const t = await pocketPlan(['60', '40'])
    const now = await t.generated()
    await t.clear({ auto: true, overrides: { stepover: '2.4 mm' } })
    const old = await t.generated()
    expect(now.stats.estimatedSeconds).toBeLessThan(0.95 * old.stats.estimatedSeconds)
    const [a, b] = [fieldOf(now), fieldOf(old)]
    expect(apart(a, b)).toBeLessThanOrEqual(0.01)
  })
})
