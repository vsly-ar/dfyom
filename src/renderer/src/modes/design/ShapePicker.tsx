// The shape picker of a pocket, profile or laser mark (task U2, DF1362): one Select with the inline kinds (Rectangle,
// Circle) and the part's named shapes (`ShapePreview`, DF450; "Used by n"), plus "New shape…", "Edit shape…"
// (the picked named shape, DF147 SL1) and "Import drawing…" (DF49: imports and uses the first shape, one undo step); under it "Edit shape" and "Place
// as drawn" (X2-2: at its own coordinates, a section's shape where the section lies) for a named
// shape or "Convert to shape" for an inline one, and the shape's issues and corner warnings with
// "Round corners to ≥ r" (or to the largest radius each corner takes). The placement
// fields (rotation, mirror) follow the anchor and position in the Shape group (OperationFields.tsx). A choice is one command on `shape`; an open path picked on a profile
// cutting Outside or Inside sets side On in the same command, with a notice.
// Doc: docs/conventions/ui.md#shape-in-the-operation-inspector, #import-svg-where-it-is-looked-for-df49,
// docs/modes/design-v0.3.md#dfm-checks-for-shapes
import { useId, useMemo } from 'react'
import type { ShapeDTO } from '../../../../core/design/shape.dto'
import { shapeUseCounts } from '../../../../core/design/shape-users'
import type { PartDTO } from '../../../../core/design/part.dto'
import { placeShape } from '../../../../core/design/placement'
import { chainBounds } from '../../../../core/geometry/2d/model'
import type { DfmWarning } from '../../../../core/geometry/model'
import { designMessages } from '../../messages/design'
import { dfmMessages, lengthSource } from '../../messages/dfm'
import { useRegion2d } from '../../shell/ShellContext'
import { shapeMessages } from '../../messages/shape'
import {
  Icon,
  Button,
  Field,
  Select,
  Tooltip,
  type FieldMessage,
  type IconName,
  type SelectOption,
} from '../../ui'
import { unplacePoint } from '../../viewport/flat-view'
import styles from './Design.module.css'
import { dfmNames, quantityOf, updateArgs } from './model'
import {
  cornerPoints,
  isCornerWarning,
  EDIT_SHAPE,
  IMPORT_SVG,
  isOpenNamed,
  NEW_SHAPE,
  pickerValue,
  placesShape,
  cornerRadiusFor,
  drawnPlacement,
  roundCornerFixes,
  shapeChoiceArgs,
  SEVERAL,
  shapePlacement,
  type ItemFix,
  type PickerValue,
} from './operation-shape'
import type { OperationFieldsContext } from './OperationFields'
import {
  INLINE_LOOPS,
  LoopsPreview,
  previewLoops,
  ShapePreview,
  type PreviewLoop,
} from './ShapePreview'
import type { UnitSystem } from '../../../../core/project/document'

// `shapeLoops` moved to ShapePreview.tsx (DF450); kept here for its importers
export { shapeLoops } from './ShapePreview'

const NO_SHAPES: readonly ShapeDTO[] = []
const t = designMessages.inspector
const p = t.picker

/** DF492: an action's icon in the picker, centred in a preview's width so the labels line up. */
const actionIcon = (name: IconName) => (
  <span className={styles['pickerActionIcon']}>
    <Icon name={name} />
  </span>
)

/** The part's named shapes as picker options: preview, name, "Used by n". Values are shape ids. */
export const namedShapeOptions = (
  part: PartDTO,
  shapes: readonly ShapeDTO[],
): SelectOption<string>[] => {
  const used = shapeUseCounts(part)
  return shapes.map((s) => ({
    value: s.id,
    label: s.name,
    group: p.named,
    description: p.usedBy(used.get(s.id) ?? 0),
    icon: <ShapePreview shapeId={s.id} shapes={part.shapes ?? NO_SHAPES} />,
  }))
}

/**
 * "New shape…", "Edit shape…" (with a named shape picked) and "Import drawing…". DF492: they are
 * no shapes: apart under a rule, no heading, each with its icon.
 */
export const shapeActionOptions = (editable: boolean): SelectOption<string>[] => [
  { value: NEW_SHAPE, label: p.newShape, icon: actionIcon('add') },
  ...(editable ? [{ value: EDIT_SHAPE, label: p.editShapeEntry, icon: actionIcon('edit') }] : []),
  { value: IMPORT_SVG, label: p.importSvg, icon: actionIcon('shape-import') },
]

