import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { fail, Ok, Some, type Option } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { newProjectDoc } from '../project/document'
import type { ActionEvent } from './action-log'
import { getProject, renameProject } from './commands.fixture'
import type { JobProgress } from './context'
import { defineCommand } from './define'
import { createDispatcher, type DispatcherOptions } from './dispatcher'
import { createInProcessWorkers, jobGet, jobList, type WorkerTask } from './jobs'
import { createRegistry } from './registry'
import { agentSource, fakeClock, fakeIds, uiSource } from './testing'

const ui = uiSource()

const settle = () => new Promise((r) => setTimeout(r, 0))

/** Steps are released one at a time by the test via `step()`. */
function stepper() {
  const waiting: (() => void)[] = []
  return {
    wait: () => new Promise<void>((r) => waiting.push(r)),
    /** How many handlers are parked in `wait()` (not in a checkpoint). */
    pending: () => waiting.length,
    step: async () => {
      while (waiting.length === 0) await settle()
      waiting.shift()?.()
      await settle()
    },
  }
}

const double: WorkerTask<number, number> = {
  name: 'test.double',
  lane: 'toolpath',
  input: z.number(),
  output: z.number(),
  timeoutMs: 1000,
  run: async (n) => Ok(n * 2),
}

function setup(opts: Partial<DispatcherOptions> = {}) {
  const s = stepper()
  const clock = fakeClock(0)
  // Each step: wait for the test, report progress, then a checkpoint (where pause/abort act).
  const generate = defineCommand({
    kind: 'job',
    name: 'plan.toolpath.generate',
    summary: 'Generate toolpaths (test job).',
    title: () => 'Generate toolpaths',
    machine: false,
    args: z.object({ steps: z.number().int() }),
    result: z.object({ name: z.string(), doubled: z.number() }),
    async run(doc, args, ctx) {
      for (let i = 0; i < args.steps; i++) {
        await s.wait()
        clock.advance(40)
        ctx.progress({ done: i + 1, total: args.steps })
        await ctx.checkpoint()
      }
      const doubled = await ctx.services.workers.run(double, args.steps, ctx)
      if (doubled.isErr()) return doubled
      return Ok({ name: doc.name, doubled: doubled.unwrap() })
    },
  })
  // Several concurrent checkpoints in one job (e.g. parallel sub-tasks).
  const parallel = defineCommand({
    kind: 'job',
    name: 'plan.toolpath.check',
    summary: 'Check toolpaths in parallel (test job).',
    title: () => 'Check toolpaths',
    machine: false,
    args: z.object({}),
    result: z.null(),
    async run(_doc, _args, ctx) {
      await s.wait()
      await Promise.all([ctx.checkpoint(), ctx.checkpoint(), ctx.checkpoint()])
      return Ok(null)
    },
  })
  const registry = expectOk(
    createRegistry({ commands: [renameProject, generate, parallel], queries: [getProject] }),
  )
  const d = createDispatcher({
    registry,
    doc: newProjectDoc({ name: 'Bracket', unitSystem: 'mm' }),
    ids: fakeIds(),
    clock,
    progressIntervalMs: 100,
    ...opts,
  })
  const events: ActionEvent[] = []
  d.log.subscribe({}, (e) => events.push(e))
  const startNamed = async (name: string, args: unknown) => {
    const out = expectOk(await d.dispatch(name, args, ui))
    const { jobId } = out.value as { jobId: string }
    return d.job(jobId).unwrap()
  }
  const start = (steps: number) => startNamed('plan.toolpath.generate', { steps })
  const control = async (verb: 'pause' | 'resume' | 'abort', jobId: string) =>
    expectOk(await d.dispatch(`job.${verb}`, { jobId }, ui))
  return { d, s, events, start, startNamed, control }
}

const shape = (e: ActionEvent) =>
  e.type === 'job' ? `job:${e.state}` : e.type === 'command' ? e.name : e.type

