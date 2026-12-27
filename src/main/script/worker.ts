/**
 * The script sandbox worker of code mode: one fresh QuickJS runtime per script, the prelude that
 * builds the `dfyom` tree, and the worker side of the bridge.
 * Doc: docs/architecture/llm-api.md#scripts
 *
 * Nothing of Node reaches the script: QuickJS has no `require`, `process`, file system, network
 * or timers, and the prelude's host functions (`call`, `log`, `progress`) are closure arguments,
 * never globals. Only strings cross: a call's name and args JSON out, `o<json>` / `e<json>` in.
 */
import { stripTypeScriptTypes } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'
import variant from '@jitl/quickjs-wasmfile-release-sync'
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
} from 'quickjs-emscripten-core'
import type { LogLevel, SandboxOutcome } from '../../core/agent/script'
import type { FromWorker, SandboxWorkerData, ToWorker } from './protocol'

/** Line 1 of the wrapped script; the script's own lines start at 2. */
const WRAP_HEAD = '(async () => {'

/**
 * Evaluates to a function of the host functions: it installs `dfyom`, `DfyomError` and `console`
 * and returns the runner, which awaits the script and answers `{"v": …}` or, for an uncaught
 * failed call, `{"dfyom": index}`. `JSON` is captured first, so a script replacing it breaks only
 * its own results.
 */
const PRELUDE = `(function (call, log, progress, unknown, namesJson) {
  'use strict'
  const stringify = JSON.stringify
  const parse = JSON.parse
  const freeze = Object.freeze
  class DfyomError extends Error {
    constructor(d) {
      super(String(d.message))
      this.name = 'DfyomError'
      this.code = d.code
      this.issues = d.issues
      this.retryable = d.retryable
      this.call = d.call
      Object.defineProperty(this, 'index', { value: d.index })
    }
  }
  // line of the script that made each call: an awaited reply has no stack back to it
  const lines = []
  const fn = (name) => async function (args) {
    const at = /script\\.js:(\\d+)/.exec(new Error().stack)
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args)))
      throw new TypeError(name + ': args must be an object')
    const json = args === undefined ? '{}' : stringify(args)
    const reply = await call(name, json)
    if (reply.charAt(0) === 'o') return parse(reply.slice(1))
    const failed = parse(reply.slice(1))
    if (at !== null) lines[failed.index] = Math.max(1, Number(at[1]) - 1)
    throw new DfyomError(failed)
  }
  const root = {}
  for (const name of parse(namesJson)) {
    const segs = name.split('.')
    let node = root
    for (let i = 0; i < segs.length - 1; i++) node = node[segs[i]] ?? (node[segs[i]] = {})
    node[segs[segs.length - 1]] = fn(name)
  }
  root.progress = (done, total, label) =>
    progress(Number(done), total === undefined ? undefined : Number(total), label === undefined ? undefined : String(label))
  const text = (a) => {
    if (typeof a === 'string') return a
    try { const s = stringify(a); return s === undefined ? String(a) : s } catch (e) { return String(a) }
  }
  const con = {}
  for (const level of ['log', 'info', 'warn', 'error'])
    con[level] = (...a) => log(level, a.map(text).join(' '))
  // a name that is none stays undefined (scripts test for it); the last one is told to the host,
  // which names it when the script then fails on it
  const watch = (o, path) => new Proxy(o, {
    get(t, k) {
      const v = t[k]
      if (typeof k !== 'string') return v
      if (v === undefined) unknown(path + k)
      return v
    },
  })
  const watched = (o, path) => {
    for (const k of Object.keys(o)) if (typeof o[k] === 'object') o[k] = watched(o[k], path + k + '.')
    return watch(freeze(o), path)
  }
  Object.defineProperty(globalThis, 'dfyom', { value: watched(root, '') })
  globalThis.DfyomError = DfyomError
  globalThis.console = freeze(con)
  return async (body) => {
    try {
      const v = await body()
      const out = stringify({ v: v === undefined ? null : v })
      return out === undefined ? '{"v":null}' : out
    } catch (e) {
      if (e instanceof DfyomError && typeof e.index === 'number') return stringify({ dfyom: e.index, line: lines[e.index] })
      throw e
    }
  }
})`

const data = workerData as SandboxWorkerData
const port = parentPort!
const post = (m: FromWorker) => port.postMessage(m)

let finished = false
function finish(outcome: SandboxOutcome): void {
  if (finished) return
  finished = true
  post({ type: 'done', outcome })
}

/** `script.js:<line>` of an error's stack, as a line of the script. */
function lineOf(stack: unknown): number | undefined {
  if (typeof stack !== 'string') return undefined
  const m = /script\.js:(\d+)/.exec(stack)
  return m === null ? undefined : Math.max(1, Number(m[1]) - 1)
}

/** The script line of a syntax error of the type stripper: its stack starts with `<file>:<line>`. */
function strippedLine(e: unknown): number | undefined {
  const m = e instanceof Error ? /^[^\n]*:(\d+)\n/.exec(e.stack ?? '') : null
  return m === null ? undefined : Math.max(1, Number(m[1]) - 1)
}

