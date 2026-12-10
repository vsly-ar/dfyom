// The Shape Editor's inspector (task U1): the shape's name, the item list (`ShapeItemList`: op,
// kind and label, drag grip (D45; Alt+↑/↓) and remove), the selected item's fields (every commit one
// `design.shape.item.update`, issues at their field), the path's segment table and the summary
// from `design.shape.get` (area, size, smallest inside radius). Item values come from the replica;
// the summary and the shape's users from the query. The header has "Import drawing…" (DF49: into new
// shapes, the report's "Edit shape" opens the first) and "Import report" for an imported shape.
// Doc: docs/conventions/ui.md#shape-editor, #reordering-lists-d45, #import-svg-where-it-is-looked-for-df49,
// docs/modes/design-v0.3.md#shape-definition
import { Quantity } from '../../../../core/quantity/quantity'
import { onlyIncomplete } from '../../../../core/design/shape'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ShapeDTO, ShapeItemDTO, ShapeOp } from '../../../../core/design/shape.dto'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type { QuantityKind } from '../../../../core/quantity/units'
import type { AppErrorData, Issue } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { designTip } from '../../messages/design-help'
import { infoMessages } from '../../messages/info'
import { shapeMessages } from '../../messages/shape'
import { useCancelGesture } from '../../shell/hooks'
import { useRegion2d, useShell, useUi } from '../../shell/ShellContext'
import { chainBounds } from '../../../../core/geometry/2d/model'
import {
  DragGrip,
  Icon,
  ErrorMessage,
  Field,
  FieldIcon,
  FieldInput,
  IconButton,
  Info,
  Menu,
  moveItem,
  PanelHeader,
  QuantityInput,
  ReorderStatus,
  SegmentedControl,
  useReorder,
  type FieldIconName,
  type FieldMessage,
  type MenuEntry,
  type StepKind,
  InspectorGroup,
} from '../../ui'
import styles from './Design.module.css'
import { defaultUnit, quantityOf, type DesignPart } from './model'
import { NameField } from './NameField'
import { SegmentList } from './SegmentList'
import { ImportReportDialog } from './ImportReportDialog'
import { OffsetDialog } from './OffsetDialog'
import { addShapeEntries, useSvgImport } from './ShapeList'
import { shapeLoops } from './ShapePicker'
import { ShapeKindIcon } from './ShapeKindIcon'
import { adjustedNote, RoundField } from './RoundField'
import {
  fieldUpdate,
  issueField,
  itemNumbers,
  itemSources,
  liveSource,
  newItemArgs,
  newItemPlace,
  numberAtPath,
  type DrawnItemKind,
} from './shape-model'
import { SmoothingField } from './SmoothingField'
import { useCommand } from './useDesign'
import { useShapeInfo } from './useShapes'

const t = shapeMessages.inspector
const sentence = (s: string) => (s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1))

/**
 * A command error's issues by field of item `n` (`center.0`, `segments.2.radius`). An issue that
 * names no field of the item (the closed path crosses itself, the shape has no area) shows at the
 * edited field when a field's edit was refused (DF483: at the field that caused it, as a named
 * field's own), else at the top.
 */
export interface ShapeFieldErrors {
  readonly index: number
  readonly byField: ReadonlyMap<string, string>
  readonly summary: AppErrorData | undefined
}

export function placeShapeErrors(
  error: AppErrorData,
  index: number,
  field?: string,
): ShapeFieldErrors {
  const byField = new Map<string, string>()
  let rest = false
  for (const issue of error.issues) {
    const named = issueField(issue, index)
    const f = named === undefined || named === '' ? field : named
    if (f === undefined) rest = true
    else if (!byField.has(f)) byField.set(f, sentence(issue.message))
  }
  return { index, byField, summary: rest || byField.size === 0 ? error : undefined }
}

/** A field's refused text (DF117 "Not applied"): `key` names the field (`length`, `segments.2.radius`). */
export interface RefusedField {
  readonly key: string
  readonly source: string
}

