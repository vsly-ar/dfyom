/**
 * The part frame's DFM findings (stock and part PF1): never refusals, as after a stock change
 * (DF95). `dfm.partOutsideStock` (the frame leaves the stock), `dfm.outsidePart` (an operation's
 * outline lies partly outside the frame), `dfm.outlineMismatch` (the one outline is a rectangle
 * other than the frame, alpha UXD-05) and `dfm.notCutFree` (info: nothing cuts the part free
 * of a larger stock), `dfm.outsideBar` (its long edges lie outside a round bar, DF1532). A part
 * without a frame has none.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf1
 */
import { barDrop, isBar } from '../geometry/stock-shape'
import { line, regionArea, type Loop } from '../geometry/2d/model'
import { boxAbove } from '../geometry/plane'
import { shapeOutline } from '../geometry/outline'
import type { Region2dPort } from '../geometry/2d/port'
import { faceFrame, toPartFrame, type Direction, type StockSize } from '../geometry/face'
import type { DfmWarning, OperationGeometry, PartGeometryInput, Placement } from '../geometry/model'
import { faceRectangle, type FaceRect } from '../geometry/open-sides'
import { operationFootprint } from '../toolpath/widen-slot'
import type { Stock } from '../library/stock'
import { isThroughLine, type Operation, type Part } from './operation'
import { cutRect, ofTheStock, sideBottom } from './copies-outside'
import { outline } from './placed'
import { overlapOf, type Neighbour, type StockRect } from './shared-stock'
import { frameBox, isWholeStock } from './workpiece'

const mm = (v: number): string => String(+v.toFixed(2))

/** Slack of the containment tests (mm): positions are exact, outlines float64. */
const EPS = 1e-6

/** Does the part's outline get cut free: a through outside profile or a cut-off Line? */
const cutsFree = (op: Operation): boolean =>
  (op.kind === 'profile' && op.side === 'outside' && op.depth.isNone()) || isThroughLine(op)

/** The outline may leave the border by this much (mm): entered sizes are rounded. */
const BORDER_SLACK = 0.1

/**
 * The outline the part's border is compared with: the only cut that frees the part, a rectangle
 * along X and Y from the top or bottom. Any other form is the part's own, and several outlines or
 * a cut-off have no one border.
 */
function borderOutline(ops: readonly Operation[], input: PartGeometryInput): string | undefined {
  const [only, ...more] = ops.filter(cutsFree)
  if (only?.kind !== 'profile' || more.length > 0) return undefined
  const mine = input.operations.filter((g) => g.id === only.id)
  const g = mine[0]
  if (mine.length !== 1 || g?.kind !== 'profile' || g.plane !== undefined) return undefined
  const direction = g.direction ?? '+z'
  const flat = direction === '+z' || direction === '-z'
  return flat && g.shape.contour.kind === 'rectangle' ? g.id : undefined
}

/**
 * DF1532: how far (mm, along Z) the corners of the part's section lie outside the round bar: its
 * frame across the bar, between the floors its top and bottom are faced to. 0 when all lie inside,
 * and for a part as wide as the bar: it keeps the round.
 * Doc: docs/architecture/library.md#shape-df1532
 */
function outsideBar(framed: Part, input: PartGeometryInput, y0: number, y1: number): number {
  const R = input.stock.width / 2
  if (y0 <= EPS && y1 >= 2 * R - EPS) return 0
  // (a whole-face facing reaches the part frame only: its geometry has a region there)
  const whole = new Set(
    framed.operations.flatMap((o) => (o.kind === 'facing' && o.region === undefined ? [o.id] : [])),
  )
  const faced = (d: Direction): number =>
    Math.max(
      0,
      ...input.operations.map((g) =>
        g.kind === 'facing' &&
        whole.has(g.id) &&
        g.plane === undefined &&
        (g.direction ?? '+z') === d
          ? g.depth
          : 0,
      ),
    )
  const drop = Math.max(barDrop(R, y0 - R), barDrop(R, y1 - R))
  return Math.max(0, drop - Math.min(faced('+z'), faced('-z')))
}

/**
 * `framed`: the part with its frame (the stored positions); `workpiece`: its operations in stock
 * coordinates, `input` their geometry (workpiece.ts).
 */
