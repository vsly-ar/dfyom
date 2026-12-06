/**
 * Bed hole pattern: the bolt holes of a machine's bed or spoilboard (hardening DF198 SP5, slice
 * BH1). Rectangular grids, extra holes and left-out holes in the placement frame (mm from the
 * travel's left/front ends to each hole's centre), the hole Ø, thread and the bolt used; the
 * derived holes and their labels ("C3": column letter by distinct X from the left, row number by
 * distinct Y from the front). Pure and headless. Doc: docs/modes/bed-hole-pattern.md#model
 */
import type { InvariantChecker } from '../../shared/model'
import { collect, None, Some, type AppResult, type Option } from '../../shared/result'
import type { Quantity } from '../quantity/quantity'
import type { QuantityDTO } from '../quantity/quantity.dto'
import { checkKind, checkPositive, checkText, collectFields, quantityFromDTO } from './item'
import type { BedDTO, BedGridDTO } from './bed.dto'

/** Limits of the model (bed-hole-pattern.md § Machine field `bed`). */
export const BED_LIMITS = {
  grids: 4,
  count: 100,
  holes: 2000,
  extra: 200,
  thread: 20,
} as const

/** Positions within this distance (mm) share a column or a row. */
export const BED_LABEL_TOLERANCE = 0.05

export type XY<T> = readonly [T, T]

export interface BedGrid {
  /** The grid's front-left hole centre (lengths, placement frame). */
  readonly at: XY<Quantity>
  /** Centre-to-centre distance along X and Y (lengths > 0). */
  readonly pitch: XY<Quantity>
  /** Columns along +X and rows along +Y (integers 1–100). */
  readonly count: XY<number>
}

export interface BedBolt {
  /** Head (washer included) Ø: the obstacle's diameter. */
  readonly headDiameter: Quantity
  /** Head and washer height. */
  readonly headHeight: Quantity
}

/** A machine's bed hole pattern (bed-hole-pattern.md#machine-field-bed). */
export interface Bed {
  readonly grids: readonly BedGrid[]
  readonly extra: readonly XY<Quantity>[]
  /** Labels of grid holes that do not exist. */
  readonly omit: readonly string[]
  readonly holeDiameter: Quantity
  /** Display only ("M6"). */
  readonly thread: Option<string>
  /**
   * Flush metal threaded inserts at the spoilboard top (BH8): a through cut whose breakthrough
   * passes over a hole ring warns (`plan.workholding.bedInsert`).
   */
  readonly inserts: boolean
  readonly bolt: BedBolt
}

/** A hole of the pattern: its label and centre (mm, placement frame). */
export interface BedHole {
  readonly label: string
  readonly x: number
  readonly y: number
}

/** The pattern in plain mm, as the derivation takes it (a draft in the form, a model's). */
export interface BedPatternMm {
  readonly grids: readonly {
    readonly at: XY<number>
    readonly pitch: XY<number>
    readonly count: XY<number>
  }[]
  readonly extra?: readonly XY<number>[] | undefined
  readonly omit?: readonly string[] | undefined
}

/** Column letters A…Z, AA, AB, … (bijective base 26) of the 0-based column `i`. */
export function columnLetters(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26))
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

/** The number of grid holes (before left-out holes; overlaps counted twice). */
export function bedGridHoleCount(p: BedPatternMm): number {
  return p.grids.reduce((n, g) => n + g.count[0] * g.count[1], 0)
}

/** Distinct values within the tolerance, ascending: each cluster's first value. */
function clusters(values: readonly number[]): number[] {
  const out: number[] = []
  for (const v of [...values].sort((a, b) => a - b)) {
    const last = out[out.length - 1]
    if (last === undefined || v - last > BED_LABEL_TOLERANCE) out.push(v)
  }
  return out
}

/** The index of the cluster `v` belongs to (the last start ≤ v + tolerance). */
function clusterIndex(starts: readonly number[], v: number): number {
  let i = 0
  while (i + 1 < starts.length && starts[i + 1]! <= v + 1e-9) i++
  return i
}

