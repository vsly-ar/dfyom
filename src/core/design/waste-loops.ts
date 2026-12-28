/**
 * What tells the waste of a sheet from the part in a compare with the reference model.
 * Doc: docs/modes/reference-tools.md#3-compare
 *
 * Headless.
 */
import type { Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { faceFrame, toPartFrame, type StockSize } from '../geometry/face'
import type { OperationGeometry } from '../geometry/model'
import { profileOutlines, shapeOutline } from '../geometry/outline'
import { flattenRegion } from '../geometry/prism'
import type { WasteLoops } from './reference-compare'

/** Between a profile's wall and where its slot's waste starts in a compare (mm). */
const WALL_CLEAR = 1e-3

/**
 * The outlines the through profiles of the top and bottom faces cut (DF90, DF1384), with the far
 * side of their slots, in the part frame's XY. With or without tabs: a part cut free tells the
 * frame of its neighbour from it too (each tabbed part used to be waste to the others). A profile
 * whose slot cannot be offset is left out: what it frees is then compared, not hidden.
 */
export function wasteLoops(
  ops: readonly OperationGeometry[],
  stock: StockSize,
  region2d: Region2dPort | undefined,
): WasteLoops {
  const loops: WasteLoops['loops'][number][] = []
  for (const op of ops) {
    if (op.kind !== 'profile' || op.side === 'on' || op.roughing === true) continue
    if (op.skin === undefined && op.depth !== undefined) continue
    const direction = op.direction ?? '+z'
    if ((direction !== '+z' && direction !== '-z') || op.plane !== undefined) continue
    const outside = op.side === 'outside'
    const frame = faceFrame(direction, stock)
    // seen from below the loop runs the other way round
    const place = (r: Region): [number, number][][] =>
      flattenRegion(r, outside ? 'grow' : 'shrink').map(({ points }) => {
        const q = points.map((p) => {
          const [x, y] = toPartFrame(frame, [p[0], p[1], 0])
          return [x, y] as [number, number]
        })
        return direction === '-z' ? q.reverse() : q
      })
    const zs = [op.onZ ?? 0, -stock.thickness].map((w) => toPartFrame(frame, [0, 0, w])[2])
    for (const view of profileOutlines(op)) {
      const outline = shapeOutline(view.shape)
      const outer = outline.kind === 'region' ? outline.region.pieces[0]?.outer : undefined
      if (outer === undefined) continue
      const wall: Region = { pieces: [{ outer, holes: [] }] }
      // a hair off the wall: a hole that opens on it keeps its mouth on the part's own surface
      const near = region2d?.offset(wall, outside ? -WALL_CLEAR : WALL_CLEAR)
      const far = region2d?.offset(wall, outside ? -op.slotWidth : op.slotWidth)
      if (near === undefined || near.isErr() || far === undefined || far.isErr()) continue
      loops.push({
        wall: place(near.unwrap()),
        far: place(far.unwrap()),
        outside,
        slot: [Math.min(...zs), Math.max(...zs)],
      })
    }
  }
  return { loops }
}
