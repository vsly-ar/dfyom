/**
 * Fit: whether a tool can make an operation, the design's tool requirement (the plan's check
 * table without stepdown and machine). Pure, on the resolved float64 mm of `OperationGeometry`
 * in the operation's face frame; used by the design tool field (auto choice, candidates,
 * `dfm.toolUnfit`); the plan's tool resolution uses the plan checks (plan-v0.2.md § E4).
 * General shapes (v0.3 K4) read their width and inside corners from a `ShapeMeasure`
 * (shape-measure.ts); without one their size rules are skipped.
 * Doc: docs/modes/design-v0.2.md#fit-when-a-tool-can-make-the-operation,
 * docs/modes/design-v0.3.md#dfm-checks-for-shapes
 */
import type { DfmTool } from './dfm'
import {
  CHAMFER_ANGLE_TOLERANCE,
  chamferDepth,
  isLoopChamfer,
  isWallChamfer,
  loopChamferDepth,
  coneSlant,
  EPSILON,
  type OperationGeometry,
  type StockGeometry,
  removesMaterial,
} from './model'
import { regionArea, type Region } from './2d/model'
import { inradius } from './operations'
import { lineMaxDepth, straightWalled } from './line'
import { wallChamferDepth, type ChamferWall } from './wall-chamfer'
import {
  contourHit,
  plungeHit,
  recessDrop,
  recessShift,
  tipWithin,
  roundBevel,
  type ChamferRecess,
  type WallHit,
} from './chamfer-recess'
import { filletHit } from './fillet-tool'
import { rectangleCorners, rectangleWallCorner, type FaceRect } from './open-sides'
import { FIT_SLACK, smallestWallCorner, type ShapeMeasure } from './shape-measure'
import type { FaceWaste } from './waste'

/** `m` without its sharp corners. */
const withoutSharp = (m: ShapeMeasure): ShapeMeasure => ({
  ...m,
  corners: m.corners.filter((c) => c.radius > EPSILON),
})

/** Sizes compare within this (mm), as the DFM tool rules (`TOOL_MATCH_TOLERANCE` in dfm.ts). */
const TOL = 0.01

/**
 * Whether a flat end mill of diameter `tool` bores a hole of diameter `hole` by a helix (mm): over
 * half of it, under all of it. At exactly half the edge only just meets the axis, so a core of no
 * width is left on paper and a needle in the cut (a mill is ground a little under its size).
 * The one rule of Design, its DFM and the plan checks.
 * Doc: docs/modes/design-v0.2.md#the-end-mill-that-bores-a-hole-df1613
 */
export const boresHole = (tool: number, hole: number): boolean =>
  tool > hole / 2 + EPSILON && tool < hole - TOL

/** The failed row of the fit table (`params.rule` of `dfm.toolUnfit`). */
export type FitRule =
  | 'type'
  | 'width'
  | 'cornerRadius'
  | 'floorRadius'
  | 'diameter'
  | 'reach'
  // the flutes do not cut the wall's depth and the shank is not narrower (hardening DF89)
  | 'flutes'
  // a pattern's roughing tool over ROUGHING_SHARE of the widest cell's width (DF108)
  | 'roughingWidth'
  // a text's letters: the tool reaches too little of their strokes (docs/modes/text.md#checks-dfm)
  | 'letters'
  // chamfer (design-v0.4.md § Chamfer operation, Fit)
  | 'angle'
  // DF147 SL4: a one-sided chamfer's cone reaches past its slot's other wall
  | 'otherWall'
  | 'tip'
  | 'slant'
  // a chamfer cut in levels (DF142): the shank is wider than the cone, or the edge leaves a core
  | 'shank'
  | 'bore'
  // DF429: the cone above the chamfer's rim reaches the wall of the recess it stands in
  | 'recess'
  // DF678: the chamfer is deeper than the board it goes through
  | 'through'
  // EB6: a corner rounding end mill's radius differs from the fillet's
  | 'radius'

export interface ToolUnfit {
  readonly rule: FitRule
  /** Why, without the tool's name: "cornerRadius 2 mm < tool radius 3 mm". */
  readonly detail: string
  /** What the operation would need (mm): `{ relation, value }` for size rules. */
  readonly need?: { readonly relation: 'atLeast' | 'atMost'; readonly value: number }
  /**
   * The rule's values for messages (lengths in mm), merged into `dfm.toolUnfit`'s params so the
   * UI can word them in the project units (F5): `cornerRadius` + `toolRadius`, `toolDiameter` +
   * `size` + `feature` (`pocket` | `slot`), `floorRadius` + `toolCornerRadius`, `holeDiameter`
   * (+ `toolDiameter` for a drill, `boring: true` for an end mill), `reach` + `depth`, `needs`;
   * flutes (DF89): `fluteLength` + `depth` + `margin` (+ `shankDiameter` when known); chamfers (v0.4):
   * `toolAngle` + `angle`, `tipDiameter` + `edgeDiameter`, `cuttingEdge` + `slant`,
   * `coneReach` + `clearance` (DF429); letters: `share`, the part of their area left uncut.
   */
  readonly values: Readonly<Record<string, number | string | boolean>>
}

