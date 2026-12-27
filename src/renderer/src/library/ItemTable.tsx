// The Library window's item list: a sortable `grid` of the tab's items, filtered by the search
// (name and notes) and, for tools, by type, and grouped as chosen (DF1529). ↑/↓ (Home/End) select a row, Enter moves focus into
// the editor. A row the opening window's project uses has the "Used" chip (tooltip "Used in this project"), the
// row being drafted shows "Unsaved", and a file that does not load is listed with its error (the
// chip's (i), RL10) and cannot be selected for editing; an empty list is a label with its (i). Stock variants follow their parent, indented (DF13). Workholding
// devices (WL3) are grouped by device type under a heading row, with a type filter, the L1 type
// icon, and the "Default" and "Built-in" chips; built-ins follow the user's items of their type.
// Doc: docs/conventions/ui-library-window.md#layout, #accessibility,
// docs/modes/workholding-library.md#library-window-tab
import { Fragment, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { LibraryTabKind } from '../../../core/library/item'
import { stockBoxOf } from '../../../core/library/stock.dto'
import type { LibraryItemApiDTO } from '../../../core/library/tool-api'
import { TOOL_TYPES, type ToolType } from '../../../core/library/tool.dto'
import { WORKHOLDING_TYPES, type WorkholdingType } from '../../../core/library/workholding.dto'
import type { UnitSystem } from '../../../core/project/document'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import { libraryMessages } from '../messages/library'
import { Button, Icon, Info, LabelInfo, Select, StatusChip, Tooltip, TruncatedText } from '../ui'
import { TOOL_TYPE_ICON } from './toolTypeIcon'
import { GROUPINGS, groupRows, type Grouping } from './grouping'
import { formOf, quantityOf, quantityText, type WorkholdingDraft } from './form'
import {
  asWorkholding,
  detailsText,
  isBuiltIn,
  isDefaultRow,
  sizeText,
  WORKHOLDING_TYPE_ICON,
  workholdingIcon,
} from './workholding-view'
import { NEW, type Listing } from './library-store'
import styles from './LibraryWindow.module.css'

const w = libraryMessages.window
const wh = libraryMessages.workholding
const ALL = 'all'

/** A listing row as a workholding device's values (undefined for the other kinds). */
const device = (i: LibraryItemApiDTO) => asWorkholding(i) as WorkholdingDraft | undefined

/** A device's main size for sorting: its first length (strap width, jaw width, head Ø …). */
function mainSize(v: WorkholdingDraft): number {
  const q = v.width ?? v.jawWidth ?? v.headDiameter ?? v.length ?? v.thickness
  return num(q)
}

interface Column {
  readonly key: string
  readonly label: string
  readonly text: (i: LibraryItemApiDTO) => string
  /** Sort key: a number (quantities by their canonical value) or text. */
  readonly sort: (i: LibraryItemApiDTO) => number | string
  readonly numeric?: boolean
}

/** `600 × 400 × 12 mm`: a unit all sizes share is written once, so the thickness is not cut off. */
export function sizeOf(quantities: readonly QuantityDTO[], before = ''): string {
  const texts = quantities.map((q) => quantityText(q))
  const unit = /[^\d]*$/.exec(texts[0] ?? '')?.[0] ?? ''
  const shared = unit.trim() !== '' && texts.every((t) => /[^\d]*$/.exec(t)?.[0] === unit)
  const text = shared
    ? texts.map((t) => t.slice(0, -unit.length)).join(' × ') + unit
    : texts.join(' × ')
  return before + text
}

const num = (q: QuantityDTO | undefined): number =>
  q === undefined ? -Infinity : (quantityOf(q)?.canonical ?? -Infinity)

const nameCol: Column = {
  key: 'name',
  label: w.columns.name,
  text: (i) => i.name,
  sort: (i) => i.name.toLocaleLowerCase(),
}

function columns(kind: LibraryTabKind, units: UnitSystem): Column[] {
  if (kind === 'workholding')
    return [
      nameCol,
      {
        key: 'deviceSize',
        label: w.columns.deviceSize,
        text: (i) => {
          const v = device(i)
          return v === undefined ? '' : sizeText(v, units)
        },
        sort: (i) => {
          const v = device(i)
          return v === undefined ? 0 : mainSize(v)
        },
      },
      {
        key: 'deviceDetails',
        label: w.columns.deviceDetails,
        text: (i) => {
          const v = device(i)
          return v === undefined ? '' : detailsText(v, units)
        },
        sort: (i) => {
          const v = device(i)
          return v === undefined ? '' : detailsText(v, units).toLocaleLowerCase()
        },
      },
    ]
  if (kind === 'tool')
    return [
      nameCol,
      ...(
        [
          ['diameter', w.columns.diameter],
          ['shankDiameter', w.columns.shankDiameter],
          ['fluteCount', w.columns.flutes],
          ['fluteLength', w.columns.fluteLength],
        ] as const
      ).map(([key, label]): Column => ({
        key,
        label,
        numeric: true,
        text: (i) => (i.kind === 'tool' ? quantityText(i[key]) : ''),
        sort: (i) => (i.kind === 'tool' ? num(i[key]) : 0),
      })),
      {
        key: 'presets',
        label: w.columns.presets,
        numeric: true,
        text: (i) => (i.kind === 'tool' ? String(i.presets.length) : ''),
        sort: (i) => (i.kind === 'tool' ? i.presets.length : 0),
      },
    ]
  if (kind === 'machine')
    return [
      nameCol,
      {
        key: 'controller',
        label: w.columns.controller,
        text: (i) => (i.kind === 'machine' ? w.controllers[i.controller] : ''),
        sort: (i) => (i.kind === 'machine' ? i.controller : ''),
      },
      {
        key: 'travel',
        label: w.columns.travel,
        numeric: true,
        text: (i) =>
          i.kind === 'machine'
            ? [i.travel.x, i.travel.y, i.travel.z].map((q) => q.source.trim()).join(' × ') +
              (quantityText(i.travel.x).endsWith('"') ? '"' : ` ${i.travel.x.defaultUnit}`)
            : '',
        sort: (i) => (i.kind === 'machine' ? num(i.travel.x) * num(i.travel.y) : 0),
      },
      {
        key: 'spindle',
        label: w.columns.spindle,
        numeric: true,
        text: (i) =>
          i.kind === 'machine'
            ? w.spindleSummary(quantityText(i.spindle.maxSpeed), i.spindle.control)
            : '',
        sort: (i) => (i.kind === 'machine' ? num(i.spindle.maxSpeed) : 0),
      },
    ]
  return [
    nameCol,
    {
      key: 'form',
      label: w.columns.form,
      text: (i) => (i.kind === 'stock' ? formText(i) : ''),
      sort: (i) => (i.kind === 'stock' ? formText(i) : ''),
    },
    {
      key: 'size',
      label: w.columns.size,
      numeric: true,
      text: (i) =>
        i.kind === 'stock'
          ? sizeOf(
              i.shape === 'roundBar' ? [i.diameter, i.length] : [i.length, i.width, i.thickness],
              i.shape === 'roundBar' ? 'Ø ' : '',
            )
          : '',
      sort: (i) => (i.kind === 'stock' ? stockBoxOf(i).reduce((v, q) => v * num(q), 1) : 0),
    },
    {
      key: 'material',
      label: w.columns.material,
      text: (i) => (i.kind === 'stock' ? i.material.name : ''),
      sort: (i) => (i.kind === 'stock' ? i.material.name.toLocaleLowerCase() : ''),
    },
  ]
}

/** A stock's form as the list shows it: the picked one, else the suggested one (DF1531). */
const formText = (i: LibraryItemApiDTO & { kind: 'stock' }): string =>
  libraryMessages.stock.forms[formOf(i)]

/**
 * Items matching the search (name, notes, a stock's form and a tool type's aliases such as "V-bit",
 * case-insensitive) and the type filter.
 */
export function filterItems(
  items: readonly LibraryItemApiDTO[],
  search: string,
  type: ToolType | WorkholdingType | typeof ALL = ALL,
): LibraryItemApiDTO[] {
  const q = search.trim().toLocaleLowerCase()
  return items.filter(
    (i) =>
      (type === ALL ||
        (i.kind === 'tool' && i.type === type) ||
        (i.kind === 'workholding' && device(i)?.type === type)) &&
      (q === '' ||
        i.name.toLocaleLowerCase().includes(q) ||
        (i.notes ?? '').toLocaleLowerCase().includes(q) ||
        (i.kind === 'stock' && formText(i).toLocaleLowerCase().includes(q)) ||
        (i.kind === 'tool' &&
          q.length >= 2 &&
          (libraryMessages.tool.typeAliases[i.type] ?? []).some((a) => a.startsWith(q)))),
  )
}

/**
 * Stock variants under their parent (DF13, ui-library-window.md#stock-variants-df13): `sorted`
 * rows in the order of their roots, each root followed by its variants in the same order; a
 * variant whose parent is not listed counts as a root.
 */
export function withVariants(sorted: readonly LibraryItemApiDTO[]): LibraryItemApiDTO[] {
  const ids = new Set(sorted.map((i) => i.id))
  const isRoot = (i: LibraryItemApiDTO) => i.parentId === undefined || !ids.has(i.parentId)
  return sorted
    .filter(isRoot)
    .flatMap((r) => [r, ...sorted.filter((i) => !isRoot(i) && i.parentId === r.id)])
}

export function ItemTable({
  kind,
  listing,
  search,
  selected,
  used,
  unsavedId,
  newName,
  newType,
  newDevice,
  units,
  groupBy,
  onGroupBy,
  onSelect,
  onEnter,
  onAddStarter,
}: {
  kind: LibraryTabKind
  listing: Listing
  search: string
  selected: string | null
  used: ReadonlySet<string>
  /** The row with a draft (a stored item's id, or NEW). */
  unsavedId: string | null
  /** The new item's row label while one is drafted. */
  newName: string
  /** A new tool draft's type: its row shows the type icon like a saved one (DF48). */
  newType?: ToolType | undefined
  /** A new workholding draft's device type: its row shows the type icon (WL3). */
  newDevice?: WorkholdingType | undefined
  /** The window's unit system (workholding sizes are shown in it). */
  units: UnitSystem
  /** DF1529: the list's grouping (always by device type for workholding). */
  groupBy: Grouping
  onGroupBy: (by: Grouping) => void
  onSelect: (id: string) => void
  onEnter: () => void
  /** DF358: the empty Tools list's "Add starter tools"; false: an add failed. */
  onAddStarter?: (() => Promise<boolean>) | undefined
}): React.JSX.Element {
  const cols = useMemo(() => columns(kind, units), [kind, units])
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: 'name', dir: 1 })
  const [type, setType] = useState<ToolType | WorkholdingType | typeof ALL>(ALL)
  const [adding, setAdding] = useState(false)
  const grouped = kind === 'workholding'
  const grid = useRef<HTMLDivElement>(null)
  const col = cols.find((c) => c.key === sort.key) ?? nameCol
  const { rows, headings } = useMemo(() => {
    const list = filterItems(
      listing.items,
      search,
      kind === 'stock' || kind === 'machine' ? ALL : type,
    )
    // a search hit on a stock variant shows its parent too
    const parents = listing.items.filter(
      (p) => !list.includes(p) && list.some((i) => i.parentId === p.id),
    )
    const sorted = [...list, ...parents].sort((a, b) => {
      const x = col.sort(a)
      const y = col.sort(b)
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir
    })
    if (kind !== 'workholding') {
      const groups = groupRows(withVariants(sorted), groupBy)
      return {
        rows: groups.flatMap((g) => g.rows),
        headings: new Map(
          groups.flatMap((g) => (g.label === '' ? [] : [[g.rows[0]!.id, g.label]])),
        ),
      }
    }
    // workholding: by device type, the built-ins after the user's items of their type (WL3)
    const typeAt = (i: LibraryItemApiDTO) => WORKHOLDING_TYPES.indexOf(device(i)!.type)
    const builtins = listing.items.filter(isBuiltIn)
    sorted.sort(
      (a, b) =>
        typeAt(a) - typeAt(b) ||
        Number(isBuiltIn(a)) - Number(isBuiltIn(b)) ||
        (isBuiltIn(a) ? builtins.indexOf(a) - builtins.indexOf(b) : 0),
    )
    const heads = sorted.filter((i, n) => n === 0 || typeAt(i) !== typeAt(sorted[n - 1]!))
    return { rows: sorted, headings: new Map(heads.map((i) => [i.id, wh.groups[device(i)!.type]])) }
  }, [listing.items, search, type, kind, col, sort.dir, groupBy])
  const nameOf = (id: string | undefined) => listing.items.find((i) => i.id === id)?.name
  const errors = search.trim() === '' ? listing.errors : []
  const ids = [...(selected === NEW ? [NEW] : []), ...rows.map((r) => r.id)]
  const focusRow = (id: string) =>
    requestAnimationFrame(() =>
      grid.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)?.focus(),
    )
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = selected === null ? -1 : ids.indexOf(selected)
    const go = (n: number) => {
      const id = ids[Math.max(0, Math.min(ids.length - 1, n))]
      if (id === undefined) return
      e.preventDefault()
      if (id !== selected) onSelect(id)
      focusRow(id)
    }
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(ids.length - 1)
    else if (e.key === 'Enter' && selected !== null) {
      e.preventDefault()
      onEnter()
    }
  }

  const header = (
    <div role="row" className={styles['headRow']} data-kind={kind}>
      {cols.map((c) => {
        const active = sort.key === c.key
        return (
          <div
            key={c.key}
            role="columnheader"
            aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
            className={styles['headCell']}
            data-numeric={c.numeric || undefined}
          >
            {/* an abbreviated column's full name in the shared Tooltip (DF229 HLQ8) */}
            <Tooltip content={w.columnTips[c.key] ?? c.label} side="top">
              <button
                type="button"
                tabIndex={-1}
                className={styles['sortButton']}
                aria-label={w.sortBy(c.label, w.columnTips[c.key])}
                onClick={() => setSort({ key: c.key, dir: active ? (-sort.dir as 1 | -1) : 1 })}
              >
                {c.label}
                {active ? (
                  sort.dir === 1 ? (
                    <Icon name="arrow-up" />
                  ) : (
                    <Icon name="arrow-down" />
                  )
                ) : null}
              </button>
            </Tooltip>
          </div>
        )
      })}
    </div>
  )

  const count = listing.items.length
  const empty = listing.loaded && rows.length === 0 && selected !== NEW && errors.length === 0

  return (
    <div className={styles['listPane']}>
      {kind === 'tool' ? (
        <div className={styles['filters']}>
          <Select<string>
            aria-label={w.typeFilter}
            options={[
              { value: ALL, label: w.allTypes },
              ...TOOL_TYPES.map((t) => ({ value: t, label: libraryMessages.tool.types[t] })),
            ]}
            value={type}
            onValueChange={(v) => setType(v as ToolType | typeof ALL)}
            className={styles['typeFilter']}
          />
          <GroupBy kind={kind} value={groupBy} onChange={onGroupBy} />
        </div>
      ) : null}
      {kind === 'stock' ? (
        <div className={styles['filters']}>
          <GroupBy kind={kind} value={groupBy} onChange={onGroupBy} />
        </div>
      ) : null}
      {grouped ? (
        <div className={styles['filters']}>
          <Select<string>
            aria-label={wh.typeFilter}
            options={[
              { value: ALL, label: w.allTypes },
              ...WORKHOLDING_TYPES.map((t) => ({ value: t, label: wh.types[t] })),
            ]}
            value={type}
            onValueChange={(v) => setType(v as WorkholdingType | typeof ALL)}
            className={styles['typeFilter']}
          />
        </div>
      ) : null}
      <div
        ref={grid}
        role="grid"
        aria-label={w.list(kind)}
        aria-rowcount={ids.length + errors.length + headings.size + 1}
        className={styles['grid']}
        data-kind={kind}
        data-empty={empty || undefined}
        onKeyDown={onKey}
      >
        <div role="rowgroup">{header}</div>
        <div role="rowgroup" className={styles['body']}>
          {selected === NEW ? (
            <div
              role="row"
              aria-selected="true"
              data-row={NEW}
              tabIndex={0}
              className={styles['row']}
              data-kind={kind}
            >
              <div role="gridcell" className={styles['nameCell']}>
                {newDevice !== undefined ? (
                  <TypeIcon label={wh.types[newDevice]}>
                    <Icon name={WORKHOLDING_TYPE_ICON[newDevice]} />
                  </TypeIcon>
                ) : null}
                {newType !== undefined ? (
                  <TypeIcon label={libraryMessages.tool.types[newType]}>
                    <Icon name={TOOL_TYPE_ICON[newType]} />
                  </TypeIcon>
                ) : null}
                <span className={styles['name']}>{newName}</span>
                <StatusChip tone="warning">{w.unsaved}</StatusChip>
              </div>
              {cols.slice(1).map((c) => (
                <div role="gridcell" key={c.key} />
              ))}
            </div>
          ) : null}
          {rows.map((i) => {
            const isSelected = i.id === selected
            const parent = nameOf(i.parentId)
            const v = device(i)
            const heading = headings.get(i.id)
            return (
              <Fragment key={i.id}>
                {heading === undefined ? null : (
                  <div role="row" className={styles['groupRow']} data-kind={kind}>
                    <div role="gridcell" className={styles['groupCell']}>
                      {heading}
                    </div>
                  </div>
                )}
                <div
                  key={i.id}
                  role="row"
                  aria-selected={isSelected}
                  {...(parent === undefined
                    ? {}
                    : { 'aria-label': w.variantRow(i.name, parent), 'data-variant': '' })}
                  data-row={i.id}
                  tabIndex={isSelected || (selected === null && i === rows[0]) ? 0 : -1}
                  className={styles['row']}
                  data-kind={kind}
                  onClick={() => onSelect(i.id)}
                >
                  {cols.map((c, n) => (
                    <div
                      role="gridcell"
                      key={c.key}
                      className={n === 0 ? styles['nameCell'] : styles['cell']}
                      data-numeric={c.numeric || undefined}
                    >
                      {n === 0 && v !== undefined ? (
                        <TypeIcon label={wh.types[v.type]}>
                          <Icon name={workholdingIcon(v)} />
                        </TypeIcon>
                      ) : null}
                      {n === 0 && i.kind === 'tool' ? (
                        <TypeIcon label={libraryMessages.tool.types[i.type]}>
                          <Icon name={TOOL_TYPE_ICON[i.type]} />
                        </TypeIcon>
                      ) : null}
                      {n === 0 ? (
                        <TruncatedText className={styles['name']}>{c.text(i)}</TruncatedText>
                      ) : (
                        c.text(i)
                      )}
                      {n === 0 && unsavedId === i.id ? (
                        <span className={styles['chip']}>
                          <StatusChip tone="warning">{w.unsaved}</StatusChip>
                        </span>
                      ) : null}
                      {n === 0 && used.has(i.id) ? (
                        <Tooltip content={w.used} side="top">
                          <span className={styles['chip']}>
                            <StatusChip tone="neutral">{w.usedShort}</StatusChip>
                          </span>
                        </Tooltip>
                      ) : null}
                      {n === 0 && isDefaultRow(i) ? (
                        <span className={styles['chip']}>
                          <StatusChip tone="neutral" icon={<Icon name="check" />}>
                            {wh.defaultChip}
                          </StatusChip>
                        </span>
                      ) : null}
                      {n === 0 && isBuiltIn(i) ? (
                        <span className={styles['chip']}>
                          <StatusChip tone="neutral">{wh.builtIn}</StatusChip>
                        </span>
                      ) : null}
                    </div>
                  ))}
                </div>
              </Fragment>
            )
          })}
          {errors.map((e) => (
            <div
              key={e.id}
              role="row"
              aria-disabled="true"
              className={styles['row']}
              data-kind={kind}
              data-unreadable=""
            >
              <div role="gridcell" className={styles['nameCell']}>
                <TruncatedText className={styles['name']}>{e.name ?? e.id}</TruncatedText>
                {/* a narrow list shows the chip's icon only, so the name stays readable */}
                <Tooltip content={e.code === 'persist.newer' ? w.newer : w.unreadable} side="top">
                  <span className={styles['chip']} data-shrinks="">
                    <StatusChip tone={e.code === 'persist.newer' ? 'warning' : 'danger'}>
                      <span className={styles['chipText']}>
                        {e.code === 'persist.newer' ? w.newer : w.unreadable}
                      </span>
                    </StatusChip>
                  </span>
                </Tooltip>
                {/* RL10: the error's sentence behind the chip's (i) */}
                <Info label={libraryMessages.machine.about(e.name ?? e.id)} align="start">
                  {e.code === 'persist.newer' ? w.newerHint : w.unreadableHint(e.message)}
                </Info>
              </div>
            </div>
          ))}
        </div>
      </div>
      {empty ? (
        <div className={styles['emptyList']}>
          {count === 0 ? (
            <>
              <LabelInfo
                info={w.emptyHint(kind)}
                label={libraryMessages.machine.about(w.empty(kind))}
                className={styles['emptyLabel']}
              >
                {w.empty(kind)}
              </LabelInfo>
              {/* DF358: the first run's tools (DF310's starter set), as Plan offers them */}
              {kind === 'tool' && onAddStarter !== undefined && listing.loaded ? (
                <Button
                  size="sm"
                  icon={<Icon name="add" />}
                  className={styles['emptyAction']}
                  disabled={adding}
                  onClick={() => {
                    setAdding(true)
                    void onAddStarter().finally(() => setAdding(false))
                  }}
                >
                  {w.addStarterTools}
                </Button>
              ) : null}
            </>
          ) : (
            <p>{w.noMatch(search)}</p>
          )}
        </div>
      ) : null}
      <p className={styles['status']} role="status">
        {w.count(kind, count)}
        {rows.length !== count ? ` · ${w.shown(rows.length)}` : ''}
        {listing.errors.length > 0 ? ` · ${w.unreadableCount(listing.errors.length)}` : ''}
      </p>
    </div>
  )
}

/** The list's "Group by" choice (DF1529). */
function GroupBy({
  kind,
  value,
  onChange,
}: {
  kind: LibraryTabKind
  value: Grouping
  onChange: (by: Grouping) => void
}): React.JSX.Element {
  return (
    <span className={styles['groupBy']}>
      <span aria-hidden="true">{w.groupBy}</span>
      <Select<Grouping>
        aria-label={w.groupBy}
        options={(['none', ...GROUPINGS[kind]] as const).map((g) => ({
          value: g,
          label: w.groupings[g],
        }))}
        value={value}
        onValueChange={onChange}
      />
    </span>
  )
}

/** A row's type icon (tool or workholding type): named for screen readers, its name on hover. */
function TypeIcon({ label, children }: { label: string; children: ReactNode }): React.JSX.Element {
  return (
    <Tooltip content={label} side="top">
      {/* the row's name stays the item's name: the type is in the hover tooltip only, as before */}
      <span className={styles['typeIcon']} aria-hidden="true" data-type-icon={label}>
        {children}
      </span>
    </Tooltip>
  )
}
