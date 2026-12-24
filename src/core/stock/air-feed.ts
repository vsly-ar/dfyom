/**
 * The air-feed metric (stock model SM-7, proposal-stock-model.md § Metrics to show the user): the
 * feed length that cuts air, move by move against the truth – a fed move removing less than
 * `AIR_REMOVAL` mm³ per mm of its length is in the air. Measured on a `CutGrid` in the moves' face
 * frame holding the material before them (exact at the cell centres; the removed volume is the
 * removed height × cell²), which the moves lower as they go. SM-11 shows it per operation.
 * Doc: docs/architecture/stock-model.md#the-air-feed-metric
 *
 * Pure, headless.
 */
import type { ArcMove, FeedRole, LineMove, Move, Vec3 } from '../toolpath/model'
import type { CutGrid } from '../toolpath/simulate'
import { expandDrill, feedLength } from '../toolpath/stats'
import type { ToolProfile } from '../toolpath/tool-profile'

/** A fed move removing less than this (mm³ per mm of feed) is in the air (the proposal's value). */
export const AIR_REMOVAL = 0.01

export interface AirFeed {
  /** Feed length (mm, 3D). */
  readonly feed: number
  /** Of `feed`, the moves removing less than `AIR_REMOVAL` per mm (mm). */
  readonly air: number
  /** Material removed (mm³). */
  readonly removed: number
  /** Of `air`, per move role (mm; a role with no air is absent). */
  readonly byRole: Readonly<Partial<Record<FeedRole, number>>>
}

/** Air fed at cutting feed: every fed move's air but the stay-down links' (at the link feed). */
export const cuttingAir = (a: AirFeed): number => a.air - (a.byRole.link ?? 0)

const addRoles = (
  a: AirFeed['byRole'],
  b: AirFeed['byRole'],
): Partial<Record<FeedRole, number>> => {
  const out: Partial<Record<FeedRole, number>> = { ...a }
  for (const [r, v] of Object.entries(b) as [FeedRole, number][]) out[r] = (out[r] ?? 0) + v
  return out
}

/** `a + b`. */
export const addAirFeed = (a: AirFeed, b: AirFeed): AirFeed => ({
  feed: a.feed + b.feed,
  air: a.air + b.air,
  removed: a.removed + b.removed,
  byRole: addRoles(a.byRole, b.byRole),
})

export const NO_AIR_FEED: AirFeed = { feed: 0, air: 0, removed: 0, byRole: {} }

/**
 * Sweeps `moves` (from `from`, the tip; undefined: from the first move's end) into `grid` move by
 * move and books each fed move's length as cutting or air. Rapids only move. `each` (SM-11's air
 * time and load) hears every fed move (drill cycles expanded) with its length and removal (mm³).
 */
export function airFeed(
  grid: CutGrid,
  profile: ToolProfile,
  from: Vec3 | undefined,
  moves: readonly Move[],
  each?: (m: LineMove | ArcMove, length: number, removed: number) => void,
): AirFeed {
  const area = grid.cell * grid.cell
  let feed = 0
  let air = 0
  let removed = 0
  const byRole: Partial<Record<FeedRole, number>> = {}
  let at = from
  const one = (m: Exclude<Move, { kind: 'drill' }>) => {
    if (m.kind === 'rapid' || m.kind === 'dwell' || at === undefined) {
      at = m.to
      return
    }
    const length = feedLength(at, m)
    grid.resetStats()
    at = grid.cut(profile, at, [m]) ?? m.to
    const v = grid.stats.height * area
    feed += length
    removed += v
    each?.(m, length, v)
    if (v < AIR_REMOVAL * length) {
      air += length
      byRole[m.role] = (byRole[m.role] ?? 0) + length
    }
  }
  for (const m of moves) {
    if (m.kind !== 'drill') one(m)
    else {
      if (at === undefined) at = [m.at[0], m.at[1], m.retract]
      for (const f of expandDrill(m)) one(f)
      at = [m.at[0], m.at[1], m.retract]
    }
  }
  return { feed, air, removed, byRole }
}
