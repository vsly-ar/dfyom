// The Place tabs dialog's layouts (DF676), pure: evenly by count, by spacing along the loop (the
// count from the loop length), per chosen straight side, or custom positions; a loop's straight
// sides named by the way they face in the face frame; and the overlap check the dialog's Apply
// waits on. A layout becomes the profile's `tabs` settings (count or positions); nothing new is
// stored. Doc: docs/conventions/ui.md#place-tabs-dialog-df676
import { elementLength, signedArea } from '../../../../core/geometry/2d/model'
import type { ProfileTabs, TabSettings } from './tabs-model'

export type TabLayout =
  | { readonly kind: 'evenly'; readonly count: number }
  | { readonly kind: 'spacing'; readonly every: number }
  | { readonly kind: 'sides'; readonly sides: readonly number[]; readonly perSide: number }
  | { readonly kind: 'custom'; readonly positions: readonly number[] }

export type Facing = 'front' | 'back' | 'left' | 'right' | 'slanted'

/** A straight side of the loop that can take tabs. */
export interface StraightSide {
  /** The element's index in the loop (the side's id in a layout). */
  readonly element: number
  /** Distance along the loop of its start (mm). */
  readonly from: number
  readonly length: number
  readonly facing: Facing
  /** 1-based among the sides facing the same way, when there are several. */
  readonly ordinal: number | undefined
}

/** Within ≈ 1° of an axis counts as facing that way. */
const AXIS_COS = Math.cos((1 * Math.PI) / 180)

/** The loop's straight sides at least two tab widths long, in loop order. */
export function straightSides(t: ProfileTabs, width: number): StraightSide[] {
  const sign = t.closed && signedArea(t.chain) < 0 ? -1 : 1
  const out: Omit<StraightSide, 'ordinal'>[] = []
  let from = 0
  t.chain.elements.forEach((e, element) => {
    const length = elementLength(e)
    if (e.kind === 'line' && length >= 2 * width && length > 0) {
      const dx = (e.b[0] - e.a[0]) / length
      const dy = (e.b[1] - e.a[1]) / length
      // outward normal: right of the tangent on a counter-clockwise loop
      const n = [dy * sign, -dx * sign] as const
      const facing: Facing =
        n[1] <= -AXIS_COS
          ? 'front'
          : n[1] >= AXIS_COS
            ? 'back'
            : n[0] <= -AXIS_COS
              ? 'left'
              : n[0] >= AXIS_COS
                ? 'right'
                : 'slanted'
      out.push({ element, from, length, facing })
    }
    from += length
  })
  const total = new Map<Facing, number>()
  for (const s of out) total.set(s.facing, (total.get(s.facing) ?? 0) + 1)
  const seen = new Map<Facing, number>()
  return out.map((s) => {
    const k = (seen.get(s.facing) ?? 0) + 1
    seen.set(s.facing, k)
    const numbered = s.facing === 'slanted' || (total.get(s.facing) ?? 0) > 1
    return { ...s, ordinal: numbered ? k : undefined }
  })
}

/** The count a spacing gives: the loop length over it, rounded, at least 1. */
export function spacingCount(length: number, every: number): number {
  if (!(every > 0) || !(length > 0)) return 1
  return Math.max(1, Math.round(length / every))
}

/** Centres evenly on each chosen side: the middles of `perSide` equal stretches, in loop order. */
export function sidePositions(
  sides: readonly StraightSide[],
  chosen: readonly number[],
  perSide: number,
): number[] {
  const n = Math.max(0, Math.floor(perSide))
  return sides
    .filter((s) => chosen.includes(s.element))
    .flatMap((s) => Array.from({ length: n }, (_, k) => s.from + ((k + 0.5) * s.length) / n))
}

/** The tab settings a layout stands for, with tab width `width`. */
export function layoutSettings(t: ProfileTabs, layout: TabLayout, width: number): TabSettings {
  switch (layout.kind) {
    case 'evenly':
      return { count: Math.max(0, Math.floor(layout.count)), width }
    case 'spacing':
      return { count: spacingCount(t.length, layout.every), width }
    case 'sides':
      return {
        positions: sidePositions(straightSides(t, width), layout.sides, layout.perSide),
        width,
      }
    case 'custom':
      return { positions: layout.positions, width }
  }
}

const mod = (x: number, m: number): number => (m > 0 ? ((x % m) + m) % m : 0)

/** Two tabs closer than a tab width round the loop (what `tabsOverlap` refuses). */
export function tabsOverlap(centres: readonly number[], width: number, length: number): boolean {
  if (centres.length < 2 || length <= 0) return false
  const sorted = centres.map((c) => mod(c, length)).sort((a, b) => a - b)
  return sorted.some((c, i) => {
    const next = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + length
    return next - c < width - 1e-6
  })
}
