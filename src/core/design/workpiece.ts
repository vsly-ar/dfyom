/**
 * The part frame and the workpiece view (stock and part PF1): a part's frame is the region of its
 * stock reserved for it; part zero is the frame's front-left top corner, so every operation
 * position is in the frame. The workpiece view puts the operations into stock coordinates (each
 * position moved by its face's shift), once, at the boundary to geometry, Plan and export.
 * Without a frame the part is its stock: the view is the part itself (same object), so geometry,
 * toolpaths and programs stay byte-identical.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf1
 */
import { None } from '../../shared/result'
import { Rational } from '../quantity/rational'
import { Quantity } from '../quantity/quantity'
import { Stock } from '../library/stock'
import {
  DIRECTION,
  faceFrame,
  type Direction,
  type FaceFrame,
  type StockSize,
} from '../geometry/face'
import type { Vec2 } from '../geometry/model'
import type { FaceRect } from '../geometry/open-sides'
import {
  CENTRE_ANCHOR,
  type Operation,
  type Part,
  type PartFrame,
  type Point,
  type Shape,
} from './operation'
import { frameBoxOf, SurfaceTable } from './surfaces'

/** The frame in stock coordinates (exact mm): its front-left corner and its size. */
export type FrameBox = ReturnType<typeof frameBoxOf>

/** The frame's box: absent `at` = centred in the stock; no frame = the whole stock. */
export function frameBox(frame: PartFrame | undefined, stock: Stock): FrameBox {
  return frameBoxOf(frame, stock.length.exact, stock.width.exact)
}

/** Is the box the whole stock (a frame that changes nothing)? */
export function isWholeStock(box: FrameBox, stock: Stock): boolean {
  return (
    box.x.equals(Rational.ZERO) &&
    box.y.equals(Rational.ZERO) &&
    box.length.equals(stock.length.exact) &&
    box.width.equals(stock.width.exact)
  )
}

/**
 * The shift `[du, dv]` from a position in the part frame's face frame of `direction` to the
 * stock's: the face frame's origin is the face's lower-left corner seen from outside, of the
 * frame's box (part) or of the stock's (design-v0.2.md § Face frame). Exact.
 */
export function faceShift(direction: Direction, box: FrameBox, stock: Stock): [Rational, Rational] {
  const { u, v } = DIRECTION[direction]
  const L = stock.length.exact
  const W = stock.width.exact
  // per axis: the frame's min and max minus the stock's (z: the frame spans the thickness)
  const dMin = [box.x, box.y, Rational.ZERO]
  const dMax = [box.x.add(box.length).sub(L), box.y.add(box.width).sub(W), Rational.ZERO]
  const along = (a: readonly number[]): Rational => {
    const i = a.findIndex((c) => c !== 0)
    return a[i]! > 0 ? dMin[i]! : dMax[i]!.neg()
  }
  return [along(u), along(v)]
}

/**
 * DF912: the shift `[du, dv]` (mm) from the part frame's face frame of `direction` to the stock's
 * (`faceShift`, workpiece.ts): `[0, 0]` without a frame or with one that is the whole stock.
 */
export function partFaceShift(
  l: { readonly part: Pick<Part, 'frame'>; readonly stock: Stock },
  direction: Direction,
): Vec2 {
  const frame = l.part.frame
  if (frame === undefined) return [0, 0]
  const box = frameBox(frame, l.stock)
  if (isWholeStock(box, l.stock)) return [0, 0]
  const [du, dv] = faceShift(direction, box, l.stock)
  return [du.toNumber(), dv.toNumber()]
}

/**
 * The face frame of `direction` with its origin at the part frame's face corner (moved by `shift`,
 * `partFaceShift`): what a reference read in it gives is in the part's face frame, where stored
 * operation positions are (PF1). The stock's own frame without a shift.
 */
export function partFaceFrame(direction: Direction, stock: StockSize, shift: Vec2): FaceFrame {
  const frame = faceFrame(direction, stock)
  if (shift[0] === 0 && shift[1] === 0) return frame
  const { origin: o, u, v } = frame
  const at = (i: number) => o[i]! + shift[0] * u[i]! + shift[1] * v[i]!
  return { ...frame, origin: [at(0), at(1), at(2)] }
}

