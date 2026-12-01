# Import: DXF drawings and STEP models

Status: accepted (proposed 2026-11-30 from the user's request "please add support for referencing (importing) either DXF or STEP files" with the example job `Mirror_S04_madera_v2`; the developer accepted every recommendation of [plans/v0.6-import.md § Questions](../plans/v0.6-import.md#questions-for-the-user) on 2026-11-30) · Research: [research/2026-11-30-dxf-step-import.md](../research/2026-11-30-dxf-step-import.md) · Plan: [plans/v0.6-import.md](../plans/v0.6-import.md) · Builds on: [shapes.md § SVG import](../architecture/shapes.md#svg-import), [design-v0.3.md § SVG import](design-v0.3.md#svg-import), [reference-model.md](reference-model.md), [reference-tools.md](reference-tools.md) · Terms: [glossary.md](../glossary.md)

The user cuts parts drawn elsewhere (CAD, a designer, a customer) and gets them as **DXF** (2D, per face, layers naming the depths) or **STEP** (3D solids). Today DFYOM reads SVG into shapes and STL as a reference ghost. This doc adds DXF next to SVG and STEP next to STL, and the step that makes an import machinable: turning what was imported into DFYOM's own operations, with the user (or agent) confirming.

## Decisions (accepted 2026-11-30)

Each is one of the plan's questions; the recommendation is written here as the design.

| Id   | Decision                                                                                                                                                                                                                                                                                                                         | Question |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| IM-A | **"Referencing" = a linked import:** the import copies what it needs into the project (shapes; for STEP the model asset) and **remembers the source file**. When the file changes, DFYOM says so and offers **Update from file**; it never re-imports by itself (a changed drawing changes toolpaths, so the user decides when). | IQ2      |
| IM-B | **DXF becomes shapes,** through the SVG import's pipeline (chaining, fill, grouping, report) with an own parser; no dependency.                                                                                                                                                                                                  | IQ5      |
| IM-C | **STEP becomes a reference model** (a mesh per body, as STL is) through `occt-import-js` at import time only; DFYOM keeps no B-rep ([ADR 0007](../decisions/0007-layered-geometry-without-brep-kernel.md) holds; a new ADR records the dependency).                                                                              | IQ3, IQ4 |
| IM-D | **Operations are suggested, never added by themselves:** DXF layers and STEP features come back as ready-to-send `design.*.add` args (the [holes suggestion](reference-tools.md#2-features-holes) pattern, RT-E); the dialog adds the checked ones in one undo step.                                                             | IQ7      |
| IM-E | **No new agent tools:** formats are new values on `design.shape.import` and `design.reference.import`, recognition a new `kind` of `design.reference.find` ([llm-api.md § Result size](../architecture/llm-api.md#result-size) budget).                                                                                          | IQ12     |

## What "referencing" means

| Option                   | Behaviour                                                                                                                     | Verdict                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| One-time import          | Geometry copied, file forgotten (today's SVG keeps only `source.file` for information)                                        | Loses the link the user asked for                                                           |
| **Linked import (IM-A)** | Geometry copied **and** the source remembered (path, size, mtime, sha-256, layer or body); change detected, update on request | **Recommended**: the project opens anywhere (copies), and a revised drawing is one click    |
| Live link                | The file is the geometry; every save re-imports and re-plans                                                                  | Rejected: silent toolpath changes, projects break when the file moves, conflicts with edits |

### Source record

Every imported shape and every reference gets an optional `source` (new optional fields, no `schemaVersion` bump, [migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)):

```
ImportSource {
  path            // absolute path at import time
  relativePath?   // from the project file's folder, when both are on one volume (found first on open)
  format: 'svg' | 'dxf' | 'stl' | 'step'
  sha256, size, mtime
  group           // what this record came from: DXF { layer } or { layer, loop }, SVG { element }, STEP { body }
  importedAt
  options         // the import options used (unit, split, tolerance, placement), so an update repeats them
}
```

SVG shapes move from `source: { file, element }` to this record (the old fields read as `path` and `group.element`).

### Change detection and update

- The main process checks each distinct `path` of the open project's sources on open, on window focus and every 10 s while focused (`fs.stat`, then the hash only when size or mtime changed). No file watchers (moved and network folders make them unreliable).
- A changed or missing file shows a row in the navigator's import group: "capa1_cara_de_arriba.dxf changed (2 min ago) · Update…" or "missing · Locate…". Nothing else changes until the user acts.
- **Update from file** re-runs the import with the stored options, matches the new groups to the old ones (DXF by layer, then by loop order within the layer; STEP by body name, then by volume and bounds), and shows a diff before applying: per shape the bounds and area change and the largest boundary move, groups added and gone. Applying replaces the **items** of the matched shapes in place, so shape ids and every operation referencing them stay; a gone group's shape stays, marked "not in the file any more". One undo step. For a STEP reference the asset is replaced and its placement kept.
- Agents: `design.shape.import` and `design.reference.import` take `update: { shapeIds | referenceId }` (reserved arg) and return the same diff; `project.get` lists sources with `changed: true`.

**Built in IM5:** the record is `ImportSource` (`src/core/design/import-source.dto.ts`), on shapes and references; `relativePath` is not written yet (Locate covers a moved project). An SVG's old `{ file, element }` stays as stored and reads through `linkedSource()` (`import-source.ts`); a group is `{ element, index? }` (the DXF layer or SVG element, `index` its n-th shape when it gives several, matched by that key) or `{ body }` for STEP. The fingerprint comes from the `SourceFiles` port (`Services.sourceFiles`; main: `src/main/persistence/source-files.ts`, stat then a streamed sha-256 only when size or mtime is new); without it a record keeps no fingerprint (an STL/STEP reference still has the asset's hash) and its state is "not checked". Instead of extending `project.get`, the async query **`design.source.list { partId? }`** (an agent tool: every query is one) returns per file `{ path, name, format, state: current | changed | missing | unknown, shapes[], references[] }`; a gone shape's record does not count for the state. **`design.shape.import { partId, update: { shapeIds, preview? }, path? }`** re-reads the shapes' file (`path` = Locate's new place) with the stored options and returns `diff { shapes[{ shapeId, name, change: same | changed | gone, before?, after? { size, area }, moved? }], added[], recentred }`; `preview` changes nothing and makes no undo step, else one step titled "Update from file" replaces the matched shapes' items (ids kept), marks the unmatched `gone`, and adds new groups (all when the whole file is updated, else those of an element already linked). An operation placed by a shape's anchor (a pocket's `center`) moves with that anchor, so a widened cavity keeps its pocket on the drawing. `design.reference.import { partId, path, update: { referenceId } }` replaces the reference's mesh (a STEP: the body of the same name, else `bodyGone`) and keeps name, unit, scale, rotation and position. **`design.source.forget { path }`** drops the link from every shape and reference of the file (UI only, one undo step). The navigator's "Imports" group (`ImportsGroup.tsx`) lists the part's files with their state, asks on open, after each edit, on focus and every 10 s while focused; its row menu has Update… (the diff dialog, then Update), Locate… (a file dialog, then the same diff) and Forget (with Undo in the toast).

## DXF import

`src/core/import/dxf/`, pure and headless like the SVG importer: a group-code tokenizer, the header, tables and blocks, entities to the [2D model](../architecture/shapes.md#2d-model)'s lines and arcs, then the SVG importer's chaining, fill and report code (moved to `src/core/import/common/` where shared).

### Reading

| Part of the file                                                | Read                                                                                                                                                                                                       |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Format                                                          | ASCII DXF, R12 (`AC1009`) to R2018 (`AC1032`); code page from `$DWGCODEPAGE` (R12) or UTF-8 (R2007+). Binary DXF and DWG are refused (`input.malformed`, rule `dxfBinary` / `dxfDwg`: "Save as ASCII DXF") |
| Header                                                          | `$INSUNITS` (0 unitless, 1 in, 2 ft, 4 mm, 5 cm, 6 m, others refused with a hint), `$MEASUREMENT` (0 imperial, 1 metric) as a fallback, `$EXTMIN`/`$EXTMAX` for information                                |
| Tables                                                          | Layers (name, colour, off / frozen flags), blocks                                                                                                                                                          |
| Entities (model space only; paper space is skipped and counted) | below                                                                                                                                                                                                      |

| Entity                                                                        | Becomes                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LINE`                                                                        | a line                                                                                                                                                                                                                                                                                                                      |
| `ARC`, `CIRCLE`                                                               | exact arcs (over 180° split, a circle in two, as SVG); a closed circle loop becomes a `circle` item                                                                                                                                                                                                                         |
| `LWPOLYLINE`, 2D `POLYLINE`                                                   | lines and exact **bulge** arcs; closed flag honoured (the closing segment is implicit; [research](../research/2026-11-30-dxf-step-import.md#dxf-files-parsed-with-a-stdlib-throwaway-script): 3–10 mm "gaps" in the example are closed polylines); constant width ignored                                                   |
| `ELLIPSE`                                                                     | biarcs within the tolerance ([shapes.md § Arc fitting](../architecture/shapes.md#arc-fitting), the SVG elliptical-arc path)                                                                                                                                                                                                 |
| `SPLINE`                                                                      | NURBS evaluated (de Boor, rational included), sampled to within 1 µm and always fitted with lines and tangent arcs by the polyline fitter (corners where the curve turns sharply, e.g. at knots of multiplicity ≥ degree); a spline without valid control points is read through its fit points (warning `splineFitPoints`) |
| `INSERT` (and `MINSERT` arrays)                                               | the block's entities with the insert's translation, scale (non-uniform and mirrored allowed: arcs under non-uniform scale become ellipses, then biarcs), rotation and the block base point; nested to 16 levels                                                                                                             |
| `3DFACE`, `MESH`, 3D `POLYLINE`, `SOLID`, `REGION`, `3DSOLID` (ACIS), `HATCH` | skipped and counted (`HATCH` boundary paths: later)                                                                                                                                                                                                                                                                         |
| `TEXT`, `MTEXT`, `DIMENSION`, `LEADER`, `POINT`, `IMAGE`                      | skipped and counted; text is listed in the report (it often names the part or a depth)                                                                                                                                                                                                                                      |

- **Extrusion direction** (code 210): entities whose normal is (0, 0, −1) are mirrored in X (the OCS rule, common in mirrored CAD exports); any other tilted normal is skipped with a warning.
- **Z** is ignored (2D); a drawing whose entities lie at different Z gets a warning naming the Zs (some CAD exports put depth in Z, which a later version may read as a hint).
- Hidden content: entities on layers that are off or frozen are imported but unchecked in the [mapping](#layer-mapping), and the report says so.

### Units

`$INSUNITS` gives the unit. When it is 0 or absent (every R12 file, the example included) the unit is **assumed mm** and the report says so; the `unit` option (`mm`, `in`) overrides. Like the STL unit guess ([reference-model.md § Source unit guess](reference-model.md#source-unit-guess)), the report adds a hint when the mm reading is under 1/10 of the stock's extent and the inch reading fits.

### Curves, chaining and arc fitting

- **Joining:** entity ends within the **join tolerance** (default 0.01 mm, option up to 0.5 mm) are welded; each weld above 1 µm is counted (`gapsClosed`, with the largest). Chaining takes the nearest free end, preferring a tangent continuation at branch points; branches (three or more ends at a point) are reported and broken into separate chains.
- Closed chains are loops, the rest open paths ([design-v0.3.md § Cut side and open shapes](design-v0.3.md#cut-side-and-open-shapes)); an open chain whose ends are within 10 × the join tolerance is reported as "nearly closed" with a one-click retry at that tolerance.
- **Polyline arc fitting** (`fitPolylines`, default on): a run of consecutive lines shorter than 5 mm (the faceted curve of a CAD export) is fitted with lines and tangent arcs within the **fit tolerance** (default 0.01 mm) by the reference section fitter (`fitOpenPolyline` between the run's fixed end vertices, `fitClosedPolyline` for a loop of facets only; `src/core/import/dxf/polylines.ts`), corners kept where the turn exceeds 15°. Lines of 5 mm or more and drawn arcs stay as drawn (the fitter holds only vertices, so a long chord would be free to bulge); a run meeting one of them without a corner starts or ends on its tangent. After the fit, consecutive collinear lines become one and a short (< 1 mm), flat (< 5°) arc that fits its neighbour's circle within half the tolerance joins it (a sliver at a fillet's end). A sampled `SPLINE` is always fitted. The example's 240-vertex outline then has real radii, so the inside-corner checks and the tool fit read what the CAD meant, and toolpaths use G2/G3. Off keeps every vertex. The report gives segments in and elements out and the max deviation.
- Then fill (even-odd within a group: a loop inside another is a hole), self-intersection repair and the limits are the SVG importer's ([shapes.md § SVG import](../architecture/shapes.md#svg-import)); the limits are SVG's (20 000 elements after fitting, nesting 256) except the file size, **50 MB** for DXF (CAD exports are verbose), rule `dxfLimit`.

### Grouping

`split` as for SVG plus a DXF default:

| `split`       | One shape per                                                                             | Default for     |
| ------------- | ----------------------------------------------------------------------------------------- | --------------- |
| `layer` (new) | layer (its outer loops with their holes; open paths of the layer are shapes of their own) | DXF             |
| `file`        | file                                                                                      | –               |
| `loop`        | outer loop with its holes                                                                 | –               |
| `element`     | SVG: top-level element; a DXF reads it as `loop` (and an SVG `layer` as `element`)        | SVG (unchanged) |

Shape names: the layer name ("PROF_17_00"); under `loop` a layer with several outer loops numbers them ("BLOQUE 1", "BLOQUE 2"); open paths are "PROF_17_00 path 1", … (`file`: "Drawing"). The command's result lists the layers (`layers[]`: name, colour, off/frozen, entity, loop and open-path counts, bounds, area, the created `shapeIds`). The shape frame is the DXF's world coordinates in mm (x right, y up), so two files drawn on one origin stay aligned.

### Layer mapping

The machining intent of a DXF lives in its layers. The import result lists each layer with a **suggestion** that the dialog shows as a row and an agent can send as is (IM-D):

```
layers: [{ name, color, hidden?, entities, loops, openPaths, bounds?, area, shapeIds,
           hint: { role, depth?, thickness?, from: 'name' | 'geometry' },
           checked, unchecked?: 'outside' | 'info' | 'noDepth' | 'hidden',
           suggest?: { command, args, also? } }]
```

`suggest.args` are ready to send with `partId` added (`also`: further calls of the same command, e.g. one drilling per circle); a row without a depth leaves `depth` out, so the sender adds it. Until IM4's face and placement options the suggestions centre the file's outline layer (its largest loop, else the file's bounds) on `stock.top`, one offset for all layers (`center` in mm quantities, anchor the shape's centre). Code: `src/core/import/dxf/layer-words.ts` (the name), `hints.ts` (role, depth, checked), `src/core/design/dxf-layers.ts` (rows and suggestions).

- **Roles:** `outline` (profile `outside`, through), `opening` (profile `inside`, through), `pocket` (pocket at `depth`), `step` (blind profile), `groove` (open path or `on` loop: a Line or profile `on` at `depth`), `drill` (circles: Drilling, through the [hole suggestion](reference-tools.md#2-features-holes) logic), `info` (not cut), `ignore`.
- **From geometry** (always): the layer holding the largest outer loop (the one other layers' loops should lie in) is the `outline`; circles under 25 mm are `drill`; open paths are `groove`; everything else inside the outline is `pocket` without a depth.
- **From the name** (a small, documented, language-neutral pattern, never applied silently): a number in the name is a depth or thickness, with `_` or `,` or `.` as the decimal mark when followed by exactly two digits (`PROF_17_00` → 17.00, `REBAJE_2_00` → 2.00, `DEPTH-3.5` → 3.5); words from a short table refine the role: through (`THROUGH`, `THRU`, `CUT`, `PASANTE`, `DURCH`, `TRAVERSANT`), pocket (`POCKET`, `PROF`, `DEPTH`, `REBAJE`, `TASCHE`, `POCHE`), outline (`OUTLINE`, `CONTOUR`, `CONTORNO`, `KONTUR`), engrave/groove (`ENGRAVE`, `GROOVE`, `MUESCA`, `EJE`, `CENTER`, `CENTRE`), thickness (`THICK`, `ESPESOR`, `STARKE`, `EPAISSEUR`, `ALTO`, `HEIGHT`, `H<number>`). A hint from the name is shown as "from the layer name" so the user sees where it came from. The table is data (`src/core/import/dxf/layer-words.ts`), extended on request.
- **Unchecked by default:** layers whose loops lie outside the outline layer's loop or overlap it (assembly views), layers whose name says reference or information (`REF`, `REFERENCIA`, `INFO`), and `pocket` rows without a depth (the example's `CARA_SUPERIOR`, the round-over's flat drawn for information, is one: nothing guesses it is not a cut, it simply has no depth).
- The dialog's row: checkbox, layer name and colour swatch, role (select), depth (quantity field; blank = must be set before adding), face (top / bottom), tool (auto as usual). "Add operations" sends the checked rows' commands as one compound gesture after the shapes are made.
- **Built in IM3 (provisional until the drawing dialog):** the import report of a DXF has the table "Operations from layers": checkbox (the layer name), the operation with its notes ("from the layer name", "part 4 mm thick", why it is unchecked), and depth (mm for a bare number) for pockets, steps, Lines and drillings. Its "Add operations" button sends the checked rows in the import's gesture (one undo step with the import), the provisional form of "Import and add operations"; it waits while a checked row that needs a depth has none. The role select, colour swatch, face and the preview over the stock come with IM4 and the drawing dialog (IM9).

Example (`capa1_cara_de_arriba.dxf` on layer 1's top): `CONTORNO_EXTERIOR` → outline, profile outside through; `PROF_17_00` → pocket, depth 17 (from the name), fitted region with real inside radii. `capa1_cara_de_abajo.dxf` on the bottom face: `REBAJE_2_00` pocket 2, `REBAJE_6_00` pocket 6, the outline unchecked (already cut from the top). `capa3_superior.dxf`: `MUESCA_EJE_FRESA_PROF_3_00` → groove, a Line at depth 3 (the user picks the tapered ball end mill), `CARA_SUPERIOR` → pocket without depth, unchecked (it is information: the round-over's flat).

### Placement and faces

- **Face:** the import targets a face (`stock.top` default, `stock.bottom` or a side): the shapes are placed by the operations on it ([design-v0.3.md § Placing a shape on a face](design-v0.3.md#placing-a-shape-on-a-face)).
- **Seen from where (IQ10):** a drawing for the bottom face is by default read as **seen from the top through the part** (how CAD plans and the example are drawn), so its operations get `mirror: true`; the option "drawn as seen from the bottom" drops the mirror. The dialog's preview shows the result over the part's outline so a wrong choice is visible.
- **Where on the stock:** one transform for the whole file (so its layers stay together): **centre** the file's outline layer (else its bounds) on the stock (default), or put the **drawing origin** at a stock point (centre or a corner of the face). The result's `placeAt` per shape (as the section import's) is what the suggested operations use, so nothing is computed by the agent.
- **A second file for the same part** (another face) uses the same rule; with "centre" and the same outline in both files (the example) the faces line up; when the outlines differ the dialog offers "align to the first import's origin".
- **Built in IM4:** `design.shape.import` of a `.dxf` takes `face` (`stock.top` | `stock.bottom`; the sides come with IM9), `seenFrom` (`top` default | `bottom`) and `place` (`center` default | `origin` = drawing origin at the face centre | `corner` = at the face's lower-left corner | `[dx, dy]` mm added to drawing points). The result's `placement { face, mirror, offset }` is the one transform of the whole file (it replaces the per-shape `placeAt`: every suggestion is already placed); passing an earlier result's `offset` as `place` is "align to the first import's origin". On the bottom with `mirror` the suggestions carry `on: 'stock.bottom'`, `mirror: true` and `rotation: '180°'` (together a flip in v: a point (x, y) lands at (x + dx, W − (y + dy)) in the bottom face frame), and the outline row starts unchecked (`unchecked: 'face'`, "Cut from the top"). Code: `dxfPlacement` in `src/core/design/dxf-layers.ts`. SVG refuses these options (`dxfOnly`). The example: `capa1_cara_de_abajo` on the bottom lands its outline exactly over `capa1_cara_de_arriba`'s (part-frame box 8.993..331.007 × 9.496..240.504 for both, 340 × 250 stock).

### Several parts in one file

When a file has several outer loops not nested in each other (the example's `divisiones_planas.dxf`: 7 outlines on 4 layers, two thicknesses), the dialog asks (IQ9):

| Choice                   | Result                                                                                      | Default when                                         |
| ------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **One part, as drawn**   | All outlines on one stock (a sheet layout), each a through profile with tabs                | one layer, or no thickness hints that differ         |
| **One part per layer**   | A part per layer with its loops as drawn; stock thickness from the layer's thickness hint   | layers carry different thickness hints (the example) |
| **One part per outline** | A part per outer loop (with its holes), stock = bounds + margin (default 10 mm) × thickness | –                                                    |

New parts get an own stock (`design.part.add { name, stock }`) sized as above; the user picks the material. Equal outlines (the mirrored corner blocks are two pairs) are offered as one part with a quantity later, not in v1.

**Built in IM4:** `parts: 'one' | 'layer' | 'outline' | 'auto'` (`auto` applies the defaults above). Outer loops are the closed loops no other loop holds (`src/core/import/dxf/parts.ts`); every other shape (holes, pockets, open paths) goes with the outline that contains it, else the nearest. In `layer` / `outline` mode the file is read one shape per loop and each group becomes a new part in the import's undo step, made like a STEP body's part (`partForBody`: an own stock copied from the open part's stock values, length and width = the group's bounds + 2 × 10 mm rounded up to 0.1 mm, thickness = the layer's hint, else the open part's); the group is centred on the new stock. The result then has `shapeIds: []`, `parts[] { partId, name, shapeIds, thickness }` and layer rows per part with their `partId` (send each row's suggestion to that part); a part per outline of one layer is named "LAYER 1", "LAYER 2". Without `parts`, a file with several outer loops imports as one part as before and the result says `partsHint` (the default it would pick). The dialog's options step has Face, Drawn as seen from, Placement and Parts (Automatic by default); the report of several parts is titled with the new parts and its layer rows say which part they cut. The example: `divisiones_planas` → 4 parts (TRASERA 304.9 × 60 × 4, DELANTERA 298.1 × 60 × 4, LARGA 111.5 × 60 × 4, the four corner blocks 52.4 × 187.6 × 40), each with its outside profile.

### Import report

The SVG report's fields ([design-v0.3.md § SVG import](design-v0.3.md#svg-import)) plus, under `report.dxf`: format version, unit and whether assumed, entities read / skipped by type, blocks and inserts expanded, polylines fitted (segments → elements, max deviation), gaps closed (count, largest), branches broken, nearly closed paths, texts found (content), layers off or frozen.

## STEP import

`design.reference.import` accepts `.step` / `.stp` (and `.iges` / `.igs`, which the same library reads, untested in v1) next to `.stl`.

### Conversion

- A dedicated short-lived **import worker** (not the geometry or toolpath lane: the WASM is 7.6 MB, a large file peaks at hundreds of MB): started for the import, loads `occt-import-js`, reads the file (`ReadStepFile`, unit `millimeter`, linear deflection 0.01 mm absolute, angular 0.1 rad), returns per body a mesh (positions, indices, B-rep face ranges) and exits. Timeout 120 s, file limit 200 MB, triangle limit 2 M per import ([workers.md](../architecture/workers.md#lanes-and-pool): the `import` lane; its worker is terminated whenever its queue is empty).
- **Units** come from the file (`SI_UNIT(.MILLI.,.METRE.)`, inch, …); OCCT converts to mm, so no unit guess is needed (`sourceUnit` stays for STL).
- **Bodies:** each solid (or each mesh the file's product tree names) is a body with its name, triangle count, bounds and volume. A file with one body imports at once; with several the dialog lists them (with a small preview) and the user picks which to import and how ([below](#bodies-parts-and-orientation)).
- **Storage:** the STEP file is copied as an asset (`assets/<sha256>.step`, the source of truth, re-meshable), and each chosen body's mesh is stored beside it as a derived binary STL asset (`assets/<sha256>.stl`, content-addressed like any STL), so every mesh reader ([reference-tools.md](reference-tools.md), deviation, ghost) works unchanged. **As built (IM6):** `Reference.asset` stays the mesh (`format: 'stl'`); the record gains the optional `step: { path, sha256, body, index }` (the STEP asset and the body's name and position in the file; no `schemaVersion` bump). `ProjectSession.storeAsset(bytes, format)` writes the derived STL (temp file, fsync, rename, as an import).
- **Agents and records (IM6):** `design.reference.import { path: '….step', bodies? }` makes one reference per chosen body (default all; `unknownBody` names the file's bodies; `bodies` on an STL is `stepOnly`), named as the file for a one-body file, else "<file> – <body>"; body names are the product's, numbered when several solids share one, else "Body n". Each is fitted as an STL (default centre + top), `sourceUnit: 'mm'`, no unit guess. The result adds `referenceIds`, `bodies: [{ name, triangles, size, referenceId? }]` and `fileUnit` (what the file declares). **`preview: true`** (IM9, STEP only) reads the file and returns `bodies` and `fileUnit` without `referenceId`, writing nothing (no undo step): the model dialog's bodies list. Errors: `stepFormat` (no `ISO-10303-21` header), `stepSyntax` (the converter failed), `tooLarge`, `tooManyTriangles`, `emptyModel`, all `input.malformed` at `path`. The Reference panel's dialog accepts `.step` / `.stp`; its file line reads "STEP <body> · n triangles"; its button is "Import model…" since IM9.

### Bodies, parts and orientation

For each chosen body the dialog offers:

- **Into this part** (the reference of the open part) or **as a new part** (default when several bodies are chosen): stock = the body's bounds in the chosen orientation + margin (X/Y, default 5 mm; Z 0, the thickness is the body's height unless the user enters the board's real thickness: the example says "measure the real board").
- **Orientation:** **as in the file** (Z up), **lay flat** (the largest planar face down: the example's dividers stand 40 high in the file and lie as 4 mm plates; a body already flat in the file keeps the file's Z up), or one of the six axis directions; then a free Z rotation (90° steps) so the grain direction can follow the stock's X. Stored as the reference's `rotation` (as STL).
- The reference is fitted to the stock as STL's default (centre + bottom when the stock is exactly the body's height, else centre + top).
- **As built (IM7, `src/core/design/reference-orient.ts`):** `design.reference.import { orientation?: 'file' | 'layFlat' | '+x' | '-x' | '+y' | '-y' | '+z' | '-z', turnZ?: 0 | 90 | 180 | 270, asParts?, thickness? }` (STEP only, else `stepOnly`). An axis names the body direction turned up. Lay flat groups the B-rep faces whose triangles share one normal by plane and turns the largest down (ties: the one facing down in the file), unless another of the 16 largest leaves at least 10 % more of the surface vertical or flat (so a corner block, a wedge, stands on its triangle while a divider with bevelled ends still lies on its side, found on the example); when the chosen face is parallel to the file's XY plane (normal within 1e-3 of ±Z) the body keeps the file's Z up whichever way the face points: lay flat picks the plane, the file's up picks the side (decided 2026-11-30 after the example's layer 1, whose 17 mm cavity floor outweighs its recessed bottom, was turned over so the cavity came out cut from the bottom, mirrored against the DXFs; the files put each part's bottom at Z = 0, and the alternative, the side with the most pocket volume up, would guess where the file already says; '-z' turns a body over on purpose); without `turnZ` it adds a quarter turn when that puts the longer side along X; a body without a flat face stays as in the file with `reference.noFlatFace` (`info`). The rotation is stored as the reference's x/y/z angles (whole degrees for axis-aligned faces, 0.0001° otherwise). `asParts` makes one part per body named after it (the file's name for a one-body file), its own block from the open part's stock values (material and name kept) with length and width = the oriented bounds + 2 × margin (`fit.margin`, default 5 mm), rounded up to 0.1 mm, and thickness = `thickness` (only with `asParts`, `asPartsOnly`) or the body's height; the result lists `partIds`. One undo step for all.

### Recognition: from a model to operations

`design.reference.find { partId, referenceId?, kind: 'operations', faces?: ['stock.top', 'stock.bottom'], tolerance?: 0.01, minArea?: 1 }` (async query, IM-E) chains the existing finders ([reference-tools.md](reference-tools.md)) into a list of suggested operations in cut order, plus what it could not recognise:

1. **Levels** of the reference from both faces (flat floors facing each face).
2. **Outline:** the outer loop of the section just inside the body's widest band; when the body spans the stock's thickness, a profile `outside` through (tabs by default for a part that would come loose).
3. **Bands:** between consecutive levels seen from a face, the section at the band's middle; the **void** of a band = the outline's region minus the section. A void that reaches the opposite face is an **opening** (profile `inside` through when it is one loop, else a through pocket); a void whose floor is a level facing the face is a **pocket** to that level's depth (voids of deeper bands are inside shallower ones, so each level gets one pocket with the region just above its floor; the planner's material-left rule already starts deeper pockets at the earlier floor, [plan-v0.2.md](plan-v0.2.md#material-left-for-later-cuts-df61)). From the opposite face the same with a flipped setup (`on: stock.bottom`).
4. **Holes:** the `holes` kind's groups and suggestions as they are (Bolt holes, Drillings, Clones).
5. **Wall check:** for each band, the sections at 0.02 mm inside its top and bottom are compared; a difference over `tolerance` is a **non-vertical wall** at that loop. A constant slope along a loop at a 45° (or the library's chamfer angles) on a top edge is suggested as an **edge chamfer** ([edge-chamfers.md](edge-chamfers.md)); anything else (a round-over, a draft, a bevelled end) is a **finding** with the loop, the band, the size ("outer top edge: 1.2 mm inset over 1.2 mm height, rounded") and no operation.
6. **Undercuts:** levels with `visibleArea` 0 from both faces and B-rep faces that no face sees (from `brep_faces`) are findings ("not reachable in 2.5D").

Result (summary by default, RT-G): `{ operations: [{ kind, role, face, depth?, shape: { bounds, loops, minInsideRadius, sharpCount }, suggest: { command, args, from } }], findings: [{ kind: 'nonVerticalWall' | 'undercut' | 'roundOver' | 'notch' | 'unrecognised', face, depth?, bounds, note }], coverage: { removedVolume, recognisedVolume } }`. `suggest.from` is the `design.shape.import { from }` call that makes the shape first; the dialog does both per row in one gesture. After adding, the existing **compare** ([reference-tools.md § 3](reference-tools.md#3-compare)) shows what is still missing (the round-over) as the check.

**As built (IM8, `src/core/design/reference-operations.ts`):**

- **Bands and columns.** The body's depth range comes from its placed box; the levels from both sides (`minArea`, up to 64) cut it into bands; each band's mid section (closed loops ≥ `minArea`) gives its loops; loops with the same role and bounds (± max(0.05, 5 × `tolerance`) mm) in consecutive bands form a column.
- **Rows** (`operations`, in this order): facings when the body is thinner than the stock (`design.facing.add`, top and/or bottom); the **outline** (the outer column with the largest loop: `profile outside`, through, default tabs); the **holes** groups (`hole` rows, `suggest` with `also` / `clones` as `find holes`); then per void column: reached from the face (starts at the body's top, or sits in a reached void just above it) and reaching the body's bottom → **opening** (`profile inside` through); reached from the face → **pocket** to the column's floor; else reached from the opposite face → **pocket** `on` the opposite face, its `from` and bounds mirrored into that face's frame; else an `undercut` finding. Round voids whose centre and a diameter (hole, counterbore, steps) match a hole group are left to it. Smaller outer columns at the body's top or bottom are **steps** (`profile outside` to the step's floor, from that face); an outer loop inside a void is an island: `unrecognised`.
- **Suggestions.** `suggest.from` is `design.shape.import { from: { face, depth, loops, match } }` with the new **`from.match`** (`[[u0, v0], [u1, v1]]`, the loop's bounds ± 0.05 mm, [reference-tools.md](reference-tools.md#section-to-shape)) so exactly one loop becomes the shape; `args` hold placeholders: `$from` (the shape id, `shapeIds[0]`), `$placeAt` (`section.shapes[0].placeAt.center`) and `$op:n` (row n's operation id, for chamfers); add `partId`.
- **Wall check.** Each band's loops at 0.02 mm inside its top and bottom are compared with the mid loop by bounds (per side, > the match tolerance). A side growing at one end and shrinking at the other is a `nonVerticalWall` through the band (one finding per side, with its angle). A change near one end only is sized by bisection (8 sections) and read at half its height: linear at 45° ± 5° on a recognised loop at the body's top → an **edge chamfer** row (`design.chamfer.add { edgeOf: '$op:n', width }`); a curve (less than 0.4 of the linear inset at half height) → `roundOver` with R from the inset at 0.02 mm (R = w + δ + √(2wδ)); else `nonVerticalWall` with its size and angle.
- **Notches** (IM8-2). The bounds miss a local dent in a wall (a round-over on the same side outweighs it, and a dent inside a side leaves the bounds unchanged), so each band's non-round loops are also compared point by point: the loop near the band's end is sampled every 0.25 mm and each sample's distance to the mid loop taken; the median is the uniform inset (a round-over or chamfer, 0 for a vertical wall), and samples beyond 1.5 × it and 0.25 mm more, in runs of 1 mm up to half the loop, are dents. Dents at the end (0.02 mm) followed through a ladder of offsets (0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8 … mm, up to half the band) where they overlap are one **`notch`** finding: its bounds (face frame), how far it goes into the wall beyond the uniform inset, its depth (bisection between the last offset that shows it and the next) and the advice to cut it as a Line along its centre line with the tool that made it (a drawing's centre-line layer gives the path, [§ Not 2.5D](#not-25d-in-v1)). Sloped walls and round holes are not searched. On the example's layer 3: a notch 29.2 × 2.1 mm round (160, 7.0) on the outer wall's top edge, 1.8 mm beyond the round-over, 2.96 mm deep (the drawing: 3 mm, centre line x −12.7…12.7 at the front).
- **Sending** (IM9): `recreateOperations` in `src/core/design/reference-suggest.ts` sends chosen rows as an agent is told to (`from` first, placeholders filled, `also`, clones; stops at the first refusal); the "Recreate operations…" dialog and the tests use it.
- **Undercuts** also from levels whose `visibleArea` is under 1 % of their area. **Coverage**: removed = the outline's prism over the body's height minus each band's material (outer minus hole areas × band height); recognised = the volume of the rows' columns (capped at removed).
- **Not yet:** a notch's tool and path (it is reported, not recreated); blind holes from the opposite face; islands as pocket shapes. The "Recreate operations…" list came with IM9 ([UI](#ui)).

What the example gives: layer 1 → outline profile, pocket 17 from the top, pockets 2 and 6 from the bottom, nothing left; layer 2 → outline and opening; layer 3 → outline and opening plus two findings (the round-over round the outline, the notch at the front); a divider laid flat → outline profile plus a non-vertical-wall finding at each end; a corner block → outline profile.

### Not 2.5D in v1

Round-overs (a new operation with a round-over bit or ball-end 3D passes), bevelled or drafted walls through the thickness, swept tool shapes (the notch: recognisable as a tapered ball sweep later; today the DXF's centre-line layer gives it as a Line), undercuts, and 3D surfaces stay findings. The compare overlay shows them.

## UI

- **File › Import…** (⌘I): one dialog for SVG, DXF, STL and STEP (the file's extension and first bytes decide), into the open part; **drag and drop** a file onto a project window does the same. The existing "Import SVG…" (Shapes) and "Import STL…" (Reference panel) become "Import drawing… (SVG, DXF)" and "Import model… (STL, STEP)".
- **Drawing dialog (DXF, SVG):** left a preview (the file's loops coloured by layer over the part's stock and outline, sharp inside corners marked as the Section tool does), right the options (face, seen from, placement, unit, split, join and fit tolerance) and the **layer table** ([Layer mapping](#layer-mapping)); footer: the report summary ("7 layers · 12 loops · 2 520 segments → 186 elements, max 0.009 mm · unit mm assumed") with "Details". Buttons: "Import shapes" and "Import and add operations".
- **Model dialog (STEP, STL):** the bodies list with previews, orientation, "into this part / new parts", stock thickness; then "Recreate operations…" opens the recognition list (checkbox rows with role, face, depth, the shape's minimum inside radius, and findings in a separate group with the warning token).
- **Built in IM9** ([ui.md § Import files](../conventions/ui.md#import-files-v06-im9)): File › Import… (`Ctrl/Cmd+I`) and a drop on any project window (overlay "Drop SVG, DXF, STL or STEP") route by the **extension** (the content is checked by the import: a DXF that is not one, a STEP without its header); a DWG is refused with "save as DXF", and without a part the window asks to set up the stock. SVG and DXF open the existing drawing options step; STL imports at once into the Reference panel; STEP opens the **model dialog** (bodies from `preview: true` with size and triangles, orientation, turn about Z, this part / new parts, thickness), then "Recreate operations…" (also on the Reference panel): checkbox rows in cut order with face, depth and minimum inside radius, findings as warning-tinted notes without checkboxes, "Add n operations" in one undo step (`recreateOperations`). The empty operations list offers "Import drawing or model…" and names the shortcut and the drop. Panel buttons: "Import drawing…" (Shapes, SVG and DXF since IM2), "Import model…" / "Replace model…" (Reference panel). **Not in IM9:** the drawing dialog's coloured layer preview over the stock and the layer table before the import (the table stays in the report, IM3), body thumbnails in the model dialog (sizes only), "Import and add operations" as one button.
- **Sources** in the navigator: an "Imports" group listing each source file with its state (up to date, changed, missing) and Update / Locate / Forget link.
- Visual rules follow [ui.md](../conventions/ui.md) (existing tokens; the layer colours use the DXF's colour index mapped to the categorical palette, not raw ACI colours).

## Agent API

| Call                                                                                                                                                     | Change                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `design.shape.import { partId, path, unit?, split?, face?, seenFrom?, place?, joinTolerance?, fitPolylines?, fitTolerance?, layers?: string[], parts? }` | `.dxf` accepted; result adds `layers[]` with hints and suggestions, `placement`, `parts[]` / `partsHint` (IM4); `update` (IM5) |
| `design.reference.import { partId, path, bodies?: string[], orientation?, turnZ?, asParts?: boolean, thickness? }`                                       | `.step`/`.stp` accepted; result lists bodies (and new `partId`s)                                                               |
| `design.reference.find { kind: 'operations', … }`                                                                                                        | new kind                                                                                                                       |

One new tool, `design.source.list` (IM5); the schema growth is estimated at ≈ 1.5 K chars, inside the budget ([llm-api.md](../architecture/llm-api.md#result-size)). The primer gets one paragraph: "import, read `layers[].suggest` or `find { kind: 'operations' }`, send the suggestions you agree with, then `design.reference.compare` to see what is left".

## Core and process split

| Where                     | What                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `src/core/import/dxf/`    | Tokenizer, header, tables, blocks, entities, splines, layer hints, `importDxf(text, options)` (pure)                        |
| `src/core/import/common/` | Chaining, fill, report pieces shared with SVG (moved, behaviour unchanged)                                                  |
| `src/core/import/step/`   | Worker task `step.import` (input bytes → bodies), output schema; no OCCT types outside the task                             |
| `src/core/design/`        | `shape-import.ts` (DXF groups → shape items, placement), recognition (`reference-operations.ts`)                            |
| `src/main/`               | File dialog filters, drop handling, source change checks, the import worker's start and stop                                |
| Packaging                 | `occt-import-js` in `MAIN_EXTERNALS`, its `.wasm` read from the asar, notices ([packaging.md](../conventions/packaging.md)) |

`src/core` stays headless: the DXF parser is plain TS; the OCCT module is loaded only inside the worker task.

## Testing

- **Own fixtures only** (the example is a customer job of unknown licence, [research § Fixtures](../research/2026-11-30-dxf-step-import.md#fixtures-and-ownership)): hand-written R12 and R2000 DXFs covering each entity row above, bulges, implicit closing, gaps, branches, nested and mirrored inserts, OCS (−Z) entities, layer hints; STEP parts generated by a committed FreeCAD macro (tray with pocket, bottom recess and counterbored hole; ring with round-over; the ring with a finger notch swept by a tapered ball end mill; plate with a bevelled end; a two-body file).
- **Unit:** each entity's geometry against analytic values (bulge arcs exact, splines within the fit tolerance by an independent sampled oracle as S5's), unit handling, layer-hint parsing table, chaining at tolerances, never-throws fuzz (truncate, garble, huge counts).
- **Integration:** DXF → shapes → suggested operations → evaluation: the tray's volume and inside radii match the analytic part; DXF and STEP of the same fixture give the same operations within 0.05 mm; recognition of each STEP fixture gives the expected operations and findings; compare after adding them reports only the expected findings.
- **Update:** edit a fixture copy, detect, diff, update: shape ids kept, operations re-evaluate.
- **E2E (hidden windows):** File › Import of a DXF with the layer table, "Import and add operations", Apply, Plan.
- **Perf:** a 50 MB DXF and a 20 MB STEP within the limits; the user's example by hand at the exit.

## Performance budgets

| Measure                                                                  | Budget   |
| ------------------------------------------------------------------------ | -------- |
| DXF import of the example size (≈ 2 500 polyline segments) incl. fitting | ≤ 150 ms |
| DXF 50 MB (limit)                                                        | ≤ 3 s    |
| STEP read + mesh of a 1 MB part (spike: 0.25–1.2 s)                      | ≤ 2 s    |
| Recognition of a part with 6 levels (sections + holes)                   | ≤ 500 ms |

## Not yet

HATCH boundaries, DXF text as engraving, Z as depth, DWG, IGES tested, quantities for equal parts, nesting several parts onto one sheet automatically, recognising round-overs and swept tools, exact B-rep face types (a custom OCCT build), live links, STEP export.

## Open questions

None: IQ1–IQ14 were answered on 2026-11-30 (every recommendation accepted, [plans/v0.6-import.md § Questions for the user](../plans/v0.6-import.md#questions-for-the-user)).
