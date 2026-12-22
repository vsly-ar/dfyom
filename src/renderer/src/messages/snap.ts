// User-facing strings of snapping and the measure tool (task U3), shared by the Shape Editor's flat
// view and the 3D viewport. Doc: docs/conventions/ui.md#snap-and-measure, #internationalization
import type { CoordinateFrameKind } from '../../../core/geometry/coordinates'
import type { UnitSystem } from '../../../core/project/document'
import type { SnapKind } from '../viewport/snap'
import { lengthText } from './shape'

/**
 * A coordinate as the DRO shows it (3 decimals in mm, 4 in inch, no negative zero); `minus` is the
 * sign shown (the typographic − on screen, the ASCII - in copied text, which fields and gCode read).
 */
function coordinate(mm: number, units: UnitSystem, minus: string): string {
  const s = (units === 'inch' ? mm / 25.4 : mm).toFixed(units === 'inch' ? 4 : 3)
  if (/^-0\.0+$/.test(s)) return s.slice(1)
  return s.startsWith('-') ? `${minus}${s.slice(1)}` : s
}

/** "X 12.500 Y −3.000 Z 0.000": the axes named, in the project units. */
function coordinates(
  at: readonly number[],
  units: UnitSystem,
  axes: readonly string[],
  minus: string,
): string {
  return axes.map((a, i) => `${a.toUpperCase()} ${coordinate(at[i] ?? 0, units, minus)}`).join(' ')
}

export const snapMessages = {
  /** The label chip beside the snap glyph. */
  target: {
    end: 'End point',
    corner: 'Stock corner',
    centre: 'Centre',
    midpoint: 'Midpoint',
    edge: 'Stock edge',
    reference: 'Reference',
    grid: 'Grid point',
  } satisfies Record<SnapKind, string>,
  /** In the 3D viewport, a corner or end can be any mesh vertex, not only the stock's. */
  vertex: 'Vertex',
  /** Hardening DF552: in the 3D viewport, the centre of a round edge (a hole's rim). */
  circleCentre: 'Circle centre',
  /** Hardening DF1188: where an arc meets its centre's axes. */
  quadrant: 'Quadrant',
  toggle: 'Snap',
  toggleHint: 'Hold Alt while dragging to place freely.',
  sectionDepth: 'Section depth',
  sectionHint: 'Depth of the reference section below the face.',
  measure: {
    tool: 'Measure',
    // RL10: the measure banner is a short status, no sentences
    prompt: 'Click two points to measure · Esc ends',
    second: 'Click the second point',
    /** The 3D viewport's second-point prompt (DF20: Shift locks the line to an axis). */
    secondAxis: 'Click the second point · Shift locks an axis',
    along: (axis: 'x' | 'y' | 'z') => `Along ${axis.toUpperCase()} · click the second point`,
    /** Two points set: the next click or Esc clears them (DF21). */
    clear: 'Click or press Esc to clear',
    distance: (mm: number, units: UnitSystem) => `Distance ${lengthText(mm, units)}`,
    chip: (mm: number, units: UnitSystem) => lengthText(mm, units),
    /** Tooltip of the chip: the components along the frame's axes ("ΔX 12.00 mm, ΔY 5.00 mm"). */
    deltas: (parts: readonly (readonly [string, number])[], units: UnitSystem) =>
      parts.map(([axis, mm]) => `Δ${axis.toUpperCase()} ${lengthText(mm, units)}`).join(', '),
    summary: (mm: number, parts: readonly (readonly [string, number])[], units: UnitSystem) =>
      `Distance ${lengthText(mm, units)} (${snapMessages.measure.deltas(parts, units)}).`,
  },
  /** Hardening DF616–DF618: the coordinate tool (docs/conventions/ui.md#coordinates-df616df619). */
  coordinates: {
    tool: 'Coordinates',
    /** The toolbar button's tip line. */
    line: 'X Y Z of a point · a click pins it, a click on a pin copies it',
    /** The Shape Editor's button tip (2D: X Y in the shape frame). */
    line2d: 'X Y of a point in the shape frame · a click pins it, a click on a pin copies it',
    /** The Shape Editor's frame: the shape's own, as its End X / End Y fields. */
    shapeFrame: 'Shape',
    // RL10: a short status, no sentences
    prompt: 'Click to pin a point · Esc ends',
    pins: (n: number) => (n === 1 ? '1 pin' : `${n} pins`),
    clear: 'Clear pins',
    /** The frame a reading is in: Design's part frame, the setup's work coordinates (G54). */
    frame: { part: 'Part', work: 'Work' } satisfies Record<CoordinateFrameKind, string>,
    machine: 'Machine',
    units: { mm: 'mm', inch: 'in' } satisfies Record<UnitSystem, string>,
    /** A reading on screen: "X 12.500 Y −3.000 Z 0.000" (2D: X Y). */
    values: (at: readonly number[], units: UnitSystem, axes: readonly string[] = ['x', 'y', 'z']) =>
      coordinates(at, units, axes, '\u2212'),
    /** The text a click on a pin copies: "X 12.500 Y -3.000 Z 0.000" (ASCII minus). */
    copy: (at: readonly number[], units: UnitSystem, axes: readonly string[] = ['x', 'y', 'z']) =>
      coordinates(at, units, axes, '-'),
    /** A pin's accessible name. */
    pinName: (frame: string, text: string) => `Pin, ${frame} ${text}, copy`,
    copied: (text: string) => `Copied ${text}`,
    copyFailed: 'Could not copy',
    removed: 'Pin removed',
    cleared: 'Pins cleared',
  },
} as const
