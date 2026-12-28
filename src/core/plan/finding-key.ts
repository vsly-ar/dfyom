/**
 * Hardening DF893 PR2 (user TG #1055): a plan finding's dismissal key and the split of a plan's
 * findings into active and dismissed ones. The key is the finding's code, rule, plan operation,
 * field and setup (never its position in a list), so a dismissal outlives a regeneration and a
 * finding whose cause moves comes back. DF1403: a finding about places also has its `scope`, so
 * it comes back with a place that was not dismissed. Alpha SF3: a finding without places has its
 * deciding values there, so it comes back when they change. Errors and "stock changed" are never
 * dismissed.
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

/** Before a token of values: no place's or name's token has it. */
const VALUES = '='

/** SF3: a place with how bad it is there (`rough`: a value already rounded off, `roughly`). */
export const gradedToken = (place: string, rough: string): string =>
  `${place}${VALUES}${token(rough)}`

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

/** Params that say where or under which name, not how bad: they decide nothing. */
const NOT_DECIDING: ReadonlySet<string> = new Set([
  ...['setupId', 'x', 'y', 'z', 'u', 'v', 'moveIndex', 'moves'],
  ...['name', 'setup', 'toolName'],
])

/** Advice on time: its numbers are estimates that move with every edit, and no danger grows. */
const ADVICE: ReadonlySet<string> = new Set([
  'plan.roughSuggestion|faster',
  'plan.toolOrder|fewerChanges',
  'plan.check|slowStepdown',
  'plan.check|adaptiveSlower',
  'plan.check|slopeAdaptive',
  'plan.check|regionFaster',
])

/** Rules that the plan and the export say with other params: the ones both have. */
const DECIDING: Readonly<Record<string, readonly string[]>> = {
  'plan.machine|maxFeedRate': ['feedRate', 'plungeRate', 'feed', 'max'],
}

/**
 * A deciding value to two significant digits: a finding returns with another value, not with every
 * small edit. The factor keeps round values off the ties, where a rounding error would decide.
 */
export const roughly = (v: number): string => (v * 1.0037).toPrecision(2)

/** SF3: the deciding values of a finding as one token; '' without any. */
function valuesToken(w: Keyed): string {
  const rule = `${w.code}|${w.rule}`
  if (ADVICE.has(rule)) return ''
  const keys = DECIDING[rule] ?? Object.keys(w.params).sort()
  const values = keys.flatMap((k) => {
    const v = w.params[k]
    if (v === undefined || NOT_DECIDING.has(k)) return []
    return [typeof v === 'number' ? roughly(v) : v]
  })
  return values.length === 0 ? '' : `${VALUES}${nameToken(...values)}`
}

const scopeOf = (w: Keyed): string => {
  const scope = w.params['scope']
  return typeof scope === 'string' ? scope : valuesToken(w)
}

/** The base key, and `|scope` for a finding about places or with deciding values. */
export function findingKey(w: Keyed): string {
  const scope = scopeOf(w)
  return scope === '' ? baseKey(w) : `${baseKey(w)}|${scope}`
}

const MODEL = { code: 'plan.modelDiffers', rule: 'differs' } as const

/**
 * The key of a difference from the reference model by its places (`params.scope`): Design
 * dismisses its own finding by it too.
 * Doc: docs/modes/reference-model.md#dismissing-a-wanted-difference
 */
export const modelDiffersKey = (params: Readonly<Record<string, unknown>>): string =>
  findingKey({ ...MODEL, params: { scope: String(params['scope']) } })

/** The dismissed differences from the model among a plan's keys: the part's, not the plan's own. */
export const dismissedModel = (keys: readonly string[] | undefined): string[] =>
  (keys ?? []).filter((k) => k.startsWith(`${MODEL.code}|${MODEL.rule}|`))

/** What a finding is about whatever its values are: a search compares two plans by it. */
export function findingCause(w: Keyed): string {
  const places = scopeOf(w)
    .split('.')
    .map((t) => t.split(VALUES)[0]!)
    .filter(Boolean)
  return places.length === 0 ? baseKey(w) : `${baseKey(w)}|${places.join('.')}`
}

/** Whether a finding can be dismissed: no error, and never what the stock is (SF3). */
export const dismissible = (w: Pick<PlanWarning, 'code' | 'severity'>): boolean =>
  w.severity !== 'error' && w.code !== 'plan.stockChanged' && w.code !== 'plan.stockShape'

/** A stored key's base and places. */
function parts(key: string): { base: string; places: string[] } {
  const all = key.split('|')
  return { base: all.slice(0, 5).join('|'), places: (all[5] ?? '').split('.').filter(Boolean) }
}

/** The finding's params with the `scope` of its key, for an agent, which builds the key from them. */
export function scopedParams(w: Keyed & Pick<PlanWarning, 'severity'>): PlanWarning['params'] {
  const scope = scopeOf(w)
  return scope === '' || !dismissible(w) ? { ...w.params } : { ...w.params, scope }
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
  for (const f of findings) (dismissible(f) && covered(f) ? out : active).push(f)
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
