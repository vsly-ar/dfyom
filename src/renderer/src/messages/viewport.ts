// User-facing strings of the 3D viewport. Doc: docs/conventions/ui.md#internationalization
import type { MoveRole } from '../../../core/toolpath/model'
import type { HelpTip } from '../ui/info/help-tip'
import type { ViewPreset } from '../viewport/camera'
import type { RoleGroup } from '../viewport/toolpath-lines'
import type { RegionKind, RegionWord } from '../viewport/view-cube'

const WORDS: Record<RegionWord, string> = {
  top: 'top',
  bottom: 'bottom',
  front: 'front',
  back: 'back',
  left: 'left',
  right: 'right',
}
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

export const viewportMessages = {
  /** DF1190: what holding Ctrl does with the selected operation (beside the key's cap). */
  moveHint: { sized: 'Move · Resize', named: 'Move' },
  region: '3D viewport',
  toolbar: 'View',
  preset: {
    top: 'Top',
    front: 'Front',
    right: 'Right',
    iso: 'Isometric',
    bottom: 'Bottom',
    back: 'Back',
    left: 'Left',
  } satisfies Record<ViewPreset, string>,
  fit: 'Fit',
  /** DF335: the zoom buttons of every canvas (3D view, Shape Editor, Plan drawing). */
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  /** The Views menu (the view cube's keyboard and screen-reader equivalent, ui-view-cube.md). */
  views: 'Views',
  /**
   * DF229 HL7: the one short line under a viewport control's name in its tooltip (proposal § 2.1;
   * ≤ 60 characters, no full stop, checked by help-shell.test).
   */
  controlTips: {
    fit: 'Everything in view, from the same direction',
    zoomIn: 'Towards the centre · the wheel zooms to the pointer',
    zoomOut: 'Away from the centre · the wheel zooms to the pointer',
    views: 'Standard views and their keys',
    cube: 'Click to look from here · drag to orbit',
    /** EB4: the Design 3D view's Edges selection filter. */
    edges: 'Clicks select edges · Shift-click adds',
  },
  /** EB4: the Edges selection filter's toggle (Design). */
  edges: 'Select edges',
  setupView: 'Setup view',
  /** DF198 BH2: the Views menu's toggle of the bed's bolt holes (Plan and Run, with a pattern). */
  bedHoles: 'Bed holes',
  /** A view cube region: "Top", "Top front edge", "Top front right corner". */
  cubeRegion: (kind: RegionKind, words: readonly RegionWord[]): string =>
    capital(kind === 'face' ? WORDS[words[0]!] : `${words.map((w) => WORDS[w]).join(' ')} ${kind}`),
  /** Tooltip of the setup's up face, which carries the spindle glyph (Plan, Run). */
  setupRegion: (face: string): string => `Setup view · ${face} up to the spindle`,
  /** The current view at the end of the text summary, announced politely when it changes. */
  shownView: (name: string | null): string => `View: ${name ?? 'custom'}.`,
  pickCancel: 'Esc to cancel',
  /** Announced politely when pick mode ends without a pick (Escape, the pick toggle again). */
  pickCancelled: 'Pick cancelled.',
  /** DF122: added to the text summary while the plan scene shades a rest region. */
  restShaded: 'Shaded: what the roughing left for this operation.',
  /** DF135 C5 (cut-state.md#in-process-stock-display-c5). */
  inProcessStock: (n: number): string =>
    `In-process stock shown: the material left after ${n} already-cut ${n === 1 ? 'operation' : 'operations'}.`,
  /** DF1125, DF1126: which part the 3D view of Plan and Design draws. */
  partView: { label: 'Part in the 3D view', finished: 'Finished', inProcess: 'In process' },
  /** DF1125: the part at a step (proposal-part-at-step.md). */
  partStep: (n: number): string =>
    `In process: the part after ${n} ${n === 1 ? 'operation' : 'operations'}.`,
  /** Hardening DF227 SM4 (run-simulation.md#implementation-sm4). */
  simStock: 'Simulated stock shown as cut, instead of the part.',
  keys: 'Keys: 1 to 4 Top, Front, Right and Isometric view, Shift and 1 to 3 Bottom, Back and Left view, F fit, arrows orbit, Shift and arrows pan, plus and minus zoom.',
  /** Default text summary (the shell may pass a richer one, ui.md#accessibility). */
  summary: (p: { operations: number; status: 'done' | 'pending' | 'failed' | 'empty' }): string => {
    if (p.status === 'empty') return 'Nothing to show yet.'
    const part = `Part with ${p.operations} ${p.operations === 1 ? 'operation' : 'operations'}`
    if (p.status === 'pending') return `${part}, updating.`
    if (p.status === 'failed') return `${part}, evaluation failed: showing the last result.`
    return `${part}.`
  },
  /**
   * Hardening DF225 U1: the toolpath legend (four groups, each can be hidden) and the hover label
   * of a move (its exact role; an external file's moves only by kind).
   * Doc: docs/conventions/ui.md#toolpath-roles-df225-u1
   */
  toolpath: {
    legend: 'Toolpath moves',
    group: {
      cut: 'Cut',
      entry: 'Entry',
      leadLink: 'Lead and link',
      nonCutting: 'Non-cutting',
    } satisfies Record<RoleGroup, string>,
    /** DF229 HL7: a group's line under its name (≤ 60 characters, no full stop). */
    groupLine: {
      cut: 'Moves that cut as planned, and drilling',
      entry: 'Plunges and ramps into the material',
      leadLink: 'Onto and off the wall, links between passes',
      nonCutting: 'Approaches, retracts, traverses · in air, dashed',
    } satisfies Record<RoleGroup, string>,
    /** Click hides or shows a group (the line after the group's). */
    toggleLine: 'Click to hide or show',
    legendAbout: 'About the toolpath legend',
    legendTip: {
      what: 'The drawn toolpath’s moves in four groups; a click hides or shows a group.',
      why: 'Pointing at a move names it.',
      more: { article: '3d-view', anchor: 'toolpath-legend' },
    } satisfies HelpTip,
    role: {
      cut: 'Cut',
      plunge: 'Plunge',
      ramp: 'Ramp',
      leadIn: 'Lead-in',
      leadOut: 'Lead-out',
      link: 'Link',
      approach: 'Approach',
      retract: 'Retract',
      traverse: 'Traverse',
      drill: 'Drill',
    } satisfies Record<MoveRole, string>,
    /** An external file's moves have no role: their kind. */
    kind: { feed: 'Feed move', rapid: 'Rapid move', plunge: 'Plunge' },
    /** The hover label: the role (or kind) and its group. */
    hover: (name: string, group: string): string => `${name} · ${group.toLowerCase()}`,
  },
  pickPrompt: (field: string): string => `Pick a surface for ${field}`,
  /** An edge pick (the chamfer's Edge, edge-chamfers.md § UI): the edges are drawn, not the surfaces. */
  pickEdgePrompt: 'Pick an edge',
  /** Pick mode with no eligible surface facing the camera (design review R18). */
  pickNoneFacing: 'none face you: turn the view',
} as const
