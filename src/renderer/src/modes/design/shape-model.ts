// The Shape Editor's view of a named shape (task U1), pure: stored items as numbers (mm, degrees)
// for the live outline and as sources for command args, the args of one field edit or one handle
// drag (`design.shape.item.update`, sources written in the unit as typed), the items a new shape
// or item starts with, and where a command issue belongs. Commands do the checking.
// Doc: docs/modes/design-v0.3.md#shape-definition, docs/conventions/ui.md#shape-editor
import { itemQuantities, mapItem, withOffsetSources } from '../../../../core/design/shape'
import { itemChain, maxCornerRadius } from '../../../../core/design/shape-items'
import { chainBounds } from '../../../../core/geometry/2d/model'
import type {
  RepeatKind,
  ShapeDTO,
  ShapeItem,
  ShapeItemDTO,
  ShapeItemKind,
  ShapeSegment,
} from '../../../../core/design/shape.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { parseLiteral } from '../../../../core/quantity/parse'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { UNITS } from '../../../../core/quantity/units'
import type { Issue } from '../../../../shared/errors/app-error'
import { defaultPrecision } from '../../ui/QuantityInput/reading'
import { isFormula, quantityOf } from './model'
import { segmentGeometry } from './segment-size'
import { maxOf, minOf } from '../../../../shared/long-arrays'

export type ItemNumbers = ShapeItem<number>
export type ItemSources = ShapeItem<string>
type ParamPath = readonly (string | number)[]

/** The item's quantities as numbers (mm, degrees, sides); undefined if a stored value does not load. */
export function itemNumbers(dto: ShapeItemDTO): ItemNumbers | undefined {
  let ok = true
  const out = mapItem(dto, (q: QuantityDTO) => {
    const v = quantityOf(q)
    if (v === undefined) ok = false
    return v?.canonical ?? 0
  })
  return ok ? out : undefined
}

/**
 * The shape's items as numbers (the resolver's definition), or undefined. With the part's
 * `shapes`, offset items carry their source inlined (core `withOffsetSources`; `self` is the
 * shape's own id, so a self-reference reads as a cycle); without, they resolve as `unknownShape`.
 */
export function definitionNumbers(
  items: readonly ShapeItemDTO[],
  shapes?: readonly ShapeDTO[],
  self?: string,
): ItemNumbers[] | undefined {
  const out: ItemNumbers[] = []
  for (const dto of items) {
    const n = itemNumbers(dto)
    if (n === undefined) return undefined
    out.push(n)
  }
  if (shapes === undefined) return out
  const lookup = (id: string) => {
    const s = shapes.find((x) => x.id === id)
    return s === undefined || s.owner !== undefined ? undefined : definitionNumbers(s.items)
  }
  return [...withOffsetSources(out, lookup, new Set(self === undefined ? [] : [self]))]
}

/** The item as command args: quantities as entered. */
export function itemSources(dto: ShapeItemDTO): ItemSources {
  return mapItem(dto, (q: QuantityDTO) => q.source)
}

/**
 * The fields of path `dto` without segment `k` (as the segment list's Remove does, DF468 for the
 * view's Delete): its fillet dropped, the later fillets one vertex down. Undefined: not a path.
 */
export function withoutSegment(
  dto: ShapeItemDTO,
  k: number,
): { segments: unknown[]; fillets: unknown[] } | undefined {
  const src = itemSources(dto)
  if (src.kind !== 'path' || k < 0 || k >= src.segments.length) return undefined
  const fillets = (src.fillets ?? []).flatMap((f) =>
    f.vertex === k + 1 ? [] : [{ ...f, vertex: f.vertex > k + 1 ? f.vertex - 1 : f.vertex }],
  )
  return { segments: src.segments.filter((_, i) => i !== k), fillets }
}

/**
 * The shape's items as command args without item `n` (the item list's Remove, DF468 for the view's
 * Delete): the first item always adds. Undefined: the last item, which stays.
 */
export function withoutItem(items: readonly ShapeItemDTO[], n: number): unknown[] | undefined {
  if (items.length <= 1 || n < 0 || n >= items.length) return undefined
  const list = items.filter((_, i) => i !== n).map((i) => ({ ...itemSources(i) }))
  list[0] = { ...list[0]!, op: 'add' }
  return list
}

