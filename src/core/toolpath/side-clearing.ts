/**
 * SE-c: one level of a sloped floor open at the stock's edge, cleared by side passes
 * (`generateSidePasses`) instead of rings entered from above. Nothing may count as cut that still
 * stands: a piece of the level the side passes cannot cut whole (`held`, or less reached than the
 * rings would reach where no walls pass follows) is cleared by the rings as before, whole.
 * SE-d, DF1065: flat pockets too; a piece with room for adaptive by whichever is shorter
 * (`widePiece`).
 * Doc: docs/plans/proposal-side-entry.md#se-c-implementation-notes
 *
 * Pure, headless; the 2D port is passed in.
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import { regionArea, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { faceRectangle } from '../geometry/open-sides'
import { noSteps, type Steps } from '../workers/steps'
import { levels } from './common'
import { ringCornerRadius } from './corner-rounding'
import type { Toolpath } from './model'
import {
  generateRegionPocket,
  regionPocketLevels,
  type RegionPocketInput,
  type SideClearing,
} from './region-pocket'
import { ADAPTIVE_NARROW, MIN_CUTTING_RADIUS } from './region-adaptive'
import { generateSidePasses, type SidePasses, type SideTrack } from './side-passes'
import { toolpathStats } from './stats'
import { pushAll } from '../../shared/long-arrays'

/** Less than this (mm²) left standing is a sliver of the outlines' tolerance. */
const SLIVER = 0.01

/**
 * Whether a piece of a level is too narrow for adaptive clearing, which would cut it by rings at
 * the slot's values: those levels are side passes' (SED2).
 */
export function narrowForAdaptive(
  port: Region2dPort,
  piece: Region,
  R: number,
  allowance: number,
): AppResult<boolean> {
  return port
    .offset(piece, (1 + ADAPTIVE_NARROW) * R + allowance)
    .map((held) => held.pieces.length === 0)
}

/**
 * Beyond the walls' allowance, what the side passes leave lies in their rounded corners, at most
 * this share of the tool's diameter farther out (their least corner radius, with room to spare).
 */
const KEEP_CORNER = 2 * MIN_CUTTING_RADIUS

/** What one input's clearing made: its toolpaths, and where the walls' ring after it must cut. */
export interface SideClearingResult {
  readonly toolpaths: Toolpath[]
  /**
   * The tool-centre positions whose tool reaches what the clearing leaves (the walls' allowance
   * and the corners on what stands), when side passes cut every piece of the level whole; the
   * walls' ring after it cuts its runs through these alone (`finishKeep`). Absent: anything may
   * stand anywhere (rings cut a piece), the ring is cut as before.
   */
  readonly keep?: Region
  /**
   * SE-d (`SideClearing.alone`): no side pass was cut, the input was generated as it was before,
   * walls included: the walls' input after it (`afterSide`) is left out.
   */
  readonly walls?: true
  /** DF1151: the last toolpath's track, for the side passes that follow it directly. */
  readonly track?: SideTrack
  /** DF1151: the toolpaths that start where the one before them (the caller's too) ended. */
  readonly joined?: ReadonlySet<Toolpath>
}

