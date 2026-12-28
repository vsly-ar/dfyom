// User-facing strings of the reference model UI (task R3; the Reference panel, dogfood DF2–DF8).
// Terms from docs/glossary.md.
// Doc: docs/modes/reference-model.md#display, docs/conventions/ui.md#reference-panel-hardening-df2df8,
// docs/conventions/ui.md#internationalization
import type { FitAxis, FitZ, ReferenceWarning, SourceUnit } from '../../../core/design/reference'
import type { FaceRefusal } from '../../../core/design/reference-find'
import type { HelpTip } from '../ui/info/help-tip'

const count = (n: number) => n.toLocaleString('en-US').replaceAll(',', ' ')

export const referenceMessages = {
  title: 'Reference',
  listLabel: 'References',
  import: 'Import reference…',
  /** v0.6 IM9: STL or STEP (a STEP opens the model dialog). */
  importStl: 'Import model…',
  importing: 'Importing…',
  /** RL10: the empty panel's label; `emptyHint` is its (i). */
  empty: 'No reference',
  emptyHint:
    'Import an STL or STEP model to show it on the stock as a ghost. It never changes the part.',
  importFailed: 'Import failed',
  show: 'Show reference',
  replace: 'Replace model…',
  replacing: 'Replacing…',
  replaceFailed: 'Replace failed',
  remove: 'Remove reference',
  /** DF1616: under the file line, not at the panel's end: the two look like one. */
  twice: {
    name: 'Imported twice',
    help: 'The same model lies at the same place already, so you see only one. Remove one of them, or move it.',
    fix: 'Remove this one',
  },
  hidden: 'hidden',
  triangles: (n: number) => `${count(n)} triangles`,
  /**
   * DF229 HL6: the Reference panel's help tips (docs/conventions/info-tips.md#copy-rules), by field;
   * the tools' and Compare's are under `tools.tips` and `compare.tips`.
   */
  tips: {
    choose: {
      what: 'Which of the part’s reference models the panel shows and edits.',
      more: { article: 'reference-model' },
    },
    seeThrough: {
      what: 'Draws the stock translucent, so a reference inside it shows.',
      more: { article: 'reference-model', anchor: 'see-through-stock' },
    },
    sourceUnit: {
      what: 'What one unit of the file means; [[stl|STL]] files carry none, so DFYOM guesses mm or inch from the stock size.',
      more: { article: 'reference-model', anchor: 'source-unit' },
    },
    scale: {
      what: 'Uniform factor on top of the source unit, about the anchor; 1 keeps the file’s size.',
      typical: '1 as drawn · 0.5 for a half-size model',
      more: { article: 'reference-model', anchor: 'scale-and-anchor' },
    },
    anchor: {
      what: 'Point of the model that stays in place when the scale changes; Fit puts it on the same point of the stock.',
      more: { article: 'reference-model', anchor: 'scale-and-anchor' },
    },
    rotation: {
      what: 'Turns the model about the part’s X, Y and Z axes, in that order; the buttons beside it add ±90°.',
      typical: '0°, 90° or 180°',
      more: { article: 'reference-model', anchor: 'rotation' },
    },
    position: {
      what: 'Where the corner of the model’s box with the smallest X, Y and Z sits in the part, after rotation and scale.',
      more: { article: 'reference-model', anchor: 'position' },
    },
    scaleToFit: {
      what: 'Scales the model to the largest size that fits the checked stock dimensions before placing it.',
      more: { article: 'reference-model', anchor: 'fit-to-stock' },
    },
    within: {
      what: 'The stock dimensions the model must fit; the tightest one sets the scale.',
      more: { article: 'reference-model', anchor: 'fit-to-stock' },
    },
    margin: {
      what: 'Kept free on each side of the stock in X and Y while fitting; Z is not reduced.',
      typical: '0–5 mm',
      unset: '0 mm',
      more: { article: 'reference-model', anchor: 'fit-to-stock' },
    },
    height: {
      what: 'Which of the model’s top, centre or bottom lines up with the same level of the stock.',
      more: { article: 'reference-model', anchor: 'fit-to-stock' },
    },
    fitOnce: {
      what: 'Fit places the model once; changing the stock later does not move it.',
      more: { article: 'reference-model', anchor: 'fit-to-stock' },
    },
  } satisfies Record<string, HelpTip>,

  panel: {
    /** RL10: a label; `noPartHint` is its (i). */
    noPart: 'No part',
    noPartHint: 'Set up the stock first.',
    setUpStock: 'Set up stock…',
    choose: 'Reference',
    seeThrough: 'See through stock',
    size: 'Size',
    source: 'File',
    sourceSize: (size: string, unit: SourceUnit) => `${size} ${unit === 'mm' ? 'mm' : 'in'}`,
    fitOpen: 'Fit to stock…',
    /** UX audit 3 H2: the stock to the model + margin (reference-model.md § Stock to model). */
    sizeStock: 'Size stock to model',
  },

  fit: {
    region: 'Fit to stock',
    title: 'Fit to stock',
    scaleToFit: 'Scale to fit',
    aboutWithin: 'About Fit within',
    within: 'Fit within',
    axes: {
      x: 'Length (X)',
      y: 'Width (Y)',
      z: 'Thickness (Z)',
    } satisfies Record<FitAxis, string>,
    margin: 'Margin',
    result: (scale: string, size: string) => `Scale ${scale} · ${size}`,
    /** The fit's result line when it cannot fit (RL10: short status). */
    problems: {
      marginTooLarge: 'No room inside the margin',
      zeroExtent: 'No size along the checked dimensions',
    },
    apply: 'Apply',
    cancel: 'Cancel',
  },

  inspector: {
    meta: 'Reference',
    file: (triangles: number) => `STL · ${count(triangles)} triangles`,
    /** A reference made from a STEP body (v0.6 IM6). */
    fileStep: (body: string, triangles: number) => `STEP ${body} · ${count(triangles)} triangles`,
    sourceUnit: 'Source unit',
    units: { mm: 'mm', inch: 'inch' } satisfies Record<SourceUnit, string>,
    guess: (reason: string) => `Unit guess: ${reason}`,
    scale: 'Scale',
    scaleGroup: 'Scale',
    rotation: 'Rotation',
    rotationAxis: (axis: string) => `Rotation ${axis.toUpperCase()}`,
    turn: (axis: string, turns: -1 | 1) =>
      `Turn ${turns < 0 ? '−90°' : '+90°'} about ${axis.toUpperCase()}`,
    position: 'Position (min corner)',
    positionAxis: (axis: string) => `Position ${axis.toUpperCase()}`,
    anchor: 'Anchor',
    height: 'Height',
    heights: { top: 'Top', centre: 'Centre', bottom: 'Bottom' } satisfies Record<FitZ, string>,
    /** RL10: the Fit panel's label before Apply; `tips.fitOnce` is its (i). */
    fitOnce: 'Placed once',
    aboutFit: 'About fitting',
    warnings: 'Reference warnings',
    noWarnings: 'Fits inside the stock',
    /** UX audit 3 H2: the smaller free side in X and Y (0 when the model is the stock's size). */
    fits: (margin: string) => `Fits · margin ${margin}`,
    /**
     * DF228 RL10: a reference warning card's title; the core's message sits behind its (i). A
     * newer core's code reads `warningTitle`'s fallback.
     */
    warningTitles: {
      'reference.exceedsStock': 'Sticks out of the stock',
      'reference.unitGuessed': 'Unit guessed',
      'reference.openMesh': 'Mesh not closed',
      'reference.manyTriangles': 'Many triangles',
      'reference.featureBelowTool': 'Hole smaller than any tool',
      'reference.noFlatFace': 'No flat face',
      'reference.duplicate': 'Imported twice',
    } satisfies Record<ReferenceWarning['code'], string>,
    warningTitle: 'Check',
    commandFailed: 'Change not applied',
    mesh: {
      loading: 'Loading the mesh…',
      failed: 'Mesh not shown',
      hidden: 'Hidden in this window',
    },
  },

  /** The Levels and Section rows (DF60 P1, ui.md § Reference tools). */
  tools: {
    face: 'Read from',
    faces: {
      'stock.top': 'Top',
      'stock.bottom': 'Bottom',
      'stock.side[0]': 'Front',
      'stock.side[1]': 'Right',
      'stock.side[2]': 'Back',
      'stock.side[3]': 'Left',
    } as Record<string, string>,
    stockGroup: 'Stock',
    setupsGroup: 'Setups',
    /** A setup in "Read from": "Bottom · Plan 1". */
    setupFace: (setup: string, plan: string) => `${setup} · ${plan}`,
    levels: 'Levels',
    fromFace: (face: string) => `From ${face.toLowerCase()}`,
    finding: 'Reading the model…',
    findFailed: 'Model not read',
    noLevels: 'No flat floors on this axis',
    more: (n: number) => `${n} smaller levels not shown`,
    level: (depth: string, area: string, visible: string) =>
      `Depth ${depth}, area ${area}, visible ${visible}`,
    undercut: 'Undercut: not reachable from this side',
    /** X2-1: a level's depth at full precision (the row's tooltip). */
    exactDepth: (depth: string) => `Depth ${depth}`,
    area: (mm2: number) => `${count(Math.round(mm2))} mm²`,
    section: 'Section',
    depth: 'Section depth',
    loops: 'Loops',
    loopKinds: { all: 'All', outer: 'Outlines', holes: 'Cavities' } as Record<string, string>,
    noLoops: 'No loops at this depth',
    loop: (role: 'outer' | 'hole', size: string) =>
      `${role === 'outer' ? 'Outline' : 'Cavity'} ${size}`,
    circle: (d: string) => `Circle Ø ${d}`,
    corners: 'Inside corners',
    radiusChip: (r: string) => `r ${r}`,
    sharpChip: (n: number) => (n === 1 ? 'r 0' : `r 0 × ${n}`),
    noInsideCorners: 'none',
    fit: (elements: number, dev: string) => `${elements} elements, within ${dev}`,
    roundInside: 'Round sharp inside corners to',
    createShape: 'Create shape',
    createShapes: 'Create shapes',
    createHint: 'One shape with its holes, or one shape per outline.',
    created: (n: number) => (n === 1 ? 'Shape created' : `${n} shapes created`),
    createFailed: 'Shape not created',
    holes: 'Holes',
    noHoles: 'No round holes open towards this face',
    holesMore: (n: number) => `${n} more holes not shown`,
    /** "4 × Ø 2.447 mm countersunk Ø 4.861 mm 82°, 3.944 mm deep, grid 2 × 2". */
    holeGroup: (g: {
      count: number
      diameter: string
      mouth?: string
      bottom: string
      pattern?: string
    }) =>
      `${g.count} × Ø ${g.diameter}${g.mouth ? ` ${g.mouth}` : ''}, ${g.bottom}${g.pattern ? `, ${g.pattern}` : ''}`,
    countersunk: (d: string, angle: string) => `countersunk Ø ${d} ${angle}`,
    counterbored: (d: string, depth: string) => `counterbored Ø ${d} × ${depth}`,
    stepped: (n: number) => `stepped (${n} diameters)`,
    through: 'through',
    deep: (depth: string) => `${depth} deep`,
    pointed: (depth: string, angle: string) => `${depth} deep, ${angle} point`,
    grid: (nu: number, nv: number) => `grid ${nu} × ${nv}`,
    boltCircle: (n: number, d: string) => `${n} on a circle Ø ${d}`,
    noToolChip: (d: string) => `No tool under Ø ${d}`,
    addBoltHole: 'Add as Bolt hole',
    /** X2-1: a mouth below the face, on the floor at its depth. */
    addBoltHoleOn: (floor: string) => `Add as Bolt hole on ${floor}`,
    /** X2-1: where a group's holes are, face frame, full precision. */
    gridAt: (first: string, pitch: string) => `First at ${first} · pitch ${pitch}`,
    circleAt: (centre: string, pitch: string) => `Centre ${centre} · pitch Ø ${pitch}`,
    holesAt: (shown: readonly string[], more: number) =>
      `At ${shown.join('; ')}${more > 0 ? ` and ${more} more` : ''}`,
    /** X2-3: "Inset from" in the Section group (reference-tools.md § UI reach). */
    insetFrom: 'Inset from',
    insetChoose: 'Choose a shape',
    /** "4.821 mm inside Section 22.5 mm (sides 4.81–4.83 mm)"; `lo` without its unit. */
    inset: (d: string, inside: boolean, shape: string, lo: string, hi: string) =>
      `${d} ${inside ? 'inside' : 'outside'} ${shape} (sides ${lo}–${hi})`,
    noOutline: 'No outline in the section',
    createOffset: 'Create offset',
    offsetMade: (name: string) => `${name} created`,
    offsetFailed: 'Offset not made',
    addDrilling: 'Add as Drilling',
    /** RL10: a blocked Add's reason chip; `belowFace` is its (i) and the button's description. */
    belowFaceShort: 'No floor yet',
    aboutBelowFace: 'Why not add',
    belowFace: (depth: string, face: string) =>
      `The mouth is ${depth} below ${face.toLowerCase()}: add the facing or pocket that makes that floor, then a Bolt hole on it.`,
    added: (n: number, bolt: boolean) =>
      n === 1
        ? bolt
          ? 'Bolt hole added'
          : 'Drilling added'
        : `${n} ${bolt ? 'Bolt holes' : 'drillings'} added`,
    addFailed: 'Holes not added',
    /** UXD-03: a sloped pocket, or only its plane, from a picked face. */
    slopes: {
      title: 'Slopes',
      pick: 'Pick a face',
      banner: 'Pick a tilted face of the reference · Esc to stop',
      face: 'Picked face',
      /** "15° from top · 2 to 12.352 mm deep". */
      text: (angle: string, from: string, top: string, bottom: string) =>
        `${angle} from ${from.toLowerCase()} · ${top} to ${bottom} deep`,
      angle: (degrees: number) => `${degrees}°`,
      addPocket: 'Add sloped pocket',
      addPlane: 'Add plane',
      /** The part has a plane parallel to the face already. */
      hasPlane: (name: string) => `On ${name}`,
      pocketAdded: 'Sloped pocket added',
      planeAdded: 'Plane added',
      failed: 'Slope not added',
      about: 'Why not a slope',
      /** A refused face's chip, and the reason under its (i). */
      refused: {
        level: ['Level', 'The face is flat: choose it under Levels.'],
        upright: ['Upright', 'The face is a wall from here: read it from another side.'],
        away: ['Faces away', 'The face looks away from this side: read it from another one.'],
        open: ['Open edge', 'The mesh has a hole at this face, so where it ends is not known.'],
        curved: ['Curved', 'This is one facet of a curved surface, not a flat face.'],
        steep: ['Over 80°', 'The face is too steep for a sloped floor: read it from another side.'],
        askew: [
          'Askew',
          'The face falls towards no edge of the stock; a plane tilts about one edge.',
        ],
        covered: ['Covered', 'Material lies over the face on this side.'],
        chamfer: [
          'Edge chamfer',
          'The face is part of an edge chamfer: add a Chamfer on that edge.',
        ],
        groove: [
          'Groove wall',
          'The face is the wall of a groove with a round foot, as a tapered ball cuts it.',
        ],
        small: ['Under 1 mm²', 'The face is too small to be read on its own.'],
      } satisfies Record<FaceRefusal, readonly [string, string]>,
    },
    /** DF229 HL6: the tools' help tips, by field or group. */
    tips: {
      slopes: {
        what: 'A flat tilted face of the model as a sloped pocket: its plane, angle, outline and depth are read from the face you pick.',
        more: { article: 'reference-tools', anchor: 'slopes' },
      },
      face: {
        what: 'Stock face, or a plan setup’s face, the levels, section and holes are read from; depths count from it.',
        more: { article: 'reference-tools', anchor: 'read-from' },
      },
      levels: {
        what: 'Flat floors of the model by depth; choosing one cuts the section just inside it.',
        more: { article: 'reference-tools', anchor: 'levels' },
      },
      depth: {
        what: 'Depth below the read-from face where the model is cut into loops.',
        typical: 'a level’s depth + 0.01 mm, just inside its floor',
        more: { article: 'reference-tools', anchor: 'section' },
      },
      loops: {
        what: 'Which loops of the section are listed and made into shapes: all, the outlines or the cavities.',
        more: { article: 'reference-tools', anchor: 'section' },
      },
      roundInside: {
        what: 'Rounds every sharp inside corner of the new shapes, so an end mill fits; off keeps the section as the model is.',
        typical: '0.8–1.6 mm (1/16″–1/8″ end mills)',
        unset: 'the smallest end mill in the library',
        more: { article: 'reference-tools', anchor: 'inside-corners' },
      },
      insetFrom: {
        what: 'Reads how far the section’s outline lies inside or outside a shape made from a section of this face.',
        more: { article: 'reference-tools', anchor: 'inset-from' },
      },
      holes: {
        what: 'Round holes along the face normal, grouped by size; nothing is added until you add it.',
        more: { article: 'reference-tools', anchor: 'holes' },
      },
    } satisfies Record<string, HelpTip>,
    /** The viewport's text summary while the hole rings are drawn. */
    viewportHoles: (n: number) => `${n === 1 ? '1 hole' : `${n} holes`} marked on the reference.`,
    /** The viewport's text summary while the section is drawn on the ghost. */
    viewportSection: (loops: number, sharp: number) =>
      `Section on the reference: ${loops === 1 ? '1 loop' : `${loops} loops`}` +
      (sharp === 0
        ? '.'
        : `, ${sharp === 1 ? '1 sharp inside corner' : `${sharp} sharp inside corners`}.`),
  },

  /** The compare overlay (DF60 P5, ui.md § Reference tools). */
  compare: {
    title: 'Compare',
    show: 'Show on the part',
    threshold: 'Threshold',
    comparing: 'Comparing with the reference…',
    failed: 'Compare failed',
    within: (threshold: string) => `Within ${threshold} of the reference`,
    /** "2 regions over 0.1 mm · worst 0.42 mm missing". */
    summary: (n: number, threshold: string, worst: string, kind: 'missing' | 'extra') =>
      `${n === 1 ? '1 region' : `${n} regions`} over ${threshold} · worst ${worst} ${kind}`,
    /** DF229 HL6: Compare's help tips (the group's, the switch's and the threshold's). */
    tips: {
      compare: {
        what: 'Colours the part where it differs from the reference: red where material is missing, blue where there is extra.',
        why: 'Updates after each edit.',
        more: { article: 'reference-tools', anchor: 'compare' },
      },
      show: {
        what: 'Draws the comparison on the part in the 3D view and lists the regions while on.',
        more: { article: 'reference-tools', anchor: 'compare' },
      },
      threshold: {
        what: '[[geometric-deviation|Deviations]] smaller than this count as equal, so facets and rounding stay neutral.',
        typical: '0.05–0.2 mm',
        more: { article: 'reference-tools', anchor: 'compare' },
      },
    } satisfies Record<string, HelpTip>,
    /** RL10: a label; `heightmapHint` is its (i). */
    heightmap: 'Height maps only',
    heightmapHint:
      'The reference mesh is open: walls, undercuts, small holes and faces no operation uses are not compared.',
    aboutCompare: 'About Compare',
    regions: 'Regions',
    kind: { missing: 'Missing', extra: 'Extra' } as Record<'missing' | 'extra', string>,
    noOperation: 'no operation',
    fillet: 'fillet by design',
    /** A region row: "Missing 0.42 mm · Pocket 1". */
    region: (kind: 'missing' | 'extra', dev: string, op: string | undefined) =>
      `${kind === 'missing' ? 'Missing' : 'Extra'} ${dev}${op === undefined ? '' : ` · ${op}`}`,
    regionName: (row: string, volume: string) => `${row}, ${volume}`,
    volume: (mm3: number) => `${count(Math.round(mm3))} mm³`,
    more: (n: number) => `${n} more regions not shown`,
    below: (n: number) =>
      `${n === 1 ? '1 smaller deviation' : `${n} smaller deviations`} under the threshold`,
    /** DF1384: "Not compared: 2 offcuts, 420 mm³ · 1 other part, 1 200 mm³". */
    notCompared: 'Not compared',
    notComparedHint:
      'Offcuts are the frame and slugs that through profiles cut free, with their tabs. Other parts in the same stock are compared with their own reference.',
    skipped: (
      offcuts: { readonly count: number; readonly volume: number } | undefined,
      others: { readonly count: number; readonly volume: number } | undefined,
    ) => {
      const of = (n: number, what: string, mm3: number) =>
        `${n} ${what}${n === 1 ? '' : 's'}, ${count(Math.round(mm3))} mm³`
      return `Not compared: ${[
        ...(offcuts === undefined ? [] : [of(offcuts.count, 'offcut', offcuts.volume)]),
        ...(others === undefined ? [] : [of(others.count, 'other part', others.volume)]),
      ].join(' · ')}`
    },
    /** The viewport's legend (`role="img"`): its accessible name and the end labels. */
    legend: 'Compare legend',
    legendText: (missing: string, threshold: string, extra: string) =>
      `Missing up to ${missing} in red, within ± ${threshold} unchanged, extra up to ${extra} in blue.`,
    missingEnd: (v: string) => `Missing ${v}`,
    extraEnd: (v: string) => `Extra ${v}`,
    band: (v: string) => `± ${v}`,
    overlayTitle: 'Compare with reference',
    hide: 'Hide',
    /** The viewport's text summary while the overlay is on. */
    viewport: (
      n: number,
      threshold: string,
      worst?: { readonly dev: string; readonly kind: 'missing' | 'extra'; readonly op?: string },
    ) =>
      n === 0 || worst === undefined
        ? `Compare: within ${threshold} of the reference.`
        : `Compare: ${n === 1 ? '1 region' : `${n} regions`} over ${threshold}, worst ${worst.dev} ${worst.kind}${worst.op === undefined ? '' : ` at ${worst.op}`}.`,
  },

  /** The viewport's text summary for the visible references. */
  viewport: (name: string, state: 'loading' | 'done' | 'failed') =>
    state === 'done'
      ? `Reference ${name} shown as a ghost.`
      : state === 'loading'
        ? `Reference ${name} loading.`
        : `Reference ${name} could not be shown.`,
} as const
