// A segment row's size fields (hardening DF472, DF473): a line's Length and Angle (the angle
// from +X or, with its reference toggle, turned from the segment before), an arc's Sweep and
// Arc length beside its R, a tangent arc's R and Sweep. Each value is read from the stored end
// point (and radius); a typed value writes a new end point (and an arc's Large arc, or radius) as
// one `design.shape.item.update` of the segment list. Later segments keep their end points.
// Doc: docs/conventions/ui.md#shape-editor, docs/modes/design-v0.3.md#shape-definition
import { useContext, useState } from 'react'
import { Quantity } from '../../../../core/quantity/quantity'
import type { ShapeItem, ShapeItemDTO, ShapeSegment } from '../../../../core/design/shape.dto'
import { fail, Ok, type AppResult } from '../../../../shared/result'
import { shapeMessages } from '../../messages/shape'
import { useShell, useUi } from '../../shell/ShellContext'
import type { ShapePreview } from '../../state/ui-store'
import { HelpTipView, QuantityInput, Tooltip, type FieldMessage, type StepKind } from '../../ui'
import { defaultPrecision } from '../../ui/QuantityInput/reading'
import styles from './Design.module.css'
import { defaultUnit } from './model'
import { CellSupportHost, type ItemEditContext } from './ShapeInspector'
import {
  arcBySize,
  lineEnd,
  lineSize,
  segmentGeometry,
  sweepInRange,
  type AngleReference,
  type SegmentGeometry,
} from './segment-size'
import { carryControlSources, dragSource, itemNumbers, itemSources } from './shape-model'

const t = shapeMessages.segments

/** Enough digits that a size read back is the size typed (0.0001 mm). */
const WRITE_STEP_MM = 0.0001

const positive = (q: Quantity): AppResult<Quantity> =>
  q.canonical > 0
    ? Ok(q)
    : fail('model.invariant', 'must be positive', {
        issues: [{ path: ['exact'], rule: 'positive', message: t.positive }],
      })
const sweep = (q: Quantity): AppResult<Quantity> =>
  sweepInRange(q.canonical)
    ? Ok(q)
    : fail('model.invariant', 'out of range', {
        issues: [{ path: ['exact'], rule: 'sweepRange', message: t.sweepRange }],
      })

type PathNumbers = Extract<ShapeItem<number>, { kind: 'path' }>

/** DF519: each path's segment geometry, computed once for all its rows. */
const geometries = new WeakMap<PathNumbers, SegmentGeometry[]>()
function geometryOf(path: PathNumbers): SegmentGeometry[] {
  let g = geometries.get(path)
  if (g === undefined) geometries.set(path, (g = segmentGeometry(path)))
  return g
}
/** DF519: a stored item's numbers, read once for all its rows. */
const numbers = new WeakMap<ShapeItemDTO, ReturnType<typeof itemNumbers>>()
function pathNumbers(dto: ShapeItemDTO): ReturnType<typeof itemNumbers> {
  if (!numbers.has(dto)) numbers.set(dto, itemNumbers(dto))
  return numbers.get(dto)
}
/** The dragged path of this item, while a handle drags it. */
function draggedPath(preview: ShapePreview | null, ctx: ItemEditContext): PathNumbers | undefined {
  return preview?.shapeId === ctx.shape.id &&
    preview.index === ctx.index &&
    preview.item.kind === 'path'
    ? preview.item
    : undefined
}
/** What row `k`'s sizes read: its segment, its geometry and the geometry before it (a turn). */
function rowKey(path: PathNumbers, k: number): string {
  const g = geometryOf(path)
  return JSON.stringify([path.segments[k], g[k - 1], g[k]])
}

/** What one typed size changes: the segment's end point, radius (source as typed) and Large arc. */
interface SizeEdit {
  to: readonly [number, number]
  radius?: string
  large?: boolean
}

