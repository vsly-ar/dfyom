// The three.js scene inside the viewport canvas: part mesh coloured per surface, feature edges,
// selection outline, stock outline, grid, axes, lights and camera controls. Everything it shows
// comes from props; it computes no geometry (ADR 0010). Doc: docs/conventions/ui.md#selection-and-picking
import { barRing } from './mesh'
import { CameraControls, CameraControlsImpl } from '@react-three/drei'
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type Ref,
  type RefObject,
} from 'react'
import { FramePace } from './frame-pace'
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Matrix4,
  SRGBColorSpace,
  type DirectionalLight,
  type Group,
  type Quaternion,
} from 'three'
import type { PartGeometryInput, Placement } from '../../../core/geometry/model'
import { boxCenter, fitPose, FOV_DEG } from './camera'
import { easeInOut, POSE_TURN_MS, poseMatrix, poseStep } from './pose'
import { presetDirection } from './view-cube'
import { isOutlined, vertexColours, type Palette, type Rgb, type SurfaceState } from './colours'
import { creaseEdges } from './feature-edges'
import {
  CREASE_ANGLE_DEG,
  expandMesh,
  loopSegments,
  surfaceAtFace,
  triangleCount,
  type Box,
  type PartStepView,
  type SurfaceGlyph,
  type SurfaceTarget,
  type OutlineLoop,
  type Vec3,
  type ViewportMesh,
} from './mesh'
import {
  AnchorMarker,
  FrameAxes,
  PickGlyphs,
  type AnchorOverlay,
  type FrameOverlay,
} from './Overlays'
import { TabMarkers, type TabOverlay } from './TabMarkers'
import { ClonePathLayer } from './ClonePath'
import type { ClonePathOverlay } from './clone-path'
import { PartStepFade, useStepChange } from './PartStepFade'
import { ReferenceGhost, type ReferenceGhostView } from './ReferenceGhost'
import { ReferenceOverlay, type ReferenceOverlayView } from './ReferenceOverlay'
import { DeviationLayer, RegionMarker, useFadeIn, type RegionMarkerView } from './DeviationLayer'
import { SlotDimension, type SlotDimensionView } from './SlotDimension'
import { EdgeSideArrow, type EdgeSideArrowView } from './EdgeSideArrow'
import { deviationColours, type DeviationView } from './deviation'
import { RunLayer, type RunScene, type ToolpathView } from './RunLayer'
import { SplitLayer, type SplitOverlay } from './SplitLayer'
import { ConstructionLayer, type ConstructionOverlay } from './ConstructionLayer'
import { PlaneLayer, type PlaneView } from './PlaneLayer'
import {
  PartFrameLayer,
  wasteShader,
  wasteUniforms,
  type PartFrameView,
  type WasteUniforms,
} from './PartFrameLayer'
import type { MeasureSolid } from './edge-hover'
import { OperationDragLayer, type OperationDragView } from './OperationDragLayer'
import { EdgePick3d, type LoopPickView } from './EdgePick3d'
import { Line } from './Line'

