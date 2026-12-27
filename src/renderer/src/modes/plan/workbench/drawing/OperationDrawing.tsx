// The Plan operation drawing (v0.7 PW9, proposal § 2D drawing view): a drawing sheet of the
// selected operation's shown pass in its setup's WCS, a plan view (top) over a section strip that
// shares its X (its Z has its own scale, labelled when it differs), drawn from the toolpaths
// (drawing-model.ts): the material the operation removes as the tool's swept area, the pass's
// moves by role, the operation's other passes thin, a shared pass's other targets faint in a
// dashed box; the pass type's dimensions, ISO style, each at its rule offset until dragged
// (stored on the plan operation, `drawing`, one undo step per drag; a right-click resets it) and
// edited in place by a double-click on its value (the dock's write path). The paper (fit, wheel
// zoom, pan, grid) is the shared FlatCanvas. Labels only; sentences under (i).
// AC6: the engagement overlay (a toolbar toggle, shown for a pass that measured its engagement):
// the shown pass's cutting moves coloured by the angle the generator recorded against the pass's
// limit, the other layers quiet, a legend with each band's share of the cut.
// Doc: docs/plans/proposal-plan-workbench.md#2d-drawing-view, #implementation-pw9,
// docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes
import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { fieldContext } from '../../../../../../core/design/operation'
import { hasOwnTool, isCutType } from '../../../../../../core/plan/passes/fields'
import { isDecorType, isLaserType } from '../../../../../../core/plan/passes/model'
import { operationPasses, passesHere } from '../../../../../../core/plan/passes/persisted'
import type { PassArg } from '../../../../../../core/plan/passes/edit'
import type { PlanDTO, PlanOperationDTO } from '../../../../../../core/plan/plan.dto'
import { loadMachiningPlan } from '../../../../../../core/plan/plan'
import type { ProjectDoc } from '../../../../../../core/project/document'
import { Quantity } from '../../../../../../core/quantity/quantity'
import type { Toolpath } from '../../../../../../core/toolpath/model'
import { lengthSource } from '../../../../messages/dfm'
import { drawingMessages as m } from '../../../../messages/drawing'
import { planTip } from '../../../../messages/plan-help'
import { findingText, findingTitle, planMessages } from '../../../../messages/plan'
import {
  Button,
  ContextMenu,
  Icon,
  LabelInfo,
  Toolbar,
  ToolbarButton,
  useReducedMotion,
  useShowWhy,
  type MenuItem,
} from '../../../../ui'
import { dimHeads } from '../../../../ui/explain'
import {
  FlatGrid,
  useElementSize,
  useFlatViewport,
  type Size,
} from '../../../../viewport/FlatCanvas'
import { fitView } from '../../../../viewport/flat-view'
import { beamToolpaths } from '../../laser-scene'
import {
  blockingErrors,
  findingNames,
  laserDrawn,
  loadedPlanOf,
  type PlanOperationView,
  setupOf,
} from '../../model'
import { ZOOM_IN_SHORTCUT, ZOOM_OUT_SHORTCUT } from '../../../../viewport/canvas-zoom'
import { viewportMessages } from '../../../../messages/viewport'
import { useRegion2d } from '../../../../shell/ShellContext'
import { usePlanData, usePlanState, usePlanStore } from '../../plan-store'
import { useOperationUpdate } from '../../useOperationUpdate'
import type { PassRow } from '../workbench-model'
import { useDecorRelief } from './useDecorRelief'
import {
  bandTops,
  dragDelta,
  draggedOffset,
  engagementBand,
  engagementShares,
  ENGAGEMENT_BANDS,
  EXT_GAP_PX,
  EXT_OVERRUN_PX,
  resetPosition,
  sectionScale,
  movesBeside,
  movesOfPass,
  passDimensions,
  placeDimensions,
  planBox,
  ruleOffsets,
  sectionBox,
  unionBox,
  wallMoves,
  type Box2,
  type Dimension,
  type DrawSegment,
  type DrawingView,
  type EngagementBand,
  type PassMoves,
  type PlacedDimension,
  type Pt,
  type ViewScales,
} from './drawing-model'
import { useDrawingToolpaths } from './useDrawingToolpaths'
import { EXPLAIN_ENTRIES, explainMarks, type ExplainMarks } from './explain-overlay'
import { segmentsPath } from './segments-path'
import styles from './OperationDrawing.module.css'

/** A press that moves less than this (px) is a click (ui.md). */
const CLICK_PX = 4
/**
 * The section strip: padding above its top and below its lowest level, px; its share of the
 * sheet's height, at least `SECTION_MIN` px and at most `SECTION_MAX_SHARE` (its own Z scale fits
 * the depth into it, `sectionScale`).
 */
const SECTION_PAD = 28
const SECTION_SHARE = 0.3
const SECTION_MIN = 150
const SECTION_MAX_SHARE = 0.42

const EMPTY: PassMoves = { segments: [], drills: [], helix: undefined, entry: undefined }

/** AC6: the engagement overlay's state, kept for the window (a pass switch or remount keeps it). */
let overlayOn = false
/** PW16: the explain overlay's state for the window, toggled under a Show why setting; until
 * toggled (or once the setting changes), the setting's. */
let explainOn: { on: boolean; showWhy: boolean } | undefined

export interface OperationDrawingProps {
  readonly doc: ProjectDoc
  readonly plan: PlanDTO
  readonly op: PlanOperationDTO
  readonly view: PlanOperationView | undefined
  /** The pass shown (the dock's choice). */
  readonly pass: PassRow | undefined
  readonly passName: string | undefined
  readonly operationName: string
  readonly setupName: string | undefined
  readonly insetRight: number
  /** PW10: the left half of the split (the 3D view beside it). */
  readonly split?: boolean
}

