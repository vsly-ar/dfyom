// User-facing strings of the Plan operation drawing (v0.7 PW9): view labels, the title block,
// dimension names, states and their (i) explanations. Labels on the sheet, sentences only under
// (i) (docs/conventions/ui.md#labels-not-sentences-df228).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw9, docs/conventions/ui.md#internationalization
import type { UnitSystem } from '../../../core/project/document'
import type { DimKey } from '../modes/plan/workbench/drawing/drawing-model'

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
  keys: 'Drag a dimension to move it, right-click it to put it back; double-click its value, or press Enter on it in the list, to edit it. F fits the drawing.',
}
