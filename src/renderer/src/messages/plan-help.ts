// DF229 HL5: the help articles Plan's (i)s open with More ›, by topic (src/core/help/articles;
// every entry is checked in messages/help.test.ts). A field's fixed explanation is a compact
// `HelpTip` in its catalogue's `tips` group (`planMessages.*.tips`); a state or reason (i) (a
// refusal, an empty state, a value-dependent note) keeps its own text and gains More › through
// `planTip`. Doc: docs/plans/proposal-help-tips.md#4-slices (HL5), docs/conventions/info-tips.md#help-tips-df229
import type { HelpTip } from '../ui/info/help-tip'

type More = NonNullable<HelpTip['more']>

/** The plan itself: status, the navigator, following the design, toolpaths, export, canvas views. */
const PLAN = {
  plan: { article: 'plan-mode' },
  status: { article: 'plan-mode', anchor: 'plans-and-their-status' },
  readOnly: { article: 'plan-mode', anchor: 'read-only-plans' },
  stale: { article: 'plan-mode', anchor: 'following-the-design' },
  machine: { article: 'plan-mode', anchor: 'machine' },
  toolpaths: { article: 'plan-mode', anchor: 'toolpaths' },
  export: { article: 'plan-mode', anchor: 'export' },
  canvas: { article: 'plan-mode', anchor: 'canvas-views' },
  planCopy: { article: 'plan-mode', anchor: 'plan-copy' },
  off: { article: 'plan-mode', anchor: 'off-in-this-plan' },
  operations: { article: 'plan-operations' },
  cloneGroups: { article: 'plan-operations', anchor: 'clone-groups' },
  alreadyCut: { article: 'plan-operations', anchor: 'already-cut' },
  checks: { article: 'plan-operations', anchor: 'checks' },
  moveClasses: { article: 'plan-operations', anchor: 'time-by-move-class' },
  // DF257: the Passes tab's toolpath numbers
  passStats: { article: 'plan-passes', anchor: 'toolpath-numbers' },
  // SM-11: the optimisation metrics, per operation and per plan
  metrics: { article: 'plan-passes', anchor: 'metrics' },
  planMetrics: { article: 'plan-mode', anchor: 'plan-metrics' },
  // FR1
  cutSize: { article: 'fits', anchor: 'cut-size' },
  sizeAdjustment: { article: 'fits', anchor: 'size-adjustment' },
  deviation: { article: 'deviation' },
  deviationStats: { article: 'deviation', anchor: 'statistics' },
} as const satisfies Readonly<Record<string, More>>

