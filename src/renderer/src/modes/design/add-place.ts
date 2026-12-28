// DF1191: a new operation or feature starts from the default values, never from the last item's
// (Duplicate copies), and where it can be seen: the default place, or the nearest one clear of the
// face's other cuts. Pure. Doc: docs/modes/design.md#where-a-new-item-goes-df1191
import {
  BESIDE_GAP_MM,
  floorSeenAt,
  freeCentre,
  placeOn,
  type AddPlace,
} from '../../../../core/design/beside'
import type { AnchorDTO, OperationKind } from '../../../../core/design/part.dto'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import { lineAcross } from './line-geometry'
import { addArgs, defaultPocketSize, type DesignPart } from './model'

export interface AddRoom {
  readonly length: number
  readonly width: number
  readonly thickness: number
}

type Mm2 = readonly [number, number]

/** The face `on` (its `room`) with the cuts a new item has to miss; undefined without a stock. */
export function addPlace(
  part: Pick<DesignPart, 'loaded'>,
  on: string,
  room: AddRoom,
  port: Region2dPort | undefined,
): AddPlace | undefined {
  if (part.loaded === undefined) return undefined
  return placeOn(part.loaded.part, part.loaded.stock, on, [room.length, room.width], port)
}

/** The kinds of `seenFloor`: what takes one place, and what fills the face around its middle. */
export type AddKind = 'pocket' | 'drilling' | 'mark' | 'text' | 'fill'

/** The room (mm) a face needs for a new item of `kind` to go there; `fill`: as a text. */
function leastSize(kind: AddKind, room: AddRoom, units: DesignPart['units']): Mm2 {
  switch (kind) {
    case 'pocket':
      return defaultPocketSize(room, units, SCALES[SCALES.length - 1])
    case 'drilling':
      return [HOLE_MM, HOLE_MM]
    case 'mark':
      return MARK_MM
    case 'text':
    case 'fill':
      return TEXT_MM
  }
}

/**
 * DF1594: with nothing selected and no free place for a `kind` on the top face, the floor seen in
 * its middle; undefined: the item goes on the top face.
 */
export function seenFloor(
  part: Pick<DesignPart, 'loaded' | 'units'>,
  kind: AddKind,
  room: AddRoom,
  port: Region2dPort | undefined,
): string | undefined {
  const place = addPlace(part, 'stock.top', room, port)
  if (place === undefined || part.loaded === undefined) return undefined
  const middle: Mm2 = [room.length / 2, room.width / 2]
  const size = leastSize(kind, room, part.units)
  if (freeCentre(place, middle, size, BESIDE_GAP_MM[part.units]) !== undefined) return undefined
  return floorSeenAt(part.loaded, middle, port)
}

/** Shares of the default pocket size tried where the whole size has no room. */
const SCALES = [1, 1 / 2, 1 / 4] as const
/** Further insets tried for a profile that would lie on another (as the share dividing it). */
const INSETS = [1, 1 / 2, 1 / 3, 1 / 4] as const

const near = (a: number, b: number) => Math.abs(a - b) < 0.5

/** The add args of `kind` on a face: the defaults (`addArgs`) at a free place. */
export function placedAddArgs(
  kind: OperationKind,
  room: AddRoom,
  units: DesignPart['units'],
  anchor: AnchorDTO | undefined,
  place: AddPlace | undefined,
): Record<string, unknown> {
  const args = (at: { center?: Mm2; scale?: number } = {}) => addArgs(kind, room, units, anchor, at)
  if (place === undefined) return args()
  const gap = BESIDE_GAP_MM[units]
  const { length: x, width: y } = room
  const middle: Mm2 = [x / 2, y / 2]
  switch (kind) {
    case 'pocket':
      for (const scale of SCALES) {
        const center = freeCentre(place, middle, defaultPocketSize(room, units, scale), gap)
        if (center !== undefined) return args({ center, scale })
      }
      return args()
    case 'drilling': {
      const center = freeCentre(place, [x / 4, y / 3], [HOLE_MM, HOLE_MM], gap)
      return args(center === undefined ? {} : { center })
    }
    case 'mark': {
      const center = freeCentre(place, middle, MARK_MM, gap)
      return args(center === undefined ? {} : { center })
    }
    case 'profile': {
      // around everything on the face: only another profile of the same size hides it
      const sizes = place.cuts
        .filter((c) => c.kind === 'profile')
        .map((c) => c.box.max[0] - c.box.min[0])
      for (const scale of INSETS) {
        const a = args({ scale })
        const inset = INSET_MM[units] / scale
        const size = x > 2 * inset ? x - inset : x / 2
        if (!sizes.some((s) => near(s, size))) return a
      }
      return args()
    }
    default:
      return args()
  }
}

/** The default hole's box and the default profile's inset (`addArgs`: 6 mm / 1/4", four slots). */
const HOLE_MM = 6.35
const INSET_MM: Readonly<Record<DesignPart['units'], number>> = { mm: 24, inch: 25.4 }

/** The default mark's box. */
const MARK_MM: Mm2 = [20, 10]

/** A box nothing hides the default text in: "Text" at the default 10 mm height. */
const TEXT_MM: Mm2 = [30, 12]

/** Where a new text goes: undefined = the command's default, the face's middle. */
export function textCentre(
  room: AddRoom,
  units: DesignPart['units'],
  place: AddPlace | undefined,
): Mm2 | undefined {
  if (place === undefined) return undefined
  const middle: Mm2 = [room.length / 2, room.width / 2]
  const at = freeCentre(place, middle, TEXT_MM, BESIDE_GAP_MM[units])
  return at === undefined || (near(at[0], middle[0]) && near(at[1], middle[1])) ? undefined : at
}

/** The default Line's path: across the face's middle, or beside the lines already there. */
export function placedLine(
  room: AddRoom,
  units: DesignPart['units'],
  place: AddPlace | undefined,
): Record<string, unknown> {
  const step = 2 * BESIDE_GAP_MM[units]
  const taken = (place?.cuts ?? [])
    .filter((c) => c.kind === 'line')
    .map((c) => (c.box.min[1] + c.box.max[1]) / 2)
  const middle = room.width / 2
  for (let k = 0; k * step < middle; k++)
    for (const v of [middle + k * step, middle - k * step])
      if (taken.every((t) => Math.abs(t - v) > step / 2))
        return lineAcross({ ...room, width: 2 * v }, units)
  return lineAcross(room, units)
}

/** Whether another outside profile already runs on the part's border (`size`, mm). */
export const borderTaken = (place: AddPlace | undefined, size: Mm2): boolean =>
  (place?.cuts ?? []).some(
    (c) =>
      c.kind === 'profile' &&
      c.covers &&
      near(c.box.max[0] - c.box.min[0], size[0]) &&
      near(c.box.max[1] - c.box.min[1], size[1]),
  )
