// The Shape Editor's flat view (task U1): the shape drawn flat and orthographic as a CAD drawing
// in SVG over the viewport – grid and frame axes, the resolved loops (1.5 px edge lines, a quiet
// removal tint with islands untinted), the selected item dashed amber, "Show items" outlines,
// the handles of the selected item with the value chip, and an invalid state's red segment with
// its error marker over the last valid outline. Pan (drag on empty space, trackpad scroll) and
// zoom (wheel or pinch, to the cursor); no orbit. Props-driven: the design mode owns the data
// and the gesture (one drag = one gesture, commits ≤ every 100 ms, Escape cancels).
// Task U3: handle drags snap (grid, shape points, stock corners and edges, the reference section,
// `snap.ts`; Alt places freely, the "Snap" toggle turns it off), the reference section is drawn
// with its depth field, and the measure tool (`D`) measures between two snapped points.
// Hardening DF618: the coordinate tool (`C`) reads a snapped point's X Y in the shape frame (the
// End X / End Y the fields take) and pins it (`CoordinateTool.tsx`).
// The paper under it (size, fit, wheel zoom and pan, grid) is FlatCanvas.tsx, shared with the Plan
// operation drawing (v0.7 PW9).
// Doc: docs/conventions/ui.md#shape-editor, #shapes-v03, #accessibility-shape-ui, #snap-and-measure
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { isIncompletePath, itemChain, maxCornerRadius } from '../../../core/design/shape-items'
import { placeLoop, repeatIssues, repeatPlacements } from '../../../core/design/shape-repeat'
import type { ShapeItem } from '../../../core/design/shape.dto'
import type { Bounds2, Element as Element2, Loop as Loop2 } from '../../../core/geometry/2d/model'
import type { Vec2 } from '../../../core/geometry/model'
import type { UnitSystem } from '../../../core/project/document'
import type { Quantity } from '../../../core/quantity/quantity'
import type { UnitId } from '../../../core/quantity/units'
import { fail, Ok, type AppResult } from '../../../shared/result'
import { lengthText, shapeMessages } from '../messages/shape'
import { snapMessages } from '../messages/snap'
import { viewportMessages } from '../messages/viewport'
import { ZOOM_IN_SHORTCUT, ZOOM_OUT_SHORTCUT } from './canvas-zoom'
import { IS_MAC_WHEEL } from './wheel'
import {
  Icon,
  QuantityInput,
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
  useReducedMotion,
} from '../ui'
import {
  chainPath,
  dragStepMm,
  panBy,
  placedBounds,
  placeElements,
  overallDimensions,
  placeChip,
  placePoint,
  scaleBar,
  arcCentreMarks,
  shapeGridOrigin,
  shapeGridPoint,
  toScreen,
  toShape,
  unplacePoint,
  type ScreenRect,
  type ShapePlacement,
} from './flat-view'
import { FlatGrid, useElementSize, useFlatViewport } from './FlatCanvas'
import {
  addFilletHandle,
  arcGeometry,
  closingLine,
  constrain15,
  cornerGeometry,
  filletGeometry,
  dragHandle,
  filletHandles,
  handleKeys,
  handleReadout,
  hasManySegments,
  itemHandles,
  nudgeStep,
  openChain,
  segmentElements,
  segmentEnds,
  shownHandles,
  smoothArcMiddle,
  type BadMark,
  type ShapeHandle,
} from './shape-handles'
import { Dimension2d, MeasureChip, measureBetween } from './MeasureTool'
import { CoordPinView, CoordReadout, copyReading, reading2d } from './CoordinateTool'
import { NO_PINS, pinsReducer, type PinState } from './coordinate-pins'
import {
  PEN_CLOSE_PX,
  penClose,
  penClosesAt,
  penCornersAt,
  penEnd,
  penNewPath,
  penOp,
  penPlace,
  penReadout,
  penSegment,
  penTarget,
  type PenPath,
} from './pen-tool'
import { BezierTangents } from './BezierTangents'
import { SnapGlyph } from './SnapGlyph'
import {
  isExactSnap,
  SNAP_PX,
  shapePoints,
  snapPoint,
  stockTargets,
  type Snap,
  type SnapTargets,
} from './snap'
import snapStyles from './SnapGlyph.module.css'
import styles from './ShapeView.module.css'

const sm = snapMessages
/** The rounding of a value written from an exact snap (grid, stock, shape point): 0.1 µm. */
export const SNAP_STEP_MM = 1e-4

const m = shapeMessages.view
type Item = ShapeItem<number>

/** One loop or open path of the resolved shape (mm). */
export interface FlatLoop {
  readonly elements: readonly Element2[]
  readonly closed: boolean
  readonly hole: boolean
}

export interface FlatDrawing {
  readonly loops: readonly FlatLoop[]
  readonly bounds: Bounds2 | undefined
}

/** One step of a handle gesture (pointer drag or a run of arrow keys). */
export interface ShapeDragEvent {
  readonly phase: 'start' | 'move' | 'end' | 'cancel'
  readonly index: number
  readonly handle: string
  /** The item at the drag's start (`start`) or as dragged (`move`). */
  readonly item: Item
  /**
   * The rounding of the written value (mm): about one pixel at this zoom, or `SNAP_STEP_MM` when
   * the point snapped to an exact target, so a grid or stock value is written as it is.
   */
  readonly stepMm: number
  /**
   * DF503: the rounding of an arc radius the drag refits (about a pixel at this zoom), also when
   * the point snapped exactly. Absent: `stepMm`.
   */
  readonly radiusStepMm?: number
}

/** Snapping in the editor (task U3). */
export interface SnapSettings {
  /** Grid step (mm), always in the shape frame (DF503: on a face too, not the face frame's). */
  readonly grid: number
  /** The "Snap" toolbar toggle (per window). */
  readonly on: boolean
  onToggle(on: boolean): void
}

/** The reference section on the face (task U3) and its depth field. */
export interface SectionView {
  /** Segments `[u0, v0, u1, v1, …]` in the face frame (mm); null while it is cut. */
  readonly segments: Float32Array | null
  readonly depth: Quantity | undefined
  readonly defaultUnit: 'mm' | 'in'
  onDepth(depth: Quantity): void
}

export interface ShapeViewProps {
  readonly name: string
  /** The face the shape is seen on ("Top face"), or null: its own frame. */
  readonly face: string | null
  /** The last valid outline, or null before the shape resolved once. */
  readonly drawing: FlatDrawing | null
  /** The items as numbers (undefined: a value that does not load). */
  readonly items: readonly (Item | undefined)[]
  readonly selected: number | null
  /**
   * The selected segment row of a path item: its end handle highlights and the segment is drawn
   * stronger; above 20 segments only its handles show (L3-7).
   */
  readonly segment: number | null
  /** A click on a segment of the selected path item selects its row. */
  onSelectSegment?(segment: number): void
  /**
   * DF468: a click on another item's outline selects that item; a click on empty space clears the
   * segment selection (an item always stays selected: the inspector shows its fields).
   */
  onSelectItem?(index: number): void
  onClearSegment?(): void
  /** DF468: Delete or Backspace in the view removes the selected segment, else the item. */
  onDelete?(): void
  readonly showItems: boolean
  onShowItems(show: boolean): void
  /** DF469: the overall dimensions overlay and its toolbar toggle (absent: no toggle). */
  readonly showDimensions?: boolean
  onShowDimensions?(show: boolean): void
  /** Whether a handle edits a formula (drawn disabled, tooltip "Remove the formula to drag."). */
  isLocked(index: number, handle: ShapeHandle): boolean
  /** The invalid state: the offending item and where on it, or null. */
  readonly bad: { readonly item: number; readonly mark: BadMark } | null
  readonly units: UnitSystem
  onDrag(e: ShapeDragEvent): void
  /**
   * Escape outside a drag, or the close button: back to the part. Absent (the Shape Editor
   * window, DF94): no close button, and Escape only cancels.
   */
  onExit?(): void
  /** Accessible summary ("Shape 1: 1 loop, 6 elements, in its own frame. Selected: …"). */
  readonly summary: string
  /** Px of the right edge covered by the inspector overlay: the toolbar and the fit move beside it. */
  readonly insetRight?: number
  readonly className?: string | undefined
  /**
   * Face-on context (task U2): the shape as the first operation using it places it on its face
   * (rotation, mirror, position), with that face's stock rectangle and axis names. Handles still
   * edit the shape's own frame; the placement is frozen while a drag runs.
   */
  readonly context?: FaceContext | null
  /** Snapping of handle drags and measure points (task U3); absent: none. */
  readonly snap?: SnapSettings | null
  /** The reference section while a reference is shown on a face (task U3). */
  readonly section?: SectionView | null
  /**
   * The selected segment's fillets (DF476, DF484): a note beside each corner it rounds ("R 1.6
   * mm", hidden while a handle drags) that a click edits in place, and a handle on the fillet
   * arc's midpoint that drags its radius (through `onDrag`, clamped to the largest the corner
   * takes).
   */
  readonly fillets?: readonly CanvasFillet[]
  /**
   * A value typed in a fillet note (Enter or focus leaving) or its "Use R <max>" fix (DF513): one
   * command, one undo step.
   */
  onFilletCommit?(vertex: number, source: string): void
  /** A refused fillet value dropped (Escape, Revert): the refusal ends (DF449). */
  onFilletRevert?(): void
  /**
   * DF506: the selected segment's sharp corner that takes a fillet (its vertex), shown as a ghost
   * "add fillet" diamond inside the corner: a drag from it rounds the corner from 0, a click adds
   * the default fillet (`onFilletAdd`). Absent or null: none.
   */
  readonly addFillet?: { readonly vertex: number } | null
  onFilletAdd?(vertex: number): void
  /**
   * DF498: a point the pen placed (Draw mode; absent: no Draw toggle). One command, one undo step;
   * resolves false when it was refused.
   */
  onPen?(e: PenEvent): Promise<boolean>
}

/** One pen step (DF498): the path as it is stored and as the placed point makes it. */
export interface PenEvent {
  /** The path item drawn on; null: a new path item, appended and then selected. */
  readonly index: number | null
  readonly before: PenPath | null
  readonly item: PenPath
  /** The rounding of the placed point: about a pixel, or `SNAP_STEP_MM` on an exact snap. */
  readonly stepMm: number
  /** The rounding of a Curve's control points: about a pixel. */
  readonly controlStepMm: number
}

/** The pen's state between points (DF498): the rest is the stored path. */
interface PenSession {
  /** The path item drawn on; null until the first click. */
  readonly index: number | null
  /** Drawn open (the shape's only item). */
  readonly open: boolean
  /** The last smooth point's outgoing control, valid while the path has `count` segments. */
  readonly handle: Vec2 | null
  readonly count: number
  /**
   * DF501: the material the other items made when the pen started this new path (shape frame),
   * and the operation the pen gave it at each state of the path (`penStateKey`: an undo goes back
   * to a state the pen wrote, so it keeps deciding, DF527); null: the op is left alone (not a new
   * path beside other items, or its op was changed by hand).
   */
  readonly material?: readonly Loop2[] | null
  readonly autoOps?: Readonly<Record<string, 'add' | 'subtract'>> | null
}