/** The toolpaths of one input, in order: its side passes, then the rings of what they leave. */
export function generateSideClearing(
  input: RegionPocketInput,
  side: SideClearing,
  port: Region2dPort,
  steps: Steps = noSteps,
  from?: SideTrack,
): AppResult<SideClearingResult> {
  const { side: _side, ...operation } = input.operation
  const rings = (region: Region): AppResult<Toolpath> =>
    generateRegionPocket({ ...input, operation: { ...operation, region } }, port, steps)
  const { tool, cutting, strategy } = input
  const R = tool.diameter / 2
  const z = operation.onZ - operation.depth
  const top = Math.min(operation.onZ, input.material?.top ?? operation.onZ)
  const stepdown = Math.min(cutting.stepdown, tool.fluteLength)
  if (tool.type !== 'flatEndMill' || tool.cornerRadius > 0 || !(stepdown > 0) || top <= z + 1e-9)
    return rings(operation.region).map((tp) => ({ toolpaths: [tp] }))
  const face = faceRectangle(input.stock)
  const allowance = strategy.finishAllowance

  const out: Toolpath[] = []
  const left: Region['pieces'][number][] = []
  let wide = false
  let track = from
  const joined = new Set<Toolpath>()
  const tracked = (): Pick<SideClearingResult, 'track' | 'joined'> => ({
    joined,
    ...(track === undefined ? {} : { track }),
  })
  for (const piece of side.region.pieces) {
    const region: Region = { pieces: [piece] }
    const mine = port.intersect(operation.region, region)
    if (mine.isErr()) return Err(mine.unwrapErr())
    if (regionArea(mine.unwrap()) < SLIVER) continue
    const narrow = narrowForAdaptive(port, region, R, allowance)
    if (narrow.isErr()) return Err(narrow.unwrapErr())
    if (!narrow.unwrap() && side.beside !== true) {
      const sided = widePiece(input, operation, side, region, mine.unwrap(), port, steps)
      if (sided.isErr()) return Err(sided.unwrapErr())
      const got = sided.unwrap()
      if (got.whole !== undefined) return Ok({ toolpaths: [got.whole], walls: true })
      if (got.toolpaths === undefined) pushAll(left, mine.unwrap().pieces)
      else {
        pushAll(out, got.toolpaths)
        track = undefined
      }
      wide = true
      continue
    }
    // what the rings reach and the side passes do not: no pass is generated for such a piece
    const missed = missedBySide(port, region, side, face, R, allowance, strategy.cornerRadius)
    if (missed.isErr()) return Err(missed.unwrapErr())
    if (missed.unwrap() >= SLIVER) {
      pushAll(left, mine.unwrap().pieces)
      continue
    }
    const all = levels(top, z, stepdown)
    const sided = (to: readonly number[]) =>
      generateSidePasses(
        {
          ...input,
          cutting: { ...cutting, stepover: Math.min(cutting.stepover, R) },
          operation: {
            levels: to.map((at, i) => ({
              z: at,
              top: i === 0 ? top : to[i - 1]!,
              region,
              ...(side.present === undefined ? {} : { present: side.present }),
            })),
            ...(side.blocked === undefined ? {} : { blocked: side.blocked }),
            ...(side.reach === undefined ? {} : { reach: side.reach }),
          },
          strategy: {
            allowance,
            direction: strategy.direction,
            ...(side.known === true ? { firstLoad: 1 } : {}),
          },
        },
        port,
        steps,
        track,
      )
    const held = (r: SidePasses) => r.levels.some((l) => regionArea(l.held) >= SLIVER)
    // SE-d: what the first level holds stands under every level below it (the same region and
    // material at each): a channel behind the mouth is found on that level alone
    if (all.length > 1) {
      const first = sided(all.slice(0, 1))
      if (first.isErr()) return Err(first.unwrapErr())
      if (held(first.unwrap())) {
        pushAll(left, mine.unwrap().pieces)
        continue
      }
    }
    const made = sided(all)
    if (made.isErr()) return Err(made.unwrapErr())
    const { toolpath } = made.unwrap()
    if (!held(made.unwrap())) {
      if (toolpath.passes.length > 0) {
        out.push(toolpath)
        if (made.unwrap().joined === true) joined.add(toolpath)
        track = made.unwrap().track
      }
    } else pushAll(left, mine.unwrap().pieces)
  }
  // SE-d: nothing cut from the side: the input as before, its walls included
  if (side.alone === true && out.length === 0) {
    const { roughing: _r, ...plain } = operation
    return generateRegionPocket({ ...input, operation: plain }, port, steps).map((tp) => ({
      toolpaths: [tp],
      walls: true as const,
    }))
  }
  // DF1065: a roughing with nothing cut from the side: as it was before
  if (wide && out.length === 0 && operation.entryFrom !== undefined)
    return rings(operation.region).map((tp) => ({ toolpaths: [tp] }))
  if (left.length === 0) {
    if (side.last === true) return Ok({ toolpaths: out, ...tracked() })
    // what stands (workholding too: the passes keep off it), grown by the tool, the allowance
    // and the corners: a ring's run farther out cuts air the passes have cut
    const keep = port
      .difference(face, side.region)
      .andThen((s) =>
        side.blocked === undefined
          ? Ok(s)
          : port.intersect(side.blocked, face).andThen((b) => port.union(s, b)),
      )
      .andThen((s) =>
        s.pieces.length === 0 ? Ok(s) : port.offset(s, -(R + allowance + KEEP_CORNER * 2 * R)),
      )
    return keep.map((k) => ({ toolpaths: out, keep: k, ...tracked() }))
  }
  // where the tool does not fit the rings cut nothing: the walls pass takes it, as before
  const fits = port.offset({ pieces: left }, R)
  if (fits.isErr()) return Err(fits.unwrapErr())
  if (fits.unwrap().pieces.length === 0) return Ok({ toolpaths: out, ...tracked() })
  return rings({ pieces: left }).map((tp) => ({ toolpaths: [...out, tp], joined }))
}

