// Code mode's script runner over a fake sandbox and session: refusals, limits, results, busy,
// cancellation. (The real sandbox: src/main/script/sandbox.test.ts; end to end with the undo
// group: src/main/mcp/execute.test.ts.) Spec: docs/architecture/llm-api.md#scripts
import { describe, expect, it } from 'vitest'
import { AppError } from '../../shared/errors/app-error'
import { Err, Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createAppScopeRegistry, createProjectRegistry } from '../commands/registry'
import { agentSource } from '../commands/testing'
import {
  ScriptRunner,
  ScriptSlots,
  scriptRefusal,
  type SandboxBridge,
  type SandboxOutcome,
  type SandboxPort,
  type ScriptLimits,
  type ScriptSession,
} from './script'
import type { CallOptions, SessionCallResult } from './session'

const registries = {
  app: expectOk(createAppScopeRegistry()),
  project: expectOk(createProjectRegistry()),
}

describe('refusals in scripts', () => {
  const refused = (name: string, args: unknown = {}, readOnly = false) =>
    scriptRefusal(registries, name, args, readOnly)?.issues[0]?.rule

  it('machine and run commands, job.resume: fromScript; run reads pass', () => {
    for (const name of [
      'run.connection.open',
      'run.job.start',
      'run.machine.jog',
      'run.machine.home',
      'run.workZero.set',
      'run.override.set',
      'job.resume',
    ])
      expect(refused(name), name).toBe('fromScript')
    for (const name of ['run.status.get', 'run.job.check', 'run.settings.check', 'run.ports.scan'])
      expect(refused(name), name).toBeUndefined()
  })

  it('confirm: true anywhere is confirmInScript; execute_read refuses writes', () => {
    expect(refused('design.part.remove', { partId: 'p', confirm: true })).toBe('confirmInScript')
    expect(refused('design.pocket.add', {}, true)).toBe('readOnlyScript')
    expect(refused('plan.export', {}, true)).toBe('readOnlyScript')
    for (const name of [
      'plan.get',
      'design.part.list',
      'job.wait',
      'job.get',
      'job.list',
      'project.log.list',
    ])
      expect(refused(name, {}, true), name).toBeUndefined()
    const e = scriptRefusal(registries, 'run.job.start', {}, false)!
    expect(e.code).toBe('permission.denied')
    expect(e.frames[0]).toEqual({ where: 'execute', data: { call: 'run.job.start' } })
  })
})

/** A sandbox that runs `scripts[code]` in-process against the bridge. */
type FakeScript = (
  call: (name: string, args?: object) => Promise<unknown>,
  b: SandboxBridge,
) => Promise<unknown>

function fakeSandbox(scripts: Record<string, FakeScript>): SandboxPort & { stops: number } {
  const port = {
    stops: 0,
    start(code: string, _names: readonly string[], _limits: unknown, bridge: SandboxBridge) {
      let stop: (o: SandboxOutcome) => void = () => undefined
      const stopped = new Promise<SandboxOutcome>((r) => (stop = r))
      class Thrown extends Error {
        constructor(readonly index: number) {
          super('dfyom')
        }
      }
      const call = async (name: string, args: object = {}) => {
        const r = await bridge.call(name, JSON.stringify(args))
        if (r.ok) return JSON.parse(r.json) as unknown
        throw new Thrown(r.error.index)
      }
      const ran = (async (): Promise<SandboxOutcome> => {
        try {
          const v = await scripts[code]!(call, bridge)
          return { kind: 'done', json: JSON.stringify({ v: v ?? null }) }
        } catch (e) {
          if (e instanceof Thrown) return { kind: 'done', json: JSON.stringify({ dfyom: e.index }) }
          return { kind: 'thrown', name: 'Error', message: (e as Error).message }
        }
      })()
      return {
        done: Promise.race([ran, stopped]),
        stop: () => {
          port.stops += 1
          stop({ kind: 'stopped' })
        },
      }
    },
  }
  return port
}

