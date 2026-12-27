/**
 * DF1462: a cut on the top, the bottom or a side of the stock that the design puts into another
 * part on it is refused before anything is generated, as one on a user plane is
 * (plane-neighbours.ts): the overcut check cannot see it, as the evaluated part has the same cut in
 * it. Only what enters the other part as designed counts, so parts may share a slot in the waste
 * between them:
 *
 * - a part planned together: inside its outline (its through outside profiles), less what falls
 *   out of it (its through pockets and inside profiles);
 * - a part planned together without an outline: its frame less the slot width. Its cuts beside the
 *   frame do not count: they may be in the waste;
 * - a part left out, of which the plan knows only frames, its own and those of its copies (DIR1):
 *   each less the slot width.
 *
 * Doc: docs/plans/proposal-stock-and-part.md#a-cut-on-a-face-into-another-part-df1462
 */
import { cutRect } from '../design/copies-outside'
import { type StockRect } from '../design/shared-stock'
import type { StockSize } from '../geometry/face'
import { EMPTY_REGION, regionArea, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { outlinesPart, type OperationGeometry } from '../geometry/model'
import { faceRectangle } from '../geometry/open-sides'
import { profileLoops, shapeOutline } from '../geometry/outline'
import { frameMap, mapRegion } from '../geometry/through-depth'
import type { AppResult } from '../../shared/result'
import { Ok } from '../../shared/result'
import { operationFootprint } from '../toolpath/widen-slot'
import type { PlanWarning } from './checks'
import type { LoadedPlan } from './plan'
import { partIndexOf } from './plan-parts'
import { placesOnStock } from './plane-neighbours'
import { planGeometry } from './through'

/** A slot along the other part's edge may touch it: this much (mm) of its rim does not count. */
const RIM = 0.01
/** An overlap below this (mm²) is rounding. */
const TOUCH = 1e-4

type Profile = Extract<OperationGeometry, { kind: 'profile' }>

const isTop = (g: OperationGeometry): boolean => (g.direction ?? '+z') === '+z'
const isFlat = (g: OperationGeometry): boolean => isTop(g) || g.direction === '-z'

/** What the profile's loops hold, in its face frame. */
const held = (g: Profile, port: Region2dPort): AppResult<Region> =>
  port.normalise(profileLoops(g).region.pieces.map((p) => p.outer))

/** A region of `g`'s face (top or bottom) in stock coordinates. */
const onStock = (r: Region, g: OperationGeometry, stock: StockSize): Region =>
  isTop(g) ? r : mapRegion(r, frameMap(g.direction ?? '+z', '+z', stock))

/**
 * What `g` cuts of the stock's top (stock coordinates); undefined for what is not a cut of its own
 * (a roughing pass, an edge chamfer, a mark) or belongs to the stock (a whole-face facing).
 */
function cutArea(
  g: OperationGeometry,
  stock: StockSize,
  port: Region2dPort,
): AppResult<Region | undefined> {
  if (g.kind === 'mark' || g.kind === 'surfaceFinish' || g.kind === 'chamfer') return Ok(undefined)
  if (!isFlat(g)) {
    const r = cutRect(g, stock)
    return Ok(r === undefined ? undefined : rectangle(r))
  }
  const area = (): AppResult<Region | undefined> => {
    if (g.kind === 'facing') {
      const drawn = g.region === undefined ? undefined : shapeOutline(g.region)
      return Ok(drawn?.kind === 'region' ? drawn.region : undefined)
    }
    if (g.kind !== 'profile' || g.roughing === true || !profileLoops(g).closed)
      return operationFootprint(port, g)
    // the slot alone: what a profile goes round stays
    return held(g, port).andThen((loop) => {
      const [out, into] = {
        outside: [g.slotWidth, 0],
        on: [g.slotWidth / 2, g.slotWidth / 2],
        inside: [0, g.slotWidth],
      }[g.side] as [number, number]
      return port
        .offset(loop, -out)
        .andThen((outer) =>
          port.offset(loop, into).andThen((inner) => port.difference(outer, inner)),
        )
    })
  }
  return area().map((r) => (r === undefined ? undefined : onStock(r, g, stock)))
}

const rectangle = (r: StockRect, less = 0): Region =>
  Math.min(r.length, r.width) <= 2 * less
    ? EMPTY_REGION
    : faceRectangle({ at: [r.x, r.y], length: r.length, width: r.width }, less)

/** Part `i` of the plan as designed, from its outline; undefined without one. */
function outlined(
  geometry: readonly OperationGeometry[],
  stock: StockSize,
  port: Region2dPort,
): AppResult<Region> | undefined {
  const flat = geometry.filter(isFlat)
  const frees = flat.filter(
    (g): g is Profile =>
      g.kind === 'profile' && g.side === 'outside' && g.roughing !== true && outlinesPart(g),
  )
  if (frees.length === 0) return undefined
  const all = (
    start: AppResult<Region>,
    gs: readonly OperationGeometry[],
    op: 'union' | 'difference',
  ) =>
    gs.reduce(
      (sum, g) =>
        sum.andThen((s) =>
          (g.kind === 'profile' ? held(g, port) : operationFootprint(port, g)).andThen((r) =>
            r === undefined ? Ok(s) : port[op](s, onStock(r, g, stock)),
          ),
        ),
      start,
    )
  const outline = all(Ok(EMPTY_REGION), frees, 'union')
  const falls = flat.filter(
    (g) =>
      (g.kind === 'pocket' && g.through === true && g.roughing !== true) ||
      (g.kind === 'profile' && g.side === 'inside' && g.roughing !== true && outlinesPart(g)),
  )
  return all(outline, falls, 'difference').andThen((r) => port.offset(r, RIM))
}

/** One error per operation on a face and other part it cuts into. */
export function faceNeighbourFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  const { design } = plan.dto
  if (port === undefined || (design.parts === undefined && design.others === undefined)) return []
  const geometry = planGeometry(plan, port)
  const all = [...geometry.values()]
  const stock = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const { parts, planned } = placesOnStock(plan, port)
  /** The widest slot that frees a part in this plan: what a frame may hold besides its part. */
  const slot = Math.max(
    RIM,
    ...all.map((g) => (g.kind === 'profile' && g.side === 'outside' ? g.slotWidth : 0)),
  )
  const outlines = parts.map((_, i) => {
    if (i >= planned) return undefined
    const own = all.filter((g) => g.plane === undefined && partIndexOf(g.id) === i)
    return outlined(own, stock, port)
  })
  const enters = (g: OperationGeometry, i: number): boolean => {
    const cut = cutArea(g, stock, port)
    // a cut that cannot be made says so itself
    const area = cut.isOk() ? cut.unwrap() : undefined
    if (area === undefined) return false
    const outline = outlines[i]
    // two outlines beside each other are `plan.neighbourSlot`'s
    if (outline !== undefined && g.kind === 'profile' && g.side === 'outside' && outlinesPart(g))
      return false
    const own = g.kind === 'profile' ? Math.max(RIM, g.slotWidth) : slot
    const areas =
      outline !== undefined && outline.isOk()
        ? [outline.unwrap()]
        : parts[i]!.rects.slice(0, i < planned ? 1 : undefined).map((r) => rectangle(r, own))
    return areas.some((a) =>
      port.intersect(area, a).mapOr(true, (both) => regionArea(both) > TOUCH),
    )
  }
  const out: PlanWarning[] = []
  for (const op of plan.operations) {
    const said = new Set<number>()
    for (const id of op.designOperationIds) {
      const g = geometry.get(id)
      if (g === undefined || g.plane !== undefined) continue
      for (const [i, other] of parts.entries()) {
        if (said.has(i) || (i < planned && i === partIndexOf(id)) || !enters(g, i)) continue
        said.add(i)
        out.push({
          code: 'plan.check',
          severity: 'error',
          message: `it cuts into ${other.name}, another part on this stock: move the parts apart or change the cut`,
          planOperationId: op.id,
          rule: 'cutsOtherPart',
          params: { operation: id, part: other.id, partName: other.name },
        })
      }
    }
  }
  return out
}