/** The size fields of segment `k` (its row is in size mode). */
export function SegmentSizeFields({
  ctx,
  k,
  angle,
  onAngleChange,
  prefix,
  tipId,
}: {
  ctx: ItemEditContext
  k: number
  angle: AngleReference
  onAngleChange(angle: AngleReference): void
  /** The row's short label (with its tip) in front of a field. */
  prefix(tip: SizeTip, text: string): React.JSX.Element
  /** The id of a tip's hidden text (the field's description). */
  tipId(tip: SizeTip): string
}): React.JSX.Element | null {
  const dto = ctx.dto
  const { ui } = useShell()
  // DF321: while a handle drags, the sizes follow the dragged item. DF519: the row subscribes to
  // what its sizes read (its segment and the one before, for a turn), so a drag frame re-renders
  // only the rows next to the moved point; the path's geometry is computed once a frame, not per row
  const draggedRow = useUi((s) => {
    const item = draggedPath(s.shapePreview, ctx)
    return item === undefined ? undefined : rowKey(item, k)
  })
  const path =
    (draggedRow === undefined ? undefined : draggedPath(ui.getState().shapePreview, ctx)) ??
    pathNumbers(dto)
  if (dto.kind !== 'path' || path?.kind !== 'path') return null
  const seg = path.segments[k]
  if (seg === undefined) return null
  const geometry = geometryOf(path)
  const g = geometry[k]!
  const num = k + 1

  /** The segment list with segment `k` changed by `edit` (its end point in its written unit). */
  const send = (edit: SizeEdit, key: string, source: string, gesture?: string) => {
    // DF519: the stored item as it is now (a memoised row may have rendered before the last edit)
    const dto = ctx.dto as Extract<ShapeItemDTO, { kind: 'path' }>
    const sources = structuredClone(itemSources(dto)) as Extract<
      ReturnType<typeof itemSources>,
      { kind: 'path' }
    >
    const at = dto.segments[k]!
    const s = sources.segments[k]! as ShapeSegment<string>
    s.to = [
      dragSource(at.to[0], edit.to[0], WRITE_STEP_MM),
      dragSource(at.to[1], edit.to[1], WRITE_STEP_MM),
    ]
    if (s.kind === 'arc') {
      if (edit.radius !== undefined) s.radius = edit.radius
      if (edit.large !== undefined) s.large = edit.large
    }
    // DF502: the moved end carries the next Curve's first control point, as a drag does
    const old = seg.to
    carryControlSources(dto, sources as unknown as Record<string, unknown>, k, [
      edit.to[0] - old[0],
      edit.to[1] - old[1],
    ])
    ctx.send({ segments: sources.segments }, gesture, { key, source })
  }

  const cell = (
    name: SizeKey,
    value: number,
    edit: (q: Quantity) => SizeEdit,
    o: { kind: 'length' | 'angle'; tip: SizeTip; short: string; label: string; step: StepKind },
    first = false,
  ) => (
    <span className={styles['segField']} aria-describedby={tipId(o.tip)}>
      {o.tip === 'turn' || o.tip === 'angle' ? (
        <AngleToggle k={k} angle={angle} onChange={onAngleChange} />
      ) : (
        prefix(o.tip, o.short)
      )}
      <SizeInput
        ctx={ctx}
        k={k}
        name={name}
        label={o.label}
        kind={o.kind}
        stepKind={o.step}
        value={value}
        owns={name === 'radius' ? ['to', 'radius'] : name === 'length' || first ? ['to'] : []}
        {...(name === 'sweep'
          ? { validate: sweep }
          : name === 'angle'
            ? {}
            : { validate: positive })}
        onCommit={(q, gesture) => send(edit(q), sizeKey(k, name), q.source, gesture)}
      />
    </span>
  )

  if (seg.kind === 'line' || g.circle === undefined) {
    // a line (or an arc that does not build: its chord)
    const size = lineSize(geometry, k, angle)
    return (
      <div className={styles['segCoords']}>
        {cell(
          'length',
          size.length,
          (q) => ({ to: lineEnd(geometry, k, q.canonical, size.angle, angle) }),
          {
            kind: 'length',
            tip: 'length',
            short: t.short.length,
            label: t.cell(num, t.length),
            step: 'xy',
          },
        )}
        {cell(
          'angle',
          size.angle,
          (q) => ({ to: lineEnd(geometry, k, size.length, q.canonical, angle) }),
          {
            kind: 'angle',
            tip: angle === 'relative' ? 'turn' : 'angle',
            short: angle === 'relative' ? t.short.turn : t.short.angle,
            label: t.cell(num, t.angle),
            step: 'rotation',
          },
        )}
      </div>
    )
  }
  const c = g.circle
  const deg = (c.sweep * 180) / Math.PI
  const bySweep = (s: number, r = c.radius) => arcBySize(g, r, s, c.ccw)
  const sweepCell = cell(
    'sweep',
    deg,
    (q) => bySweep((q.canonical * Math.PI) / 180),
    {
      kind: 'angle',
      tip: 'sweep',
      short: t.short.sweep,
      label: t.cell(num, t.sweep),
      step: 'rotation',
    },
    seg.kind === 'arc',
  )
  if (seg.kind === 'arc')
    return (
      <div className={styles['segCoords']}>
        {sweepCell}
        {cell('arcLength', c.radius * c.sweep, (q) => bySweep(q.canonical / c.radius), {
          kind: 'length',
          tip: 'arcLength',
          short: t.short.length,
          label: t.cell(num, t.arcLength),
          step: 'xy',
        })}
      </div>
    )
  // a tangent arc: its radius and sweep (its start direction is the segment before's end)
  return (
    <div className={styles['segCoords']}>
      {cell('radius', c.radius, (q) => ({ to: bySweep(c.sweep, q.canonical).to }), {
        kind: 'length',
        tip: 'radius',
        short: t.short.radius,
        label: t.cell(num, t.radius),
        step: 'small',
      })}
      {sweepCell}
    </div>
  )
}