/**
 * The flutes must cut a wall this much deeper than the operation (mm; hardening DF89): the flute
 * run-out at the end of the cutting length cuts poorly, and a library LCF is often rounded.
 */
export const FLUTE_MARGIN = 0.5

/**
 * Whether the tool's shank clears the wall it cuts (DF89, the plan's `shankRub` rule, plan-v0.1.md
 * § Pocket deeper than the flutes): its shank is narrower than its cutting Ø by more than the
 * 0.01 mm fit tolerance (a reduced shank or a neck). An unknown shank does not.
 */
export const shankClears = (tool: DfmTool): boolean =>
  tool.shankDiameter !== undefined && tool.shankDiameter < tool.diameter - TOL

/**
 * The flute rule of a wall-following cut (pocket, profile, hole; hardening DF89): `depth` (mm,
 * from the stock face) ≤ the flute length − `FLUTE_MARGIN`, unless the shank clears the wall
 * (`shankClears`: then the stickout alone limits the depth). A tool without a flute length
 * (a generalized one) passes.
 */
export function flutesFit(tool: DfmTool, depth: number): ToolUnfit | undefined {
  if (tool.fluteLength === undefined || shankClears(tool)) return undefined
  const cuts = tool.fluteLength - FLUTE_MARGIN
  if (cuts + EPSILON >= depth) return undefined
  const shank =
    tool.shankDiameter === undefined
      ? 'shank Ø unknown'
      : `shank Ø${mm(tool.shankDiameter)} not narrower than the cutter`
  return {
    rule: 'flutes',
    detail:
      `flute length ${mm(tool.fluteLength)} (${shank}) cuts walls ${mm(cuts)} deep, ` +
      `the operation is ${mm(depth)} deep`,
    values: {
      fluteLength: tool.fluteLength,
      depth,
      margin: FLUTE_MARGIN,
      ...(tool.shankDiameter !== undefined && { shankDiameter: tool.shankDiameter }),
    },
  }
}

/** The plan's default `breakthrough` (plan-v0.1.md § Strategy defaults): 0.5 mm / 0.02″. */
export const DEFAULT_BREAKTHROUGH = { metric: 0.5, inch: 0.508 } as const

const mm = (v: number): string => `${Number(v.toFixed(3))} mm`

type Cutting = Exclude<OperationGeometry, { kind: 'facing' | 'mark' | 'surfaceFinish' }>

/**
 * Depth from the stock's outer face of the operation's direction to its deepest point, and the
 * parameter it is measured at: pocket and flat/point hole to the floor, a through hole by the
 * stock extent along the normal (`stock` is the local stock), a through profile or hole by its
 * `throughDepth` (material an earlier setup left, DF50, DF61; a through pocket's too) else that extent, a blind `on`
 * groove (v0.3) by its depth below the stock face it starts from.
 */
export function reachDepth(op: Cutting, stock: StockGeometry): [number, string] {
  // DF409: on an unfaced plane, the stock above the plane over the region comes first
  const [depth, param] = reachBelow(op, stock)
  return [depth + (op.plane?.above ?? 0), param]
}

function reachBelow(op: Cutting, stock: StockGeometry): [number, string] {
  if (op.kind === 'profile')
    return op.depth === undefined
      ? [op.throughDepth ?? op.plane?.through ?? stock.thickness, 'on']
      : [op.depth, 'depth']
  // a through pocket (patterns P4) as a through profile: its `throughDepth` when set
  if (op.kind === 'pocket') return [op.throughDepth ?? op.depth - op.onZ, 'depth']
  // the cone's bottom (the tool tip when contoured; a plunged tip goes deeper, `toolFit`)
  if (op.kind === 'chamfer')
    return isWallChamfer(op)
      ? [wallChamferDepth(op) - op.onZ, 'width']
      : isLoopChamfer(op)
        ? [loopChamferDepth(op) - op.onZ, 'width']
        : [chamferDepth(op) - op.onZ, 'diameter']
  // a Line (engraved-patterns.md E1): its deepest point below the stock face
  if (op.kind === 'line') return [lineMaxDepth(op) - op.onZ, 'depth']
  return op.bottom.kind === 'through'
    ? [op.throughDepth ?? op.plane?.through ?? stock.thickness, 'on']
    : [op.bottom.depth - op.onZ, 'depth']
}

/**
 * DF108: a pattern's roughing tool is at most this share of the widest cell's narrowest width, so
 * it clears the cells' middles (a Ø 6 mm in a 10 mm hexagon) rather than a centre line.
 * Doc: docs/modes/patterns.md#roughing-df108
 */
export const ROUGHING_SHARE = 0.6

/**
 * DF180: a hex recess's main tool share of the cut across flats (hex-recess.md HX-E): bigger than
 * a pocket's, since the rest is only the six corners (a 1/4" in an M5 nut's 8.4 mm).
 */
export const HEX_ROUGHING_SHARE = 0.8

