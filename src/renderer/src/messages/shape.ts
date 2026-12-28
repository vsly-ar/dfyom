// User-facing strings of the Shape UI (task U1): the navigator's Shapes group, the Shape Editor
// (item list, fields, segment list, flat view, handles) and the SVG import report. Terms from
// docs/glossary.md. Doc: docs/conventions/ui.md#shapes-v03, #internationalization
import type {
  OffsetDirection,
  RepeatKind,
  ShapeItemKind,
  ShapeOp,
} from '../../../core/design/shape.dto'
import type { UnitSystem } from '../../../core/project/document'
import type { HelpTip } from '../ui/info/help-tip'

const fmt = (n: number, digits: number): string => n.toFixed(digits)
const unitLabel = (units: UnitSystem): string => (units === 'mm' ? 'mm' : 'in')
const digitsOf = (units: UnitSystem): number => (units === 'mm' ? 2 : 3)
/** A length (mm) in project units: "12.50 mm", "0.492 in". */
export const lengthText = (mm: number, units: UnitSystem): string =>
  `${fmt(units === 'mm' ? mm : mm / 25.4, digitsOf(units))} ${unitLabel(units)}`
/** "259.5 × 187 × 40 mm": a block in project units. */
export function blankText(blank: readonly number[], units: UnitSystem): string {
  const f = (v: number) => (units === 'mm' ? `${+v.toFixed(2)}` : `${+(v / 25.4).toFixed(3)}`)
  return `${blank.map(f).join(' × ')}${units === 'mm' ? ' mm' : '"'}`
}
/** A stock's size by its shape: a round bar "Ø 50 × 100 mm" (DF1532), else its box. */
export function stockText(box: readonly number[], units: UnitSystem, shape?: unknown): string {
  return shape === 'roundBar' ? `Ø ${blankText([box[2]!, box[0]!], units)}` : blankText(box, units)
}
const num = (mm: number, units: UnitSystem): string =>
  fmt(units === 'mm' ? mm : mm / 25.4, digitsOf(units))
const short = (mm: number, units: UnitSystem): string =>
  String(+(units === 'mm' ? mm : mm / 25.4).toFixed(digitsOf(units)))

/** A size at a glance (row read-outs): 0.1 mm, 0.01 in. */
const rough = (mm: number, units: UnitSystem): string =>
  String(+(units === 'mm' ? mm : mm / 25.4).toFixed(units === 'mm' ? 1 : 2))

