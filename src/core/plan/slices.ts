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

const turn = (): Promise<void> => new Promise((r) => systemTimers.set(r, 0))

/** When `breathe` last gave a turn: one clock for all, as many short loops may follow each other. */
let breathed = -Infinity

/** To await between the pieces of an async loop: past a slice, the event loop gets a turn. */
export async function breathe(): Promise<void> {
  if (performance.now() - breathed <= SLICE) return
  await turn()
  breathed = performance.now()
}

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
      await turn()
      if (stop()) return 'aborted'
      since = performance.now()
    }
    const next = steps.next()
    if (next.done === true) return { value: next.value }
  }
}