/** A tool that leaves more of a text's letters uncut than this does not fit them. */
export const LETTERS_REST_SHARE = 0.1

/** The share of the letters' area a tool of radius `r` leaves uncut away from corners. */
function lettersRest(region: Region, m: ShapeMeasure, r: number): number {
  const rest = m.rest(r - FIT_SLACK).reduce((sum, p) => sum + p.area, 0)
  return rest / regionArea(region)
}

const endMill = (t: DfmTool) => t.type === 'flatEndMill' || t.type === 'bullNoseEndMill'

/**
 * The first failed fit rule of `tool` for `op`, or undefined when it fits. `reach` and `flutes`
 * are checked only for a tool with lengths (a specific tool); a generalized tool has none and
 * passes. `flutes` (DF89) applies to the wall-following cuts: pocket, profile and hole.
 * `measure` holds a general shape's width and inside corners (`shapeMeasure`). With `waste` (the
 * face's offcut and frame, D4: docs/modes/design-llm-first.md#dfm-in-waste) corners whose leftover
 * lies wholly in waste do not count for the `cornerRadius` rule. `sides` (DF911) is the rectangle
 * whose sides a pocket's corners open on: the part frame when it opens into the waste
 * (design/open-faces.ts); absent = the stock face (`stock`).
 */
