/**
 * User planes of a part (stock model SM-10b): the record as a model, its constraints, and what an
 * operation on a plane may be. A plane is a face target (`on: 'plane1'`); facing, pocket and
 * drilling stand on it, built in its frame (`planeFrame`, geometry/plane.ts).
 * Doc: docs/architecture/stock-model.md#the-user-plane-design
 */
import { issueSummary, type Issue } from '../../shared/errors/app-error'
import { collect, fail, Ok, type AppResult } from '../../shared/result'
import type { Direction } from '../geometry/face'
import {
  PLANE_ANGLE_MAX,
  PLANE_ANGLE_MIN,
  planeFrame,
  sectionIn,
  type PlaneGeometry,
  type PlaneHinge,
} from '../geometry/plane'
import { quantityFromDTO } from '../library/item'
import type { Stock } from '../library/stock'
import type { Quantity } from '../quantity/quantity'
import type { Operation } from './operation'
import type { UserPlaneDTO } from './part.dto'

export interface UserPlane {
  readonly id: string
  readonly name: string
  readonly face: Direction
  readonly hinge: PlaneHinge
  /** Degrees, 0 < angle < 90. */
  readonly angle: Quantity
}

export function planeFromDTO(dto: UserPlaneDTO, index: number): AppResult<UserPlane> {
  return quantityFromDTO(dto.angle, 'planes', index, 'angle').map((angle) => ({
    id: dto.id,
    name: dto.name,
    face: dto.face,
    hinge: dto.hinge,
    angle,
  }))
}

export const planeToDTO = (p: UserPlane): UserPlaneDTO => ({
  id: p.id,
  name: p.name,
  face: p.face,
  hinge: p.hinge,
  angle: p.angle.toDTO() as UserPlaneDTO['angle'],
})

/**
 * The planes of a part record; a broken one (a duplicate id, an angle outside (0°, 90°)) makes
 * the part `input.malformed`: no command writes one (SM-10e's will check the same rules).
 */
export function planesFromDTO(dtos: readonly UserPlaneDTO[] | undefined): AppResult<UserPlane[]> {
  return collect((dtos ?? []).map((d, i) => planeFromDTO(d, i))).andThen((planes) => {
    const issues = planeIssues(planes)
    if (issues.length === 0) return Ok(planes)
    return fail('input.malformed', issueSummary(issues), { issues, where: 'planesFromDTO' })
  })
}

export const planeGeometry = (p: UserPlane): PlaneGeometry => ({
  id: p.id,
  face: p.face,
  hinge: p.hinge,
  angle: p.angle.canonical,
})

const stockSize = (stock: Stock) => ({
  length: stock.length.canonical,
  width: stock.width.canonical,
  thickness: stock.thickness.canonical,
})

/** The plane's frame in the part frame (float64). */
export const userPlaneFrame = (p: UserPlane, stock: Stock) =>
  planeFrame(planeGeometry(p), stockSize(stock))

/** The deepest material below the plane, along −n (mm): a depth on it must stay less. */
export const depthBelow = (p: UserPlane, stock: Stock): number =>
  sectionIn(userPlaneFrame(p, stock), stockSize(stock)).below

/**
 * Constraint issues of the planes (paths `planes.<i>.…`): unique ids, the angle in
 * (0°, 90°) (rule `planeAngle`).
 */
export function planeIssues(planes: readonly UserPlane[]): Issue[] {
  const issues: Issue[] = []
  const seen = new Set<string>()
  planes.forEach((p, i) => {
    if (seen.has(p.id))
      issues.push({
        path: ['planes', i, 'id'],
        rule: 'duplicateId',
        message: `${p.id} is used twice`,
      })
    seen.add(p.id)
    const a = p.angle.canonical
    if (!(a > PLANE_ANGLE_MIN && a < PLANE_ANGLE_MAX))
      issues.push({
        path: ['planes', i, 'angle'],
        rule: 'planeAngle',
        message: 'must be between 0° and 90° (exclusive)',
        params: { min: PLANE_ANGLE_MIN, max: PLANE_ANGLE_MAX, actual: a },
      })
  })
  return issues
}

/**
 * Why an operation cannot stand on a plane (SM-10b: a whole-face facing, a blind pocket, a
 * drilling); undefined when it can.
 */
export function planeRefusal(op: Operation): string | undefined {
  switch (op.kind) {
    case 'facing':
      return op.region === undefined ? undefined : 'a facing on a plane faces the whole plane'
    case 'pocket':
      return op.through === true ? 'a pocket on a plane cannot be through yet' : undefined
    case 'drilling':
      return undefined
    // DF274 (engraved patterns' Fold): a Line, not through and not a joint's groove
    case 'line':
      return op.depth.kind === 'through'
        ? 'a Line on a plane cannot be through yet'
        : op.angle !== undefined
          ? "a layer joint's groove cannot stand on a plane"
          : undefined
    default:
      return `a ${op.kind} cannot stand on a plane yet (facing, pocket, drilling and Line can)`
  }
}
