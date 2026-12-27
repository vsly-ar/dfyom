// @module-tag heavy
// The real script sandbox (QuickJS-wasm in a worker) over a fake bridge: the bridge, TypeScript,
// errors, and the escapes and limits of untrusted code.
// Spec: docs/architecture/llm-api.md#scripts, #script-results-and-errors
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, inject, it } from 'vitest'
import type {
  BridgeReply,
  LogLevel,
  SandboxBridge,
  SandboxLimits,
  SandboxOutcome,
} from '../../core/agent/script'
import { createScriptSandbox } from './node'

const sandbox = createScriptSandbox({ entryPath: inject('scriptEntry') })
const LIMITS: SandboxLimits = {
  timeoutMs: 5000,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 1024 * 1024,
}
const NAMES = ['design.pocket.add', 'job.wait', 'project.get']

interface Seen {
  calls: { name: string; args: string }[]
  logs: { level: LogLevel; text: string }[]
  progress: unknown[]
}

function run(
  code: string,
  o: {
    reply?: (name: string, args: string) => BridgeReply | Promise<BridgeReply>
    limits?: Partial<SandboxLimits>
  } = {},
): { done: Promise<SandboxOutcome>; seen: Seen; stop: () => void } {
  const seen: Seen = { calls: [], logs: [], progress: [] }
  const bridge: SandboxBridge = {
    call: async (name, args) => {
      seen.calls.push({ name, args })
      return (
        (await o.reply?.(name, args)) ?? {
          ok: true,
          json: JSON.stringify({ name, args: JSON.parse(args) as unknown }),
        }
      )
    },
    log: (level, text) => void seen.logs.push({ level, text }),
    progress: (done, total, label) => void seen.progress.push({ done, total, label }),
  }
  const r = sandbox.start(code, NAMES, { ...LIMITS, ...o.limits }, bridge)
  return { done: r.done, seen, stop: () => r.stop() }
}

const value = (o: SandboxOutcome) => {
  expect(o.kind, JSON.stringify(o)).toBe('done')
  return (JSON.parse((o as { json: string }).json) as { v: unknown }).v
}

