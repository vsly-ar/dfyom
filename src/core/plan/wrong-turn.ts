/**
 * Whether alignment points also fit the stock when it is put down the wrong way round (DF1603):
 * every rotation that leaves the stock's block in place is a way to put it down wrong; a set of
 * points shows it when at least one point is then clearly away from every mark. Pure, headless.
 * Doc: docs/modes/alignment.md#marks-that-show-a-wrong-turn-df1603
 */
import type { StockSize } from '../geometry/face'
import type { Vec3 } from '../geometry/model'

/** A wrong turn moves at least one point this far from every mark (mm). */
export const TURN_SHIFT = 10

/** Sides this close in length pass for equal by eye (mm). */
const SAME_SIDE = 10

type Turn = (p: Vec3) => Vec3

/** The 23 rotations of a block onto its own axes, the identity left out: `[axis, sign]` rows. */
const TURNS: readonly (readonly (readonly [0 | 1 | 2, 1 | -1])[])[] = (() => {
  const out: (readonly [0 | 1 | 2, 1 | -1])[][] = []
  const orders = [
    { axes: [0, 1, 2], even: 1 },
    { axes: [1, 2, 0], even: 1 },
    { axes: [2, 0, 1], even: 1 },
    { axes: [0, 2, 1], even: -1 },
    { axes: [2, 1, 0], even: -1 },
    { axes: [1, 0, 2], even: -1 },
  ] as const
  for (const { axes, even } of orders)
    for (const a of [1, -1] as const)
      for (const b of [1, -1] as const) {
        // the third sign makes it a rotation, never a mirror image
        const c = (even * a * b) as 1 | -1
        if (axes[0] === 0 && axes[1] === 1 && a === 1 && b === 1) continue
        out.push([
          [axes[0], a],
          [axes[1], b],
          [axes[2], c],
        ])
      }
  return out
})()

/** The turns that leave the block where it was, seen by eye, about its middle (part frame). */
function wrongTurns(stock: StockSize, up: 0 | 1 | 2, sameFaceUp: boolean): Turn[] {
  const size = [stock.length, stock.width, stock.thickness] as const
  // the part frame's Z 0 is the top face
  const middle = [stock.length / 2, stock.width / 2, -stock.thickness / 2] as const
  return TURNS.filter(
    (t) =>
      t.every(([from], to) => Math.abs(size[from] - size[to]!) <= SAME_SIDE) &&
      (!sameFaceUp || (t[up]![0] === up && t[up]![1] === 1)),
  ).map(
    (t) => (p) =>
      t.map(([from, sign], to) => middle[to]! + sign * (p[from] - middle[from])) as unknown as Vec3,
  )
}

/**
 * How far the best telling point is from the nearest mark in the wrong turn that shows least (mm),
 * seen along the later setup's `up` axis; `points` in the part frame. `sameFaceUp`: only turns
 * that keep the right face up count (registration holes on a flip axis fit the unturned board by
 * definition; the cut face up shows that).
 */
export function wrongTurnShift(
  points: readonly Vec3[],
  stock: StockSize,
  up: 0 | 1 | 2,
  sameFaceUp = false,
): number {
  if (points.length === 0) return 0
  const [i, j] = up === 0 ? [1, 2] : up === 1 ? [0, 2] : [0, 1]
  let least = Infinity
  for (const turn of wrongTurns(stock, up, sameFaceUp)) {
    const there = points.map(turn)
    const shift = Math.max(
      ...points.map((p) =>
        Math.min(...there.map((q) => Math.hypot(p[i!]! - q[i!]!, p[j!]! - q[j!]!))),
      ),
    )
    least = Math.min(least, shift)
  }
  return least
}

/** The part axis a face direction lies on. */
export const axisOf = (direction: string): 0 | 1 | 2 =>
  direction.endsWith('x') ? 0 : direction.endsWith('y') ? 1 : 2
