// User-facing strings of design mode (task 3.6). Labels follow the parameter tables of
// docs/modes/design.md; terms from docs/glossary.md. Doc: docs/conventions/ui.md#internationalization
import type { EvaluationStatus } from '../../../core/design/evaluation'
import type { AnchorDTO, OperationKind } from '../../../core/design/part.dto'
import type { Direction } from '../../../core/geometry/face'
import type { MaterialClass } from '../../../core/library/item'
import type { HelpTip } from '../ui/info/help-tip'
import { DESIGN_ARTICLES } from './design-help'
import { libraryMessages } from './library'

const libraryStockTips = libraryMessages.stock.tips
const at = (topic: keyof typeof DESIGN_ARTICLES, anchor: string) => ({
  ...DESIGN_ARTICLES[topic],
  anchor,
})

/**
 * DF229 HL6: the operation inspectors' help tips (facing, pocket, drilling, profile and their
 * shapes, tabs and the part's general tolerance), by field; `paramTip` in OperationFields picks one
 * by operation kind and parameter path. Compact, standard terms, typical values from hobby
 * routers; the explanation is the article behind More ›.
 */
const operationTips = {
  /** DF234 LZ7 (design-mark.md § UI). */
  markFill: {
    what: 'Outline traces edges and paths; Fill covers the areas with laser lines and traces the open paths.',
    why: 'Power, speed and line interval are set in Plan.',
    more: at('mark', 'fill'),
  },
  /** DF1364 (design-mark.md § Several shapes). */
  markOpenPaths: {
    what: 'Lines with no area: Fill has nothing to cover there, so the laser traces them after the areas.',
    more: at('mark', 'fill'),
  },
  markShapes: {
    what: 'Drawn as one, each at its place; position, scale and rotation are of all together.',
    why: 'Enter edits the chosen one, Delete takes it out of the mark.',
    more: at('mark', 'several-shapes'),
  },
  markAddShape: {
    what: 'Draws one more of the part’s shapes, a new one or a drawing’s; what the mark draws already stays in place.',
    more: at('mark', 'several-shapes'),
  },
  /** DF1359 (surface-finish.md § UI). */
  finishLook: {
    what: 'Brushed: a straight grain from a wire brush. Perlage: rows of overlapping turned spots.',
    why: 'The face stays where it is with both.',
    more: at('surfaceFinish', 'finish'),
  },
  grainAngle: {
    what: 'Direction of the grain, from the face’s X axis.',
    typical: '0°, along the longer side',
    more: at('surfaceFinish', 'finish'),
  },
  finishArea: {
    what: 'The whole face up to its edges, or a shape on it.',
    why: 'The tool stays clear of walls and clamps; its own values are set in Plan.',
    more: at('surfaceFinish', 'area'),
  },
  on: {
    what: 'The [[face-target|face]] the operation starts from; depths are measured down from it.',
    more: at('face', 'on'),
  },
  depth: {
    what: 'Measured down from On to the pocket’s floor.',
    why: 'Deep and narrow needs a long tool. Below 0, a Sloped floor starts above On and runs out in the surface.',
    typical: '2–10 mm · up to 4 × the narrowest size',
    more: at('pocket', 'depth-and-through'),
  },
  facingDepth: {
    what: 'Material taken off the face, down from On, to clean up saw marks and warp.',
    why: 'Below 0 with a Sloped floor: the face stays flat up to where the slope starts.',
    typical: '0.3–1 mm sheet and plastic · 1–3 mm rough board',
    more: at('facing', 'depth'),
  },
  drillDepth: {
    what: 'From On down to where the hole is still its full diameter.',
    typical: '3–15 mm · over 5 × Ø needs pecking',
    more: at('drilling', 'depth'),
  },
  through: {
    what: 'Cuts to the opposite face with the [[breakthrough]], so no skin is left.',
    why: 'Off: cuts to the depth below On.',
    more: at('pocket', 'depth-and-through'),
  },
  profileThrough: {
    what: 'Cuts to the opposite face with the [[breakthrough]].',
    why: 'Off: a groove or step to the depth below On.',
    more: at('profile', 'through-or-a-step'),
  },
  position: {
    what: 'Where the shape’s [[face-target#anchor|anchor]] lies on the face, from its front-left corner.',
    more: at('pocket', 'shape-and-placement'),
  },
  length: {
    what: 'Size along the face’s u axis (X on the top face).',
    more: at('pocket', 'shape-and-placement'),
  },
  width: {
    what: 'Size along the face’s v axis (Y on the top face).',
    more: at('pocket', 'shape-and-placement'),
  },
  diameter: {
    what: 'Size of the circle the operation cuts.',
    more: at('pocket', 'shape-and-placement'),
  },
  cornerRadius: {
    what: 'Radius of the inside corners: at least the tool’s radius, so a larger one takes a larger tool.',
    typical: '3 mm (6 mm end mill) · 1.6 mm (1/8″)',
    more: at('pocket', 'corners'),
  },
  round: {
    what: 'Makes the corner radius half the narrowest side, following size edits.',
    why: 'Off: keeps the current radius.',
    more: at('pocket', 'corners'),
  },
  floorRadius: {
    what: 'Rounds the edge between floor and walls; needs a bull-nose or ball end mill.',
    unset: '0: a sharp floor edge (flat end mill)',
    typical: '0.5–3 mm',
    more: { article: 'floor-fillet' },
  },
  mirror: {
    what: 'Flips the named shape left to right before it is placed.',
    more: at('pocket', 'shape-and-placement'),
  },
  scale: {
    what: 'Grows or shrinks the shape about its anchor point; 1 is its drawn size.',
    more: at('pocket', 'shape-and-placement'),
  },
  anchor: {
    what: 'The point of the shape’s box the position fields give; changing it does not move the shape.',
    more: at('face', 'anchor'),
  },
  rotation: {
    what: 'Turns the shape about its anchor point on the face.',
    more: at('pocket', 'shape-and-placement'),
  },
  holeDiameter: {
    what: 'Finished size of the hole: a drill of that size, else a smaller end mill boring it.',
    typical: '3.4 mm (M3) · 5.5 mm (M5) · 6.35 mm (1/4″)',
    more: at('drilling', 'diameter'),
  },
  centre: {
    what: 'The hole’s centre on the face, from its front-left corner.',
    more: DESIGN_ARTICLES.drilling,
  },
  bottom: {
    what: 'How the hole ends: past the opposite face, flat, with a drill’s cone, or as a V-bit’s [[drilling#spot|spot]] on the centre.',
    more: at('drilling', 'bottom'),
  },
  spotDepth: {
    what: 'How far the V-bit’s tip goes below On. A depth sets the diameter, through the V-bit’s angle.',
    typical: '0.5–1.5 mm',
    more: at('drilling', 'spot'),
  },
  spotAngle: {
    what: 'The V-bit’s angle: a V-bit chosen as the tool sets it.',
    typical: '90°',
    more: at('drilling', 'spot'),
  },
  pointAngle: {
    what: 'The drill tip’s [[point-angle|angle]], for a Drill point bottom.',
    typical: '118° HSS · 135° split point',
    more: at('drilling', 'point-angle'),
  },
  side: {
    what: 'Where the slot lies: outside the part’s outline, inside an opening or centred on the line.',
    more: at('profile', 'side'),
  },
  grooveDepth: {
    what: 'A groove or step this deep below On, instead of a through cut.',
    typical: '1–6 mm',
    more: at('profile', 'through-or-a-step'),
  },
  slotWidth: {
    what: 'Width of the slot beside the outline: at least the tool’s diameter.',
    typical: '6 mm (1/4″) on 12–18 mm sheet · 3.2 mm (1/8″) on thin stock',
    more: at('profile', 'slot-width'),
  },
  tabsCount: {
    what: 'How many [[tabs]] hold the part, spaced evenly round the outline.',
    typical: '4–6 · 2–3 on small parts',
    more: { article: 'tabs', anchor: 'count-width-and-thickness' },
  },
  tabsWidth: {
    what: 'Each tab’s length along the outline.',
    typical: '6–10 mm',
    more: { article: 'tabs', anchor: 'count-width-and-thickness' },
  },
  tabsThickness: {
    what: 'Each tab’s height above the slot’s bottom.',
    why: 'Thicker holds better but takes longer to trim.',
    typical: '1–3 mm on 6–18 mm sheet',
    more: { article: 'tabs', anchor: 'count-width-and-thickness' },
  },
  hold: {
    what: 'What keeps the part in the stock: [[tabs]], or an [[onion-skin|onion skin]], a thin layer under the whole slot.',
    why: 'A skin leaves no stubs to trim.',
    more: { article: 'onion-skin' },
  },
  skinThickness: {
    what: 'How much the cut leaves at the bottom of the slot.',
    why: 'Thinner is easier to cut or sand off, but breaks where the stock or the [[spoilboard]] is uneven.',
    typical: '0.3 mm (0.012″) · 0.5 mm on uneven sheet',
    more: { article: 'onion-skin', anchor: 'thickness' },
  },
  skinPass: {
    what: 'Cuts the skin at the end of the setup, after everything else, the smallest part first. Off: the skin stays and you free the part by hand.',
    more: { article: 'onion-skin', anchor: 'skin-pass' },
  },
  skinPause: {
    what: 'Stops the program, spindle off, before the skin pass so you can hold the parts down: from there on they come loose.',
    more: { article: 'onion-skin', anchor: 'holding-the-parts' },
  },
  tabPosition: {
    what: 'This tab’s distance along the outline from its start; drag its marker in the view too.',
    more: { article: 'tabs', anchor: 'entered-positions' },
  },
  region: {
    what: 'What the facing covers: the whole face, a band from one edge or a shape.',
    more: at('facing', 'region'),
  },
  bandEdge: {
    what: 'The stock edge the band is measured in from.',
    more: at('facing', 'region'),
  },
  bandWidth: {
    what: 'How far the band reaches in from the edge; the open sides run off the stock.',
    more: at('facing', 'region'),
  },
  generalTolerance: {
    what: 'Applies to every length of the part without a [[tolerance]] of its own.',
    unset: 'Lengths are exact as drawn',
    typical: '±0.1 mm CNC work · ±0.2 mm wood and plastics',
    more: { article: 'tolerance', anchor: 'general-tolerance' },
  },
} satisfies Record<string, HelpTip>

/** "A", "A and B", "A, B and C". */
/** H4 (pattern-presets.md): one key/value row of a heatsink read-out. */
export type ReadoutRow = readonly [key: string, value: string]

const nameList = (items: readonly string[]): string =>
  items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

