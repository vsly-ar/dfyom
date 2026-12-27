// Run scene layer (task 3.12; plan mode's toolpaths too, 3.7): the toolpath played back in four
// role groups (hardening DF225 U1: cuts `--vp-feed`, entries `--vp-plunge`, leads and links
// `--vp-lead-link`, non-cutting moves `--vp-rapid` dashed; a group the legend hides is not drawn;
// the segment under the pointer reported for the hover label; the done part and outdated
// toolpaths dimmed towards the background), the tool marker at the work position (`wpos`; the
// current tool's shape when known, DF614, ToolMarker.tsx)
// and the work zero marker at the WCS origin, all in the setup's WCS, placed on the part by the
// setup's frame (identity for an unrotated top setup; task E2); in the plan scene a tool run's Z
// reference and touch-off spot (DF69, ZRefLayer.tsx) and the setup's workholding
// (WorkholdingLayer.tsx, workholding.md; in the run scene too, outlined until the place is
// known, DF133 RW1); an operation's rest after its roughing (DF122,
// RestLayer.tsx); the decorative passes' reliefs (PW14b, DecorLayer.tsx); the shown operation's holder ghost (DF132 H5, HolderGhost.tsx); the open Go to dialog's path and target (DF128 GT2, GoToPath.tsx); a hovered quick slot's or
// "→0"'s target (DF218, HoverTarget.tsx); an active (i)'s `show` highlight (DF228 RL5,
// InfoHighlight.tsx); the program's outline at the trace height and its
// projection on the stock top while the pre-flight or the trace dialog is open (DF172 OT2,
// OutlinePath.tsx); the bed's bolt holes (DF198 BH2, BedLayer.tsx); an interrupted
// run's last seen tool position as a translucent ghost tool (DF129 RC6; `--danger` when it was
// inside an item, DF133 RW5). Props only.
// Doc: docs/conventions/ui.md#viewport-task-35 (run scene), #run-mode-safety-ui
import { useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { BufferAttribute, BufferGeometry, Color, Matrix4, SRGBColorSpace, type Group } from 'three'
import type { Placement } from '../../../core/geometry/model'
import type { ToolShape } from '../../../core/library/tool-shape'
import { MIX, mix, toLinear, type Palette, type Rgb } from './colours'
import type { Box } from './mesh'
import {
  keptLevels,
  lineOpacity,
  nearestSegment,
  ROLE_GROUPS,
  runningEnd,
  segmentGroups,
  type RoleGroup,
  type ToolpathLines,
} from './toolpath-lines'
import {
  AlignmentLayer,
  AlignmentTargets,
  FlipAxes,
  type AlignmentMarker,
  type AlignmentTarget,
  type FlipAxisLine,
} from './AlignmentLayer'
import { AidHandles, type AidOverlay } from './AidHandles'
import { LaserMarks, type LaserStrokes } from './LaserMarks'
import { WorkholdingLayer, type WorkholdingOverlay } from './WorkholdingLayer'
import { ZRefLayer, type ZRefOverlay } from './ZRefLayer'
import { ToolMarker } from './ToolMarker'
import { ToolSetterDisc, type ToolSetterOverlay } from './ToolSetterDisc'
import { DecorLayer, type DecorOverlay } from './DecorLayer'
import { RestLayer, type RestOverlay } from './RestLayer'
import { TileLayer, type TileWindowOverlay } from './TileLayer'
import { ReachLayer, type ReachOverlay } from './ReachLayer'
import { PickTargetsLayer, type PickTargets } from './PickTargets'
import { BedLayer, type BedOverlay } from './BedLayer'
import { GoToPath, type GoToOverlay } from './GoToPath'
import { InfoHighlight, type InfoHighlightOverlay } from './InfoHighlight'
import { OutlinePath, type OutlineOverlay } from './OutlinePath'
import { ScratchPath, type ScratchOverlay } from './ScratchPath'
import { HoverTarget, type HoverTargetOverlay } from './HoverTarget'
import { HolderGhost, type HolderGhostOverlay } from './HolderGhost'
import { FixtureLayer, type FixtureView } from './FixtureLayer'
import { coordTargetMesh, runCoordTargets } from './coord-targets'
import { InProcessStockLayer, type InProcessStockView } from './InProcessStockLayer'
import {
  SimFindingMarkers,
  SimStockLayer,
  type SimFindingsView,
  type SimStockView,
} from './SimStockLayer'
import { Line } from './Line'

/** What the run scene shows (`Viewport` prop `run`). */
export interface RunScene {
  /** The program's toolpaths in machining order; `null` while unknown. */
  readonly lines: ToolpathLines | null
  /** Segments before this index are done (dimmed). */
  readonly done: number
  /**
   * SV4 (Plan's Simulation, Show › Toolpath behind / ahead): the done segments (before `done`) or
   * the rest are not drawn when false; absent: drawn.
   */
  readonly doneShown?: boolean | undefined
  readonly aheadShown?: boolean | undefined
  /**
   * SV4 (Show › Other toolpaths): toolpaths beside `lines`, all faded as unfocused ones
   * (`FOCUS_DIM`), never hovered; absent: none.
   */
  readonly fadedLines?: ToolpathLines | undefined
  /** SV4 (Show › Rapids): role groups not drawn, besides the legend's; absent: none. */
  readonly hiddenGroups?: readonly RoleGroup[] | undefined
  /** SV4 (Show › Projection): the tool's projection rings (DF672); absent: drawn. */
  readonly toolProjection?: boolean | undefined
  /**
   * SV4 (Show › Part, Stock): the design part while a simulated stock is shown, as a see-through
   * ghost or not at all (also no stock outline); absent: hidden under the simulated stock, drawn
   * otherwise.
   */
  readonly simPart?: 'ghost' | 'hidden' | undefined
  /**
   * Per toolpath (as `lines.starts`): outdated (stale or waiting for Apply), drawn dimmed towards
   * the background (plan scene, task P3; apply.md#stale-derived-results). Absent: none.
   */
  readonly outdated?: readonly boolean[] | undefined
  /**
   * Hardening DF226 RO2: the toolpath (index as `lines.starts`) of the operation chosen in the Run
   * inspector's list; every other toolpath is drawn faded (`FOCUS_DIM`). Several: a Plan operation
   * with passes of their own tool (DF1374). Absent: none.
   */
  readonly focused?: number | readonly number[] | undefined
  /**
   * v0.7 PW5: a click on a drawn toolpath (index as `lines.starts`; the hovered move's, DF225 U1)
   * selects its operation (plan scene). Absent: toolpaths are not clicked.
   */
  readonly onToolpathClick?: ((index: number) => void) | undefined
  /** Tool tip in work coordinates (mm), `null` without a connection. */
  readonly tool: readonly [number, number, number] | null
  /**
   * DF614: the current tool's shape, drawn at `tool` (Run: the tool the guard assumes in the
   * spindle; Plan's Simulation: the playhead operation's tool); absent: unknown, the generic
   * marker (docs/conventions/ui.md#tool-shape-df614-df615).
   */
  readonly toolShape?: ToolShape | undefined
  /**
   * The setup's WCS in the part frame (`setupFrame`, docs/modes/plan-v0.2.md#implementation-task-c3):
   * the layer is drawn through it, so a bottom or side setup lands on the part. Absent = identity.
   */
  readonly frame?: Placement
  /**
   * The machine travel in work coordinates (`[−travel, 0] − G54`, DF33) with the home position,
   * drawn as a box outline and a ring; absent without a connection or a reported envelope.
   */
  readonly envelope?: RunEnvelope | undefined
  /**
   * A tool run's Z reference surface and touch-off spot (plan scene, DF69), in work coordinates;
   * absent: none.
   */
  readonly zRef?: ZRefOverlay | undefined
  /** The setup's alignment points (plan scene, DF78), in work coordinates; absent: none. */
  readonly alignment?: readonly AlignmentMarker[] | undefined
  /** Sources a point can be added from while picking (plan scene, DF78 S22); absent: not picking. */
  readonly alignmentTargets?: readonly AlignmentTarget[] | undefined
  /** Flip axes of registration holes (plan scene, Q106), in work coordinates; absent: none. */
  readonly flipAxes?: readonly FlipAxisLine[] | undefined
  /** The shown tile's window band and boundaries (plan scene, DF184), WCS; absent: untiled. */
  readonly tileWindow?: TileWindowOverlay | undefined
  /**
   * A placed setup's travel and reach on the up face and the stock past the reach (plan scene,
   * hardening DF198 SP4), WCS; absent: not placed (docs/modes/stock-placement.md#ui-sketch).
   */
  readonly reach?: ReachOverlay | undefined
  /**
   * Hardening DF198 BH2: the bed's bolt holes on the spoilboard top, WCS: in the run scene from the
   * machine frame (travel's ends + hole), in the plan scene through the setup's placement (columns
   * or rows with one placed axis); absent: no pattern, unknown, or hidden
   * (docs/modes/bed-hole-pattern.md#2-see-the-bed).
   */
  readonly bed?: BedOverlay | undefined
  /**
   * Hardening DF198 BH4: points to pick one of (plan scene: the bed's holes while a bolt's Hole is
   * picked), WCS; absent: not picking (PickTargets.tsx).
   */
  readonly pickTargets?: PickTargets | undefined
  /** The setup's alignment aids as drag handles (plan scene, DF83), in work coordinates. */
  readonly aids?: AidOverlay | undefined
  /** DF234 LZ4, LZ6: what the laser draws in the setup, in work coordinates; absent: nothing. */
  readonly laserMarks?: readonly LaserStrokes[] | undefined
  /**
   * The setup's workholding items, the open item's keep-out zone and collision hits (plan scene,
   * workholding.md#ui-summary; the run scene's read-only and maybe outlined, DF133 RW1), in work
   * coordinates; absent: none.
   */
  readonly workholding?: WorkholdingOverlay | undefined
  /**
   * The selected operation's rest region after its roughing (plan scene, DF122), in work
   * coordinates; absent: none (docs/modes/roughing.md#plan-viewport-rest-shading).
   */
  readonly rest?: RestOverlay | undefined
  /**
   * PW14b: the decorative passes' reliefs over their floors (plan scene: the simulated ones in the
   * Simulation view, the generated ones in the 3D view), in work coordinates; absent: none.
   */
  readonly decor?: readonly DecorOverlay[] | undefined
  /**
   * The shown operation's tool, collet nut and spindle body at the move that decides its minimum
   * stickout (plan scene, DF132 H5), or the spindle's tool at the tool marker (run scene, DF133
   * RW1), in work coordinates; absent: none
   * (docs/modes/tool-holder.md#implementation-h5).
   */
  readonly holder?: HolderGhostOverlay | undefined
  /**
   * The open Go to dialog's planned steps (run scene, DF128 GT2), in work coordinates: a dashed
   * path from the tool to a target marker; absent: none (docs/modes/run-goto.md#preview).
   */
  readonly goTo?: GoToOverlay | undefined
  /**
   * DF218: a hovered quick slot's or "→0"'s target (run scene), in work coordinates: axial guides
   * and an arrow from the tool; absent: none (docs/modes/run-goto.md#hover-preview-df218).
   */
  readonly hoverTarget?: HoverTargetOverlay | undefined
  /**
   * DF172 TS2: the tool setter on the bed (run scene, homed with a setter spot), in work
   * coordinates; absent: none (docs/modes/run-tool-setter-outline.md#ui-sketch).
   */
  readonly toolSetter?: ToolSetterOverlay | undefined
  /**
   * Hardening DF228 RL5: an active (i)'s `show` highlight (run scene), in work coordinates: a
   * pulsing accent ring with a chip at the homing corner or the tool setter; absent: none
   * (docs/conventions/info-tips.md#view-kinds).
   */
  readonly highlight?: InfoHighlightOverlay | undefined
  /**
   * DF172 OT2: the program's outline at the trace height and its projection on the stock top (run
   * scene, while the pre-flight or the trace dialog is open), in work coordinates; absent: none
   * (docs/modes/run-tool-setter-outline.md#ui-sketch-1).
   */
  readonly outline?: OutlineOverlay | undefined
  /** SO5: the scratch's groove edges and start on the stock top, while its dialog previews it. */
  readonly scratch?: ScratchOverlay | undefined
  /**
   * DF129 RC6: an interrupted run's last seen tool tip, in work coordinates: a translucent ghost
   * tool (docs/modes/run-recovery.md#implementation-rc6); absent: none.
   */
  readonly ghost?: readonly [number, number, number] | undefined
  /** DF133 RW5: the ghost tool was inside an item (what probably happened): drawn in `--danger`. */
  readonly ghostColliding?: boolean | undefined
  /**
   * DF135 C5: the material left after the plan's already-cut operations, in the **part frame**
   * (not the setup's WCS): a translucent solid around the part
   * (docs/modes/cut-state.md#in-process-stock-display-c5); absent: none.
   */
  readonly inProcessStock?: InProcessStockView | undefined
  /** SM-10e: a tilted setup's fixture under the stock (part frame); absent: none. */
  readonly fixture?: FixtureView | undefined
  /**
   * DF306: the whole scene drawn in this frame (part frame; a tilted setup's WCS, DF560 any setup
   * but an unrotated top one at its default zero; its axes become
   * the world's), so the stock lies on its fixture as on the machine; the floor stays level and
   * the camera frames it again when it changes. Absent: the part frame.
   */
  readonly pose?: Placement | undefined
  /**
   * DF560: the chip naming the posed setup ("Setup 2 · Bottom up"), so Design's features stay
   * recognisable while the stock is turned; absent: none.
   */
  readonly poseLabel?: string | undefined
  /**
   * U9: no toolpath legend (Plan's Simulation view: its panel's Show switches say what is drawn,
   * and its playback bar sits where the legend would); absent: the legend with the toolpath.
   */
  readonly noLegend?: true | undefined
  /**
   * Hardening DF227 SM4: the simulated stock as cut, laid at its pose (work coordinates through
   * the offset), drawn instead of the part (docs/modes/run-simulation.md#implementation-sm4);
   * absent: not simulating, or no stock.
   */
  readonly simStock?: SimStockView | undefined
  /** DF227 SM4: the simulation's findings as markers, in work coordinates; absent: none. */
  readonly simFindings?: SimFindingsView | undefined
  /**
   * DF227 SM4b: the simulated stock's box (work coordinates): Fit frames it instead of the travel
   * (docs/modes/run-simulation.md#implementation-sm4b); absent: no simulated stock.
   */
  readonly simBox?: Box | undefined
  /**
   * DF227 SM4b: the view frames `simBox` once each time this changes (a simulation laid, a new
   * work zero, DF638 `simFrameKey`); absent: no simulated stock.
   */
  readonly simFrame?: string | undefined
}

/** The travel box and home position in work coordinates (mm). */
export interface RunEnvelope {
  readonly min: readonly [number, number, number]
  readonly max: readonly [number, number, number]
  readonly home: readonly [number, number, number]
  /**
   * v0.5 RV7: the work area's bound (the margin in) in work coordinates, drawn dashed in the
   * info colour inside the travel; absent: none marked (docs/modes/run.md#work-area-rv7).
   */
  readonly workArea?:
    | {
        readonly min: readonly [number, number, number]
        readonly max: readonly [number, number, number]
      }
    | undefined
}

/** The 12 edges of the box as line-segment vertices (24 × xyz). Pure. */
export function boxEdges(min: readonly number[], max: readonly number[]): Float32Array {
  const c = (i: number) => [
    i & 1 ? max[0]! : min[0]!,
    i & 2 ? max[1]! : min[1]!,
    i & 4 ? max[2]! : min[2]!,
  ]
  const out: number[] = []
  for (let i = 0; i < 8; i++)
    for (const bit of [1, 2, 4]) if ((i & bit) === 0) out.push(...c(i), ...c(i | bit))
  return Float32Array.from(out)
}

/** The placement as a three.js matrix (columns u, v, n, origin). */
export function frameMatrix(frame: Placement): Matrix4 {
  const { u, v, n, origin: o } = frame
  return new Matrix4().set(
    u[0],
    v[0],
    n[0],
    o[0],
    u[1],
    v[1],
    n[1],
    o[1],
    u[2],
    v[2],
    n[2],
    o[2],
    0,
    0,
    0,
    1,
  )
}

/** How far done segments fade towards the background. */
export const DONE_DIM = 0.7
/** How far outdated toolpaths fade towards the background (`MIX.outdated`). */
export const OUTDATED_DIM = MIX.outdated
/** DF226 RO2: how far the toolpaths besides the focused one fade towards the background. */
export const FOCUS_DIM = 0.85

const noRaycast = (): void => {}

const colour = (c: Rgb) => new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)