const KIND: Record<ShapeItemKind, string> = {
  rectangle: 'Rectangle',
  circle: 'Circle',
  obround: 'Obround',
  polygon: 'Polygon',
  path: 'Path',
  offset: 'Offset',
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** SVG element names in words (singular, plural); others as named, with an "s". */
const ELEMENTS: Readonly<Record<string, readonly [string, string]>> = {
  path: ['path', 'paths'],
  rect: ['rectangle', 'rectangles'],
  circle: ['circle', 'circles'],
  ellipse: ['ellipse', 'ellipses'],
  line: ['line', 'lines'],
  polyline: ['polyline', 'polylines'],
  polygon: ['polygon', 'polygons'],
  text: ['text', 'texts'],
  image: ['image', 'images'],
  use: ['reused element', 'reused elements'],
  clipPath: ['clip path', 'clip paths'],
  mask: ['mask', 'masks'],
  pattern: ['pattern', 'patterns'],
}
const elementCount = (kind: string, n: number): string => {
  const [one, many] = ELEMENTS[kind] ?? [kind, `${kind}s`]
  return plural(n, one, many)
}

export const shapeMessages = {
  kinds: KIND,
  /** The Shape Editor window (DF94, ui.md § Shape Editor window). */
  window: {
    resizeList: 'Resize shape list',
    resizeInspector: 'Resize inspector',
    /** The document title; main adds the app name and version. */
    title: (project: string | null) => (project === null ? 'Shapes' : `Shapes · ${project}`),
    toolbar: 'Shape Editor toolbar',
    edit: 'Edit',
    /** DF495: the toolbar's "Lid › Knob" (part › shape), read as "Part Lid, shape Knob". */
    crumbPart: 'Part',
    crumbShape: 'shape',
    list: 'Shapes',
    view: 'Shape view',
    noShape: 'No shape chosen',
    noShapeDescription: 'Choose a shape from the list, or add one.',
    /** DF481: Undo's step while a refused value shows ("Undo not applied value"). */
    refusedStep: 'not applied value',
    noPart: 'This part is gone',
    noPartDescription: 'Open a shape again from the project window.',
    noProject: 'No project',
  },
  navigator: {
    title: 'Shapes',
    listLabel: 'Shapes of the part',
    add: 'Add shape',
    addKind: (k: ShapeItemKind) => KIND[k],
    importSvg: 'Import drawing…',
    /** DF453: the empty list's title; its sentence is the title's (i) (`emptyInfo`). */
    emptyTitle: 'No shapes yet',
    emptyInfo: 'Draw one with Add shape, or import an SVG or DXF drawing.',
    /** DF453: the Shapes dialog's (i) beside its title (the dialog's description, DF308). */
    about: 'About shapes',
    usedBy: (n: number) => (n === 0 ? 'Not used' : `Used by ${n}`),
    /** A row's read-out (DF48): its kind ("Path", "3 items") and box size, "Path · 250 × 178". */
    readout: (kind: string, size: readonly [number, number] | undefined, units: UnitSystem) =>
      size === undefined ? kind : `${kind} · ${rough(size[0], units)} × ${rough(size[1], units)}`,
    items: (n: number) => plural(n, 'item'),
    openPath: 'Open path',
    /** DF320: a shape whose paths have no outline yet. */
    emptyPath: 'Empty path',
    failed: 'Does not resolve',
    removed: (name: string) => `Removed ${name}`,
    /** U3: the row menu's entry that makes a new shape offsetting this one. */
    offset: 'Offset…',
    offsetDescription: 'A new shape that grows or shrinks this one and follows its edits.',
    offsetOpen: 'An open path cannot be offset yet.',
    offsetFailed: 'This shape does not resolve: fix it first.',
    offsetEmpty: 'An empty path cannot be offset.',
    referenced: (names: readonly string[]) =>
      `Used by ${names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}`,
  },
  inspector: {
    summaryMeta: (items: number) => plural(items, 'item'),
    name: 'Name',
    items: 'Items',
    itemsLabel: 'Items in order',
    addItem: 'Add item',
    op: 'Combine',
    ops: { add: 'Add', subtract: 'Subtract', intersect: 'Intersect' } satisfies Record<
      ShapeOp,
      string
    >,
    removeItem: (label: string) => `Remove ${label}`,
    lastItem: 'A shape needs at least one item.',
    itemLabel: (kind: ShapeItemKind, n: number) => `${KIND[kind]} ${n}`,
    /** The row's short description: "Rectangle 40 × 20", "Circle Ø 20", "Path · 4 segments". */
    itemSummary: (
      item:
        | { kind: 'rectangle' | 'obround'; length: number; width: number }
        | { kind: 'circle'; diameter: number }
        | { kind: 'polygon'; sides: number; diameter: number }
        | { kind: 'path'; segments: number; closed: boolean }
        | { kind: 'offset'; distance: number; direction: OffsetDirection; source: string },
      units: UnitSystem,
    ): string => {
      switch (item.kind) {
        case 'rectangle':
        case 'obround':
          return `${KIND[item.kind]} ${short(item.length, units)} × ${short(item.width, units)}`
        case 'circle':
          return `Circle Ø ${short(item.diameter, units)}`
        case 'polygon':
          return `Polygon ${item.sides} sides Ø ${short(item.diameter, units)}`
        case 'path':
          return `${item.closed ? 'Path' : 'Open path'} · ${plural(item.segments, 'segment')}`
        case 'offset':
          return `Offset ${short(item.distance, units)} ${item.direction} · ${item.source}`
      }
    },
    fields: 'Item',
    /** FR8: the selected item's Repeat group (docs/modes/design-v0.3.md#repeat-and-mirror-fr8). */
    repeat: 'Repeat',
    repeatKinds: {
      none: 'None',
      linear: 'Linear',
      polar: 'Polar',
      mirror: 'Mirror',
    } satisfies Record<RepeatKind | 'none', string>,
    repeatCount: 'Count',
    stepX: 'Step X',
    stepY: 'Step Y',
    repeatCentreX: 'Repeat centre X',
    repeatCentreY: 'Repeat centre Y',
    repeatAngle: 'Angle between',
    /** The empty polar angle's placeholder: the copies share the full turn. */
    angleShared: (count: number | undefined) =>
      count === undefined || !(count > 0) ? '360° ÷ count' : `${+(360 / count).toFixed(3)}°`,
    lineX: 'Line through X',
    lineY: 'Line through Y',
    lineAngle: 'Line angle',
    /** The item row's repeat line: "⋯ Linear ×10  12, 0", "⋯ Polar ×24  15°", "⋯ Mirror 90°". */
    repeatSummary: (
      r:
        | { kind: 'linear'; count: number; step: readonly [number, number] }
        | { kind: 'polar'; count: number; angle: number }
        | { kind: 'mirror'; angle: number },
      units: UnitSystem,
    ): string => {
      const deg = (a: number) => `${+a.toFixed(3)}°`
      switch (r.kind) {
        case 'linear':
          return `⋯ Linear ×${r.count}  ${short(r.step[0], units)}, ${short(r.step[1], units)}`
        case 'polar':
          return `⋯ Polar ×${r.count}  ${deg(r.angle)}`
        case 'mirror':
          return `⋯ Mirror  ${deg(r.angle)}`
      }
    },
    centerX: 'Centre X',
    centerY: 'Centre Y',
    length: 'Length',
    width: 'Width',
    diameter: 'Diameter',
    cornerRadius: 'Corner radius',
    /** DF458: the corners' smoothing (rectangle, polygon). */
    cornerSmooth: 'Corner smoothing',
    /** DF458: the echo of a smoothing lowered to fit ("Smoothing 60 % → 35 % fits"). */
    smoothingFits: (requested: string, effective: string) =>
      `Smoothing ${requested} % → ${effective} % fits`,
    rotation: 'Rotation',
    sides: 'Sides',
    across: 'Diameter across',
    acrossCorners: 'Corners',
    acrossFlats: 'Flats',
    startX: 'Start X',
    startY: 'Start Y',
    closed: 'Closed',
    offsetSource: 'Source',
    distance: 'Distance',
    direction: 'Direction',
    outward: 'Outward',
    inward: 'Inward',
    startFillet: 'Fillet at start',
    noneZero: '0',
    /** SCQ13 (DF487): the fix of an arc radius below half the chord: its half circle. */
    useMinRadius: (source: string, units: UnitSystem) => `Use R ${source} ${unitLabel(units)}`,
    /** DF513: the fix of a fillet too large for its corner: the largest radius it takes. */
    useMaxRadius: (source: string, units: UnitSystem) => `Use R ${source} ${unitLabel(units)}`,
    summary: 'Shape',
    area: 'Area',
    size: 'Size',
    insideRadius: 'Smallest inside radius',
    sharp: 'Sharp corner',
    noInside: 'None',
    elements: 'Elements',
    pathLength: 'Length',
    loops: (pieces: number, holes: number) =>
      holes === 0
        ? plural(pieces, 'loop')
        : `${plural(pieces, 'loop')}, ${plural(holes, 'island')}`,
    areaText: (mm2: number, units: UnitSystem) =>
      units === 'mm' ? `${(mm2 / 100).toFixed(2)} cm²` : `${(mm2 / 25.4 ** 2).toFixed(3)} in²`,
    sizeText: (w: number, h: number, units: UnitSystem) =>
      `${num(w, units)} × ${num(h, units)} ${unitLabel(units)}`,
    /** RL10: the Summary's error title; `invalidHint` is its (i). */
    invalid: 'Does not resolve',
    invalidHint: 'This shape does not resolve: fix the value marked in red.',
    commandFailed: 'Edit not made',
    show: 'Show items',
    /**
     * DF229 HL6: the item fields' help tips (docs/conventions/info-tips.md#copy-rules), by field;
     * the Offset dialog shares `offsetSource`, `distance` and `direction`.
     */
    tips: {
      items: {
        what: 'Combined from the top down: Add joins, Subtract cuts away, Intersect keeps the overlap; the first item always adds.',
        more: { article: 'shapes', anchor: 'combining-items' },
      },
      center: {
        what: 'Where the item’s centre sits in the [[shapes#shape-frame|shape frame]]; the operation’s anchor places the whole shape.',
        more: { article: 'shapes', anchor: 'shape-frame' },
      },
      length: {
        what: 'Size along the item’s own x before rotation; an [[obround]] counts its round ends.',
        more: { article: 'shapes', anchor: 'kinds-of-items' },
      },
      width: {
        what: 'Size along the item’s own y before rotation; an [[obround]]’s width is the diameter of its ends.',
        more: { article: 'shapes', anchor: 'kinds-of-items' },
      },
      diameter: {
        what: 'Size of a circle; a polygon’s is measured across its corners or its flats.',
        more: { article: 'shapes', anchor: 'kinds-of-items' },
      },
      cornerRadius: {
        what: '[[fillet|Rounds]] every corner of the item; 0 keeps the corners sharp.',
        why: 'A pocket’s inside corners need at least the tool radius.',
        typical: '1.6 mm (1/8″ end mill) to 3.2 mm (1/4″)',
        more: { article: 'inside-corner-radius' },
      },
      rotation: {
        what: 'Turns the item counter-clockwise about its centre.',
        unset: '0°',
        more: { article: 'shapes', anchor: 'kinds-of-items' },
      },
      sides: {
        what: 'Number of equal sides of the regular polygon.',
        typical: '6 for a hex nut, 8 for an octagon; 3 to 64',
        more: { article: 'shapes', anchor: 'kinds-of-items' },
      },
      across: {
        what: 'Measures the polygon’s diameter across its corners or across its flats; a hex nut is sized across flats.',
        more: { article: 'shapes', anchor: 'kinds-of-items' },
      },
      start: {
        what: 'First point of the path in the shape frame; each segment runs on from the end of the one before.',
        more: { article: 'shapes', anchor: 'start-point-and-closed-paths' },
      },
      closed: {
        what: 'Joins the path’s end to its start, so it bounds an area a pocket can clear; an open path is cut on the line.',
        more: { article: 'shapes', anchor: 'start-point-and-closed-paths' },
      },
      startFillet: {
        what: '[[fillet|Fillet]] where the closing line meets the first segment.',
        unset: '0, a sharp corner',
        more: { article: 'shape-editor', anchor: 'fillets' },
      },
      offsetSource: {
        what: 'The shape this item offsets; the offset follows every edit of it.',
        more: { article: 'shapes', anchor: 'offset' },
      },
      distance: {
        what: 'How far the [[offset-curve|offset]] lies from the source’s outline.',
        typical: '0.1–0.3 mm for a fit clearance, 3–10 mm for a border',
        more: { article: 'shapes', anchor: 'offset' },
      },
      direction: {
        what: 'Outward grows the source, inward shrinks it; an inward offset wider than half the narrowest part leaves nothing.',
        more: { article: 'shapes', anchor: 'offset' },
      },
      repeat: {
        what: 'Copies of this item, joined, then combined once: Linear moves each copy by the step, Polar turns it about a centre, Mirror adds its image across a line.',
        typical: 'Box joint fingers, gear teeth, a symmetric plate',
        more: { article: 'shapes', anchor: 'repeat-and-mirror' },
      },
      repeatCount: {
        what: 'How many copies, the item itself included.',
        typical: '2 to 200',
        more: { article: 'shapes', anchor: 'repeat-and-mirror' },
      },
      repeatAngle: {
        what: 'Turn from one copy to the next, counter-clockwise; empty shares the full turn.',
        unset: '360° ÷ count',
        more: { article: 'shapes', anchor: 'repeat-and-mirror' },
      },
      lineAngle: {
        what: 'Direction of the mirror line from the x axis: 90° is vertical, 0° horizontal.',
        more: { article: 'shapes', anchor: 'repeat-and-mirror' },
      },
    } satisfies Record<string, HelpTip>,
  },
  segments: {
    title: 'Segments',
    label: (item: string) => `Segments of ${item}`,
    type: 'Type',
    x: 'End X',
    y: 'End Y',
    radius: 'Radius',
    direction: 'Direction',
    large: 'Large arc',
    fillet: 'Fillet',
    /** DF472, DF473: a segment entered by its size. */
    length: 'Length',
    angle: 'Angle',
    sweep: 'Sweep',
    arcLength: 'Arc length',
    /** The short labels in front of a segment's fields (DF320); the long ones name the fields. */
    short: {
      x: 'X',
      y: 'Y',
      radius: 'R',
      length: 'L',
      angle: 'A',
      turn: 'Δ',
      sweep: 'θ',
      c1: 'C1',
      c2: 'C2',
      /** DF514: an arc's Smoothing line. */
      smooth: 'Smooth',
    },
    /** DF456: a Curve's control points ("Segment 2 Control 1 X"). */
    control: (which: 'c1' | 'c2', axis: 'X' | 'Y') => `Control ${which === 'c1' ? 1 : 2} ${axis}`,
    /** DF456 (SCQ2): the row menu's smooth and corner point actions, at the row's end point. */
    makeSmooth: 'Make smooth',
    makeCorner: 'Make corner',
    /** DF458/DF479: smoothing (fillets, arcs), in % with its slider. */
    smoothing: 'Smoothing',
    smoothingOf: (field: string) => `${field} smoothing`,
    /** The middle radius a smoothed arc shrinks to (shape-curves.md § 2). */
    minRadius: (text: string) => `min R ${text}`,
    types: { line: 'Line', arc: 'Arc', tangentArc: 'Tangent arc', bezier: 'Curve' },
    cw: 'CW',
    ccw: 'CCW',
    add: 'Add segment',
    /** DF474: what each Add segment entry adds (its tooltip). */
    addDescriptions: {
      line: 'A straight segment to a new point',
      arc: 'A curve of a set radius to a new point',
      tangentArc: 'Curves on from the segment before, without a kink',
      bezier: 'A free curve to a new point, shaped by two control points',
    },
    needsBefore: 'Needs a segment before it',
    /** DF472: a row's size entry toggle (pressed: Length and Angle instead of End X and Y). */
    bySize: (k: number) => `Segment ${k} by size`,
    /** DF472: the angle's reference toggle (pressed: turned from the previous segment). */
    angleRelative: 'Angle from the previous segment',
    sweepRange: 'More than 0° and less than 360°',
    positive: 'Must be greater than 0',
    /** DF475: the fillet popover of a row's end point (or the start). */
    filletOf: (row: string) => `Fillet of ${row}`,
    /** The path's first row (DF320): its start point; never removed. */
    start: 'Start',
    startRow: 'Start point',
    remove: (k: number) => `Remove segment ${k}`,
    removed: (k: number) => `Removed segment ${k}`,
    actions: (k: number) => `Actions for segment ${k}`,
    /** DF518: the Start row's menu (Make smooth / Make corner at a closed path's start). */
    startActions: 'Actions for the start point',
    moveUp: (k: number) => `Move segment ${k} up`,
    moveDown: (k: number) => `Move segment ${k} down`,
    row: (k: number) => `Segment ${k}`,
    cell: (k: number, field: string) => `Segment ${k} ${field}`,
    /** A row's fillet toggle (DF320): reveals the fillet at the row's end point, or removes it. */
    addFillet: (row: string) => `Fillet at the end of ${row}`,
    removeFillet: (row: string) => `Remove the fillet of ${row}`,
    removeStartFillet: 'Remove the fillet at start',
    keys: 'Alt+Up or Down moves a segment, Delete removes it; Shift+F10 opens its actions.',
    /** DF229 HL6: the columns' help tips (an (i) in each header; a cell's description). */
    tips: {
      type: {
        what: 'Line runs straight; Arc takes a radius; [[tangent-arc|Tangent arc]] curves on from the segment before without a kink.',
        more: { article: 'shape-editor', anchor: 'segments' },
      },
      end: {
        what: 'Where the segment ends, in the [[shapes#shape-frame|shape frame]]; the next segment starts there.',
        more: { article: 'shape-editor', anchor: 'segments' },
      },
      radius: {
        what: 'How tightly the arc curves; at least half the distance between its two ends.',
        more: { article: 'shape-editor', anchor: 'segments' },
      },
      direction: {
        what: 'Which way the arc turns from its start to its end: clockwise (CW) or counter-clockwise (CCW).',
        more: { article: 'shape-editor', anchor: 'segments' },
      },
      large: {
        what: 'Takes the longer of the two arcs with this radius and these ends.',
        more: { article: 'shape-editor', anchor: 'segments' },
      },
      control: {
        what: 'A control point of the curve: the curve leaves its end point towards it; farther pulls harder.',
        more: { article: 'shape-editor', anchor: 'curves' },
      },
      smoothing: {
        what: 'Eases the curve in and out of the straight instead of meeting it with a kink.',
        unset: '0 %, a plain round corner',
        more: { article: 'shape-editor', anchor: 'smoothing' },
      },
      fillet: {
        what: '[[fillet|Rounds]] the corner at the segment’s end point into the next segment.',
        unset: '0, a sharp corner',
        more: { article: 'shape-editor', anchor: 'fillets' },
      },
      length: {
        what: 'How long the line is; its end point moves along its angle, later points stay.',
        more: { article: 'shape-editor', anchor: 'by-size' },
      },
      angle: {
        what: 'The line’s direction, counter-clockwise from +X.',
        more: { article: 'shape-editor', anchor: 'by-size' },
      },
      turn: {
        what: 'The line’s direction, turned counter-clockwise from where the segment before ends.',
        more: { article: 'shape-editor', anchor: 'by-size' },
      },
      sweep: {
        what: 'How far the arc turns round its centre, from its start; over 180° is the large arc.',
        more: { article: 'shape-editor', anchor: 'by-size' },
      },
      arcLength: {
        what: 'The length along the arc; changes its sweep at the same radius.',
        more: { article: 'shape-editor', anchor: 'by-size' },
      },
    } satisfies Record<string, HelpTip>,
  },
  view: {
    region: 'Shape Editor',
    chipFrame: 'Shape frame',
    chip: (face: string | null) => (face === null ? 'Shape · Shape frame' : `Shape · ${face}`),
    summary: (o: {
      name: string
      loops: number
      elements: number
      face: string | null
      item: string | null
    }) =>
      `${o.name}: ${plural(o.loops, 'loop')}, ${plural(o.elements, 'element')}, ${
        o.face === null ? 'in its own frame' : `flat on ${o.face}`
      }.${o.item === null ? '' : ` Selected: ${o.item}.`}`,
    // RL10: the flat view's status lines are short
    noOutline: 'No outline yet',
    invalid: 'Invalid · last valid outline shown',
    /** A path with more than 20 segments shows the handles of the selected segment only (L3-7). */
    pickSegment: 'Click a segment or a segment row for its handles',
    showItems: 'Show items',
    dimensions: 'Dimensions',
    /** DF469: the overlay's summary for screen readers ("Width 40.00 mm, height 20.00 mm."). */
    dimensionsSummary: (w: number, h: number, units: UnitSystem) =>
      `Width ${lengthText(w, units)}, height ${lengthText(h, units)}.`,
    fit: 'Fit',
    /** DF491: the scale bar's label, a 1-2-5 length in the project unit ("10 mm", "0.5 in"). */
    scaleBar: (value: number, units: UnitSystem) => `${value} ${unitLabel(units)}`,
    close: 'Back to the part',
    keys: 'Tab moves between handles; arrows move the focused handle by 1 mm (Alt 0.1 mm, Shift 10 mm); Delete removes the selected segment or item; while dragging, Shift steps 15°, Alt places freely and Ctrl or Cmd keeps an arc’s radius; Escape cancels a drag or leaves the editor.',
    locked: 'Remove the formula to drag.',
    handle: {
      centre: 'Centre',
      start: 'Start point',
      end: (k: number) => `Segment ${k} end point`,
      radius: (k: number) => `Segment ${k} radius`,
      control: (k: number, which: 'c1' | 'c2') =>
        `Segment ${k} control point ${which === 'c1' ? 1 : 2}`,
      size: {
        length: 'Length',
        width: 'Width',
        diameter: 'Diameter',
        cornerRadius: 'Corner radius',
      },
      fillet: 'Fillet radius',
      /** FR8: the handle on a repeat's second copy (linear step, polar angle) or the mirror point. */
      repeat: { linear: 'Repeat step', polar: 'Repeat angle', mirror: 'Mirror line point' },
      /** DF506: the ghost handle on a sharp corner of the selected segment. */
      addFillet: 'Add fillet',
    },
    handleName: (name: string, value: string) => `${name}, ${value}`,
    /** DF494: a hovered handle's keys, under its value in the chip (the key, then what it does). */
    handleKeys: {
      angle: '15°',
      free: 'No snap',
      keepRadius: 'Keep R',
      breakJoin: 'Corner',
      remove: 'Remove',
    },
    /** DF494: the key caps of the hints ("⇧" on macOS, "Shift" elsewhere). */
    keyCaps: (mac: boolean) =>
      mac
        ? { angle: '⇧', free: '⌥', keepRadius: '⌘', breakJoin: '⌘', remove: '⌫' }
        : { angle: 'Shift', free: 'Alt', keepRadius: 'Ctrl', breakJoin: 'Ctrl', remove: 'Del' },
    /** DF498: the Draw (pen) tool. */
    pen: {
      tool: 'Draw',
      line: 'Click a corner, drag a curve',
      /** The pen's value chip: the new segment's length and angle. */
      chip: (length: number, angle: number, units: UnitSystem) =>
        `L ${lengthText(length, units)}  A ${angle.toFixed(1)}°`,
      closeChip: 'Close',
      /** DF505: the chip on the last point while it has a control (a click drops it). */
      cornerChip: 'Corner',
      prompt: 'Click the first point',
      next: 'Click a corner, drag a curve · Enter ends · first point closes',
      nextSmooth: 'Click a corner, drag a curve · last point: corner · first point closes',
      catcher: 'Drawing area',
    },
    /** DF494: the Snap toggle's tooltip line. */
    snapLine: (mac: boolean) => `${mac ? '⌥' : 'Alt'} while dragging places freely`,
    point: (x: number, y: number, units: UnitSystem) => `X ${num(x, units)}, Y ${num(y, units)}`,
    chipPoint: (x: number, y: number, units: UnitSystem, arcRadius?: number) =>
      `X ${num(x, units)}  Y ${num(y, units)}${
        arcRadius === undefined ? '' : `  R ${lengthText(arcRadius, units)}`
      }`,
    chipLength: (
      field: 'length' | 'width' | 'diameter' | 'cornerRadius' | 'radius',
      mm: number,
      units: UnitSystem,
    ) => {
      const prefix = { length: 'L', width: 'W', diameter: 'Ø', cornerRadius: 'R', radius: 'R' }[
        field
      ]
      return `${prefix} ${lengthText(mm, units)}`
    },
    /** FR8: a polar repeat's handle chip. */
    chipAngle: (deg: number) => `∠ ${+deg.toFixed(1)}°`,
  },
  /** DF229 HL6: the operation inspector's Shape picker (ShapePicker). */
  picker: {
    tips: {
      shape: {
        what: 'The outline the operation cuts: an inline rectangle or circle, or a named shape of the part placed on the face.',
        more: { article: 'shapes', anchor: 'placing-a-shape' },
      },
    } satisfies Record<string, HelpTip>,
  },
  /** DF229 HL6 (HLQ3 (a)): a control tooltip's one short line under its name; no full stop. */
  controlTips: {
    placeAsDrawn: 'At its own coordinates on this face',
    placeAsDrawnOriented: 'Only unrotated, unmirrored, at scale 1',
    placeAsDrawnAlready: 'Already where it was drawn',
  },
  /** "Offset…" (U3, docs/modes/design-llm-first.md#offset-item): a shape row's or "Add item". */
  offset: {
    title: (source: string) => `Offset ${source}`,
    titleItem: (shape: string) => `Add offset item to ${shape}`,
    description: 'A new shape at this distance from the source; it follows the source’s edits.',
    descriptionItem: 'The item offsets another shape and follows its edits.',
    source: 'Source',
    distance: 'Distance',
    direction: 'Direction',
    outward: 'Outward',
    inward: 'Inward',
    create: 'Create offset',
    add: 'Add item',
    cancel: 'Cancel',
    refused: 'The offset was not made',
    noSources: 'No other closed shape to offset.',
    /** The new shape's name: "Outline offset". */
    name: (source: string) => `${source} offset`,
    /** "Add item"'s entry. */
    addEntry: 'Offset…',
    addEntryDescription: 'Offset another shape of the part; it follows that shape’s edits.',
  },
  importReport: {
    optionsTitle: 'Import SVG',
    /** IM2: the options step of a DXF file. */
    optionsTitleDxf: 'Import DXF',
    optionsDescriptionDxf:
      'Layers become shapes with holes; faceted curves are refitted with arcs within 0.01 mm.',
    /** DF516: the (i) beside the options title, the description behind it. */
    optionsAbout: 'About these options',
    fitPolylines: 'Fit arcs to dense polylines',
    /** DF457: an SVG's Béziers stored as curves. */
    keepCurves: 'Keep curves',
    optionsDescription:
      'Closed loops become shapes with holes; curves are fitted with arcs within 0.01 mm.',
    refused: 'The file could not be imported',
    unit: 'Unit when the file has none',
    units: {
      mm: 'mm',
      in: 'inch',
      px96: 'px at 96 dpi',
      px72: 'px at 72 dpi',
    },
    split: 'Shapes',
    splits: {
      file: 'One per file',
      element: 'One per top-level element',
      layer: 'One per layer',
      loop: 'One per loop',
    },
    /** IM2: what a DXF's polyline fit did. */
    polylines: 'Polylines refitted',
    polylinesValue: (segs: number, els: number, dev: number) =>
      segs === 0 ? '0' : `${segs} segments → ${els} elements, ≤ ${dev.toFixed(3)} mm`,
    import: 'Import',
    cancel: 'Cancel',
    /** The shape inspector's button that reopens the last report (task U2). */
    reopen: 'Import report',
    title: (shapes: readonly string[]) =>
      shapes.length === 1 ? `Imported ${shapes[0]}` : `Imported ${shapes.length} shapes`,
    size: (w: number, h: number, units: UnitSystem) =>
      `${num(w, units)} × ${num(h, units)} ${unitLabel(units)}`,
    fromFile: 'from the file’s width and height',
    assumed: (unit: string) =>
      unit === 'px96'
        ? 'Unitless: 96 px per inch assumed'
        : unit === 'px72'
          ? 'Unitless: 72 px per inch assumed'
          : `Unitless: 1 unit = 1 ${unit === 'in' ? 'inch' : unit} assumed`,
    created: (shapes: number, loops: number, open: number) =>
      [
        plural(shapes, 'shape'),
        plural(loops, 'loop'),
        ...(open > 0 ? [plural(open, 'open path')] : []),
      ].join(', '),
    facts: 'What was imported',
    imported: 'Elements imported',
    skipped: 'Elements skipped',
    fitted: 'Curves fitted with arcs',
    kept: 'Curves kept',
    fittedValue: (n: number, dev: number) => (n === 0 ? '0' : `${n}, ≤ ${dev.toFixed(3)} mm`),
    cusps: 'Corners kept at cusps',
    micro: 'Micro corners merged',
    repaired: 'Loops repaired',
    dropped: 'Loops dropped',
    gaps: 'Gaps closed',
    elements: 'Lines and arcs',
    elementsValue: (lines: number, arcs: number) => `${lines} lines, ${arcs} arcs`,
    /** SVG element counts in words: "2 paths, 1 rectangle" (DF48: "2 path" until then). */
    byKind: (counts: Readonly<Record<string, number>>) => {
      const e = Object.entries(counts).filter(([, n]) => n > 0)
      return e.length === 0 ? '0' : e.map(([k, n]) => elementCount(k, n)).join(', ')
    },
    total: (counts: Readonly<Record<string, number>>) =>
      Object.values(counts).reduce((s, n) => s + n, 0),
    changed: 'Changed the drawing',
    preview: 'Preview of the imported outline',
    /** IM3: a DXF's layers with the operations they suggest (import.md § Layer mapping). */
    layers: 'Operations from layers',
    layerColumns: { layer: 'Layer', role: 'Operation', depth: 'Depth' },
    roles: {
      outline: 'Profile outside, through',
      opening: 'Profile inside, through',
      pocket: 'Pocket',
      step: 'Profile outside, blind',
      groove: 'Line',
      drill: 'Drilling',
      info: 'Not cut (information)',
      ignore: 'Not cut',
    } as Readonly<Record<string, string>>,
    fromName: 'from the layer name',
    thickness: (mm: number) => `part ${mm} mm thick`,
    unchecked: {
      outside: 'Outside the outline',
      info: 'Information layer',
      noDepth: 'Needs a depth',
      hidden: 'Off in the file',
      face: 'Cut from the top',
    } as Readonly<Record<string, string>>,
    /** IM4: placement and parts of a DXF (import.md § Placement and faces). */
    face: 'Face',
    faces: { 'stock.top': 'Top', 'stock.bottom': 'Bottom' },
    seenFrom: 'Drawn as seen from',
    seenFroms: { top: 'The top (through the part)', bottom: 'The bottom' },
    place: 'Placement',
    places: {
      center: 'Outline centred on the stock',
      origin: 'Drawing origin at the face centre',
      corner: 'Drawing origin at the lower-left corner',
    },
    parts: 'Parts',
    partsChoices: {
      auto: 'Automatic',
      one: 'One part, as drawn',
      layer: 'One part per layer',
      outline: 'One part per outline',
    },
    partsHint: (choice: 'layer' | 'outline') =>
      `The drawing has several outlines; importing with “${choice === 'layer' ? 'One part per layer' : 'One part per outline'}” makes each a part with its own stock.`,
    newParts: (names: readonly string[]) =>
      `New ${names.length === 1 ? 'part' : 'parts'} with their own stock: ${names.join(', ')}.`,
    partOf: (part: string) => `in ${part}`,
    depthOf: (layer: string) => `Depth of ${layer}`,
    addOperations: 'Add operations',
    needsDepth: 'Set a depth for every checked row that needs one.',
    added: (n: number) => `Added ${plural(n, 'operation')}, in the import's undo step.`,
    addFailed: 'Some operations could not be added',
    /** The primary: with several shapes it names the one it opens (DF48). */
    edit: (shapes: readonly string[]) =>
      shapes.length > 1 && shapes[0] !== undefined ? `Edit ${shapes[0]}` : 'Edit shape',
    close: 'Close',
    /** DF48: the options step names the file it imports. */
    file: 'File',
  },
  /** IM5: the navigator's "Imports" group and "Update from file" (import.md § Change detection). */
  imports: {
    title: 'Imports',
    states: {
      current: 'Up to date',
      changed: 'Changed',
      missing: 'Missing',
      unknown: 'Not checked',
    } as Readonly<Record<string, string>>,
    /** The row's tooltip: the path, with the state when no chip says it (DF595). */
    stateTip: (state: string, path: string) =>
      state === 'missing'
        ? `${path} is not there any more`
        : state === 'current'
          ? `Up to date · ${path}`
          : state === 'unknown'
            ? `Not checked · ${path}`
            : `${path}`,
    linked: (shapes: number, references: number) =>
      [
        ...(shapes > 0 ? [plural(shapes, 'shape')] : []),
        ...(references > 0 ? [plural(references, 'reference model')] : []),
      ].join(', '),
    update: 'Update…',
    actionsOf: (file: string) => `Actions for ${file}`,
    locate: 'Locate…',
    forget: 'Forget',
    forgotten: (file: string) => `${file} unlinked · shapes kept`,
    dialogTitle: (file: string) => `Update from ${file}`,
    dialogDescription:
      'The changes the file brings. Shapes keep their ids, so every operation using them follows.',
    /** DF1611: a reference model is only compared with, nothing is linked to it. */
    modelDialogDescription:
      'The changes the file brings. Operations using a shape of the file follow it; those made from a reference model keep their size and place.',
    keepLabel: 'Operations made from the model',
    keep: 'Operations made from the model do not follow',
    keepHint:
      'Operations recreated from a model are ordinary operations. "Update and recreate…" reads the new model and offers the changed ones as a replacement; "Update" leaves them, and the part then warns where it differs from the model.',
    applyAndRecreate: 'Update and recreate…',
    columns: { shape: 'Shape', change: 'Change', size: 'Size' },
    changes: {
      same: 'Unchanged',
      changed: 'Changed',
      gone: 'Not in the file any more (kept)',
      added: 'New in the file',
    } as Readonly<Record<string, string>>,
    sizeChange: (
      before: readonly [number, number] | undefined,
      after: readonly [number, number] | undefined,
      units: UnitSystem,
    ) =>
      before === undefined || after === undefined
        ? ''
        : before[0] === after[0] && before[1] === after[1]
          ? `${num(after[0], units)} × ${num(after[1], units)} ${unitLabel(units)}`
          : `${num(before[0], units)} × ${num(before[1], units)} → ${num(after[0], units)} × ${num(after[1], units)} ${unitLabel(units)}`,
    references: (n: number) => `${plural(n, 'reference model')} re-read, placement kept`,
    /** FR8: the file's items replace the stored ones and their repeats. */
    repeatsLost: (n: number) => `${plural(n, 'repeat')} lost`,
    nothing: 'Same as the file',
    apply: 'Update',
    cancel: 'Cancel',
    failed: 'File not read',
    gone: 'not in the file any more',
  },
}
