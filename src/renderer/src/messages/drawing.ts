// User-facing strings of the Plan operation drawing (v0.7 PW9): view labels, the title block,
// dimension names, states and their (i) explanations. Labels on the sheet, sentences only under
// (i) (docs/conventions/ui.md#labels-not-sentences-df228).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw9, docs/conventions/ui.md#internationalization
import type { UnitSystem } from '../../../core/project/document'
import type { DimKey, EngagementBand } from '../modes/plan/workbench/drawing/drawing-model'
import type { ExplainEntry } from '../modes/plan/workbench/drawing/explain-overlay'

const trim = (v: number, digits: number): string => String(Number(v.toFixed(digits)))

export const drawingMessages = {
  sheet: 'Drawing sheet',
  plan: 'Plan',
  section: 'Section',
  views: 'Plan and section',
  titleBlock: {
    operation: 'Operation',
    pass: 'Pass',
    setup: 'Setup',
    tool: 'Tool',
    units: 'Units',
  },
  unitsOf: (units: UnitSystem): string => (units === 'mm' ? 'mm' : 'in'),
  fit: 'Fit',
  noToolpath: 'No toolpath',
  /** DF302: the empty sheet's action. */
  generate: 'Generate toolpaths',
  generating: 'Generating toolpaths…',
  noToolpathHint:
    'The drawing shows the passes as the toolpath cuts them. Generate toolpaths to draw this operation (press W for the 3D view).',
  outdated: 'Outdated',
  outdatedHint:
    'The toolpath drawn is the last one generated: the plan changed since. Generate toolpaths to draw it as it is now.',
  shared: (n: number) => `⧉ ${n}`,
  sharedHint:
    'The pass is shared: the other operations it cuts are drawn faint, all of them inside the dashed box.',
  notApplied: 'Not applied',
  /** Dimension names (tooltips, the accessible list, the editor's label). */
  dim: {
    stepover: 'Stepover',
    stockRadial: 'Stock to leave, walls',
    helixD: 'Helix diameter',
    allowance: 'Allowance',
    stepdown: 'Stepdown',
    stockAxial: 'Stock to leave, floor',
    finishStepdown: 'Finishing stepdown',
    depth: 'Depth',
    firstPeck: 'First peck',
    decrement: 'Peck decrement',
    minPeck: 'Minimum peck',
    retract: 'Retract',
    pitch: 'Pitch',
    depthMax: 'Max depth',
    spacing: 'Spacing',
    press: 'Press',
  } satisfies Record<DimKey, string>,
  /** A finishing pass's or floor pass's allowance names its own field. */
  wallsAllowance: 'Finishing allowance',
  floorAllowance: 'Floor allowance',
  /** The value on the sheet: a number in the project unit (the unit is in the title block). */
  value: (mm: number, units: UnitSystem, diameter: boolean): string =>
    `${diameter ? 'Ø' : ''}${units === 'mm' ? trim(mm, 2) : trim(mm / 25.4, 4)}`,
  /** The accessible list's entries. */
  dimensionsList: 'Dimensions',
  dimension: (name: string, value: string, units: UnitSystem, readOnly: boolean): string =>
    `${name} ${value} ${units === 'mm' ? 'mm' : 'in'}${readOnly ? ', measured' : ''}`,
  editTip: 'Double-click to edit · drag to move · right-click to reset',
  movedTip: 'Drag to move · right-click to reset',
  /** The section's own Z scale against the plan view's (Z : X), when they differ. */
  zScale: (ratio: number): string =>
    ratio >= 1 ? `Z ${trim(ratio, 1)}:1` : `Z 1:${trim(1 / ratio, 1)}`,
  zScaleHint:
    'The section has its own vertical scale, so every level fits the strip and a shallow pass stays readable: this is Z to X. Dimensions show true values.',
  dimensionMenu: 'Dimension',
  edit: 'Edit value',
  resetPosition: 'Reset position',
  resetReason: 'At its default position',
  resetOf: (name: string): string => `Reset position: ${name}`,
  summary: (operation: string, pass: string, count: number): string =>
    `Drawing of ${operation}, ${pass}: plan and section, ${count} dimension${count === 1 ? '' : 's'}.`,
  /** AC6: the engagement overlay (toolbar toggle, legend, its (i)). */
  engagement: 'Engagement',
  engagementLine: 'Cutting moves by measured engagement',
  engagementLimit: (deg: number): string => `Engagement · limit ${trim(deg, 0)}°`,
  engagementHint:
    'Each cutting move of the adaptive pass is coloured by the engagement angle measured along it, against the pass’s limit (the angle of its optimal load). Light: under half the limit, where the feed is raised to keep the chip. At limit: the steady cut. Over: a few degrees over in tight corners of the loop round the walls, where the feed is lowered. The share is of the cut length.',
  bands: { light: 'Light', under: 'Under', atLimit: 'At limit', over: 'Over' } satisfies Record<
    EngagementBand,
    string
  >,
  bandUpTo: (deg: number): string => `≤ ${trim(deg, 0)}°`,
  bandOver: (deg: number): string => `> ${trim(deg, 0)}°`,
  share: (pct: number): string => `${pct} %`,
  bandAlt: (name: string, range: string, pct: number): string =>
    `${name}, ${range}: ${pct} % of the cut`,
  /** PW16: the explain overlay (toolbar toggle, legend, its (i)). */
  explain: 'Explain',
  explainOverlay: 'Explain overlay',
  explainLine: 'Entries, feed direction and every stepover',
  explainHint:
    'Names where each kind of entry first goes into the material (helix, ramp, plunge, lead-in, lead-out) and counts them; arrows show the feed direction along the cuts; ticks mark every stepover across the rows at the deepest level.',
  entries: {
    helix: 'Helix',
    ramp: 'Ramp',
    plunge: 'Plunge',
    leadIn: 'Lead-in',
    leadOut: 'Lead-out',
  } satisfies Record<ExplainEntry, string>,
  entryCount: (name: string, n: number): string => `${name}: ${n}`,
  stepovers: (n: number): string => `${n} stepover${n === 1 ? '' : 's'}`,
  keys: 'Drag a dimension to move it, right-click it to put it back; double-click its value, or press Enter on it in the list, to edit it. F fits the drawing.',
}
