/**
 * Already cut (hardening DF135, docs/modes/cut-state.md): the operations and features of a part
 * whose material is already gone from the stock (`PartDTO.alreadyCut`, top-level ids as the
 * disabled list, plus nested ids marked before Make Clones, DF236), whoever cut it. Every plan keeps them in the machining order as removed material
 * but generates no program for them. Works on DTOs only, the same in core and renderer.
 * Doc: docs/modes/cut-state.md#what-is-stored
 */
import type { CutStretches } from '../geometry/cut-stretches'
import type { LineCutter } from '../geometry/model'
import type { Issue } from '../../shared/errors/app-error'
import { hashJson } from '../plan/snapshot'
import { checkDisabledList, itemChainResolver, operationOfSurface } from './disabled'
import { NO_TABS, type CutMarkDTO, type OperationDTO, type PartDTO } from './part.dto'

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
  let skins: ReadonlySet<string> | undefined
  for (const op of part.operations) {
    const owner = roughingOwner(op)
    if (owner !== undefined && out.has(owner)) out.add(op.id)
    // the cut of a skin (a plan's machining view) is only where the skin is known to be gone
    const of = op.kind === 'profile' ? op.skinOf : undefined
    if (of !== undefined && out.has(of) && !(skins ??= standingSkins(part)).has(of)) out.add(op.id)
  }
  return out
}

/**
 * The skinned profiles of `part` in an already-cut unit whose skin still stands: those its mark
 * lists as `toSkin`, and every one of a unit without a mark (nothing says the skin is gone).
 * Doc: docs/modes/onion-skin.md#run
 */
export function standingSkins(part: PartDTO): ReadonlySet<string> {
  const listed = new Set(part.alreadyCut ?? [])
  const out = new Set<string>()
  if (listed.size === 0) return out
  const chain = itemChainResolver(part)
  for (const op of part.operations) {
    if (op.kind !== 'profile' || op.skin === undefined) continue
    const units = chain(op.id).filter((x) => listed.has(x))
    if (units.length === 0) continue
    const gone = units.some((id) => {
      const mark = part.alreadyCutMarks?.[id]
      return mark !== undefined && !(mark.toSkin ?? []).includes(op.id)
    })
    if (!gone) out.add(op.id)
  }
  return out
}

/** The skinned profiles of `part` whose skin a mark says is cut too. */
export function cutSkins(part: PartDTO): string[] {
  const standing = standingSkins(part)
  const cut = alreadyCutOperations(part)
  return part.operations.flatMap((o) =>
    o.kind === 'profile' && o.skin !== undefined && cut.has(o.id) && !standing.has(o.id)
      ? [o.id]
      : [],
  )
}

/** The roughing pass's owner of design operation `op` (DF122), if it is one. */
export function roughingOwnerOf(op: OperationDTO): string | undefined {
  return roughingOwner(op)
}

/**
 * Without the display name: renaming re-describes nothing that was cut; nor does a change of what
 * happens to the skin at the end (a skin pass, the pause before it): the profile itself is cut the
 * same (docs/modes/onion-skin.md#run).
 */
function geometryOf<T extends object>(item: T): Omit<T, 'name'> {
  const { name: _name, ...rest } = item as T & { name?: unknown; skin?: { thickness?: unknown } }
  if (rest.skin?.thickness === undefined) return rest
  return { ...rest, skin: { thickness: rest.skin.thickness } } as unknown as Omit<T, 'name'>
}

/**
 * The geometry of the top-level unit `id` of `part` as a hash (DF135 C2): the unit's features and
 * operations without their names. A run mark keeps it, so an edit of what the run cut shows
 * (`cutChangedUnits`). What the unit stands on outside itself (the surfaces of other operations,
 * the named shapes it places) is the mark's `context` instead (DF250, `placementContext`).
 * Doc: docs/modes/cut-state.md#editing-an-already-cut-operation
 */
export function unitFingerprint(part: PartDTO, id: string): string {
  const member = memberTest(part)
  const features = (part.features ?? []).filter((f) => member(f.id, id))
  const operations = unitOperations(part, id)
  return hashJson({ features: features.map(geometryOf), operations: operations.map(geometryOf) })
}

/** The operation ids an operation is placed on: its `on` surface's owner, a chamfer's edge. */
function placementDependencies(op: OperationDTO): string[] {
  const out: string[] = []
  const on = (op as { on?: unknown }).on
  if (typeof on === 'string') out.push(operationOfSurface(on))
  const edgeOf = (op as { edgeOf?: unknown }).edgeOf
  if (typeof edgeOf === 'string') out.push(edgeOf)
  return out.filter((id) => id !== 'stock')
}