export interface SceneProps {
  /** DF228 RL1: the frame loop is paused (Run's maximised dock covers the view). */
  paused?: boolean
  mesh: ViewportMesh | null
  /** DF1188: what `mesh` was made from (`ViewportProps.geometry`). */
  geometry?: (() => PartGeometryInput | undefined) | undefined
  stock: Box | null
  /** Stock and part PF2: a framed part's frame (outline, waste tint, handles). */
  partFrame?: PartFrameView | null
  bounds: Box | undefined
  palette: Palette
  surfaceState: SurfaceState
  /** DF1125: the mesh is the part at a step; a change of step cross-fades. */
  partStep?: PartStepView | null
  /** Live outline of the edited operation (pending evaluation). */
  outline?: readonly OutlineLoop[] | null
  /** Error marker (failed evaluation). */
  marker?: Vec3 | null
  /** Pick mode's normal glyphs and the hovered eligible surface (task F1). */
  glyphs?: readonly SurfaceGlyph[] | null
  /**
   * An edge pick's candidates (edge-chamfers.md § UI): their edge loops as amber lines on the
   * face, the hovered operation's bold.
   */
  pickEdges?: PickEdgesView | null
  /** EB3 Pick edges: an edge break's loops, snapped and toggled (`EdgePick3d`). */
  loopPick?: LoopPickView | null
  /** Finding markers: solid `--warning` rings over everything (edge chamfers E3). */
  findings?: readonly OutlineLoop[] | null
  /** DF234 LZ7: Design marks, `--laser` lines on their faces (never picked). */
  laserMarks?: readonly OutlineLoop[] | null
  /** DF1359: the selected surface finish's area, in the selection's colour (it has no solid). */
  finishOutline?: readonly OutlineLoop[] | null
  hovered?: string | null
  /** Construction surfaces' dashed outlines, pickable in pick mode (DF118 V3). */
  construction?: readonly ConstructionOverlay[] | null
  /** User planes (SM-10e): translucent sections, hinge edges, the selected one's angle. */
  planes?: readonly PlaneView[] | null
  /** Face-frame axes of the selected operation's face (task F1). */
  frame?: FrameOverlay | null
  /** Anchor marker of the selected feature (task F2). */
  anchor?: AnchorOverlay | null
  /** Tab markers of the selected profile (task U2). */
  tabs?: TabOverlay | null
  /** DF1190: the selected operation's move and resize handles, shown while `moveKey` is held. */
  operationDrag?: OperationDragView | null
  moveKey?: boolean
  /** Thin dashed guide loops, e.g. the rotated bounding box (task U2). */
  guide?: readonly OutlineLoop[] | null
  /** The clone path of a Clones selection or draft (v0.4 task U3). */
  clonePath?: ClonePathOverlay | null
  /** Reference model ghosts, drawn after the part, never pickable (task R3). */
  ghosts?: readonly ReferenceGhostView[] | null
  /** The Reference panel's read-outs on the ghost (DF60). */
  referenceOverlay?: ReferenceOverlayView | null
  /** The part translucent without depth writes, so a ghost inside shows (DF2). */
  seeThrough?: boolean
  /** The compare overlay: the part's diverging map, missing volumes, chosen region (DF60 P5). */
  deviation?: DeviationView | null
  /** The deviation panel's chosen region (Plan, U4 follow-up): its box in its swatch colour. */
  regionMarker?: RegionMarkerView | null
  /** A selected slotted hole's centre line and travel dimension (DF119 H3 follow-up). */
  slotDimension?: SlotDimensionView | null
  /** A selected one-sided chamfer's side arrow and pick strips (DF147 SL4 follow-up). */
  edgeSide?: EdgeSideArrowView | null
  reducedMotion?: boolean
  controlsRef: Ref<CameraControlsImpl>
  /** The camera framed the scene's first bounds (`FrameOnce`; the e2e `data-camera-framed`). */
  onFramed?: () => void
  /** Run mode layer (task 3.12). */
  run?: RunScene | null
  /** The toolpath legend's hidden groups and the segment hover (DF225 U1). */
  toolpathView?: ToolpathView | undefined
  /** The exploded split preview, drawn in place of the part (split parts 4a polish). */
  split?: SplitOverlay | null
  /**
   * DF306: the scene posed in this frame (part frame; its axes become the world's): a tilted
   * setup's WCS, so the stock lies on its fixture. The floor and axes stay level.
   */
  pose?: Placement | null
  /** DF560: the part point the scene turns about into a new pose (the part's centre). */
  pivot?: readonly [number, number, number]
  /** DF1200: the axes stand on the posed part (Design), not on the table. */
  axesOnPart?: boolean
  /** DF1200: written with the scene's rotation as drawn, while it turns too (the view cube's). */
  turn?: RefObject<Quaternion>
  onHover: (target: SurfaceTarget | undefined) => void
  onClick: (target: SurfaceTarget, event: ThreeEvent<MouseEvent>) => void
}

const noRaycast = (): void => {}

const IDENTITY: readonly number[] = new Matrix4().toArray()

/**
 * DF306: the part-frame layers drawn in `pose`'s frame (none: as they are). DF560: a new pose is
 * turned into over `POSE_TURN_MS`, eased, about `pivot` (from what is drawn, so a turn cut short
 * goes on from where it is); at once with reduced motion. The canvas has `data-pose-turning` until
 * a frame is drawn at rest: the camera rests meanwhile, so an e2e pointer waits for both.
 */