/** A toolpath's roughing time (s) by the planner model. */
const roughSeconds = (input: RegionPocketInput, tps: readonly Toolpath[]): number =>
  tps.reduce(
    (sum, tp) =>
      sum +
      toolpathStats(
        tp.passes.filter((p) => p.kind === 'rough'),
        input.maxFeedRate,
        input.planner,
      ).estimatedSeconds,
    0,
  )

/**
 * DF1065: a piece with room for adaptive, open at the stock's edge (`entryFrom`): side passes at
 * the load adaptive holds (`steady`: never over it, in corners neither), then adaptive from what
 * they cleared for what stays in the corners, where that takes less time than adaptive alone.
 * `toolpaths` absent: adaptive alone. `whole`: that, generated for the whole input (`alone`, one
 * piece), its walls included.
 * Doc: docs/plans/proposal-side-entry.md#wide-open-pockets-df1065
 */
function widePiece(
  input: RegionPocketInput,
  operation: RegionPocketInput['operation'],
  side: SideClearing,
  region: Region,
  mine: Region,
  port: Region2dPort,
  steps: Steps,
): AppResult<{ readonly toolpaths?: readonly Toolpath[]; readonly whole?: Toolpath }> {
  if (operation.entryFrom === undefined || operation.roughing !== true) return Ok({})
  const { cutting, strategy } = input
  const zs = regionPocketLevels({ ...input, operation })
  const top = Math.min(operation.onZ, input.material?.top ?? operation.onZ)
  const sided = generateSidePasses(
    {
      ...input,
      cutting: { ...cutting, stepover: Math.min(cutting.stepover, input.tool.diameter / 2) },
      operation: {
        levels: zs.map((z, i) => ({
          z,
          top: i === 0 ? top : zs[i - 1]!,
          region,
          ...(side.present === undefined ? {} : { present: side.present }),
        })),
        ...(side.blocked === undefined ? {} : { blocked: side.blocked }),
        ...(side.reach === undefined ? {} : { reach: side.reach }),
      },
      strategy: {
        allowance: strategy.finishAllowance,
        direction: strategy.direction,
        steady: true,
      },
    },
    port,
    steps,
  )
  if (sided.isErr()) return Err(sided.unwrapErr())
  const { toolpath, levels: reports } = sided.unwrap()
  // held, or not known what was cleared: adaptive alone
  if (
    toolpath.passes.length === 0 ||
    reports.length !== zs.length ||
    reports.some((l) => regionArea(l.held) >= SLIVER || l.swept === undefined)
  )
    return Ok({})
  // the pocket's only piece: generated as before, walls included, so it is not made twice
  const one = side.alone === true && side.region.pieces.length === 1
  const { roughing: _r, ...plain } = operation
  const alone = generateRegionPocket(
    { ...input, operation: one ? plain : { ...operation, region: mine } },
    port,
    steps,
  )
  if (alone.isErr()) return Err(alone.unwrapErr())
  const before = alone.unwrap()
  const adaptive = one ? { whole: before } : {}
  const most = roughSeconds(input, [before])
  // what the side passes leave takes adaptive at least its share of the area's time (it lies in
  // corners): no sooner by that already, it is not generated
  const face = faceRectangle(input.stock)
  const share = port
    .intersect(mine, face)
    .andThen((all) =>
      port
        .intersect(all, reports.at(-1)!.swept!)
        .map((cut) => regionArea(cut) / Math.max(regionArea(all), SLIVER)),
    )
  if (share.isErr()) return Err(share.unwrapErr())
  if (roughSeconds(input, [toolpath]) >= most * share.unwrap()) return Ok(adaptive)
  const seeds: { z: number; cleared: Region }[] = []
  for (const { z, swept } of reports) {
    // with what the stock before the operation holds cleared there (SM-8)
    const was = operation.seed?.levels.find((l) => Math.abs(l.z - z) <= 1e-6)?.cleared
    const cleared =
      was === undefined || was.pieces.length === 0 ? Ok(swept!) : port.union(swept!, was)
    if (cleared.isErr()) return Err(cleared.unwrapErr())
    seeds.push({ z, cleared: cleared.unwrap() })
  }
  const rest = generateRegionPocket(
    { ...input, operation: { ...operation, region: mine, seed: { levels: seeds } } },
    port,
    steps,
  )
  if (rest.isErr()) return Err(rest.unwrapErr())
  if (rest.unwrap().adaptiveFallbacks !== undefined) return Ok(adaptive)
  const toolpaths = [toolpath, rest.unwrap()].filter((tp) => tp.passes.length > 0)
  return Ok(roughSeconds(input, toolpaths) < most ? { toolpaths } : adaptive)
}

