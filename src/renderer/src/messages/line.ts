// User-facing strings of the Line inspector (engraved-patterns.md E1, E2). Terms from docs/glossary.md
// (line, V-groove). Doc: docs/modes/engraved-patterns.md#ui
import type { HelpTip } from '../ui/info/help-tip'
import { DESIGN_ARTICLES } from './design-help'

const at = (anchor: string) => ({ ...DESIGN_ARTICLES.line, anchor })

export const lineMessages = {
  groups: { paths: 'Paths', depth: 'Depth' },
  /** DF1198: engraved with any Line tool, or cut as a slot (§ Line for cutting). */
  machining: 'Machining',
  machinings: { engrave: 'Engrave', cut: 'Cut' },
  /** DF1198 LC4: tabs of a cut through along closed paths; also the loose-piece finding's fix. */
  addTabs: 'Add tabs',
  removeTabs: 'Remove tabs',
  slotReadout: (width: string) => `Slot ${width}`,
  /** DF147 SL2: the geometry mode and the inline fields (engraved-patterns.md § Simple Line). */
  geometry: 'Geometry',
  geometryModes: { straight: 'Straight', arc: 'Arc', shape: 'Shape' },
  startU: 'Start u',
  startV: 'Start v',
  endU: 'End u',
  endV: 'End v',
  throughU: 'Through u',
  throughV: 'Through v',
  lengthReadout: (length: string) => `Length ${length}`,
  arcReadout: (radius: string, sweep: string) => `Radius ${radius}, sweep ${sweep}°`,
  convert: 'Convert to shape',
  converted: (name: string) => `Converted to ${name}`,
  parallel: 'Parallel to',
  edges: { front: 'Front edge', back: 'Back edge', left: 'Left edge', right: 'Right edge' },
  distance: 'Distance from edge',
  /** DF156: what the distance measures to, once a one-sided chamfer names the side that stays. */
  distanceTo: 'Distance to',
  distanceTos: { wall: 'Part wall', centreline: 'Centreline' },
  wallNote: (slot: string) =>
    `Places the line so the part’s wall is this far from the edge; the ${slot} slot lies on the offcut side.`,
  /** One path's shape: "Path 1". */
  path: (n: number) => `Path ${n}`,
  pathU: 'Position u',
  pathV: 'Position v',
  depthMode: 'Depth',
  modes: {
    constant: 'Constant',
    ramp: 'Start → end',
    levels: 'From SVG levels',
    through: 'Through',
  },
  depth: 'Depth',
  start: 'At start',
  end: 'At end',
  max: 'Deepest',
  min: 'Shallowest',
  blend: 'Blend',
  /** A shape the part no longer has (its name, never its id). */
  shapeMissing: 'Missing shape',
  /** DF147 SL1: the Path picker's Shape Editor entries and the button under it. */
  editor: 'Shape Editor',
  newShape: 'New shape…',
  editShapeEntry: 'Edit shape…',
  editInEditor: 'Edit in Shape Editor',
  /** The depth legend under the levels' fields (engraved-patterns.md § Depth legend). */
  legend: {
    ticks: (deepest: string, shallowest: string, used: readonly string[]) =>
      `Depth legend: dark is deep, ${deepest}; light is shallow, ${shallowest}. ${used.length === 1 ? 'Depth' : 'Depths'} in use: ${used.join(', ')}.`,
    continuous: (deepest: string, shallowest: string, from: string, to: string) =>
      `Depth legend: dark is deep, ${deepest}; light is shallow, ${shallowest}. The depth fades from ${from} to ${to}.`,
  },
  /** DF229 HL6: the Line inspector's help tips, by field. */
  tips: {
    machining: {
      what: 'Engrave a groove, by default with a [[v-angle|V-bit]], or cut a slot as wide as its flat end mill.',
      why: 'A slot of a stated width is a Profile, On line.',
      more: at('engrave-or-cut'),
    },
    cutDepthMode: {
      what: 'How deep the slot runs: one depth, a ramp from start to end or through.',
      more: at('depth-modes'),
    },
    geometry: {
      what: 'A straight line, an arc through three points, or a named [[shapes|shape]] to follow.',
      more: at('geometry'),
    },
    point: {
      what: 'A point on the face, from its front-left corner; it may be a formula.',
      more: at('geometry'),
    },
    arcThrough: {
      what: 'A point the arc passes through, between its start and its end.',
      more: at('geometry'),
    },
    parallel: {
      what: 'The face edge a straight line across the whole face runs parallel to.',
      more: at('parallel-to-an-edge'),
    },
    distanceTo: {
      what: 'Whether the distance reaches the part’s wall or the line’s centre.',
      more: at('parallel-to-an-edge'),
    },
    distance: {
      what: 'Places a straight line across the whole face, this far from the edge.',
      more: at('parallel-to-an-edge'),
    },
    path: {
      what: 'The named shape this path follows; every loop and open path of it is a line.',
      more: at('geometry'),
    },
    pathPosition: {
      what: 'The shape’s centre on the face, from its front-left corner.',
      more: at('geometry'),
    },
    depthMode: {
      what: 'How deep the groove runs: one depth, a ramp from start to end, SVG levels or through.',
      more: at('depth-modes'),
    },
    through: {
      what: 'Cuts through with a flat end mill: a slot as wide as the tool.',
      why: 'Hold both sides of the line: they come apart on the last pass.',
      more: at('through'),
    },
    depth: {
      what: 'How far the groove goes below On; a 90° [[v-angle|V-bit]] cuts it twice as wide.',
      typical: '0.5–2 mm with a 60° or 90° V-bit',
      more: at('depth-modes'),
    },
    start: {
      what: 'Depth at each line’s start; it changes evenly to the depth at its end.',
      typical: '0.5–2 mm',
      more: at('depth-modes'),
    },
    end: {
      what: 'Depth at each line’s end.',
      typical: '0–2 mm',
      more: at('depth-modes'),
    },
    max: {
      what: 'Depth of black (level 1) in the SVG, and of paths without levels.',
      typical: '1–3 mm',
      more: at('depth-modes'),
    },
    min: {
      what: 'Depth of white (level 0) in the SVG.',
      typical: '0.2–0.5 mm',
      more: at('depth-modes'),
    },
    blend: {
      what: 'Length over which the depth changes where two joined lines step in level.',
      more: at('depth-modes'),
    },
  } satisfies Record<string, HelpTip>,
}