/** The DTO quantity at a parameter path (`center.0`, `segments.2.radius`). */
export function quantityAtPath(dto: ShapeItemDTO, path: ParamPath): QuantityDTO | undefined {
  let v: unknown = dto
  for (const seg of path) {
    if (v === null || typeof v !== 'object') return undefined
    v = (v as Record<string | number, unknown>)[seg]
  }
  return v !== null && typeof v === 'object' && 'source' in v ? (v as QuantityDTO) : undefined
}

/** Whether any of these quantities is a formula (its handle is locked: "Remove the formula to drag."). */
export function anyFormula(dto: ShapeItemDTO, paths: readonly ParamPath[]): boolean {
  return paths.some((p) => {
    const q = quantityAtPath(dto, p)
    return q !== undefined && isFormula(q)
  })
}

const setAt = (root: unknown, path: ParamPath, value: unknown): void => {
  let v = root as Record<string | number, unknown>
  for (const seg of path.slice(0, -1)) v = v[seg] as Record<string | number, unknown>
  v[path.at(-1)!] = value
}

/**
 * The `design.shape.item.update` fields of one edited value: a point is sent as its pair, a path
 * as its whole segment (or fillet) list, any other field alone. A path point also sends the
 * segment list when it carries Curve control points with it (DF502).
 */
export function fieldUpdate(
  dto: ShapeItemDTO,
  path: ParamPath,
  value: unknown,
): Record<string, unknown> {
  const item = structuredClone(itemSources(dto)) as unknown as Record<string, unknown>
  setAt(item, path, value)
  const key = String(path[0])
  // DF502: a typed path point carries the Curve control points attached to it, as a drag does
  const moved = typedVertexMove(dto, path, value)
  if (moved !== undefined && carryControlSources(dto, item, moved.vertex, moved.delta))
    return { [key]: item[key], segments: item['segments'] }
  return { [key]: item[key] }
}

/** The vertex a typed point coordinate moves (−1: the start) and by how much (mm), if any. */
function typedVertexMove(
  dto: ShapeItemDTO,
  path: ParamPath,
  value: unknown,
): { vertex: number; delta: readonly [number, number] } | undefined {
  if (dto.kind !== 'path' || typeof value !== 'string') return undefined
  const axis = path.at(-1)
  if (axis !== 0 && axis !== 1) return undefined
  let vertex: number
  if (path.length === 2 && path[0] === 'start') vertex = -1
  else if (path.length === 4 && path[0] === 'segments' && path[2] === 'to') vertex = Number(path[1])
  else return undefined
  const q = quantityAtPath(dto, path)
  const old = q === undefined ? undefined : quantityOf(q)?.canonical
  const typed = Quantity.parse(value, { kind: 'length', defaultUnit: q?.defaultUnit ?? 'mm' })
  // a formula (or text that does not read) moves nothing it could carry
  if (old === undefined || typed.isErr()) return undefined
  const d = typed.unwrap().canonical - old
  if (d === 0) return undefined
  return { vertex, delta: axis === 0 ? [d, 0] : [0, d] }
}

/**
 * DF502: the control points attached to vertex `vertex` (−1: the start) of path `dto` – `c2` of the
 * Curve ending there and `c1` of the one starting there – moved by `delta` (mm) in `sources` (the
 * item's sources, changed in place), so a typed or sized point carries them as a dragged one does
 * (`carryControls` in bezier-handles.ts; shape-curves.md § Shape Editor). Each written in its own
 * unit to 0.0001 mm; a formula stays. Whether any moved.
 */
export function carryControlSources(
  dto: ShapeItemDTO,
  sources: Record<string, unknown>,
  vertex: number,
  delta: readonly [number, number],
): boolean {
  if (dto.kind !== 'path') return false
  const segments = sources['segments'] as unknown[] | undefined
  if (segments === undefined) return false
  let moved = false
  const carry = (k: number, which: 'c1' | 'c2') => {
    if (dto.segments[k]?.kind !== 'bezier') return
    for (const axis of [0, 1] as const) {
      if (delta[axis] === 0) continue
      const cp = ['segments', k, which, axis] as const
      const q = quantityAtPath(dto, cp)
      const at = q === undefined ? undefined : quantityOf(q)
      if (q === undefined || at === undefined || isFormula(q)) continue
      setAt(sources, cp, dragSource(q, at.canonical + delta[axis], CARRY_STEP_MM))
      moved = true
    }
  }
  if (vertex >= 0) carry(vertex, 'c2')
  carry(vertex + 1, 'c1')
  return moved
}

/** The rounding of a carried control point: as a typed size is written (0.0001 mm). */
const CARRY_STEP_MM = 1e-4