async function main(): Promise<void> {
  let js: string
  try {
    js = stripTypeScriptTypes(`${WRAP_HEAD}\n${data.code}\n})`, { mode: 'strip' })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const line = strippedLine(e)
    return finish({
      kind: 'syntax',
      message: message.split('\n')[0] ?? message,
      ...(line === undefined ? {} : { line }),
    })
  }
  const mod = await newQuickJSWASMModuleFromVariant(
    newVariant(variant, { wasmModule: data.wasmModule as never }),
  )
  const rt = mod.newRuntime()
  rt.setMemoryLimit(data.limits.memoryBytes)
  rt.setMaxStackSize(data.limits.stackBytes)
  const deadline = Date.now() + data.limits.timeoutMs
  let timedOut = false
  let unknownRead: string | undefined
  rt.setInterruptHandler(() => {
    if (Date.now() <= deadline) return false
    timedOut = true
    return true
  })
  const ctx = rt.newContext()

  /** How a QuickJS error ends the script. */
  const failure = (errorHandle: QuickJSHandle, parsing: boolean): SandboxOutcome => {
    const e: unknown = ctx.dump(errorHandle)
    errorHandle.dispose()
    if (timedOut) return { kind: 'timeout' }
    const o = typeof e === 'object' && e !== null ? (e as Record<string, unknown>) : undefined
    const name = typeof o?.['name'] === 'string' ? o['name'] : 'Error'
    const message = typeof o?.['message'] === 'string' ? o['message'] : String(e)
    if (/out of memory/i.test(message)) return { kind: 'memory' }
    const line = lineOf(o?.['stack'])
    if (parsing && name === 'SyntaxError')
      return { kind: 'syntax', message, ...(line === undefined ? {} : { line }) }
    return {
      kind: 'thrown',
      name,
      message,
      ...(line === undefined ? {} : { line }),
      ...(unknownRead === undefined ? {} : { unknown: unknownRead }),
    }
  }

  const pending = new Map<number, QuickJSDeferredPromise>()
  let nextId = 0
  const pump = () => {
    const r = rt.executePendingJobs()
    if (r.error !== undefined) {
      // an uncatchable interrupt or out-of-memory inside a job ends the script
      const outcome = failure(r.error, false)
      if (outcome.kind === 'timeout' || outcome.kind === 'memory') finish(outcome)
    }
  }
  const str = (c: QuickJSContext, h: QuickJSHandle) => String(c.dump(h))
  const callFn = ctx.newFunction('call', (nameH, argsH) => {
    const id = nextId++
    const d = ctx.newPromise()
    pending.set(id, d)
    post({ type: 'call', id, name: str(ctx, nameH), args: str(ctx, argsH) })
    return d.handle
  })
  const logFn = ctx.newFunction('log', (levelH, textH) => {
    post({ type: 'log', level: str(ctx, levelH) as LogLevel, text: str(ctx, textH) })
  })
  const progressFn = ctx.newFunction('progress', (doneH, totalH, labelH) => {
    const total: unknown = ctx.dump(totalH)
    const label: unknown = ctx.dump(labelH)
    post({
      type: 'progress',
      done: Number(ctx.dump(doneH)),
      ...(typeof total === 'number' && Number.isFinite(total) ? { total } : {}),
      ...(typeof label === 'string' ? { label: label.slice(0, 200) } : {}),
    })
  })
  const unknownFn = ctx.newFunction('unknown', (nameH) => {
    unknownRead = str(ctx, nameH).slice(0, 200)
  })
  port.on('message', (m: ToWorker) => {
    const d = pending.get(m.id)
    if (d === undefined || finished) return
    pending.delete(m.id)
    const s = ctx.newString(m.reply.ok ? `o${m.reply.json}` : `e${JSON.stringify(m.reply.error)}`)
    d.resolve(s)
    s.dispose()
    d.dispose()
    pump()
  })

  const prelude = ctx.unwrapResult(ctx.evalCode(PRELUDE, 'prelude.js'))
  const namesH = ctx.newString(JSON.stringify(data.names))
  const runner = ctx.unwrapResult(
    ctx.callFunction(prelude, ctx.undefined, callFn, logFn, progressFn, unknownFn, namesH),
  )
  for (const h of [prelude, namesH, callFn, logFn, progressFn, unknownFn]) h.dispose()

  const body = ctx.evalCode(js, 'script.js')
  if (body.error !== undefined) return finish(failure(body.error, true))
  const started = ctx.callFunction(runner, ctx.undefined, body.value)
  body.value.dispose()
  if (started.error !== undefined) return finish(failure(started.error, false))
  const promise = started.value
  const settled = ctx.resolvePromise(promise)
  pump()
  const r = await settled
  promise.dispose()
  if (r.error !== undefined) return finish(failure(r.error, false))
  const json = ctx.getString(r.value)
  r.value.dispose()
  finish({ kind: 'done', json })
}

main().catch((e: unknown) =>
  finish({ kind: 'crashed', message: e instanceof Error ? e.message : String(e) }),
)