export function frameFindings(
  framed: Part,
  workpiece: Part,
  stock: Stock,
  input: PartGeometryInput,
): DfmWarning[] {
  if (framed.frame === undefined) return []
  const box = frameBox(framed.frame, stock)
  const x0 = box.x.toNumber()
  const y0 = box.y.toNumber()
  const x1 = x0 + box.length.toNumber()
  const y1 = y0 + box.width.toNumber()
  const L = stock.length.canonical
  const W = stock.width.canonical
  const size = { x: x0, y: y0, length: x1 - x0, width: y1 - y0 }
  const out: DfmWarning[] = []
  if (x0 < -EPS || y0 < -EPS || x1 > L + EPS || y1 > W + EPS)
    out.push({
      code: 'dfm.partOutsideStock',
      severity: 'warning',
      message: `${framed.id}: the part frame leaves the stock`,
      operation: framed.id,
      parameter: 'frame',
      params: { ...size, stockLength: L, stockWidth: W },
    })
  const missing = isBar(input.stock) ? outsideBar(framed, input, y0, y1) : 0
  if (missing > BORDER_SLACK)
    out.push({
      code: 'dfm.outsideBar',
      severity: 'warning',
      message: `${framed.id}: the part's long edges lie up to ${mm(missing)} mm outside the round bar`,
      operation: framed.id,
      parameter: 'frame',
      params: { ...size, depth: missing, diameter: W },
    })
  const border = borderOutline(workpiece.operations, input)
  const ops = new Map(workpiece.operations.map((o) => [o.id, o]))
  for (const g of input.operations) {
    const op = ops.get(g.id)
    if (op === undefined || ofTheStock(op) || g.plane !== undefined) continue
    const direction = g.direction ?? '+z'
    const b = outline(g, input.stock)
    const frame = faceFrame(direction, input.stock)
    const xs: number[] = []
    const ys: number[] = []
    for (const u of [b.min[0], b.max[0]])
      for (const v of [b.min[1], b.max[1]]) {
        const p = toPartFrame(frame, [u, v, 0])
        xs.push(p[0])
        ys.push(p[1])
      }
    if (g.id === border) {
      const at = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const
      const off = Math.max(...[x0, y0, x1, y1].map((v, i) => Math.abs(v - at[i]!)))
      if (off > BORDER_SLACK) {
        const outlined = { outlineLength: at[2] - at[0], outlineWidth: at[3] - at[1] }
        out.push({
          code: 'dfm.outlineMismatch',
          severity: 'warning',
          message: `${op.id}: the outline (${mm(outlined.outlineLength)} × ${mm(outlined.outlineWidth)} mm) is not on the part's border (${mm(size.length)} × ${mm(size.width)} mm): what is cut out is the outline`,
          operation: op.id,
          params: { ...size, ...outlined, off, fix: 'matchPart' },
        })
      }
      continue
    }
    // only the axes in the face: a side face spans the thickness and one of X, Y
    const axes: [number[], number, number][] = []
    if (direction !== '+x' && direction !== '-x') axes.push([xs, x0, x1])
    if (direction !== '+y' && direction !== '-y') axes.push([ys, y0, y1])
    const inside = axes.every(
      ([c, lo, hi]) => Math.min(...c) >= lo - EPS && Math.max(...c) <= hi + EPS,
    )
    const apart = axes.some(
      ([c, lo, hi]) => Math.max(...c) <= lo + EPS || Math.min(...c) >= hi - EPS,
    )
    // wholly inside: the part's; wholly outside: a cut in the waste
    if (inside || apart) continue
    out.push({
      code: 'dfm.outsidePart',
      severity: 'warning',
      message: `${op.id}: it lies partly outside the part frame`,
      operation: op.id,
      params: { ...size },
    })
  }
  if (!isWholeStock(box, stock) && !workpiece.operations.some(cutsFree))
    out.push({
      code: 'dfm.notCutFree',
      severity: 'info',
      message: `${framed.id}: nothing cuts the part free of the stock; add an outline (an outside profile on the part frame)`,
      operation: framed.id,
      parameter: 'frame',
      params: { ...size, fix: 'addOutline' },
    })
  return out
}

/**
 * The shared-stock findings (stock and part PF5, DF918): `dfm.partsOverlap` (warning, on the part:
 * its frame overlaps another part's on the same stock, or a copy
 * of that part beside its frame, DIR1) and `dfm.cutsOtherPart` (warning, on the
 * operation: what it cuts enters another part's frame or copy). On the top or bottom, what a cut takes is
 * its footprint with `region2d` (a pocket's region, a profile's loop with its slot, a hole's disc;
 * else, and for facings and roughing, its bounding box); on a side face, the box it takes into the
 * stock (its outline on the face, down to its depth; through: across the stock). The reach band of
 * a cut open into the waste is not counted: the plan keeps it out of the other frames (PF6,
 * DF917). On a user plane, what it takes is its region down to its floor, along the plane's normal
 * (DF918). Never refusals. `framed` is the part with
 * its frame; `input` the workpiece's geometry.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf6
 */