function PoseGroup({
  pose,
  pivot,
  reducedMotion,
  turnRef,
  children,
}: {
  pose: Placement | null | undefined
  pivot: readonly [number, number, number] | undefined
  reducedMotion: boolean
  turnRef: RefObject<Quaternion> | undefined
  children: React.ReactNode
}): React.JSX.Element {
  const target = useMemo(() => (pose ? poseMatrix(pose) : IDENTITY), [pose])
  const group = useRef<Group>(null)
  const invalidate = useThree((s) => s.invalidate)
  const getState = useThree((s) => s.get)
  const shown = useRef<readonly number[]>(target)
  const turn = useRef<{ from: readonly number[]; start: number } | null>(null)
  const pivotRef = useRef(pivot)
  useLayoutEffect(() => {
    pivotRef.current = pivot
  }, [pivot])
  const apply = useCallback(
    (m: readonly number[]) => {
      shown.current = m
      const g = group.current
      if (!g) return
      g.matrix.fromArray(m)
      // at once: layers read their own frame before this frame is rendered (local-space.ts)
      g.updateMatrixWorld(true)
      turnRef?.current.setFromRotationMatrix(g.matrix)
    },
    [turnRef],
  )
  useLayoutEffect(() => {
    if (sameMatrix(shown.current, target)) {
      turn.current = null
      apply(target)
      return
    }
    if (reducedMotion) {
      turn.current = null
      apply(target)
    } else {
      turn.current = { from: shown.current, start: performance.now() }
      getState().gl.domElement.dataset['poseTurning'] = ''
    }
    invalidate()
  }, [target, reducedMotion, apply, invalidate, getState])
  useFrame(({ gl }) => {
    const t = turn.current
    if (t === null) {
      delete gl.domElement.dataset['poseTurning']
      return
    }
    const k = Math.min(1, (performance.now() - t.start) / POSE_TURN_MS)
    apply(poseStep(t.from, target, pivotRef.current ?? [0, 0, 0], easeInOut(k)))
    if (k >= 1) turn.current = null
    // one frame more at the end: what other layers read of the pose is this frame's
    invalidate()
  })
  return (
    <group ref={group} matrixAutoUpdate={false}>
      {children}
    </group>
  )
}

function sameMatrix(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < 16; i++) if (Math.abs(a[i]! - b[i]!) > 1e-9) return false
  return true
}

/** An edge pick's candidates and the operation under the pointer. */
export interface PickEdgesView {
  readonly edges: readonly { readonly operation: string; readonly loops: readonly OutlineLoop[] }[]
  readonly hovered: string | null
}

/** The part's opacity while "See through stock" is on (ui.md § Reference panel, DF2). */
export const SEE_THROUGH_OPACITY = 0.35

/** sRGB token colour → three.js colour (stored linear). */
function colour(c: Rgb): Color {
  return new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)
}