const round = (v: number) => Math.round(v * 1e6) / 1e6

interface LabelledHole extends BedHole {
  readonly column: number
  readonly row: number
  readonly grid: boolean
}

/** Every grid and extra hole with its label, before left-out holes are removed; one per label. */
function labelled(p: BedPatternMm): LabelledHole[] {
  const raw: { x: number; y: number; grid: boolean }[] = []
  for (const g of p.grids)
    for (let j = 0; j < g.count[1]; j++)
      for (let i = 0; i < g.count[0]; i++)
        raw.push({
          x: round(g.at[0] + i * g.pitch[0]),
          y: round(g.at[1] + j * g.pitch[1]),
          grid: true,
        })
  for (const [x, y] of p.extra ?? []) raw.push({ x: round(x), y: round(y), grid: false })
  const xs = clusters(raw.map((h) => h.x))
  const ys = clusters(raw.map((h) => h.y))
  const byLabel = new Map<string, LabelledHole>()
  for (const h of raw) {
    const column = clusterIndex(xs, h.x)
    const row = clusterIndex(ys, h.y)
    const label = `${columnLetters(column)}${row + 1}`
    const seen = byLabel.get(label)
    // a hole on two grids, or on a grid and in the extra list, is one hole (a grid one)
    if (seen === undefined || (!seen.grid && h.grid))
      byLabel.set(label, { label, x: h.x, y: h.y, column, row, grid: h.grid })
  }
  return [...byLabel.values()].sort((a, b) => a.row - b.row || a.column - b.column)
}

/** Labels of the grid holes (what `omit` may name). */
export function bedGridLabels(p: BedPatternMm): Set<string> {
  return new Set(
    labelled(p)
      .filter((h) => h.grid)
      .map((h) => h.label),
  )
}

/**
 * The pattern's holes, front row first, left to right: grids and extra holes labelled over their
 * union, left-out holes removed (bed-hole-pattern.md § Machine field `bed`, Labels).
 */
export function bedHolesMm(p: BedPatternMm): BedHole[] {
  const omit = new Set(p.omit ?? [])
  return labelled(p)
    .filter((h) => !(h.grid && omit.has(h.label)))
    .map(({ label, x, y }) => ({ label, x, y }))
}

/** A column (letter, first hole's X) or a row (number, first hole's Y) of the holes (mm). */
export interface BedLine {
  readonly label: string
  readonly at: number
}

/**
 * The holes' columns and rows with their labels (BH3: the pick panel's bolt lines): per column
 * letter its first hole's X, per row number its first hole's Y (mm), ascending; holes as
 * `bedHolesMm` gives.
 */
export function bedLineLabels(holes: readonly BedHole[]): {
  columns: BedLine[]
  rows: BedLine[]
} {
  const columns = new Map<string, number>()
  const rows = new Map<string, number>()
  for (const h of holes) {
    const m = /^([A-Z]+)(\d+)$/.exec(h.label)
    if (m === null) continue
    if (!columns.has(m[1]!)) columns.set(m[1]!, h.x)
    if (!rows.has(m[2]!)) rows.set(m[2]!, h.y)
  }
  const sorted = (lines: Map<string, number>) =>
    [...lines].map(([label, at]) => ({ label, at })).sort((a, b) => a.at - b.at)
  return { columns: sorted(columns), rows: sorted(rows) }
}

/**
 * The holes' columns and rows (BH2: the lines drawn with one placed axis): per column letter its
 * first hole's X, per row number its first hole's Y (mm), ascending; holes as `bedHolesMm` gives.
 */
export function bedLines(holes: readonly BedHole[]): { columns: number[]; rows: number[] } {
  const { columns, rows } = bedLineLabels(holes)
  return { columns: columns.map((l) => l.at), rows: rows.map((l) => l.at) }
}

