// The machine form's bed hole pattern helpers (hardening DF198 BH1): a new pattern sized to the
// travel, the draft's pattern in mm for the preview, the extra-hole list as text (Paste) and the
// left-out labels. Pure; the group is BedHolesGroup.tsx.
// Doc: docs/modes/bed-hole-pattern.md#1-define-the-pattern-library-and-run
import {
  BED_LABEL_TOLERANCE,
  BED_LIMITS,
  bedHolesMm,
  type BedPatternMm,
  type XY,
} from '../../../core/library/bed'
import { Machine } from '../../../core/library/machine'
import type { MachineValuesDTO } from '../../../core/library/machine.dto'
import type { BedDTO } from '../../../core/library/bed.dto'
import { sourceFor } from '../../../core/library/values-input'
import type { UnitSystem } from '../../../core/project/document'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import { Quantity } from '../../../core/quantity/quantity'
import { cleanValues, libraryUnit, qdto, quantityOf, type MachineDraft, type QDto } from './form'

type Len = QDto<'length'>

/**
 * A new pattern: one grid of holes 20 mm (1 in) apart, the first 10 mm (1/2 in) in from the
 * travel's left and front ends, as many as fit the travel (at most 100 per axis); M6 (1/4 in)
 * holes and bolt sizes from the doc's sketch. A starting point to measure and correct, not a
 * preset of any machine.
 */
export function newBed(travel: { x: QuantityDTO; y: QuantityDTO }, units: UnitSystem): BedDTO {
  const mm = units === 'mm'
  const first = mm ? 10 : 12.7
  const pitch = mm ? 20 : 25.4
  const fit = (t: QuantityDTO) => {
    const length = quantityOf(t)?.canonical ?? 0
    return Math.max(1, Math.min(BED_LIMITS.count, Math.floor((length - 2 * first) / pitch) + 1))
  }
  const l = (metric: string, inch: string) => qdto('length', mm ? metric : inch, units)
  return {
    grids: [
      {
        at: [l('10', '1/2'), l('10', '1/2')],
        pitch: [l('20', '1'), l('20', '1')],
        count: [fit(travel.x), fit(travel.y)],
      },
    ],
    holeDiameter: l('6.5', '1/4'),
    thread: mm ? 'M6' : '1/4-20',
    bolt: { headDiameter: l('10', '1/2'), headHeight: l('8', '5/16') },
  }
}

/**
 * Another grid: the last one's pitch and counts, starting half a pitch further in (a staggered
 * pattern); the first grid as a new pattern's.
 */
export function nextGrid(
  bed: BedDTO,
  travel: { x: QuantityDTO; y: QuantityDTO },
  units: UnitSystem,
): BedDTO['grids'][number] {
  const last = bed.grids[bed.grids.length - 1]
  if (last === undefined) return newBed(travel, units).grids[0]!
  const half = (at: QuantityDTO, pitch: QuantityDTO) => {
    const a = quantityOf(at)?.canonical ?? 0
    const p = quantityOf(pitch)?.canonical ?? 0
    return mmDto(a + p / 2, units)
  }
  return {
    at: [half(last.at[0], last.pitch[0]), half(last.at[1], last.pitch[1])],
    pitch: last.pitch,
    count: last.count,
  }
}

/** A length typed in the window's unit from mm ("26.8", or inches to 4 places). */
function mmDto(mm: number, units: UnitSystem): Len {
  const v = units === 'mm' ? mm : mm / 25.4
  const source = String(Math.round(v * 1e4) / 1e4)
  return qdto('length', source, units)
}

/** The draft's pattern in mm (the preview), undefined while a value does not read. */
export function draftPatternMm(bed: BedDTO): BedPatternMm | undefined {
  const mm = (p: readonly [QuantityDTO, QuantityDTO]): XY<number> | undefined => {
    const x = quantityOf(p[0])?.canonical
    const y = quantityOf(p[1])?.canonical
    return x === undefined || y === undefined ? undefined : [x, y]
  }
  const grids: BedPatternMm['grids'][number][] = []
  for (const g of bed.grids) {
    const at = mm(g.at)
    const pitch = mm(g.pitch)
    if (at === undefined || pitch === undefined) return undefined
    if (pitch[0] <= 0 || pitch[1] <= 0) return undefined
    const count: XY<number> = [g.count[0], g.count[1]]
    if (!count.every((n) => Number.isInteger(n) && n >= 1 && n <= BED_LIMITS.count))
      return undefined
    grids.push({ at, pitch, count })
  }
  const extra: XY<number>[] = []
  for (const p of bed.extra ?? []) {
    const v = mm(p)
    if (v === undefined) return undefined
    extra.push(v)
  }
  const total = grids.reduce((n, g) => n + g.count[0] * g.count[1], 0) + extra.length
  if (total > BED_LIMITS.holes) return undefined
  return { grids, extra, omit: bed.omit ?? [] }
}

