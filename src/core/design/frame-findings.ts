/**
 * The part frame's DFM findings (stock and part PF1): never refusals, as after a stock change
 * (DF95). `dfm.partOutsideStock` (the frame leaves the stock), `dfm.outsidePart` (an operation's
 * outline lies partly outside the frame) and `dfm.notCutFree` (info: nothing cuts the part free
 * of a larger stock). A part without a frame has none.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf1
 */
import { faceFrame, toPartFrame } from '../geometry/face'
import type { DfmWarning, PartGeometryInput } from '../geometry/model'
import type { Stock } from '../library/stock'
import { isThroughLine, type Operation, type Part } from './operation'
import { outline } from './placed'
import { overlapOf, type Neighbour, type StockRect } from './shared-stock'
import { frameBox, isWholeStock } from './workpiece'

/** Slack of the containment tests (mm): positions are exact, outlines float64. */
const EPS = 1e-6

/** Cuts that belong to the stock, not to a part: a whole-face or band facing, an edge chamfer. */
const ofTheStock = (op: Operation): boolean =>
  op.kind === 'chamfer' || (op.kind === 'facing' && op.region?.kind !== 'shape')

/** Does the part's outline get cut free: a through outside profile or a cut-off Line? */
const cutsFree = (op: Operation): boolean =>
  (op.kind === 'profile' && op.side === 'outside' && op.depth.isNone()) || isThroughLine(op)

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
 * The shared-stock findings (stock and part PF5): `dfm.partsOverlap` (warning, on the part: its
 * frame overlaps another part's on the same stock) and `dfm.cutsOtherPart` (warning, on the
 * operation: what it cuts enters another part's frame). What a cut takes, by its bounding box on
 * the top or bottom (stock coordinates): its outline, a profile's slot, and where it reaches its
 * own frame's side (open into the waste, PF3) the reach band past it, r (1 + √½) of its tool
 * (`toolDiameter`; none known: the outline only). Side faces and user planes are not checked.
 * Never refusals. `framed` is the part with its frame; `input` the workpiece's geometry.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf5
 */
export function neighbourFindings(
  framed: Part,
  stock: Stock,
  input: PartGeometryInput,
  neighbours: readonly Neighbour[],
  toolDiameter: (operationId: string) => number | undefined,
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
  for (const n of neighbours) {
    const o = overlapOf(own, n.rect)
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
  const [fx0, fy0, fx1, fy1] = [own.x, own.y, own.x + own.length, own.y + own.width]
  for (const g of input.operations) {
    const direction = g.direction ?? '+z'
    if ((direction !== '+z' && direction !== '-z') || g.plane !== undefined) continue
    const b = outline(g, input.stock)
    const slot =
      g.kind === 'profile'
        ? g.side === 'outside'
          ? g.slotWidth
          : g.side === 'on'
            ? g.slotWidth / 2
            : 0
        : 0
    const frame = faceFrame(direction, input.stock)
    const xs: number[] = []
    const ys: number[] = []
    for (const u of [b.min[0] - slot, b.max[0] + slot])
      for (const v of [b.min[1] - slot, b.max[1] + slot]) {
        const p = toPartFrame(frame, [u, v, 0])
        xs.push(p[0])
        ys.push(p[1])
      }
    let [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
    // open into the waste where it reaches its frame's side: the reach band past that side
    const d = g.kind === 'pocket' || g.kind === 'facing' ? toolDiameter(g.id) : undefined
    if (d !== undefined) {
      const reach = (d / 2) * (1 + Math.SQRT1_2)
      if (x0 <= fx0 + EPS) x0 -= reach
      if (y0 <= fy0 + EPS) y0 -= reach
      if (x1 >= fx1 - EPS) x1 += reach
      if (y1 >= fy1 - EPS) y1 += reach
    }
    const cut: StockRect = { x: x0, y: y0, length: x1 - x0, width: y1 - y0 }
    for (const n of neighbours) {
      if (overlapOf(cut, n.rect) === undefined) continue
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