/**
 * A dragged value as a source in the unit the stored value is written in (a bare number stays
 * bare), rounded to `stepMm` (converted to that unit, 1-2-5 rounded): the field's unit and
 * tolerance stay as typed (ui.md § Shapes: snapping and dragging never change the unit).
 */
export function dragSource(
  dto: QuantityDTO | undefined,
  mm: number,
  stepMm: number,
  up = false,
): string {
  return dragRounding(dto, mm, stepMm, up).source
}

/** `dragSource` and the number it writes, in mm; `up` rounds up instead of to the nearest step. */
function dragRounding(
  dto: QuantityDTO | undefined,
  mm: number,
  stepMm: number,
  up = false,
): { source: string; mm: number } {
  const kind = dto?.kind ?? 'length'
  const defaultUnit = dto?.defaultUnit ?? 'mm'
  const literal = dto === undefined ? undefined : parseLiteral(dto.source, { kind, defaultUnit })
  const nominal = literal?.isOk() ? literal.unwrap().nominal : undefined
  const unit = nominal?.unit.unwrapOr(defaultUnit) ?? defaultUnit
  const factor = UNITS[unit].factor.toNumber()
  const step = niceStep(stepMm / factor)
  const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9))
  const steps = mm / factor / step
  const value = +((up ? Math.ceil(steps - 1e-9) : Math.round(steps)) * step).toFixed(digits)
  const text = String(value)
  const source =
    dto === undefined || nominal === undefined
      ? text
      : dto.source.slice(0, nominal.start) + text + dto.source.slice(nominal.end)
  return { source, mm: value * factor }
}

/** The number at a parameter path of an item's numbers (`segments.2.to.0`), if any. */
export function numberAtPath(item: ItemNumbers | undefined, path: ParamPath): number | undefined {
  let v: unknown = item
  for (const seg of path) v = (v as Record<string | number, unknown> | undefined)?.[seg]
  return typeof v === 'number' ? v : undefined
}

/**
 * DF321: the source a field shows while a handle drags its value to `mm` (the stored source with
 * its number replaced, to 0.01 mm), whether or not the shape can take it.
 */
export function liveSource(dto: QuantityDTO | undefined, mm: number): string {
  return dragSource(dto, mm, 0.01)
}

/**
 * The 1-2-5 step at or above `x` (> 0), exactly the decimal literal. DF667: in some V8 versions
 * `10 ** -4` is an ulp under 1e-4 (Node 22, CI's; not Node 26), so 1e-4 became a 2e-4 step: the
 * exponent and the mantissa compare with a tolerance, and the step is read from its decimal text,
 * never multiplied out of the power.
 */
export function niceStep(x: number): number {
  const exp = Math.floor(Math.log10(x) + 1e-9)
  const m = x / Number(`1e${exp}`) - 1e-9
  return Number(`${m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10}e${exp}`)
}

const sameNumber = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9

/**
 * The update fields of a handle drag: every quantity whose number changed gets a source in its
 * written unit (`dragSource`), and the flags that changed (an arc's `large`) are copied; fields
 * that did not change are left out (one point → its pair, a segment → the segment list).
 */
/** The step of a radius rounded up to its half circle (0.1 µm, as an exact snap). */
const SNAP_ROUNDING_MM = 1e-4

