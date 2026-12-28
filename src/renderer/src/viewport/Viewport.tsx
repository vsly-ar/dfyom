// The 3D viewport: one react-three-fiber canvas showing an evaluated part and its stock, with
// orbit / pan / zoom-to-cursor, the view cube with Fit and the Views menu, hover,
// click-to-select and pick mode. Props-driven:
// it never owns the document; the shell passes the mesh, selection and pick request in and gets
// surface targets back. Doc: docs/conventions/ui.md#selection-and-picking,
// docs/architecture/geometry.md#worker-and-renderer, docs/conventions/ui-view-cube.md, ADR 0010
import { Canvas } from '@react-three/fiber'
import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react'
import { Quaternion, Vector3, type PerspectiveCamera } from 'three'
import type { PartGeometryInput, Placement, SurfaceId } from '../../../core/geometry/model'
import type { EvaluationStatus } from '../../../core/design/evaluation'
import { poseBox, posedDirection, posePlacement, poseUp, pointsBox } from './pose'
import type { UnitSystem } from '../../../core/project/document'
import { snapMessages } from '../messages/snap'
import { viewportMessages as msg } from '../messages/viewport'
import { measureBetween } from './MeasureTool'
import type { AxisName } from './measure-axis'
import { Measure3d, type MeasurePoints } from './Measure3d'
import { Coord3d } from './Coord3d'
import { copyReading, reading3d } from './CoordinateTool'
import { NO_PINS, pinsReducer, type PinState } from './coordinate-pins'
import {
  partToScene,
  sceneToPart,
  type CoordinateContext,
} from '../../../core/geometry/coordinates'
import type { PartFrameView } from './PartFrameLayer'
import {
  Menu,
  Toolbar,
  ToolbarButton,
  Icon,
  Tooltip,
  escapeTakenOnlyByTooltip,
  useReducedMotion,
  type MenuEntry,
} from '../ui'
import {
  FOV_DEG,
  fitPose,
  isClick,
  mouseButtons,
  normalize,
  PAN_STEP,
  VIEW_PRESETS,
  viewportKey,
  ZOOM_STEP,
  type CameraAction,
  type MousePreset,
  type ViewPreset,
} from './camera'
import { paletteFrom, PALETTE_TOKENS, type SurfaceState } from './colours'
import {
  cameraDirection,
  fromAbove,
  seenFromBelow,
  CUBE_REGIONS,
  CUBE_TOKENS,
  cubeColours,
  faceRegionOf,
  inCubeBox,
  PRESET_REGION,
  PRESET_SHORTCUT,
  posedView,
  regionAlong,
  regionKey,
  regionKind,
  regionShortcut,
  regionWords,
  sameRegion,
  sameShownView,
  setupView,
  shownView,
  showsView,
  type CameraAxes,
  type CubeRegion,
  type CubeView,
  type ShownView,
} from './view-cube'
import { ViewCube } from './ViewCube'
import {
  boxesApart,
  meshBounds,
  meshOperations,
  surfaceGlyphs,
  surfaceOwner,
  unionBox,
  type Box,
  type PartStepView,
  type SurfaceTarget,
  type OutlineLoop,
  type Vec3,
  type ViewportMesh,
} from './mesh'
import type { AnchorOverlay, FrameOverlay } from './Overlays'
import type { DeviationView } from './deviation'
import type { RegionMarkerView } from './DeviationLayer'
import type { SlotDimensionView } from './SlotDimension'
import type { EdgeSideArrowView } from './EdgeSideArrow'
import type { TabOverlay } from './TabMarkers'
import type { ClonePathOverlay } from './clone-path'
import type { ReferenceGhostView } from './ReferenceGhost'
import type { ReferenceOverlayView } from './ReferenceOverlay'
import type { RunScene, ToolpathView } from './RunLayer'
import type { SplitOverlay } from './SplitLayer'
import { CameraControlsImpl, Scene } from './Scene'
import {
  linesBounds,
  placeBox,
  toolpathOfSegment,
  segmentGroup,
  segmentRole,
  SEGMENT,
  type RoleGroup,
} from './toolpath-lines'
import { ToolpathLegend } from './ToolpathLegend'
import { cameraWheel, classifyWheel, IS_MAC_WHEEL, wheelAction, type WheelHistory } from './wheel'
import { useCanvasZoom, ZOOM_IN_SHORTCUT, ZOOM_OUT_SHORTCUT } from './canvas-zoom'
import { useTokens } from './useTokens'
import { canvasSettings, softwareWebGl } from './software-gl'
import type { ConstructionOverlay } from './ConstructionLayer'
import type { PlaneView } from './PlaneLayer'
import type { LoopPickView } from './EdgePick3d'
import { MOVE_KEY_CAP, useMoveKey } from './move-key'
import type { OperationDragRefusal, OperationDragView } from './OperationDragLayer'
import styles from './Viewport.module.css'

/** `--delay-indicator` (tokens.css): the outdated tint of a pending evaluation waits this long. */
export const DELAY_INDICATOR_MS = 300

export interface PickRequest {
  /** Surfaces that may be picked (ui.md: horizontal surfaces of the stock and earlier operations). */
  readonly eligible: ReadonlySet<SurfaceId>
  /** The field asking, for the banner ("Pick a surface for On"). */
  readonly field: string
  /**
   * The banner's hint while no eligible surface faces the camera (design review R18); default
   * "none face you: turn the view". A depth pick adds its other way out ("or use Through").
   */
  readonly noneFacing?: string | undefined
  /**
   * An edge pick (edge-chamfers.md § UI): each candidate operation's edge loops (part frame),
   * drawn as amber lines on the face, the hovered one's bold; the surfaces are not tinted and show
   * no normal glyphs. A click on any eligible surface still picks it.
   */
  readonly edges?: readonly PickEdge[] | undefined
  /**
   * EB3 Pick edges (proposal-edge-finishes.md § Pick edges mode): an edge break's loops, snapped
   * on screen and toggled by clicks (`EdgePick3d`); pick mode stays on until Escape. Surface
   * clicks pick nothing; the eligible surfaces are drawn as in an edge pick.
   */
  readonly loops?: LoopPickView | undefined
  /** The banner's text instead of "Pick a surface for …" ("Pick edges for Top chamfers · …"). */
  readonly banner?: string | undefined
}

/** One candidate of an edge pick: an operation and its edge loops (part frame). */
export interface PickEdge {
  readonly operation: string
  readonly loops: readonly OutlineLoop[]
}

/** True when a surface with this normal faces a camera looking back along `back`. */
const facesCamera = (normal: Vec3, back: Vec3): boolean => {
  const d = normal[0] * back[0] + normal[1] * back[1] + normal[2] * back[2]
  return d > 0.05 * Math.hypot(...normal) * Math.hypot(...back)
}

/** How a surface was clicked. */
export interface SelectModifiers {
  readonly alt: boolean
  readonly double?: true
}

/** A mode's camera while another mode is shown, and what it was set for (QL2). */
interface KeptCamera {
  readonly position: Vector3
  readonly target: Vector3
  readonly up: Vector3
  readonly poseKey: string
  readonly simFrame: string | undefined
  readonly bounds: Box
}

