/**
 * SE-c: one level of a sloped floor open at the stock's edge, cleared by side passes
 * (`generateSidePasses`) instead of rings entered from above. Nothing may count as cut that still
 * stands: a piece of the level the side passes cannot cut whole (`held`, or less reached than the
 * rings would reach where no walls pass follows) is cleared by the rings as before, whole.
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
import { generateRegionPocket, type RegionPocketInput, type SideClearing } from './region-pocket'
import { ADAPTIVE_NARROW, MIN_CUTTING_RADIUS } from './region-adaptive'
import { generateSidePasses, type SidePasses } from './side-passes'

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
}

/** The toolpaths of one input, in order: its side passes, then the rings of what they leave. */
export function generateSideClearing(
  input: RegionPocketInput,
  side: SideClearing,
  port: Region2dPort,
  steps: Steps = noSteps,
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
  for (const piece of side.region.pieces) {
    const region: Region = { pieces: [piece] }
    const mine = port.intersect(operation.region, region)
    if (mine.isErr()) return Err(mine.unwrapErr())
    if (regionArea(mine.unwrap()) < SLIVER) continue
    const narrow = narrowForAdaptive(port, region, R, allowance)
    if (narrow.isErr()) return Err(narrow.unwrapErr())
    if (!narrow.unwrap() && side.beside !== true) {
      left.push(...mine.unwrap().pieces)
      continue
    }
    // what the rings reach and the side passes do not: no pass is generated for such a piece
    const missed = missedBySide(port, region, side, face, R, allowance, strategy.cornerRadius)
    if (missed.isErr()) return Err(missed.unwrapErr())
    if (missed.unwrap() >= SLIVER) {
      left.push(...mine.unwrap().pieces)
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
          },
          strategy: { allowance, direction: strategy.direction },
        },
        port,
        steps,
      )
    const held = (r: SidePasses) => r.levels.some((l) => regionArea(l.held) >= SLIVER)
    // SE-d: what the first level holds stands under every level below it (the same region and
    // material at each): a channel behind the mouth is found on that level alone
    if (all.length > 1) {
      const first = sided(all.slice(0, 1))
      if (first.isErr()) return Err(first.unwrapErr())
      if (held(first.unwrap())) {
        left.push(...mine.unwrap().pieces)
        continue
      }
    }
    const made = sided(all)
    if (made.isErr()) return Err(made.unwrapErr())
    const { toolpath } = made.unwrap()
    if (!held(made.unwrap())) {
      if (toolpath.passes.length > 0) out.push(toolpath)
    } else left.push(...mine.unwrap().pieces)
  }
  // SE-d: nothing cut from the side: the input as before, its walls included
  if (side.alone === true && out.length === 0) {
    const { roughing: _r, ...plain } = operation
    return generateRegionPocket({ ...input, operation: plain }, port, steps).map((tp) => ({
      toolpaths: [tp],
      walls: true as const,
    }))
  }
  if (left.length === 0) {
    if (side.last === true) return Ok({ toolpaths: out })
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
    return keep.map((k) => ({ toolpaths: out, keep: k }))
  }
  // where the tool does not fit the rings cut nothing: the walls pass takes it, as before
  const fits = port.offset({ pieces: left }, R)
  if (fits.isErr()) return Err(fits.unwrapErr())
  if (fits.unwrap().pieces.length === 0) return Ok({ toolpaths: out })
  return rings({ pieces: left }).map((tp) => ({ toolpaths: [...out, tp] }))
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
 * only through `keep`, the clearing's, within what `finishKeep` already keeps; without `keep` as
 * before. Any other input as it is.
 */
export function afterSide(
  input: RegionPocketInput,
  keep: Region | undefined,
  port: Region2dPort,
): AppResult<RegionPocketInput> {
  if (input.operation.afterSide !== true) return Ok(input)
  const { afterSide: _a, ...operation } = input.operation
  if (keep === undefined) return Ok({ ...input, operation })
  const both =
    operation.finishKeep === undefined ? Ok(keep) : port.intersect(operation.finishKeep, keep)
  return both.map((k) => ({ ...input, operation: { ...operation, finishKeep: k } }))
}
