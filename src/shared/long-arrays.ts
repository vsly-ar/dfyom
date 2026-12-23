/**
 * Arrays that grow with a path, a mesh, a program or an imported file. Spread into a call
 * (`Math.min(...xs)`, `out.push(...xs)`) each entry takes a place on the stack: about 120,000 of
 * them overflow it, fewer deep in a call or in a worker (DF1320, DF1321). These loop instead.
 * Arrays with a small fixed bound (corners, axes, tools) may be spread.
 */

/** `Math.min(start, ...values)`; as there, Infinity without values and NaN with one. */
export function minOf(values: ArrayLike<number>, start = Infinity): number {
  let least = start
  for (let i = 0; i < values.length; i++) least = Math.min(least, values[i]!)
  return least
}

/** `Math.max(start, ...values)`; as there, −Infinity without values and NaN with one. */
export function maxOf(values: ArrayLike<number>, start = -Infinity): number {
  let most = start
  for (let i = 0; i < values.length; i++) most = Math.max(most, values[i]!)
  return most
}

/** `into.push(...items)`. */
export function pushAll<T>(into: T[], items: readonly T[]): void {
  // the length first: `items` may be `into`
  const n = items.length
  for (let i = 0; i < n; i++) into.push(items[i]!)
}