export interface ViewportProps {
  /**
   * Whose camera this is (the mode): each value keeps its own, given back when it is shown again
   * (ui.md § Mode switching). Absent: one camera.
   */
  view?: string | undefined
  /** The current (or last good) evaluation; `null` before the first one. */
  mesh: ViewportMesh | null
  /**
   * DF1188: the geometry `mesh` was made from, asked for at the coordinate tool's first hover: its
   * edges then read exactly; without it they read as the mesh has them.
   */
  geometry?: (() => PartGeometryInput | undefined) | undefined
  /** Stock box in the part frame, drawn as a dashed outline. */
  stock?: Box | null
  /**
   * Stock and part PF2: a framed part's frame (stock coordinates): outlined, the waste outside it
   * tinted, with move and resize handles in a top view while `editable`; the coordinate readout
   * reads from its corner (part zero).
   */
  partFrame?: PartFrameView | null
  /** Evaluation status (ui.md#evaluation-status-pending-outdated-failed). */
  status?: EvaluationStatus
  /** Operation (or `stock`) shown as selected; a new selection pulses (`--motion-emphasis`). */
  selectedOperation?: string | null
  /**
   * Live outline of the edited operation while its evaluation is pending (closed loops in the
   * part frame, from the field values; ui.md#evaluation-status-pending-outdated-failed).
   */
  outline?: readonly OutlineLoop[] | null
  /** Error marker at the failing operation (evaluation `failed`). */
  marker?: Vec3 | null
  /** Face-frame axes of the selected operation's face (`u`, `v`, labelled; task F1). */
  frame?: FrameOverlay | null
  /** Anchor marker: the point the selected feature's position gives (task F2). */
  anchor?: AnchorOverlay | null
  /** Tab markers and the start point of the selected profile, draggable (task U2). */
  tabs?: TabOverlay | null
  /** DF1190: the selected operation's move and resize handles, or why it has none (Ctrl held). */
  operationDrag?: OperationDragView | OperationDragRefusal | null
  /** The exploded split preview with draggable lines and levels (split parts 4a polish). */
  split?: SplitOverlay | null
  /**
   * Construction surfaces (DF118 V3, construction-surfaces.md#ui): dashed outlines at their level;
   * the `pickable` ones take hover and clicks in pick mode, with a normal glyph at their centroid.
   */
  construction?: readonly ConstructionOverlay[] | null
  /** User planes (stock model SM-10e): drawn translucent; a click selects one or picks it as On. */
  planes?: readonly PlaneView[] | null
  /** Thin dashed guide loops (part frame): the rotated bounding box while rotation has focus (U2). */
  guide?: readonly OutlineLoop[] | null
  /** Finding markers (part frame): rings round the places a selected item’s findings name, in `--warning` (edge chamfers E3). */
  findings?: readonly OutlineLoop[] | null
  /** DF234 LZ7: Design marks (part frame), in `--laser` on their faces; never picked. */
  laserMarks?: readonly OutlineLoop[] | null
  /** DF1359: the selected surface finish's area, in the selection's colour (it has no solid). */
  finishOutline?: readonly OutlineLoop[] | null
  /**
   * Reference model ghosts (task R3): translucent, never pickable; `box` (the placed bounding box,
   * part frame) widens the framing bounds.
   */
  ghosts?: readonly (ReferenceGhostView & { readonly box: Box })[] | null
  /** The Reference panel's section loops, sharp corners and hovered level on the ghost (DF60). */
  referenceOverlay?: ReferenceOverlayView | null
  /** The compare overlay on the part (DF60 P5): diverging map, missing volumes, chosen region. */
  deviation?: DeviationView | null
  /**
   * A box to frame (part frame), from the current view direction; a new `seq` frames again (a
   * compare region chosen in the Reference panel, DF60 P5).
   */
  focus?: { readonly box: Box; readonly seq: number } | null
  /**
   * The Plan deviation panel's chosen region (U4 follow-up, ui.md#deviation-panel): its box drawn
   * in its swatch colour over everything; framing it is `focus`.
   */
  regionMarker?: RegionMarkerView | null
  /** A selected slotted Bolt hole's centre line and travel dimension (DF119 H3 follow-up). */
  slotDimension?: SlotDimensionView | null
  /** A selected one-sided chamfer's side arrow; clicking a side keeps it (DF147 SL4 follow-up). */
  edgeSide?: EdgeSideArrowView | null
  /** Operations drawn with a light `--info` tint (edited in the plan: the plan scene, task E3b). */
  tinted?: ReadonlySet<string> | null
  /** Operations drawn selected besides `selectedOperation` (a Clones' source, v0.4 task U3). */
  selectedAlso?: ReadonlySet<string> | null
  /** Operations drawn as hovered: a list row's preview (Plan, DF1124). */
  hoveredOperations?: ReadonlySet<string> | null
  /** Operations selected by their outline only, no tint (a pattern's cells, U9 P4). */
  outlineOnly?: ReadonlySet<string> | null
  /** The clone path of the selected Clones feature or the open draft (v0.4 task U3). */
  clonePath?: ClonePathOverlay | null
  /** Polite announcement under the viewport ("Clone 4 skipped."; task U3). */
  announcement?: string | null
  /**
   * Click on a surface → its target (with the click's modifiers: Alt+click selects a face, DF22);
   * click on empty space or Escape → `null`. `double`: the second click of a double click, with
   * the first click's target, whatever the pointer is on now (DF1193).
   */
  onSelect?: (target: SurfaceTarget | null, modifiers?: SelectModifiers) => void
  /**
   * Click on a surface in a mode that keeps its selection on a click on empty space and clears it
   * with Escape on the window (Plan, DF1125); `onSelect` is absent then.
   */
  onSurfaceClick?: (target: SurfaceTarget) => void
  /** DF1125: the mesh is the part at a step; null: the finished part. */
  partStep?: PartStepView | null
  /** One surface drawn selected (a selected face, DF22), besides `selectedOperation`. */
  selectedSurface?: SurfaceId | null
  /**
   * Stock surfaces are selected per face (design, DF22): hovering the stock highlights only the
   * stock face under the pointer.
   */
  stockFaces?: boolean
  /**
   * A surface the UI points at outside the viewport (the `On` list's highlighted option, DF118
   * follow-up): highlighted as a pointer hover is, a construction surface's outline raised. The
   * pointer's own hover wins.
   */
  highlight?: SurfaceId | null
  /** Pointer hover over a surface (for a navigator row highlight); `null` when it leaves. */
  onHover?: (target: SurfaceTarget | null) => void
  /** Pick mode: crosshair, eligible surfaces highlighted, others dimmed. */
  pick?: PickRequest | null
  onPick?: (target: SurfaceTarget) => void
  /** Escape in pick mode. */
  onPickCancel?: () => void
  /** Mouse mapping setting (ui.md decision 10). */
  mousePreset?: MousePreset
  /** Project units of the measure tool's distances (task U3). */
  units?: UnitSystem
  /**
   * The measure tool's on state when the shell owns it (the main toolbar's Measure, DF19); absent:
   * the Viewport keeps its own.
   */
  measuring?: boolean
  onMeasuringChange?: (on: boolean) => void
  /**
   * Hardening DF619: the measure tool may run over this scene. Absent: only without a run scene
   * (the shell allows it in Plan, not in Run, where `D` jogs).
   */
  measurable?: boolean
  /**
   * The coordinate tool's on state when the shell owns it (the main toolbar's Coordinates,
   * hardening DF616); absent: the Viewport keeps its own. Measure and Coordinates exclude each other.
   */
  coordinates?: boolean
  onCoordinatesChange?: (on: boolean) => void
  /** DF1607: whether the view shows the part's bottom rather than its top (told on a change). */
  onSeenFromBelow?: ((below: boolean) => void) | undefined
  /**
   * Run (DF617): what the controller says of the work zero: Z0's level below the setup's stock top
   * (DF69) and the work offset `MPos − WPos` while connected (null: unknown), for the machine
   * coordinates line.
   */
  machine?: { readonly zeroLevel: number; readonly offset: Vec3 | null } | null
  /** The window's "Snap" toggle: the measure tool snaps to vertices and stock corners (task U3). */
  snap?: boolean
  /** Draw the part translucent so a reference ghost inside shows ("See through stock", DF2). */
  seeThrough?: boolean
  /** Run mode (task 3.12): toolpath playback, tool marker at `wpos`, work zero; `null` = none. */
  run?: RunScene | null
  /**
   * DF1200: Design's scene lies with this side up, turned into it as Plan's setups are, with a chip
   * naming it; names, axes and measures stay the part's. Ignored with a `run` scene (its own pose).
   */
  sideUp?: { readonly pose: Placement; readonly label: string } | null
  /**
   * Px of the viewport's right edge covered by an overlay (the inspector in narrow windows): the
   * view cube and its toolbar move left beside it (ui-view-cube.md § Rendering).
   */
  insetRight?: number
  /** Accessible text summary; defaults to the operation count and status. */
  summary?: string
  className?: string | undefined
  /**
   * Hardening DF228 RL1: the view is covered (Run's maximised dock): no frames are drawn; the
   * camera is kept and a frame is drawn again once uncovered.
   */
  paused?: boolean
  /**
   * EB4 (proposal-edge-finishes.md § Entry points, "Select edges first"): the Edges selection
   * filter's toggle beside the view cube and its key `E` (Design only; absent: not offered). While
   * on, the scene passes its loops as a `pick` with `loops`.
   */
  edgeFilter?: { readonly on: boolean; onToggle(): void } | undefined
}

const TOKEN_NAMES = [
  ...Object.values(PALETTE_TOKENS),
  ...Object.values(CUBE_TOKENS),
  '--font-ui',
  '--weight-medium',
]

/** `--delay-tooltip` (tokens.css): the view cube's tooltip waits this long. */
export const DELAY_TOOLTIP_MS = 450

const regionName = (r: CubeRegion): string => msg.cubeRegion(regionKind(r), regionWords(r))