export function dragUpdate(
  dto: ShapeItemDTO,
  before: ItemNumbers,
  after: ItemNumbers,
  stepMm: number,
  /**
   * DF503: the rounding of a radius the drag changed (about a pixel): a snapped point is exact,
   * the arc radius refitted to it is not (it wrote R 209.3966). Default `stepMm`.
   */
  radiusStepMm = stepMm,
): Record<string, unknown> {
  const sources = structuredClone(itemSources(dto)) as unknown as Record<string, unknown>
  const changed = new Set<string>()
  // DF506: a fillet the drag added (the "add fillet" handle) gets its entry, written like the start
  const tpl = quantityAtPath(dto, ['start', 0])
  if (after.kind === 'path' && dto.kind === 'path') {
    const have = (sources['fillets'] as unknown[] | undefined) ?? []
    const want = after.fillets ?? []
    if (want.length > have.length) {
      sources['fillets'] = [
        ...have,
        ...want.slice(have.length).map((f) => ({ vertex: f.vertex, radius: '0' })),
      ]
      changed.add('fillets')
    }
  }
  // DF526: a fillet the drag dropped (a control dragged smooth) leaves the list; the others are
  // compared with themselves
  let from = before
  if (after.kind === 'path' && dto.kind === 'path' && before.kind === 'path') {
    const kept = new Set((after.fillets ?? []).map((f) => f.vertex))
    const have = (sources['fillets'] as { vertex: number }[] | undefined) ?? []
    if (have.some((f) => !kept.has(f.vertex))) {
      sources['fillets'] = have.filter((f) => kept.has(f.vertex))
      from = { ...before, fillets: (before.fillets ?? []).filter((f) => kept.has(f.vertex)) }
      changed.add('fillets')
    }
  }
  const old = itemQuantities(from)
  const next = itemQuantities(after)
  // the numbers as written (mm), for the half-circle guard below
  const written = new Map<string, number>()
  next.forEach(({ path, value }, i) => {
    const prev = old[i]
    if (prev !== undefined && sameNumber(prev.value, value)) return
    const q = quantityAtPath(dto, path) ?? (path[0] === 'fillets' ? tpl : undefined)
    const isAngle =
      q?.kind === 'angle' || path[0] === 'rotation' || (path[0] === 'repeat' && path[1] === 'angle')
    const step = isAngle ? 0.1 : path.at(-1) === 'radius' ? Math.max(stepMm, radiusStepMm) : stepMm
    const r = dragRounding(q, value, step)
    setAt(sources, path, r.source)
    written.set(path.join('.'), r.mm)
    changed.add(String(path[0]))
  })
  // SCQ12: an arc dragged to (near) its half circle is never rounded below half its rounded chord
  if (after.kind === 'path') {
    const at = (path: ParamPath, v: number) => written.get(path.join('.')) ?? v
    const point = (k: number): [number, number] => {
      const base = k < 0 ? ['start'] : ['segments', k, 'to']
      const v = k < 0 ? after.start : after.segments[k]!.to
      return [at([...base, 0], v[0]), at([...base, 1], v[1])]
    }
    after.segments.forEach((s, k) => {
      if (s.kind !== 'arc') return
      const a = point(k - 1)
      const b = point(k)
      const half = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2
      const rPath = ['segments', k, 'radius']
      if (at(rPath, s.radius) >= half) return
      const q = quantityAtPath(dto, rPath)
      setAt(sources, rPath, dragRounding(q, half, SNAP_ROUNDING_MM, true).source)
      changed.add('segments')
    })
  }
  if (after.kind === 'path' && before.kind === 'path')
    after.segments.forEach((s, k) => {
      const b = before.segments[k]
      if (s.kind !== 'arc' || b?.kind !== 'arc') return
      if (Boolean(s.large) !== Boolean(b.large)) {
        setAt(sources, ['segments', k, 'large'], Boolean(s.large))
        changed.add('segments')
      }
      // SCQ11: the radius handle across the chord turns the arc (shape-curves.md § 3)
      if (s.cw !== b.cw) {
        setAt(sources, ['segments', k, 'cw'], s.cw)
        changed.add('segments')
      }
    })
  return Object.fromEntries([...changed].map((k) => [k, sources[k]]))
}

type PathNumbers = Extract<ItemNumbers, { kind: 'path' }>

/** A bare length in the project unit: the template of values a new item writes. */
const bareLength = (units: UnitSystem): QuantityDTO => ({
  kind: 'length',
  source: '0',
  defaultUnit: units === 'mm' ? 'mm' : 'in',
  exact: { num: '0', den: '1' },
})

/**
 * The sources of path `p`'s segments from `from` on, each value written like `tpl`: end points to
 * `stepMm`, a Curve's control points to `controlStepMm` (a snapped point is exact, the controls
 * derived from it are not: they keep about a pixel's precision, not 0.1 µm).
 */
function segmentSources(
  p: PathNumbers,
  from: number,
  tpl: QuantityDTO | undefined,
  stepMm: number,
  controlStepMm: number,
) {
  const tail = { ...p, segments: p.segments.slice(from), fillets: [] }
  const out = mapItem(tail, (v, path) =>
    dragSource(tpl, v, path.includes('c1') || path.includes('c2') ? controlStepMm : stepMm),
  )
  return (out as Extract<ShapeItem<string>, { kind: 'path' }>).segments
}

/**
 * The update fields of a pen step (hardening DF498): a moved start, the segments appended after the
 * ones there (those keep their sources, formulas and units), and `closed` when it changed. New
 * values are written in the start's unit, rounded like a drag's: points to `stepMm`, Curve
 * control points to `controlStepMm`; `op` when the pen changed it (DF501).
 * Doc: docs/conventions/ui.md#shape-editor (Draw (pen tool))
 */
