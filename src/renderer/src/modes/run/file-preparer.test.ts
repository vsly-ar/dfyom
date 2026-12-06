// Hardening DF93: the Run window's file worker messages (docs/modes/run.md#run-an-external-g-code-file-df93):
// answers matched to their request, cancel and replace, stale answers dropped, errors as AppError
// Results; and the store's load token (a close or another load during a load drops its result).
import { describe, expect, it } from 'vitest'
import type { GcodeFileAnalysis } from '../../../../core/run/gcode-file-analysis'
import { fail, Ok, type AppResult } from '../../../../shared/result'
import { createFakeBridge } from '../../test/bridge'
import { handleFilePrepare, type FilePrepareRequest } from './file-prepare-protocol'
import {
  inlineFilePreparer,
  workerFilePreparer,
  type FilePreparer,
  type FileWorkerLike,
} from './file-preparer'
import { createRunStore } from './run-store'

const FILE = 'G21 G90\n(Pocket1)\nT1 M6\nS10000 M3\nG0 X0 Y0 Z5\nG1 Z-1 F300\nG1 X10\nG0 Z5\nM30\n'

/** A worker that keeps the messages it got; `answer()` runs the real handler and replies. */
class FakeWorker implements FileWorkerLike {
  onmessage: FileWorkerLike['onmessage'] = null
  onerror: FileWorkerLike['onerror'] = null
  readonly got: FilePrepareRequest[] = []
  terminated = false
  postMessage(message: FilePrepareRequest): void {
    this.got.push(message)
  }
  terminate(): void {
    this.terminated = true
  }
  answer(i = this.got.length - 1): void {
    this.onmessage?.({ data: handleFilePrepare(this.got[i]).response })
  }
}

function preparer(): { p: FilePreparer; workers: FakeWorker[] } {
  const workers: FakeWorker[] = []
  const p = workerFilePreparer(() => {
    const w = new FakeWorker()
    workers.push(w)
    return w
  })
  return { p, workers }
}

describe('handleFilePrepare (the worker side)', () => {
  it('answers the analysis with its id and transfers the moves’ buffers', () => {
    const { response, transfer } = handleFilePrepare({ type: 'prepare', id: 7, text: FILE })
    expect(response.id).toBe(7)
    expect(response.result.ok).toBe(true)
    if (!response.result.ok) return
    expect(response.result.value.prepared.toolChanges).toHaveLength(1)
    expect(response.result.value.moves.segments).toBeGreaterThan(0)
    expect(response.result.value.operations.map((o) => o.label)).toEqual(['Pocket1'])
    expect(transfer).toEqual([
      response.result.value.moves.positions.buffer,
      response.result.value.moves.rapid.buffer,
    ])
  })

  it('a malformed message answers input.malformed, nothing transferred', () => {
    const { response, transfer } = handleFilePrepare({ type: 'prepare', id: 3, text: 42 })
    expect(response).toMatchObject({
      id: 3,
      result: { ok: false, error: { code: 'input.malformed' } },
    })
    expect(transfer).toEqual([])
  })
})

describe('workerFilePreparer', () => {
  it('resolves with the worker’s analysis; one worker serves the next file', async () => {
    const { p, workers } = preparer()
    const first = p.prepare(FILE)
    workers[0]!.answer()
    const r = await first
    expect(r.isOk() && r.unwrap().prepared.fileLines).toBe(9)
    const second = p.prepare('G21\nG0 X1\n')
    workers[0]!.answer()
    expect((await second).isOk()).toBe(true)
    expect(workers).toHaveLength(1)
  })

  it('cancel stops the busy worker and answers op.aborted; its late answer is dropped', async () => {
    const { p, workers } = preparer()
    const pending = p.prepare(FILE)
    p.cancel()
    const r = await pending
    expect(r.isErr() && r.unwrapErr().code).toBe('op.aborted')
    expect(workers[0]!.terminated).toBe(true)
    // a late answer of the stopped worker changes nothing
    expect(() => workers[0]!.answer()).not.toThrow()
    // the next file gets a fresh worker
    const next = p.prepare(FILE)
    expect(workers).toHaveLength(2)
    workers[1]!.answer()
    expect((await next).isOk()).toBe(true)
  })

  it('a new file replaces the one still preparing (the old one is op.aborted)', async () => {
    const { p, workers } = preparer()
    const old = p.prepare(FILE)
    const now = p.prepare('G21\nG0 X1\n')
    expect((await old).unwrapErr().code).toBe('op.aborted')
    expect(workers[0]!.terminated).toBe(true)
    workers[1]!.answer()
    const r = await now
    expect(r.isOk() && r.unwrap().prepared.fileLines).toBe(2)
  })

  it('an answer for another request id (stale) is dropped', async () => {
    const { p, workers } = preparer()
    const pending = p.prepare(FILE)
    const w = workers[0]!
    w.onmessage?.({
      data: handleFilePrepare({ type: 'prepare', id: w.got[0]!.id + 100, text: 'G0 X1' }).response,
    })
    let settled = false
    void pending.then(() => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)
    w.answer()
    expect((await pending).isOk()).toBe(true)
  })

  it('an error inside the worker comes back as its AppError', async () => {
    const { p, workers } = preparer()
    const pending = p.prepare(FILE)
    const w = workers[0]!
    w.onmessage?.({
      data: {
        type: 'prepared',
        id: w.got[0]!.id,
        result: {
          ok: false,
          error: fail('internal.unexpected', 'Preparing the gCode file failed.')
            .unwrapErr()
            .toWireData(),
        },
      },
    })
    const r = await pending
    expect(r.isErr() && r.unwrapErr().code).toBe('internal.unexpected')
    expect(r.unwrapErr().frames.map((f) => f.where)).toContain('run.fileWorker')
  })

  it('a malformed answer is input.malformed; a failing worker is internal.unexpected and replaced', async () => {
    const { p, workers } = preparer()
    const a = p.prepare(FILE)
    workers[0]!.onmessage?.({ data: { type: 'nonsense' } })
    expect((await a).unwrapErr().code).toBe('input.malformed')
    const b = p.prepare(FILE)
    workers[0]!.onerror?.({ message: 'script failed to load' })
    const e = (await b).unwrapErr()
    expect(e.code).toBe('internal.unexpected')
    expect(e.frames[0]?.data).toMatchObject({ message: 'script failed to load' })
    expect(workers[0]!.terminated).toBe(true)
    void p.prepare(FILE)
    expect(workers).toHaveLength(2)
  })
})