/**
 * The marked work area as the usable stretch per axis from the travel's left/front ends (mm, what
 * Plan uses: `Machine.usableRange`), undefined without marks or while the draft does not load.
 */
export function draftWorkArea(values: MachineDraft): { x: XY<number>; y: XY<number> } | undefined {
  if (values.workArea?.x === undefined && values.workArea?.y === undefined) return undefined
  const m = Machine.fromDTO(cleanValues(values).values as MachineValuesDTO)
  if (m.isErr()) return undefined
  const machine = m.unwrap()
  return { x: machine.usableRange('x'), y: machine.usableRange('y') }
}

/** The extra holes as the Paste dialog's text: one `x, y` line per hole. */
export function holeListText(extra: BedDTO['extra'], units: UnitSystem): string {
  return (extra ?? []).map(([x, y]) => `${sourceFor(x, units)}, ${sourceFor(y, units)}`).join('\n')
}

export interface HoleListParse {
  readonly points: [Len, Len][]
  /** 1-based line numbers that do not read as two lengths. */
  readonly badLines: number[]
}

/**
 * Lines of `x, y` or `x; y` (a tab or spaces also separate; a CSV export pastes as it is) in the
 * window's unit, a unit may be written ("10 mm"). Blank lines, `#` comments and a first line
 * without digits (a CSV header) are skipped.
 */
export function parseHoleList(text: string, units: UnitSystem): HoleListParse {
  const points: [Len, Len][] = []
  const badLines: number[] = []
  const unit = libraryUnit('length', units)
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || (i === 0 && !/\d/.test(line))) return
    const parts = (
      line.includes(';')
        ? line.split(';')
        : /[,\t]/.test(line)
          ? line.split(/[,\t]/)
          : line.split(/\s+(?=[-+.\d])/)
    )
      .map((s) => s.trim())
      .filter((s) => s !== '')
    const qs = parts.map((s) => Quantity.parse(s, { kind: 'length', defaultUnit: unit }))
    if (qs.length !== 2 || qs.some((q) => q.isErr())) {
      badLines.push(i + 1)
      return
    }
    points.push([qs[0]!.unwrap().toDTO() as Len, qs[1]!.unwrap().toDTO() as Len])
  })
  return { points, badLines }
}

/**
 * The next draft with its left-out holes kept in place: labels come from positions over all holes,
 * so a new extra hole or an edited grid can rename the holes (B2 becomes C3); the left-out labels
 * are renamed with them (by position, within the label tolerance), and dropped when their hole is
 * gone. An edit of the left-out list itself is kept as typed. Doc: bed-hole-pattern.md#implementation-notes-bh1
 */
export function withOmitFollowing(prev: BedDTO, next: BedDTO): BedDTO {
  const omit = prev.omit ?? []
  if (omit.length === 0 || next.omit !== prev.omit) return next
  const before = draftPatternMm(prev)
  const after = draftPatternMm({ ...next, omit: [] })
  if (before === undefined || after === undefined) return next
  const at = new Map(bedHolesMm({ ...before, omit: [] }).map((h) => [h.label, h]))
  const holes = bedHolesMm(after)
  const kept: string[] = []
  for (const label of omit) {
    const old = at.get(label)
    const now =
      old === undefined
        ? undefined
        : holes.find(
            (h) =>
              Math.abs(h.x - old.x) <= BED_LABEL_TOLERANCE &&
              Math.abs(h.y - old.y) <= BED_LABEL_TOLERANCE,
          )
    if (now !== undefined && !kept.includes(now.label)) kept.push(now.label)
  }
  const { omit: _omit, ...rest } = next
  return kept.length === 0 ? rest : { ...rest, omit: kept }
}

/** Left-out labels from text ("b2, C3 d4"): upper case, unique, in order. */
export function parseLabels(text: string): string[] {
  const out: string[] = []
  for (const s of text.split(/[\s,;]+/)) {
    const label = s.trim().toUpperCase()
    if (label !== '' && !out.includes(label)) out.push(label)
  }
  return out
}

/** The label toggled in or out of the left-out list (a click in the preview). */
export function toggledLabel(omit: readonly string[], label: string): string[] {
  return omit.includes(label) ? omit.filter((l) => l !== label) : [...omit, label]
}