/** Dash and gap of non-cutting moves (mm along the move; DF225 U1). */
export const DASH_MM = 1.5
export const GAP_MM = 1

/** The hover search radius around the pointer (CSS px). */
export const HOVER_PX = 6

/** What the legend and hover of the toolpath view need (Viewport → Scene → RunLayer; DF225 U1). */
export interface ToolpathView {
  /** Groups the legend switched off: not drawn, not hovered. */
  readonly hidden: ReadonlySet<RoleGroup>
  /**
   * The segment under the pointer (index into `RunScene.lines`) and the pointer (CSS px in the
   * canvas), or null; absent: no hover (picking).
   */
  readonly onHover?: (
    hover: { readonly segment: number; readonly x: number; readonly y: number } | null,
  ) => void
}

/**
 * Linear vertex colours with alpha of the segments (2 vertices × rgba each) by role group
 * (`ROLE_GROUPS` order: cut, entry, lead and link, non-cutting), done and outdated ones dimmed;
 * with `focused` (a toolpath index) every other toolpath faded further (DF226 RO2). Alpha
 * (DF1201): the less the more levels a toolpath has over each other, more of it for the focused
 * one (`lineOpacity`); 1 for the level the tool is cutting (`runningEnd`). With `only` the other
 * toolpaths' colours in `out` stay as they are (`repainted`).
 */