/**
 * The pattern's pitch along an axis (0 = X, 1 = Y; mm): the smallest pitch of the grids with more
 * than one hole along it (extra holes do not count); undefined when no grid repeats along it
 * (bed-hole-pattern.md § 3 One hole over, § 5 Step).
 */
export function bedPitch(p: BedPatternMm, axis: 0 | 1): number | undefined {
  const pitches = p.grids.filter((g) => g.count[axis] > 1).map((g) => g.pitch[axis])
  return pitches.length === 0 ? undefined : Math.min(...pitches)
}

/** The pattern of a model bed in mm. */
export function bedPatternMm(bed: Bed): BedPatternMm {
  const mm = (p: XY<Quantity>): XY<number> => [p[0].canonical, p[1].canonical]
  return {
    grids: bed.grids.map((g) => ({ at: mm(g.at), pitch: mm(g.pitch), count: g.count })),
    extra: bed.extra.map(mm),
    omit: bed.omit,
  }
}

/** `bedHoles(machine)` of the doc: the holes of a machine's bed, none without a pattern. */
export function bedHoles(bed: Option<Bed>): BedHole[] {
  return bed.isSome() ? bedHolesMm(bedPatternMm(bed.unwrap())) : []
}

/** The bed's rules, inside the machine constructor's `invariants()` body, below `path`. */
export function checkBed(c: InvariantChecker, path: readonly string[], bed: Bed): void {
  const at = (...p: (string | number)[]) => [...path, ...p]
  c.check(
    bed.grids.length <= BED_LIMITS.grids,
    at('grids'),
    'maxGrids',
    `must be at most ${BED_LIMITS.grids} grids`,
    { max: BED_LIMITS.grids, actual: bed.grids.length },
  )
  let lengthsOk = true
  bed.grids.forEach((g, i) => {
    for (const a of [0, 1] as const) {
      lengthsOk = checkKind(c, at('grids', i, 'at', a), g.at[a], 'length') && lengthsOk
      lengthsOk = checkKind(c, at('grids', i, 'pitch', a), g.pitch[a], 'length') && lengthsOk
      checkPositive(c, at('grids', i, 'pitch', a), g.pitch[a], 'length')
      const n = g.count[a]
      c.check(
        Number.isInteger(n) && n >= 1 && n <= BED_LIMITS.count,
        at('grids', i, 'count', a),
        'count',
        `must be a whole number from 1 to ${BED_LIMITS.count}`,
        { min: 1, max: BED_LIMITS.count, actual: n },
      )
    }
  })
  c.check(
    bed.extra.length <= BED_LIMITS.extra,
    at('extra'),
    'maxExtra',
    `must be at most ${BED_LIMITS.extra} holes`,
    { max: BED_LIMITS.extra, actual: bed.extra.length },
  )
  bed.extra.forEach((p, i) => {
    for (const a of [0, 1] as const)
      lengthsOk = checkKind(c, at('extra', i, a), p[a], 'length') && lengthsOk
  })
  checkPositive(c, at('holeDiameter'), bed.holeDiameter, 'length')
  checkPositive(c, at('bolt', 'headDiameter'), bed.bolt.headDiameter, 'length')
  checkPositive(c, at('bolt', 'headHeight'), bed.bolt.headHeight, 'length')
  if (bed.thread.isSome()) checkText(c, at('thread'), bed.thread.unwrap(), 1, BED_LIMITS.thread)
  if (!lengthsOk) return
  const pattern = bedPatternMm(bed)
  const counted = bedGridHoleCount(pattern) + bed.extra.length
  c.check(
    counted <= BED_LIMITS.holes,
    at('grids'),
    'maxHoles',
    `must be at most ${BED_LIMITS.holes} holes in all`,
    { max: BED_LIMITS.holes, actual: counted },
  )
  c.check(counted > 0, at('grids'), 'noHoles', 'give a grid or an extra hole')
  // labels only for a pattern within the limits (the count bounds the work)
  if (counted > BED_LIMITS.holes || bed.omit.length === 0) return
  const grid = bedGridLabels(pattern)
  bed.omit.forEach((label, i) =>
    c.check(grid.has(label), at('omit', i), 'unknownHole', 'must name a grid hole', {
      actual: label,
    }),
  )
}

