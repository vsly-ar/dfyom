// Hardening DF198 BH2: the plan viewport's bed holes of a placed setup, in its WCS (the setup frame
// less the work zero) on the spoilboard top (the stock's bottom, Z −thickness): placed on both
// axes, every hole of the plan's machine copy inside the travel at `hole − placement`; placed on
// one axis, the hole columns (X) or rows (Y) as lines across the stock and a little beyond (the
// other coordinate is not known); unplaced, nothing. DF198 BH3: with both axes placed, the holes
// the placement matches (`marked`, placement frame) marked. DF198 BH4: the holes as pick targets
// while a field picks a bed hole (`bedHoleTargets`). DF198 BH5: the holes carrying a bolt filled.
// Pure.
// Doc: docs/modes/bed-hole-pattern.md#2-see-the-bed
import { bedLines } from '../../../../core/library/bed'
import type { Machine } from '../../../../core/library/machine'
import type { PlacementDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import type { Option } from '../../../../shared/result'
import { lengthSource } from '../../messages/dfm'
import { planMessages } from '../../messages/plan'
import type { BedOverlay } from '../../viewport/BedLayer'
import type { PickTargets } from '../../viewport/PickTargets'
import type { BedHolePick } from './plan-store'
import type { ReachSegment } from '../../viewport/ReachLayer'
import { REACH_OVERRUN } from './reach-outline'

const EPS = 1e-6

/** `v` inside `[0, travel]` (the placement frame's travel on that axis). */
const inside = (v: number, travel: number) => v >= -EPS && v <= travel + EPS

/**
 * The bed holes of `placement` on `machine` around a stock of `stock` (setup frame `[L, W]`,
 * `thickness` deep) with the work zero at `zero`; undefined when the setup is not placed, the plan
 * has no machine or the machine no hole pattern, or no hole lies in the travel.
 */
export function bedOverlay(
  placement: PlacementDTO | undefined,
  machine: Option<Machine>,
  stock: readonly [number, number],
  thickness: number,
  zero: readonly [number, number],
  marked: readonly { readonly x: number; readonly y: number }[] = [],
  /** BH5: the holes carrying a bolt of the setup (placement frame), drawn filled. */
  filled: readonly (readonly [number, number])[] = [],
): BedOverlay | undefined {
  if (placement === undefined || machine.isNone()) return undefined
  const m = machine.unwrap()
  if (m.bed.isNone()) return undefined
  const { x: px, y: py } = placement
  if (px === undefined && py === undefined) return undefined
  const tx = m.travel.x.canonical
  const ty = m.travel.y.canonical
  const holes = m.bedHoles().filter((h) => inside(h.x, tx) && inside(h.y, ty))
  if (holes.length === 0) return undefined
  const radius = m.bed.unwrap().holeDiameter.canonical / 2
  const z = -thickness
  const u = (x: number) => x - zero[0] || 0
  const v = (y: number) => y - zero[1] || 0
  if (px !== undefined && py !== undefined)
    return {
      holes: holes.map((h) => [u(h.x - px), v(h.y - py)] as const),
      radius,
      z,
      lines: [],
      ...(marked.length === 0
        ? {}
        : { marked: marked.map((h) => [u(h.x - px), v(h.y - py)] as const) }),
      ...(filled.length === 0
        ? {}
        : { filled: filled.map(([x, y]) => [u(x - px), v(y - py)] as const) }),
    }
  const { columns, rows } = bedLines(holes)
  const [L, W] = stock
  const lines: ReachSegment[] =
    px !== undefined
      ? columns.map((x) => [
          [u(x - px), v(-REACH_OVERRUN)],
          [u(x - px), v(W + REACH_OVERRUN)],
        ])
      : rows.map((y) => [
          [u(-REACH_OVERRUN), v(y - py!)],
          [u(L + REACH_OVERRUN), v(y - py!)],
        ])
  return { holes: [], radius, z, lines }
}

/**
 * Hardening DF198 BH4: the bed's holes as viewport pick targets while a field picks one
 * (`bedHolePick`, a bolt's Hole): every hole of the machine copy in the travel at `hole −
 * placement` less the work zero, on the spoilboard top; a click calls the pick's `onPick` with
 * the label, then `done`. Needs both placement axes (undefined otherwise, as without a pattern).
 */
export function bedHoleTargets(
  pick: BedHolePick,
  placement: PlacementDTO | undefined,
  machine: Option<Machine>,
  thickness: number,
  zero: readonly [number, number],
  units: UnitSystem,
  done: () => void,
): PickTargets | undefined {
  if (placement?.x === undefined || placement.y === undefined || machine.isNone()) return undefined
  const m = machine.unwrap()
  const tx = m.travel.x.canonical
  const ty = m.travel.y.canonical
  const { x: px, y: py } = placement
  const targets = m
    .bedHoles()
    .filter((h) => inside(h.x, tx) && inside(h.y, ty))
    .map((h) => {
      const at = [h.x - px - zero[0] || 0, h.y - py - zero[1] || 0, -thickness] as const
      return {
        key: h.label,
        at,
        label: planMessages.bedBolt.target(
          h.label,
          lengthSource(at[0], units),
          lengthSource(at[1], units),
        ),
        current: h.label === pick.current,
        onPick: () => {
          pick.onPick(h.label)
          done()
        },
      }
    })
  return targets.length === 0 ? undefined : { kind: 'bedHole', targets }
}