export function segmentColours(
  lines: ToolpathLines,
  done: number,
  palette: Pick<Palette, 'feed' | 'rapid' | 'plunge' | 'leadLink' | 'background'>,
  out: Float32Array = new Float32Array(lines.segments * 8),
  outdated?: readonly boolean[],
  groups: Uint8Array = segmentGroups(lines),
  focused?: number | readonly number[],
  only?: ReadonlySet<number>,
): Float32Array {
  const inFocus = new Set(typeof focused === 'number' ? [focused] : focused)
  const base = [palette.feed, palette.plunge, palette.leadLink, palette.rapid] as const
  const live = base.map(toLinear)
  const dim = base.map((c) => toLinear(mix(c, palette.background, DONE_DIM)))
  const old = base.map((c) => toLinear(mix(c, palette.background, OUTDATED_DIM)))
  const away = base.map((c) => toLinear(mix(c, palette.background, FOCUS_DIM)))
  const opacity = Array.from(keptLevels(lines), (n, path) =>
    lineOpacity(n, inFocus.has(path) ? 'focused' : 'any'),
  )
  const running = runningEnd(lines, done)
  // (−1: segments before the first toolpath, and lines without starts)
  for (let path = -1; path < lines.starts.length; path++) {
    if (only !== undefined && !only.has(path)) continue
    const [from, to] = pathSegments(lines, path)
    const still = outdated?.[path] === true ? old : live
    const alpha = opacity[Math.max(0, path)]!
    for (let i = from; i < to; i++) {
      const set = focused !== undefined && !inFocus.has(path) ? away : i < done ? dim : still
      const v = set[groups[i] ?? 0] ?? live[0]!
      const o = 8 * i
      out[o] = out[o + 4] = v[0]
      out[o + 1] = out[o + 5] = v[1]
      out[o + 2] = out[o + 6] = v[2]
      out[o + 3] = out[o + 7] = i >= done && i < running ? 1 : alpha
    }
  }
  return out
}

