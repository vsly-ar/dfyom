/**
 * Which of many boxes meet a box: a bucket grid, so that the near neighbours of every cell of a
 * pattern are found in about linear time (corner reliefs, docs/modes/corner-reliefs.md#geometry).
 * Pure and headless.
 */
import type { Bounds2 } from './model'

/** `b` grown by `d` on every side. */
export const growBox = (b: Bounds2, d: number): Bounds2 => ({
  min: [b.min[0] - d, b.min[1] - d],
  max: [b.max[0] + d, b.max[1] + d],
})

/** A box over more buckets than this is kept aside and looked at by every query. */
const WIDE = 64

export class BoxGrid<T> {
  private readonly buckets = new Map<string, number[]>()
  private readonly wide: number[] = []
  private readonly items: { readonly box: Bounds2; readonly item: T }[] = []

  /** `cell`: the bucket's side (mm), about the size of a query. */
  constructor(private readonly cell: number) {}

  add(box: Bounds2, item: T): void {
    const i = this.items.push({ box, item }) - 1
    const keys = this.keys(box)
    if (keys === undefined) this.wide.push(i)
    else
      for (const k of keys) {
        const list = this.buckets.get(k)
        if (list === undefined) this.buckets.set(k, [i])
        else list.push(i)
      }
  }

  /** The items whose boxes meet `box` (touching counts), in the order they were added. */
  near(box: Bounds2): T[] {
    const keys = this.keys(box)
    const found =
      keys === undefined
        ? this.items.map((_, i) => i)
        : [...new Set([...this.wide, ...keys.flatMap((k) => this.buckets.get(k) ?? [])])]
    return found
      .filter((i) => {
        const b = this.items[i]!.box
        return (
          b.min[0] <= box.max[0] &&
          b.max[0] >= box.min[0] &&
          b.min[1] <= box.max[1] &&
          b.max[1] >= box.min[1]
        )
      })
      .sort((i, j) => i - j)
      .map((i) => this.items[i]!.item)
  }

  /** The buckets `box` covers; undefined when it is wide. */
  private keys(box: Bounds2): string[] | undefined {
    const [x0, y0, x1, y1] = [box.min[0], box.min[1], box.max[0], box.max[1]].map((v) =>
      Math.floor(v / this.cell),
    ) as [number, number, number, number]
    if (!((x1 - x0 + 1) * (y1 - y0 + 1) <= WIDE)) return undefined
    const out: string[] = []
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(`${x},${y}`)
    return out
  }
}

/** From this many items on a grid is worth it. */
const MANY = 32
/** The query of a list that builds its grid: a list asked once or twice is only looked through. */
const BUILD_AT = 3

interface Kept {
  readonly length: number
  asked: number
  grid?: BoxGrid<unknown>
}
const kept = new WeakMap<readonly unknown[], Kept>()

/**
 * The items of `list` whose boxes may meet `box`, in its order (DF1625): a long list keeps a grid,
 * so that asking about every link of a pattern stays linear in its cells; a short one, or one asked
 * for the first time, comes back whole. The caller still tests what it gets. An item without a box
 * (`boxOf` undefined) is left out of a grid: it must be one that the caller's test would skip.
 */
export function nearIn<T extends object>(
  list: readonly T[],
  boxOf: (item: T) => Bounds2 | undefined,
  box: Bounds2,
): readonly T[] {
  if (list.length < MANY) return list
  let k = kept.get(list)
  // (a list still being filled is another list)
  if (k?.length !== list.length) kept.set(list, (k = { length: list.length, asked: 0 }))
  if (++k.asked < BUILD_AT) return list
  k.grid ??= gridOf(list, boxOf)
  return k.grid.near(box) as T[]
}

function gridOf<T>(list: readonly T[], boxOf: (item: T) => Bounds2 | undefined): BoxGrid<unknown> {
  const boxes = list.flatMap((item) => {
    const box = boxOf(item)
    return box === undefined ? [] : [{ box, item }]
  })
  // buckets of a middling item's size: a few large ones among many small do not stretch them
  const sides = boxes
    .map(({ box }) => Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1]))
    .sort((a, b) => a - b)
  const grid = new BoxGrid<unknown>(Math.max(sides[sides.length >> 1] ?? 1, 1e-3))
  for (const { box, item } of boxes) grid.add(box, item)
  return grid
}