export function OperationDrawing(props: OperationDrawingProps): React.JSX.Element {
  const { doc, plan, op, view, pass } = props
  const units = doc.unitSystem
  const region2d = useRegion2d()
  const data = usePlanData(plan.id)
  const planStore = usePlanStore()
  const generating = usePlanState((s) => s.generating !== undefined)
  // DF305: this operation's errors block Generate here (the others' are skipped); DF650: the
  // empty sheet names the first in place of Generate (its sentence under the (i))
  const blocking = blockingErrors(data?.warnings ?? [], plan, op.id)[0]
  const passes = operationPasses(plan, op)
  const dto = passes.find((p) => p.id === pass?.id)
  // the pass as this setup cuts it: in a later tile its targets are the copies (DF1374)
  const setup = setupOf(plan, op.id)
  const here = setup && passesHere(plan, setup).find((p) => p.id === pass?.id)
  const targets = here?.targets.map((t) => t.op) ?? [op.id]
  const tps = useDrawingToolpaths(plan.id, data, op.id, dto ?? pass, targets)
  const loaded = loadedPlanOf(doc, plan)
  const toolD = (id: string | undefined) =>
    id === undefined ? 0 : (loaded?.tools.get(id)?.diameter.canonical ?? 0)
  const drawnOnly = laserDrawn(plan, op)
  const opRadius = drawnOnly ? 0 : toolD(op.tool) / 2
  // PW14: a decorative pass is drawn as a roughing pass: its own operation's toolpath and tool
  // LZ6: a laser pass is drawn where its beam runs, with the cut beside it (none: instead of it)
  const beams = useMemo(() => {
    if (!isLaserType(pass?.type ?? 'clear') && !laserDrawn(plan, op)) return undefined
    const r = loadMachiningPlan(plan, units, 'plan laser drawing')
    return r.isOk() ? beamToolpaths(r.unwrap(), region2d) : undefined
  }, [plan, op, pass?.type, units, region2d])
  const lasered = pass !== undefined && isLaserType(pass.type)
  const roughing = pass !== undefined && (hasOwnTool(dto ?? pass) || lasered)
  const ownTool = dto?.tool ?? (pass?.type === 'skin' ? op.tool : undefined)
  const radius = lasered ? 0 : roughing ? toolD(ownTool) / 2 : opRadius
  const cuttingId = passes.find((p) => isCutType(p.type) && p.enabled)?.id

  // ── the moves ────────────────────────────────────────────────────────────────────────────
  const own = drawnOnly ? beams?.get(op.id) : tps.own?.toolpath
  const fill = view?.laserFill === undefined ? undefined : beams?.get(view.laserFill)
  const shownTp = lasered ? (drawnOnly ? own : fill) : roughing ? tps.rough?.toolpath : own
  const passId = pass?.id
  const passType = pass?.type
  // PW14b: a decorative pass's relief (its pattern shaded) under its toolpath
  const decorTool = pass !== undefined && isDecorType(pass.type) ? dto?.tool : undefined
  const decorLib = decorTool === undefined ? undefined : loaded?.tools.get(decorTool)
  const relief = useDecorRelief(decorTool === undefined ? undefined : shownTp, decorLib, decorTool)
  const others = tps.others
  const cuttingType = passes.find((p) => p.id === cuttingId)?.type
  // alpha PF2: made again only when something of it changes, not with each render
  const model = useMemo(
    () =>
      sheetModel({
        shownTp,
        own,
        roughing,
        passId,
        passType,
        cuttingType,
        others,
        radius,
        opRadius,
      }),
    [shownTp, own, roughing, passId, passType, cuttingType, others, radius, opRadius],
  )

  // ── layout: the plan view over the section strip ─────────────────────────────────────────
  const rootRef = useRef<HTMLDivElement>(null)
  const size = useElementSize(rootRef)
  const planBounds = grow(model.plan, Math.max(radius, opRadius))
  const depth = model.section === undefined ? 0 : model.section.max[1] - model.section.min[1]
  // the strip: its share, more (up to its most) when the depth at the first fit's plan scale
  // needs it (it stays while the user zooms)
  const sectionHeight = (() => {
    const probe = fitView(
      planBounds,
      Math.max(size.width - props.insetRight, size.width / 3),
      size.height * (1 - SECTION_MAX_SHARE),
    )
    const wanted = Math.max(size.height * SECTION_SHARE, depth * probe.scale + 2 * SECTION_PAD)
    return Math.round(Math.min(size.height * SECTION_MAX_SHARE, Math.max(SECTION_MIN, wanted)))
  })()
  const planSize: Size = { width: size.width, height: Math.max(80, size.height - sectionHeight) }
  const flat = useFlatViewport({
    rootRef,
    size: planSize,
    bounds: planBounds,
    insetRight: props.insetRight,
    refitKey: `${op.id}:${pass?.id ?? ''}`,
    fitWhen: model.plan !== undefined,
  })
  const v = flat.view
  const zTop = model.section?.max[1] ?? 0
  const secTop = planSize.height
  // the section shares the plan view's X; its Z is the plan's scale unless a deep level would
  // run past the strip (then the strip's, labelled)
  const zs = sectionScale(v.scale, depth, sectionHeight, SECTION_PAD)
  const scales: ViewScales = { plan: [v.scale, v.scale], section: [v.scale, zs.scale] }
  const place: Readonly<Record<DrawingView, Place>> = {
    plan: { view: 'plan', x0: v.ox, y0: v.oy, sx: v.scale, sy: v.scale },
    section: {
      view: 'section',
      x0: v.ox,
      y0: secTop + SECTION_PAD + zTop * zs.scale,
      sx: v.scale,
      sy: zs.scale,
    },
  }
  const toScreenIn = (where: DrawingView, p: Pt): Pt => {
    const { x0, y0, sx, sy } = place[where]
    return [x0 + p[0] * sx, y0 - p[1] * sy]
  }

  // ── dimensions: rule or stored offset, a live drag ───────────────────────────────────────
  const update = useOperationUpdate(plan, op, view?.kind)
  const [drag, setDrag] = useState<{
    key: string
    view: DrawingView
    down: Pt
    from: Pt
    offset: Pt
    moved: boolean
  } | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  /** The dimension the context menu was opened on. */
  const [menuKey, setMenuKey] = useState<string | null>(null)
  const name = (d: Dimension): string =>
    d.dim === 'allowance'
      ? pass?.type === 'floor'
        ? m.floorAllowance
        : m.wallsAllowance
      : m.dim[d.dim]
  const valueText = (d: Dimension) => m.value(d.value, units, d.dim === 'helixD')
  const rule = ruleOffsets(model.dims, scales)
  const positions = drag?.moved === true ? { ...op.drawing, [drag.key]: drag.offset } : op.drawing
  const placed = placeDimensions(model.dims, positions, rule, {
    scales,
    boxes: { plan: model.plan, section: model.section },
    textPx: (d) => textWidth(valueText(d)),
  })
  const resetDim = (key: string) => {
    if (op.drawing?.[key] === undefined) return
    void update.send('plan.operation.update', { drawing: resetPosition(key) })
  }

  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = rootRef.current?.getBoundingClientRect()
    return [e.clientX - (r?.left ?? 0), e.clientY - (r?.top ?? 0)]
  }
  const onDimDown = (e: PointerEvent, p: PlacedDimension) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    setDrag({
      key: p.dimension.key,
      view: p.dimension.view,
      down: local(e),
      from: p.offset,
      offset: p.offset,
      moved: false,
    })
    rootRef.current?.focus({ preventScroll: true })
  }
  const onPointerMove = (e: PointerEvent) => {
    const d = drag
    if (d !== null) {
      const at = local(e)
      const dx = at[0] - d.down[0]
      const dy = at[1] - d.down[1]
      if (!d.moved && Math.hypot(dx, dy) < CLICK_PX) return
      setDrag({
        ...d,
        moved: true,
        offset: draggedOffset(d.from, dragDelta(dx, dy, scales[d.view])),
      })
      return
    }
    flat.movePan(local(e))
  }
  const onPointerUp = () => {
    const d = drag
    flat.endPan()
    if (d === null) return
    setDrag(null)
    if (!d.moved) {
      setSelected(d.key)
      return
    }
    setSelected(d.key)
    void update.send('plan.operation.update', { drawing: { [d.key]: [d.offset[0], d.offset[1]] } })
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && drag !== null) {
      e.preventDefault()
      e.stopPropagation()
      setDrag(null)
      return
    }
    if (
      (e.key === 'f' || e.key === 'F') &&
      e.target === e.currentTarget &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      e.preventDefault()
      flat.fit()
    }
  }

  // ── in-place edit ────────────────────────────────────────────────────────────────────────
  const commitEdit = (d: Dimension, text: string): boolean => {
    const q = Quantity.parse(text, fieldContext('length', units))
    if (q.isErr() || q.unwrap().canonical <= 0 || pass === undefined || d.edit === undefined)
      return false
    const src = lengthSource(q.unwrap().canonical, units)
    const arg: PassArg =
      d.edit.kind === 'feed'
        ? { id: pass.id, feeds: { overrides: { [d.edit.field]: src } } }
        : { id: pass.id, params: { [d.edit.key]: src } }
    update.passes([arg])
    return true
  }
  const editValue = (d: Dimension): number => {
    const e = d.edit
    if (e === undefined) return d.value
    if (e.kind === 'feed') {
      const f = view?.feeds[e.field]
      return pass !== undefined && pass.id === cuttingId && f != null ? f.value : d.value
    }
    const s = view?.strategy[e.key]
    return typeof s === 'number' && !roughing ? s : d.value
  }

  const reduced = useReducedMotion()
  const summaryId = useId()
  // ── AC6: the engagement overlay ──────────────────────────────────────────────────────────
  const [engagementOn, setEngagementOn] = useState(overlayOn)
  const limit = model.shown.engagementLimit
  const overlay = engagementOn && limit !== undefined && shownTp !== undefined
  const shares = useMemo(
    () => (overlay ? engagementShares(model.shown) : undefined),
    [overlay, model.shown],
  )
  // ── PW16: the explain overlay ────────────────────────────────────────────────────────────
  const showWhy = useShowWhy()
  const [explainShown, setExplainShown] = useState(
    explainOn !== undefined && explainOn.showWhy === showWhy ? explainOn.on : showWhy,
  )
  // a change of the setting applies at once
  const [explainFrom, setExplainFrom] = useState(showWhy)
  if (explainFrom !== showWhy) {
    setExplainFrom(showWhy)
    setExplainShown(showWhy)
  }
  const explained = explainShown && shownTp !== undefined
  const marks = useMemo(
    () => (explained ? explainMarks(model.shown) : undefined),
    [explained, model.shown],
  )
  const menuDim = placed.find((p) => p.dimension.key === menuKey)
  const menuItems: MenuItem[] =
    menuDim === undefined
      ? []
      : [
          ...(menuDim.dimension.edit !== undefined
            ? [{ label: m.edit, onSelect: () => setEditing(menuDim.dimension.key) }]
            : []),
          {
            label: m.resetPosition,
            onSelect: () => resetDim(menuDim.dimension.key),
            disabled: !menuDim.stored,
            disabledReason: menuDim.stored ? undefined : m.resetReason,
          },
        ]
  const outdated = (tps.own?.outdated ?? false) || (roughing && (tps.rough?.outdated ?? false))
  const nothing = shownTp === undefined
  const shared = (dto?.targets.length ?? 1) > 1
  const union = shared ? unionBox([planBox(model.shown), ...model.others.map(planBox)]) : undefined
  const editingDim = placed.find((p) => p.dimension.key === editing)

  /** A drill cycle's hole in the plan view: the tool's circle and its centre lines. */
  const holes = (moves: PassMoves) => (
    <>
      {moves.drills.map((d, i) => {
        const c = toScreenIn('plan', d.at)
        const r = Math.max(3, radius * v.scale)
        return (
          <g key={i} className={styles['hole']}>
            <circle cx={c[0]} cy={c[1]} r={r} />
            <path
              d={`M${c[0] - r - 4} ${c[1]}H${c[0] + r + 4}M${c[0]} ${c[1] - r - 4}V${c[1] + r + 4}`}
            />
          </g>
        )
      })}
    </>
  )
  /** A drill cycle in the section: the rapid down to the top, the feed, each peck. */
  const drillCycles = (moves: PassMoves) => (
    <>
      {moves.drills.map((d, i) => {
        const top = toScreenIn('section', [d.at[0], d.top])
        const bottom = toScreenIn('section', [d.at[0], d.bottom])
        const retract = toScreenIn('section', [d.at[0], d.retract])
        return (
          <g key={i} className={styles['drill']}>
            <path className={styles['rapidLine']} d={`M${retract[0]} ${retract[1]}V${top[1]}`} />
            <path d={`M${top[0]} ${top[1]}V${bottom[1]}`} />
            {d.pecks.map((z, k) => {
              const p = toScreenIn('section', [d.at[0], z])
              return <path key={k} d={`M${p[0] - 5} ${p[1]}H${p[0] + 5}`} />
            })}
          </g>
        )
      })}
    </>
  )

  const rows: [string, string | undefined][] = [
    [m.titleBlock.operation, props.operationName],
    [m.titleBlock.pass, props.passName],
    [m.titleBlock.setup, props.setupName],
    [
      m.titleBlock.tool,
      lasered || drawnOnly
        ? loaded?.machine.andThen((x) => x.laser).mapOr('', (l) => l.name)
        : roughing
          ? // DF1538: none yet is none, not the operation's
            ownTool === undefined
            ? undefined
            : loaded?.tools.get(ownTool)?.name
          : view?.tool?.name,
    ],
    [m.titleBlock.units, m.unitsOf(units)],
  ]
  return (
    <section
      className={styles['sheet']}
      aria-label={m.sheet}
      style={{ right: props.split === true ? '50%' : props.insetRight }}
      data-split={props.split === true ? '' : undefined}
      data-testid="operation-drawing"
      data-pass={pass?.id}
      data-reduced={reduced ? '' : undefined}
    >
      <div
        ref={rootRef}
        className={styles['frame']}
        role="group"
        aria-label={m.views}
        aria-describedby={summaryId}
        tabIndex={0}
        data-dragging={drag?.moved ? '' : undefined}
        onKeyDown={onKeyDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          setDrag(null)
          flat.endPan()
        }}
      >
        <svg
          className={styles['svg']}
          width={size.width}
          height={size.height}
          aria-hidden="true"
          data-testid="drawing-svg"
        >
          <defs>
            <clipPath id={`${summaryId}-plan`}>
              <rect width={size.width} height={planSize.height} />
            </clipPath>
            <clipPath id={`${summaryId}-section`}>
              <rect y={secTop} width={size.width} height={sectionHeight} />
            </clipPath>
          </defs>
          <rect
            className={styles['paper']}
            width={size.width}
            height={size.height}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              setSelected(null)
              flat.startPan(local(e))
              ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
            }}
          />
          <g clipPath={`url(#${summaryId}-plan)`}>
            <FlatGrid view={v} size={planSize} units={units} className={styles['grid']} />
            {!nothing ? (
              <g key={pass?.id} className={styles['layer']} data-testid="drawing-plan">
                <MovesPath
                  {...place.plan}
                  className={styles['swept']}
                  moves={model.operation}
                  of="touching"
                  strokeWidth={Math.max(1, 2 * opRadius * v.scale)}
                />
                <MovesPath {...place.plan} className={styles['rest']} moves={model.rest} of="cut" />
                {model.others.map((o, i) => (
                  <g key={i} className={styles['dimmed']} data-testid="drawing-shared-target">
                    <RoleLayers moves={o} place={place.plan} />
                    {holes(o)}
                  </g>
                ))}
                {union !== undefined ? (
                  <path
                    className={styles['union']}
                    d={boxPath(union, (p) => toScreenIn('plan', p), radius)}
                    data-testid="drawing-union"
                  />
                ) : null}
                {relief !== undefined ? (
                  <image
                    className={styles['relief']}
                    data-testid="drawing-relief"
                    data-relief-ms={Math.round(relief.ms)}
                    href={relief.href}
                    preserveAspectRatio="none"
                    {...reliefBox(relief, (p) => toScreenIn('plan', p))}
                  />
                ) : null}
                <g
                  data-testid="drawing-pass"
                  className={overlay || relief !== undefined ? styles['quiet'] : undefined}
                >
                  <RoleLayers moves={model.shown} place={place.plan} />
                </g>
                {overlay ? (
                  <g data-testid="drawing-engagement">
                    {ENGAGEMENT_BANDS.map((band) => (
                      <MovesPath
                        key={band}
                        {...place.plan}
                        className={styles[`eng-${band}`]}
                        data-band={band}
                        moves={model.shown}
                        of={band}
                        limit={limit}
                      />
                    ))}
                  </g>
                ) : null}
                {holes(model.shown)}
                {marks !== undefined ? (
                  <ExplainLayer
                    marks={marks}
                    scr={(p) => toScreenIn('plan', p)}
                    gap={(mm) => m.value(mm, units, false)}
                  />
                ) : null}
                {model.shown.entry !== undefined
                  ? (() => {
                      const c = toScreenIn('plan', model.shown.entry)
                      return (
                        <circle
                          className={styles['entry']}
                          cx={c[0]}
                          cy={c[1]}
                          r={4}
                          data-testid="drawing-entry"
                        />
                      )
                    })()
                  : null}
              </g>
            ) : null}
          </g>
          <path className={styles['divider']} d={`M0 ${secTop}H${size.width}`} />
          <g clipPath={`url(#${summaryId}-section)`}>
            {!nothing && model.section !== undefined ? (
              <g key={pass?.id} className={styles['layer']} data-testid="drawing-section">
                {(() => {
                  const l = toScreenIn('section', [model.section.min[0], 0])
                  const r = toScreenIn('section', [model.section.max[0], 0])
                  const pad = Math.max(12, Math.max(radius, opRadius) * v.scale + 12)
                  // Z0 past the dimensions on the right of the section (a drill's peck schedule)
                  const right = Math.max(
                    r[0] + pad,
                    ...placed
                      .filter((p) => p.dimension.view === 'section' && p.dimension.side[0] > 0)
                      .map((p) => {
                        const tx = toScreenIn('section', p.text)[0]
                        const lx = toScreenIn('section', p.line[0])[0]
                        return Math.max(lx, tx + textWidth(valueText(p.dimension)) / 2) + 8
                      }),
                  )
                  return (
                    <>
                      <path className={styles['stockTop']} d={`M${l[0] - pad} ${l[1]}H${right}`} />
                      <text className={styles['zLabel']} x={right + 4} y={l[1]}>
                        Z0
                      </text>
                    </>
                  )
                })()}
                <MovesPath
                  {...place.section}
                  className={styles['rest']}
                  moves={model.rest}
                  of="cut"
                />
                {model.others.map((o, i) => (
                  <g key={i} className={styles['dimmed']}>
                    <RoleLayers moves={o} place={place.section} />
                    {drillCycles(o)}
                  </g>
                ))}
                <RoleLayers moves={model.shown} place={place.section} />
                {drillCycles(model.shown)}
              </g>
            ) : null}
          </g>
          <ContextMenu items={menuItems} label={m.dimensionMenu}>
            <g className={styles['dims']} data-testid="drawing-dimensions">
              {placed.map((p) => (
                <DimensionMark
                  key={p.dimension.key}
                  placed={p}
                  toScreen={(q) => toScreenIn(p.dimension.view, q)}
                  text={valueText(p.dimension)}
                  name={name(p.dimension)}
                  selected={selected === p.dimension.key}
                  dragging={drag?.key === p.dimension.key && drag.moved}
                  onDown={(e) => onDimDown(e, p)}
                  onEdit={() => {
                    if (p.dimension.edit !== undefined) setEditing(p.dimension.key)
                  }}
                  onMenu={() => {
                    setMenuKey(p.dimension.key)
                    setSelected(p.dimension.key)
                  }}
                />
              ))}
            </g>
          </ContextMenu>
        </svg>
        <span className={styles['viewLabel']} style={{ top: 8 }}>
          {m.plan}
        </span>
        <span className={styles['viewLabel']} style={{ top: secTop + 6 }}>
          {m.section}
        </span>
        {Math.abs(zs.ratio - 1) > 0.01 && !nothing ? (
          <div className={styles['scaleLabel']} style={{ top: secTop + 2 }}>
            <LabelInfo
              as="span"
              label={m.zScale(zs.ratio)}
              info={planTip('zScale', m.zScaleHint)}
              testId="drawing-zscale"
            >
              {m.zScale(zs.ratio)}
            </LabelInfo>
          </div>
        ) : null}
        <dl className={styles['titleBlock']}>
          {rows.map(([k, val]) => (
            <div key={k} className={styles['titleRow']}>
              <dt>{k}</dt>
              <dd>{val ?? '–'}</dd>
            </div>
          ))}
        </dl>
        <div className={styles['status']}>
          {shared ? (
            <LabelInfo
              as="span"
              label={m.shared(targets.length)}
              info={planTip('shared', m.sharedHint)}
              className={styles['chip']}
            >
              {m.shared(targets.length)}
            </LabelInfo>
          ) : null}
          {outdated && !nothing ? (
            <LabelInfo
              as="span"
              label={m.outdated}
              info={planTip('drawingOutdated', m.outdatedHint)}
              className={styles['chip']}
              testId="drawing-outdated"
            >
              {m.outdated}
            </LabelInfo>
          ) : null}
          {update.failed !== undefined ? (
            <LabelInfo
              as="span"
              label={m.notApplied}
              info={planTip('drawingEdit', update.failed.message)}
              className={styles['error']}
            >
              {m.notApplied}
            </LabelInfo>
          ) : null}
        </div>
        {/* DF302 (UX audit 2026-12-08 #9): the sheet without a toolpath offers Generate */}
        {nothing ? (
          <div className={styles['empty']} data-testid="drawing-empty">
            <LabelInfo label={m.noToolpath} info={planTip('drawing', m.noToolpathHint)}>
              {m.noToolpath}
            </LabelInfo>
            {blocking !== undefined ? (
              <LabelInfo
                label={planMessages.about(findingTitle(blocking))}
                info={planTip('drawing', findingText(blocking, units, findingNames(plan)))}
                className={styles['error']}
                testId="drawing-blocked"
              >
                {findingTitle(blocking)}
              </LabelInfo>
            ) : (
              <Button
                variant="primary"
                icon={<Icon name="refresh" />}
                disabled={generating}
                onClick={() => void planStore.getState().generate(plan.id)}
              >
                {generating ? m.generating : m.generate}
              </Button>
            )}
          </div>
        ) : null}
        {(overlay && shares !== undefined) || marks !== undefined ? (
          <div className={styles['legends']}>
            {overlay && shares !== undefined ? (
              <EngagementLegend limit={limit} shares={shares} />
            ) : null}
            {marks !== undefined ? <ExplainLegend marks={marks} /> : null}
          </div>
        ) : null}
        <div className={styles['tools']}>
          <Toolbar label={m.sheet} floating>
            {limit !== undefined && !nothing ? (
              <ToolbarButton
                label={m.engagement}
                line={m.engagementLine}
                icon={<Icon name="engagement" />}
                tooltipSide="top"
                pressed={engagementOn}
                data-testid="drawing-engagement-toggle"
                onClick={() => {
                  overlayOn = !engagementOn
                  setEngagementOn(overlayOn)
                }}
              />
            ) : null}
            {!nothing ? (
              <ToolbarButton
                label={m.explain}
                line={m.explainLine}
                icon={<Icon name="info" />}
                tooltipSide="top"
                pressed={explainShown}
                data-testid="drawing-explain-toggle"
                onClick={() => {
                  explainOn = { on: !explainShown, showWhy }
                  setExplainShown(explainOn.on)
                }}
              />
            ) : null}
            <ToolbarButton
              label={viewportMessages.zoomIn}
              shortcut={ZOOM_IN_SHORTCUT}
              icon={<Icon name="zoom-in" />}
              tooltipSide="top"
              onClick={() => flat.zoomStep(1)}
            />
            <ToolbarButton
              label={viewportMessages.zoomOut}
              shortcut={ZOOM_OUT_SHORTCUT}
              icon={<Icon name="zoom-out" />}
              tooltipSide="top"
              onClick={() => flat.zoomStep(-1)}
            />
            <ToolbarButton
              label={m.fit}
              shortcut="F"
              icon={<Icon name="fit" />}
              tooltipSide="top"
              onClick={flat.fit}
            />
          </Toolbar>
        </div>
        {editingDim !== undefined ? (
          <DimensionEditor
            at={toScreenIn(editingDim.dimension.view, editingDim.text)}
            label={name(editingDim.dimension)}
            initial={lengthSource(editValue(editingDim.dimension), units)}
            onCommit={(text) => {
              if (commitEdit(editingDim.dimension, text)) {
                setEditing(null)
                rootRef.current?.focus({ preventScroll: true })
                return true
              }
              return false
            }}
            onCancel={() => {
              setEditing(null)
              rootRef.current?.focus({ preventScroll: true })
            }}
          />
        ) : null}
        <ul className={styles['srOnly']} aria-label={m.dimensionsList}>
          {placed.map((p) => {
            const d = p.dimension
            const label = m.dimension(name(d), valueText(d), units, d.edit === undefined)
            return (
              <li key={d.key}>
                {d.edit === undefined ? (
                  label
                ) : (
                  <button type="button" data-dim={d.key} onClick={() => setEditing(d.key)}>
                    {label}
                  </button>
                )}
                {p.stored ? (
                  <button type="button" onClick={() => resetDim(d.key)}>
                    {m.resetOf(name(d))}
                  </button>
                ) : null}
              </li>
            )
          })}
        </ul>
        <p id={summaryId} className={styles['srOnly']}>
          {m.summary(props.operationName, props.passName ?? '', placed.length)} {m.keys}
        </p>
      </div>
    </section>
  )
}