export function Scene(props: SceneProps): React.JSX.Element {
  const { mesh, stock, bounds, palette, controlsRef, outline, marker, glyphs, frame, anchor } =
    props
  const span = bounds ? Math.max(...bounds.max.map((m, i) => m - bounds.min[i]!)) : 50
  // PF2: the waste tint's uniforms, one set while the part has a frame (the drag moves them)
  // PF3: Plan and its Simulation draw it too (outline and tint, no handles: `editable` false)
  const framed = props.partFrame != null && !props.split
  const waste = useMemo(
    () => (framed ? wasteUniforms(palette.background) : null),
    [framed, palette],
  )
  // in Plan the axes stay on the stock corner, the work zero's default (PFQ2)
  const axes = (
    <group
      position={
        framed && props.run == null
          ? [props.partFrame!.rect.x, props.partFrame!.rect.y, 0]
          : [0, 0, 0]
      }
    >
      <Axes bounds={bounds} palette={palette} />
    </group>
  )
  return (
    <>
      <Unpause paused={props.paused === true} />
      {/* DF690: slow frames hold the next one (frame-pace.ts) */}
      <FramePace />
      <CameraControls
        ref={controlsRef}
        makeDefault
        dollyToCursor
        minDistance={1}
        maxDistance={20000}
      />
      <FrameOnce bounds={bounds} onFramed={props.onFramed} />
      <Lights bounds={bounds} />
      <PoseGroup
        pose={props.pose}
        pivot={props.pivot}
        reducedMotion={props.reducedMotion ?? false}
        turnRef={props.turn}
      >
        {props.axesOnPart ? axes : null}
        {props.split ? (
          <SplitLayer
            split={props.split}
            mesh={mesh}
            palette={palette}
            reducedMotion={props.reducedMotion ?? false}
          />
        ) : (
          <>
            {/* DF227 SM4: the simulated stock is drawn instead of the part */}
            {/* SM-10e: as the tilted setup's cut stock (the solid in-process stock) */}
            {/* SV4: Plan's Simulation decides (Show › Part): a see-through ghost or none */}
            {mesh && triangleCount(mesh) > 0 && props.run?.simPart === 'ghost' ? (
              <PartMesh {...props} mesh={mesh} seeThrough />
            ) : null}
            {mesh &&
            triangleCount(mesh) > 0 &&
            props.run?.simPart === undefined &&
            props.run?.simStock === undefined &&
            props.run?.inProcessStock?.solid !== true ? (
              <SteppedPart {...props} mesh={mesh} waste={waste} />
            ) : null}
            {framed ? (
              <PartFrameLayer view={props.partFrame!} palette={palette} waste={waste} />
            ) : null}
            {/* DF227 SM4b: not over the simulated stock (its dashed edges read as seams there) */}
            {/* SV4: nor in Plan's Simulation, where Show › Stock decides */}
            {stock && props.run?.simStock === undefined && props.run?.simPart === undefined ? (
              <StockOutline box={stock} colour={palette.stock} />
            ) : null}
          </>
        )}
        {props.ghosts?.map((g) => (
          <ReferenceGhost
            key={g.id}
            ghost={g}
            faceColour={palette.stock}
            edgeColour={palette.edge}
            reducedMotion={props.reducedMotion ?? false}
          />
        ))}
        {props.referenceOverlay ? (
          <ReferenceOverlay
            overlay={props.referenceOverlay}
            palette={palette}
            ringSize={Math.min(5, Math.max(0.8, span * 0.012))}
            reducedMotion={props.reducedMotion ?? false}
          />
        ) : null}
        {props.deviation ? (
          <DeviationLayer
            deviation={props.deviation}
            palette={palette}
            reducedMotion={props.reducedMotion ?? false}
          />
        ) : null}
        {props.regionMarker ? (
          <RegionMarker
            marker={props.regionMarker}
            palette={palette}
            reducedMotion={props.reducedMotion ?? false}
          />
        ) : null}
        {props.slotDimension ? (
          <SlotDimension slot={props.slotDimension} palette={palette} />
        ) : null}
        {props.edgeSide ? <EdgeSideArrow view={props.edgeSide} palette={palette} /> : null}
        {outline ? <LiveOutline loops={outline} colour={palette.selected} /> : null}
        {marker ? <ErrorMarker at={marker} bounds={bounds} colour={palette.danger} /> : null}
        {props.construction && props.construction.length > 0 && !props.split ? (
          <ConstructionLayer
            overlays={props.construction}
            hovered={props.hovered ?? null}
            palette={palette}
            reducedMotion={props.reducedMotion ?? false}
            onHover={props.onHover}
            onClick={props.onClick}
          />
        ) : null}
        {props.planes && props.planes.length > 0 && !props.split ? (
          <PlaneLayer
            planes={props.planes}
            palette={palette}
            reducedMotion={props.reducedMotion ?? false}
            hovered={props.hovered ?? null}
            onHover={props.onHover}
            onClick={props.onClick}
          />
        ) : null}
        {glyphs && glyphs.length > 0 ? (
          <PickGlyphs
            glyphs={glyphs}
            hovered={props.hovered ?? null}
            size={Math.min(30, Math.max(4, span * 0.08))}
            palette={palette}
            reducedMotion={props.reducedMotion ?? false}
          />
        ) : null}
        {props.pickEdges ? <PickEdges view={props.pickEdges} colour={palette.selected} /> : null}
        {props.loopPick ? <EdgePick3d view={props.loopPick} palette={palette} /> : null}
        {props.findings && props.findings.length > 0 ? (
          <FindingRings loops={props.findings} colour={palette.warning} />
        ) : null}
        {props.laserMarks && props.laserMarks.length > 0 ? (
          <FindingRings loops={props.laserMarks} colour={palette.laser} tag="laserMarks" />
        ) : null}
        {props.finishOutline && props.finishOutline.length > 0 ? (
          <FindingRings loops={props.finishOutline} colour={palette.selected} tag="finishOutline" />
        ) : null}
        {props.guide ? <GuideLoops loops={props.guide} colour={palette.edge} /> : null}
        {frame ? <FrameAxes frame={frame} palette={palette} /> : null}
        {props.tabs ? <TabMarkers tabs={props.tabs} palette={palette} /> : null}
        {props.operationDrag ? (
          <OperationDragLayer
            view={props.operationDrag}
            active={props.moveKey === true}
            palette={palette}
          />
        ) : null}
        {props.clonePath ? (
          <ClonePathLayer
            overlay={props.clonePath}
            palette={palette}
            reducedMotion={props.reducedMotion ?? false}
          />
        ) : null}
        {anchor ? (
          <AnchorMarker
            anchor={anchor}
            size={Math.min(6, Math.max(1, span * 0.015))}
            palette={palette}
          />
        ) : null}
        {props.run ? (
          <RunLayer
            run={props.run}
            palette={palette}
            reducedMotion={props.reducedMotion ?? false}
            view={props.toolpathView}
          />
        ) : null}
      </PoseGroup>
      {/* the floor and the axes stay on the table: `bounds` is already posed (DF306); a framed
          part's axes stand at part zero, the frame's corner (stock and part PF2) */}
      {bounds ? <Floor bounds={bounds} palette={palette} /> : null}
      {props.axesOnPart ? null : axes}
    </>
  )
}

