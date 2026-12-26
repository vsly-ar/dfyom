/**
 * A computation in pieces (`Stepped`) on the main process, with commands and queries answered in
 * between (hardening DF1430); `finish` is the same one at once, for a query.
 * Doc: docs/architecture/workers.md#findings-computed-in-slices
 *
 * Headless.
 */
import { systemTimers } from '../commands/context'
import type { Stepped } from '../workers/steps'

/** A slice ends at the first step past this (ms): commands and queries are answered in between. */
const SLICE = 25

/**
 * Runs `steps` to its end, giving the event loop a turn between slices; 'aborted' when `stop` says
 * so at one of them. What a step computes is not cut short: steps are to be small.
 */
export async function inSlices<T>(
  steps: Stepped<T>,
  stop: () => boolean,
): Promise<{ readonly value: T } | 'aborted'> {
  let since = -Infinity
  for (;;) {
    if (performance.now() - since > SLICE) {
      await new Promise<void>((r) => systemTimers.set(r, 0))
      if (stop()) return 'aborted'
      since = performance.now()
    }
    const next = steps.next()
    if (next.done === true) return { value: next.value }
  }
}