/**
 * PF3: the part frame's rectangle in the face frame of `direction` (mm), where its sides are
 * open into the waste (docs/plans/proposal-stock-and-part.md#implementation-pf3). Only the top
 * and the bottom have one (the frame spans the thickness, PFQ1: on a side face the part's sides
 * are inside the stock); undefined without a frame or when the frame is the whole stock.
 */
export function partFace(
  frame: PartFrame | undefined,
  stock: Stock,
  direction: Direction,
): FaceRect | undefined {
  if (frame === undefined || (direction !== '+z' && direction !== '-z')) return undefined
  const box = frameBox(frame, stock)
  if (isWholeStock(box, stock)) return undefined
  const [du, dv] = faceShift(direction, box, stock)
  return {
    at: [du.toNumber(), dv.toNumber()],
    length: box.length.toNumber(),
    width: box.width.toNumber(),
  }
}

/** A stock-sized block the size of the frame (its thickness the stock's): what features fill. */
export function partBoxStock(stock: Stock, frame: PartFrame | undefined): Stock {
  if (frame === undefined) return stock
  const box = frameBox(frame, stock)
  if (box.length.equals(stock.length.exact) && box.width.equals(stock.width.exact)) return stock
  return Stock.create({
    name: stock.name,
    notes: stock.notes,
    shape: stock.shape,
    form: stock.form,
    length: frame.size[0],
    width: frame.size[1],
    thickness: stock.thickness,
    material: stock.material,
    flatness: stock.flatness,
  }).unwrapOr(stock)
}

function shifted(q: Quantity, d: Rational): Quantity {
  if (d.equals(Rational.ZERO)) return q
  // the source is display only; geometry reads `exact` (and `canonical`)
  return Quantity.create({
    kind: q.kind,
    source: q.source,
    defaultUnit: q.defaultUnit,
    exact: q.exact.add(d),
    tolerance: q.tolerance,
  }).unwrap()
}

const shiftPoint = (p: Point, d: readonly [Rational, Rational]): Point => [
  shifted(p[0], d[0]),
  shifted(p[1], d[1]),
]

function shiftShape<S extends Shape>(s: S, d: readonly [Rational, Rational]): S {
  return { ...s, center: shiftPoint(s.center, d) }
}

/**
 * One operation's positions moved by `d` (its face's shift). What is tied to the stock itself
 * stays: a band facing (from a stock edge), a whole-face facing, a chamfer on a stock edge or on
 * another operation's edge (that operation moves). Depths and levels never move.
 */
function shiftOperation(op: Operation, d: readonly [Rational, Rational]): Operation {
  switch (op.kind) {
    case 'facing':
      return op.region?.kind === 'shape'
        ? { ...op, region: { kind: 'shape', shape: shiftShape(op.region.shape, d) } }
        : op
    case 'pocket':
    case 'profile':
    case 'mark':
      return { ...op, shape: shiftShape(op.shape, d) } as Operation
    case 'surfaceFinish':
      return op.shape === undefined ? op : { ...op, shape: shiftShape(op.shape, d) }
    case 'drilling':
      return { ...op, center: shiftPoint(op.center, d) }
    case 'chamfer':
      return op.sourceEdge.isSome()
        ? {
            ...op,
            sourceEdge: op.sourceEdge.map((e) => ({
              shape: shiftShape(e.shape, d),
              within: { min: shiftPoint(e.within.min, d), max: shiftPoint(e.within.max, d) },
            })),
          }
        : op
    case 'line':
      return {
        ...op,
        paths: op.paths.map((p) =>
          p.kind === 'named'
            ? shiftShape(p, d)
            : p.kind === 'segment'
              ? { ...p, start: shiftPoint(p.start, d), end: shiftPoint(p.end, d) }
              : {
                  ...p,
                  start: shiftPoint(p.start, d),
                  through: shiftPoint(p.through, d),
                  end: shiftPoint(p.end, d),
                },
        ),
        within: op.within.map((w) => ({ min: shiftPoint(w.min, d), max: shiftPoint(w.max, d) })),
      }
  }
}