describe('jobs', () => {
  it('dispatch returns { jobId } at once and releases the queue', async () => {
    const { d, s, events, start } = setup()
    const job = await start(1)
    expect(job.state).toBe('running')
    expect(job.startRevision).toBe(0)
    expectOk(await d.dispatch('project.name.update', { name: 'Plate' }, ui)) // not blocked
    await s.step()
    const r = expectOk(await job.result)
    expect(r).toEqual({ name: 'Bracket', doubled: 2 }) // snapshot at start, worker port used
    expect(job.state).toBe('finished')
    expect(events.map(shape)).toEqual([
      'plan.toolpath.generate',
      'job:started',
      'project.name.update',
      'job:finished',
    ])
    expect(events.at(-1)).toMatchObject({ outcome: { ok: true, value: r } })
  })

  it('progress is a throttled stream; the latest value is always available', async () => {
    const { s, start } = setup()
    const job = await start(5)
    const ticks: JobProgress[] = []
    job.onProgress((p) => ticks.push(p))
    for (let i = 0; i < 5; i++) await s.step()
    await job.result
    // 40 ms per step, 100 ms interval: t=40 emitted, 80/120 throttled, 160 emitted, 200 complete
    expect(ticks.map((p) => p.done)).toEqual([1, 4, 5])
    expect(job.progress).toEqual({ done: 5, total: 5 })
  })

  it('pause parks the handler in its next checkpoint; resume continues', async () => {
    const { s, events, start, control } = setup()
    const job = await start(2)
    expect((await control('pause', job.id)).value).toEqual({ state: 'paused' })
    await s.step() // step 1 runs, then the handler reaches the checkpoint and parks there
    await settle()
    expect(job.state).toBe('paused')
    expect(job.progress?.done).toBe(1)
    expect(s.pending()).toBe(0) // not waiting for step 2: held in checkpoint()
    await control('resume', job.id)
    await settle()
    expect(s.pending()).toBe(1) // passed the checkpoint, now waits for step 2
    await s.step()
    expectOk(await job.result)
    expect(events.map(shape)).toEqual([
      'plan.toolpath.generate',
      'job:started',
      'job.pause',
      'job:paused',
      'job.resume',
      'job:resumed',
      'job:finished',
    ])
  })

  it('abort wakes a handler parked in checkpoint and ends with op.aborted', async () => {
    const { s, start, control } = setup()
    const job = await start(3)
    await control('pause', job.id)
    await s.step()
    await settle()
    expect(s.pending()).toBe(0) // parked in checkpoint()
    await control('abort', job.id)
    expectErrCode(await job.result, 'op.aborted')
    expect(job.state).toBe('finished')
    // Control of a finished job is a no-op reporting its state.
    expect((await control('resume', job.id)).value).toEqual({ state: 'finished' })
  })

  it('resume wakes all concurrent checkpoints', { timeout: 1000 }, async () => {
    const { s, startNamed, control } = setup()
    const job = await startNamed('plan.toolpath.check', {})
    await control('pause', job.id)
    await s.step()
    await control('resume', job.id)
    expectOk(await job.result)
  })

  it('abort wakes all concurrent checkpoints', { timeout: 1000 }, async () => {
    const { s, startNamed, control } = setup()
    const job = await startNamed('plan.toolpath.check', {})
    await control('pause', job.id)
    await s.step()
    await control('abort', job.id)
    expectErrCode(await job.result, 'op.aborted')
  })

  it('unknown job ids are rejected', async () => {
    const { d } = setup()
    const e = expectErrCode(
      await d.dispatch('job.abort', { jobId: 'job-x' }, ui),
      'input.malformed',
    )
    expect(e.issues[0]).toMatchObject({ path: ['jobId'], rule: 'unknownJob' })
  })

  it('finished jobs are evicted beyond the retention limit', async () => {
    const { d, s, start } = setup({ maxFinishedJobs: 1 })
    const first = await start(1)
    await s.step()
    await first.result
    const second = await start(1)
    await s.step()
    await second.result
    expect(d.job(first.id).isNone()).toBe(true)
    expect(d.job(second.id).isSome()).toBe(true)
    const e = expectErrCode(
      await d.dispatch('job.abort', { jobId: first.id }, ui),
      'input.malformed',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'unknownJob' })
  })

  it('the follow-up document command uses startRevision: conflict if the inputs changed', async () => {
    const { d, s, start } = setup()
    const agent = agentSource()
    const job = await start(1)
    expectOk(await d.dispatch('project.name.update', { name: 'Changed' }, ui))
    await s.step()
    const r = expectOk(await job.result) as { name: string }
    expectErrCode(
      await d.dispatch('project.name.update', { name: r.name }, agent, {
        expectedRevision: job.startRevision,
      }),
      'command.conflict',
    )
  })
})

