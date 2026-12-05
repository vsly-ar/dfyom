/**
 * Hardening DF198 BH4: bed bolts (a `screw` with `hole`) beyond their resolution in `items.ts`:
 * the hole Add › Bolt in a bed hole picks, and the labels following a machine copy update. BH5:
 * the holes carrying a bolt (the scenes fill them). BH6: a tile copy's bolt on the same stock spot.
 * Doc: docs/modes/bed-hole-pattern.md#4-bolts-on-the-holes-as-obstacles
 *
 * Pure and headless.
 */
import { BED_LABEL_TOLERANCE, bedLineLabels, columnLetters, type BedHole } from '../../library/bed'
import type { PlanDTO } from '../plan.dto'
import { offBedSide, type ResolvedItem, type SetupStock } from './items'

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

/**
 * Hardening DF198 BH6: where a bed bolt goes on a tile copy (bed-hole-pattern.md § 5 Tile copies'
 * bolts, BQ9 (a)): the same spot on the stock, so the hole `by` mm further towards −`axis` (the
 * push moves the stock back by k × step). The hole there by position (within the labels' 0.05 mm);
 * else a label the bed does not have, so `noBedHole` says so on that tile: a column or row line
 * there with the other axis' label (a left-out hole), or one past the pattern's front / left end
 * (`offBedSide`: rows 0, −1, … in front of row 1; columns −A, −B, … left of column A) when `by`
 * lands on whole `pitch`es there. Undefined when the spot falls between the lines (a push that is
 * no whole pitch): the bolt then stays in its hole (the stock needs a new hole there).
 */
export function shiftedBedHole(
  holes: readonly BedHole[],
  label: string,
  axis: 'x' | 'y',
  by: number,
  pitch: number | undefined,
): string | undefined {
  const from = holes.find((h) => h.label === label)
  const m = /^([A-Z]+)(\d+)$/.exec(label)
  if (from === undefined || m === null) return undefined
  const target = axis === 'x' ? from.x - by : from.y - by
  const near = (a: number, b: number) => Math.abs(a - b) <= BED_LABEL_TOLERANCE
  const hit = holes.find((h) =>
    axis === 'x' ? near(h.x, target) && near(h.y, from.y) : near(h.y, target) && near(h.x, from.x),
  )
  if (hit !== undefined) return hit.label
  const { columns, rows } = bedLineLabels(holes)
  const lines = axis === 'x' ? columns : rows
  const line = lines.find((l) => near(l.at, target))
  const join = (along: string) => (axis === 'x' ? `${along}${m[2]}` : `${m[1]}${along}`)
  if (line !== undefined) return join(line.label)
  const first = lines[0]
  if (first === undefined || pitch === undefined || target > first.at) return undefined
  const n = Math.round((first.at - target) / pitch)
  if (n < 1 || !near(first.at - n * pitch, target)) return undefined
  return join(axis === 'x' ? `-${columnLetters(n - 1)}` : String(1 - n))
}

export { offBedSide }
