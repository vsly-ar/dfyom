// @module-tag heavy
// Hardening DF691 through the run commands (docs/modes/run-operations.md
// #starting-past-an-unfinished-operation-hardening-df691): a stop and a start at the next, an agent's
// `from`, a later start after a finished operation, a start at a line. Pocket 2 (4 deep) lies
// round Pocket 1 (8 deep), so its trimmed links count on it.
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, setup, ui, waitFor } from './commands.fixture'

afterEach(closeClients)

const pocket = (length: string, width: string, depth: string) => ({
  shape: { kind: 'rectangle', center: ['50', '30'], length, width, cornerRadius: '4' },
  depth,
})

type T = Awaited<ReturnType<typeof setup>>

async function nested() {
  const t = await setup({
    region2d: true,
    part: async (s) => {
      await s.run('design.pocket.add', { partId: s.partId, ...pocket('40', '30', '8') })
      await s.run('design.pocket.add', { partId: s.partId, ...pocket('56', '40', '4') })
    },
  })
  const plan = t.s.plan(t.planId)
  const at = plan.setups.at(-1)!
  // the fixture's slow feeds are the user's own (never trimmed): back to the calculator's
  for (const o of at.operations)
    expectOk(
      await t.run(
        'plan.operation.update',
        {
          planId: t.planId,
          planOperationId: o.id,
          passes: [
            { feeds: { overrides: { spindleSpeed: null, feedRate: null, plungeRate: null } } },
          ],
        },
        ui,
      ),
    )
  expectOk(await t.open({ prepare: true }))
  const [first, second] = at.operations.map((o) => o.id)
  return { t, setupId: at.id, first: first!, second: second! }
}

/** Feed moves at the machine's X/Y maximum: the trimmed links (SM-13). */
const links = (lines: readonly string[]) => lines.filter((l) => /F5000\b/.test(l)).length

const checked = async (t: T, args: object) =>
  expectOk(await t.run('run.job.check', { planId: t.planId, program: true, ...args }, ui)) as {
    program: { lines: string[] }
    resume?: { programHash: string }
  }

/** Runs the job to its end, or until `stop` holds (then Stop). */
async function drive(t: T, args: object, stop?: () => boolean) {
  const { jobId, result } = await t.job('run.job.start', { planId: t.planId, ...args })
  let ended = false
  void result.then(() => (ended = true))
  let lines: readonly string[] = []
  for (;;) {
    const waits = () => ['toolChange', 'programPause'].includes(t.status().job?.phase ?? '')
    expect(await waitFor(() => ended || waits() || stop?.() === true)).toBe(true)
    lines = t.client.program(jobId)?.lines ?? lines
    if (ended) return { lines, result: await result }
    if (stop?.() === true) {
      expectOk(await t.run('job.abort', { jobId }))
      const end = await result
      expect(await waitFor(() => t.status().job === undefined)).toBe(true)
      expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
      return { lines, result: end }
    }
    expectOk(await t.run('run.job.continue', { zIsRight: true }))
    await waitFor(() => ended || !waits())
  }
}

