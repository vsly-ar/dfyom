// @module-tag heavy
// DF1352: a generation is ready with its toolpaths and their checks; the trials of the notes go on
// after it, nobody waits for them, and what an edit stops is made after the next Apply.
// Spec: docs/architecture/workers.md#the-trials-after-the-toolpaths-df1352
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import type { ActionEvent } from '../commands/action-log'
import { createInProcessWorkers, type TaskAbout, type WorkerPort } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { PlanWarning } from '../plan/checks'
import { opsOf, planSetup } from '../plan/plan.fixture'
import { createToolpathCache } from './cache'

const port = nodeRegion2d()
const ui = uiSource()

/** Tasks matched by `held` wait until `open()`; an abort ends them. Counts the generations run. */
function gate() {
  const inner = createInProcessWorkers({ region2d: () => Ok(port) })
  const state = { held: (_name: string, _background: boolean) => false as boolean }
  const waiting: (() => void)[] = []
  const runs: { name: string; background: boolean; about?: TaskAbout }[] = []
  const workers: WorkerPort = {
    async run(task, input, ctl) {
      const background = ctl.background === true
      runs.push({
        name: task.name,
        background,
        ...(ctl.about === undefined ? {} : { about: ctl.about }),
      })
      if (state.held(task.name, background))
        await new Promise<void>((r) => {
          waiting.push(r)
          ctl.signal.addEventListener('abort', () => r(), { once: true })
        })
      return inner.run(task, input, ctl)
    },
  }
  return {
    workers,
    runs,
    hold: (held: typeof state.held) => void (state.held = held),
    /** Resolves once a held task waits. */
    async reached() {
      while (waiting.length === 0) await new Promise((r) => setTimeout(r, 5))
    },
    open() {
      state.held = () => false
      for (const w of waiting.splice(0)) w()
    },
  }
}

/** A board with an adaptive pocket cut in small steps: its plain passes are compared (DF1279). */
async function board(opts: { clamped?: boolean } = {}) {
  const g = gate()
  const written: string[] = []
  const events: ActionEvent[] = []
  const s = await planSetup({
    part: false,
    services: {
      region2d: port,
      toolpaths: createToolpathCache(),
      workers: g.workers,
      exportFiles: {
        write(target, text) {
          written.push(text)
          return Promise.resolve(Ok({ filePath: target }))
        },
      },
    },
    stock: {
      name: 'Walnut',
      shape: 'block' as const,
      length: '120',
      width: '90',
      thickness: '12',
      material: { name: 'walnut', class: 'hardwood' },
    },
  })
  const pocket = (x: string) =>
    s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: [x, '45'], length: '30', width: '30', cornerRadius: '4' },
      depth: '6',
    })
  await pocket('32')
  await pocket('86')
  // the outline runs under the clamp below
  if (opts.clamped === true)
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['60', '45'], length: '104', width: '74' },
      side: 'outside',
    })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  if (opts.clamped === true) {
    const items = [{ kind: 'toeClamp', edge: 'uMin', at: '45', top: '12', grip: '10' }]
    await s.run('plan.workholding.set', { planId, setupId: s.plan(planId).setups[0]!.id, items })
  }
  const [first, second] = opsOf(s.plan(planId)).map((o) => o.id) as [string, string]
  const adaptive = (planOperationId: string, stepover: string) =>
    s.run('plan.operation.update', {
      planId,
      planOperationId,
      passes: [
        {
          type: 'clear',
          params: { clearing: 'adaptive' },
          feeds: { overrides: { stepover, stepdown: '1' } },
        },
      ],
    })
  await adaptive(first, '0.4')
  await s.run('project.apply', {})
  s.d.log.subscribe({}, (e) => void events.push(e))
  const start = async (args: object = {}) =>
    ((await s.run('plan.toolpath.generate', { planId, ...args })) as { jobId: string }).jobId
  return {
    ...g,
    s,
    planId,
    first,
    second,
    adaptive,
    written,
    start,
    result: (jobId: string) => s.d.job(jobId).unwrap().result,
    info: (jobId: string) =>
      expectOk(s.d.query('job.get', { jobId }, ui)).value as {
        state: string
        ready?: { operations: { status: string }[]; trials: string }
        progress?: { done: number; total: number; label?: string }
      },
    states: (jobId: string) =>
      events.flatMap((e) => (e.type === 'job' && e.jobId === jobId ? [e.state] : [])),
    warnings: () =>
      (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings,
    note() {
      return this.warnings().some((w) => w.rule === 'adaptiveSlower')
    },
    current: () =>
      [first, second].every(
        (planOperationId) =>
          !(s.query('plan.toolpath.get', { planId, planOperationId }) as { stale: boolean }).stale,
      ),
    exports: () => s.d.dispatch('plan.export', { planId, target: '/out/plan.nc' }, ui),
  }
}