const memo = new WeakMap<Part, WeakMap<Stock, Part>>()

/** `like`'s kind, unit and tolerance at the exact value `exact` (display source: the number). */
function lengthAt(like: Quantity, exact: Rational): Quantity {
  return Quantity.create({
    kind: like.kind,
    source: like.source,
    defaultUnit: like.defaultUnit,
    exact,
    tolerance: like.tolerance,
  }).unwrap()
}

/**
 * PF3: a whole-face facing of the stock's top or bottom on a framed part faces the part frame
 * (its region the frame's rectangle, in stock coordinates of the face): the waste stays at the
 * stock's height, and the toolpath runs its overshoot past the frame into the waste (open sides
 * at the frame). A sloped facing keeps the whole face.
 */
function frameFacing(
  op: Extract<Operation, { kind: 'facing' }>,
  frame: PartFrame,
  box: FrameBox,
  stock: Stock,
  direction: Direction,
): Operation {
  const [du, dv] = faceShift(direction, box, stock)
  const half = Rational.create(1n, 2n).unwrap()
  const shape: Shape = {
    kind: 'rectangle',
    center: [
      lengthAt(frame.size[0], du.add(box.length.mul(half))),
      lengthAt(frame.size[1], dv.add(box.width.mul(half))),
    ],
    anchor: CENTRE_ANCHOR,
    length: lengthAt(frame.size[0], box.length),
    width: lengthAt(frame.size[1], box.width),
    cornerRadius: lengthAt(frame.size[0], Rational.ZERO),
    rotation: None,
  }
  return { ...op, region: { kind: 'shape', shape } }
}

/**
 * The workpiece view of a part: its operations in stock coordinates, no frame. A part without a
 * frame is returned as it is. An operation on a user plane keeps its position: a plane is a
 * tilted stock face, fixed to the stock (PF1 limit, proposal § Implementation (PF1)).
 */
export function workpiecePart(part: Part, stock: Stock): Part {
  if (part.frame === undefined) return part
  const cached = memo.get(part)?.get(stock)
  if (cached !== undefined) return cached
  const box = frameBox(part.frame, stock)
  const table = SurfaceTable.build(part.operations, stock, undefined, part.planes)
  const shifts = new Map<Direction, [Rational, Rational]>()
  const shiftOf = (d: Direction) => {
    let s = shifts.get(d)
    if (s === undefined) shifts.set(d, (s = faceShift(d, box, stock)))
    return s
  }
  const operations = part.operations.map((op) => {
    const e = table.get(op.on)
    if (e.isNone()) return op
    const entry = e.unwrap()
    if (entry.plane !== undefined) return op
    if (
      op.kind === 'facing' &&
      op.region === undefined &&
      op.slope === undefined &&
      (op.on === 'stock.top' || op.on === 'stock.bottom') &&
      !isWholeStock(box, stock)
    )
      return frameFacing(op, part.frame!, box, stock, entry.direction)
    return shiftOperation(op, shiftOf(entry.direction))
  })
  const { frame: _frame, ...rest } = part
  const out: Part = { ...rest, operations }
  let byStock = memo.get(part)
  if (byStock === undefined) memo.set(part, (byStock = new WeakMap()))
  byStock.set(stock, out)
  return out
}

/**
 * Hardening DF916: the inverse of `workpiecePart` for operations held in stock coordinates (a plan
 * of several parts' merged part): `part`'s operations moved back into its frame by their face's
 * shift, exactly (rationals). A whole-face facing that `workpiecePart` gave the frame's region is
 * not undone here (its region stays; the caller knows the design's). Without a frame, `part`.
 */
export function framePart(part: Part, stock: Stock): Part {
  if (part.frame === undefined) return part
  const box = frameBox(part.frame, stock)
  const table = SurfaceTable.build(part.operations, stock, undefined, part.planes)
  const operations = part.operations.map((op) => {
    const e = table.get(op.on)
    if (e.isNone() || e.unwrap().plane !== undefined) return op
    const [du, dv] = faceShift(e.unwrap().direction, box, stock)
    return shiftOperation(op, [du.neg(), dv.neg()])
  })
  return { ...part, operations }
}