/**
 * The last refused item edit (DF449): its errors (at the fields, and in the flat view through the
 * ui store's `shapeIssues`), the field's refused text, and the item list it was refused against.
 * One at a time: a new edit replaces it (DF482). It ends when an edit is taken, when the field
 * goes back to the stored value (Escape, Revert or that value typed: no command, the field tells
 * `onRevert`), when the items change elsewhere (a drag, undo, an agent), or when the store's
 * issues are no longer its own (a drag started, Undo discarded it, DF481): never left behind
 * while the shape shows a valid stored state.
 */
interface Refusal {
  readonly errors: ShapeFieldErrors
  readonly issues: readonly Issue[]
  readonly field: RefusedField | undefined
  readonly items: string
}

/** Sends one item edit; its errors show at the field. */
export interface ItemEditContext {
  readonly part: DesignPart
  readonly shape: ShapeDTO
  readonly index: number
  readonly dto: ShapeItemDTO
  readonly errors: ShapeFieldErrors | undefined
  /** The field whose edit was refused, its text kept as "Not applied" (DF117, DF449). */
  readonly refused: RefusedField | undefined
  /** `field`: the edit is that field's text (kept at it as "Not applied" if refused). */
  send(fields: Record<string, unknown>, gesture?: string, field?: RefusedField): void
  /** The refused field went back to the stored value (its `onRevert`): the refusal ends. */
  revert(): void
  /** `send`, resolving whether the edit was taken (DF353: Add segment selects only a taken row). */
  trySend(fields: Record<string, unknown>): Promise<boolean>
  cancelGesture(gesture: string): Promise<boolean>
}

