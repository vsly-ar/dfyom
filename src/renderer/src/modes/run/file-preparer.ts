/**
 * Hardening DF93: prepares an external gCode file for the Run window off its main thread. One
 * preparation at a time: a new one, or `cancel()` (Close file), stops the worker that is still busy
 * with the previous file (a synchronous analysis cannot read an abort message) and answers that
 * request `op.aborted`; an answer for a request no longer waited for is dropped. A worker that
 * fails (its script does not load, it throws outside the handler) answers `internal.unexpected`
 * and is replaced on the next preparation. Without `Worker` (unit tests under jsdom) the analysis
 * runs inline. The store checks its own load token as well (a read still on its way).
 * Doc: docs/modes/run.md#run-an-external-g-code-file-df93 (Large files, D10)
 */
import type { GcodeFileAnalysis } from '../../../../core/run/gcode-file-analysis'
import { ctx, fail, fromWire, type AppResult, type AsyncAppResult } from '../../../../shared/result'
import { parseWith } from '../../../../shared/parse'
import {
  FilePrepareResponseSchema,
  handleFilePrepare,
  type FilePrepareRequest,
  type FilePrepareResponse,
} from './file-prepare-protocol'

export interface FilePreparer {
  /** The file's analysis, `op.aborted` when cancelled or replaced by a newer preparation. */
  prepare(text: string): AsyncAppResult<GcodeFileAnalysis>
  /** Drops the preparation in flight (its answer is `op.aborted`). */
  cancel(): void
}

/** The part of a Web `Worker` the preparer uses (tests pass a fake). */
export interface FileWorkerLike {
  postMessage(message: FilePrepareRequest): void
  terminate(): void
  onmessage: ((e: { readonly data: unknown }) => void) | null
  onerror: ((e: { readonly message?: string }) => void) | null
}

const aborted = (): AppResult<never> =>
  fail('op.aborted', 'The gCode file was closed or replaced before it was prepared.')

/** A preparer over workers made by `spawn` (one at a time, made when first needed). */
export function workerFilePreparer(spawn: () => FileWorkerLike): FilePreparer {
  let worker: FileWorkerLike | undefined
  let nextId = 1
  let pending: { id: number; resolve: (r: AppResult<GcodeFileAnalysis>) => void } | undefined

  const settle = (r: AppResult<GcodeFileAnalysis>): void => {
    const p = pending
    pending = undefined
    p?.resolve(r)
  }
  const stop = (): void => {
    worker?.terminate()
    worker = undefined
  }
  const start = (): FileWorkerLike => {
    const w = spawn()
    w.onmessage = (e) => {
      if (w !== worker) return // a stopped worker's late answer
      const parsed = parseWith(FilePrepareResponseSchema, e.data, 'run.fileWorker.answer')
      if (parsed.isErr()) {
        settle(parsed)
        return
      }
      // the envelope is checked; the analysis is this worker's own output (protocol file)
      const response = parsed.unwrap() as FilePrepareResponse
      if (pending?.id !== response.id) return // stale: not the request waited for
      settle(fromWire(response.result).mapErr(ctx('run.fileWorker')))
    }
    w.onerror = (e) => {
      if (w !== worker) return
      stop()
      settle(
        fail('internal.unexpected', 'The gCode file worker failed.', {
          where: 'run.fileWorker',
          data: { message: e.message ?? '' },
        }),
      )
    }
    return w
  }

  return {
    prepare(text) {
      if (pending !== undefined) {
        // the previous file is no longer wanted: stop its work rather than wait for it
        stop()
        settle(aborted())
      }
      worker ??= start()
      const id = nextId++
      return new Promise((resolve) => {
        pending = { id, resolve }
        worker!.postMessage({ type: 'prepare', id, text })
      })
    },
    cancel() {
      if (pending === undefined) return
      stop()
      settle(aborted())
    },
  }
}

/** The analysis on the caller's thread, through the worker's own handler (tests, no `Worker`). */
export function inlineFilePreparer(): FilePreparer {
  let seq = 0
  return {
    async prepare(text) {
      const mine = ++seq
      const { response } = handleFilePrepare({ type: 'prepare', id: mine, text })
      await Promise.resolve()
      if (mine !== seq) return aborted()
      return fromWire(response.result)
    },
    cancel() {
      seq++
    },
  }
}

/** The window's preparer: the file worker where `Worker` exists, else inline. */
export function defaultFilePreparer(): FilePreparer {
  if (typeof Worker === 'undefined') return inlineFilePreparer()
  return workerFilePreparer(
    () =>
      new Worker(new URL('./file-prepare.worker.ts', import.meta.url), {
        type: 'module',
        name: 'gcode-file',
      }) as unknown as FileWorkerLike,
  )
}
