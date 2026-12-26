/**
 * SP4: pieces are known by their number, and a new line, level or outline can give a number to
 * another part of the source. `movedPieces` finds the numbers whose piece is then another one, so
 * that a plan (or a name of its own) made for one piece never ends up on another. Pure.
 * Doc: docs/modes/split-parts.md#a-piece-keeps-its-plans
 */
import { regionArea } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import type { Cell } from './layout'

/** The volume two cells share (mm³). */
function shared(port: Region2dPort, a: Cell, b: Cell): number {
  const height = Math.min(a.band.zt, b.band.zt) - Math.max(a.band.zb, b.band.zb)
  if (height <= 0) return 0
  // a failed clip counts as nothing shared: the change is then refused, never let through
  return port.intersect(a.region, b.region).mapOr(0, regionArea) * height
}

/** The cell of `among` that shares most with `cell`; undefined: none does. */
function mostOf(port: Region2dPort, cell: Cell, among: readonly Cell[]): number | undefined {
  let best: { n: number; volume: number } | undefined
  for (const c of among) {
    const volume = shared(port, cell, c)
    if (volume > (best?.volume ?? 0)) best = { n: c.n, volume }
  }
  return best?.n
}

/**
 * The numbers of `numbers` that are another piece in `now` than in `before`. A piece stays itself
 * when most of it comes from the piece of its number, or most of that one went to it: cutting a
 * piece in two leaves its number to a part of it, moving a line leaves both.
 */
export function movedPieces(
  port: Region2dPort,
  before: readonly Cell[],
  now: readonly Cell[],
  numbers: readonly number[],
): number[] {
  return numbers.filter((n) => {
    const was = before.find((c) => c.n === n)
    const is = now.find((c) => c.n === n)
    if (was === undefined || is === undefined) return false
    return mostOf(port, is, before) !== n && mostOf(port, was, now) !== n
  })
}
