// DF890: where each plane is drawn. A plane sloped floors use is drawn through a slope (the floor's
// own plane: `slopeOffset` along its normal), with that floor's shallowest line as its start line;
// a plane with no sloped floor is drawn from its hinge. Which slope: the selected sloped
// operation's; on the selected plane each of its slopes (one sheet per offset, up to 4, then the
// first only); else the first in design order. Pure, memoized per part record.
// Doc: docs/plans/proposal-plane-placement.md#draw-it-through-its-slope
import { toGeometryInput } from '../../../../core/design/geometry-input'
import { faceFrame, type StockSize } from '../../../../core/geometry/face'
import { applyPlacement, unapplyPlacement, type Vec2 } from '../../../../core/geometry/model'
import {
  planeFrame,
  slopeOffset,
  type PlaneGeometry,
  type PlaneHinge,
} from '../../../../core/geometry/plane'
import type { SlopeFlip } from '../../../../core/geometry/slope'
import { slopeHinge } from '../../../../core/design/plane'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import type { DesignPart } from './model'
import { planeGeometryOf } from './plane-view'

/** The most sheets the selected plane is drawn with; past it, the first only. */
export const MAX_SHEETS = 4

/** A plane drawn through a sloped floor (plane frame). */
export interface SlopeSheet {
  /** The sloped operation. */
  readonly operation: string
  /** The floor's w along the plane's normal. */
  readonly offset: number
  /** A point of the floor's shallowest line (plane frame u, v at w = offset). */
  readonly start: Vec2
  /**
   * DF1194: the hinge its floor falls from, when a mirrored Clones instance's differs from the
   * plane's: the sheet is drawn (and `offset`, `start` read) with it.
   */
  readonly hinge?: PlaneHinge
}

type Doc = DesignPart['doc']

/**
 * By part record, with the document read: a plan edit changes nothing here, and drew them again at
 * each step of a plan field (hardening DF1212).
 */
const cache = new WeakMap<
  DesignPart['dto'],
  { doc: Doc; port: boolean; sheets: Map<string, SlopeSheet[]> }
>()

/** Whether two revisions differ in nothing but their plans (records are shared by identity). */
function samePartsOf(a: Doc, b: Doc): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof Doc)[])
  return a === b || [...keys].every((k) => k === 'plans' || a[k] === b[k])
}

/** Per plane id, the sheets of the sloped floors on it in design order (empty map: none). */
export function slopeSheets(
  part: DesignPart,
  port: Region2dPort | undefined,
): ReadonlyMap<string, readonly SlopeSheet[]> {
  const hit = cache.get(part.dto)
  if (hit?.port === (port !== undefined) && samePartsOf(hit.doc, part.doc)) return hit.sheets
  const sheets = new Map<string, SlopeSheet[]>()
  cache.set(part.dto, { doc: part.doc, port: port !== undefined, sheets })
  const loaded = part.loaded
  const planes = part.dto.planes ?? []
  if (loaded === undefined || planes.length === 0) return sheets
  const users = part.dto.operations.filter(
    (o) => (o.kind === 'pocket' || o.kind === 'facing') && o.slope !== undefined,
  )
  if (users.length === 0) return sheets
  const input = toGeometryInput(loaded.part, loaded.stock, port, loaded.snapshots)
  if (input.isErr()) return sheets
  const stock = input.unwrap().stock
  for (const g of input.unwrap().operations) {
    if ((g.kind !== 'pocket' && g.kind !== 'facing') || g.slope === undefined) continue
    const dto = users.find((o) => o.id === g.id) as { readonly slope?: string } | undefined
    const plane = planes.find((p) => p.id === dto?.slope)
    if (plane === undefined) continue
    const hinge = slopeHinge(dto as { readonly slopeFlip?: SlopeFlip }, plane)
    const geometry = { ...planeGeometryOf(plane), hinge }
    if (!(geometry.angle > 0 && geometry.angle < 90)) continue
    // the shallowest point's z in the face frame: the depth is read there
    const top = g.kind === 'pocket' ? g.onZ - g.depth : -g.depth
    const sheet = sheetOf(geometry, stock, g.slope, top, g.id)
    if (sheet === undefined) continue
    const list = sheets.get(plane.id) ?? []
    list.push(hinge === plane.hinge ? sheet : { ...sheet, hinge })
    sheets.set(plane.id, list)
  }
  return sheets
}

/** The sheet of a floor `z = z0 + gradient · (u, v)` whose shallowest z is `top`. */
function sheetOf(
  g: PlaneGeometry,
  stock: StockSize,
  slope: { readonly gradient: Vec2; readonly z0: number },
  top: number,
  operation: string,
): SlopeSheet | undefined {
  const [gu, gv] = slope.gradient
  const g2 = gu * gu + gv * gv
  if (!(g2 > 0)) return undefined
  // the point of the shallowest line nearest the face frame's origin: z0 + gradient · p = top
  const k = (top - slope.z0) / g2
  const p = applyPlacement(faceFrame(g.face, stock), [k * gu, k * gv, top])
  const q = unapplyPlacement(planeFrame(g, stock), p)
  return { operation, offset: slopeOffset(g, stock, slope), start: [q[0], q[1]] }
}

/**
 * The sheets a plane is drawn with: none (from the hinge) without sloped floors; the selected
 * operation's; on the selected plane every distinct offset (up to `MAX_SHEETS`, then the first);
 * else the first.
 */
export function shownSheets(
  sheets: readonly SlopeSheet[],
  selectedOperation: string | null,
  planeSelected: boolean,
): readonly SlopeSheet[] {
  if (sheets.length === 0) return []
  const chosen = sheets.find((s) => s.operation === selectedOperation)
  if (chosen !== undefined) return [chosen]
  if (!planeSelected) return [sheets[0]!]
  const distinct: SlopeSheet[] = []
  for (const s of sheets)
    if (!distinct.some((d) => d.hinge === s.hinge && Math.abs(d.offset - s.offset) < 1e-6))
      distinct.push(s)
  return distinct.length <= MAX_SHEETS ? distinct : [distinct[0]!]
}