describe('inlineFilePreparer', () => {
  it('prepares on the caller’s thread; a cancel meanwhile answers op.aborted', async () => {
    const p = inlineFilePreparer()
    expect((await p.prepare(FILE)).isOk()).toBe(true)
    const pending = p.prepare(FILE)
    p.cancel()
    expect((await pending).unwrapErr().code).toBe('op.aborted')
  })
})

describe('the run store’s file load', () => {
  /** A preparer whose answers the test releases. */
  function heldPreparer(): FilePreparer & {
    release(r?: AppResult<GcodeFileAnalysis>): void
    cancels: number
  } {
    const waiting: ((r: AppResult<GcodeFileAnalysis>) => void)[] = []
    const inline = inlineFilePreparer()
    let last: AppResult<GcodeFileAnalysis> | undefined
    return {
      cancels: 0,
      async prepare(text) {
        last = await inline.prepare(text)
        return new Promise((resolve) => waiting.push(resolve))
      },
      cancel() {
        this.cancels++
      },
      release(r) {
        waiting.shift()?.(r ?? last ?? Ok(undefined as never))
      },
    }
  }

  async function loading(p: FilePreparer, path: string) {
    const bridge = createFakeBridge()
    bridge.setRunFile(path, FILE)
    const store = createRunStore(bridge, p)
    const done = store.getState().loadFile(path)
    expect(store.getState().file?.state).toBe('loading')
    // the read is in; the preparation waits
    await new Promise((r) => setTimeout(r, 0))
    return { store, bridge, done }
  }

  it('shows the file when its preparation answers', async () => {
    const p = heldPreparer()
    const { store, done } = await loading(p, '/cam/a.nc')
    p.release()
    await done
    const file = store.getState().file
    expect(file?.state).toBe('ready')
    expect(file?.state === 'ready' && file.operations.map((o) => o.label)).toEqual(['Pocket1'])
  })

  it('Close file during the load cancels it and drops its late result', async () => {
    const p = heldPreparer()
    const { store, done } = await loading(p, '/cam/a.nc')
    const before = p.cancels
    store.getState().closeFile()
    expect(p.cancels).toBe(before + 1)
    p.release()
    await done
    expect(store.getState().file).toBeUndefined()
  })

  it('another file loaded meanwhile wins; the first one’s result is dropped', async () => {
    const p = heldPreparer()
    const { store, bridge, done } = await loading(p, '/cam/a.nc')
    bridge.setRunFile('/cam/b.nc', 'G21\nG0 X1\n')
    const second = store.getState().loadFile('/cam/b.nc')
    await new Promise((r) => setTimeout(r, 0))
    p.release()
    await done
    expect(store.getState().file).toMatchObject({ state: 'loading', path: '/cam/b.nc' })
    p.release()
    await second
    expect(store.getState().file).toMatchObject({ state: 'ready', path: '/cam/b.nc' })
  })

  it('a failed preparation is the file’s one error banner state', async () => {
    const p = heldPreparer()
    const { store, done } = await loading(p, '/cam/a.nc')
    p.release(fail('internal.unexpected', 'The gCode file worker failed.'))
    await done
    expect(store.getState().file).toMatchObject({
      state: 'failed',
      name: 'a.nc',
      error: { code: 'internal.unexpected' },
    })
  })
})