export function penUpdate(
  dto: Extract<ShapeItemDTO, { kind: 'path' }>,
  before: PathNumbers,
  after: PathNumbers,
  stepMm: number,
  controlStepMm = stepMm,
): Record<string, unknown> {
  const tpl = quantityAtPath(dto, ['start', 0])
  const out: Record<string, unknown> = {}
  const src = itemSources(dto) as Extract<ItemSources, { kind: 'path' }>
  if (!sameNumber(before.start[0], after.start[0]) || !sameNumber(before.start[1], after.start[1]))
    out['start'] = [0, 1].map((i) => dragSource(dto.start[i as 0 | 1], after.start[i]!, stepMm))
  const n = before.segments.length
  if (after.segments.length > n)
    out['segments'] = [...src.segments, ...segmentSources(after, n, tpl, stepMm, controlStepMm)]
  if (after.closed !== before.closed) out['closed'] = after.closed
  // DF501: a new path beside other items turns Subtract while it lies in their material
  if (after.op !== before.op) out['op'] = after.op
  return out
}

/** A new path item the pen starts (DF498), as `design.shape.update` item args. */
export function penNewArgs(
  path: PathNumbers,
  units: UnitSystem,
  stepMm: number,
  controlStepMm = stepMm,
): Record<string, unknown> {
  const tpl = bareLength(units)
  return {
    kind: 'path',
    ...(path.op !== 'add' ? { op: path.op } : {}),
    start: [dragSource(tpl, path.start[0], stepMm), dragSource(tpl, path.start[1], stepMm)],
    segments: segmentSources(path, 0, tpl, stepMm, controlStepMm),
    closed: path.closed,
  }
}

/**
 * A length (mm) as a bare source in the project unit, rounded **up** to the unit's display
 * precision (3 decimals in mm, 4 in inches): a minimum written so that it still holds (SCQ13's
 * "Use R <min>", DF487).
 */
export function lengthSourceUp(mm: number, units: UnitSystem): string {
  const unit = units === 'mm' ? 'mm' : 'in'
  const v = units === 'mm' ? mm : mm / 25.4
  const digits = defaultPrecision(unit)
  const f = 10 ** digits
  return String(+(Math.ceil(v * f - 1e-6) / f).toFixed(digits))
}

/**
 * A length (mm) as a bare source in the project unit, rounded **down** to the unit's display
 * precision: a maximum written so that it still fits ("Use R <max>", DF513).
 */
export function lengthSourceDown(mm: number, units: UnitSystem): string {
  const unit = units === 'mm' ? 'mm' : 'in'
  const v = units === 'mm' ? mm : mm / 25.4
  const digits = defaultPrecision(unit)
  const f = 10 ** digits
  return String(+(Math.floor(v * f + 1e-6) / f).toFixed(digits))
}

/**
 * DF513: the fix of a path fillet refused as too large (`filletTooLarge`): the largest radius its
 * corner takes with the other fillets in place (core `maxCornerRadius`), rounded down in the
 * project unit; undefined when the corner takes none.
 */
export function filletMaxSource(
  item: ItemNumbers | undefined,
  vertex: number,
  units: UnitSystem,
): string | undefined {
  if (item?.kind !== 'path') return undefined
  const max = maxCornerRadius(item, vertex)
  if (max === undefined || !(max > 0)) return undefined
  const source = lengthSourceDown(max, units)
  return Number(source) > 0 ? source : undefined
}

/**
 * The update fields that remove the value at `path` (an emptied optional field whose absence has a
 * meaning, as a polar repeat's angle: 360° ÷ count, FR8).
 */
export function fieldRemove(dto: ShapeItemDTO, path: ParamPath): Record<string, unknown> {
  const item = structuredClone(itemSources(dto)) as unknown as Record<string, unknown>
  let v = item as Record<string | number, unknown>
  for (const seg of path.slice(0, -1)) v = v[seg] as Record<string | number, unknown>
  delete v[path.at(-1)!]
  const key = String(path[0])
  return { [key]: item[key] }
}

/** Bounds (mm) of items by their chains (an offset item or one that does not resolve: its reach). */
function itemsBounds(items: readonly ItemNumbers[]): { min: P2; max: P2 } | undefined {
  const points = items.flatMap((it, n) => {
    const chain = it.kind === 'offset' ? undefined : itemChain({ ...it, repeat: undefined }, n, [])
    const b = chain === undefined ? undefined : chainBounds(chain.loop.elements)
    return b === undefined ? itemReach(it) : [b.min, b.max]
  })
  if (points.length === 0) return undefined
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  return { min: [minOf(xs), minOf(ys)], max: [maxOf(xs), maxOf(ys)] }
}