describe('starting past an unfinished operation (DF691)', () => {
  it('stopped, then started at the next: no trimmed links over the stopped pocket; no stop line for its lines', async () => {
    const { t, setupId, first, second } = await nested()
    const whole = (await checked(t, { setupId })).program.lines
    expect(links(whole)).toBeGreaterThan(0)
    expectOk(await t.run('run.timeScale.set', { scale: 20 }))
    const inside = (id: string) => () => {
      const o = t.status().job?.operation
      return o?.id === id && o.phase === 'running' && o.progress > 0.1 && o.progress < 0.8
    }
    const run = await drive(t, { setupId }, inside(first))
    expect(links(run.lines)).toBeGreaterThan(0)
    expect(t.status().operationRecord!.operations[0]).toMatchObject({
      id: first,
      status: 'stopped',
    })
    const same = { setupId, from: second, piece: 'same' }
    const check = await checked(t, same)
    expect(links(check.program.lines)).toBe(0)
    const next = await drive(t, same, inside(second))
    // what was checked is what is streamed
    expect(next.lines).toEqual(check.program.lines)
    // its lines are not the full program's: it resumes at its start, not at a line
    const stopped = (id: string) =>
      t.status().operationRecord!.operations.find((x) => x.id === id && x.status === 'stopped')
    const [a, b] = [stopped(first), stopped(second)]
    expect(a?.stopLine).toBeDefined()
    expect(b).toMatchObject({ id: second, status: 'stopped' })
    expect(b!.stopLine).toBeUndefined()
    // a line inside pocket 2 with pocket 1 unfinished: refused, before anything moves
    const line = whole.findIndex((l) => l.includes('(Pocket 2)')) + 40
    const e = expectErrCode(
      await t.run(
        'run.job.check',
        { planId: t.planId, setupId, fromLine: line, piece: 'same' },
        ui,
      ),
      'plan.check',
    )
    expect(e.issues?.[0]?.rule).toBe('earlierUnfinished')
    // pocket 1 from where it stopped, then on: the full program, trimmed as made
    const resume = { planId: t.planId, setupId, fromLine: a!.stopLine, piece: 'same' }
    expectOk(await t.run('run.job.check', resume, ui))
  })

  it('an agent starts at the second operation: trimmed only once the first is done', async () => {
    const { t, setupId, first, second } = await nested()
    // no record: nothing is known
    expect(links((await checked(t, { setupId, from: second })).program.lines)).toBe(0)
    expectOk(await t.run('run.timeScale.set', { scale: 20 }))
    const running = () => {
      const o = t.status().job?.operation
      return o?.id === second && o.phase === 'running' && o.progress > 0.1
    }
    await drive(t, { setupId }, running)
    const done = t.status().operationRecord!.operations.filter((x) => x.id === first)
    expect(done.map((x) => x.status)).toEqual(done.map(() => 'done'))
    expectOk(await t.run('run.timeScale.set', { scale: 'max' }))
    const again = await drive(t, { setupId, from: second, piece: 'same' })
    expectOk(again.result as never)
    expect(links(again.lines)).toBeGreaterThan(0)
    // every operation done: the next start may be a new piece
    expect(links((await checked(t, { setupId, from: second })).program.lines)).toBe(0)
    // "Same" does not count a finished run (DF1692), only the operator's word
    const same = await checked(t, { setupId, from: second, piece: 'same' })
    expect(links(same.program.lines)).toBe(0)
    const said = await checked(t, { setupId, from: second, piece: 'cut' })
    expect(links(said.program.lines)).toBeGreaterThan(0)
  })

  it('no record: past a facing, the profile starts at the stock top; on its floor, or at a line, refused', async () => {
    // the test part: the pocket lies on the facing's floor, the profile round it at the stock top
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const s = t.s.plan(t.planId).setups.at(-1)!
    const ops = s.operations
    const start = (args: object) =>
      t.run('run.job.check', { planId: t.planId, setupId: s.id, ...args }, ui)
    expectOk(await start({ from: ops.at(-1)!.id }))
    const pocket = expectErrCode(await start({ from: ops.at(-2)!.id }), 'plan.check')
    expect(pocket.message).toContain(
      'start at Facing 1, or tick “Everything before this start is cut”',
    )
    const { lines } = (await checked(t, { setupId: s.id })).program
    const line = lines.findIndex((l) => l.includes('(Profile 1)')) + 1
    expect(line).toBeGreaterThan(1)
    const e = expectErrCode(await start({ fromLine: line }), 'plan.check')
    expect(e.issues?.[0]?.rule).toBe('earlierUnfinished')
    expect(e.message).toContain('Profile 1 would cut 1.5 mm deep')
  })
})

// DF696 (the same section): an earlier setup is there only as far as it is proven
describe('a setup whose earlier setup is not proven (DF696)', () => {
  it('without a record refused, naming the operation and its setup; after setup 1 it starts', async () => {
    const t = await setup({
      region2d: true,
      part: async (s) => {
        await s.run('design.facing.add', { partId: s.partId, on: 'stock.top', depth: '1.5' })
        await s.run('design.pocket.add', {
          partId: s.partId,
          on: 'facing1.floor',
          ...pocket('40', '30', '4'),
        })
      },
    })
    const { planId } = t
    const whole = t.s.plan(planId).setups.at(-1)!
    for (const o of whole.operations)
      expectOk(
        await t.run(
          'plan.operation.update',
          {
            planId,
            planOperationId: o.id,
            passes: [
              { feeds: { overrides: { spindleSpeed: null, feedRate: null, plungeRate: null } } },
            ],
          },
          ui,
        ),
      )
    const ids = whole.operations.slice(1).map((o) => o.id)
    const { setupId } = expectOk(
      await t.run('plan.setup.split', { planId, setupId: whole.id, planOperationIds: ids }, ui),
    ) as { setupId: string }
    expectOk(await t.open({ prepare: true, timeScale: 50 }))
    const checkedOnly = await t.run('run.job.check', { planId, setupId }, ui)
    const started = (await drive(t, { setupId })).result
    for (const refused of [checkedOnly, started]) {
      const e = expectErrCode(refused as typeof checkedOnly, 'plan.check')
      expect(e.message).toContain(
        `start at Facing 1 in ${whole.name}, or tick “Everything before this start is cut”`,
      )
      expect(e.issues[0]).toMatchObject({
        rule: 'earlierUnfinished',
        params: { after: `Facing 1 in ${whole.name}` },
      })
    }
    expect(t.status().job).toBeUndefined()
    // guard: the first setup starts with nothing proven, and proves itself for the second
    expect((await drive(t, { setupId: whole.id })).result.isOk()).toBe(true)
    expectOk(await t.run('run.job.check', { planId, setupId, piece: 'same' }, ui))
    expectErrCode(await t.run('run.job.check', { planId, setupId, piece: 'new' }, ui), 'plan.check')
  })
})