export function ShapeInspector({
  part,
  shape,
}: {
  part: DesignPart
  shape: ShapeDTO
}): React.JSX.Element {
  const call = useCommand()
  const cancelGesture = useCancelGesture()
  const { ui } = useShell()
  const info = useShapeInfo(part, shape.id)
  const svg = useSvgImport(part)
  const editor = useUi((s) => s.shapeEditor)
  const [held, setHeld] = useState<Refusal | undefined>(undefined)
  const [top, setTop] = useState<AppErrorData | undefined>(undefined)
  const itemsKey = useMemo(() => JSON.stringify(shape.items), [shape.items])
  const shownIssues = useUi((s) => s.shapeIssues)
  // DF449: a refusal holds only against the items it was refused for, while the view shows it
  const isLive = (r: Refusal | undefined): r is Refusal =>
    r !== undefined && r.items === itemsKey && shownIssues?.issues === r.issues
  const refusal = isLive(held) ? held : undefined
  // a refusal that no longer holds goes at once (adjusting state while rendering)
  if (held !== undefined && refusal === undefined) setHeld(undefined)
  /** Takes the refused edit's issues out of the flat view (never a drag's own). */
  const clearRefusedIssues = useCallback(() => {
    const s = ui.getState()
    if (s.shapeIssues?.refused === true && s.shapeIssues.shapeId === shape.id)
      s.setShapeIssues(null)
  }, [ui, shape.id])
  const orphaned = shownIssues?.refused === true && shownIssues.shapeId === shape.id && !refusal
  useEffect(() => {
    if (orphaned) clearRefusedIssues()
  }, [orphaned, clearRefusedIssues])
  // a refusal does not outlive the inspector (another shape, the window closing)
  useEffect(() => clearRefusedIssues, [clearRefusedIssues])
  const index = Math.min(editor?.shapeId === shape.id ? editor.item : 0, shape.items.length - 1)
  const dto = shape.items[index]!
  const selectItem = (n: number, segment: number | null = null) =>
    ui.getState().selectShapeItem(shape.id, n, segment)

  const sendItem = async (
    n: number,
    fields: Record<string, unknown>,
    gesture?: string,
    field?: RefusedField,
  ) => {
    const items = itemsKey
    const r = await call(
      'design.shape.item.update',
      { partId: part.dto.id, shapeId: shape.id, index: n, ...fields },
      gesture === undefined ? undefined : { gesture },
    )
    if (r.ok) {
      setHeld(undefined)
      ui.getState().setShapeIssues(null)
      // DF120: a radius too large for the rectangle applied as Round; say so, with Undo
      const note = adjustedNote(r)
      if (note !== undefined) ui.getState().setRemovedToast(note, { edit: true })
    } else {
      const issues = r.error.issues
      setHeld({ errors: placeShapeErrors(r.error, n, field?.key), issues, field, items })
      ui.getState().setShapeIssues({ shapeId: shape.id, issues, refused: true })
    }
    return r.ok
  }
  /** Replaces the item list (move, remove, add): one `design.shape.update`. */
  const sendItems = async (items: unknown[], select?: number) => {
    const r = await call('design.shape.update', {
      partId: part.dto.id,
      shapeId: shape.id,
      items,
    })
    setTop(r.ok ? undefined : r.error)
    if (r.ok && select !== undefined) selectItem(select)
    return r.ok
  }
  const sources = () => shape.items.map((i) => itemSources(i) as unknown)
  /** Item `n` to index `to` (a drop or Alt+↑/↓): one `design.shape.update`; false: refused. */
  const move = async (n: number, to: number) => {
    if (to < 0 || to >= shape.items.length || to === n) return false
    const list = moveItem(sources(), n, to)
    // the first item always adds: one moved to the top becomes add, the one it displaces keeps its op
    ;(list[0] as { op: ShapeOp }).op = 'add'
    return sendItems(list, to)
  }
  const remove = async (n: number) => {
    if (shape.items.length <= 1) return false
    const list = sources()
    list.splice(n, 1)
    ;(list[0] as { op: ShapeOp }).op = 'add'
    return sendItems(list, Math.max(0, Math.min(index, list.length - 1)))
  }
  // DF477: beside what is there, not on the path's start at the origin
  const addItem = (kind: DrawnItemKind) => {
    const numbers = shape.items.flatMap((i) => itemNumbers(i) ?? [])
    const at = newItemPlace(numbers, kind, part.units)
    void sendItems([...sources(), newItemArgs(kind, part.units, at)], shape.items.length)
  }
  // "Add item" → "Offset…" (U3): the dialog picks the source, distance and direction
  const [offsetOpen, setOffsetOpen] = useState(false)
  const addEntries: MenuEntry[] = [
    ...addShapeEntries(addItem),
    'separator',
    {
      label: shapeMessages.offset.addEntry,
      icon: <ShapeKindIcon kind="offset" />,
      description: shapeMessages.offset.addEntryDescription,
      onSelect: () => setOffsetOpen(true),
    },
  ]
  const nameOf = (id: string) => part.dto.shapes?.find((s) => s.id === id)?.name ?? id

  const ctx: ItemEditContext = {
    part,
    shape,
    index,
    dto,
    errors: refusal?.errors.index === index ? refusal.errors : undefined,
    refused: refusal?.errors.index === index ? refusal.field : undefined,
    send: (fields, gesture, field) => void sendItem(index, fields, gesture, field),
    revert: () => {
      setHeld(undefined)
      clearRefusedIssues()
    },
    trySend: (fields) => sendItem(index, fields),
    cancelGesture,
  }
  const resolved = info?.resolved
  const holes = resolved?.pieces?.reduce((s, p) => s + p.holes.length, 0) ?? 0

  return (
    <div className={styles['inspector']}>
      <PanelHeader
        title={shape.name}
        itemId={shape.id}
        actions={
          <>
            <IconButton
              label={shapeMessages.navigator.importSvg}
              icon={<Icon name="shape-import" />}
              onClick={svg.start}
            />
            <LastImportButton part={part} shapeId={shape.id} />
          </>
        }
      />
      <div className={styles['fields']}>
        {top ? <ErrorMessage error={top} title={t.commandFailed} /> : null}
        {refusal?.errors.summary ? (
          <ErrorMessage error={refusal.errors.summary} title={t.commandFailed} />
        ) : null}
        <NameField
          label={t.name}
          name={shape.name}
          onCommit={(name) =>
            void call('design.shape.update', { partId: part.dto.id, shapeId: shape.id, name })
          }
        />
        <InspectorGroup
          title={t.items}
          info={t.tips.items}
          actions={
            <Menu label={t.addItem} items={addEntries}>
              <IconButton label={t.addItem} icon={<Icon name="add" />} />
            </Menu>
          }
        >
          <ShapeItemList
            shape={shape}
            selected={index}
            units={part.units}
            nameOf={nameOf}
            onSelect={(n) => selectItem(n)}
            onOp={(n, op) => void sendItem(n, { op })}
            onMove={move}
            onRemove={remove}
          />
        </InspectorGroup>
        {dto.kind === 'path' ? (
          // DF320: a path's fields are its Start row and segment rows
          <SegmentList
            ctx={ctx}
            selected={editor?.shapeId === shape.id ? editor.segment : null}
            onSelect={(k) => selectItem(index, k)}
          />
        ) : (
          <InspectorGroup title={t.fields} heading={t.itemLabel(dto.kind, index + 1)}>
            <ItemFields ctx={ctx} />
          </InspectorGroup>
        )}
        <InspectorGroup title={t.summary}>
          {info?.issues !== undefined && onlyIncomplete(info.issues) ? (
            // DF320: paths with no outline yet: empty, not wrong
            <p className={styles['shapeEmpty']} role="status">
              {shapeMessages.view.noOutline}
            </p>
          ) : info?.issues !== undefined && info.issues.length > 0 ? (
            // RL10: a short error title; the sentence is its (i) and in the status text
            <p className={styles['shapeInvalid']} role="status">
              <span>{t.invalid}</span>
              <span className={styles['srOnly']}> {t.invalidHint}</span>
              <Info label={infoMessages.about(t.invalid)} align="start">
                {designTip('shapes', t.invalidHint)}
              </Info>
            </p>
          ) : null}
          {resolved !== undefined ? (
            <dl className={styles['facts']}>
              <dt>{resolved.kind === 'path' ? t.pathLength : t.area}</dt>
              <dd>
                {resolved.kind === 'path'
                  ? shapeMessages.view.chipLength('length', resolved.length, part.units).slice(2)
                  : t.areaText(resolved.area, part.units)}
              </dd>
              <dt>{t.size}</dt>
              <dd>
                {t.sizeText(
                  resolved.bounds.max[0] - resolved.bounds.min[0],
                  resolved.bounds.max[1] - resolved.bounds.min[1],
                  part.units,
                )}
              </dd>
              {resolved.kind === 'region' ? (
                <>
                  <dt>{t.insideRadius}</dt>
                  <dd>
                    {resolved.smallestInsideRadius === undefined
                      ? t.noInside
                      : resolved.smallestInsideRadius === 0
                        ? t.sharp
                        : shapeMessages.view
                            .chipLength('radius', resolved.smallestInsideRadius, part.units)
                            .slice(2)}
                  </dd>
                  <dt>{t.elements}</dt>
                  <dd>
                    {resolved.elements} · {t.loops(resolved.pieces?.length ?? 0, holes)}
                  </dd>
                </>
              ) : null}
            </dl>
          ) : null}
        </InspectorGroup>
      </div>
      {svg.dialog}
      <OffsetDialog
        part={part}
        open={offsetOpen}
        onOpenChange={setOffsetOpen}
        target={shape.id}
        onSubmit={async (item) => {
          const r = await call('design.shape.update', {
            partId: part.dto.id,
            shapeId: shape.id,
            items: [...sources(), item],
          })
          if (!r.ok) return r.error
          selectItem(shape.items.length)
          return undefined
        }}
      />
    </div>
  )
}