export function toolFit(
  tool: DfmTool,
  op: OperationGeometry,
  stock: StockGeometry,
  unitSystem: 'metric' | 'inch',
  measure?: ShapeMeasure,
  waste?: FaceWaste,
  sides?: FaceRect,
): ToolUnfit | undefined {
  // DF234 LZ7, DF1359: a mark and a surface finish have no tool in Design
  if (!removesMaterial(op)) return undefined
  const dc = tool.diameter
  const onPart = (p: readonly [number, number]): boolean => !(waste?.covers(p, dc / 2) ?? false)
  // DF911: a pocket's corners open on the part frame's sides (the waste past them)
  const open: FaceRect = op.kind === 'pocket' ? (sides ?? stock) : stock
  const corner = (cornerRadius: number): ToolUnfit | undefined =>
    dc / 2 <= cornerRadius + TOL
      ? undefined
      : {
          rule: 'cornerRadius',
          detail: `cornerRadius ${mm(cornerRadius)} < tool radius ${mm(dc / 2)}`,
          need: { relation: 'atLeast', value: dc / 2 },
          values: { cornerRadius, toolRadius: dc / 2 },
        }
  const wider = (size: number, what: string, feature: string): ToolUnfit | undefined =>
    dc <= size + TOL
      ? undefined
      : {
          rule: 'width',
          detail: `Ø${mm(dc)} is wider than the ${what} (${mm(size)})`,
          need: { relation: 'atLeast', value: dc },
          values: { toolDiameter: dc, size, feature },
        }
  // a shape's smallest inside corner of the cut (0: sharp); none (Infinity) fits every tool;
  // corners whose leftover lies beyond the stock do not count (DF53)
  const shapeCorner = (m: ShapeMeasure): ToolUnfit | undefined => {
    if (!('shape' in op)) return undefined
    // with corner reliefs a sharp corner left out keeps the tool's radius, as the user chose: it
    // only warns (docs/modes/corner-reliefs.md#checks-dfm)
    const of = 'relief' in op && op.relief !== undefined ? withoutSharp(m) : m
    const r = smallestWallCorner(of, op.shape.center, open, dc / 2, waste)
    return Number.isFinite(r) ? corner(r) : undefined
  }
  // a text's letters keep the tool's radius in their corners; the strokes must take the tool
  const letters = (region: Region, m: ShapeMeasure): ToolUnfit | undefined => {
    const share = lettersRest(region, m, dc / 2)
    if (share <= LETTERS_REST_SHARE) return undefined
    return {
      rule: 'letters',
      detail: `Ø${mm(dc)} leaves ${Math.round(share * 100)} % of the letters uncut`,
      values: { toolDiameter: dc, share },
    }
  }
  let unfit: ToolUnfit | undefined
  switch (op.kind) {
    case 'facing':
      return tool.type === 'flatEndMill'
        ? undefined
        : {
            rule: 'type',
            detail: 'a facing needs a flat end mill',
            values: { needs: 'flatEndMill' },
          }
    case 'pocket': {
      if (!endMill(tool))
        return {
          rule: 'type',
          detail: 'a pocket needs a flat or bull-nose end mill',
          values: { needs: 'endMill' },
        }
      const c = op.shape.contour
      // DF108: a roughing pocket's tool fits some cell and is at most ROUGHING_SHARE of the widest
      // cell's narrowest width (a tool that only just fits clears a centre line); no corner rule
      // (DF122: any roughing pocket, the region's narrowest width)
      // (DF180: a hex recess's main tool up to its own share)
      const share = op.roughingShare ?? ROUGHING_SHARE
      if (op.roughing === true && measure !== undefined)
        unfit = !measure.fits(dc / 2 - FIT_SLACK)
          ? wider(Math.min(measure.narrowest(), dc - 2 * TOL), 'pocket at its narrowest', 'pocket')
          : dc <= share * measure.narrowest() + TOL
            ? undefined
            : {
                rule: 'roughingWidth',
                detail: `Ø${mm(dc)} is over ${share} × the widest cell (${mm(measure.narrowest())}): it would clear little`,
                need: { relation: 'atMost', value: share * measure.narrowest() },
                values: { toolDiameter: dc, size: measure.narrowest(), share },
              }
      // DF122: a rectangle or circle roughing pocket: its width, at most ROUGHING_SHARE of it
      else if (op.roughing === true && (c.kind === 'rectangle' || c.kind === 'circle'))
        unfit =
          wider(2 * inradius(c), 'pocket at its narrowest', 'pocket') ??
          (dc <= ROUGHING_SHARE * 2 * inradius(c) + TOL
            ? undefined
            : {
                rule: 'roughingWidth',
                detail: `Ø${mm(dc)} is over ${ROUGHING_SHARE} × the pocket's width (${mm(2 * inradius(c))}): it would clear little`,
                need: { relation: 'atMost', value: ROUGHING_SHARE * 2 * inradius(c) },
                values: { toolDiameter: dc, size: 2 * inradius(c), share: ROUGHING_SHARE },
              })
      // general shapes: the region's width (eroded by the tool radius it is empty) and the
      // smallest inside corner, from the 2D layer
      else
        unfit =
          measure !== undefined
            ? measure.fits(dc / 2 - FIT_SLACK)
              ? op.cells === true
                ? undefined
                : op.letters === true && c.kind === 'region'
                  ? letters(c.region, measure)
                  : shapeCorner(measure)
              : wider(
                  Math.min(measure.narrowest(), dc - 2 * TOL),
                  'pocket at its narrowest',
                  'pocket',
                )
            : c.kind === 'rectangle' || c.kind === 'circle'
              ? (wider(2 * inradius(c), 'pocket at its narrowest', 'pocket') ??
                // a corner on or beyond the stock edge is open (DF61 follow-up)
                (c.kind === 'rectangle' && rectangleWallCorner(op.shape.center, c, open, onPart)
                  ? corner(c.cornerRadius)
                  : undefined))
              : undefined
      if (unfit !== undefined) return unfit
      const f = op.floorRadius
      const re = tool.type === 'bullNoseEndMill' ? (tool.cornerRadius ?? 0) : 0
      if (Math.abs(re - f) > TOL)
        return {
          rule: 'floorRadius',
          values: { floorRadius: f, toolCornerRadius: re },
          detail:
            f > EPSILON
              ? `floorRadius ${mm(f)} needs a bull nose with corner radius ${mm(f)}`
              : `its corner radius ${mm(re)} leaves a floor fillet; floorRadius is 0`,
        }
      break
    }
    case 'drilling': {
      const d = op.diameter
      const bottom = op.bottom.kind
      if (tool.type === 'drill') {
        if (bottom === 'flat')
          return {
            rule: 'type',
            detail: 'a drill cannot make a flat bottom',
            values: { needs: 'notDrill' },
          }
        if (Math.abs(dc - d) > TOL)
          return {
            rule: 'diameter',
            detail: `drill Ø${mm(dc)} ≠ hole Ø${mm(d)}`,
            values: { holeDiameter: d, toolDiameter: dc },
          }
      } else if (tool.type === 'flatEndMill') {
        if (bottom === 'drillPoint')
          return {
            rule: 'type',
            detail: 'an end mill cannot make a drill point',
            values: { needs: 'drill' },
          }
        if (!boresHole(dc, d))
          return {
            rule: 'diameter',
            values: { holeDiameter: d, toolDiameter: dc, boring: true },
            detail: `helical boring of Ø${mm(d)} needs a flat end mill over Ø${mm(d / 2)} and under Ø${mm(d)}`,
          }
      } else
        return {
          rule: 'type',
          detail: 'a hole needs a drill or a flat end mill',
          values: { needs: 'drillOrFlat' },
        }
      break
    }
    case 'profile':
      if (tool.type !== 'flatEndMill')
        return {
          rule: 'type',
          detail:
            op.line === true
              ? 'a through Line needs a flat end mill'
              : 'a profile needs a flat end mill',
          values: { needs: 'flatEndMill' },
        }
      unfit =
        // DF1198 LC4: a tabbed Line's slot is the tool's width
        (op.line === true ? undefined : wider(op.slotWidth, 'slot', 'slot')) ??
        // DF122 R4: a roughing profile enters the slot or opening; no corner rule (its owner's)
        (op.roughing === true
          ? op.side !== 'inside'
            ? undefined
            : measure !== undefined
              ? measure.fits(dc / 2 - FIT_SLACK)
                ? undefined
                : wider(
                    Math.min(measure.narrowest(), dc - 2 * TOL),
                    'opening at its narrowest',
                    'opening',
                  )
              : op.shape.contour.kind === 'rectangle' || op.shape.contour.kind === 'circle'
                ? wider(2 * inradius(op.shape.contour), 'opening at its narrowest', 'opening')
                : undefined
          : measure !== undefined
            ? shapeCorner(measure)
            : op.side === 'inside' &&
                op.shape.contour.kind === 'rectangle' &&
                rectangleCorners(op.shape.center, op.shape.contour).some(onPart)
              ? corner(op.shape.contour.cornerRadius)
              : undefined)
      if (unfit !== undefined) return unfit
      break
    case 'chamfer': {
      unfit = chamferFit(tool, op) ?? (isWallChamfer(op) ? wallFit(tool, op) : undefined)
      // EB6: a fillet's ball fits the air beside an inside edge (a circle's or rectangle's)
      if (
        unfit === undefined &&
        isLoopChamfer(op) &&
        op.radius !== undefined &&
        tool.type === 'ballEndMill' &&
        op.edge.side === 'inside' &&
        (op.edge.shape.contour.kind === 'circle' || op.edge.shape.contour.kind === 'rectangle')
      )
        unfit = wider(2 * inradius(op.edge.shape.contour), 'opening at its narrowest', 'opening')
      if (unfit !== undefined || tool.reach === undefined) return unfit
      // plunged (DC covers the chamfer): the tip ends where the tool cone has the chamfer's Ø
      const tip = tool.tipDiameter ?? 0
      const depth =
        !isLoopChamfer(op) &&
        !isWallChamfer(op) &&
        tool.diameter + TOL >= op.diameter &&
        tipWithin(op, chamferDepth({ ...op, edgeDiameter: tip }))
          ? chamferDepth({ ...op, edgeDiameter: tip }) - op.onZ
          : reachDepth(op, stock)[0] +
            // EB6: a ball's tip ends its radius below the round's foot
            (isLoopChamfer(op) && op.radius !== undefined && tool.type === 'ballEndMill'
              ? tool.diameter / 2
              : 0) +
            contourDrop(tool, op)
      return tool.reach + EPSILON >= depth
        ? undefined
        : {
            rule: 'reach',
            detail: `reaches ${mm(tool.reach)}, the operation is ${mm(depth)} deep`,
            values: { reach: tool.reach, depth },
          }
    }
    case 'line': {
      // DF147 SL3: a through Line is a slot as wide as a flat end mill
      if (straightWalled(op) && tool.type !== 'flatEndMill')
        return {
          rule: 'type',
          detail:
            op.through === true
              ? 'a through Line needs a flat end mill'
              : op.cut === true
                ? 'a cut Line needs a flat end mill (straight walls)'
                : 'a Line with a one-sided chamfer needs a flat end mill (straight walls)',
          values: { needs: op.cut === true ? 'lineCutTool' : 'flatEndMill' },
        }
      // DF185: a layer joint's groove takes only a V-bit of its angle (layer-joints.md LJ-F)
      if (op.vAngle !== undefined) {
        if (tool.type !== 'chamferMill' || tool.angle === undefined)
          return {
            rule: 'type',
            detail: `a layer joint's groove needs a ${op.vAngle}° V-bit`,
            values: { needs: 'chamferMill', angle: op.vAngle },
          }
        if (Math.abs(tool.angle - op.vAngle) > CHAMFER_ANGLE_TOLERANCE)
          return {
            rule: 'angle',
            detail: `tool angle ${tool.angle}° ≠ groove angle ${op.vAngle}°`,
            values: { toolAngle: tool.angle, angle: op.vAngle },
          }
      }
      // a V-bit (chamfer mill with an angle), a tapered ball (tapered-ball-nose.md), a ball or a
      // flat end mill (engraved-patterns.md § Tools); its cutting length is the DFM's `lineTooDeep`, the reach here
      const ok =
        (tool.type === 'chamferMill' && tool.angle !== undefined) ||
        tool.type === 'taperedBallEndMill' ||
        tool.type === 'ballEndMill' ||
        tool.type === 'flatEndMill'
      if (!ok)
        return {
          rule: 'type',
          detail: 'a Line needs a V-bit (chamfer mill), a tapered ball, a ball or a flat end mill',
          values: { needs: 'lineTool' },
        }
      if (tool.reach === undefined) return undefined
      const depth = reachDepth(op, stock)[0]
      return tool.reach + EPSILON >= depth
        ? undefined
        : {
            rule: 'reach',
            detail: `reaches ${mm(tool.reach)}, the operation is ${mm(depth)} deep`,
            values: { reach: tool.reach, depth },
          }
    }
  }
  if (tool.reach === undefined && tool.fluteLength === undefined) return undefined
  const depth = wallDepth(op, stock, unitSystem)
  if (tool.reach !== undefined && tool.reach + EPSILON < depth)
    return {
      rule: 'reach',
      detail: `reaches ${mm(tool.reach)}, the operation is ${mm(depth)} deep`,
      values: { reach: tool.reach, depth },
    }
  return flutesFit(tool, depth)
}