export function neighbourFindings(
  framed: Part,
  stock: Stock,
  input: PartGeometryInput,
  neighbours: readonly Neighbour[],
  region2d?: Region2dPort,
): DfmWarning[] {
  if (neighbours.length === 0) return []
  const box = frameBox(framed.frame, stock)
  const own: StockRect = {
    x: box.x.toNumber(),
    y: box.y.toNumber(),
    length: box.length.toNumber(),
    width: box.width.toNumber(),
  }
  const out: DfmWarning[] = []
  // DIR1: its frame, then its copies beside it
  const rects = new Map(neighbours.map((n) => [n, [n.rect, ...(n.copies?.(region2d) ?? [])]]))
  for (const n of neighbours) {
    const o = rects
      .get(n)!
      .map((r) => overlapOf(own, r))
      .find((x) => x !== undefined)
    if (o === undefined) continue
    out.push({
      code: 'dfm.partsOverlap',
      severity: 'warning',
      message: `${framed.id}: the part frame overlaps ${n.name}'s on the shared stock`,
      operation: framed.id,
      parameter: 'frame',
      params: { part: n.id, partName: n.name, ...o },
    })
  }
  for (const g of input.operations) {
    for (const n of neighbours) {
      if (!rects.get(n)!.some((r) => cutEnters(g, input.stock, r, region2d))) continue
      out.push({
        code: 'dfm.cutsOtherPart',
        severity: 'warning',
        message: `${g.id}: it cuts into ${n.name}, another part on the shared stock`,
        operation: g.id,
        params: { part: n.id, partName: n.name },
      })
    }
  }
  return out
}

/** Area (mm²) below which a footprint only touches a frame. */
const TOUCH = 1e-6

/** Does what `g` cuts enter the neighbour's frame `rect` (stock coordinates)? */
export function cutEnters(
  g: OperationGeometry,
  stock: StockSize,
  rect: StockRect,
  port: Region2dPort | undefined,
): boolean {
  if (g.plane !== undefined) return planeCutEnters(g, g.plane.frame, stock, rect, port)
  const cut = cutRect(g, stock)
  if (cut === undefined || overlapOf(cut, rect) === undefined) return false
  const direction = g.direction ?? '+z'
  const top = direction === '+z' || direction === '-z'
  if (!top || port === undefined || g.kind === 'facing') return true
  // the footprint, face frame, against the neighbour's frame read in the face frame
  const footprint = operationFootprint(port, g)
  if (footprint.isErr() || footprint.unwrap() === undefined) return true
  return port
    .intersect(footprint.unwrap()!, faceRectangle(rectOnFace(rect, direction, stock)))
    .mapOr(true, (i) => regionArea(i) > TOUCH)
}

/**
 * DF918: does a cut on a user plane enter `rect`, over the stock's whole thickness? The part of
 * that block above the cut's floor, seen along the plane's normal, against the cut's region
 * (without `port` its box; a whole-plane facing takes all of it).
 */
function planeCutEnters(
  g: OperationGeometry,
  frame: Placement,
  stock: StockSize,
  rect: StockRect,
  port: Region2dPort | undefined,
): boolean {
  const over = boxAbove(
    frame,
    {
      lo: [rect.x, rect.y, -stock.thickness],
      hi: [rect.x + rect.length, rect.y + rect.width, 0],
    },
    sideBottom(g) ?? -Infinity,
  )
  if (over.length === 0) return false
  if (g.kind === 'facing' && g.region === undefined) return true
  const loop: Loop = {
    elements: over.map((p, i) => line(p, over[(i + 1) % over.length]!)),
  }
  const drawn = g.kind === 'facing' ? shapeOutline(g.region!) : undefined
  const footprint =
    drawn?.kind === 'region'
      ? drawn.region
      : port === undefined
        ? undefined
        : operationFootprint(port, g).unwrapOr(undefined)
  if (port !== undefined && footprint !== undefined)
    return port
      .intersect(footprint, { pieces: [{ outer: loop, holes: [] }] })
      .mapOr(true, (i) => regionArea(i) > TOUCH)
  const b = outline(g, stock)
  const box = {
    x: Math.min(...over.map((p) => p[0])),
    y: Math.min(...over.map((p) => p[1])),
    length: 0,
    width: 0,
  }
  box.length = Math.max(...over.map((p) => p[0])) - box.x
  box.width = Math.max(...over.map((p) => p[1])) - box.y
  const own = { x: b.min[0], y: b.min[1], length: b.max[0] - b.min[0], width: b.max[1] - b.min[1] }
  return overlapOf(own, box) !== undefined
}

/** A rectangle of the stock's top (stock coordinates) in the face frame of `direction` (±z). */
export function rectOnFace(rect: StockRect, direction: Direction, stock: StockSize): FaceRect {
  const frame = faceFrame(direction, stock)
  const us: number[] = []
  const vs: number[] = []
  for (const x of [rect.x, rect.x + rect.length])
    for (const y of [rect.y, rect.y + rect.width]) {
      const d = [x - frame.origin[0], y - frame.origin[1], -frame.origin[2]]
      us.push(d[0]! * frame.u[0] + d[1]! * frame.u[1] + d[2]! * frame.u[2])
      vs.push(d[0]! * frame.v[0] + d[1]! * frame.v[1] + d[2]! * frame.v[2])
    }
  return {
    at: [Math.min(...us), Math.min(...vs)],
    length: Math.max(...us) - Math.min(...us),
    width: Math.max(...vs) - Math.min(...vs),
  }
}