/** Face labels for the cube's textures, by region key. */
const FACE_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  CUBE_REGIONS.filter((r) => regionKind(r) === 'face').map((r) => [regionKey(r), regionName(r)]),
)

const ACTIONS: Record<CameraAction, CameraControlsImpl['mouseButtons']['left']> = {
  orbit: CameraControlsImpl.ACTION.ROTATE,
  pan: CameraControlsImpl.ACTION.TRUCK,
  none: CameraControlsImpl.ACTION.NONE,
}

/** `--motion-emphasis` (tokens.css): the selection pulse. */
export const PULSE_MS = 450

/** 1 when `key` changes to a value, easing out to 0 over `PULSE_MS`; 0 under reduced motion. */
function usePulse(key: string | null, reduced: boolean): number {
  const [pulse, setPulse] = useState(0)
  useEffect(() => {
    if (key === null || reduced || typeof requestAnimationFrame === 'undefined') return
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / PULSE_MS)
      setPulse((1 - t) ** 2) // eases out: fades fast at first, then settles
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      setPulse(0)
    }
  }, [key, reduced])
  return pulse
}

/** True `delay` ms after `on` became true (false at once when it turns false). */
function useDelayed(on: boolean, delay: number): boolean {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!on) return
    const t = setTimeout(() => setLate(true), delay)
    return () => {
      clearTimeout(t)
      setLate(false)
    }
  }, [on, delay])
  return on && late
}

