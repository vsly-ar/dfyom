// The views an active (i) opens (docs/conventions/info-tips.md#view-kinds). Adopted from cnc-code
// `src/ui/explain/index.ts`. React only, no CNC knowledge: `src/renderer/src/explain/` draws the
// CNC views with these. `calc`, `presets` and `reference` (CalcDialog, PresetPicker,
// ReferenceCard) come with the first view that needs them (RL10).
export { Anim, animFrame } from './Anim'
export { Chart, describeMarks, type ChartAxis, type ChartMark } from './Chart'
export { Compare } from './Compare'
export {
  Diagram,
  DimArrow,
  DimChain,
  dimHeads,
  Label,
  toneClass,
  usePx,
  type Box,
  type Tone,
} from './Diagram'
export {
  bandHeights,
  fmtNum,
  linearScale,
  niceDomain,
  niceStep,
  niceTicks,
  spreadLabels,
} from './scale'
export { DrawingFit, FIT_MIN_HEIGHT, useDrawingFit } from './fit'
export { useWidth } from './useWidth'
