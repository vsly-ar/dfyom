/**
 * The input of a covering floor pattern (FP1, DF1356): where the tool's centre runs and where it
 * may go down beside the stock, off what stands (FP6: `PlanOperationInput.coverWalls` and the
 * workholding). Whether the tool fits is a check of the plan (`plan/cover-findings.ts`), made before.
 * Doc: docs/modes/covering-finish.md
 */
import { fail, Ok, type AppResult } from '../../../shared/result'
import { chainBounds, regionLoops, type Region } from '../../geometry/2d/model'
import type { CoverPattern } from '../../plan/passes/cover'
import { COVER_MORPH, coverOverrun, coverReach } from '../../plan/passes/cover'
import type { PassOfType } from '../../plan/passes/model'
import { BESIDE_MARGIN } from '../beside-stock'
import {
  clearingRoom,
  closedFor,
  coverRest,
  coverRoom,
  wallAllowance,
  type CoverRoom,
} from '../cover-walls'
import { facingRegion, keepOutZones, regionFacingArea } from '../keep-out'
import type {
  CrosshatchCover,
  CutDirection,
  CuttingParams,
  FacingCover,
  FacingOperation,
  FacingWindow,
  OutlineRingsCover,
  RingsCover,
} from '../model'
import { faceAngleOf, faceVectorOf, type WcsRotation } from '../wcs'
import type { RequestContext } from './context'
import { openRegion, opensStock } from '../../geometry/open-sides'

/** Room (mm) past the tool's radius to what the free way beside the stock keeps off. */
const ROOM = 0.5

/** How a facing's pattern is bounded besides by what stands. */
export interface CoverBounds {
  /** The machine's reach (face frame); undefined: not known. */
  readonly reach: FacingWindow | undefined
  /** The facing's clip to the work area. */
  readonly clip: FacingWindow | undefined
  readonly windowRegion: (w: FacingWindow, r: number) => Region
}

/** The face itself: the facing's region on the stock. */
const ownOf = (ctx: RequestContext, face: FacingOperation): AppResult<Region> =>
  face.region === undefined || ctx.region2d === undefined
    ? Ok(facingRegion(ctx.stock.length, ctx.stock.width, 0))
    : regionFacingArea(ctx.region2d, face.region, ctx.stock, 0)

interface Standing {
  readonly stands: Region
  readonly held: boolean
}

/** FP6: what stands at the face's Z: `coverWalls`, and the workholding with its margin (`held`). */
function standingOf(ctx: RequestContext, face: FacingOperation): AppResult<Standing> {
  const { region2d: port, input, wcs } = ctx
  if (port === undefined) return Ok({ stands: { pieces: [] }, held: false })
  const walls = input.coverWalls
  if (walls === undefined)
    return fail('plan.check', 'what stands beside the pattern could not be worked out', {
      where: 'coverOf',
      data: { planOperationId: ctx.id },
    })
  if (input.keepOut === undefined) return Ok({ stands: walls, held: false })
  return keepOutZones(port, input.keepOut.zones, input.keepOut.margin, -face.depth, wcs).andThen(
    (z): AppResult<Standing> =>
      z.pieces.length === 0
        ? Ok({ stands: walls, held: false })
        : port.union(walls, z).map((stands): Standing => ({ stands, held: true })),
  )
}