/**
 * The repeat a Repeat kind starts with for item `n` (FR8), as command args: Linear two copies a
 * width apart along x; Polar six about the centre of the items above (the origin for the first
 * item); Mirror across the vertical line through that centre (the first item: its right edge).
 * Points are rounded to 1 mm (1/16″). Doc: docs/modes/design-v0.3.md#repeat-and-mirror-fr8
 */
export function newRepeatArgs(
  kind: RepeatKind,
  items: readonly ItemNumbers[],
  n: number,
  units: UnitSystem,
): Record<string, unknown> {
  const grid = units === 'mm' ? 1 : 25.4 / 16
  const up = (v: number) => Math.ceil(v / grid - 1e-9) * grid
  const near = (v: number) => Math.round(v / grid) * grid
  const l = (mm: number) => len(+mm.toFixed(6), units)
  const own = itemsBounds(items[n] === undefined ? [] : [items[n]])
  const above = itemsBounds(items.slice(0, n))
  const mid = (b: { min: P2; max: P2 }): P2 => [
    (b.min[0] + b.max[0]) / 2,
    (b.min[1] + b.max[1]) / 2,
  ]
  switch (kind) {
    case 'linear': {
      const w = own === undefined ? 10 : own.max[0] - own.min[0]
      return { kind, count: '2', step: [l(up(2 * w)), l(0)] }
    }
    case 'polar': {
      const c = above === undefined ? ([0, 0] as P2) : mid(above)
      return { kind, count: '6', center: [l(near(c[0])), l(near(c[1]))] }
    }
    case 'mirror': {
      const c: P2 =
        above !== undefined ? mid(above) : own !== undefined ? [own.max[0], mid(own)[1]] : [0, 0]
      return { kind, center: [l(near(c[0])), l(near(c[1]))], angle: '90' }
    }
  }
}

/** A length in the project unit as a bare source (the bare-number unit of the project). */
const len = (mm: number, units: UnitSystem): string =>
  units === 'mm' ? String(mm) : String(+(mm / 25.4).toFixed(4))

/** The kinds drawn from scratch (an offset item needs a source shape: "Offset…", task U3). */
export type DrawnItemKind = Exclude<ShapeItemKind, 'offset'>

/**
 * Items a new shape (or a new item of a shape) starts with, as command args (a path: empty, DF320).
 * `at`: where its centre (a path: its start) goes, in mm; the origin by default.
 */
export function newItemArgs(
  kind: DrawnItemKind,
  units: UnitSystem,
  at: readonly [number, number] = [0, 0],
): Record<string, unknown> {
  const l = (mm: number) => len(mm, units)
  const inch = units === 'inch'
  const centre = [l(at[0]), l(at[1])]
  switch (kind) {
    case 'rectangle':
      return {
        kind,
        center: centre,
        length: inch ? '1.5' : l(40),
        width: inch ? '0.75' : l(20),
      }
    case 'circle':
      return { kind, center: centre, diameter: inch ? '0.75' : l(20) }
    case 'obround':
      return { kind, center: centre, length: inch ? '1.5' : l(40), width: inch ? '0.5' : l(12) }
    case 'polygon':
      return { kind, center: centre, sides: '6', diameter: inch ? '1.25' : l(30) }
    case 'path':
      // DF320: a new path is its start point only; "Add segment" draws it segment by segment
      return { kind, start: centre, segments: [], closed: true }
  }
}

/** Half the width (X) of a new item of `kind` as `newItemArgs` makes it (mm; a path: 0). */
function newItemHalfWidth(kind: DrawnItemKind, units: UnitSystem): number {
  const inch = units === 'inch'
  switch (kind) {
    case 'rectangle':
    case 'obround':
      return inch ? 0.75 * 25.4 : 20
    case 'circle':
      return inch ? 0.375 * 25.4 : 10
    case 'polygon':
      return inch ? 0.625 * 25.4 : 15
    case 'path':
      return 0
  }
}