/** An arc's radius in size mode: the sweep stays, the end point follows (DF473). */
export function arcRadiusBySize(
  ctx: ItemEditContext,
  k: number,
  q: Quantity,
): Record<string, unknown> | undefined {
  const path = itemNumbers(ctx.dto)
  if (ctx.dto.kind !== 'path' || path?.kind !== 'path') return undefined
  const g = segmentGeometry(path)[k]
  if (g?.circle === undefined) return undefined
  const { to, large } = arcBySize(g, q.canonical, g.circle.sweep, g.circle.ccw)
  const sources = structuredClone(itemSources(ctx.dto)) as Extract<
    ReturnType<typeof itemSources>,
    { kind: 'path' }
  >
  const at = ctx.dto.segments[k]!
  const s = sources.segments[k]! as ShapeSegment<string>
  if (s.kind !== 'arc') return undefined
  s.to = [dragSource(at.to[0], to[0], WRITE_STEP_MM), dragSource(at.to[1], to[1], WRITE_STEP_MM)]
  s.radius = q.source
  s.large = large
  return { segments: sources.segments }
}

/** An arc's R in size mode (DF473): the sweep and start direction stay, the end point follows. */
export function ArcRadiusBySize({
  ctx,
  k,
  label,
}: {
  ctx: ItemEditContext
  k: number
  label: string
}): React.JSX.Element | null {
  const path = itemNumbers(ctx.dto)
  if (path?.kind !== 'path') return null
  const c = segmentGeometry(path)[k]?.circle
  const seg = path.segments[k]
  const radius = c?.radius ?? (seg?.kind === 'arc' ? seg.radius : 0)
  return (
    <SizeInput
      ctx={ctx}
      k={k}
      name="radius"
      label={label}
      kind="length"
      stepKind="small"
      value={radius}
      validate={positive}
      owns={['radius']}
      onCommit={(q, gesture) => {
        const fields = arcRadiusBySize(ctx, k, q)
        if (fields !== undefined)
          ctx.send(fields, gesture, { key: sizeKey(k, 'radius'), source: q.source })
        else
          ctx.send({ segments: radiusOnly(ctx, k, q.source) }, gesture, {
            key: sizeKey(k, 'radius'),
            source: q.source,
          })
      }}
    />
  )
}

/** The segment list with only arc `k`'s radius changed (an arc that does not build yet). */
function radiusOnly(ctx: ItemEditContext, k: number, radius: string): unknown {
  const sources = structuredClone(itemSources(ctx.dto)) as Extract<
    ReturnType<typeof itemSources>,
    { kind: 'path' }
  >
  const s = sources.segments[k]
  if (s?.kind === 'arc') s.radius = radius
  return sources.segments
}

