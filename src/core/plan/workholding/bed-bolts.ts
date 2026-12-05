/**
 * Hardening DF198 BH4: bed bolts (a `screw` with `hole`) beyond their resolution in `items.ts`:
 * the hole Add › Bolt in a bed hole picks, and the labels following a machine copy update. BH5:
 * the holes carrying a bolt (the scenes fill them).
 * Doc: docs/modes/bed-hole-pattern.md#4-bolts-on-the-holes-as-obstacles
 *
 * Pure and headless.
 */
import { BED_LABEL_TOLERANCE, type BedHole } from '../../library/bed'
import type { PlanDTO } from '../plan.dto'
import type { ResolvedItem, SetupStock } from './items'

/**
 * The hole a new bed bolt goes in (bed-hole-pattern.md § 4): the free hole (no bolt of the setup
 * in it) nearest the stock's front-left corner inside its footprint (`placement` + `[0, L] ×
 * [0, W]`, placement frame), else the free hole nearest that corner; undefined without a free
 * hole. Needs both placement axes (the caller asks to set them first).
 */
export function freeBedHole(
  holes: readonly BedHole[],
  taken: ReadonlySet<string>,
  placement: readonly [number, number],
  stock: Pick<SetupStock, 'length' | 'width'>,
): BedHole | undefined {
  const [px, py] = placement
  const free = holes.filter((h) => !taken.has(h.label))
  const inside = free.filter(
    (h) => h.x >= px && h.x <= px + stock.length && h.y >= py && h.y <= py + stock.width,
  )
  const d = (h: BedHole) => Math.hypot(h.x - px, h.y - py)
  const pool = inside.length > 0 ? inside : free
  return pool.reduce<BedHole | undefined>(
    (best, h) => (best && d(best) <= d(h) ? best : h),
    undefined,
  )
}

/**
 * After a plan's machine copy changed from `before` to `after` holes: every bed bolt follows its
 * hole by position (within the labels' 0.05 mm), since labels come from positions and an added
 * column or row renames holes (BH1 notes: "Labels move when holes are added"). A hole that is gone
 * keeps its label (`plan.workholding.noBedHole` then says so). Mutates `plan`; returns whether a
 * label changed.
 */
export function followBedHoles(
  plan: Pick<PlanDTO, 'setups'>,
  before: readonly BedHole[],
  after: readonly BedHole[],
): boolean {
  const old = new Map(before.map((h) => [h.label, h]))
  let changed = false
  for (const setup of plan.setups)
    for (const item of setup.workholding ?? []) {
      if (item.kind !== 'screw' || item.hole === undefined) continue
      const was = old.get(item.hole)
      if (was === undefined) continue
      const now = after.find(
        (h) =>
          Math.abs(h.x - was.x) <= BED_LABEL_TOLERANCE &&
          Math.abs(h.y - was.y) <= BED_LABEL_TOLERANCE,
      )
      if (now !== undefined && now.label !== item.hole) {
        item.hole = now.label
        changed = true
      }
    }
  return changed
}

/**
 * The holes that carry a bolt of `items` (placement frame, mm; from the machine copy's labels),
 * for the scenes' filled holes (bed-hole-pattern.md § 2); a bolt naming no hole of the copy has
 * none.
 */
export function boltHoles(items: readonly ResolvedItem[]): (readonly [number, number])[] {
  const out: (readonly [number, number])[] = []
  for (const i of items) if (i.kind === 'screw' && i.bed?.at !== undefined) out.push(i.bed.at)
  return out
}