/** What the sheet draws: the shown pass, the operation, its other passes, shared targets, dims. */
function sheetModel({
  shownTp,
  own,
  roughing,
  passId,
  passType,
  cuttingType,
  others,
  radius,
  opRadius,
}: {
  shownTp: Toolpath | undefined
  own: Toolpath | undefined
  roughing: boolean
  passId: string | undefined
  passType: PassRow['type'] | undefined
  cuttingType: string | undefined
  others: readonly { toolpath: Toolpath }[]
  radius: number
  opRadius: number
}) {
  const shown =
    shownTp === undefined ? EMPTY : movesOfPass(shownTp, roughing ? undefined : passType)
  const operation = own === undefined ? EMPTY : movesOfPass(own, undefined)
  const rest =
    own === undefined
      ? EMPTY
      : roughing || passType === undefined
        ? movesOfPass(own, undefined)
        : movesBeside(own, passType)
  const cutting =
    own === undefined || cuttingType === undefined ? undefined : movesOfPass(own, cuttingType)
  const drawnOthers = others.map((t) => movesOfPass(t.toolpath, roughing ? undefined : passType))
  const dims =
    passId === undefined || passType === undefined || shownTp === undefined || isLaserType(passType)
      ? []
      : passDimensions({
          passId,
          type: passType,
          moves: passType === 'walls' ? wallMoves(shownTp) : shown,
          operation,
          cutting,
          radius,
          operationRadius: opRadius,
        })
  const plan = unionBox([planBox(operation), planBox(shown), ...drawnOthers.map(planBox)])
  const section = unionBox([
    sectionBox(shown),
    sectionBox(operation),
    ...drawnOthers.map(sectionBox),
  ])
  return { shown, operation, rest, others: drawnOthers, dims, plan, section }
}

