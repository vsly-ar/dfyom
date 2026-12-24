// User-facing strings of the engraved pattern inspector and its Presets dialog (engraved-patterns.md
// E3, E4). Terms from docs/glossary.md (engraved pattern, motif, engraving preset, tile, line, V-groove).
// Doc: docs/modes/engraved-patterns.md#ui, docs/modes/engraved-patterns.md#presets,
// docs/modes/engraved-patterns.md#implementation-e4
export const engravingMessages = {
  groups: {
    motif: 'Motif',
    layout: 'Layout',
    placement: 'Placement',
    area: 'Area',
    depth: 'Depth',
    cut: 'Cut',
  },
  motif: 'Motif',
  preset: 'Preset',
  motifKinds: { preset: 'Preset', shapes: 'Shapes' } as Record<string, string>,
  shapes: 'Shapes',
  shape: (n: number) => `Shape ${n}`,
  addShape: 'Add shape',
  addShapePlaceholder: 'Choose…',
  addShapeFull: (max: number) => `Up to ${max} shapes`,
  removeShape: (n: number) => `Remove shape ${n}`,
  /** The drawing import's report (DF1362): what the motif or the boundary took. */
  importDrawn: (feature: string, used: number, all: number, max: number) =>
    used === all
      ? `${feature} now draws ${used === 1 ? 'the shape' : `the ${used} shapes`}.`
      : `${feature} now draws ${used} of the ${all} shapes: a motif takes up to ${max}. The others are in the part’s shapes.`,
  importBoundary: (feature: string, shape: string) => `${feature} now fills ${shape}.`,
  importNoClosed: 'The drawing has no closed shape, so the boundary stays as it was.',
  importNotUsed: (feature: string) =>
    `${feature} could not use the drawing; the reason shows at its fields.`,
  /** A shape the part no longer has (its name, never its id). */
  shapeMissing: 'Missing shape',
  on: 'On',
  boundary: 'Boundary',
  boundaryFace: 'Whole face',
  /** DF274: Fold (a plane the motif continues on) and Connect (join near line ends). */
  fold: 'Fold',
  foldOff: 'Off',
  connect: 'Connect',
  connectTolerance: 'Connect within',
  boundaryCenter: (i: 0 | 1) => (i === 0 ? 'Boundary u' : 'Boundary v'),
  boundaryRotation: 'Boundary rotation',
  margin: 'Margin',
  fit: 'Fit',
  fits: { whole: 'Size', boundary: 'Fit to boundary', clip: 'Clip' } as Record<string, string>,
  /** E4: the fits of a motif repeated as tiles. */
  tileFits: { clip: 'Clip', whole: 'Whole tiles' } as Record<string, string>,
  size: 'Width',
  tileSize: 'Tile width',

  // E4: the Layout group (a motif repeated as a tile on Pattern's lattices)
  layout: 'Layout',
  layouts: {
    single: 'Single',
    square: 'Square',
    staggered: 'Staggered',
    hex: 'Hex',
    polar: 'Polar',
  } as Record<string, string>,
  spacing: 'Spacing',
  spacings: { gap: 'Gap', pitch: 'Pitch' } as Record<string, string>,
  gap: 'Gap',
  pitch: (i: number, polar: boolean) =>
    polar
      ? i === 0
        ? 'Pitch along rings'
        : 'Pitch between rings'
      : i === 0
        ? 'Pitch along rows'
        : 'Pitch between rows',
  angle: 'Angle',
  radial: 'Face out',
  origin: (i: 0 | 1) => (i === 0 ? 'Origin u' : 'Origin v'),
  originShort: 'Origin',
  originPlaceholder: 'Area centre',
  alternate: 'Flip every other tile',
  alternateShort: 'Flip',
  sizePlaceholder: 'Its own',
  center: (i: 0 | 1) => (i === 0 ? 'Centre u' : 'Centre v'),
  centerShort: 'Centre',
  centerPlaceholder: 'Area centre',
  rotation: 'Rotation',
  depthMode: 'Depth',
  depthModes: { levels: 'From levels', constant: 'Constant' } as Record<string, string>,
  max: 'Deepest',
  min: 'Shallowest',
  depth: 'Depth',
  tool: 'Tool',
  /** The read-out under the name: "14 lines · 60 mm wide · 2.1 m"; tiles: "209 tiles · 19 lines …". */
  readout: (
    lines: number,
    width: string,
    length: string,
    tiles?: number,
    groove?: string,
    crossings?: number,
    /** DF274: lines joined by Connect; the lines on the fold's plane. */
    joined?: number,
    folded?: { readonly lines: number; readonly plane: string },
  ) =>
    `${tiles === undefined ? '' : `${tiles} ${tiles === 1 ? 'tile' : 'tiles'} · `}${lines} ${lines === 1 ? 'line' : 'lines'}${folded === undefined ? '' : ` · ${folded.lines} on ${folded.plane}`} · ${width} wide · ${length} of groove${groove === undefined ? '' : ` · grooves ≤ ${groove} wide`}${crossings === undefined || crossings === 0 ? '' : ` · ${crossings} ${crossings === 1 ? 'crossing' : 'crossings'}`}${joined === undefined || joined === 0 ? '' : ` · ${joined} joined`}`,

  /** DF229 HL6: the inspector fields' help tips, by field (docs/conventions/info-tips.md#copy-rules). */
  tips: {
    motif: {
      what: 'Preset: a built-in motif. Shapes: the part’s shapes drawn together; an imported SVG’s levels set the depth.',
      more: { article: 'engraved-pattern', anchor: 'motif' },
    },
    preset: {
      what: 'The built-in motif; Presets… picks another.',
      more: { article: 'engraved-pattern', anchor: 'motif' },
    },
    addShape: {
      what: 'Draws one more of the part’s shapes, a new one or a drawing’s; each keeps the place it was drawn at.',
      more: { article: 'engraved-pattern', anchor: 'motif' },
    },
    shape: {
      what: 'One of the shapes drawn together as the motif.',
      more: { article: 'engraved-pattern', anchor: 'motif' },
    },
    layout: {
      what: 'Single places the motif once; the lattices repeat it as a tile, and lines meeting at the seams are cut once.',
      more: { article: 'engraved-pattern', anchor: 'layout' },
    },
    gap: {
      what: 'Space between the tiles; 0 joins them, so the lines run on from tile to tile.',
      typical: '0 mm (joined) · 1–5 mm',
      more: { article: 'engraved-pattern', anchor: 'layout' },
    },
    pitch: {
      what: 'Distance from one tile’s centre to the next, along the rows or rings and between them.',
      more: { article: 'engraved-pattern', anchor: 'layout' },
    },
    angle: {
      what: 'Turns the whole lattice about its origin.',
      unset: '0°',
      more: { article: 'engraved-pattern', anchor: 'layout' },
    },
    radial: {
      what: 'Turns each tile on a ring to face away from the centre.',
      more: { article: 'engraved-pattern', anchor: 'layout' },
    },
    spacing: {
      what: 'Gap sets the space between tiles; Pitch sets the distance from centre to centre.',
      more: { article: 'engraved-pattern', anchor: 'layout' },
    },
    origin: {
      what: 'Where one tile is centred; the lattice grows from there.',
      unset: 'the centre of the area',
      more: { article: 'engraved-pattern', anchor: 'layout' },
    },
    alternate: {
      what: 'Turns every other tile 180°.',
      more: { article: 'engraved-pattern', anchor: 'layout' },
    },
    on: {
      what: 'The [[face-target|face]] the grooves are cut into: the stock top, a floor or a side.',
      more: { article: 'face-target' },
    },
    boundary: {
      what: 'A closed shape on the face that holds the motif; the whole face otherwise.',
      more: { article: 'engraved-pattern', anchor: 'area' },
    },
    boundaryCenter: {
      what: 'Where the boundary shape is centred on the face.',
      more: { article: 'engraved-pattern', anchor: 'area' },
    },
    boundaryRotation: {
      what: 'Turns the boundary shape about its centre.',
      unset: '0°',
      more: { article: 'engraved-pattern', anchor: 'area' },
    },
    fold: {
      what: 'Continues the motif over the edge onto a plane hinged there, as if the plane were unfolded flat; lines crossing the edge meet at the same depth.',
      unset: 'off',
      more: { article: 'engraved-pattern', anchor: 'area' },
    },
    connect: {
      what: 'Joins line ends closer than this into one groove with a short bridge, so the tool lifts less.',
      typical: '0.2–1 mm',
      unset: 'off',
      more: { article: 'engraved-pattern', anchor: 'layout' },
    },
    margin: {
      what: 'Keeps the motif this far inside the boundary or the face edge.',
      typical: '2–10 mm',
      more: { article: 'engraved-pattern', anchor: 'area' },
    },
    fit: {
      what: 'Size keeps the width you give; Fit to boundary scales the motif to the boundary less the margin; Clip cuts its lines there.',
      more: { article: 'engraved-pattern', anchor: 'placement' },
    },
    tileFit: {
      what: 'Clip cuts the tiles’ lines at the boundary less the margin; Whole tiles keeps only the tiles that fit inside it.',
      more: { article: 'engraved-pattern', anchor: 'placement' },
    },
    size: {
      what: 'How wide the motif, or one tile, is drawn; its height follows.',
      unset: 'the motif’s own width',
      more: { article: 'engraved-pattern', anchor: 'placement' },
    },
    center: {
      what: 'Where the motif is centred on the face.',
      unset: 'the centre of the area',
      more: { article: 'engraved-pattern', anchor: 'placement' },
    },
    rotation: {
      what: 'Turns the motif about its centre.',
      unset: '0°',
      more: { article: 'engraved-pattern', anchor: 'placement' },
    },
    depthMode: {
      what: 'From levels cuts darker lines deeper; Constant cuts every line at one depth.',
      more: { article: 'engraved-pattern', anchor: 'depth' },
    },
    max: {
      what: 'Depth of the darkest lines (black or level 1).',
      typical: '0.5–1.5 mm with a 60° or 90° V-bit',
      more: { article: 'engraved-pattern', anchor: 'depth' },
    },
    min: {
      what: 'Depth of the lightest lines.',
      typical: '0.1–0.3 mm',
      more: { article: 'engraved-pattern', anchor: 'depth' },
    },
    depth: {
      what: 'How deep every groove is cut; a [[v-angle|V-bit]] cuts wider the deeper it goes.',
      typical: '0.3–1 mm',
      more: { article: 'engraved-pattern', anchor: 'depth' },
    },
  },

  // the Presets dialog (engraved-patterns.md § Presets)
  presetsButton: 'Presets…',
  presetsTitle: 'Engraving presets',
  presetsDescription:
    'Pick a motif. Tiles repeat across the area, round motifs fit the boundary, the others keep their size; you can scale them all.',
  presetCurrent: 'Current',
  presetsClose: 'Close',
  presetGroups: { tile: 'Tiles', single: 'Motifs', round: 'Round' } as Record<string, string>,
  presetNames: {
    waves: 'Waves',
    chevrons: 'Chevrons',
    crosshatch: 'Crosshatch',
    scales: 'Scales',
    seigaiha: 'Seigaiha',
    'basket-weave': 'Basket weave',
    'greek-key': 'Greek key',
    'wood-grain': 'Wood grain',
    vine: 'Vine',
    rosette: 'Rosette',
    sunburst: 'Sunburst',
    ripples: 'Ripples',
    mandala: 'Mandala',
  } as Record<string, string>,
  presetDescriptions: {
    waves: 'Rows of soft waves.',
    chevrons: 'Zigzag rows, light and dark.',
    crosshatch: 'Two sets of crossing lines.',
    scales: 'Overlapping fish scales.',
    seigaiha: 'Japanese wave arcs in fans.',
    'basket-weave': 'Short strokes in alternating blocks.',
    'greek-key': 'A meander band.',
    'wood-grain': 'Flowing grain lines, deeper in the middle.',
    vine: 'A leafy vine with tapering ends.',
    rosette: 'Twelve overlapping circles in a ring.',
    sunburst: 'Rays from a centre, tapering out.',
    ripples: 'Wavy rings, deep to light.',
    mandala: 'Petals and rings.',
  } as Record<string, string>,
  /** A preset card's numbers: "20 × 10 mm · tile". */
  presetSize: (w: string, h: string) => `${w} × ${h}`,
}