// Pause policies (hardening DF82): docs/architecture/commands.md#pausing-a-job
// docs/architecture/commands.md#ready-before-finished
describe('a job that is ready before it is finished', () => {
  function early() {
    const s = stepper()
    const docs: string[] = []
    const events: ActionEvent[] = []
    const job = defineCommand({
      kind: 'job',
      name: 'plan.toolpath.generate',
      summary: 'Generate toolpaths (test job).',
      title: () => 'Generate toolpaths',
      machine: false,
      args: z.object({}),
      result: z.object({ rest: z.string() }),
      async run(_doc, _args, ctx) {
        ctx.onDocument((doc) => void docs.push(doc.name))
        await s.wait()
        ctx.ready({ rest: 'running' })
        await s.wait()
        return Ok({ rest: ctx.signal.aborted ? 'stopped' : 'done' })
      },
    })
    const d = createDispatcher({
      registry: expectOk(createRegistry({ commands: [renameProject, job], queries: [getProject] })),
      doc: newProjectDoc({ name: 'A', unitSystem: 'mm' }),
      ids: fakeIds(),
    })
    d.log.subscribe({}, (e) => void events.push(e))
    const start = async () =>
      (expectOk(await d.dispatch('plan.toolpath.generate', {}, ui)).value as { jobId: string })
        .jobId
    const info = (jobId: string) =>
      expectOk(d.query('job.get', { jobId }, ui)).value as Record<string, unknown>
    const states = () => events.flatMap((e) => (e.type === 'job' ? [e.state] : []))
    return { s, d, start, info, states, docs }
  }

  it('job.get carries the result while it runs on; its end has the full one', async () => {
    const x = early()
    const jobId = await x.start()
    expect(x.info(jobId)).not.toHaveProperty('ready')
    await x.s.step()
    expect(x.info(jobId)).toMatchObject({ state: 'running', ready: { rest: 'running' } })
    expect(x.states()).toEqual(['started', 'ready'])
    await x.s.step()
    expect(expectOk(await x.d.job(jobId).unwrap().result)).toEqual({ rest: 'done' })
    expect(x.info(jobId)).toMatchObject({ state: 'finished' })
    expect(x.info(jobId)).not.toHaveProperty('ready')
    expect(x.states()).toEqual(['started', 'ready', 'finished'])
  })

  it('aborted before ready it is aborted; after it the result it has counts', async () => {
    const x = early()
    const a = await x.start()
    await x.d.dispatch('job.abort', { jobId: a }, ui)
    await x.s.step()
    expect(x.info(a)).not.toHaveProperty('ready')
    await x.s.step()
    expectErrCode(await x.d.job(a).unwrap().result, 'op.aborted')
    const b = await x.start()
    await x.s.step()
    await x.d.dispatch('job.abort', { jobId: b }, ui)
    await x.s.step()
    expect(expectOk(await x.d.job(b).unwrap().result)).toEqual({ rest: 'stopped' })
  })

  it('onDocument follows commits and undo until the job ends', async () => {
    const x = early()
    const jobId = await x.start()
    expectOk(await x.d.dispatch('project.name.update', { name: 'B' }, ui))
    expectOk(await x.d.dispatch('history.undo', {}, ui))
    expect(x.docs).toEqual(['B', 'A'])
    await x.s.step()
    await x.s.step()
    await x.d.job(jobId).unwrap().result
    expectOk(await x.d.dispatch('project.name.update', { name: 'C' }, ui))
    expect(x.docs).toEqual(['B', 'A'])
  })
})