/** One dimension: extension lines, the dimension line with ISO arrowheads, the value. */
function DimensionMark({
  placed,
  toScreen,
  text,
  name,
  selected,
  dragging,
  onDown,
  onEdit,
  onMenu,
}: {
  placed: PlacedDimension
  toScreen: (p: Pt) => Pt
  text: string
  name: string
  selected: boolean
  dragging: boolean
  onDown: (e: PointerEvent) => void
  onEdit: () => void
  onMenu: () => void
}): React.JSX.Element | null {
  const d = placed.dimension
  const a = toScreen(d.a)
  const b = toScreen(d.b)
  const l0 = toScreen(placed.line[0])
  const l1 = toScreen(placed.line[1])
  const t = toScreen(placed.text)
  const len = Math.hypot(l1[0] - l0[0], l1[1] - l0[1])
  if (len < 0.5) return null
  const ux = (l1[0] - l0[0]) / len
  const uy = (l1[1] - l0[1]) / len
  const { heads, runOut } = dimHeads(l0, l1, ux, uy, 1)
  // extension lines (ISO 129-1): a small gap from the feature, a short overrun past the line;
  // none where the line lies on the feature (the walls or rings measured are its own)
  const ext = (p: Pt, q: Pt): string => {
    const dl = Math.hypot(q[0] - p[0], q[1] - p[1])
    if (dl < EXT_GAP_PX + 1) return ''
    const ex = (q[0] - p[0]) / dl
    const ey = (q[1] - p[1]) / dl
    return `M${p[0] + ex * EXT_GAP_PX} ${p[1] + ey * EXT_GAP_PX}L${q[0] + ex * EXT_OVERRUN_PX} ${q[1] + ey * EXT_OVERRUN_PX}`
  }
  // the value beyond the line's ends: the line runs on to it
  const along = (t[0] - l0[0]) * ux + (t[1] - l0[1]) * uy
  const leader =
    along < 0
      ? `M${l0[0]} ${l0[1]}L${l0[0] + ux * along} ${l0[1] + uy * along}`
      : along > len
        ? `M${l1[0]} ${l1[1]}L${l0[0] + ux * along} ${l0[1] + uy * along}`
        : ''
  const w = textWidth(text)
  return (
    <g
      className={styles['dim']}
      data-dim={d.key}
      data-view={d.view}
      data-stored={placed.stored ? '' : undefined}
      data-fit={placed.fit}
      data-state={dragging ? 'dragged' : selected ? 'selected' : undefined}
      data-editable={d.edit !== undefined ? '' : undefined}
      onPointerDown={onDown}
      onDoubleClick={(e) => {
        e.stopPropagation()
        onEdit()
      }}
      onContextMenu={onMenu}
    >
      <title>{`${name} · ${d.edit !== undefined ? m.editTip : m.movedTip}`}</title>
      <path className={styles['ext']} d={ext(a, l0) + ext(b, l1)} />
      <path
        className={styles['dimLine']}
        d={`M${l0[0]} ${l0[1]}L${l1[0]} ${l1[1]}${runOut}${leader}`}
      />
      <path className={styles['head']} d={heads} />
      <path className={styles['hit']} d={`M${l0[0]} ${l0[1]}L${l1[0]} ${l1[1]}`} />
      <rect
        className={styles['valueBox']}
        x={t[0] - w / 2}
        y={t[1] - 8}
        width={w}
        height={16}
        rx={2}
      />
      <text className={styles['value']} x={t[0]} y={t[1]} data-testid="drawing-value">
        {text}
      </text>
    </g>
  )
}

