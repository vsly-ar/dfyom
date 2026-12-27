// The design navigator's operation list (task 3.6; v0.4 task U1): units in design order – plain
// operation rows and feature rows (`FeatureRow`: chevron, feature icon, name, read-out, rolled-up
// badge, failed marker). A hole's owned operations nest one indent step in; a Clones row nests
// its Source (the nested operations or source feature, editable as before) and its Clones (one
// row per instance number from 2, skipped ones muted). Feature rows are collapsed by default (per
// window, ui store `expandedFeatures`). Plain rows and feature rows reorder by dragging their grip
// (D45) and by Alt+↑/↓, over whole neighbouring spans, and remove (row menu, Delete) with an undo
// toast; a refused move says why under the list and every move is announced. Rows show names,
// never ids (the name ellipsizes in the row's width; DF25 re-report). The grip sits before the
// row icon (DF24). Owned and nested rows have no move or remove (Alt+↑/↓ there moves the outer
// feature). ↑/↓ walk the visible rows, → expands or enters, ← collapses or goes to the parent row.
// Every row with an applicable action has the row menu (DF16: Chamfer, Make Clones…, Remove):
// right-click, Shift+F10 / the Menu key; rows have no action buttons (DF70, ui.md decision 27), so
// badges and markers never move on hover, and such rows are described by the list's hint.
// DF135: top-level rows multi-select – Cmd/Ctrl-click toggles, Shift-click and Shift+↑/↓ select a
// range from the anchor, Escape clears; a selected row's menu (and Delete) act on all of them
// (MultiSelection.tsx, ui.md#multi-select-in-the-design-navigator-df135). DF658: Home and End go
// to the first and last row; after Delete the next row (else the previous, else Add) has focus.
// DF1197: with operations on more than one side the rows are grouped by side, each group under a
// header that folds it; a move stays in its side.
// Doc: docs/conventions/ui.md#operations-by-side-df1197, #feature-rows-and-add, #clones-in-the-navigator,
// #reordering-lists-d45, #panels-and-inspectors, #confirmations, row menu in #feature-rows-and-add;
// docs/modes/design.md#ordering-and-composition
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { isDisabled, type DisabledState } from '../../../../core/design/disabled'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { OperationDTO, PartDTO } from '../../../../core/design/part.dto'
import { cutChangedUnits, cutMarkOf, recutUnits } from '../../../../core/design/already-cut'
import type { UnitSystem } from '../../../../core/project/document'
import type { DfmWarning } from '../../../../core/geometry/model'
import { designMessages } from '../../messages/design'
import { useRegion2d, useUi } from '../../shell/ShellContext'
import {
  Button,
  ContextMenu,
  DragGrip,
  Icon,
  isContextMenuKey,
  openContextMenu,
  ReorderStatus,
  Tooltip,
  TruncatedText,
  useChevronPress,
  useReorder,
  type ChevronPress,
  type MenuEntry,
  type Reorder,
} from '../../ui'
import styles from './Design.module.css'
import { focusRowSoon, ROW_ID_ATTR } from './focus-new-item'
import {
  cloneInstances,
  disclosuresOf,
  featureReadout,
  featureRemoveBlocked,
  instancesKey,
  operationUnits,
  moveRefusal,
  countsAsWarning,
  rolledUpCount,
  roleLabel,
  unitDropIndex,
  unitDropRefusal,
  type CloneInstanceRow,
  type FeatureUnit,
  type OperationUnit,
} from './feature-view'
import { axisNames, disabledOf, surfaceDirection, type DesignPart } from './model'
import { useCommand } from './useDesign'
import { chamferMessages } from '../../messages/chamfer'
import { useRowActions } from './row-actions'
import { useBulkActions, useDesignMulti } from './MultiSelection'
import { inOrder, rangeOf, toggled } from './multi-select'
import { useSkipToggle } from './ClonesInspector'
import { instanceId } from './clones-view'
import {
  clonesItems,
  clonesSourceIcon,
  featureIcon,
  partOperationIconProps,
} from './operation-icon'
import { edgeRows } from './edge-break-view'
import { sideGroups, type PartSide } from './sides'

export { featureIcon, operationIcon } from './operation-icon'

const m = designMessages
const f = m.features
const r = m.reorder
const c = f.clones

export { instancesKey } from './feature-view'

/** A row of the visible list: what ↑/↓ walk and what → / ← act on. */
interface VisibleRow {
  readonly id: string
  /** The outermost unit (what Alt+↑/↓ moves). */
  readonly unit: string
  /** The row ← goes to. */
  readonly parent?: string | undefined
  /** The disclosure this row opens and closes (a feature id, or a Clones instance group). */
  readonly expands?: string | undefined
}

/** The navigator's Add trigger (it names Cmd/Ctrl+Shift+A), where focus goes from an emptied list. */
const ADD_TRIGGER = 'button[aria-keyshortcuts$="+Shift+A"]'

/** The visible rows of a unit, depth first. */
function visibleRows(
  unit: OperationUnit,
  expanded: ReadonlySet<string>,
  instancesOf: (featureId: string) => readonly number[],
  outer: string = unit.id,
  parent?: string,
): VisibleRow[] {
  if (unit.kind === 'operation') return [{ id: unit.id, unit: outer, parent }]
  const instanceNumbers = unit.feature.kind === 'clones' ? instancesOf(unit.id) : []
  const self: VisibleRow = { id: unit.id, unit: outer, parent, expands: unit.id }
  if (!expanded.has(unit.id)) return [self]
  if (unit.feature.kind !== 'clones')
    return [self, ...unit.ops.map((o) => ({ id: o.id, unit: outer, parent: unit.id }))]
  const group = instancesKey(unit.id)
  return [
    self,
    ...unit.nested.flatMap((n) => visibleRows(n, expanded, instancesOf, outer, unit.id)),
    { id: group, unit: outer, parent: unit.id, expands: group },
    ...(expanded.has(group)
      ? instanceNumbers.map((n) => ({ id: instanceId(unit.id, n), unit: outer, parent: group }))
      : []),
  ]
}

