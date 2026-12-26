/**
 * A spot (DF1294): a drilling with the bottom `spot`, the cone a V-bit cuts by plunging on a hole's
 * centre. The design holds its diameter at the surface and the cone's angle; the geometry reads it
 * as a drill point at depth 0. Here: the sizes, and which tools cut it (Design's tool choice, the
 * plan's checks and the generator read the same rule).
 * Doc: docs/modes/design.md#spot-df1294
 */
import { CHAMFER_ANGLE_TOLERANCE, type OperationGeometry } from '../geometry/model'
import type { DfmTool } from '../geometry/dfm'
import { wallHit, wallsOf, type ChamferRecess, type HalfWidth } from '../geometry/chamfer-recess'
import { chamferWalls, recessOf } from '../geometry/chamfer-walls'
import type { StockSize } from '../geometry/face'
import type { ToolUnfit } from '../geometry/tool-fit'

type DrillingGeometry = Extract<OperationGeometry, { kind: 'drilling' }>
type SpotGeometry = DrillingGeometry & {
  readonly bottom: Extract<DrillingGeometry['bottom'], { kind: 'drillPoint' }>
}

/** The angle (°) a spot takes without a V-bit to follow. */
export const SPOT_ANGLE = 90

/** Sizes compare within this (mm), as every fit rule. */
const TOL = 0.01
const mm = (v: number): number => +v.toFixed(3)
const tanHalf = (angle: number): number => Math.tan((angle * Math.PI) / 360)

/** The diameter at the surface with the tip `depth` below it (mm; `angle` included, °). */
export const spotDiameter = (depth: number, angle: number, tipDiameter = 0): number =>
  tipDiameter + 2 * depth * tanHalf(angle)

/** How deep the tip goes for a diameter at the surface (mm; ≤ 0: the flat tip is as wide). */
export const spotDepth = (diameter: number, angle: number, tipDiameter = 0): number =>
  (diameter - tipDiameter) / 2 / tanHalf(angle)

/** Whether an operation's geometry is a spot: only its full diameter lies at the surface itself. */
export const isSpot = (g: OperationGeometry): g is SpotGeometry =>
  g.kind === 'drilling' && g.bottom.kind === 'drillPoint' && g.bottom.depth === 0

export interface SpotSize {
  readonly diameter: number
  /** The cone's included angle (°). */
  readonly angle: number
  /** The surface's depth below the stock's face (mm), for the reach. */
  readonly below?: number
}

export const SPOT_NEEDS_V_BIT: ToolUnfit = {
  rule: 'type',
  detail: 'a spot needs a V-bit',
  values: { needs: 'spotVBit' },
}

/** The first rule that keeps `tool` from cutting the spot; undefined when it fits. */
export function spotFit(tool: DfmTool, spot: SpotSize): ToolUnfit | undefined {
  if (tool.type !== 'chamferMill') return SPOT_NEEDS_V_BIT
  const angle = tool.angle ?? spot.angle
  if (Math.abs(angle - spot.angle) > CHAMFER_ANGLE_TOLERANCE)
    return {
      rule: 'angle',
      detail: `the V-bit's angle ${mm(angle)}° ≠ the spot's ${mm(spot.angle)}°`,
      values: { toolAngle: angle, angle: spot.angle, spot: 'spot' },
    }
  const { diameter } = spot
  if (diameter > tool.diameter + TOL)
    return {
      rule: 'diameter',
      detail: `the spot Ø${mm(diameter)} is wider than the V-bit's cutting Ø${mm(tool.diameter)}: use a wider V-bit or a smaller spot`,
      need: { relation: 'atLeast', value: diameter },
      values: { spotDiameter: diameter, toolDiameter: tool.diameter },
    }
  const tip = tool.tipDiameter ?? 0
  if (diameter <= tip + TOL)
    return {
      rule: 'tip',
      detail: `the spot Ø${mm(diameter)} is no wider than the V-bit's flat tip Ø${mm(tip)}: use a more pointed V-bit or a larger spot`,
      values: { spotDiameter: diameter, tipDiameter: tip },
    }
  const depth = spotDepth(diameter, angle, tip)
  if (tool.fluteLength !== undefined && depth > tool.fluteLength + TOL)
    return {
      rule: 'flutes',
      detail: `the spot is ${mm(depth)} mm deep, the V-bit's flutes are ${mm(tool.fluteLength)} mm long`,
      values: { fluteLength: tool.fluteLength, depth, margin: 0 },
    }
  const down = (spot.below ?? 0) + depth
  if (tool.reach !== undefined && down > tool.reach + TOL)
    return {
      rule: 'reach',
      detail: `reaches ${mm(tool.reach)} mm, the spot is ${mm(down)} mm deep`,
      values: { reach: tool.reach, depth: down },
    }
  return undefined
}