/** Design-only actions of the picker (the plan copy has none). */
export interface ShapeActions {
  /** Adds a shape, references it here and opens the Shape Editor; `add`: beside a mark's others. */
  newShape(add?: boolean): void
  /**
   * Imports an SVG and uses its first shape here (a mark: all of them, DF1364), one undo step
   * (DF49); `add`: beside a mark's others.
   */
  importSvg(add?: boolean): void
  /** Selects the shape's row (the Shape Editor). */
  editShape(shapeId: string): void
  /** `design.shape.convert` of the inline shape. */
  convert(): void
  /** Item updates of a named shape (the corner fix). */
  updateItems(shapeId: string, fixes: readonly ItemFix[]): void
  /** A profile's open path picked while cutting Outside or Inside: shape and side On, one step. */
  pickOnLine(shape: Record<string, unknown>): void
  /** X2-2 "Place as drawn": anchor min/min, then the position `center` (mm), one undo step. */
  placeAsDrawn(center: readonly [number, number]): void
}

/** A Line's Path picker actions (DF147 SL1, design only). */
export interface LineShapeActions {
  /** Adds an open-path shape, makes it path `index`'s and opens the Shape Editor, one undo step. */
  newShape(index: number): void
  /** Opens the shape in the Shape Editor window. */
  editShape(shapeId: string): void
  /** SL2: `design.shape.convert` of the inline Straight / Arc (Shape mode, nothing lost). */
  convert(): void
}

/** A shape's outline at icon size from loops (pattern cells; the picker's list uses `ShapePreview`). */
export function MiniOutline({ loops }: { loops: readonly PreviewLoop[] }): React.JSX.Element {
  return <LoopsPreview loops={loops} size="inline" />
}

/** Paths of the inline shape fields: their issues show there, every other `shape` issue here. */
const FIELD_PATHS = new Set([
  'shape.center.0',
  'shape.center.1',
  'shape.length',
  'shape.width',
  'shape.diameter',
  'shape.cornerRadius',
  'shape.rotation',
])