const xyFromDTO = (p: readonly [QuantityDTO, QuantityDTO], ...path: (string | number)[]) =>
  collect([quantityFromDTO(p[0], ...path, 0), quantityFromDTO(p[1], ...path, 1)]).map(
    ([x, y]) => [x, y] as XY<Quantity>,
  )

function gridFromDTO(g: BedGridDTO, path: (string | number)[]): AppResult<BedGrid> {
  return collectFields({
    at: xyFromDTO(g.at, ...path, 'at'),
    pitch: xyFromDTO(g.pitch, ...path, 'pitch'),
  }).map((q) => ({ ...q, count: [g.count[0], g.count[1]] as XY<number> }))
}

/** The bed of shape-checked values (issues below `path`); rules: `checkBed`. */
export function bedFromDTO(dto: BedDTO, ...path: string[]): AppResult<Bed> {
  return collectFields({
    grids: collect(dto.grids.map((g, i) => gridFromDTO(g, [...path, 'grids', i]))),
    extra: collect((dto.extra ?? []).map((p, i) => xyFromDTO(p, ...path, 'extra', i))),
    holeDiameter: quantityFromDTO(dto.holeDiameter, ...path, 'holeDiameter'),
    headDiameter: quantityFromDTO(dto.bolt.headDiameter, ...path, 'bolt', 'headDiameter'),
    headHeight: quantityFromDTO(dto.bolt.headHeight, ...path, 'bolt', 'headHeight'),
  }).map((q) => ({
    grids: q.grids,
    extra: q.extra,
    omit: [...(dto.omit ?? [])],
    holeDiameter: q.holeDiameter,
    thread: dto.thread === undefined ? None : Some(dto.thread),
    inserts: dto.inserts === true,
    bolt: { headDiameter: q.headDiameter, headHeight: q.headHeight },
  }))
}

export function bedToDTO(bed: Bed): BedDTO {
  const xy = (p: XY<Quantity>) => [p[0].toDTO(), p[1].toDTO()]
  // the lengths' kind is a model invariant, so the length DTO type holds
  return {
    grids: bed.grids.map((g) => ({ at: xy(g.at), pitch: xy(g.pitch), count: [...g.count] })),
    ...(bed.extra.length > 0 ? { extra: bed.extra.map(xy) } : {}),
    ...(bed.omit.length > 0 ? { omit: [...bed.omit] } : {}),
    holeDiameter: bed.holeDiameter.toDTO(),
    ...(bed.thread.isSome() ? { thread: bed.thread.unwrap() } : {}),
    ...(bed.inserts ? { inserts: true } : {}),
    bolt: { headDiameter: bed.bolt.headDiameter.toDTO(), headHeight: bed.bolt.headHeight.toDTO() },
  } as BedDTO
}

/** A deep-frozen copy (the machine is immutable). */
export function frozenBed(bed: Bed): Bed {
  return Object.freeze({
    grids: Object.freeze(
      bed.grids.map((g) =>
        Object.freeze({
          at: Object.freeze([...g.at]) as XY<Quantity>,
          pitch: Object.freeze([...g.pitch]) as XY<Quantity>,
          count: Object.freeze([...g.count]) as XY<number>,
        }),
      ),
    ),
    extra: Object.freeze(bed.extra.map((p) => Object.freeze([...p]) as XY<Quantity>)),
    omit: Object.freeze([...bed.omit]),
    holeDiameter: bed.holeDiameter,
    thread: bed.thread,
    inserts: bed.inserts,
    bolt: Object.freeze({ ...bed.bolt }),
  })
}
