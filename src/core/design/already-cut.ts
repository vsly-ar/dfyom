/**
 * Already cut (hardening DF135, docs/modes/cut-state.md): the operations and features of a part
 * whose material is already gone from the stock (`PartDTO.alreadyCut`, top-level ids as the
 * disabled list, plus nested ids marked before Make Clones, DF236), whoever cut it. Every plan keeps them in the machining order as removed material
 * but generates no program for them. Works on DTOs only, the same in core and renderer.
 * Doc: docs/modes/cut-state.md#what-is-stored
 */
import type { Issue } from '../../shared/errors/app-error'
import { hashJson } from '../plan/snapshot'
import { checkDisabledList, itemChainResolver } from './disabled'
import type { CutMarkDTO, OperationDTO, PartDTO } from './part.dto'

/**
 * Whether item `x` (an operation or feature id) of `part` is part of listed id `id`: the unit
 * itself or anything it owns or nests, or – for a nested id kept in the list (a mark set before
 * its item went into a Clones, cut-state.md#marks-on-clones) – that item and what it owns.
 */
function memberTest(part: PartDTO): (x: string, id: string) => boolean {
  const chain = itemChainResolver(part)
  return (x, id) => chain(x).includes(id)
}

/**
 * The checked already-cut list of `ids` for `part` (DF135, cut-state.md#marks-on-clones): top-level
 * ids as the disabled list, plus nested ids `part` lists already (marked before their item went
 * into a Clones) unless a listed id holds them – listing the Clones takes them in. A nested id
 * newly added is `insideFeature` (mark its Clones), an unknown one `unknownItem`.
 */
export function checkCutList(
  part: PartDTO,
  ids: readonly string[],
  path: string,
): { list: string[]; issues: Issue[] } {
  const { list, issues } = checkDisabledList(part, ids, path)
  const before = new Set(part.alreadyCut ?? [])
  const chain = itemChainResolver(part)
  const kept: string[] = []
  const left = issues.filter((i) => {
    const id = String(i.params?.['id'])
    if (i.rule !== 'insideFeature' || !before.has(id)) return true
    // held by a listed id further out (its Clones listed): dropped, not refused
    const outer = chain(id).slice(1)
    if (
      !outer.some((o) => list.includes(o) || (before.has(o) && ids.includes(o))) &&
      !kept.includes(id)
    )
      kept.push(id)
    return false
  })
  return { list: [...list, ...kept], issues: left }
}

/** The roughing pass's owner id of a DTO (DF122: `roughingOf`, or the `<owner>_roughing` id). */
function roughingOwner(op: OperationDTO): string | undefined {
  const of = (op as { roughingOf?: unknown }).roughingOf
  if (typeof of === 'string') return of
  return op.id.endsWith('_roughing') ? op.id.slice(0, -'_roughing'.length) : undefined
}

/**
 * The design operation ids of `part` that are already cut: those of a listed unit (an operation,
 * or every operation a listed feature owns or nests), and the roughing pass of a cut operation
 * (its material went first). Dependants are not: a pocket on a cut pocket's floor is new work,
 * and neither are recut units (C4, `recutUnits`): they cut the difference to their as-cut version.
 */
export function alreadyCutOperations(part: PartDTO): ReadonlySet<string> {
  const listed = new Set(part.alreadyCut ?? [])
  const out = new Set<string>()
  if (listed.size === 0) return out
  // C4: an edited run-marked unit is cut again for the difference
  for (const id of recutUnits(part)) listed.delete(id)
  if (listed.size === 0) return out
  // a nested id (marked before its item went into a Clones) cuts that item only, not its copies
  const chain = itemChainResolver(part)
  for (const op of part.operations) if (chain(op.id).some((x) => listed.has(x))) out.add(op.id)
  for (const op of part.operations) {
    const owner = roughingOwner(op)
    if (owner !== undefined && out.has(owner)) out.add(op.id)
  }
  return out
}

/** The roughing pass's owner of design operation `op` (DF122), if it is one. */
export function roughingOwnerOf(op: OperationDTO): string | undefined {
  return roughingOwner(op)
}

