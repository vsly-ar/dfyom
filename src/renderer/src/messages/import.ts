// User-facing strings of File › Import…, the drop target, the model dialog (STEP) and
// "Recreate operations…" (v0.6 IM9). Terms from docs/glossary.md.
// Doc: docs/modes/import.md#ui, docs/conventions/ui.md#import-files-v06-im9
import type { Finding } from '../../../core/design/reference-operations'
import type { StockSize } from '../../../core/design/reference'
import type { Orientation, ZTurn } from '../../../core/design/reference-orient'

const count = (n: number) => n.toLocaleString('en-US').replaceAll(',', ' ')
/** What a model has that no suggestion cuts (`Finding`, reference-operations.ts). */
type LeftOver = Pick<Finding, 'kind' | 'bounds' | 'depth' | 'to' | 'radius' | 'angle' | 'volume'>
/** Read off a mesh, so never finer than this. */
const tenth = (v: number) => `${Number(v.toFixed(1))}`
const mm = (v: number) => `${Number(v.toFixed(2))}`
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const MORE = (anchor?: string) =>
  anchor === undefined ? { article: 'import' } : { article: 'import', anchor }

/**
 * DF229 HL6: the import dialogs' help tips (docs/conventions/info-tips.md#copy-rules), by field;
 * the explanation is the Import article behind More ›.
 */
const importTips = {
  // the SVG and DXF options step (ImportReportDialog)
  unit: {
    what: 'Scale for a file that names no unit: [[dxf|DXF]] counts in mm or inches, SVG in px.',
    typical: 'mm (DXF) · px at 96 dpi (Inkscape, browsers) · 72 dpi (Illustrator)',
    more: MORE('svg-and-dxf-options'),
  },
  split: {
    what: 'How the drawing is cut into shapes: one per layer, element, loop or the whole file.',
    more: MORE('svg-and-dxf-options'),
  },
  fitPolylines: {
    what: 'Replaces dense faceted curves with arcs within 0.01 mm, for smooth toolpaths.',
    why: 'Off keeps every segment as drawn.',
    more: MORE('svg-and-dxf-options'),
  },
  keepCurves: {
    what: 'Keeps Bézier curves editable; cut within 0.01 mm.',
    why: 'Off fits curves with arcs.',
    more: MORE('svg-and-dxf-options'),
  },
  face: {
    what: 'The stock face the drawing lands on; Bottom is cut from a flipped setup.',
    more: MORE('placement-and-faces'),
  },
  seenFrom: {
    what: 'Which side the drawing shows; drawn from the bottom it is mirrored onto the face.',
    more: MORE('placement-and-faces'),
  },
  place: {
    what: 'Where the drawing goes on the face: its outline centred, or its origin at the centre or the lower-left corner.',
    more: MORE('placement-and-faces'),
  },
  parts: {
    what: 'Makes one part of a drawing with several outlines, or a part per layer or outline.',
    why: 'Automatic splits by layer when the layer names give different thicknesses.',
    more: MORE('several-parts'),
  },
  layers: {
    what: 'Operations suggested from the [[dxf|DXF]] layer names; check the rows to add, set the missing depths.',
    more: MORE('operations-from-layers'),
  },
  // the model dialog (STEP, STL)
  bodies: {
    what: 'The solids in the [[step-file|STEP]] file; each checked one becomes a [[reference-model|reference model]].',
    more: MORE('models'),
  },
  orientation: {
    what: 'Which way the model lies on the stock; Lay flat puts its largest flat face down.',
    more: MORE('models'),
  },
  turnZ: {
    what: 'Turn of the model about Z on the stock; Automatic lays its longer side along X.',
    more: MORE('models'),
  },
  into: {
    what: 'Whether the bodies go into this part, or each into a new part with its own stock.',
    more: MORE('models'),
  },
  // DF1286 (docs/modes/import.md#bodies-kept-together-df1286)
  fitAs: {
    what: 'Fits each body on its own, or all at once with their places as in the file.',
    why: 'In a group the highest body is at the stock top, the others below it.',
    more: MORE('models'),
  },
  thickness: {
    what: 'Thickness of the stock sized to the model, as measured on the board.',
    unset: 'the model’s height',
    typical: '18 mm plywood is often 17.5–18.3 mm',
    more: MORE('models'),
  },
  // UX audit 3 H1 (docs/modes/reference-model.md#stock-to-model)
  stock: {
    what: 'Keeps the part’s stock, or sizes it to the model plus the margin on every side.',
    more: MORE('models'),
  },
  margin: {
    what: 'Stock left round the model on each side in X and Y, room for the outline cut.',
    typical: '9 mm (0.35″): the outline’s slot and a frame',
    more: MORE('models'),
  },
  modelUnit: {
    what: 'The unit of the [[stl|STL]]’s numbers; an STL does not say.',
    more: MORE('models'),
  },
}