export function Viewport({
  view,
  mesh,
  geometry,
  stock = null,
  status = 'done',
  selectedOperation = null,
  outline = null,
  marker = null,
  frame = null,
  anchor = null,
  tabs = null,
  operationDrag = null,
  split = null,
  guide = null,
  findings = null,
  laserMarks = null,
  finishOutline = null,
  construction = null,
  planes = null,
  highlight = null,
  ghosts = null,
  referenceOverlay = null,
  deviation = null,
  focus = null,
  regionMarker = null,
  slotDimension = null,
  edgeSide = null,
  tinted = null,
  selectedAlso = null,
  hoveredOperations = null,
  outlineOnly = null,
  clonePath = null,
  partFrame = null,
  announcement = null,
  onSelect,
  onSurfaceClick,
  partStep = null,
  onHover,
  selectedSurface = null,
  stockFaces = false,
  pick = null,
  onPick,
  onPickCancel,
  mousePreset = 'default',
  units = 'mm',
  measuring: measuringProp,
  onMeasuringChange,
  measurable,
  coordinates: coordinatesProp,
  onCoordinatesChange,
  onSeenFromBelow,
  machine = null,
  snap = true,
  seeThrough = false,
  run = null,
  sideUp = null,
  insetRight = 0,
  summary,
  className,
  paused = false,
  edgeFilter,
}: ViewportProps): React.JSX.Element {
  const regionRef = useRef<HTMLDivElement>(null)
  const controls = useRef<CameraControlsImpl>(null)
  const down = useRef<{ x: number; y: number } | null>(null)
  // DF1193: what the first click of a double click hit (null: empty space)
  const firstClick = useRef<SurfaceTarget | null>(null)
  const summaryId = useId()
  const reducedMotion = useReducedMotion()
  // pick mode ending without a pick (Escape, the pressed pick toggle again) is announced politely
  // (ui.md#selection-and-picking, DF10); a click pick sets `picked` before the request clears
  const [shownPick, setShownPick] = useState(pick)
  const [picked, setPicked] = useState(false)
  const [pickNote, setPickNote] = useState('')
  if (pick !== shownPick) {
    setShownPick(pick)
    if (pick !== null) setPickNote('')
    else if (shownPick !== null) {
      // EB3: Pick edges ends with Escape or its toggle: finished, not cancelled
      setPickNote(picked || shownPick.loops !== undefined ? '' : msg.pickCancelled)
      setPicked(false)
    }
  }
  const tokens = useTokens(regionRef, TOKEN_NAMES)
  const palette = useMemo(() => paletteFrom(tokens), [tokens])
  // DF446: a software renderer draws without multisampling, at 1 ×
  const canvas = useMemo(() => canvasSettings(softwareWebGl()), [])
  const cube = useMemo(() => cubeColours(tokens), [tokens])
  const axisColours = useMemo(
    () => ({ x: palette.axisX, y: palette.axisY, z: palette.axisZ }),
    [palette],
  )
  const [hovered, setHovered] = useState<SurfaceTarget | undefined>(undefined)
  // DF225 U1: the toolpath legend's hidden groups (kept across modes: one canvas) and the move
  // under the pointer
  const [hiddenGroups, setHiddenGroups] = useState<ReadonlySet<RoleGroup>>(() => new Set())
  const [moveHover, setMoveHover] = useState<{ segment: number; x: number; y: number } | null>(null)
  const toggleGroup = useCallback((g: RoleGroup) => {
    setHiddenGroups((h) => {
      const next = new Set(h)
      if (!next.delete(g)) next.add(g)
      return next
    })
  }, [])

  const outdated = useDelayed(status === 'pending', DELAY_INDICATOR_MS) || status === 'failed'
  const pulse = usePulse(selectedOperation, reducedMotion)
  const surfaceState = useMemo<SurfaceState>(
    () => ({
      selectedOperation,
      selectedSurface,
      stockFaces,
      hovered: hovered?.surface ?? highlight,
      pickEligible: pick?.eligible ?? null,
      pickByEdge: pick?.edges !== undefined || pick?.loops !== undefined,
      outdated,
      pulse,
      tinted,
      selectedAlso,
      hoveredOperations,
      outlineOnly,
      rawStock: partStep !== null,
    }),
    [
      selectedOperation,
      selectedSurface,
      stockFaces,
      hovered,
      highlight,
      pick,
      outdated,
      pulse,
      tinted,
      selectedAlso,
      hoveredOperations,
      outlineOnly,
      partStep,
    ],
  )
  const runLines = run?.lines ?? null
  // DF306: a tilted setup's scene is drawn in its WCS (`RunScene.pose`)
  // DF1200: Design's lies with the selected operation's side up; its names stay the part's
  const sidePose = run === null ? (sideUp?.pose ?? null) : null
  const pose = run?.pose ?? sidePose
  const poseLabel = run === null ? sideUp?.label : run.poseLabel
  const runFrame = run?.frame
  const runEnvelope = run?.envelope
  const simBox = run?.simBox
  const fixtureTris = run?.fixture?.triangles
  const partBounds = useMemo(
    () =>
      // DF227 SM4b: a simulated stock is what is looked at: framed alone, not the travel
      simBox !== undefined
        ? placeBox(simBox, runFrame)
        : (ghosts ?? []).reduce<Box | undefined>(
            (b, g) => unionBox(b, g.box),
            unionBox(
              unionBox(mesh ? meshBounds(mesh) : undefined, stock ?? undefined),
              unionBox(
                runLines ? placeBox(linesBounds(runLines), runFrame) : undefined,
                runEnvelope
                  ? placeBox({ min: [...runEnvelope.min], max: [...runEnvelope.max] }, runFrame)
                  : undefined,
              ),
            ),
          ),
    [mesh, stock, runLines, runFrame, runEnvelope, ghosts, simBox],
  )
  // DF560: the posed scene turns about the part's centre (part frame)
  const pivot = useMemo(
    (): [number, number, number] =>
      partBounds === undefined
        ? [0, 0, 0]
        : ([0, 1, 2].map((i) => (partBounds.min[i]! + partBounds.max[i]!) / 2) as [
            number,
            number,
            number,
          ]),
    [partBounds],
  )
  // DF306: a posed scene is framed (and floored) in its pose, the fixture included
  const bounds = useMemo(() => {
    if (pose === null || partBounds === undefined) return partBounds
    const fixture = fixtureTris === undefined ? undefined : pointsBox(fixtureTris)
    return unionBox(
      poseBox(partBounds, pose),
      fixture === undefined ? undefined : poseBox(fixture, pose),
    )
  }, [partBounds, pose, fixtureTris])

  // pick mode: a normal glyph on every eligible face (ui.md#design-and-plan-controls-v02); an edge
  // pick draws the edges instead (edge-chamfers.md § UI)
  const pickEligible = pick?.eligible
  const byEdge = pick?.edges !== undefined || pick?.loops !== undefined
  const glyphs = useMemo(
    () =>
      mesh && pickEligible && !byEdge
        ? [
            ...surfaceGlyphs(mesh, pickEligible),
            // construction surfaces have no triangles: their glyph stands at the patch centroid
            ...(construction ?? [])
              .filter((c) => c.pickable && pickEligible.has(c.surface))
              .map((c) => ({ surface: c.surface, at: c.at, normal: c.normal })),
          ]
        : null,
    [mesh, pickEligible, byEdge, construction],
  )

  const hoveredRef = useRef<SurfaceTarget | undefined>(undefined)
  const hover = useCallback(
    (target: SurfaceTarget | undefined) => {
      if (hoveredRef.current?.surface === target?.surface) return
      hoveredRef.current = target
      setHovered(target)
      onHover?.(target ?? null)
    },
    [onHover],
  )

  // --- camera commands (view cube, toolbar, menu, keys) ---
  const animate = !reducedMotion
  /** Looks at the part from `direction` and fits it; keeps the camera's up (Fit) unless given. */
  const lookFrom = useCallback(
    (
      direction: readonly [number, number, number],
      cameraUp?: readonly [number, number, number],
    ) => {
      const c = controls.current
      if (!c) return
      const camera = c.camera as PerspectiveCamera
      if (cameraUp && camera.up.distanceTo(new Vector3(...cameraUp)) > 1e-9) {
        camera.up.set(...cameraUp)
        c.updateCameraUp()
      }
      if (!bounds) {
        // nothing to fit yet: turn about the current target at the current distance
        const t = c.getTarget(new Vector3(), true)
        const d = c.distance
        const n = normalize(direction)
        void c.setLookAt(t.x + n[0] * d, t.y + n[1] * d, t.z + n[2] * d, t.x, t.y, t.z, animate)
        return
      }
      const { position: p, target: t } = fitPose(direction, bounds, camera.aspect || 1, FOV_DEG)
      void c.setLookAt(p[0], p[1], p[2], t[0], t[1], t[2], animate)
    },
    [bounds, animate],
  )
  const goTo = useCallback(
    (view: CubeView) => lookFrom(cameraDirection(view), view.cameraUp),
    [lookFrom],
  )
  // DF1200: a named view shows the part's side; Iso looks from above, whatever side is up
  const preset = useCallback(
    (p: ViewPreset) => goTo(posedView(PRESET_REGION[p], p === 'iso' ? null : sidePose)),
    [goTo, sidePose],
  )
  const fitFrom = useCallback(
    (turn: (d: Vec3) => Vec3) => {
      const c = controls.current
      if (!c) return
      const pos = c.getPosition(new Vector3(), true)
      const tgt = c.getTarget(new Vector3(), true)
      lookFrom(turn(normalize([pos.x - tgt.x, pos.y - tgt.y, pos.z - tgt.z])))
    },
    [lookFrom],
  )
  const fit = useCallback(() => fitFrom((d) => d), [fitFrom])
  const designPose = run === null
  const poseKey = pose === null ? '' : JSON.stringify(pose)
  const posed = useRef(poseKey)
  const simFramed = useRef<string | undefined>(undefined)
  // QL2: each mode's camera (before the framing effects below: what a mode was framed for comes
  // back with its camera, so they frame only what changed meanwhile)
  const cameras = useRef(new Map<string, KeptCamera>())
  const cameraOf = useRef(view)
  const boundsSeen = useRef<Box | undefined>(undefined)
  /** Just changed: the box the camera stands for, until the new scene has one of its own. */
  const arriving = useRef<Box | undefined>(undefined)
  useEffect(() => {
    const c = controls.current
    if (!c || cameraOf.current === view) return
    const left = cameraOf.current
    cameraOf.current = view
    const seen = boundsSeen.current
    if (left !== undefined && seen !== undefined)
      cameras.current.set(left, {
        position: c.getPosition(new Vector3(), true),
        target: c.getTarget(new Vector3(), true),
        up: c.camera.up.clone(),
        poseKey: posed.current,
        simFrame: simFramed.current,
        bounds: seen,
      })
    const kept = view === undefined ? undefined : cameras.current.get(view)
    arriving.current = kept?.bounds ?? seen
    simFramed.current = kept?.simFrame
    if (kept === undefined) return
    posed.current = kept.poseKey
    if (c.camera.up.distanceTo(kept.up) > 1e-9) {
      c.camera.up.copy(kept.up)
      c.updateCameraUp()
    }
    const { position: p, target: t } = kept
    void c.setLookAt(p.x, p.y, p.z, t.x, t.y, t.z, false)
  }, [view])
  // the scene lies elsewhere than what the camera stands for (a machine's coordinates, another
  // part): framed, or it would show nothing
  useEffect(() => {
    if (bounds === undefined) return
    boundsSeen.current = bounds
    const from = arriving.current
    arriving.current = undefined
    if (from !== undefined && boxesApart(from, bounds)) fit()
  }, [bounds, view, fit])
  // DF306: posing (or unposing) the scene frames it again from the current view, animated
  useEffect(() => {
    if (posed.current === poseKey || bounds === undefined || !controls.current) return
    posed.current = poseKey
    // DF1607: in Design the selected side was turned up to be seen: never from below it
    if (designPose) fitFrom(fromAbove)
    else fit()
  }, [poseKey, bounds, fit, fitFrom, designPose])
  // the zoom buttons, + / − and Cmd/Ctrl + plus / minus (DF335): a dolly step to the target
  const zoomStep = useCallback(
    (direction: 1 | -1) => {
      const c = controls.current
      if (!c) return
      void c.dolly(direction * c.distance * ZOOM_STEP, animate)
    },
    [animate],
  )
  useCanvasZoom(regionRef, { zoom: zoomStep, fit })
  // DF227 SM4b: the simulated stock framed when it is laid (from Iso) and when the work zero
  // changes (DF638: any new G54; the stock moves in the work frame; from the current view)
  const simFrame = run?.simFrame
  useEffect(() => {
    if (simFrame === undefined) {
      simFramed.current = undefined
      return
    }
    if (simFramed.current === simFrame || bounds === undefined || !controls.current) return
    const first = simFramed.current === undefined
    simFramed.current = simFrame
    if (first) preset('iso')
    else fit()
  }, [simFrame, bounds, preset, fit])
  // a requested box (a compare region, DF60 P5; a deviation region, U4): fitted from the current
  // view direction, once per request (a mode switch back hands the same request in again)
  const framed = useRef(new WeakSet<object>())
  useEffect(() => {
    const c = controls.current
    const f = focus
    if (!c || f == null || framed.current.has(f)) return
    framed.current.add(f)
    const camera = c.camera as PerspectiveCamera
    const pos = c.getPosition(new Vector3(), true)
    const tgt = c.getTarget(new Vector3(), true)
    const dir = normalize([pos.x - tgt.x, pos.y - tgt.y, pos.z - tgt.z])
    // DF560: a part-frame box framed where the posed scene draws it
    const box = pose === null ? f.box : poseBox(f.box, pose)
    const { position: p, target: t } = fitPose(dir, box, camera.aspect || 1, FOV_DEG)
    void c.setLookAt(p[0], p[1], p[2], t[0], t[1], t[2], animate)
  }, [focus, animate, pose])

  // --- view cube: the setup (Plan, Run), the view shown, hover and clicks ---
  // DF560: in a posed scene the setup's frame as drawn (its up face is the cube's Top)
  const setupFrame: Placement | null = useMemo(
    () => (runFrame === undefined ? null : pose ? posePlacement(runFrame, pose) : runFrame),
    [runFrame, pose],
  )
  const setup = useMemo(() => (setupFrame ? setupView(setupFrame) : null), [setupFrame])
  const setupFace = useMemo(
    () => (setupFrame ? (faceRegionOf(setupFrame.n) ?? null) : null),
    [setupFrame],
  )
  const axesRef = useRef<CameraAxes | null>(null)
  /** DF1200: the scene's rotation as drawn (PoseGroup writes it), for Design's view cube. */
  const turn = useRef(new Quaternion())
  // R18: in pick mode, whether no eligible surface faces the camera (nothing would light up); the
  // banner then says so. Checked as the camera moves and as the eligible surfaces change.
  const glyphsRef = useRef(glyphs)
  const [noneFacing, setNoneFacing] = useState(false)
  const checkFacing = useCallback(() => {
    const g = glyphsRef.current
    const axes = axesRef.current
    const none =
      g !== null &&
      axes !== null &&
      !g.some((x) =>
        facesCamera(pose === null ? x.normal : [...posedDirection(x.normal, pose)], axes.back),
      )
    setNoneFacing((prev) => (prev === none ? prev : none))
  }, [pose])
  useEffect(() => {
    glyphsRef.current = glyphs
    checkFacing()
  }, [glyphs, checkFacing])
  const [shown, setShown] = useState<ShownView>({ kind: 'custom' })
  const [along, setAlong] = useState<CubeRegion | null>(null)
  // the scene's first fit is done (Scene's FrameOnce): the camera no longer stands at its default
  const firstFit = useRef(false)
  const onFramed = useCallback(() => {
    firstFit.current = true
  }, [])
  const belowRef = useRef(false)
  const onCamera = useCallback(
    (axes: CameraAxes) => {
      axesRef.current = axes
      checkFacing()
      const below = seenFromBelow(axes.back, sidePose)
      if (below !== belowRef.current) {
        belowRef.current = below
        onSeenFromBelow?.(below)
      }
      // the camera's distance and target for e2e checks (DF335), written without a render each
      // frame: now (`data-camera-distance`, `-target`) and where it is heading (`-end`, the
      // controls' end pose), and `data-camera-framed` once the first fit stands. A check waits
      // for now = end at a new end, not for time: the frame loop may run at 1 Hz in a hidden
      // window, so a dolly's tail stood still for over 600 ms (DF850). A view change turns the
      // camera at one distance and target: its position now and at the end pose
      // (`data-camera-position`, `-position-end`) tell when it rests (DF926)
      const c = controls.current
      const el = regionRef.current
      if (c && el) {
        const t = c.getTarget(new Vector3())
        const te = c.getTarget(new Vector3(), true)
        const pe = c.getPosition(new Vector3(), true)
        const xyz = (v: Vector3) => `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`
        el.dataset['cameraDistance'] = c.distance.toFixed(3)
        el.dataset['cameraTarget'] = xyz(t)
        el.dataset['cameraEnd'] = `${pe.distanceTo(te).toFixed(3)}|${xyz(te)}`
        el.dataset['cameraPosition'] = xyz(c.getPosition(new Vector3()))
        el.dataset['cameraPositionEnd'] = xyz(pe)
        if (firstFit.current) el.dataset['cameraFramed'] = ''
      }
      const next = shownView(axes, setup, sidePose)
      setShown((prev) => (sameShownView(prev, next) ? prev : next))
      const region = regionAlong(axes, sidePose) ?? null
      setAlong((prev) => (prev === region || sameRegion(prev, region) ? prev : region))
    },
    [setup, sidePose, checkFacing, onSeenFromBelow],
  )
  const [cubeHover, setCubeHover] = useState<CubeRegion | null>(null)
  const onCubeHover = useCallback(
    (r: CubeRegion | null) =>
      setCubeHover((prev) => (prev === r || sameRegion(prev, r) ? prev : r)),
    [],
  )
  /** The view a click on a region gives: the setup view on the setup's up face, else its own. */
  const isSetupFace = useCallback(
    (r: CubeRegion | null): boolean => setup !== null && sameRegion(r, setupFace),
    [setup, setupFace],
  )
  /**
   * A click at `target` (null: empty space). The second click of a double click goes to what the
   * first one hit: the view may be on its way to that operation's side by then (DF1193, DF1200).
   */
  const selectAt = (target: SurfaceTarget | null, e: MouseEvent) => {
    const first = firstClick.current
    if (e.type === 'click' && e.detail >= 2 && first !== null)
      return onSelect?.(first, { alt: e.altKey, double: true })
    firstClick.current = target
    if (target === null) onSelect?.(null)
    else onSelect?.(target, { alt: e.altKey })
  }
  const onCubeClick = useCallback(
    (r: CubeRegion, e: MouseEvent) => {
      if (!isClick(down.current, { x: e.clientX, y: e.clientY })) return
      const view = isSetupFace(r) && setup ? setup : posedView(r, sidePose)
      if (axesRef.current && showsView(axesRef.current, view)) return // already in view (C4)
      goTo(view)
    },
    [isSetupFace, setup, goTo, sidePose],
  )
  const [pressing, setPressing] = useState(false)
  // the pointer over the cube's square: the cube turns opaque (DF19)
  const [overCube, setOverCube] = useState(false)
  // the measure tool (task U3): on/off (the shell's when it passes `measuring`, DF19) and the
  // picked points, never stored
  const [ownMeasuring, setOwnMeasuring] = useState(false)
  const measuring = measuringProp ?? ownMeasuring
  // the coordinate tool (hardening DF616): on/off (the shell's when it passes `coordinates`)
  const [ownCoordinates, setOwnCoordinates] = useState(false)
  const coordinates = coordinatesProp ?? ownCoordinates
  // Measure and Coordinates exclude each other: turning one on turns the other off
  const setMeasuring = useCallback(
    (on: boolean) => {
      setOwnMeasuring(on)
      onMeasuringChange?.(on)
      if (on) {
        setOwnCoordinates(false)
        onCoordinatesChange?.(false)
      }
    },
    [onMeasuringChange, onCoordinatesChange],
  )
  const setCoordinates = useCallback(
    (on: boolean) => {
      setOwnCoordinates(on)
      onCoordinatesChange?.(on)
      if (on) {
        setOwnMeasuring(false)
        onMeasuringChange?.(false)
      }
    },
    [onMeasuringChange, onCoordinatesChange],
  )
  const [measurePoints, setMeasurePoints] = useState<MeasurePoints>({ a: null, b: null })
  // kept in the part frame, so they stay on the part when the scene turns (DF1200)
  const measureInScene = useMemo(
    (): MeasurePoints => ({
      a: measurePoints.a && partToScene(measurePoints.a, pose),
      b: measurePoints.b && partToScene(measurePoints.b, pose),
    }),
    [measurePoints, pose],
  )
  const [measureAxis, setMeasureAxis] = useState<AxisName | null>(null)
  // the points go when the tool ends, wherever it was ended (the main toolbar, DF19)
  const [measuredWhile, setMeasuredWhile] = useState(measuring)
  if (measuredWhile !== measuring) {
    setMeasuredWhile(measuring)
    if (!measuring) {
      setMeasurePoints({ a: null, b: null })
      setMeasureAxis(null)
    }
  }
  // pick mode wins over the measure tool while it runs; a run scene has none unless allowed
  // (hardening DF619: Plan's scene allows it, Run's not)
  const measureOn = measuring && !pick && (measurable ?? !run)
  // the coordinate tool's pins (part frame), kept while it is on (DF616)
  const [pinState, pinAction] = useReducer(pinsReducer<Vec3>, NO_PINS as PinState<Vec3>)
  const [copiedPin, setCopiedPin] = useState<number | null>(null)
  const [coordNote, setCoordNote] = useState('')
  const [coordWhile, setCoordWhile] = useState(coordinates)
  if (coordWhile !== coordinates) {
    setCoordWhile(coordinates)
    if (!coordinates) {
      pinAction({ kind: 'clear' })
      setCopiedPin(null)
    }
  }
  const coordOn = coordinates && !pick
  // DF1190: the selected operation moves in the view while the key is held
  const movable = pick || measureOn || coordOn ? null : operationDrag
  const moveKey = useMoveKey(regionRef, movable !== null)
  // DF225 U1: hover a move for its role, except while picking (the legend's toggles always apply)
  const hoverMoves = run?.lines != null && run.lines.segments > 0 && !pick
  const toolpathView = useMemo(
    (): ToolpathView => ({
      hidden: hiddenGroups,
      ...(hoverMoves ? { onHover: setMoveHover } : {}),
    }),
    [hiddenGroups, hoverMoves],
  )
  const hoverLines = hoverMoves ? run.lines : null
  const shownHover =
    moveHover !== null && hoverLines !== null && moveHover.segment < hoverLines.segments
      ? moveHover
      : null
  const endMeasure = useCallback(() => setMeasuring(false), [setMeasuring])
  const toggleMeasure = useCallback(() => setMeasuring(!measuring), [measuring, setMeasuring])
  const toggleCoordinates = useCallback(
    () => setCoordinates(!coordinates),
    [coordinates, setCoordinates],
  )
  // DF616: Design reads the part frame; a run scene (Plan, Run) the setup's work coordinates,
  // Run also machine coordinates once the work offset is known (DF617)
  const hasRun = run !== null
  const runWcs = run?.frame
  const zeroLevel = machine?.zeroLevel
  const machineOffset = machine?.offset
  // PF2: Design reads a framed part from its frame's corner (part zero)
  const frameX = partFrame?.rect.x
  const frameY = partFrame?.rect.y
  const partZero = useMemo(
    () => (frameX === undefined || frameY === undefined ? undefined : ([frameX, frameY] as const)),
    [frameX, frameY],
  )
  const coordContext = useMemo(
    (): CoordinateContext =>
      hasRun
        ? {
            frame: 'work',
            pose,
            wcs: runWcs ?? null,
            zeroLevel: zeroLevel ?? 0,
            machineOffset: machineOffset ?? null,
          }
        : partZero === undefined
          ? { frame: 'part' }
          : { frame: 'part', partZero: [partZero[0], partZero[1], 0] },
    [hasRun, pose, runWcs, zeroLevel, machineOffset, partZero],
  )
  const readPoint = useCallback(
    (p: Vec3) => reading3d(p, coordContext, units),
    [coordContext, units],
  )
  const pinPick = useCallback(
    (p: Vec3 | null) => {
      if (p === null) {
        pinAction({ kind: 'select', id: null })
        return
      }
      pinAction({ kind: 'add', at: p })
      const r = readPoint(p)
      setCoordNote(`${r.frame} ${r.text}`)
    },
    [readPoint],
  )
  const copyPin = useCallback(
    (id: number) => {
      const pin = pinState.pins.find((p) => p.id === id)
      if (pin === undefined) return
      pinAction({ kind: 'select', id })
      const r = readPoint(pin.at)
      void copyReading(r).then((ok) => {
        setCoordNote(
          ok ? snapMessages.coordinates.copied(r.copy) : snapMessages.coordinates.copyFailed,
        )
        if (ok) setCopiedPin(id)
      })
    },
    [pinState.pins, readPoint],
  )
  useEffect(() => {
    if (copiedPin === null) return
    const t = setTimeout(() => setCopiedPin(null), 600)
    return () => clearTimeout(t)
  }, [copiedPin])
  const clearPins = useCallback(() => {
    pinAction({ kind: 'clear' })
    setCoordNote(snapMessages.coordinates.cleared)
  }, [])
  // Escape ends the coordinate tool; Delete (or Backspace) removes the selected pin while the
  // focus is in the view or nowhere (a navigator row's Delete stays the row's)
  const pinSelected = pinState.selected !== null
  useEffect(() => {
    if (!coordOn) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented && !escapeTakenOnlyByTooltip(e)) return
      const t = e.target
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return
      if (t instanceof Element && t.closest('[role="dialog"],[role="menu"]')) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setCoordinates(false)
        return
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && pinSelected) {
        const inView =
          t === document.body ||
          t === document.documentElement ||
          (t instanceof Node && regionRef.current?.contains(t) === true)
        if (!inView) return
        e.preventDefault()
        pinAction({ kind: 'remove' })
        setCoordNote(snapMessages.coordinates.removed)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [coordOn, pinSelected, setCoordinates])
  // two points set: the next click only clears them (DF21)
  const measurePick = useCallback(
    (at: Vec3 | null) => {
      const p = at && sceneToPart(at, pose)
      setMeasurePoints((m) =>
        m.b !== null
          ? { a: null, b: null }
          : p === null
            ? m
            : m.a === null
              ? { a: p, b: null }
              : { a: m.a, b: p },
      )
    },
    [pose],
  )
  // Escape while measuring clears the points first, then ends the tool (DF21); on the document,
  // since the Measure button lives in the main toolbar, outside the viewport region (DF19)
  const measureHasPoints = measurePoints.a !== null
  useEffect(() => {
    if (!measureOn) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || (e.defaultPrevented && !escapeTakenOnlyByTooltip(e))) return
      const t = e.target
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return
      if (t instanceof Element && t.closest('[role="dialog"],[role="menu"]')) return
      e.preventDefault()
      if (measureHasPoints) setMeasurePoints({ a: null, b: null })
      else endMeasure()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [measureOn, measureHasPoints, endMeasure])
  useEffect(() => {
    if (!pressing) return
    const up = (): void => setPressing(false)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  }, [pressing])
  const tooltipOpen = useDelayed(cubeHover !== null, DELAY_TOOLTIP_MS) && !pressing
  const tooltipText = cubeHover
    ? isSetupFace(cubeHover)
      ? msg.setupRegion(regionName(cubeHover))
      : regionName(cubeHover)
    : ''
  const tooltipShortcut =
    cubeHover &&
    !isSetupFace(cubeHover) &&
    // the Iso key keeps its view from above (preset)
    (sidePose === null || regionKind(cubeHover) === 'face')
      ? regionShortcut(cubeHover)
      : undefined
  const shownName =
    shown.kind === 'region'
      ? regionName(shown.region)
      : shown.kind === 'setup'
        ? msg.setupView
        : null
  // DF198 BH2: the bed holes' view toggle (kept across modes: one canvas), shown with a pattern
  const [bedShown, setBedShown] = useState(true)
  const hasBed = run?.bed !== undefined
  const shownRun = useMemo(
    () => (run && run.bed !== undefined && !bedShown ? { ...run, bed: undefined } : run),
    [run, bedShown],
  )
  const viewItems = useMemo<MenuEntry[]>(
    () => [
      ...VIEW_PRESETS.map((p) => ({
        label: msg.preset[p],
        shortcut: PRESET_SHORTCUT[p],
        onSelect: () => preset(p),
      })),
      ...(setup
        ? (['separator', { label: msg.setupView, onSelect: () => goTo(setup) }] as const)
        : []),
      ...(hasBed
        ? ([
            'separator',
            {
              label: msg.bedHoles,
              checked: bedShown,
              toggle: true,
              onSelect: () => setBedShown((v) => !v),
            },
          ] as const)
        : []),
    ],
    [preset, goTo, setup, hasBed, bedShown],
  )

  // Mouse preset: applied on every press (the Shift modifier selects the action).
  const applyButtons = (shift: boolean): void => {
    const c = controls.current
    if (!c) return
    const map = mouseButtons(mousePreset, shift)
    c.mouseButtons.left = ACTIONS[map.left]
    c.mouseButtons.middle = ACTIONS[map.middle]
    c.mouseButtons.right = ACTIONS[map.right]
    c.mouseButtons.wheel = CameraControlsImpl.ACTION.DOLLY
  }
  useEffect(() => applyButtons(false))

  // Wheel (wheel.ts, DF335): a trackpad scroll pans (camera-controls' TRUCK by its deltas), a mouse
  // wheel notch or a pinch dollies to the cursor, Shift + mouse wheel pans sideways. Classified in
  // the capture phase, before camera-controls' own listener on the canvas reads `mouseButtons.wheel`.
  // Mouse and pinch events are re-sent without `ctrlKey` (camera-controls turns a `ctrlKey` wheel
  // into a field-of-view zoom, which Fit does not undo) with the pixel `deltaY` that dollies by the
  // classified zoom (`cameraWheel`: camera-controls would dolly a macOS notch of 4 px by 2 % only,
  // and a pinch 3× less off macOS, DF440), or with Shift the sideways pan's `deltaX`.
  const wheelHistory = useRef<WheelHistory | null>(null)
  useEffect(() => {
    const region = regionRef.current
    if (!region) return
    const resent = new WeakSet<Event>()
    const onWheel = (e: WheelEvent): void => {
      const c = controls.current
      if (!c || resent.has(e)) return
      const source = classifyWheel(e, wheelHistory.current, e.timeStamp, IS_MAC_WHEEL)
      wheelHistory.current = { source, time: e.timeStamp }
      const action = wheelAction(e, source, IS_MAC_WHEEL)
      c.mouseButtons.wheel =
        action.kind === 'pan' ? CameraControlsImpl.ACTION.TRUCK : CameraControlsImpl.ACTION.DOLLY
      if (source === 'trackpad' || !e.target) return
      e.preventDefault()
      e.stopPropagation()
      const copy = new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        ...cameraWheel(action, IS_MAC_WHEEL),
      })
      resent.add(copy)
      e.target.dispatchEvent(copy)
    }
    region.addEventListener('wheel', onWheel, { capture: true, passive: false })
    return () => region.removeEventListener('wheel', onWheel, { capture: true })
  }, [])

  // Escape cancels pick mode wherever focus is (the field that started it keeps focus). DF643:
  // not an Escape a menu, popover or dialog already took (Radix closes its layer and prevents
  // the default first, in the capture phase): one Esc closes the "Add to" menu only. DF740: one
  // only a tooltip took still counts, here and for the tools above.
  useEffect(() => {
    if (!pick) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || (e.defaultPrevented && !escapeTakenOnlyByTooltip(e))) return
      e.preventDefault()
      onPickCancel?.()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [pick, onPickCancel])

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
    if (
      (e.key === 'd' || e.key === 'D') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      !pick &&
      (measurable ?? !run)
    ) {
      e.preventDefault()
      toggleMeasure()
      return
    }
    // EB4: E turns Design's Edges selection filter on and off (a field's pick keeps the key)
    if (
      (e.key === 'e' || e.key === 'E') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      edgeFilter !== undefined &&
      (!pick || edgeFilter.on)
    ) {
      e.preventDefault()
      edgeFilter.onToggle()
      return
    }
    // DF616: C turns the coordinate tool on and off, in every mode
    if (
      (e.key === 'c' || e.key === 'C') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      !pick
    ) {
      e.preventDefault()
      toggleCoordinates()
      return
    }
    const key = viewportKey(e, e.target === e.currentTarget)
    if (!key) return
    if (key.kind === 'escape') {
      if (pick) return // handled by the document listener
      if (measureOn || coordOn) return // handled by the document listeners (DF21, DF616)
      // DF580: a mode without a selection handler (plan) clears its selection on the window
      if (!onSelect) return
      e.preventDefault()
      onSelect(null)
      return
    }
    const c = controls.current
    if (!c) return
    e.preventDefault()
    const distance = c.distance
    switch (key.kind) {
      case 'preset':
        preset(key.preset)
        break
      case 'fit':
        fit()
        break
      case 'orbit':
        void c.rotate(key.azimuth, key.polar, animate)
        break
      case 'pan':
        void c.truck(key.x * distance * PAN_STEP, -key.y * distance * PAN_STEP, animate)
        break
      case 'zoom':
        zoomStep(key.direction)
        break
    }
  }

  const operations = mesh ? meshOperations(mesh).filter((o) => o !== 'stock').length : 0
  // along the part's axes in Design, the posed setup's in Plan (DF619)
  const ends = run === null ? measurePoints : measureInScene
  const measured = ends.a !== null && ends.b !== null ? measureBetween(ends.a, ends.b) : null
  // DF552 (UX audit 3 M8): the measured distance in the summary too, not only announced once
  const measuredText = measured
    ? snapMessages.measure.summary(
        measured.distance,
        [
          ['x', measured.deltas[0]!],
          ['y', measured.deltas[1]!],
          ['z', measured.deltas[2]!],
        ],
        units,
      )
    : undefined
  const text = [
    summary ?? msg.summary({ operations, status: mesh ? status : 'empty' }),
    regionMarker?.label,
    run?.rest ? msg.restShaded : undefined,
    run?.inProcessStock && !run.simStock
      ? msg.inProcessStock(run.inProcessStock.operations)
      : undefined,
    run?.simStock ? msg.simStock : undefined,
    partStep ? msg.partStep(partStep.operations) : undefined,
    measuredText,
  ]
    .filter(Boolean)
    .join(' ')
  const showLegend = Boolean(run?.lines && run.lines.segments > 0 && run.noLegend !== true)
  const showPoseChip = Boolean(pose && poseLabel)
  // DF1190: its handles, else the reason while the key is held
  const mover = movable !== null && !('refused' in movable) ? movable : null
  const refused = movable !== null && 'refused' in movable && moveKey ? movable.refused : null

  return (
    <div
      ref={regionRef}
      role="region"
      aria-label={msg.region}
      aria-describedby={summaryId}
      tabIndex={0}
      className={[styles['viewport'], className].filter(Boolean).join(' ')}
      data-picking={pick ? '' : undefined}
      data-measuring={measureOn ? '' : undefined}
      data-coordinates={coordOn ? coordContext.frame : undefined}
      data-hover={hovered && (!pick || pick.eligible.has(hovered.surface)) ? '' : undefined}
      data-posed={pose ? '' : undefined}
      // DF890: how each drawn plane sheet lies ("plane1@slope": through a sloped floor)
      data-plane-sheets={
        planes && planes.length > 0
          ? [...new Set(planes.map((p) => `${p.id}@${p.through}`))].join(' ')
          : undefined
      }
      // DF560: the part direction that points up in the posed scene ("-z" for a bottom setup)
      data-pose-up={pose ? poseUp(pose) : undefined}
      // the run scene for tests (DF129 RC6): segments drawn, how many dimmed as done, the ghost
      data-toolpath-segments={run?.lines?.segments}
      data-toolpath-done={run?.lines ? run.done : undefined}
      // v0.7 PW5: the selected plan operation's toolpath (the others faded)
      data-toolpath-focused={run?.focused}
      data-ghost={run?.ghost ? '' : undefined}
      // DF888: the tool marker's shape (its key; "generic": the stand-in cone); DF887: a holder ghost
      data-tool-shape={run?.tool ? (run.toolShape?.key ?? 'generic') : undefined}
      data-holder-ghost-shown={run?.holder ? '' : undefined}
      // DF135 C5: the in-process stock drawn, by its already-cut operations
      data-in-process-stock={run?.inProcessStock?.operations}
      // DF1125: the part at a step, by its operations cut
      data-part-step={partStep?.operations}
      // STQ10: the simulation's finding rings drawn (a tilted playback's rapid marks)
      data-sim-findings={run?.simFindings?.points.length}
      onKeyDown={onKeyDown}
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect()
        const over =
          e.target instanceof HTMLCanvasElement && inCubeBox(e.clientX, e.clientY, rect, insetRight)
        if (over !== overCube) setOverCube(over)
      }}
      onPointerLeave={() => setOverCube(false)}
      // v0.7 PW5: a click on a hovered move selects its toolpath's operation (plan scene)
      onClick={(e) => {
        const click = run?.onToolpathClick
        if (click === undefined || shownHover === null || hoverLines === null || pick) return
        if (measureOn || coordOn || !isClick(down.current, { x: e.clientX, y: e.clientY })) return
        click(toolpathOfSegment(hoverLines, shownHover.segment))
      }}
      onPointerDownCapture={(e) => {
        down.current = { x: e.clientX, y: e.clientY }
        const rect = e.currentTarget.getBoundingClientRect()
        const onCube =
          e.target instanceof HTMLCanvasElement && inCubeBox(e.clientX, e.clientY, rect, insetRight)
        if (!onCube) {
          applyButtons(e.shiftKey)
          return
        }
        // a drag on the cube orbits like the default left-drag, whatever the preset (C5)
        setPressing(true)
        const c = controls.current
        if (!c) return
        const map = mouseButtons('default', false)
        c.mouseButtons.left = ACTIONS[map.left]
        c.mouseButtons.middle = ACTIONS[map.middle]
        c.mouseButtons.right = ACTIONS[map.right]
      }}
    >
      <Canvas
        className={styles['canvas']}
        data-testid="viewport-canvas"
        frameloop={paused ? 'never' : 'demand'}
        flat
        gl={{ antialias: canvas.antialias }}
        dpr={[...canvas.dpr]}
        camera={{ fov: FOV_DEG, near: 0.5, far: 50000, up: [0, 0, 1], position: [200, -200, 200] }}
        onPointerMissed={(e) => {
          if (
            !pick &&
            !measureOn &&
            !coordOn &&
            isClick(down.current, { x: e.clientX, y: e.clientY })
          )
            // a double click is over with its second click (`dblclick` comes after it)
            if (e.type !== 'dblclick') selectAt(null, e)
        }}
      >
        <Scene
          onFramed={onFramed}
          paused={paused}
          pose={pose}
          pivot={pivot}
          axesOnPart={run === null}
          turn={turn}
          mesh={mesh}
          geometry={geometry}
          stock={stock}
          partFrame={pick ? null : partFrame}
          bounds={bounds}
          palette={palette}
          surfaceState={surfaceState}
          partStep={partStep}
          outline={status === 'pending' ? outline : null}
          marker={status === 'failed' ? marker : null}
          glyphs={glyphs}
          pickEdges={
            pick?.edges
              ? {
                  edges: pick.edges,
                  hovered:
                    hovered && pick.eligible.has(hovered.surface)
                      ? surfaceOwner(hovered.surface)
                      : null,
                }
              : null
          }
          loopPick={pick?.loops ?? null}
          construction={construction}
          planes={planes}
          hovered={
            pick && hovered && pick.eligible.has(hovered.surface) ? hovered.surface : highlight
          }
          frame={frame}
          anchor={anchor}
          tabs={pick ? null : tabs}
          operationDrag={mover}
          // the view cube keeps its press, over a pocket too
          moveKey={moveKey && !overCube}
          split={pick ? null : split}
          clonePath={pick ? null : clonePath}
          guide={guide}
          findings={pick ? null : findings}
          laserMarks={laserMarks}
          finishOutline={pick ? null : finishOutline}
          ghosts={ghosts}
          referenceOverlay={pick && !referenceOverlay?.facePick ? null : referenceOverlay}
          deviation={deviation}
          regionMarker={regionMarker}
          slotDimension={pick ? null : slotDimension}
          edgeSide={pick ? null : edgeSide}
          seeThrough={seeThrough}
          reducedMotion={reducedMotion}
          controlsRef={controls}
          run={shownRun}
          toolpathView={run?.lines ? toolpathView : undefined}
          onHover={hover}
          onClick={(target, e) => {
            if (measureOn || coordOn) return
            if (!isClick(down.current, { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY }))
              return
            if (pick) {
              // EB3: Pick edges toggles loops itself (EdgePick3d), never a surface
              if (pick.loops !== undefined || !pick.eligible.has(target.surface)) return
              setPicked(true)
              onPick?.(target)
            } else if (onSelect) selectAt(target, e.nativeEvent)
            // a move under the pointer selects its toolpath instead (above)
            else if (run?.onToolpathClick === undefined || shownHover === null)
              onSurfaceClick?.(target)
          }}
        />
        {measureOn ? (
          <Measure3d
            points={measureInScene}
            partAxes={run === null}
            onPick={measurePick}
            onAxis={setMeasureAxis}
            stock={stock}
            snap={snap}
            units={units}
            palette={palette}
            pose={pose}
          />
        ) : null}
        {coordOn ? (
          <Coord3d
            pins={pinState.pins}
            selected={pinState.selected}
            copied={copiedPin}
            onPin={pinPick}
            onCopy={copyPin}
            read={readPoint}
            stock={stock}
            snap={snap}
            pose={pose}
            palette={palette}
          />
        ) : null}
        <ViewCube
          colours={cube}
          axes={axisColours}
          labels={FACE_LABELS}
          font={tokens['--font-ui'] ?? ''}
          weight={tokens['--weight-medium'] ?? ''}
          hovered={cubeHover}
          current={along}
          setupFace={setup ? setupFace : null}
          insetRight={insetRight}
          active={overCube || pressing}
          reducedMotion={reducedMotion}
          onHover={onCubeHover}
          onClick={onCubeClick}
          onCamera={onCamera}
          turn={run === null ? turn : undefined}
        />
      </Canvas>
      <div
        className={styles['cube']}
        style={insetRight ? { transform: `translateX(${-insetRight}px)` } : undefined}
      >
        <Tooltip
          content={tooltipText}
          {...(tooltipShortcut ? { shortcut: tooltipShortcut } : {})}
          line={msg.controlTips.cube}
          side="left"
          open={tooltipOpen}
        >
          <span className={styles['cubeAnchor']} aria-hidden="true" />
        </Tooltip>
        <Toolbar label={msg.toolbar} floating orientation="vertical" className={styles['toolbar']}>
          <ToolbarButton
            label={msg.fit}
            shortcut="F"
            line={msg.controlTips.fit}
            icon={<Icon name="fit" />}
            tooltipSide="left"
            onClick={fit}
          />
          <ToolbarButton
            label={msg.zoomIn}
            shortcut={ZOOM_IN_SHORTCUT}
            line={msg.controlTips.zoomIn}
            icon={<Icon name="zoom-in" />}
            tooltipSide="left"
            onClick={() => zoomStep(1)}
          />
          <ToolbarButton
            label={msg.zoomOut}
            shortcut={ZOOM_OUT_SHORTCUT}
            line={msg.controlTips.zoomOut}
            icon={<Icon name="zoom-out" />}
            tooltipSide="left"
            onClick={() => zoomStep(-1)}
          />
          <Menu label={msg.views} align="end" items={viewItems}>
            <ToolbarButton
              label={msg.views}
              line={msg.controlTips.views}
              icon={<Icon name="iso" />}
              tooltipSide="left"
            />
          </Menu>
          {edgeFilter === undefined ? null : (
            <ToolbarButton
              label={msg.edges}
              shortcut="E"
              line={msg.controlTips.edges}
              icon={<Icon name="edges" />}
              pressed={edgeFilter.on}
              tooltipSide="left"
              onClick={edgeFilter.onToggle}
            />
          )}
          {/* the shell's main toolbar owns Measure (DF19); without it (gallery, tests) it is here */}
          {!(measurable ?? !run) || measuringProp !== undefined ? null : (
            <ToolbarButton
              label={snapMessages.measure.tool}
              shortcut="D"
              icon={<Icon name="measure" />}
              pressed={measureOn}
              tooltipSide="left"
              onClick={toggleMeasure}
            />
          )}
          {coordinatesProp !== undefined ? null : (
            <ToolbarButton
              label={snapMessages.coordinates.tool}
              shortcut="C"
              icon={<Icon name="coordinates" />}
              pressed={coordOn}
              tooltipSide="left"
              onClick={toggleCoordinates}
            />
          )}
        </Toolbar>
      </div>
      {/* DF582: the toolpath legend (left) and the pose chip (right) share one bottom row, so a
          narrow view wraps the chip above the legend instead of laying one over the other */}
      {showLegend || showPoseChip || mover !== null || refused !== null ? (
        <div
          className={styles['viewBottom']}
          data-testid="view-bottom"
          style={insetRight ? { right: `calc(var(--space-3) + ${insetRight}px)` } : undefined}
        >
          {showLegend ? <ToolpathLegend hidden={hiddenGroups} onToggle={toggleGroup} /> : null}
          {mover !== null ? (
            <div className={styles['keyHint']} data-testid="move-hint">
              <kbd>{MOVE_KEY_CAP}</kbd>{' '}
              {mover.shape.kind === 'named' ? msg.moveHint.named : msg.moveHint.sized}
            </div>
          ) : refused !== null ? (
            <div className={styles['keyHint']} data-testid="move-refused" role="status">
              {refused}
            </div>
          ) : null}
          {/* DF560: which setup the posed scene shows, as it sits on the machine */}
          {showPoseChip ? (
            <div key={poseLabel} className={styles['poseChip']} data-testid="pose-chip">
              {poseLabel}
            </div>
          ) : null}
        </div>
      ) : null}
      {shownHover && hoverLines ? (
        <div
          className={styles['toolpathHover']}
          data-testid="toolpath-hover"
          style={{ left: shownHover.x + 12, top: shownHover.y + 12 }}
        >
          {moveLabel(hoverLines, shownHover.segment)}
        </div>
      ) : null}
      {pick ? (
        <div className={styles['banner']} role="status">
          {pick.banner !== undefined ? (
            pick.banner
          ) : (
            <>
              {pick.edges ? msg.pickEdgePrompt : msg.pickPrompt(pick.field)}
              {noneFacing ? ` · ${pick.noneFacing ?? msg.pickNoneFacing}` : ''} · {msg.pickCancel}
            </>
          )}
        </div>
      ) : null}
      {measureOn ? (
        <div className={styles['banner']} role="status">
          {measurePoints.b !== null
            ? snapMessages.measure.clear
            : measurePoints.a !== null
              ? measureAxis !== null
                ? snapMessages.measure.along(measureAxis)
                : snapMessages.measure.secondAxis
              : snapMessages.measure.prompt}
        </div>
      ) : null}
      {coordOn ? (
        <div className={styles['banner']} data-testid="coord-banner">
          <span role="status">
            {pinState.pins.length === 0
              ? snapMessages.coordinates.prompt
              : `${snapMessages.coordinates.pins(pinState.pins.length)} · ${snapMessages.coordinates.prompt}`}
          </span>
          {pinState.pins.length > 0 ? (
            <button type="button" className={styles['bannerButton']} onClick={clearPins}>
              {snapMessages.coordinates.clear}
            </button>
          ) : null}
        </div>
      ) : null}
      <p id={summaryId} className={styles['srOnly']}>
        {text} {msg.shownView(shownName)} {msg.keys}
      </p>
      <p className={styles['srOnly']} aria-live="polite">
        {msg.shownView(shownName)}
        {measuredText === undefined ? '' : ` ${measuredText}`}
      </p>
      <p className={styles['srOnly']} aria-live="polite">
        {announcement ?? ''}
      </p>
      <p className={styles['srOnly']} aria-live="polite">
        {pickNote}
      </p>
      <p className={styles['srOnly']} aria-live="polite" data-testid="coord-note">
        {coordOn ? coordNote : ''}
      </p>
    </div>
  )
}

/** The hover label of segment `i` (DF225 U1): its role (an external file's move: its kind) and group. */
function moveLabel(lines: NonNullable<RunScene['lines']>, i: number): string {
  const t = msg.toolpath
  const role = segmentRole(lines, i)
  const kind = lines.kind[i]
  const name =
    role !== undefined
      ? t.role[role]
      : kind === SEGMENT.rapid
        ? t.kind.rapid
        : kind === SEGMENT.plunge
          ? t.kind.plunge
          : t.kind.feed
  return t.hover(name, t.group[segmentGroup(lines, i)])
}
