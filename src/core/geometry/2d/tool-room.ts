/**
 * Where a tool's centre may be in a region, piece by piece: a tool a hair wider than a piece still
 * enters it (`slack`), whatever the other pieces take (DF1399: equal pieces that differ by
 * rounding). Doc: docs/modes/plan-v0.3.md#equal-regions-df1399
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import type { Vec2 } from '../model'
import { regionContains } from './measure'
import { chainBounds, type Region, type RegionPiece } from './model'
import type { Region2dPort } from './port'

export interface ToolRoom {
  /** The tool-centre region of every piece the tool enters. */
  readonly centres: Region
  /** The pieces it enters at its full radius. */
  readonly entered: readonly RegionPiece[]
  /** Those it enters only `slack` smaller. */
  readonly tight: readonly RegionPiece[]
  /** Those it does not enter. */
  readonly missed: readonly RegionPiece[]
}

/** The room of a tool of radius `R` in `region`; `slack` ≥ 0 off the radius where it needs it. */
export function toolRoom(
  port: Region2dPort,
  region: Region,
  R: number,
  slack: number,
): AppResult<ToolRoom> {
  const whole = port.offset(region, R)
  if (whole.isErr()) return Err(whole.unwrapErr())
  const centres: RegionPiece[] = [...whole.unwrap().pieces]
  const starts = centres.map((q) => q.outer.elements[0]!.a)
  const entered: RegionPiece[] = []
  const tight: RegionPiece[] = []
  const missed: RegionPiece[] = []
  for (const piece of region.pieces) {
    if (region.pieces.length === 1 ? starts.length > 0 : holdsOne(piece, starts)) {
      entered.push(piece)
      continue
    }
    const r = port.offset({ pieces: [piece] }, R - slack)
    if (r.isErr()) return Err(r.unwrapErr())
    const got = r.unwrap().pieces
    if (got.length === 0) missed.push(piece)
    else {
      tight.push(piece)
      for (const p of got) centres.push(p)
    }
  }
  return Ok({ centres: { pieces: centres }, entered, tight, missed })
}

/** Whether one of `points` lies in `piece`. */
export function holdsOne(piece: RegionPiece, points: readonly Vec2[]): boolean {
  const { min, max } = chainBounds(piece.outer.elements)!
  const one: Region = { pieces: [piece] }
  return points.some(
    (p) =>
      p[0] >= min[0] &&
      p[0] <= max[0] &&
      p[1] >= min[1] &&
      p[1] <= max[1] &&
      regionContains(one, p),
  )
}
