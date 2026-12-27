/**
 * Which line, level and piece is which after a change (C3, SP4): lines and levels have ids, and
 * the cells before and after a change are matched by the sides of the lines they lie on, then by
 * the volume they share, so that plans, names and blanks stay with their piece. Pure.
 * Doc: docs/modes/split-parts.md#a-piece-keeps-its-plans
 */
import { regionArea } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import { isShapeLine, type SplitDTO, type SplitLineDTO } from '../part.dto'
import { EPS, type Cell } from './layout'

type Length = SplitDTO['margin']

const mmOf = (q: Length) => Number(BigInt(q.exact.num)) / Number(BigInt(q.exact.den))

/** The lines' ids; those of an old split follow from their order. */
export const lineIds = (split: Pick<SplitDTO, 'lines'>): string[] =>
  split.lines.map((l, i) => l.id ?? `cut${i + 1}`)

/** The levels' ids, likewise. */
export const levelIds = (split: Pick<SplitDTO, 'levels' | 'levelIds'>): string[] =>
  split.levels.map((_, i) => split.levelIds?.[i] ?? `level${i + 1}`)

/** The split with its ids written, an old one's as they follow from the order. */
export const withIds = (split: SplitDTO): SplitDTO => {
  const ids = lineIds(split)
  return {
    ...split,
    lines: split.lines.map((l, i) => ({ id: ids[i]!, ...l })),
    levelIds: levelIds(split),
  }
}

interface Cut {
  readonly id: string
  /** Cuts of one kind can be the same one moved. */
  readonly kind: string
  /** Its position (mm); a shape line has none. */
  readonly at: number
}

const cutOf = (l: SplitLineDTO, id: string): Cut =>
  isShapeLine(l) ? { id, kind: l.shape, at: 0 } : { id, kind: l.axis, at: mmOf(l.at) }

/** Each of `now`'s id: the same cut's before, else the nearest one's left over, else a new one. */
function carried(before: readonly Cut[], now: readonly Omit<Cut, 'id'>[], next: () => string) {
  const ids = new Array<string | undefined>(now.length).fill(undefined)
  const free = new Set(before)
  const pairs = now
    .flatMap((n, i) =>
      before
        .filter((b) => b.kind === n.kind)
        .map((b) => ({ i, b, distance: Math.abs(b.at - n.at) })),
    )
    .sort((p, q) => p.distance - q.distance)
  for (const { i, b } of pairs) {
    if (ids[i] !== undefined || !free.has(b)) continue
    ids[i] = b.id
    free.delete(b)
  }
  return ids.map((id) => id ?? next())
}

/** `split` as set, with the ids its lines and levels had in `prev`; `next`: a number never used. */
export function carryIds(
  prev: SplitDTO | undefined,
  split: SplitDTO,
  next: (prefix: 'cut' | 'level') => number,
): SplitDTO {
  const numbered = (prefix: 'cut' | 'level') => {
    let n = next(prefix)
    return () => `${prefix}${n++}`
  }
  const was = prev === undefined ? [] : lineIds(prev)
  const lines = carried(
    prev?.lines.map((l, i) => cutOf(l, was[i]!)) ?? [],
    split.lines.map((l) => cutOf(l, '')),
    numbered('cut'),
  )
  const levelsWere = prev === undefined ? [] : levelIds(prev)
  const level = (q: Length) => ({ kind: 'z', at: mmOf(q) })
  const levels = carried(
    prev?.levels.map((q, i) => ({ id: levelsWere[i]!, ...level(q) })) ?? [],
    split.levels.map(level),
    numbered('level'),
  )
  return {
    ...split,
    lines: split.lines.map((l, i) => ({ ...l, id: lines[i]! })),
    levelIds: levels,
  }
}

/** The cells of a split; without the split only their volumes say which is which. */
export interface CellsOf {
  readonly cells: readonly Cell[]
  readonly split?: SplitDTO
}

/** The side of every cut a cell lies on (`-`: below, or left of a shape line), by the cut's id. */
function sidesOf(cell: Cell, split: SplitDTO): Map<string, string> {
  const out = new Map<string, string>()
  const ids = lineIds(split)
  split.lines.forEach((l, i) => {
    const { rect, left } = cell
    const lower =
      left !== undefined
        ? left.has(i)
        : !isShapeLine(l) && (l.axis === 'x' ? rect.x1 : rect.y1) <= mmOf(l.at) + EPS
    out.set(ids[i]!, lower ? '-' : '+')
  })
  const levels = levelIds(split)
  split.levels.forEach((q, i) => out.set(levels[i]!, cell.band.zt <= mmOf(q) + EPS ? '-' : '+'))
  return out
}

/** The volume two cells share (mm³); a failed clip shares nothing. */
function shared(port: Region2dPort, a: Cell, b: Cell): number {
  const height = Math.min(a.band.zt, b.band.zt) - Math.max(a.band.zb, b.band.zb)
  if (height <= 0) return 0
  return port.intersect(a.region, b.region).mapOr(0, regionArea) * height
}

/** For each cell of `now`, the cell of `before` it is (undefined: a new one). */
export function matchCells(
  port: Region2dPort,
  before: CellsOf,
  now: CellsOf,
): (Cell | undefined)[] {
  const groups = new Map<string, { was: Cell[]; is: number[] }>()
  const both =
    before.split === undefined || now.split === undefined
      ? []
      : [...lineIds(before.split), ...levelIds(before.split)].filter((id) =>
          [...lineIds(now.split!), ...levelIds(now.split!)].includes(id),
        )
  const group = (cell: Cell, split: SplitDTO | undefined) => {
    const sides = split === undefined || both.length === 0 ? undefined : sidesOf(cell, split)
    const key = both.map((id) => sides?.get(id)).join('')
    const g = groups.get(key) ?? { was: [], is: [] }
    groups.set(key, g)
    return g
  }
  for (const c of before.cells) group(c, before.split).was.push(c)
  now.cells.forEach((c, i) => group(c, now.split).is.push(i))
  const out = new Array<Cell | undefined>(now.cells.length).fill(undefined)
  for (const { was, is } of groups.values()) {
    // the only one on its sides stays itself however far its lines moved
    if (both.length > 0 && was.length === 1 && is.length === 1) {
      out[is[0]!] = was[0]
      continue
    }
    const pairs = is
      .flatMap((i) => was.map((c) => ({ i, c, volume: shared(port, c, now.cells[i]!) })))
      .filter((p) => p.volume > 0)
      .sort((p, q) => q.volume - p.volume)
    const taken = new Set<Cell>()
    for (const { i, c } of pairs) {
      if (out[i] !== undefined || taken.has(c)) continue
      out[i] = c
      taken.add(c)
    }
  }
  return out
}