/** DF527: a pen path's state as `PenSession.autoOps` keys it (its segment count, closed or not). */
const penStateKey = (p: PenPath): string => `${p.segments.length}${p.closed ? 'c' : ''}`

interface PenPress {
  /** Screen point of the press. */
  readonly at: Vec2
  /** The placed point (shape frame), snapped or on 15° steps. */
  readonly p: Vec2
  readonly exact: boolean
  /** Whether the press closes the path on its start. */
  readonly closes: boolean
  /** Whether the press is on the last point while it has a control (DF505: drops or re-pulls it). */
  readonly corner: boolean
  /** The outgoing control pulled by a drag (shape frame), or null: a click. */
  pull: Vec2 | null
}

/** A fillet shown on the canvas (DF484): the selected segment's, at the corner it rounds. */
export interface CanvasFillet {
  /** The path vertex it rounds (0: the start). */
  readonly vertex: number
  /** The sharp corner (shape frame, mm): the note sits beside it. */
  readonly at: readonly [number, number]
  /** "R 1.60 mm". */
  readonly text: string
  /** Its field's name ("Segment 2 Fillet", "Fillet at start"). */
  readonly label: string
  /** The stored radius, and the unit a bare number means. */
  readonly value: Quantity | undefined
  readonly defaultUnit: UnitId
  /** DF117: a refused text kept as "Not applied" (the note stays open with it), and its error. */
  readonly pending?: string | undefined
  readonly error?: string | undefined
  /** DF513: with a too-large error, the largest radius the corner takes ("Use R 12.4 mm"). */
  readonly useMax?: { readonly source: string; readonly label: string } | undefined
}

const positiveRadius = (q: Quantity): AppResult<Quantity> =>
  q.canonical > 0
    ? Ok(q)
    : fail('model.invariant', 'must be positive', {
        issues: [{ path: ['exact'], rule: 'positive', message: shapeMessages.segments.positive }],
      })

/** The face an operation places the shape on (face frame, mm). */
export interface FaceContext {
  readonly placement: ShapePlacement
  /** The stock face seen in the face frame: [0, 0] to [length, width]. */
  readonly stock: { readonly length: number; readonly width: number }
  /** The face frame's axis names ("x", "y" on the top face). */
  readonly axes: readonly [string, string]
}

/** DF506: how far inside a sharp corner the "add fillet" diamond sits (px). */
const GHOST_PX = 16

/** A press that moves less than this (px) is a click and commits nothing (ui.md). */
const CLICK_PX = 4
/** A run of arrow keys ends this long after the last key (one gesture per run). */
const KEY_RUN_MS = 500

interface Drag {
  readonly index: number
  readonly handle: ShapeHandle
  readonly base: Item
  readonly down: Vec2
  /** Handle position minus the pointer's shape point at the press, so the handle does not jump. */
  readonly offset: Vec2
  started: boolean
  cancelled: boolean
  last: Item
  pointer: Vec2
  /** Snap targets frozen at the press (the outline as it was), and the handle's start (view frame). */
  readonly targets: SnapTargets | null
  readonly startView: Vec2
  snapped: boolean
  /** A fillet handle's largest radius, found once at the press (DF484). */
  readonly filletMax?: number | undefined
  /** DF506: the drag adds a fillet from the "add fillet" diamond (its mark follows the arc). */
  readonly adding?: boolean
}

interface Measure {
  /** Picked points in the view frame (mm). */
  readonly a: Vec2 | null
  readonly b: Vec2 | null
}

const handleName = (h: ShapeHandle): string => {
  const r = h.role
  switch (r.kind) {
    case 'centre':
      return m.handle.centre
    case 'start':
      return m.handle.start
    case 'end':
      return m.handle.end(r.segment + 1)
    case 'radius':
      return m.handle.radius(r.segment + 1)
    case 'control':
      return m.handle.control(r.segment + 1, r.which)
    case 'size':
      return m.handle.size[r.field]
    case 'fillet':
      return m.handle.fillet
    case 'repeat':
      return m.handle.repeat[r.repeat]
  }
}

function readoutText(item: Item, h: ShapeHandle, units: UnitSystem, chip: boolean): string {
  const r = handleReadout(item, h)
  if (r.kind === 'angle') return m.chipAngle(r.deg)
  if (r.kind === 'point')
    return chip ? m.chipPoint(r.x, r.y, units, r.arcRadius) : m.point(r.x, r.y, units)
  return m.chipLength(r.field, r.mm, units)
}

/** The chain of one item for its outline (dashed when selected, thin under "Show items"). */
function itemElements(
  item: Item | undefined,
  n: number,
): { elements: Element2[]; closed: boolean } | undefined {
  if (item === undefined) return undefined
  const chain =
    itemChain(item, n, []) ??
    // DF320: a path being drawn (no outline yet) shows its segments so far, open
    (item.kind === 'path' && isIncompletePath(item)
      ? itemChain({ ...item, closed: false, fillets: [] }, n, [])
      : undefined)
  return chain === undefined
    ? undefined
    : { elements: [...chain.loop.elements], closed: chain.closed }
}