/** The points that bound an item (mm), roughly: centres ± their reach, a path's points. */
function itemReach(item: ItemNumbers): P2[] {
  const box = (c: readonly [number, number], r: number): P2[] => [
    [c[0] - r, c[1] - r],
    [c[0] + r, c[1] + r],
  ]
  switch (item.kind) {
    case 'rectangle':
    case 'obround':
      return box(item.center, Math.hypot(item.length, item.width) / 2)
    case 'circle':
    case 'polygon':
      return box(item.center, item.diameter / 2)
    case 'path':
      // an arc reaches as far as its circle, a Bézier its control points (rough bounds will do)
      return [
        item.start,
        ...segmentGeometry(item).flatMap((g) =>
          g.circle === undefined ? [g.to] : [g.to, ...box(g.circle.centre, g.circle.radius)],
        ),
        ...item.segments.flatMap((sg) => (sg.kind === 'bezier' ? [sg.c1, sg.c2] : [])),
      ]
    case 'offset':
      return []
  }
}

/**
 * Where a new item goes (hardening DF477, UX research 2026-12-10 B9: new items landed at the
 * origin, on the path's start and its handles): beside the shape's items, to their right with a
 * grid step's gap, centred on their height (a path: its start at their bottom right); the origin
 * when there is nothing yet. Rounded to the grid step (10 mm, 1/2″). mm.
 */
export function newItemPlace(
  items: readonly ItemNumbers[],
  kind: DrawnItemKind,
  units: UnitSystem,
): [number, number] {
  const points = items.flatMap(itemReach)
  if (points.length === 0) return [0, 0]
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const step = units === 'mm' ? 10 : 12.7
  const snap = (v: number) => Math.ceil(v / step - 1e-9) * step
  const half = newItemHalfWidth(kind, units)
  const right = snap(maxOf(xs) + step)
  const x = kind === 'path' ? right : right + half
  const mid = (minOf(ys) + maxOf(ys)) / 2
  const y = kind === 'path' ? minOf(ys) : Math.round(mid / step) * step
  return [+x.toFixed(6), +y.toFixed(6)]
}

type P2 = readonly [number, number]

/** Whether segments ab and cd cross or touch (collinear overlap included). */
function segmentsMeet(a: P2, b: P2, c: P2, d: P2): boolean {
  const eps = 1e-9
  const orient = (p: P2, q: P2, r: P2) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  const on = (p: P2, q: P2, r: P2) =>
    Math.min(p[0], q[0]) - eps <= r[0] &&
    r[0] <= Math.max(p[0], q[0]) + eps &&
    Math.min(p[1], q[1]) - eps <= r[1] &&
    r[1] <= Math.max(p[1], q[1]) + eps
  const o1 = orient(a, b, c)
  const o2 = orient(a, b, d)
  const o3 = orient(c, d, a)
  const o4 = orient(c, d, b)
  if (
    ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
    ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))
  )
    return true
  return (
    (Math.abs(o1) <= eps && on(a, b, c)) ||
    (Math.abs(o2) <= eps && on(a, b, d)) ||
    (Math.abs(o3) <= eps && on(c, d, a)) ||
    (Math.abs(o4) <= eps && on(c, d, b))
  )
}

/**
 * A new segment after `after` (index; −1 = first): a line of one grid step from its end, turning
 * left of the previous segment, else straight on, else right (then two and three steps), the first
 * whose end is on no other point and whose new edges (to it, and on from it to the next point or,
 * closed, the start) cross no other segment (arcs read as their chords). Hardening DF353 (UX audit
 * 2026-12-08 2 #7): the fourth Add on a closed 10 mm square no longer ends on the start (a
 * zero-length closing edge, refused); never a degenerate segment. Doc: docs/conventions/ui.md#shape-editor
 */
export function newSegment(
  path: Extract<ItemNumbers, { kind: 'path' }>,
  dto: Extract<ShapeItemDTO, { kind: 'path' }>,
  after: number,
  units: UnitSystem,
): ShapeSegment<string> {
  const at = Math.max(-1, Math.min(after, path.segments.length - 1))
  const pick = newSegmentEnd(path, after, units)
  const source = (k: number, axis: 0 | 1, mm: number) =>
    dragSource(
      k < 0 ? dto.start[axis] : (dto.segments[k]?.to[axis] ?? dto.start[axis]),
      mm,
      units === 'mm' ? 0.01 : 0.0254,
    )
  return { kind: 'line', to: [source(at, 0, pick[0]), source(at, 1, pick[1])] }
}

