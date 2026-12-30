/**
 * The worker side, environment-neutral: answers `init` with `ready`, runs one task at a time,
 * reports progress, checkpoints and logs, and posts exactly one `result` per `run`.
 * Doc: docs/architecture/workers.md#message-protocol, #logging-from-workers
 *
 * Hosts adapt their channel to an `Endpoint` (`worker_threads` `parentPort`: src/main/workers/;
 * a renderer Web Worker later) and call `runWorkerLoop` once.
 */
import {
  createEntryLogger,
  createLogForwarder,
  noopLogger,
  type Logger,
  type LogForwarder,
} from '../../shared/logging'
import { parseWith } from '../../shared/parse'
import {
  Err,
  fail,
  Ok,
  toWire,
  tryAsync,
  tryCatch,
  type AppResult,
  type AsyncAppResult,
} from '../../shared/result'
import {
  noFiles,
  type AnyWorkerTask,
  type FileSource,
  type Lane,
  type TaskControl,
  type TransferView,
} from '../commands/jobs'
import { loadRegion2dSync } from '../geometry/2d/cavalier'
import type { Region2dPort } from '../geometry/2d/port'
import { failIfTrapped } from '../geometry/2d/traps'
import { loadManifold } from '../geometry/manifold'
import type { SolidKernel } from '../geometry/solid-port'
import {
  HostMessage,
  PROTOCOL_VERSION,
  type Endpoint,
  type ResultStats,
  type WorkerMessage,
} from './protocol'
import { sharedSteps, type StepProgress } from './steps'

export interface WorkerLoopOptions {
  readonly tasks: readonly AnyWorkerTask[]
  /** Loads the solid kernel (default: `loadManifold` with the bytes from `init`). */
  readonly loadSolids?: (wasm: ArrayBuffer | undefined) => AsyncAppResult<SolidKernel>
  /** Loads the 2D port (default: `loadRegion2dSync` with the bytes from `init`). */
  readonly loadRegion2d?: (wasm: ArrayBuffer | undefined) => AppResult<Region2dPort>
  /** Monotonic milliseconds (default `performance.now`). */
  readonly now?: () => number
  /** Min interval between progress messages of a run (default 50 ms; the final tick always goes). */
  readonly progressIntervalMs?: number
  /** File access of tasks (default: none); the Node host passes `node:fs` streams. */
  readonly files?: FileSource
}

const WHERE = 'workerLoop'

