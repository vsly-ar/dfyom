/**
 * Measuring the bed's holes with the spindle (hardening DF198 BH7): Run's Machine settings ›
 * Bed holes takes the spindle's position in the placement frame (mm from the travel's left/front
 * ends, `MPos − travelMin`, the frame of the pattern, BQ2 (a)) as Grid 1's first hole, and checks
 * a far hole of its first row or column against the typed pitch: how far off the far hole is, the
 * pitch that fits, and the skew across the row or column (the model is axis-aligned).
 * Doc: docs/modes/bed-hole-pattern.md#1-define-the-pattern-library-and-run,
 * docs/modes/bed-hole-pattern.md#implementation-notes-bh7
 *
 * Pure and headless.
 */
import type { XY } from '../library/bed'
import type { Vec3 } from '../toolpath/model'
import { travelRange, type TravelFrame } from './grbl/envelope'

/** A pattern skewed against the axes by more than this over its span (mm) warns. */
export const BED_SKEW_TOLERANCE = 0.2

/** What `bedSpot` reads of the run status. */
export interface BedSpotStatus {
  readonly connection: { readonly state: string }
  readonly homed: boolean
  readonly positionUnverified?: boolean | undefined
  readonly state: string
  readonly mpos: Vec3 | readonly number[]
  readonly envelope?: TravelFrame | undefined
}

/** Why the spindle's position cannot be taken as a hole's. */
export type BedSpotRefusal = 'notConnected' | 'notHomed' | 'notIdle' | 'noTravel'

/** The spindle's position in the placement frame, or why not. */
export type BedSpot =
  | { readonly at: XY<number>; readonly refused?: undefined }
  | { readonly at?: undefined; readonly refused: BedSpotRefusal }

const r3 = (v: number): number => Math.round(v * 1000) / 1000 || 0

/**
 * The spindle's X/Y in the placement frame: `MPos − travelMin` per axis (rounded to 0.001 mm, the
 * report's resolution). Refused unhomed (machine positions count from power-up), with the position
 * unverified after a limit switch, while moving (a position taken mid-jog is not where the bit
 * stops), and until the controller reported its travel.
 */
export function bedSpot(status: BedSpotStatus): BedSpot {
  if (status.connection.state !== 'open') return { refused: 'notConnected' }
  if (!status.homed || status.positionUnverified === true) return { refused: 'notHomed' }
  if (status.state !== 'Idle') return { refused: 'notIdle' }
  const env = status.envelope
  if (env === undefined) return { refused: 'noTravel' }
  const at = (i: 0 | 1) => r3((status.mpos[i] ?? 0) - travelRange(env, i)[0])
  return { at: [at(0), at(1)] }
}

/** A grid in mm, as `checkFarHole` takes it. */
export interface MeasureGrid {
  readonly at: XY<number>
  readonly pitch: XY<number>
  readonly count: XY<number>
}

/** What a far-hole check found. */
export type FarHoleCheck =
  | {
      readonly ok: true
      /** The first row (`x`: the spot is a column further right) or the first column (`y`). */
      readonly axis: 'x' | 'y'
      /** How many pitches from the first hole (≥ 1). */
      readonly index: number
      /** The spot less where the typed pitch puts that hole (mm). */
      readonly off: XY<number>
      /** The pitch along `axis` that puts the hole at the spot (mm, 0.001). */
      readonly pitchFit: number
      /** The columns (or rows) the grid needs to reach the spot, when more than typed. */
      readonly countFit?: number | undefined
      /** Across the row (or column) over its span: the skew (mm, signed). */
      readonly skew: number
      /** `|skew| > BED_SKEW_TOLERANCE`. */
      readonly skewed: boolean
    }
  | {
      readonly ok: false
      /** `first`: within half a pitch of the first hole; `offLine`: not on its row or column. */
      readonly why: 'first' | 'offLine'
    }

/**
 * Checks the spot as a hole of the grid's first row or first column, whichever it lies further
 * along: the hole is the nearest by the typed pitch (so any hole of the row counts, the farthest
 * measures best), its offset from where the typed pitch puts it, the pitch that fits
 * (`(spot − first) / index`), and the skew: how far the spot lies across the row (or column), over
 * the span from the first hole. A spot more than half a pitch off the row and the column is
 * `offLine` (a hole elsewhere cannot tell a pitch from a skew).
 */
export function checkFarHole(grid: MeasureGrid, spot: XY<number>): FarHoleCheck {
  const d: XY<number> = [spot[0] - grid.at[0], spot[1] - grid.at[1]]
  const along = Math.abs(d[0] / grid.pitch[0]) >= Math.abs(d[1] / grid.pitch[1]) ? 0 : 1
  const across = along === 0 ? 1 : 0
  const index = Math.round(d[along] / grid.pitch[along])
  // index 0: within half a pitch along, so (the larger share) within half a pitch across too
  if (index === 0) return { ok: false, why: 'first' }
  // left of or in front of the first hole, or between rows (columns)
  if (index < 0 || Math.abs(d[across]) * 2 >= grid.pitch[across])
    return { ok: false, why: 'offLine' }
  const off: [number, number] = [0, 0]
  off[along] = r3(d[along] - index * grid.pitch[along])
  off[across] = r3(d[across])
  const skew = off[across]
  return {
    ok: true,
    axis: along === 0 ? 'x' : 'y',
    index,
    off,
    pitchFit: r3(d[along] / index),
    ...(index + 1 > grid.count[along] ? { countFit: index + 1 } : {}),
    skew,
    skewed: Math.abs(skew) > BED_SKEW_TOLERANCE,
  }
}
