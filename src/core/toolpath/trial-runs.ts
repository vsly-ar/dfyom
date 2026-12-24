/**
 * The trials of a plan's notes that run after its toolpaths are ready (DF1352): one run per plan
 * at a time. A generation of the whole plan stops the run before it and compares again (what was
 * generated is in the cache); one of some operations waits for it.
 * Doc: docs/architecture/workers.md#the-trials-after-the-toolpaths-df1352
 *
 * Headless.
 */
import type { ToolpathCache } from './cache'

interface Run {
  readonly stop: () => void
  readonly ended: Promise<void>
}

/** By the project's own cache (`services.toolpaths`), not a pinned one; then by plan id. */
const runs = new WeakMap<ToolpathCache, Map<string, Run>>()

const runsOf = (cache: ToolpathCache): Map<string, Run> => {
  const known = runs.get(cache)
  if (known !== undefined) return known
  const made = new Map<string, Run>()
  runs.set(cache, made)
  return made
}

/** Stops the plan's running trials: a newer generation makes them again. */
export function stopTrials(cache: ToolpathCache, planId: string): void {
  runs.get(cache)?.get(planId)?.stop()
}

const aborts = (signal: AbortSignal): Promise<void> =>
  new Promise((r) => {
    if (signal.aborted) r()
    else signal.addEventListener('abort', () => r(), { once: true })
  })

/** One job's trials: `stop` ends them, also before `run`; `run` makes them when it is their turn. */
export interface TrialRun {
  readonly stop: () => void
  run(trials: (signal: AbortSignal) => Promise<'aborted' | undefined>): Promise<'done' | 'stopped'>
}

/** `job`: the job's signal (Cancel, a newer Apply). `whole`: every operation was generated. */
export function trialRun(
  cache: ToolpathCache,
  planId: string,
  job: AbortSignal,
  whole: boolean,
): TrialRun {
  const own = new AbortController()
  const stop = () => own.abort()
  if (job.aborted) stop()
  else job.addEventListener('abort', stop, { once: true })
  return {
    stop,
    async run(trials) {
      const mine = runsOf(cache)
      for (;;) {
        const before = mine.get(planId)
        if (before === undefined || own.signal.aborted) break
        if (whole) before.stop()
        await Promise.race([before.ended, aborts(own.signal)])
      }
      if (own.signal.aborted) return 'stopped'
      let ended: () => void = () => undefined
      mine.set(planId, { stop, ended: new Promise((r) => (ended = r)) })
      try {
        const r = await trials(own.signal)
        return r === 'aborted' || own.signal.aborted ? 'stopped' : 'done'
      } finally {
        mine.delete(planId)
        ended()
      }
    },
  }
}