/**
 * The depth a pocket, profile or hole cuts below the stock face of its direction (mm): its
 * `reachDepth`, a through profile with the plan's default breakthrough.
 */
export function wallDepth(
  op: Exclude<Cutting, { kind: 'chamfer' }>,
  stock: StockGeometry,
  unitSystem: 'metric' | 'inch',
): number {
  const [base] = reachDepth(op, stock)
  // a through profile (or a pattern's through pocket, P4) breaks through the far face; a blind
  // groove stops at its depth
  const through =
    (op.kind === 'profile' && op.depth === undefined) ||
    (op.kind === 'pocket' && op.through === true)
  return through ? base + DEFAULT_BREAKTHROUGH[unitSystem] : base
}

/**
 * A chamfer as the fit rule sees it (mm, degrees): a circular one by its edge Ø, chamfer Ø and
 * angle; one along a general edge (edge-chamfers.md E1) by its width and angle.
 */
export type ChamferFitInput =
  | {
      readonly edgeDiameter: number
      readonly diameter: number
      /** Included angle, degrees. */
      readonly angle: number
      /** Stepped (F7): cut in terraces by a flat end mill. */
      readonly stepdown?: number
      /** DF142: the edge leaves material inside it (an inside circle profile): no levels. */
      readonly edgeCore?: boolean
      /** DF429: the recess whose floor the chamfer stands on. */
      readonly recess?: ChamferRecess
      /** DF678: how deep the tip may go in a through hole. */
      readonly tipLimit?: number
      readonly width?: never
      readonly radius?: never
    }
  | {
      readonly width: number
      readonly angle: number
      /** EB6: a fillet (round-over) of this radius; width = radius, angle 90°. */
      readonly radius?: number
      readonly recess?: ChamferRecess
      /** DF678: how deep the tip may go in a through hole. */
      readonly tipLimit?: number
      /** A groove's bevel (`WallChamferGeometry`, or said by the plan): walls refuse a tool. */
      readonly wall?: unknown
      readonly edgeDiameter?: never
      readonly stepdown?: never
    }

