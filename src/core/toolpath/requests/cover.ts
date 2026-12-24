/**
 * The input of a covering floor pattern (FP1, DF1356): where the tool's centre runs and where it
 * may go down beside the stock. That the face is open all around is a check of the plan
 * (`plan/cover-findings.ts`), made before.
 * Doc: docs/modes/covering-finish.md
 */
import { Ok, type AppResult } from '../../../shared/result'
import { chainBounds, regionLoops, type Region } from '../../geometry/2d/model'
import type { CoverPattern } from '../../plan/passes/cover'
import { COVER_MORPH, coverOverrun, coverReach } from '../../plan/passes/cover'
import type { PassOfType } from '../../plan/passes/model'
import { BESIDE_MARGIN } from '../beside-stock'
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

/** Room (mm) past the tool's radius to what the free way beside the stock keeps off. */
const ROOM = 0.5

export function coverOf(
  ctx: RequestContext,
  pattern: CoverPattern,
  floor: PassOfType<'floor'>,
  face: FacingOperation,
  cutting: Pick<CuttingParams, 'stepover'>,
  direction: CutDirection,
  /** The machine's reach (face frame); undefined: not known. */
  reach: FacingWindow | undefined,
  /** The facing's clip to the work area. */
  clip: FacingWindow | undefined,
  windowRegion: (w: FacingWindow, r: number) => Region,
): AppResult<FacingCover> {
  const { stock, region2d: port, wcs } = ctx
  const turn = wcs?.rotation ?? 0
  const over = coverOverrun(cutting.stepover)
  const whole = facingRegion(stock.length, stock.width, 0)
  const own: AppResult<Region> =
    face.region === undefined || port === undefined
      ? Ok(whole)
      : regionFacingArea(port, face.region, stock, 0)
  const grown =
    face.region === undefined || port === undefined
      ? Ok(facingRegion(stock.length, stock.width, over))
      : own.andThen((r) => port.offset(r, -over))
  const area =
    clip === undefined || port === undefined
      ? grown
      : grown.andThen((r) => port.intersect(r, windowRegion(clip, 0)))
  return area.andThen((a) =>
    own.andThen((o) =>
      freeOf(ctx, o, face.depth, cutting.stepover, reach, windowRegion).map(
        (free): FacingCover => ({
          area: a,
          ...(free === undefined ? {} : { free }),
          ...patternOf(pattern, floor.params, o, turn, direction),
        }),
      ),
    ),
  )
}

/** The pattern's own part, in the face frame; `own`: the face. */
function patternOf(
  pattern: CoverPattern,
  p: PassOfType<'floor'>['params'],
  own: Region,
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
      return { pattern, face: own, morph: p.morph ?? COVER_MORPH, ...cw }
  }
}

/** Where the tool may be at the face's Z: over the face and beside the stock, off the rest. */
function freeOf(
  ctx: RequestContext,
  own: Region,
  depth: number,
  stepover: number,
  reach: FacingWindow | undefined,
  windowRegion: (w: FacingWindow, r: number) => Region,
): AppResult<Region | undefined> {
  const { stock, region2d: port, wcs, input, tool } = ctx
  if (port === undefined || reach === undefined) return Ok(undefined)
  const R = tool.diameter / 2
  const far = facingRegion(stock.length, stock.width, 3 * (R + BESIDE_MARGIN) + stepover)
  const less = (r: AppResult<Region>, take: AppResult<Region>): AppResult<Region> =>
    r.andThen((a) => take.andThen((b) => (b.pieces.length === 0 ? Ok(a) : port.difference(a, b))))
  const grow = (r: Region, by: number): AppResult<Region> =>
    r.pieces.length === 0 ? Ok(r) : port.offset(r, -by)
  // the stock's material beside the face
  const beside = less(
    Ok(facingRegion(stock.length, stock.width, 0)),
    port.offset(own, -coverReach(stepover, tool.diameter)),
  ).andThen((r) => grow(r, R + ROOM))
  const zones =
    input.keepOut === undefined
      ? Ok<Region>({ pieces: [] })
      : keepOutZones(port, input.keepOut.zones, input.keepOut.margin, -depth, wcs).andThen((r) =>
          grow(r, R + ROOM),
        )
  return less(less(port.intersect(far, windowRegion(reach, 0)), beside), zones)
}
