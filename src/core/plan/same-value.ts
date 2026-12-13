/**
 * Comparison of plan and design values.
 * Doc: docs/modes/plan-v0.1.md#implementation-task-213
 */

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const isQuantity = (v: unknown): v is Rec =>
  isRec(v) && typeof v['kind'] === 'string' && typeof v['source'] === 'string' && isRec(v['exact'])

const sameRational = (a: unknown, b: unknown) =>
  isRec(a) && isRec(b) && a['num'] === b['num'] && a['den'] === b['den']

function sameQuantity(a: Rec, b: Rec): boolean {
  if (a['kind'] !== b['kind'] || !sameRational(a['exact'], b['exact'])) return false
  const ta = a['tolerance']
  const tb = b['tolerance']
  if (ta === undefined || tb === undefined) return ta === tb
  return (
    isRec(ta) &&
    isRec(tb) &&
    sameRational(ta['upper'], tb['upper']) &&
    sameRational(ta['lower'], tb['lower'])
  )
}

/**
 * Structural equality where quantities compare by exact value and tolerance deviations, not by
 * `source`, unit or notation (the design keeps the user's notation for display only).
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (isQuantity(a) && isQuantity(b)) return sameQuantity(a, b)
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => sameValue(x, b[i]))
  if (!isRec(a) || !isRec(b)) return false
  const ka = Object.keys(a).filter((k) => a[k] !== undefined)
  const kb = Object.keys(b).filter((k) => b[k] !== undefined)
  return ka.length === kb.length && ka.every((k) => sameValue(a[k], b[k]))
}
