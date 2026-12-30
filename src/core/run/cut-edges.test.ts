// @module-tag heavy
// DF1167: a real run knows which stretches of chamfer edges it cut, by its finished operations only,
// and the run mark keeps them.
// Spec: docs/modes/cut-state.md#which-edges-a-run-cut-df1167
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { chamfer, pocket, rect } from '../design/edge-break.fixture'
import { deg, len, libraryInput } from '../library/library.fixture'
import { flat6 } from '../plan/plan.fixture'
import { closeClients, setup, ui, waitFor } from './commands.fixture'

afterEach(closeClients)

const CHAMFER = 'edgeBreak1_edge1'

async function rimmed(virtualCutMarks: boolean) {
  const t = await setup({
    region2d: true,
    evaluations: true,
    evaluated: () => true,
    virtualCutMarks,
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
        pocket(3, rect(50, 30, 40, 20, 4)),
        chamfer('pocket1'),
        ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 50) }],
      ] as [string, object][])
        await s.run(`design.${kind}.add`, { partId: s.partId, ...args })
    },
  })
  const operations = t.s.plan(t.planId).setups.flatMap((x) => x.operations)
  const of = (id: string) => operations.find((o) => o.designOperationIds.includes(id))!.id
  const [edge, outline] = [of(CHAMFER), of('profile1')]
  expectOk(await t.open({ prepare: true, timeScale: 50 }))
  /** Runs the plan, to its end or until `lines` lines after the tool change of `stop`. */
  const run = async (args: object = {}, stop?: string, lines = 0) => {
    let first: number | undefined
    const job = await t.job('run.job.start', { planId: t.planId, ...args })
    let ended = false
    void job.result.then(() => (ended = true))
    const waits = () => ['toolChange', 'programPause'].includes(t.status().job?.phase ?? '')
    const at = () => {
      const now = t.status().job
      if (stop === undefined || now?.planOperationId !== stop) return false
      // its lines begin with the retract before its tool change: GRBL may still cut the operation
      // before it there, so that one is not finished until the run waits
      if (now.phase === 'toolChange') first ??= now.line
      if (first === undefined) return false
      return now.line >= first + lines
    }
    while (!ended && !at()) {
      expect(await waitFor(() => ended || waits() || at())).toBe(true)
      if (ended || at()) break
      expectOk(await t.run('run.job.continue', { zIsRight: true }))
      await waitFor(() => ended || !waits() || at())
    }
    if (stop !== undefined) {
      expectOk(await t.run('job.abort', { jobId: job.jobId }))
      expectErrCode(await job.result, 'op.aborted')
    } else expectOk(await job.result)
    expect(await waitFor(() => t.status().job === undefined)).toBe(true)
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
  }
  /**
   * The mark given now; undone, a marked unit is not in the next program. Not cleared: a resume
   * would count its operation as taken back (DF1688).
   */
  const mark = async () => {
    const { partId } = t.s
    const by = { cutByRun: t.planId }
    expectOk(await t.run('design.part.update', { partId, alreadyCut: ['edgeBreak1'], ...by }, ui))
    const made = t.d.doc.parts[partId]!.alreadyCutMarks!['edgeBreak1']!
    expectOk(await t.run('history.undo', {}, ui))
    expect(t.d.doc.parts[partId]!.alreadyCut).toBeUndefined()
    return made
  }
  return { t, edge, outline, run, mark }
}

describe('the edges a run cut (DF1167)', () => {
  it('a run to the end: the mark has them; its status does not', async () => {
    const { t, run, mark } = await rimmed(true)
    await run()
    expect(t.status().lastRun).not.toHaveProperty('cutEdges')
    const { cutEdges } = await mark()
    expect(Object.keys(cutEdges!)).toEqual([CHAMFER])
    expect(cutEdges![CHAMFER]!.whole).toBe(true)
    // the rim: on the pocket's outline, at the stock top
    const points = cutEdges![CHAMFER]!.runs.flat()
    expect(points.every((p) => p[2] === 0)).toBe(true)
    expect(Math.min(...points.map((p) => p[0]))).toBeCloseTo(30, 6)
    expect(Math.max(...points.map((p) => p[0]))).toBeCloseTo(70, 6)
  }, 120_000)

  it('stopped in the chamfer: none; finished by the resume from it: all', async () => {
    const { edge, run, mark } = await rimmed(true)
    await run({}, edge)
    expect((await mark()).cutEdges).toBeUndefined()
    await run({ from: edge, piece: 'same' })
    expect((await mark()).cutEdges![CHAMFER]!.whole).toBe(true)
  }, 120_000)

  it('stopped as the run goes on from the chamfer’s tool change: the pocket is finished (DF1302)', async () => {
    const { t, edge } = await rimmed(true)
    const job = await t.job('run.job.start', { planId: t.planId })
    const waiting = () => ['toolChange', 'programPause'].includes(t.status().job?.phase ?? '')
    for (;;) {
      expect(await waitFor(waiting)).toBe(true)
      const now = t.status().job
      const there = now?.phase === 'toolChange' && now.planOperationId === edge
      expectOk(await t.run('run.job.continue', { zIsRight: true }))
      // at once: the lines after the wait are not acknowledged yet
      if (there) break
      expect(await waitFor(() => !waiting())).toBe(true)
    }
    expectOk(await t.run('job.abort', { jobId: job.jobId }))
    expectErrCode(await job.result, 'op.aborted')
    const pocketId = t.s
      .plan(t.planId)
      .setups[0]!.operations.find((o) => o.designOperationIds.includes('pocket1'))!.id
    expect(t.status().lastRun).toMatchObject({ planOperationId: edge, finished: [pocketId] })
  }, 120_000)

  it('stopped after the chamfer and resumed there: all, from the run before', async () => {
    const { outline, run, mark } = await rimmed(true)
    // further in than GRBL's planner is long: the chamfer is surely finished
    await run({}, outline, 20)
    expect((await mark()).cutEdges![CHAMFER]!.whole).toBe(true)
    await run({ from: outline, piece: 'same' })
    expect((await mark()).cutEdges![CHAMFER]!.whole).toBe(true)
  }, 120_000)

  it('a simulation cuts none', async () => {
    const { run, mark } = await rimmed(false)
    await run()
    expect((await mark()).cutEdges).toBeUndefined()
  }, 120_000)
})