/** The segments [from, to) of a toolpath; −1: those before the first. */
function pathSegments(lines: ToolpathLines, path: number): readonly [number, number] {
  return [
    path < 0 ? 0 : (lines.starts[path] ?? lines.segments),
    lines.starts[path + 1] ?? lines.segments,
  ]
}

/** What the colours of the segments were made from. */
interface Painted {
  readonly done: number
  readonly palette: Palette
  readonly outdated: readonly boolean[] | undefined
  readonly focused: number | readonly number[] | undefined
}

/**
 * The toolpaths whose colours differ between two paints (DF1501: selecting an operation changes
 * two of them, not every segment of the plan); undefined: all, also while the tool runs.
 */
export function repainted(
  lines: ToolpathLines,
  was: Painted | undefined,
  now: Painted,
): ReadonlySet<number> | undefined {
  if (was === undefined || was.palette !== now.palette || was.done !== now.done) return undefined
  const look = (p: Painted, path: number) => {
    const f = p.focused
    const on = f === undefined ? 'any' : [f].flat().includes(path) ? 'focused' : 'away'
    return `${on}${p.outdated?.[path] === true}`
  }
  const out = new Set<number>()
  for (let path = -1; path < lines.starts.length; path++)
    if (look(was, path) !== look(now, path)) out.add(path)
  return out
}