/** Frames the first mesh or stock from Iso; later evaluations keep the user's camera. */
function FrameOnce({
  bounds,
  onFramed,
}: {
  bounds: Box | undefined
  onFramed: (() => void) | undefined
}): null {
  const controls = useThree((s) => s.controls) as CameraControlsImpl | null
  const aspect = useThree((s) => s.size.width / Math.max(1, s.size.height))
  const framed = useRef(false)
  useEffect(() => {
    if (framed.current || !bounds || !controls) return
    framed.current = true
    const { position: p, target: t } = fitPose(presetDirection('iso'), bounds, aspect, FOV_DEG)
    // not animated: the camera stands at the fit at once (its distance reads the fit from now on)
    void controls.setLookAt(p[0], p[1], p[2], t[0], t[1], t[2], false)
    onFramed?.()
  }, [bounds, controls, aspect, onFramed])
  return null
}

function Lights({ bounds }: { bounds: Box | undefined }): React.JSX.Element {
  const light = useRef<DirectionalLight>(null)
  // A headlight slightly above the camera, so the faces the user looks at are always lit.
  useFrame(({ camera }) => {
    const l = light.current
    if (!l) return
    l.position.copy(camera.position).addScaledVector(camera.up, 0.2 * camera.position.length())
    const c = bounds ? boxCenter(bounds) : [0, 0, 0]
    l.target.position.set(c[0]!, c[1]!, c[2]!)
    l.target.updateMatrixWorld()
  })
  return (
    <>
      <hemisphereLight args={[0xffffff, 0x8a8f99, 1.6]} position={[0, 0, 1]} />
      <directionalLight ref={light} intensity={1.4} />
    </>
  )
}

/** The part, cross-faded when its step changes (DF1125). */
function SteppedPart(
  props: SceneProps & { mesh: ViewportMesh; waste: WasteUniforms | null },
): React.JSX.Element {
  const { mesh, partStep = null, reducedMotion = false, surfaceState, palette } = props
  const { change, done } = useStepChange(mesh, partStep, reducedMotion)
  return (
    <>
      <group visible={change?.grows !== true}>
        <PartMesh {...props} />
      </group>
      {change !== null ? (
        <PartStepFade change={change} surfaceState={surfaceState} palette={palette} onDone={done} />
      ) : null}
    </>
  )
}

/**
 * The render buffers of a mesh and its feature edges, kept with it: Design, Plan and Run show
 * meshes of their own, and each switch between them made both again (DF1433). Never written to.
 */
const expandedOf = new WeakMap<ViewportMesh, ReturnType<typeof expandMesh>>()
const edgesOf = new WeakMap<ViewportMesh, Float32Array>()

function expanded(mesh: ViewportMesh): ReturnType<typeof expandMesh> {
  let b = expandedOf.get(mesh)
  if (b === undefined) expandedOf.set(mesh, (b = expandMesh(mesh)))
  return b
}

function featureEdges(mesh: ViewportMesh): Float32Array {
  let found = edgesOf.get(mesh)
  if (found === undefined) edgesOf.set(mesh, (found = creaseEdges(mesh, CREASE_ANGLE_DEG)))
  return found
}