// ── item list ───────────────────────────────────────────────────────────────────────────────

/** A row's summary; an offset names its source by `nameOf` (the shape's name, U3), else its id. */
export function itemSummaryText(
  dto: ShapeItemDTO,
  units: DesignPart['units'],
  nameOf: (shapeId: string) => string = (id) => id,
): string {
  const n = itemNumbers(dto)
  if (n === undefined) return shapeMessages.kinds[dto.kind]
  switch (n.kind) {
    case 'rectangle':
    case 'obround':
      return t.itemSummary({ kind: n.kind, length: n.length, width: n.width }, units)
    case 'circle':
      return t.itemSummary({ kind: 'circle', diameter: n.diameter }, units)
    case 'polygon':
      return t.itemSummary({ kind: 'polygon', sides: n.sides, diameter: n.diameter }, units)
    case 'path':
      return t.itemSummary({ kind: 'path', segments: n.segments.length, closed: n.closed }, units)
    case 'offset':
      return t.itemSummary(
        {
          kind: 'offset',
          distance: n.distance,
          direction: n.direction,
          source: nameOf(n.shapeId),
        },
        units,
      )
  }
}

export function ShapeItemList({
  shape,
  selected,
  units,
  nameOf,
  onSelect,
  onOp,
  onMove,
  onRemove,
}: {
  shape: ShapeDTO
  selected: number
  units: DesignPart['units']
  /** An offset item's source name (U3); absent: its id. */
  nameOf?: (shapeId: string) => string
  onSelect(n: number): void
  onOp(n: number, op: ShapeOp): void
  /** Item `n` to index `to`; resolves false when refused. */
  onMove(n: number, to: number): Promise<boolean>
  /** Removes item `n`; resolves false when refused (or it is the last item). */
  onRemove(n: number): Promise<boolean>
}): React.JSX.Element {
  const count = shape.items.length
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  /** Delete on a row or its Remove button: focus stays on the row now at `n` (the last: before it). */
  const removeAt = async (n: number, refocus: boolean) => {
    const ok = await onRemove(n)
    if (ok && refocus) buttons.current[Math.min(n, count - 2)]?.focus()
  }
  const [announcement, setAnnouncement] = useState('')
  const moveTo = async (n: number, to: number) => {
    const label = t.itemLabel(shape.items[n]!.kind, n + 1)
    const ok = await onMove(n, to)
    if (ok) setAnnouncement(designMessages.reorder.moved(label, to + 1, count))
    return ok
  }
  const reorder = useReorder({
    count,
    order: JSON.stringify(shape.items),
    onMove: moveTo,
  })
  const { attachList } = reorder
  const step = (n: number, by: -1 | 1) => {
    const to = n + by
    if (to < 0 || to >= count) return
    reorder.glide(n, to)
    void moveTo(n, to).then((ok) => (ok ? undefined : reorder.shake(n)))
  }
  return (
    <>
      <ol
        ref={attachList}
        className={`${styles['items']} ${reorder.listClass}`}
        aria-label={t.itemsLabel}
        {...reorder.listProps}
      >
        {shape.items.map((item, n) => {
          const label = t.itemLabel(item.kind, n + 1)
          return (
            <li
              key={n}
              {...reorder.itemProps(n)}
              className={styles['item']}
              data-selected={n === selected ? '' : undefined}
            >
              <button
                type="button"
                className={styles['itemSelect']}
                aria-pressed={n === selected}
                aria-label={`${label}: ${itemSummaryText(item, units, nameOf)}`}
                aria-keyshortcuts={
                  count > 1 ? 'Alt+ArrowUp Alt+ArrowDown Delete' : 'Alt+ArrowUp Alt+ArrowDown'
                }
                ref={(el) => {
                  buttons.current[n] = el
                }}
                onClick={() => onSelect(n)}
                onKeyDown={(e) => {
                  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                    e.preventDefault()
                    step(n, e.key === 'ArrowUp' ? -1 : 1)
                  } else if (e.key === 'Delete' || e.key === 'Backspace') {
                    e.preventDefault()
                    if (count > 1) void removeAt(n, true)
                  }
                }}
              >
                <ShapeKindIcon kind={item.kind} />
                <span className={styles['opName']}>{itemSummaryText(item, units, nameOf)}</span>
              </button>
              <SegmentedControl
                label={`${t.op}: ${label}`}
                size="sm"
                className={styles['itemOp']}
                options={(['add', 'subtract', 'intersect'] as const).map((op) => ({
                  value: op,
                  label: t.ops[op],
                  disabled: n === 0 && op !== 'add',
                }))}
                value={item.op}
                disabled={n === 0}
                onValueChange={(op) => onOp(n, op)}
              />
              <span className={styles['itemActions']}>
                {count > 1 ? (
                  <DragGrip title={designMessages.reorder.grip} {...reorder.gripProps(n)} />
                ) : null}
                <IconButton
                  label={count <= 1 ? `${t.removeItem(label)}. ${t.lastItem}` : t.removeItem(label)}
                  icon={<Icon name="delete" />}
                  disabled={count <= 1}
                  onClick={() => void removeAt(n, true)}
                />
              </span>
            </li>
          )
        })}
      </ol>
      <ReorderStatus refusal={undefined} announcement={announcement} />
    </>
  )
}

