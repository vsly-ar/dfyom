/**
 * Keys of a toolpath by exactly what a step reads (DF1351), beside the chained `inputHash`: an edit
 * that leaves an operation's request alone finds its toolpath again.
 * Doc: docs/architecture/workers.md#toolpath-cache
 */
import { hashJson } from '../plan/snapshot'
import type { Toolpath } from './model'

const ids = new WeakMap<Toolpath, number>()
let next = 0

/** A toolpath by its object: toolpaths are never changed in place, and the cache keeps them. */
export function toolpathId(tp: Toolpath): number {
  let id = ids.get(tp)
  if (id === undefined) ids.set(tp, (id = next++))
  return id
}

const plain = (v: object): boolean => {
  const proto: unknown = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/**
 * What JSON would lose, named so that it stays apart: infinite numbers (all `null`), maps and sets
 * (all `{}`). An instance of a class may hide what it holds (an `Option` does): it equals nothing,
 * so the step runs again.
 */
function named(v: unknown): unknown {
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v)
  if (Array.isArray(v)) return v.map(named)
  if (v instanceof Map) return { map: [...(v as Map<unknown, unknown>)].map(named) }
  if (v instanceof Set) return { set: [...(v as Set<unknown>)].map(named) }
  if (typeof v === 'object' && v !== null && !plain(v)) return { opaque: next++ }
  if (typeof v === 'object' && v !== null)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, named(x)]))
  return v
}

/** The key of what `step` makes of `input` (plain data only; toolpaths in it as their `toolpathId`). */
export const contentKey = (step: 'generate' | 'trim' | 'cap', input: object): string =>
  `${step}:${hashJson(named(input))}`
