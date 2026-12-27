/**
 * Two generations of one plan at a time make its toolpaths once (DF1505). After an edit Apply
 * regenerates a plan that is kept current; a Generate asked for meanwhile (an agent's or a script's
 * next call) used to make every toolpath and check beside it a second time, since both miss the
 * cache. Now it waits until the first is ready and then goes its usual way, over a full cache: what
 * it returns and checks does not depend on the other job, only how long it takes.
 * Doc: docs/architecture/workers.md#one-generation-at-a-time-df1505
 *
 * Headless.
 */
import type { JobContext, JobProgress } from '../commands/context'
import type { ToolpathCache } from './cache'

/** What tells one toolpath to make from another. */
interface Wanted {
  readonly planOperationId: string
  readonly inputHash: string
}

interface Running {
  readonly hashes: ReadonlySet<string>
  readonly trusted: boolean
  readonly pause: JobContext['pause']
  /** Ready, failed or aborted. */
  readonly over: Promise<void>
  readonly listeners: Set<(p: JobProgress) => void>
  last: JobProgress | undefined
}

/** By the project's own cache (`services.toolpaths`), not a pinned one; then by plan id. */
const running = new WeakMap<ToolpathCache, Map<string, Set<Running>>>()

/** The generation of a job: what it does is told to the jobs waiting for it. */
export interface Generation {
  readonly progress: (p: JobProgress) => void
  /** Its toolpaths and checks are in, or it ended without: nobody waits any longer. */
  readonly over: () => void
}

/** Registers a generation of the whole plan or of some operations; call `over` in any case. */
export function startGeneration(
  cache: ToolpathCache,
  planId: string,
  wanted: readonly Wanted[],
  trusted: boolean,
  pause: JobContext['pause'],
): Generation {
  let ended: () => void = () => undefined
  const mine: Running = {
    hashes: new Set(wanted.map((w) => w.inputHash)),
    trusted,
    pause,
    over: new Promise((r) => (ended = r)),
    listeners: new Set(),
    last: undefined,
  }
  const plans = running.get(cache) ?? new Map<string, Set<Running>>()
  running.set(cache, plans)
  const all = plans.get(planId) ?? new Set()
  plans.set(planId, all)
  all.add(mine)
  return {
    progress(p) {
      mine.last = p
      for (const l of mine.listeners) l(p)
    },
    over() {
      all.delete(mine)
      if (all.size === 0 && plans.get(planId) === all) plans.delete(planId)
      ended()
    },
  }
}

/**
 * Waits for a running generation that makes every toolpath of `wanted` in the same mode, telling
 * its progress as the own. It ends early when that job is paused or `signal` aborts (the caller's
 * next step sees it). Nothing to wait for: at once.
 */
export async function awaitSameGeneration(
  cache: ToolpathCache,
  planId: string,
  wanted: readonly Wanted[],
  trusted: boolean,
  signal: AbortSignal,
  progress: (p: JobProgress) => void,
): Promise<void> {
  const same = [...(running.get(cache)?.get(planId) ?? [])].find(
    (r) =>
      r.trusted === trusted && !r.pause.paused && wanted.every((w) => r.hashes.has(w.inputHash)),
  )
  if (same === undefined || signal.aborted) return
  const undo: (() => void)[] = []
  const paused = new Promise<void>((r) => undo.push(same.pause.onChange((on) => on && r())))
  const aborted = new Promise<void>((r) => {
    const stop = () => r()
    signal.addEventListener('abort', stop, { once: true })
    undo.push(() => signal.removeEventListener('abort', stop))
  })
  if (same.last !== undefined) progress(same.last)
  same.listeners.add(progress)
  undo.push(() => same.listeners.delete(progress))
  try {
    await Promise.race([same.over, paused, aborted])
  } finally {
    for (const u of undo) u()
  }
}