/** Without the display name: renaming re-describes nothing that was cut. */
function geometryOf<T extends object>(item: T): Omit<T, 'name'> {
  const { name: _name, ...rest } = item as T & { name?: unknown }
  return rest
}

/**
 * The geometry of the top-level unit `id` of `part` as a hash (DF135 C2): the unit's features and
 * operations without their names. A run mark keeps it, so an edit of what the run cut shows
 * (`cutChangedUnits`). Named shapes an operation places are not in it (a shape edit does not warn).
 * Doc: docs/modes/cut-state.md#editing-an-already-cut-operation
 */
export function unitFingerprint(part: PartDTO, id: string): string {
  const member = memberTest(part)
  const features = (part.features ?? []).filter((f) => member(f.id, id))
  const operations = part.operations.filter((o) => member(o.id, id))
  return hashJson({ features: features.map(geometryOf), operations: operations.map(geometryOf) })
}

/** The mark of listed id `id` (`hand` without a date for a list written without marks). */
export function cutMarkOf(part: PartDTO, id: string): CutMarkDTO | undefined {
  if (part.alreadyCut?.includes(id) !== true) return undefined
  return part.alreadyCutMarks?.[id] ?? { by: 'hand', at: '' }
}

/**
 * The marks of a new already-cut `list` of `part` (DF135 C2): kept for ids still listed, new for
 * ids the list adds – by `run` with the unit's fingerprint in `runPart` (the run's plan's design
 * copy, with its operations as `asCut`, C4) when given, else by `hand` – at ISO time `at`; listed
 * ids in `recut` (C4: the run cut a recut unit again) are marked by the run anew. `undefined` for
 * an empty list.
 */
export function cutMarksFor(
  part: PartDTO,
  list: readonly string[],
  runPart: PartDTO | undefined,
  at: string,
  recut: readonly string[] = [],
): Record<string, CutMarkDTO> | undefined {
  if (list.length === 0) return undefined
  const before = new Set(part.alreadyCut ?? [])
  const again = new Set(runPart === undefined ? [] : recut)
  const out: Record<string, CutMarkDTO> = {}
  for (const id of list) {
    const kept = before.has(id) && !again.has(id) ? part.alreadyCutMarks?.[id] : undefined
    if (kept !== undefined) out[id] = kept
    else if (before.has(id) && !again.has(id))
      continue // listed before marks were kept: when is unknown
    else if (runPart === undefined) out[id] = { by: 'hand', at }
    else {
      const inRun = memberTest(runPart)
      const source = runPart.operations.some((o) => inRun(o.id, id)) ? runPart : part
      out[id] = {
        by: 'run',
        at,
        fingerprint: unitFingerprint(source, id),
        asCut: asCutOperations(source, id),
      }
    }
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/** The operations of unit `id` of `part` as a run mark keeps them (C4): roughing passes left out. */
function asCutOperations(part: PartDTO, id: string): OperationDTO[] {
  const member = memberTest(part)
  return part.operations.filter((o) => member(o.id, id) && roughingOwner(o) === undefined)
}

/**
 * The recut units of `part` (DF135 C4): listed ids marked by a run that kept the as-cut geometry
 * (`asCut`) and whose geometry changed since. Their operations are not already cut: plans cut the
 * difference to the as-cut version (plan/as-cut.ts).
 * Doc: docs/modes/cut-state.md#cutting-only-the-difference-c4
 */
export function recutUnits(part: PartDTO): ReadonlySet<string> {
  // not memoized: commands read it on drafts that change in place
  const out = new Set<string>()
  for (const id of cutChangedUnits(part))
    if ((part.alreadyCutMarks?.[id]?.asCut?.length ?? 0) > 0) out.add(id)
  return out
}

/**
 * The listed ids marked by a run whose geometry changed since (DF135 C2, Q198 as revised): they
 * warn `plan.cutChanged`. Marks set by hand never do.
 */
export function cutChangedUnits(part: PartDTO): ReadonlySet<string> {
  const out = new Set<string>()
  for (const id of part.alreadyCut ?? []) {
    const mark = part.alreadyCutMarks?.[id]
    if (mark?.by !== 'run' || mark.fingerprint === undefined) continue
    if (unitFingerprint(part, id) !== mark.fingerprint) out.add(id)
  }
  return out
}
