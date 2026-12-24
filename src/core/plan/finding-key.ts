/**
 * Hardening DF893 PR2 (user TG #1055): a plan finding's dismissal key and the split of a plan's
 * findings into active and dismissed ones. The key is the finding's code, rule, plan operation,
 * field and setup (never its position in a list), so a dismissal outlives a regeneration and a
 * finding whose cause moves comes back. DF1403: a finding about places also has its `scope`, so
 * it comes back with a place that was not dismissed. Errors are never dismissed.
 * Doc: docs/plans/proposal-plan-ui-revamp.md (PR2), docs/conventions/ui.md#warnings-and-dfm
 */
import type { PlanWarning } from './checks'

type Keyed = Pick<PlanWarning, 'code' | 'rule' | 'planOperationId' | 'field' | 'params'>

/** More places than this are one token: then any change of them brings the finding back. */
const SCOPE_MAX = 60
/** Off the round and half millimetres, so that rounding does not move a place to the next cell. */
const CELL_SHIFT = 0.37

/** FNV-1a in capitals and digits: never like an operation's id in a finding's params. */
function token(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36).toUpperCase()
}

/** One place: its position (from its shape's centre, so that a moved shape keeps it), and its size where known, to 1 mm. */
export const placeToken = (at: readonly number[]): string =>
  token(at.map((v) => Math.floor(v + CELL_SHIFT)).join('|'))

/** DF1407: a place that has a name: an operation, a workholding item, a pair of operations. */
export const nameToken = (...names: readonly string[]): string => token(names.join('|'))

/** DF1403: a finding's `scope` param: the places it is about, in any order. */
export function findingScope(places: readonly string[]): string {
  const all = [...new Set(places)].sort()
  return all.length > SCOPE_MAX ? token(all.join('.')) : all.join('.')
}

/** `code|rule|planOperationId|field|setupId` (empty parts for what the finding lacks). */
function baseKey(w: Keyed): string {
  const setup = w.params['setupId']
  return [
    w.code,
    w.rule,
    w.planOperationId ?? '',
    w.field ?? '',
    typeof setup === 'string' ? setup : '',
  ].join('|')
}

const scopeOf = (w: Keyed): string => {
  const scope = w.params['scope']
  return typeof scope === 'string' ? scope : ''
}

/** The base key, and `|scope` for a finding about places. */
export function findingKey(w: Keyed): string {
  const scope = scopeOf(w)
  return scope === '' ? baseKey(w) : `${baseKey(w)}|${scope}`
}

/** A stored key's base and places. */
function parts(key: string): { base: string; places: string[] } {
  const all = key.split('|')
  return { base: all.slice(0, 5).join('|'), places: (all[5] ?? '').split('.').filter(Boolean) }
}

/**
 * The findings `dismissed` (a plan's `dismissed` keys) leaves active, and the dismissed ones: a
 * finding about places only when every one of them was dismissed, at once or one after the other.
 */
export function splitDismissed<T extends Keyed & Pick<PlanWarning, 'severity'>>(
  findings: readonly T[],
  dismissed: readonly string[] | undefined,
): { active: T[]; dismissed: T[] } {
  if (dismissed === undefined || dismissed.length === 0)
    return { active: [...findings], dismissed: [] }
  const keys = new Set(dismissed)
  const places = new Map<string, Set<string>>()
  for (const key of keys) {
    const k = parts(key)
    const had = places.get(k.base) ?? new Set()
    places.set(k.base, had)
    for (const p of k.places) had.add(p)
  }
  const covered = (f: T): boolean => {
    const scope = scopeOf(f)
    if (scope === '') return keys.has(baseKey(f))
    const known = places.get(baseKey(f))
    return known !== undefined && scope.split('.').every((p) => known.has(p))
  }
  const active: T[] = []
  const out: T[] = []
  for (const f of findings) (f.severity !== 'error' && covered(f) ? out : active).push(f)
  return { active, dismissed: out }
}

/** `dismissed` without what hides the findings of `keys`: also a key of more places than now. */
export function restored(dismissed: readonly string[], keys: readonly string[]): string[] {
  const back = keys.map(parts)
  return dismissed.filter((key) => {
    const k = parts(key)
    return !back.some(
      (b) =>
        b.base === k.base &&
        (b.places.length === 0
          ? k.places.length === 0
          : b.places.some((p) => k.places.includes(p))),
    )
  })
}
