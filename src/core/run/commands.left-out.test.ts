// @module-tag heavy
// RE6, DF1166: a run stopped in an app that still cut a chamfer the plan leaves out now resumes
// without it, counting on what it finished; a resume in the chamfer itself says why it cannot.
// Spec: docs/modes/edge-chamfers.md#chamfers-a-plan-does-not-cut
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { chamfer, pocket, rect } from '../design/edge-break.fixture'
import { deg, len, libraryInput } from '../library/library.fixture'
import { flat6 } from '../plan/plan.fixture'
import { closeClients, setup, waitFor } from './commands.fixture'

afterEach(closeClients)

describe('a run from before a chamfer was left out', () => {
  it('resumes after it, proven as far as it got; in it, it says why not', async () => {
    let evaluated = false
    const t = await setup({
      region2d: true,
      evaluations: true,
      evaluated: () => evaluated,
      part: async (s) => {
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
        for (const [kind, args] of [
          pocket(2, rect(50, 30, 40, 20, 4)),
          // takes the rim of the first pocket away
          pocket(2, rect(50, 30, 60, 40, 4)),
          chamfer('pocket1'),
          ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 50) }],
        ] as [string, object][])
          await s.run(`design.${kind}.add`, { partId: s.partId, ...args })
      },
    })
    const operations = t.s.plan(t.planId).setups.flatMap((x) => x.operations)
    const of = (id: string) => operations.find((o) => o.designOperationIds.includes(id))!.id
    const [edge, outline] = [of('edgeBreak1_edge1'), of('profile1')]
    expect(operations.map((o) => o.id).indexOf(edge)).toBeLessThan(
      operations.map((o) => o.id).indexOf(outline),
    )
    expectOk(await t.open({ prepare: true }))
    const first = await t.job('run.job.start', { planId: t.planId })
    let ended = false
    void first.result.then(() => (ended = true))
    const waits = () => ['toolChange', 'programPause'].includes(t.status().job?.phase ?? '')
    const at = () => t.status().job?.planOperationId === outline
    while (!at()) {
      expect(await waitFor(() => ended || waits() || at())).toBe(true)
      expect(ended).toBe(false)
      if (at()) break
      expectOk(await t.run('run.job.continue', { zIsRight: true }))
      await waitFor(() => ended || !waits() || at())
    }
    expectOk(await t.run('job.abort', { jobId: first.jobId }))
    expectErrCode(await first.result, 'op.aborted')
    expect(await waitFor(() => t.status().job === undefined)).toBe(true)
    const before = t.status().operationRecord!
    const done = before.operations.filter((o) => o.status === 'done').map((o) => o.id)
    expect(done).toContain(edge)

    // the app is updated: the plan's part says that edge is gone
    evaluated = true
    const start = { planId: t.planId, piece: 'same' }
    const inside = await t.job('run.job.start', { ...start, from: edge })
    const refused = expectErrCode(await inside.result, 'input.malformed')
    expect(refused.issues[0]?.rule).toBe('notCut')
    expect(refused.message).toMatch(/is not cut any more \(.+\): resume at another operation$/)
    // a line of the old program is not one of the new
    const line = await t.job('run.job.start', {
      ...start,
      fromLine: 40,
      programHash: before.programHash,
    })
    expect(expectErrCode(await line.result, 'input.malformed').issues[0]?.rule).toBe(
      'programChanged',
    )

    const resumed = await t.job('run.job.start', { ...start, from: outline })
    let failed: unknown
    void resumed.result.then((r) => (failed = r.isErr() ? r.unwrapErr() : undefined))
    expect(await waitFor(() => failed !== undefined || waits())).toBe(true)
    expect(failed).toBeUndefined()
    expect(t.status().job?.planOperationId).toBe(outline)
    const record = t.status().operationRecord!
    expect(record.operations.map((o) => o.id)).not.toContain(edge)
    // what the run cut before stays proven
    const proven = (record.stands ?? []).map((s) => s.operationId)
    expect(proven).toEqual(expect.arrayContaining(done.filter((id) => id !== edge)))
    expectOk(await t.run('job.abort', { jobId: resumed.jobId }))
    await resumed.result
  })
})
