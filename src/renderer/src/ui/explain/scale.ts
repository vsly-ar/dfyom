// Adopted from cnc-code `src/ui/explain/scale.ts` (as-is). Number scales and label layout for the
// active (i)'s drawings and charts (docs/conventions/info-tips.md#view-kinds). Plain functions,
// React only layer: no CNC knowledge.

export interface Scale {
  (v: number): number
  domain: [number, number]
  range: [number, number]
}

/** Maps `domain` linearly onto `range`; a zero-width domain maps everything to the range's start. */
export function linearScale(domain: [number, number], range: [number, number]): Scale {
  const [d0, d1] = domain
  const [r0, r1] = range
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0)
  const f = ((v: number) => r0 + (v - d0) * k) as Scale
  f.domain = domain
  f.range = range
  return f
}

/** A step of 1, 2 or 5 × 10ⁿ that gives about `count` ticks over `span`. */
export function niceStep(span: number, count: number): number {
  if (!(span > 0) || count < 1) return 1
  const raw = span / count
  const pow = 10 ** Math.floor(Math.log10(raw))
  const f = raw / pow
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow
}

/** Round tick values from `min` to `max` (both included when they fall on a step). */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (max < min) return niceTicks(max, min, count)
  const step = niceStep(max - min, count)
  const out: number[] = []
  const first = Math.ceil(min / step - 1e-9)
  for (let i = first; i * step <= max + step * 1e-9; i++) out.push(Number((i * step).toFixed(10)))
  return out
}

/** The domain [min, max] grown to the round steps around it, at least [0, 1]. */
export function niceDomain(values: readonly number[], count = 5): [number, number] {
  const finite = values.filter(Number.isFinite)
  if (finite.length === 0) return [0, 1]
  let min = Math.min(...finite)
  let max = Math.max(...finite)
  if (min === max) {
    min = min > 0 ? 0 : min - 1
    max = max > 0 ? max : max + 1
  }
  const step = niceStep(max - min, count)
  return [Math.floor(min / step + 1e-9) * step, Math.ceil(max / step - 1e-9) * step]
}

/** A number for a chart label: up to `digits` decimals, no trailing zeros. */
export const fmtNum = (v: number, digits = 3): string => String(Number(v.toFixed(digits)))

/**
 * Places labels of height `size` along a line as close to their wanted positions as possible,
 * in order, at least `size` apart, and inside `bounds` when given: the least squared shift.
 * Labels already apart don't move; a crowded group spreads evenly around its wanted middle
 * (docs/conventions/info-tips.md#view-kinds). `wanted` must be in order along the line.
 */
export function spreadLabels(
  wanted: readonly number[],
  size: number,
  bounds?: readonly [number, number],
): number[] {
  const n = wanted.length
  if (n === 0) return []
  // With y_i = x_i - i·size the spacing rule becomes "y never decreases": an isotonic
  // regression, solved by pooling adjacent violators into blocks at their mean.
  const blocks: { sum: number; count: number }[] = []
  wanted.forEach((x, i) => {
    blocks.push({ sum: x - i * size, count: 1 })
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1]!
      const a = blocks[blocks.length - 2]!
      if (a.sum / a.count <= b.sum / b.count) break
      a.sum += b.sum
      a.count += b.count
      blocks.pop()
    }
  })
  const ys: number[] = []
  for (const b of blocks) for (let k = 0; k < b.count; k++) ys.push(b.sum / b.count)
  if (bounds) {
    const [lo, hi] = bounds
    const top = hi - (n - 1) * size
    // Clamping the isotonic solution keeps it optimal; too little room centres the stack.
    const clamp = (y: number) => (top < lo ? (lo + top) / 2 : Math.min(top, Math.max(lo, y)))
    for (let i = 0; i < n; i++) ys[i] = clamp(ys[i]!)
  }
  return ys.map((y, i) => y + i * size)
}

/**
 * Drawn heights for bands (depths) of the given sizes adding up to `total`: to scale, except
 * that a band is never drawn thinner than `min` (the others shrink to keep the total; when even
 * that doesn't fit, all share it evenly). A band of zero or less is drawn as nothing.
 * `exaggerated` says whether any band was stretched, so the drawing can say "depths not to
 * scale" (docs/conventions/info-tips.md#view-kinds).
 */
export function bandHeights(
  sizes: readonly number[],
  total: number,
  min: number,
): { heights: number[]; exaggerated: boolean } {
  const real = sizes.map((s) => Math.max(0, s))
  const sum = real.reduce((a, b) => a + b, 0)
  if (!(sum > 0)) return { heights: real.map(() => 0), exaggerated: false }
  const live = real.flatMap((s, i) => (s > 0 ? [i] : []))
  const heights = real.map(() => 0)
  if (live.length * min >= total) {
    for (const i of live) heights[i] = total / live.length
  } else {
    // Stretch the thin bands to `min` in rounds: squeezing the rest can make another too thin.
    const fixed = new Set<number>()
    for (;;) {
      const free = live.filter((i) => !fixed.has(i))
      const k = (total - fixed.size * min) / free.reduce((a, i) => a + real[i]!, 0)
      const thin = free.filter((i) => real[i]! * k < min)
      if (thin.length === 0) {
        for (const i of free) heights[i] = real[i]! * k
        for (const i of fixed) heights[i] = min
        break
      }
      for (const i of thin) fixed.add(i)
    }
  }
  const exaggerated = live.some((i) => heights[i]! > (real[i]! / sum) * total + 1e-9)
  return { heights, exaggerated }
}
