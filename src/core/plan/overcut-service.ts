/**
 * The host's answers of the overcut check (`Services.overcut`): the last ones by exactly their
 * inputs. `peek` never measures (a miss starts it and says `pending`), `wait` resolves with the
 * answer and tries a failed one again. A measurement nobody waits for ends when its setup asks for
 * another one.
 * Doc: docs/architecture/stock-model.md#overcut-check
 *
 * Headless.
 */
import { AppError } from '../../shared/errors/app-error'
import { Err, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { OvercutInput, OvercutResult } from '../stock/overcut'

/** What to compare: `key` stands for exactly the inputs, `slot` for whose they are. */
export interface OvercutAsk {
  /** The plan's setup: a newer question of it replaces one nobody waits for. */
  readonly slot: string
  readonly key: string
  /** Built only when it is measured. */
  readonly input: () => AppResult<OvercutInput>
}

export type OvercutState =
  | { readonly state: 'ready'; readonly value: OvercutResult }
  | { readonly state: 'pending' }
  | { readonly state: 'failed'; readonly error: AppError }

export interface OvercutService {
  peek(ask: OvercutAsk): OvercutState
  wait(ask: OvercutAsk, signal: AbortSignal): AsyncAppResult<OvercutResult>
}

/** Answers kept (the setups of a few plans, some undo steps each). */
export const OVERCUT_KEPT = 32

interface Running {
  readonly slot: string
  readonly done: Promise<AppResult<OvercutResult>>
  readonly abort: () => void
  waiting: number
}

const aborted = () =>
  new AppError('op.aborted', 'the overcut check was aborted', { where: 'plan.overcut' })

/** The service over `run` (the compute worker's `plan.overcut`). */
export function createOvercutService(
  run: (input: OvercutInput, signal: AbortSignal) => AsyncAppResult<OvercutResult>,
  kept = OVERCUT_KEPT,
): OvercutService {
  const done = new Map<string, AppResult<OvercutResult>>()
  const running = new Map<string, Running>()
  const start = (ask: OvercutAsk): Running => {
    const known = running.get(ask.key)
    if (known !== undefined) return known
    for (const [key, r] of running)
      if (r.slot === ask.slot && r.waiting === 0) {
        running.delete(key)
        r.abort()
      }
    const control = new AbortController()
    const input = ask.input()
    const measured: AsyncAppResult<OvercutResult> = input.isErr()
      ? Promise.resolve(input)
      : run(input.unwrap(), control.signal)
    const made: Running = {
      slot: ask.slot,
      waiting: 0,
      abort: () => {
        control.abort()
      },
      done: measured.then((r) => {
        if (running.get(ask.key) === made) running.delete(ask.key)
        // an aborted one is not an answer: the next question starts it again
        if (r.isOk() || r.unwrapErr().code !== 'op.aborted') {
          done.delete(ask.key)
          done.set(ask.key, r)
          while (done.size > kept) done.delete(done.keys().next().value!)
        }
        return r
      }),
    }
    running.set(ask.key, made)
    return made
  }
  const answer = (key: string): AppResult<OvercutResult> | undefined => {
    const r = done.get(key)
    if (r === undefined) return undefined
    done.delete(key)
    done.set(key, r)
    return r
  }
  return {
    peek(ask) {
      const r = answer(ask.key)
      if (r === undefined) {
        start(ask)
        return { state: 'pending' }
      }
      return r.isOk()
        ? { state: 'ready', value: r.unwrap() }
        : { state: 'failed', error: r.unwrapErr() }
    },
    async wait(ask, signal) {
      if (signal.aborted) return Err(aborted())
      const known = answer(ask.key)
      // an export or a start tries again what failed: a worker may have crashed only once
      if (known?.isOk() === true) return known
      const r = start(ask)
      r.waiting++
      let stop = () => undefined as void
      const left = new Promise<AppResult<OvercutResult>>((resolve) => {
        stop = () => {
          resolve(Err(aborted()))
        }
        signal.addEventListener('abort', stop, { once: true })
      })
      const out = await Promise.race([r.done, left])
      signal.removeEventListener('abort', stop)
      r.waiting--
      // the last one who waited gave up
      if (signal.aborted && r.waiting === 0 && running.get(ask.key) === r) {
        running.delete(ask.key)
        r.abort()
      }
      return out
    },
  }
}
