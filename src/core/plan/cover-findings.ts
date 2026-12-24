/**
 * What a covering finish keeps off (FP6), and why a pattern is refused. Only what the setup and the
 * plan contain counts.
 * Doc: docs/modes/covering-finish.md#beside-walls-and-clamps
 */
import { type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { stackRegion } from '../geometry/region-stack'
import { Ok, type AppResult } from '../../shared/result'
import { clearingRoom, closedFor, coverRest, coverRoom } from '../toolpath/cover-walls'
import { keepOutZones } from '../toolpath/keep-out'
import { toolpathTool } from '../toolpath/inputs'
import type { ToolpathTool } from '../toolpath/model'
import { setupWcs } from '../toolpath/wcs'
import type { PlanWarning } from './checks'
import type { SetupDTO } from './plan.dto'
import type { LoadedPlan } from './plan'
import { ringsFollow } from '../toolpath/outline-rings'
import { coverOverrun, type CoverPattern } from './passes/cover'
import { flooredPlanOperation } from './passes/floor-tool'
import { planFacingFace } from './pocket-opening'
import { planClearings } from './through'
import { setupWorkholding } from './workholding/setup'

export type CoverFinding = Pick<PlanWarning, 'field' | 'rule' | 'message' | 'params'> & {
  /** Absent: an error. */
  readonly severity?: 'info'
}

const FIELD = 'passes.floor.floorPattern'

type Cutter = Pick<ToolpathTool, 'diameter' | 'cornerRadius'>

/**
 * FP6: what stands beside the face of facing `id` (face frame): the material no earlier operation
 * cut down to it, and the frames of the other parts. The waste past a frame the facing opens into
 * is faced with it.
 */
export function coverWalls(
  plan: LoadedPlan,
  id: string,
  port: Region2dPort,
): AppResult<Region> | undefined {
  const face = planFacingFace(plan, id, port)
  if (face === undefined) return undefined
  const { region, depth, stock } = face
  const cleared = stackRegion(port, planClearings(plan, id, port), depth, stock)
  const beside = port.difference(face.frame ?? stock, region)
  return face.others.reduce<AppResult<Region>>(
    (all, o) => all.andThen((a) => port.union(a, o)),
    cleared === undefined ? beside : beside.andThen((r) => port.difference(r, cleared)),
  )
}

/** FP6: the tool that clears for a floor pass with a tool of its own; undefined for the others. */
export function clearingTool(plan: LoadedPlan, op: { readonly id: string }): Cutter | undefined {
  const of = flooredPlanOperation(op.id)
  const id = plan.operations.find((o) => o.id === of)?.tool
  const tool = id === undefined ? undefined : plan.tools.get(id)
  if (id === undefined || tool === undefined) return undefined
  const { diameter, cornerRadius } = toolpathTool(tool, id)
  return { diameter, cornerRadius }
}

export interface CoverSpan {
  readonly tool: Cutter
  /** The tool that clears the facing, where the floor pass has its own. */
  readonly clearing: Cutter | undefined
  readonly pattern: CoverPattern | undefined
  readonly stepover: number
}

/** The findings of a covering pattern on facing `id`. */
export function coverFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  id: string,
  { tool, clearing, pattern, stepover }: CoverSpan,
  port: Region2dPort,
): CoverFinding[] {
  const flat = setup.tile === undefined && setup.plane === undefined
  const face = flat ? planFacingFace(plan, id, port) : undefined
  const walls = flat ? coverWalls(plan, id, port) : undefined
  if (face === undefined || walls === undefined)
    return [
      {
        field: FIELD,
        rule: 'coverFace',
        message: 'the pattern needs a flat face that is cut whole: not sloped, tilted or tiled',
        params: {},
      },
    ]
  const { region, depth } = face
  const { prisms, margin } = setupWorkholding(setup, plan)
  const size = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const held: AppResult<Region> =
    prisms.length === 0
      ? Ok({ pieces: [] })
      : keepOutZones(
          port,
          prisms,
          margin,
          -depth,
          setupWcs(setup.direction ?? '+z', setup.rotation ?? 0, size),
        )
  const over = coverOverrun(stepover)
  const got = walls
    .andThen((w) => held.andThen((h) => (h.pieces.length === 0 ? Ok(w) : port.union(w, h))))
    .andThen((stands) =>
      (clearing === undefined
        ? Ok(stands)
        : closedFor(port, stands, clearing.diameter / 2)
      ).andThen((closed) =>
        port.offset(region, -over).andThen((whole) =>
          coverRoom(port, whole, closed, tool).andThen((room) => {
            const rest =
              clearing === undefined || clearing.diameter >= tool.diameter
                ? Ok(undefined)
                : coverRest(
                    port,
                    region,
                    stands,
                    room.walls?.centres ?? whole,
                    tool,
                    clearing,
                    clearingRoom(port, region, stepover, tool, clearing),
                  )
            return rest.andThen((left) =>
              (room.walls === undefined ? Ok(region) : port.intersect(region, room.area)).map(
                (rings) => ({ centres: room.walls?.centres ?? whole, left, rings }),
              ),
            )
          }),
        ),
      ),
    )
  if (got.isErr() || got.unwrap().centres.pieces.length === 0)
    return [
      {
        field: FIELD,
        rule: 'coverRoom',
        message: 'the tool does not fit on the face between what stands beside it',
        params: { diameter: tool.diameter },
      },
    ]
  const { left, rings } = got.unwrap()
  const out: CoverFinding[] = []
  if (left !== undefined)
    out.push({
      field: FIELD,
      rule: 'coverRest',
      message: `the floor tool does not reach ${+left.area.toFixed(left.area < 1 ? 2 : 1)} mm² of the face: the clearing cuts it to size, without the pattern`,
      params: { area: left.area },
      severity: 'info',
    })
  if (pattern === 'outlineRings' && !ringsFollow(rings, stepover))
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
