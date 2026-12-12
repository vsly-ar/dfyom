/**
 * Where a copy goes beside the original (QoL DF365 Duplicate, DF367 Add from the last values): the
 * outline's width (or depth) plus a gap along the face, in the first direction that stays on the
 * stock face and clear of the other cuts on that face; the same place when nothing fits. QoL Q4: a
 * Clones grid's first steps from the source's inset (`insetSteps`). Pure.
 * Doc: docs/modes/design.md#duplicate-df365
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { Stock } from '../library/stock'
import type { UnitSystem } from '../project/document'
import { faceSizeOf } from './clones/mirror'
import { toGeometryInput } from './geometry-input'
import type { Operation, Part } from './operation'
import { placedOf } from './placed'

/** The gap between the original and its copy: 5 mm / 0.2″. */
export const BESIDE_GAP_MM: Readonly<Record<UnitSystem, number>> = { mm: 5, inch: 5.08 }

type Box = { readonly min: readonly [number, number]; readonly max: readonly [number, number] }

/** How many steps along one direction are tried before giving up on a free place. */
const MAX_STEPS = 12

/** A cut that covers the face (a facing, an outside profile) is no obstacle. */
const coversFace = (op: Operation) =>
  op.kind === 'facing' || (op.kind === 'profile' && op.side === 'outside')

/**
 * The outline box of operations `ids` on their stock face (face frame of the first one's `on`),
 * the boxes of the face's other cuts, and the face's size; undefined when unknown.
 */
function boxesOf(
  part: Part,
  stock: Stock,
  ids: readonly string[],
  port?: Region2dPort,
): { box: Box; others: Box[]; size: [number, number] } | undefined {
  const input = toGeometryInput(part, stock, port)
  if (input.isErr()) return undefined
  const { operations, stock: geometryStock } = input.unwrap()
  const byId = new Map(part.operations.map((o) => [o.id, o]))
  const own = new Set(ids)
  const first = part.operations.find((o) => own.has(o.id))
  if (first === undefined) return undefined
  let box: Box | undefined
  const others: Box[] = []
  for (const g of operations) {
    const op = byId.get(g.id)
    if (op === undefined || coversFace(op)) continue
    const p = placedOf(g, geometryStock, op.on)
    if (own.has(g.id)) {
      if (p.face !== first.on && box !== undefined) continue
      box =
        box === undefined
          ? { min: p.min, max: p.max }
          : {
              min: [Math.min(box.min[0], p.min[0]), Math.min(box.min[1], p.min[1])],
              max: [Math.max(box.max[0], p.max[0]), Math.max(box.max[1], p.max[1])],
            }
    } else if (sameFace(op.on, first.on)) others.push({ min: p.min, max: p.max })
  }
  if (box === undefined) return undefined
  return { box, others, size: faceSizeOf(stock, first.on, part.operations) }
}

/**
 * The offset `[du, dv]` (mm, face frame of the operations' `on`) for a copy of operations `ids`:
 * `[0, 0]` when their outline is unknown or no step stays on the face.
 */
export function besideOffset(
  part: Part,
  stock: Stock,
  ids: readonly string[],
  units: UnitSystem,
  port?: Region2dPort,
): [number, number] {
  const b = boxesOf(part, stock, ids, port)
  if (b === undefined) return [0, 0]
  return besideBox(b.box, b.size, b.others, BESIDE_GAP_MM[units])
}

/**
 * QoL Q4 (features.md § Clones UX): a Clones grid's first steps `[du, dv]` (mm) that mirror the
 * outline of operations `ids` to the far edges of its stock face: the copy along u sits as far from
 * the opposite edge as the source from its own (`size − (min + max)`, negative from the far half).
 * An axis where that step is shorter than `least` (a source near the middle) takes `least`;
 * undefined when the outline is unknown.
 */
export function insetSteps(
  part: Part,
  stock: Stock,
  ids: readonly string[],
  least: number,
  port?: Region2dPort,
): [number, number] | undefined {
  const b = boxesOf(part, stock, ids, port)
  if (b === undefined) return undefined
  const step = (axis: 0 | 1) => {
    const s = b.size[axis] - (b.box.min[axis] + b.box.max[axis])
    return Math.abs(s) >= least ? s : least
  }
  return round([step(0), step(1)])
}

/** Floors of the top face count as the top face (their frame is the top's). */
const sameFace = (a: string, b: string) => topLike(a) === topLike(b)
const topLike = (on: string) => (on === 'stock.top' || /\.floor$/.test(on) ? 'top' : on)

/**
 * The first offset of `box` along +u, −u, +v, −v (one step = its size plus `gap`; nearer steps
 * first) that stays inside `[0, size]` and clear of `others`; else the first that stays inside;
 * else `[0, 0]`.
 */
export function besideBox(
  box: Box,
  size: readonly [number, number],
  others: readonly Box[],
  gap: number,
): [number, number] {
  const step = [box.max[0] - box.min[0] + gap, box.max[1] - box.min[1] + gap] as const
  const eps = 1e-6
  const inside = (d: readonly [number, number]) =>
    box.min[0] + d[0] >= -eps &&
    box.min[1] + d[1] >= -eps &&
    box.max[0] + d[0] <= size[0] + eps &&
    box.max[1] + d[1] <= size[1] + eps
  const clear = (d: readonly [number, number]) =>
    others.every(
      (o) =>
        box.max[0] + d[0] <= o.min[0] + eps ||
        box.min[0] + d[0] >= o.max[0] - eps ||
        box.max[1] + d[1] <= o.min[1] + eps ||
        box.min[1] + d[1] >= o.max[1] - eps,
    )
  let fallback: [number, number] | undefined
  for (let k = 1; k <= MAX_STEPS; k++)
    for (const d of [
      [k * step[0], 0],
      [-k * step[0], 0],
      [0, k * step[1]],
      [0, -k * step[1]],
    ] as [number, number][]) {
      if (!inside(d)) continue
      if (clear(d)) return round(d)
      fallback ??= d
    }
  return fallback === undefined ? [0, 0] : round(fallback)
}

const round = (d: readonly [number, number]): [number, number] => [
  Math.round(d[0] * 1000) / 1000 + 0,
  Math.round(d[1] * 1000) / 1000 + 0,
]