export function coverOf(
  ctx: RequestContext,
  pattern: CoverPattern,
  floor: PassOfType<'floor'>,
  face: FacingOperation,
  cutting: Pick<CuttingParams, 'stepover'>,
  direction: CutDirection,
  bounds: CoverBounds,
): AppResult<FacingCover> {
  const { region2d: port, wcs, tool, input } = ctx
  const over = coverOverrun(cutting.stepover)
  return ownOf(ctx, face).andThen((own) => {
    const grown =
      face.region === undefined || port === undefined
        ? Ok(facingRegion(ctx.stock.length, ctx.stock.width, over))
        : port.offset(own, -over)
    return grown
      .andThen((r) => clipped(ctx, r, bounds))
      .andThen((whole) =>
        port === undefined
          ? Ok({ whole, stands: { pieces: [] } as Region, held: false })
          : standingOf(ctx, face).andThen(({ stands: r, held }) =>
              (input.clearing === undefined
                ? Ok(r)
                : closedFor(port, r, input.clearing.diameter / 2)
              ).map((stands) => ({ whole, stands, held })),
            ),
      )
      .andThen(({ whole, stands, held }) =>
        (port === undefined
          ? Ok<CoverRoom>({ area: whole, walls: undefined })
          : coverRoom(port, whole, stands, tool)
        ).andThen(({ area, walls }) =>
          freeOf(ctx, own, stands, cutting.stepover, bounds).andThen((free) =>
            // outline rings follow what the pattern may reach
            (walls === undefined || port === undefined ? Ok(own) : port.intersect(own, area)).map(
              (rings): FacingCover => ({
                area,
                ...(free === undefined ? {} : { free }),
                ...(walls === undefined
                  ? {}
                  : { walls: held ? { ...walls, held: true as const } : walls }),
                ...patternOf(pattern, floor.params, own, rings, wcs?.rotation ?? 0, direction),
              }),
            ),
          ),
        ),
      )
  })
}

/** How far beside a pocket's mouth its wall still counts as standing (mm). */
const MOUTH = 1

/**
 * FP6: the pattern on a pocket's floor at `floorZ`: `cut` is the region its levels cleared (past an
 * open side, round workholding), `own` its outline. The contour runs along every wall; an open side
 * at the stock's edge is run past.
 */
export function pocketCoverOf(
  ctx: RequestContext,
  pattern: CoverPattern,
  floor: PassOfType<'floor'>,
  own: Region,
  cut: Region,
  floorZ: number,
  stepover: number,
  direction: CutDirection,
): AppResult<FacingCover> {
  const { region2d: port, tool, stock, input, wcs } = ctx
  if (port === undefined)
    return fail('plan.check', 'the pocket floor’s pattern needs the 2D geometry', {
      where: 'pocketCoverOf',
      data: { planOperationId: ctx.id },
    })
  const R = tool.diameter / 2
  const w = wallAllowance(tool)
  const face = { length: stock.length, width: stock.width }
  const held =
    input.keepOut === undefined
      ? Ok<Region>({ pieces: [] })
      : keepOutZones(port, input.keepOut.zones, input.keepOut.margin, floorZ, wcs)
  return held.andThen((zones) => {
    const less = (r: Region) => (zones.pieces.length === 0 ? Ok(r) : port.difference(r, zones))
    const open = ctx.waste === undefined && opensStock(port, cut, face)
    const stock2d = facingRegion(stock.length, stock.width, 0)
    // past an open side as far as a facing's pattern goes past its edge
    const room = open
      ? openRegion(port, cut, face, coverReach(stepover, tool.diameter) + w)
          .andThen(less)
          .andThen((r) => port.union(cut, r))
      : Ok(cut)
    const stands: AppResult<Region | undefined> = open
      ? port
          .intersect(cut, stock2d)
          .andThen((r) => port.offset(r, -MOUTH))
          .andThen((r) => port.intersect(r, stock2d))
          .andThen((r) => port.difference(r, cut))
          .andThen((r) => (zones.pieces.length === 0 ? Ok(r) : port.union(r, zones)))
      : Ok(undefined)
    return room.andThen((r) =>
      stands.andThen((s) =>
        port.offset(r, R).andThen((centres) =>
          port.offset(r, R + w).andThen((area) =>
            port.intersect(own, area).map((rings): FacingCover => ({
              area,
              walls: {
                centres,
                ...(s === undefined ? {} : { stands: s }),
                ...(zones.pieces.length === 0 ? {} : { held: true as const }),
                cleared: true,
              },
              ...patternOf(pattern, floor.params, own, rings, wcs?.rotation ?? 0, direction),
            })),
          ),
        ),
      ),
    )
  })
}

const clipped = (
  { region2d: port }: RequestContext,
  r: Region,
  { clip, windowRegion }: CoverBounds,
): AppResult<Region> =>
  clip === undefined || port === undefined ? Ok(r) : port.intersect(r, windowRegion(clip, 0))

/**
 * FP6: the level the clearing cuts to size itself, where the floor pass's larger tool does not reach
 * between what stands (rows and a contour round every such place); undefined: it reaches all.
 */