export function ShapePicker({
  ctx,
  actions,
}: {
  ctx: OperationFieldsContext
  actions?: ShapeActions | undefined
}): React.JSX.Element | null {
  const port = useRegion2d()
  const placeReasonId = useId()
  const op = ctx.op
  // a feature's owned shapes (patterns P1) are not offered
  const shapes = useMemo(
    () => (ctx.part.dto.shapes ?? []).filter((s) => s.owner === undefined),
    [ctx.part],
  )
  // the replica's array (one per revision): the previews' cache key
  const all = ctx.part.dto.shapes ?? NO_SHAPES
  if (!placesShape(op)) return null
  const shape = op.shape
  const several =
    op.kind === 'mark' && op.shape.kind === 'named' ? op.shape.moreShapeIds : undefined

  const loadedOp = ctx.part.loaded?.part.operations.find((o) => o.id === op.id)
  const groupSize =
    several !== undefined && port !== undefined && placesShape(loadedOp)
      ? placeShape(port, loadedOp.shape, ctx.part.loaded?.part.shapes).mapOr<
          readonly [number, number] | undefined
        >(undefined, (x) => x.size)
      : undefined

  const choose = (value: string) => {
    if (value === NEW_SHAPE) return actions?.newShape()
    if (value === IMPORT_SVG) return actions?.importSvg()
    if (value === EDIT_SHAPE) return shape.kind === 'named' && actions?.editShape(shape.shapeId)
    const choice = value as PickerValue
    if (choice === pickerValue(shape)) return
    // DF1364: a mark's several shapes are as large as their common box
    if (several !== undefined && !choice.startsWith('named:')) {
      const [w, h] = groupSize ?? [20, 20]
      const box = { min: [0, 0] as const, max: [w, h] as const }
      return ctx.send({ shape: shapeChoiceArgs(shape, choice, box, ctx.units) }, 'shape')
    }
    const id = choice.startsWith('named:')
      ? choice.slice(6)
      : shape.kind === 'named'
        ? shape.shapeId
        : undefined
    const loops = id === undefined ? [] : previewLoops(port, all, id)
    const bounds = chainBounds(loops.flatMap((l) => l.elements))
    const args = shapeChoiceArgs(shape, choice, bounds, ctx.units)
    // only On cuts an open path (`openNeedsOn`): switch the side with the pick, one undo step
    const open =
      op.kind === 'profile' &&
      op.side !== 'on' &&
      choice.startsWith('named:') &&
      isOpenNamed(shapes.find((s) => s.id === id))
    if (!open) return ctx.send({ shape: args }, 'shape')
    if (actions) return actions.pickOnLine(args)
    ctx.send({ shape: args, side: 'on' }, 'shape')
  }

  const options = [
    ...(several === undefined
      ? []
      : [{ value: SEVERAL, label: p.several(several.length + 1), icon: actionIcon('shapes') }]),
    {
      value: 'rectangle',
      label: t.shapes.rectangle,
      group: p.inline,
      icon: <LoopsPreview loops={INLINE_LOOPS.rectangle} />,
    },
    {
      value: 'circle',
      label: t.shapes.circle,
      group: p.inline,
      icon: <LoopsPreview loops={INLINE_LOOPS.circle} />,
    },
    ...namedShapeOptions(ctx.part.dto, shapes).map((o) => ({ ...o, value: `named:${o.value}` })),
    ...(actions && !ctx.readOnly
      ? shapeActionOptions(shape.kind === 'named' && several === undefined)
      : []),
  ]

  // corner warnings on a general shape: "Round corners to ≥ r"
  const named = shape.kind === 'named' ? shapes.find((s) => s.id === shape.shapeId) : undefined
  const placement =
    port !== undefined && loadedOp !== undefined && placesShape(loadedOp)
      ? shapePlacement(port, loadedOp.shape, ctx.part.loaded?.part.shapes)
      : undefined
  // X2-2: the shape at its own coordinates (a section's shape where the section lies)
  const drawn =
    port !== undefined && loadedOp !== undefined && placesShape(loadedOp)
      ? drawnPlacement(port, loadedOp.shape, ctx.part.loaded?.part.shapes)
      : undefined
  // the fix rounds each corner to the tool radius, or as far as the corner takes (X2 finding)
  const cornerFix = (w: DfmWarning): { fix?: FieldMessage['fix']; note?: string } | undefined => {
    if (ctx.readOnly || !isCornerWarning(w) || w.suggestion === undefined) return undefined
    const r = w.suggestion.value
    const tool = lengthSource(r, ctx.units, 'up')
    const text = (plan: { limited: boolean; range: readonly [number, number] | undefined }) => {
      const fit = plan.range && lengthRange(plan.range, ctx.units)
      return {
        label: plan.limited && fit !== undefined ? p.roundCornersFit(fit) : p.roundCorners(tool),
        note: plan.limited && fit !== undefined ? p.roundFitSmaller(fit, tool) : undefined,
      }
    }
    if (shape.kind === 'rectangle') {
      const length = quantityOf(shape.length)?.canonical
      const width = quantityOf(shape.width)?.canonical
      const current = quantityOf(shape.cornerRadius)?.canonical ?? 0
      const max = length !== undefined && width !== undefined ? Math.min(length, width) / 2 : r
      const target = cornerRadiusFor(Math.max(r, current), max, ctx.units)
      if (target === undefined || target.mm <= current + 1e-9)
        return target?.limited ? { note: p.roundAtLargest(tool) } : undefined
      const { label, note } = text({ limited: target.limited, range: [target.mm, target.mm] })
      return {
        fix: {
          label,
          onApply: () =>
            ctx.send(updateArgs(op, 'shape.cornerRadius', target.source), 'shape.cornerRadius'),
        },
        ...(note === undefined ? {} : { note }),
      }
    }
    if (named === undefined || placement === undefined || actions === undefined) return undefined
    const points = cornerPoints(w).map((q) => unplacePoint(placement, q))
    const plan = roundCornerFixes(named, points, r, ctx.units)
    if (plan.fixes.length === 0) return plan.limited ? { note: p.roundAtLargest(tool) } : undefined
    const { label, note } = text(plan)
    return {
      fix: { label, onApply: () => actions.updateItems(named.id, plan.fixes) },
      ...(note === undefined ? {} : { note }),
    }
  }
  const messages: FieldMessage[] = [
    ...ctx.errors
      .filter(
        (e) => (e.path === 'shape' || e.path.startsWith('shape.')) && !FIELD_PATHS.has(e.path),
      )
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
    ...mergeSame(
      ctx.warnings
        .filter(
          (w) =>
            w.parameter === 'shape' &&
            (shape.kind === 'named' || isCornerWarning(w) || isRotated(shape)),
        )
        .map((w, i): FieldMessage => {
          const corner = cornerFix(w)
          const fix = corner?.fix
          const base = dfmMessages.text(w, ctx.units, dfmNames(ctx.part.dto))
          const noFix =
            isCornerWarning(w) && corner === undefined && shape.kind === 'named' && !ctx.readOnly
          return {
            id: `${w.code}:${i}`,
            severity: dfmMessages.tier(w),
            title: dfmMessages.title(w),
            text: noFix
              ? `${base} ${p.noRoundFix}`
              : corner?.note !== undefined
                ? `${base} ${corner.note}`
                : base,
            ...(fix ? { fix } : {}),
          }
        }),
    ),
  ]

  return (
    <>
      <Field
        label={p.label}
        messages={messages}
        readOnly={ctx.readOnly}
        info={shapeMessages.picker.tips.shape}
      >
        <Select
          options={options}
          value={pickerValue(shape)}
          disabled={ctx.readOnly}
          onValueChange={choose}
        />
      </Field>
      {actions && !ctx.readOnly ? (
        <div className={styles['pickerActions']}>
          {shape.kind === 'named' ? (
            <>
              {several === undefined ? (
                <Button
                  size="sm"
                  icon={<Icon name="edit" />}
                  onClick={() => actions.editShape(shape.shapeId)}
                >
                  {p.editShape}
                </Button>
              ) : null}
              {drawn === undefined ? null : (
                <PlaceAsDrawn
                  reason={
                    drawn.kind === 'oriented'
                      ? controlTips.placeAsDrawnOriented
                      : drawn.already
                        ? controlTips.placeAsDrawnAlready
                        : undefined
                  }
                  reasonId={placeReasonId}
                  onPlace={() => drawn.kind === 'place' && actions.placeAsDrawn(drawn.center)}
                />
              )}
            </>
          ) : (
            <Button size="sm" icon={<Icon name="shapes" />} onClick={actions.convert}>
              {p.convert}
            </Button>
          )}
        </div>
      ) : null}
    </>
  )
}