/** What a V-bit is told on a hole it cannot make: what does work. */
export const V_BIT_ON_HOLE: ToolUnfit = {
  rule: 'type',
  detail:
    'a V-bit cuts neither a full-diameter hole nor a flat bottom: use a drill or a flat end mill, or make it a spot',
  values: { needs: 'drillOrSpot' },
}

/** The fit of a tool on a drilling where a V-bit is at stake; `null`: the geometry's rules decide. */
export function drillingSpotFit(tool: DfmTool, g: OperationGeometry): ToolUnfit | undefined | null {
  if (isSpot(g))
    return spotFit(tool, {
      diameter: g.diameter,
      angle: g.bottom.pointAngle,
      below: Math.max(0, -g.onZ),
    })
  return g.kind === 'drilling' && tool.type === 'chamferMill' ? V_BIT_ON_HOLE : null
}

/** A V-bit's radius (mm) `h` above its tip: the cone, then the body. */
const vBitHalfWidth =
  (tool: DfmTool, angle: number): HalfWidth =>
  (h) =>
    Math.min(tool.diameter / 2, (tool.tipDiameter ?? 0) / 2 + h * tanHalf(tool.angle ?? angle))

/**
 * The walls of earlier cuts around a spot on a lower floor, as a chamfer of the same cone has them;
 * undefined without any. `built`: the operations before it; `cut`: those of them a plan makes before
 * it. Doc: docs/modes/hole-slots-and-round-corners.md#the-walls-around-a-chamfer-df679
 */
export function spotWalls(
  g: OperationGeometry,
  built: readonly OperationGeometry[],
  stock: StockSize,
  cut?: (id: string) => boolean,
): ChamferRecess | undefined {
  if (!isSpot(g)) return undefined
  const { bottom, diameter, kind: _, throughDepth: _t, ...rest } = g
  return recessOf(
    chamferWalls(
      {
        ...rest,
        kind: 'chamfer',
        edgeOf: g.id,
        edgeDiameter: diameter,
        diameter,
        angle: bottom.pointAngle,
      },
      built,
      stock,
      cut,
    ),
    {},
  )
}

/** The wall around a spot that a V-bit's cone or body runs into; undefined when it passes all. */
export function spotWallUnfit(
  tool: DfmTool,
  spot: SpotSize,
  walls: ChamferRecess | undefined,
): ToolUnfit | undefined {
  if (walls === undefined || tool.type !== 'chamferMill') return undefined
  const { diameter } = spot
  const angle = tool.angle ?? spot.angle
  const hit = wallHit(
    wallsOf(walls),
    [{ offset: diameter / 2, depth: spotDepth(diameter, angle, tool.tipDiameter ?? 0) }],
    vBitHalfWidth(tool, angle),
    0,
  )
  if (hit === undefined) return undefined
  // from the axis: the tool's radius, and what is free there
  const free = hit.clearance + diameter / 2
  return {
    rule: 'recess',
    detail: `the V-bit is ${mm(hit.reach + diameter / 2)} mm wide from its axis where the wall is ${mm(free)} mm away: use a narrower V-bit, or cut the spot before the wall's pocket`,
    values: { coneReach: hit.reach + diameter / 2, clearance: free, spot: 'spot' },
  }
}

/** `spotWallUnfit` of a spot among the design's operations: `built`, those before it. */
export const spotAtWall = (
  g: OperationGeometry,
  tool: DfmTool,
  built: readonly OperationGeometry[],
  stock: StockSize,
): ToolUnfit | undefined =>
  isSpot(g)
    ? spotWallUnfit(
        tool,
        { diameter: g.diameter, angle: g.bottom.pointAngle },
        spotWalls(g, built, stock),
      )
    : undefined
