/**
 * A covering finish beside what stands (FP6, DF1361): where the tool's centre may run, what the
 * pattern keeps off, the contour along it, and what the pattern's tool does not reach.
 * Doc: docs/modes/covering-finish.md#beside-walls-and-clamps
 *
 * Pure and headless.
 */
import { Ok, type AppResult } from '../../shared/result'
import { regionArea, regionLoops, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import type { Vec2 } from '../geometry/model'
import { coverReach } from '../plan/passes/cover'
import type { CoverStroke } from './cover'
import type { CoverWalls, ToolpathTool } from './model'
import { segPoint } from './path'
import { boundaryChains } from './region-facing'
import { dist } from './rings'

/** How far (mm) the pattern keeps off the contour's line, and its most as a share of the flat Ø. */
const WALL_ALLOWANCE = 0.1
const WALL_SHARE = 0.04
/** A strip thinner than twice this (mm) is what the offsets leave, not a place to cut. */
const SLIVER = 0.005

type Cutter = Pick<ToolpathTool, 'diameter' | 'cornerRadius'>
const NONE: Region = { pieces: [] }
const empty = (r: Region): boolean => r.pieces.length === 0
const grow = (port: Region2dPort, r: Region, by: number): AppResult<Region> =>
  empty(r) || by === 0 ? Ok(r) : port.offset(r, -by)
const less = (port: Region2dPort, a: Region, b: Region): AppResult<Region> =>
  empty(a) || empty(b) ? Ok(a) : port.difference(a, b)
const flatRadius = (t: Cutter): number => t.diameter / 2 - t.cornerRadius

/** What the pattern keeps off beside the tool's radius (mm): rows half a stepover away still cover. */
export const wallAllowance = (tool: Cutter): number =>
  Math.min(WALL_ALLOWANCE, WALL_SHARE * 2 * flatRadius(tool))

/** `stands` and what a clearing tool of `radius` cannot enter beside it: corners, gaps. */
export const closedFor = (port: Region2dPort, stands: Region, radius: number): AppResult<Region> =>
  empty(stands) ? Ok(stands) : grow(port, stands, radius).andThen((g) => port.offset(g, radius))

export interface CoverRoom {
  /** Where the pattern runs. */
  readonly area: Region
  /** Undefined: nothing stands within its reach. */
  readonly walls: CoverWalls | undefined
}

/** The room for `tool`'s centre in `whole` (the face grown by the pattern's overrun) off `stands`. */
export function coverRoom(
  port: Region2dPort,
  whole: Region,
  stands: Region,
  tool: Cutter,
): AppResult<CoverRoom> {
  if (empty(stands)) return Ok({ area: whole, walls: undefined })
  const R = tool.diameter / 2
  const off = (by: number) => grow(port, stands, by).andThen((g) => less(port, whole, g))
  const kept = R + wallAllowance(tool)
  return grow(port, stands, kept)
    .andThen((near) => port.intersect(whole, near))
    .andThen((hit): AppResult<CoverRoom> =>
      regionArea(hit) <= 1e-6
        ? Ok({ area: whole, walls: undefined })
        : off(kept).andThen((area) =>
            off(R).map((centres) => ({ area, walls: { centres, stands } })),
          ),
    )
}

/**
 * How far the clearing's centre may go past `face` for what a larger floor tool leaves: its edge
 * stays where the clearing has faced, the pattern's reach.
 */
export const clearingRoom = (
  port: Region2dPort,
  face: Region,
  stepover: number,
  tool: Cutter,
  clearing: Cutter,
): AppResult<Region> => {
  const R = clearing.diameter / 2
  return grow(port, face, Math.min(R, coverReach(stepover, tool.diameter) - R))
}

/**
 * The part of `face` that `clearing` reaches and the pattern's `tool` (its centre in `centres`) does
 * not: where the clearing's centre runs to cut it, and its area; undefined: none.
 */
export function coverRest(
  port: Region2dPort,
  face: Region,
  stands: Region,
  centres: Region,
  tool: Cutter,
  clearing: Cutter,
  /** The farthest the clearing's centre may go for it. */
  most: AppResult<Region>,
): AppResult<{ readonly centres: Region; readonly area: number } | undefined> {
  if (empty(stands)) return Ok(undefined)
  return closedFor(port, stands, clearing.diameter / 2)
    .andThen((closed) => less(port, face, closed))
    .andThen((open) => grow(port, centres, flatRadius(tool)).andThen((r) => less(port, open, r)))
    .andThen((left) => (empty(left) ? Ok(left) : port.offset(left, SLIVER)))
    .andThen((left) => {
      if (empty(left)) return Ok(undefined)
      return grow(port, left, SLIVER + flatRadius(clearing))
        .andThen((g) =>
          grow(port, stands, clearing.diameter / 2)
            .andThen((s) => most.andThen((m) => less(port, m, s)))
            .andThen((room) => port.intersect(g, room)),
        )
        .andThen((at) =>
          grow(port, left, SLIVER).map((u) =>
            empty(at) ? undefined : { centres: at, area: regionArea(u) },
          ),
        )
    })
}

/**
 * The contours of a pattern beside `walls`, each piece the one nearest to where the last one ended:
 * the edge of its centres where the tool touches what stands, or all of it without `stands`.
 */
export function wallContours(port: Region2dPort, walls: CoverWalls, radius: number, cw: boolean) {
  const { centres, stands } = walls
  const sides = regionLoops(stands ?? NONE)
  const touches = (m: Vec2): boolean => {
    if (stands === undefined) return true
    const d = port.distance(sides, m)
    return d !== undefined && Math.abs(d.distance - radius) <= 1e-3
  }
  const left = boundaryChains(centres, touches, [], 'x', !cw).map((segs): CoverStroke => {
    const ring = dist(segPoint(segs[0]!, 0), segPoint(segs.at(-1)!, 1)) < 1e-6
    return ring ? { segs, closed: true } : { segs }
  })
  const out: CoverStroke[] = []
  let at: Vec2 | undefined
  while (left.length > 0) {
    const d = (s: CoverStroke) => (at === undefined ? 0 : dist(at, segPoint(s.segs[0]!, 0)))
    const next = left.reduce((a, b) => (d(b) < d(a) ? b : a))
    left.splice(left.indexOf(next), 1)
    out.push(next)
    at = segPoint(next.segs.at(-1)!, 1)
  }
  return out
}
