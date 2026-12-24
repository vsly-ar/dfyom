// The Shapes dialog's body (task U1; the navigator's "Shapes" group until D45) and the Shape Editor
// window's list: one row per named shape as `design.shape.list` gives it (since DF451 its preview
// drawing in a small tile, `ShapePreview`; name over the read-out "Path · 250 × 178"; the "Used
// by n" chip, whose tooltip names the operations; the failed marker when it does not resolve), in
// a recessed well that scrolls inside the dialog. Shapes have no order. "Add shape" offers the
// primitives and a path; "Import drawing…" is a button beside it (DF49; task U2: the file dialog,
// the options step of the import dialog, `design.shape.import`, then its report; "Edit shape"
// opens the first created shape). With no shapes the empty state (title, its (i); DF453) comes
// first and the two buttons follow it. `useSvgImport` also serves the operation shape picker and the Shape
// Editor (DF49). Adding or choosing a shape opens it in the Shape Editor window (DF94,
// `useOpenShape`) and closes the dialog (`onChosen`). Row actions are a context menu (DF70, ui.md
// decision 27): right-click, Shift+F10 / the Menu key on a row open "Actions for Shape 1" with
// "Offset…" (U3: a dialog for distance and direction, then a new shape with one offset item of the
// row's shape, opened in the Shape Editor; disabled with the reason for an open path or a shape
// that does not resolve) and Remove, disabled with the reason while an operation uses the shape
// (the reason is also the row's description). `Delete` (or `Backspace`) on a row removes an unused
// shape, and focus goes to the next row (else the previous one, else "Add shape"); ↑/↓, Home and
// End move between rows (DF454). Doc: docs/conventions/ui.md#navigator-and-add,
// docs/conventions/ui.md#shape-previews-df450, docs/conventions/ui.md#import-svg-where-it-is-looked-for-df49,
// docs/conventions/ui.md#design-sidebar-and-setup-dialogs-v04-d45, docs/modes/design-v0.3.md#what-a-shape-is
import { isIncompletePath } from '../../../../core/design/shape-items'
import { useId, useRef, useState } from 'react'
import type { ShapeDTO, ShapeItemKind } from '../../../../core/design/shape.dto'
import { chainBounds } from '../../../../core/geometry/2d/model'
import type { DxfLayerRow } from '../../../../core/design/dxf-layers'
import type { DxfImportReport } from '../../../../core/import/dxf'
import type { SvgImportReport, SvgSplit } from '../../../../core/import/svg'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { shapeMessages } from '../../messages/shape'
import { useRegion2d, useShell } from '../../shell/ShellContext'
import { useOpenShape } from './useOpenShape'
import { keepLastImport } from './useShapeEditorLink'
import {
  Button,
  ContextMenu,
  EmptyState,
  Icon,
  IconButton,
  isContextMenuKey,
  Menu,
  newGestureId,
  openContextMenu,
  Tooltip,
  TruncatedText,
  type MenuEntry,
} from '../../ui'
import styles from './Design.module.css'
import type { LayerCall } from './DxfLayerTable'
import {
  ImportReportDialog,
  isDxfPath,
  type ImportOptions,
  type ImportReportStep,
} from './ImportReportDialog'
import { OffsetDialog } from './OffsetDialog'
import { itemName, type DesignPart } from './model'
import { newItemArgs, type DrawnItemKind } from './shape-model'
import { ShapeKindIcon } from './ShapeKindIcon'
import css from './ShapeList.module.css'
import { shapeLoops, ShapePreview } from './ShapePreview'
import { useCommand, useDesignSelection } from './useDesign'
import { useShapeList, type ShapeRow } from './useShapes'

const m = shapeMessages.navigator
const nav = designMessages.navigator
const NO_SHAPES: readonly ShapeDTO[] = []
export const SHAPE_KINDS: readonly DrawnItemKind[] = [
  'rectangle',
  'circle',
  'obround',
  'polygon',
  'path',
]

/** The "Add shape" entries: the kinds ("Import drawing…" is a button of its own since DF49). */
export function addShapeEntries(onAdd: (kind: DrawnItemKind) => void): MenuEntry[] {
  return SHAPE_KINDS.map((k) => ({
    label: m.addKind(k),
    icon: <ShapeKindIcon kind={k} />,
    onSelect: () => onAdd(k),
  }))
}