// ── fields ──────────────────────────────────────────────────────────────────────────────────

const KIND_OF: Record<string, QuantityKind> = { rotation: 'angle', sides: 'scalar' }

/** DF321: the quantity a dragged field shows (its source with the dragged number), if it parses. */
function liveQuantity(dto: QuantityDTO, mm: number): Quantity | undefined {
  const q = Quantity.parse(liveSource(dto, mm), { kind: dto.kind, defaultUnit: dto.defaultUnit })
  return q.isOk() ? q.unwrap() : undefined
}

/** The help tip of an item field by its first path step (`center`, `fillets` → the start fillet). */
function tipOf(key: string): (typeof t.tips)[keyof typeof t.tips] | undefined {
  if (key === 'fillets') return t.tips.startFillet
  return key in t.tips ? t.tips[key as keyof typeof t.tips] : undefined
}

/**
 * DF471: the segment row's strip where its cells' support areas render (errors, the echo, Not
 * applied), the row's width; null until mounted. Outside a row (undefined) they stay under the box.
 */
export const CellSupportHost = createContext<HTMLElement | null | undefined>(undefined)

/** One quantity field of the selected item (`path` inside the item: `center.0`, `length`). */
export function ItemQuantity({
  ctx,
  path,
  stepKind,
  label,
  icon,
  optional = false,
  compact = false,
  derived = false,
  adjust = 'popover',
}: {
  ctx: ItemEditContext
  path: readonly (string | number)[]
  /** What the field measures (inspector-layout.md § Step assignment, Shape Editor rows). */
  stepKind: StepKind
  label: string
  icon?: FieldIconName
  /** Absent means 0 (rotation, polygon corner radius): an emptied field commits 0. */
  optional?: boolean
  /**
   * A segment row cell: no illustration, the label for screen readers only, its support area in
   * the row's strip (DF471); the unit and the adjust panel as any field (DF470).
   */
  compact?: boolean
  /** The value follows other fields (a Round corner radius, DF120): shown read-only. */
  derived?: boolean
  /** DF475: the adjust panel in the flow (a field inside a popover). */
  adjust?: 'popover' | 'inline'
}): React.JSX.Element {
  const key = path.join('.')
  let q: unknown = ctx.dto
  for (const seg of path) q = (q as Record<string | number, unknown> | undefined)?.[seg]
  const dto = q as QuantityDTO | undefined
  // DF321: while a handle drags this value, the field shows where it is now, valid or not
  const preview = useUi((s) => s.shapePreview)
  const dragged =
    preview?.shapeId === ctx.shape.id && preview.index === ctx.index
      ? numberAtPath(preview.item, path)
      : undefined
  const kind = KIND_OF[String(path[0])] ?? 'length'
  const unitKind = kind === 'angle' ? 'angle' : kind === 'scalar' ? 'scalar' : 'length'
  // DF482: a command error is about the refused text; once the field's own text does not read,
  // its own error replaces it instead of stacking under it
  const [ownError, setOwnError] = useState(false)
  const host = useContext(CellSupportHost)
  const error = ownError ? undefined : ctx.errors?.byField.get(key)
  const messages: FieldMessage[] = error
    ? [{ id: `error:${key}`, severity: 'error', text: error }]
    : []
  const commit = (source: string, gesture?: string) =>
    ctx.send(fieldUpdate(ctx.dto, path, source), gesture, { key, source })
  // DF229 HL6: a field's help tip by what it sets (a segment table cell's is its column header's)
  const tip = compact ? undefined : tipOf(String(path[0]))
  const common = {
    label,
    ...(tip !== undefined ? { info: tip } : {}),
    kind,
    stepKind,
    ...(path[0] === 'sides' ? { stepMax: 12 } : {}),
    defaultUnit: defaultUnit(unitKind, ctx.part.units),
    value:
      dto === undefined
        ? undefined
        : dragged !== undefined
          ? (liveQuantity(dto, dragged) ?? quantityOf(dto))
          : quantityOf(dto),
    onCancelGesture: ctx.cancelGesture,
    messages,
    ...(ctx.part.table ? { resolver: ctx.part.table.resolver(0) } : {}),
    ...(icon && !compact ? { illustration: <FieldIcon name={icon} /> } : {}),
    // DF470: a cell keeps the unit and the adjust panel; DF471: its messages span the row
    ...(compact
      ? { className: styles['cellInput'], ...(host !== undefined ? { supportHost: host } : {}) }
      : {}),
    ...(derived ? { readOnly: true } : {}),
    adjust,
    // DF117/DF449: a refused text stays as "Not applied"; back to the stored value ends the refusal
    ...(ctx.refused?.key === key ? { pending: ctx.refused.source } : {}),
    onRevert: ctx.revert,
    onInvalidChange: setOwnError,
  }
  return optional ? (
    <QuantityInput
      {...common}
      optional
      placeholder={t.noneZero}
      onCommit={(v, gesture) => commit(v?.source ?? '0', gesture)}
    />
  ) : (
    <QuantityInput {...common} onCommit={(v, gesture) => commit(v.source, gesture)} />
  )
}