export function ShapeView(props: ShapeViewProps): React.JSX.Element {
  const { items, selected, drawing, units, onDrag, bad } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const size = useElementSize(rootRef)
  const reduced = useReducedMotion()
  const summaryId = useId()
  const [drag, setDrag] = useState<Drag | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const handleRefs = useRef(new Map<string, SVGGElement>())
  const keyRun = useRef<{ drag: Drag; timer: ReturnType<typeof setTimeout> } | null>(null)
  // the arrow-key run's drag for rendering (the value chip); `keyRun` holds it for the handlers
  const [keyDrag, setKeyDrag] = useState<Drag | null>(null)
  // the snap shown (view frame) while dragging or measuring
  const [snapShown, setSnapShown] = useState<Snap | null>(null)
  const [measuring, setMeasuring] = useState(false)
  const [measure, setMeasure] = useState<Measure>({ a: null, b: null })
  const [measureHover, setMeasureHover] = useState<Vec2 | null>(null)
  // DF618: the coordinate tool, its pins (shape frame) and the point under the pointer (view frame)
  const [coords, setCoords] = useState(false)
  const [pinState, pinAction] = useReducer(pinsReducer<Vec2>, NO_PINS as PinState<Vec2>)
  const [coordHover, setCoordHover] = useState<Vec2 | null>(null)
  const [copiedPin, setCopiedPin] = useState<number | null>(null)
  const [coordNote, setCoordNote] = useState('')
  const coordPress = useRef<{ at: Vec2; last: Vec2; panned: boolean } | null>(null)
  // DF484: the fillet note being edited in place (its vertex)
  const [editingFillet, setEditingFillet] = useState<number | null>(null)
  const measurePress = useRef<{ at: Vec2; last: Vec2; panned: boolean } | null>(null)
  // DF498: Draw mode (null: off), the press placing a point, the pointer's point and a drag's pull
  const [pen, setPen] = useState<PenSession | null>(null)
  const penPress = useRef<PenPress | null>(null)
  const penBusy = useRef(false)
  const [penHover, setPenHover] = useState<{
    p: Vec2
    px: Vec2
    closes: boolean
    corner: boolean
  } | null>(null)
  const [penPull, setPenPull] = useState<{ p: Vec2; pull: Vec2 } | null>(null)

  const inset = props.insetRight ?? 0
  // the face-on placement, frozen while a drag or a key run edits the shape
  const [frozen, setFrozen] = useState<FaceContext | null>(props.context ?? null)
  const editing = (drag?.started ?? false) || keyDrag !== null
  if (!editing && frozen !== (props.context ?? null)) setFrozen(props.context ?? null)
  const fc = editing ? frozen : (props.context ?? null)
  const viewBounds = useMemo((): Bounds2 | undefined => {
    if (fc === null) return drawing?.bounds
    const placed = placedBounds(fc.placement, drawing?.loops.flatMap((l) => l.elements) ?? [])
    const lo: Vec2 = [0, 0]
    const hi: Vec2 = [fc.stock.length, fc.stock.width]
    return placed === undefined
      ? { min: lo, max: hi }
      : {
          min: [Math.min(lo[0], placed.min[0]), Math.min(lo[1], placed.min[1])],
          max: [Math.max(hi[0], placed.max[0]), Math.max(hi[1], placed.max[1])],
        }
  }, [fc, drawing])
  // fit on the first outline and on resize until the user pans or zooms (FlatCanvas.tsx)
  const flat = useFlatViewport({
    rootRef,
    size,
    bounds: viewBounds,
    insetRight: inset,
    fitWhen: drawing !== null,
    fitOnOverflow: drag === null,
  })
  const { fit } = flat
  const v = flat.view
  // shape frame ↔ screen through the placement (the face frame is the view's frame)
  const scr = (p: readonly [number, number]): Vec2 =>
    toScreen(v, fc === null ? p : placePoint(fc.placement, p))
  const toItem = (at: Vec2): Vec2 => {
    const q = toShape(v, at)
    return fc === null ? q : unplacePoint(fc.placement, q)
  }
  const path = (elements: readonly Element2[], closed: boolean): string =>
    chainPath(v, fc === null ? elements : placeElements(fc.placement, elements), closed)

  // ── snapping (task U3) ───────────────────────────────────────────────────────────────────
  const snap = props.snap ?? null
  const segments = props.section?.segments ?? null
  /** What a point can snap to now, in the view frame: the outline as drawn, stock, section, grid. */
  const targets = useMemo((): SnapTargets | null => {
    if (snap === null) return null
    const loops = (drawing?.loops ?? []).map((l) =>
      fc === null ? l.elements : placeElements(fc.placement, l.elements),
    )
    const stock = fc === null ? null : stockTargets(fc.stock.length, fc.stock.width)
    return {
      points: [...shapePoints(loops), ...(stock?.points ?? [])],
      edges: stock?.edges ?? [],
      reference: segments,
      grid: snap.grid,
    }
  }, [snap, drawing, fc, segments])
  const snapActive = snap !== null && snap.on
  /**
   * The snap for a view-frame point, unless snapping is off or Alt is held. On a face the grid is
   * the shape frame's (DF503: the face grid's points wrote the placement's offset into the shape,
   * −23.5656): the other targets first, then the nearest shape-frame grid point within reach.
   */
  const snapAt = (
    q: Vec2,
    e: { altKey: boolean },
    t: SnapTargets | null,
    exclude?: Vec2,
  ): Snap | null => {
    if (!snapActive || e.altKey || t === null) return null
    const opts = { pxPerUnit: v.scale, ...(exclude ? { exclude } : {}) }
    if (fc === null) return snapPoint(q, t, opts)
    const s = snapPoint(q, { ...t, grid: null }, opts)
    if (s !== null || t.grid == null || !(t.grid > 0)) return s
    const at = shapeGridPoint(fc.placement, q, t.grid)
    return Math.hypot(q[0] - at[0], q[1] - at[1]) * v.scale <= SNAP_PX ? { at, kind: 'grid' } : null
  }
  const toView = (p: Vec2): Vec2 => (fc === null ? p : placePoint(fc.placement, p))
  const fromView = (q: Vec2): Vec2 => (fc === null ? q : unplacePoint(fc.placement, q))

  const item =
    selected === null ? undefined : drag?.index === selected ? drag.last : items[selected]
  const segment = props.segment
  // the handles shown: all, or the selected segment's on a path with many segments (L3-7)
  // DF484: the selected segment's fillet handles after them (on each fillet arc's midpoint)
  const filletVertices = useMemo(() => (props.fillets ?? []).map((f) => f.vertex), [props.fillets])
  const handles = useMemo(
    () =>
      item === undefined
        ? []
        : [
            ...shownHandles(item, itemHandles(item), segment),
            ...filletHandles(item, filletVertices),
          ],
    [item, segment, filletVertices],
  )
  const segmentChains = useMemo(
    () => (item?.kind === 'path' ? segmentElements(item) : null),
    [item],
  )
  // SCQ14 (DF464): the selected arc segment's centre and ends, drawn as a cross with radius lines
  const arcCentre = useMemo(() => {
    if (item?.kind !== 'path' || segment === null) return null
    const s = item.segments[segment]
    if (s?.kind !== 'arc') return null
    const from = segment === 0 ? item.start : item.segments[segment - 1]!.to
    const g = arcGeometry(from, s.to, s.radius, s.cw, Boolean(s.large))
    // an arc too short for its chord has no centre to show (it is drawn red instead)
    if (g === undefined || s.radius < (g.chord / 2) * (1 - 1e-9)) return null
    // DF504: a smoothed arc shows its middle arc's centre (min R) and one radius to its middle
    if ((s.smooth ?? 0) > 0) {
      const mid = segmentChains ? smoothArcMiddle(segmentChains[segment] ?? [], g) : undefined
      if (mid !== undefined) return { centre: mid.centre, a: mid.at, b: null, smoothed: true }
    }
    return { centre: g.centre, a: from, b: s.to, smoothed: false }
  }, [item, segment, segmentChains])

  // DF506: the "add fillet" ghost on the selected segment's sharp corner (from the stored item, so
  // it stays put while its own drag adds the fillet)
  const stored = selected === null ? undefined : items[selected]
  const ghostVertex = props.addFillet?.vertex
  const ghost = useMemo(() => {
    if (stored === undefined || ghostVertex === undefined) return null
    const handle = addFilletHandle(stored, ghostVertex)
    if (handle === undefined || handle.role.kind !== 'fillet') return null
    return { handle, vertex: ghostVertex }
  }, [stored, ghostVertex])

  // ── pointer ──────────────────────────────────────────────────────────────────────────────
  const local = (e: { clientX: number; clientY: number }): Vec2 => {
    const r = rootRef.current?.getBoundingClientRect()
    return [e.clientX - (r?.left ?? 0), e.clientY - (r?.top ?? 0)]
  }
  const finish = (phase: 'end' | 'cancel') => {
    const d = dragRef.current
    dragRef.current = null
    setDrag(null)
    setSnapShown(null)
    if (d?.started && !d.cancelled)
      onDrag({
        phase,
        index: d.index,
        handle: d.handle.id,
        item: d.last,
        stepMm: d.snapped ? SNAP_STEP_MM : dragStepMm(v.scale),
        radiusStepMm: dragStepMm(v.scale),
      })
  }
  /**
   * A fillet handle's largest radius: the corner's (core `maxCornerRadius`, with the item's other
   * fillets), less one written step so the value as written still fits (DF484).
   */
  const filletMaxOf = (it: Item, h: ShapeHandle): number | undefined => {
    if (h.role.kind !== 'fillet') return undefined
    const max = maxCornerRadius(it, h.role.vertex)
    return max === undefined ? undefined : Math.max(0, max - dragStepMm(v.scale))
  }
  const onHandleDown = (e: PointerEvent, index: number, h: ShapeHandle) => {
    if (e.button !== 0 || item === undefined || measuring) return
    // DF467: a press on a path point (or an arc's radius) selects the segment whose row edits it,
    // the one ending there; locked handles too (their row holds the formula)
    if (h.role.kind === 'end' || h.role.kind === 'radius' || h.role.kind === 'control')
      props.onSelectSegment?.(h.role.segment)
    if (props.isLocked(index, h)) return
    e.stopPropagation()
    e.preventDefault()
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    const at = local(e)
    const p = toItem(at)
    const d: Drag = {
      index,
      handle: h,
      base: item,
      down: at,
      offset: [h.at[0] - p[0], h.at[1] - p[1]],
      started: false,
      cancelled: false,
      last: item,
      pointer: at,
      targets,
      startView: toView(h.at),
      snapped: false,
      ...(h.role.kind === 'fillet' ? { filletMax: filletMaxOf(item, h) } : {}),
      ...(h === ghost?.handle ? { adding: true } : {}),
    }
    dragRef.current = d
    setDrag(d)
    rootRef.current?.focus({ preventScroll: true })
  }
  const onPointerMove = (e: PointerEvent) => {
    const d = dragRef.current
    if (d !== null) {
      if (d.cancelled) return
      const at = local(e)
      if (!d.started) {
        if (Math.hypot(at[0] - d.down[0], at[1] - d.down[1]) < CLICK_PX) return
        d.started = true
        onDrag({
          phase: 'start',
          index: d.index,
          handle: d.handle.id,
          item: d.base,
          stepMm: dragStepMm(v.scale),
        })
      }
      const p = toItem(at)
      let target: Vec2 = [p[0] + d.offset[0], p[1] + d.offset[1]]
      // snapping (U3): the handle's point snaps in the view frame; Shift's 15° steps win over it.
      // DF463: an arc's radius handle takes no point snaps (a grid point gave R 3400 mm): its
      // position is a sagitta, not a point of the drawing
      const s =
        e.shiftKey || d.handle.role.kind === 'radius' || d.handle.role.kind === 'fillet'
          ? null
          : snapAt(toView(target), e, d.targets, d.startView)
      if (s !== null) target = fromView(s.at)
      d.snapped = s !== null && isExactSnap(s.kind)
      setSnapShown(s)
      const next = dragHandle(d.base, d.handle.id, target, {
        shift: e.shiftKey,
        from: d.handle.at,
        // SCQ12: Ctrl (Cmd on macOS) keeps the radius of the point's arcs
        keepRadius: e.metaKey || e.ctrlKey,
        ...(d.filletMax !== undefined ? { filletMax: d.filletMax } : {}),
      })
      d.last = next
      d.pointer = at
      setDrag({ ...d })
      onDrag({
        phase: 'move',
        index: d.index,
        handle: d.handle.id,
        item: next,
        stepMm: d.snapped ? SNAP_STEP_MM : dragStepMm(v.scale),
        radiusStepMm: dragStepMm(v.scale),
      })
      return
    }
    flat.movePan(local(e))
  }
  const onPointerUp = (e: PointerEvent) => {
    // DF506: a click (no drag) on the "add fillet" diamond adds the default fillet
    const pressed = dragRef.current
    if (
      pressed !== null &&
      !pressed.started &&
      pressed.handle.id === ghost?.handle.id &&
      pressed.handle.role.kind === 'fillet'
    )
      props.onFilletAdd?.(pressed.handle.role.vertex)
    if (dragRef.current !== null) finish('end')
    flat.endPan()
    const press = bgPress.current
    bgPress.current = null
    if (press?.clear === true) {
      const at = local(e)
      if (Math.hypot(at[0] - press.at[0], at[1] - press.at[1]) < CLICK_PX) props.onClearSegment?.()
    }
  }
  // DF468: a press on empty space that does not pan is a click there
  const bgPress = useRef<{ at: Vec2; clear: boolean } | null>(null)
  const onBackgroundDown = (e: PointerEvent, clear = false) => {
    const at = local(e)
    flat.startPan(at)
    bgPress.current = e.button === 0 ? { at, clear } : null
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
  }

  // ── measure (task U3) ────────────────────────────────────────────────────────────────────
  const endMeasure = () => {
    setMeasuring(false)
    setMeasure({ a: null, b: null })
    setMeasureHover(null)
    setSnapShown(null)
    measurePress.current = null
  }
  const toggleMeasure = () => {
    if (measuring) return endMeasure()
    endPen()
    endCoords()
    setMeasuring(true)
  }

  // ── coordinates (hardening DF618) ────────────────────────────────────────────────────────
  function endCoords() {
    setCoords(false)
    pinAction({ kind: 'clear' })
    setCoordHover(null)
    setCopiedPin(null)
    setSnapShown(null)
    coordPress.current = null
  }
  const toggleCoords = () => {
    if (coords) return endCoords()
    endMeasure()
    endPen()
    setCoords(true)
  }
  /** A shape-frame point's reading (X Y, the frame the End X / End Y fields take). */
  const coordReading = (p: Vec2) => reading2d(p, units, sm.coordinates.shapeFrame)
  const onCoordDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    const at = local(e)
    coordPress.current = { at, last: at, panned: false }
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
  }
  const onCoordMove = (e: PointerEvent) => {
    const at = local(e)
    const press = coordPress.current
    if (press !== null) {
      if (press.panned || Math.hypot(at[0] - press.at[0], at[1] - press.at[1]) >= CLICK_PX) {
        press.panned = true
        flat.setUserView(panBy(v, at[0] - press.last[0], at[1] - press.last[1]))
        press.last = at
        return
      }
    }
    const p = measurePoint(at, e)
    setSnapShown(p.snap)
    setCoordHover(p.at)
  }
  const onCoordUp = (e: PointerEvent) => {
    const press = coordPress.current
    coordPress.current = null
    if (press === null || press.panned) return
    const at = fromView(measurePoint(local(e), e).at)
    pinAction({ kind: 'add', at })
    const r = coordReading(at)
    setCoordNote(`${r.frame} ${r.text}`)
  }
  const copyPin = (id: number) => {
    const pin = pinState.pins.find((x) => x.id === id)
    if (pin === undefined) return
    pinAction({ kind: 'select', id })
    const r = coordReading(pin.at)
    void copyReading(r).then((ok) => {
      setCoordNote(ok ? sm.coordinates.copied(r.copy) : sm.coordinates.copyFailed)
      if (ok) setCopiedPin(id)
    })
  }
  useEffect(() => {
    if (copiedPin === null) return
    const t = setTimeout(() => setCopiedPin(null), 600)
    return () => clearTimeout(t)
  }, [copiedPin])
  /** The measured point under the pointer: snapped, or where it is. */
  const measurePoint = (at: Vec2, e: { altKey: boolean }): { at: Vec2; snap: Snap | null } => {
    const q = toShape(v, at)
    const s = snapAt(q, e, targets)
    return { at: s?.at ?? q, snap: s }
  }
  const onMeasureDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    const at = local(e)
    measurePress.current = { at, last: at, panned: false }
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
  }
  const onMeasureMove = (e: PointerEvent) => {
    const at = local(e)
    const press = measurePress.current
    if (press !== null) {
      if (press.panned || Math.hypot(at[0] - press.at[0], at[1] - press.at[1]) >= CLICK_PX) {
        press.panned = true
        flat.setUserView(panBy(v, at[0] - press.last[0], at[1] - press.last[1]))
        press.last = at
        return
      }
    }
    const p = measurePoint(at, e)
    setSnapShown(p.snap)
    setMeasureHover(p.at)
  }
  const onMeasureUp = (e: PointerEvent) => {
    const press = measurePress.current
    measurePress.current = null
    if (press === null || press.panned) return
    const p = measurePoint(local(e), e).at
    setMeasure((m0) => (m0.a === null || m0.b !== null ? { a: p, b: null } : { a: m0.a, b: p }))
  }

  // ── pen: Draw mode (DF498) ───────────────────────────────────────────────────────────────
  // the path drawn on, as stored (an undo that removed it ends the session's hold on it)
  const penItem = pen?.index != null ? items[pen.index] : undefined
  const penPath: PenPath | undefined = penItem?.kind === 'path' ? penItem : undefined
  const penStarted = penPath !== undefined
  // a smooth point's control holds only while the path is as the pen left it (not after an undo)
  const penHandle =
    pen !== null && penPath !== undefined && penPath.segments.length === pen.count
      ? pen.handle
      : null
  function endPen() {
    setPen(null)
    setPenHover(null)
    setPenPull(null)
    penPress.current = null
    setSnapShown(null)
  }
  const togglePen = () => {
    if (pen !== null) return endPen()
    endMeasure()
    endCoords()
    // the view holds still while drawing (the first outline or a point outside it would refit it
    // under the pointer, as DF465 for drags); F fits
    flat.setUserView(v)
    // DF500: an open path with segments (after an undone close, or Draw turned off and on) is
    // resumed at once: the rubber band runs from its end and its start rings as the close target
    const t = penTarget(items, selected)
    const it = t.kind === 'path' ? items[t.index] : undefined
    if (t.kind === 'path' && it?.kind === 'path' && it.segments.length > 0) {
      setPen({ index: t.index, open: !it.closed, handle: null, count: it.segments.length })
      return
    }
    setPen({ index: null, open: false, handle: null, count: 0 })
  }
  /** The point the pen places under the pointer: on 15° steps (Shift), snapped, or where it is. */
  const penPoint = (
    at: Vec2,
    e: { altKey: boolean; shiftKey: boolean },
  ): { p: Vec2; snap: Snap | null; exact: boolean; closes: boolean; corner: boolean } => {
    const start = penPath === undefined ? null : scr(penPath.start)
    const closes =
      penPath !== undefined &&
      start !== null &&
      penClosesAt(penPath, Math.hypot(at[0] - start[0], at[1] - start[1]), true)
    if (closes) return { p: penPath.start, snap: null, exact: true, closes, corner: false }
    // DF505: on the last point while it has a control: a click drops it
    const end = penPath === undefined ? null : penEnd(penPath)
    const endPx = end === null ? null : scr(end)
    if (
      end !== null &&
      endPx !== null &&
      penCornersAt(penHandle, Math.hypot(at[0] - endPx[0], at[1] - endPx[1]))
    )
      return { p: end, snap: null, exact: true, closes: false, corner: true }
    const q = toShape(v, at)
    if (e.shiftKey && penPath !== undefined)
      return {
        p: constrain15(penEnd(penPath), fromView(q)),
        snap: null,
        exact: false,
        closes,
        corner: false,
      }
    const s = snapAt(q, e, targets)
    return {
      p: fromView(s?.at ?? q),
      snap: s,
      exact: s !== null && isExactSnap(s.kind),
      closes,
      corner: false,
    }
  }
  const onPenDown = (e: PointerEvent) => {
    if (e.button !== 0 || penBusy.current) return
    const at = local(e)
    const pt = penPoint(at, e)
    penPress.current = {
      at,
      p: pt.p,
      exact: pt.exact,
      closes: pt.closes,
      corner: pt.corner,
      pull: null,
    }
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    rootRef.current?.focus({ preventScroll: true })
  }
  const onPenMove = (e: PointerEvent) => {
    const at = local(e)
    const press = penPress.current
    if (press !== null) {
      if (press.pull !== null || Math.hypot(at[0] - press.at[0], at[1] - press.at[1]) >= CLICK_PX) {
        press.pull = toItem(at)
        setPenPull({ p: press.p, pull: press.pull })
      }
      return
    }
    const pt = penPoint(at, e)
    setSnapShown(pt.snap)
    setPenHover({ p: pt.p, px: at, closes: pt.closes, corner: pt.corner })
  }
  const send = (e: PenEvent, next: PenSession | null) => {
    if (props.onPen === undefined) return
    penBusy.current = true
    setPen(next)
    void props.onPen(e).finally(() => {
      penBusy.current = false
    })
  }
  /**
   * DF501: path `item` with the operation the pen gives a new path beside other items (Subtract
   * while it lies wholly in the material, `penOp`), and the session after it; unchanged once the
   * op was changed by hand.
   */
  const withPenOp = (
    s: PenSession,
    before: PenPath,
    item: PenPath,
  ): { item: PenPath; auto: Pick<PenSession, 'material' | 'autoOps'> } => {
    const material = s.material ?? null
    const ops = s.autoOps ?? null
    // the op as the pen wrote it for this state of the path (an undone step comes back to one)
    if (material === null || ops === null || before.op !== ops[penStateKey(before)])
      return { item, auto: { material: null, autoOps: null } }
    const op = penOp(item, material)
    return {
      item: { ...item, op },
      auto: { material, autoOps: { ...ops, [penStateKey(item)]: op } },
    }
  }
  const onPenUp = () => {
    const press = penPress.current
    penPress.current = null
    setPenPull(null)
    if (press === null || pen === null) return
    const controlStepMm = dragStepMm(v.scale)
    const stepMm = press.exact ? SNAP_STEP_MM : controlStepMm
    const pull = press.pull
    // DF505: a click on the last point drops its control (the next segment leaves it straight); a
    // drag from it pulls a new one. The control is the session's only: no command
    if (press.corner) {
      setPen({ ...pen, handle: pull })
      return
    }
    const curve = pull !== null || penHandle !== null
    if (penPath !== undefined && press.closes) {
      const n = penPath.segments.length
      if (n >= 2 || (n >= 1 && curve)) {
        const closed = penClose(penPath, pull, penHandle)
        const { item } = withPenOp(pen, penPath, closed)
        // already closed beside other items and nothing to add: the click only finishes
        if (item.closed !== penPath.closed || item.segments.length > n || item.op !== penPath.op)
          send({ index: pen.index, before: penPath, item, stepMm, controlStepMm }, pen)
        endPen()
        return
      }
    }
    if (penPath !== undefined) {
      // a press on the last point adds nothing (no zero-length segment)
      const end = penEnd(penPath)
      if (Math.hypot(press.p[0] - end[0], press.p[1] - end[1]) < stepMm) return
      const r = penPlace(penPath, press.p, pull, penHandle, { first: false, open: pen.open })
      const { item, auto } = withPenOp(pen, penPath, r.path)
      send(
        { index: pen.index, before: penPath, item, stepMm, controlStepMm },
        { ...pen, ...auto, handle: r.handle, count: r.path.segments.length },
      )
      return
    }
    // the first point: on the selected empty or open path, or a new path item
    const t = penTarget(items, selected)
    if (t.kind === 'new') {
      // DF501: beside other items, the path is a hole while it lies in their material
      const material = t.closed
        ? (drawing?.loops ?? []).filter((l) => l.closed && l.elements.length > 0)
        : []
      const fresh = penNewPath(press.p, t.closed)
      const op = penOp(fresh, material)
      send(
        { index: null, before: null, item: { ...fresh, op }, stepMm, controlStepMm },
        {
          index: items.length,
          open: !t.closed,
          handle: pull,
          count: 0,
          material: material.length > 0 ? material : null,
          autoOps: material.length > 0 ? { [penStateKey(fresh)]: op } : null,
        },
      )
      return
    }
    const it = items[t.index] as PenPath
    const open = items.length === 1
    const r = penPlace(it, press.p, pull, null, { first: it.segments.length === 0, open })
    send(
      { index: t.index, before: it, item: r.path, stepMm, controlStepMm },
      {
        index: t.index,
        open: open && !r.path.closed,
        handle: r.handle,
        count: r.path.segments.length,
      },
    )
  }

  // ── keyboard ─────────────────────────────────────────────────────────────────────────────
  const endKeyRun = useCallback(() => {
    const run = keyRun.current
    if (run === null) return
    clearTimeout(run.timer)
    keyRun.current = null
    setKeyDrag(null)
    onDrag({
      phase: 'end',
      index: run.drag.index,
      handle: run.drag.handle.id,
      item: run.drag.last,
      stepMm: 0.1,
    })
  }, [onDrag])
  useEffect(() => endKeyRun, [endKeyRun])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // DF498: Escape drops a placement being pressed, else it and Enter end the path and Draw
    if (
      pen !== null &&
      (e.key === 'Escape' || (e.key === 'Enter' && e.target === e.currentTarget))
    ) {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape' && penPress.current !== null) {
        penPress.current = null
        setPenPull(null)
        return
      }
      endPen()
      return
    }
    if (
      (e.key === 'p' || e.key === 'P') &&
      props.onPen !== undefined &&
      e.target === e.currentTarget &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      e.preventDefault()
      togglePen()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (dragRef.current?.started) {
        dragRef.current.cancelled = true
        const d = dragRef.current
        dragRef.current = null
        setDrag(null)
        onDrag({ phase: 'cancel', index: d.index, handle: d.handle.id, item: d.base, stepMm: 0 })
        return
      }
      if (dragRef.current !== null) {
        dragRef.current = null
        setDrag(null)
        return
      }
      if (measuring) {
        endMeasure()
        return
      }
      if (coords) {
        endCoords()
        return
      }
      props.onExit?.()
      return
    }
    if (
      (e.key === 'd' || e.key === 'D') &&
      e.target === e.currentTarget &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      e.preventDefault()
      toggleMeasure()
      return
    }
    // DF618: C turns the coordinate tool on and off
    if (
      (e.key === 'c' || e.key === 'C') &&
      e.target === e.currentTarget &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      e.preventDefault()
      toggleCoords()
      return
    }
    // DF618: while it is on, Delete removes the selected pin (never an item)
    if ((e.key === 'Delete' || e.key === 'Backspace') && coords) {
      e.preventDefault()
      if (pinState.selected === null) return
      pinAction({ kind: 'remove' })
      setCoordNote(sm.coordinates.removed)
      return
    }
    // DF468: Delete in the view removes the selected segment or item, as the inspector does
    if (
      (e.key === 'Delete' || e.key === 'Backspace') &&
      dragRef.current === null &&
      keyRun.current === null &&
      !measuring &&
      (e.target === e.currentTarget ||
        (e.target instanceof Element && e.target.hasAttribute('data-handle')))
    ) {
      if (props.onDelete === undefined) return
      e.preventDefault()
      props.onDelete()
      return
    }
    if (
      (e.key === 'f' || e.key === 'F') &&
      e.target === e.currentTarget &&
      !e.metaKey &&
      !e.ctrlKey
    ) {
      e.preventDefault()
      fit()
      return
    }
    // Tab walks the handles only from the region itself or a handle; from the canvas toolbar
    // (Snap, Measure, zoom) it goes on to the inspector (ui.md § Keyboard and focus, no trap)
    const fromHandleOrRoot =
      e.target === e.currentTarget ||
      (e.target instanceof Element && e.target.hasAttribute('data-handle'))
    if (e.key === 'Tab' && fromHandleOrRoot && handles.length > 0 && selected !== null) {
      const ids = handles.map((h) => h.id)
      const at = focused === null ? -1 : ids.indexOf(focused)
      const next = at + (e.shiftKey ? -1 : 1)
      if (next >= 0 && next < ids.length) {
        e.preventDefault()
        handleRefs.current.get(ids[next]!)?.focus()
      } else if (at >= 0 && e.shiftKey) {
        e.preventDefault()
        rootRef.current?.focus()
      }
      return
    }
    const arrows: Record<string, Vec2> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, 1],
      ArrowDown: [0, -1],
    }
    const screenDir = arrows[e.key]
    // arrows move along the view's axes: back through the placement's rotation and mirror
    const dir: Vec2 | undefined =
      screenDir === undefined || fc === null
        ? screenDir
        : (() => {
            const o = unplacePoint(fc.placement, [0, 0])
            const q = unplacePoint(fc.placement, screenDir)
            return [q[0] - o[0], q[1] - o[1]]
          })()
    const h = handles.find((x) => x.id === focused)
    if (dir && h && item !== undefined && selected !== null) {
      e.preventDefault()
      if (props.isLocked(selected, h)) return
      const step = nudgeStep(e)
      let run = keyRun.current
      if (run === null || run.drag.handle.id !== h.id) {
        endKeyRun()
        run = null
      }
      if (run === null) {
        const d: Drag = {
          index: selected,
          handle: h,
          base: item,
          down: [0, 0],
          offset: [0, 0],
          started: true,
          cancelled: false,
          last: item,
          pointer: scr(h.at),
          targets: null,
          startView: toView(h.at),
          snapped: false,
          ...(h.role.kind === 'fillet' ? { filletMax: filletMaxOf(item, h) } : {}),
        }
        run = { drag: d, timer: setTimeout(endKeyRun, KEY_RUN_MS) }
        onDrag({ phase: 'start', index: selected, handle: h.id, item, stepMm: 0.1 })
      }
      clearTimeout(run.timer)
      const cur = itemHandles(run.drag.last).find((x) => x.id === h.id) ?? h
      const fm = run.drag.filletMax
      const next = dragHandle(
        run.drag.last,
        h.id,
        [cur.at[0] + dir[0] * step, cur.at[1] + dir[1] * step],
        fm !== undefined ? { filletMax: fm } : {},
      )
      const nextDrag: Drag = { ...run.drag, last: next }
      keyRun.current = { drag: nextDrag, timer: setTimeout(endKeyRun, KEY_RUN_MS) }
      setKeyDrag(nextDrag)
      onDrag({
        phase: 'move',
        index: selected,
        handle: h.id,
        item: next,
        stepMm: Math.min(step, 0.1),
      })
    }
  }

  // ── drawing ──────────────────────────────────────────────────────────────────────────────
  const fillPath = drawing?.loops
    .filter((l) => l.closed)
    .map((l) => path(l.elements, true))
    .join('')
  const otherOutlines = items.flatMap((it, n) => {
    if (n === selected) return []
    const ch = itemElements(it, n)
    return ch ? [{ n, d: path(ch.elements, ch.closed) }] : []
  })
  const others = props.showItems ? otherOutlines : []
  const selectedChain = selected === null ? undefined : itemElements(item, selected)
  // FR8: the selected item's copies, thinner, and a mirror's line, dashed (never a copy's handles)
  const repeatDraw = (() => {
    if (selected === null || item?.repeat === undefined || selectedChain?.closed !== true)
      return null
    if (repeatIssues(item, selected).length > 0) return null
    const loop = { elements: selectedChain.elements }
    const copies = repeatPlacements(item.repeat)
      .slice(1)
      .map((pl) => placeLoop(loop, pl).elements)
    const r = item.repeat
    let mirror: string | undefined
    if (r.kind === 'mirror') {
      const a = (r.angle * Math.PI) / 180
      const far = 1e4
      const p = scr([r.center[0] - far * Math.cos(a), r.center[1] - far * Math.sin(a)])
      const q = scr([r.center[0] + far * Math.cos(a), r.center[1] + far * Math.sin(a)])
      mirror = `M${p[0]} ${p[1]}L${q[0]} ${q[1]}`
    }
    return { copies, mirror }
  })()
  // DF493: a selected closed path shows its implied closing line apart (dotted, not dashed)
  const closing = closingLine(item)
  const selectedOpen = useMemo(
    () => (selected === null ? undefined : openChain(item, selected)),
    [item, selected],
  )

  const badDraw = useMemo(() => {
    if (bad === null) return null
    const it = drag?.index === bad.item ? drag.last : items[bad.item]
    if (it === undefined) return null
    if (it.kind === 'path' && bad.mark.kind !== 'item') {
      const ends = segmentEnds(it, bad.mark)
      if (ends === undefined) return null
      const a = scr(ends[0])
      const b = scr(ends[1])
      return {
        d: `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`,
        at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Vec2,
      }
    }
    const ch = itemElements(it, bad.item)
    if (ch !== undefined && ch.elements.length > 0) {
      const first = ch.elements[0]!
      return { d: path(ch.elements, ch.closed), at: scr(first.a) }
    }
    const h = itemHandles(it)[0]
    return h ? { d: '', at: scr(h.at) } : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bad, drag, items, v, fc])

  // the reference section in screen space (one path; thousands of short segments)
  const sectionPath = useMemo(() => {
    if (segments === null || segments.length === 0) return ''
    const parts: string[] = []
    for (let i = 0; i + 3 < segments.length; i += 4) {
      const a = toScreen(v, [segments[i]!, segments[i + 1]!])
      const b = toScreen(v, [segments[i + 2]!, segments[i + 3]!])
      parts.push(`M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`)
    }
    return parts.join('')
  }, [segments, v])

  // the measurement: picked points, or the first and the point under the pointer
  const mA = measure.a
  const mB = measure.b ?? (measuring && mA !== null ? measureHover : null)
  const measured = mA !== null && mB !== null ? measureBetween(mA, mB) : null
  const axisPair = fc?.axes ?? (['x', 'y'] as const)
  const measureParts = measured
    ? ([
        [axisPair[0], measured.deltas[0]!],
        [axisPair[1], measured.deltas[1]!],
      ] as const)
    : []
  const measureSummary =
    measure.a !== null && measure.b !== null && measured
      ? sm.measure.summary(measured.distance, measureParts, units)
      : ''

  // DF469: the floating toolbar's bottom edge (px from the view's top), measured after layout
  const toolbarRef = useRef<HTMLDivElement>(null)
  const [toolbarBottom, setToolbarBottom] = useState(0)
  useLayoutEffect(() => {
    const bar = toolbarRef.current?.getBoundingClientRect()
    const root = rootRef.current?.getBoundingClientRect()
    setToolbarBottom(bar && root && bar.height > 0 ? bar.bottom - root.top : 0)
  }, [size.width, size.height, inset, props.section])
  // DF469: the overall dimensions of the outline as drawn (the face frame on a face), live
  const dimBounds = useMemo(
    () =>
      drawing?.bounds === undefined
        ? undefined
        : fc === null
          ? drawing.bounds
          : placedBounds(
              fc.placement,
              drawing.loops.flatMap((l) => l.elements),
            ),
    [drawing, fc],
  )
  const dims =
    props.showDimensions === true && dimBounds !== undefined
      ? overallDimensions(v, dimBounds, {
          width: size.width,
          height: size.height,
          // the floating toolbar covers the top right: the width line goes below when it would
          // run under it; the inspector overlay covers the right
          top: toolbarBottom,
          right: size.width - inset,
        })
      : []

  const origin = toScreen(v, [0, 0])
  // the axis triad sits in the lower-left corner, off the drawing (U1 review: it covered a path's
  // start corner at the origin); the origin keeps a small cross
  const axisLen = 28
  const triad: Vec2 = [20, size.height - 20]
  const axisNames = fc?.axes ?? (['x', 'y'] as const)
  const bar = scaleBar(v.scale, units)
  // DF466: a hovered handle reads its value too (a point its coordinates), when nothing drags
  const hoverHandle =
    drag === null && keyDrag === null && !measuring && pen === null && hovered !== null
      ? handles.find((h) => h.id === hovered)
      : undefined
  const chipHandle = drag?.started
    ? drag.handle
    : keyDrag !== null
      ? keyDrag.handle
      : (hoverHandle ?? null)
  // DF498: the pen's chip: the new segment's length and angle (the first point: its position)
  const penFrom = penPath !== undefined ? penEnd(penPath) : null
  const penTo = penPull?.p ?? penHover?.p ?? null
  const penChipText =
    pen === null || penTo === null || penHover === null
      ? null
      : penHover.closes && penPull === null
        ? m.pen.closeChip
        : penHover.corner && penPull === null
          ? m.pen.cornerChip
          : penFrom === null
            ? m.chipPoint(penTo[0], penTo[1], units)
            : (() => {
                const r = penReadout(penFrom, penTo)
                return m.pen.chip(r.length, r.angle, units)
              })()
  const chipAt =
    penChipText !== null
      ? penPull !== null
        ? scr(penPull.p)
        : penHover!.px
      : drag?.started
        ? drag.pointer
        : chipHandle && item
          ? scr(
              (() => {
                const h = [...itemHandles(item), ...filletHandles(item, filletVertices)].find(
                  (x) => x.id === chipHandle.id,
                )
                return h?.shown ?? h?.at ?? [0, 0]
              })(),
            )
          : null
  // DF494: a hovered handle's keys (Shift 15°, Alt no snap, Ctrl/Cmd keep R or corner, Delete)
  const hoverKeys =
    hoverHandle !== undefined &&
    item !== undefined &&
    !(selected !== null && props.isLocked(selected, hoverHandle))
      ? handleKeys(item, hoverHandle, { snap: snapActive, segment })
      : []
  const caps = m.keyCaps(IS_MAC_WHEEL)
  const chipText =
    penChipText ??
    (chipHandle && item
      ? readoutText(drag?.last ?? keyDrag?.last ?? item, chipHandle, units, true)
      : null)
  // the chip stays inside the view and off the toolbar (DF466, B17): measured after each change
  const chipRef = useRef<HTMLDivElement>(null)
  const [chipBox, setChipBox] = useState<{ width: number; height: number; avoid: ScreenRect[] }>({
    width: 0,
    height: 0,
    avoid: [],
  })
  useLayoutEffect(() => {
    const el = chipRef.current
    if (el === null) return
    const root = rootRef.current?.getBoundingClientRect()
    const bar = toolbarRef.current?.getBoundingClientRect()
    const avoid: ScreenRect[] =
      root && bar && bar.width > 0
        ? [{ x: bar.left - root.left, y: bar.top - root.top, width: bar.width, height: bar.height }]
        : []
    const next = { width: el.offsetWidth, height: el.offsetHeight, avoid }
    setChipBox((b) =>
      b.width === next.width &&
      b.height === next.height &&
      JSON.stringify(b.avoid) === JSON.stringify(next.avoid)
        ? b
        : next,
    )
  }, [chipText, size.width, size.height, inset])
  const chipPos = chipAt === null ? null : placeChip(chipAt, chipBox, size, chipBox.avoid)

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label={m.region}
      aria-describedby={summaryId}
      tabIndex={0}
      className={[styles['view'], props.className].filter(Boolean).join(' ')}
      data-reduced={reduced ? '' : undefined}
      data-dragging={drag?.started ? '' : undefined}
      data-measuring={measuring ? '' : undefined}
      data-coordinates={coords ? '' : undefined}
      data-drawing={pen !== null ? '' : undefined}
      data-shape-editor=""
      onKeyDown={onKeyDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => finish('cancel')}
    >
      <svg
        className={styles['svg']}
        width={size.width}
        height={size.height}
        aria-hidden="true"
        data-testid="shape-view"
      >
        <rect
          className={styles['background']}
          width={size.width}
          height={size.height}
          onPointerDown={(e) => onBackgroundDown(e, true)}
        />
        <FlatGrid
          view={v}
          size={size}
          units={units}
          className={styles['grid']}
          origin={shapeGridOrigin(fc?.placement ?? null)}
          placement={fc?.placement ?? null}
        />
        {fc !== null ? (
          <path
            className={styles['stockFace']}
            d={(() => {
              const a = toScreen(v, [0, 0])
              const b = toScreen(v, [fc.stock.length, fc.stock.width])
              return `M${a[0]} ${a[1]}H${b[0]}V${b[1]}H${a[0]}Z`
            })()}
            data-testid="shape-stock-face"
          />
        ) : null}
        {sectionPath ? (
          <path className={styles['section']} d={sectionPath} data-testid="shape-section" />
        ) : null}
        <path
          className={styles['origin']}
          d={`M${origin[0] - 5} ${origin[1]}h10M${origin[0]} ${origin[1] - 5}v10`}
        />
        <g className={styles['axes']} data-testid="shape-axes">
          <path
            className={styles['axisX']}
            d={`M${triad[0]} ${triad[1]}h${axisLen}m-5 -3.5l5 3.5l-5 3.5`}
          />
          <path
            className={styles['axisY']}
            d={`M${triad[0]} ${triad[1]}v${-axisLen}m-3.5 5l3.5 -5l3.5 5`}
          />
          <text className={styles['axisLabel']} x={triad[0] + axisLen + 4} y={triad[1] + 4}>
            {axisNames[0]}
          </text>
          <text className={styles['axisLabel']} x={triad[0] - 3} y={triad[1] - axisLen - 5}>
            {axisNames[1]}
          </text>
        </g>
        {/* DF491: the scale bar beside the triad, so size reads without the dimensions */}
        <g
          className={styles['scaleBar']}
          data-testid="shape-scale-bar"
          data-mm={bar.mm}
          transform={`translate(${triad[0] + axisLen + 24} ${triad[1]})`}
        >
          <path d={`M0 -4V0H${bar.px.toFixed(1)}V-4`} />
          <text x={bar.px / 2} y={-7}>
            {m.scaleBar(bar.value, units)}
          </text>
        </g>
        <g className={styles['drawing']} data-testid="shape-outline">
          {fillPath ? <path className={styles['fill']} d={fillPath} fillRule="evenodd" /> : null}
          {drawing?.loops.map((l, i) => (
            <path
              key={i}
              className={styles['edge']}
              d={path(l.elements, l.closed)}
              data-hole={l.hole ? '' : undefined}
            />
          ))}
        </g>
        {others.map((o) => (
          <path key={o.n} className={styles['itemOutline']} d={o.d} />
        ))}
        {props.onSelectItem && !measuring
          ? otherOutlines.map((o) => (
              <path
                key={o.n}
                className={styles['itemHit']}
                d={o.d}
                data-item={o.n}
                onPointerDown={(e) => {
                  if (e.button === 0) props.onSelectItem?.(o.n)
                  // a drag from the outline still pans, as from the background
                  onBackgroundDown(e)
                }}
              />
            ))
          : null}
        {repeatDraw?.copies.map((els, i) => (
          <path
            key={`copy${i}`}
            className={styles['repeatCopy']}
            d={path(els, true)}
            data-testid="shape-repeat-copy"
          />
        ))}
        {repeatDraw?.mirror !== undefined ? (
          <path
            className={styles['mirrorLine']}
            d={repeatDraw.mirror}
            data-testid="shape-mirror-line"
          />
        ) : null}
        {selectedChain ? (
          <path
            className={styles['selectedOutline']}
            d={
              selectedOpen !== undefined
                ? path(selectedOpen, false)
                : path(selectedChain.elements, selectedChain.closed)
            }
            data-testid="shape-selected-item"
          />
        ) : null}
        {selectedChain && selectedOpen !== undefined && closing !== undefined ? (
          // DF493: a closed path's implied closing line, dotted, apart from the drawn segments
          <path
            className={styles['closingEdge']}
            d={(() => {
              const a = scr(closing[0])
              const b = scr(closing[1])
              return `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`
            })()}
            data-testid="shape-closing-edge"
          />
        ) : null}
        {badDraw ? (
          <g className={styles['bad']} data-testid="shape-invalid">
            {badDraw.d ? <path d={badDraw.d} /> : null}
            <g
              transform={`translate(${badDraw.at[0]} ${badDraw.at[1]})`}
              className={styles['marker']}
            >
              <circle r="7" />
              <path d="M0 -3.5V0.8M0 3.2V3.3" />
            </g>
          </g>
        ) : null}
        {segmentChains !== null && !measuring ? (
          <g className={styles['segments']} data-testid="shape-segments">
            {segment !== null && segmentChains[segment] ? (
              <path
                className={styles['selectedSegment']}
                d={path(segmentChains[segment], false)}
                data-testid="shape-selected-segment"
              />
            ) : null}
            {props.onSelectSegment
              ? segmentChains.map((els, k) => (
                  <path
                    key={k}
                    className={styles['segmentHit']}
                    d={path(els, false)}
                    data-segment={k}
                    onPointerDown={(e) => {
                      if (e.button === 0) props.onSelectSegment?.(k)
                      // a drag from the outline still pans, as from the background
                      onBackgroundDown(e)
                    }}
                  />
                ))
              : null}
          </g>
        ) : null}
        {arcCentre !== null && !measuring
          ? (() => {
              const ends = [arcCentre.a, ...(arcCentre.b === null ? [] : [arcCentre.b])]
              // DF528: a centre off the view keeps only stubs of its radius lines, no cross
              const mark = arcCentreMarks(scr(arcCentre.centre), ends.map(scr), size)
              return (
                <g
                  className={styles['arcCentre']}
                  data-testid="shape-arc-centre"
                  data-smoothed={arcCentre.smoothed ? '' : undefined}
                  data-off-view={mark.offView ? '' : undefined}
                >
                  <path className={styles['arcRadii']} d={mark.radii} />
                  {mark.cross === null ? null : <path d={mark.cross} />}
                </g>
              )
            })()
          : null}
        {item?.kind === 'path' && !measuring ? (
          <BezierTangents item={item} handles={handles} toScreen={scr} />
        ) : null}
        {selected !== null && item !== undefined ? (
          <g className={styles['handles']} key={selected}>
            {handles.map((h) => {
              const at = scr(h.shown ?? h.at)
              const locked = props.isLocked(selected, h)
              const active = drag?.handle.id === h.id && drag.started
              const segmentHit =
                props.segment !== null &&
                ((h.role.kind === 'end' && h.role.segment === props.segment) ||
                  (h.role.kind === 'radius' && h.role.segment === props.segment))
              const name = m.handleName(handleName(h), readoutText(item, h, units, false))
              return (
                <g
                  key={h.id}
                  ref={(el) => {
                    if (el) handleRefs.current.set(h.id, el)
                    else handleRefs.current.delete(h.id)
                  }}
                  className={styles['handle']}
                  transform={`translate(${at[0]} ${at[1]})`}
                  data-kind={h.kind}
                  data-handle={h.id}
                  data-state={active ? 'dragged' : hovered === h.id ? 'hovered' : undefined}
                  data-locked={locked ? '' : undefined}
                  data-related={segmentHit ? '' : undefined}
                  tabIndex={-1}
                  role="button"
                  aria-label={locked ? `${name}. ${m.locked}` : name}
                  aria-disabled={locked || undefined}
                  onFocus={() => setFocused(h.id)}
                  onBlur={() => {
                    setFocused((f) => (f === h.id ? null : f))
                    endKeyRun()
                  }}
                  onPointerEnter={() => setHovered(h.id)}
                  onPointerLeave={() => setHovered((x) => (x === h.id ? null : x))}
                  onPointerDown={(e) => onHandleDown(e, selected, h)}
                >
                  {locked ? <title>{m.locked}</title> : null}
                  <rect className={styles['hit']} x={-12} y={-12} width={24} height={24} />
                  {h.kind === 'point' ? (
                    <rect className={styles['mark']} x={-3.5} y={-3.5} width={7} height={7} />
                  ) : h.kind === 'control' ? (
                    <circle className={styles['mark']} r={3.5} />
                  ) : h.kind === 'size' ? (
                    <path className={styles['mark']} d="M0 -4.5L4.5 0L0 4.5L-4.5 0Z" />
                  ) : (
                    <path className={styles['cross']} d="M-5 0H5M0 -5V5" />
                  )}
                </g>
              )
            })}
          </g>
        ) : null}
        {selected !== null && !measuring && pen === null
          ? (() => {
              // DF506: the "add fillet" diamond inside the selected segment's sharp corner; while
              // its drag runs, on the new fillet arc's midpoint
              let at: Vec2 | null = null
              let h: ShapeHandle | null = null
              if (drag?.adding === true) {
                h = drag.handle
                const v = h.role.kind === 'fillet' ? h.role.vertex : -1
                const g = drag.last.kind === 'path' ? filletGeometry(drag.last, v) : undefined
                at = scr(g?.mid ?? h.at)
              } else if (ghost !== null && drag === null && keyDrag === null) {
                h = ghost.handle
                const c = scr(h.at)
                const g = item?.kind === 'path' ? cornerGeometry(item, ghost.vertex) : undefined
                if (g === undefined) return null
                const d = scr([h.at[0] + g.dir[0], h.at[1] + g.dir[1]])
                const l = Math.hypot(d[0] - c[0], d[1] - c[1])
                if (!(l > 0)) return null
                at = [c[0] + ((d[0] - c[0]) / l) * GHOST_PX, c[1] + ((d[1] - c[1]) / l) * GHOST_PX]
              }
              if (at === null || h === null) return null
              const handle = h
              return (
                <g
                  className={styles['handle']}
                  transform={`translate(${at[0]} ${at[1]})`}
                  data-kind="size"
                  data-ghost=""
                  data-handle={handle.id}
                  data-testid="shape-add-fillet"
                  data-state={
                    drag?.adding === true && drag.started
                      ? 'dragged'
                      : hovered === 'add-fillet'
                        ? 'hovered'
                        : undefined
                  }
                  role="button"
                  aria-label={m.handle.addFillet}
                  onPointerEnter={() => setHovered('add-fillet')}
                  onPointerLeave={() => setHovered((x) => (x === 'add-fillet' ? null : x))}
                  onPointerDown={(e) => onHandleDown(e, selected, handle)}
                >
                  <title>{m.handle.addFillet}</title>
                  <rect className={styles['hit']} x={-10} y={-10} width={20} height={20} />
                  <path className={styles['mark']} d="M0 -4.5L4.5 0L0 4.5L-4.5 0Z" />
                </g>
              )
            })()
          : null}
        {coords ? (
          <rect
            className={styles['measureCatcher']}
            width={size.width}
            height={size.height}
            data-testid="coord-catcher"
            onPointerDown={onCoordDown}
            onPointerMove={onCoordMove}
            onPointerUp={onCoordUp}
            onPointerLeave={() => {
              if (coordPress.current !== null) return
              setSnapShown(null)
              setCoordHover(null)
            }}
          />
        ) : null}
        {measuring ? (
          <rect
            className={styles['measureCatcher']}
            width={size.width}
            height={size.height}
            data-testid="measure-catcher"
            onPointerDown={onMeasureDown}
            onPointerMove={onMeasureMove}
            onPointerUp={onMeasureUp}
            onPointerLeave={() => {
              if (measurePress.current === null) setSnapShown(null)
            }}
          />
        ) : null}
        {pen !== null && penPath !== undefined && penHandle !== null
          ? (() => {
              // DF505: the last smooth point's outgoing control, which a click on the point drops
              const a = scr(penEnd(penPath))
              const k = scr(penHandle)
              return (
                <g className={`${styles['pen']} ${styles['penControls']}`} data-testid="pen-handle">
                  <path d={`M${a[0]} ${a[1]}L${k[0]} ${k[1]}`} />
                  <circle cx={k[0]} cy={k[1]} r={3} />
                </g>
              )
            })()
          : null}
        {pen !== null &&
        penFrom !== null &&
        penTo !== null &&
        !(penHover?.corner === true && penPull === null)
          ? (() => {
              // DF498: the segment the pen would place, and a drag's control points
              const pull = penPull?.pull ?? null
              const seg = penSegment(penFrom, penTo, pull, penHandle)
              const a = scr(penFrom)
              const b = scr(seg.to)
              let d = `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`
              if (seg.kind === 'bezier') {
                const c1 = scr(seg.c1)
                const c2 = scr(seg.c2)
                d = `M${a[0]} ${a[1]}C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${b[0]} ${b[1]}`
              }
              const k = pull === null ? null : scr(pull)
              const mk = seg.kind === 'bezier' && pull !== null ? scr(seg.c2) : null
              return (
                <g className={styles['pen']} data-testid="pen-preview" data-kind={seg.kind}>
                  <path className={styles['penBand']} d={d} />
                  {k !== null && mk !== null ? (
                    <g className={styles['penControls']}>
                      <path d={`M${mk[0]} ${mk[1]}L${k[0]} ${k[1]}`} />
                      <circle cx={k[0]} cy={k[1]} r={3} />
                      <circle cx={mk[0]} cy={mk[1]} r={3} />
                    </g>
                  ) : null}
                </g>
              )
            })()
          : null}
        {pen !== null && penPath !== undefined && penHover?.closes === true
          ? (() => {
              const s = scr(penPath.start)
              return (
                <circle
                  className={styles['penCloseRing']}
                  cx={s[0]}
                  cy={s[1]}
                  r={PEN_CLOSE_PX}
                  data-testid="pen-close"
                />
              )
            })()
          : null}
        {pen !== null && penPath !== undefined && penHover?.corner === true && penPull === null
          ? (() => {
              const s = scr(penEnd(penPath))
              return (
                <circle
                  className={styles['penCloseRing']}
                  cx={s[0]}
                  cy={s[1]}
                  r={PEN_CLOSE_PX}
                  data-testid="pen-corner"
                />
              )
            })()
          : null}
        {pen !== null ? (
          <rect
            className={styles['measureCatcher']}
            width={size.width}
            height={size.height}
            data-testid="pen-catcher"
            onPointerDown={onPenDown}
            onPointerMove={onPenMove}
            onPointerUp={onPenUp}
            onPointerLeave={() => {
              if (penPress.current !== null) return
              setSnapShown(null)
              setPenHover(null)
            }}
          />
        ) : null}
        {mA !== null ? <Dimension2d a={toScreen(v, mA)} b={mB ? toScreen(v, mB) : null} /> : null}
        {dims.length > 0 ? (
          <g className={snapStyles['dimension']} data-testid="shape-dimensions">
            {dims.map((d) => {
              const tick = 4
              // oblique ticks: the extension lines already cross the line's ends
              const ticks = [d.a, d.b]
                .map((q) => `M${q[0] - tick} ${q[1] + tick}L${q[0] + tick} ${q[1] - tick}`)
                .join('')
              const ext = d.extensions.map(([s, e]) => `M${s[0]} ${s[1]}L${e[0]} ${e[1]}`).join('')
              return (
                <path
                  key={d.axis}
                  data-axis={d.axis}
                  data-side={d.side}
                  d={`M${d.a[0]} ${d.a[1]}L${d.b[0]} ${d.b[1]}${ticks}${ext}`}
                />
              )
            })}
          </g>
        ) : null}
      </svg>
      {measured && mA && mB && measured.distance > 0 ? (
        <MeasureChip
          at={(() => {
            const a = toScreen(v, mA)
            const b = toScreen(v, mB)
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
            // beside the line's middle, on its upper side
            const side = (b[0] - a[0]) / len >= 0 ? -1 : 1
            return [
              (a[0] + b[0]) / 2 + side * ((b[1] - a[1]) / len) * -16,
              (a[1] + b[1]) / 2 + side * ((b[0] - a[0]) / len) * 16,
            ] as const
          })()}
          distance={measured.distance}
          parts={measureParts}
          units={units}
        />
      ) : null}
      {dims.map((d) => (
        <span
          key={d.axis}
          className={snapStyles['dimensionChip']}
          style={{
            transform: `translate(${(d.a[0] + d.b[0]) / 2}px, ${(d.a[1] + d.b[1]) / 2}px) translate(-50%, -50%)`,
          }}
          data-testid={`shape-dimension-${d.axis}`}
          aria-hidden="true"
        >
          {lengthText(d.length, units)}
        </span>
      ))}
      {coords
        ? pinState.pins.map((p) => (
            <CoordPinView
              key={p.id}
              at={toScreen(v, toView(p.at))}
              reading={coordReading(p.at)}
              selected={p.id === pinState.selected}
              copied={p.id === copiedPin}
              onCopy={() => copyPin(p.id)}
            />
          ))
        : null}
      {coords && coordHover !== null ? (
        <CoordReadout at={toScreen(v, coordHover)} reading={coordReading(fromView(coordHover))} />
      ) : null}
      {snapShown !== null ? (
        <SnapGlyph
          key={
            snapShown.kind === 'edge' || snapShown.kind === 'reference'
              ? snapShown.kind
              : `${snapShown.kind}:${snapShown.at[0]}:${snapShown.at[1]}`
          }
          kind={snapShown.kind}
          x={toScreen(v, snapShown.at)[0]}
          y={toScreen(v, snapShown.at)[1]}
          label={sm.target[snapShown.kind]}
        />
      ) : null}
      {pen !== null ? (
        <p className={styles['measurePrompt']} role="status" data-testid="pen-prompt">
          {penStarted ? (penHandle !== null ? m.pen.nextSmooth : m.pen.next) : m.pen.prompt}
        </p>
      ) : null}
      {!measuring && pen === null && segment === null && hasManySegments(item) ? (
        <p className={styles['measurePrompt']} role="status">
          {m.pickSegment}
        </p>
      ) : null}
      {measuring ? (
        <p className={styles['measurePrompt']} role="status">
          {mA !== null && measure.b === null ? sm.measure.second : sm.measure.prompt}
        </p>
      ) : null}
      {coords ? (
        <div className={styles['measurePrompt']} data-testid="coord-banner">
          <span role="status">
            {pinState.pins.length === 0
              ? sm.coordinates.prompt
              : `${sm.coordinates.pins(pinState.pins.length)} · ${sm.coordinates.prompt}`}
          </span>
          {pinState.pins.length > 0 ? (
            <button
              type="button"
              className={styles['promptButton']}
              onClick={() => {
                pinAction({ kind: 'clear' })
                setCoordNote(sm.coordinates.cleared)
              }}
            >
              {sm.coordinates.clear}
            </button>
          ) : null}
        </div>
      ) : null}
      <p className={styles['srOnly']} aria-live="polite" data-testid="coord-note">
        {coords ? coordNote : ''}
      </p>
      <div className={styles['chip']} aria-hidden="true">
        {props.face === null ? m.chip(null) : m.chip(props.face)}
      </div>
      <div
        ref={toolbarRef}
        className={styles['toolbar']}
        style={inset > 0 ? { transform: `translateX(${-inset}px)` } : undefined}
      >
        <Toolbar label={m.region} floating>
          {snap !== null ? (
            <ToolbarButton
              label={sm.toggle}
              icon={<Icon name="snap" />}
              line={m.snapLine(IS_MAC_WHEEL)}
              pressed={snap.on}
              tooltipSide="bottom"
              onClick={() => snap.onToggle(!snap.on)}
            />
          ) : null}
          <ToolbarButton
            label={sm.measure.tool}
            shortcut="D"
            icon={<Icon name="measure" />}
            pressed={measuring}
            tooltipSide="bottom"
            onClick={toggleMeasure}
          />
          <ToolbarButton
            label={sm.coordinates.tool}
            shortcut="C"
            line={sm.coordinates.line2d}
            icon={<Icon name="coordinates" />}
            pressed={coords}
            tooltipSide="bottom"
            onClick={toggleCoords}
          />
          {props.onPen !== undefined ? (
            <ToolbarButton
              label={m.pen.tool}
              shortcut="P"
              line={m.pen.line}
              icon={<Icon name="pen" />}
              pressed={pen !== null}
              tooltipSide="bottom"
              onClick={togglePen}
            />
          ) : null}
          <ToolbarSeparator />
          <ToolbarButton
            label={m.showItems}
            icon={<Icon name="eye" />}
            pressed={props.showItems}
            tooltipSide="bottom"
            onClick={() => props.onShowItems(!props.showItems)}
          />
          {props.onShowDimensions ? (
            <ToolbarButton
              label={m.dimensions}
              icon={<Icon name="dimensions" />}
              pressed={props.showDimensions === true}
              tooltipSide="bottom"
              onClick={() => props.onShowDimensions?.(props.showDimensions !== true)}
            />
          ) : null}
          <ToolbarButton
            label={viewportMessages.zoomIn}
            shortcut={ZOOM_IN_SHORTCUT}
            icon={<Icon name="zoom-in" />}
            tooltipSide="bottom"
            onClick={() => flat.zoomStep(1)}
          />
          <ToolbarButton
            label={viewportMessages.zoomOut}
            shortcut={ZOOM_OUT_SHORTCUT}
            icon={<Icon name="zoom-out" />}
            tooltipSide="bottom"
            onClick={() => flat.zoomStep(-1)}
          />
          <ToolbarButton
            label={m.fit}
            shortcut="F"
            icon={<Icon name="fit" />}
            tooltipSide="bottom"
            onClick={fit}
          />
          {props.onExit === undefined ? null : (
            <ToolbarButton
              label={m.close}
              shortcut="Esc"
              icon={<Icon name="close" />}
              tooltipSide="bottom"
              onClick={props.onExit}
            />
          )}
        </Toolbar>
        {props.section ? (
          <div className={styles['sectionPanel']}>
            <QuantityInput
              label={sm.sectionDepth}
              stepKind="depth"
              kind="length"
              defaultUnit={props.section.defaultUnit}
              value={props.section.depth}
              onCommit={props.section.onDepth}
            />
          </div>
        ) : null}
      </div>
      {chipText !== null && chipPos !== null ? (
        <div
          ref={chipRef}
          className={styles['valueChip']}
          style={{ left: chipPos[0], top: chipPos[1] }}
          // DF321: the dragged position always shows; a position the shape cannot take is tinted
          data-invalid={bad !== null && hoverHandle === undefined ? '' : undefined}
          data-hover={hoverHandle !== undefined ? '' : undefined}
          data-testid="shape-value-chip"
        >
          {chipText}
          {hoverKeys.length > 0 ? (
            // DF494: what the keys do on this handle, under its value (hover only)
            <span className={styles['chipKeys']} data-testid="shape-handle-keys">
              {hoverKeys.map((k) => (
                <span key={k} className={styles['chipKey']}>
                  <kbd>{caps[k]}</kbd> {m.handleKeys[k]}
                </span>
              ))}
            </span>
          ) : null}
        </div>
      ) : null}
      {!drag?.started && keyDrag === null
        ? (props.fillets ?? []).map((f) => {
            const open = editingFillet === f.vertex || f.pending !== undefined
            const arc = handles.find((h) => h.id === `fillet.${f.vertex}`)
            // DF513: an error widens the open note, so its text is not a word per line
            const wide = open && f.error !== undefined
            const at = notePlace(
              scr(f.at),
              arc ? scr(arc.at) : null,
              wide ? 'wide' : open,
              size,
              inset,
            )
            return (
              <div
                key={f.vertex}
                className={styles['pinBox']}
                style={{ left: at[0], top: at[1] }}
                data-open={open ? '' : undefined}
              >
                {open ? (
                  <FilletNoteInput
                    fillet={f}
                    focus={editingFillet === f.vertex}
                    onCommit={(q) => {
                      setEditingFillet(null)
                      props.onFilletCommit?.(f.vertex, q.source)
                    }}
                    onUseMax={(source) => {
                      setEditingFillet(null)
                      props.onFilletCommit?.(f.vertex, source)
                    }}
                    onRevert={() => props.onFilletRevert?.()}
                    onClose={() => setEditingFillet(null)}
                  />
                ) : (
                  <button
                    type="button"
                    className={styles['pin']}
                    data-testid="shape-pin"
                    aria-label={m.handleName(f.label, f.text)}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => setEditingFillet(f.vertex)}
                  >
                    {f.text}
                  </button>
                )}
              </div>
            )
          })
        : null}
      {drawing === null ? <p className={styles['empty']}>{m.noOutline}</p> : null}
      {bad !== null ? (
        <p className={styles['invalidNote']} role="status">
          {m.invalid}
        </p>
      ) : null}
      <p id={summaryId} className={styles['srOnly']}>
        {props.summary} {m.keys}
      </p>
      <p className={styles['srOnly']} aria-live="polite">
        {props.summary}
        {measureSummary ? ` ${measureSummary}` : ''}
        {dims.length > 0 && dimBounds
          ? ` ${m.dimensionsSummary(
              dimBounds.max[0] - dimBounds.min[0],
              dimBounds.max[1] - dimBounds.min[1],
              units,
            )}`
          : ''}
      </p>
    </div>
  )
}