export { CHAMFER_ANGLE_TOLERANCE, coneSlant }

/**
 * DF147 SL4: a one-sided chamfer's tool stays within its slot: the cone at the wall (its tip's
 * edge on the wall, the axis tip/2 into the slot), at the bevel's depth, reaches no farther than
 * the slot's other wall at the face (rule `otherWall`). Doc:
 * docs/modes/engraved-patterns.md#one-sided-chamfer-along-a-line
 */
export function wallFit(
  tool: Pick<DfmTool, 'diameter' | 'tipDiameter' | 'angle'>,
  op: { readonly width: number; readonly angle: number; readonly wall: ChamferWall },
): ToolUnfit | undefined {
  const tip = tool.tipDiameter ?? 0
  const t = Math.tan((((tool.angle ?? op.angle) / 2) * Math.PI) / 180)
  const reach = Math.min(tool.diameter / 2, tip / 2 + wallChamferDepth(op) * t)
  const slot = 2 * op.wall.halfWidth
  return tip / 2 + reach <= slot + TOL
    ? undefined
    : {
        rule: 'otherWall',
        detail: `the cone (${mm(tip / 2 + reach)} from the wall) reaches past the ${mm(slot)} slot's other wall`,
        values: { slot, reach: tip / 2 + reach },
      }
}

/** EB6: a corner rounding end mill's radius matches a fillet's within this (mm). */
export const ROUND_RADIUS_FIT = 0.02

/**
 * EB6: the fit row of a fillet (proposal-edge-finishes.md § Toolpaths and tools): a corner
 * rounding end mill whose radius (`cornerRadius`) is the fillet's within 0.02 mm (one ring), or a
 * ball end mill (constant-Z rings, any radius). Whether the pilot or the ball fits the air beside
 * the edge is the finding's business (`dfm.filletIncomplete`), as a chamfer mill's tip; reach by
 * `toolFit`.
 */
export function filletFit(tool: DfmTool, radius: number): ToolUnfit | undefined {
  if (tool.type === 'ballEndMill') return undefined
  if (tool.type !== 'cornerRoundingMill')
    return {
      rule: 'type',
      detail: 'a fillet needs a corner rounding end mill or a ball end mill',
      values: { needs: 'filletTool' },
    }
  const r = tool.cornerRadius ?? 0
  return Math.abs(r - radius) <= ROUND_RADIUS_FIT + 1e-9
    ? undefined
    : {
        rule: 'radius',
        detail: `tool radius ${mm(r)} ≠ fillet radius ${mm(radius)}`,
        values: { toolRadius: r, radius },
      }
}

const recessUnfit = (tool: DfmTool, hit: WallHit): ToolUnfit => ({
  rule: 'recess',
  detail:
    `the tool reaches ${mm(hit.reach)} beyond the chamfer's edge, the wall around it is only ` +
    `${mm(hit.clearance)} from it`,
  values: { toolDiameter: tool.diameter, coneReach: hit.reach, clearance: hit.clearance },
})

