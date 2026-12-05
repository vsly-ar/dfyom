/**
 * `SandboxPort` over `worker_threads`: a fresh worker per script running QuickJS-wasm
 * (src/main/script/worker.ts). The `.wasm` is read and compiled once and posted to each worker as
 * a `WebAssembly.Module`, so the worker never touches the file system.
 * Doc: docs/architecture/llm-api.md#scripts, ADR 0023
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import type { SandboxOutcome, SandboxPort } from '../../core/agent/script'
import type { FromWorker, SandboxWorkerData, ToWorker, WasmModule } from './protocol'

/** Second cap beside QuickJS's own heap limit (the worker's V8 heap). */
const WORKER_HEAP_MB = 128

/**
 * Host-side backstop past the script's own deadline: QuickJS's interrupt handler in the worker is
 * the deadline; this ends a worker that is starved or stuck (no interrupt reached) so `done`
 * always settles.
 */
export const HOST_DEADLINE_GRACE_MS = 10_000

export interface ScriptSandboxOptions {
  /** The bundled worker entry (`?modulePath` in the build, a temp bundle in tests). */
  readonly entryPath: string
  /** Host watchdog grace past the deadline (default `HOST_DEADLINE_GRACE_MS`; tests shorten it). */
  readonly hostGraceMs?: number
}

let compiled: Promise<WasmModule> | undefined
const wasm = (
  globalThis as unknown as { WebAssembly: { compile(b: Uint8Array): Promise<WasmModule> } }
).WebAssembly

/** The QuickJS variant's module, compiled once per process. */
function quickjsModule(): Promise<WasmModule> {
  return (compiled ??= (async () => {
    const path = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
    return wasm.compile(readFileSync(path))
  })())
}

export function createScriptSandbox(o: ScriptSandboxOptions): SandboxPort {
  return {
    start(code, names, limits, bridge) {
      let worker: Worker | undefined
      let settled = false
      let resolveDone: (outcome: SandboxOutcome) => void = () => undefined
      const done = new Promise<SandboxOutcome>((resolve) => (resolveDone = resolve))
      const settle = (outcome: SandboxOutcome) => {
        if (settled) return
        settled = true
        clearTimeout(watchdog)
        void worker?.terminate()
        resolveDone(outcome)
      }
      // settle runs only after this line (from callbacks), so `watchdog` is initialised
      const watchdog = setTimeout(
        () => settle({ kind: 'timeout' }),
        limits.timeoutMs + (o.hostGraceMs ?? HOST_DEADLINE_GRACE_MS),
      )
      quickjsModule().then(
        (wasmModule) => {
          if (settled) return
          const workerData: SandboxWorkerData = { wasmModule, code, names, limits }
          const w = new Worker(o.entryPath, {
            workerData,
            // nothing of the host's environment, flags or output reaches the sandbox
            env: {},
            execArgv: [],
            stdout: true,
            stderr: true,
            resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
          })
          worker = w
          // the type stripper's one ExperimentalWarning and anything else: dropped
          w.stdout.resume()
          w.stderr.resume()
          w.on('message', (m: FromWorker) => {
            if (settled) return
            if (m.type === 'done') return settle(m.outcome)
            if (m.type === 'log') return bridge.log(m.level, m.text)
            if (m.type === 'progress') return bridge.progress(m.done, m.total, m.label)
            void bridge.call(m.name, m.args).then((reply) => {
              if (!settled) w.postMessage({ type: 'reply', id: m.id, reply } satisfies ToWorker)
            })
          })
          w.on('error', (e: Error & { code?: string }) =>
            settle(
              e.code === 'ERR_WORKER_OUT_OF_MEMORY'
                ? { kind: 'memory' }
                : { kind: 'crashed', message: e.message },
            ),
          )
          w.on('exit', () => settle({ kind: 'crashed', message: 'the sandbox worker exited' }))
        },
        (e: unknown) => settle({ kind: 'crashed', message: String(e) }),
      )
      return { done, stop: () => settle({ kind: 'stopped' }) }
    },
  }
}