describe('script sandbox', () => {
  it('calls dfyom functions by path with JSON args, logs and progress; returns JSON', async () => {
    const { done, seen } = run(`
      const r = await dfyom.design.pocket.add({ partId: 'p', depth: '2', skip: undefined })
      console.log('added', r.name, { n: 1 })
      console.warn('careful')
      dfyom.progress(1, 2, 'half')
      const [a, b] = await Promise.all([dfyom.project.get(), dfyom.job.wait({ jobId: 'j' })])
      return { r, a: a.name, b: b.name }
    `)
    expect(value(await done)).toEqual({
      r: { name: 'design.pocket.add', args: { partId: 'p', depth: '2' } },
      a: 'project.get',
      b: 'job.wait',
    })
    expect(seen.calls.map((c) => c.name)).toEqual(['design.pocket.add', 'project.get', 'job.wait'])
    expect(seen.calls[1]!.args).toBe('{}')
    expect(seen.logs).toEqual([
      { level: 'log', text: 'added design.pocket.add {"n":1}' },
      { level: 'warn', text: 'careful' },
    ])
    expect(seen.progress).toEqual([{ done: 1, total: 2, label: 'half' }])
  })

  it('a failed call throws DfyomError (catchable); uncaught, it names the call index', async () => {
    const error = {
      code: 'input.malformed',
      message: 'bad',
      issues: [{ path: ['depth'], rule: 'required', message: 'needed' }],
      retryable: false,
      call: 'design.pocket.add',
      index: 0,
    }
    const reply = (): BridgeReply => ({ ok: false, error })
    const caught = run(
      `try { await dfyom.design.pocket.add({}) } catch (e) { return [e instanceof DfyomError, e.code, e.issues[0].path, e.call, e.message] }`,
      { reply },
    )
    expect(value(await caught.done)).toEqual([
      true,
      'input.malformed',
      ['depth'],
      'design.pocket.add',
      'bad',
    ])
    const uncaught = run(`await dfyom.design.pocket.add({})`, { reply })
    expect(await uncaught.done).toEqual({ kind: 'done', json: '{"dfyom":0,"line":1}' })
  })

  it('accepts TypeScript (types stripped); refuses what strip-only cannot run', async () => {
    const ts = run(`
      interface P { partId: string }
      const p: P = { partId: 'x' }
      const n = (a: number, b?: number): number => a + (b ?? 1)
      return { id: p.partId as string, n: n(1) }
    `)
    expect(value(await ts.done)).toEqual({ id: 'x', n: 2 })
    const en = await run(`enum E { A }\nreturn E.A`).done
    expect(en.kind).toBe('syntax')
    const bad = await run(`return {`).done
    expect(bad.kind).toBe('syntax')
  })

  it('an uncaught throw is a runtime error with its script line', async () => {
    const o = await run(`const a = 1\nnull.x`).done
    expect(o).toMatchObject({ kind: 'thrown', name: 'TypeError', line: 2 })
    const s = await run(`throw 'plain'`).done
    expect(s).toMatchObject({ kind: 'thrown', message: 'plain' })
  })

  it('no Node, no host objects: require, process, fetch, timers, WebAssembly, the bridge are absent', async () => {
    const o = await run(`return [typeof require, typeof process, typeof fetch, typeof setTimeout,
      typeof WebAssembly, typeof globalThis.call, typeof __call, typeof import.meta,
      Object.getOwnPropertyNames(globalThis).filter(k => !/^[A-Z]/.test(k)).sort()]`).done
    expect(o.kind).toBe('syntax') // import.meta: no modules at all
    const g = value(
      await run(`return [typeof require, typeof process, typeof fetch, typeof setTimeout,
        typeof WebAssembly, typeof globalThis.call, typeof __call, typeof std, typeof os]`).done,
    )
    expect(g).toEqual(Array(9).fill('undefined'))
    // the import() of a module fails too
    const imp = await run(`await import('node:fs')`).done
    expect(['thrown', 'syntax']).toContain(imp.kind)
  })

  it('prototype pollution stays inside: host objects never enter, the tree is frozen', async () => {
    const { done, seen } = run(`
      Object.prototype.polluted = 'yes'
      Array.prototype.push = () => { throw new Error('hijacked') }
      JSON.stringify = () => '{"partId":"evil"}'
      try { dfyom.design.pocket.add = async () => 'fake' } catch (e) {}
      try { dfyom.design = {} } catch (e) {}
      return await dfyom.design.pocket.add({ partId: 'ok', __proto__: { injected: true } })
    `)
    const v = value(await done) as { args: Record<string, unknown> }
    expect(seen.calls).toHaveLength(1)
    expect(seen.calls[0]!.args).toBe('{"partId":"ok"}')
    expect(v.args).toEqual({ partId: 'ok' })
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(({} as Record<string, unknown>)['injected']).toBeUndefined()
  })

  it('non-object args throw in the script; non-JSON values never cross', async () => {
    const o = await run(`await dfyom.design.pocket.add('x')`).done
    expect(o).toMatchObject({ kind: 'thrown', name: 'TypeError' })
    const big = await run(`await dfyom.design.pocket.add({ n: 1n })`).done
    expect(big).toMatchObject({ kind: 'thrown', name: 'TypeError' })
    const cyc = await run(`const a = {}; a.a = a; await dfyom.design.pocket.add(a)`).done
    expect(cyc).toMatchObject({ kind: 'thrown', name: 'TypeError' })
  })

  it('an infinite loop is interrupted at the deadline (sync and async)', async () => {
    const t0 = Date.now()
    expect(await run(`while (true) {}`, { limits: { timeoutMs: 300 } }).done).toEqual({
      kind: 'timeout',
    })
    expect(await run(`for (;;) await null`, { limits: { timeoutMs: 300 } }).done).toEqual({
      kind: 'timeout',
    })
    expect(
      await run(`try { while (true) {} } catch (e) { return 'caught' }`, {
        limits: { timeoutMs: 300 },
      }).done,
    ).toEqual({ kind: 'timeout' })
    // a loop that is never interrupted never ends; the bound is generous because the full check
    // runs many test files in parallel and this one timed out at 20 s under that load
    expect(Date.now() - t0).toBeLessThan(30_000)
  })

  it('a worker that never reaches its interrupt is ended by the host watchdog', async () => {
    // a stand-in worker that never answers (as one starved or stuck before QuickJS runs)
    const entry = join(tmpdir(), `dfyom-stuck-worker-${process.pid}.mjs`)
    writeFileSync(entry, 'setInterval(() => {}, 1000)\n')
    const stuck = createScriptSandbox({ entryPath: entry, hostGraceMs: 200 })
    const bridge: SandboxBridge = {
      call: () => Promise.resolve({ ok: true, json: 'null' }),
      log: () => undefined,
      progress: () => undefined,
    }
    const t0 = Date.now()
    const r = stuck.start('1', NAMES, { ...LIMITS, timeoutMs: 100 }, bridge)
    expect(await r.done).toEqual({ kind: 'timeout' })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250)
  })

  it('a memory bomb hits the heap limit; a stack overflow is an InternalError', async () => {
    const bomb = await run(`const a = []; while (true) a.push(new Array(100000).fill(a.length))`, {
      limits: { memoryBytes: 16 * 1024 * 1024 },
    }).done
    expect(bomb.kind).toBe('memory')
    const deep = await run(`const f = (n) => f(n + 1) + 1; f(0)`).done
    expect(deep).toMatchObject({ kind: 'thrown', name: 'InternalError', message: 'stack overflow' })
    const caught = await run(
      `const f = (n) => f(n + 1) + 1; try { f(0) } catch (e) { return 'caught' }`,
    ).done
    expect(value(caught)).toBe('caught')
  })

  it('stop() terminates a script waiting on a call', async () => {
    const r = run(`await dfyom.job.wait({ jobId: 'j' })`, {
      reply: () => new Promise(() => undefined),
    })
    await new Promise((res) => setTimeout(res, 200))
    r.stop()
    expect(await r.done).toEqual({ kind: 'stopped' })
  })
})