describe('job pause policies', () => {
  /** A job with `policy`; `hold`/`resume` count the handler calls, `release` ends it. */
  function policySetup(pause: 'refuse' | 'handled', holdFails = false) {
    let release: () => void = () => {}
    let registered = false
    let adopt: (paused: boolean) => void = () => {}
    const calls: string[] = []
    const job = defineCommand({
      kind: 'job',
      name: 'run.test.cycle',
      summary: 'A machine-like cycle (test job).',
      title: () => 'Cycle',
      machine: false,
      pause:
        pause === 'refuse' ? { kind: 'refuse', message: 'cannot pause this' } : { kind: 'handled' },
      args: z.object({ register: z.boolean() }),
      result: z.null(),
      async run(_doc, args, ctx) {
        const off = args.register
          ? ctx.onPause({
              hold: () => {
                calls.push('hold')
                return Promise.resolve(
                  holdFails ? fail('run.state', 'no hold') : Ok<void>(undefined),
                )
              },
              resume: () => {
                calls.push('resume')
                return Promise.resolve(Ok<void>(undefined))
              },
            })
          : undefined
        adopt = ctx.adoptPause
        registered = args.register
        await new Promise<void>((r) => (release = r))
        off?.()
        return Ok(null)
      },
    })
    const registry = expectOk(createRegistry({ commands: [job], queries: [] }))
    const d = createDispatcher({
      registry,
      doc: newProjectDoc({ name: 'P', unitSystem: 'mm' }),
      ids: fakeIds(),
      clock: fakeClock(0),
    })
    const events: ActionEvent[] = []
    d.log.subscribe({}, (e) => events.push(e))
    const start = async (register = true) => {
      const { jobId } = expectOk(await d.dispatch('run.test.cycle', { register }, ui)).value as {
        jobId: string
      }
      while (registered !== register) await settle()
      return d.job(jobId).unwrap()
    }
    return { d, events, calls, start, release: () => release(), adopt: (p: boolean) => adopt(p) }
  }

  it('refuse: job.pause fails job.notPausable, the job runs on; job.list marks it', async () => {
    const t = policySetup('refuse')
    const job = await t.start()
    const e = expectErrCode(
      await t.d.dispatch('job.pause', { jobId: job.id }, ui),
      'job.notPausable',
    )
    expect(e.message).toBe('cannot pause this')
    expect(job.state).toBe('running')
    expect(job.pausable).toBe(false)
    const list = expectOk(t.d.query('job.list', {}, ui)).value as { jobs: { pausable?: false }[] }
    expect(list.jobs[0]?.pausable).toBe(false)
    expect(t.events.map(shape)).not.toContain('job:paused')
    t.release()
    expectOk(await job.result)
  })

  it('handled: paused only after the handler holds; resume calls it before running', async () => {
    const t = policySetup('handled')
    const job = await t.start()
    expect(job.pausable).toBe(true)
    expect((await t.d.dispatch('job.pause', { jobId: job.id }, ui)).unwrap().value).toEqual({
      state: 'paused',
    })
    expect(t.calls).toEqual(['hold'])
    expect(job.state).toBe('paused')
    expect((await t.d.dispatch('job.resume', { jobId: job.id }, ui)).unwrap().value).toEqual({
      state: 'running',
    })
    expect(t.calls).toEqual(['hold', 'resume'])
    t.release()
    expectOk(await job.result)
    // the dispatch event first, then the lifecycle event, as for every job
    expect(t.events.map(shape)).toEqual([
      'run.test.cycle',
      'job:started',
      'job.pause',
      'job:paused',
      'job.resume',
      'job:resumed',
      'job:finished',
    ])
  })

  // DF82: a hold the machine reports that DFYOM did not send (its hold button, its safety door)
  it('handled: an adopted hold pauses the job; job.resume resumes it through the handler', async () => {
    const t = policySetup('handled')
    const job = await t.start()
    t.adopt(true)
    expect(job.state).toBe('paused')
    expect((await t.d.dispatch('job.resume', { jobId: job.id }, ui)).unwrap().value).toEqual({
      state: 'running',
    })
    expect(t.calls).toEqual(['resume'])
    // the machine's own cycle start after an adopted (or own) hold: running again
    t.adopt(true)
    t.adopt(false)
    expect(job.state).toBe('running')
    expect(t.calls).toEqual(['resume'])
    t.release()
    expectOk(await job.result)
    expect(t.events.map(shape)).toEqual([
      'run.test.cycle',
      'job:started',
      'job:paused',
      'job.resume',
      'job:resumed',
      'job:paused',
      'job:resumed',
      'job:finished',
    ])
  })

  it('refuse: adoptPause does nothing', async () => {
    const t = policySetup('refuse')
    const job = await t.start()
    t.adopt(true)
    expect(job.state).toBe('running')
    t.release()
    expectOk(await job.result)
  })

  it('handled: a failed hold fails job.pause and leaves the job running', async () => {
    const t = policySetup('handled', true)
    const job = await t.start()
    expectErrCode(await t.d.dispatch('job.pause', { jobId: job.id }, ui), 'run.state')
    expect(job.state).toBe('running')
    t.release()
    expectOk(await job.result)
  })

  it('handled: with nothing to hold right now, job.pause fails job.notPausable', async () => {
    const t = policySetup('handled')
    const job = await t.start(false)
    expectErrCode(await t.d.dispatch('job.pause', { jobId: job.id }, ui), 'job.notPausable')
    expect(job.state).toBe('running')
    t.release()
    expectOk(await job.result)
  })
})