function PartMesh({
  mesh,
  geometry: solid,
  palette,
  surfaceState,
  seeThrough = false,
  deviation = null,
  reducedMotion = false,
  onHover,
  onClick,
  waste = null,
}: SceneProps & { mesh: ViewportMesh; waste?: WasteUniforms | null }): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  // PF2: the waste outside the part frame tinted toward the background (PartFrameLayer.tsx)
  const tint = useMemo(() => (waste === null ? {} : wasteShader(waste)), [waste])
  // One BufferGeometry per evaluation (geometry.md#worker-and-renderer); replaced ones are disposed.
  const geometry = useMemo(() => {
    const b = expanded(mesh)
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(b.positions, 3))
    g.setAttribute('normal', new BufferAttribute(b.normals, 3))
    g.setAttribute('color', new BufferAttribute(new Float32Array(b.triangles * 9), 3))
    g.computeBoundingSphere()
    return g
  }, [mesh])
  useEffect(() => () => geometry.dispose(), [geometry])

  const edges = useMemo(() => {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(featureEdges(mesh), 3))
    return g
  }, [mesh])
  useEffect(() => () => edges.dispose(), [edges])

  // the surface colours, and over them the compare map (DF60 P5) fading in with each result
  const base = useMemo(
    () => vertexColours(mesh, surfaceState, palette),
    [mesh, surfaceState, palette],
  )
  const paint = useCallback(
    (weight: number) => {
      const attr = geometry.getAttribute('color') as BufferAttribute
      const out = attr.array as Float32Array
      if (deviation === null) out.set(base)
      else deviationColours(mesh, deviation, palette, weight, base, out)
      attr.needsUpdate = true
      invalidate()
    },
    [geometry, mesh, base, deviation, palette, invalidate],
  )
  const weight = useRef(1)
  const distances = deviation?.distances
  // a new result starts from the surface colours (before the paint below)
  useLayoutEffect(() => {
    weight.current = reducedMotion || distances === undefined ? 1 : 0
  }, [distances, reducedMotion])
  useLayoutEffect(() => paint(weight.current), [paint])
  useFadeIn(distances, reducedMotion || distances === undefined, (t) => {
    if (distances === undefined || weight.current === t) return
    weight.current = t
    paint(t)
  })

  // Amber outline around the selected operation (or the hovered pick candidate).
  const outlined = useMemo(
    () => mesh.surfaces.filter((s) => isOutlined(s, surfaceState)),
    [mesh, surfaceState],
  )
  // keyed by the outlined surfaces, so hovering does not rebuild the edges (a pattern's 2 000
  // cells are outlined when selected, U9 P4)
  const outlinedKey = outlined.join('\n')
  const outline = useMemo(() => {
    if (outlinedKey === '') return null
    const outlinedSet = new Set(outlinedKey.split('\n'))
    const keep = new Set<number>()
    mesh.surfaces.forEach((s, i) => outlinedSet.has(s) && keep.add(i))
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(creaseEdges(mesh, CREASE_ANGLE_DEG, keep), 3))
    return g
  }, [outlinedKey, mesh])
  useEffect(() => () => outline?.dispose(), [outline])

  const eligible = surfaceState.pickEligible
  const passes = (t: SurfaceTarget | undefined): boolean =>
    eligible != null && (t === undefined || !eligible.has(t.surface))

  const edgeColour = useMemo(() => colour(palette.edge), [palette])
  const selectedColour = useMemo(() => colour(palette.selected), [palette])

  return (
    <group>
      <mesh
        geometry={geometry}
        // DF552: the measure tool snaps to the centres and midpoints of the feature edges
        // DF1188: the coordinate tool reads the labelled mesh's own edges
        userData={{
          measure: 'part',
          measureEdges: edges.getAttribute('position').array,
          measureSolid: { mesh, geometry: solid } satisfies MeasureSolid,
        }}
        onPointerMove={(e) => {
          const target = surfaceAtFace(mesh, e.faceIndex)
          // pick mode: a dimmed surface lets the pointer through to a construction surface's
          // outline behind it (DF118 V3); nothing else behind the part takes it
          if (passes(target)) return onHover(undefined)
          e.stopPropagation()
          onHover(target)
        }}
        onPointerOut={() => onHover(undefined)}
        onClick={(e) => {
          const target = surfaceAtFace(mesh, e.faceIndex)
          if (passes(target)) return
          e.stopPropagation()
          if (target) onClick(target, e)
        }}
      >
        <meshStandardMaterial
          // a new material when see-through flips: three compiles transparency per material
          key={`${seeThrough ? 'see-through' : 'solid'}${waste === null ? '' : ':waste'}`}
          {...tint}
          vertexColors
          transparent={seeThrough}
          opacity={seeThrough ? SEE_THROUGH_OPACITY : 1}
          depthWrite={!seeThrough}
          roughness={0.85}
          metalness={0}
          polygonOffset
          polygonOffsetFactor={1}
          polygonOffsetUnits={1}
        />
      </mesh>
      <lineSegments geometry={edges} raycast={noRaycast}>
        <lineBasicMaterial color={edgeColour} transparent opacity={0.55} />
      </lineSegments>
      {outline ? (
        <lineSegments geometry={outline} raycast={noRaycast} renderOrder={1}>
          <lineBasicMaterial color={selectedColour} />
        </lineSegments>
      ) : null}
    </group>
  )
}

