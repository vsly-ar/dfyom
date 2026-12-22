// The side of the part an operation or feature is cut from (hardening DF1197, DF1200), pure: the
// face its `on` chain starts from, or the user plane; as Plan groups its setups
// (`operationApproaches`). The navigator groups its list by it; the view turns to it.
// Doc: docs/conventions/ui.md#operations-by-side-df1197
import { surfaceDirection, surfacePlane } from '../../../../core/plan/order'
import type { Placement } from '../../../../core/geometry/model'
import { setupFrameIn } from '../../../../core/plan/setup-frame'
import { isLevelFrame } from '../../viewport/pose'
import { designMessages } from '../../messages/design'
import { stockSizeOf } from './reference-view'
import { planeGeometryOf } from './plane-view'
import { DIRECTIONS, DIRECTION_LABEL, type Direction } from '../../../../core/geometry/face'
import { instanceId, instanceOfOperation } from './clones-view'
import { findUnit, operationUnits, unitOperations, type OperationUnit } from './feature-view'
import type { DesignPart } from './model'

export interface PartSide {
  /** The direction, or the user plane's id. */
  readonly key: string
  /** The direction it faces; a plane's base face. */
  readonly direction: Direction
  readonly plane?: string
  /** "Top", "Bottom"; a plane's name. */
  readonly name: string
}

const directionSide = (d: Direction): PartSide => ({
  key: d,
  direction: d,
  name: DIRECTION_LABEL[d].charAt(0).toUpperCase() + DIRECTION_LABEL[d].slice(1),
})

/** Every side the part can have, in the order they are listed: the directions, then its planes. */
export const partSides = (part: Pick<DesignPart, 'dto'>): PartSide[] => [
  ...DIRECTIONS.map(directionSide),
  ...(part.dto.planes ?? []).map((p) => ({
    key: p.id,
    direction: p.face,
    plane: p.id,
    name: p.name,
  })),
]

/** The side surface `on` lies on, from the records (an operation switched off has one too). */
export function surfaceSide(part: Pick<DesignPart, 'dto'>, on: string): PartSide | undefined {
  const byId = new Map(part.dto.operations.map((o) => [o.id, { on: o.on ?? 'stock.top' }]))
  const { planes } = part.dto
  const key = surfacePlane(on, byId, planes) ?? surfaceDirection(on, byId, planes)
  return partSides(part).find((s) => s.key === key)
}

/** The side of a row of the list: its first operation's; undefined without one. */
export function unitSide(part: DesignPart, unit: OperationUnit): PartSide | undefined {
  const first = unitOperations(unit)[0]
  return first === undefined ? undefined : surfaceSide(part, first.on ?? 'stock.top')
}

/**
 * DF1200: the side of the selected item: an operation (a clone instance's too), a feature or an
 * instance row; undefined for a face, nothing, or an item without operations.
 */
export function selectedSide(part: DesignPart, id: string): PartSide | undefined {
  const op =
    part.dto.operations.find((o) => o.id === id) ??
    part.dto.operations.find((o) => {
      const i = instanceOfOperation(part, o.id)
      return i !== undefined && instanceId(i.feature.id, i.n) === id
    })
  if (op !== undefined) return surfaceSide(part, op.on ?? 'stock.top')
  const unit = findUnit(operationUnits(part), id)
  return unit === undefined ? undefined : unitSide(part, unit)
}

/**
 * DF1200: the scene's pose with a side up, as Plan draws an unrotated setup from it, and its chip;
 * null for the top (the part frame) and for a side the part no longer has.
 */
export function sideUp(
  part: DesignPart,
  key: string,
): { readonly pose: Placement; readonly label: string } | null {
  const side = partSides(part).find((s) => s.key === key)
  const stock = stockSizeOf(part)
  if (side === undefined || stock === undefined) return null
  const plane = part.dto.planes?.find((p) => p.id === side.plane)
  const geometry = plane === undefined ? undefined : planeGeometryOf(plane)
  if (geometry !== undefined && !Number.isFinite(geometry.angle)) return null
  const pose = setupFrameIn(
    { direction: side.direction, ...(side.plane === undefined ? {} : { plane: side.plane }) },
    geometry,
    stock,
  ).part
  return isLevelFrame(pose) ? null : { pose, label: designMessages.sideUp(side.name) }
}

export interface SideGroup {
  readonly side: PartSide
  /** The side's rows in design order. */
  readonly units: readonly OperationUnit[]
}

/**
 * The rows by side (DF1197), each side's in design order; a row without operations (an edge break
 * without edges) goes with the row before it. Undefined when all are on one side: no groups.
 */
export function sideGroups(
  part: DesignPart,
  units: readonly OperationUnit[],
): readonly SideGroup[] | undefined {
  const bySide = new Map<string, OperationUnit[]>()
  let last: string | undefined
  const pending: OperationUnit[] = []
  for (const u of units) {
    const key: string | undefined = unitSide(part, u)?.key ?? last
    if (key === undefined) {
      pending.push(u)
      continue
    }
    last = key
    const rows = bySide.get(key)
    if (rows === undefined) bySide.set(key, [...pending.splice(0), u])
    else rows.push(u)
  }
  if (bySide.size < 2) return undefined
  return partSides(part).flatMap((side) => {
    const rows = bySide.get(side.key)
    return rows === undefined ? [] : [{ side, units: rows }]
  })
}
