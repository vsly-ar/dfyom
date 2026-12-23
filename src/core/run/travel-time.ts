/**
 * How long GRBL takes for a straight move at the machine's own rates, and the reply limits that
 * follow from it (hardening DF1220). GRBL says `ok` to a `G0`/`G1`/`$J=` once it is planned, so a
 * later line that waits for the motion before it (`G38.x`, `G4`, `M3`, `G10`) is answered only when
 * that motion has ended: its limit counts the travel still running.
 * Doc: docs/architecture/grbl.md#reply-limits-and-travel-df1220
 */
import type { Vec3 } from '../toolpath/model'

/** Added to a move's own time: what every command gets for its reply. */
export const REPLY_MARGIN_MS = 10_000
/** GRBL's defaults, for a controller that reported no `$110`–`$112` or `$120`–`$122`. */
const DEFAULT_RATE = 500
const DEFAULT_ACCELERATION = 10

export interface TravelMove {
  readonly from: Vec3
  readonly to: Vec3
  /** mm/min; absent: a rapid (`G0`). */
  readonly feed?: number | undefined
  /** `G38.x` and `$J=`: GRBL applies no feed override to them. */
  readonly noOverride?: boolean
}

/** The overrides in effect, percent. */
export interface TravelOverrides {
  readonly feed: number
  readonly rapid: number
}

/** ms from standstill to standstill (exact for a move that reaches its speed, longer otherwise). */
export function travelMs(
  move: TravelMove,
  settings: Readonly<Record<string, number>>,
  overrides: TravelOverrides = { feed: 100, rapid: 100 },
): number {
  const d = [0, 1, 2].map((i) => Math.abs(move.to[i]! - move.from[i]!))
  const length = Math.hypot(...d)
  if (!(length > 1e-9)) return 0
  /** The axis limits along the way: the slowest axis for its share of it. */
  const along = (first: number, fallback: number) =>
    Math.min(
      ...d.flatMap((v, i) => {
        const limit = settings[String(first + i)]
        return v === 0 ? [] : [((limit !== undefined && limit > 0 ? limit : fallback) * length) / v]
      }),
    )
  const rate = along(110, DEFAULT_RATE)
  const speed =
    move.feed === undefined
      ? (rate * overrides.rapid) / 100
      : Math.min(rate, move.noOverride === true ? move.feed : (move.feed * overrides.feed) / 100)
  return (length / speed) * 60_000 + (speed / 60 / along(120, DEFAULT_ACCELERATION)) * 1000
}

/**
 * The travel GRBL has planned and not necessarily ended, for one routine's lines: `planned` for a
 * move, `awaited` for a line answered only at standstill. Both give the line's reply limit.
 */
export class QueuedTravel {
  private owed = 0

  constructor(
    private readonly ms: (move: TravelMove) => number,
    /** Where the last planned move ends (MPos). */
    public at: Vec3,
  ) {}

  /** The limit of a move that is acknowledged when planned; its travel is owed from here on. */
  planned(to: Vec3, feed?: number): number {
    this.owed += this.ms({ from: this.at, to, feed })
    this.at = to
    return this.owed + REPLY_MARGIN_MS
  }

  /** The limit of a line that waits for the travel owed; `probe`: a `G38.x` that then moves. */
  awaited(probe?: { readonly to: Vec3; readonly feed: number }): number {
    const own =
      probe === undefined
        ? 0
        : this.ms({ from: this.at, to: probe.to, feed: probe.feed, noOverride: true })
    const limit = this.owed + own + REPLY_MARGIN_MS
    this.owed = 0
    if (probe !== undefined) this.at = probe.to
    return limit
  }
}
