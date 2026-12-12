/**
 * The copies of a Clones source operation (proposal-edge-finishes.md EB5, § Clones): what an edge
 * break on a source's edge reads to bevel every copy. A copy is a Clones instance operation
 * (`clones1_3_hole1_counterbore`), followed through a Clones nested in another (G2,
 * `clones2_2_clones1_3_hole1_counterbore`); whether it is a mirror image comes from its Clones'
 * path (an odd number of flips across both levels).
 * Doc: docs/plans/proposal-edge-finishes.md#clones
 */
import type { ShapeDTO } from '../shape.dto'
import type { Operation } from '../operation'
import { isOpenShape } from '../surfaces'
import { featurePath, sourceOperations, type Clones } from './clones'
import { tabShapes } from './mirror'

const CLONES_ID = /^clones[1-9]\d*$/
/** A Clones instance's id: its Clones, its number, the operation it repeats. */
const INSTANCE_ID = /^(clones[1-9]\d*)_([1-9]\d*)_(.+)$/

export interface CloneCopy {
  /** The instance operation (a copy of the source operation). */
  readonly op: Operation
  /** Its Clones and instance numbers, outermost first: `[['clones2', 2], ['clones1', 3]]`. */
  readonly path: readonly (readonly [string, number])[]
}

/**
 * Every copy of operation `id` in `ops`, in design order: the Clones instances repeating it, and
 * those repeating such an instance (a Clones nested in another). Empty for an operation no Clones
 * repeats; a copy's own copies are an outer Clones' instances of it (G2).
 */
export function cloneCopies(id: string, ops: readonly Operation[]): readonly CloneCopy[] {
  const copied = new Set([id])
  const out: CloneCopy[] = []
  for (const op of ops) {
    if (op.owner.isNone()) continue
    const { featureId, role } = op.owner.unwrap()
    if (!CLONES_ID.test(featureId)) continue
    const m = /^[1-9]\d*_(.+)$/.exec(role)
    if (m === null || !copied.has(m[1]!)) continue
    copied.add(op.id)
    out.push({ op, path: instancePath(op.id) })
  }
  return out
}

/**
 * The source operation a copy repeats (innermost, through a nested Clones):
 * `clones2_2_clones1_3_hole1_counterbore` → `hole1_counterbore`; undefined for an id that is no
 * Clones instance's.
 */
export function copySource(id: string): string | undefined {
  let rest: string | undefined
  for (let m = INSTANCE_ID.exec(id); m !== null; m = INSTANCE_ID.exec(rest)) rest = m[3]!
  return rest
}

/** The Clones and instance numbers an instance id names, outermost first. */
export function instancePath(id: string): readonly (readonly [string, number])[] {
  const out: (readonly [string, number])[] = []
  let rest = id
  for (let m = INSTANCE_ID.exec(rest); m !== null; m = INSTANCE_ID.exec(rest)) {
    out.push([m[1]!, Number(m[2])])
    rest = m[3]!
  }
  return out
}

/**
 * Whether a copy is a mirror image (an odd number of flips about the face frame axes over its
 * Clones levels; a half turn is two), from each Clones' path: a mirror row flips every position
 * before it whatever its line, so the flips do not need the lines (`featurePath` without
 * `mirror`). Paths are computed once per Clones, on the first copy that needs one.
 */
export function mirroredCopies(
  clones: readonly Clones[],
  ops: readonly Operation[],
  shapes: readonly ShapeDTO[],
): (path: CloneCopy['path']) => boolean {
  const byId = new Map(clones.map((c) => [c.id, c]))
  const odd = new Map<string, ReadonlyMap<number, boolean>>()
  const flipsOf = (c: Clones): ReadonlyMap<number, boolean> => {
    const known = odd.get(c.id)
    if (known !== undefined) return known
    const m = new Map<number, boolean>()
    if (sourceOperations(c.source, ops).length > 0)
      for (const row of featurePath(c, ops, shapes).rows)
        for (const p of row.points)
          if (p.number !== undefined) m.set(p.number, (p.flip?.u === true) !== (p.flip?.v === true))
    odd.set(c.id, m)
    return m
  }
  return (path) =>
    path.reduce((flipped, [clonesId, n]) => {
      const c = byId.get(clonesId)
      return c !== undefined && flipsOf(c).get(n) === true ? !flipped : flipped
    }, false)
}

/**
 * Whether a copy's groove walls swap (its left wall is the source's right one): a mirror image
 * (`mirroredCopies`) of an open path (a Line, a profile `on` an open shape); a closed loop's
 * sides (inside / outside) stay, as `clones.ts` turns a one-sided chamfer (DF147 SL4).
 */
export function copySideFlips(
  clones: readonly Clones[],
  ops: readonly Operation[],
  shapes: readonly ShapeDTO[],
): (copy: CloneCopy) => boolean {
  let mirrored: ((path: CloneCopy['path']) => boolean) | undefined
  let loaded: ReturnType<typeof tabShapes> | undefined
  return (copy) => {
    mirrored ??= mirroredCopies(clones, ops, shapes)
    if (!mirrored(copy.path)) return false
    const op = copy.op
    return op.kind !== 'profile' || isOpenShape(op.shape, (loaded ??= tabShapes(ops, shapes)))
  }
}
