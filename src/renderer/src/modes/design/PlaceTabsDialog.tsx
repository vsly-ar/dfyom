// "Place tabs…" (DF676): one dialog to lay out a profile's tabs. Layout Evenly (count), Spacing
// (every so many mm along the loop: the count from the loop length), Sides (per checked straight
// side) or Custom (free positions); width and thickness; a flat outline of the loop with the tabs
// as the cut would place them (the count rule with TB1 relocation, `ProfileTabs.resolve`), the
// ones that hold nothing in --warning. A click on the outline adds a tab, a click on a tab removes
// it, a drag moves it (kept off its neighbours): each turns the layout into Custom. Focused tabs
// move with the arrow keys and go with Delete. Apply sends one profile update (one undo step);
// nothing is sent before. Doc: docs/conventions/ui.md#place-tabs-dialog-df676
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { fieldContext } from '../../../../core/design/operation'
import type { OperationDTO } from '../../../../core/design/part.dto'
import { quantityFromSource } from '../../../../core/expression/quantity'
import type { ReferenceResolver } from '../../../../core/expression/evaluate'
import { chainBounds } from '../../../../core/geometry/2d/model'
import type { Vec2 } from '../../../../core/geometry/model'
import type { Quantity } from '../../../../core/quantity/quantity'
import { None } from '../../../../shared/result'
import { designMessages } from '../../messages/design'
import { lengthSource } from '../../messages/dfm'
import { lengthText } from '../../messages/shape'
import {
  Button,
  Checkbox,
  Dialog,
  Field,
  FieldIcon,
  Icon,
  QuantityInput,
  SegmentedControl,
} from '../../ui'
import { chainPath, fitView, toScreen, toShape } from '../../viewport/flat-view'
import styles from './Design.module.css'
import { defaultUnit, quantityOf } from './model'
import type { OperationFieldsContext } from './OperationFields'
import {
  layoutSettings,
  spacingCount,
  straightSides,
  tabsOverlap,
  type TabLayout,
} from './place-tabs-model'
import { settleTabKeyRun } from './tab-key-run'
import { clampTab, distanceAlong, pointAlong, type ProfileTabs } from './tabs-model'
import { tabQuad } from './useTabMarkers'

const tt = designMessages.inspector.tabs
const tp = tt.place
const tips = designMessages.inspector.tips

type ProfileDTO = Extract<OperationDTO, { kind: 'profile' }>
type Kind = TabLayout['kind']

/** The outline's drawing box (px). */
const BOX = { w: 560, h: 280 }
/** A click this close to the loop (px) adds a tab there. */
const HIT_PX = 10

/** Plain numbers only: the dialog's fields take no references. */
const NO_REFS: ReferenceResolver = { resolve: () => None }

const mod = (x: number, m: number): number => (m > 0 ? ((x % m) + m) % m : 0)

