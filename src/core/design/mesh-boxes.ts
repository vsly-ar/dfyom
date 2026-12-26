/**
 * How much of a closed mesh lies in boxes, from its triangles alone. The kernel's booleans took up to a
 * quarter too much or too little of some solids (DF1420), and Compare's region volumes with it;
 * this clips triangles against axis-aligned planes and adds up.
 * Doc: docs/modes/reference-tools.md#one-region-per-deviation-df1398
 */

export type AxisBox = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
]

/** x0, y0, z0, x1, y1, z1. */
type Flat = readonly [number, number, number, number, number, number]

const meet = (a: Flat, b: Flat): boolean =>
  a[0] < b[3] && b[0] < a[3] && a[1] < b[4] && b[1] < a[4] && a[2] < b[5] && b[2] < a[5]

/** `b` without `o` (they meet), as boxes that share no place. */
function without(b: Flat, o: Flat): Flat[] {
  const [x0, y0, z0, x1, y1, z1] = b
  const [xa, xb] = [Math.max(x0, o[0]), Math.min(x1, o[3])]
  const [ya, yb] = [Math.max(y0, o[1]), Math.min(y1, o[4])]
  const out: Flat[] = []
  if (xa > x0) out.push([x0, y0, z0, xa, y1, z1])
  if (xb < x1) out.push([xb, y0, z0, x1, y1, z1])
  if (ya > y0) out.push([xa, y0, z0, xb, ya, z1])
  if (yb < y1) out.push([xa, yb, z0, xb, y1, z1])
  if (o[2] > z0) out.push([xa, ya, z0, xb, yb, o[2]])
  if (o[5] < z1) out.push([xa, ya, o[5], xb, yb, z1])
  return out
}

/** Corners of a triangle clipped by six half-spaces, at most, three coordinates each. */
const CLIPPED = 3 * 16

/** Clips the polygon of `n` corners in `a` to `sign`·(coordinate `k` − `at`) ≥ 0, into `out`. */
function clip(
  a: Float64Array,
  n: number,
  k: number,
  at: number,
  sign: number,
  out: Float64Array,
): number {
  let m = 0
  for (let i = 0; i < n; i++) {
    const p = 3 * i
    const q = 3 * ((i + 1) % n)
    const d = sign * (a[p + k]! - at)
    const e = sign * (a[q + k]! - at)
    if (d >= 0) {
      out[m++] = a[p]!
      out[m++] = a[p + 1]!
      out[m++] = a[p + 2]!
    }
    if (d >= 0 !== e >= 0) {
      const f = d / (d - e)
      for (let c = 0; c < 3; c++) out[m + c] = a[p + c]! + f * (a[q + c]! - a[p + c]!)
      out[m + k] = at
      m += 3
    }
  }
  return m / 3
}

/** The volume between the polygon and the plane z = `at`, signed by its direction from above. */
function under(a: Float64Array, n: number, at: number): number {
  let v = 0
  for (let i = 1; i + 1 < n; i++) {
    const [p, q] = [3 * i, 3 * i + 3]
    const area = (a[p]! - a[0]!) * (a[q + 1]! - a[1]!) - (a[q]! - a[0]!) * (a[p + 1]! - a[1]!)
    v += (area / 6) * (a[2]! + a[p + 2]! + a[q + 2]! - 3 * at)
  }
  return v
}

/**
 * The volume that the closed mesh of the triangles `tris` has in the boxes of each group, without
 * what the groups before it hold.
 */
export function volumesInBoxes(
  p: ArrayLike<number>,
  ix: ArrayLike<number>,
  tris: readonly number[],
  groups: readonly (readonly AxisBox[])[],
): number[] {
  // the boxes as ones that share no place, each with its group
  const all: Flat[] = []
  const of: number[] = []
  groups.forEach((boxes, g) => {
    for (const [lo, hi] of boxes) {
      let left: Flat[] = [[...lo, ...hi]]
      const before = all.length
      for (let i = 0; i < before && left.length > 0; i++) {
        const o = all[i]!
        if (left.some((b) => meet(b, o)))
          left = left.flatMap((b) => (meet(b, o) ? without(b, o) : [b]))
      }
      for (const b of left) {
        all.push(b)
        of.push(g)
      }
    }
  })
  const order = all.map((_, i) => i).sort((a, b) => all[a]![0] - all[b]![0])
  const out = groups.map(() => 0)
  const t3 = new Float64Array(9)
  let a = new Float64Array(CLIPPED)
  let b = new Float64Array(CLIPPED)
  for (const t of tris) {
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++) t3[3 * c + k] = p[3 * ix[3 * t + c]! + k]!
    // seen from above it has no area, so nothing lies under it
    if ((t3[3]! - t3[0]!) * (t3[7]! - t3[1]!) - (t3[6]! - t3[0]!) * (t3[4]! - t3[1]!) === 0)
      continue
    const x0 = Math.min(t3[0]!, t3[3]!, t3[6]!)
    const x1 = Math.max(t3[0]!, t3[3]!, t3[6]!)
    const y0 = Math.min(t3[1]!, t3[4]!, t3[7]!)
    const y1 = Math.max(t3[1]!, t3[4]!, t3[7]!)
    const z1 = Math.max(t3[2]!, t3[5]!, t3[8]!)
    for (const i of order) {
      const o = all[i]!
      if (o[0] >= x1) break
      if (o[3] <= x0 || o[1] >= y1 || o[4] <= y0 || o[2] >= z1) continue
      a.set(t3)
      let n = 3
      const cut = (k: number, at: number, sign: number): void => {
        n = clip(a, n, k, at, sign, b)
        ;[a, b] = [b, a]
      }
      if (o[0] > x0) cut(0, o[0], 1)
      if (o[3] < x1) cut(0, o[3], -1)
      if (o[1] > y0) cut(1, o[1], 1)
      if (o[4] < y1) cut(1, o[4], -1)
      cut(2, o[2], 1)
      // the height over the box's floor, without what is over its ceiling
      let v = under(a, n, o[2])
      if (o[5] < z1) {
        cut(2, o[5], 1)
        v -= under(a, n, o[5])
      }
      out[of[i]!]! += v
    }
  }
  return out
}
