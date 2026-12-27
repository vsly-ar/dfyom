/**
 * Ids are never used twice: `ProjectDoc.lastIds` keeps, per part and id prefix, the highest number
 * a removed item had, and a new item's number is above it, above every id in use and above those
 * the part's plans still name (files saved before the record was kept). It is written only when an
 * item with the highest number goes: by a document hook after every command, and by the dispatcher
 * after an undo or a redo, whose patches would otherwise give a number back.
 * Doc: docs/modes/design.md#ids-are-never-used-twice
 */
import { isDraft, original } from 'immer'
import { Ok } from '../../shared/result'
import type { DocumentHook } from '../commands/define'
import type { LastIds, ProjectDoc } from '../project/document'
import type { PlanDTO } from '../plan/plan.dto'
import { baseOf, memoByRecord } from './frozen-memo'
import { PART_ID_STEP } from './merged-ids'
import type { PartDTO } from './part.dto'
import { levelIds, lineIds } from './split/identity'

type Numbers = ReadonlyMap<string, number>

/** An id's prefix and leading number: `pocket5`, `hole1_drill` (hole, 1), `edgeBreak2_edge1`. */
const ID = /^([a-z][a-zA-Z]*?)([1-9]\d*)(?![0-9A-Za-z])/

function raise(into: Map<string, number>, id: string, below = Infinity, minus = 0): void {
  const m = ID.exec(id)
  if (m === null) return
  const n = Number(m[2]) - minus
  if (n > 0 && n < below && n > (into.get(m[1]!) ?? 0)) into.set(m[1]!, n)
}

/** Every id a part gives a number of its own. */
function* idsOf(part: PartDTO): Generator<string> {
  for (const o of part.operations) yield o.id
  for (const f of part.features ?? []) yield f.id
  for (const s of part.shapes ?? []) yield s.id
  for (const p of part.planes ?? []) yield p.id
  if (part.split === undefined) return
  yield* lineIds(part.split)
  yield* levelIds(part.split)
  for (const n of part.split.numbers ?? []) yield `piece${n}`
}

/** The highest number in use per prefix. */
const usedIn = memoByRecord((part: PartDTO): Numbers => {
  const out = new Map<string, number>()
  for (const id of idsOf(part)) raise(out, id)
  return out
})

/** The highest number per prefix a plan names, by part (several parts: ids stepped by index). */
const namedBy = memoByRecord((plan: PlanDTO): ReadonlyMap<string, Numbers> => {
  const { design } = plan
  const parts = design.parts?.map((p) => p.id) ?? [design.partId]
  const planned = [
    ...plan.setups.flatMap((s) => s.operations.flatMap((o) => o.designOperationIds)),
    ...(plan.parked ?? []).flatMap((p) => p.operation.designOperationIds),
    ...idsOf(design.taken),
    ...idsOf(design.part),
  ]
  return new Map(
    parts.map((partId, i) => {
      const out = new Map<string, number>()
      for (const id of planned) raise(out, id, PART_ID_STEP, i * PART_ID_STEP)
      return [partId, out]
    }),
  )
})

/** The number of the next id `<prefix><n>` of a part; `ids`: more ids in use than its record's. */
export function nextIdNumber(
  doc: Pick<ProjectDoc, 'parts' | 'plans' | 'lastIds'>,
  partId: string,
  prefix: string,
  ids: Iterable<string> = [],
): number {
  const seen = new Map<string, number>()
  for (const id of ids) raise(seen, id)
  const part = doc.parts[partId]
  let max = Math.max(
    seen.get(prefix) ?? 0,
    doc.lastIds?.[partId]?.[prefix] ?? 0,
    part === undefined ? 0 : (usedIn(part).get(prefix) ?? 0),
  )
  for (const plan of Object.values(doc.plans))
    max = Math.max(max, namedBy(plan).get(partId)?.get(prefix) ?? 0)
  return max + 1
}

/** What `lastIds` has to say of a part that was `before` and is `now`, or undefined: no change. */
function gone(
  before: PartDTO,
  now: PartDTO,
  kept: Readonly<Record<string, number>> | undefined,
): Record<string, number> | undefined {
  let out: Record<string, number> | undefined
  const still = usedIn(now)
  for (const [prefix, n] of usedIn(before))
    if (n > (still.get(prefix) ?? 0) && n > (kept?.[prefix] ?? 0)) (out ??= {})[prefix] = n
  return out === undefined ? undefined : { ...kept, ...out }
}

/** After every document command: notes the numbers of removed items; a removed part's go. */
export const lastIdsHook: DocumentHook = {
  name: 'design.lastIds',
  after: (draft) => {
    const before = isDraft(draft) ? (original(draft) as ProjectDoc | undefined) : undefined
    if (before === undefined) return Ok(undefined)
    for (const partId of Object.keys(draft.parts)) {
      const was = before.parts[partId]
      const now = baseOf(draft.parts[partId]!) as PartDTO
      if (was === undefined || was === now) continue
      const next = gone(was, now, draft.lastIds?.[partId])
      if (next !== undefined) (draft.lastIds ??= {})[partId] = next
    }
    for (const partId of Object.keys(draft.lastIds ?? {}))
      if (!Object.hasOwn(draft.parts, partId)) delete draft.lastIds![partId]
    if (draft.lastIds !== undefined && Object.keys(draft.lastIds).length === 0) delete draft.lastIds
    return Ok(undefined)
  },
}

/**
 * `lastIds` after an undo or a redo took `before` to `after`: nothing `before` knew or used is
 * forgotten (also of a part that went: a redo brings it back). `after`'s own when that holds.
 */
export function keptLastIds(before: ProjectDoc, after: ProjectDoc): LastIds | undefined {
  let out = after.lastIds
  const parts = new Set([...Object.keys(before.lastIds ?? {}), ...Object.keys(before.parts)])
  for (const partId of parts) {
    const was = before.parts[partId]
    const now = after.parts[partId]
    let next = out?.[partId]
    for (const [prefix, n] of Object.entries(before.lastIds?.[partId] ?? {}))
      if (n > (next?.[prefix] ?? 0)) next = { ...next, [prefix]: n }
    if (was !== undefined && was !== now)
      next =
        gone(
          was,
          now ?? { ...was, operations: [], features: [], shapes: [], planes: [], split: undefined },
          next,
        ) ?? next
    if (next !== undefined && next !== out?.[partId]) out = { ...out, [partId]: next }
  }
  return out
}