export interface PlaceTabsDialogProps {
  readonly ctx: OperationFieldsContext
  readonly tabs: ProfileTabs
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

export function PlaceTabsDialog(props: PlaceTabsDialogProps): React.JSX.Element {
  // a fresh form per opening: it starts from the profile as it is
  return props.open && props.ctx.op.kind === 'profile' ? <PlaceTabsForm {...props} /> : <></>
}

function PlaceTabsForm({ ctx, tabs: t, open, onOpenChange }: PlaceTabsDialogProps) {
  const op = ctx.op as ProfileDTO
  const unit = defaultUnit('length', ctx.units)
  const countOf = (n: number): Quantity | undefined => {
    const q = quantityFromSource(String(n), fieldContext('scalar', ctx.units), NO_REFS)
    return q.isOk() ? q.unwrap() : undefined
  }
  const lengthOf = (mm: number): Quantity | undefined => {
    const q = quantityFromSource(
      lengthSource(mm, ctx.units),
      fieldContext('length', ctx.units),
      NO_REFS,
    )
    return q.isOk() ? q.unwrap() : undefined
  }

  const [kind, setKind] = useState<Kind>(t.entered ? 'custom' : 'evenly')
  const [hasCustom, setHasCustom] = useState(t.entered)
  const storedCount = quantityOf(op.tabs.count)?.canonical ?? t.centres.length
  const [count, setCount] = useState(() => Math.max(0, Math.round(storedCount)))
  const [every, setEvery] = useState(() =>
    t.centres.length > 0 ? t.length / t.centres.length : t.length / 4,
  )
  const [perSide, setPerSide] = useState(1)
  const [width, setWidth] = useState(() => quantityOf(op.tabs.width))
  const [thickness, setThickness] = useState(() => quantityOf(op.tabs.thickness))
  const widthMm = width?.canonical ?? t.width
  const sides = straightSides(t, widthMm)
  const [chosen, setChosen] = useState<number[]>(() => {
    // the front and back sides to begin with (the lid's held sides, TB1)
    const fb = sides.filter((s) => s.facing === 'front' || s.facing === 'back')
    return (fb.length > 0 ? fb : sides).map((s) => s.element)
  })
  const [positions, setPositions] = useState<number[]>(() => [...t.centres])

  const layout: TabLayout =
    kind === 'evenly'
      ? { kind, count }
      : kind === 'spacing'
        ? { kind, every }
        : kind === 'sides'
          ? { kind, sides: chosen, perSide }
          : { kind, positions }
  const settings = layoutSettings(t, layout, widthMm)
  const preview = t.resolve?.(settings) ?? {
    centres: 'positions' in settings ? [...settings.positions] : [...t.centres],
    unheld: [],
  }
  const centres = preview.centres
  const overlap = tabsOverlap(centres, widthMm, t.length)

  /** Turn the layout into Custom with these positions. */
  const toCustom = (next: number[]) => {
    setPositions(next)
    setHasCustom(true)
    setKind('custom')
  }

  // --- the outline
  const view = fitView(chainBounds(t.chain.elements), BOX.w, BOX.h, 0.08)
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<{ index: number; moved: boolean } | null>(null)
  const pointerAt = (e: PointerEvent): Vec2 => {
    const r = svgRef.current!.getBoundingClientRect()
    return toShape(view, [
      ((e.clientX - r.left) * BOX.w) / r.width,
      ((e.clientY - r.top) * BOX.h) / r.height,
    ])
  }
  const nearLoop = (q: Vec2): boolean => {
    const s = distanceAlong(t.chain, q)
    const at = pointAlong(t, mod(s, t.length))
    if (at === undefined) return false
    return Math.hypot(at.point[0] - q[0], at.point[1] - q[1]) * view.scale <= HIT_PX
  }

  const removeTab = (i: number) => toCustom(centres.filter((_, k) => k !== i))
  const moveTab = (i: number, s: number) => {
    const next = [...centres]
    next[i] = clampTab(centres, i, s, widthMm, t.length)
    toCustom(next)
  }

  const onTabDown = (e: PointerEvent, index: number) => {
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    drag.current = { index, moved: false }
  }
  const onMove = (e: PointerEvent) => {
    const d = drag.current
    if (d === null) return
    d.moved = true
    moveTab(d.index, distanceAlong(t.chain, pointerAt(e)))
  }
  const onTabUp = (e: PointerEvent, index: number) => {
    e.stopPropagation()
    const d = drag.current
    drag.current = null
    if (d !== null && !d.moved) removeTab(index)
  }
  const onOutlineClick = (e: PointerEvent) => {
    if (drag.current !== null) return
    const q = pointerAt(e)
    if (!nearLoop(q)) return
    const s = mod(distanceAlong(t.chain, q), t.length)
    if (tabsOverlap([...centres, s], widthMm, t.length)) return
    toCustom([...centres, s])
  }
  const onTabKey = (e: KeyboardEvent, i: number) => {
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      removeTab(i)
      return
    }
    const dir =
      e.key === 'ArrowRight' || e.key === 'ArrowUp'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowDown'
          ? -1
          : 0
    if (dir === 0) return
    e.preventDefault()
    const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1
    moveTab(i, centres[i]! + dir * step)
  }
  const toggleSide = (element: number) =>
    setChosen((c) => (c.includes(element) ? c.filter((x) => x !== element) : [...c, element]))

