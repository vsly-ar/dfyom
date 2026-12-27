// User-facing strings of the chamfer inspector and the Add menu's Chamfer item (v0.4 task U4).
// Terms from docs/glossary.md (chamfer, edge). Doc: docs/conventions/ui.md#chamfer-inspector
import type { HelpTip } from '../ui/info/help-tip'
import { DESIGN_ARTICLES } from './design-help'

const at = (anchor: string) => ({ ...DESIGN_ARTICLES.chamfer, anchor })

/** EB3c: the vertical stock corners' names, 0–3 (core `STOCK_CORNER_NAMES`). */
const cornerName = (k: number): string =>
  ['front-left', 'front-right', 'back-right', 'back-left'][k] ?? `corner ${k + 1}`

export const chamferMessages = {
  groups: { edge: 'Edge', chamfer: 'Chamfer', fillet: 'Fillet' },
  edge: 'Edge',
  /** An Edge option: "Drilling 2 · Ø 3.4 mm". */
  edgeOption: (name: string, diameter: string) => `${name} · Ø ${diameter}`,
  pickEdge: 'Pick the edge in the viewport',
  /** E3: the edge operation's read-only line naming the chamfers that break its edge. */
  chamferedBy: 'Chamfered by',
  /** "Chamfer 1 · 0.5 mm × 45°", "Chamfer 2 · 0.5 mm × 45° · bottom" (E4b's bottom edge). */
  chamferedByItem: (p: { name: string; width?: string; halfAngle?: number; bottom: boolean }) =>
    [
      p.name,
      p.width === undefined || p.halfAngle === undefined
        ? undefined
        : `${p.width} × ${p.halfAngle}°`,
      p.bottom ? 'bottom' : undefined,
    ]
      .filter((x) => x !== undefined)
      .join(' · '),
  pickEdgeField: 'Edge',
  /**
   * The edge operation is gone or not round any more (the command refuses such an edge): its name,
   * never its id (DF43; "Unknown operation" when gone).
   */
  edgeMissing: (name: string) => `${name} (not a drilling, pocket or outside/inside profile)`,
  /** D45: the chamfer's size is its width at the face ("1.5 × 45°"); depth is the alternative. */
  width: 'Width',
  angle: 'Angle',
  depth: 'Depth',
  diameter: 'Diameter',
  /** Add menu: no drilling, pocket or outside/inside profile in the part (ui.md § Feature rows and Add). */
  noEdge: 'Add a drilling, a pocket or a profile first: a chamfer breaks its edge.',
  /** The section illustration's accessible name, built from the values. */
  sectionLabel: (p: {
    width: string
    diameter: string
    angle: string
    depth: string
    edgeName: string
    edgeDiameter: string
    edgeBottom: string
  }) =>
    `Section: chamfer ${p.width} wide at ${p.angle} (Ø ${p.diameter}), ${p.depth} deep, on ${p.edgeName} Ø ${p.edgeDiameter} ${p.edgeBottom}.`,
  /** EB7: a fillet's section: one wall with its round. */
  filletSectionLabel: (p: {
    radius: string
    edgeName: string
    side: 'inside' | 'outside'
    edgeBottom: string
  }) =>
    `Section: fillet R ${p.radius} along ${p.side === 'outside' ? 'the outline of' : 'the wall of'} ${p.edgeName}, ${p.edgeBottom}.`,
  /** A general edge's section (edge chamfers E3): one wall with its bevel, no diameter. */
  wallSectionLabel: (p: {
    width: string
    angle: string
    depth: string
    edgeName: string
    side: 'inside' | 'outside'
    edgeBottom: string
  }) =>
    `Section: chamfer ${p.width} wide at ${p.angle}, ${p.depth} deep, along ${p.side === 'outside' ? 'the outline of' : 'the wall of'} ${p.edgeName}, ${p.edgeBottom}.`,
  /** An Edge option for a general edge (E3): "Profile 1 · outline", "Pocket 2 · rim". */
  edgeLoopOption: (name: string, role: 'rim' | 'opening' | 'outline') => `${name} · ${role}`,
  /** DF147 SL4: a groove in the Edge field: a through Line's cut-off, a Line's or profile's groove. */
  edgeLineOption: (name: string, role: 'cutOff' | 'groove') =>
    `${name} · ${role === 'cutOff' ? 'cut-off' : 'groove'}`,
  /** DF147 SL4: a groove's chamfer: the side that stays (of the path, start to end; of a loop). */
  edgeSide: 'Side that stays',
  edgeSides: { left: 'Left', right: 'Right' },
  /** Along a closed loop (a profile `on`): left of the counter-clockwise loop is inside. */
  edgeSidesLoop: { left: 'Inside', right: 'Outside' },
  /** The viewport side arrow's anchors (pressed for the kept side): "Inside stays". */
  edgeSideStays: (side: string) => `${side} stays`,
  /** E4a: the Loops group of a general edge with several loops, one checkbox per loop. */
  loops: 'Loops',
  /** The Loops accordion's summary while closed: how many loops are bevelled. */
  loopsSummary: (chosen: number, all: number) =>
    chosen === all ? `All ${all}` : `${chosen} of ${all}`,
  /** A piece's outer loop by the edge's role: "Rim", "Rim 2", "Opening", "Outline". */
  loopRole:
    (role: 'rim' | 'opening' | 'outline') =>
    (n: number): string =>
      `${{ rim: 'Rim', opening: 'Opening', outline: 'Outline' }[role]}${n > 1 ? ` ${n}` : ''}`,
  island: (n: number) => `Island ${n}`,
  /** E4a: the corner lift switch. */
  cornerLift: 'Corner lift',
  /** E4b: which edge of a through profile, the top or the bottom (from a flipped setup). */
  side: 'Side',
  sides: { top: 'Top edge', bottom: 'Bottom edge' },
  edgeThrough: 'through',
  edgeDeep: (depth: string) => `${depth} deep`,
  /**
   * EB2 (proposal-edge-finishes.md § Inspector and navigator): an edge break, a named Chamfer of
   * one size on several edges of one face.
   */
  edgeBreak: {
    groups: { edges: 'Edges' },
    /** The navigator row's read-out and the Edges summary: "3 edges". */
    edges: (n: number) => (n === 1 ? '1 edge' : `${n} edges`),
    /** EB3c: its vertical stock corners ("4 corners"), beside its edges ("2 edges · 4 corners"). */
    corners: (n: number) => (n === 1 ? '1 corner' : `${n} corners`),
    /** The Edges list's dropdown of eligible operations on the face. */
    addEdge: 'Add edge',
    addEdgeNone: 'No other edges',
    /** QoL Q6: the dropdown's first entry, every listed top edge at once (one undo step). */
    allTopEdges: 'All top edges',
    /** QoL Q6: the heading of a Clones source's single copies, under its "× 4" entry. */
    singleCopies: 'Single copies',
    /** DF642: the fix of "No rounding tool" at Radius: the New tool form preset to it. */
    moveAfter: (name: string) => `Move after ${name}`,
    newRoundingTool: (radius: string) => `New corner rounding end mill R${radius}…`,
    /** RE5: a row's broken length, whole mm ("124 mm"), inches to a tenth ("4.9 in"). */
    edgeLength: (mm: number, units: 'mm' | 'inch') =>
      units === 'mm' ? `${Math.round(mm)} mm` : `${(mm / 25.4).toFixed(1)} in`,
    removeEdge: (edge: string) => `Remove ${edge}`,
    noEdges: 'No edges',
    /** A target that expands to nothing (its finding says why). */
    notCut: 'Not chamfered',
    /** The row menu on an edge operation: add it to an existing edge break on its face. */
    addTo: 'Add to',
    addToItem: (name: string) => name,
    /** The row menu on a plain chamfer: a new edge break with its edge, the chamfer removed. */
    makeEdgeBreak: 'Make edge break',
    /** A removal that dropped edge break targets (EBQ4): the undo toast's text. */
    removedWithDropped: (removed: string, dropped: readonly string[]) =>
      [removed, ...dropped].join(' · '),
    /**
     * EB3 Pick edges (proposal-edge-finishes.md § Pick edges mode): the inspector's toggle, the
     * viewport banner and the hover chip of a loop ("Pocket 2 · Island 1", "Profile 1 · outline ·
     * bottom", "Line 1 · groove · Left"; a loop another chamfer breaks names it).
     */
    pickEdges: 'Pick edges',
    /** The pressed Pick edges button: ends picking (as Escape). */
    pickFinish: 'Done',
    pickPrompt: (name: string) => `Pick edges for ${name}`,
    /** EB7: a loop a fillet cannot round, hovered in Pick edges (DF669: says why). */
    /** DF668: the On row: each edge's real height, else one surface. */
    levelFrom: 'On',
    edgeHeight: 'Edge height',
    pickNotRound: (loop: string) => `${loop} · chamfer only`,
    pickDone: 'Esc to finish',
    /** EB3d: Alt narrows the hover from a cut loop to its single side. */
    pickSide: 'Alt for one side',
    pickLoop: (name: string, extra?: string) => (extra === undefined ? name : `${name} · ${extra}`),
    bottom: 'bottom',
    /** EB3b: a stock face's outline ("Stock top · outline") and its sides ("Stock top · front"). */
    stockFace: { 'stock.top': 'Stock top', 'stock.bottom': 'Stock bottom' } as Record<
      string,
      string
    >,
    outline: 'outline',
    stockSides: ['front', 'right', 'back', 'left'] as readonly string[],
    /** EB3c: a vertical stock corner ("Stock · front-left corner"), 0–3 as the core's. */
    stockCorner: (k: number) => `Stock · ${cornerName(k)} corner`,
    /** EB3c: a corners target ("Stock · 4 corners", "Stock · front-left, back-right corners"). */
    stockCorners: (ks: readonly number[]) =>
      ks.length === 4
        ? 'Stock · 4 corners'
        : ks.length === 1
          ? `Stock · ${cornerName(ks[0]!)} corner`
          : `Stock · ${ks.map(cornerName).join(', ')} corners`,
    /** EB3d: a cut loop's single sides, 1-based ("Profile 1 · outline · side 2", "sides 1, 3"). */
    cutSides: (sides: readonly number[]) =>
      sides.length === 1 ? `side ${sides[0]! + 1}` : `sides ${sides.map((k) => k + 1).join(', ')}`,
    /** RE5: one run of a side that cuts divide ("Pocket 1 · rim · side 2 · part 1"). */
    run: (k: number) => `part ${k + 1}`,
    /** RE5: a target of one such run in the Edges list; its length tells it from the others. */
    oneRun: 'part',
    /** RE5: an edge steeper than the V-bit can bevel; the widest included angle that reaches it. */
    pickSteep: (label: string, slope: number, widest: number | undefined) =>
      [label, `${slope}°`, ...(widest === undefined ? [] : [`V-bit up to ${widest}°`])].join(' · '),
    /** RE5: why an edge of the part takes no chamfer (its dimmed line's chip). */
    pickRefused: {
      ridge: (names: string) => `${names} · no wall for a V-bit`,
      farSide: (name: string) => `${name} · far edge · near side only`,
      noChamfer: (name: string) => `${name} · no chamfer here`,
    } as Record<'ridge' | 'farSide' | 'noChamfer', (names: string) => string>,
    pickTaken: (label: string, owner: string) => `${label} · ${owner}`,
    /** UXD-07: an edge of an operation below the edge break: picking it moves the edge break. */
    pickMoves: (label: string, edgeBreak: string) => `${label} · moves ${edgeBreak} below`,
    /** UXD-07: it cannot move there out of a Clones' source. */
    pickHeld: (label: string, edgeBreak: string, clones: string) =>
      `${label} · ${edgeBreak} is in ${clones}`,
    /** EB5: a Clones source's edge with its copies, all broken ("Hole 1 · counterbore × 4"). */
    withCopies: (label: string, edges: number) => `${label} × ${edges}`,
    /** EB5 review: a chip whose click picks a Clones source and every copy ("… · all 4"). */
    allCopies: (label: string, edges: number) => `${label} · all ${edges}`,
    /**
     * EB4 (proposal-edge-finishes.md § Entry points, "Select edges first"): the 3D view's Edges
     * selection filter, its banner and the inspector of the selected edges.
     */
    edgeFilter: 'Edges',
    selectPrompt: 'Select edges',
    selectExtend: 'Shift-click adds',
    selectEnd: 'Esc to finish',
    selectClear: 'Esc clears',
    selected: (n: number) => (n === 1 ? '1 edge selected' : `${n} edges selected`),
    noneSelected: 'No edges selected',
    chamfer: 'Chamfer',
    fillet: 'Fillet',
    /**
     * EB7: the edge break's Form (Chamfer | Fillet) and the fillet's Radius
     * (proposal-edge-finishes.md § Inspector and navigator).
     */
    form: 'Form',
    forms: { chamfer: 'Chamfer', fillet: 'Fillet' } as Record<string, string>,
    radius: 'Radius',
    /** EB7: a selected edge a fillet cannot round (a drilling's mouth, a groove's wall). */
    chamferOnly: 'Chamfer only',
    /** EB7: the face inspector's Fillet all edges. */
    filletAll: 'Fillet all edges',
    /** The selected edges lie on several faces: Chamfer and Add to wait (EBQ2). */
    severalFaces: 'Several faces',
    /** Screen-reader summary of the filter. */
    selectSummary: (offered: number, selected: number) =>
      `Edges filter: ${offered} ${offered === 1 ? 'edge' : 'edges'}, ${selected} selected.`,
    /** Screen-reader summary of the pick: how many edges it offers and has. */
    pickSummary: (offered: number, picked: number) =>
      `Pick edges: ${offered} ${offered === 1 ? 'edge' : 'edges'} to pick, ${picked} picked.`,
    /** The face inspector (EBQ5 a): one edge break with every edge on the face. */
    chamferAll: 'Chamfer all edges',
  },
  /** DF229 HL6: the chamfer inspector's help tips, by field. */
  tips: {
    edge: {
      what: 'The earlier operation whose top edge is bevelled; pick it in the view too.',
      more: at('edge'),
    },
    width: {
      what: 'How far the bevel reaches across the face from the edge.',
      typical: '0.5–1 mm to break an edge · 1.5–3 mm as a visible bevel',
      more: at('width-depth-and-angle'),
    },
    depth: {
      what: 'How far down the wall the bevel goes; the width follows through the angle.',
      more: at('width-depth-and-angle'),
    },
    angle: {
      what: 'Bevel angle from the wall; a [[v-angle|V-bit]] of twice the angle cuts it.',
      typical: '45° (90° V-bit) · 30° (60° V-bit)',
      more: at('width-depth-and-angle'),
    },
    diameter: {
      what: 'Outer diameter of the bevel at the face: the edge’s Ø plus twice the width.',
      more: at('width-depth-and-angle'),
    },
    side: {
      what: 'Which edge of a through profile: the top, or the bottom from a flipped setup.',
      why: 'A bottom bevel stops at the [[tabs]].',
      more: at('which-side'),
    },
    edgeSide: {
      what: 'The side of the groove kept as the part: only its wall is bevelled. Click a side in the view too.',
      more: at('which-side'),
    },
    cornerLift: {
      what: 'Lifts the V-bit into sharp inside corners, so the bevels meet in a crisp mitre.',
      more: at('corner-lift'),
    },
    levelFrom: {
      what: 'Which height is bevelled: each edge’s real one, or only edges on one surface.',
      why: 'Edge height follows facings, floors and slopes.',
      more: at('on'),
    },
    loops: {
      what: 'The loops of the edge this chamfer bevels; at least one.',
      more: at('loops'),
    },
    edges: {
      what: 'The edges this chamfer bevels, all on one face, with one size.',
      more: at('several-edges'),
    },
    addEdge: {
      what: 'Adds an earlier operation’s edge on this face.',
      more: at('several-edges'),
    },
    pickEdges: {
      what: 'Click edges in the 3D view to add or remove them; Esc to finish.',
      more: at('pick-edges'),
    },
    chamferAll: {
      what: 'One chamfer on every edge of this face now; later edges are not added.',
      more: at('pick-edges'),
    },
    edgeFilter: {
      what: 'Clicks in the 3D view select edges instead of operations; Shift-click adds or removes one.',
      more: at('select-edges'),
    },
    selectedEdges: {
      what: 'Click an edge in the 3D view to select it, Shift-click to add or remove one; Esc clears.',
      why: 'A Clones copy selects its source and every copy.',
      more: at('select-edges'),
    },
    edgeChamfer: {
      what: 'One chamfer of one size on the selected edges.',
      more: at('select-edges'),
    },
    edgeChamferFaces: {
      what: 'A chamfer bevels edges of one face only: select edges on one face.',
      more: at('select-edges'),
    },
    edgeFillet: {
      what: 'One fillet of one radius on the selected edges.',
      more: at('fillet'),
    },
    edgeFilletOnly: {
      what: 'A drilling’s mouth or a groove’s wall takes a chamfer only: select pockets, profiles or the stock’s outline.',
      more: at('fillet'),
    },
    form: {
      what: 'A bevel (Chamfer) or a convex round (Fillet) on every edge.',
      more: at('fillet'),
    },
    radius: {
      what: 'How far the round reaches across the face and down the wall.',
      typical: 'R 1–3 mm; a corner rounding end mill of the radius cuts it in one pass',
      more: at('fillet'),
    },
    filletAll: {
      what: 'One fillet on every pocket, profile and stock outline edge of this face now.',
      more: at('fillet'),
    },
    edgeAddTo: {
      what: 'Adds the selected edges to a chamfer on their face.',
      more: at('select-edges'),
    },
  } satisfies Record<string, HelpTip>,
} as const
