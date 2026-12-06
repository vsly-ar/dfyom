/**
 * PW8: Design no longer holds roughing (roughing is a Plan pass). A project saved before keeps
 * its design roughing in its part records: `roughingPass` and `leave` on pockets and profiles,
 * the `<id>_roughing` operations (`roughing: true`, a pattern's `roughing` role, a hole's
 * `hex_roughing`), a pattern's `roughing` and a hole's `hexRoughing`. They are dropped when the
 * project loads, with a notice; the project is then modified and nothing is written until the
 * user saves (the coordinator's decision, 2026-12-06). No migration, no schema version bump
 * (pre-alpha). Works on the raw records, before they are parsed.
 * A plan saved before keeps the same roughing in its design copy and machines it as a plan
 * operation of its own: `convertPlanRoughing` turns each into a Roughing pass on its owner with
 * the same tool, stock to leave, clearing values, feeds and place, so the plan cuts as before and
 * never twice (the PW8 close, 2026-12-06).
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
 */
import { typeKeys } from '../plan/passes/fields'

/** A part whose design roughing was dropped on load. */
export interface RoughingDropped {
  readonly partId: string
  readonly name: string
  /** Its plans whose roughing operations became Roughing passes (the cut is unchanged). */
  readonly plans?: readonly { readonly planId: string; readonly name: string }[]
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** A part record without its design roughing; undefined when it held none. */
function dropped(part: Record<string, unknown>): Record<string, unknown> | undefined {
  let changed = false
  const ops = Array.isArray(part['operations']) ? part['operations'] : []
  const kept: unknown[] = []
  for (const op of ops) {
    if (!isRecord(op)) {
      kept.push(op)
      continue
    }
    if (op['roughing'] === true) {
      changed = true
      continue
    }
    if ('roughingPass' in op || 'leave' in op || 'roughingOf' in op) {
      const { roughingPass: _p, leave: _l, roughingOf: _o, ...rest } = op
      kept.push(rest)
      changed = true
    } else kept.push(op)
  }
  const features = Array.isArray(part['features']) ? part['features'] : undefined
  const keptFeatures = features?.map((f) => {
    if (!isRecord(f) || (!('roughing' in f) && !('hexRoughing' in f))) return f
    const { roughing: _r, hexRoughing: _h, ...rest } = f
    changed = true
    return rest
  })
  if (!changed) return undefined
  return {
    ...part,
    operations: kept,
    ...(keptFeatures === undefined ? {} : { features: keptFeatures }),
  }
}

/** The part records without design roughing, and the parts that held some. */
export function dropDesignRoughing(parts: Readonly<Record<string, unknown>>): {
  readonly parts: Record<string, unknown>
  readonly dropped: readonly RoughingDropped[]
} {
  const out: Record<string, unknown> = { ...parts }
  const list: RoughingDropped[] = []
  for (const [id, part] of Object.entries(parts)) {
    if (!isRecord(part)) continue
    const next = dropped(part)
    if (next === undefined) continue
    out[id] = next
    list.push({ partId: id, name: typeof part['name'] === 'string' ? part['name'] : id })
  }
  return { parts: out, dropped: list }
}

type Rec = Record<string, unknown>
const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRecord) : [])
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []

/**
 * The design operation a design roughing operation roughs: its `roughingOf` (a plain pocket's or
 * profile's, a hex recess's), or a pattern's cells (`roughing` role: the feature's pocket).
 */
function ownerOf(r: Rec, ops: readonly Rec[]): string | undefined {
  if (typeof r['roughingOf'] === 'string') return r['roughingOf']
  if (r['featureRole'] !== 'roughing' || typeof r['featureId'] !== 'string') return undefined
  const cells = ops.find((o) => o['featureId'] === r['featureId'] && o['featureRole'] === 'pocket')
  return typeof cells?.['id'] === 'string' ? cells['id'] : undefined
}

/**
 * A raw plan record saved before PW8 with its design roughing turned into Roughing passes; undefined
 * when its design copy holds none. Each roughing plan operation (all its design operations
 * roughing operations) leaves the setup with its passes; its owners' plan operations in the same
 * setup get one `rough` pass at the place of its first pass, with its tool copy, its stock to leave
 * (the roughing operation's `leave`), its clearing values and feeds (its clearing pass's). The
 * machining view (`machiningDTO`) then builds the same roughing operation again. A roughing whose
 * owner is in another setup is dropped (Plan adds it back as a pass). The design copy (`part`,
 * `taken`) loses its roughing as Design's does (`dropDesignRoughing`).
 */
