/**
 * FR6 (start on a floor): a blind profile may start on an earlier pocket's floor, or a whole-face
 * facing's, instead of the stock face. Its slot band must lie on that floor: where it reaches past
 * it the tool would enter full material from the side (`slotOffFloor`). A through cut, its tabs
 * and an onion skin stay on stock faces.
 * Doc: docs/modes/design-v0.3.md#outlines-and-floors-fr6,
 * docs/plans/proposal-fits-and-repeats.md#3-outside-profiles
 */
import { Ok, type AppResult } from '../../shared/result'
import { regionArea, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import type { Outline } from '../geometry/outline'
import type { Operation } from './operation'
import type { SurfaceEntry } from './surfaces'

/** The floor `on` names, when a blind profile may start on it (`<id>.floor`). */
export type FloorStart =
  | { readonly kind: 'pocket'; readonly op: Extract<Operation, { kind: 'pocket' }> }
  | { readonly kind: 'facing'; readonly op: Extract<Operation, { kind: 'facing' }> }

/**
 * The operation whose floor `entry` is, when a blind profile may start on it: a flat floor of a
 * blind pocket, or of a facing over the whole face, on an axis face (not a user plane). Undefined
 * for stock faces, tab tops, region facings and any other surface.
 */
export function floorStart(
  ops: readonly Operation[],
  entry: Pick<SurfaceEntry, 'id' | 'owner' | 'plane' | 'onTarget'>,
): FloorStart | undefined {
  if (entry.owner < 0 || entry.plane !== undefined || !entry.onTarget) return undefined
  const op = ops[entry.owner]
  if (op === undefined || entry.id !== `${op.id}.floor`) return undefined
  if (op.kind === 'pocket' && op.through !== true && op.slope === undefined)
    return { kind: 'pocket', op }
  if (op.kind === 'facing' && op.region === undefined && op.slope === undefined)
    return { kind: 'facing', op }
  return undefined
}

/**
 * The slot band of a profile in its face frame: an outside slot round its outlines, an inside one
 * within its loop, a groove both sides of its loop or path.
 */
export function slotBand(
  port: Region2dPort,
  outline: Outline,
  side: 'outside' | 'inside' | 'on',
  slotWidth: number,
): AppResult<Region> {
  if (outline.kind === 'path') return port.offsetPath(outline.path, slotWidth / 2)
  const r = outline.region
  switch (side) {
    case 'outside':
      return port.offset(r, -slotWidth).andThen((g) => port.difference(g, r))
    case 'inside':
      return port.offset(r, slotWidth).andThen((i) => port.difference(r, i))
    case 'on':
      return port
        .offset(r, -slotWidth / 2)
        .andThen((g) => port.offset(r, slotWidth / 2).andThen((i) => port.difference(g, i)))
  }
}

/**
 * The area (mm²) of `band` off the floor `floor` (a pocket's region, islands as holes, shrunk by
 * its floor fillet: the flat floor).
 */
export function areaOffFloor(
  port: Region2dPort,
  band: Region,
  floor: Region,
  floorRadius: number,
): AppResult<number> {
  const flat = floorRadius > 0 ? port.offset(floor, floorRadius) : Ok(floor)
  return flat.andThen((f) => port.difference(band, f)).map(regionArea)
}