/** The operation: tool, feeds and speeds, passes, roughing, shared passes, drawing, simulation. */
const OPERATION = {
  tool: { article: 'plan-tool' },
  toolChoice: { article: 'plan-tool', anchor: 'tool-choice' },
  whyTool: { article: 'plan-tool', anchor: 'why-this-tool' },
  preset: { article: 'plan-tool', anchor: 'tool-preset' },
  // v0.7 PW12: the Presets tab
  presets: { article: 'plan-presets' },
  presetRank: { article: 'plan-presets', anchor: 'how-presets-are-ranked' },
  provenance: { article: 'plan-presets', anchor: 'provenance' },
  presetApply: { article: 'plan-presets', anchor: 'applying-a-preset' },
  presetChanged: { article: 'plan-presets', anchor: 'preset-changed' },
  presetSave: { article: 'plan-presets', anchor: 'save-as-preset' },
  presetUnreadable: { article: 'plan-presets', anchor: 'unreadable-presets' },
  toolSetup: { article: 'plan-tool', anchor: 'tool-setup' },
  // DF310: the starter tools on an empty tool library
  starter: { article: 'plan-tool', anchor: 'starter-tools' },
  feeds: { article: 'feeds-and-speeds' },
  feedSource: { article: 'feeds-and-speeds', anchor: 'where-a-value-comes-from' },
  locks: { article: 'feeds-and-speeds', anchor: 'locks' },
  adapted: { article: 'feeds-and-speeds', anchor: 'adapted-to-the-machine' },
  chipLoad: { article: 'feeds-and-speeds', anchor: 'chip-load' },
  feedsLevel: { article: 'feeds-and-speeds', anchor: 'feeds-level' },
  optimalLoad: { article: 'feeds-and-speeds', anchor: 'optimal-load' },
  // DF165
  byEngagement: { article: 'feeds-and-speeds', anchor: 'feed-by-engagement' },
  // SM-13
  optimize: { article: 'feeds-and-speeds', anchor: 'optimize' },
  airTrimmed: { article: 'feeds-and-speeds', anchor: 'air-trimmed' },
  finishFeeds: { article: 'feeds-and-speeds', anchor: 'finishing-passes' },
  calculation: { article: 'feeds-and-speeds', anchor: 'the-calculation' },
  passes: { article: 'plan-passes' },
  passTypes: { article: 'plan-passes', anchor: 'pass-types' },
  cutPass: { article: 'plan-operations', anchor: 'mark-one-pass-as-cut' },
  passOff: { article: 'plan-passes', anchor: 'switching-a-pass-off' },
  rework: { article: 'plan-passes', anchor: 'rework' },
  addPass: { article: 'plan-passes', anchor: 'adding-a-pass' },
  passOrder: { article: 'plan-passes', anchor: 'pass-order' },
  strategy: { article: 'pass-strategy' },
  clearing: { article: 'pass-strategy', anchor: 'clearing-strategy' },
  roughing: { article: 'roughing' },
  roughingTool: { article: 'roughing', anchor: 'roughing-tool' },
  stockToLeave: { article: 'roughing', anchor: 'stock-to-leave' },
  rest: { article: 'roughing', anchor: 'rest-machining' },
  // PW14: decorative finishes
  decor: { article: 'decorative-finishes' },
  decorTool: { article: 'decorative-finishes', anchor: 'tools' },
  decorDepth: { article: 'decorative-finishes', anchor: 'depth' },
  decorPitch: { article: 'decorative-finishes', anchor: 'pitch-and-scallop' },
  decorTexture: { article: 'decorative-finishes', anchor: 'texture' },
  decorAngle: { article: 'decorative-finishes', anchor: 'raster-and-crosshatch' },
  decorSeed: { article: 'decorative-finishes', anchor: 'seed' },
  // PW15
  decorSpiral: { article: 'decorative-finishes', anchor: 'spiral' },
  decorRadial: { article: 'decorative-finishes', anchor: 'radial' },
  decorPerlee: { article: 'decorative-finishes', anchor: 'perlee' },
  decorTouch: { article: 'decorative-finishes', anchor: 'touch-spots' },
  decorFlute: { article: 'decorative-finishes', anchor: 'fluting' },
  decorCentre: { article: 'decorative-finishes', anchor: 'centre' },
  // DF1360
  brush: { article: 'surface-finish', anchor: 'brushing' },
  brushPress: { article: 'surface-finish', anchor: 'press' },
  brushStrip: { article: 'surface-finish', anchor: 'test-strip' },
  brushSpindle: { article: 'surface-finish', anchor: 'spindle' },
  shared: { article: 'shared-passes' },
  ownValues: { article: 'shared-passes', anchor: 'own-values' },
  separate: { article: 'shared-passes', anchor: 'separate' },
  shareWhereSafe: { article: 'shared-passes', anchor: 'share-where-safe' },
  drawing: { article: 'plan-drawing' },
  drawingEdit: { article: 'plan-drawing', anchor: 'editing-in-the-drawing' },
  zScale: { article: 'plan-drawing', anchor: 'z-scale' },
  drawingOutdated: { article: 'plan-drawing', anchor: 'outdated-toolpaths' },
  drawingEngagement: { article: 'plan-drawing', anchor: 'engagement-overlay' },
  drawingExplain: { article: 'plan-drawing', anchor: 'explain-overlay' },
  simulation: { article: 'plan-simulation' },
  simulationLimits: { article: 'plan-simulation', anchor: 'limits' },
} as const satisfies Readonly<Record<string, More>>

