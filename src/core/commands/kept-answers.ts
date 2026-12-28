/**
 * Answers of a long measurement in the compute worker, the last ones by exactly their inputs (the
 * overcut check, the match with the reference model). `known` only reads, `peek` starts a missing
 * one and says `pending`, `wait` resolves with the answer and tries a failed one again. A
 * measurement nobody waits for ends when its slot asks for another one.
 * Docs: docs/architecture/stock-model.md#overcut-check, docs/modes/reference-model.md#match-with-the-model
 *
 * Headless.
 */
import { AppError } from '../../shared/errors/app-error'
import { Err, type AppResult, type AsyncAppResult } from '../../shared/result'

/** What to compare: `key` stands for exactly the inputs, `slot` for whose they are. */
export interface KeptAsk<I> {
  /** Whose question it is (a plan's setup, a part's model): a newer question of it replaces one nobody waits for. */
  readonly slot: string
  readonly key: string
  /** Built only when it is measured. */
  readonly input: () => AppResult<I>
}

export type KeptState<R> =
  | { readonly state: 'ready'; readonly value: R }
  | { readonly state: 'pending' }
  | { readonly state: 'failed'; readonly error: AppError }

export interface KeptAnswers<I, R> {
  known(ask: Pick<KeptAsk<I>, 'key'>): KeptState<R>
  peek(ask: KeptAsk<I>): KeptState<R>
  wait(ask: KeptAsk<I>, signal: AbortSignal): AsyncAppResult<R>
}

interface Running<R> {
  readonly slot: string
  readonly done: Promise<AppResult<R>>
  readonly abort: () => void
  waiting: number
}

/** The answers over `run` (a worker task), `kept` of them; `where` names it in an abort. */
export function createKeptAnswers<I, R>(
  run: (input: I, signal: AbortSignal) => AsyncAppResult<R>,
  kept: number,
  where: string,
): KeptAnswers<I, R> {
  const aborted = () => new AppError('op.aborted', `${where} was aborted`, { where })
  const done = new Map<string, AppResult<R>>()
  const running = new Map<string, Running<R>>()
  const start = (ask: KeptAsk<I>): Running<R> => {
    const known = running.get(ask.key)
    if (known !== undefined) return known
    for (const [key, r] of running)
      if (r.slot === ask.slot && r.waiting === 0) {
        running.delete(key)
        r.abort()
      }
    const control = new AbortController()
    const input = ask.input()
    const measured: AsyncAppResult<R> = input.isErr()
      ? Promise.resolve(input)
      : run(input.unwrap(), control.signal)
    const made: Running<R> = {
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
  const answer = (key: string): AppResult<R> | undefined => {
    const r = done.get(key)
    if (r === undefined) return undefined
    done.delete(key)
    done.set(key, r)
    return r
  }
  const known = ({ key }: Pick<KeptAsk<I>, 'key'>): KeptState<R> => {
    const r = answer(key)
    if (r === undefined) return { state: 'pending' }
    return r.isOk()
      ? { state: 'ready', value: r.unwrap() }
      : { state: 'failed', error: r.unwrapErr() }
  }
  return {
    known,
    peek(ask) {
      const state = known(ask)
      if (state.state === 'pending') start(ask)
      return state
    },
    async wait(ask, signal) {
      if (signal.aborted) return Err(aborted())
      const known = answer(ask.key)
      // an export or a start tries again what failed: a worker may have crashed only once
      if (known?.isOk() === true) return known
      const r = start(ask)
      r.waiting++
      let stop = () => undefined as void
      const left = new Promise<AppResult<R>>((resolve) => {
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
