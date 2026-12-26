/**
 * Traps of the 2D library (out of memory or stack under load, a Rust panic): the binding retries
 * the trapped call once, unchanged, on a restarted instance; a second trap is an error with rule
 * `trap`. Such an error is never handled like a geometric failure (no nudged offset, no smaller
 * corner radius, no fallback): code that catches port errors passes it on (`isRegion2dTrap`), and
 * `guardRegion2dTraps` fails a whole run in which one was swallowed anyway, so a transient trap
 * can never change a result (D-df629).
 * Doc: docs/architecture/shapes.md#traps-of-the-library
 */
import type { AppError } from '../../../shared/errors/app-error'
import { Err, type AppResult } from '../../../shared/result'
import type { Region2dPort } from './port'
import { region2dError } from './wire'

/** Whether `e` is a trap of the 2D library (rule `trap`): pass it on, never fall back. */
export const isRegion2dTrap = (e: AppError): boolean => e.issues.some((i) => i.rule === 'trap')

/**
 * The port's trap count now (0 without a port): with `keepable`, whether a value computed since
 * may be cached (DF630).
 */
export const trapCount = (port: Region2dPort | undefined): number => port?.traps() ?? 0

/**
 * Whether a value computed since the port's `traps()` read `before` may be cached: the port did
 * not trap meanwhile. A cache must not keep a trap's error (a trap is transient) nor a value a
 * fallback made of it: the retry the trap's error asks for would read it again, with no trap
 * counted for the backstop to see (DF630).
 */
export const keepable = (port: Region2dPort | undefined, before: number): boolean =>
  trapCount(port) === before

/**
 * `compute()`, handed to `keep` only when the port did not trap during it (`keepable`): how a
 * memo stores a value whose computation may call the 2D port (DF631). Every memo or cache in
 * `src/core` whose value the port may have touched stores it through this (or `portMemo`).
 */
export function keepUnlessTrapped<V>(
  port: Region2dPort | undefined,
  compute: () => V,
  keep: (value: V) => void,
): V {
  const before = trapCount(port)
  const value = compute()
  if (keepable(port, before)) keep(value)
  return value
}

export interface PortMemo<K extends object, V> {
  (key: K, port: Region2dPort | undefined, compute: () => V, sub?: string): V
  /** Whether there is a kept value. */
  readonly has: (key: K, port: Region2dPort | undefined, sub?: string) => boolean
}

/**
 * A memo by an object (held weakly), the port and a string, that keeps no value computed during
 * a trap of the port (`keepUnlessTrapped`, DF631): `memo(key, port, compute)` answers the kept
 * value, else `compute()`'s. `sub` splits one object's values (a setup id, a frame).
 */
export function portMemo<K extends object, V>(): PortMemo<K, V> {
  const byKey = new WeakMap<K, Map<Region2dPort | undefined, Map<string, V>>>()
  const memo = (key: K, port: Region2dPort | undefined, compute: () => V, sub = ''): V => {
    let byPort = byKey.get(key)
    if (byPort === undefined) byKey.set(key, (byPort = new Map()))
    let bySub = byPort.get(port)
    if (bySub === undefined) byPort.set(port, (bySub = new Map()))
    if (bySub.has(sub)) return bySub.get(sub)!
    const into = bySub
    return keepUnlessTrapped(port, compute, (v) => into.set(sub, v))
  }
  return Object.assign(memo, {
    has: (key: K, port: Region2dPort | undefined, sub = '') =>
      byKey.get(key)?.get(port)?.has(sub) === true,
  })
}

/**
 * `run`, failed with a `trap` error when the port trapped during it (twice on one call) and the
 * run did not already fail with it: a fallback somewhere swallowed the trap, so the result may
 * differ from the one without it.
 */
export function guardRegion2dTraps<T>(
  port: Region2dPort | undefined,
  run: () => AppResult<T>,
  where: string,
): AppResult<T> {
  const before = port?.traps() ?? 0
  return failIfTrapped(port, before, run(), where)
}

/**
 * `out` of a run that started when the port's `traps()` read `before` (async runs, which
 * `guardRegion2dTraps` cannot wrap): failed with a `trap` error when the port trapped since.
 */
export function failIfTrapped<T>(
  port: Region2dPort | undefined,
  before: number,
  out: AppResult<T>,
  where: string,
): AppResult<T> {
  const after = port?.traps() ?? 0
  if (after === before || (out.isErr() && isRegion2dTrap(out.unwrapErr()))) return out
  return Err(
    region2dError(
      'trap',
      'the 2D library failed twice in a row (out of memory or stack); try again',
      where,
      { traps: after - before },
    ),
  )
}