/** What the rows share. */
interface ListContext {
  readonly part: DesignPart
  readonly warnings: readonly DfmWarning[]
  readonly failedAt: string | undefined
  readonly selected: string | null
  /** Whether row `id` is selected: the single selection or in the multi-selection (DF135). */
  isSelected(id: string): boolean
  readonly expanded: ReadonlySet<string>
  toggle(key: string): void
  /** DF999: a feature row's click toggles when its press began on the chevron. */
  readonly chevron: ChevronPress
  /** A row click: alone, or with Cmd/Ctrl (toggle) or Shift (range) on a top-level row (DF135). */
  click(e: MouseEvent, id: string): void
  key(e: KeyboardEvent, rowId: string): void
  rowRef(id: string): (el: HTMLButtonElement | null) => void
  /** Focus row `id`'s button. */
  focus(id: string): void
  /** Skip or restore a clone instance (v0.4 task U3). */
  toggleSkip(feature: FeatureDTO, n: number): void
  /** The row menu of an owned or nested row (no Remove; DF16). */
  rowMenu(id: string): MenuEntry[]
  /** The id of the list's row menu hint ("Right-click or Shift+F10 for actions."; DF70). */
  readonly hintId: string
  /**
   * A split piece (split parts 4a): rows select only; no grip, row menu, Delete, Alt+↑/↓ or Skip
   * (the core refuses them with `derivedPart`; the source is edited).
   */
  readonly readOnly: boolean
  /** What is off in the part (DF106): those rows are muted with an "Off" marker. */
  readonly off: DisabledState
}

