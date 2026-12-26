/**
 * DIR1: where a part is on its shared stock outside its frame. Clones, or operations drawn in the
 * waste, put whole copies of a part beside its frame; another part planned alone must keep out of
 * them as it does of the frame. Each operation gives a box of the stock's top: a through outside
 * profile what it frees (its outline, not its slot, which two parts may share), another operation
 * what it cuts when that is wholly outside the frame (one partly outside has its own finding,
 * `dfm.outsidePart`). Facings of the stock and chamfers give none: they are the stock's, or on an
 * edge that is counted already.
 * Doc: docs/plans/proposal-stock-and-part.md#copies-outside-the-frame-dir1
 */
import type { Region2dPort } from '../geometry/2d/port'
import { faceFrame, localStock, toPartFrame, type StockSize } from '../geometry/face'
import type { OperationGeometry } from '../geometry/model'
import { outlinesPart } from '../geometry/model'
import { lineMaxDepth } from '../geometry/line'
import { Stock } from '../library/stock'
import type { ProjectDoc } from '../project/document'
import { enabledPart } from './disabled'
import { baseOf, isFrozenRecord, snapshotFromRecord } from './frozen-memo'
import { toGeometryInput } from './geometry-input'
import { partFromDTO, type Operation } from './operation'
import type { PartDTO } from './part.dto'
import { outline } from './placed'
import { frameRectOf, overlapOf, type StockRect } from './shared-stock'

/** Slack (mm): positions are exact, outlines float64. */
const EPS = 1e-6

/** Cuts that belong to the stock, not to a part: a whole-face or band facing, an edge chamfer. */
export const ofTheStock = (op: Operation): boolean =>
  op.kind === 'chamfer' || (op.kind === 'facing' && op.region?.kind !== 'shape')

/**
 * The box of the stock's top `g` cuts, or with `slot` false what its outline holds; undefined on
 * a user plane.
 */
export function cutRect(
  g: OperationGeometry,
  stock: StockSize,
  slot = true,
): StockRect | undefined {
  if (g.plane !== undefined) return undefined
  const direction = g.direction ?? '+z'
  const frame = faceFrame(direction, stock)
  const b = outline(g, stock)
  const grow =
    !slot || g.kind !== 'profile'
      ? 0
      : g.side === 'outside'
        ? g.slotWidth
        : g.side === 'on'
          ? g.slotWidth / 2
          : 0
  // the depth it takes into the stock along the face normal (face frame w, ≤ 0)
  const depth = localStock(direction, stock).thickness
  const top = direction === '+z' || direction === '-z'
  const w0 = top ? -depth : Math.max(-depth, sideBottom(g) ?? -Infinity)
  const xs: number[] = []
  const ys: number[] = []
  for (const u of [b.min[0] - grow, b.max[0] + grow])
    for (const v of [b.min[1] - grow, b.max[1] + grow])
      for (const w of [0, w0]) {
        const p = toPartFrame(frame, [u, v, w])
        xs.push(p[0])
        ys.push(p[1])
      }
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    length: Math.max(...xs) - Math.min(...xs),
    width: Math.max(...ys) - Math.min(...ys),
  }
}

/** How far a cut goes below its face (its frame's w, < 0); undefined: through (or not known). */
export function sideBottom(g: OperationGeometry): number | undefined {
  switch (g.kind) {
    case 'pocket':
      return g.through === true ? undefined : g.onZ - g.depth
    case 'drilling': {
      const b = g.bottom
      if (b.kind === 'through') return undefined
      const tip =
        b.kind === 'drillPoint' && b.pointAngle < 180
          ? g.diameter / 2 / Math.tan((b.pointAngle * Math.PI) / 360)
          : 0
      return g.onZ - b.depth - tip
    }
    case 'profile':
      return g.depth === undefined ? undefined : -g.depth
    case 'facing':
      return -g.depth
    case 'line':
      return g.onZ - lineMaxDepth(g)
    default:
      return undefined
  }
}

const within = (a: StockRect, b: StockRect): boolean =>
  a.x >= b.x - EPS &&
  a.y >= b.y - EPS &&
  a.x + a.length <= b.x + b.length + EPS &&
  a.y + a.width <= b.y + b.width + EPS

/** Kept per committed record: asked for at every design change and for every plan. */
const kept = new WeakMap<
  object,
  { snapshots: object; port: Region2dPort | undefined; rects: readonly StockRect[] }
>()

/**
 * The boxes (stock coordinates, mm) of `record` outside its own frame, none inside another. None
 * for a part without a frame (it has the whole stock) and for one whose geometry cannot be made
 * (its own error says so).
 */
export function copiesOutside(
  doc: Pick<ProjectDoc, 'snapshots'>,
  record: PartDTO,
  port?: Region2dPort,
): readonly StockRect[] {
  if (record.frame === undefined) return []
  const dto = baseOf(record)
  const snapshots = baseOf(doc.snapshots)
  const known = kept.get(dto)
  if (known?.snapshots === snapshots && known.port === port) return known.rects
  const rects = made(snapshots, dto, port)
  if (isFrozenRecord(dto) && isFrozenRecord(snapshots)) kept.set(dto, { snapshots, port, rects })
  return rects
}

function made(
  snapshots: ProjectDoc['snapshots'],
  dto: PartDTO,
  port: Region2dPort | undefined,
): readonly StockRect[] {
  const snap = Object.hasOwn(snapshots, dto.stock) ? snapshots[dto.stock] : undefined
  if (snap === undefined) return []
  const stock = snapshotFromRecord(snap).mapOr<unknown>(undefined, (x) => x.values)
  const read = partFromDTO(enabledPart(dto))
  if (read.isErr() || !(stock instanceof Stock)) return []
  const part = read.unwrap()
  const geometry = toGeometryInput(part, stock, port, snapshots)
  if (geometry.isErr()) return []
  const input = geometry.unwrap()
  return boxesOutside(part.operations, input.operations, input.stock, frameRectOf(dto, stock))
}

/**
 * The boxes of `geometry` (of `operations`, on the stock) outside the part's `frame`, none inside
 * another.
 */
export function boxesOutside(
  operations: readonly Operation[],
  geometry: Iterable<OperationGeometry>,
  stock: StockSize,
  frame: StockRect,
): readonly StockRect[] {
  const ops = new Map(operations.map((o) => [o.id, o]))
  const found: StockRect[] = []
  for (const g of geometry) {
    const op = ops.get(g.id)
    if (op === undefined || ofTheStock(op)) continue
    if (g.kind === 'surfaceFinish' && g.shape === undefined && g.floor === undefined) continue
    const frees = g.kind === 'profile' && g.side === 'outside' && outlinesPart(g)
    const r = cutRect(g, stock, !frees)
    if (r === undefined || r.length <= EPS || r.width <= EPS) continue
    if (frees ? within(r, frame) : overlapOf(r, frame) !== undefined) continue
    found.push(r)
  }
  return outermost(found)
}

/** `rects` without those inside another. */
export function outermost(rects: readonly StockRect[]): readonly StockRect[] {
  const found = [...rects].sort((a, b) => b.length * b.width - a.length * a.width)
  const out: StockRect[] = []
  for (const r of found) if (!out.some((o) => within(r, o))) out.push(r)
  return out
}