/** A session answering every call with `answer`; counts begin/end. */
function fakeSession(
  answer: (name: string, args: unknown, o: CallOptions) => Promise<SessionCallResult>,
) {
  let running = false
  let stop: (() => void) | undefined
  const session = {
    source: agentSource('t-1'),
    boundKey: 'k',
    calls: [] as { name: string; args: unknown; gesture?: string }[],
    peek: () => Ok(null),
    resultSchema: () => undefined,
    call: (name: string, args: unknown, o: CallOptions = {}) => {
      session.calls.push({ name, args, ...(o.gesture === undefined ? {} : { gesture: o.gesture }) })
      return answer(name, args, o)
    },
    beginScript: () => (running ? false : (running = true)),
    endScript: () => void (running = false),
    scriptCalls: () => undefined,
    onStopScript: (s: () => void) => void (stop = s),
    stopScript: () => stop?.(),
    boundRevision: () => 7,
  }
  return session
}

const ok = (name: string, value: unknown, kind: SessionCallResult['kind'] = 'command') =>
  Promise.resolve<SessionCallResult>({ name, kind, result: Ok({ value, revision: 7 }) })

function runner(
  session: ReturnType<typeof fakeSession>,
  scripts: Record<string, FakeScript>,
  o: { limits?: Partial<ScriptLimits>; slots?: ScriptSlots } = {},
) {
  const sandbox = fakeSandbox(scripts)
  return {
    sandbox,
    r: new ScriptRunner({
      session: session as unknown as ScriptSession,
      registries,
      names: [
        'design.pocket.add',
        'plan.get',
        'job.wait',
        'run.job.start',
        'plan.toolpath.generate',
      ],
      host: { sandbox, slots: o.slots ?? new ScriptSlots() },
      ...(o.limits === undefined ? {} : { limits: o.limits }),
    }),
  }
}