export type SizeKey = 'length' | 'angle' | 'sweep' | 'arcLength' | 'radius'
export type SizeTip = 'length' | 'angle' | 'turn' | 'sweep' | 'arcLength' | 'radius'

/** A size field's refusal key (DF117 "Not applied" at it): not a stored path. */
export const sizeKey = (k: number, name: SizeKey): string => `segments.${k}.size.${name}`

/**
 * The value as a quantity in the project's unit (lengths) or degrees, at the unit's display
 * precision (3 decimals in mm, 4 in inches, 2 in degrees, trailing zeros dropped: DF486), as any
 * other field shows a value. Only the text is rounded: a typed size is written from the geometry
 * at full precision, and an unchanged field sends nothing.
 */
export function quantityFor(
  value: number,
  kind: 'length' | 'angle',
  units: ItemEditContext['part']['units'],
): Quantity | undefined {
  const unit = defaultUnit(kind, units)
  const v = kind === 'length' && units === 'inch' ? value / 25.4 : value
  const text = String(+v.toFixed(defaultPrecision(unit)))
  const q = Quantity.parse(text === '-0' ? '0' : text, { kind, defaultUnit: unit })
  return q.isOk() ? q.unwrap() : undefined
}

function SizeInput({
  ctx,
  k,
  name,
  label,
  kind,
  stepKind,
  value,
  validate,
  owns,
  onCommit,
}: {
  ctx: ItemEditContext
  k: number
  name: SizeKey
  /** The row's stored fields whose errors show at this cell; each at one cell of the row only. */
  owns: readonly ('to' | 'radius')[]
  label: string
  kind: 'length' | 'angle'
  stepKind: StepKind
  value: number
  validate?: (q: Quantity) => AppResult<Quantity>
  onCommit(q: Quantity, gesture?: string): void
}): React.JSX.Element {
  const key = sizeKey(k, name)
  const host = useContext(CellSupportHost)
  const [ownError, setOwnError] = useState(false)
  // a refusal shows at the size typed: its own key, else what it wrote (the end point, radius)
  const byField = ctx.errors?.byField
  const error = ownError
    ? undefined
    : (byField?.get(key) ??
      [...(byField?.entries() ?? [])].find(
        ([p]) =>
          (owns.includes('to') && p.startsWith(`segments.${k}.to`)) ||
          (owns.includes('radius') && p === `segments.${k}.radius`),
      )?.[1])
  const messages: FieldMessage[] = error
    ? [{ id: `error:${key}`, severity: 'error', text: error }]
    : []
  return (
    <QuantityInput
      label={label}
      kind={kind}
      stepKind={stepKind}
      defaultUnit={defaultUnit(kind, ctx.part.units)}
      value={quantityFor(value, kind, ctx.part.units)}
      {...(validate !== undefined ? { validate } : {})}
      messages={messages}
      className={styles['cellInput']}
      {...(host !== undefined ? { supportHost: host } : {})}
      {...(ctx.part.table ? { resolver: ctx.part.table.resolver(0, ctx.part.variables) } : {})}
      {...(ctx.refused?.key === key ? { pending: ctx.refused.source } : {})}
      onCancelGesture={ctx.cancelGesture}
      onRevert={ctx.revert}
      onInvalidChange={setOwnError}
      onCommit={(q, gesture) => onCommit(q, gesture)}
    />
  )
}

/** The angle's reference toggle in front of it: A (from +X) or Δ (turned from the segment before). */
function AngleToggle({
  k,
  angle,
  onChange,
}: {
  k: number
  angle: AngleReference
  onChange(angle: AngleReference): void
}): React.JSX.Element {
  const relative = angle === 'relative'
  return (
    <Tooltip
      content={<HelpTipView tip={relative ? t.tips.turn : t.tips.angle} />}
      side="top"
      align="start"
      hoverable
    >
      <button
        type="button"
        className={styles['segPrefixToggle']}
        aria-label={t.angleRelative}
        aria-pressed={relative}
        data-segment={k}
        onClick={() => onChange(relative ? 'absolute' : 'relative')}
      >
        {relative ? t.short.turn : t.short.angle}
      </button>
    </Tooltip>
  )
}