/** Every named shape id a record references (`shapeId`, `shapeIds`, a mark's `moreShapeIds`), at any depth. */
function shapeReferences(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const v of value) shapeReferences(v, out)
    return
  }
  if (typeof value !== 'object' || value === null) return
  for (const [k, v] of Object.entries(value)) {
    if (k === 'shapeId' && typeof v === 'string') out.add(v)
    else if ((k === 'shapeIds' || k === 'moreShapeIds') && Array.isArray(v)) {
      for (const x of v) if (typeof x === 'string') out.add(x)
    } else if (typeof v === 'object') shapeReferences(v, out)
  }
}

/** An operation's geometry as a placement context keeps it: name, tolerance and tool aside. */
function placementOf(op: OperationDTO): object {
  const {
    name: _n,
    generalTolerance: _g,
    tool: _t,
    toolLocked: _l,
    ...rest
  } = op as OperationDTO & Record<string, unknown>
  return rest
}

/**
 * What operations `ops` stand on outside themselves in `part`, as a hash (DF250): the operations
 * whose surfaces or edges they are placed on (`on`, a chamfer's `edgeOf`), and theirs in turn, by
 * their geometry (name, tolerance and tool aside), and every named shape any of them places (and
 * the shapes those reference). `undefined` when they stand on stock faces only. A run mark keeps
 * it, so an edit there – a deepened pocket under a cut one, an edited shape – shows as a change
 * of the unit (`cutChangedUnits`) and its as-cut geometry is not placed on the edited design
 * (plan/as-cut.ts).
 * Doc: docs/modes/cut-state.md#as-cut-placement-frozen-df250
 */
export function placementContext(part: PartDTO, ops: readonly OperationDTO[]): string | undefined {
  const own = new Set(ops.map((o) => o.id))
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const context = new Map<string, object | null>()
  const shapes = new Set<string>()
  // roughing passes stand where their owners do (an as-cut list leaves them out)
  const queue = ops.filter((o) => roughingOwner(o) === undefined)
  for (let op = queue.pop(); op !== undefined; op = queue.pop()) {
    shapeReferences(op, shapes)
    for (const id of placementDependencies(op)) {
      if (own.has(id) || context.has(id)) continue
      const dep = byId.get(id)
      context.set(id, dep === undefined ? null : placementOf(dep))
      if (dep !== undefined) queue.push(dep)
    }
  }
  const shapeById = new Map((part.shapes ?? []).map((sh) => [sh.id, sh]))
  const shapeList: [string, object | null][] = []
  const seen = new Set<string>()
  const pending = [...shapes]
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (seen.has(id)) continue
    seen.add(id)
    const sh = shapeById.get(id)
    shapeList.push([id, sh === undefined ? null : geometryOf(sh)])
    if (sh === undefined) continue
    const more = new Set<string>()
    shapeReferences(sh, more)
    pending.push(...more)
  }
  if (context.size === 0 && shapeList.length === 0) return undefined
  const byKey = <T>(a: [string, T], b: [string, T]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  return hashJson({
    operations: [...context.entries()].sort(byKey),
    shapes: shapeList.sort(byKey),
  })
}