export function restOf(
  ctx: RequestContext,
  face: FacingOperation,
  bounds: CoverBounds,
): AppResult<FacingCover | undefined> {
  const { region2d: port, tool, input } = ctx
  const by = input.floorFinish?.cover
  if (port === undefined || by === undefined || by.tool.diameter <= tool.diameter)
    return Ok(undefined)
  return ownOf(ctx, face).andThen((own) =>
    standingOf(ctx, face).andThen(({ stands, held }) =>
      closedFor(port, stands, tool.diameter / 2).andThen((closed) =>
        port
          .offset(own, -coverOverrun(by.stepover))
          .andThen((r) => clipped(ctx, r, bounds))
          .andThen((whole) =>
            coverRoom(port, whole, closed, by.tool).andThen((room) =>
              coverRest(
                port,
                own,
                stands,
                room.walls?.centres ?? whole,
                by.tool,
                tool,
                clearingRoom(port, own, by.stepover, by.tool, tool).andThen((r) =>
                  clipped(ctx, r, bounds),
                ),
              ),
            ),
          )
          .andThen((rest) =>
            rest === undefined
              ? Ok(undefined)
              : port.offset(rest.centres, wallAllowance(tool)).map((area): FacingCover => ({
                  pattern: 'crosshatch',
                  angles: [0],
                  area,
                  walls: { centres: rest.centres, ...(held ? { held: true as const } : {}) },
                  rest: true,
                })),
          ),
      ),
    ),
  )
}

/** The pattern's own part, in the face frame; `own`: the face, `rings`: what outline rings follow. */
function patternOf(
  pattern: CoverPattern,
  p: PassOfType<'floor'>['params'],
  own: Region,
  rings: Region,
  turn: WcsRotation,
  direction: CutDirection,
): CrosshatchCover | RingsCover | OutlineRingsCover {
  const cw = direction === 'conventional' ? { cw: true as const } : {}
  switch (pattern) {
    case 'crosshatch': {
      const { angle = 0, angle2 = angle + 90, bothWays } = p
      return {
        pattern,
        angles: [faceAngleOf(angle, turn), faceAngleOf(angle2, turn)],
        ...(bothWays === 'off' ? { oneWay: true as const } : {}),
      }
    }
    case 'rings': {
      const { min, max } = chainBounds(regionLoops(own).flatMap((l) => l.elements)) ?? {
        min: [0, 0],
        max: [0, 0],
      }
      const [x, y] = faceVectorOf([p.centreX ?? 0, p.centreY ?? 0], turn)
      return {
        pattern,
        centre: [(min[0] + max[0]) / 2 + x, (min[1] + max[1]) / 2 + y],
        ...cw,
      }
    }
    case 'outlineRings':
      return { pattern, face: rings, morph: p.morph ?? COVER_MORPH, ...cw }
  }
}

/** Where the tool may be at the face's Z: over the face and beside the stock, off the rest. */
function freeOf(
  ctx: RequestContext,
  own: Region,
  stands: Region,
  stepover: number,
  { reach, windowRegion }: CoverBounds,
): AppResult<Region | undefined> {
  const { stock, region2d: port, tool } = ctx
  if (port === undefined || reach === undefined) return Ok(undefined)
  const R = tool.diameter / 2
  const far = facingRegion(stock.length, stock.width, 3 * (R + BESIDE_MARGIN) + stepover)
  const less = (r: AppResult<Region>, take: AppResult<Region>): AppResult<Region> =>
    r.andThen((a) => take.andThen((b) => (b.pieces.length === 0 ? Ok(a) : port.difference(a, b))))
  const grow = (r: Region, by: number): AppResult<Region> =>
    r.pieces.length === 0 ? Ok(r) : port.offset(r, -by)
  // the stock's material past the pattern's reach
  const beside = less(
    Ok(facingRegion(stock.length, stock.width, 0)),
    port.offset(own, -coverReach(stepover, tool.diameter)),
  ).andThen((r) => grow(r, R + ROOM))
  return less(less(port.intersect(far, windowRegion(reach, 0)), beside), grow(stands, R + ROOM))
}