function boxEdges(b: Box): [number, number, number][] {
  const [x0, y0, z0] = b.min
  const [x1, y1, z1] = b.max
  const c = (x: number, y: number, z: number): [number, number, number] => [x, y, z]
  const ring = (z: number): [number, number, number][] => [
    c(x0, y0, z),
    c(x1, y0, z),
    c(x1, y0, z),
    c(x1, y1, z),
    c(x1, y1, z),
    c(x0, y1, z),
    c(x0, y1, z),
    c(x0, y0, z),
  ]
  return [
    ...ring(z0),
    ...ring(z1),
    c(x0, y0, z0),
    c(x0, y0, z1),
    c(x1, y0, z0),
    c(x1, y0, z1),
    c(x1, y1, z0),
    c(x1, y1, z1),
    c(x0, y1, z0),
    c(x0, y1, z1),
  ]
}

/** DF1532: a round bar's end circles and the four lines it shares with its box. */
function barEdges(b: Box): [number, number, number][] {
  const [lo, hi] = [barRing(b, b.min[0]), barRing(b, b.max[0])]
  const quarter = (lo.length - 1) / 4
  const out: [number, number, number][] = []
  const push = (p: Vec3, q: Vec3) => out.push([p[0], p[1], p[2]], [q[0], q[1], q[2]])
  for (const ring of [lo, hi]) for (let k = 1; k < ring.length; k++) push(ring[k - 1]!, ring[k]!)
  for (let k = 0; k < 4; k++) push(lo[k * quarter]!, hi[k * quarter]!)
  return out
}

/** The stock as a dashed outline (design system: `.s-stock`). */
function StockOutline({ box, colour: c }: { box: Box; colour: Rgb }): React.JSX.Element {
  const points = useMemo(() => (box.bar === true ? barEdges(box) : boxEdges(box)), [box])
  return (
    <Line
      points={points}
      segments
      color={colour(c)}
      lineWidth={1}
      dashed
      dashSize={3}
      gapSize={3}
      raycast={noRaycast}
    />
  )
}

/** The edited operation's shape while its evaluation is pending: dashed amber loops. */
/** Thin dashed guide loops (the rotated bounding box while rotation has focus, task U2). */
function GuideLoops({
  loops,
  colour: c,
}: {
  loops: readonly OutlineLoop[]
  colour: Rgb
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => invalidate(), [loops, invalidate])
  return (
    <group>
      {loops
        .filter((l) => l.length >= 2)
        .map((l, i) => (
          <Line
            key={i}
            points={[...l, l[0]!].map((p) => [p[0], p[1], p[2]] as [number, number, number])}
            color={colour(c)}
            lineWidth={1}
            dashed
            dashSize={1.2}
            gapSize={1.2}
            transparent
            opacity={0.7}
            depthTest={false}
            renderOrder={2}
            raycast={noRaycast}
          />
        ))}
    </group>
  )
}

/**
 * An edge pick's candidates (edge-chamfers.md § UI): each operation's edge loops as solid amber
 * lines on the face (depth-tested, so hidden edges stay hidden), the hovered one's bold.
 */
function PickEdges({ view, colour: c }: { view: PickEdgesView; colour: Rgb }): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => invalidate(), [view, invalidate])
  const amber = useMemo(() => colour(c), [c])
  return (
    <group userData={{ pickEdges: true }}>
      {view.edges.flatMap(({ operation, loops }) => {
        const on = operation === view.hovered
        return loops
          .filter((l) => l.length >= 2)
          .map((l, i) => (
            <Line
              key={`${operation}:${i}`}
              points={(l.open ? [...l] : [...l, l[0]!]).map(
                (p) => [p[0], p[1], p[2]] as [number, number, number],
              )}
              color={amber}
              lineWidth={on ? 3 : 1.5}
              transparent
              opacity={on ? 1 : 0.8}
              renderOrder={on ? 4 : 3}
              raycast={noRaycast}
            />
          ))
      })}
    </group>
  )
}

/** A selected item's finding markers (edge chamfers E3): solid `--warning` rings, always on top. */
function FindingRings({
  loops,
  colour: c,
  tag = 'findingRings',
}: {
  loops: readonly OutlineLoop[]
  colour: Rgb
  /** The group's `userData` key (tests find the layer by it). */
  tag?: string
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => invalidate(), [loops, invalidate])
  const warning = useMemo(() => colour(c), [c])
  const points = useMemo(() => loopSegments(loops), [loops])
  return (
    <group userData={{ [tag]: true }}>
      {points.length === 0 ? null : (
        <Line
          points={points as unknown as [number, number, number][]}
          segments
          color={warning}
          lineWidth={2}
          depthTest={false}
          renderOrder={5}
          raycast={noRaycast}
        />
      )}
    </group>
  )
}

