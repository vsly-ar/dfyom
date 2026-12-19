// The sharp inside corners of a pocket or profile as the Corners group and the 3D view show them:
// their names, which are relieved, the relief each has or would have, and the update args of
// picking a corner or moving a T-bone to its other wall.
// Doc: docs/modes/corner-reliefs.md#ui
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import { toPartFrame } from '../../../../core/geometry/face'
import {
  insideCorners,
  reliefAt,
  reliefLoop,
  wallOf,
  type SharpCorner,
} from '../../../../core/geometry/relief'
import type { OperationGeometry } from '../../../../core/geometry/model'
import type { OperationDTO, ReliefsDTO } from '../../../../core/design/part.dto'
import { toGeometryInput } from '../../../../core/design/geometry-input'
import { cornerReliefMessages as t } from '../../messages/corner-reliefs'
import { axisNames, type DesignPart } from './model'
import { chainPoints, operationFace } from './outline'
import { isRotated } from './ShapePicker'

type Wall = 'a' | 'b'
type Relieved = Extract<OperationGeometry, { kind: 'pocket' | 'profile' }>

export interface CornerRow {
  /** The corner's index in the record. */
  readonly index: number
  /** "Front left", "Corner 5". */
  readonly name: string
  readonly relieved: boolean
  /** T-bone: the wall its notch runs along (an unpicked corner's, if it were picked). */
  readonly wall?: Wall | undefined
  /** The two walls' names: the axis each runs along, else 1 and 2. */
  readonly walls: Readonly<Record<Wall, string>>
}

const geometries = new WeakMap<DesignPart, { port: boolean; ops: readonly OperationGeometry[] }>()

/** The operation's geometry as the design has it; undefined when it does not resolve. */
function geometryOf(
  part: DesignPart,
  id: string,
  port: Region2dPort | undefined,
): Relieved | undefined {
  const loaded = part.loaded
  if (loaded === undefined) return undefined
  let known = geometries.get(part)
  if (known === undefined || known.port !== (port !== undefined)) {
    const input = toGeometryInput(loaded.part, loaded.stock, port, loaded.snapshots)
    known = { port: port !== undefined, ops: input.isOk() ? input.unwrap().operations : [] }
    geometries.set(part, known)
  }
  const g = known.ops.find((o) => o.id === id)
  return g?.kind === 'pocket' || g?.kind === 'profile' ? g : undefined
}

/** A rectangle's corners as seen from the top: its own names only where they are true. */
function nameOf(op: OperationDTO, index: number, top: boolean): string {
  const plain =
    top &&
    (op.kind === 'pocket' || op.kind === 'profile') &&
    op.shape.kind === 'rectangle' &&
    !isRotated(op.shape)
  return plain ? (t.rectangle[index] ?? t.corner(index + 1)) : t.corner(index + 1)
}

const STRAIGHT = 1e-6

function wallNames(c: SharpCorner, axes: { u: string; v: string }): Readonly<Record<Wall, string>> {
  const name = ([x, y]: readonly [number, number]) =>
    Math.abs(y) < STRAIGHT ? axes.u : Math.abs(x) < STRAIGHT ? axes.v : undefined
  const [a, b] = [name(c.along[0]), name(c.along[1])]
  return a === undefined || b === undefined || a === b ? { a: '1', b: '2' } : { a, b }
}

const exception = (r: ReliefsDTO, index: number) =>
  r.cornerWalls?.find((w) => w.corner === index)?.wall

/** The sharp inside corners of `op`, in index order; empty without reliefs. */
export function cornerRows(
  part: DesignPart,
  op: OperationDTO,
  port: Region2dPort | undefined,
): readonly CornerRow[] {
  const reliefs = op.kind === 'pocket' || op.kind === 'profile' ? op.reliefs : undefined
  if (reliefs === undefined) return []
  const g = geometryOf(part, op.id, port)
  if (g === undefined) return []
  const own = part.loaded?.part.operations.find((o) => o.id === op.id)
  const direction =
    own === undefined || part.loaded === undefined || part.table === undefined
      ? '+z'
      : operationFace(own, part.loaded.stock, part.table).direction
  const axes = axisNames(direction)
  return insideCorners(g).map((c) => ({
    index: c.index,
    name: nameOf(op, c.index, direction === '+z'),
    relieved: reliefs.corners?.includes(c.index) ?? true,
    ...(reliefs.kind === 'tbone'
      ? { wall: wallOf(c, exception(reliefs, c.index) ?? reliefs.tboneWall ?? 'longer') }
      : {}),
    walls: wallNames(c, axes),
  }))
}

/** The picked corners with `index` added or removed; ones the shape no longer has go. */
export function toggledCorners(rows: readonly CornerRow[], index: number): number[] {
  return rows.filter((r) => r.relieved !== (r.index === index)).map((r) => r.index)
}

/** The corners' own walls with corner `index`'s notch along `wall`. */
export function movedWalls(
  reliefs: ReliefsDTO,
  index: number,
  wall: Wall,
): { corner: number; wall: Wall | 'longer' | 'shorter' }[] {
  const rest = (reliefs.cornerWalls ?? []).filter((w) => w.corner !== index)
  return [...rest.map((w) => ({ ...w })), { corner: index, wall }].sort(
    (x, y) => x.corner - y.corner,
  )
}

/** The radius (mm) a marker has while no tool gives the relief's. */
const MARKER_RADIUS = 3

/** One thing to click while picking: a corner's relief, or a T-bone's place on its other wall. */
export interface CornerMarker {
  readonly key: string
  readonly index: number
  /** Set: a click moves the corner's notch to this wall; else it adds or removes the corner. */
  readonly wall?: Wall
  readonly label: string
  readonly picked: boolean
  readonly points: readonly (readonly [number, number, number])[]
}

/** The 3D view's markers of `op`'s corners while picking (part frame). */
export function cornerMarkers(
  part: DesignPart,
  op: OperationDTO,
  port: Region2dPort | undefined,
): readonly CornerMarker[] {
  const g = geometryOf(part, op.id, port)
  const loaded = part.loaded
  if (g === undefined || loaded === undefined || part.table === undefined) return []
  const own = loaded.part.operations.find((o) => o.id === op.id)
  if (own === undefined) return []
  const face = operationFace(own, loaded.stock, part.table)
  const marker = (row: CornerRow, wall: Wall | undefined) => {
    const r = reliefAt(g, row.index, wall, MARKER_RADIUS)
    return r === undefined
      ? undefined
      : chainPoints(reliefLoop(r.relief, r.radius).elements, (u, v) =>
          // the geometry input is the workpiece's (stock coordinates, PF1)
          toPartFrame(face.stockFrame, [u, v, face.w]),
        )
  }
  return cornerRows(part, op, port).flatMap((row): CornerMarker[] => {
    const at = marker(row, row.wall)
    if (at === undefined) return []
    const corner: CornerMarker = {
      key: `corner:${row.index}`,
      index: row.index,
      label: row.name,
      picked: row.relieved,
      points: at,
    }
    if (row.wall === undefined || !row.relieved) return [corner]
    const other: Wall = row.wall === 'a' ? 'b' : 'a'
    const there = marker(row, other)
    return there === undefined
      ? [corner]
      : [
          corner,
          {
            key: `wall:${row.index}`,
            index: row.index,
            wall: other,
            label: t.moveTo(row.name, row.walls[other]),
            picked: false,
            points: there,
          },
        ]
  })
}
