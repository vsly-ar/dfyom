// The segment list of a path item (DF320, replacing the U1 segment table): the path's Start row
// (start point, Closed, the fillet at the start; never removed) and one compact row per segment –
// its number, type (Line, Arc, Tangent arc), end X and Y and only the fields its type has (an
// arc's radius, CCW/CW and Large arc); the fillet at its end point is revealed on demand. A row
// is dragged by its grip, moved with Alt+↑/↓ or its context menu (DF70: right-click, Shift+F10)
// and removed by its delete button or Delete on its number. A path may have no segments: it then
// draws nothing until one is added ("Add segment" appends, or inserts after the selected row).
// The row and the segment in the flat view select each other. The rows lay out by the panel's
// width (container queries): narrow, X and Y go under the type. Every commit is one
// `design.shape.item.update` of the segment (or fillet) list.
// Doc: docs/conventions/ui.md#shape-editor, docs/modes/design-v0.3.md#shape-definition
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { ShapeSegment } from '../../../../core/design/shape.dto'
import { designMessages } from '../../messages/design'
import { shapeMessages } from '../../messages/shape'
import { useShell } from '../../shell/ShellContext'
import {
  Button,
  Checkbox,
  ContextMenu,
  DragGrip,
  HelpTipView,
  helpTipSpeech,
  Icon,
  IconButton,
  InspectorGroup,
  isContextMenuKey,
  openContextMenu,
  QuantityInput,
  ReorderStatus,
  SegmentedControl,
  Select,
  Switch,
  Tooltip,
  useReorder,
  type HelpTip,
  type MenuEntry,
} from '../../ui'
import { defaultUnit } from './model'
import styles from './Design.module.css'
import { ItemQuantity, type ItemEditContext } from './ShapeInspector'
import {
  endVertex,
  fieldUpdate,
  itemNumbers,
  itemSources,
  newSegment,
  retypeSegment,
} from './shape-model'

const t = shapeMessages.segments
const it = shapeMessages.inspector
type Fillet = { vertex: number; radius: string }
type TipKey = keyof typeof t.tips | 'start' | 'closed' | 'startFillet'

/** The new index of each old segment after moving `from` to `to`. */
export function movedOrder(n: number, from: number, to: number): number[] {
  const order = [...Array(n).keys()]
  const [s] = order.splice(from, 1)
  order.splice(to, 0, s!)
  const at: number[] = []
  order.forEach((old, i) => (at[old] = i))
  return at
}