/** The segments of `groups` whose group `pick` accepts, as an index over their 2 vertices each. */
function segmentIndex(groups: Uint8Array, pick: (group: number) => boolean): Uint32Array {
  let n = 0
  for (let i = 0; i < groups.length; i++) if (pick(groups[i]!)) n++
  const out = new Uint32Array(2 * n)
  let k = 0
  for (let i = 0; i < groups.length; i++)
    if (pick(groups[i]!)) {
      out[k++] = 2 * i
      out[k++] = 2 * i + 1
    }
  return out
}

/** Per vertex its distance along its own segment (0 at the start): each move starts a dash. */
function lineDistances(lines: ToolpathLines): Float32Array {
  const out = new Float32Array(2 * lines.segments)
  const p = lines.positions
  for (let i = 0; i < lines.segments; i++) {
    const o = 6 * i
    out[2 * i + 1] = Math.hypot(p[o + 3]! - p[o]!, p[o + 4]! - p[o + 1]!, p[o + 5]! - p[o + 2]!)
  }
  return out
}

const NON_CUTTING = ROLE_GROUPS.indexOf('nonCutting')

/** The first position of the sorted `index` whose value is ≥ `v`. */
function lowerBound(index: ArrayLike<number>, v: number): number {
  let lo = 0
  let hi = index.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (index[mid]! < v) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * SV4: toolpaths drawn beside the scene's own, all faded as unfocused ones (`FOCUS_DIM`): the
 * Simulation view's other toolpaths of the setup. Not hovered, not clicked.
 */
function FadedLines({
  lines,
  palette,
  hidden,
}: {
  lines: ToolpathLines
  palette: Palette
  hidden: ReadonlySet<RoleGroup> | undefined
}): React.JSX.Element | null {
  const invalidate = useThree((s) => s.invalidate)
  const geometries = useMemo(() => {
    if (lines.segments === 0) return null
    const groups = segmentGroups(lines)
    // every segment "away" from a focused toolpath that is none of them
    const colours = segmentColours(lines, 0, palette, undefined, undefined, groups, -1)
    const distances = lineDistances(lines)
    const shown = (g: number) => hidden?.has(ROLE_GROUPS[g]!) !== true
    const make = (pick: (g: number) => boolean): BufferGeometry | null => {
      const index = segmentIndex(groups, (g) => shown(g) && pick(g))
      if (index.length === 0) return null
      const g = new BufferGeometry()
      g.setAttribute('position', new BufferAttribute(lines.positions, 3))
      g.setAttribute('color', new BufferAttribute(colours, 4))
      g.setAttribute('lineDistance', new BufferAttribute(distances, 1))
      g.setIndex(new BufferAttribute(index, 1))
      g.computeBoundingSphere()
      return g
    }
    return { solid: make((g) => g !== NON_CUTTING), dashed: make((g) => g === NON_CUTTING) }
  }, [lines, palette, hidden])
  useEffect(() => {
    invalidate()
    return () => {
      geometries?.solid?.dispose()
      geometries?.dashed?.dispose()
    }
  }, [geometries, invalidate])
  if (geometries === null) return null
  return (
    <>
      {geometries.solid ? (
        <lineSegments geometry={geometries.solid} raycast={noRaycast} renderOrder={1}>
          <lineBasicMaterial vertexColors transparent />
        </lineSegments>
      ) : null}
      {geometries.dashed ? (
        <lineSegments geometry={geometries.dashed} raycast={noRaycast} renderOrder={1}>
          <lineDashedMaterial vertexColors transparent dashSize={DASH_MM} gapSize={GAP_MM} />
        </lineSegments>
      ) : null}
    </>
  )
}

/**
 * DF637: the invisible stand-ins the coordinate and measure tools pick in the run scene (the
 * simulated stock's box, the bed; `coord-targets.ts`), in the layer's frame.
 */
function CoordTargets({ run }: { run: RunScene }): React.JSX.Element {
  const { simBox, envelope, bed } = run
  const bedZ = bed?.z
  const meshes = useMemo(
    () => runCoordTargets({ simBox, envelope, bedZ }).map(coordTargetMesh),
    [simBox, envelope, bedZ],
  )
  useEffect(() => () => meshes.forEach((m) => m.geometry.dispose()), [meshes])
  return (
    <>
      {meshes.map((m) => (
        <primitive key={String(m.userData['measure'])} object={m} />
      ))}
    </>
  )
}

export function RunLayer({
  run,
  palette,
  reducedMotion = false,
  view,
}: {
  run: RunScene
  palette: Palette
  reducedMotion?: boolean
  /** The legend's hidden groups and the hover report (DF225 U1); absent: all drawn, no hover. */
  view?: ToolpathView | undefined
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  const { lines, done, tool, frame, outdated, envelope, focused } = run
  const matrix = useMemo(() => (frame === undefined ? undefined : frameMatrix(frame)), [frame])
  const viewHidden = view?.hidden
  const sceneHidden = run.hiddenGroups
  const hidden = useMemo(
    () =>
      sceneHidden === undefined || sceneHidden.length === 0
        ? viewHidden
        : new Set<RoleGroup>([...(viewHidden ?? []), ...sceneHidden]),
    [viewHidden, sceneHidden],
  )
  // the arrays the solid and the dashed geometry share: colours, distances along each move (each
  // geometry has its own attributes over them, so disposing one never frees the other's buffers)
  const attrs = useMemo(() => {
    if (lines === null || lines.segments === 0) return null
    return {
      groups: segmentGroups(lines),
      colours: new Float32Array(lines.segments * 8),
      distances: lineDistances(lines),
    }
  }, [lines])
  const geometries = useMemo(() => {
    if (attrs === null || lines === null) return null
    const shown = (g: number) => hidden?.has(ROLE_GROUPS[g]!) !== true
    const make = (pick: (g: number) => boolean): BufferGeometry | null => {
      const index = segmentIndex(attrs.groups, (g) => shown(g) && pick(g))
      if (index.length === 0) return null
      const g = new BufferGeometry()
      g.setAttribute('position', new BufferAttribute(lines.positions, 3))
      g.setAttribute('color', new BufferAttribute(attrs.colours, 4))
      g.setAttribute('lineDistance', new BufferAttribute(attrs.distances, 1))
      g.setIndex(new BufferAttribute(index, 1))
      g.computeBoundingSphere()
      return g
    }
    return { solid: make((g) => g !== NON_CUTTING), dashed: make((g) => g === NON_CUTTING) }
  }, [attrs, lines, hidden])
  useEffect(
    () => () => {
      geometries?.solid?.dispose()
      geometries?.dashed?.dispose()
    },
    [geometries],
  )
  // SV4: the done part or the rest left out: one draw range over each geometry's sorted index
  const doneShown = run.doneShown !== false
  const aheadShown = run.aheadShown !== false
  useLayoutEffect(() => {
    for (const g of [geometries?.solid, geometries?.dashed]) {
      if (!g) continue
      const index = g.getIndex()!.array as Uint32Array
      const split = lowerBound(index, 2 * done)
      const from = doneShown ? 0 : split
      const to = aheadShown ? index.length : split
      g.setDrawRange(from, Math.max(0, to - from))
    }
    invalidate()
  }, [geometries, done, doneShown, aheadShown, invalidate])
  const painted = useRef<{ readonly attrs: object; readonly by: Painted } | null>(null)
  useLayoutEffect(() => {
    if (attrs === null || lines === null) return
    const now: Painted = { done, palette, outdated, focused }
    const last = painted.current
    // other geometries take the colours whole at their first draw
    const only = last?.attrs === attrs ? repainted(lines, last.by, now) : undefined
    painted.current = { attrs, by: now }
    segmentColours(lines, done, palette, attrs.colours, outdated, attrs.groups, focused, only)
    for (const g of [geometries?.solid, geometries?.dashed]) {
      if (!g || only?.size === 0) continue
      const a = g.getAttribute('color') as BufferAttribute
      // always as ranges: one added to a whole update not drawn yet would replace it
      for (const path of only ?? [undefined]) {
        const [from, to] = path === undefined ? [0, lines.segments] : pathSegments(lines, path)
        if (to > from) a.addUpdateRange(8 * from, 8 * (to - from))
      }
      a.needsUpdate = true
    }
    invalidate()
  }, [attrs, geometries, lines, done, outdated, focused, palette, invalidate])
  const groupRef = useRef<Group>(null)
  useEffect(() => invalidate(), [tool, run.toolShape, run.ghost, run.ghostColliding, invalidate])
  const travel = useMemo(() => {
    if (envelope === undefined) return null
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(boxEdges(envelope.min, envelope.max), 3))
    return g
  }, [envelope])
  useEffect(() => () => travel?.dispose(), [travel])
  const travelColour = useMemo(() => colour(palette.gridMajor), [palette])
  const area = envelope?.workArea
  const areaPoints = useMemo(() => {
    if (area === undefined) return null
    const e = boxEdges(area.min, area.max)
    const pts: [number, number, number][] = []
    for (let i = 0; i < e.length; i += 3) pts.push([e[i]!, e[i + 1]!, e[i + 2]!])
    return pts
  }, [area])
  const areaColour = useMemo(() => colour(palette.info), [palette])

  const toolColour = useMemo(() => colour(palette.tool), [palette])
  const ghostColour = useMemo(
    () => colour(run.ghostColliding === true ? palette.danger : palette.tool),
    [palette, run.ghostColliding],
  )
  return (
    <>
      {run.inProcessStock && !run.simStock ? (
        <InProcessStockLayer stock={run.inProcessStock} palette={palette} />
      ) : null}
      {run.fixture ? <FixtureLayer fixture={run.fixture} palette={palette} /> : null}
      <group ref={groupRef} {...(matrix === undefined ? {} : { matrix, matrixAutoUpdate: false })}>
        {run.fadedLines ? (
          <FadedLines lines={run.fadedLines} palette={palette} hidden={hidden} />
        ) : null}
        {geometries?.solid ? (
          <lineSegments geometry={geometries.solid} raycast={noRaycast} renderOrder={2}>
            <lineBasicMaterial vertexColors transparent />
          </lineSegments>
        ) : null}
        {geometries?.dashed ? (
          <lineSegments geometry={geometries.dashed} raycast={noRaycast} renderOrder={2}>
            <lineDashedMaterial vertexColors transparent dashSize={DASH_MM} gapSize={GAP_MM} />
          </lineSegments>
        ) : null}
        {view?.onHover && attrs && lines ? (
          <SegmentHover
            lines={lines}
            groups={attrs.groups}
            target={groupRef}
            hidden={view.hidden}
            onHover={view.onHover}
          />
        ) : null}
        {travel && envelope ? (
          // machine travel (box outline) and the home position (a small ring), DF33
          <group raycast={noRaycast}>
            <lineSegments geometry={travel} raycast={noRaycast}>
              <lineBasicMaterial color={travelColour} />
            </lineSegments>
            <mesh
              position={[envelope.home[0], envelope.home[1], envelope.home[2]]}
              raycast={noRaycast}
            >
              <ringGeometry args={[4, 5, 32]} />
              <meshBasicMaterial color={travelColour} />
            </mesh>
            {areaPoints ? (
              <Line
                points={areaPoints}
                segments
                color={areaColour}
                lineWidth={1}
                dashed
                dashSize={4}
                gapSize={3}
                raycast={noRaycast}
              />
            ) : null}
          </group>
        ) : null}
        {run.simStock ? <SimStockLayer stock={run.simStock} palette={palette} /> : null}
        <CoordTargets run={run} />
        {run.simFindings && run.simFindings.points.length > 0 ? (
          <SimFindingMarkers findings={run.simFindings} palette={palette} />
        ) : null}
        {run.workholding ? (
          <WorkholdingLayer
            workholding={run.workholding}
            palette={palette}
            reducedMotion={reducedMotion}
          />
        ) : null}
        {run.rest ? <RestLayer rest={run.rest} palette={palette} /> : null}
        {run.decor && run.decor.length > 0 ? <DecorLayer decor={run.decor} /> : null}
        {run.holder ? <HolderGhost ghost={run.holder} palette={palette} /> : null}
        {run.zRef ? (
          <ZRefLayer zRef={run.zRef} palette={palette} reducedMotion={reducedMotion} />
        ) : null}
        {run.tileWindow ? <TileLayer tile={run.tileWindow} palette={palette} /> : null}
        {run.reach ? <ReachLayer reach={run.reach} palette={palette} /> : null}
        {run.bed ? <BedLayer bed={run.bed} palette={palette} /> : null}
        {run.flipAxes && run.flipAxes.length > 0 ? (
          <FlipAxes axes={run.flipAxes} palette={palette} reducedMotion={reducedMotion} />
        ) : null}
        {run.aids && run.aids.handles.length > 0 ? (
          <AidHandles aids={run.aids} palette={palette} />
        ) : null}
        {run.laserMarks?.map((marks, i) => (
          <LaserMarks key={i} marks={marks} palette={palette} />
        ))}
        {run.alignment && run.alignment.length > 0 ? (
          <AlignmentLayer points={run.alignment} palette={palette} reducedMotion={reducedMotion} />
        ) : null}
        {run.toolSetter ? <ToolSetterDisc setter={run.toolSetter} palette={palette} /> : null}
        {run.highlight ? (
          <InfoHighlight
            highlight={run.highlight}
            palette={palette}
            reducedMotion={reducedMotion}
          />
        ) : null}
        {run.outline ? (
          <OutlinePath outline={run.outline} palette={palette} reducedMotion={reducedMotion} />
        ) : null}
        {run.scratch ? <ScratchPath scratch={run.scratch} palette={palette} /> : null}
        {run.goTo ? (
          <GoToPath goTo={run.goTo} palette={palette} reducedMotion={reducedMotion} />
        ) : null}
        {run.hoverTarget && !run.goTo ? (
          <HoverTarget
            hover={run.hoverTarget}
            tool={tool}
            bounds={envelope}
            palette={palette}
            reducedMotion={reducedMotion}
          />
        ) : null}
        {run.pickTargets && run.pickTargets.targets.length > 0 ? (
          <PickTargetsLayer pick={run.pickTargets} />
        ) : null}
        {run.alignmentTargets && run.alignmentTargets.length > 0 ? (
          <AlignmentTargets targets={run.alignmentTargets} palette={palette} />
        ) : null}
        {/* work zero: a ring with a dot at the WCS origin */}
        <group raycast={noRaycast}>
          <mesh raycast={noRaycast}>
            <ringGeometry args={[2.5, 3.2, 32]} />
            <meshBasicMaterial color={toolColour} />
          </mesh>
          <mesh raycast={noRaycast}>
            <sphereGeometry args={[0.9, 12, 8]} />
            <meshBasicMaterial color={toolColour} />
          </mesh>
        </group>
        {run.ghost ? (
          // RC6: where the interrupted run was last seen, a see-through copy of the tool marker
          <group position={[run.ghost[0], run.ghost[1], run.ghost[2]]}>
            <mesh position={[0, 0, 3]} rotation={[-Math.PI / 2, 0, 0]} raycast={noRaycast}>
              <coneGeometry args={[3, 6, 24]} />
              <meshBasicMaterial color={ghostColour} transparent opacity={0.3} depthWrite={false} />
            </mesh>
            <mesh position={[0, 0, 16]} rotation={[Math.PI / 2, 0, 0]} raycast={noRaycast}>
              <cylinderGeometry args={[3, 3, 20, 24]} />
              <meshBasicMaterial
                color={ghostColour}
                transparent
                opacity={0.18}
                depthWrite={false}
              />
            </mesh>
            <mesh raycast={noRaycast}>
              <ringGeometry args={[4, 4.8, 32]} />
              <meshBasicMaterial color={ghostColour} transparent opacity={0.6} depthWrite={false} />
            </mesh>
          </group>
        ) : null}
        {tool ? (
          <ToolMarker
            at={tool}
            shape={run.toolShape}
            palette={palette}
            projection={run.toolProjection !== false}
          />
        ) : null}
      </group>
    </>
  )
}

/**
 * Reports the drawn segment under the pointer (DF225 U1): on pointer moves over the canvas with
 * no button pressed, at most once per frame, the nearest shown segment within `HOVER_PX`.
 */
function SegmentHover({
  lines,
  groups,
  target,
  hidden,
  onHover,
}: {
  lines: ToolpathLines
  groups: Uint8Array
  target: React.RefObject<Group | null>
  hidden: ReadonlySet<RoleGroup>
  onHover: NonNullable<ToolpathView['onHover']>
}): null {
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  useEffect(() => {
    const el = gl.domElement
    let frame = 0
    let last: number | undefined
    const report = (segment: number | undefined, x: number, y: number): void => {
      if (segment === undefined) {
        if (last !== undefined) onHover(null)
      } else onHover({ segment, x, y })
      last = segment
    }
    const move = (e: PointerEvent): void => {
      cancelAnimationFrame(frame)
      if (e.buttons !== 0) return report(undefined, 0, 0)
      const rect = el.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      frame = requestAnimationFrame(() => {
        const g = target.current
        if (g === null) return
        g.updateWorldMatrix(true, false)
        const mvp = new Matrix4()
          .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
          .multiply(g.matrixWorld)
        const i = nearestSegment(
          lines,
          groups,
          mvp.elements,
          { width: rect.width, height: rect.height },
          x,
          y,
          HOVER_PX,
          (k) => !hidden.has(ROLE_GROUPS[k]!),
        )
        report(i, x, y)
      })
    }
    const leave = (): void => {
      cancelAnimationFrame(frame)
      report(undefined, 0, 0)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', leave)
      if (last !== undefined) onHover(null)
    }
  }, [gl, camera, lines, groups, hidden, onHover, target])
  return null
}