/**
 * A fillet note's box (px): closed, open as a field, and open with an error (DF513: wider, with
 * its message and fix under it): the `.pin`, `.pinEdit` and `.pinEdit[data-wide]` sizes.
 */
const NOTE_BOX = { closed: [88, 20], open: [160, 40], wide: [256, 112] } as const

/**
 * Where a fillet note goes beside its corner `at` (DF476, DF484): on the corner's outer side, away
 * from the fillet arc's handle `arc` (it never covers it), else turned where it would run under
 * the inspector overlay (`inset`) or out of the view; kept inside.
 */
export function notePlace(
  at: Vec2,
  arc: Vec2 | null,
  open: boolean | 'wide',
  view: { readonly width: number; readonly height: number },
  inset: number,
): Vec2 {
  const [w, h] = open === 'wide' ? NOTE_BOX.wide : open ? NOTE_BOX.open : NOTE_BOX.closed
  const margin = 8
  const gap = 10
  const right = view.width - inset - margin
  const bottom = view.height - margin
  // away from the arc: right of the corner when the arc is left of it, below when it is above
  const outRight = arc === null || arc[0] <= at[0]
  const outDown = arc !== null && arc[1] < at[1]
  const xs = [at[0] + gap, at[0] - gap - w]
  const ys = [at[1] + gap, at[1] - gap - h]
  if (!outRight) xs.reverse()
  if (!outDown) ys.reverse()
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  const covers = (x: number, y: number, p: Vec2) =>
    p[0] > x - 12 && p[0] < x + w + 12 && p[1] > y - 12 && p[1] < y + h + 12
  const places = ys.flatMap((y) => xs.map((x) => [x, y] as const))
  const fits = (x: number, y: number) =>
    x >= margin && x + w <= right && y >= margin && y + h <= bottom
  const inside = (x: number, y: number): Vec2 => [
    clamp(x, margin, Math.max(margin, right - w)),
    clamp(y, margin, Math.max(margin, bottom - h)),
  ]
  const clear = (q: Vec2) => !covers(q[0], q[1], at) && (arc === null || !covers(q[0], q[1], arc))
  for (const [x, y] of places) if (fits(x, y) && clear([x, y])) return [x, y]
  for (const [x, y] of places) {
    const q = inside(x, y)
    if (clear(q)) return q
  }
  return inside(places[0]![0], places[0]![1])
}