export function SegmentList({
  ctx,
  selected,
  onSelect,
}: {
  ctx: ItemEditContext
  /** The selected row (its handles highlight in the flat view), or null. */
  selected: number | null
  onSelect(k: number | null): void
}): React.JSX.Element | null {
  const { ui } = useShell()
  const rows = useRef(new Map<number, HTMLLIElement>())
  const numbers = useRef(new Map<number, HTMLButtonElement>())
  // fillet fields opened by their toggle before a value is set (row index; -1 = the start)
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set())
  const [announcement, setAnnouncement] = useState('')
  // a segment picked in the flat view: its row scrolls into view (long imported paths, L3-7)
  useEffect(() => {
    if (selected !== null) rows.current.get(selected)?.scrollIntoView?.({ block: 'nearest' })
  }, [selected])
  const dto = ctx.dto
  const path = itemNumbers(dto)
  const src = dto.kind === 'path' ? itemSources(dto) : undefined
  const segments = src?.kind === 'path' ? src.segments : []
  const n = segments.length
  const reorder = useReorder({
    count: n,
    order: JSON.stringify(segments),
    onMove: (from, to) => moveRow(from, to),
  })
  const { attachList } = reorder
  if (dto.kind !== 'path' || path?.kind !== 'path' || src?.kind !== 'path') return null
  const fillets: Fillet[] = (src.fillets ?? []).map((f) => ({ ...f }))
  const label = it.itemLabel('path', ctx.index + 1)
  const base = `path-${ctx.index}`
  const tipId = (k: TipKey) => `${base}-tip-${k}`

  const sendSegments = (next: ShapeSegment<string>[], nextFillets?: Fillet[]) =>
    ctx.send({ segments: next, ...(nextFillets === undefined ? {} : { fillets: nextFillets }) })
  /** The fillets after the segments' end vertices moved by `map` (old vertex → new, or undefined: dropped). */
  const remapFillets = (map: (v: number) => number | undefined): Fillet[] =>
    fillets.flatMap((f) => {
      const v = map(f.vertex)
      return v === undefined ? [] : [{ ...f, vertex: v }]
    })

  function moveRow(from: number, to: number): boolean {
    if (to < 0 || to >= n || to === from) return false
    const at = movedOrder(n, from, to)
    const next: ShapeSegment<string>[] = []
    segments.forEach((s, k) => (next[at[k]!] = s))
    // a fillet sits at a segment's end vertex: it moves with its segment
    sendSegments(
      next,
      remapFillets((v) => (v >= 1 && v <= n ? at[v - 1]! + 1 : v)),
    )
    onSelect(to)
    setAnnouncement(designMessages.reorder.moved(t.row(from + 1), to + 1, n))
    return true
  }
  const step = (k: number, by: -1 | 1) => {
    const to = k + by
    if (to < 0 || to >= n) return
    reorder.glide(k, to)
    moveRow(k, to)
    requestAnimationFrame(() => numbers.current.get(to)?.focus())
  }
  const removeRow = (k: number) => {
    const next = segments.filter((_, i) => i !== k)
    sendSegments(
      next,
      remapFillets((v) => (v === k + 1 ? undefined : v > k + 1 ? v - 1 : v)),
    )
    // the navigator's undo toast (one toast region per mode)
    ui.getState().setRemovedToast(t.removed(k + 1))
    onSelect(null)
    const focus = Math.min(k, n - 2)
    if (focus >= 0) requestAnimationFrame(() => numbers.current.get(focus)?.focus())
  }
  // DF353: after the selected row (kept in range); the new row is selected only once taken, so a
  // refused add never leaves a selection past the list
  const addRow = async () => {
    const after = Math.min(selected ?? n - 1, n - 1)
    const next = [...segments]
    next.splice(after + 1, 0, newSegment(path, dto, after, ctx.part.units))
    const fl = remapFillets((v) => (v > after + 1 ? v + 1 : v))
    if (await ctx.trySend({ segments: next, fillets: fl })) onSelect(after + 1)
  }
  /** A new fillet's field (DF449: its refused text is kept there, keyed by the vertex). */
  const newFilletKey = (vertex: number) => `newFillet.${vertex}`
  const setFillet = (vertex: number, radius: string | undefined) => {
    const rest = fillets.filter((f) => f.vertex !== vertex)
    ctx.send(
      {
        fillets:
          radius === undefined
            ? rest
            : [...rest, { vertex, radius }].sort((x, y) => x.vertex - y.vertex),
      },
      undefined,
      radius === undefined ? undefined : { key: newFilletKey(vertex), source: radius },
    )
  }
  const toggleOpened = (row: number, open: boolean) =>
    setOpened((s) => {
      const next = new Set(s)
      if (open) next.add(row)
      else next.delete(row)
      return next
    })
  /** Row `k`'s context menu (DF70): move up / down, remove. */
  const rowMenu = (k: number): MenuEntry[] => {
    const num = k + 1
    return [
      { label: t.moveUp(num), shortcut: 'Alt+↑', disabled: k === 0, onSelect: () => step(k, -1) },
      {
        label: t.moveDown(num),
        shortcut: 'Alt+↓',
        disabled: k === n - 1,
        onSelect: () => step(k, 1),
      },
      'separator',
      { label: t.remove(num), shortcut: 'Delete', danger: true, onSelect: () => removeRow(k) },
    ]
  }
  const onNumberKey = (e: KeyboardEvent<HTMLButtonElement>, k: number) => {
    if (isContextMenuKey(e)) {
      const li = rows.current.get(k)
      if (li === undefined) return
      e.preventDefault()
      openContextMenu(li)
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      step(k, e.key === 'ArrowUp' ? -1 : 1)
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      removeRow(k)
    }
  }

  // the fillet at vertex 0 of a closed path: the start row's when a closing line ends there,
  // else the last segment's (it ends at the start)
  const closingLine = path.closed && n > 0 && endVertex(path, n - 1) !== 0

  /** A row's fillet: its toggle (an icon button) and, when set or opened, its field. */
  const fillet = (row: number, vertex: number, name: string) => {
    const fi = fillets.findIndex((f) => f.vertex === vertex)
    const shown = fi >= 0 || opened.has(row)
    // a new fillet's issues: at its index in the sorted list it is sent in
    const at = fillets.filter((x) => x.vertex < vertex).length
    const error =
      fi >= 0
        ? undefined
        : (ctx.errors?.byField.get(newFilletKey(vertex)) ??
          ctx.errors?.byField.get(`fillets.${at}.radius`))
    const toggle = (
      <IconButton
        label={
          row < 0
            ? shown
              ? t.removeStartFillet
              : it.startFillet
            : shown
              ? t.removeFillet(name)
              : t.addFillet(name)
        }
        icon={<Icon name="fillet" />}
        pressed={shown}
        onClick={() => {
          if (!shown) return toggleOpened(row, true)
          toggleOpened(row, false)
          if (fi >= 0) setFillet(vertex, undefined)
        }}
      />
    )
    const field = !shown ? null : (
      <div className={styles['segFillet']}>
        <Prefix tip={row < 0 ? 'startFillet' : 'fillet'} tipId={tipId}>
          <Icon name="fillet" />
        </Prefix>
        {fi >= 0 ? (
          <ItemQuantity
            ctx={ctx}
            path={['fillets', fi, 'radius']}
            stepKind="small"
            label={row < 0 ? it.startFillet : t.cell(row + 1, t.fillet)}
            compact
            optional
          />
        ) : (
          <QuantityInput
            label={row < 0 ? it.startFillet : t.cell(row + 1, t.fillet)}
            kind="length"
            defaultUnit={defaultUnit('length', ctx.part.units)}
            value={undefined}
            stepKind="small"
            optional
            placeholder={it.noneZero}
            className={styles['cellInput']}
            dense
            messages={error ? [{ id: 'error:fillet', severity: 'error', text: error }] : []}
            {...(ctx.refused?.key === newFilletKey(vertex) ? { pending: ctx.refused.source } : {})}
            onRevert={ctx.revert}
            onCommit={(v) => {
              if (v !== undefined) setFillet(vertex, v.source)
            }}
          />
        )}
      </div>
    )
    return { toggle, field }
  }

  const start = closingLine ? fillet(-1, 0, t.startRow) : null
  const closedError = ctx.errors?.byField.get('closed')

  return (
    <InspectorGroup
      title={t.title}
      heading={label}
      info={t.tips.type}
      actions={
        <Button size="sm" variant="ghost" icon={<Icon name="add" />} onClick={() => void addRow()}>
          {t.add}
        </Button>
      }
    >
      <div className={styles['segList']} data-help-article="shape-editor#segments">
        {/* the Start row: the path's first point; never removed (DF320) */}
        <div
          className={styles['segRow']}
          data-start=""
          role="group"
          aria-label={t.startRow}
          data-invalid={closedError !== undefined ? '' : undefined}
        >
          <span className={styles['segStartMark']} aria-hidden="true" />
          <span className={styles['segStartName']}>
            <Prefix tip="start" tipId={tipId}>
              {t.start}
            </Prefix>
            <span className={styles['segClosed']}>
              <Prefix tip="closed" tipId={tipId}>
                {it.closed}
              </Prefix>
              <Switch
                label={it.closed}
                hideLabel
                checked={path.closed}
                aria-describedby={tipId('closed')}
                onCheckedChange={(closed) => ctx.send({ closed })}
              />
            </span>
          </span>
          <span className={styles['segActions']}>{start?.toggle}</span>
          <div className={styles['segCoords']}>
            <Coord
              ctx={ctx}
              path={['start', 0]}
              prefix={t.short.x}
              label={it.startX}
              tip="start"
              tipId={tipId}
            />
            <Coord
              ctx={ctx}
              path={['start', 1]}
              prefix={t.short.y}
              label={it.startY}
              tip="start"
              tipId={tipId}
            />
          </div>
          {start?.field}
          {closedError !== undefined ? (
            <p className={styles['segError']} role="alert">
              {closedError}
            </p>
          ) : null}
        </div>
        <ol
          ref={attachList}
          className={`${styles['segRows']} ${reorder.listClass}`}
          aria-label={t.label(label)}
          aria-describedby={`${base}-keys`}
          {...reorder.listProps}
        >
          {segments.map((s, k) => {
            const num = k + 1
            const name = t.row(num)
            const vertex = endVertex(path, k)
            // an open path has no fillet at its end; vertex 0 is the start row's with a closing line
            const filletable = (path.closed || k < n - 1) && !(vertex === 0 && closingLine)
            const f = filletable ? fillet(k, vertex, name) : null
            const from = k === 0 ? path.start : path.segments[k - 1]!.to
            const to = path.segments[k]!.to
            const chord = Math.hypot(to[0] - from[0], to[1] - from[1])
            const bad =
              ctx.errors !== undefined &&
              [...ctx.errors.byField.keys()].some((p) => p.startsWith(`segments.${k}.`))
            return (
              <ContextMenu
                key={k}
                label={t.actions(num)}
                items={rowMenu(k)}
                onCloseAutoFocus={(e) => {
                  // back to the row's number (a removal or a move focuses its own)
                  e.preventDefault()
                  numbers.current.get(Math.min(k, segments.length - 1))?.focus()
                }}
              >
                <li
                  ref={(el) => {
                    if (el) rows.current.set(k, el)
                    else rows.current.delete(k)
                  }}
                  {...reorder.itemProps(k)}
                  className={styles['segRow']}
                  data-kind={s.kind}
                  data-selected={selected === k ? '' : undefined}
                  data-invalid={bad ? '' : undefined}
                  onFocus={() => {
                    if (selected !== k) onSelect(k)
                  }}
                  onContextMenu={() => {
                    if (selected !== k) onSelect(k)
                  }}
                >
                  <DragGrip
                    title={designMessages.reorder.grip}
                    className={styles['segGrip']}
                    {...reorder.gripProps(k)}
                  />
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) numbers.current.set(k, el)
                      else numbers.current.delete(k)
                    }}
                    className={styles['segNumber']}
                    aria-label={`${name}: ${t.types[s.kind]}`}
                    aria-pressed={selected === k}
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Delete Shift+F10"
                    onClick={() => onSelect(k)}
                    onKeyDown={(e) => onNumberKey(e, k)}
                  >
                    {num}
                  </button>
                  <span className={styles['segType']}>
                    <Select
                      aria-label={t.cell(num, t.type)}
                      aria-describedby={tipId('type')}
                      options={(['line', 'arc', 'tangentArc'] as const).map((v) => ({
                        value: v,
                        label: t.types[v],
                      }))}
                      value={s.kind}
                      onValueChange={(kind) => {
                        if (kind === s.kind) return
                        const next = [...segments]
                        next[k] = retypeSegment(s, kind, chord, ctx.part.units)
                        sendSegments(next)
                      }}
                    />
                  </span>
                  <span className={styles['segActions']}>
                    {f?.toggle}
                    <IconButton
                      label={t.remove(num)}
                      icon={<Icon name="delete" />}
                      onClick={() => removeRow(k)}
                    />
                  </span>
                  <div className={styles['segCoords']}>
                    <Coord
                      ctx={ctx}
                      path={['segments', k, 'to', 0]}
                      prefix={t.short.x}
                      label={t.cell(num, t.x)}
                      tip="end"
                      tipId={tipId}
                    />
                    <Coord
                      ctx={ctx}
                      path={['segments', k, 'to', 1]}
                      prefix={t.short.y}
                      label={t.cell(num, t.y)}
                      tip="end"
                      tipId={tipId}
                    />
                  </div>
                  {s.kind === 'arc' ? (
                    <div className={styles['segArc']}>
                      <Coord
                        ctx={ctx}
                        path={['segments', k, 'radius']}
                        prefix={t.short.radius}
                        label={t.cell(num, t.radius)}
                        tip="radius"
                        tipId={tipId}
                        stepKind="small"
                      />
                      <SegmentedControl
                        label={t.cell(num, t.direction)}
                        aria-describedby={tipId('direction')}
                        size="sm"
                        options={[
                          { value: 'ccw', label: t.ccw },
                          { value: 'cw', label: t.cw },
                        ]}
                        value={s.cw ? 'cw' : 'ccw'}
                        onValueChange={(v) =>
                          ctx.send(fieldUpdate(dto, ['segments', k, 'cw'], v === 'cw'))
                        }
                      />
                      <span className={styles['segLarge']}>
                        <Checkbox
                          id={`${base}-large-${k}`}
                          label={t.cell(num, t.large)}
                          hideLabel
                          aria-describedby={tipId('large')}
                          checked={Boolean(s.large)}
                          onCheckedChange={(v) =>
                            ctx.send(fieldUpdate(dto, ['segments', k, 'large'], v === true))
                          }
                        />
                        <Prefix tip="large" tipId={tipId}>
                          <label htmlFor={`${base}-large-${k}`}>{t.large}</label>
                        </Prefix>
                      </span>
                    </div>
                  ) : null}
                  {f?.field}
                </li>
              </ContextMenu>
            )
          })}
        </ol>
      </div>
      <ReorderStatus refusal={undefined} announcement={announcement} />
      <p id={`${base}-keys`} className={styles['srOnly']}>
        {t.keys}
      </p>
      {(Object.keys(TIPS) as TipKey[]).map((k) => (
        <span key={k} id={tipId(k)} hidden>
          {helpTipSpeech(TIPS[k])}
        </span>
      ))}
    </InspectorGroup>
  )
}

