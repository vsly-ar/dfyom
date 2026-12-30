/**
 * Cut size (fits, FR1): the size a toolpath cuts a wall to, the middle of the limits written in
 * the field plus the plan operation's size adjustment. Design, its model and every check keep the
 * nominal size; only the generators read these. Headless.
 * Doc: docs/modes/fits.md, docs/plans/proposal-fits-and-repeats.md#cut-size
 */
import { Err, None, Ok, fail, type AppResult } from '../../shared/result'
import { parseExpression } from '../expression/parse'
import { parseLiteral } from '../quantity/parse'
import { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import type { Tolerance } from '../quantity/tolerance'
import type { Operation, Part, Shape } from './operation'
import { mapItem, type NamedShape } from './shape'

/** The largest size adjustment either way (mm; proposal § Cut size). */
export const SIZE_ADJUSTMENT_MAX = 0.5

const TWO = Rational.int(2n)

/**
 * The tolerance written in the field itself (FRQ1): a literal's, or an expression's trailing one.
 * A tolerance only propagated from a formula's references is not written: it stays nominal.
 */
export function writtenTolerance(q: Quantity): Tolerance | undefined {
  if (q.tolerance.isNone()) return undefined
  const ctx = { kind: q.kind, defaultUnit: q.defaultUnit }
  if (parseLiteral(q.source, ctx).isOk()) return q.tolerance.unwrap()
  const e = parseExpression(q.source, ctx)
  return e.isOk() && e.unwrap().tolerance.isSome() ? q.tolerance.unwrap() : undefined
}

/** The middle of the written limits less the nominal (exact, 0 without a written tolerance). */
export function limitsMiddle(q: Quantity): Rational {
  const t = writtenTolerance(q)
  return t === undefined ? Rational.ZERO : t.upper.add(t.lower).div(TWO).unwrap()
}

/** The written limits `[low, high]` (exact), undefined without a written tolerance. */
export function writtenLimits(q: Quantity): readonly [Rational, Rational] | undefined {
  const t = writtenTolerance(q)
  return t === undefined ? undefined : [q.exact.add(t.lower), q.exact.add(t.upper)]
}

/** Cut size = middle of the written limits + size adjustment (exact). */
export const cutValue = (q: Quantity, adjustment: Rational): Rational =>
  q.exact.add(limitsMiddle(q)).add(adjustment)

/** The sizes across walls a shape item has (paths inside the item); others stay nominal. */
const ITEM_SIZES: Readonly<Record<string, readonly string[]>> = {
  rectangle: ['length', 'width'],
  circle: ['diameter'],
  obround: ['length', 'width'],
  polygon: ['diameter'],
}

/** The sizes across walls of an inline shape (positions, radii and rotation stay nominal). */
export function inlineSizes(s: Shape): readonly { readonly key: string; readonly q: Quantity }[] {
  if (s.kind === 'circle') return [{ key: 'diameter', q: s.diameter }]
  if (s.kind === 'rectangle')
    return [
      { key: 'length', q: s.length },
      { key: 'width', q: s.width },
    ]
  return []
}

/** Whether `q`'s written limits move its cut size (an asymmetric written tolerance). */
const moves = (q: Quantity): boolean => limitsMiddle(q).num !== 0n

/**
 * Whether a written tolerance moves any size across walls of the shape (an inline size, or an
 * item of the named shape it places): its plan then cuts other than the nominal.
 */
export function shapeHasCutSize(s: Shape, shapes: Part['shapes']): boolean {
  if (s.kind !== 'named') return inlineSizes(s).some((x) => moves(x.q))
  const def = shapes?.get(s.shapeId)
  return (def?.items ?? []).some((item) =>
    (ITEM_SIZES[item.kind] ?? []).some((k) => {
      const q = (item as unknown as Record<string, unknown>)[k]
      return q instanceof Quantity && moves(q)
    }),
  )
}

/** A size as a quantity without tolerance (its exact value the cut size). */
function sized(q: Quantity, exact: Rational): AppResult<Quantity> {
  if (exact.num <= 0n)
    return fail('plan.check', 'the size adjustment leaves no size to cut', {
      issues: [
        {
          path: ['strategy', 'sizeAdjustment'],
          rule: 'cutSize',
          message: 'the size adjustment leaves no size to cut',
          params: { nominal: q.canonical, cut: exact.toNumber() },
        },
      ],
      where: 'cutShapeOf',
    })
  return Quantity.create({
    kind: q.kind,
    source: `${exact.toFixed(6)} mm`,
    defaultUnit: 'mm',
    exact,
    tolerance: None,
  })
}

/** What the generators cut instead of the nominal shape (`cutShapeOf`). */
export interface CutShape {
  /** The shape with its sizes across walls at their cut sizes (an inline one: adjustment too). */
  readonly shape: Shape
  /** The named shapes, the placed one's items at their cut sizes. */
  readonly shapes: Part['shapes']
  /**
   * A named shape's half adjustment (mm, > 0 grows): its outline is offset by it after placing,
   * every wall moving by half the adjustment. 0 for inline shapes (in their sizes already).
   */
  readonly grow: number
}

/** A rectangle's corner radius at the cut size: half the narrowest side when round, else ≤ it. */
function cornerAt(
  r: Quantity,
  round: boolean,
  length: Quantity,
  width: Quantity,
): AppResult<Quantity> {
  const half = (length.exact.compare(width.exact) < 0 ? length.exact : width.exact).div(TWO)
  const radius = half.unwrap()
  if (round || r.exact.compare(radius) > 0) return sized(r, radius)
  return Ok(r)
}

/**
 * The shape a plan operation cuts (FR1): each size across walls at the middle of its written
 * limits, every wall moved by half of `adjustment` (wanted minus measured, mm). Undefined when
 * nothing moves (no written asymmetric tolerance and no adjustment): its inputs stay as they are.
 * A cut size at or below zero is refused (`plan.check`).
 */
export function cutShapeOf(
  s: Shape,
  shapes: Part['shapes'],
  adjustment: Rational,
): AppResult<CutShape | undefined> {
  const adjusted = adjustment.num !== 0n
  if (!adjusted && !shapeHasCutSize(s, shapes)) return Ok(undefined)
  if (s.kind === 'circle')
    return sized(s.diameter, cutValue(s.diameter, adjustment)).map((diameter) => ({
      shape: { ...s, diameter },
      shapes,
      grow: 0,
    }))
  if (s.kind === 'rectangle') {
    const length = sized(s.length, cutValue(s.length, adjustment))
    if (length.isErr()) return Err(length.unwrapErr())
    const width = sized(s.width, cutValue(s.width, adjustment))
    if (width.isErr()) return Err(width.unwrapErr())
    return cornerAt(s.cornerRadius, s.round === true, length.unwrap(), width.unwrap()).map(
      (cornerRadius) => ({
        shape: { ...s, length: length.unwrap(), width: width.unwrap(), cornerRadius },
        shapes,
        grow: 0,
      }),
    )
  }
  const def = shapes?.get(s.shapeId)
  if (def === undefined) return Ok({ shape: s, shapes, grow: adjustment.toNumber() / 2 })
  const items = cutItems(def)
  if (items.isErr()) return Err(items.unwrapErr())
  const next = new Map(shapes)
  next.set(def.id, { ...def, items: items.unwrap() })
  return Ok({ shape: s, shapes: next, grow: adjustment.toNumber() / 2 })
}

/** A named shape's items at the middle of their written limits (sizes across walls only). */
function cutItems(def: NamedShape): AppResult<NamedShape['items']> {
  const out: NamedShape['items'][number][] = []
  for (const item of def.items) {
    const keys = ITEM_SIZES[item.kind] ?? []
    let failed: AppResult<Quantity> | undefined
    const mapped = mapItem(item, (q, path) => {
      if (path.length !== 1 || !keys.includes(String(path[0])) || !moves(q)) return q
      const r = sized(q, cutValue(q, Rational.ZERO))
      if (r.isErr()) {
        failed ??= r
        return q
      }
      return r.unwrap()
    })
    if (failed !== undefined) return Err(failed.unwrapErr())
    // a rectangle's corners stay within its cut sides (round: half the narrowest)
    if (mapped.kind === 'rectangle') {
      const c = cornerAt(mapped.cornerRadius, mapped.round === true, mapped.length, mapped.width)
      if (c.isErr()) return Err(c.unwrapErr())
      out.push({ ...mapped, cornerRadius: c.unwrap() })
    } else out.push(mapped)
  }
  return Ok(out)
}

/**
 * A depth whose nominal lies outside its own written limits (`10 +0.2/+0.1`): it is cut at the
 * nominal (depths never move, proposal § Cut size), so a finding names it. Undefined otherwise.
 */
export function depthOutsideLimits(
  op: Operation,
): { readonly nominal: number; readonly low: number; readonly high: number } | undefined {
  const depth =
    op.kind === 'pocket'
      ? op.through === true
        ? undefined
        : op.depth
      : op.kind === 'profile' || op.kind === 'drilling'
        ? op.depth.isSome()
          ? op.depth.unwrap()
          : undefined
        : op.kind === 'facing'
          ? op.depth
          : undefined
  if (depth === undefined) return undefined
  const limits = writtenLimits(depth)
  if (limits === undefined) return undefined
  const [low, high] = limits
  if (depth.exact.compare(low) >= 0 && depth.exact.compare(high) <= 0) return undefined
  return { nominal: depth.canonical, low: low.toNumber(), high: high.toNumber() }
}

/**
 * How far a wall of `s` is cut beyond its nominal place on purpose (mm ≥ 0: outwards, or inwards
 * for `inside: false`): half of the middle of its written limits plus the adjustment, the size
 * with the most of it. What the overcut check allows a fit
 * (docs/architecture/stock-model.md#overcut-check).
 */
export function wallGive(
  s: Shape,
  shapes: Part['shapes'],
  adjustment: Rational,
  outwards: boolean,
): number {
  const sizes =
    s.kind === 'named'
      ? (shapes?.get(s.shapeId)?.items ?? []).flatMap((item) =>
          (ITEM_SIZES[item.kind] ?? []).flatMap((k) => {
            const q = (item as unknown as Record<string, unknown>)[k]
            return q instanceof Quantity ? [q] : []
          }),
        )
      : inlineSizes(s).map((x) => x.q)
  // a rectangle grows and keeps its corner radius: its corners go √2 times as far as its walls
  return sizeGive(sizes, adjustment, outwards) * (s.kind === 'circle' ? 1 : Math.SQRT2)
}

/** `wallGive` of the sizes themselves (a bore's diameter); the adjustment alone without any. */
export function sizeGive(
  sizes: readonly Quantity[],
  adjustment: Rational,
  outwards: boolean,
): number {
  const moved = [Rational.ZERO, ...sizes.map(limitsMiddle)].map(
    (m) => (m.add(adjustment).toNumber() / 2) * (outwards ? 1 : -1),
  )
  return Math.max(0, ...moved)
}
