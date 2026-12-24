/**
 * What a covering finish keeps off (FP6), and why a pattern is refused. Only what the setup and the
 * plan contain counts.
 * Doc: docs/modes/covering-finish.md#beside-walls-and-clamps
 */
import { type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { stackRegion } from '../geometry/region-stack'
import { Ok, type AppResult } from '../../shared/result'
import { localStock } from '../geometry/face'
import { openRegion, opensStock } from '../geometry/open-sides'
import { pocketRegion } from '../geometry/outline'
import {
  clearingRoom,
  closedFor,
  coverRest,
  coverRoom,
  wallAllowance,
} from '../toolpath/cover-walls'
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
import { planFacingFace, planPocketOpening } from './pocket-opening'
import type { ResolvedStrategy } from './strategy'
import { planClearings, planGeometry } from './through'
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

const NOT_FLAT: CoverFinding = {
  field: FIELD,
  rule: 'coverFace',
  message: 'the pattern needs a flat face that is cut whole: not sloped, tilted, tiled or through',
  params: {},
}
const noRoom = (tool: Cutter): CoverFinding => ({
  field: FIELD,
  rule: 'coverRoom',
  message: 'the tool does not fit on the face between what stands beside it',
  params: { diameter: tool.diameter },
})
const HULL: CoverFinding = {
  field: FIELD,
  rule: 'coverHull',
  message:
    'no point sees the whole outline: the rings follow its convex hull, and one more runs along the outline',
  params: {},
  severity: 'info',
}

/** Where the setup's workholding stands at `z` (face frame), with its margin. */
function heldAt(
  plan: LoadedPlan,
  setup: SetupDTO,
  z: number,
  port: Region2dPort,
): AppResult<Region> {
  const { prisms, margin } = setupWorkholding(setup, plan)
  if (prisms.length === 0) return Ok({ pieces: [] })
  const size = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  return keepOutZones(
    port,
    prisms,
    margin,
    z,
    setupWcs(setup.direction ?? '+z', setup.rotation ?? 0, size),
  )
}

/**
 * FP6: the findings of a covering pattern on the floor of pocket `id`, whose open sides are run past
 * as its toolpath does (`requests/cover.ts`, `pocketCoverOf`).
 */
export function pocketCoverFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  id: string,
  strategy: ResolvedStrategy,
  { tool, pattern, stepover }: Omit<CoverSpan, 'clearing'>,
  port: Region2dPort,
): CoverFinding[] {
  const g = planGeometry(plan, port).get(id)
  if (
    setup.tile !== undefined ||
    setup.plane !== undefined ||
    g?.kind !== 'pocket' ||
    g.plane !== undefined ||
    g.slope !== undefined ||
    g.through === true
  )
    return [NOT_FLAT]
  const { region, onZ, depth } = pocketRegion(g)
  const stock = localStock(g.direction ?? '+z', {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  })
  const sides = planPocketOpening(plan, id, strategy, port)?.sides ?? stock
  const kept = tool.diameter / 2 + wallAllowance(tool)
  const area = (
    opensStock(port, region, sides)
      ? openRegion(port, region, sides, coverOverrun(stepover) + kept)
      : Ok(region)
  )
    .andThen((r) =>
      heldAt(plan, setup, onZ - depth, port).andThen((h) =>
        h.pieces.length === 0 ? Ok(r) : port.difference(r, h),
      ),
    )
    .andThen((r) => port.offset(r, kept))
  if (area.isErr() || area.unwrap().pieces.length === 0) return [noRoom(tool)]
  const rings = port.intersect(region, area.unwrap())
  return pattern === 'outlineRings' && rings.mapOr(false, (r) => !ringsFollow(r, stepover))
    ? [HULL]
    : []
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
  if (face === undefined || walls === undefined) return [NOT_FLAT]
  const { region, depth } = face
  const held = heldAt(plan, setup, -depth, port)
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
  if (got.isErr() || got.unwrap().centres.pieces.length === 0) return [noRoom(tool)]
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
  if (pattern === 'outlineRings' && !ringsFollow(rings, stepover)) out.push(HULL)
  return out
}