export function OperationList({
  part,
  warnings,
  failedAt,
  selected,
  select,
  onRemoved,
}: {
  part: DesignPart
  warnings: readonly DfmWarning[]
  /** The operation an evaluation failure names. */
  failedAt: string | undefined
  selected: string | null
  select: (id: string | null) => void
  onRemoved: (message: string) => void
}): React.JSX.Element {
  const call = useCommand()
  const toggleSkip = useSkipToggle(part)
  const expanded = useUi((s) => s.expandedFeatures)
  const setExpanded = useUi((s) => s.setFeatureExpanded)
  const port = useRegion2d()
  const rows = useRef(new Map<string, HTMLButtonElement>())
  const units = operationUnits(part)
  const partId = part.dto.id
  const hintId = useId()
  const readOnly = part.dto.derivedFrom !== undefined
  const multi = useDesignMulti(part)
  const selectMany = useUi((s) => s.selectDesignMany)
  const rowSelection = useUi((s) => s.rowSelection)

  // a selected owned or nested operation (viewport click, breadcrumb, undo) shows inside its open
  // feature(s), every level of a nested Clones (DF40)
  const openFor = disclosuresOf(units, selected).join(' ')
  useEffect(() => {
    for (const id of openFor.split(' ')) if (id.length > 0) setExpanded(id, true)
  }, [openFor, setExpanded])

  // DF1197: the rows by side; one unnamed group while all are on one side
  const foldedSides = useUi((s) => s.foldedSides)
  const setSideFolded = useUi((s) => s.setSideFolded)
  const sided = sideGroups(part, units)
  const groups: readonly ListGroup[] = (sided ?? [{ side: undefined, units }]).map((g) => {
    const key = `${partId}/${g.side?.key ?? ''}`
    return { ...g, key, open: g.side === undefined || !foldedSides.has(key) }
  })
  const groupOf = (unit: OperationUnit | undefined) =>
    unit === undefined ? undefined : groups.find((g) => g.units.includes(unit))
  // the selected row shows: a side opens when something in it gets selected
  const selectedKey = groups.find((g) =>
    g.units.some((u) => u.id === selected || disclosuresOf([u], selected).length > 0),
  )?.key
  useEffect(() => {
    if (selected !== null && selectedKey !== undefined) setSideFolded(selectedKey, false)
  }, [selected, selectedKey, setSideFolded])

  const rowsOf = (g: ListGroup) =>
    g.open
      ? g.units.flatMap((u) =>
          visibleRows(u, expanded, (id) => cloneInstances(part, id, port).map((x) => x.n)),
        )
      : []
  const visible = groups.flatMap(rowsOf)
  /** What ↑/↓ walk: the rows and, with sides, their headers (by the group's key). */
  const walk = groups.flatMap((g) => [
    ...(g.side === undefined ? [] : [g.key]),
    ...rowsOf(g).map((v) => v.id),
  ])
  const focusRow = (id: string) => rows.current.get(id)?.focus()

  const [refusal, setRefusal] = useState<string | undefined>(undefined)
  const chevron = useChevronPress()
  const [announcement, setAnnouncement] = useState('')
  const refused = useCallback((why: string) => {
    setRefusal(why)
    setAnnouncement(why)
  }, [])
  const bulk = useBulkActions(part, multi?.ids ?? [], refused)
  // DF236 follow-up: a refused mark or switch from a row menu shows here too
  const rowActions = useRowActions(part, refused)
  // DF135: every change of the multi-selection is announced ("3 items selected")
  // kept in design order, whatever side they are listed under
  const designOrder = units.map((u) => u.id)
  const selectRows = (ids: readonly string[], from: string) => {
    selectMany(inOrder(designOrder, ids), from)
    if (ids.length >= 2) setAnnouncement(m.navigator.multi.selected(ids.length))
  }
  const top = groups.flatMap((g) => (g.open ? g.units.map((u) => u.id) : []))
  /** With the rows of folded sides: they stay selected, a range goes over the shown ones only. */
  const listed = groups.flatMap((g) => g.units.map((u) => u.id))
  /** The multi-selection's start: its anchor, or the single selection if it is a top-level row. */
  const anchor = (fallback: string) =>
    multi?.anchor ?? (selected !== null && listed.includes(selected) ? selected : fallback)
  /** The current selection as top-level rows (for Cmd/Ctrl toggles and Cmd/Ctrl+Shift ranges). */
  const current = (): string[] =>
    multi !== null
      ? [...multi.ids]
      : selected !== null && listed.includes(selected)
        ? [selected]
        : []
  const unitName = (u: OperationUnit) => (u.kind === 'feature' ? u.feature.name : u.op.name)

  /**
   * Moves a unit to position `at` of its group (DF1197: next to the row there now, wherever the
   * other sides' rows lie between them); `keep` is the row that keeps focus. False: refused.
   */
  const moveTo = async (
    group: ListGroup,
    unit: OperationUnit,
    at: number,
    keep: string = unit.id,
  ) => {
    const toIndex = unitDropIndex(units, unit.id, units.indexOf(group.units[at]!))
    if (toIndex === undefined) return false
    const res =
      unit.kind === 'feature'
        ? await call('design.feature.move', { partId, featureId: unit.id, toIndex })
        : await call('design.operation.move', { partId, operationId: unit.id, toIndex })
    if (!res.ok) {
      const why = moveRefusal(part, res.error)
      setRefusal(why)
      setAnnouncement(why)
      return false
    }
    setRefusal(undefined)
    setAnnouncement(r.moved(unitName(unit), at + 1, group.units.length))
    focusRow(keep)
    return true
  }
  const dropRefusal = (group: ListGroup, from: number, to: number) => {
    const e = unitDropRefusal(part, units, group.units[from]!.id, units.indexOf(group.units[to]!))
    return e === undefined ? undefined : moveRefusal(part, e)
  }
  // each group's own drag list; what a drag over a refused spot says shows under the whole list
  const reorders = useRef(new Map<string, Reorder>())
  const [dragRefusal, setDragRefusal] = useState<string | undefined>(undefined)
  /** Alt+↑/↓: one step over the neighbouring unit of its side, gliding; a refusal shakes the row. */
  const move = async (unit: OperationUnit, by: -1 | 1, keep: string = unit.id) => {
    const group = groupOf(unit)
    if (group === undefined) return
    const from = group.units.indexOf(unit)
    const to = from + by
    if (to < 0 || to >= group.units.length) return
    const reorder = reorders.current.get(group.key)
    reorder?.glide(from, to)
    if (!(await moveTo(group, unit, to, keep))) reorder?.shake(from)
  }
  /** Removes a unit; true once removed. */
  const remove = async (unit: OperationUnit): Promise<boolean> => {
    if (unit.kind === 'feature') {
      const r = await call('design.feature.remove', { partId, featureId: unit.id })
      if (!r.ok) return false
      if (selected === unit.id || unit.ops.some((o) => o.id === selected)) select(null)
      onRemoved(withDropped(f.removed(unit.feature.name, unit.ops.length), r.value))
      return true
    }
    const r = await call('design.operation.remove', { partId, operationId: unit.id })
    if (!r.ok) return false
    if (selected === unit.id) select(null)
    onRemoved(withDropped(m.navigator.removed(unit.op.name), r.value))
    return true
  }
  /**
   * DF658 (QoL 2026-12-12 Q5): after Delete the focus goes to the next top-level row, else the
   * previous one, else the navigator's Add (it would drop to the body with the removed row).
   */
  const focusAfterRemove = (removed: readonly string[], from: Element) => {
    const at = top.findIndex((id) => removed.includes(id))
    const last = top.findLastIndex((id) => removed.includes(id))
    const after = top.slice(last + 1).find((id) => !removed.includes(id))
    const before = top.slice(0, Math.max(at, 0)).findLast((id) => !removed.includes(id))
    const nav = from.closest('nav, [role="navigation"]')
    focusRowSoon(after ?? before, [from], () =>
      nav === null ? null : nav.querySelector<HTMLElement>(ADD_TRIGGER),
    )
  }

  const onKey = (e: KeyboardEvent, rowId: string) => {
    const row = visible.find((v) => v.id === rowId)
    const unit = units.find((u) => u.id === row?.unit)
    if (row === undefined || unit === undefined) return
    // a piece's rows only select and walk (split parts 4a)
    if (readOnly && (e.altKey || e.key === 'Delete' || e.key === 'Backspace')) {
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) e.preventDefault()
      return
    }
    // DF135: Escape clears the selection (one row or several)
    if (e.key === 'Escape' && (selected !== null || multi !== null)) {
      e.preventDefault()
      return select(null)
    }
    // DF135: Shift+↑/↓ extends the selection from the anchor to the next top-level row
    if (!readOnly && e.shiftKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const next = top[top.indexOf(unit.id) + (e.key === 'ArrowUp' ? -1 : 1)]
      if (next === undefined) return
      const from = anchor(unit.id)
      selectRows(rangeOf(top, from, next), from)
      return focusRow(next)
    }
    // Shift+F10 / the Menu key: the row's menu, at the row (DF16)
    if (isContextMenuKey(e)) {
      const el = e.currentTarget.closest('[data-row-menu]')
      if (el === null) return
      e.preventDefault()
      return openContextMenu(el)
    }
    // Delete / Backspace on a top-level row: remove it, with the undo toast (DF70: the row menu's
    // Remove; refused silently while blocked, the reason shows under the row)
    if ((e.key === 'Delete' || e.key === 'Backspace') && row.id === unit.id) {
      e.preventDefault()
      const from = e.currentTarget
      // DF135: on a row of the multi-selection, Remove N items (one undo step)
      if (multi?.ids.includes(unit.id) === true) {
        const ids = [...multi.ids]
        return void bulk.remove().then((ok) => ok && focusAfterRemove(ids, from))
      }
      if (unit.kind === 'feature' && featureRemoveBlocked(part, unit.id) !== undefined) return
      return void remove(unit).then((ok) => ok && focusAfterRemove([unit.id], from))
    }
    // DF658: Home and End go to the first and last row
    if ((e.key === 'Home' || e.key === 'End') && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      const to = e.key === 'Home' ? visible[0] : visible.at(-1)
      if (to !== undefined) focusRow(to.id)
      return
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      const by = e.key === 'ArrowUp' ? -1 : 1
      if (e.altKey) return void move(unit, by, row.id)
      const next = walk[walk.indexOf(row.id) + by]
      if (next !== undefined) focusRow(next)
      return
    }
    if (e.altKey) return
    if (e.key === 'ArrowRight' && row.expands !== undefined) {
      e.preventDefault()
      if (!expanded.has(row.expands)) setExpanded(row.expands, true)
      else {
        const next = visible[visible.indexOf(row) + 1]
        if (next?.parent === row.id) focusRow(next.id)
      }
    } else if (e.key === 'ArrowLeft') {
      if (row.expands !== undefined && expanded.has(row.expands)) {
        e.preventDefault()
        setExpanded(row.expands, false)
      } else if (row.parent !== undefined) {
        e.preventDefault()
        focusRow(row.parent)
      }
    }
  }

  const ctx: ListContext = {
    part,
    off: disabledOf(part),
    warnings,
    failedAt,
    selected,
    isSelected: (id) => selected === id || multi?.ids.includes(id) === true,
    expanded,
    toggle: (key) => setExpanded(key, !expanded.has(key)),
    chevron,
    click: (e, id) => {
      const toggle = e.metaKey || e.ctrlKey
      // nested rows and a piece's rows select alone (ui.md § Multi-select)
      if (readOnly || !top.includes(id) || (!toggle && !e.shiftKey))
        return select(multi === null ? rowSelection('design', id) : id)
      if (e.shiftKey) {
        const from = anchor(id)
        const range = rangeOf(top, from, id)
        return selectRows(toggle ? inOrder(listed, [...current(), ...range]) : range, from)
      }
      selectRows(toggled(listed, current(), id), id)
    },
    key: onKey,
    focus: focusRow,
    rowRef: (id) => (el) => {
      if (el) {
        rows.current.set(id, el)
        // DF658: Duplicate and Delete find the row to focus by its id
        el.setAttribute(ROW_ID_ATTR, id)
      } else rows.current.delete(id)
    },
    toggleSkip,
    rowMenu: (id) => (readOnly ? [] : rowActions(id)),
    hintId,
    readOnly,
  }

  /** A side header's keys: ↑/↓ walk on, → opens, ← folds, Escape clears the selection. */
  const onHeaderKey = (e: KeyboardEvent, group: ListGroup) => {
    if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      const next = walk[walk.indexOf(group.key) + (e.key === 'ArrowUp' ? -1 : 1)]
      if (next !== undefined) focusRow(next)
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      setSideFolded(group.key, e.key === 'ArrowLeft')
    } else if (e.key === 'Escape' && (selected !== null || multi !== null)) {
      e.preventDefault()
      select(null)
    }
  }
  const row = (unit: OperationUnit, i: number, reorder: Reorder, count: number) => {
    const name = unitName(unit)
    const blocked = unit.kind === 'feature' ? featureRemoveBlocked(part, unit.id) : undefined
    const inMulti = multi?.ids.includes(unit.id) === true
    const actions: RowActions = readOnly
      ? { item: undefined, grip: undefined, menu: [] }
      : {
          item: reorder.itemProps(i),
          grip: count > 1 ? reorder.gripProps(i) : undefined,
          // DF135: a row of the multi-selection has the bulk menu
          menu: inMulti
            ? bulk.entries
            : rowActions(unit.id, { name, onRemove: () => void remove(unit), blocked }),
          ...(inMulti ? { label: m.navigator.multi.actions(multi!.ids.length) } : {}),
        }
    return unit.kind === 'operation' ? (
      <OperationRow key={unit.id} ctx={ctx} op={unit.op} actions={actions} />
    ) : (
      <FeatureRow key={unit.id} ctx={ctx} unit={unit} actions={actions} />
    )
  }
  return (
    <>
      {groups.map((g) => (
        <SideList
          key={g.key}
          group={g}
          readOnly={readOnly}
          headerRef={(el) => {
            if (el) rows.current.set(g.key, el)
            else rows.current.delete(g.key)
          }}
          onToggle={() => setSideFolded(g.key, g.open)}
          onHeaderKey={(e) => onHeaderKey(e, g)}
          refusal={(from, to) => dropRefusal(g, from, to)}
          onMove={(from, to) => moveTo(g, g.units[from]!, to)}
          onRefused={refused}
          onDragRefusal={setDragRefusal}
          handles={reorders}
          row={row}
        />
      ))}
      {readOnly ? null : (
        <p id={hintId} className={styles['srOnly']}>
          {m.navigator.rowMenuHint}
        </p>
      )}
      <ReorderStatus refusal={dragRefusal ?? refusal} announcement={announcement} />
    </>
  )
}