describe('job.get and job.list', () => {
  const info = (d: ReturnType<typeof setup>['d'], jobId: string) =>
    expectOk(d.query('job.get', { jobId }, agentSource())).value

  it('job.get reports a running job with progress and start revision, then its outcome', async () => {
    const { d, s, start } = setup()
    expectOk(await d.dispatch('project.name.update', { name: 'Plate' }, ui))
    const job = await start(2)
    await s.step()
    expect(info(d, job.id)).toEqual({
      jobId: job.id,
      name: 'plan.toolpath.generate',
      state: 'running',
      progress: { done: 1, total: 2 },
      startRevision: 1,
    })
    await s.step()
    await job.result
    expect(info(d, job.id)).toMatchObject({
      state: 'finished',
      progress: { done: 2, total: 2 },
      outcome: { ok: true, value: { name: 'Plate', doubled: 4 } },
    })
  })

  it('an aborted job reports its error outcome as wire data', async () => {
    const { d, s, start, control } = setup()
    const job = await start(3)
    await control('abort', job.id)
    await s.step() // the handler reaches its checkpoint, which throws
    await job.result
    const got = info(d, job.id) as { outcome: { ok: boolean; error: { code: string } } }
    expect(got.outcome.ok).toBe(false)
    expect(got.outcome.error.code).toBe('op.aborted')
  })

  it('unknown ids are input.malformed (rule unknownJob)', () => {
    const { d } = setup()
    const e = expectErrCode(d.query('job.get', { jobId: 'job-x' }, ui), 'input.malformed')
    expect(e.issues[0]).toMatchObject({ path: ['jobId'], rule: 'unknownJob' })
  })

  it('job.list lists running and retained finished jobs, oldest first', async () => {
    const { d, s, start } = setup()
    expect(expectOk(d.query('job.list', {}, ui)).value).toEqual({ jobs: [] })
    const first = await start(1)
    await s.step()
    await first.result
    const second = await start(1)
    const { jobs } = expectOk(d.query('job.list', {}, ui)).value as {
      jobs: { jobId: string; state: string }[]
    }
    expect(jobs.map((j) => [j.jobId, j.state])).toEqual([
      [first.id, 'finished'],
      [second.id, 'running'],
    ])
    await s.step()
    await second.result
  })

  it('job queries need a dispatcher (no job directory → internal.unexpected)', () => {
    const doc = newProjectDoc({ name: 'x', unitSystem: 'mm' })
    const ctx = { source: ui, services: { workers: createInProcessWorkers() } }
    expectErrCode(jobGet.run(doc, { jobId: 'job-1' }, ctx), 'internal.unexpected')
    expectErrCode(jobList.run(doc, {}, ctx), 'internal.unexpected')
  })
})