export const importMessages = {
  tips: importTips,
  /** The drop overlay over the whole window. */
  drop: 'Drop SVG, DXF, STL or STEP',
  dropHint: 'Drawings become shapes, models a reference.',
  /** The empty operations list's button (File › Import… in the navigator). */
  importButton: 'Import drawing or model…',
  /** DF1616: beside "Set up stock…" and in the Stock dialog's footer, where width is short. */
  importShort: 'Import…',
  /** RL10: the empty list's label for the other ways in; `hint` is its (i). */
  hintShort: (shortcut: string) => `${shortcut} or drop a file`,
  hintAbout: 'About importing',
  /** The empty states' line naming the ways in: the (i) of `hintShort`. */
  hint: (shortcut: string) =>
    `Import a drawing or model with File › Import… (${shortcut}) or drop an SVG, DXF, STL or STEP on the window.`,

  unsupported: {
    title: 'This file cannot be imported',
    dwg: (name: string) =>
      `${name} is a DWG file. Save it as DXF in your CAD program and import that.`,
    other: (name: string) => `${name} is not an SVG, DXF, STL or STEP file.`,
    close: 'Close',
  },

  model: {
    title: (file: string) => `Import ${file}`,
    reading: 'Reading the model…',
    importing: 'Importing…',
    refused: 'The model could not be imported.',
    /** M9: behind the title's (i). */
    description:
      'Each body becomes a reference model. It shows on the stock as a ghost and never changes the part. Import and recreate goes on to suggest the operations that cut it.',
    about: 'About importing models',
    bodies: 'Bodies',
    body: (name: string) => name,
    bodySize: (size: readonly number[], triangles: number) =>
      `${size.map(mm).join(' × ')} mm · ${count(triangles)} triangles`,
    orientation: 'Orientation',
    orientations: {
      file: 'As in the file',
      layFlat: 'Lay flat (largest flat face down)',
      '+x': '+X up',
      '-x': '−X up',
      '+y': '+Y up',
      '-y': '−Y up',
      '+z': '+Z up',
      '-z': '−Z up (turned over)',
    } satisfies Record<Orientation, string>,
    turnZ: 'Turn about Z',
    turnAuto: 'Automatic (longer side along X)',
    turns: (t: ZTurn) => `${t}°`,
    into: 'Into',
    intos: { part: 'This part', parts: 'New parts, one per body' },
    /** DF1286: several bodies into this part. */
    fitAs: 'Fit to stock',
    fitsAs: { each: 'Each body', group: 'As one group' },
    /** UX audit 3 H1: this part's stock, kept or sized to the model. */
    stock: 'Stock',
    stocks: {
      model: 'Size to model',
      keep: (s: StockSize) => `Keep ${mm(s.length)} × ${mm(s.width)} × ${mm(s.thickness)}`,
      keepAny: 'Keep',
    },
    /** DF1615: what looks wrong about the model, its (i), and the button that sets it right. */
    doubts: {
      unit: (unit: 'mm' | 'inch') =>
        unit === 'mm'
          ? {
              name: 'Small for mm',
              help: 'An STL does not say its unit. Read as mm this model is very small or thin; read as inch it is 25.4 times as large.',
              fix: 'Use inch',
            }
          : {
              name: 'Large for inch',
              help: 'An STL does not say its unit. Read as inch this model is over 2.5 m long; read as mm it is 25.4 times smaller.',
              fix: 'Use mm',
            },
      stands: {
        name: 'Stands on its edge',
        help: 'The model is at least twice as high as it is lying down. The cutter comes from above, so pockets and holes in its sides cannot be cut like this. Lay flat puts its largest flat face down.',
        fix: 'Lay flat',
      },
    },
    margin: 'Margin',
    unit: 'Unit',
    units: { mm: 'mm', inch: 'inch' },
    bodySizeIn: (size: readonly number[], unit: 'mm' | 'inch', triangles: number) =>
      `${size.map(mm).join(' × ')} ${unit === 'mm' ? 'mm' : 'in'} · ${count(triangles)} triangles`,
    /** The stock "Size to model" makes. */
    sizedStock: (s: StockSize) => `Stock ${mm(s.length)} × ${mm(s.width)} × ${mm(s.thickness)} mm`,
    /** Keep (UX audit 3 H2): the model centred on this part's stock. */
    fits: (margin: number) => `Fits · margin ${mm(margin)} mm`,
    sticksOut: (over: { x: number; y: number; z: number }) =>
      `Sticks out ${(['x', 'y', 'z'] as const)
        .filter((a) => over[a] > 1e-3)
        .map((a) => `${a.toUpperCase()} ${mm(over[a])}`)
        .join(', ')} mm`,
    /** DF1610: under the read-out's (i). */
    outside: 'Outside the stock',
    outsideHint:
      'What sticks out of the stock cannot be cut: a pocket or a hole that lies there is left out. Use a larger or thicker stock, or turn the model.',
    thickness: 'Stock thickness',
    import: 'Import',
    /** UX audit 3 M9: the primary, Recreate operations… follows. */
    importRecreate: 'Import and recreate…',
    cancel: 'Cancel',
    close: 'Close',
    noBody: 'Choose at least one body.',
    recreate: 'Recreate operations…',
  },

  recreate: {
    title: (name: string) => `Recreate operations · ${name}`,
    description:
      'Suggested from the model, in cut order. The checked ones show on the part; Add keeps them in one undo step, Close takes them off.',
    about: 'About Recreate operations',
    reading: 'Reading the model from both faces…',
    failed: 'The model could not be read.',
    operations: 'Suggested operations',
    columns: {
      operation: 'Operation',
      face: 'Face',
      depth: 'Depth',
      radius: 'Min. inside radius',
      overcut: 'Overcut',
    },
    /** What a row would take of the model: a tenth only where it says something. */
    overcut: (mm3: number) => `${mm3 < 10 ? mm3.toFixed(1) : count(Math.round(mm3))} mm³`,
    overcutHint:
      'What the operation would cut out of the model itself, compared with the whole model. These rows start unchecked: usually a slope or a cone read as a straight wall, or a hole running through the material beside a cut. Change the operation after adding it, or cut the place another way.',
    roles: {
      outline: 'Outline profile',
      opening: 'Opening',
      pocket: 'Pocket',
      step: 'Step',
      slope: 'Slope',
      holes: 'Holes',
      edge: 'Edge chamfer',
      facing: 'Facing',
    } as Record<string, string>,
    faces: { 'stock.top': 'Top', 'stock.bottom': 'Bottom' } as Record<string, string>,
    through: 'Through',
    depth: (d: number) => `${mm(d)} mm`,
    radius: (r: number | undefined) => (r === undefined ? '–' : `R ${mm(r)} mm`),
    sharp: (n: number) => plural(n, 'sharp corner', 'sharp corners'),
    needs: (row: number) => `Needs row ${row + 1}`,
    none: 'No operations were recognised.',
    /** DF1614: what no suggestion cuts, in words of the workshop; also shown after Add. */
    findings: 'Not recreated',
    findingsHint:
      'The model has these, and no operation is added for them. Until they are cut or dismissed, Design and Plan say that the part differs from the model. Recreate operations… lists them again.',
    leftOver: (f: LeftOver): { name: string; details: string[]; help: string } => {
      const size = [f.bounds[1][0] - f.bounds[0][0], f.bounds[1][1] - f.bounds[0][1]] as const
      const depth =
        f.depth === undefined || f.to === undefined
          ? []
          : [
              f.depth <= 0.05
                ? `${tenth(f.to)} mm deep`
                : `${tenth(Math.min(f.depth, f.to))} to ${tenth(Math.max(f.depth, f.to))} mm deep`,
            ]
      const sized = [`${tenth(size[0])} × ${tenth(size[1])} mm`, ...depth]
      const radius = f.radius === undefined ? [] : [`R ${tenth(f.radius)} mm`]
      const angle = f.angle === undefined ? [] : [`${tenth(f.angle)}°`]
      switch (f.kind) {
        case 'groove':
          return f.radius !== undefined
            ? {
                name: 'Round groove',
                details: [...radius, ...sized],
                help: 'Add a Line along its middle and cut it with a ball end mill of this radius.',
              }
            : f.angle !== undefined
              ? {
                  name: 'V-groove',
                  details: [...angle, ...sized],
                  help: 'Add a Line along its middle and cut it with a V-bit of this angle.',
                }
              : {
                  name: 'Groove without a floor',
                  details: sized,
                  help: 'Its walls lean in until they meet. Add a Line along its middle and cut it with a cutter of its shape.',
                }
        case 'undercut':
          return {
            name: 'Undercut',
            details: sized,
            help: 'A hollow under an edge: the cutter reaches it from neither the top nor the bottom. It takes a T-slot or dovetail cutter, or a setup from the side.',
          }
        case 'nonVerticalWall':
          return {
            name: 'Slanted wall',
            details: [...(angle.length === 0 ? [] : [`${angle[0]} from upright`]), ...depth],
            help: 'A flat end mill leaves an upright wall here. Add a sloped pocket, or an edge chamfer where the slant is only at the edge.',
          }
        case 'curvedWall':
          return {
            name: 'Curved wall',
            details: depth,
            help: 'The wall bends from top to bottom. An end mill leaves an upright wall here.',
          }
        case 'roundOver':
          return {
            name: 'Round-over',
            details: radius,
            help: 'Add an edge break with a fillet of this radius, or round the edge by hand.',
          }
        case 'notch':
          return {
            name: 'Notch in an edge',
            details: sized,
            help: 'A dent in the edge, as a ball or tapered cutter leaves it. Add a Line along its middle with that cutter.',
          }
        default:
          return {
            name: 'Not recognised',
            details: [...sized, ...(f.volume === undefined ? [] : [`${mm(f.volume)} mm³`])],
            help: 'The model lacks material here, and no suggestion cuts it. Compare shows the place.',
          }
      }
    },
    /** DF591: a label, its meaning under (i). */
    coverage: (recognised: number, removed: number) => {
      if (removed <= 0) return 'Nothing to remove'
      // rounded, but 100 only when next to nothing is left (DF1385)
      const share = (100 * recognised) / removed
      return `Covers ${share < 99.95 ? Math.min(99, Math.round(share)) : 100} %`
    },
    /** DF1610: the model is higher or larger than the stock. */
    outside: 'Outside the stock',
    outsideHint:
      'The model sticks out of the stock, so these places cannot be cut and have no suggestion. Size the stock to the model in the Reference panel, or move or turn the model.',
    leftOut: 'Left out',
    /** DF1612: a suggestion the part has an operation for. */
    existing: {
      label: 'On the part already',
      same: (name: string) => `Same as ${name}`,
      changed: (name: string) => `Replaces ${name}`,
      byHand: (name: string) => `Differs from ${name}`,
      hint: 'The part has an operation at this place. The same one is not added again. A changed one is replaced: its name stays, and its tool and settings too where the kind of operation is the same.',
      byHandHint:
        'The part has an operation at this place that others build on, or that a feature makes. Change it by hand to what the row says.',
    },
    coverageLabel: 'Coverage',
    coverageHint:
      'The share of the material the model removes that the suggestions cut, all rows counted. What lies outside the stock is not cut.',
    /** DF1612: `replaced` of the `n` take the place of an operation of the part. */
    add: (n: number, replaced = 0) =>
      replaced === 0
        ? `Add ${plural(n, 'operation', 'operations')}`
        : replaced === n
          ? `Replace ${plural(n, 'operation', 'operations')}`
          : `Add ${n - replaced}, replace ${replaced}`,
    adding: 'Adding…',
    /** DF591: the preview on the part. */
    previewing: 'Previewing…',
    rowRefused: (row: string, why: string | undefined) =>
      why === undefined ? `${row} was refused.` : `${row}: ${why}.`,
    previewFailed: 'The suggestions could not be previewed.',
    previewKept: 'Preview kept · another change came after it',
    addFailed: 'The operations could not be added.',
    close: 'Close',
  },
}