/**
 * The fit row of a circular chamfer (design-v0.4.md § Chamfer operation, Fit): a `chamferMill`
 * whose angle equals the chamfer's within 0.5°, whose tip is smaller than the edge Ø, and that
 * covers the chamfer Ø (plunged at the centre), has a cutting edge (its cone's slant from tip to
 * DC) at least the chamfer's slant height (one ring), or else cuts it in levels (DF142,
 * plan-v0.4.md § Chamfers wider than the cutting edge): its shank no wider than DC (rule
 * `shank`) and the edge's bore cleared (rule `bore`). A general edge (E4a) is cut in levels by
 * any cutting edge, with the same shank rule. With walls around it the cone must also clear
 * them (rule `recess`, DF429, DF679), in a through hole the tip stays in the board (rule `through`,
 * DF678): by the plan's `entry` when known, else by either one (`entryFit`). First
 * failed rule, or undefined. Reach is checked by `toolFit`, which knows the depth below the face.
 */
export function chamferFit(
  tool: DfmTool,
  c: ChamferFitInput,
  entry?: 'plunge' | 'contour',
): ToolUnfit | undefined {
  // DF1168: no wall or slope refuses a fillet's tool: the stretch it does not reach stays sharp
  if (c.radius !== undefined) return filletFit(tool, c.radius)
  if (c.edgeDiameter !== undefined && c.stepdown !== undefined) return steppedFit(tool, c)
  if (tool.type !== 'chamferMill' || tool.angle === undefined)
    return {
      rule: 'type',
      detail: 'a chamfer needs a chamfer mill',
      values: { needs: 'chamferMill' },
    }
  if (Math.abs(tool.angle - c.angle) > CHAMFER_ANGLE_TOLERANCE)
    return {
      rule: 'angle',
      detail: `tool angle ${tool.angle}° ≠ chamfer angle ${c.angle}°`,
      values: { toolAngle: tool.angle, angle: c.angle },
    }
  const tip = tool.tipDiameter ?? 0
  if (c.edgeDiameter === undefined) {
    // a general edge (edge-chamfers.md § Implementation (E4a)): any cutting edge, DC > dt (a
    // bevel wider than it is cut in levels); no tip rule (the air beside the edge is the
    // finding's business)
    const edge = coneSlant(tip, tool.diameter, tool.angle)
    const slant = coneSlant(0, 2 * c.width, c.angle)
    if (!(tool.diameter - tip > 2 * TOL))
      return {
        rule: 'slant',
        detail: `the tool has no cutting edge (tip Ø${mm(tip)}, DC ${mm(tool.diameter)})`,
        values: { cuttingEdge: edge, slant, toolDiameter: tool.diameter, width: c.width },
      }
    return (
      (edge + TOL >= slant ? undefined : shankFit(tool)) ??
      // RE7: no wall refuses a tool: the stretch of the edge it does not reach stays sharp
      entryFit(
        tool,
        c.wall === undefined || c.recess?.followed === true ? withoutWalls(c) : c,
        entry,
      )
    )
  }
  if (tip >= c.edgeDiameter - TOL)
    return {
      rule: 'tip',
      detail: `tip Ø${mm(tip)} is not smaller than the edge Ø${mm(c.edgeDiameter)}`,
      need: { relation: 'atLeast', value: tip },
      values: { tipDiameter: tip, edgeDiameter: c.edgeDiameter },
    }
  // DF1168: nor along a round mouth's real edges
  const walled = c.recess?.followed === true ? withoutWalls(c) : c
  if (chamferInOnePass(tool, c)) return entryFit(tool, walled, entry)
  // DF142: levels, the hole's air beside the cone (its bore cut first) and the shank in it
  if (c.edgeCore === true)
    return {
      rule: 'bore',
      detail:
        `the cutting edge ${mm(coneSlant(tip, tool.diameter, tool.angle))} is shorter than the ` +
        `slant ${mm(coneSlant(c.edgeDiameter, c.diameter, c.angle))} and the edge leaves its ` +
        'core, which the shank would enter in levels',
      values: { edgeDiameter: c.edgeDiameter, diameter: c.diameter },
    }
  return shankFit(tool) ?? entryFit(tool, walled, entry)
}

function withoutWalls<T extends { readonly recess?: ChamferRecess }>(c: T): Omit<T, 'recess'> {
  const { recess: _recess, ...rest } = c
  return rest
}

/** DF1168: whether a wall refuses `tool` a round chamfer's one circle (its cone, plunge or levels). */
export function wallsRefuse(
  tool: DfmTool,
  c: ChamferFitInput,
  entry?: 'plunge' | 'contour',
): boolean {
  if (c.recess === undefined) return false
  const { followed: _followed, ...recess } = c.recess
  return chamferFit(tool, { ...c, recess }, entry)?.rule === 'recess'
}

/**
 * RE7: whether `tool` cuts a bevel or fillet past every wall around it, so that a tool chosen for it
 * leaves nothing sharp. True for a stepped bevel and every other operation.
 */
export function clearsWalls(tool: DfmTool, op: OperationGeometry): boolean {
  if (op.kind !== 'chamfer') return true
  if (!isLoopChamfer(op)) return !wallsRefuse(tool, op)
  if (op.radius !== undefined) {
    const shape = tool.type === 'ballEndMill' ? 'ball' : 'rounding'
    return filletHit(op.recess, op.radius, { ...tool, shape }) === undefined
  }
  return tool.type !== 'chamferMill' || recessShift(op, tool) !== undefined
}