/** The rows of one side, or all of them while the part has one side (DF1197). */
interface ListGroup {
  readonly key: string
  readonly side: PartSide | undefined
  readonly units: readonly OperationUnit[]
  readonly open: boolean
}

/** One list that reorders in itself, under its side's header (chevron, name, count). */
function SideList({
  group,
  readOnly,
  headerRef,
  onToggle,
  onHeaderKey,
  refusal,
  onMove,
  onRefused,
  onDragRefusal,
  handles,
  row,
}: {
  group: ListGroup
  readOnly: boolean
  headerRef: (el: HTMLButtonElement | null) => void
  onToggle(): void
  onHeaderKey(e: KeyboardEvent): void
  refusal(from: number, to: number): string | undefined
  onMove(from: number, to: number): Promise<boolean>
  onRefused(why: string): void
  /** While a drag is over a refused spot: why; undefined again when it is not. */
  onDragRefusal(why: string | undefined): void
  /** The groups' drag lists by key, for Alt+↑/↓. */
  handles: React.RefObject<Map<string, Reorder>>
  row(unit: OperationUnit, i: number, reorder: Reorder, count: number): ReactNode
}): React.JSX.Element {
  const { key, side, units, open } = group
  const listId = useId()
  const reorder = useReorder({
    count: units.length,
    order: units.map((u) => u.id).join(' '),
    refusal,
    onMove,
    onRefused,
  })
  useLayoutEffect(() => {
    const map = handles.current
    map.set(key, reorder)
    return () => void map.delete(key)
  })
  const why = reorder.refusal
  useEffect(() => {
    if (why === undefined) return
    onDragRefusal(why)
    return () => onDragRefusal(undefined)
  }, [why, onDragRefusal])
  const { attachList } = reorder
  const list = (
    <ol
      id={listId}
      ref={attachList}
      hidden={!open}
      className={
        readOnly ? styles['ops'] : `${styles['ops']} ${styles['opsGrip']} ${reorder.listClass}`
      }
      aria-label={side === undefined ? m.navigator.listLabel : m.navigator.sideListLabel(side.name)}
      {...(readOnly ? {} : reorder.listProps)}
    >
      {units.map((u, i) => row(u, i, reorder, units.length))}
    </ol>
  )
  if (side === undefined) return list
  return (
    <div data-side={side.key}>
      <h3 className={styles['sideHeader']}>
        <button
          type="button"
          ref={headerRef}
          className={styles['sideToggle']}
          aria-label={m.navigator.sideHeader(side.name, units.length)}
          aria-expanded={open}
          aria-controls={listId}
          onClick={onToggle}
          onKeyDown={onHeaderKey}
        >
          <span className={styles['sideChevron']} data-open={open || undefined}>
            <Icon name="chevron-down" size="sm" />
          </span>
          <span className={styles['sideName']}>{side.name}</span>
          <span className={styles['sideCount']}>{units.length}</span>
        </button>
      </h3>
      {list}
    </div>
  )
}

