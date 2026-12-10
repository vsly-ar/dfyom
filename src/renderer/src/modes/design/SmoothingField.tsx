// "Smoothing" 0–100 % of a corner (shape curves DF458/DF479, SCQ7): a scalar field in % with a
// compact slider, on a path fillet (the fillet popover), a rectangle's or polygon's corners
// (`cornerSmooth`) and an arc or tangent arc segment (its row, with the "min R" the middle radius
// shrinks to). Stored 0–1: a typed bare number is a percentage ("60" → "60%"); a stored bare
// number (an agent's 0.6) shows as 60. The echo says when the corner takes less than asked
// ("60 % → 35 % fits", core `smoothingOf`). Refusals show at the field (DF449/DF483), and so do
// the issues the edit caused at a related field (`alsoErrors`: a fillet beside the smoothed arc).
// Doc: docs/modes/shape-curves.md#2-smooth-corners, docs/conventions/ui.md#shape-editor
import { useRef } from 'react'
import { smoothingOf } from '../../../../core/design/shape-items'
import { parseLiteral } from '../../../../core/quantity/parse'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { shapeMessages } from '../../messages/shape'
import { newGestureId, QuantityInput, Slider, type FieldMessage } from '../../ui'
import styles from './Design.module.css'
import { quantityOf } from './model'
import type { ItemEditContext } from './ShapeInspector'
import { fieldUpdate, itemNumbers } from './shape-model'

const t = shapeMessages.segments

/** A smoothing's share (0–1) as a % text ("35"). */
const pct = (v: number): string => String(+(v * 100).toFixed(2))

/** The source to send for a typed smoothing: a bare number is a percentage. */
export function smoothingSource(typed: string): string {
  const lit = parseLiteral(typed, { kind: 'scalar', defaultUnit: '%' })
  return lit.isOk() && lit.unwrap().nominal.unit.isNone() ? `${typed.trim()}%` : typed
}

/** The stored smoothing as the field shows it (unit %): a bare stored number is a share (0.6 → 60). */
export function smoothingShown(dto: QuantityDTO | undefined): Quantity | undefined {
  if (dto === undefined) return undefined
  const q = quantityOf(dto)
  if (q === undefined) return undefined
  const lit = parseLiteral(dto.source, { kind: 'scalar', defaultUnit: dto.defaultUnit })
  const bare = lit.isOk() && lit.unwrap().nominal.unit.isNone()
  const source = bare ? pct(q.canonical) : dto.source
  const shown = Quantity.parse(source, { kind: 'scalar', defaultUnit: '%' })
  return shown.isOk() ? shown.unwrap() : q
}

/** "60 % → 35 % fits" when the corner takes less smoothing than asked (core `smoothingOf`). */
export function smoothingEcho(
  used: readonly { path: readonly (string | number)[]; requested: number; effective: number }[],
  path: readonly (string | number)[],
): string | undefined {
  const key = path.join('.')
  const u = used.find((x) => x.path.join('.') === key)
  if (u === undefined || u.effective >= u.requested - 1e-9) return undefined
  return shapeMessages.inspector.smoothingFits(pct(u.requested), pct(u.effective))
}

export function SmoothingField({
  ctx,
  path,
  label,
  shownLabel,
  compact = false,
  adjust = 'popover',
  alsoErrors = [],
  note,
}: {
  ctx: ItemEditContext
  /** The smoothing inside the item: `fillets.<i>.smooth`, `cornerSmooth`, `segments.<k>.smooth`. */
  path: readonly (string | number)[]
  label: string
  /** DF512: a shorter label on screen ("Smoothing" in a fillet popover); `label` names it. */
  shownLabel?: string
  /** A segment row cell (the label for screen readers only). */
  compact?: boolean
  adjust?: 'popover' | 'inline'
  /** Fields whose issues this edit caused (shown here while this field's edit is refused). */
  alsoErrors?: readonly string[]
  /** A read-out under the field ("min R 7.31 mm"). */
  note?: string | undefined
}): React.JSX.Element {
  const key = path.join('.')
  let raw: unknown = ctx.dto
  for (const seg of path) raw = (raw as Record<string | number, unknown> | undefined)?.[seg]
  const dto = raw as QuantityDTO | undefined
  const value = smoothingShown(dto)
  const share = value?.canonical ?? 0
  const gesture = useRef<string | null>(null)
  const commit = (source: string, g?: string) =>
    ctx.send(fieldUpdate(ctx.dto, path, source), g, { key, source })
  const mine = ctx.refused?.key === key
  const errors = [key, ...(mine ? alsoErrors : [])].flatMap((k) => {
    const e = ctx.errors?.byField.get(k)
    return e === undefined ? [] : [e]
  })
  const numbers = itemNumbers(ctx.dto)
  const echo = numbers === undefined ? undefined : smoothingEcho(smoothingOf(numbers), path)
  const messages: FieldMessage[] = [
    ...[...new Set(errors)].map((text, i): FieldMessage => ({
      id: `error:${key}:${i}`,
      severity: 'error',
      text,
    })),
    ...(echo === undefined ? [] : [{ id: `echo:${key}`, severity: 'note' as const, text: echo }]),
    ...(note === undefined ? [] : [{ id: `note:${key}`, severity: 'note' as const, text: note }]),
  ]
  return (
    <span className={styles['smoothing']} data-smoothing={key}>
      <QuantityInput
        label={label}
        shownLabel={shownLabel}
        kind="scalar"
        defaultUnit="%"
        stepKind="percent"
        value={value}
        optional
        placeholder={shapeMessages.inspector.noneZero}
        adjust={adjust}
        messages={messages}
        {...(compact ? {} : { info: t.tips.smoothing })}
        {...(compact ? { className: styles['cellInput'] } : {})}
        {...(mine ? { pending: ctx.refused?.source } : {})}
        onRevert={ctx.revert}
        onCancelGesture={ctx.cancelGesture}
        onCommit={(v, g) => commit(v === undefined ? '0' : smoothingSource(v.source), g)}
      />
      <Slider
        label={label}
        min={0}
        max={100}
        step={1}
        value={Math.round(share * 100)}
        valueText={(v) => `${v} %`}
        className={styles['smoothingSlider']}
        onValueChange={(v) => {
          gesture.current ??= newGestureId()
          commit(`${v}%`, gesture.current)
        }}
        onValueCommit={(v) => {
          commit(`${v}%`, gesture.current ?? undefined)
          gesture.current = null
        }}
      />
    </span>
  )
}
