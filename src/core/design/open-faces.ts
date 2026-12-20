/**
 * Hardening DF911: the pockets whose sides Design takes as open on the part frame (the waste past
 * it), for its DFM checks, tool fit and automatic tool choice. Only where Plan's toolpath opens
 * them, by Plan's own rule (`toolpath/requests/waste.ts`); wherever Plan may keep them closed, or
 * Design cannot tell, they stay walls: never a real wall taken for an open side.
 * Doc: docs/plans/proposal-stock-and-part.md#open-sides-in-design-df911
 */
import { localStock, type Direction } from '../geometry/face'
import {
  isAnalyticOperation,
  type OperationGeometry,
  type PartGeometryInput,
} from '../geometry/model'
import { openReach, type FaceRect } from '../geometry/open-sides'
import { pocketRegion } from '../geometry/outline'
import type { Region2dPort } from '../geometry/2d/port'
import type { Stock } from '../library/stock'
import {
  frameWaste,
  openFaceFor,
  openFaceOf,
  othersNear,
  slotFrameOf,
} from '../toolpath/requests/waste'
import { rectOnFace } from './frame-findings'
import type { Part } from './operation'
import { outline } from './placed'
import type { Neighbour } from './shared-stock'
import { partFace } from './workpiece'

/** The open rectangle of each pocket that has one, by operation id. */
export type PocketSides = ReadonlyMap<string, FaceRect>

type Pocket = Extract<OperationGeometry, { kind: 'pocket' }>

const EPS = 1e-6
/** Another part's frame this near (mm) keeps a pocket closed: the reach of a 1 inch tool. */
const OTHERS_REACH = openReach(25.4 / 2, 0)

/** The bounds of an operation on its face as a rectangle (mm). */
function boundsOn(g: OperationGeometry, input: PartGeometryInput): FaceRect {
  const b = outline(g, input.stock)
  return { at: b.min, length: b.max[0] - b.min[0], width: b.max[1] - b.min[1] }
}

/**
 * Whether another cut from the same face may clear part of pocket `g` first (Plan's partial cover,
 * which keeps the stock's open sides): it starts above `g`'s floor, goes below its start, and
 * their bounds overlap.
 */
function mayPartlyClear(o: OperationGeometry, g: Pocket, floor: number, input: PartGeometryInput) {
  if (o.id === g.id || (o.direction ?? '+z') !== (g.direction ?? '+z') || o.plane !== undefined)
    return false
  let top = 0
  let bottom: number
  switch (o.kind) {
    case 'pocket':
      if (o.roughing === true) return false
      top = o.onZ
      bottom = o.through === true ? -Infinity : o.onZ - o.depth
      break
    case 'drilling':
      top = o.onZ
      bottom = -Infinity
      break
    case 'facing':
      // a facing down to the pocket's own start clears nothing of it
      bottom = -o.depth
      break
    case 'profile':
      // a through outline is cut last
      if (o.depth === undefined) return false
      bottom = -o.depth
      break
    default:
      return false
  }
  if (top <= floor + EPS || bottom >= g.onZ - EPS) return false
  return othersNear(boundsOn(g, input), [boundsOn(o, input)], 0)
}

/**
 * The pockets of `framed` (its geometry `input`) that open into the waste, each with the part
 * frame's rectangle in its face frame. Closed (absent): a side face, a user plane, a sloped floor;
 * a floor down to the tabs or onion skin that hold the part, or a part held from another face; a
 * pocket on a floor with a roughing pass (its rest is cut from there); one another cut may partly
 * clear; one near another part's frame on the shared stock; one wholly in the waste. Where the slot
 * rule's ends stay closed though the sides open (DF943, `slotFrameOf`), a sharp v0.1 rectangle it
 * may cut is closed too, and any other pocket's rectangle says so (`slotsClosed`).
 */
export function pocketSides(
  framed: Pick<Part, 'frame'>,
  stock: Stock,
  input: PartGeometryInput,
  neighbours: readonly Neighbour[] = [],
  port?: Region2dPort,
): PocketSides {
  const out = new Map<string, FaceRect>()
  if (framed.frame === undefined) return out
  for (const g of input.operations) {
    if (g.kind !== 'pocket' || g.plane !== undefined || g.slope !== undefined) continue
    const direction: Direction = g.direction ?? '+z'
    const face = partFace(framed.frame, stock, direction)
    if (face === undefined) continue
    const local = localStock(direction, input.stock)
    const floor = g.through === true ? -(g.throughDepth ?? local.thickness) : g.onZ - g.depth
    const waste = frameWaste(face, direction, input.operations, local)
    const asked = openFaceOf(waste, local, 0, floor, undefined, false)
    if (!asked.waste) continue
    const own = boundsOn(g, input)
    const opened =
      port === undefined
        ? { waste: othersNear(own, [face], 0) }
        : openFaceFor(port, pocketRegion(g).region, asked, local)
    if (!opened.waste) continue
    const others = neighbours.map((n) => rectOnFace(n.rect, direction, input.stock))
    if (othersNear(own, others, OTHERS_REACH)) continue
    if (g.onZ < -EPS && input.operations.some((o) => 'roughingOf' in o && o.roughingOf === g.id))
      continue
    if (input.operations.some((o) => mayPartlyClear(o, g, floor, input))) continue
    const slotsClosed = slotFrameOf(waste, local, 0, floor, undefined, false) === undefined
    if (slotsClosed && mayBeSlot(g, own, local)) continue
    out.set(g.id, slotsClosed ? { ...face, slotsClosed } : face)
  }
  return out
}

/** A sharp v0.1 rectangle the slot rule may take: through, or reaching the stock edge. */
function mayBeSlot(g: Pocket, own: FaceRect, stock: FaceRect): boolean {
  const c = g.shape.contour
  if (!isAnalyticOperation(g) || c.kind !== 'rectangle' || c.cornerRadius > EPS) return false
  const [x, y] = own.at!
  return (
    g.through === true ||
    x <= EPS ||
    y <= EPS ||
    x + own.length >= stock.length - EPS ||
    y + own.width >= stock.width - EPS
  )
}
