// @module-tag heavy
// RE7: a run stopped in version 0.6.66, before a chamfer's edges were part of its cut's key. The
// fixture is a project and its run record as that version left them, stopped in the outline: chamfer
// 1 on the rim of pocket 1; chamfer 2 on the rim of pocket 2, whose front side a pocket from the
// front lowered by 3 mm, where that version passed in the air.
// Spec: docs/modes/run-operations.md#a-chamfer-cut-by-an-earlier-version
import { afterEach, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { allCutKeys } from '../plan/cut-keys'
import { machinedDoc } from '../plan/left-out'
import { planSetup, type PlanSetup } from '../plan/plan.fixture'
import { parseProjectDoc } from '../project/document'
import { closeClients, fs, region2d, setup, waitFor } from './commands.fixture'
import { recordKey, type OperationRecord } from './operation-record'
import { runPlanHash } from './plan-hash'

afterEach(closeClients)

const old = JSON.parse(
  fs.readFileSync(new URL('./__fixtures__/run-0.6.66.json', import.meta.url), 'utf8'),
) as {
  planId: string
  setupId: string
  record: OperationRecord
  keys: Record<string, string>
  doc: unknown
}
const [ON_ITS_EDGE, IN_THE_AIR, OUTLINE] = ['planOp-15', 'planOp-18', 'planOp-19']

async function opened() {
  const doc = expectOk(parseProjectDoc(old.doc, 'test'))
  const own = await planSetup({ part: false })
  const s: PlanSetup = { ...own, d: { doc, revision: 1 } as PlanSetup['d'] }
  const t = await setup({
    made: { s, planId: old.planId, machineId: own.machineId },
    region2d: true,
    evaluations: true,
    evaluated: () => true,
    // the machine still has that run's record until the next job starts
    wrap: (client) =>
      new Proxy(client, {
        get(target, name) {
          if (name === 'status')
            return () => {
              const now = target.status()
              return { ...now, operationRecord: now.operationRecord ?? old.record }
            }
          if (name === 'cutLedger')
            return () => {
              const now = target.cutLedger()
              return now.records.length > 0 ? now : { ...now, records: [old.record] }
            }
          const value = Reflect.get(target, name) as unknown
          return typeof value === 'function' ? (value.bind(target) as unknown) : value
        },
      }),
  })
  expectOk(await t.open({ prepare: true }))
  return { ...t, doc }
}

describe('a run of version 0.6.66', () => {
  it('its keys are the ones without the edges, and the setup is the same program', async () => {
    const t = await opened()
    machinedDoc(t.d.doc, old.planId, { evaluations: t.evaluations! })
    const { keys, older } = allCutKeys(t.d.doc, old.planId, region2d)
    expect(Object.fromEntries([...keys].map(([id, k]) => [id, older.get(id)?.key ?? k]))).toEqual(
      old.keys,
    )
    expect([...older].map(([id, x]) => [id, x.same])).toEqual([
      [ON_ITS_EDGE, true],
      [IN_THE_AIR, false],
    ])
    const plan = t.d.doc.plans[old.planId]!
    const { setupId } = old
    expect(
      recordKey({ plan: { planId: plan.id, setupId }, planHash: runPlanHash(plan, setupId) }),
    ).toBe(old.record.key)
  })

  it('a chamfer cut on its edge counts as finished; one cut elsewhere does not, and it is said', async () => {
    const t = await opened()
    const said = async (more: object) => {
      const args = { planId: old.planId, setupId: old.setupId, ...more }
      const { warnings = [] } = expectOk(await t.run('run.job.check', args)) as {
        warnings?: { rule?: string; planOperationId?: string }[]
      }
      return warnings.filter((w) => w.rule === 'cutBefore').map((w) => w.planOperationId)
    }
    const start = { from: OUTLINE, piece: 'same' }
    expect(await said(start)).toEqual([IN_THE_AIR])
    expect(await said({ ...start, piece: 'new' })).toEqual([])
    // DF1186: the operator says everything before the start is cut
    expect(await said({ ...start, piece: 'cut' })).toEqual([])

    const job = await t.job('run.job.start', { planId: old.planId, setupId: old.setupId, ...start })
    let failed: unknown
    void job.result.then((r) => (failed = r.isErr() ? r.unwrapErr() : undefined))
    const waits = () => ['toolChange', 'programPause'].includes(t.status().job?.phase ?? '')
    expect(await waitFor(() => failed !== undefined || waits())).toBe(true)
    expect(failed).toBeUndefined()
    const proven = (t.status().operationRecord!.stands ?? []).map((s) => s.operationId)
    expect(proven).toContain(ON_ITS_EDGE)
    expect(proven).not.toContain(IN_THE_AIR)
    // all that is no chamfer stays proven too
    expect(proven).toEqual(expect.arrayContaining(['planOp-13', 'planOp-14', 'planOp-16']))
    expectOk(await t.run('job.abort', { jobId: job.jobId }))
    await job.result
  })

  it('the first check after a launch waits for the part: where its edges are decides what counts', async () => {
    const t = await opened()
    const { evaluations } = t
    const { planState, evaluatePlan } = evaluations!
    let evaluated = false
    Object.assign(evaluations!, {
      planState: (...args: Parameters<NonNullable<typeof planState>>) =>
        evaluated ? planState!(...args) : { status: 'pending' },
      evaluatePlan: (...args: Parameters<NonNullable<typeof evaluatePlan>>) => {
        evaluated = true
        return evaluatePlan!(...args)
      },
    })
    const args = { planId: old.planId, setupId: old.setupId, from: OUTLINE, piece: 'same' }
    const read = async () =>
      (
        expectOk(await t.run('run.job.check', args)) as {
          warnings?: { rule?: string; planOperationId?: string }[]
        }
      ).warnings
        ?.filter((w) => w.rule === 'cutBefore')
        .map((w) => w.planOperationId)
    expect(await read()).toEqual([IN_THE_AIR])
    expect(evaluated).toBe(true)
    expect(await read()).toEqual([IN_THE_AIR])
  })
})