export const designMessages = {
  /** DF1200: the view's chip while a side of the part lies up. */
  sideUp: (side: string) => `${side} up`,
  kinds: {
    facing: 'Facing',
    pocket: 'Pocket',
    drilling: 'Drilling',
    profile: 'Profile',
    chamfer: 'Chamfer',
    line: 'Line',
    mark: 'Mark',
    surfaceFinish: 'Surface finish',
  } satisfies Record<OperationKind, string>,
  add: (kind: OperationKind) =>
    ({
      facing: 'Add facing',
      pocket: 'Add pocket',
      drilling: 'Add drilling',
      profile: 'Add profile',
      chamfer: 'Add chamfer',
      line: 'Add line',
      mark: 'Add mark',
      surfaceFinish: 'Add surface finish',
    })[kind],
  /** The operation list's one Add menu (v0.4 task U1: was "Add operation"). */
  addMenu: 'Add',
  /** The Add menu's tooltips (dogfood DF18): what each item makes, one line. */
  describe: {
    facing: 'Flattens the stock top to an even height.',
    pocket: 'Clears the area inside a shape down to a depth.',
    drilling: 'Drills round holes, blind or through.',
    profile: 'Cuts along a shape’s outline: around it, inside it or on the line.',
    chamfer: 'Bevels edges of one face with one size: rims, outlines, holes.',
    fillet: 'Rounds over edges of one face with one radius: rims, outlines.',
    line: 'A groove or a slot along a line: engraved with a V-bit, or cut with a flat end mill.',
    mark: 'A shape the laser draws on a face, as an outline or filled: no depth, no tool.',
    surfaceFinish: 'A look on a face that stays where it is: perlage spots or a brushed grain.',
    hole: 'A hole for a screw or bolt: simple, counterbored or countersunk (also in a recess), sized from the fastener.',
    pattern: 'Many copies of a cell laid on a lattice over a face, cut as one pocket.',
    engraving: 'A decorative motif of V-bit grooves over a face, from a preset or your shapes.',
    text: 'Letters cut into a face: engraved along their strokes, or pocketed in a font of yours.',
    joint: 'A V ridge or V-bit groove along the cut-out, so glued layers line up.',
  } satisfies Record<
    OperationKind | 'fillet' | 'hole' | 'pattern' | 'engraving' | 'text' | 'joint',
    string
  >,

  /** Features in the navigator and inspector (v0.4 task U1, ui.md § Features (v0.4)). */
  features: {
    groups: { operations: 'Operations', features: 'Features', planes: 'Planes' },
    /** The Add menu's feature item (DF17: the hole feature is a "Bolt hole"; kind stays `hole`). */
    addHole: 'Bolt hole',
    /** Patterns P1 (patterns.md § UI). */
    addPattern: 'Pattern',
    /** Engraved patterns E3 (engraved-patterns.md § UI). */
    addEngraving: 'Engraved pattern',
    /** Text (docs/modes/text.md#ui). */
    addText: 'Text',
    /** Layer joints DF185 (layer-joints.md § UI). */
    addJoint: 'Layer joint',
    /** UXD-13: why Add › Layer joint is disabled, and the toast of a refused Add. */
    jointNeedsOutline: 'Needs a through outside profile',
    notAdded: (item: string, why: string) => `${item} not added: ${why}`,
    /** The toast of a refused Duplicate (Cmd/Ctrl+D). */
    notDuplicated: (item: string, why: string) => `${item} not duplicated: ${why}`,
    /** EB7: Add › Fillet, an edge break of the fillet form (proposal-edge-finishes.md § Entry points). */
    fillet: 'Fillet',
    /** Layer joint inspector DF185 (layer-joints.md § UI, ui.md § Layer joint inspector). */
    joint: {
      groups: { joint: 'Joint', profile: 'Profile', cut: 'Cut' },
      readout: (height: string | undefined, innerFlat: string | undefined): string =>
        [
          height === undefined ? undefined : `Height ${height}`,
          innerFlat === undefined ? undefined : `inner glue flat ${innerFlat}`,
        ]
          .filter((x) => x !== undefined)
          .join(' · '),
      side: 'Side',
      sides: { ridge: 'Ridge', groove: 'Groove' },
      outline: 'Outline',
      inner: 'Inner wall',
      noInner: 'None',
      width: 'Width',
      angle: 'Angle',
      flat: 'Glue flat',
      clearance: 'Clearance',
      /** DF229 HL6: the fields' help tips (docs/conventions/info-tips.md#copy-rules). */
      tips: {
        side: {
          what: 'Ridge: a V on the wall top, cut on the outline’s face. Groove: the [[v-angle|V-bit]] groove under the next layer that takes it.',
          more: { article: 'layer-joint', anchor: 'ridge-and-groove' },
        },
        outline: {
          what: 'The pocket or profile whose shape is the wall’s outer face; every cut is an offset of it, so both layers line up.',
          more: { article: 'layer-joint', anchor: 'outline-and-inner-wall' },
        },
        inner: {
          what: 'The pocket or profile whose shape is the wall’s inner face; only the wall check reads it.',
          unset: 'no wall check',
          more: { article: 'layer-joint', anchor: 'outline-and-inner-wall' },
        },
        width: {
          what: 'Base of the ridge; with the angle it sets the ridge height.',
          typical: '4 mm (2 mm tall at 90°)',
          more: { article: 'layer-joint', anchor: 'profile' },
        },
        angle: {
          what: 'The V’s [[v-angle|included angle]]; the V-bit that cuts the groove must have it.',
          typical: '90°',
          more: { article: 'layer-joint', anchor: 'profile' },
        },
        flat: {
          what: 'The flat glue face between the outline and the ridge.',
          typical: '1 mm',
          more: { article: 'layer-joint', anchor: 'profile' },
        },
        clearance: {
          what: 'Extra groove depth over the ridge height, so the layers meet on their glue flats.',
          typical: '0.1–0.3 mm',
          more: { article: 'layer-joint', anchor: 'profile' },
        },
      },
      tool: (role: string): string =>
        (
          ({
            outerStep: 'Outer step',
            innerStep: 'Inner step',
            outerBevel: 'Outer bevel',
            innerBevel: 'Inner bevel',
            groove: 'Groove',
          }) as Record<string, string>
        )[role] ?? role,
    },
    pattern: {
      groups: { cell: 'Cell', layout: 'Layout', area: 'Area', cut: 'Cut', chamfer: 'Chamfer' },
      cell: 'Cell',
      cells: {
        circle: 'Circle',
        rectangle: 'Rectangle',
        obround: 'Obround',
        polygon: 'Polygon',
        shape: 'Shape',
      } as Record<string, string>,
      shape: 'Shape',
      /** DF1365: a shape the part no longer has (its name, never its id). */
      shapeMissing: 'Missing shape',
      /** DF1365: clear the cells, or cut along their outlines. */
      cutWay: 'Cut',
      cutWays: { fit: 'Fit to tool', outline: 'Outline' } as Record<string, string>,
      importCell: (feature: string, shape: string, all: number) =>
        all === 1
          ? `${feature} now repeats ${shape}.`
          : `${feature} now repeats ${shape}; the drawing’s other shapes are in the part’s shapes.`,
      diameter: 'Diameter',
      length: 'Length',
      width: 'Width',
      cornerRadius: 'Corner radius',
      sides: 'Sides',
      across: 'Across',
      acrossValues: { corners: 'Corners', flats: 'Flats' } as Record<string, string>,
      rotation: 'Rotation',
      lattice: 'Lattice',
      lattices: {
        square: 'Square',
        staggered: 'Staggered',
        hex: 'Hex',
        polar: 'Polar',
        radial: 'Radial',
      } as Record<string, string>,
      /** H3: the radial lattice's fields. */
      count: 'Count',
      radius: 'Radius',
      spacing: 'Spacing',
      spacings: { gap: 'Gap', pitch: 'Pitch' } as Record<string, string>,
      gap: 'Gap',
      pitch: (i: number, polar = false) =>
        polar
          ? i === 0
            ? 'Pitch along rings'
            : 'Pitch between rings'
          : i === 0
            ? 'Pitch along rows'
            : 'Pitch between rows',
      angle: 'Angle',
      origin: (i: number) => (i === 0 ? 'Origin U' : 'Origin V'),
      originCentre: 'Centre of the area',
      /** P5: `alternate: flip`. */
      alternate: 'Flip every other cell',
      on: 'On',
      boundary: 'Boundary',
      boundaryFace: 'Whole face',
      /** DF274: the Fold select (a plane the lattice continues on) and its Off option. */
      fold: 'Fold',
      foldOff: 'Off',
      /** P4: the face option on another pattern's floor (stacked). */
      boundaryFloor: (pattern: string) => `${pattern}'s cells`,
      stackedNote: (pattern: string) =>
        `Stacked on ${pattern}: cells only inside its cells, less the margin, from its floor down.`,
      boundaryCenter: (i: number) => (i === 0 ? 'Boundary centre U' : 'Boundary centre V'),
      boundaryRotation: 'Boundary rotation',
      margin: 'Margin',
      fit: 'Boundary cells',
      fits: { whole: 'Whole', clip: 'Clip' } as Record<string, string>,
      invert: 'Invert (cells as islands)',
      /** The More rows' names (DF110): "More (Origin, Flip every other cell)". */
      originShort: 'Origin',
      invertShort: 'Invert',
      presets: 'Presets',
      /** DF107: the button that opens the Presets dialog. */
      presetsButton: 'Presets…',
      presetsTitle: 'Pattern presets',
      /** The dialog's footer button (P10): closes without a change, as Escape. */
      presetsClose: 'Close',
      presetsDescription:
        'Sets the cell, lattice, gap and Flip; the area, depth and tools stay. Arrow keys move, Enter applies.',
      presetCurrent: 'Current',
      presetNames: {
        staggeredHoles: 'Staggered holes',
        honeycomb: 'Honeycomb',
        roundedSquares: 'Rounded squares',
        diamonds: 'Diamonds',
        triangles: 'Triangles',
        slots: 'Slots',
        grille: 'Grille',
        circleGrid: 'Circle grid',
        waffle: 'Waffle',
        octagons: 'Octagons',
        louvres: 'Louvres',
        speakerGrille: 'Speaker grille',
        lighteningHoles: 'Lightening holes',
      } as Record<string, string>,
      /** DF107: each preset's one-line description in the dialog. */
      presetDescriptions: {
        staggeredHoles: 'Round holes, every other row shifted half a pitch.',
        honeycomb: 'Rounded hexagons nested 60° apart: strong, light webs.',
        roundedSquares: 'Squares with soft corners in aligned rows.',
        diamonds: 'Squares turned 45° on staggered rows.',
        triangles: 'Every other triangle flipped so they nest.',
        slots: 'Upright slots on staggered rows: a vent.',
        grille: 'Small holes packed tight: a fine mesh.',
        circleGrid: 'Round holes in aligned rows and columns.',
        waffle: 'Square cells with thin even webs, like a waffle.',
        octagons: 'Octagons in a grid: wider webs at the corners.',
        louvres: 'Long slots in aligned rows: vent louvres.',
        speakerGrille: 'Small holes on rings about the centre.',
        lighteningHoles: 'Large holes on a hex lattice to take weight out.',
      } as Record<string, string>,
      /** The key numbers' words (`presetNumbers`). */
      presetWords: {
        cell: (kind: string, sides: number) =>
          kind === 'polygon'
            ? ((
                { 3: 'triangle', 4: 'square', 6: 'hexagon', 8: 'octagon' } as Record<number, string>
              )[sides] ?? `${sides}-gon`)
            : kind === 'rectangle'
              ? 'rectangle'
              : kind === 'obround'
                ? 'slot'
                : kind === 'circle'
                  ? 'hole'
                  : kind,
        across: (corners: boolean) => (corners ? 'across corners' : 'across flats'),
        lattice: {
          square: 'square',
          staggered: 'staggered',
          hex: 'hex',
          polar: 'polar',
          radial: 'radial',
        } as Record<string, string>,
        gap: 'gap',
        flip: 'flipped',
      },
      depth: 'Depth',
      through: 'Through',
      tool: 'Tool',
      chamfer: 'Chamfer every cell',
      chamferWidth: 'Chamfer width',
      chamferAngle: 'Chamfer angle',
      chamferTool: 'V-bit',
      /** The closed Chamfer accordion's summary (DF110). */
      chamferOff: 'Off',
      chamferSummary: (width?: string, angle?: string, side?: string) =>
        [width, angle, side].filter((x) => x !== undefined).join(' · '),
      /** P5: which cell edges (bottom: through cells, from a flipped setup). */
      chamferSide: 'Edges',
      chamferSides: { top: 'Top', bottom: 'Bottom', both: 'Both' } as Record<string, string>,
      chamferBottomTool: 'V-bit (bottom)',
      /** DF229 HL6: the inspector fields' help tips, by field (cell sizes by their key). */
      tips: {
        cell: {
          what: 'The outline every cell cuts: a circle, rectangle, obround, polygon, or a shape or drawing of your own.',
          more: { article: 'pattern', anchor: 'cell' },
        },
        shape: {
          what: 'The [[shapes|shape]] repeated as the cell, centred on each lattice point. An open one can only be cut as Outline.',
          more: { article: 'pattern', anchor: 'cell' },
        },
        cutWay: {
          what: 'Fit to tool clears each cell as far as the tool reaches. Outline runs the tool’s centre along the outline: a groove as wide as the tool.',
          more: { article: 'pattern', anchor: 'fit-to-tool-or-outline' },
        },
        diameter: {
          what: 'Size across a round cell, or across a polygon’s corners or flats.',
          typical: '3–10 mm (vents) · 20–40 mm (lightening holes)',
          more: { article: 'pattern', anchor: 'cell' },
        },
        length: {
          what: 'Cell size along the face’s first axis (X on the top face).',
          typical: '5–20 mm',
          more: { article: 'pattern', anchor: 'cell' },
        },
        width: {
          what: 'Cell size along the face’s second axis (Y on the top face).',
          typical: '3–10 mm',
          more: { article: 'pattern', anchor: 'cell' },
        },
        cornerRadius: {
          what: 'Rounds the cell’s corners; an end mill leaves at least its own radius.',
          typical: '≥ 1.6 mm with a 1/8″ (3.175 mm) end mill',
          more: { article: 'pattern', anchor: 'cell' },
        },
        sides: {
          what: 'Number of sides of a polygon cell.',
          typical: '6 for a honeycomb · 3, 4 or 8',
          more: { article: 'pattern', anchor: 'cell' },
        },
        across: {
          what: 'Whether the polygon’s size is measured across its corners or [[across-flats|across flats]].',
          more: { article: 'pattern', anchor: 'cell' },
        },
        rotation: {
          what: 'Turns every cell about its own centre.',
          unset: '0°',
          more: { article: 'pattern', anchor: 'cell' },
        },
        lattice: {
          what: 'How the cells are laid out: square or staggered rows, hex, polar rings, or radial (one ring, each cell facing out).',
          more: { article: 'pattern', anchor: 'lattice' },
        },
        count: {
          what: 'Number of cells on the radial ring, each turned to face out.',
          typical: '6–24',
          more: { article: 'pattern', anchor: 'lattice' },
        },
        radius: {
          what: 'Distance from the origin to every cell’s centre on the radial ring.',
          more: { article: 'pattern', anchor: 'lattice' },
        },
        spacing: {
          what: 'Gap sets the [[web]] between cells; Pitch sets the distance from centre to centre.',
          more: { article: 'pattern', anchor: 'spacing-and-web' },
        },
        gap: {
          what: 'Width of the [[web]] left standing between neighbouring cells.',
          typical: '1.5–3 mm in wood · 0.8–2 mm in aluminium',
          more: { article: 'pattern', anchor: 'spacing-and-web' },
        },
        pitch: {
          what: 'Distance from one cell’s centre to the next, along the rows or rings and between them.',
          more: { article: 'pattern', anchor: 'spacing-and-web' },
        },
        angle: {
          what: 'Turns the whole lattice about its origin.',
          unset: '0°',
          more: { article: 'pattern', anchor: 'lattice' },
        },
        origin: {
          what: 'Where one cell is centred; the lattice grows from there.',
          unset: 'the centre of the area',
          more: { article: 'pattern', anchor: 'lattice' },
        },
        alternate: {
          what: 'Turns every other cell 180°, so triangles nest; the pitches keep the gap as the web.',
          more: { article: 'pattern', anchor: 'lattice' },
        },
        on: {
          what: 'The [[face-target|face]] the cells are cut into: the stock top, a floor or a side.',
          more: { article: 'face-target' },
        },
        boundary: {
          what: 'A closed shape on the face that holds the cells; the whole face otherwise.',
          more: { article: 'pattern', anchor: 'area-and-boundary' },
        },
        boundaryCenter: {
          what: 'Where the boundary shape is centred on the face.',
          more: { article: 'pattern', anchor: 'area-and-boundary' },
        },
        boundaryRotation: {
          what: 'Turns the boundary shape about its centre.',
          unset: '0°',
          more: { article: 'pattern', anchor: 'area-and-boundary' },
        },
        margin: {
          what: 'Keeps the cells this far inside the boundary or the face edge.',
          typical: '3–10 mm',
          more: { article: 'pattern', anchor: 'area-and-boundary' },
        },
        marginAxis: {
          what: 'The margin across (U) or along (V) the face, when the two directions differ.',
          typical: '3–10 mm',
          more: { article: 'pattern', anchor: 'area-and-boundary' },
        },
        fit: {
          what: 'Whole keeps only the cells inside; Clip cuts the cells crossing the boundary and drops slivers under 1 mm.',
          more: { article: 'pattern', anchor: 'clip-and-invert' },
        },
        invert: {
          what: 'Clears everything but the cells, so they stand as [[island|islands]]: pins and bosses.',
          more: { article: 'pattern', anchor: 'clip-and-invert' },
        },
        fold: {
          what: 'Continues the lattice over the edge onto a plane hinged there, as if the plane were unfolded flat; the plane’s cells are cut in its tilted setup.',
          unset: 'off',
          more: { article: 'pattern', anchor: 'area-and-boundary' },
        },
        through: {
          what: 'Cuts every cell through the stock and clears it, so nothing comes loose; Plan sets the breakthrough.',
          more: { article: 'pattern', anchor: 'through-cells' },
        },
        depth: {
          what: 'How deep every cell is cut below the face.',
          typical: '1–3 mm (decorative)',
          more: { article: 'pattern', anchor: 'through-cells' },
        },
        chamfer: {
          what: 'An edge [[chamfer]] round every cell (inverted: every island), cut after the pocket.',
          more: { article: 'pattern', anchor: 'chamfer' },
        },
        chamferWidth: {
          what: 'Width of the bevel at the face.',
          typical: '0.5–1 mm',
          more: { article: 'pattern', anchor: 'chamfer' },
        },
        chamferAngle: {
          what: 'The bevel’s [[v-angle|included angle]]: the V-bit’s.',
          typical: '90°',
          more: { article: 'pattern', anchor: 'chamfer' },
        },
        chamferSide: {
          what: 'Top, bottom or both cell edges; the bottom edges are cut from a flipped setup.',
          more: { article: 'pattern', anchor: 'chamfer' },
        },
      },
      readout: (cells: number) => (cells === 1 ? '1 cell' : `${cells} cells`),
      /** "84 cells · web 1.2 mm · 6 slivers dropped" (the inspector's read-out, P2). */
      readoutFull: (
        cells: number,
        web: string | undefined,
        dropped: number,
        /** DF274: the cells on the fold's plane. */
        folded?: { readonly cells: number; readonly plane: string },
      ) =>
        [
          cells === 1 ? '1 cell' : `${cells} cells`,
          ...(folded === undefined ? [] : [`${folded.cells} on ${folded.plane}`]),
          ...(web === undefined ? [] : [`web ${web}`]),
          ...(dropped === 0
            ? []
            : [dropped === 1 ? '1 sliver dropped' : `${dropped} slivers dropped`]),
        ].join(' · '),
      /** DF1365: "84 cells · 2310 mm of outline" (Cut: Outline). */
      readoutOutline: (
        cells: number,
        length: string,
        dropped: number,
        folded?: { readonly cells: number; readonly plane: string },
      ) =>
        [
          cells === 1 ? '1 cell' : `${cells} cells`,
          ...(folded === undefined ? [] : [`${folded.cells} on ${folded.plane}`]),
          `${length} of outline`,
          ...(dropped === 0
            ? []
            : [dropped === 1 ? '1 sliver dropped' : `${dropped} slivers dropped`]),
        ].join(' · '),
      noShapes: 'No closed shapes in the part yet',
      /** H1 (pattern-presets.md § UI): Margin split into the two directions of the face. */
      marginPerSide: 'Per side',
      marginPerSideOff: 'One margin',
      marginAcross: 'Margin across (U)',
      marginAlong: 'Margin along (V)',
      /** H1: the Presets dialog's groups. */
      presetGroupLabel: 'Preset group',
      presetGroups: { decorative: 'Decorative', heatsink: 'Heatsink' } as Record<string, string>,
      heatsinkDescription:
        'Fills the cell, lattice, gap, margin and depth from fin or pin sizes, and sets the tool. Nothing stays linked.',
      heatsinkNames: {
        straightFins: 'Straight fins',
        squarePins: 'Square pin fins',
        roundPins: 'Round pin fins',
        staggeredPins: 'Staggered pin fins',
        radialFins: 'Radial fins',
      } as Record<string, string>,
      heatsinkDescriptions: {
        straightFins: 'Parallel slots across the face, open at both ends.',
        squarePins: 'A grid of square pins left standing, open all round.',
        roundPins: 'A grid of round pins left standing, open all round.',
        staggeredPins: 'Round pins in offset rows, open all round.',
        radialFins: 'Slots from a hub out past the rim of a round part.',
      } as Record<string, string>,
      heatsinkNumbers: (fin: string, slot: string, height: string) =>
        `fins ${fin} · slots ${slot} · ${height} high`,
      /** The parameter step. */
      fin: 'Fin thickness',
      slot: 'Slot width',
      finHeight: 'Fin height',
      wall: 'Outer wall',
      slotTool: 'Tool',
      slotToolNone: 'No flat end mill ≤ the slot in the library',
      slotCut: {
        onePass: 'Slot = tool: one pass per level.',
        finishing: 'Finishing pass on both walls.',
        thinFinish: 'Finishing pass on both walls, thinner than the allowance.',
        tooWide: 'The tool is wider than the slot.',
      } as Record<string, string>,
      fluteNote: (depth: string, flute: string, short: boolean) =>
        short
          ? `${depth} deep needs ≥ ${depth} of flute; this tool has ${flute}: the shank rubs the fins.`
          : `${depth} deep, ${flute} of flute.`,
      chipsNote: 'Blow the chips out of the slots (air blast or mist); 1–2 flutes.',
      noFit: 'No slot fits: make the face wider, or the fins, slots or wall smaller.',
      apply: 'Apply',
      back: 'Back',
      /**
       * H4: the heatsink read-out as key/value rows (the step's Result panel and the inspector):
       * Slots 11 × 2 mm · Fins 12 × 1.5 mm · Height 10 mm (1:6.7) · Base 4 mm.
       */
      finsRows: (
        slots: number,
        slot: string,
        fins: number,
        fin: string,
        height: string,
        ratio: number,
        base: string | undefined,
      ): ReadoutRow[] => [
        ['Slots', `${slots} × ${slot}`],
        ['Fins', `${fins} × ${fin}`],
        ['Height', `${height} (1:${ratio})`],
        ...(base === undefined ? [] : [['Base', base] as ReadoutRow]),
      ],
      finsWalls: (wall: string): ReadoutRow => ['Walls', wall],
      /** The step's Result panel's title (H4). */
      result: 'Result',
      /** The inspector's heatsink read-out list (H4). */
      heatsinkReadout: 'Heatsink',
      tallFins: (ratio: number) =>
        `Fins taller than 8 × their thickness (1:${ratio}) chatter and bend.`,
      /** H2: the pin-fin cards and steps. */
      pinNumbers: (pin: string, channel: string, height: string) =>
        `pins ${pin} · channels ${channel} · ${height} high`,
      pinSize: 'Pin size',
      pinDiameter: 'Pin diameter',
      channel: 'Channel',
      pinHeight: 'Pin height',
      channelToolNone: 'No flat end mill ≤ the channel in the library',
      channelCut: {
        twice: 'Channel = tool: each channel is cut twice, once round each pin.',
        finishing: 'Finishing pass round every pin.',
        thinFinish: 'Finishing pass round every pin, thinner than the allowance.',
        tooWide: 'The tool is wider than the channel.',
      } as Record<string, string>,
      /** The channel suggestion's fix (Ø + 0.5 mm: the second pass finishes). */
      useChannel: (channel: string) => `Use ${channel}`,
      pinFluteNote: (depth: string, flute: string, short: boolean) =>
        short
          ? `${depth} high needs ≥ ${depth} of flute; this tool has ${flute}: the shank rubs the pins.`
          : `${depth} high, ${flute} of flute.`,
      pinChipsNote: 'Blow the chips out of the channels (air blast or mist); 1–2 flutes.',
      noPinFit: 'No pin fits: make the face larger, or the pins or channels smaller.',
      /** H4: Pins 49 × 3 mm · Channels 2.5 mm · Height 8 mm (1:2.7) · Base 6 mm (round: Ø 3 mm). */
      pinsRows: (
        pins: number,
        pin: string,
        round: boolean,
        channel: string,
        height: string,
        ratio: number,
        base: string | undefined,
      ): ReadoutRow[] => [
        ['Pins', `${pins} × ${round ? 'Ø ' : ''}${pin}`],
        ['Channels', channel],
        ['Height', `${height} (1:${ratio})`],
        ...(base === undefined ? [] : [['Base', base] as ReadoutRow]),
      ],
      pinsBorder: (border: string): ReadoutRow => ['Border', border],
      tallPins: (ratio: number) => `Pins taller than 8 × their size (1:${ratio}) chatter and bend.`,
      /** H3: the radial-fins card and step. */
      /** H4: in the step's field order, as the other cards (fin, slot, height). */
      radialNumbers: (fin: string, slot: string, height: string) =>
        `hub fins ${fin} · slots ${slot} · ${height} high`,
      hubFin: 'Fin at the hub',
      hub: 'Hub diameter',
      outer: 'Part diameter',
      radialCount: 'Count',
      countNote: (most: number) =>
        most < 2 ? 'No two slots keep that fin at the hub.' : `${most} keep the fin at the hub.`,
      useCount: (most: number) => `Use ${most}`,
      /** Where the radial fins centre: a circle boundary or outline profile (`circle` its name), else the face. */
      centreNote: (u: string, v: string, circle: string | undefined) =>
        `Centred on ${circle ?? 'the face'} (${u}, ${v}); the slots run one slot past the rim: the part's outline profile opens them.`,
      noRadialFit: 'No slots fit: make the hub larger, or the fins or slots smaller.',
      /** H4: Slots 21 × 2 mm · Fins at hub 1.59 mm · Fins at rim 6.98 mm · Height 8 mm (1:5) · Base 4 mm. */
      radialRows: (
        slots: number,
        slot: string,
        hubFin: string,
        rimFin: string,
        height: string,
        ratio: number,
        base: string | undefined,
      ): ReadoutRow[] => [
        ['Slots', `${slots} × ${slot}`],
        ['Fins at hub', hubFin],
        ['Fins at rim', rimFin],
        ['Height', `${height} (1:${ratio})`],
        ...(base === undefined ? [] : [['Base', base] as ReadoutRow]),
      ],
      tallHub: (ratio: number) =>
        `Fins taller than 8 × their thickness at the hub (1:${ratio}) chatter and bend.`,
    },
    /** DF229 HL6: the heatsink steps' field tips (Pattern presets dialog, by field name). */
    heatsink: {
      tips: {
        fin: {
          what: 'Thickness of each fin left standing between the slots.',
          typical: '1.5–3 mm in aluminium',
          more: { article: 'pattern-presets', anchor: 'fins-and-slots' },
        },
        hubFin: {
          what: 'Thickness of each fin at the hub, where radial fins are thinnest.',
          typical: '1.5–3 mm in aluminium',
          more: { article: 'pattern-presets', anchor: 'radial-fins' },
        },
        slot: {
          what: 'Width of each slot; a little over the tool’s diameter lets a finishing pass run.',
          typical: '2–6 mm',
          more: { article: 'pattern-presets', anchor: 'fins-and-slots' },
        },
        height: {
          what: 'Height of the fins or pins: the depth of the slots or channels.',
          typical: '5–15 mm, at most 8 × the fin thickness',
          more: { article: 'pattern-presets', anchor: 'fins-and-slots' },
        },
        wall: {
          what: 'Solid border left round the fins at the face edge.',
          typical: '2–5 mm',
          more: { article: 'pattern-presets', anchor: 'fins-and-slots' },
        },
        pin: {
          what: 'Side of each square pin, or the diameter of a round one.',
          typical: '2–5 mm',
          more: { article: 'pattern-presets', anchor: 'pin-fins' },
        },
        channel: {
          what: 'Width of the channels between pins; a channel the tool’s size is cut twice.',
          typical: 'tool diameter + 0.5 mm',
          more: { article: 'pattern-presets', anchor: 'pin-fins' },
        },
        hub: {
          what: 'Diameter of the solid hub the radial slots start from.',
          typical: '10–30 mm',
          more: { article: 'pattern-presets', anchor: 'radial-fins' },
        },
        outer: {
          what: 'Diameter of the round part; the slots run one slot past its rim.',
          more: { article: 'pattern-presets', anchor: 'radial-fins' },
        },
        count: {
          what: 'Number of radial slots.',
          unset: 'the most that keep the fin at the hub',
          more: { article: 'pattern-presets', anchor: 'radial-fins' },
        },
        tool: {
          what: 'The flat end mill for the slots or channels, from the Library tools that fit.',
          more: { article: 'pattern-presets', anchor: 'tools' },
        },
      },
    },
    /** The row menu's actions (dogfood DF16). */
    chamfer: 'Chamfer',
    makeClones: 'Make Clones…',
    /** QoL Q4: the row menu's submenu; its items start the draft with their rows. */
    makeClonesSub: 'Make Clones',
    clonesStart: {
      corners: 'Corners',
      grid: 'Grid',
      offset: 'Offset',
      arc: 'Arc',
      mirror: 'Mirror',
    },
    /** QoL DF365: the row menu's independent copy beside the original. */
    duplicateRow: 'Duplicate',
    cloneReasons: {
      select: 'Select a hole, pocket, drilling, chamfer or inside profile to clone.',
      facing: 'A facing can’t be cloned.',
      taken: (name: string, clones: string) => `${name} is already cloned by ${clones}.`,
    },
    operations: (n: number) => (n === 1 ? '1 operation' : `${n} operations`),
    /** A feature row's accessible name; `aria-expanded` says collapsed or expanded. */
    rowName: (p: {
      name: string
      readout: string
      operations: number
      warnings: number
      /** DF240 CU1: a Clones row's source, when its name does not start with it. */
      clonesOf?: string
    }) =>
      [
        p.name,
        p.readout.replace(' · ', ' '),
        ...(p.clonesOf === undefined ? [] : [`clones of ${p.clonesOf}`]),
        p.operations === 1 ? '1 operation' : `${p.operations} operations`,
        ...(p.warnings > 0 ? [p.warnings === 1 ? '1 warning' : `${p.warnings} warnings`] : []),
      ]
        .filter((x) => x.length > 0)
        .join(', '),
    source: 'Source',
    sourceOf: (name: string) => `Source of ${name}`,
    /** The Clones row's instance group (DF44: not "Clones 5", which reads like a feature). */
    clonesGroup: (n: number) => (n === 1 ? '1 clone' : `${n} clones`),
    /** An instance row's position (DF44): "X 196.50 · Y 115.59 mm" (u · v off the top face). */
    instanceAt: (u: string, v: string, axes: { u: string; v: string }, unit: string) =>
      `${axes.u} ${u} · ${axes.v} ${v} ${unit}`,
    rows: 'Rows',
    instancesOf: (name: string) => `Instances of ${name}`,
    instance: (n: number) => `Clone ${n}`,
    skipped: 'Skipped',
    duplicate: 'Same spot as an earlier clone',
    onLine: 'On the mirror line',
    ownedName: (opName: string, featureName: string) => `${opName}, edited through ${featureName}`,
    expand: (name: string) => `Expand ${name}`,
    collapse: (name: string) => `Collapse ${name}`,
    removed: (name: string, n: number) =>
      `Removed ${name} and its ${n === 1 ? 'operation' : `${n} operations`}`,
    referenced: (surface: string, users: readonly string[]) =>
      `${surface} is used by ${
        users.length <= 2
          ? users.join(' and ')
          : `${users.slice(0, -1).join(', ')} and ${users.at(-1)}`
      }.`,
    breadcrumb: 'Breadcrumb',
    editedThrough: 'Edited through',
    readOnly: (featureName: string, kindLabel: string) =>
      `Part of ${featureName}: change it in the ${kindLabel.toLowerCase()}.`,
    fixIn: (featureName: string) => `Fix in ${featureName}`,
    kindLabel: (kind: string) =>
      ({ hole: 'Bolt hole', clones: 'Clones', edgeBreak: 'Chamfer' })[kind] ?? kind,
    /** The minimal feature inspector until the kind's own (hole: U2). */
    /** RL10: a label over the generic feature's facts; `placeholderHint` is its (i). */
    placeholder: 'Read-only here',
    placeholderHint: 'Its values are shown here; editing them in this panel comes next.',
    findings: 'Findings',
    ownedGroup: 'Operations',
    /** The Clones inspector, draft, instances and clone path (v0.4 task U3, ui.md § Clones). */
    clones: {
      /** DF240 CU4: the inspector's tabs of a selected Clones: its own, then its source items. */
      tab: 'Clones',
      tabs: (name: string) => `${name} sections`,
      draftTitle: 'New Clones',
      draftMeta: 'Draft',
      make: 'Make clones',
      /** DF240 CU3: throws the draft away (leaving it any other way makes the Clones). */
      discard: 'Discard',
      /** DF240 CU3: leaving a draft the core refuses (announced). */
      notMade: (reason: string) => `Clones not made: ${reason}`,
      actions: 'Clones draft actions',
      source: 'Source',
      rows: 'Rows',
      /** "1 + 5 clones = 6 instances · 0 skipped"; with a mirror row "· 2 on the line" before it. */
      readout: (clones: number, instances: number, skipped: number, onLine?: number) =>
        `1 + ${clones === 1 ? '1 clone' : `${clones} clones`} = ${
          instances === 1 ? '1 instance' : `${instances} instances`
        }${onLine === undefined ? '' : ` · ${onLine} on the line`} · ${skipped} skipped`,
      overLimit: (actual: number, max: number, excess: number) =>
        `${actual} instances: Clones are limited to ${max}. Remove or skip ${excess}.`,
      addRow: 'Add row',
      kinds: {
        grid: 'Grid',
        offset: 'Offset',
        polar: 'Polar',
        arc: 'Arc',
        point: 'Point',
        along: 'Along',
        mirror: 'Mirror',
      } as Record<string, string>,
      /** DF126 M2: the mirror row's card (clones-mirror.md § UI). */
      mirror: {
        flip: 'Mirror in',
        flipOption: (axis: string) => `Flip ${axis}`,
        turn: 'Flip',
        about: 'About',
        aboutOptions: { part: 'Part centre', feature: 'Feature centre', at: 'Coordinate' },
        reference: 'Mirror about',
        noReference: 'No operation or feature on this face to mirror about.',
        pick: 'Pick the item to mirror about in the viewport',
        pickField: 'Mirror about',
        at: (axis: string) => `Line at (${axis})`,
        readout: (mirrors: number, onLine: number) =>
          `Mirrors ${mirrors}${onLine > 0 ? ` · ${onLine} on the line` : ''}`,
        part: 'part centre',
        atText: (length: string) => `at ${length}`,
        unknown: 'unknown item',
        summary: (axis: string, about: string) => `${axis} · ${about}`,
        viewport: (about: string) => `Mirror · ${about}`,
        last: 'Mirror rows come last: move the path rows above them.',
        refNotHere: (name: string) => `${name} is not on this face.`,
        refOwn: 'That is one of this Clones’ own clones: mirror about its source instead.',
        refSelf: 'A Clones cannot mirror about itself.',
        refFacing: 'A facing has no centre: pick a pocket, hole or other feature.',
        refGone: 'That item is no longer in the part: choose another reference.',
        oneOf: 'Give a feature or a coordinate, not both.',
        mirrored: 'Mirrored',
        mirroredIn: (axes: string) => `In ${axes}`,
        halfTurn: (u: string, v: string) => `In ${u} and ${v} (a half turn)`,
      },
      alongNoShape: 'Add a path shape first: Along places clones along it.',
      positions: (n: number) => (n === 1 ? '1 position' : `${n} positions`),
      rowName: (i: number, kind: string) => `Row ${i + 1}: ${kind}`,
      rowList: 'Rows in path order',
      rowNamed: (i: number) => `row ${i + 1}`,
      remove: (i: number) => `Remove row ${i + 1}`,
      removeLast: 'A Clones needs at least one row.',
      /**
       * Row field labels and hints (DF47, ui.md § Clones): axis names follow the face (`X`/`Y` on
       * the top face, `u`/`v` elsewhere, `axisNames`).
       */
      fields: {
        cols: 'Columns',
        rows: 'Rows',
        du: (u: string) => `Column spacing (${u})`,
        dv: (v: string) => `Row spacing (${v})`,
        count: 'Count',
        stepU: (u: string) => `Step ${u}`,
        stepV: (v: string) => `Step ${v}`,
        angle: 'Direction',
        distance: 'Distance per step',
        radius: 'Radius',
        centreAngle: 'Centre angle',
        arc: 'Sweep',
        step: 'Step angle',
        shape: 'Shape',
        start: 'Start offset',
        by: 'Place by',
        spacing: 'Spacing',
      },
      /**
       * DF229 HL6: the rows' and groups' help tips, by field (`rowCount` is a grid's Rows, `by`
       * Place by; the mirror row's last four); the label names the face's axis.
       */
      tips: {
        source: {
          what: 'The holes, pockets and other cuts repeated at every position.',
          more: { article: 'clones', anchor: 'source' },
        },
        rows: {
          what: 'Each row places clones from where the one before ended, in order; mirror rows come last.',
          more: { article: 'clones', anchor: 'rows' },
        },
        cols: {
          what: 'Positions across, counting the one the row starts from.',
          typical: '2–10',
          more: { article: 'clones', anchor: 'rows' },
        },
        rowCount: {
          what: 'Positions up, counting the one the row starts from.',
          typical: '2–10',
          more: { article: 'clones', anchor: 'rows' },
        },
        du: {
          what: 'Distance between neighbouring columns; negative goes the other way.',
          typical: '10–50 mm',
          more: { article: 'clones', anchor: 'rows' },
        },
        dv: {
          what: 'Distance between neighbouring rows; negative goes the other way.',
          typical: '10–50 mm',
          more: { article: 'clones', anchor: 'rows' },
        },
        stepU: {
          what: 'How far each clone sits from the one before, along this axis; negative goes the other way.',
          more: { article: 'clones', anchor: 'rows' },
        },
        stepV: {
          what: 'How far each clone sits from the one before, along this axis; negative goes the other way.',
          more: { article: 'clones', anchor: 'rows' },
        },
        count: {
          what: 'Number of clones, each one step further on; the position the row starts from is not counted.',
          typical: '1–20',
          more: { article: 'clones', anchor: 'rows' },
        },
        alongCount: {
          what: 'Number of positions, spread evenly along the path.',
          more: { article: 'clones', anchor: 'rows' },
        },
        angle: {
          what: 'The line the clones follow, counter-clockwise from the face’s first axis (X on the top face).',
          more: { article: 'clones', anchor: 'rows' },
        },
        centreAngle: {
          what: 'From the previous position towards the arc’s centre, counter-clockwise from the face’s first axis.',
          more: { article: 'clones', anchor: 'rows' },
        },
        distance: {
          what: 'How far each clone sits from the one before, along the direction.',
          more: { article: 'clones', anchor: 'rows' },
        },
        radius: {
          what: 'From the previous position to the arc’s centre.',
          more: { article: 'clones', anchor: 'rows' },
        },
        arc: {
          what: 'How far the arc turns, up to ±360°; positive is counter-clockwise.',
          more: { article: 'clones', anchor: 'rows' },
        },
        step: {
          what: 'Angle between neighbouring positions, seen from the centre.',
          typical: '30°, 45°, 60° or 90°',
          more: { article: 'clones', anchor: 'rows' },
        },
        point: {
          what: 'Where this clone goes, from the face’s origin: a jump, no path between.',
          more: { article: 'clones', anchor: 'rows' },
        },
        shape: {
          what: 'The path the positions follow, from its start point.',
          more: { article: 'clones', anchor: 'rows' },
        },
        start: {
          what: 'Distance along the path before the first position.',
          unset: '0',
          more: { article: 'clones', anchor: 'rows' },
        },
        spacing: {
          what: 'Distance between neighbouring positions along the path.',
          more: { article: 'clones', anchor: 'rows' },
        },
        by: {
          what: 'Spacing fixes the distance between positions; Count spreads a number of them evenly.',
          more: { article: 'clones', anchor: 'rows' },
        },
        flip: {
          what: 'Adds a mirror image of every instance above, across the line; the axis is the coordinate that changes side.',
          more: { article: 'clones', anchor: 'mirror' },
        },
        turn: {
          what: 'Off: the copies keep the direction of the original, only their place is mirrored.',
          more: { article: 'clones', anchor: 'mirror' },
        },
        about: {
          what: 'Where the mirror line is: the part’s centre, an item’s centre (it follows the item) or a coordinate.',
          more: { article: 'clones', anchor: 'mirror' },
        },
        reference: {
          what: 'The line runs through the centre of this item’s footprint.',
          more: { article: 'clones', anchor: 'mirror' },
        },
        at: {
          what: 'The mirror line’s coordinate, from the face’s origin.',
          more: { article: 'clones', anchor: 'mirror' },
        },
      },
      countError: 'Enter a whole number from 1 to 100.',
      skipped: 'Skipped',
      restoreChip: (n: number) => `Restore clone ${n}`,
      addToSource: 'Add to source…',
      /** RL10: the menu's disabled entry; `noneToAddHint` is its reason. */
      noneToAdd: 'Nothing to add',
      noneToAddHint: 'No other operation on this face can join the source.',
      removeFromSource: (name: string) => `Remove ${name} from the source`,
      removeLastSource: 'Remove the Clones instead: a Clones needs a source.',
      sourceList: 'Source items',
      warnings: 'Warnings',
      skipThem: 'Skip them',
      placeAgain: 'Place again',
      // instances
      instanceTitle: (n: number, clones: string) => `Clone ${n} of ${clones}`,
      position: 'Position',
      at: (u: string, v: string) => `u ${u}, v ${v}`,
      skipThis: 'Skip this clone',
      restore: 'Restore',
      /** RL10: the instance inspector's state labels (and `skipped`), each with its (i). */
      skippedHint: 'This clone is skipped: nothing is cut here.',
      duplicate: 'Duplicate position',
      duplicateHint: 'This position is on an earlier instance: nothing is cut here.',
      cloneOf: 'Clone of',
      /** RL10: a label: value, no sentence. */
      followsTool: (name: string) => `Tool: from ${name}`,
      instanceGroup: (op: string, n: number) => `${op} · ${n}`,
      readOnly: (clones: string) => `Part of ${clones}: change it in the source or the Clones.`,
      instanceRow: (
        n: number,
        state: 'clone' | 'skipped' | 'duplicate' | 'onLine',
        mirrored = false,
      ) =>
        state === 'clone'
          ? `Clone ${n}${mirrored ? ', mirrored' : ''}`
          : state === 'skipped'
            ? `Clone ${n}, skipped`
            : state === 'onLine'
              ? `Clone ${n}, on the mirror line`
              : `Clone ${n}, same spot as an earlier clone`,
      onLine: 'On the mirror line',
      onLineHint: 'This mirror image is its own original, on the mirror line: nothing more is cut.',
      skipLabel: 'Skip',
      restoreLabel: 'Restore',
      skipN: (n: number) => `Skip clone ${n}`,
      restoreN: (n: number) => `Restore clone ${n}`,
      // the clone path in the viewport
      markerLabel: (n: number, where: string, skipped: boolean) =>
        `${n === 1 ? 'Source' : `Clone ${n}`} at ${where}${skipped ? ', skipped' : ''}`,
      hintSkip: (n: number) => `Clone ${n} · click to skip`,
      hintRestore: 'Skipped · click to restore',
      sourceHint: 'The source can’t be skipped.',
      announceSkip: (n: number, skipped: boolean) =>
        skipped ? `Clone ${n} skipped.` : `Clone ${n} restored.`,
      summary: (name: string, instances: number, skipped: number) =>
        `${name}: ${instances === 1 ? '1 instance' : `${instances} instances`}, ${skipped} skipped.`,
      selectedInstance: (n: number, source: string) => `Selected: clone ${n} of ${source}.`,
      draftSummary: (instances: number) =>
        `New Clones draft: ${instances === 1 ? '1 instance' : `${instances} instances`}.`,
    },
    hole: {
      group: 'Hole',
      type: 'Type',
      types: {
        simple: 'Simple',
        counterbore: 'Counterbore',
        countersink: 'Countersink',
        recessedCountersink: 'Recessed countersink',
        hexRecess: 'Hex nut recess',
      } as Record<string, string>,
      /** Short segment labels where five do not fit the inspector's width (the full name is the tip). */
      typesShort: { recessedCountersink: 'Recessed', hexRecess: 'Hex nut' } as Record<
        string,
        string
      >,
      fastener: 'Fastener',
      custom: 'Custom',
      purpose: 'Purpose',
      purposes: { clearance: 'Clearance', tapDrill: 'Tap drill' } as Record<string, string>,
      fit: 'Fit',
      fits: { close: 'Close', normal: 'Normal', loose: 'Loose' } as Record<string, string>,
      diameter: 'Diameter',
      depth: 'Depth',
      through: 'Through',
      cbDiameter: 'Counterbore Ø',
      cbDepth: 'Counterbore depth',
      // a recessed countersink's cb* fields (hole-slots-and-round-corners.md § Inspector layout)
      recessDiameter: 'Recess Ø',
      recessDepth: 'Recess depth',
      // a slotted (long) hole (H3, hole-slots-and-round-corners.md § Inspector layout)
      slotted: 'Slotted',
      // DF602: the top-edge chamfer (design-v0.4.md § Top-edge chamfer)
      chamfer: 'Top chamfer',
      chamferWidth: 'Chamfer width',
      chamferAngle: 'Chamfer angle',
      slotLength: 'Slot length',
      rotation: 'Rotation',
      overall: 'Overall',
      csDiameter: 'Countersink Ø',
      csAngle: 'Countersink angle',
      headSink: 'Head sink',
      // stepped countersink (F7, D41)
      csMethod: 'Countersink method',
      csMethods: { chamfer: 'Chamfer mill', stepped: 'Stepped' } as Record<string, string>,
      csStepdown: 'Stepdown',
      // the hex nut recess (DF180, hex-recess.md § UI)
      hexAcrossFlats: 'Across flats',
      hexDepth: 'Recess depth',
      hexRotation: 'Hex rotation',
      hexCornerRadius: 'Corner radius',
      /** Under the hex recess's corner tool field (RL10: a label, the sentence its (i)). */
      hexCorner: 'Corners only',
      hexCornerHint:
        "Cuts only the corners the main tool cannot reach (Plan's roughing pass; remove it there to cut it all).",
      /** Under the countersink's tool field when stepped (ui.md § Hole inspector); RL10: labels. */
      sharedTool: {
        same: 'One tool',
        pending: 'One tool on Apply',
        other: 'Own end mill',
      },
      /** The (i) of each `sharedTool` label. */
      sharedToolHint: {
        same: 'Same end mill as the drill: one tool, no tool change.',
        pending: "Takes the drill's end mill on Apply: one tool, no tool change.",
        other:
          'Stepped with its own end mill: the plan changes tools between bore and countersink.',
      },
      aboutCountersinkTool: 'About the countersink tool',
      center: 'Position',
      on: 'On',
      // the hole inspector (U2, ui.md § Hole inspector)
      groups: {
        position: 'Position',
        type: 'Type',
        fastener: 'Fastener',
        sizes: 'Sizes',
        defaults: 'Defaults',
        tools: 'Tools',
      },
      size: 'Size',
      bottom: 'Bottom',
      tapDrillSimple: 'A tap drill hole is a simple hole: change the type to Simple first.',
      /** DF229 HL6: the fields' help tips, by field (the size fields by their key). */
      tips: {
        on: {
          what: 'The [[face-target|face]] the hole is drilled into: the stock top, a floor or a side.',
          more: { article: 'face-target' },
        },
        center: {
          what: 'Where the hole’s centre is, from the face’s origin.',
          more: { article: 'bolt-hole' },
        },
        type: {
          what: 'Simple, [[counterbore]], [[countersink]], recessed countersink (a countersink in a flat recess) or a hex nut recess.',
          more: { article: 'bolt-hole', anchor: 'hole-types' },
        },
        size: {
          what: 'The screw size; it fills the diameter and the head sizes from the fastener table. Custom keeps your sizes.',
          typical: 'M3–M6 on hobby parts',
          more: { article: 'bolt-hole', anchor: 'sizes-from-the-fastener-table' },
        },
        purpose: {
          what: 'Clearance: the screw passes through. [[tap-drill|Tap drill]]: the hole is threaded afterwards with a tap.',
          more: { article: 'bolt-hole', anchor: 'clearance-or-tap-drill' },
        },
        fit: {
          what: 'How much larger than the screw the [[clearance-hole|clearance hole]] is ([[fit-class|fit class]]).',
          typical: 'M4: close 4.3 · normal 4.5 · loose 4.8 mm',
          more: { article: 'bolt-hole', anchor: 'clearance-or-tap-drill' },
        },
        slotted: {
          what: 'Makes a long hole for adjustment, cut as round pockets; a countersink follows its outline.',
          more: { article: 'bolt-hole', anchor: 'slotted-holes' },
        },
        chamfer: {
          what: 'A [[chamfer]] on the hole’s top edge (a counterbore’s rim), cut after the hole as a separate Chamfer is; every clone has it too.',
          more: { article: 'bolt-hole', anchor: 'hole-types' },
        },
        chamferWidth: {
          what: 'Width of the bevel at the face.',
          typical: '0.5–1 mm',
          more: { article: 'bolt-hole', anchor: 'hole-types' },
        },
        chamferAngle: {
          what: 'The bevel’s [[v-angle|included angle]]: the V-bit’s.',
          typical: '90°',
          more: { article: 'bolt-hole', anchor: 'hole-types' },
        },
        diameter: {
          what: 'Size of the hole the screw passes through or is threaded into.',
          typical: 'M3 3.4 · M4 4.5 · M5 5.5 mm (normal fit)',
          more: { article: 'bolt-hole', anchor: 'sizes-from-the-fastener-table' },
        },
        depth: {
          what: 'How deep a blind hole goes below the face.',
          more: { article: 'bolt-hole', anchor: 'hole-types' },
        },
        bottom: {
          what: 'Through cuts past the stock bottom; Flat leaves a flat floor; Drill point leaves the drill’s cone.',
          more: { article: 'bolt-hole', anchor: 'hole-types' },
        },
        cbDiameter: {
          what: 'Size of the [[counterbore]]: a little over the screw head.',
          typical: 'M3 6.5 · M4 8 · M5 10 mm',
          more: { article: 'counterbore' },
        },
        cbDepth: {
          what: 'How deep the counterbore goes: the head height plus the head sink.',
          typical: 'M3 3 · M4 4 · M5 5 mm',
          more: { article: 'counterbore' },
        },
        recessDiameter: {
          what: 'Size of the flat recess the countersink sits in.',
          more: { article: 'bolt-hole', anchor: 'hole-types' },
        },
        recessDepth: {
          what: 'How deep the flat recess goes; the countersink starts at its floor.',
          more: { article: 'bolt-hole', anchor: 'hole-types' },
        },
        csDiameter: {
          what: 'Size of the [[countersink]] at the face: about the screw head’s.',
          typical: 'M3 6.7 · M4 9 · M5 11.2 mm',
          more: { article: 'countersink' },
        },
        csAngle: {
          what: 'The cone’s [[v-angle|included angle]]: the screw head’s and the tool’s.',
          typical: '90° (metric) · 82° (inch)',
          more: { article: 'countersink' },
        },
        csMethod: {
          what: 'Chamfer mill cuts the cone with a V-bit; Stepped cuts it in small steps with an end mill.',
          more: { article: 'countersink', anchor: 'stepped' },
        },
        csStepdown: {
          what: 'Height of each step of a stepped countersink; smaller is smoother and slower.',
          typical: '0.1–0.3 mm',
          more: { article: 'countersink', anchor: 'stepped' },
        },
        headSink: {
          what: 'How far the head sits below the face when sizes are filled from the table.',
          typical: '0–0.5 mm',
          more: { article: 'bolt-hole', anchor: 'defaults' },
        },
        defaults: {
          what: 'Values used when the sizes are filled from the fastener table.',
          more: { article: 'bolt-hole', anchor: 'defaults' },
        },
        hexAcrossFlats: {
          what: 'Width of the nut recess [[across-flats|across flats]]: the nut’s, plus a little clearance.',
          typical: 'M3 5.5 · M4 7 · M5 8 mm',
          more: { article: 'bolt-hole', anchor: 'hex-nut-recess' },
        },
        hexDepth: {
          what: 'How deep the nut recess goes: the nut’s height.',
          typical: 'M3 2.4 · M4 3.2 · M5 4.7 mm',
          more: { article: 'bolt-hole', anchor: 'hex-nut-recess' },
        },
        hexRotation: {
          what: 'Turns the hexagon about the hole’s centre.',
          unset: '0°',
          more: { article: 'bolt-hole', anchor: 'hex-nut-recess' },
        },
        hexCornerRadius: {
          what: 'Radius of the tool that cuts the hexagon’s corners; a tool of at most this radius fits.',
          typical: '0.5–1 mm',
          more: { article: 'bolt-hole', anchor: 'hex-nut-recess' },
        },
        slotLength: {
          what: 'Travel between the slot’s end centres.',
          typical: '5–20 mm',
          more: { article: 'bolt-hole', anchor: 'slotted-holes' },
        },
        rotation: {
          what: 'Turns the slot about the hole’s centre.',
          unset: '0°',
          more: { article: 'bolt-hole', anchor: 'slotted-holes' },
        },
        overall: {
          what: 'Slot length plus the diameter: the slot end to end.',
          more: { article: 'bolt-hole', anchor: 'slotted-holes' },
        },
      },
      /** The closed Defaults accordion's summary (DF110): head sink, a stepped countersink's stepdown. */
      defaultsSummary: (headSink: string | undefined, stepdown: string | undefined) =>
        [
          `Head sink ${headSink ?? '0'}`,
          ...(stepdown === undefined ? [] : [`stepdown ${stepdown}`]),
        ].join(' · '),
      showDefaults: 'Show defaults',
      hideDefaults: 'Hide defaults',
      sourcesLabel: 'Sizes from',
      sourceWhat: { close: 'close', normal: 'normal', loose: 'loose' } as Record<string, string>,
      /** Refill toast: "Sizes set from M4 (2 entered sizes replaced)". */
      refilled: (size: string, n: number) =>
        `Sizes set from ${size} (${n === 1 ? '1 entered size' : `${n} entered sizes`} replaced)`,
      useTable: (source: string) => `Use ${source}`,
      roleLabel: (role: string) =>
        (
          ({
            drill: 'Drill',
            counterbore: 'Counterbore',
            countersink: 'Countersink',
            recess: 'Recess',
            slot: 'Slot',
            hex_roughing: 'Hex main tool',
            hex: 'Hex corners',
            chamfer: 'Top chamfer',
          }) as Record<string, string>
        )[role] ?? role[0]!.toUpperCase() + role.slice(1),
    },
  },

  stock: {
    title: 'Stock',
    setupTitle: 'Set up the part',
    /** DF308: the (i) the description sits behind. */
    setupInfo: 'About the stock',
    setupDescription:
      'Pick the stock the part is cut from. The part starts as the whole stock; operations remove material from it.',
    partName: 'Part name',
    defaultPartName: 'Part',
    /** DF12: the project name followed by " 1" ("Part 1" without a name). */
    firstPartName: (project: string) => `${project.trim() === '' ? 'Part' : project.trim()} 1`,
    /** DF13: one screen, the library stock optional. */
    fromLibrary: 'From library',
    notSelected: 'Not selected',
    /** DF48: the From library select with nothing to choose. */
    libraryEmpty: 'No stock in the library yet: Save to library adds one.',
    variantOf: (parent: string) => `Variant of ${parent}`,
    materialLocked: 'From the library stock. Choose Not selected to change the material.',
    saveToLibrary: 'Save to library',
    /** DF229 HL6: the Save to library button's control line while it is unavailable (HLQ3). */
    controlTips: { saveUnchanged: 'Matches the library stock · nothing to save' },
    saveTitle: 'Save to library',
    saveDescription: (name: string) =>
      `${name} is changed. Update it in the library, or keep it and save these sizes as a variant of it.`,
    updateStock: 'Update stock',
    saveVariant: 'Save as variant',
    variantName: (parent: string, summary: string) => `${parent} · ${summary}`,
    saveFailed: 'The stock was not saved to the library.',
    name: 'Stock name',
    /** DF96: a block's automatic name (`stockName`, shared with the Library window). */
    defaultName: libraryMessages.stock.defaultName,
    length: 'Length (X)',
    width: 'Width (Y)',
    thickness: 'Thickness (Z)',
    material: 'Material',
    materialName: 'Material name',
    materialClass: 'Material class',
    classes: {
      softwood: 'Softwood',
      hardwood: 'Hardwood',
      sheetGood: 'Sheet good',
      plastic: 'Plastic',
      aluminum: 'Aluminium',
      brass: 'Brass',
      steel: 'Steel',
      other: 'Other',
    } satisfies Record<MaterialClass, string>,
    create: 'Create part',
    /** DF95: the Stock dialog of an existing part edits its stock. */
    update: 'Update stock',
    editTitle: 'Change the stock',
    editNote:
      'Operations keep their values: one that no longer fits the new stock shows a warning; nothing is moved or clamped.',
    summary: (l: string, w: string, t: string) => `${l} × ${w} × ${t}`,
    material_: (name: string) => `Material: ${name}`,
    /**
     * Stock and part PF2 (docs/conventions/ui.md#stock-dialog-df11df13): the part's frame on the
     * stock, the dialog's Part group. Its labels differ from the stock's sizes (one dialog).
     */
    part: {
      group: 'Part',
      length: 'Part length (X)',
      width: 'Part width (Y)',
      position: 'Position',
      positions: { centred: 'Centred', corner: 'At corner' },
      cornerX: 'Corner X',
      cornerY: 'Corner Y',
      /** `frameCut`: a part with cut operations keeps its place (cut-state.md). */
      locked: 'Already cut on this stock: clear the cut marks to move the part',
      tips: {
        length: {
          what: 'The [[stock-setup#the-part-on-the-stock|part frame]] along X: the region of the stock kept for the part.',
          why: 'The waste around it is free for entries, lead-ins and clamps.',
          typical: 'The stock less 9 mm (0.35″) per side',
          more: { ...DESIGN_ARTICLES.stock, anchor: 'the-part-on-the-stock' },
        },
        width: {
          what: 'The part frame along Y.',
          typical: 'The stock less 9 mm (0.35″) per side',
          more: { ...DESIGN_ARTICLES.stock, anchor: 'the-part-on-the-stock' },
        },
        position: {
          what: 'Where the part sits on the stock: centred, or its front-left corner at X and Y.',
          why: 'Part zero is that corner: operations move with it.',
          more: { ...DESIGN_ARTICLES.stock, anchor: 'the-part-on-the-stock' },
        },
        corner: {
          what: "The part's front-left corner, from the stock's front-left corner.",
          more: { ...DESIGN_ARTICLES.stock, anchor: 'the-part-on-the-stock' },
        },
      } satisfies Record<string, HelpTip>,
    },
    /**
     * DF229 HL6: the Stock dialog's help tips; the size and material fields share the Library
     * stock form's (libraryMessages.stock.tips).
     */
    tips: {
      fromLibrary: {
        what: 'Copies a Library [[stock]] block into the part; the part keeps its own copy.',
        unset: 'Not selected: sizes and material typed for this part alone',
        more: { ...DESIGN_ARTICLES.stock, anchor: 'from-the-library' },
      },
      length: libraryStockTips.length,
      width: libraryStockTips.width,
      thickness: libraryStockTips.thickness,
      diameter: libraryStockTips.diameter,
      materialName: libraryStockTips.materialName,
      materialClass: libraryStockTips.materialClass,
    } satisfies Record<string, HelpTip>,
  },

  /** The part-setup toolbar group and its dialogs (D45, ui.md § Design sidebar and setup dialogs). */
  setup: {
    toolbar: 'Part setup',
    stock: 'Stock',
    shapes: 'Shapes',
    reference: 'Reference',
    done: 'Done',
    stockDescription: 'The block the part is cut from.',
    /** DF95: the Stock dialog of a part edits its stock. */
    /** DF308: the (i) the Stock dialog's description sits behind. */
    stockEditInfo: 'About the stock',
    stockEditDescription:
      'The block the part is cut from. Change its size or material; Undo takes the change back.',
    /** "Choose one" only while there is one to choose (DF48). */
    shapesDescription: (any: boolean) =>
      any
        ? 'Outlines that pockets and profiles can cut. Choose one to edit it.'
        : 'Outlines that pockets and profiles can cut.',
    part: 'Part',
    size: 'Size (X × Y × Z)',
    material: 'Material',
    materialValue: (name: string, cls: string) => (name === cls ? name : `${name} (${cls})`),
    copyNote: 'The part keeps its own copy of the stock; library changes do not change it.',
    showPart: 'Show part',
    noPart: 'Set up the stock first: every part starts from a stock block.',
    setUpStock: 'Set up stock…',
    emptyTitle: 'Set up the stock',
    /** PF2: a framed part's size follows the stock's ("Stock: 140 × 100 × 18 · Part 120 × 80 · Birch"). */
    readout: (summary: string, material: string | undefined, part?: string) =>
      `Stock: ${summary}${part === undefined ? '' : ` · Part ${part}`}${material === undefined ? '' : ` · ${material}`}`,
    cancel: 'Cancel',
  },

  /** The part menu (split parts S0, ui.md § Part menu): switch, add and remove parts. */
  parts: {
    /** The part row's context menu (split parts 4a polish). */
    rowMenu: (part: string) => `Actions for ${part}`,
    menu: 'Parts',
    group: 'Parts',
    switchTo: (name: string) => `Show ${name}`,
    newPart: 'New part…',
    newTitle: 'New part',
    newDescription: 'Another part of this project, cut from its own block.',
    newInfo: 'About new parts',
    /** PF5: a part on the shown part's stock (shared stock). */
    newOnStock: 'New part on this stock…',
    newOnStockTitle: 'New part on this stock',
    newOnStockDescription: 'Another part cut from the same block, beside the parts on it.',
    newOnStockInfo: 'About several parts on one stock',
    /** "On Birch plywood 600 × 400 × 18": the parts of one shared stock in the part menu. */
    sharedGroup: (stock: string) => `On ${stock}`,
    splitStock: "Split: the pieces are cut from their own blanks, so this stock isn't shared.",
    /** The new part's stock in its dialog (read-only). */
    stock: 'Stock',
    /** The Stock dialog of a part on a shared stock. */
    sharedNote: (names: string) => `Shared with ${names}: a change is theirs too.`,
    /** "<project> <n>" with the first number no part uses yet. */
    nextName: (project: string, used: readonly string[]) => {
      const base = project.trim() === '' ? 'Part' : project.trim()
      let n = used.length + 1
      while (used.includes(`${base} ${n}`)) n += 1
      return `${base} ${n}`
    },
    remove: (name: string) => `Remove ${name}`,
    inUse: (plan: string) => `${plan} is in use; archive it in Plan first.`,
    confirmTitle: (name: string) => `Remove ${name}?`,
    confirmDescription: (plans: number) =>
      `Its ${plans === 1 ? 'plan is' : `${plans} plans are`} removed too. Undo brings both back.`,
    confirmAction: 'Remove part',
    count: (n: number) => (n === 1 ? '1 part' : `${n} parts`),
    /** DF135 Q199 (cut-state.md § A new blank): the part's already-cut marks, all at once. */
    clearCut: 'Clear cut marks',
    clearCutDescription:
      'For a new blank: every operation is cut again. Undo brings the marks back.',
    noCut: 'Nothing in this part is marked already cut.',
    cutCleared: (n: number) => (n === 1 ? 'Cleared 1 cut mark' : `Cleared ${n} cut marks`),
  },

  /** Split parts 4a (ui.md § Split part): the split editor, its preview and read-only pieces. */
  split: {
    title: 'Split',
    /** Why a part cannot be split (core split/refusals.ts), by rule: title, sentence, menu reason. */
    refused: {
      /** An old split of a framed part: nothing of it changes before it is remade. */
      splitFramed: {
        title: 'Pieces in the wrong place',
        description:
          'The lines of this split count from the stock, so its pieces have their holes in the wrong place. Remake the pieces first: every cut stays where it is.',
      },
      /** DF1532 (docs/architecture/library.md#shape-df1532). */
      splitBar: {
        title: 'Round bar',
        description: 'A round bar cannot be split yet. Use a block as the stock.',
        editDescription:
          'This part is split, and a round bar cannot be split yet. Remove the split first, or keep the block.',
      },
      splitSlope: {
        title: 'Part with a slope',
        description:
          'A part with cuts on a slope cannot be split yet: pieces do not take them. Disable those cuts, or design the pieces as parts of their own.',
        editDescription:
          'This part is split, and its pieces do not take cuts on a slope yet. Remove the split first, or keep the cut flat.',
      },
    },
    action: 'Split part…',
    actionDescription: 'Cut this part from several blanks: pieces follow the part.',
    lines: 'Lines',
    levels: 'Levels',
    lineAt: (axis: 'x' | 'y') => `Line at ${axis.toUpperCase()}`,
    levelAt: 'Level at Z',
    addLine: (axis: 'x' | 'y') => `Add line at ${axis.toUpperCase()}`,
    addLevel: 'Add level',
    removeLine: (axis: 'x' | 'y', at: string) => `Remove line at ${axis.toUpperCase()} ${at}`,
    removeLevel: (at: string) => `Remove level at Z ${at}`,
    /** Split lines as shapes (split parts 4e). */
    addCurvedLine: 'Add curved line',
    addLineAlong: 'Line along shape',
    lineAlong: 'Line along shape',
    editLineShape: 'Edit shape',
    removeShapeLine: (shape: string) => `Remove line along ${shape}`,
    curveName: (n: number) => `Split curve ${n}`,
    margin: 'Blank margin',
    /** Keys on lines (split parts 4b-2). */
    lineJoint: 'Lines joined by',
    jointPuzzle: 'Puzzle',
    jointDovetail: 'Dovetail',
    /** Fingers and half laps (split parts 4d). */
    jointFinger: 'Finger',
    jointFingerDescription:
      'Interlocking fingers along the whole line, T-boned for the outline tool',
    jointHalfLap: 'Half lap',
    jointHalfLapDescription:
      'Each piece keeps half the thickness over an overlap; the upper piece is cut from its bottom',
    jointClearance: 'Joint clearance',
    fingerSettings: 'Finger settings',
    fingerSettingsSummary: (clearance: string, fingers: number | undefined) =>
      `clearance ${clearance}${fingers === undefined ? '' : ` · ${fingers === 1 ? '1 finger' : `${fingers} fingers`}`}`,
    /** "10 fingers · 26.1 mm wide · T-bones for the Ø6 mm outline tool" */
    fingerSummary: (n: number, width: string, tool: string) =>
      `${n === 1 ? '1 finger' : `${n} fingers`} · ${width} mm wide · T-bones for the Ø${tool} mm outline tool`,
    /** RL10: labels; `noFitHint` is their (i). */
    noFingers: 'No fingers fit yet',
    lapSettings: 'Lap settings',
    lapSettingsSummary: (clearance: string, length: string | undefined) =>
      `clearance ${clearance}${length === undefined ? '' : ` · lap ${length} mm`}`,
    /** "1 half lap · 36 mm overlap · the upper piece is cut from its bottom (a flip)" */
    lapSummary: (n: number, length: string) =>
      `${n === 1 ? '1 half lap' : `${n} half laps`} · ${length} mm overlap · the upper piece is cut from its bottom (a flip)`,
    noLaps: 'No half lap fits yet',
    clearance: 'Key clearance',
    keyCount: (n: number) => (n === 1 ? '1 key' : `${n} keys`),
    /** "2 keys · neck 18 mm · Ø6.3 mm tool or smaller" */
    keySummary: (n: number, neck: string, tool: string) =>
      `${n === 1 ? '1 key' : `${n} keys`} · neck ${neck} mm · needs a tool of Ø${tool} mm or smaller (the outline's)`,
    noKeys: 'No key fits yet',
    noFitHint: 'See the findings under each line.',
    aboutJoints: 'About the joints that fit',
    /** The joints' settings, collapsed once set (U9 Q131): their disclosure and summary. */
    keySettings: 'Key settings',
    keySettingsSummary: (clearance: string, keys: number | undefined) =>
      `clearance ${clearance}${keys === undefined ? '' : ` · ${keys === 1 ? '1 key' : `${keys} keys`}`}`,
    dowelSettings: 'Dowel settings',
    dowelSettingsSummary: (diameter: string, depth: string, holes: number) =>
      `Ø${diameter} · ${depth} deep · ${holes === 1 ? '1 hole' : `${holes} holes`}`,
    /** Test fit coupon (split parts 4b-3). */
    testFit: 'Test fit…',
    testFitOne: (c: string) => `One coupon at ${c}`,
    testFitSeveral: (cs: readonly string[]) => `${cs.length} coupons: ${cs.join(', ')}`,
    /** Dowels on levels (split parts 4b). */
    levelJoint: 'Levels joined by',
    jointButt: 'Butt',
    jointDowels: 'Dowels',
    dowelDiameter: 'Dowel Ø',
    dowelDepth: 'Hole depth',
    dowelCount: (n: number) => (n === 1 ? '1 dowel' : `${n} dowels`),
    positions: (n: number) => `Dowel positions (${n})`,
    dowelAt: (k: number, axis: 'x' | 'y') => `Dowel ${k} ${axis.toUpperCase()}`,
    dowelLevel: (k: number, level: string) => `Dowel ${k} · level at Z ${level}`,
    removeDowel: (k: number) => `Remove dowel ${k}`,
    placeAgain: 'Place dowels again',
    remove: 'Remove split',
    /** DF110 S4: the Joints and Blanks accordions of the split editor and their summaries. */
    joints: 'Joints',
    jointsSummary: (lines: string | undefined, levels: string | undefined) =>
      [
        ...(lines === undefined ? [] : [`Lines ${lines}`]),
        ...(levels === undefined ? [] : [`Levels ${levels}`]),
      ].join(' · '),
    blanks: 'Blanks',
    blanksSummary: (margin: string, useStocks: boolean) =>
      `Margin ${margin} · ${useStocks ? 'library stocks' : 'own blocks'}`,
    /** RL10: a label; `noCutsHint` is its (i). */
    noCuts: 'No lines or levels yet',
    noCutsHint: 'Without lines or levels the part is one piece.',
    pieces: (n: number) => (n === 1 ? '1 piece' : `${n} pieces`),
    preview: 'Split preview',
    top: 'Top',
    front: 'Front',
    /** "3 · 135 × 98.5 × 40 · own blank", "3 · 200 × 100.1 × 40 · Block 200 × 100.1 × 40" */
    chip: (n: number, size: string, blank: string) => `${n} · ${size} · ${blank}`,
    /** The blank of a row of piece chips (U9 Q132): "135 × 98.5 × 40 mm · own blank" */
    blankLine: (size: string, blank: string) => `${size} · ${blank}`,
    ownBlank: 'own blank',
    /** Blanks on library stocks (split parts 4c). */
    turned: (name: string) => `${name} · turned`,
    blankAuto: 'Automatic',
    blankAutoDescription:
      'The smallest library stock of the material class that holds the piece, if "Use library stocks" is on; else its own block.',
    blankOwn: 'Own block',
    blankOwnDescription: 'A block of the piece’s size plus the margins.',
    blankStocks: 'Library stocks that hold it',
    blankStock: (name: string, turned: boolean) => (turned ? `${name} (turned)` : name),
    noStockHolds: 'No library stock of this material class holds it',
    useStocks: 'Use library stocks',
    fit: 'Split to fit…',
    fitNoStocks: 'No library stock of this material class yet',
    pieceTitle: 'Piece',
    /** `of` undefined: the pieces have numbers of their own, which is no count. */
    pieceOf: (n: number, of: number | undefined, source: string) =>
      of === undefined ? `Piece ${n} of ${source}` : `Piece ${n} of ${of} of ${source}`,
    /** An old split of a framed part: its finding's action. */
    remake: 'Remake pieces at the same cuts',
    fromStock: 'Lines count from the stock',
    fromStockHint:
      'This split is from before its lines counted from the part. The holes of its pieces are in the wrong place, so nothing of it can be edited. Remaking keeps every cut where it is in the stock and puts the holes right; plans of the pieces then need an update.',
    editSplit: 'Edit the split',
    /** Detach (split parts 4d). */
    detach: 'Detach',
    detachDescription:
      'Make this piece a plain part you can edit; the split no longer makes or changes it. Undo brings it back.',
    /** RL10: the piece navigator's label; `readOnly` is its (i) (and the menu's reason). */
    readOnlyShort: 'Read-only piece',
    readOnly: (source: string) => `Read-only: this piece follows ${source}.`,
    /** RL10: a piece operation's label; the `…Hint` is its (i). */
    fromSource: (source: string) => `From ${source}`,
    fromSourceHint: (op: string, source: string) => `${op} comes from ${source}. Edit it there.`,
    generated: 'Made by the split',
    generatedHint: (op: string) => `${op} is made by the split. Edit the split to change it.`,
    aboutPieceOperation: 'About this operation',
    showInSource: (source: string) => `Show in ${source}`,
    confirmTitle: 'Remove pieces with plans?',
    confirmDescription: (plans: number) =>
      `${plans === 1 ? 'A plan of a removed piece is' : `${plans} plans of removed pieces are`} removed too. Undo brings them back.`,
    confirmAction: 'Remove pieces',
    noStock: 'The part has no stock yet.',
    cutFindings: (n: number) => (n === 1 ? '1 finding' : `${n} findings`),
    moreFindings: (n: number) => `${n} more in Warnings`,
    viewportSummary: (pieces: number, cut: string | undefined) =>
      `Split preview: ${pieces === 1 ? '1 piece' : `${pieces} pieces`} pulled apart.${cut === undefined ? '' : ` ${cut}.`} Drag a line or level to move it, or edit it in the Split section.`,
    /**
     * DF229 HL6: the split editor's help tips (docs/conventions/info-tips.md#copy-rules), by
     * field; the explanation is the Split parts article behind More ›.
     */
    tips: {
      group: {
        what: 'Cuts the part from several blanks; each [[split-parts#pieces|piece]] is a part of its own.',
        why: 'Edit this part: the pieces follow it.',
        more: { article: 'split-parts' },
      },
      lineAt: {
        what: 'Where a vertical split line crosses the part, in the part’s X or Y.',
        why: 'Drag it in Top, or type the value.',
        typical: 'Mid-span · just short of the stock or travel',
        more: { article: 'split-parts', anchor: 'lines-and-levels' },
      },
      lineAlong: {
        what: 'The open shape a curved split line follows, from edge to edge.',
        why: 'Edit shape opens it in the [[shape-editor|Shape Editor]].',
        more: { article: 'split-parts', anchor: 'lines-and-levels' },
      },
      levelAt: {
        what: 'Z of a horizontal split level, below the stock top (0); the layers are cut from separate boards and glued.',
        typical: '−40 mm for 80 mm in two 40 mm boards',
        more: { article: 'split-parts', anchor: 'lines-and-levels' },
      },
      lineJoint: {
        what: 'How the pieces meet at the lines: butt, a [[puzzle-joint|puzzle]] or dovetail key, [[finger-joint|fingers]] or a [[half-lap-joint|half lap]].',
        more: { article: 'split-parts', anchor: 'joints-on-lines' },
      },
      clearance: {
        what: 'Gap cut on the socket side only; the knob keeps its size.',
        why: 'Tune it on a test fit before the real cut.',
        typical: '0.1–0.3 mm · 0.15 mm unless set',
        more: { article: 'split-parts', anchor: 'clearance' },
      },
      jointClearance: {
        what: 'Gap cut on one side of each finger or lap; the other piece keeps its size.',
        why: 'Tune it on a test fit before the real cut.',
        typical: '0.1–0.3 mm · 0.15 mm unless set',
        more: { article: 'split-parts', anchor: 'clearance' },
      },
      levelJoint: {
        what: 'How the layers meet at the levels: a glued butt joint or a [[dowel-joint|dowel joint]].',
        more: { article: 'split-parts', anchor: 'dowels-on-levels' },
      },
      dowelDiameter: {
        what: 'Diameter of the dowels; each hole is drilled 0.2 mm larger.',
        why: 'The upper piece is drilled from its bottom, a flip.',
        typical: '6 or 8 mm · 3–10 mm common',
        more: { article: 'split-parts', anchor: 'dowels-on-levels' },
      },
      dowelDepth: {
        what: 'Depth of each dowel hole in each of the two pieces.',
        typical: '16 mm for 6 mm dowels (2.5 × Ø + 1 mm)',
        more: { article: 'split-parts', anchor: 'dowels-on-levels' },
      },
      dowelAt: {
        what: 'Where one dowel hole sits on the glue face, in the part’s X or Y.',
        why: 'A level whose last hole is removed gets new holes.',
        more: { article: 'split-parts', anchor: 'dowels-on-levels' },
      },
      margin: {
        what: 'Extra stock round each piece, per side, for holding it and for the outline cut.',
        typical: '5 mm unless set · at least the tool Ø + 2 mm',
        more: { article: 'split-parts', anchor: 'blanks' },
      },
      useStocks: {
        what: 'Cuts each piece from the smallest Library [[stock]] of the material class that holds it.',
        why: 'A thicker board is faced down; off, each piece gets its own block.',
        more: { article: 'split-parts', anchor: 'blanks' },
      },
    },
    /** DF229 HL6 (HLQ3 (a)): the split's control tooltip lines, no full stop. */
    controlTips: {
      split: 'Cuts it from several blanks · the pieces follow',
      addCurvedLine: 'A new open shape across the part, edited in the Shape Editor',
      lineAlong: 'Along an open shape of this part, edge to edge',
      fit: 'Fewest lines and levels so each piece fits a stock',
      testFit: 'A two-piece coupon to cut on scrap and try',
      placeAgain: 'New holes over every glue face, clear of features',
      detach: 'A plain part · the split no longer changes it',
      chip: 'Choose its blank',
    },
  },

  /** Drag to reorder and Alt+↑/↓ in the design lists (D45, ui.md § Reordering lists). */
  reorder: {
    grip: 'Drag to reorder (Alt+↑/↓)',
    /** "Moved Profile 1 to position 1 of 3." */
    moved: (name: string, position: number, of: number) =>
      `Moved ${name} to position ${position} of ${of}.`,
    surfaceFirst: (user: string, reference: string) =>
      `Not moved: ${user} uses ${reference}, which has to come before it.`,
    edgeFirst: (chamfer: string, edge: string) =>
      `Not moved: ${chamfer} chamfers an edge of ${edge}, which has to come before it.`,
    insideFeature: (feature: string) => `Not moved: that position is inside ${feature}.`,
    refused: (message: string) => `Not moved: ${message}`,
  },

  navigator: {
    operations: 'Operations',
    /**
     * The Operations header count's tooltip (DF44): the count is the list's rows, as shown; the
     * tooltip adds the operations in all when features hold more.
     */
    countTip: (rows: number, ops: number) =>
      rows === ops
        ? `${ops === 1 ? '1 operation' : `${ops} operations`} in design order.`
        : `${rows === 1 ? '1 row' : `${rows} rows`} in the list; ${ops === 1 ? '1 operation' : `${ops} operations`} in all, counting each hole's operations and every clone.`,
    listLabel: 'Operations in design order',
    /** DF1197: a side's list. */
    sideHeader: (side: string, count: number) => `${side} (${count})`,
    sideListLabel: (side: string) => `Operations in design order: ${side}`,
    empty: {
      title: 'No operations yet',
      // DF48: no "starting with facing" (wrong for sheet goods); features are offered too
      description: 'Add an operation or a feature to cut the stock.',
      addHole: 'Add bolt hole',
      /** DF98: every Add item is offered here too (add-items.ts). */
      addFillet: 'Add fillet',
      addPattern: 'Add pattern',
      addEngraving: 'Add engraved pattern',
      addText: 'Add text',
    },
    /** The row menu's Remove (DF16). */
    removeItem: 'Remove',
    /** The row menu's switch of a top-level row (DF106, design.md § Disabling operations and features). */
    disableItem: 'Disable',
    enableItem: 'Enable',
    /** The marker of a row that is off (DF106): its own, or following the item it builds on. */
    off: 'Off',
    offTitle: 'Disabled: kept here, left out of the 3D view, checks and Plan.',
    offFollows: 'Off: it builds on a disabled item. Enable that item to bring it back.',
    /** DF135 (cut-state.md § Marking): material already gone from the stock, whoever cut it. */
    markCut: 'Mark as already cut',
    unmarkCut: 'Mark as not cut',
    cut: 'Cut',
    cutTitle:
      'Already cut: the stock no longer has this material. Plans keep it as removed and export nothing for it.',
    /** DF135 C2: a mark set by a real run, with its date; changed since (Q198 as revised). */
    cutByRunTitle: (date: string) =>
      `Cut by a run on ${date}: the stock no longer has this material. Plans keep it as removed and export nothing for it.`,
    /** DF135 C3: the inspector's switch of the same mark. */
    cutField: 'Already cut',
    cutFieldInfo:
      'The stock no longer has this material (cut by a program, by hand, or there when the stock arrived). Plans keep it as removed and export nothing for it.',
    /** Onion skin: a cut profile whose skin still holds the part (docs/modes/onion-skin.md#run). */
    skinCut: 'Skin cut',
    skinCutInfo:
      'Off: the [[onion-skin|onion skin]] under the slot still holds the part, so plans cut only their skin pass. On: the part is free.',
    cutChanged: 'Changed',
    /** A Clones whose source kept its mark from before Make Clones (cut-state.md#marks-on-clones). */
    cutPartly: 'Partly cut',
    cutPartlyTip:
      'Its source was marked already cut before it went into this Clones; the copies are not. Switch on to mark every instance.',
    /** A refused toggle, never silent: the label, the reason behind the (i). */
    cutRefused: 'Not marked',
    cutInsideFeatureTip: (item: string, feature: string) =>
      `${item} is part of ${feature}: mark ${feature} instead.`,
    cutRefusedWhy: (why: string) => `Not marked: ${why}`,
    /** DF236 follow-up: the navigator's line for a refused mark (row menu, multi-selection). */
    cutNotChanged: (why: string) => `Mark not changed: ${why}`,
    /** The same for a refused Disable / Enable. */
    offNotChanged: (why: string) => `Not changed: ${why}`,
    /** RL10: the Already cut field's notes as labels; the `…Title` sentences join its (i). */
    cutByRun: (date: string) => `Cut by a run · ${date}`,
    cutChangedShort: (date: string) => `Changed since the run · ${date}`,
    /** C4: a recut unit (the run kept what it cut) is cut again for the difference only. */
    cutChangedTitle: (date: string, recut: boolean) =>
      recut
        ? `Changed since the run cut it on ${date}: plans cut only the difference to what the run cut.`
        : `Changed since the run cut it on ${date}: the stock still has the shape the run cut. Plans export nothing for it.`,
    actions: (name: string) => `Actions for ${name}`,
    /** The description of a row with a row menu (DF70: no action buttons on rows). */
    rowMenuHint: 'Right-click or Shift+F10 for actions.',
    warnings: (n: number) => (n === 1 ? '1 warning' : `${n} warnings`),
    failed: 'Evaluation failed here',
    removed: (name: string) => `Removed ${name}`,
    /** DF135: the multi-selection (ui.md § Multi-select in the Design navigator). */
    multi: {
      selected: (n: number) => `${n} items selected`,
      actions: (n: number) => `Actions for ${n} items`,
      names: 'Selected items',
      markCut: (n: number) => (n === 1 ? 'Mark 1 as already cut' : `Mark ${n} as already cut`),
      unmarkCut: (n: number) => (n === 1 ? 'Mark 1 as not cut' : `Mark ${n} as not cut`),
      disable: (n: number) => `Disable ${n}`,
      enable: (n: number) => `Enable ${n}`,
      remove: (n: number) => `Remove ${n} items`,
      removed: (n: number) => `Removed ${n} items`,
      /** A refused removal cancels the whole gesture. */
      refused: (why: string) => `Nothing removed: ${why}`,
      /** RL10: a blocked bulk action's reason chip; the reason is its (i) and description. */
      inUse: 'In use',
      aboutBlocked: (action: string) => `Why not ${action}`,
      /** RL10: the selection keys as a label; `hint` is its (i). */
      keys: 'Cmd-click · Shift-click · Esc',
      aboutKeys: 'About selecting several',
      usedBy: (user: string, used: string) =>
        `${user} uses ${used}. Select it too, or change it first.`,
      hint: 'Cmd-click or Ctrl-click a row to add or remove it, Shift-click for a range. Esc clears.',
    },
    undo: 'Undo',
    undoAlt: 'Undo with Ctrl or Cmd+Z',
    /** DF229 HL6 (HLQ3 (a)): the navigator's control tooltip lines, no full stop. */
    controlTips: {
      partRow: 'Shows the part · Shift+F10 for its menu',
      stockReadout: 'Opens the stock setup',
    },
  },

  inspector: {
    part: 'Part',
    partSummary: (n: number) => (n === 1 ? '1 operation' : `${n} operations`),
    /** RL10: the inspector without a part, a label; `noPartHint` is its (i). */
    noPart: 'No part',
    noPartHint: 'Set up the stock to start.',
    operation: (kind: string) => kind,
    name: 'Name',
    groups: {
      shape: 'Shape',
      position: 'Position',
      depth: 'Depth',
      corners: 'Corners',
      hole: 'Hole',
      slot: 'Slot',
      tabs: 'Tabs',
      /** What holds a profile's part: tabs or an onion skin. */
      hold: 'Hold',
      tolerance: 'Tolerance',
      tool: 'Tool',
      /** A profile's On, Side and Depth (DF110 target layout). */
      cut: 'Cut',
      /** DF145: a facing's Region (design.md § Facing region). */
      region: 'Region',
      /** DF234 LZ7: a mark's On and Fill (design-mark.md § UI). */
      mark: 'Mark',
      /** DF1359: a surface finish's On and Area (surface-finish.md § UI). */
      finish: 'Finish',
    },
    /** DF1359: what a surface finish covers (docs/modes/surface-finish.md#ui). */
    area: 'Area',
    /** DF1360: how a surface finish looks. */
    look: 'Finish',
    looks: { brushed: 'Brushed', perlage: 'Perlage' },
    grainAngle: 'Angle',
    /** DF234 LZ7: a mark (docs/modes/design-mark.md#ui). */
    mark: {
      /** The chip of laser work: the Add item, the inspector's header. */
      laser: 'Laser',
      fill: 'Fill',
      fills: { outline: 'Outline', fill: 'Fill' },
      /** Fill on open paths (`dfm.markFillOpen`): disabled with this reason. */
      fillOpen: 'open paths have no area to fill',
      /** DF1364: a fill beside open paths, and the list of a mark's shapes. */
      openPaths: 'Open paths',
      traced: (n: number) => `${n} · traced`,
      shapes: 'Drawn shapes',
      removeShape: 'Remove from mark',
      addShape: 'Add shape',
      addShapePlaceholder: 'Choose…',
      addShapeFull: (max: number) => `Up to ${max} shapes`,
    },
    /** DF145: a facing's region (design.md § Facing region). */
    region: 'Region',
    regions: { whole: 'Whole face', band: 'Band', shape: 'Shape' },
    bandEdge: 'From edge',
    /** Edges in the face frame of `on`, with the axis end they are at ("Front (Y min)"). */
    bandEdges: (edge: 'front' | 'back' | 'left' | 'right', u: string, v: string) =>
      ({
        front: `Front (${v} min)`,
        back: `Back (${v} max)`,
        left: `Left (${u} min)`,
        right: `Right (${u} max)`,
      })[edge],
    bandWidth: 'Width',
    /**
     * Closed accordions' summaries (inspector-layout.md § Accordions): the values that matter, so
     * nothing hides silently.
     */
    summaries: {
      corners: (corner: string | undefined, floor: string, round = false) =>
        corner === undefined
          ? `Floor r ${floor}`
          : `r ${corner}${round ? ' (Round)' : ''} · Floor r ${floor}`,
      tabs: (count: string, entered: number | undefined) =>
        entered !== undefined ? `${entered} entered` : count === '1' ? '1 tab' : `${count} tabs`,
      skin: (thickness: string) => `Skin ${thickness}`,
    },
    /** The More row of the Tabs group: the entered positions ("Add tab" while there are none). */
    tabPositions: 'Tab positions',
    generalTolerance: 'General tolerance (length)',
    /** The empty field's placeholder: no scope sets one, so untoleranced lengths are exact. */
    generalToleranceNone: 'None: lengths are exact',
    /** DF97: the field's presets (ui.md § General tolerance presets). */
    tolerancePresets: 'Common tolerances',
    tolerancePreset: (source: string, units: 'mm' | 'inch') =>
      units === 'mm' ? `±${source} mm` : `±${source}"`,
    toleranceUse: {
      precision: 'Precision fits in metal',
      fine: 'Fine: metal parts',
      standard: 'Standard CNC work',
      woodPlastic: 'Wood and plastics',
      rough: 'Rough work, wood that moves',
    },
    shapeKind: 'Shape',
    shapes: { rectangle: 'Rectangle', circle: 'Circle' },
    centerX: 'Centre X',
    centerY: 'Centre Y',
    length: 'Length (X)',
    width: 'Width (Y)',
    /**
     * Position and size labels in the face frame: the top face reads X and Y (its `u` and `v`),
     * every other face `u` and `v` (design-v0.2.md#face-frame). `point` is "Centre" for a
     * drilling (a hole is a point), "Position" for an anchored shape.
     */
    position: (point: 'Centre' | 'Position', axis: string) => `${point} ${axis}`,
    lengthAlong: (axis: string) => `Length (${axis})`,
    widthAlong: (axis: string) => `Width (${axis})`,
    anchor: 'Anchor',
    anchorFormula: 'Remove the formula to change the anchor.',
    diameter: 'Diameter',
    cornerRadius: 'Corner radius',
    /** DF120 R2: a rectangle's Round switch (hole-slots-and-round-corners.md#round-corners-df120). */
    round: 'Round',
    depth: 'Depth',
    floorRadius: 'Floor fillet radius',
    /** A facing's recommended depth (DF4): "0.48 mm, down to the top of Enclosure". */
    facingToReference: (depth: string, reference: string) => `${depth}, down to ${reference}`,
    /** A reference model without a name in `facingToReference` (never its id, DF43). */
    referenceModel: 'the reference model',
    on: 'On',
    /** `on` dropdown groups, in the order of ui.md#design-and-plan-controls-v02. */
    directions: {
      '+z': 'Top',
      '-z': 'Bottom',
      '-y': 'Front side',
      '+x': 'Right side',
      '+y': 'Back side',
      '-x': 'Left side',
    } satisfies Record<Direction, string>,
    /** Face-frame axis labels in the viewport. */
    frameAxes: { u: 'u', v: 'v' },
    pickOn: 'Pick the surface in the viewport',
    bottom: 'Bottom',
    bottoms: { through: 'Through', flat: 'Flat', drillPoint: 'Drill point', spot: 'Spot' },
    pointAngle: 'Point angle',
    /** DF1294: a spot's cone. */
    spotAngle: 'V-bit angle',
    side: 'Side',
    sides: { outside: 'Outside', inside: 'Inside', on: 'On line' },
    slotWidth: 'Slot width',
    tabsCount: 'Tab count',
    tabsWidth: 'Tab width',
    tabsThickness: 'Tab thickness',
    hold: 'Hold with',
    holds: { tabs: 'Tabs', skin: 'Onion skin' },
    skinThickness: 'Skin thickness',
    skinPass: 'Skin pass',
    skinPause: 'Pause before',
    commandFailed: 'Change not applied',
    /** The shape picker and placement of a pocket or profile (task U2, ui.md § Shapes v0.3). */
    picker: {
      label: 'Shape',
      inline: 'Inline',
      named: 'Shapes',
      newShape: 'New shape…',
      /** DF49: imports a drawing and uses its first shape here (ui.md § Import SVG where it is looked for). */
      importSvg: 'Import drawing…',
      importUsed: (op: string, shape: string) => `${op} now cuts ${shape}.`,
      /** A laser mark draws them all (DF1364); `left`: those over the limit. */
      importDrawn: (op: string, shape: string, drawn: number, left: number) =>
        left > 0
          ? `${op} now draws ${drawn} shapes, the most a mark takes: ${left} more ${left === 1 ? 'is' : 'are'} in the part’s shapes.`
          : drawn === 1
            ? `${op} now draws ${shape}.`
            : `${op} now draws ${drawn} shapes as one.`,
      /** DF1364: a mark that draws several. */
      several: (n: number) => `${n} shapes`,
      importNotUsed: (op: string, shape: string) =>
        `${op} could not use ${shape}; the reason shows at its Shape field.`,
      usedBy: (n: number) => (n === 0 ? 'Not used' : `Used by ${n}`),
      editShape: 'Edit shape',
      /** The picker's entry for the picked shape (DF147 SL1). */
      editShapeEntry: 'Edit shape…',
      /** v0.4-llm-first X2-2 (reference-tools.md#ui-reach-of-the-agents-values-x2). */
      placeAsDrawn: 'Place as drawn',
      convert: 'Convert to shape',
      converted: (name: string) => `Converted to ${name}`,
      convertedUnnamed: 'Converted to a shape',
      rotation: 'Rotation',
      rotationNone: '0°',
      mirror: 'Mirror (flip x)',
      scale: 'Scale',
      /** DF515: identical shape warnings as one ("Sharp inside corner ×2"). */
      counted: (title: string, n: number) => `${title} ×${n}`,
      roundCorners: (r: string) => `Round corners to ≥ ${r}`,
      roundCornersFit: (r: string) => `Round corners to ${r} (largest that fits)`,
      roundFitSmaller: (fit: string, tool: string) =>
        `The corner takes at most ${fit}, less than the tool radius ${tool}: the warning stays.`,
      roundAtLargest: (tool: string) =>
        `The corner already has the largest radius that fits, less than the tool radius ${tool}: use a smaller tool or change the shape.`,
      /** The drawing import's report (a dialog) after an open path was set On line. */
      sideSetOn: 'Side set to On line: an open path is cut on the line.',
      /** The toast after picking an open path on the line (DF228 RL10: a label). */
      sideSetOnShort: 'Side set to On line',
      noRoundFix: 'Round the corner in the Shape Editor: it is made where items meet.',
      roundTooLarge:
        'The fillet does not fit between the neighbouring segments: round the corner with a smaller radius in the Shape Editor.',
    },
    openNeedsOn: 'An open path can only be cut on the line.',
    useSideOn: 'Use side On',
    grooveDepth: 'Depth',
    grooveThrough: 'Through',
    /** DF116: the Depth / Cut group's Through switch (design.md#pocket). */
    through: 'Through',
    /** DF115: a Depth pick takes the surface the cut goes down to (ui.md#depth-pick-df115). */
    depthPickField: (label: string) => `${label} (cut down to it)`,
    /** The depth pick's banner hint when no target faces the camera (R18): Through is the other way. */
    depthPickNoneFacing: 'none face you: turn the view, or use Through',
    /** The toast after a depth pick took Through (DF228 RL10: a label). */
    depthPickedThrough: (op: string, surface: string) => `${op} · through to ${surface}`,
    /** The toast after a radius too large was applied as Round (DF120; DF228 RL10: a label). */
    roundAdjusted: (from: string) => `R ${from} too large · set to Round`,
    tabs: {
      entered: 'Positions entered',
      spaceEvenly: 'Space evenly',
      add: 'Add tab',
      remove: (n: number) => `Remove tab ${n}`,
      position: (n: number) => `Tab ${n}`,
      /** The marker's and the field's accessible name. */
      at: (n: number, distance: string) => `Tab ${n}, ${distance} from the start`,
      /** DF676: the Place tabs dialog (ui.md#place-tabs-dialog-df676). */
      place: {
        open: 'Place tabs…',
        title: (name: string) => `Place tabs · ${name}`,
        about: 'About placing tabs',
        description:
          'Lay out the tabs evenly, by spacing or per side; click the outline to add a tab, a tab to remove it, drag to move it.',
        layout: 'Layout',
        evenly: 'Evenly',
        spacing: 'Spacing',
        sides: 'Sides',
        custom: 'Custom',
        count: 'Count',
        every: 'Every',
        perSide: 'Per side',
        noSides: 'No straight sides long enough',
        side: (facing: 'front' | 'back' | 'left' | 'right' | 'slanted', n: number | undefined) => {
          const name = {
            front: 'Front',
            back: 'Back',
            left: 'Left',
            right: 'Right',
            slanted: 'Side',
          }[facing]
          return n === undefined ? name : `${name} ${n}`
        },
        apart: (n: number, distance: string) =>
          n === 1 ? '1 tab' : `${n} tabs, ${distance} apart`,
        summary: (n: number, unheld: number) =>
          `${n === 1 ? '1 tab' : `${n} tabs`}${unheld > 0 ? ` · ${unheld} hold nothing` : ''}`,
        outline: 'Tab layout',
        overlap: 'Tabs overlap',
        apply: 'Apply',
        cancel: 'Cancel',
      },
    },
    /**
     * DF229 HL6: the operation fields' help tips (docs/conventions/info-tips.md#copy-rules), by
     * field; OperationFields maps an operation kind and parameter path to one (`paramTip`).
     */
    tips: operationTips,
  },

  /** Human names of surfaces (ui.md#selection-and-picking: operation name and role, never the id). */
  surfaceLabel: (operationName: string, role: string) => `${operationName} ${role}`,
  /** Two surfaces that would read the same, told apart by their operation's place (DF43). */
  surfaceAt: (label: string, position: number) => `${label} (operation ${position})`,
  /** An operation id the part no longer has (a stale finding); the id itself is never shown. */
  unknownOperation: 'Unknown operation',
  surfaceRoles: {
    top: 'top',
    bottom: 'bottom',
    floor: 'floor',
    tabTop: (i: number) => `tab ${i + 1} top`,
    'side[0]': 'front side',
    'side[1]': 'right side',
    'side[2]': 'back side',
    'side[3]': 'left side',
    unknown: 'surface',
  },

  /**
   * Names of the nine anchor points, seen from outside the face (ui.md: "Front left", "Centre").
   * `v` reads front/back on the top and bottom (the bottom is rolled over X, so its low `v` is
   * the back), bottom/top on the sides; `u` reads left/right.
   */
  anchorPoint: (direction: Direction, a: AnchorDTO): string => {
    const vNames: Record<'min' | 'max', string> =
      direction === '+z'
        ? { min: 'Front', max: 'Back' }
        : direction === '-z'
          ? { min: 'Back', max: 'Front' }
          : { min: 'Bottom', max: 'Top' }
    const uNames = { min: 'left', max: 'right' }
    if (a.u === 'centre' && a.v === 'centre') return 'Centre'
    if (a.v === 'centre') return `Centre ${uNames[a.u as 'min' | 'max']}`
    if (a.u === 'centre') return `${vNames[a.v]} centre`
    return `${vNames[a.v]} ${uNames[a.u]}`
  },
  stockName: 'Stock',

  /** The operation's tool field (task F5, docs/modes/design-v0.2.md#operation-tool). */
  tool: {
    label: 'Tool',
    lock: 'Lock tool',
    lockOf: (role: string) => `Lock ${role.toLowerCase()} tool`,
    placeholder: 'No tool yet',
    /** The select's placeholder when no tool fits: a label (RL10). */
    noChoice: 'No tool fits',
    groups: {
      generalized: 'Generalized tool',
      library: 'Library',
      current: 'Current tool',
      add: 'Add',
    },
    newTool: 'New tool…',
    newToolNote: 'Adds a tool to the library and locks it here.',
    /** DF229 HL6: the Tool field's help tip. */
    tips: {
      tool: {
        what: 'The Library tool, or a [[tool-type|type]] and size, that cuts this; fitting tools come first.',
        why: 'Choosing one locks it: it is never swapped automatically.',
        more: DESIGN_ARTICLES.tool,
      },
    } satisfies Record<string, HelpTip>,
    addToLibrary: 'Add to library',
    generalizedNote: 'Type and size only: Plan uses a matching library tool.',
    library: (name: string, diameter: string) => `${name} · Ø ${diameter}`,
    /** A library option's geometry (its description's start): "RE 1 mm · 2 flutes". */
    flutes: (n: number) => (n === 1 ? '1 flute' : `${n} flutes`),
    cornerRadius: (radius: string) => `RE ${radius}`,
    /** A library tool of the operation's type that fails another fit rule (DF42). */
    unfit: (why: string) => `Doesn’t fit: ${why}`,
    unfitWhy: {
      slot: (width: string | undefined) =>
        `wider than the ${width === undefined ? '' : `${width} `}slot`,
      pocket: 'wider than the pocket at its narrowest',
      cornerRadius: (corner: string | undefined) =>
        `too wide for the ${corner === undefined ? '' : `${corner} `}corner`,
      floorRadius: (radius: string | undefined) =>
        radius === undefined
          ? 'leaves a fillet on the sharp floor'
          : `doesn’t match the ${radius} floor radius`,
      /** DF1294: a spot's V-bit. */
      spotDiameter: (spot: string | undefined) =>
        `narrower than the ${spot === undefined ? '' : `Ø ${spot} `}spot`,
      spotTip: 'flat tip as wide as the spot',
      spotWall: 'would cut into the wall beside the spot',
      spotFlutes: 'flutes shorter than the spot’s cone',
      diameter: (hole: string | undefined) =>
        `doesn’t fit the ${hole === undefined ? '' : `Ø ${hole} `}hole`,
      /** DF1613: a drill of another size; an end mill outside the range that bores the hole. */
      drillSize: (hole: string) => `the hole takes a Ø ${hole} drill`,
      bore: (over: string, under: string) => `boring takes over Ø ${over}, under Ø ${under}`,
      reach: 'too short for the depth',
      /** DF89: the flutes do not cut the walls' depth (the shank is not narrower). */
      flutes: (fluteLength: string | undefined, depth: string | undefined) =>
        fluteLength !== undefined && depth !== undefined
          ? `${fluteLength} flutes, too short for the ${depth} walls`
          : 'flutes too short for the walls',
      angle: 'another angle',
      /** DF108: a pattern's roughing tool over 0.6 × the widest cell. */
      roughingWidth: 'too wide to rough the cells',
      letters: 'too wide for the letters',
      other: 'too small for the chamfer',
    },
    /** `dfm.toolNotInLibrary`'s fix: the library's nearest tool of the type (DF42). */
    useNear: (name: string, diameter: string) => `Use ${name} (${diameter})`,
    /** `dfm.toolUnfit` of a locked tool wider than the slot: widen it to the tool (DF42). */
    widenSlot: (width: string) => `Widen slot to ${width}`,
    current: (label: string) => `${label} (current)`,
    currentUnfit: 'Doesn’t fit this operation.',
    /** The source note (ui.md § Design and plan controls (v0.2): tool field). */
    /** RL10: the source line under the tool field is a label; a reason is its (i). */
    chosenByYou: 'Chosen by you',
    chosenAuto: 'Chosen automatically',
    chosenAutoBecauseHint: (why: string) => `Chosen automatically: ${why}.`,
    aboutChosen: 'Why this tool',
    chosenAgain: 'Chosen again on Apply',
    /**
     * Design's toast after an Apply re-chose tools because of the library (X2 F6,
     * design-v0.2.md § Library changes and opening): one named, several counted. DF228 RL10: a
     * label; the reason is the Tool field's "Why this tool" (i).
     */
    rechosen: (operation: string | undefined, n: number) =>
      n === 1 && operation !== undefined
        ? `Tool of ${operation} changed`
        : n === 1
          ? 'Tool of 1 operation changed'
          : `Tools of ${n} operations changed`,
    /** DF1578: the toast after an Apply dropped a plan's settings with removed operations. */
    dropped: (operation: string | undefined, n: number) =>
      n === 1
        ? `Plan settings of ${operation ?? '1 operation'} dropped`
        : `Plan settings of ${n} operations dropped`,
    /** The lock's reason (visible under the field and its tooltip; RL10: no sentence). */
    lockNoTool: 'No tool yet · Apply or pick one',
    use: (label: string) => `Use ${label}`,
    unlock: 'Unlock',
    previousTool: 'previous tool',
    /** Why an automatic swap happened, by the old tool's failed fit rule. */
    why: {
      cornerRadius: (tool: string, corner: string | undefined) =>
        `the ${tool} didn’t fit the ${corner === undefined ? '' : `${corner} `}corner`,
      pocket: (tool: string) => `the ${tool} didn’t fit the pocket`,
      slot: (tool: string, width: string | undefined) =>
        `the ${tool} was wider than the ${width === undefined ? '' : `${width} `}slot`,
      floorRadius: (tool: string, radius: string | undefined) =>
        radius === undefined
          ? `the ${tool} left a fillet on the sharp floor`
          : `the ${tool} didn’t match the ${radius} floor radius`,
      diameter: (tool: string, hole: string | undefined) =>
        `the ${tool} didn’t fit the ${hole === undefined ? '' : `Ø ${hole} `}hole`,
      type: (tool: string, kind: string) => `the ${tool} can’t make a ${kind}`,
      reach: (tool: string) => `the ${tool} didn’t reach the depth`,
      flutes: (tool: string) => `the flutes of the ${tool} were too short for the walls`,
      roughingWidth: (tool: string) => `the ${tool} was too wide to rough the cells`,
      letters: (tool: string) => `the ${tool} was too wide for the letters`,
      unresolved: 'the previous tool could not be read',
      /** DF54: a fitting generalized tool gave way to a library tool. */
      libraryFits: (tool: string) => `a library tool fits now instead of the ${tool}`,
      /** X2 F6: a tool removed from the library gave way to another library tool. */
      libraryRemoved: (tool: string) => `the ${tool} is no longer in the library`,
      other: (tool: string) => `the ${tool} didn’t fit`,
    },
  },

  evaluation: {
    updating: 'Updating…',
    done: 'Part up to date',
    failed: 'Evaluation failed',
    status: (s: EvaluationStatus) =>
      s === 'pending' ? 'Updating…' : s === 'failed' ? 'Evaluation failed' : 'Part up to date',
    failedAt: (name: string) => `Evaluation failed at ${name}`,
  },

  /** A selected face (DF22, ui.md § Selection and picking): the inspector and the summary. */
  face: {
    title: (label: string) => `Face: ${label}`,
    /** "Facing up (+Z)": where the face's outward normal points. */
    direction: (direction: Direction) =>
      ({
        '+z': 'Facing up (+Z)',
        '-z': 'Facing down (−Z)',
        '-y': 'Facing front (−Y)',
        '+x': 'Facing right (+X)',
        '+y': 'Facing back (+Y)',
        '-x': 'Facing left (−X)',
      })[direction],
    /** The face frame's axes in part-frame terms ("u → +X, v → +Y"). */
    axes: (u: string, v: string) => `u → ${u}, v → ${v}`,
    /** RL10: the (i) of the direction line. */
    hint: 'Operations you add now start on this face.',
    aboutFace: 'About the selected face',
    /** A facing or profile takes a stock face: the one of the same direction (a label: value). */
    stockFaceNote: (stockFace: string) => `Facings and profiles: ${stockFace}`,
    addHere: (kind: OperationKind) =>
      ({
        facing: 'Add facing here',
        pocket: 'Add pocket here',
        drilling: 'Add drilling here',
        profile: 'Add profile here',
        chamfer: 'Add chamfer here',
        line: 'Add line here',
        mark: 'Add mark here',
        surfaceFinish: 'Add surface finish here',
      })[kind],
    addHole: 'Add bolt hole here',
    /** EB7: Add › Fillet on the selected face. */
    addFillet: 'Add fillet here',
    addPattern: 'Add pattern here',
    addEngraving: 'Add engraved pattern here',
    addText: 'Add text here',
    /** The empty part inspector: no face selected (RL10: a label; `emptyHint` is its (i)). */
    empty: 'No face selected',
    /** How operations get onto a face: the (i) of `empty`. */
    emptyHint: 'Select a face in the viewport (double-click a floor) to add operations on it.',
    summary: (label: string) => `Selected face: ${label}; operations you add start on it.`,
  },

  /** A selected slotted hole's travel dimension in the viewport's summary (DF119 H3 follow-up). */
  slotTravel: (travel: string) => `Slot travel ${travel}.`,
  /** DF94: the operations tinted for the shape the Shape Editor window shows. */
  editedShapeUsers: (shape: string, operations: readonly string[]) =>
    `${shape} in the Shape Editor, used by ${operations.join(', ')}.`,
  /** A selected Line's `dfm.lineMerge` places ringed in the viewport (engraved patterns). */
  lineMergeRings: (n: number) =>
    `${n === 1 ? 'A thin wall between grooves is' : `${n} thin walls between grooves are`} ringed.`,
  /** A selected chamfer's `dfm.chamferMeets` / `dfm.chamferIncomplete` markers ringed (edge chamfers E3). */
  chamferFindingRings: (n: number) =>
    n === 1
      ? 'The chamfer finding’s place is ringed.'
      : `${n} places of the chamfer findings are ringed.`,
  /** An edge pick's candidates drawn as lines (edge chamfers E3). */
  pickEdges: (names: readonly string[]) => `Edges to pick: ${names.join(', ')}.`,
  /** The selected operation in the viewport's text summary (face frame and anchor shown). */
  selectionSummary: (p: { name: string; on: string; anchor: string | undefined }) =>
    `Selected: ${p.name} on ${p.on}, face axes u and v shown${
      p.anchor === undefined ? '' : `, anchor ${p.anchor}`
    }.`,

  /** FR7 project variables (docs/modes/variables.md#ui): the navigator's Variables group. */
  variables: {
    group: 'Variables',
    add: 'Add variable',
    /** DF1534: the dialog that adds and edits one. */
    edit: 'Edit variable',
    editItem: 'Edit…',
    addAction: 'Add',
    save: 'Save',
    cancel: 'Cancel',
    name: 'Name',
    value: 'Value',
    newName: (n: number) => `var${n}`,
    taken: (name: string) => `${name} exists`,
    /** A row's button: its name and value. */
    row: (name: string, value: string) => `${name} = ${value}`,
    /** The fields using it (a label: count). */
    uses: (n: number) => (n === 0 ? 'unused' : n === 1 ? '1 use' : `${n} uses`),
    remove: 'Delete variable',
    removed: (name: string) => `${name} deleted`,
    /** Delete's disabled reason: the users, as stored paths. */
    used: (users: readonly string[]) =>
      `Used by ${users.slice(0, 4).join(', ')}${users.length > 4 ? ` +${users.length - 4}` : ''}`,
    rowMenu: (name: string) => `${name} actions`,
    tips: {
      group: {
        what: 'Named values formulas in Design use (`wall`, `wall * 2`). Change one: every field using it follows, in one undo step.',
        more: DESIGN_ARTICLES.variables,
      },
      name: {
        what: 'What formulas write for this value; renaming it rewrites them.',
        typical: 'wall · lid_gap · letters, digits and _',
        more: DESIGN_ARTICLES.variables,
      },
      value: {
        what: 'A number, a length, an angle or a formula over other variables.',
        typical: '4 · 3 mm · 15° · wall / 10',
        more: DESIGN_ARTICLES.variables,
      },
    } satisfies Record<string, HelpTip>,
  },
  /**
   * User planes (stock model SM-10e, docs/architecture/stock-model.md#ui-minimum-sm-10e): a stock
   * face tilted about one of its edges; facing, pocket and drilling stand on it (3+2).
   */
  planes: {
    /** The navigator's section and the `On` list's group. */
    group: 'Planes',
    /** The Add menu's item, the empty list's and the face's button. */
    add: 'Plane',
    addEmpty: 'Add plane',
    addHere: 'Add plane here',
    describe:
      'A stock face tilted about one of its edges, cut in a tilted setup on a fixture (3+2).',
    face: 'Face',
    /** DF890: the edge the plane goes down toward (the hinge's opposite; the record keeps the hinge). */
    toward: 'Falls toward',
    angle: 'Angle',
    /** An edge named by the side of the part it lies on. */
    edge: (side: Direction) =>
      ({
        '+z': 'Top edge',
        '-z': 'Bottom edge',
        '-y': 'Front edge',
        '+x': 'Right edge',
        '+y': 'Back edge',
        '-x': 'Left edge',
      })[side],
    /** DF890: the read-out's fall, by the part side of the edge it falls toward ("falls toward back"). */
    fallsToward: (side: Direction) =>
      `falls toward ${({ '+z': 'top', '-z': 'bottom', '-y': 'front', '+x': 'right', '+y': 'back', '-x': 'left' } as const)[side]}`,
    /**
     * The row's and the header's read-out, the face named first (DF306), then the fall (DF890):
     * "Bottom · 45° · falls toward back".
     */
    readout: (face: string, angle: string, fall: string) =>
      `${face.charAt(0).toUpperCase()}${face.slice(1)} · ${angle} · ${fall}`,
    /** DF1189: the header's eye. */
    show: 'Show planes',
    hide: 'Hide planes',
    remove: 'Remove plane',
    removed: (name: string) => `${name} removed`,
    /** Add's reason for kinds a plane does not take (a label: why it is disabled). */
    onlyOn: 'A plane takes facing, pocket, drilling, bolt hole and profile',
    /** The operations on the plane (a label: value). */
    used: (n: number) => (n === 1 ? '1 operation on it' : `${n} operations on it`),
    rowMenu: (name: string) => `${name} actions`,
    tips: {
      plane: {
        what: 'A stock face tilted about one of its edges. Operations on it are cut in a tilted setup: the stock laid on a sine vise, angle plate or wedge so the plane faces the spindle.',
        more: at('face', 'planes'),
      },
      face: {
        what: 'The stock face the plane tilts from.',
        more: at('face', 'planes'),
      },
      toward: {
        what: 'The edge the plane goes down toward. The opposite edge stays on the face; a sloped floor on the plane falls the same way.',
        more: at('face', 'planes'),
      },
      angle: {
        what: 'How far the plane turns from the face, into the stock: more than 0°, less than 90°. Formulas allowed.',
        typical: '5–45°',
        more: at('face', 'planes'),
      },
      // DF280: a sloped floor's Floor and Plane
      floor: {
        what: 'Flat: a level floor. Sloped: an inclined floor parallel to a plane of the part, cut on the top setup in steps, then smoothed by a slope finish pass.',
        typical: '5–30°',
        more: at('slope', 'sloped-floor'),
      },
      slopePlane: {
        what: 'The plane the floor is parallel to: its angle, and the edge it falls toward. Depth is read at the floor’s shallowest point.',
        more: at('slope', 'sloped-floor'),
      },
    } satisfies Record<string, HelpTip>,
    /** DF280: a pocket's or facing's Floor, Flat | Sloped, and its plane (sloped-floor.md). */
    floor: 'Floor',
    flat: 'Flat',
    sloped: 'Sloped',
    slopePlane: 'Plane',
    /** DF1196: a negative depth's run-out line, from the slope's shallow end. */
    runsOut: (distance: string) => `Runs out ${distance}`,
    newPlane: 'New plane',
    editPlane: 'Edit plane',
    /** The viewport's text summary. */
    summary: (name: string, face: string, angle: string, fall: string) =>
      `${name}: the ${face} tilted ${angle}, ${fall}, shown translucent.`,
  },

  /**
   * Construction surfaces (DF118 V3, docs/modes/construction-surfaces.md#ui): a referenced surface
   * later cuts removed; its level still holds.
   */
  construction: {
    /** The `On` field's note: what cut it away (other than the operation itself). */
    note: (by: readonly string[]) =>
      by.length === 0
        ? 'Cut away by this operation · still measured from its level'
        : `Cut away by ${nameList(by)} · still measured from its level`,
    /** A formula field's note names the surface. */
    noteOf: (surface: string, by: readonly string[]) =>
      by.length === 0
        ? `${surface} is cut away by this operation · still measured from its level`
        : `${surface} is cut away by ${nameList(by)} · still measured from its level`,
    info: 'A construction surface: later cuts remove it from the finished part, but its level still holds, so this operation is still measured from it.',
    /** The `On` list's muted suffix. */
    suffix: '(construction)',
    /** The viewport's text summary. */
    summary: (surface: string, by: readonly string[]) =>
      `${surface}, cut away by ${by.length === 0 ? 'a later operation' : nameList(by)}, shown as an outline.`,
  },

  /** Stock and part PF2: the part frame in the 3D view (PartFrameLayer). */
  partFrame: {
    grips: {
      move: 'Move the part on the stock',
      n: 'Resize the part: back side',
      s: 'Resize the part: front side',
      e: 'Resize the part: right side',
      w: 'Resize the part: left side',
      ne: 'Resize the part: back-right corner',
      nw: 'Resize the part: back-left corner',
      se: 'Resize the part: front-right corner',
      sw: 'Resize the part: front-left corner',
    },
    /** The drag chip: "120 × 80 · X 10 Y 10" (or "· centred"). */
    chip: (size: string, at: string | undefined) =>
      `${size}${at === undefined ? ' · centred' : ` · ${at}`}`,
    /** The viewport's description. */
    summary: (size: string, handles: boolean) =>
      `Part ${size} on the stock, the waste around it tinted.${handles ? ' Drag its handles to move or resize it.' : ''}`,
    /** PF5: the other parts on a shared stock, drawn dashed. */
    neighbours: (names: readonly string[]) => `Also on the stock: ${names.join(', ')}.`,
  },

  /** DF1126: the (i) of the 3D view's part (`viewportMessages.partView`). */
  partViewHint: {
    what: 'In process draws the part as it is after the selected operation or feature, everything cut before it included; Finished always the finished part.',
    why: 'While you pick a surface or an edge for an item, the part is drawn as it is before that item.',
    more: { article: 'design-mode', anchor: 'the-part-in-the-3d-view' },
  } satisfies HelpTip,

  /** DF1190: moving and resizing the selected operation in the view (Ctrl held). */
  operationDrag: {
    grips: {
      move: 'Move',
      n: 'Resize: back side',
      s: 'Resize: front side',
      e: 'Resize: right side',
      w: 'Resize: left side',
      ne: 'Resize: back-right corner',
      nw: 'Resize: back-left corner',
      se: 'Resize: front-right corner',
      sw: 'Resize: front-left corner',
    },
    copyOf: (name: string) => `Copy of ${name}`,
    partOf: (name: string) => `Part of ${name}`,
    follows: (name: string) => `Follows ${name}`,
  },

  viewportSummary: (p: { operations: number; warnings: number; status: EvaluationStatus }) => {
    const ops = p.operations === 1 ? '1 operation' : `${p.operations} operations`
    const warns =
      p.warnings === 0 ? '' : `, ${p.warnings === 1 ? '1 warning' : `${p.warnings} warnings`}`
    const state =
      p.status === 'pending' ? ', updating' : p.status === 'failed' ? ', evaluation failed' : ''
    return `Part with ${ops}${warns}${state}.`
  },
} as const