interface RowActions {
  /** The row's reorder props (its `<li>`) and its grip's. */
  readonly item: ReturnType<Reorder['itemProps']> | undefined
  readonly grip: ReturnType<Reorder['gripProps']> | undefined
  /** The row menu (DF16): right-click, Shift+F10 / the Menu key; Remove last. */
  readonly menu: readonly MenuEntry[]
  /** The menu's label when not "Actions for <name>" (DF135: "Actions for 3 items"). */
  readonly label?: string
}

/**
 * The row button's keyboard props (DF70): its keys, with Shift+F10 when it has a menu and Delete
 * on top-level rows, and the list's hint (plus `reasonId`) as its description.
 */
function rowKeys(
  ctx: ListContext,
  keys: string,
  menu: readonly MenuEntry[],
  top: boolean,
  reasonId?: string,
): { 'aria-keyshortcuts': string; 'aria-describedby'?: string } {
  const moves = ctx.readOnly ? keys.replace(/Alt\+\S+ ?/g, '').trim() : keys
  const all = [
    moves,
    top && !ctx.readOnly ? 'Shift+ArrowUp Shift+ArrowDown' : '',
    menu.length > 0 ? 'Shift+F10' : '',
    top && !ctx.readOnly ? 'Delete' : '',
  ]
  const described = [menu.length > 0 ? ctx.hintId : '', reasonId ?? ''].filter((x) => x !== '')
  return {
    'aria-keyshortcuts': all.filter((x) => x !== '').join(' '),
    ...(described.length > 0 ? { 'aria-describedby': described.join(' ') } : {}),
  }
}

/**
 * A row's right-click menu (DF16) around its `.op` element, marked `data-row-menu` for the
 * Shift+F10 path; none without entries. Focus goes back to the row's button when it closes.
 */
function RowMenu({
  ctx,
  id,
  name,
  items,
  label,
  children,
}: {
  ctx: ListContext
  id: string
  name: string
  items: readonly MenuEntry[]
  label?: string | undefined
  children: React.JSX.Element
}): React.JSX.Element {
  if (items.length === 0) return children
  return (
    <ContextMenu
      label={label ?? m.navigator.actions(name)}
      items={items}
      onCloseAutoFocus={(e) => {
        e.preventDefault()
        ctx.focus(id)
      }}
    >
      {children}
    </ContextMenu>
  )
}

/** The grip before the row icon (DF24); a row of a one-row list keeps the empty slot. */
function RowGrip({ actions }: { actions: RowActions | undefined }): React.JSX.Element | null {
  if (actions === undefined) return null
  return actions.grip ? (
    <DragGrip title={r.grip} className={styles['rowGrip']} {...actions.grip} />
  ) : null
}

/** The "Off" marker of a disabled row (DF106); its tooltip says whether it follows another item. */
function OffMarker({ ctx, id }: { ctx: ListContext; id: string }): React.JSX.Element | null {
  // DF135: an already-cut row (cut-state.md#marking), muted with a check
  const cut =
    ctx.part.dto.alreadyCut?.includes(id) === true ? (
      <CutMarker part={ctx.part.dto} id={id} />
    ) : null
  if (!isDisabled(ctx.off, id)) return cut
  const title = ctx.off.dependants.has(id) ? m.navigator.offFollows : m.navigator.offTitle
  return (
    <>
      {cut}
      <Tooltip content={title} side="top">
        <span className={styles['opOff']}>
          {m.navigator.off}
          <span className={styles['srOnly']}>{`: ${title}`}</span>
        </span>
      </Tooltip>
    </>
  )
}