describe('script runner', () => {
  it('ok: value, logs, calls, committed (not reads), jobIds, revision; one gesture per script', async () => {
    const s = fakeSession((name) =>
      name === 'plan.toolpath.generate'
        ? ok(name, { jobId: 'j1' }, 'job')
        : name === 'plan.get'
          ? ok(name, { id: 'plan' }, 'query')
          : ok(name, { operationId: 'o1' }),
    )
    const { r } = runner(s, {
      main: async (call, b) => {
        b.log('log', 'hello')
        const a = (await call('design.pocket.add', { partId: 'p' })) as { operationId: string }
        await call('plan.get', { planId: 'x', detail: 'full' })
        await call('plan.toolpath.generate', { planId: 'x' })
        return a.operationId
      },
    })
    const res = await r.run({ code: 'main', readOnly: false })
    expect(expectOk(res.result)).toEqual({ value: 'o1', revision: 7 })
    expect(res.summary).toEqual({
      logs: ['hello'],
      calls: 3,
      committed: ['design.pocket.add', 'plan.toolpath.generate'],
      jobIds: ['j1'],
    })
    // the reserved detail is split off as for the classic tool; one gesture for the script
    expect(s.calls[1]!.args).toEqual({ planId: 'x' })
    const gestures = new Set(s.calls.map((c) => c.gesture))
    expect(gestures.size).toBe(1)
    expect([...gestures][0]).toMatch(/^script:\d+$/)
  })

  it('an uncaught failed call returns its error with the execute frame and failed', async () => {
    const s = fakeSession((name) =>
      Promise.resolve({
        name,
        kind: 'command' as const,
        result: Err(new AppError('input.malformed', 'bad depth', { where: 'parseArgs' })),
      }),
    )
    const { r } = runner(s, { main: async (call) => call('design.pocket.add', {}) })
    const res = await r.run({ code: 'main', readOnly: false })
    expect(res.result.unwrapErr().code).toBe('input.malformed')
    expect(res.result.unwrapErr().frames.at(-1)).toEqual({
      where: 'execute',
      data: { call: 'design.pocket.add', index: 0 },
    })
    expect(res.failed).toEqual({ name: 'design.pocket.add', index: 0 })
  })

  it('refused and unknown calls never reach the session (no alias reaches them)', async () => {
    const s = fakeSession((name) => ok(name, {}))
    const { r } = runner(s, {
      main: async (call) => {
        const codes: string[] = []
        for (const n of [
          'run.job.start',
          'execute',
          'api_search',
          'run_job_start',
          'constructor',
          '__proto__',
        ])
          await call(n, {}).catch(() => codes.push(n))
        return codes.length
      },
      read: async (call) => call('design.pocket.add', { partId: 'p' }),
    })
    expect(expectOk((await r.run({ code: 'main', readOnly: false })).result).value).toBe(6)
    expect(s.calls).toEqual([])
    const ro = await r.run({ code: 'read', readOnly: true })
    expect(ro.result.unwrapErr().issues[0]?.rule).toBe('readOnlyScript')
    expect(s.calls).toEqual([])
  })

  it('limits: calls and output end the script as script.limit (uncatchable)', async () => {
    const s = fakeSession((name) => ok(name, 'x'.repeat(100)))
    const { r } = runner(
      s,
      {
        loop: async (call) => {
          for (;;) await call('plan.get', {}).catch(() => undefined)
        },
        big: async () => 'y'.repeat(2000),
      },
      { limits: { maxCalls: 5, maxOutputChars: 1000 } },
    )
    const loop = await r.run({ code: 'loop', readOnly: true })
    expect(loop.result.unwrapErr().code).toBe('script.limit')
    expect(loop.result.unwrapErr().frames[0]?.data).toEqual({ limit: 'calls' })
    expect(loop.summary.calls).toBe(6)
    const big = await r.run({ code: 'big', readOnly: true })
    expect(big.result.unwrapErr().frames[0]?.data).toEqual({ limit: 'output' })
    const small = runner(
      s,
      {
        bytes: async (call) => {
          for (let i = 0; i < 9; i++) await call('plan.get', {})
        },
      },
      {
        limits: { maxBytes: 500 },
      },
    )
    const bytes = await small.r.run({ code: 'bytes', readOnly: true })
    expect(bytes.result.unwrapErr().frames[0]?.data).toEqual({ limit: 'bytes' })
  })

  it('logs: 200 lines of 1,000 chars kept, the rest counted', async () => {
    const s = fakeSession((name) => ok(name, {}))
    const { r } = runner(s, {
      main: async (_c, b) => {
        for (let i = 0; i < 205; i++)
          b.log(i === 0 ? 'warn' : 'log', i === 0 ? 'z'.repeat(1500) : `${i}`)
      },
    })
    const res = await r.run({ code: 'main', readOnly: true })
    expect(res.summary.logs).toHaveLength(201)
    expect(res.summary.logs[0]).toBe(`warn: ${'z'.repeat(994)}…`)
    expect(res.summary.logs.at(-1)).toBe('(5 more log lines not kept)')
  })

  it('busy: one script per session, the instance slots; Stop and cancel abort, in-flight calls finish', async () => {
    let release: () => void = () => undefined
    const s = fakeSession(
      (name) =>
        new Promise((res) => {
          release = () =>
            void res({ name, kind: 'command', result: Ok({ value: {}, revision: 8 }) })
        }),
    )
    const slots = new ScriptSlots(1)
    const { r, sandbox } = runner(
      s,
      { wait: async (call) => call('design.pocket.add', {}), quick: async () => 1 },
      { slots },
    )
    const first = r.run({ code: 'wait', readOnly: false })
    await new Promise((res) => setTimeout(res, 0))
    const second = await r.run({ code: 'quick', readOnly: false })
    expect(second.result.unwrapErr().code).toBe('script.busy')
    // another session of the instance: no slot left
    const other = runner(
      fakeSession((n) => ok(n, {})),
      { quick: async () => 1 },
      { slots },
    )
    expect((await other.r.run({ code: 'quick', readOnly: false })).result.unwrapErr().code).toBe(
      'script.busy',
    )
    s.stopScript()
    await new Promise((res) => setTimeout(res, 0))
    release() // the call in the dispatcher finishes and counts
    const stopped = await first
    expect(stopped.result.unwrapErr().code).toBe('op.aborted')
    expect(stopped.summary.committed).toEqual(['design.pocket.add'])
    expect(sandbox.stops).toBe(1)
    // the slot is free again
    expect(expectOk((await r.run({ code: 'quick', readOnly: false })).result).value).toBe(1)
    const cancelled = new AbortController()
    cancelled.abort()
    const c = await r.run({ code: 'quick', readOnly: false, signal: cancelled.signal })
    expect(c.result.unwrapErr().code).toBe('op.aborted')
  })
})
