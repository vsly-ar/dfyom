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
  PLANE_ID_PATTERN,
  PLANE_ANGLE_MAX,
  PLANE_ANGLE_MIN,
  planeFrame,
  sectionIn,
  type PlaneGeometry,
  type PlaneHinge,
} from '../geometry/plane'
import { flippedSide, type SlopeFlip } from '../geometry/slope'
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

/**
 * DF1194: the hinge a sloped operation's floor falls from: its plane's, the opposite one on a
 * Clones instance mirrored across it. The only reader of the hinge for a slope.
 * Doc: docs/modes/clones-mirror.md#slopes-and-the-flip-switch-df1194
 */
export const slopeHinge = (
  op: { readonly slopeFlip?: SlopeFlip | undefined },
  plane: { readonly hinge: PlaneHinge },
): PlaneHinge => flippedSide(plane.hinge, op.slopeFlip)

/** The face axes a mirrored Clones instance's slope is mirrored in; undefined: none. */
export const slopeFlipOf = (op: Operation | undefined): SlopeFlip | undefined =>
  op?.kind === 'pocket' ? op.slopeFlip : undefined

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
 * drilling; DF407: a profile without tabs when through; DF408: a chamfer); undefined when it can.
 */
export function planeRefusal(op: Operation): string | undefined {
  switch (op.kind) {
    case 'facing':
      return op.region === undefined ? undefined : 'a facing on a plane faces the whole plane'
    case 'pocket':
      return op.through === true ? 'a pocket on a plane cannot be through yet' : undefined
    case 'drilling':
      return undefined
    // DF407: blind or through; a through cut's exit skin is oblique, so it holds no tabs
    // (stock-model.md#features-on-a-plane-df405df408)
    case 'profile':
      // the slot's bottom is oblique there, so a skin has no one thickness
      if (op.skin !== undefined) return 'a profile on a plane holds no onion skin: use tabs 0'
      return op.depth.isNone() && profileHasTabs(op)
        ? 'a through profile on a plane holds no tabs yet: set Tabs to 0'
        : undefined
    // DF408: a round edge's chamfer; its edge and the faced plane are checked with the operations
    // before it (validate.ts, planeChamferEdge, planeChamferFaced)
    case 'chamfer':
      return undefined
    // DF274 (engraved patterns' Fold): a Line, not through and not a joint's groove
    case 'line':
      return op.depth.kind === 'through'
        ? 'a Line on a plane cannot be through yet'
        : op.angle !== undefined
          ? "a layer joint's groove cannot stand on a plane"
          : undefined
    // DF1359: a plane has no outline of its own
    case 'surfaceFinish':
      return op.shape === undefined && PLANE_ID_PATTERN.test(op.on)
        ? 'a surface finish on a plane needs a shape'
        : undefined
  }
}

/** DF407: a profile cuts tabs (a count above 0, or tab positions given). */
const profileHasTabs = (op: Extract<Operation, { kind: 'profile' }>): boolean =>
  op.tabs.positions.isSome() ? op.tabs.positions.unwrap().length > 0 : op.tabs.count.canonical > 0
