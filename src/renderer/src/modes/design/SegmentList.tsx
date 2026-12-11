// The segment list of a path item (DF320, replacing the U1 segment table): the path's Start row
// (start point, Closed, the fillet at the start; never removed) and one compact row per segment –
// its number, type (Line, Arc, Tangent arc), end X and Y and only the fields its type has (an
// arc's radius, CCW/CW and Large arc). A row may take its end by size instead (DF472, DF473: a
// line's length and angle, an arc's sweep and length, a tangent arc's radius and sweep;
// `SegmentSize`), per row, remembered for the window. The fillet at a row's end point opens in a
// popover from its button (DF475). A row is dragged by its grip, moved with Alt+↑/↓ or its
// context menu (DF70: right-click, Shift+F10) and removed by its delete button or Delete on its
// number. A path may have no segments: it then draws nothing until one is added ("Add segment" ▾
// Line, Arc, Tangent arc, DF474: appends, or inserts after the selected row). The row and the
// segment in the flat view select each other. The rows lay out by the panel's width (container
// queries): narrow, X and Y go under the type; a cell's messages span the row (DF471). Every
// commit is one `design.shape.item.update` of the segment (or fillet) list.
// Doc: docs/conventions/ui.md#shape-editor, docs/modes/design-v0.3.md#shape-definition
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import type { ShapeSegment } from '../../../../core/design/shape.dto'
import { maxCornerRadius, smoothingOf } from '../../../../core/design/shape-items'
import { smoothArcRadius, SMOOTH_SWEEP_MAX_DEG } from '../../../../core/geometry/2d/clothoid'
import { lengthText } from '../../messages/shape'
import { joinAt, joinState, makeSmooth } from '../../viewport/bezier-handles'
import { isMarkedCorner, markCorner } from '../../viewport/corner-marks'
import { designMessages } from '../../messages/design'
import type { SegmentEntry } from '../../state/ui-store'
import { shapeMessages } from '../../messages/shape'
import { useShell, useUi } from '../../shell/ShellContext'
import {
  Checkbox,
  ContextMenu,
  DragGrip,
  FieldIcon,
  HelpTipView,
  helpTipSpeech,
  Icon,
  IconButton,
  InspectorGroup,
  isContextMenuKey,
  Menu,
  openContextMenu,
  Popover,
  QuantityInput,
  ReorderStatus,
  SegmentedControl,
  Select,
  Switch,
  Tooltip,
  useReorder,
  type HelpTip,
  type IconName,
  type MenuEntry,
} from '../../ui'
import { defaultUnit } from './model'
import styles from './Design.module.css'
import { CellSupportHost, ItemQuantity, type ItemEditContext } from './ShapeInspector'
import { ArcRadiusBySize, SegmentSizeFields } from './SegmentSize'
import { segmentGeometry, type SegmentEntryMode } from './segment-size'
import { retypeWithCurves } from './curve-model'
import { SmoothingField } from './SmoothingField'
import {
  dragSource,
  dragUpdate,
  endVertex,
  fieldUpdate,
  itemNumbers,
  itemSources,
  newSegment,
  newSegmentEnd,
  retypeSegment,
} from './shape-model'

const t = shapeMessages.segments
const it = shapeMessages.inspector
type Fillet = { vertex: number; radius: string; smooth?: string | undefined }
type TipKey = keyof typeof t.tips | 'start' | 'closed' | 'startFillet'
type SegmentKind = ShapeSegment<string>['kind']

/**
 * DF474: the segment types, in the order "Add segment" and the type select offer them, with their
 * icons; DF478: the cubic Bézier as Curve (shape-curves.md, SCQ1), its conversions in
 * curve-model.ts.
 */