/** Starts serving `endpoint`; returns the logger for the host's uncaught-error handlers. */
export function runWorkerLoop(endpoint: Endpoint, opts: WorkerLoopOptions): { log(): Logger } {
  const tasks = new Map(opts.tasks.map((t) => [t.name, t]))
  const now = opts.now ?? (() => performance.now())
  const interval = opts.progressIntervalMs ?? 50
  const loadSolids =
    opts.loadSolids ??
    ((wasm: ArrayBuffer | undefined) =>
      loadManifold(wasm === undefined ? {} : { wasmBinary: wasm }))
  const loadRegion2d =
    opts.loadRegion2d ??
    ((bytes: ArrayBuffer | undefined): AppResult<Region2dPort> =>
      bytes === undefined
        ? fail(
            'internal.unexpected',
            `no 2D module was sent to the ${lane ?? 'uninitialized'} lane`,
            {
              where: WHERE,
            },
          )
        : loadRegion2dSync(bytes))
  const post = (m: WorkerMessage, transfer?: readonly ArrayBuffer[]) => endpoint.post(m, transfer)

  let log: Logger = noopLogger
  let forwarder: LogForwarder | undefined
  let lane: Lane | undefined
  let wasm: ArrayBuffer | undefined
  let kernel: AsyncAppResult<SolidKernel> | undefined
  let loaded: SolidKernel | undefined
  const solids = (): AsyncAppResult<SolidKernel> => {
    if (lane !== 'geometry')
      return Promise.resolve(
        fail('internal.unexpected', `no solid kernel in the ${lane ?? 'uninitialized'} lane`, {
          where: WHERE,
        }),
      )
    kernel ??= loadSolids(wasm).then((k) => {
      if (k.isOk()) loaded = k.unwrap()
      return k
    })
    return kernel
  }
  let region2dWasm: ArrayBuffer | undefined
  let port: AppResult<Region2dPort> | undefined
  // prewarmed at init when the host sent the bytes, else on first use; a failed load is kept
  // (the bytes do not change)
  const region2d = (): AppResult<Region2dPort> => (port ??= loadRegion2d(region2dWasm))
  // one task at a time (the host never sends `run` before `result`; this keeps it so anyway)
  let queue: Promise<void> = Promise.resolve()

  async function init(m: Extract<HostMessage, { type: 'init' }>): Promise<void> {
    const started = now()
    lane = m.lane
    wasm = m.wasm
    region2dWasm = m.region2dWasm
    forwarder = createLogForwarder({ send: (batch) => post({ type: 'log', batch: [...batch] }) })
    const fw = forwarder
    log = createEntryLogger({
      level: m.logLevel,
      bindings: { proc: 'worker', worker: m.workerId, lane: m.lane },
      write: (r) => fw.push(r),
    })
    let heapBytes: number | undefined
    if (m.lane === 'geometry' && m.wasm !== undefined) {
      // prewarm: hide the cold WASM init before the first evaluation
      const k = await solids()
      if (k.isErr()) log.error({ err: k.unwrapErr().toJSON() }, 'solid kernel failed to load')
      else heapBytes = k.unwrap().heapBytes().unwrapOr(-1)
    }
    if (m.region2dWasm !== undefined) {
      // prewarm (synchronous, ≈ 2 ms): a broken module shows in the log at worker start
      const t = now()
      const p = region2d()
      if (p.isErr()) log.error({ err: p.unwrapErr().toJSON() }, '2D geometry failed to load')
      else log.info({ ms: now() - t }, '2D geometry loaded')
    }
    const initMs = now() - started
    log.debug({ initMs }, 'worker ready')
    post({
      type: 'ready',
      protocol: PROTOCOL_VERSION,
      workerId: m.workerId,
      initMs,
      ...(heapBytes === undefined || heapBytes < 0 ? {} : { heapBytes }),
    })
    fw.flush()
  }

  async function run(m: Extract<HostMessage, { type: 'run' }>): Promise<void> {
    const started = now()
    const task = tasks.get(m.task)
    const taskLog = log.child({ task: m.task, run: m.id, ...m.about })
    let lastProgress = Number.NEGATIVE_INFINITY
    const progress = (p: StepProgress) => {
      const t = now()
      const final = p.total !== undefined && p.done >= p.total
      if (!final && t - lastProgress < interval) return
      lastProgress = t
      post({
        type: 'progress',
        id: m.id,
        done: p.done,
        ...(p.total === undefined ? {} : { total: p.total }),
        ...(p.label === undefined ? {} : { label: p.label.slice(0, 500) }),
      })
    }
    const control: TaskControl = {
      steps: sharedSteps(new Int32Array(m.control), {
        progress,
        parked: (state, label) =>
          post({
            type: 'checkpoint',
            id: m.id,
            state,
            ...(label === undefined ? {} : { label: label.slice(0, 500) }),
          }),
      }),
      log: taskLog,
      solids,
      region2d,
      files: opts.files ?? noFiles,
      // the import lane's converter bytes (ADR 0022); the task loads them itself
      ...(lane === 'import' && wasm !== undefined ? { wasm } : {}),
    }
    let result: AppResult<unknown>
    if (task === undefined)
      result = fail('internal.unexpected', `unknown worker task ${m.task}`, { where: WHERE })
    else {
      const input = parseWith(task.input, m.input, `${WHERE} ${task.name}`)
      if (input.isErr()) result = input
      else {
        // a 2D-library trap a fallback in the task swallowed fails the run (D-df629); tasks run
        // one at a time, so every trap counted meanwhile is this run's
        const loadedPort = () => (port?.isOk() === true ? port.unwrap() : undefined)
        const trapsBefore = loadedPort()?.traps() ?? 0
        const ran = await tryAsync(
          async () => task.run(input.unwrap(), control),
          'internal.unexpected',
          `${task.name} threw`,
        )
        result = failIfTrapped(
          loadedPort(),
          trapsBefore,
          ran.isOk() ? ran.unwrap() : Err(ran.unwrapErr()),
          `${WHERE} ${task.name}`,
        )
        if (ran.isErr()) taskLog.error({ err: ran.unwrapErr().toJSON() }, 'task threw')
      }
    }
    let transfer: ArrayBuffer[] = []
    const transferFn = task?.transfer
    if (result.isOk() && transferFn !== undefined) {
      const value = result.unwrap()
      const owned = tryCatch(
        () => transferFn(value),
        'internal.unexpected',
        `${m.task}: transfer list failed`,
      ).andThen(ownedBuffers)
      if (owned.isErr()) result = Err(owned.unwrapErr())
      else transfer = owned.unwrap()
    }
    const stats: ResultStats = { ms: now() - started }
    const kernel = loaded
    if (kernel !== undefined) {
      const measured = tryCatch(
        () => ({ heap: kernel.heapBytes(), live: kernel.liveObjects() }),
        'internal.unexpected',
        'heap stats failed',
      )
      if (measured.isOk()) {
        const { heap, live } = measured.unwrap()
        if (heap.isSome()) stats.heapBytes = heap.unwrap()
        stats.liveObjects = live
      }
    }
    const sent = tryCatch(
      () => post({ type: 'result', id: m.id, result: toWire(result), stats }, transfer),
      'internal.unexpected',
      `${m.task}: result could not be posted`,
    )
    if (sent.isErr()) {
      taskLog.error({ err: sent.unwrapErr().toJSON() }, 'result not cloneable')
      post({ type: 'result', id: m.id, result: toWire(Err(sent.unwrapErr())), stats })
    }
    forwarder?.flush()
  }

  endpoint.onMessage((raw) => {
    const parsed = parseWith(HostMessage, raw, WHERE)
    if (parsed.isErr()) {
      const id = runId(raw)
      if (id !== undefined)
        post({
          type: 'result',
          id,
          result: toWire(Err(parsed.unwrapErr())),
          stats: { ms: 0 },
        })
      else log.warn({ err: parsed.unwrapErr().toJSON() }, 'malformed message dropped')
      forwarder?.flush()
      return
    }
    const m = parsed.unwrap()
    // a rejected step is logged and never stops the loop
    queue = queue
      .then(() => (m.type === 'init' ? init(m) : run(m)))
      .catch((err: unknown) => {
        log.error({ err, scope: 'workers' }, 'worker loop step failed')
        forwarder?.flush()
      })
  })
  return { log: () => log }
}

/** The `id` of a malformed `run` message, if readable. */
function runId(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const id = (raw as { id?: unknown }).id
  return typeof id === 'string' && id.length > 0 && id.length <= 200 ? id : undefined
}

/** Each view must own its whole (non-shared) buffer, so a transfer never detaches a neighbour. */
function ownedBuffers(views: readonly TransferView[]): AppResult<ArrayBuffer[]> {
  const out = new Set<ArrayBuffer>()
  for (const v of views) {
    const b = v.buffer
    if (!(b instanceof ArrayBuffer) || v.byteOffset !== 0 || v.byteLength !== b.byteLength)
      return fail('internal.unexpected', 'a transferred array does not own its whole buffer', {
        where: WHERE,
        data: { byteOffset: v.byteOffset, byteLength: v.byteLength },
      })
    out.add(b)
  }
  return Ok([...out])
}
