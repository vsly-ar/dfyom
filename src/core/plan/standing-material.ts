/**
 * What the check of standing material (hardening DF1115) reads a setup's stock against: the
 * designed floor of each pocket and facing after its clearing and after its last pass, from the
 * design's geometry and the plan's settings (`setupFloors`), and the findings of what stands
 * (`standingFinding`: error `plan.check` where it blocks, else a warning; the export refuses the
 * errors). Pure, headless. Doc: docs/modes/safe-links.md#standing-material-df1115
 */
import { recutUnits } from '../design/already-cut'
import { unitOfOperation } from '../design/disabled'
import type { PartDTO } from '../design/part.dto'
import { partFace } from '../design/workpiece'
import { roughingOwnerId } from '../design/operation'
import { slopeFlipOf } from '../design/plane'
import { faceRectangle, type FaceRect } from '../geometry/open-sides'
import { localStock } from '../geometry/face'
import type { Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { flattenRegion } from '../geometry/prism'
import { pocketRegion, regionPocket } from '../geometry/outline'
import { flippedSide, SLOPE_BREAKOUT, slopeZ } from '../geometry/slope'
import type { OperationGeometry, Vec2 } from '../geometry/model'
import { REWORK_MARGIN } from '../geometry/through-depth'
import { cutTargets, toolpathTool } from '../toolpath/inputs'
import { cutsMaterial, type MaterialOperation } from '../toolpath/material-check'
import { STOCK_CELL } from '../toolpath/stock-heights'
import type { Toolpath } from '../toolpath/model'
import type { MarginSide } from '../toolpath/slope-finish'
import type { FloorTarget, MaterialStanding } from '../toolpath/standing-material'
import { fromWcs, toWcs, zeroZ, type SetupWcs } from '../toolpath/wcs'
import type { PlanWarning } from './checks'
import type { PlanOperationInput } from './inputs'
import { pointDistance } from './workholding/obstacles'
import { maxOf, minOf } from '../../shared/long-arrays'

/** Chord tolerance of the region's outline (mm): well within a field cell. */
const OUTLINE_TOL = 0.05

type Floored = Extract<OperationGeometry, { kind: 'pocket' | 'facing' }>
type Design = PlanOperationInput['operations'][number]

/** The operation whose floor a design operation cuts: a roughing pocket's owner, else itself. */
const ownerOf = (o: Design): string => roughingOwnerId(o) ?? o.id

/** The clearing or slope finish of a pocket or facing: the passes that shape a floor. */
const shapesFloor = (input: PlanOperationInput): boolean =>
  input.aid === undefined &&
  (input.kind === 'pocket' || input.kind === 'facing') &&
  (input.decor === undefined || input.decor.type === 'slope')

/** The largest stepdown of an operation's passes (mm; 0: none). */
export const stepdownOf = (input: PlanOperationInput): number =>
  Math.max(
    0,
    ...[input.feeds, ...input.passFeeds].map((f) => f.fields.stepdown.mapOr(0, (v) => v.value)),
  )

/**
 * Per index of `all` (a setup's operations or sections in machining order): the floors to read the
 * stock against once it is cut. An operation cut in sections is read after its last one. One not in
 * the program is read only when a later pass of its floor is (it would cut into what stands), or
 * when it is empty in a tile.
 */
export function setupFloors(
  all: readonly PlanOperationInput[],
  paths: readonly (Toolpath | undefined)[],
  generated: readonly Toolpath[],
  wcs: SetupWcs,
  part: PartDTO,
  port: Region2dPort | undefined,
): ReadonlyMap<number, Pick<MaterialOperation, 'floors' | 'cuts'>> {
  const out = new Map<number, Pick<MaterialOperation, 'floors' | 'cuts'>>()
  if (port === undefined) return out
  const recut = recutUnits(part)
  const owners = all.map((x) => new Set(shapesFloor(x) ? x.operations.map(ownerOf) : []))
  for (const [i, input] of all.entries()) {
    if (input.cut === true || owners[i]!.size === 0) continue
    const id = input.planOperationId
    if (all.some((x, j) => j > i && x.planOperationId === id)) continue
    const own = all.flatMap((x, j) => (x.planOperationId === id ? [j] : []))
    const laterOf = (o: Design) =>
      all.some((_, j) => j > i && paths[j] !== undefined && owners[j]!.has(ownerOf(o)))
    const inProgram = own.some((j) => paths[j] !== undefined)
    const emptyTile = input.tileClip !== undefined && generated[i]!.passes.length === 0
    const read = input.operations.filter((o) => inProgram || emptyTile || laterOf(o))
    if (read.length === 0) continue
    const geometry = cutTargets(input, port)
    if (geometry.isErr()) continue
    const { ops, lift } = geometry.unwrap()
    const floors = read.flatMap((o): FloorTarget[] => {
      const g = ops.find((x) => x.id === o.id)
      if (g?.kind !== 'pocket' && g?.kind !== 'facing') return []
      const last = !all.some((_, j) => j > i && owners[j]!.has(ownerOf(o)))
      const t = floorTarget(input, g, lift, wcs, {
        later: laterOf(o),
        last,
        // a recut starts from the claims, which hold the old cut `REWORK_MARGIN` high
        rework: recut.size > 0 && recut.has(unitOfOperation(part, o.id)) ? REWORK_MARGIN : 0,
      })
      return t === undefined ? [] : [t]
    })
    if (floors.length > 0)
      out.set(i, { floors, cuts: own.some((j) => cutsMaterial(paths[j] ?? generated[j]!)) })
  }
  return out
}

/** The region an operation clears in its face frame. */
function regionOf(input: PlanOperationInput, g: Floored): Region {
  if (g.kind === 'pocket') return pocketRegion(g).region
  if (g.region !== undefined) return pocketRegion(regionPocket(g, g.region)).region
  return faceRectangle(
    input.setup.tilt?.stock ??
      partFace(input.partFrame ?? input.part.frame, input.stock, input.setup.direction) ??
      localStock(input.setup.direction, sizeOf(input)),
  )
}

const sizeOf = (input: PlanOperationInput) => ({
  length: input.stock.length.canonical,
  width: input.stock.width.canonical,
  thickness: input.stock.thickness.canonical,
})

function floorTarget(
  input: PlanOperationInput,
  g: Floored,
  lift: number,
  wcs: SetupWcs,
  {
    later,
    last,
    rework,
  }: { readonly later: boolean; readonly last: boolean; readonly rework: number },
): FloorTarget | undefined {
  const s = input.strategy
  // a clipped facing leaves stock on purpose, and says so (`workAreaClip`)
  if (s.kind === 'facing' && s.workAreaClip !== undefined) return undefined
  const slope = g.slope
  const finish = input.decor?.type === 'slope'
  if (finish && slope === undefined) return undefined
  const thickness = localStock(input.setup.direction, sizeOf(input)).thickness
  const tilted = input.setup.tilt !== undefined
  const flat = g.kind === 'pocket' ? -(g.throughDepth ?? g.depth - g.onZ) : -g.depth
  const at = (p: Vec2): number =>
    (slope === undefined ? flat : slopeZ(slope, fromWcs(p, wcs))) + lift - zeroZ(wcs.zero)
  const z0 = at([0, 0])
  const rise = slope === undefined ? 0 : Math.hypot(...slope.gradient)
  const roughing = g.kind === 'pocket' && g.roughing === true
  const floorStock =
    (roughing ? (input.instances?.get(g.id)?.roughingFloor ?? input.roughingFloor) : 0) ?? 0
  const tool = toolpathTool(input.tool, input.toolSnapshotId)
  const region = regionOf(input, g)
  const rings = flattenRegion(region, 'shrink', OUTLINE_TOL).map((r) =>
    r.points.map((p) => toWcs(p, wcs)),
  )
  if (rings.length === 0) return undefined
  const keepOut = input.keepOut
  const zero = wcs.zero ?? [0, 0]
  const clip = input.tileClip
  const margin = finish ? (input.decor?.params.margin ?? 0) : 0
  const sides = (margin > 0 ? (input.decor?.params.marginSides ?? []) : []).map((x) =>
    flippedSide(x, slopeFlipOf(input.operations.find((o) => o.id === g.id))),
  )
  const us = rings.flat().map((p) => fromWcs(p, wcs))
  const box = {
    uMin: minOf(us.map((p) => p[0])),
    uMax: maxOf(us.map((p) => p[0])),
    vMin: minOf(us.map((p) => p[1])),
    vMax: maxOf(us.map((p) => p[1])),
  }
  // what the pass margin and the tool's own width leave at a side
  const reach = margin + tool.diameter
  // no cell past the stock's edge: nothing stands there, and the floor's plane runs on
  const face: FaceRect = input.setup.tilt?.stock ?? localStock(input.setup.direction, sizeOf(input))
  const [u0, v0] = face.at ?? [0, 0]
  const half = STOCK_CELL / 2 - 1e-6
  const within = (x: number, y: number): boolean => {
    if (clip !== undefined) {
      const along = clip.axis === 0 ? x : y
      if (along < Math.max(clip.from ?? -Infinity, clip.reachFrom)) return false
      if (along > Math.min(clip.to ?? Infinity, clip.reachTo)) return false
    }
    const [u, v] = fromWcs([x, y], wcs)
    if (u < u0 + half || u > u0 + face.length - half) return false
    if (v < v0 + half || v > v0 + face.width - half) return false
    const short: Record<MarginSide, boolean> = {
      uMin: u < box.uMin + reach,
      uMax: u > box.uMax - reach,
      vMin: v < box.vMin + reach,
      vMax: v > box.vMax - reach,
    }
    return !sides.some((k) => short[k])
  }
  return {
    rings,
    plane: [z0, at([1, 0]) - z0, at([0, 1]) - z0],
    lowest:
      tilted || slope === undefined ? -Infinity : -thickness - SLOPE_BREAKOUT - zeroZ(wcs.zero),
    leave:
      (finish ? 0 : (input.slopeLeave ?? 0) * Math.sqrt(1 + rise * rise) + floorStock) + rework,
    wall:
      (finish || !('finishAllowance' in s) ? 0 : s.finishAllowance) +
      (g.kind === 'pocket' ? g.floorRadius : 0) +
      (finish ? 0 : tool.cornerRadius),
    step: finish ? 0 : stepdownOf(input),
    scallop: finish ? (input.decor?.params.scallop ?? 0) * Math.sqrt(1 + rise * rise) : 0,
    smear: STOCK_CELL * rise,
    later,
    // a slope without a finish keeps the clearing's steps, and says so (`slopeSteps`)
    last: last && (finish || slope === undefined),
    ...(keepOut === undefined || keepOut.zones.length === 0
      ? {}
      : {
          // footprints are in the setup frame, the field in the WCS
          blocked: (x: number, y: number, grow: number) =>
            keepOut.zones.some(
              (z) => pointDistance(z.footprint, [x + zero[0], y + zero[1]]) < keepOut.margin + grow,
            ),
        }),
    within,
  }
}

// ── Findings ──────────────────────────────────────────────────────────────────────────────

const RULES = {
  clearing: 'materialStanding',
  noCut: 'nothingCut',
  floor: 'floorStanding',
} as const

/** The rule of what stands, the same in Plan's findings and the export's issues. */
export const standingRule = (s: MaterialStanding): string => RULES[s.kind]

const mm = (v: number): number => Math.round(v * 10) / 10

/** The params of what stands (WCS, mm). */
export const standingParams = (s: MaterialStanding): Record<string, number> => ({
  x: mm(s.at[0]),
  y: mm(s.at[1]),
  z: mm(s.at[2]),
  height: mm(s.height),
  excess: mm(s.excess),
  area: Math.round(s.area),
  sizeX: mm(s.box[1][0] - s.box[0][0]),
  sizeY: mm(s.box[1][1] - s.box[0][1]),
})

/** The message without the operation's name. */
export function standingMessage(
  input: PlanOperationInput,
  s: MaterialStanding,
  setup?: string,
): string {
  const p = standingParams(s)
  const pass =
    input.decor?.type === 'slope'
      ? 'slope finish'
      : input.operations.some((o) => roughingOwnerId(o) !== undefined)
        ? 'roughing'
        : 'clearing'
  const where = `${setup === undefined ? '' : ` in ${setup}`} at X ${p['x']} Y ${p['y']}, over ${p['sizeX']} × ${p['sizeY']} mm`
  const left = `${p['height']} mm above the floor${where}`
  if (s.kind === 'noCut') return `the ${pass} cuts nothing; material stands up to ${left}`
  if (s.kind === 'clearing')
    return `the ${pass} leaves material up to ${left}: ${p['excess']} mm more than one stepdown`
  return `the ${pass} leaves material up to ${left}, within the tool's reach`
}

/** The plan finding (and the export's warning) of what stands. */
export function standingFinding(
  setupId: string,
  input: PlanOperationInput,
  s: MaterialStanding,
  setup?: string,
): PlanWarning {
  return {
    code: 'plan.check',
    severity: s.blocks ? 'error' : 'warning',
    message: standingMessage(input, s, setup),
    planOperationId: input.planOperationId,
    field: standingField(input),
    rule: standingRule(s),
    params: { setupId, ...standingParams(s) },
  }
}

/** The field that names the pass (DF880's subject "Pocket 2 · Clearing"; `ownerFindings`). */
const standingField = (input: PlanOperationInput): string =>
  input.decor?.type === 'slope'
    ? 'scallop'
    : input.operations.some((o) => roughingOwnerId(o) !== undefined)
      ? 'stepdown'
      : 'passes.clear.stepdown'