const controlTips = shapeMessages.controlTips

/**
 * "Place as drawn" (X2-2) with its control tooltip (DF229 HL6): the name and one line; when it
 * cannot place, `aria-disabled` (still focusable, so the tooltip shows) with the reason as its line
 * and description.
 */
function PlaceAsDrawn({
  reason,
  reasonId,
  onPlace,
}: {
  reason: string | undefined
  reasonId: string
  onPlace: () => void
}): React.JSX.Element {
  return (
    <>
      <Tooltip content={p.placeAsDrawn} line={reason ?? controlTips.placeAsDrawn}>
        <Button
          size="sm"
          icon={<Icon name="move-to" />}
          {...(reason === undefined ? {} : { 'aria-disabled': true, 'aria-describedby': reasonId })}
          onClick={() => {
            if (reason === undefined) onPlace()
          }}
        >
          {p.placeAsDrawn}
        </Button>
      </Tooltip>
      {reason === undefined ? null : (
        <span id={reasonId} hidden>
          {reason}
        </span>
      )}
    </>
  )
}

/** Radii as written by the fix: one value, or the smallest to the largest. */
function lengthRange(range: readonly [number, number], units: UnitSystem): string {
  const a = lengthSource(range[0], units, 'down')
  const b = lengthSource(range[1], units, 'down')
  return a === b ? a : `${a}–${b}`
}

/** A rectangle turned away from 0° (a general shape: its warnings name `shape`). */
export function isRotated(shape: {
  kind: string
  rotation?: { source: string } | undefined
}): boolean {
  if (shape.kind !== 'rectangle' || shape.rotation === undefined) return false
  const q = quantityOf(shape.rotation as Parameters<typeof quantityOf>[0])
  return q !== undefined && q.canonical !== 0
}

/**
 * DF515 (UX report C17): identical shape warnings (the same tier, title and sentence, no fix of
 * their own: two sharp inside corners) are one message with the count ("Sharp inside corner ×2"),
 * not the same line twice.
 */
export function mergeSame(messages: readonly FieldMessage[]): FieldMessage[] {
  const groups = new Map<string, { message: FieldMessage; count: number }>()
  const out: { message: FieldMessage; count: number }[] = []
  for (const m of messages) {
    const key = m.fix === undefined ? [m.severity, m.title ?? '', m.text].join('\u0000') : undefined
    const g = key === undefined ? undefined : groups.get(key)
    if (g !== undefined) {
      g.count += 1
      continue
    }
    const entry = { message: m, count: 1 }
    out.push(entry)
    if (key !== undefined) groups.set(key, entry)
  }
  return out.map(({ message, count }) =>
    count === 1 || message.title === undefined
      ? message
      : { ...message, title: p.counted(message.title, count) },
  )
}