/** The import dialog's state: closed, or a step with the chosen file. */
type ImportState =
  | { readonly kind: 'closed' }
  | { readonly kind: 'options'; readonly path: string }
  | { readonly kind: 'refused'; readonly error: AppErrorData }
  | {
      readonly kind: 'report'
      readonly shapeIds: readonly string[]
      readonly report: SvgImportReport | DxfImportReport
      readonly note?: string
      /** IM3: the gesture later commands join (a DXF's "Add operations"). */
      readonly gesture: string
      readonly layers?: readonly DxfLayerRow[]
      readonly added?: boolean
      /** IM4: the new parts by id (names). */
      readonly parts?: Readonly<Record<string, string>>
      readonly partsHint?: 'layer' | 'outline'
    }

/** What an entry point adds to the import flow (DF49). */
export interface SvgImportHooks {
  /** The options step's first choice of "Shapes" for an SVG (default: one per element). */
  readonly split?: SvgSplit
  /** "Edit shape" chose a created shape (the Shapes dialog closes). */
  readonly onChosen?: () => void
  /**
   * The import landed: further commands sent with `gesture` join its undo step (a compound
   * gesture). Returns the report's note, if any.
   */
  readonly onImported?: (
    shapeIds: readonly string[],
    gesture: string,
  ) => Promise<string | undefined>
}

/**
 * The SVG import flow (task U2): file dialog → options → `design.shape.import` → report. Names
 * and the preview come from the part's shapes once the import has landed.
 */
export function useSvgImport(
  part: DesignPart,
  { split: firstSplit, onChosen, onImported }: SvgImportHooks = {},
): {
  start: () => void
  /** IM9: File › Import… or a drop already chose the file: the options step. */
  startWith: (path: string) => void
  dialog: React.JSX.Element | null
} {
  const { bridge, ui } = useShell()
  const call = useCommand()
  const port = useRegion2d()
  const openShape = useOpenShape()
  const [state, setState] = useState<ImportState>({ kind: 'closed' })
  const close = () => setState({ kind: 'closed' })

  const start = () =>
    void (async () => {
      const path = await bridge.files.chooseSvg()
      if (path !== null) setState({ kind: 'options', path })
    })()
  const run = async (path: string, options: ImportOptions) => {
    const { unit, split, fitPolylines, keepCurves, face, seenFrom, place, parts } = options
    const gesture = newGestureId()
    const r = await call(
      'design.shape.import',
      {
        partId: part.dto.id,
        path,
        unit,
        split,
        ...(fitPolylines === undefined ? {} : { fitPolylines }),
        ...(keepCurves === undefined ? {} : { keepCurves }),
        // IM4: defaults are left out (the stored options stay short)
        ...(face === undefined || face === 'stock.top' ? {} : { face }),
        ...(seenFrom === undefined || seenFrom === 'top' ? {} : { seenFrom }),
        ...(place === undefined || place === 'center' ? {} : { place }),
        ...(parts === undefined || parts === 'one' ? {} : { parts }),
      },
      // a DXF's "Add operations" (IM3) joins the import's undo step too
      onImported === undefined && !isDxfPath(path) ? undefined : { gesture },
    )
    if (!r.ok) return setState({ kind: 'refused', error: r.error })
    const {
      shapeIds,
      report,
      layers,
      parts: newParts,
      partsHint,
    } = r.value as {
      shapeIds: string[]
      report: SvgImportReport | DxfImportReport
      layers?: DxfLayerRow[]
      parts?: { partId: string; name: string }[]
      partsHint?: 'layer' | 'outline'
    }
    keepLastImport(bridge, ui, { shapeIds, report })
    const note = onImported === undefined ? undefined : await onImported(shapeIds, gesture)
    setState({
      kind: 'report',
      shapeIds,
      report,
      gesture,
      ...(note === undefined ? {} : { note }),
      ...(layers === undefined ? {} : { layers }),
      ...(newParts === undefined
        ? {}
        : { parts: Object.fromEntries(newParts.map((p) => [p.partId, p.name])) }),
      ...(partsHint === undefined ? {} : { partsHint }),
    })
  }
  /** IM3: the checked layers' operations, sent in the import's gesture (one undo step). */
  const addOperations = async (calls: readonly LayerCall[]) => {
    if (state.kind !== 'report') return
    let n = 0
    for (const c of calls) {
      const r = await call(
        c.command,
        { partId: c.partId ?? part.dto.id, ...c.args },
        { gesture: state.gesture },
      )
      if (!r.ok) return setState({ kind: 'refused', error: r.error })
      n++
    }
    setState({ ...state, added: true, note: shapeMessages.importReport.added(n) })
  }

  let step: ImportReportStep | undefined
  if (state.kind === 'refused') step = state
  else if (state.kind === 'options')
    step = { ...state, ...(firstSplit === undefined ? {} : { split: firstSplit }) }
  else if (state.kind === 'report') {
    const shapes = state.shapeIds.map((id) => part.dto.shapes?.find((s) => s.id === id))
    const loops = shapes.flatMap((s) => (s === undefined ? [] : shapeLoops(port, s)))
    step = {
      kind: 'report',
      report: state.report,
      shapes: shapes.map((s, i) => s?.name ?? state.shapeIds[i]!),
      ...(state.note === undefined ? {} : { note: state.note }),
      ...(state.layers === undefined ? {} : { layers: state.layers }),
      ...(state.added === true ? { added: true } : {}),
      ...(state.parts === undefined ? {} : { parts: state.parts }),
      ...(state.partsHint === undefined ? {} : { partsHint: state.partsHint }),
      ...(loops.length > 0
        ? { preview: { loops, bounds: chainBounds(loops.flatMap((l) => l.elements)) } }
        : {}),
    }
  }
  const dialog =
    step === undefined ? null : (
      <ImportReportDialog
        open
        onOpenChange={(o) => {
          if (!o) close()
        }}
        step={step}
        units={part.units}
        onImport={(options) => {
          if (state.kind === 'options') void run(state.path, options)
        }}
        onAddOperations={(calls) => void addOperations(calls)}
        onEdit={() => {
          const first = state.kind === 'report' ? state.shapeIds[0] : undefined
          close()
          if (first === undefined) return
          openShape(part.dto.id, first)
          onChosen?.()
        }}
      />
    )
  return { start, startWith: (path) => setState({ kind: 'options', path }), dialog }
}

