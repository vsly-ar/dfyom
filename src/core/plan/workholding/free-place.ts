/**
 * Where a new screw or block goes when its call names no centre (hardening DF1593): a screw on the
 * stock, a block flush against an edge, clear of the other items and, where there is such a place,
 * of the cuts and the part. Pure; positions in the setup frame (mm).
 * Doc: docs/modes/workholding.md#the-place-of-a-new-item-df1593
 */
import type { Region2dPort } from '../../geometry/2d/port'
import type { Vec2 } from '../../geometry/model'
import { clearOfCuts } from '../pin-holes'
import type { LoadedPlan } from '../plan'
import type { SetupDTO } from '../plan.dto'
import { wasteTest } from './held'
import type { ResolvedItem, SetupStock } from './items'
import { footprintBounds, itemPrisms, pointDistance, type Prism } from './obstacles'

/** About how many places on the stock are looked at; at least `STEP_MIN` mm apart. */
const PLACES = 2000
const STEP_MIN = 1

export interface FreePlaceInput {
  readonly plan: LoadedPlan
  readonly setup: SetupDTO
  readonly stock: SetupStock
  readonly margin: number
  /** What the setup's other items occupy. */
  readonly others: readonly Prism[]
  readonly port?: Region2dPort | undefined
}

/** A place, with the points of the item that must be clear and how far round each. */
interface Place {
  readonly center: Vec2
  readonly points: readonly Vec2[]
  readonly radius: number
}

/** `n` + 1 even steps from `lo` to `hi`, whole mm where the step allows; the middle if none fit. */
function steps(lo: number, hi: number, step: number): number[] {
  if (hi <= lo) return [Math.round((lo + hi) * 5) / 10]
  const out: number[] = []
  for (let v = Math.ceil(lo); v <= hi; v += step) out.push(v)
  return out.length === 0 ? [(lo + hi) / 2] : out
}

/** Places on the stock for a round head, nearest the middle of the left edge first. */
function onStock(radius: number, { stock, margin }: FreePlaceInput): Place[] {
  const { length: L, width: W } = stock
  const inset = radius + margin
  const step = Math.max(STEP_MIN, Math.ceil(Math.sqrt((L * W) / PLACES)))
  const far = (p: Place) => Math.hypot(p.center[0], p.center[1] - W / 2)
  return steps(inset, L - inset, step)
    .flatMap((x) =>
      steps(inset, W - inset, step).map((y): Place => {
        const center: Vec2 = [x, y]
        return { center, points: [center], radius }
      }),
    )
    .sort((a, b) => far(a) - far(b))
}

/** Places flush against the edges: left, right, front, back, each from its middle outwards. */
function besideStock(half: Vec2, { stock }: FreePlaceInput): Place[] {
  const { length: L, width: W } = stock
  const [hx, hy] = half
  const along = (size: number, h: number) => {
    const step = Math.max(STEP_MIN, Math.ceil(size / 100))
    const rest = steps(Math.min(h, size / 2), Math.max(size - h, size / 2), step)
    return [size / 2, ...rest].sort((a, b) => Math.abs(a - size / 2) - Math.abs(b - size / 2))
  }
  const side = (center: Vec2): Place => {
    const [x, y] = center
    const points: Vec2[] = []
    for (const u of [-1, -0.5, 0, 0.5, 1])
      points.push(
        [x + u * hx, y - hy],
        [x + u * hx, y + hy],
        [x - hx, y + u * hy],
        [x + hx, y + u * hy],
      )
    return { center, points, radius: 0 }
  }
  return [
    ...along(W, hy).flatMap((y) => [side([-hx, y])]),
    ...along(W, hy).flatMap((y) => [side([L + hx, y])]),
    ...along(L, hx).flatMap((x) => [side([x, -hy])]),
    ...along(L, hx).flatMap((x) => [side([x, W + hy])]),
  ]
}

/** The centre of `item` (a screw or a block; its own is not read). */
export function freePlace(
  item: Extract<ResolvedItem, { kind: 'screw' | 'block' }>,
  input: FreePlaceInput,
): Vec2 {
  const { plan, setup, stock, margin, others, port } = input
  const [prism] = itemPrisms({ ...item, center: [0, 0] }, stock)
  const [lo, hi] =
    prism === undefined
      ? [
          [0, 0],
          [0, 0],
        ]
      : footprintBounds(prism.footprint)
  const half: Vec2 = [(hi[0]! - lo[0]!) / 2, (hi[1]! - lo[1]!) / 2]
  const places = item.kind === 'screw' ? onStock(half[0], input) : besideStock(half, input)
  const every = (p: Place, clear: (q: Vec2, r: number) => boolean) =>
    p.points.every((q) => clear(q, p.radius))
  const free = places.filter((p) =>
    every(p, (q, r) => others.every((o) => pointDistance(o.footprint, q) >= r + margin)),
  )
  // the cuts and the waste are read in the frame of a face
  const flat = setup.plane === undefined
  const cuts = flat ? clearOfCuts(plan, setup, port) : () => true
  const waste = flat && item.kind === 'screw' ? wasteTest(plan, setup, port, margin) : undefined
  let uncut: Place | undefined
  for (const p of free) {
    if (!every(p, cuts)) continue
    uncut ??= p
    const [x, y] = p.center
    if (
      waste === undefined ||
      waste([
        [x - half[0], y - half[1]],
        [x + half[0], y + half[1]],
      ])
    )
      return p.center
  }
  return (uncut ?? free[0] ?? places[0]!).center
}