/**
 * Whether an entry keeps the tool where it may go. On a recess's floor the cone above the chamfer's
 * rim must not reach the recess wall (rule `recess`, DF429); contoured, the ring may move into the
 * hole for it (`recessShift`). In a through hole the tip keeps to `tipLimit` (DF678): a plunge
 * beyond it is judged as the contour that replaces it (a chosen one is the strategy's error,
 * `plungeThrough`); a chamfer itself deeper than the limit has no entry (rule `through`).
 * Doc: docs/modes/hole-slots-and-round-corners.md#keeping-the-cone-off-the-recess-wall-df429,
 * docs/modes/plan-v0.4.md#depth-limit-in-a-through-hole-df678
 */
function entryFit(
  tool: DfmTool,
  c: ChamferFitInput,
  entry?: 'plunge' | 'contour',
): ToolUnfit | undefined {
  const recess = c.recess
  const round = c.edgeDiameter !== undefined
  const tip = round ? chamferDepth({ ...c, edgeDiameter: tool.tipDiameter ?? 0 }) : 0
  const plunge =
    round &&
    entry !== 'contour' &&
    tool.diameter + TOL >= c.diameter &&
    tipWithin(c, tip) &&
    (entry === 'plunge' || tip <= (recess?.bore ?? Infinity) + EPSILON)
  const bevel = round ? roundBevel(c) : c
  const depth = loopChamferDepth(bevel)
  if (!plunge && !tipWithin(c, depth))
    return {
      rule: 'through',
      detail: `the chamfer is ${mm(depth)} deep, the tip may go ${mm(c.tipLimit!)} below its face`,
      values: { depth, limit: c.tipLimit! },
    }
  const hit = plunge
    ? plungeHit(c, tool)
    : recessShift(bevel, tool) === undefined
      ? contourHit(bevel, tool)
      : undefined
  return hit === undefined ? undefined : recessUnfit(tool, hit)
}

/** DF429: how much deeper the tip of a contour goes to keep off a recess wall (mm). */
function contourDrop(tool: DfmTool, op: Extract<OperationGeometry, { kind: 'chamfer' }>): number {
  if (isWallChamfer(op) || op.recess === undefined || tool.type !== 'chamferMill') return 0
  const bevel = isLoopChamfer(op) ? op : roundBevel(op)
  return recessDrop(op, recessShift(bevel, tool) ?? 0)
}

/**
 * Whether a chamfer mill of the angle cuts the chamfer in one pass (DF142): a plunge (DC covers a
 * circular chamfer's Ø) or one ring (the cutting edge covers the slant); else it needs levels.
 */
export function chamferInOnePass(
  tool: Pick<DfmTool, 'diameter' | 'tipDiameter' | 'angle'>,
  c: ChamferFitInput,
): boolean {
  const tip = tool.tipDiameter ?? 0
  const angle = tool.angle ?? c.angle
  if (c.edgeDiameter === undefined)
    return coneSlant(tip, tool.diameter, angle) + TOL >= coneSlant(0, 2 * c.width, c.angle)
  return (
    tool.diameter + TOL >= c.diameter ||
    coneSlant(tip, tool.diameter, angle) + TOL >= coneSlant(c.edgeDiameter, c.diameter, c.angle)
  )
}

/**
 * The shank rule of a chamfer cut in levels (DF142): the shank goes below the face, so it must be
 * no wider than the cone's largest Ø (an unknown shank is taken as DC, a V-bit's usual shank).
 */
function shankFit(tool: DfmTool): ToolUnfit | undefined {
  const shank = tool.shankDiameter ?? tool.diameter
  return shank <= tool.diameter + TOL
    ? undefined
    : {
        rule: 'shank',
        detail: `the shank Ø${mm(shank)} is wider than the cone's Ø${mm(tool.diameter)}: in levels it would rub the chamfer`,
        values: { shankDiameter: shank, toolDiameter: tool.diameter },
      }
}

/**
 * A stepped chamfer (F7, design-v0.4.md § Stepped countersink): a flat end mill smaller than the
 * edge Ø, which goes down inside it (the upper bound of helical boring, so the hole's end mill
 * fits). First failed rule, or undefined; reach as for a contoured chamfer (`toolFit`).
 */
function steppedFit(tool: DfmTool, c: { readonly edgeDiameter: number }): ToolUnfit | undefined {
  if (tool.type !== 'flatEndMill')
    return {
      rule: 'type',
      detail: 'a stepped chamfer needs a flat end mill',
      values: { needs: 'flatEndMill' },
    }
  return tool.diameter < c.edgeDiameter - TOL
    ? undefined
    : {
        rule: 'diameter',
        detail: `Ø${mm(tool.diameter)} is not smaller than the edge Ø${mm(c.edgeDiameter)}`,
        values: { toolDiameter: tool.diameter, edgeDiameter: c.edgeDiameter },
      }
}
