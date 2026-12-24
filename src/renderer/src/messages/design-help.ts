// DF229 HL6: the help articles Design's (i)s open with More ›, by topic (src/core/help/articles;
// every entry is checked in messages/help.test.ts). A field's fixed explanation is a compact
// `HelpTip` in its catalogue's `tips` group; a state or reason (i) (a refusal, an empty state, a
// value-dependent note) keeps its own text and gains More › through `designTip`.
// Doc: docs/plans/proposal-help-tips.md#4-slices (HL6), docs/conventions/info-tips.md#help-tips-df229
import type { HelpTip } from '../ui/info/help-tip'

type More = NonNullable<HelpTip['more']>

/** Stock setup, part settings, the operation inspectors (facing … line), tools and faces. */
const OPERATIONS = {
  design: { article: 'design-mode' },
  multiSelect: { article: 'design-mode', anchor: 'selecting-several' },
  stock: { article: 'stock-setup' },
  tolerance: { article: 'tolerance' },
  facing: { article: 'facing' },
  pocket: { article: 'pocket' },
  slope: { article: 'pocket', anchor: 'sloped-floor' },
  profile: { article: 'profile' },
  drilling: { article: 'drilling' },
  chamfer: { article: 'chamfer' },
  line: { article: 'line-operation' },
  mark: { article: 'mark' },
  surfaceFinish: { article: 'surface-finish' },
  tool: { article: 'tool-choice' },
  face: { article: 'face-target' },
  tabs: { article: 'tabs' },
  onionSkin: { article: 'onion-skin' },
  alreadyCut: { article: 'face-target', anchor: 'already-cut' },
  construction: { article: 'construction-surface' },
  anchor: { article: 'face-target', anchor: 'anchor' },
  toolAuto: { article: 'tool-choice', anchor: 'automatic-or-locked' },
  profileSide: { article: 'profile', anchor: 'side' },
  parallel: { article: 'line-operation', anchor: 'parallel-to-an-edge' },
} as const satisfies Readonly<Record<string, More>>

/** Bolt holes, patterns and their presets, engraved patterns, layer joints, clones. */
const FEATURES = {
  hole: { article: 'bolt-hole' },
  pattern: { article: 'pattern' },
  patternPresets: { article: 'pattern-presets' },
  engraving: { article: 'engraved-pattern' },
  text: { article: 'text' },
  joint: { article: 'layer-joint' },
  clones: { article: 'clones' },
} as const satisfies Readonly<Record<string, More>>

/** Split parts, the navigator (operation list, parts) and import. */
const SPLIT = {
  split: { article: 'split-parts' },
  navigator: { article: 'design-navigator' },
  import: { article: 'import' },
  variables: { article: 'variables' },
} as const satisfies Readonly<Record<string, More>>

/** Shapes, the Shape Editor, the reference model and reference tools. */
const SHAPES = {
  shapes: { article: 'shapes' },
  shapeEditor: { article: 'shape-editor' },
  reference: { article: 'reference-model' },
  referenceTools: { article: 'reference-tools' },
} as const satisfies Readonly<Record<string, More>>

export const DESIGN_ARTICLES = {
  ...OPERATIONS,
  ...FEATURES,
  ...SPLIT,
  ...SHAPES,
} as const satisfies Readonly<Record<string, More>>

export type DesignTopic = keyof typeof DESIGN_ARTICLES

/** A Design (i) that explains a state or a reason: its own text, with More › to the topic's article. */
export function designTip(topic: DesignTopic, what: string): HelpTip {
  return { what, more: DESIGN_ARTICLES[topic] }
}