/** Where `newSegment` ends (mm). */
export function newSegmentEnd(
  path: Extract<ItemNumbers, { kind: 'path' }>,
  after: number,
  units: UnitSystem,
): P2 {
  const n = path.segments.length
  const at = Math.max(-1, Math.min(after, n - 1))
  const end = (k: number): P2 => (k < 0 ? path.start : (path.segments[k]?.to ?? path.start))
  const p = end(at)
  const prev = end(at - 1)
  const dx = p[0] - prev[0]
  const dy = p[1] - prev[1]
  const d = Math.hypot(dx, dy)
  const step = units === 'mm' ? 10 : 12.7
  const [ax, ay] = d > 1e-9 ? [dx / d, dy / d] : [0, -1]
  // the point after the new one: the next segment's end, or the start of a closed path
  const next: P2 | undefined =
    at + 1 < n ? end(at + 1) : path.closed && n > 0 ? path.start : undefined
  const points: P2[] = [path.start, ...path.segments.map((x) => x.to)]
  // the edges that stay: every segment's chord but the one replaced (p → next), and the closing one
  const edges: [P2, P2][] = []
  for (let k = 0; k < n; k++) if (k !== at + 1) edges.push([end(k - 1), end(k)])
  if (path.closed && n > 0 && at + 1 < n) edges.push([end(n - 1), path.start])
  const far = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]) > step / 4
  const crosses = (a: P2, b: P2) =>
    edges.some(([c, e]) => {
      // a shared end point is a joint, not a crossing
      const shares = !far(a, c) || !far(a, e) || !far(b, c) || !far(b, e)
      return shares ? false : segmentsMeet(a, b, c, e)
    })
  const fits = (c: P2) =>
    points.every((q) => far(c, q)) && !crosses(p, c) && (next === undefined || !crosses(c, next))
  const turns: P2[] = [
    [-ay, ax],
    [ax, ay],
    [ay, -ax],
  ]
  let pick: P2 | undefined
  for (const scale of [1, 2, 3]) {
    for (const [ux, uy] of turns) {
      const c: P2 = [p[0] + ux * step * scale, p[1] + uy * step * scale]
      if (fits(c)) {
        pick = c
        break
      }
    }
    if (pick !== undefined) break
  }
  // nothing clear: the middle of the edge it replaces (or one step left)
  pick ??=
    next !== undefined && far(p, next)
      ? [(p[0] + next[0]) / 2, (p[1] + next[1]) / 2]
      : [p[0] - ay * step, p[1] + ax * step]
  return pick
}

/**
 * A segment of another type with the same end point (an arc's radius: the chord, so it is valid).
 * Curves (`bezier`) are not offered here yet (Shape Editor curves, hardening DF456).
 */
export function retypeSegment(
  seg: ShapeSegment<string>,
  kind: Exclude<ShapeSegment<string>['kind'], 'bezier'>,
  chordMm: number,
  units: UnitSystem,
): ShapeSegment<string> {
  if (kind === 'line') return { kind, to: seg.to }
  if (kind === 'tangentArc') return { kind, to: seg.to }
  const radius = seg.kind === 'arc' ? seg.radius : len(Math.max(chordMm, 1e-3), units)
  return { kind, to: seg.to, radius, cw: seg.kind === 'arc' ? seg.cw : false }
}

/** The path's vertex at the end of segment `k` (fillet cell of the segment row; vertex 0 when it closes there). */
export function endVertex(path: Extract<ItemNumbers, { kind: 'path' }>, k: number): number {
  const n = path.segments.length
  const last = path.segments[n - 1]!.to
  const closesAtStart =
    path.closed && Math.hypot(last[0] - path.start[0], last[1] - path.start[1]) < 1e-6
  return k === n - 1 && closesAtStart ? 0 : k + 1
}

/** Where an issue of item `n` shows: its parameter path inside the item (`center.0`), or undefined. */
export function issueField(issue: Pick<Issue, 'path'>, n: number): string | undefined {
  const p = issue.path
  if (p[0] !== 'items' || p[1] !== n) return undefined
  return p.length > 2 ? p.slice(2).join('.') : ''
}

/** The item an issue belongs to (`items.<n>.…`), or undefined (structure, whole shape). */
export function issueItem(issue: Pick<Issue, 'path'>): number | undefined {
  return issue.path[0] === 'items' && typeof issue.path[1] === 'number' ? issue.path[1] : undefined
}

/** Area in project units² for the summary (mm² or in²). */
export function areaInUnits(mm2: number, units: UnitSystem): number {
  return units === 'mm' ? mm2 : mm2 / 25.4 ** 2
}

export const lengthInUnits = (mm: number, units: UnitSystem): number =>
  units === 'mm' ? mm : mm / 25.4