/**
 * The area (mm²) of the level's material the rings would reach and the side passes do not: a neck
 * narrower than the tool and both allowances, which the walls pass would slot, and (`last`) a
 * corner the side passes round more. `held` does not name it: the tool cannot enter there.
 */
function missedBySide(
  port: Region2dPort,
  region: Region,
  side: SideClearing,
  face: Region,
  R: number,
  allowance: number,
  cornerRadius: number | undefined,
): AppResult<number> {
  /** What the rings reach with the tool `a` off the walls, their corners rounded to `round`. */
  const rings = (a: number, round: number) =>
    port
      .offset(region, R + a + round)
      .andThen((c) => (c.pieces.length === 0 ? Ok(c) : port.offset(c, -(R + round))))
  const least = MIN_CUTTING_RADIUS * 2 * R
  // what stands, and what the side passes cannot reach beside it: measured from what stands, as
  // they are (past the stock's edge there is room, wherever the region ends)
  const beside = (grow: number): AppResult<Region> =>
    port
      .difference(face, region)
      .andThen((s) => (side.blocked === undefined ? Ok(s) : port.union(s, side.blocked)))
      .andThen((s) => (s.pieces.length === 0 ? Ok(s) : port.offset(s, -(R + allowance + least))))
      .andThen((s) => (s.pieces.length === 0 ? Ok(s) : port.offset(s, R + least + grow)))
  const over = (reached: AppResult<Region>, grow: number): AppResult<number> =>
    reached
      .andThen((x) => port.intersect(x, face))
      .andThen((x) => (side.present === undefined ? Ok(x) : port.intersect(x, side.present)))
      .andThen((x) => beside(grow).andThen((b) => port.intersect(x, b)))
      .map(regionArea)
  // the walls pass takes the allowance, and the corners as the rings leave them to it
  const necks = over(rings(0, 0), allowance + least)
  if (side.last !== true || necks.isErr()) return necks
  const corners = over(rings(allowance, ringCornerRadius(cornerRadius, 2 * R)), allowance + 0.02)
  return corners.map((c) => Math.max(c, necks.unwrap()))
}

/**
 * The walls' ring input after a side clearing (`afterSide`) as the ring generator takes it: cut
 * only through `keep`, the clearing's, within what `finishKeep` already keeps; without `keep` (the
 * side passes did not cut it whole) as before, or through `finishKeepRest` (DF1152). Any other input as it is.
 */
export function afterSide(
  input: RegionPocketInput,
  keep: Region | undefined,
  port: Region2dPort,
): AppResult<RegionPocketInput> {
  if (input.operation.afterSide !== true) return Ok(input)
  const { afterSide: _a, finishKeepRest: rest, ...operation } = input.operation
  if (keep === undefined)
    return Ok({
      ...input,
      operation: rest === undefined ? operation : { ...operation, finishKeep: rest },
    })
  const both =
    operation.finishKeep === undefined ? Ok(keep) : port.intersect(operation.finishKeep, keep)
  return both.map((k) => ({ ...input, operation: { ...operation, finishKeep: k } }))
}