function ItemFields({ ctx }: { ctx: ItemEditContext }): React.JSX.Element | null {
  const item = ctx.dto
  const centre = (
    <div className={styles['pair']}>
      <ItemQuantity
        ctx={ctx}
        path={['center', 0]}
        stepKind="xy"
        label={t.centerX}
        icon="positionX"
      />
      <ItemQuantity
        ctx={ctx}
        path={['center', 1]}
        stepKind="xy"
        label={t.centerY}
        icon="positionY"
      />
    </div>
  )
  switch (item.kind) {
    case 'rectangle':
      return (
        <>
          {centre}
          <ItemQuantity ctx={ctx} path={['length']} stepKind="xy" label={t.length} icon="length" />
          <ItemQuantity ctx={ctx} path={['width']} stepKind="xy" label={t.width} icon="width" />
          <ItemQuantity
            ctx={ctx}
            path={['cornerRadius']}
            stepKind="small"
            label={t.cornerRadius}
            icon="corner"
            derived={item.round === true}
          />
          {/* DF458: the corners' smoothing (shape-curves.md § 2) */}
          <SmoothingField ctx={ctx} path={['cornerSmooth']} label={t.cornerSmooth} />
          <RoundField checked={item.round === true} onChange={(round) => ctx.send({ round })} />
          <ItemQuantity
            ctx={ctx}
            path={['rotation']}
            stepKind="rotation"
            label={t.rotation}
            icon="rotation"
            optional
          />
        </>
      )
    case 'circle':
      return (
        <>
          {centre}
          <ItemQuantity
            ctx={ctx}
            path={['diameter']}
            stepKind="xy"
            label={t.diameter}
            icon="diameter"
          />
        </>
      )
    case 'obround':
      return (
        <>
          {centre}
          <ItemQuantity ctx={ctx} path={['length']} stepKind="xy" label={t.length} icon="length" />
          <ItemQuantity ctx={ctx} path={['width']} stepKind="xy" label={t.width} icon="width" />
          <ItemQuantity
            ctx={ctx}
            path={['rotation']}
            stepKind="rotation"
            label={t.rotation}
            icon="rotation"
            optional
          />
        </>
      )
    case 'polygon':
      return (
        <>
          {centre}
          <ItemQuantity ctx={ctx} path={['sides']} stepKind="count" label={t.sides} />
          <ItemQuantity
            ctx={ctx}
            path={['diameter']}
            stepKind="xy"
            label={t.diameter}
            icon="diameter"
          />
          <Field label={t.across} kind="toggle" info={t.tips.across}>
            <SegmentedControl
              label={t.across}
              size="sm"
              options={[
                { value: 'corners', label: t.acrossCorners },
                { value: 'flats', label: t.acrossFlats },
              ]}
              value={item.across ?? 'corners'}
              onValueChange={(across) => ctx.send({ across })}
            />
          </Field>
          <ItemQuantity
            ctx={ctx}
            path={['cornerRadius']}
            stepKind="small"
            label={t.cornerRadius}
            icon="corner"
            optional
          />
          <SmoothingField ctx={ctx} path={['cornerSmooth']} label={t.cornerSmooth} />
          <ItemQuantity
            ctx={ctx}
            path={['rotation']}
            stepKind="rotation"
            label={t.rotation}
            icon="rotation"
            optional
          />
        </>
      )
    case 'path':
      // the Start row and the segment rows (SegmentList, DF320)
      return null
    case 'offset': {
      // the source is fixed once added (pick another by removing the item and "Add item" →
      // "Offset…", U3); the core changes it by replacing the item list (design.shape.update)
      const source = ctx.part.dto.shapes?.find((s) => s.id === item.shapeId)
      return (
        <>
          <Field label={t.offsetSource} readOnly info={t.tips.offsetSource}>
            <FieldInput face="text" readOnly value={source?.name ?? item.shapeId} />
          </Field>
          <ItemQuantity
            ctx={ctx}
            path={['distance']}
            stepKind="small"
            label={t.distance}
            icon="offsetDistance"
          />
          <Field label={t.direction} kind="toggle" info={t.tips.direction}>
            <SegmentedControl
              label={t.direction}
              size="sm"
              options={[
                { value: 'outward', label: t.outward },
                { value: 'inward', label: t.inward },
              ]}
              value={item.direction}
              onValueChange={(direction) => ctx.send({ direction })}
            />
          </Field>
        </>
      )
    }
  }
}

