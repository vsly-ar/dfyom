// User-facing strings of File › Import…, the drop target, the model dialog (STEP) and
// "Recreate operations…" (v0.6 IM9). Terms from docs/glossary.md.
// Doc: docs/modes/import.md#ui, docs/conventions/ui.md#import-files-v06-im9
import type { Orientation, ZTurn } from '../../../core/design/reference-orient'

const count = (n: number) => n.toLocaleString('en-US').replaceAll(',', ' ')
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
    why: 'A corner beside a kept curve takes no fillet; off fits curves with arcs.',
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
  thickness: {
    what: 'Thickness of the new parts’ stock, as measured on the board.',
    unset: 'the body’s height',
    typical: '18 mm plywood is often 17.5–18.3 mm',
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
  /** RL10: the empty list's label for the other ways in; `hint` is its (i). */
  hintShort: (shortcut: string) => `${shortcut} or drop a file`,
  hintAbout: 'About importing',
  /** The empty states' line naming the ways in: the (i) of `hintShort`. */
  hint: (shortcut: string) =>
    `Import a drawing or model with File › Import… (${shortcut}) or drop an SVG, DXF, STL or STEP on the window.`,

  noPart: {
    title: 'Set up the stock first',
    description: 'A drawing or model is imported into a part. Set up its stock, then import again.',
    setUp: 'Set up stock…',
    cancel: 'Cancel',
  },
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
    description:
      'Each body becomes a reference model. It shows on the stock as a ghost and never changes the part.',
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
    thickness: 'Stock thickness',
    import: 'Import',
    cancel: 'Cancel',
    close: 'Close',
    noBody: 'Choose at least one body.',
    done: (n: number) => (n === 1 ? 'Imported 1 reference' : `Imported ${n} references`),
    doneDescription:
      'Recreate operations reads the model from both faces and suggests the operations that cut it.',
    inPart: (part: string) => `in ${part}`,
    recreate: 'Recreate operations…',
    recreateOf: (name: string) => `Recreate operations of ${name}…`,
  },

  recreate: {
    title: (name: string) => `Recreate operations · ${name}`,
    description:
      'Suggested from the model, in cut order. Check the ones to add; they are added in one undo step.',
    reading: 'Reading the model from both faces…',
    failed: 'The model could not be read.',
    operations: 'Suggested operations',
    columns: { operation: 'Operation', face: 'Face', depth: 'Depth', radius: 'Min. inside radius' },
    roles: {
      outline: 'Outline profile',
      opening: 'Opening',
      pocket: 'Pocket',
      step: 'Step',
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
    findings: 'Not recreated (not 2.5D)',
    findingsHint: 'Noted for you to cut another way; no operation is added for them.',
    findingKinds: {
      nonVerticalWall: 'Sloped wall',
      undercut: 'Undercut',
      roundOver: 'Round-over',
      notch: 'Notch',
      unrecognised: 'Not recognised',
    } as Record<string, string>,
    coverage: (recognised: number, removed: number) =>
      removed <= 0
        ? 'Nothing to remove.'
        : `The suggestions remove ${Math.round((100 * recognised) / removed)} % of the material the model removes.`,
    add: (n: number) => (n === 1 ? 'Add 1 operation' : `Add ${n} operations`),
    adding: 'Adding…',
    added: (n: number) =>
      `Added ${plural(n, 'operation', 'operations')}. Compare with the reference to see what is left.`,
    addFailed: 'The operations could not be added.',
    close: 'Close',
  },
}
