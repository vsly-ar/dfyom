/**
 * Answers kept by their **content** (hardening DF1257): the key is the text of everything the
 * answer is made from, so an edit that changes none of it, or an undo, finds the answer again, and
 * a kept answer is never stale. For steps of a query that an edit rarely changes; what follows from
 * a whole plan record is kept by the record instead (kept-plan.ts).
 *
 * Rules for a new one: the computation reads its arguments only, and the key is made of all of
 * them, not of a hand-written list; what cannot be written as text (a function, a class) is not an
 * argument. Bounded by entries and by the keys' length, the least recently used goes first; no
 * value made through a trap of the 2D library is kept.
 * Doc: docs/architecture/commands.md#kept-by-content
 */
import type { Region2dPort } from '../geometry/2d/port'
import { keepUnlessTrapped } from '../geometry/2d/traps'

/**
 * Off: every answer is computed and none is kept, in the caches of this module and in those of the
 * links and the material check. For tests that compare a kept answer with a fresh one.
 */
export const keptAnswers = { on: true }

export interface KeptByContent<V> {
  /** The answer kept for `key`, else `compute()`'s. `port`: the 2D port `compute` reads. */
  (key: string, compute: () => V, port?: Region2dPort): V
  /** The answer kept for `key` (of a computation without a 2D port), if there is one. */
  readonly get: (key: string) => V | undefined
  /** Keeps an answer computed elsewhere (a worker) for `key`: exactly what `compute` would give. */
  readonly set: (key: string, value: V) => void
  /** Answers computed so far (tests count them). */
  readonly computed: () => number
}

/** At most `entries` answers with keys of `chars` characters together, per 2D port. */
export function keptByContent<V>(max: {
  readonly entries: number
  readonly chars: number
}): KeptByContent<V> {
  // insertion order = least recently used first
  interface Kept {
    readonly answers: Map<string, V>
    chars: number
  }
  const none: Kept = { answers: new Map(), chars: 0 }
  const byPort = new WeakMap<Region2dPort, Kept>()
  let computed = 0
  const keptFor = (port: Region2dPort | undefined): Kept => {
    if (port === undefined) return none
    let kept = byPort.get(port)
    if (kept === undefined) byPort.set(port, (kept = { answers: new Map(), chars: 0 }))
    return kept
  }
  const take = (kept: Kept, key: string): V | undefined => {
    const v = kept.answers.get(key)
    if (v !== undefined) {
      kept.answers.delete(key)
      kept.answers.set(key, v)
    }
    return v
  }
  const put = (kept: Kept, key: string, v: V): void => {
    const { answers } = kept
    if (key.length > max.chars) return
    if (!answers.has(key)) kept.chars += key.length
    answers.set(key, v)
    for (const oldest of answers.keys()) {
      if (answers.size <= max.entries && kept.chars <= max.chars) break
      answers.delete(oldest)
      kept.chars -= oldest.length
    }
  }
  const of = (key: string, compute: () => V, port?: Region2dPort): V => {
    const counted = () => {
      computed++
      return compute()
    }
    if (!keptAnswers.on) return counted()
    const kept = keptFor(port)
    if (kept.answers.has(key)) return take(kept, key)!
    return keepUnlessTrapped(port, counted, (v) => put(kept, key, v))
  }
  return Object.assign(of, {
    computed: () => computed,
    get: (key: string) => (keptAnswers.on ? take(none, key) : undefined),
    set: (key: string, value: V) => {
      if (keptAnswers.on) put(none, key, value)
    },
  })
}