/**
 * "Import report" while the window is open and the last import made this shape (ui.md#import-report,
 * "Later access"); reports are not persisted.
 */
function LastImportButton({
  part,
  shapeId,
}: {
  part: DesignPart
  shapeId: string
}): React.JSX.Element | null {
  const last = useUi((s) => s.lastImport)
  const port = useRegion2d()
  const [open, setOpen] = useState(false)
  if (last === null || !last.shapeIds.includes(shapeId)) return null
  const shapes = last.shapeIds.flatMap((id) => part.dto.shapes?.filter((s) => s.id === id) ?? [])
  const loops = shapes.flatMap((s) => shapeLoops(port, s))
  return (
    <>
      <IconButton
        label={shapeMessages.importReport.reopen}
        icon={<Icon name="report" />}
        onClick={() => setOpen(true)}
      />
      {open ? (
        <ImportReportDialog
          open
          onOpenChange={setOpen}
          units={part.units}
          step={{
            kind: 'report',
            report: last.report,
            shapes: shapes.map((s) => s.name),
            ...(loops.length > 0
              ? { preview: { loops, bounds: chainBounds(loops.flatMap((l) => l.elements)) } }
              : {}),
          }}
          onEdit={() => setOpen(false)}
        />
      ) : null}
    </>
  )
}
