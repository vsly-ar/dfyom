/**
 * Which part an id of a merged part belongs to: a plan of several parts numbers part `i`'s ids
 * from `i × PART_ID_STEP` (plan/plan-parts.ts). A part's own ids stay below it.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf6
 */

/** What part `i` adds to the number of each id it owns. */
export const PART_ID_STEP = 10000

/** The leading number of an id (`pocket10002_rough` → 10002); undefined for none. */
export function idNumber(id: string): number | undefined {
  const m = /^[a-z][a-zA-Z]*([1-9]\d*)/.exec(id)
  return m === null ? undefined : Number(m[1])
}

/**
 * The index (in `design.parts`) of the part a merged id belongs to: its leading number over
 * `PART_ID_STEP` (a plan's own derived ids, `<op>_rough`, `<op>_skin`, go with their operation).
 */
export function partIndexOf(id: string): number {
  const n = idNumber(id)
  return n === undefined ? 0 : Math.floor(n / PART_ID_STEP)
}
