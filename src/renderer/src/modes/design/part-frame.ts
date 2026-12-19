// The part frame in Design (stock and part PF2): the frame as Design draws it (a rectangle in stock
// coordinates, mm), the face shift every overlay drawn from stored positions takes (operations are
// stored in the part frame, the mesh is the workpiece's, in stock coordinates), the Stock and part
// dialog's start values (PFQ4: the stock less 5 mm per side, centred) and the viewport drag of the
// frame (move and resize, snapped to the stock's edges and centre).
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf2, docs/conventions/ui.md#stock-dialog-df11df13
import type { Stock } from '../../../../core/library/stock'
import type { PartFrame, Operation } from '../../../../core/design/operation'
import type { SurfaceTable } from '../../../../core/design/surfaces'
import { faceShift, frameBox, isWholeStock } from '../../../../core/design/workpiece'
import type { Direction } from '../../../../core/geometry/face'
import type { FrameDrag, FrameRect } from '../../viewport/frame-drag'

export type { FrameRect }

/** The part's frame as a rectangle; undefined when the part is its whole stock (no frame). */
export function frameRect(frame: PartFrame | undefined, stock: Stock): FrameRect | undefined {
  if (frame === undefined) return undefined
  const box = frameBox(frame, stock)
  if (isWholeStock(box, stock)) return undefined
  return {
    x: box.x.toNumber(),
    y: box.y.toNumber(),
    length: box.length.toNumber(),
    width: box.width.toNumber(),
  }
}

// ── the face shift of a part's surface table ──────────────────────────────────────────────

interface Registered {
  readonly shift: (d: Direction) => readonly [number, number]
  readonly rect: FrameRect
}
const registry = new WeakMap<SurfaceTable, Registered>()
const NONE: readonly [number, number] = [0, 0]

/**
 * Registers the part frame of the part `table` was built for (model.ts `designPart`): every face
 * looked up through it (`surfaceFace`) is then the part's face frame, its origin moved by the
 * face's shift (workpiece.ts `faceShift`), so stored positions draw where the workpiece cuts them.
 */
export function registerFrame(
  table: SurfaceTable,
  stock: Stock,
  frame: PartFrame | undefined,
): void {
  const rect = frameRect(frame, stock)
  if (rect === undefined) return
  const box = frameBox(frame, stock)
  const memo = new Map<Direction, readonly [number, number]>()
  registry.set(table, {
    rect,
    shift: (d) => {
      let s = memo.get(d)
      if (s === undefined) {
        const [du, dv] = faceShift(d, box, stock)
        memo.set(d, (s = [du.toNumber(), dv.toNumber()]))
      }
      return s
    },
  })
}

/** The face shift `[du, dv]` (mm) of `direction` in the part `table` belongs to; 0 without a frame. */
export function tableShift(table: SurfaceTable, direction: Direction): readonly [number, number] {
  return registry.get(table)?.shift(direction) ?? NONE
}

/** The part frame registered for `table` (stock coordinates); undefined without one. */
export function tableFrame(table: SurfaceTable): FrameRect | undefined {
  return registry.get(table)?.rect
}

/**
 * What stays on the stock when the frame moves (workpiece.ts `shiftOperation`): a band facing
 * (from a stock edge) and a whole-face facing of a side face, a floor or a sloped one. Drawn in
 * the stock's face frame. PF3: a whole-face facing of the stock's top or bottom faces the part
 * frame (`isFrameFacing`), drawn on it.
 */
export function isStockTied(op: Operation): boolean {
  return op.kind === 'facing' && op.region?.kind !== 'shape' && !isFrameFacing(op)
}

/** PF3 (workpiece.ts `frameFacing`): a whole-face facing that faces a framed part's frame. */
export function isFrameFacing(op: Operation): boolean {
  return (
    op.kind === 'facing' &&
    op.region === undefined &&
    op.slope === undefined &&
    (op.on === 'stock.top' || op.on === 'stock.bottom')
  )
}

// ── the Stock and part dialog ─────────────────────────────────────────────────────────────

/** PFQ4: a new part's margin per side (mm): 5 mm, 0.2″ in an inch project. */
export const NEW_PART_MARGIN: Readonly<Record<'mm' | 'inch', number>> = { mm: 5, inch: 5.08 }

/**
 * A new part's size (PFQ4, mm): the stock less the margin per side; the whole stock when that
 * would leave less than twice the margin.
 */
export function newPartSize(length: number, width: number, units: 'mm' | 'inch'): [number, number] {
  const m = 2 * NEW_PART_MARGIN[units]
  return length > 2 * m && width > 2 * m ? [length - m, width - m] : [length, width]
}

/**
 * The `design.part.update { frame }` of a dragged frame (sizes in the project's units): the whole
 * stock removes the frame (`null`), a centred one is sent without its corner (`at: null`, it
 * follows the stock).
 */
export function frameArg(
  d: FrameDrag,
  L: number,
  W: number,
  units: 'mm' | 'inch',
): { size: [string, string]; at: [string, string] | null } | null {
  const eps = 1e-9
  if (
    Math.abs(d.x) < eps &&
    Math.abs(d.y) < eps &&
    Math.abs(d.length - L) < eps &&
    Math.abs(d.width - W) < eps
  )
    return null
  const q = (mm: number) => bareLength(mm, units)
  return {
    size: [q(d.length), q(d.width)],
    at: d.centred ? null : [q(d.x), q(d.y)],
  }
}

/** A length (mm) as a bare number in the project's units: "120", "4.7244" (inch, 4 decimals). */
export function bareLength(mm: number, units: 'mm' | 'inch'): string {
  const v = units === 'mm' ? mm : mm / 25.4
  const s = v.toFixed(units === 'mm' ? 3 : 4)
  const t = s.replace(/0+$/, '').replace(/\.$/, '')
  return t === '-0' ? '0' : t
}

/** "120 × 80": the frame's size in the project's units (the navigator line, the viewport). */
export function frameSizeText(r: FrameRect, units: 'mm' | 'inch'): string {
  return `${bareLength(r.length, units)} × ${bareLength(r.width, units)}`
}