function LiveOutline({
  loops,
  colour: c,
}: {
  loops: readonly OutlineLoop[]
  colour: Rgb
}): React.JSX.Element | null {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => invalidate(), [loops, invalidate])
  // one line object for every loop: a long text has hundreds, and one each costs a draw call and a
  // material rebuilt per keystroke (docs/modes/text.md#limits)
  const points = useMemo(() => loopSegments(loops), [loops])
  const shade = useMemo(() => colour(c), [c])
  if (points.length === 0) return null
  return (
    <Line
      points={points as unknown as [number, number, number][]}
      segments
      color={shade}
      lineWidth={2}
      dashed
      dashSize={2}
      gapSize={1.5}
      depthTest={false}
      renderOrder={2}
      raycast={noRaycast}
    />
  )
}

/** A ring with a stem above the failing operation, in `--danger` (always on top). */
function ErrorMarker({
  at,
  bounds,
  colour: c,
}: {
  at: Vec3
  bounds: Box | undefined
  colour: Rgb
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => invalidate(), [at, invalidate])
  const span = bounds ? Math.max(...bounds.max.map((m, i) => m - bounds.min[i]!)) : 50
  const r = Math.max(1.5, span * 0.03)
  const top = at[2] + 3 * r
  const ring = Array.from({ length: 33 }, (_, i): [number, number, number] => {
    const a = (i / 32) * 2 * Math.PI
    return [at[0] + r * Math.cos(a), at[1] + r * Math.sin(a), top]
  })
  return (
    <group>
      <Line
        points={ring}
        color={colour(c)}
        lineWidth={3}
        depthTest={false}
        renderOrder={3}
        raycast={noRaycast}
      />
      <Line
        points={[
          [at[0], at[1], at[2]],
          [at[0], at[1], top - r],
        ]}
        color={colour(c)}
        lineWidth={2}
        depthTest={false}
        renderOrder={3}
        raycast={noRaycast}
      />
    </group>
  )
}

/** Grid in the XY plane under the part: minor lines every 10 mm, major every 50 mm. */
function Floor({ bounds, palette }: { bounds: Box; palette: Palette }): React.JSX.Element {
  const c = boxCenter(bounds)
  const span = Math.max(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1])
  const size = Math.max(100, Math.ceil((span * 1.6) / 50) * 50)
  const minor = useMemo(() => colour(palette.grid), [palette])
  const major = useMemo(() => colour(palette.gridMajor), [palette])
  const position: [number, number, number] = [
    Math.round(c[0] / 50) * 50,
    Math.round(c[1] / 50) * 50,
    bounds.min[2] - 0.05,
  ]
  return (
    <group position={position} rotation={[Math.PI / 2, 0, 0]}>
      <gridHelper
        key={`minor-${size}`}
        args={[size, size / 10, minor, minor]}
        raycast={noRaycast}
      />
      <gridHelper
        key={`major-${size}`}
        args={[size, size / 50, major, major]}
        position={[0, 0.02, 0]}
        raycast={noRaycast}
      />
    </group>
  )
}

/** Axes at the part origin (CAD colours X red, Y green, Z blue). */
function Axes({
  bounds,
  palette,
}: {
  bounds: Box | undefined
  palette: Palette
}): React.JSX.Element {
  const len = bounds
    ? Math.min(25, Math.max(5, 0.2 * Math.max(...bounds.max.map((m, i) => m - bounds.min[i]!))))
    : 20
  return (
    <group>
      <Line
        points={[
          [0, 0, 0],
          [len, 0, 0],
        ]}
        color={colour(palette.axisX)}
        lineWidth={2}
        raycast={noRaycast}
      />
      <Line
        points={[
          [0, 0, 0],
          [0, len, 0],
        ]}
        color={colour(palette.axisY)}
        lineWidth={2}
        raycast={noRaycast}
      />
      <Line
        points={[
          [0, 0, 0],
          [0, 0, len],
        ]}
        color={colour(palette.axisZ)}
        lineWidth={2}
        raycast={noRaycast}
      />
    </group>
  )
}

export { CameraControlsImpl }

/**
 * Draws a frame when the view is no longer paused (hardening DF228 RL1: the `Canvas` frame loop is
 * `never` while Run's maximised dock covers the view, back to `demand` after).
 */
function Unpause({ paused }: { paused: boolean }): null {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    if (!paused) invalidate()
  }, [paused, invalidate])
  return null
}
