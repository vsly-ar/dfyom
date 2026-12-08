// The CNC views of the active (i) (docs/conventions/info-tips.md#adoption): drawings, charts and
// animations from real data, through the same core functions the program uses. They may import
// `src/core`, `ui/` and the messages, never a mode, the stores, the shell or the viewport
// (`layers.test.ts`, eslint `layers/no-import-from`): a mode passes the data and `show` callbacks in.
export {
  ChipThinningChart,
  OptimalLoadSketch,
  optimalLoadAngle,
  thinning,
  type AdaptiveInput,
} from './AdaptiveViews'
export { HomingAnim, homingCornerOf, homingPose, type HomingInput } from './HomingAnim'
export { OverrideChart, overrideMarks, type OverrideChartInput } from './OverrideChart'
export { PlateSketch, PROBE_CYCLE, ProbeCycleAnim, probeTip, type ProbeCycle } from './ProbeViews'
export { SetterSketch } from './SetterSketch'
export { sketchTiles, TileSketch, type TileSketchInput } from './TileSketch'
