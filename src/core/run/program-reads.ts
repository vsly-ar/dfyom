/**
 * DF1502: what is read from a program's lines alone (its resume points, its outline) is read once
 * per kept program: opening "Start run?" again gets the same frozen lines (kept-programs.ts).
 * Whatever else a reading depends on is in its `key`; what it gives is changed by nobody.
 * Doc: docs/architecture/grbl.md#a-program-is-made-once-alpha-pf3
 */
type Kept = Map<string, { readonly key: string; readonly read: unknown }>

const kept = new WeakMap<readonly string[], Kept>()

/** `read()` for these lines, or what it gave for the same `name` and `key` last time. */
export function readOnce<T>(lines: readonly string[], name: string, key: string, read: () => T): T {
  // lines that can still change (a file's, a program that is not kept) are read every time
  if (!Object.isFrozen(lines)) return read()
  let own = kept.get(lines)
  if (own === undefined) kept.set(lines, (own = new Map()))
  const had = own.get(name)
  if (had?.key === key) return had.read as T
  const made = read()
  own.set(name, { key, read: made })
  return made
}