describe('createInProcessWorkers', () => {
  const ctl = () => ({ signal: new AbortController().signal, progress: () => {} })
  const task = <I, O>(over: Partial<WorkerTask<I, O>> & Pick<WorkerTask<I, O>, 'run'>) =>
    ({
      name: 'test.task',
      lane: 'toolpath',
      input: z.unknown(),
      output: z.unknown(),
      timeoutMs: 1000,
      ...over,
    }) as WorkerTask<I, O>

  it('checks the output with the task schema: a mismatch is internal.unexpected', async () => {
    const t = task<number, number>({ output: z.number(), run: () => Ok('nope' as never) })
    expectErrCode(await createInProcessWorkers().run(t, 1, ctl()), 'internal.unexpected')
  })

  it('clones the input like the real boundary: a model instance fails the input schema', async () => {
    class Model {
      constructor(readonly value: Option<number>) {}
      double() {
        return this.value.map((v) => v * 2)
      }
    }
    const t = task<Model, number>({
      input: z.object({ value: z.number() }) as never,
      run: (m) => Ok((m as unknown as { value: number }).value),
    })
    expectErrCode(
      await createInProcessWorkers().run(t, new Model(Some(2)), ctl()),
      'input.malformed',
    )
    // clone: false passes the very same object through
    const m = new Model(Some(2))
    const raw = task<Model, Model>({ run: (x) => Ok(x) })
    expect(expectOk(await createInProcessWorkers({ clone: false }).run(raw, m, ctl()))).toBe(m)
  })

  it('cloned errors keep their code; an aborted signal is op.aborted before running', async () => {
    const t = task<null, null>({ run: () => fail('plan.check', 'no fit', { where: 'x' }) })
    const e = expectErrCode(await createInProcessWorkers().run(t, null, ctl()), 'plan.check')
    expect(e.frames[0]?.where).toBe('x')
    const ac = new AbortController()
    ac.abort()
    let ran = false
    const never = task<null, null>({
      run: () => {
        ran = true
        return Ok(null)
      },
    })
    expectErrCode(
      await createInProcessWorkers().run(never, null, { signal: ac.signal, progress: () => {} }),
      'op.aborted',
    )
    expect(ran).toBe(false)
  })

  it('a geometry task without a solids loader fails with internal.unexpected', async () => {
    const t = task<null, null>({
      lane: 'geometry',
      run: async (_i, c) => (await c.solids()).map(() => null),
    })
    expectErrCode(await createInProcessWorkers().run(t, null, ctl()), 'internal.unexpected')
  })

  it('steps report progress and abort through the signal', async () => {
    const ticks: JobProgress[] = []
    const ac = new AbortController()
    const t = task<null, number>({
      run: (_i, c) => {
        expectOk(c.steps.step({ done: 1, total: 2 }))
        ac.abort()
        return c.steps.step({ done: 2, total: 2 }).map(() => 2)
      },
    })
    const r = await createInProcessWorkers().run(t, null, {
      signal: ac.signal,
      progress: (p) => ticks.push(p),
    })
    expectErrCode(r, 'op.aborted')
    expect(ticks).toEqual([{ done: 1, total: 2 }])
  })
})