/** The in-place editor over a dimension's value: Enter commits, Escape or a click away cancels. */
function DimensionEditor({
  at,
  label,
  initial,
  onCommit,
  onCancel,
}: {
  at: Pt
  label: string
  initial: string
  onCommit: (text: string) => boolean
  onCancel: () => void
}): React.JSX.Element {
  const [text, setText] = useState(initial)
  const [bad, setBad] = useState(false)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  return (
    <input
      ref={ref}
      className={styles['editor']}
      style={{ left: at[0], top: at[1] }}
      aria-label={label}
      aria-invalid={bad || undefined}
      value={text}
      spellCheck={false}
      onChange={(e) => {
        setText(e.target.value)
        setBad(false)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          if (!onCommit(text)) setBad(true)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onCancel()
        }
        e.stopPropagation()
      }}
      onBlur={onCancel}
    />
  )
}

/**
 * AC6: the overlay's legend: a swatch per band with its upper bound (degrees) and its share of
 * the measured cut length; the (i) says what it shows.
 */
function EngagementLegend({
  limit,
  shares,
}: {
  limit: number
  shares: Readonly<Record<EngagementBand, number>>
}): React.JSX.Element {
  const total = ENGAGEMENT_BANDS.reduce((a, b) => a + shares[b], 0)
  const tops = bandTops(limit)
  const pct = (b: EngagementBand) => (total > 0 ? Math.round((100 * shares[b]) / total) : 0)
  const range = (b: EngagementBand): string =>
    b === 'over' ? m.bandOver(tops.atLimit) : m.bandUpTo(tops[b])
  return (
    <div
      className={styles['legend']}
      role="group"
      aria-label={m.engagement}
      data-testid="drawing-engagement-legend"
    >
      <div className={styles['legendTitle']}>
        <LabelInfo
          as="span"
          label={m.engagementLimit(limit)}
          info={planTip('drawingEngagement', m.engagementHint)}
        >
          {m.engagementLimit(limit)}
        </LabelInfo>
      </div>
      <ul className={styles['legendRows']}>
        {ENGAGEMENT_BANDS.map((b) => (
          <li key={b} data-band={b} aria-label={m.bandAlt(m.bands[b], range(b), pct(b))}>
            <span className={styles['swatch']} data-band={b} aria-hidden="true" />
            <span className={styles['legendName']} aria-hidden="true">
              {m.bands[b]}
            </span>
            <span className={styles['legendRange']} aria-hidden="true">
              {range(b)}
            </span>
            <span className={styles['legendShare']} aria-hidden="true">
              {m.share(pct(b))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** PW16: the explain overlay's marks on the plan view (decorative; the legend says them). */
function ExplainLayer({
  marks,
  scr,
  gap,
}: {
  marks: ExplainMarks
  scr: (p: Pt) => Pt
  gap: (mm: number) => string
}): React.JSX.Element {
  const c = marks.chain
  const along = (v: number): Pt => (c!.axis === 0 ? [v, c!.at] : [c!.at, v])
  return (
    <g data-testid="drawing-explain" className={styles['explain']} aria-hidden="true">
      {marks.arrows.map((a, i) => {
        const p = scr(a.at)
        // screen Y points down: the plan angle mirrors
        const deg = (-a.angle * 180) / Math.PI
        return (
          <path
            key={i}
            className={styles['explainArrow']}
            d="M-3.5 -3L1.5 0L-3.5 3"
            transform={`translate(${p[0]} ${p[1]}) rotate(${deg})`}
          />
        )
      })}
      {c !== undefined ? (
        <g data-testid="drawing-explain-stepovers">
          {(() => {
            const a = scr(along(c.hits[0]!))
            const b = scr(along(c.hits[c.hits.length - 1]!))
            return (
              <path className={styles['explainChain']} d={`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`} />
            )
          })()}
          {c.hits.map((h, i) => {
            const p = scr(along(h))
            const d = c.axis === 0 ? 'M0 -4V4' : 'M-4 0H4'
            const next = c.hits[i + 1]
            const q = next === undefined ? undefined : scr(along(next))
            const room = q === undefined ? 0 : Math.hypot(q[0] - p[0], q[1] - p[1])
            const text = next === undefined ? '' : gap(next - h)
            return (
              <g key={i}>
                <path
                  className={styles['explainChain']}
                  d={d}
                  transform={`translate(${p[0]} ${p[1]})`}
                />
                <circle className={styles['explainHit']} cx={p[0]} cy={p[1]} r={2} />
                {q !== undefined && room > textWidth(text) + 6 && c.axis === 0 ? (
                  <text
                    className={styles['explainText']}
                    x={(p[0] + q[0]) / 2}
                    y={p[1] - 6}
                    textAnchor="middle"
                  >
                    {text}
                  </text>
                ) : null}
              </g>
            )
          })}
        </g>
      ) : null}
      {marks.callouts.map((k, i) => {
        const p = scr(k.at)
        // entries starting at one spot (a plunge, then its lead-in): their labels stacked
        const below = marks.callouts
          .slice(0, i)
          .filter((o) => Math.hypot(scr(o.at)[0] - p[0], scr(o.at)[1] - p[1]) < 24).length
        const dy = 14 * below
        return (
          <g key={k.kind} data-entry={k.kind}>
            <circle className={styles['explainDot']} cx={p[0]} cy={p[1]} r={3} />
            {/* down and left of its start: the dimensions sit above and right of the probe */}
            <path
              className={styles['explainLeader']}
              d={`M${p[0] - 3} ${p[1] + 3}l-10 ${10 + dy}h-4`}
            />
            <text
              className={styles['explainLabel']}
              x={p[0] - 19}
              y={p[1] + 13 + dy}
              textAnchor="end"
              dominantBaseline="middle"
            >
              {m.entries[k.kind]}
            </text>
          </g>
        )
      })}
    </g>
  )
}

function ExplainLegend({ marks }: { marks: ExplainMarks }): React.JSX.Element {
  const shown = EXPLAIN_ENTRIES.filter((k) => marks.counts[k] > 0)
  const steps = marks.chain === undefined ? 0 : marks.chain.hits.length - 1
  return (
    <div
      className={styles['legend']}
      role="group"
      aria-label={m.explain}
      data-testid="drawing-explain-legend"
    >
      <div className={styles['legendTitle']}>
        <LabelInfo
          as="span"
          label={m.explainOverlay}
          info={planTip('drawingExplain', m.explainHint)}
        >
          {m.explainOverlay}
        </LabelInfo>
      </div>
      <ul className={styles['explainRows']}>
        {shown.map((k) => (
          <li key={k} data-entry={k}>
            {m.entryCount(m.entries[k], marks.counts[k])}
          </li>
        ))}
        {steps > 0 ? <li>{m.stepovers(steps)}</li> : null}
      </ul>
    </div>
  )
}

/** Where a view lies on the sheet: its origin and px per mm (its second axis points up). */
interface Place {
  readonly view: DrawingView
  readonly x0: number
  readonly y0: number
  readonly sx: number
  readonly sy: number
}

/** Which moves a path draws: a role group, an engagement band, or all that touch the material. */
type PathOf = DrawSegment['group'] | EngagementBand | 'touching'

const drawnBy = (of: PathOf, limit: number): ((s: DrawSegment) => boolean) =>
  of === 'touching'
    ? (s) => s.group !== 'nonCutting'
    : (ENGAGEMENT_BANDS as readonly PathOf[]).includes(of)
      ? (s) => s.engagement !== undefined && engagementBand(s.engagement, limit) === of
      : (s) => s.group === of

/**
 * One path of a pass's moves. Its text is made again only for other moves or another scale (alpha
 * PF2): not with a render of the sheet, nor by a pan, which moves it.
 */
const MovesPath = memo(function MovesPath({
  moves,
  of,
  limit = 0,
  view,
  x0,
  y0,
  sx,
  sy,
  ...path
}: Place & {
  moves: PassMoves
  of: PathOf
  /** The pass's engagement limit, for a band. */
  limit?: number
  className: string | undefined
  strokeWidth?: number
  'data-group'?: string
  'data-band'?: string
}): React.JSX.Element {
  const d = useMemo(
    () =>
      segmentsPath(
        moves.segments,
        drawnBy(of, limit),
        view,
        { x: sx, y: sy },
        // (dashed)
        of === 'nonCutting',
      ),
    [moves, of, limit, view, sx, sy],
  )
  return <path {...path} transform={`translate(${x0} ${y0})`} d={d} />
})

/** The moves of a pass in four role layers (cut, entry, leads and links, non-cutting dashed). */
function RoleLayers({ moves, place }: { moves: PassMoves; place: Place }): React.JSX.Element {
  return (
    <>
      {(['nonCutting', 'leadLink', 'entry', 'cut'] as const).map((g) => (
        <MovesPath key={g} {...place} className={styles[g]} data-group={g} moves={moves} of={g} />
      ))}
    </>
  )
}

/** A value's width on the sheet, px (11 px tabular figures and the paper gap around them). */
const textWidth = (text: string): number => text.length * 6.6 + 8

const f = (n: number): string => (Math.round(n * 10) / 10).toString()

/** A box grown by `by` (mm), as a closed path. */
/** PW14b: the relief image's screen box from its corners in the toolpath's frame. */
function reliefBox(
  r: { x0: number; y0: number; x1: number; y1: number },
  scr: (p: Pt) => Pt,
): { x: number; y: number; width: number; height: number } {
  const a = scr([r.x0, r.y1])
  const b = scr([r.x1, r.y0])
  return { x: a[0], y: a[1], width: b[0] - a[0], height: b[1] - a[1] }
}

function boxPath(b: Box2, scr: (p: Pt) => Pt, by: number): string {
  const lo = scr([b.min[0] - by, b.min[1] - by])
  const hi = scr([b.max[0] + by, b.max[1] + by])
  return `M${f(lo[0])} ${f(lo[1])}H${f(hi[0])}V${f(hi[1])}H${f(lo[0])}Z`
}

/** A box grown by `by` on every side; undefined stays undefined. */
function grow(b: Box2 | undefined, by: number): Box2 | undefined {
  return b === undefined
    ? undefined
    : { min: [b.min[0] - by, b.min[1] - by], max: [b.max[0] + by, b.max[1] + by] }
}
