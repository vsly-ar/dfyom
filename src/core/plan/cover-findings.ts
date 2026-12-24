/**
 * What stands in the way of a covering finish (FP1, DF1356): the pattern runs past the face's
 * outline by its reach, so all that lies there must be open. Only what the setup and the plan
 * contain counts.
 * Doc: docs/modes/covering-finish.md#when-it-is-refused
 */
import { regionArea, regionLoops, chainBounds, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { stackRegion } from '../geometry/region-stack'
import { Ok, type AppResult } from '../../shared/result'
import { keepOutZones } from '../toolpath/keep-out'
import { setupWcs } from '../toolpath/wcs'
import type { PlanWarning } from './checks'
import type { SetupDTO } from './plan.dto'
import type { LoadedPlan } from './plan'
import { ringsFollow } from '../toolpath/outline-rings'
import type { CoverPattern } from './passes/cover'
import { planFacingFace } from './pocket-opening'
import { planClearings } from './through'
import { setupWorkholding } from './workholding/setup'

/** An area (mm²) the pattern may graze: the slivers the 2D offsets leave. */
const GRAZE = 1e-2

export type CoverFinding = Pick<PlanWarning, 'field' | 'rule' | 'message' | 'params'> & {
  /** Absent: an error. */
  readonly severity?: 'info'
}

const FIELD = 'passes.floor.floorPattern'
const r1 = (n: number) => +n.toFixed(1)

export interface CoverSpan {
  readonly reach: number
  readonly overshoot: number
  /** The tool's (mm). */
  readonly radius: number
  readonly pattern: CoverPattern | undefined
  readonly stepover: number
}

/**
 * The errors of a covering pattern on facing `id` (none: it is open all around): its tool cuts
 * `reach` mm past the outline, and the facing's own levels go `overshoot` past it.
 */
export function coverFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  id: string,
  { reach, overshoot, radius, pattern, stepover }: CoverSpan,
  port: Region2dPort,
): CoverFinding[] {
  const face =
    setup.tile === undefined && setup.plane === undefined
      ? planFacingFace(plan, id, port)
      : undefined
  if (face === undefined)
    return [
      {
        field: FIELD,
        rule: 'coverFace',
        message: 'the pattern needs a flat face that is cut whole: not sloped, tilted or tiled',
        params: {},
      },
    ]
  const { region, depth, stock } = face
  const out: CoverFinding[] = []
  /** Says so where `r` reaches into the pattern; what cannot be worked out is not open. */
  const refuse = (rule: string, r: AppResult<Region>, what: string, within = reach): void => {
    const hit = port.offset(region, -within).andThen((g) => r.andThen((x) => port.intersect(g, x)))
    const area = hit.mapOr(0, regionArea)
    if (hit.isOk() && area <= GRAZE) return
    const b = hit.mapOr(undefined, (h) => chainBounds(regionLoops(h).flatMap((l) => l.elements)))
    const at =
      b === undefined
        ? ''
        : ` near X ${r1((b.min[0] + b.max[0]) / 2)} Y ${r1((b.min[1] + b.max[1]) / 2)}`
    out.push({
      field: FIELD,
      rule,
      message: `the pattern needs the face open ${r1(within)} mm past its edge, but ${what}${at}`,
      params: { reach: within, area },
    })
  }

  // the material beside the face; the waste past a frame the facing opens into is faced with it
  const cleared = stackRegion(port, planClearings(plan, id, port), depth, stock)
  const beside = port.difference(face.frame ?? stock, region)
  refuse(
    'coverWall',
    cleared === undefined ? beside : beside.andThen((r) => port.difference(r, cleared)),
    'material stands higher',
  )

  const { prisms, margin } = setupWorkholding(setup, plan)
  const size = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  if (prisms.length > 0)
    refuse(
      'coverClamp',
      keepOutZones(
        port,
        prisms,
        margin,
        -depth,
        setupWcs(setup.direction ?? '+z', setup.rotation ?? 0, size),
      ),
      'a clamp is in the way',
      // nearer than that the facing goes around it
      Math.max(reach, overshoot),
    )
  if (face.others.length > 0)
    refuse(
      'coverPart',
      face.others.reduce<AppResult<Region>>(
        (all, o) => all.andThen((a) => port.union(a, o)),
        Ok({ pieces: [] }),
      ),
      'another part lies there',
      // a facing that opens into the waste keeps a tool's radius more off the other parts
      face.frame === undefined ? reach : Math.max(reach, overshoot) + radius,
    )
  if (out.length === 0 && pattern === 'outlineRings' && !ringsFollow(region, stepover))
    out.push({
      field: FIELD,
      rule: 'coverHull',
      message:
        'no point sees the whole outline: the rings follow its convex hull, and one more runs along the outline',
      params: {},
      severity: 'info',
    })
  return out
}