export function ShapeList({
  part,
  onRemoved,
  onChosen,
  layout = 'dialog',
}: {
  part: DesignPart
  onRemoved: (name: string) => void
  /** A shape was chosen or added and is selected: the dialog closes so its editor shows. */
  onChosen: () => void
  /** `dialog`: the rows in a scrolling well; `panel`: the Shape Editor window's column (DF451). */
  layout?: 'dialog' | 'panel'
}): React.JSX.Element {
  const call = useCommand()
  const openShape = useOpenShape()
  const [selected, select] = useDesignSelection()
  const rows = useShapeList(part)
  const svg = useSvgImport(part, { onChosen })
  const opName = (id: string) => itemName(part.dto, id)
  const rowButtons = useRef(new Map<string, HTMLButtonElement>())
  const addButton = useRef<HTMLButtonElement>(null)
  const hintId = useId()
  // the row whose "Offset…" dialog is open
  const [offsetOf, setOffsetOf] = useState<string | null>(null)

  const add = async (kind: DrawnItemKind) => {
    const r = await call('design.shape.add', {
      partId: part.dto.id,
      items: [newItemArgs(kind, part.units)],
    })
    if (!r.ok) return
    const id = (r.value as { shapeId: string }).shapeId
    openShape(part.dto.id, id)
    onChosen()
  }
  const remove = async (id: string, name: string) => {
    // the row focus lands on once this one is gone
    const ids = rows.map((r) => r.id)
    const at = ids.indexOf(id)
    const next = ids[at + 1] ?? ids[at - 1]
    const r = await call('design.shape.remove', { partId: part.dto.id, shapeId: id })
    if (!r.ok) return
    if (selected === id) select(null)
    onRemoved(name)
    const target = next === undefined ? addButton.current : rowButtons.current.get(next)
    target?.focus()
  }

  const empty = !(part.dto.shapes ?? []).some((s) => s.owner === undefined)
  const drawsNothingYet = (id: string) =>
    (part.dto.shapes?.find((s) => s.id === id)?.items ?? []).every(isIncompletePath)
  /** A row's item kind (one item) and read-out "Path · 250 × 178" (DF48). */
  const rowLook = (row: ShapeRow): { single?: ShapeItemKind; readout: string } => {
    const items = part.dto.shapes?.find((s) => s.id === row.id)?.items ?? []
    const single = items.length === 1 ? items[0]?.kind : undefined
    const kind =
      row.kind === undefined && items.length > 0 && items.every(isIncompletePath)
        ? m.emptyPath
        : single === 'path' && row.kind === 'path'
          ? m.openPath
          : single !== undefined
            ? shapeMessages.kinds[single]
            : m.items(items.length || row.items)
    const b = row.bounds
    const size = b === undefined ? undefined : ([b.max[0] - b.min[0], b.max[1] - b.min[1]] as const)
    return {
      ...(single === undefined ? {} : { single }),
      readout: m.readout(kind, size, part.units),
    }
  }
  // with no shapes the empty state comes first and its actions follow it (DF49, DF453); else the
  // actions head the list. DF497 (UX report B21): the Shape Editor window's column is a panel, so
  // its actions are the inspector's: a titled header with icon buttons, as the Items group's "+",
  // above the rows or the empty state
  const panel = layout === 'panel'
  const actions = panel ? (
    <div className={css['panelHead']}>
      <h3 className={css['panelTitle']}>{m.title}</h3>
      <Menu label={m.add} items={addShapeEntries((k) => void add(k))}>
        <IconButton ref={addButton} label={m.add} icon={<Icon name="add" />} />
      </Menu>
      <IconButton label={m.importSvg} icon={<Icon name="shape-import" />} onClick={svg.start} />
    </div>
  ) : (
    <div className={css['actions']}>
      <Menu label={m.add} items={addShapeEntries((k) => void add(k))}>
        <Button ref={addButton} size="sm" icon={<Icon name="add" />}>
          {m.add}
        </Button>
      </Menu>
      <Button size="sm" icon={<Icon name="shape-import" />} onClick={svg.start}>
        {m.importSvg}
      </Button>
    </div>
  )
  /** DF454: ↑/↓, Home and End move between the rows (each row stays a Tab stop too). */
  const moveFocus = (e: React.KeyboardEvent, id: string): boolean => {
    const ids = rows.map((r) => r.id)
    const at = ids.indexOf(id)
    const to =
      e.key === 'ArrowDown'
        ? ids[at + 1]
        : e.key === 'ArrowUp'
          ? ids[at - 1]
          : e.key === 'Home'
            ? ids[0]
            : e.key === 'End'
              ? ids.at(-1)
              : undefined
    if (to === undefined) return e.key === 'ArrowDown' || e.key === 'ArrowUp'
    rowButtons.current.get(to)?.focus()
    return true
  }
  const all = part.dto.shapes ?? NO_SHAPES

  return (
    <div className={css['root']} data-layout={layout} data-empty={empty ? '' : undefined}>
      {/* the actions keep their place in the tree, so "Add shape" keeps focus across the switch */}
      {panel ? actions : null}
      {empty ? (
        <EmptyState
          className={css['empty']}
          icon={<Icon name="shapes" />}
          title={m.emptyTitle}
          description={m.emptyInfo}
          headingLevel={3}
        />
      ) : null}
      {panel ? null : actions}
      {empty ? null : (
        <ul className={css['list']} aria-label={m.listLabel}>
          {rows.map((listed, index) => {
            const row = { ...listed, ...rowLook(listed) }
            const used = row.usedBy.length > 0
            // DF320: a shape whose paths have no outline yet is empty, not failed
            const failed = row.kind === undefined && !drawsNothingYet(row.id)
            const reason = used ? m.referenced(row.usedBy.map(opName)) : undefined
            const reasonId = `${row.id}-reason`
            const menu: MenuEntry[] = [
              {
                label: m.offset,
                icon: <Icon name="kind-offset" />,
                description: m.offsetDescription,
                disabledReason: failed
                  ? m.offsetFailed
                  : row.kind === undefined
                    ? m.offsetEmpty
                    : row.kind === 'path'
                      ? m.offsetOpen
                      : undefined,
                onSelect: () => setOffsetOf(row.id),
              },
              'separator',
              {
                label: nav.removeItem,
                icon: <Icon name="delete" />,
                shortcut: 'Delete',
                danger: true,
                disabledReason: reason,
                onSelect: () => void remove(row.id, row.name),
              },
            ]
            return (
              <ContextMenu
                key={row.id}
                label={nav.actions(row.name)}
                items={menu}
                onCloseAutoFocus={(e) => {
                  e.preventDefault()
                  rowButtons.current.get(row.id)?.focus()
                }}
              >
                <li
                  className={css['row']}
                  style={{ '--row-index': index } as React.CSSProperties}
                  data-row-menu=""
                  data-selected={selected === row.id ? '' : undefined}
                >
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) rowButtons.current.set(row.id, el)
                      else rowButtons.current.delete(row.id)
                    }}
                    className={css['select']}
                    aria-pressed={selected === row.id}
                    aria-keyshortcuts="Shift+F10 Delete"
                    aria-describedby={reason ? `${hintId} ${reasonId}` : hintId}
                    onKeyDown={(e) => {
                      // Shift+F10 / the Menu key: the row's menu, at the row (DF70)
                      if (isContextMenuKey(e)) {
                        const el = e.currentTarget.closest('[data-row-menu]')
                        if (el === null) return
                        e.preventDefault()
                        return openContextMenu(el)
                      }
                      if (moveFocus(e, row.id)) return e.preventDefault()
                      if (e.key !== 'Delete' && e.key !== 'Backspace') return
                      e.preventDefault()
                      if (!used) void remove(row.id, row.name)
                    }}
                    onClick={() => {
                      // a project window opens (or focuses) the Shape Editor window (DF94)
                      if (selected !== row.id) openShape(part.dto.id, row.id)
                      onChosen()
                    }}
                  >
                    {/* the drawing and a read-out tell shapes apart (DF48, DF451) */}
                    <span className={css['tile']}>
                      <ShapePreview shapeId={row.id} shapes={all} size="row" />
                    </span>
                    <span className={css['text']}>
                      <TruncatedText className={css['name']}>{row.name}</TruncatedText>
                      <span className={css['readout']}>
                        <span className={styles['srOnly']}>{', '}</span>
                        {row.readout}
                      </span>
                    </span>
                    {used || failed ? (
                      <span className={css['status']}>
                        {used ? (
                          <Tooltip content={reason}>
                            <span className={css['use']}>{m.usedBy(row.usedBy.length)}</span>
                          </Tooltip>
                        ) : null}
                        {failed ? (
                          <Tooltip content={m.failed} side="top">
                            <span className={css['failed']}>
                              <Icon name="error" />
                              <span className={styles['srOnly']}>{m.failed}</span>
                            </span>
                          </Tooltip>
                        ) : null}
                      </span>
                    ) : null}
                  </button>
                  {/* why Remove is refused: the chip's tooltip, the menu and the row's description */}
                  {reason ? (
                    <span id={reasonId} className={styles['srOnly']}>
                      {reason}
                    </span>
                  ) : null}
                </li>
              </ContextMenu>
            )
          })}
        </ul>
      )}
      {empty ? null : (
        <p id={hintId} className={styles['srOnly']}>
          {nav.rowMenuHint}
        </p>
      )}
      {svg.dialog}
      <OffsetDialog
        part={part}
        open={offsetOf !== null}
        onOpenChange={(o) => {
          if (o) return
          const from = offsetOf
          setOffsetOf(null)
          // back to the row the menu came from (a created shape has opened in its editor)
          if (from !== null) rowButtons.current.get(from)?.focus()
        }}
        {...(offsetOf === null ? {} : { source: offsetOf })}
        onSubmit={async (item) => {
          const source = part.dto.shapes?.find((s) => s.id === item.shapeId)
          const r = await call('design.shape.add', {
            partId: part.dto.id,
            name: shapeMessages.offset.name(source?.name ?? item.shapeId),
            items: [item],
          })
          if (!r.ok) return r.error
          openShape(part.dto.id, (r.value as { shapeId: string }).shapeId)
          onChosen()
          return undefined
        }}
      />
    </div>
  )
}