export const SEGMENT_KINDS = [
  'line',
  'arc',
  'tangentArc',
  'bezier',
] as const satisfies readonly SegmentKind[]
type OfferedKind = (typeof SEGMENT_KINDS)[number]
const SEGMENT_ICONS: Record<OfferedKind, IconName> = {
  line: 'seg-line',
  arc: 'seg-arc',
  tangentArc: 'seg-tangent-arc',
  bezier: 'seg-curve',
}
/** A new Curve's control points are written to 1 µm. */
const CONTROL_STEP_MM = 1e-3

/**
 * DF475: a new fillet's radius: 1.6 mm (1/16″, the smallest a 1/8″ end mill turns in, help
 * § Fillets), or nine tenths of the largest the corner takes when that is less.
 */
export function newFilletRadius(max: number | undefined, units: 'mm' | 'inch'): string {
  const base = units === 'mm' ? 1.6 : 1.5875
  const r = max !== undefined && max > 0 && max < base ? max * 0.9 : base
  return units === 'mm' ? String(Math.floor(r * 100) / 100) : String(+(r / 25.4).toFixed(4))
}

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
  const [announcement, setAnnouncement] = useState('')
  const entry = useUi((s) => s.segmentEntry)
  // a segment picked in the flat view: its row scrolls into view (long imported paths, L3-7).
  // Not when the row selected itself by taking focus (a press on its fillet button, its type):
  // scrolling between the press and the release would move the control from under the pointer
  // and lose the click (a partly visible row's fillet popover never opened).
  const focusSelected = useRef<number | null>(null)
  useEffect(() => {
    const own = focusSelected.current === selected
    focusSelected.current = null
    if (selected !== null && !own)
      rows.current.get(selected)?.scrollIntoView?.({ block: 'nearest' })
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
  // DF519: rows are memoised on what they show (`rowSig`); a row kept from an earlier render acts
  // through the latest render's context and actions, never through what it closed over then
  // (a holder of the component's own, not a ref: the render writes it before its rows render)
  const [latest] = useState(() => new Latest())
  const live = useMemo(() => liveContext(() => latest.get().ctx), [latest])
  const L = (): RowApi => latest.get().api
  if (dto.kind !== 'path' || path?.kind !== 'path' || src?.kind !== 'path') return null
  const fillets: Fillet[] = (src.fillets ?? []).map((f) => ({ ...f }))
  const label = it.itemLabel('path', ctx.index + 1)
  const base = `path-${ctx.index}`
  const tipId = (k: TipKey) => `${base}-tip-${k}`

  // DF472: each row's entry mode (by shape, item and row, for the window), the last one chosen
  const modeKey = (k: number) => `${ctx.shape.id}/${ctx.index}/${k}`
  const modeOf = (k: number): SegmentEntryMode => entry.rows[modeKey(k)] ?? 'coords'
  const setEntry = (next: Partial<typeof entry>) =>
    ui.getState().setSegmentEntry({ ...ui.getState().segmentEntry, ...next })
  const setMode = (k: number, mode: SegmentEntryMode) =>
    setEntry({ rows: { ...ui.getState().segmentEntry.rows, [modeKey(k)]: mode }, last: mode })
  /** The rows' modes after the rows moved by `map` (old row → new, or undefined: removed). */
  const remapModes = (map: (k: number) => number | undefined, added?: number) => {
    const rows = { ...ui.getState().segmentEntry.rows }
    const mine: [number, SegmentEntryMode][] = []
    for (let k = 0; k <= n; k++) {
      const m = rows[modeKey(k)]
      delete rows[modeKey(k)]
      const to = map(k)
      if (m !== undefined && to !== undefined) mine.push([to, m])
    }
    for (const [k, m] of mine) rows[modeKey(k)] = m
    if (added !== undefined) rows[modeKey(added)] = ui.getState().segmentEntry.last
    setEntry({ rows })
  }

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
    remapModes((k) => at[k])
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
  // DF488: the shared Remove (the flat view's Delete is the same): its fillet goes, the later ones
  // one vertex down, "Removed segment 2" with Undo, one undo step; refused, nothing moves
  const removeRow = (k: number) => {
    void ctx.removeSegment(k).then((ok) => {
      if (!ok) return
      remapModes((j) => (j === k ? undefined : j > k ? j - 1 : j))
      const focus = Math.min(k, n - 2)
      if (focus >= 0) requestAnimationFrame(() => numbers.current.get(focus)?.focus())
    })
  }
  // DF353: after the selected row (kept in range); the new row is selected only once taken, so a
  // refused add never leaves a selection past the list. DF474: of the chosen type, at the point a
  // line would take (an arc's radius: its chord, so it is valid); it starts in the last entry mode
  const insertAfter = Math.min(selected ?? n - 1, n - 1)
  const addRow = async (kind: OfferedKind) => {
    const after = insertAfter
    const line = newSegment(path, dto, after, ctx.part.units)
    const from = after < 0 ? path.start : path.segments[after]!.to
    const to = newSegmentEnd(path, after, ctx.part.units)
    const chord = Math.hypot(to[0] - from[0], to[1] - from[1])
    const next = [...segments]
    // DF456: a new Curve is the line with its control points at its thirds (drag them to bend it)
    const ref = (axis: 0 | 1) => (after < 0 ? dto.start[axis] : dto.segments[after]!.to[axis])
    const third = (f: number, axis: 0 | 1) =>
      dragSource(ref(axis), from[axis] + (to[axis] - from[axis]) * f, CONTROL_STEP_MM)
    next.splice(
      after + 1,
      0,
      kind === 'line'
        ? line
        : kind === 'bezier'
          ? {
              kind,
              c1: [third(1 / 3, 0), third(1 / 3, 1)],
              c2: [third(2 / 3, 0), third(2 / 3, 1)],
              to: line.to,
            }
          : retypeSegment(line, kind, chord, ctx.part.units),
    )
    // a Curve keeps the fillet at its start (D-se-5: the fillet rounds into the curve)
    const fl = remapFillets((v) => (v > after + 1 ? v + 1 : v))
    if (await ctx.trySend({ segments: next, fillets: fl })) {
      remapModes((k) => (k > after ? k + 1 : k), after + 1)
      onSelect(after + 1)
    }
  }
  const addEntries: MenuEntry[] = SEGMENT_KINDS.map((kind) => ({
    label: t.types[kind],
    icon: <Icon name={SEGMENT_ICONS[kind]} />,
    description: t.addDescriptions[kind],
    // a tangent arc continues the segment before it: none before the first
    disabledReason: kind === 'tangentArc' && insertAfter < 0 ? t.needsBefore : undefined,
    onSelect: () => void addRow(kind),
  }))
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
  /**
   * DF456 (SCQ2): "Make smooth" / "Make corner" at row `k`'s end point, where a Curve meets it:
   * smooth aligns the handles (lengths kept), corner changes nothing but frees the next drag.
   */
  const joinEntries = (k: number): MenuEntry[] => {
    const state = joinState(path, k)
    if (state === undefined) return []
    const at = joinAt(path, k)!.at
    const smooth = state === 'smooth' && !isMarkedCorner(at)
    return [
      {
        label: t.makeSmooth,
        disabled: smooth,
        onSelect: () => L().makeSmoothAt(k),
      },
      {
        label: t.makeCorner,
        disabled: !smooth,
        onSelect: () => markCorner(at),
      },
      'separator',
    ]
  }
  const makeSmoothAt = (k: number) => {
    const after = makeSmooth(path, k)
    if (after === undefined) return
    // a smooth join has no corner: its fillet goes in the same edit (filletNoCorner)
    const v = endVertex(path, k)
    const update = dragUpdate(dto, path, after, CONTROL_STEP_MM)
    ctx.send(
      fillets.some((f) => f.vertex === v)
        ? { ...update, fillets: remapFillets((x) => (x === v ? undefined : x)) }
        : update,
    )
  }
  /** Row `k`'s context menu (DF70): move up / down, remove. */
  const rowMenu = (k: number): MenuEntry[] => {
    const num = k + 1
    return [
      ...joinEntries(k),
      {
        label: t.moveUp(num),
        shortcut: 'Alt+↑',
        disabled: k === 0,
        onSelect: () => L().step(k, -1),
      },
      {
        label: t.moveDown(num),
        shortcut: 'Alt+↓',
        disabled: k === n - 1,
        onSelect: () => L().step(k, 1),
      },
      'separator',
      {
        label: t.remove(num),
        shortcut: 'Delete',
        danger: true,
        onSelect: () => L().removeRow(k),
      },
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

  /**
   * A row's fillet (DF475): its button opens a popover with the on/off switch and the radius
   * (its adjust steps inline: no popover over the popover). Turning it on sets a radius that fits
   * (`newFilletRadius`); typing a radius turns it on. Reserved: Smoothing 0–100 % (smooth corners,
   * shape-curves.md DF458) goes under the radius once core has it (DF479).
   */
  const fillet = (row: number, vertex: number, name: string) => {
    const fi = fillets.findIndex((f) => f.vertex === vertex)
    const on = fi >= 0
    // a new fillet's issues: at its index in the sorted list it is sent in
    const at = fillets.filter((x) => x.vertex < vertex).length
    // a refusal naming the fillet's vertex (`filletVertex`) is shown at its field
    const vertexError = ctx.errors?.byField.get(`fillets.${on ? fi : at}.vertex`)
    const error = on
      ? undefined
      : (ctx.errors?.byField.get(newFilletKey(vertex)) ??
        ctx.errors?.byField.get(`fillets.${at}.radius`) ??
        vertexError)
    const fieldLabel = row < 0 ? it.startFillet : t.cell(row + 1, t.fillet)
    const content = (
      <div className={styles['filletPopover']} data-help-article="shape-editor#fillets">
        <span className={styles['filletSwitch']}>
          <span>{t.fillet}</span>
          <Switch
            label={fieldLabel}
            hideLabel
            checked={on}
            onCheckedChange={(v) =>
              v ? L().turnOnFillet(vertex) : L().setFillet(vertex, undefined)
            }
          />
        </span>
        {on ? (
          <ItemQuantity
            ctx={live}
            path={['fillets', fi, 'radius']}
            stepKind="small"
            label={fieldLabel}
            shownLabel={t.radius}
            icon="corner"
            adjust="inline"
            optional
          />
        ) : (
          <QuantityInput
            label={fieldLabel}
            shownLabel={t.radius}
            kind="length"
            defaultUnit={defaultUnit('length', ctx.part.units)}
            value={undefined}
            stepKind="small"
            optional
            placeholder={it.noneZero}
            adjust="inline"
            info={TIPS[row < 0 ? 'startFillet' : 'fillet']}
            illustration={<FieldIcon name="corner" />}
            messages={error ? [{ id: 'error:fillet', severity: 'error', text: error }] : []}
            {...(ctx.refused?.key === newFilletKey(vertex) ? { pending: ctx.refused.source } : {})}
            onRevert={live.revert}
            onCommit={(v) => {
              if (v !== undefined) L().setFillet(vertex, v.source)
            }}
          />
        )}
        {on && vertexError !== undefined ? (
          <p className={styles['segError']} role="alert">
            {vertexError}
          </p>
        ) : null}
        {on ? (
          // DF479: Smoothing under the radius (smooth corners, shape-curves.md § 2)
          <SmoothingField
            ctx={live}
            path={['fillets', fi, 'smooth']}
            label={t.smoothingOf(fieldLabel)}
            shownLabel={t.smoothing}
            adjust="inline"
          />
        ) : null}
      </div>
    )
    const toggle = (
      <Popover
        label={t.filletOf(row < 0 ? t.startRow : name)}
        title={t.filletOf(row < 0 ? t.startRow : name)}
        content={content}
        align="end"
      >
        <IconButton
          label={row < 0 ? it.startFillet : t.addFillet(name)}
          icon={<Icon name="fillet" />}
          pressed={on}
        />
      </Popover>
    )
    return { toggle }
  }

  const start = closingLine ? fillet(-1, 0, t.startRow) : null
  // DF458: each arc's circle (its sweep and radius, for "min R") and the smoothing in use
  const geometry = segmentGeometry(path)
  const smoothings = smoothingOf(path)
  /** "min R 7.31 mm": the middle radius smoothed arc `k` shrinks to (shape-curves.md § 2). */
  const minRadius = (k: number): string | undefined => {
    const circle = geometry[k]?.circle
    const s = smoothings.find((u) => u.path.join('.') === `segments.${k}.smooth`)?.effective ?? 0
    if (circle === undefined || s <= 0 || circle.sweep >= (SMOOTH_SWEEP_MAX_DEG * Math.PI) / 180)
      return undefined
    const r = smoothArcRadius(circle.sweep, s, circle.radius * Math.tan(circle.sweep / 2))
    return t.minRadius(lengthText(r, ctx.part.units))
  }

  /** Row `k` (DF519: rendered only when its `rowSig` changed; its actions go through `L()`). */
  const renderRow = (k: number): React.JSX.Element => {
    const s = segments[k]!
    const num = k + 1
    const name = t.row(num)
    const vertex = endVertex(path, k)
    // an open path has no fillet at its end; vertex 0 is the start row's with a closing line
    const filletable = (path.closed || k < n - 1) && !(vertex === 0 && closingLine)
    const f = filletable ? fillet(k, vertex, name) : null
    const bad =
      ctx.errors !== undefined &&
      [...ctx.errors.byField.keys()].some((p) => p.startsWith(`segments.${k}.`))
    // a Curve row (DF456) has no size: its end point and control points
    const curve = s.kind === 'bezier'
    const bySize = !curve && modeOf(k) === 'size'
    const sizeFields = bySize ? (
      <SegmentSizeFields
        ctx={live}
        k={k}
        angle={entry.angle}
        onAngleChange={(angle) => L().setEntry({ angle })}
        prefix={(tip, text) => (
          <Prefix tip={tip} tipId={tipId}>
            {text}
          </Prefix>
        )}
        tipId={(tip) => tipId(tip)}
      />
    ) : null
    return (
      <ContextMenu
        key={k}
        label={t.actions(num)}
        items={rowMenu(k)}
        onCloseAutoFocus={(e) => {
          // back to the row's number (a removal or a move focuses its own)
          e.preventDefault()
          numbers.current.get(Math.min(k, L().count - 1))?.focus()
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
          data-mode={modeOf(k)}
          data-selected={selected === k ? '' : undefined}
          data-invalid={bad ? '' : undefined}
          onFocus={() => {
            if (selected === k) return
            focusSelected.current = k
            L().onSelect(k)
          }}
          onContextMenu={() => {
            if (selected !== k) L().onSelect(k)
          }}
        >
          <RowStrip>
            <DragGrip
              title={designMessages.reorder.grip}
              className={styles['segGrip']}
              onPointerDown={(e) => L().grip(k, e)}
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
              onClick={() => L().onSelect(k)}
              onKeyDown={(e) => L().onNumberKey(e, k)}
            >
              {num}
            </button>
            <span className={styles['segType']}>
              <Select
                aria-label={t.cell(num, t.type)}
                aria-describedby={tipId('type')}
                options={SEGMENT_KINDS.map((v) => ({
                  value: v,
                  label: t.types[v],
                }))}
                value={s.kind}
                onValueChange={(kind) => L().retype(k, kind)}
              />
            </span>
            <span className={styles['segActions']}>
              {curve ? null : (
                <IconButton
                  label={t.bySize(num)}
                  icon={<Icon name="measure" />}
                  pressed={bySize}
                  onClick={() => L().setMode(k, bySize ? 'coords' : 'size')}
                />
              )}
              {f?.toggle}
              <IconButton
                label={t.remove(num)}
                icon={<Icon name="delete" />}
                onClick={() => L().removeRow(k)}
              />
            </span>
            {sizeFields ?? (
              <div className={styles['segCoords']}>
                <Coord
                  ctx={live}
                  path={['segments', k, 'to', 0]}
                  prefix={t.short.x}
                  label={t.cell(num, t.x)}
                  tip="end"
                  tipId={tipId}
                />
                <Coord
                  ctx={live}
                  path={['segments', k, 'to', 1]}
                  prefix={t.short.y}
                  label={t.cell(num, t.y)}
                  tip="end"
                  tipId={tipId}
                />
              </div>
            )}
            {s.kind === 'arc' ? (
              <div className={styles['segArc']}>
                {bySize ? (
                  // DF473: by size, R keeps the sweep (the end point follows)
                  <span className={styles['segField']} aria-describedby={tipId('radius')}>
                    <Prefix tip="radius" tipId={tipId}>
                      {t.short.radius}
                    </Prefix>
                    <ArcRadiusBySize ctx={live} k={k} label={t.cell(num, t.radius)} />
                  </span>
                ) : (
                  <Coord
                    ctx={live}
                    path={['segments', k, 'radius']}
                    prefix={t.short.radius}
                    label={t.cell(num, t.radius)}
                    tip="radius"
                    tipId={tipId}
                    stepKind="small"
                  />
                )}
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
                    live.send(fieldUpdate(live.dto, ['segments', k, 'cw'], v === 'cw'))
                  }
                />
                {bySize ? null : (
                  <span className={styles['segLarge']}>
                    <Checkbox
                      id={`${base}-large-${k}`}
                      label={t.cell(num, t.large)}
                      hideLabel
                      aria-describedby={tipId('large')}
                      checked={Boolean(s.large)}
                      onCheckedChange={(v) =>
                        live.send(fieldUpdate(live.dto, ['segments', k, 'large'], v === true))
                      }
                    />
                    <Prefix tip="large" tipId={tipId}>
                      <label htmlFor={`${base}-large-${k}`}>{t.large}</label>
                    </Prefix>
                  </span>
                )}
              </div>
            ) : null}
            {s.kind === 'arc' || s.kind === 'tangentArc' ? (
              // DF458: Smoothing after Large arc; a smoothed arc keeps its ends, so its
              // middle radius shrinks ("min R")
              <div className={styles['segSmooth']}>
                {/* DF514: a short word as X/Y/R have, not the fillet button's glyph */}
                <Prefix tip="smoothing" tipId={tipId}>
                  {t.short.smooth}
                </Prefix>
                <SmoothingField
                  ctx={live}
                  path={['segments', k, 'smooth']}
                  label={t.cell(num, t.smoothing)}
                  compact
                  note={minRadius(k)}
                />
              </div>
            ) : null}
            {s.kind === 'bezier' ? (
              // DF456: the control points C1 and C2 (each X and Y)
              <div className={styles['segCurve']}>
                {(['c1', 'c2'] as const).map((which) => (
                  <span key={which} className={styles['segControl']}>
                    <Prefix tip="control" tipId={tipId}>
                      {t.short[which]}
                    </Prefix>
                    {([0, 1] as const).map((axis) => (
                      <ItemQuantity
                        key={axis}
                        ctx={live}
                        path={['segments', k, which, axis]}
                        stepKind="xy"
                        label={t.cell(num, t.control(which, axis === 0 ? 'X' : 'Y'))}
                        compact
                      />
                    ))}
                  </span>
                ))}
              </div>
            ) : null}
          </RowStrip>
        </li>
      </ContextMenu>
    )
  }

  const retype = (k: number, kind: ShapeSegment<string>['kind']) => {
    if (kind === segments[k]!.kind) return
    // DF456: the closest geometry of the new type, end point kept
    const r = retypeWithCurves(path, segments, dto.segments, k, kind, ctx.part.units)
    const next = [...segments]
    next[k] = r.segment
    // D-se-5: the fillets at its ends stay (C9)
    sendSegments(next)
  }
  const turnOnFillet = (vertex: number) => {
    const item = itemNumbers(dto)
    const max = item === undefined ? undefined : maxCornerRadius(item, vertex)
    setFillet(vertex, newFilletRadius(max, ctx.part.units))
  }
  // the actions reach refs only when a row calls them (an event), never during this render
  // eslint-disable-next-line react-hooks/refs
  latest.set({
    ctx,
    api: {
      count: n,
      onSelect,
      step,
      removeRow,
      setMode,
      setEntry,
      retype,
      setFillet,
      turnOnFillet,
      makeSmoothAt,
      onNumberKey,
      grip: (k, e) => reorder.gripProps(k).onPointerDown(e),
    },
  })
  /** What row `k` shows (DF519): it re-renders only when this changes. */
  const rowSig = (k: number): string => {
    const vertex = endVertex(path, k)
    const fi = fillets.findIndex((f) => f.vertex === vertex)
    const join = joinState(path, k)
    return JSON.stringify([
      segments[k],
      geometry[k - 1],
      geometry[k],
      n,
      path.closed,
      closingLine,
      vertex,
      fi,
      fillets[fi],
      fillets.filter((x) => x.vertex < vertex).length,
      join,
      join === undefined ? undefined : isMarkedCorner(joinAt(path, k)!.at),
      minRadius(k),
      selected === k,
      modeOf(k),
      entry.angle,
      ctx.part.units,
      ctx.index,
      objectId(ctx.errors),
      objectId(ctx.refused),
      reorder.itemProps(k),
    ])
  }
  const closedError = ctx.errors?.byField.get('closed')
  // DF518: a closed path's start where a Curve meets the closing line: Make smooth / corner there
  const startJoin = joinEntries(-1).filter((e) => e !== 'separator')

  return (
    <InspectorGroup
      title={t.title}
      heading={label}
      info={t.tips.type}
      actions={
        // DF474: a dropdown of the segment types, as the Design navigator's Add menu
        <Menu label={t.add} items={addEntries} align="end">
          <IconButton label={t.add} icon={<Icon name="add" />} />
        </Menu>
      }
    >
      <div className={styles['segList']} data-help-article="shape-editor#segments">
        {/* the Start row: the path's first point; never removed (DF320) */}
        <StartMenu label={t.startActions} items={startJoin}>
          <div
            className={styles['segRow']}
            data-start=""
            role="group"
            aria-label={t.startRow}
            data-invalid={closedError !== undefined ? '' : undefined}
            onKeyDown={(e) => {
              // Shift+F10 / the Menu key: the start's menu, at the row (as a segment number's)
              if (startJoin.length === 0 || !isContextMenuKey(e)) return
              e.preventDefault()
              openContextMenu(e.currentTarget)
            }}
          >
            <RowStrip>
              <span className={styles['segStartMark']} aria-hidden="true" />
              <span className={styles['segStartName']}>
                <Prefix tip="start" tipId={tipId}>
                  {t.start}
                </Prefix>
                {n === 0 ? null : (
                  // DF514: no Closed switch before there is a segment to close (the pen's first
                  // point made a shown "Closed" flip off by itself)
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
                )}
              </span>
              <span className={styles['segActions']}>{start?.toggle}</span>
              <div className={styles['segCoords']}>
                <Coord
                  ctx={live}
                  path={['start', 0]}
                  prefix={t.short.x}
                  label={it.startX}
                  tip="start"
                  tipId={tipId}
                />
                <Coord
                  ctx={live}
                  path={['start', 1]}
                  prefix={t.short.y}
                  label={it.startY}
                  tip="start"
                  tipId={tipId}
                />
              </div>
              {closedError !== undefined ? (
                <p className={styles['segError']} role="alert">
                  {closedError}
                </p>
              ) : null}
            </RowStrip>
          </div>
        </StartMenu>
        <ol
          ref={attachList}
          className={`${styles['segRows']} ${reorder.listClass}`}
          aria-label={t.label(label)}
          aria-describedby={`${base}-keys`}
          {...reorder.listProps}
        >
          {segments.map((_, k) => (
            <SegmentRow key={k} k={k} sig={rowSig(k)} render={renderRow} />
          ))}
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

/**
 * A row's cells and, last in the row's grid, its strip: where the cells' support areas render
 * (DF471: errors, the echo and Not applied span the row instead of wrapping under a narrow box).
 */
function RowStrip({ children }: { children: ReactNode }): React.JSX.Element {
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  return (
    <CellSupportHost.Provider value={host}>
      {children}
      <div ref={setHost} className={styles['segSupport']} />
    </CellSupportHost.Provider>
  )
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

/** DF518: the Start row's context menu, only while it has entries (a closed path's start join). */
function StartMenu({
  label,
  items,
  children,
}: {
  label: string
  items: MenuEntry[]
  children: React.ReactElement
}): React.JSX.Element {
  return items.length === 0 ? (
    children
  ) : (
    <ContextMenu label={label} items={items}>
      {children}
    </ContextMenu>
  )
}

/** The actions a memoised row takes, always the latest render's (DF519). */
interface RowApi {
  readonly count: number
  onSelect(k: number): void
  step(k: number, by: -1 | 1): void
  removeRow(k: number): void
  setMode(k: number, mode: SegmentEntryMode): void
  setEntry(next: Partial<SegmentEntry>): void
  retype(k: number, kind: ShapeSegment<string>['kind']): void
  setFillet(vertex: number, radius: string | undefined): void
  turnOnFillet(vertex: number): void
  makeSmoothAt(k: number): void
  onNumberKey(e: KeyboardEvent<HTMLButtonElement>, k: number): void
  grip(k: number, e: ReactPointerEvent): void
}

/**
 * DF519: one row, rendered again only when its signature changes (a drag's commit on a
 * 160-segment path re-rendered every row: ≈ 270 ms a move in the app).
 */
const SegmentRow = memo(
  function SegmentRow({
    k,
    render,
  }: {
    k: number
    sig: string
    render(k: number): React.JSX.Element
  }): React.JSX.Element {
    return render(k)
  },
  (a, b) => a.k === b.k && a.sig === b.sig,
)

/**
 * DF519: an item context that always reads the latest render's (a memoised row's fields commit
 * against the stored item as it is now, not as it was when the row last rendered).
 */
function liveContext(get: () => ItemEditContext): ItemEditContext {
  return {
    get part() {
      return get().part
    },
    get shape() {
      return get().shape
    },
    get index() {
      return get().index
    },
    get dto() {
      return get().dto
    },
    get errors() {
      return get().errors
    },
    get refused() {
      return get().refused
    },
    send: (...a) => get().send(...a),
    revert: () => get().revert(),
    trySend: (...a) => get().trySend(...a),
    removeSegment: (k) => get().removeSegment(k),
    cancelGesture: (g) => get().cancelGesture(g),
  }
}

/** A number per object (errors, a refused field): its identity in a row's signature. */
const ids = new WeakMap<object, number>()
let nextId = 1
function objectId(o: object | undefined): number {
  if (o === undefined) return 0
  let id = ids.get(o)
  if (id === undefined) ids.set(o, (id = nextId++))
  return id
}

/** DF519: the latest render's context and row actions (written by each render, read by rows). */
class Latest {
  private value: { ctx: ItemEditContext; api: RowApi } | undefined
  set(value: { ctx: ItemEditContext; api: RowApi }): void {
    this.value = value
  }
  get(): { ctx: ItemEditContext; api: RowApi } {
    return this.value!
  }
}