const TIPS: Record<TipKey, HelpTip> = {
  ...shapeMessages.segments.tips,
  start: shapeMessages.inspector.tips.start,
  closed: shapeMessages.inspector.tips.closed,
  startFillet: shapeMessages.inspector.tips.startFillet,
}

/** A short visible label ("X", "R", "Start") with its help tip on hover; screen readers get the tip as the control's description. */
function Prefix({
  tip,
  tipId,
  children,
}: {
  tip: TipKey
  tipId: (k: TipKey) => string
  children: ReactNode
}): React.JSX.Element {
  return (
    <Tooltip content={<HelpTipView tip={TIPS[tip]} />} side="top" align="start" hoverable>
      <span className={styles['segPrefix']} aria-hidden="true" data-tip={tipId(tip)}>
        {children}
      </span>
    </Tooltip>
  )
}

/** One number of a row: its short prefix and the dense field (the field's name for screen readers). */
function Coord({
  ctx,
  path,
  prefix,
  label,
  tip,
  tipId,
  stepKind = 'xy',
}: {
  ctx: ItemEditContext
  path: readonly (string | number)[]
  prefix: string
  label: string
  tip: TipKey
  tipId: (k: TipKey) => string
  stepKind?: 'xy' | 'small'
}): React.JSX.Element {
  return (
    <span className={styles['segField']} aria-describedby={tipId(tip)}>
      <Prefix tip={tip} tipId={tipId}>
        {prefix}
      </Prefix>
      <ItemQuantity ctx={ctx} path={path} stepKind={stepKind} label={label} compact />
    </span>
  )
}