  // --- apply
  const apply = async () => {
    await settleTabKeyRun(op.id)
    const tabsArgs: Record<string, unknown> = {}
    if (width !== undefined) tabsArgs['width'] = width.source
    if (thickness !== undefined) tabsArgs['thickness'] = thickness.source
    if ('count' in settings) {
      tabsArgs['positions'] = null
      tabsArgs['count'] =
        settings.count === storedCount ? op.tabs.count.source : String(settings.count)
    } else if (settings.positions.length === 0) {
      tabsArgs['positions'] = null
      tabsArgs['count'] = '0'
    } else {
      tabsArgs['positions'] = settings.positions.map((c) => lengthSource(c, ctx.units))
    }
    ctx.send(
      { tabs: tabsArgs },
      'positions' in tabsArgs && tabsArgs['positions'] !== null ? 'tabs.positions' : 'tabs.count',
    )
    onOpenChange(false)
  }

  const kinds: { value: Kind; label: string; disabled?: boolean }[] = [
    { value: 'evenly', label: tp.evenly },
    { value: 'spacing', label: tp.spacing },
    { value: 'sides', label: tp.sides, disabled: sides.length === 0 },
    ...(hasCustom ? [{ value: 'custom' as const, label: tp.custom }] : []),
  ]
  const n = centres.length
  const start = pointAlong(t, 0)
  const chosenSet = new Set(kind === 'sides' ? chosen : [])

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={tp.title(op.name)}
      description={tp.description}
      about={{ label: tp.about, more: { article: 'tabs', anchor: 'place-tabs' } }}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>{tp.cancel}</Button>
          <Button
            variant="primary"
            icon={<Icon name="tabs" />}
            disabled={overlap || width === undefined || thickness === undefined}
            onClick={() => void apply()}
          >
            {tp.apply}
          </Button>
        </>
      }
    >
      <div className={styles['placeTabs']}>
        <Field label={tp.layout} kind="toggle">
          <SegmentedControl
            label={tp.layout}
            size="sm"
            options={kinds}
            value={kind}
            onValueChange={(k) => {
              // Custom starts from what is shown
              if (k === 'custom' && kind !== 'custom') setPositions([...centres])
              setKind(k)
            }}
          />
        </Field>
        <div className={styles['placeTabsFields']}>
          {kind === 'evenly' ? (
            <QuantityInput
              label={tp.count}
              kind="scalar"
              defaultUnit="1"
              value={countOf(count)}
              stepKind="count"
              stepKey="profile.tabs.place.count"
              info={tips.tabsCount}
              illustration={<FieldIcon name="tabs" />}
              onCommit={(q) => setCount(Math.max(0, Math.round(q.canonical)))}
            />
          ) : null}
          {kind === 'spacing' ? (
            <QuantityInput
              label={tp.every}
              kind="length"
              defaultUnit={unit}
              value={lengthOf(every)}
              stepKind="xy"
              stepKey="profile.tabs.place.every"
              illustration={<FieldIcon name="tabs" />}
              onCommit={(q) => q.canonical > 0 && setEvery(q.canonical)}
              messages={[
                {
                  id: 'apart',
                  severity: 'info',
                  text: tp.apart(
                    spacingCount(t.length, every),
                    lengthText(t.length / spacingCount(t.length, every), ctx.units),
                  ),
                },
              ]}
            />
          ) : null}
          {kind === 'sides' ? (
            <QuantityInput
              label={tp.perSide}
              kind="scalar"
              defaultUnit="1"
              value={countOf(perSide)}
              stepKind="count"
              stepKey="profile.tabs.place.perSide"
              illustration={<FieldIcon name="tabs" />}
              onCommit={(q) => setPerSide(Math.max(1, Math.round(q.canonical)))}
            />
          ) : null}
          <QuantityInput
            label={designMessages.inspector.tabsWidth}
            kind="length"
            defaultUnit={unit}
            value={width}
            stepKind="small"
            stepKey="profile.tabs.width"
            info={tips.tabsWidth}
            illustration={<FieldIcon name="tabWidth" />}
            onCommit={setWidth}
          />
          <QuantityInput
            label={designMessages.inspector.tabsThickness}
            kind="length"
            defaultUnit={unit}
            value={thickness}
            stepKind="depth"
            stepKey="profile.tabs.thickness"
            info={tips.tabsThickness}
            illustration={<FieldIcon name="tabThickness" />}
            onCommit={setThickness}
          />
        </div>
        {kind === 'sides' ? (
          <div className={styles['placeTabsSides']} role="group" aria-label={tp.sides}>
            {sides.map((s) => (
              <Checkbox
                key={s.element}
                label={`${tp.side(s.facing, s.ordinal)} · ${lengthText(s.length, ctx.units)}`}
                checked={chosen.includes(s.element)}
                onCheckedChange={() => toggleSide(s.element)}
              />
            ))}
          </div>
        ) : null}
        {kind === 'sides' && sides.length === 0 ? (
          <p className={styles['tabIssue']}>{tp.noSides}</p>
        ) : null}
        <svg
          ref={svgRef}
          className={styles['placeTabsOutline']}
          viewBox={`0 0 ${BOX.w} ${BOX.h}`}
          role="group"
          aria-label={tp.outline}
          onPointerMove={onMove}
          onPointerUp={onOutlineClick}
        >
          <path
            d={chainPath(view, t.chain.elements, t.closed)}
            className={styles['placeTabsLoop']}
          />
          {kind === 'sides'
            ? sides.map((s) => {
                const e = t.chain.elements[s.element]!
                const a = toScreen(view, e.a)
                const b = toScreen(view, e.b)
                return (
                  <line
                    key={s.element}
                    x1={a[0]}
                    y1={a[1]}
                    x2={b[0]}
                    y2={b[1]}
                    className={styles['placeTabsSide']}
                    data-chosen={chosenSet.has(s.element) || undefined}
                    onPointerUp={(ev) => {
                      ev.stopPropagation()
                      if (drag.current === null) toggleSide(s.element)
                    }}
                  />
                )
              })
            : null}
          {start !== undefined ? (
            <StartMark
              at={toScreen(view, start.point)}
              tangent={[start.tangent[0], -start.tangent[1]]}
            />
          ) : null}
          {centres.map((c, i) => {
            const quad = tabQuad({ ...t, width: widthMm }, mod(c, t.length))
            if (quad === undefined) return null
            const pts = quad.map((p) => toScreen(view, p).join(',')).join(' ')
            return (
              <polygon
                key={i}
                points={pts}
                tabIndex={0}
                role="button"
                aria-label={tt.at(i + 1, lengthText(mod(c, t.length), ctx.units))}
                className={styles['placeTabsTab']}
                data-unheld={preview.unheld.includes(i) || undefined}
                onPointerDown={(e) => onTabDown(e, i)}
                onPointerUp={(e) => onTabUp(e, i)}
                onKeyDown={(e) => onTabKey(e, i)}
              />
            )
          })}
        </svg>
        <p className={styles['tabIssue']} data-severity={overlap ? 'error' : undefined}>
          {overlap ? tp.overlap : tp.summary(n, preview.unheld.length)}
        </p>
      </div>
    </Dialog>
  )
}

/** The loop's start point: an open circle with a tick along the direction (screen frame). */
function StartMark({ at, tangent }: { at: Vec2; tangent: Vec2 }): React.JSX.Element {
  const r = 5
  return (
    <g className={styles['placeTabsStart']} aria-hidden="true">
      <circle cx={at[0]} cy={at[1]} r={r} />
      <line
        x1={at[0] + tangent[0] * r}
        y1={at[1] + tangent[1] * r}
        x2={at[0] + tangent[0] * (r + 9)}
        y2={at[1] + tangent[1] * (r + 9)}
      />
    </g>
  )
}
