/**
 * The cutter whose radius an operation's corner reliefs take. One rule for every reader: the
 * radius is put on the loaded operation (`withReliefTools`), by the design's own tool in Design
 * and the plan operation's in Plan, so whatever builds the geometry gets the same reliefs.
 * Operations that share an outline (a roughing pass, a skin's cut) take their owner's.
 * Doc: docs/modes/corner-reliefs.md#the-cutters-radius. Pure and headless.
 */
import { Ok, type AppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import type { Shape as ShapeGeometry } from '../geometry/model'
import { relieveShape, reliefSense, type ReliefGeometry } from '../geometry/relief'
import { deepEqual } from '../library/snapshot'
import type { ProjectDoc } from '../project/document'
import { alreadyCutOperations } from './already-cut'
import { roughingOwnerId, type Operation, type Part } from './operation'
import type { PartDTO } from './part.dto'
import type { Reliefs } from './reliefs'
import { designToolToDTO, type DesignTool } from './tool'
import { resolveDesignTool } from './tool-choice'

/** The reliefs of an operation that has them. */
export const reliefsOf = (op: Operation): Reliefs | undefined =>
  op.kind === 'pocket' || op.kind === 'profile' ? op.reliefs : undefined

/**
 * Whether `op` is cut as its relieved outline, whatever its shape is (a sharp rectangle is then no
 * plain rectangle): it has reliefs, a cutter's radius and a corner that takes one.
 */
export function relievesCorners(op: Operation): boolean {
  const r = reliefsOf(op)
  if (r?.toolRadius === undefined || (op.kind !== 'pocket' && op.kind !== 'profile')) return false
  if (reliefSense(op) === undefined) return false
  if (op.shape.kind === 'circle') return false
  if (op.shape.kind === 'named') return true
  // a rectangle: inside, its four corners
  return (
    (op.kind === 'pocket' || op.side === 'inside') &&
    op.shape.cornerRadius.canonical === 0 &&
    (r.corners?.some((i) => i < 4) ?? true)
  )
}

/** The operation whose outline and cutter `op`'s reliefs are: its owner's, else its own. */
const outlineOwner = (op: Operation): string =>
  roughingOwnerId(op) ?? (op.kind === 'profile' ? op.skinOf : undefined) ?? op.id

/** The cutter Ø the run marks of `dto` give its already-cut operations with reliefs. */
function cutDiameters(dto: PartDTO | undefined): ReadonlyMap<string, number> {
  const out = new Map<string, number>()
  if (dto?.alreadyCutMarks === undefined) return out
  const cut = alreadyCutOperations(dto)
  for (const mark of Object.values(dto.alreadyCutMarks))
    for (const o of mark.asCut ?? []) {
      const d = o.kind === 'pocket' || o.kind === 'profile' ? o.reliefs?.cutDiameter : undefined
      if (d !== undefined && cut.has(o.id)) out.set(o.id, d)
    }
  return out
}

/**
 * `part` with the cutter's radius on each operation with reliefs (the same object without any):
 * what the run cut it with when it is already cut, else `planned`'s Ø (the plan operation's tool),
 * else the design's own tool; none of them, none (`dfm.reliefNoTool`).
 */
export function withReliefTools(
  part: Part,
  opts: {
    readonly dto?: PartDTO
    readonly snapshots?: ProjectDoc['snapshots'] | undefined
    readonly planned?: (operationId: string) => number | undefined
  },
): Part {
  if (!part.operations.some((o) => reliefsOf(o) !== undefined)) return part
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const cut = cutDiameters(opts.dto)
  const radiusOf = (op: Operation): Pick<Reliefs, 'toolRadius' | 'radiusOf'> => {
    const id = outlineOwner(op)
    const fixed = reliefsOf(op)?.cutDiameter ?? cut.get(id) ?? opts.planned?.(id)
    if (fixed !== undefined) return { toolRadius: fixed / 2 }
    const owner = byId.get(id) ?? op
    const d = designDiameter(owner, opts.snapshots)
    if (d === undefined) return {}
    return { toolRadius: d / 2, ...(owner === op ? { radiusOf: op.tool.unwrap() } : {}) }
  }
  return {
    ...part,
    operations: part.operations.map((op) => {
      const reliefs = reliefsOf(op)
      if (reliefs === undefined) return op
      const { toolRadius: _, radiusOf: __, ...rest } = reliefs
      return { ...op, reliefs: { ...rest, ...radiusOf(op) } } as Operation
    }),
  }
}

const designDiameter = (
  op: Operation,
  snapshots: ProjectDoc['snapshots'] | undefined,
): number | undefined =>
  op.tool.isNone()
    ? undefined
    : resolveDesignTool(op.tool.unwrap(), snapshots ?? {}).mapOr<number | undefined>(
        undefined,
        (t) => t.diameter,
      )

const sameTool = (a: DesignTool, b: DesignTool): boolean =>
  deepEqual(designToolToDTO(a), designToolToDTO(b))

/**
 * An operation's outline with its corner reliefs (`{ shape }` unchanged without any). An operation
 * not loaded through `withReliefTools`, or given another tool since (a command's candidate), takes
 * its design tool's radius.
 */
export function relieved(
  op: Extract<Operation, { kind: 'pocket' | 'profile' }>,
  shape: ShapeGeometry,
  port: () => AppResult<Region2dPort>,
  snapshots: ProjectDoc['snapshots'] | undefined,
): AppResult<{ readonly shape: ShapeGeometry; readonly relief?: ReliefGeometry }> {
  const r = op.reliefs
  const sense = reliefSense(op)
  if (r === undefined || sense === undefined || shape.contour.kind === 'path') return Ok({ shape })
  const known =
    r.toolRadius !== undefined &&
    (r.radiusOf === undefined || (op.tool.isSome() && sameTool(r.radiusOf, op.tool.unwrap())))
  const d = known ? 2 * r.toolRadius! : designDiameter(op, snapshots)
  return relieveShape(
    shape,
    op.kind,
    sense,
    {
      kind: r.kind,
      ...(r.corners === undefined ? {} : { corners: r.corners }),
      wall: r.tboneWall,
      walls: new Map((r.cornerWalls ?? []).map((w) => [w.corner, w.wall])),
      clearance: r.clearance.canonical,
      ...(d === undefined ? {} : { toolRadius: d / 2 }),
    },
    port,
  )
}
