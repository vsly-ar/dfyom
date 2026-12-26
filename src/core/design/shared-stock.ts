/**
 * Shared stock (stock and part PF5): several parts of one project on one stock, each in its own
 * frame. The parts stay records (PFQ3 (a)); a `workpieces/<id>.json` record names the shared
 * stock snapshot, and every part on it keeps `stock` equal to it, so whatever reads a part's stock
 * reads the shared one. Here: the parts on a workpiece, a part's neighbours (the other parts'
 * frames on its stock) and a free spot for a new part; the workpiece's geometry is in
 * workpiece-geometry.ts.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf5
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { Stock } from '../library/stock'
import type { ProjectDoc } from '../project/document'
import { frameFromDTO } from './operation'
import type { PartDTO } from './part.dto'
import { frameBoxOf } from './surfaces'

/** A rectangle of the stock's top (stock coordinates, mm): a part frame. */
export interface StockRect {
  readonly x: number
  readonly y: number
  readonly length: number
  readonly width: number
}

/** Another part on the same stock: its id, name and frame (the whole stock without one). */
export interface Neighbour {
  readonly id: string
  readonly name: string
  readonly rect: StockRect
  /** DIR1: where the part is outside its frame, by its Clones (copies-outside.ts); absent: nowhere. */
  readonly copies?: (port?: Region2dPort) => readonly StockRect[]
}

/** The rectangles `neighbours` take of the stock: each one's frame and its copies outside it. */
export const neighbourRects = (
  neighbours: readonly Neighbour[],
  port?: Region2dPort,
): readonly StockRect[] => neighbours.flatMap((n) => [n.rect, ...(n.copies?.(port) ?? [])])

/** The parts on workpiece `workpieceId`, in document order. */
export function partsOnWorkpiece(
  doc: Pick<ProjectDoc, 'parts'>,
  workpieceId: string,
): readonly PartDTO[] {
  return Object.values(doc.parts).filter((p) => p.workpiece === workpieceId)
}

/** A part's frame on `stock` as a rectangle (mm); the whole stock without a frame. */
export function frameRectOf(part: Pick<PartDTO, 'frame'>, stock: Stock): StockRect {
  const frame = frameFromDTO(part.frame).unwrapOr(undefined)
  const box = frameBoxOf(frame, stock.length.exact, stock.width.exact)
  return {
    x: box.x.toNumber(),
    y: box.y.toNumber(),
    length: box.length.toNumber(),
    width: box.width.toNumber(),
  }
}

/**
 * The other parts on `part`'s shared stock with their frames (none on its own stock). A part
 * without a frame on a shared stock covers the whole stock.
 */
export function neighboursOf(
  doc: Pick<ProjectDoc, 'parts'>,
  part: Pick<PartDTO, 'id' | 'workpiece'>,
  stock: Stock,
): readonly Neighbour[] {
  if (part.workpiece === undefined) return []
  return partsOnWorkpiece(doc, part.workpiece)
    .filter((p) => p.id !== part.id)
    .map((p) => ({ id: p.id, name: p.name, rect: frameRectOf(p, stock) }))
}

/** Slack of the overlap tests (mm): frames are exact, cut outlines float64. */
const EPS = 1e-6

/** The overlap of two rectangles (mm, both sides above `EPS`), or undefined. */
export function overlapOf(a: StockRect, b: StockRect): StockRect | undefined {
  const x0 = Math.max(a.x, b.x)
  const y0 = Math.max(a.y, b.y)
  const x1 = Math.min(a.x + a.length, b.x + b.length)
  const y1 = Math.min(a.y + a.width, b.y + b.width)
  if (x1 - x0 <= EPS || y1 - y0 <= EPS) return undefined
  return { x: x0, y: y0, length: x1 - x0, width: y1 - y0 }
}

/**
 * Where a new part of `size` goes on a stock of `L` × `W` beside the frames `taken` (mm): its
 * front-left corner. Tried in order: `gap` right of each frame (front-aligned), `gap` behind each
 * frame (left-aligned), then the stock's front-left corner inset by `gap`; the first that stays
 * `gap` inside the stock and `gap` clear of every frame. Undefined when none fits.
 */
export function freeSpot(
  L: number,
  W: number,
  taken: readonly StockRect[],
  size: readonly [number, number],
  gap: number,
): [number, number] | undefined {
  const [l, w] = size
  const candidates: [number, number][] = [
    ...taken.map((r): [number, number] => [r.x + r.length + gap, r.y]),
    ...taken.map((r): [number, number] => [r.x, r.y + r.width + gap]),
    [gap, gap],
  ]
  const fits = ([x, y]: [number, number]) =>
    x >= gap - EPS &&
    y >= gap - EPS &&
    x + l <= L - gap + EPS &&
    y + w <= W - gap + EPS &&
    taken.every(
      (r) =>
        overlapOf({ x: x - gap, y: y - gap, length: l + 2 * gap, width: w + 2 * gap }, r) ===
        undefined,
    )
  return candidates.find(fits)
}