/** The setup: overview, work zero, alignment, links and heights, tool changes. */
const SETUP = {
  setups: { article: 'plan-setups' },
  upFace: { article: 'plan-setups', anchor: 'up-face' },
  turnStock: { article: 'plan-setups', anchor: 'turning-the-stock' },
  tilted: { article: 'plan-setups', anchor: 'tilted-setups' },
  workZero: { article: 'plan-setups', anchor: 'work-zero' },
  rotation: { article: 'plan-setups', anchor: 'rotation' },
  points: { article: 'plan-setups', anchor: 'alignment-points' },
  links: { article: 'plan-setups', anchor: 'links-and-heights' },
  laserModule: { article: 'plan-setups', anchor: 'laser-module' },
  zeroTool: { article: 'plan-setups', anchor: 'z0-by' },
  zHeadroom: { article: 'plan-setups', anchor: 'z-headroom' },
  pastStock: { article: 'plan-setups', anchor: 'past-the-stock' },
  setupTime: { article: 'plan-setups', anchor: 'setup-time' },
  aids: { article: 'alignment-aids' },
  witnessMarks: { article: 'alignment-aids', anchor: 'witness-marks' },
  laserMark: { article: 'alignment-aids', anchor: 'laser-marks' },
  // DF234 LZ6
  laserPasses: { article: 'laser-passes' },
  laserFill: { article: 'laser-passes', anchor: 'laser-fill' },
  laserExport: { article: 'laser-passes', anchor: 'export' },
  registrationHoles: { article: 'alignment-aids', anchor: 'registration-holes' },
  toolChanges: { article: 'tool-changes' },
  toolRuns: { article: 'tool-changes', anchor: 'tool-runs' },
  zReference: { article: 'tool-changes', anchor: 'z-reference' },
} as const satisfies Readonly<Record<string, More>>

/** Workholding, placement on the machine, picking from bed holes, tiling. */
const HOLDING = {
  workholding: { article: 'plan-workholding' },
  addItems: { article: 'plan-workholding', anchor: 'adding-items' },
  arrange: { article: 'plan-workholding', anchor: 'arrange-automatically' },
  copyFrom: { article: 'plan-workholding', anchor: 'copy-from-another-setup' },
  measuredFrom: { article: 'plan-workholding', anchor: 'measured-from' },
  itemFields: { article: 'plan-workholding', anchor: 'item-fields' },
  surfaceHold: { article: 'plan-workholding', anchor: 'surface-hold' },
  bedBolts: { article: 'plan-workholding', anchor: 'bed-bolts' },
  devices: { article: 'plan-workholding', anchor: 'library-devices' },
  margin: { article: 'plan-workholding', anchor: 'margin-and-clearance' },
  placement: { article: 'stock-placement' },
  reach: { article: 'stock-placement', anchor: 'reach-on-the-stock' },
  takeFromRun: { article: 'stock-placement', anchor: 'take-from-run' },
  bedPick: { article: 'stock-placement', anchor: 'pick-from-bed-holes' },
  tiling: { article: 'tiling' },
  tileCopies: { article: 'tiling', anchor: 'tile-copies' },
  tileZero: { article: 'tiling', anchor: 'work-zero-in-the-tile' },
} as const satisfies Readonly<Record<string, More>>

export const PLAN_ARTICLES = {
  ...PLAN,
  ...OPERATION,
  ...SETUP,
  ...HOLDING,
} as const satisfies Readonly<Record<string, More>>

export type PlanTopic = keyof typeof PLAN_ARTICLES

/** A Plan (i) that explains a state or a reason: its own text, with More › to the topic's article. */
export function planTip(topic: PlanTopic, what: string): HelpTip {
  return { what, more: PLAN_ARTICLES[topic] }
}

/** A topic's article with another heading of it (a field's own anchor). */
export function planMore(topic: PlanTopic, anchor?: string): More {
  const more = PLAN_ARTICLES[topic]
  return anchor === undefined ? more : { article: more.article, anchor }
}