export function convertPlanRoughing(raw: unknown): Rec | undefined {
  if (!isRecord(raw) || !isRecord(raw['design'])) return undefined
  const design = raw['design']
  const part = isRecord(design['part']) ? design['part'] : undefined
  if (part === undefined) return undefined
  const ops = recs(part['operations'])
  const roughings = ops.filter((o) => o['roughing'] === true && typeof o['id'] === 'string')
  if (roughings.length === 0 && dropped(part) === undefined) return undefined
  const roughIds = new Set(roughings.map((o) => o['id'] as string))
  const owners = new Map(roughings.map((r) => [r['id'] as string, ownerOf(r, ops)]))
  const keys = new Set<string>(typeKeys('rough'))
  const setups = recs(raw['setups']).map((setup) => {
    const operations = recs(setup['operations'])
    let passes = recs(setup['passes'])
    const taken = new Set(passes.map((p) => p['id']))
    const removed = new Set<string>()
    for (const op of operations) {
      const ids = strings(op['designOperationIds'])
      if (ids.length === 0 || !ids.every((id) => roughIds.has(id))) continue
      const opId = op['id'] as string
      removed.add(opId)
      const targets = [
        ...new Set(
          ids
            .map((id) => owners.get(id))
            .map((d) =>
              operations.find(
                (o) => d !== undefined && strings(o['designOperationIds']).includes(d),
              ),
            )
            .filter((o): o is Rec => o !== undefined && !roughIdsOf(o, roughIds))
            .map((o) => o['id'] as string),
        ),
      ]
      const mine = passes.filter((p) => recs(p['targets']).some((t) => t['op'] === opId))
      const at = passes.findIndex((p) => mine.includes(p))
      const cut = mine.find((p) => p['type'] === 'clear') ?? mine[0]
      const own = recs(cut?.['targets']).find((t) => t['op'] === opId)?.['overrides']
      const values = {
        ...(isRecord(cut?.['params']) ? cut['params'] : {}),
        ...(isRecord(own) ? own : {}),
      }
      const leave = ids.map((id) => roughings.find((r) => r['id'] === id)?.['leave']).find(isRecord)
      // the pass's own parts of a shared pass leave it; passes of this operation alone go
      passes = passes.flatMap((p) => {
        const left = recs(p['targets']).filter((t) => t['op'] !== opId)
        return left.length === 0
          ? []
          : [left.length === recs(p['targets']).length ? p : { ...p, targets: left }]
      })
      const free = targets.filter(
        (t) =>
          !passes.some(
            (p) => p['type'] === 'rough' && recs(p['targets']).some((x) => x['op'] === t),
          ),
      )
      if (free.length === 0 || typeof op['tool'] !== 'string') continue
      let id = `${free[0]}.rough`
      for (let n = 2; taken.has(id); n++) id = `${free[0]}.rough-${n}`
      taken.add(id)
      const pass: Rec = {
        id,
        type: 'rough',
        targets: free.map((t) => ({ op: t })),
        enabled: cut?.['enabled'] !== false,
        params: {
          ...Object.fromEntries(Object.entries(values).filter(([k]) => keys.has(k))),
          ...(isRecord(leave) && leave['wall'] !== undefined ? { stockRadial: leave['wall'] } : {}),
          ...(isRecord(leave) && leave['floor'] !== undefined
            ? { stockAxial: leave['floor'] }
            : {}),
        },
        ...(cut?.['feeds'] === undefined ? {} : { feeds: cut['feeds'] }),
        tool: op['tool'],
      }
      passes.splice(Math.max(0, Math.min(at, passes.length)), 0, pass)
    }
    if (removed.size === 0) return setup
    return {
      ...setup,
      operations: operations.filter((o) => !removed.has(o['id'] as string)),
      passes,
    }
  })
  const clean = (v: unknown) => (isRecord(v) ? (dropped(v) ?? v) : v)
  return {
    ...raw,
    design: { ...design, part: clean(design['part']), taken: clean(design['taken']) },
    setups,
  }
}

/** Whether plan operation `o` machines only roughing operations (another roughing). */
const roughIdsOf = (o: Rec, roughIds: ReadonlySet<string>): boolean => {
  const ids = strings(o['designOperationIds'])
  return ids.length > 0 && ids.every((id) => roughIds.has(id))
}