/**
 * A fillet note edited in place (DF484): a compact value field ("R" and the radius). Enter or
 * focus leaving commits (one command); Escape closes it unchanged, or drops a refused value
 * (DF117 "Not applied"). Opened by a click it takes focus with its text selected; reopened by a
 * refusal it does not.
 */
function FilletNoteInput({
  fillet,
  focus,
  onCommit,
  onUseMax,
  onRevert,
  onClose,
}: {
  fillet: CanvasFillet
  focus: boolean
  onCommit(value: Quantity): void
  onUseMax(source: string): void
  onRevert(): void
  onClose(): void
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!focus) return
    const input = ref.current?.querySelector('input')
    input?.focus({ preventScroll: true })
    input?.select()
  }, [focus])
  return (
    <div
      ref={ref}
      className={styles['pinEdit']}
      data-testid="shape-pin-edit"
      data-wide={fillet.error !== undefined ? '' : undefined}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDownCapture={(e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        if (fillet.pending !== undefined) onRevert()
        onClose()
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose()
      }}
    >
      <span className={styles['pinPrefix']} aria-hidden="true">
        R
      </span>
      <QuantityInput
        label={fillet.label}
        kind="length"
        defaultUnit={fillet.defaultUnit}
        value={fillet.value}
        stepKind="small"
        dense
        className={styles['pinField']}
        validate={positiveRadius}
        messages={
          fillet.error !== undefined
            ? [
                {
                  id: `error:fillet.${fillet.vertex}`,
                  severity: 'error',
                  text: fillet.error,
                  ...(fillet.useMax !== undefined
                    ? {
                        fix: {
                          label: fillet.useMax.label,
                          onApply: () => onUseMax(fillet.useMax!.source),
                        },
                      }
                    : {}),
                },
              ]
            : []
        }
        {...(fillet.pending !== undefined ? { pending: fillet.pending } : {})}
        onRevert={onRevert}
        onCommit={onCommit}
      />
    </div>
  )
}