/** Day of an ISO time, as the user's locale writes it ("27 Nov 2026"). */
export function markDay(at: string): string {
  const d = new Date(at)
  return Number.isNaN(d.getTime())
    ? at
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * DF135: the "Cut" marker; a run's mark says when (C2) and warns once its geometry is edited
 * (`plan.cutChanged`, docs/modes/cut-state.md#editing-an-already-cut-operation).
 */
function CutMarker({ part, id }: { part: PartDTO; id: string }): React.JSX.Element {
  const mark = cutMarkOf(part, id)
  const run = mark?.by === 'run' && mark.at !== ''
  const changed = run && cutChangedUnits(part).has(id)
  const title = changed
    ? m.navigator.cutChangedTitle(markDay(mark.at), recutUnits(part).has(id))
    : run
      ? m.navigator.cutByRunTitle(markDay(mark.at))
      : m.navigator.cutTitle
  return (
    <Tooltip content={title} side="top">
      <span
        className={styles['opCut']}
        data-cut-marker={mark?.by ?? 'hand'}
        data-tone={changed ? 'warning' : undefined}
      >
        <Icon name={changed ? 'warning' : 'success'} />
        {changed ? m.navigator.cutChanged : m.navigator.cut}
        <span className={styles['srOnly']}>{`: ${title}`}</span>
      </span>
    </Tooltip>
  )
}

function RowMarkers({ failed, count }: { failed: boolean; count: number }): React.JSX.Element {
  return (
    <>
      {failed ? (
        <Tooltip content={m.navigator.failed} side="top">
          <span className={styles['opFailed']}>
            <Icon name="error" />
            <span className={styles['srOnly']}>{m.navigator.failed}</span>
          </span>
        </Tooltip>
      ) : null}
      {count > 0 ? (
        <Tooltip content={m.navigator.warnings(count)} side="top">
          <span className={styles['opBadge']}>
            <Icon name="warning" />
            <span aria-hidden="true">{count}</span>
            <span className={styles['srOnly']}>{m.navigator.warnings(count)}</span>
          </span>
        </Tooltip>
      ) : null}
    </>
  )
}

/**
 * A plain operation row: top level with move and remove, or nested in a Clones' source (no
 * actions: it moves with the Clones).
 */
function OperationRow({
  ctx,
  op,
  actions,
}: {
  ctx: ListContext
  op: OperationDTO
  actions?: RowActions
}): React.JSX.Element {
  const n = rolledUpCount({ kind: 'operation', id: op.id, op, start: 0, end: 1 }, ctx.warnings)
  const menu = actions?.menu ?? ctx.rowMenu(op.id)
  return (
    <RowMenu ctx={ctx} id={op.id} name={op.name} items={menu} label={actions?.label}>
      <li
        {...actions?.item}
        className={styles['op']}
        data-nested={actions === undefined ? '' : undefined}
        data-off={isDisabled(ctx.off, op.id) ? '' : undefined}
        data-row-menu={menu.length > 0 ? '' : undefined}
        data-selected={ctx.isSelected(op.id) ? '' : undefined}
      >
        <RowGrip actions={actions} />
        <button
          type="button"
          ref={ctx.rowRef(op.id)}
          className={styles['opSelect']}
          aria-pressed={ctx.isSelected(op.id)}
          {...rowKeys(ctx, 'Alt+ArrowUp Alt+ArrowDown', menu, actions !== undefined)}
          onClick={(e) => ctx.click(e, op.id)}
          onKeyDown={(e) => ctx.key(e, op.id)}
        >
          <Icon {...partOperationIconProps(ctx.part.dto, op)} />
          <TruncatedText className={styles['opName']}>{op.name}</TruncatedText>
          <OffMarker ctx={ctx} id={op.id} />
          <RowMarkers failed={ctx.failedAt === op.id} count={n} />
        </button>
      </li>
    </RowMenu>
  )
}

/**
 * DF240 CU1 (ui.md § Clones in the navigator): a Clones row's icon, its source's with a small
 * Clones badge at the bottom end corner, so two Clones rows tell apart at a glance.
 */
function ClonesIcon({
  part,
  feature,
}: {
  part: Pick<PartDTO, 'operations' | 'features'>
  feature: FeatureDTO
}): React.JSX.Element {
  const icon = clonesSourceIcon(part, feature)
  return (
    <span className={styles['clonesIcon']} data-clones-icon={icon.name}>
      <Icon name={icon.name} rotate={icon.rotate} />
      {icon.name === 'clones' ? null : (
        <span className={styles['clonesBadge']}>
          <Icon name="clones" />
        </span>
      )}
    </span>
  )
}

/**
 * A feature row and, while open, its children one indent step in (ui.md § Feature rows): a hole's
 * owned operations, a Clones' Source and Clones groups. Without `actions` it is nested (a Clones'
 * source feature): no move or remove.
 */
function FeatureRow({
  ctx,
  unit,
  actions,
}: {
  ctx: ListContext
  unit: FeatureUnit
  actions?: RowActions
}): React.JSX.Element {
  const { part } = ctx
  const feature = unit.feature
  const clones = feature.kind === 'clones'
  const port = useRegion2d()
  const instances = clones ? cloneInstances(part, feature.id, port) : []
  const readout = featureReadout(
    feature,
    clones ? 1 + instances.filter((x) => x.kind === 'clone').length : undefined,
    unit.ops,
  )
  const count = rolledUpCount(unit, ctx.warnings)
  const failed = ctx.failedAt !== undefined && unit.ops.some((o) => o.id === ctx.failedAt)
  const open = ctx.expanded.has(feature.id)
  const blocked = actions ? featureRemoveBlocked(part, feature.id) : undefined
  const menu = actions?.menu ?? ctx.rowMenu(feature.id)
  const reasonId = `${feature.id}-remove-reason`
  const childrenId = `${feature.id}-children`
  // DF240 CU1: a Clones row names its source when its own name does not start with it
  const sourceName = clones ? clonesItems(part.dto, feature)[0]?.name : undefined
  const name = f.rowName({
    name: feature.name,
    readout,
    ...(sourceName !== undefined && !feature.name.startsWith(sourceName)
      ? { clonesOf: sourceName }
      : {}),
    operations: unit.ops.length,
    warnings: count,
  })
  return (
    <li
      {...actions?.item}
      className={styles['featureItem']}
      data-nested={actions === undefined ? '' : undefined}
      data-open={open || undefined}
    >
      <RowMenu ctx={ctx} id={feature.id} name={feature.name} items={menu} label={actions?.label}>
        <div
          className={styles['op']}
          data-off={isDisabled(ctx.off, feature.id) ? '' : undefined}
          data-row-menu={menu.length > 0 ? '' : undefined}
          data-selected={ctx.isSelected(feature.id) ? '' : undefined}
        >
          <RowGrip actions={actions} />
          <button
            type="button"
            ref={ctx.rowRef(feature.id)}
            className={`${styles['opSelect']} ${styles['featureSelect']}`}
            aria-pressed={ctx.isSelected(feature.id)}
            aria-expanded={open}
            aria-controls={childrenId}
            {...rowKeys(
              ctx,
              'Alt+ArrowUp Alt+ArrowDown ArrowRight ArrowLeft',
              menu,
              actions !== undefined,
              blocked !== undefined ? reasonId : undefined,
            )}
            aria-label={isDisabled(ctx.off, feature.id) ? `${name}, ${m.navigator.off}` : name}
            onPointerDown={(e) => ctx.chevron.down(e, feature.id)}
            onClick={(e) =>
              // DF999: a press begun on the chevron toggles, wherever it ends
              ctx.chevron.fromChevron(e, feature.id)
                ? ctx.toggle(feature.id)
                : ctx.click(e, feature.id)
            }
            onKeyDown={(e) => ctx.key(e, feature.id)}
          >
            <Chevron open={open} name={feature.name} />
            {clones ? (
              <ClonesIcon part={part.dto} feature={feature} />
            ) : (
              <Icon name={featureIcon(feature)} />
            )}
            <span className={styles['featureText']}>
              <TruncatedText className={styles['opName']}>{feature.name}</TruncatedText>
              {readout.length > 0 ? (
                <span className={styles['featureReadout']}>{readout}</span>
              ) : null}
            </span>
            <OffMarker ctx={ctx} id={feature.id} />
            <RowMarkers failed={failed} count={count} />
          </button>
          {blocked !== undefined ? (
            <p id={reasonId} className={styles['shapeReason']}>
              {blocked}
            </p>
          ) : null}
        </div>
      </RowMenu>
      {/* closed: inert (out of the tab order and the accessibility tree) while it slides shut */}
      <div className={styles['ownedWrap']} data-open={open || undefined} inert={!open}>
        <div id={childrenId} className={styles['owned']}>
          {clones ? (
            <ClonesChildren ctx={ctx} unit={unit} instances={instances} />
          ) : (
            <ol className={styles['ownedList']} aria-label={feature.name}>
              {ownedRows(part, feature, unit.ops).map(({ op, label, copies }) => (
                <OwnedRow
                  key={op.id}
                  ctx={ctx}
                  op={op}
                  featureName={feature.name}
                  label={label}
                  copies={copies}
                />
              ))}
            </ol>
          )}
        </div>
      </div>
    </li>
  )
}

/**
 * The undo toast's text of a removal (EBQ4, EB2): "Removed Pocket 2 · Top chamfers: Pocket 2's
 * edge dropped" when edge break targets went with it (one undo step brings both back).
 */
export function withDropped(removed: string, result: unknown): string {
  const dropped = (result as { dropped?: { message: string }[] } | undefined)?.dropped ?? []
  return chamferMessages.edgeBreak.removedWithDropped(
    removed,
    dropped.map((d) => d.message),
  )
}

/**
 * A feature's child rows: its owned operations; EB2: an edge break's are its targets, each named
 * by the edge it breaks as the inspector's Edges list ("Pocket 2 · rim", "Bolt hole 1 ·
 * counterbore · Ø 8 mm × 4"); DF647: a Clones source's edge is one row with its copies (their
 * findings counted on it), not one row per copy.
 */
function ownedRows(
  part: DesignPart,
  feature: FeatureDTO,
  ops: readonly OperationDTO[],
): { op: OperationDTO; label?: string; copies?: readonly string[] }[] {
  if (feature.kind !== 'edgeBreak') return ops.map((op) => ({ op }))
  return edgeRows(part.dto, feature, part.units).flatMap((row) => {
    const op = ops.find((o) => o.id === row.chamferId)
    if (op === undefined) return []
    const copies = ops.filter((o) => o.id.startsWith(`${op.id}_`)).map((o) => o.id)
    return [{ op, label: row.label, copies }]
  })
}

/**
 * The chevron is part of the row's toggle (pointer: the row's click, `useChevronPress`, DF999),
 * not a tab stop of its own (→ / ← keys).
 */
function Chevron({ open, name }: { open: boolean; name: string }): React.JSX.Element {
  return (
    <Tooltip content={open ? f.collapse(name) : f.expand(name)} shortcut={open ? '←' : '→'}>
      <span className={styles['chevron']} data-open={open || undefined} data-chevron="">
        <Icon name="chevron-down" />
      </span>
    </Tooltip>
  )
}

/** An owned operation of a hole: role name, its own badge; no id, no move or remove. */
function OwnedRow({
  ctx,
  op,
  featureName,
  label,
  copies,
}: {
  ctx: ListContext
  op: OperationDTO
  featureName: string
  /** EB2: an edge break's chamfer reads as its edge ("Pocket 2 · rim"); else its role. */
  label?: string | undefined
  /** DF647: the chamfers of a Clones source edge's copies, whose findings the row counts too. */
  copies?: readonly string[] | undefined
}): React.JSX.Element {
  // a finding repeated on the copies counts once (by code and parameter, as a feature row's)
  const ids = new Set([op.id, ...(copies ?? [])])
  const n = new Set(
    ctx.warnings
      .filter((w) => ids.has(w.operation) && countsAsWarning(w))
      .map((w) => `${w.code}:${w.parameter ?? ''}`),
  ).size
  const menu = ctx.rowMenu(op.id)
  return (
    <RowMenu ctx={ctx} id={op.id} name={op.name} items={menu}>
      <li
        className={styles['op']}
        data-owned=""
        data-off={isDisabled(ctx.off, op.id) ? '' : undefined}
        data-row-menu={menu.length > 0 ? '' : undefined}
        data-selected={ctx.isSelected(op.id) ? '' : undefined}
      >
        <button
          type="button"
          ref={ctx.rowRef(op.id)}
          className={styles['opSelect']}
          aria-pressed={ctx.isSelected(op.id)}
          aria-label={`${f.ownedName(label ?? op.name, featureName)}${isDisabled(ctx.off, op.id) ? `, ${m.navigator.off}` : ''}`}
          {...rowKeys(ctx, 'Alt+ArrowUp Alt+ArrowDown ArrowLeft', menu, false)}
          onClick={(e) => ctx.click(e, op.id)}
          onKeyDown={(e) => ctx.key(e, op.id)}
        >
          <Icon {...partOperationIconProps(ctx.part.dto, op)} />
          <TruncatedText className={styles['opName']}>
            {label ?? roleLabel(featureName, op.name)}
          </TruncatedText>
          <OffMarker ctx={ctx} id={op.id} />
          <RowMarkers failed={ctx.failedAt === op.id} count={n} />
        </button>
      </li>
    </RowMenu>
  )
}

/**
 * "X 9.00 · Y 15.59 mm" or "u 0.354 · v 0.614 in": an instance's reference point, with its axes
 * (X/Y on the top face) and unit (DF44).
 */
function position(
  at: CloneInstanceRow['at'],
  units: UnitSystem,
  axes: { u: string; v: string },
): string {
  const inch = units === 'inch'
  const fmt = (mm: number) => (inch ? (mm / 25.4).toFixed(3) : mm.toFixed(2))
  return f.instanceAt(fmt(at.u), fmt(at.v), axes, inch ? 'in' : 'mm')
}

/**
 * A Clones row's children (ui.md § Clones in the navigator): Source, expanded (the nested
 * operations or source feature, editable in their own inspectors), and Clones, collapsed (one row
 * per instance number from 2; skipped and duplicate spots keep their numbered row, muted). An
 * instance row selects the instance; its action slot has Skip or Restore (U3: the keyboard path
 * of the viewport's click-to-skip).
 */
function ClonesChildren({
  ctx,
  unit,
  instances,
}: {
  ctx: ListContext
  unit: FeatureUnit
  instances: readonly CloneInstanceRow[]
}): React.JSX.Element {
  const key = instancesKey(unit.id)
  const open = ctx.expanded.has(key)
  const listId = `${unit.id}-instances`
  const on = (unit.feature as { on?: unknown }).on
  const axes = axisNames(
    surfaceDirection(ctx.part.table, typeof on === 'string' ? on : 'stock.top'),
  )
  return (
    <>
      <p className={styles['subgroupTitle']}>{f.source}</p>
      <ol className={styles['ownedList']} aria-label={f.sourceOf(unit.feature.name)}>
        {unit.nested.map((n) =>
          n.kind === 'operation' ? (
            <OperationRow key={n.id} ctx={ctx} op={n.op} />
          ) : (
            <FeatureRow key={n.id} ctx={ctx} unit={n} />
          ),
        )}
      </ol>
      <button
        type="button"
        ref={ctx.rowRef(key)}
        className={styles['subgroupToggle']}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => ctx.toggle(key)}
        onKeyDown={(e) => ctx.key(e, key)}
      >
        <span className={styles['chevronInline']} data-open={open || undefined}>
          <Icon name="chevron-down" />
        </span>
        {f.clonesGroup(instances.length)}
      </button>
      <div className={styles['ownedWrap']} data-open={open || undefined} inert={!open}>
        <ol
          id={listId}
          className={styles['instances']}
          aria-label={f.instancesOf(unit.feature.name)}
        >
          {instances.map((x) => {
            const id = instanceId(unit.id, x.n)
            const selected = ctx.selected === id
            return (
              <li
                key={x.n}
                className={styles['instance']}
                data-muted={x.kind !== 'clone' || undefined}
                data-mirrored={x.mirrored || undefined}
                data-selected={selected ? '' : undefined}
              >
                <button
                  type="button"
                  ref={ctx.rowRef(id)}
                  className={styles['instanceSelect']}
                  aria-pressed={selected}
                  aria-label={c.instanceRow(x.n, x.kind, x.mirrored)}
                  onClick={(e) => ctx.click(e, id)}
                  onKeyDown={(e) => ctx.key(e, id)}
                >
                  <span className={styles['instanceName']}>
                    {f.instance(x.n)}
                    {x.mirrored ? <Icon name="row-mirror" size="sm" /> : null}
                  </span>
                  <span className={styles['featureReadout']}>
                    {x.kind === 'clone'
                      ? position(x.at, ctx.part.units, axes)
                      : x.kind === 'skipped'
                        ? f.skipped
                        : x.kind === 'onLine'
                          ? f.onLine
                          : f.duplicate}
                  </span>
                </button>
                {x.kind !== 'duplicate' && x.kind !== 'onLine' && !ctx.readOnly ? (
                  <span className={styles['instanceActions']}>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={x.kind === 'skipped' ? c.restoreN(x.n) : c.skipN(x.n)}
                      onClick={() => ctx.toggleSkip(unit.feature, x.n)}
                    >
                      {x.kind === 'skipped' ? c.restoreLabel : c.skipLabel}
                    </Button>
                  </span>
                ) : null}
              </li>
            )
          })}
        </ol>
      </div>
    </>
  )
}
