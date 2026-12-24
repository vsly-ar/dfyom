/**
 * DF1365: what a round tool of radius `R` cannot reach in a region, corners included: the area
 * less the region's opening, and the places where more than a corner stays (whole pieces it
 * cannot enter, necks, slots and tips). `findRestMaterial` leaves pieces small beside the tool
 * and everything within a tool's reach of a corner out, as other rules report them; a drawing cut
 * as far as the tool goes says all of it at once.
 * Doc: docs/modes/patterns.md#custom-shapes-df1365
 */
import { Ok, type AppResult } from '../../../shared/result'
import type { Vec2 } from '../model'
import {
  arcRadius,
  arcSweep,
  chainBounds,
  type Element,
  regionArea,
  type Region,
  type RegionPiece,
} from './model'
import { elementPointAt, regionContains } from './measure'
import type { Region2dPort } from './port'
import { placeOf, type RestPiece } from './rest-material'

export interface Uncut {
  /** mm² the tool cannot reach, and the region's own. */
  readonly area: number
  readonly total: number
  /** Pieces it cannot enter and necks, largest first; empty when only corners stay. */
  readonly places: readonly RestPiece[]
  /** The 2D library failed on this region at this radius: nothing above is known. */
  readonly unknown?: true
}

/** Uncut area below this (mm²) and share is the 2D library's own rounding. */
const AREA_NOISE = 0.05
const SHARE_NOISE = 2e-4
/** A place smaller than this (mm²) is no part of the shape. */
const PLACE_MIN = 0.01

export const NOTHING_UNCUT: Uncut = { area: 0, total: 0, places: [] }
export const UNCUT_UNKNOWN: Uncut = { ...NOTHING_UNCUT, unknown: true }

const pointOf = (p: RegionPiece): Vec2 => {
  const b = chainBounds(p.outer.elements)!
  const c: Vec2 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2]
  return regionContains({ pieces: [p] }, c) ? c : elementPointAt(p.outer.elements[0]!, 0.5).point
}

/** Beyond this turn (rad) an arc of the opening ends a slot or a tip, no single corner. */
const CORNER_TURN = (170 * Math.PI) / 180

/** How far (rad) a contact may fall short of its two walls' turn and still be their corner. */
const SHORT_WALL = (20 * Math.PI) / 180

const isRest = (e: Element, R: number): boolean =>
  e.kind === 'arc' && !e.ccw && Math.abs(arcRadius(e) - R) <= 0.01 * R

/** How far the shape's own walls turn along a piece (rad, left positive), the tool's arcs left out. */
function wallTurn(els: readonly Element[], R: number): number {
  let sum = 0
  els.forEach((e, i) => {
    if (isRest(e, R)) return
    if (e.kind === 'arc') sum += arcSweep(e)
    const next = els[(i + 1) % els.length]!
    if (isRest(next, R)) return
    const [a, b] = [elementPointAt(e, 1).tangent, elementPointAt(next, 0).tangent]
    sum += Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])
  })
  return sum
}

/**
 * Whether a piece of `region − opening` is more than a corner. The tool resting in a corner of
 * interior angle θ turns φ = π − θ between its two walls, and the vertex lies R (1 / cos(φ/2) − 1)
 * from it (a rounded corner nearer); a piece that reaches farther is a part the tool cannot enter.
 * Where a wall stops short of the tool (another opening beside it) φ falls short of the walls' own
 * turn by a little: that turn counts then.
 * In a slot's square end, as wide as the tool, φ is π and its two corners are 0.41 R away.
 */
function beyondCorner(p: RegionPiece, R: number): boolean {
  const els = p.outer.elements
  // the opening's arcs: the tool's radius, the piece outside them; one centre is one contact
  const rests: { at: Vec2; turn: number }[] = []
  for (const e of els) {
    if (e.kind !== 'arc' || !isRest(e, R)) continue
    const known = rests.find(
      (r) => Math.hypot(r.at[0] - e.centre[0], r.at[1] - e.centre[1]) < 0.01 * R,
    )
    if (known === undefined) rests.push({ at: e.centre, turn: Math.abs(arcSweep(e)) })
    else known.turn += Math.abs(arcSweep(e))
  }
  const turned = wallTurn(els, R)
  if (rests.length === 0) return regionArea({ pieces: [p] }) > 0.5 * R * R
  return els.some((e) =>
    [e.a, elementPointAt(e, 0.5).point].some((q) => {
      let near = rests[0]!
      let far = Number.POSITIVE_INFINITY
      for (const r of rests) {
        const d = Math.hypot(q[0] - r.at[0], q[1] - r.at[1]) - R
        if (d < far) [far, near] = [d, r]
      }
      const turn = turned > near.turn && turned < near.turn + SHORT_WALL ? turned : near.turn
      const corner = turn > CORNER_TURN ? 0.42 : 1 / Math.cos(turn / 2) - 1
      return far > 1.05 * corner * R + 0.02
    }),
  )
}

/** `inset`: `port.offset(region, R)`. */
export function uncutOf(
  port: Region2dPort,
  region: Region,
  R: number,
  inset: AppResult<Region>,
): AppResult<Uncut> {
  return inset.andThen((inner) => {
    const total = regionArea(region)
    const entered: RegionPiece[] = []
    const missed: RestPiece[] = []
    for (const p of region.pieces) {
      const one: Region = { pieces: [p] }
      const b = chainBounds(p.outer.elements)!
      const enters = inner.pieces.some((q) => {
        const at = q.outer.elements[0]!.a
        return (
          at[0] >= b.min[0] &&
          at[0] <= b.max[0] &&
          at[1] >= b.min[1] &&
          at[1] <= b.max[1] &&
          regionContains(one, at)
        )
      })
      if (enters) entered.push(p)
      else missed.push({ area: regionArea(one), at: pointOf(p), place: placeOf(p) })
    }
    const opened: AppResult<Region> =
      inner.pieces.length === 0 ? Ok({ pieces: [] }) : port.offset(inner, -R)
    return opened.andThen((o): AppResult<Uncut> => {
      const area = Math.max(0, total - regionArea(o))
      const none = missed.length === 0 && area < Math.max(AREA_NOISE, SHARE_NOISE * total)
      if (none) return Ok({ area: 0, total, places: [] })
      const rest: AppResult<Region> =
        entered.length === 0 ? Ok({ pieces: [] }) : port.difference({ pieces: entered }, o)
      return rest.map((left): Uncut => {
        const parts = left.pieces
          .filter((p) => beyondCorner(p, R))
          .map((p): RestPiece => ({
            area: regionArea({ pieces: [p] }),
            at: pointOf(p),
            place: placeOf(p),
          }))
          .filter((p) => p.area > PLACE_MIN)
        return { area, total, places: [...missed, ...parts].sort((x, y) => y.area - x.area) }
      })
    })
  })
}
