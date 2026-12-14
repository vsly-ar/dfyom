/**
 * Corner reliefs of a pocket or profile in the design: the setting and its record.
 * Doc: docs/modes/corner-reliefs.md#model. Pure and headless.
 */
import type { AppResult } from '../../shared/result'
import type { ReliefKind, ReliefWall } from '../geometry/relief'
import { quantityFromDTO } from '../library/item'
import type { Quantity } from '../quantity/quantity'
import type { ReliefsDTO } from './part.dto'
import type { DesignTool } from './tool'

/** docs/modes/corner-reliefs.md#model */
export interface Reliefs {
  readonly kind: ReliefKind
  /** The picked corners (indices of the outline's walls, each at the corner it starts from). */
  readonly corners?: readonly number[]
  readonly tboneWall: ReliefWall
  /** Corners whose T-bone runs along another wall than `tboneWall`. */
  readonly cornerWalls?: readonly { readonly corner: number; readonly wall: ReliefWall }[]
  readonly clearance: Quantity
  /** In a run mark's as-cut operations only: the Ø (mm) of the cutter that cut them. */
  readonly cutDiameter?: number
  /** Set on loading, never stored: the radius (mm) of the cutter (`withReliefTools`). */
  readonly toolRadius?: number
  /** The design tool `toolRadius` is of, when it is the design's own: a changed tool is read anew. */
  readonly radiusOf?: DesignTool
}

export function reliefsFromDTO(dto: ReliefsDTO): AppResult<Reliefs> {
  return quantityFromDTO(dto.clearance, 'reliefs', 'clearance').map((clearance) => ({
    kind: dto.kind,
    ...(dto.corners === undefined ? {} : { corners: [...dto.corners] }),
    tboneWall: dto.tboneWall ?? 'longer',
    ...(dto.cornerWalls === undefined
      ? {}
      : { cornerWalls: dto.cornerWalls.map((w) => ({ ...w })) }),
    clearance,
    ...(dto.cutDiameter === undefined ? {} : { cutDiameter: dto.cutDiameter }),
  }))
}

export function reliefsToDTO(r: Reliefs): ReliefsDTO {
  return {
    kind: r.kind,
    ...(r.corners === undefined ? {} : { corners: [...r.corners] }),
    ...(r.tboneWall === 'longer' ? {} : { tboneWall: r.tboneWall }),
    ...(r.cornerWalls === undefined || r.cornerWalls.length === 0
      ? {}
      : { cornerWalls: r.cornerWalls.map((w) => ({ ...w })) }),
    clearance: r.clearance.toDTO() as ReliefsDTO['clearance'],
    ...(r.cutDiameter === undefined ? {} : { cutDiameter: r.cutDiameter }),
  }
}