describe('toolpaths before the trials (DF1352)', () => {
  it('is ready with toolpaths and checks while the trials run; their note comes at the end', async () => {
    const x = await board()
    x.hold((_, background) => background)
    const jobId = await x.start()
    await x.reached()
    const info = x.info(jobId)
    expect(info.state).toBe('running')
    expect(info.ready).toMatchObject({
      operations: [{ status: 'generated' }, { status: 'generated' }],
      trials: 'running',
    })
    expect(info.progress).toMatchObject({ done: 2, label: 'Cuts compared' })
    expect(x.states(jobId)).toEqual(['started', 'ready'])
    expect(x.current()).toBe(true)
    expect(x.note()).toBe(false)
    // nothing of the plan waits: Apply does not count it as running
    expect((x.s.query('project.pending.get', {}) as { applying: string[] }).applying).toEqual([])
    x.open()
    expect(expectOk(await x.result(jobId))).toMatchObject({ trials: 'done' })
    expect(x.info(jobId)).not.toHaveProperty('ready')
    expect(x.states(jobId)).toEqual(['started', 'ready', 'finished'])
    expect(x.note()).toBe(true)
    // DF1684: the log names each generation's operation and setup, and the trials as such
    const made = x.runs.filter((r) => r.name === 'toolpath.generate')
    const own = made.filter((r) => !r.background).map((r) => r.about)
    const { setups } = x.s.plan(x.planId)
    expect(own).toEqual(
      setups[0]!.operations.map((o) => ({
        operation: o.id,
        cuts: o.designOperationIds.join(', '),
        setup: setups[0]!.id,
        trial: false,
      })),
    )
    const trials = made.filter((r) => r.background)
    expect(trials.length).toBeGreaterThan(0)
    for (const t of trials) expect(t.about).toMatchObject({ setup: setups[0]!.id, trial: true })
  }, 120_000)

  it('exports while the trials run, without generating anything again', async () => {
    const x = await board()
    x.hold((_, background) => background)
    const jobId = await x.start()
    await x.reached()
    const before = x.runs.filter((r) => r.name === 'toolpath.generate').length
    expectOk(await x.exports())
    expect(x.written).toHaveLength(1)
    expect(x.runs.filter((r) => r.name === 'toolpath.generate')).toHaveLength(before)
    expect(x.info(jobId).state).toBe('running')
    x.open()
    expectOk(await x.result(jobId))
  }, 120_000)

  it('no export slips through between the toolpaths and their checks', async () => {
    const x = await board({ clamped: true })
    x.hold((name, background) => name === 'plan.check' || background)
    const jobId = await x.start()
    await x.reached()
    // the toolpaths are made, the checks are not
    expect(x.current()).toBe(true)
    expect(x.info(jobId).ready).toBeUndefined()
    expect(x.states(jobId)).toEqual(['started'])
    const refused = expectErrCode(await x.exports(), 'plan.check')
    expect(x.written).toEqual([])
    // whoever asks meanwhile gets the errors with the toolpaths, never toolpaths alone
    const errors = () =>
      x
        .warnings()
        .filter((w) => w.severity === 'error')
        .map((w) => w.message)
    const early = errors()
    expect(early.length).toBeGreaterThan(0)
    x.open()
    x.hold((_, background) => background)
    while (x.info(jobId).ready === undefined && x.info(jobId).state !== 'finished')
      await new Promise((r) => setTimeout(r, 5))
    expect(errors()).toEqual(early)
    expect(expectErrCode(await x.exports(), 'plan.check').message).toBe(refused.message)
    expect(x.written).toEqual([])
    x.open()
    expectOk(await x.result(jobId))
  }, 120_000)

  it('an edit stops the trials and keeps the toolpaths; one that changes no cut does not', async () => {
    const x = await board()
    x.hold((_, background) => background)
    const jobId = await x.start()
    await x.reached()
    await x.s.run('plan.update', { planId: x.planId, name: 'Renamed' })
    await new Promise((r) => setTimeout(r, 50))
    expect(x.info(jobId).state).toBe('running')
    await x.adaptive(x.second, '0.4')
    const r = expectOk(await x.result(jobId)) as { trials: string; operations: object[] }
    expect(r.trials).toBe('stopped')
    expect(r.operations).toHaveLength(2)
    x.open()
    // taken back, every toolpath is there; the next Generate only compares
    await x.s.d.dispatch('history.undo', {}, ui)
    expect(x.current()).toBe(true)
    expect(x.note()).toBe(false)
    expect(expectOk(await x.result(await x.start()))).toMatchObject({
      operations: [{ status: 'cached' }, { status: 'cached' }],
      trials: 'done',
    })
    expect(x.note()).toBe(true)
  }, 120_000)

  it('a newer Apply aborts the trials, not the generation that waits for them', async () => {
    const x = await board()
    x.hold((_, background) => background)
    const jobId = await x.start()
    await x.reached()
    await x.s.run('design.pocket.update', {
      partId: x.s.partId,
      operationId: 'pocket2',
      depth: '7',
    })
    const [applied] = ((await x.s.run('project.apply', {})) as { jobIds: string[] }).jobIds
    expect(expectOk(await x.result(jobId))).toMatchObject({ trials: 'stopped' })
    while (x.info(applied!).ready === undefined) await new Promise((r) => setTimeout(r, 5))
    await x.s.run('design.pocket.update', {
      partId: x.s.partId,
      operationId: 'pocket2',
      depth: '8',
    })
    await x.s.run('project.apply', {})
    expect(expectOk(await x.result(applied!))).toMatchObject({ trials: 'stopped' })
    x.open()
  }, 120_000)

  it('a newer generation takes the trials over; one of a single operation waits for them', async () => {
    const x = await board()
    x.hold((_, background) => background)
    const first = await x.start()
    await x.reached()
    const one = await x.start({ planOperationIds: [x.second] })
    while (x.info(one).ready === undefined) await new Promise((r) => setTimeout(r, 5))
    const made = x.runs.length
    await new Promise((r) => setTimeout(r, 50))
    expect(x.runs).toHaveLength(made) // it compares nothing beside the first
    expect(x.info(first).state).toBe('running')
    const second = await x.start()
    expect(expectOk(await x.result(first))).toMatchObject({ trials: 'stopped' })
    x.open()
    expect(expectOk(await x.result(second))).toMatchObject({ trials: 'done' })
    expectOk(await x.result(one))
    expect(x.note()).toBe(true)
  }, 120_000)

  it('Cancel: before ready the job is aborted, after it the toolpaths stay the result', async () => {
    const x = await board()
    x.hold((name) => name === 'plan.check')
    const early = await x.start()
    await x.reached()
    await x.s.run('job.abort', { jobId: early })
    expectErrCode(await x.result(early), 'op.aborted')
    x.open()
    x.hold((_, background) => background)
    const late = await x.start()
    await x.reached()
    await x.s.run('job.abort', { jobId: late })
    expect(expectOk(await x.result(late))).toMatchObject({ trials: 'stopped' })
  }, 120_000)
})