/** The operations of unit `id` of `part`: its own and those of everything it owns or nests. */
function unitOperations(part: PartDTO, id: string): OperationDTO[] {
  const member = memberTest(part)
  return part.operations.filter((o) => member(o.id, id))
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
 * an empty list. `skinsCut`: the skinned profiles whose skin is cut too; given, it says so for every
 * listed unit; absent, a new mark's skins stand (`toSkin`) and a kept one is as it was.
 */
export function cutMarksFor(
  part: PartDTO,
  list: readonly string[],
  runPart: PartDTO | undefined,
  at: string,
  recut: readonly string[] = [],
  skinsCut?: readonly string[],
  /** The Ø (mm) the run cut an operation with: the size its corner reliefs keep. */
  cutDiameter?: (operationId: string) => number | undefined,
  /** DF1167: the stretches of chamfer edges the run cut, by design operation. */
  cutEdges?: Readonly<Record<string, CutStretches>>,
  /** DF1315: the shape of the tool the run cut a Line with, by design operation. */
  cutter?: (operationId: string) => LineCutter | undefined,
  /** DF1334: whether the run left an operation's floor flat, all of it. */
  flatFloor?: (operationId: string) => boolean,
): Record<string, CutMarkDTO> | undefined {
  if (list.length === 0) return undefined
  const before = new Set(part.alreadyCut ?? [])
  const again = new Set(runPart === undefined ? [] : recut)
  const out: Record<string, CutMarkDTO> = {}
  for (const id of list) {
    const kept = before.has(id) && !again.has(id) ? part.alreadyCutMarks?.[id] : undefined
    const toSkin = (of: PartDTO): { toSkin?: string[] } => {
      const skins = unitOperations(of, id).flatMap((o) =>
        o.kind === 'profile' && o.skin !== undefined && skinsCut?.includes(o.id) !== true
          ? [o.id]
          : [],
      )
      return skins.length === 0 ? {} : { toSkin: skins }
    }
    if (kept !== undefined) {
      const { toSkin: _, ...rest } = kept
      out[id] = skinsCut === undefined ? kept : { ...rest, ...toSkin(part) }
    } else if (before.has(id) && !again.has(id) && skinsCut === undefined)
      continue // listed before marks were kept: when is unknown
    else if (runPart === undefined) out[id] = { by: 'hand', at, ...toSkin(part) }
    else {
      const inRun = memberTest(runPart)
      const source = runPart.operations.some((o) => inRun(o.id, id)) ? runPart : part
      const skins = toSkin(source)
      const asCut = asCutOperations(source, id, new Set(skins.toSkin), cutDiameter)
      // DF249: a recut's run keeps the earlier runs' as-cut geometry (the same stock)
      const earlier = again.has(id) ? earlierRuns(part.alreadyCutMarks?.[id], asCut) : []
      // DF250: what the unit stood on as the run cut it
      const context = placementContext(source, unitOperations(source, id))
      out[id] = {
        by: 'run',
        at,
        fingerprint: unitFingerprint(source, id),
        asCut,
        ...edgesOf(asCut, cutEdges),
        ...cuttersOf(asCut, cutter),
        ...flatFloorsOf(asCut, flatFloor),
        ...(earlier.length === 0 ? {} : { earlier }),
        ...(context === undefined ? {} : { context }),
        ...skins,
      }
    }
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/** DF1167: the cut stretches of the chamfers among `asCut`, as a mark keeps them. */
function edgesOf(
  asCut: readonly OperationDTO[],
  cutEdges: Readonly<Record<string, CutStretches>> = {},
): Pick<CutMarkDTO, 'cutEdges'> {
  const own = asCut.flatMap((o) => {
    const cut = Object.hasOwn(cutEdges, o.id) ? cutEdges[o.id] : undefined
    if (cut === undefined) return []
    const runs = cut.runs.map((r) => r.map(([x, y, z]): [number, number, number] => [x, y, z]))
    return [[o.id, { runs, ...(cut.whole === true ? { whole: true as const } : {}) }] as const]
  })
  return own.length === 0 ? {} : { cutEdges: Object.fromEntries(own) }
}

/** DF1315: the tools that cut the Lines among `asCut`, as a mark keeps them. */
function cuttersOf(
  asCut: readonly OperationDTO[],
  cutter?: (operationId: string) => LineCutter | undefined,
): Pick<CutMarkDTO, 'cutters'> {
  const own = asCut.flatMap((o) => {
    const by = o.kind === 'line' ? cutter?.(o.id) : undefined
    return by === undefined ? [] : [[o.id, by] as const]
  })
  return own.length === 0 ? {} : { cutters: Object.fromEntries(own) }
}

/** DF1334: the floors among `asCut` the run left flat, as a mark keeps them. */
function flatFloorsOf(
  asCut: readonly OperationDTO[],
  flatFloor?: (operationId: string) => boolean,
): Pick<CutMarkDTO, 'flatFloors'> {
  const own = asCut.flatMap((o) =>
    (o.kind === 'facing' || o.kind === 'pocket' || o.kind === 'profile') &&
    flatFloor?.(o.id) === true
      ? [o.id]
      : [],
  )
  return own.length === 0 ? {} : { flatFloors: own }
}

/**
 * How many earlier runs a run mark keeps besides the latest (DF249): enough for a few recuts on
 * one plate; the oldest leaves first (it then counts as not cut: more air, never less material).
 */
export const RUN_HISTORY = 3

/** An earlier run a run mark keeps (DF249). */
type EarlierRun = NonNullable<CutMarkDTO['earlier']>[number]

/**
 * The earlier runs a new run mark with `asCut` keeps (DF249): the replaced mark's latest run and
 * its own earlier ones, newest first, without runs whose operations equal a newer one's (they add
 * nothing), at most `RUN_HISTORY`. None when the replaced mark kept no as-cut geometry.
 * Doc: docs/modes/cut-state.md#run-marks-remember-every-run-df249
 */
function earlierRuns(prev: CutMarkDTO | undefined, asCut: readonly OperationDTO[]): EarlierRun[] {
  if (prev?.by !== 'run' || prev.asCut === undefined || prev.asCut.length === 0) return []
  const latest: EarlierRun = { at: prev.at, asCut: prev.asCut }
  if (prev.context !== undefined) latest.context = prev.context
  const runs = [latest, ...(prev.earlier ?? [])]
  const seen = new Set([hashJson(asCut.map(geometryOf))])
  const out: EarlierRun[] = []
  for (const r of runs) {
    const key = hashJson(r.asCut.map(geometryOf))
    if (seen.has(key)) continue
    seen.add(key)
    out.push(r)
    if (out.length === RUN_HISTORY) break
  }
  return out
}

/**
 * Every run's as-cut operations of a run mark (DF249), the latest first: `asCut`, then `earlier`.
 * Empty for a hand mark or a run mark without as-cut geometry.
 */
export function asCutRuns(mark: CutMarkDTO | undefined): readonly (readonly OperationDTO[])[] {
  return placedRuns(mark).map((r) => r.asCut)
}

/** One run of a run mark: its as-cut operations and what they stood on (DF250, `context`). */
export interface AsCutRun {
  readonly asCut: readonly OperationDTO[]
  readonly context: string | undefined
}

/**
 * Every run of a run mark (DF249), the latest first, with the placement context it was cut on
 * (DF250). Empty for a hand mark or a run mark without as-cut geometry.
 */
export function placedRuns(mark: CutMarkDTO | undefined): readonly AsCutRun[] {
  if (mark?.asCut === undefined || mark.asCut.length === 0) return []
  return [
    { asCut: mark.asCut, context: mark.context },
    ...(mark.earlier ?? []).map((r) => ({ asCut: r.asCut, context: r.context })),
  ]
}

/**
 * `marks` without their earlier runs (DF249): a new stock is a new plate, so only the latest run
 * (what the marks describe) is kept. `undefined` when nothing changes.
 */
export function withoutEarlierRuns(
  marks: Readonly<Record<string, CutMarkDTO>> | undefined,
): Record<string, CutMarkDTO> | undefined {
  if (marks === undefined || !Object.values(marks).some((m) => m.earlier !== undefined))
    return undefined
  const out: Record<string, CutMarkDTO> = {}
  for (const [id, m] of Object.entries(marks)) {
    const { earlier: _, ...rest } = m
    out[id] = rest
  }
  return out
}

/**
 * The operations of unit `id` of `part` as a run mark keeps them (C4): roughing passes left out, a
 * skinned profile as the run left it: ending at its skin (`toSkin`), else cut through without one;
 * corner reliefs with the Ø that cut them (docs/modes/corner-reliefs.md#the-cutters-radius).
 */
function asCutOperations(
  part: PartDTO,
  id: string,
  toSkin: ReadonlySet<string>,
  cutDiameter?: (operationId: string) => number | undefined,
): OperationDTO[] {
  const member = memberTest(part)
  return part.operations
    .filter((o) => member(o.id, id) && roughingOwner(o) === undefined)
    .map((o): OperationDTO => {
      if ((o.kind !== 'pocket' && o.kind !== 'profile') || o.reliefs === undefined) return o
      const d = cutDiameter?.(o.id)
      return d === undefined ? o : { ...o, reliefs: { ...o.reliefs, cutDiameter: d } }
    })
    .map((o): OperationDTO => {
      if (o.kind !== 'profile' || o.skin === undefined) return o
      if (toSkin.has(o.id)) return { ...o, skin: { ...o.skin, pass: false } }
      const { skin: _, ...through } = o
      return { ...through, tabs: { ...o.tabs, count: NO_TABS } }
    })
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
 * The listed ids marked by a run whose geometry changed since (DF135 C2, Q198 as revised), or
 * what they stand on (DF250: `placementContext` differs from the mark's; a mark from before DF250
 * on a unit that stands on another operation or a named shape cannot tell, so it counts as
 * changed – the safe side): they warn `plan.cutChanged`. Marks set by hand never do.
 */
export function cutChangedUnits(part: PartDTO): ReadonlySet<string> {
  const out = new Set<string>()
  for (const id of part.alreadyCut ?? []) {
    const mark = part.alreadyCutMarks?.[id]
    if (mark?.by !== 'run' || mark.fingerprint === undefined) continue
    if (
      unitFingerprint(part, id) !== mark.fingerprint ||
      placementContext(part, unitOperations(part, id)) !== mark.context
    )
      out.add(id)
  }
  return out
}
