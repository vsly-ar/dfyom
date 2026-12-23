// The 3D viewport (task 3.5). Doc: docs/conventions/ui.md#selection-and-picking
export {
  Viewport,
  DELAY_INDICATOR_MS,
  type PickEdge,
  type PickRequest,
  type ViewportProps,
} from './Viewport'
export { MOUSE_PRESETS, VIEW_PRESETS, type MousePreset, type ViewPreset } from './camera'
export {
  surfaceOwner,
  type Box,
  type PartStepView,
  type SurfaceTarget,
  type OutlineLoop,
  type Vec3,
  type ViewportMesh,
} from './mesh'
export { useToken, useTokens } from './useTokens'
export type { AnchorOverlay, FrameOverlay } from './Overlays'
export type { ConstructionOverlay } from './ConstructionLayer'
export type { PlaneView } from './PlaneLayer'
export type { PartFrameView } from './PartFrameLayer'
export { dragFrame, type FrameDrag, type FrameGrip, type FrameRect } from './frame-drag'
export type { OperationDragRefusal, OperationDragView } from './OperationDragLayer'
export type { TabDragPhase, TabMarkerView, TabOverlay } from './TabMarkers'
export type { ReferenceGhostView } from './ReferenceGhost'
export type { ZRefDragPhase, ZRefOverlay, ZRefPolygon } from './ZRefLayer'
export type { RestOverlay } from './RestLayer'
export type { HolderGhostOverlay } from './HolderGhost'
export type { AlignmentMarker, AlignmentTarget, FlipAxisLine } from './AlignmentLayer'
export type { AidDragPhase, AidHandle, AidOverlay } from './AidHandles'
export type { ClampDrag, ClampDragPhase, ClampHandle, WorkholdingOverlay } from './WorkholdingLayer'
export type { GoToOverlay } from './GoToPath'
export type { LoopPickView, PickLine, PickLoop } from './EdgePick3d'
export type { InfoHighlightOverlay } from './InfoHighlight'
export type { OutlineOverlay } from './OutlinePath'
export type { ScratchOverlay } from './ScratchPath'
export type { HoverTargetOverlay } from './HoverTarget'
export type { ToolSetterOverlay } from './ToolSetterDisc'
export type { BedOverlay } from './BedLayer'
export { RunLayer, boxEdges, segmentColours, type RunEnvelope, type RunScene } from './RunLayer'
export {
  advancePlayback,
  linesBounds,
  placeBox,
  ROLE_GROUPS,
  SEGMENT,
  segmentGroupOfRole,
  toolpathBounds,
  keptToolpathLines,
  toolpathLines,
  toolpathOfSegment,
  type RoleGroup,
  type ToolpathLines,
} from './toolpath-lines'
export { IN_PROCESS_OPACITY, type InProcessStockView } from './InProcessStockLayer'
export type { FixtureView } from './FixtureLayer'
