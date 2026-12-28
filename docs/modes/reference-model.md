# Reference model: import, place and show a 3D model for reference

Status: implemented (v0.2 closed 2026-11-22; user direction D15 of 2026-11-21; confirmed with the v0.2 review, D17 and D18; visuals approved, D25 of 2026-11-22; Reference panel and Fit mode from dogfood batch 1, [hardening.md](../plans/hardening.md) DF2, DF3, DF5–DF8, 2026-11-22) · Design: [design.md § Workflow](design.md#workflow) step 4 · Storage: [persistence.md § Assets and references](../architecture/persistence.md#assets-and-references-v02) · UI rules: [ui.md § Viewport](../conventions/ui.md#reference-ghost-v02), [ui.md § Reference panel](../conventions/ui.md#reference-panel-hardening-df2df8) · Apply: [apply.md](../architecture/apply.md) · Plan of record: [plans/v0.2.md](../plans/archive/v0.2.md#5-reference-model) · Terms: [glossary.md](../glossary.md)

The user's direction (D15) is the full CAM cycle **with a reference model**: import a 3D model, recreate it in Design with typical operations, Plan, Run on the virtual machine. This doc covers the first step only, for v0.2: get an STL into the project, place it on the stock and show it as a ghost. Measuring, snapping and assisted recreation come later ([§ Later](#later)).

## Decisions

Settled with the user when this doc was accepted (D17, D18, 2026-11-22: the reference-model core stays in v0.2; R-A, R-C, R-D, R-E as recommended, R-B as per-window view state); the sections below specify them.

1. **A reference belongs to a part (R-A)** and lives in the part frame: a project can hold many parts, and a reference describes one ([§ Data model](#data-model)).
2. **Visibility is per-window view state (R-B),** like the camera and the selection: not in the document, not undoable, never marks the project unsaved, not saved with the project; a new window shows every reference ([§ Display](#display)).
3. **The asset is copied into the project (R-C),** so the project opens on another machine and in the e2e tests; linking to an external file is later ([§ Storage](#storage)).
4. **Import fits to centre + top by default (R-D):** the stock usually has margin around the part and its top is faced, so the reference shows inside the stock at once ([§ Fit to stock](#fit-to-stock)).
5. **Apply ignores references in v0.2 (R-E):** their commands are instant reactions only ([§ Commands](#commands-and-queries)).

## Rule: reference only

A reference model **never** changes the part or the toolpaths. It is not an input to geometry evaluation, plans, toolpaths, export or run, and it blocks nothing. Plans do not copy it into their design snapshot. Removing it changes nothing but the picture and one warning: that the part is no longer the model it was made from ([Match with the model](#match-with-the-model), DF1610, DF1611). This keeps design result-first ([principles.md](../principles.md)): the part is what the operations remove, not what a mesh suggests.

## Scope (v0.2)

| In v0.2                                                                                            | Later                                                                                          |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| STL import (binary and ASCII), from the UI, MCP and CLI                                            | STEP import ([import.md](import.md#step-import), v0.6: a reference per body, meshed at import) |
| Stored with the project as an asset (works on another machine)                                     | Linking to an external file that updates                                                       |
| Placement: position, rotation (90° steps and free angles), uniform scale, source unit guess        | Non-uniform scale, mirroring                                                                   |
| Fit to stock: 9-point anchor in XY plus top / centre / bottom in Z; optionally scaled to fit (DF5) | Drop onto a picked reference face (align a reference plane to a stock face)                    |
| Ghost display in Design (translucent, never pickable as a face target); visibility toggle          | Ghost in Plan and Run; section view at a level                                                 |
| Warnings when the placed reference sticks out of the stock                                         | Measure and snap, assisted recreation and deviation view                                       |

## Data model

A reference belongs to one **part** and lives in the part frame ([design.md § Part and stock](design.md#part-and-stock-v01)). A part has zero or more references; the v0.2 UI focuses on the first one but the model does not limit it.

```
Reference {
  id, partId, name               // name defaults to the file name without extension; the UI shows it as the file name and has no name field (DF8)
  asset: { path, sha256, format: 'stl', triangles, bounds }   // bounds in source units
  sourceUnit: 'mm' | 'inch'      // what one STL unit means; from the unit guess, user can change
  scale                          // uniform factor on top of sourceUnit, default 1 (a scalar quantity)
  rotation: { x, y, z }          // angle quantities, applied in the order x, then y, then z, about the part axes
  position: { x, y, z }          // length quantities: where the reference's bounding-box min corner lands, after rotation and scale
  step?: { path, sha256, body, index }   // v0.6: the STEP asset and body this mesh was made from (import.md § Conversion)
}
```

- Values are [quantities](../architecture/quantities.md) like every other design value, so `25.4 mm`, `1"` and expressions referencing stock surfaces (e.g. `stock.top.z`) work. A reference is **not** a reference target: other values cannot refer to it in v0.2 (that comes with measure and snap).
- Placement is stored, never re-derived: "fit to stock" writes `position` once ([below](#fit-to-stock)). Changing the stock later does not move the reference.
- `rotation` keeps the user's numbers; the 90° buttons add ±90° to one axis. The renderer composes them into one matrix. Exact 90° multiples stay exact (no drift from repeated quarter turns).

### Source unit guess

STL has no units. On import, the guess picks the unit whose placed bounding box fits the stock better: **mm** unless the mm reading's largest extent is under 1/10 of the stock's largest extent **and** the inch reading still fits within the stock. The result names the guess and why ("Read as inch: 2.0 × 1.5 × 0.5 in mm would be 20× smaller than the stock"). The user or agent can change `sourceUnit` at any time.

A stock sized to the model says nothing about its unit, so the size alone is judged too (DF1615, `likelierUnit`): **small for mm** is a model under 10 mm, or under 30 mm with a side under 1 mm; **large for inch** one over 2.5 m. It is asked, never changed by itself: [import.md § Wrong unit or way up](import.md#wrong-unit-or-way-up-df1615).

## Commands and queries

All are `document` commands (undoable, one gesture = one command; names per [commands.md § Naming](../architecture/commands.md#naming)). They have **no deferred work**, so they are instant reactions in [apply.md](../architecture/apply.md#instant-and-deferred-reactions) terms and never make the Apply button count up. MCP tools and CLI calls come from the command layer as usual ([llm-api.md § Names](../architecture/llm-api.md#names)).

| Command / query                 | Args                                                                                                                                                                                                               | Result                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `design.reference.import`       | `{ partId, path, name?, sourceUnit?, fit?, sizeStock?, thickness?, preview? }` – `path` is an absolute local file the main process reads; `sizeStock`, `thickness`, `preview`: [§ Stock to model](#stock-to-model) | `{ referenceId, sourceUnit, guess: { unit, reason }, stock, warnings }`                                                                      |
| `design.reference.update`       | `{ partId, referenceId, name?, sourceUnit?, scale?, rotation?, position?, turn?, fit? }` – `turn: { axis: 'x' \| 'y' \| 'z', turns: -1 \| 1 \| 2 }`, `fit: { anchor?, z?, margin?, scaleTo? }` (see below)         | `{ warnings }`                                                                                                                               |
| `design.reference.remove`       | `{ partId, referenceId }`                                                                                                                                                                                          | `{}`                                                                                                                                         |
| `design.reference.list` (query) | `{ partId }`                                                                                                                                                                                                       | the records plus `placed` (bounding box in the part frame, mm), `facingDepth` ([below](#facing-depth-from-the-reference-df4)) and `warnings` |

- `import` copies the file into the project ([§ Storage](#storage)), parses it in the compute worker ([workers.md](../architecture/workers.md#file-access)) and adds the record in one command (its [`prepare` step](../architecture/commands.md#prepared-input) does the copy and parse; undo removes only the record). It always fits (default `{ anchor: { u: 'centre', v: 'centre' }, z: 'top' }`, the usual case: the model's top at the stock top, centred); `name` defaults to the file name without extension.
- **One update command for every placement edit (task R2):** the 90° buttons and "Fit to stock" are `update` with `turn` or `fit` (titles "Rotate reference", "Fit reference to stock"), not separate `rotate90` / `fit` commands as first sketched: the same behaviour with two fewer agent tools, which keeps `tools/list` within its [budget](../architecture/llm-api.md#implementation-task-310). Order inside one call: the fields, then `turn`, then `fit` (so "scale ×3 and fit" is one step); `fit` together with `position` is refused (rule `fitWithPosition`), `fit.scaleTo` together with `scale` too (rule `fitWithScale`).
- Field values are quantities as entered; `position` may use formulas on stock faces (`stock.top.z - 10`), never on operation results (a reference is placed on the stock). Scale must be > 0 (`model.invariant`, rule `positive`); tolerances are dropped.
- Errors: a relative path (rule `absolutePath`), a path that is not a readable file (`unreadableFile`), or an unparsable file is `input.malformed` (the issue names the byte offset or line); a mesh over the limits ([§ Performance](#performance)) is refused with the same code, rule `tooLarge` and the limit in its params. Nothing is recorded then. Error handling per [error-handling](../conventions/error-handling/README.md).
- Warnings (never errors; `{ code, severity, message, referenceId, params }`, values in mm): `reference.exceedsStock` (placed bounds outside the stock, with the overhang per axis, both sides added; every command and the list), `reference.unitGuessed` (after an import without `sourceUnit`, with the reason), `reference.openMesh` (the STL is not closed; display only, so `info`), `reference.manyTriangles` (over the warn limit; import only), `reference.featureBelowTool` (`info`, an update that changes the size puts a hole diameter below the library's smallest drill or end mill; [reference-tools.md § 4](reference-tools.md#5-scale-and-fit)), `reference.noFlatFace` (`info`, a body imported with "lay flat" has no flat face, [import.md](import.md#bodies-parts-and-orientation)), `reference.duplicate` (DF1616: another reference of the part is the same mesh at the same place, so one is hidden; import, the list and the panel's "Imported twice", until one is moved or removed).

### Fit to stock

`fit` (of `import` or `update`) computes `position` so the reference's placed bounding box sits on the stock: `anchor` is the [9-point placement anchor](design-v0.2.md#placement-anchors) `{ u, v }` (on the top face `u` is X and `v` is Y; each `min`, `centre` or `max`, default centre; XY: the matching point of both rectangles coincide), `z` aligns the box's top, centre or bottom with the stock's (default top). It is one undoable write of `position`; nothing is kept live. The written position is a literal in the project's units, rounded to 0.0001 mm (0.00001 in).

**Margin and scale to fit** (dogfood DF5, 2026-11-22: the user expected "Fit to stock" to scale the model too):

- `margin` (a length quantity, default 0, ≥ 0; formulas on stock faces resolve as in `position`) is kept free on each side in X and Y: the fit rectangle is the stock's top face shrunk by `margin` on every side, for placing and for scaling. Z is not shrunk (the faced top usually is the model's top). A margin that leaves no room (`2 × margin ≥` length or width) is refused (`model.invariant`, rule `marginTooLarge`, path `fit.margin`); a negative one too (rule `nonNegative`).
- `scaleTo` (a non-empty list of distinct axes `'x'`, `'y'`, `'z'`) scales the reference first: the new `scale` is the largest factor whose placed box fits the fit rectangle (X, Y) and the stock thickness (Z) along every listed axis, i.e. the minimum over the axes of available size ÷ placed extent at scale 1 (source unit and rotation as they are). It is written as a plain number rounded **down** to 6 significant digits, so the fitted box never sticks out; then the position is fitted with that scale. An axis along which the placed box has no extent is skipped; if none is left the fit is refused (rule `zeroExtent`, path `fit.scaleTo`). Without `scaleTo` the scale never changes.
- The math is pure core (`fitScale`, `fitPosition` in `src/core/design/reference.ts`), so the Reference panel's live preview uses exactly what the command writes, up to rounding.
- **A framed part** ([stock and part](../plans/proposal-stock-and-part.md), DF912): the fit fills the **part frame**, not the whole stock: the fit rectangle is the frame (shrunk by `margin`), the anchor points are the frame's, `scaleTo` fits the frame's length and width and the stock's thickness (`fitAreaOf`, `fitAreaPosition`). The written `position` stays on the stock (the frame's corner added); it follows the frame when the frame moves ([below](#the-reference-follows-the-part-frame-df914)). The default import fit centres it on the frame. Without a frame nothing changes.

### The reference follows the part frame (DF914)

Decided 2026-12-19: a reference stays with the operations made from it. They are stored in the part frame, the reference on the stock, so `design.part.update { frame }` moves the part's references by the move of the frame's front-left corner on the stock, in the same undo step (`carryReferences`, `src/core/design/reference-follow.ts`):

- **A move** (`at`) carries every reference of the part by the corner's move in X and Y; Z never changes.
- **A resize** that keeps the corner (`size` alone with `at` kept) moves nothing; a centred frame (`at` absent) moves its corner when its size changes, and the references with it.
- **Adding or removing a frame** moves the corner from or to the stock's (0, 0), as it moves the operations.
- **A frame moved by a variable** (`project.variable.set`) **or by a new stock** (a centred frame) carries the references of each part it moves the same way.
- A moved axis of `position` is written as a literal in the project's units, as a fit writes it (0.0001 mm / 0.00001 in); an axis that does not move keeps its value and source (a formula stays). Scale and rotation never change.

Test: `src/core/design/reference-commands.test.ts` › DF914.

### Stock to model

UX audit 3 (2026-12-10, H1 and H2): a reference is a real part, so the usual wish is the stock sized to it, not the model scaled to the stock. One rule, pure core (`src/core/design/model-stock.ts`), serves every path that sizes a stock from a model:

- **Size:** length and width = the model's placed box (rotation and source unit as they are, scale 1 on import) + 2 × margin, rounded **up** to 0.1 mm (a meshed round side reads a few µm short); thickness = the board's measured thickness when given, else the model's height. The model is then fitted centred, on the stock **bottom** when the stock is exactly its height, else with its top at the stock top (`fitZFor`).
- **Margin** (per side, X and Y): the [default margin](../plans/proposal-stock-and-part.md#default-margin) of every part, so an outline's slot fits beside the model with a frame outside it; wider when the library's smallest flat end mill is (`modelStockMargin`). A typed margin (`fit.margin`) wins; it must be ≥ 0.
- **Import:** `design.reference.import { sizeStock: true, thickness?, fit: { margin? } }` replaces this part's stock by a block sized to the model (the part's own stock values, material and name kept; a STEP's chosen bodies: the largest extent per axis, or their common box with [`asGroup`](import.md#bodies-kept-together-df1286)), then fits the model, in the import's one undo step. Refused together with `asParts` (rule `notWithAsParts`, every new part is sized to its body already); `thickness` without `sizeStock` or `asParts` is refused (rule `asPartsOnly`). A STEP body's new part (`asParts`, [import.md](import.md#bodies-parts-and-orientation)) uses the same size and margin rule. An STL sized this way is read as mm unless `sourceUnit` says otherwise (the stock says nothing about its unit).
- **Preview:** `preview: true` lists the bodies without writing anything: a STEP's as before (with `flatBase`, the size laid flat before the automatic quarter turn, so the dialog can tell the size for any turn), an STL's as one body in the file's own numbers with the unit guess and the same flat sizes; both give `margin`, the default above. Every import result gives `stock`, the size (mm) of the first reference's part afterwards, so a window can frame stock and model.
- **A placed reference (UX audit 3 H2):** the Reference panel's **Size stock to model** (also the fix on its "Sticks out of the stock" card) sizes the stock to the reference's placed box the same way (`stockToPlaced`: the stock's thickness kept while the model's height fits in it, a measured board; else the model's height), then fits it centred, on the bottom when the stock is its height. No new command: `design.part.update { stock }` then `design.reference.update { fit }`, one UI gesture (one undo step); an agent sends the same two calls. The model dialog's **Keep** says whether the model fits the stock centred ("Fits · margin 0 mm" for a model exactly the stock's size, else "Sticks out X 20 mm"); a part with no operations, shapes or features that the model does not fit defaults to **Size to model**. After any import the view frames the stock and the model together (the result's `stock` and `placed`).
- **Reference-first start (UI):** with no project, File › Import… (and Import model… on the start panel, and Open project on a model file) starts a project named after the file; Design's import host makes its part (named after the file, the last stock's material) and the model dialog asks once, with **Stock: Size to model**, the margin and the thickness prefilled and the resulting size read out ([import.md § UI](import.md#ui)).

### Facing depth from the reference (DF4)

The user's case ([hardening.md](../plans/hardening.md) intake DF4): the reference sits inside the stock ~0.5 mm below the stock top, and the top should be faced right down to the part's top. The app **suggests** that depth; it is a plain literal once used, so the [reference-only rule](#rule-reference-only) holds (nothing follows the mesh, no check reads it).

- **Rule** (`suggestFacingDepth` in `src/core/design/reference.ts`): for a facing on the stock face of direction `n`, the depth is the distance from that face to the reference's extreme point along `n` (the stock top: `0 − max z` of the reference in the part frame), in mm. It is offered only when it is **positive and less than the stock's extent along `n`** (the facing's own [constraint](design-v0.2.md#face-targets-generalised-on)) and the reference overlaps the face rectangle; otherwise there is no suggestion (a reference at or above the face, the usual fit to top, gives none). Several references: the smallest depth (the facing never reaches into any of them).
- **Rounded down** to the project's unit, 0.001 mm or 0.0001 in, so the suggested literal never cuts into the reference (`facingDepthSource`; "0.48 mm", `0.0189"`).
- **Mesh or box:** the extreme point comes from the reference's triangles in the part frame (`meshBounds` in `mesh-section.ts`, with the ghost's matrix) when the window has the mesh, else from the [placed bounding box](#placement-math-task-r2) – identical for 90° rotations; for free angles the box is the shallower (safe) value. Headless callers have only the box.
- **Design UI:** a facing's Depth field offers the suggestion as its recommended value in its adjust panel (opened on focus since DF9: "Recommended 0.48 mm, down to … · Use 0.48 mm", [ui.md § Quantity input](../conventions/ui.md#quantity-and-expression-input)); "Use" is enabled while it differs from the stored depth, for the facing's `on` face; Add → Facing uses it as the new facing's depth instead of the 0.5 mm / 1/64″ default. Hidden references count too (visibility is view state); their box is used until the mesh is read.
- **Agents:** `design.reference.list` returns `facingDepth` per reference: the suggestion by stock face id (`{ "stock.top": "0.48 mm" }`, project units, from the placed box), only the faces that have one. `design.facing.add` keeps its default; the agent passes the depth ([llm-api.md](../architecture/llm-api.md#implementation-task-310)).

## Match with the model

Status: implemented 2026-12-28 (hardening DF1610, DF1611) · Code: [`model-match.ts`](../../src/core/design/model-match.ts) · Method: [Compare](reference-tools.md#3-compare)

A part made from a model must say so on the way to the program when it is no longer that model: the model file changed and the operations did not follow, or a part of the model lies outside the stock and was left out. A program of the old shape is correct in every other check. So Design compares the part with its model by itself, and one warning says the result: **Differs from the model**, "in 3 places, by up to 2.50 mm". It never blocks an export or a run.

### Which model counts

The file does not store what a part was made from, so the shapes themselves tell. A model counts when the part has operations and either

- **they are nearly the same body:** what they have in common is at least 75 % of both together, or
- **the part has the model's faces:** at least a third of the model's surface lies on the part's, and they have at least half of the smaller one's volume in common. The model's top and bottom planes and what lies on the stock's sides or outside it do not count, as they match any block.

Any other model is a guide (the object a holder is made for, a neighbour part), and nothing is said about it. Of two models over each other (two versions of a file) the nearest one counts.

### Which differences count

The regions of [Compare](reference-tools.md#3-compare) over 0.1 mm, without

- tabs, onion skins, the frame, offcuts and other parts of the sheet (Compare leaves them out already)
- what a **plan** leaves or changes: the design is compared, not the program
- corners the design rounds, and corner reliefs
- what only operations that Recreate never makes cut away: lines, marks, engraving, text, patterns, joints, edge breaks, surface finishes
- the layer of a board up to 1 mm thicker or thinner than the model
- the flats of a coarse mesh against the part's curve: every corner of the mesh there lies on the part's wall
- in an open mesh (height maps, cells of 0.5 mm): anything under 0.5 mm deep or 2 mm wide

Everything else counts, also a change made on purpose: nothing in the file tells it from a mistake. That is what dismissing is for.

### When it is made

A compare costs 0.1 s for a small part and about 2 s for 77,000 triangles ([measured](reference-tools.md#3-compare)), on the worker's geometry lane. The answer is kept by exactly its inputs (the part's evaluation, the model's file and placement), so it is made once per change (`Services.modelMatch`):

| Where                             | What it does                                                                                                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Design window                     | Compares 1.5 s after the last edit; the next edit stops it. Not for a model of over 200,000 triangles, where it would hold up the next evaluation: then only the plan compares |
| `design.warning.list`             | Reads what is known (`modelMatch: 'pending'` when nothing is), never starts it                                                                                                 |
| `design.part.evaluate`            | Compares, so an agent's evaluation says it                                                                                                                                     |
| `plan.toolpath.generate`          | Compares before it calls the toolpaths ready                                                                                                                                   |
| `plan.warning.list`               | Starts it and says "Comparing with the model…" until the answer is in                                                                                                          |
| `plan.export`, the start of a run | Wait for it, so it counts among the open warnings                                                                                                                              |

### Where it shows

`dfm.modelDiffers` in Design's warnings, with **Compare** as the way to see the places, and `plan.modelDiffers` in Plan's checks, so it counts in both status bars, in the export dialog and before a run.

### Dismissing a wanted difference

**Dismiss** in Design or Plan is for good: it holds for the places it was given for. A place is a region's position and size to 1 mm, from the model's own corner. A new place, or one that grew, brings the warning back.

The plan keeps it (`plan.dismissed`, as every finding's). Dismissing in Design writes it to all plans of the part in one step, and a new plan of the part starts with it. A part without a plan has nowhere to keep it, so there Design shows the warning without Dismiss.

## Storage

The original file bytes are stored with the project as a content-addressed **asset** (importing the same file twice stores it once) and the record as `references/<id>.json`. Layout, streaming, cleanup of unreferenced assets and loading of older projects: [persistence.md § Assets and references (v0.2)](../architecture/persistence.md#assets-and-references-v02) (plan task [R1](../plans/archive/v0.2.md#5-reference-model)).

## Display

- Ghost in the Design viewport: translucent neutral material with edges, drawn after the part, never pickable in face-pick mode and never highlighted as a face target (rules: [ui.md § Reference ghost](../conventions/ui.md#reference-ghost-v02)).
- **Visibility** is per-window view state in the window's UI store ([decision 2](#decisions)): the eye toggles it without a command, an undo step or the unsaved mark; a new window or a reopened project shows the reference. Headless instances have no viewport, so agents have no visibility command.
- **Reference panel** (dogfood DF3, 2026-11-22; replaced D45's Reference dialog and the reference inspector): the toolbar's "Reference" toggle shows it in the right sidebar; it holds import, replace and remove, the visibility toggle, "See through stock" (DF2), the placed size (DF6), the source unit, scale with its anchor (DF7), rotation, position, the Fit mode (DF5: scale to fit, margin, anchor, height, live preview, Apply / Cancel) and the warnings. UI rules: [ui.md § Reference panel](../conventions/ui.md#reference-panel-hardening-df2df8).
- The renderer receives the parsed mesh once per asset and applies the placement matrix itself, so editing placement never re-sends the mesh ([§ Ghost mesh](#ghost-mesh-task-r3)).

## Performance

- Parse in the worker, never on the main or renderer thread. Binary STL target: 1 M triangles parsed in under 1 s on the reference machine.
- **Limits (measured in task R2, `STL_LIMITS` in `src/core/design/stl.ts`):** refuse over **5 M triangles** or **512 MB** (the file is refused before it is copied; ASCII is refused while counting); warn over **1 M triangles** (`reference.manyTriangles`: the viewport may get slow; the viewport side is measured in [§ Ghost mesh](#ghost-mesh-task-r3)). Decimation is later. The byte limit equals the per-asset archive guard, so a stored reference never makes a project unopenable ([persistence.md](../architecture/persistence.md#assets-and-references-v02)).
- **Measured** (`npm run perf`, `stl.perf.ts`, Apple M1 Pro, 2026-11-21; the parse itself, chunks of 1 MB as the worker reads them):

  | File                                                    | Size    | Parse    | Parser memory                                           |
  | ------------------------------------------------------- | ------- | -------- | ------------------------------------------------------- |
  | Real enclosure base (binary, 49 806 triangles, fixture) | 2.4 MB  | 13–20 ms | ~1–2 MB heap (constant state; the 1 MB chunk dominates) |
  | Binary, 1 M triangles                                   | 47.7 MB | 61 ms    | constant                                                |
  | Binary, 5 M triangles (the limit)                       | 238 MB  | 0.29 s   | constant                                                |
  | ASCII, 1 M triangles                                    | 122 MB  | 1.3 s    | constant                                                |

  The parser keeps only a summary (count, bounds, closed check), never the mesh, so memory does not grow with the file; the copy into the project streams too. ASCII is ~20× slower than binary per triangle; at the byte limit an ASCII file holds ~4 M triangles (~5 s). Import holds the project queue while it parses ([prepared input](../architecture/commands.md#prepared-input)), so these times are the command's latency.

## STL parser (task R2)

`createStlParser(size)` in `src/core/design/stl.ts` (pure, streamed: `push(chunk)` then `finish()`), run by the worker task `reference.parseStl`:

- **Detection:** binary if the size is exactly `84 + 50 × count` (count at byte 80), else ASCII if the file starts with `solid`, else refused (`stlFormat`; a binary size mismatch without `solid` is `stlTruncated`). The size test comes first because many binary files start with "solid" too; the user's enclosure file starts with "MESH-MESH-…".
- **Binary:** records split across chunks are reassembled; a NaN or infinite coordinate is `stlValue` with its byte offset; a short file is `stlTruncated`.
- **ASCII:** tokens `solid` (rest of the line is the name), `facet normal n n n` (normals ignored, some exporters write `nan`), `outer loop`, exactly three `vertex x y z`, `endloop`, `endfacet`, `endsolid`; several solids in one file are accepted; it must end after `endsolid`. Errors are `stlSyntax` with the line; a line over 4096 characters is refused (a binary file mistaken for text). Values are read as float32, like binary.
- **Empty** (no triangles or no bytes) is `emptyMesh`. All issues have path `['path']`, so they point at the import's file argument.
- **Closed check** (`reference.openMesh`): constant memory, one pass. Every directed edge a→b of a closed, consistently oriented mesh has its twin b→a, so the sum of `f(a,b) − f(b,a)` over all edges, with a non-symmetric hash `f` of the vertices' float32 bit patterns (−0 = 0), is exactly 0; two independent 32-bit sums make a false "closed" ~2⁻⁶⁴ likely. A closed mesh with flipped triangles counts as open (fine for information).

## Placement math (task R2)

`src/core/design/reference.ts`, canonical units (mm, degrees):

- The rotation matrix is `Rz · Ry · Rx` (x first, about the fixed part axes); multiples of 90° use exact 0/±1, so quarter turns never drift. `turn` adds `90° × turns` exactly (rational) and keeps the angle within ±360°.
- The **placed bounding box** is the axis-aligned box of the 8 corners of the source bounds, times `scale × (1 mm or 25.4 mm)`, rotated; its min corner is `position`. Exact for 90° steps; for free angles it is larger than the mesh's own box, because the mesh is never re-read. So `reference.fit` and `exceedsStock` are conservative for free angles; the U3 snap and measure tools use the exact mesh (the worker's section and the ghost's triangles) instead of the box. R3's renderer must use the same box to turn `position` into its matrix.
- The unit guess compares **sorted** extents ("fits within the stock" regardless of how the model lies in the file), and the reasons read "Read as inch: 2 × 1.5 × 0.5 in mm would be 50× smaller than the stock" or "Read as mm: … mm".
- `exceedsStock` ignores overhangs under 0.001 mm (fitted positions are rounded).
- The placed box's corners are rounded to 0.001 mm (hardening DF90): a scaled or turned box whose top lands on Z0 reads `max.z: 0`, not float noise such as `0.0000146`.

## Ghost mesh (task R3)

The STL parser keeps only a summary, so the ghost needs the triangles read a second time. Decision (R3): **read them in the compute worker on demand and copy them once per asset to the renderer**; the renderer never parses files (it has no file access) and never re-reads the mesh for placement.

- **Worker task `reference.meshStl`** (`src/core/workers/tasks.ts`): the same streamed parser with a triangle sink (`createStlParser(size, limits, sink)`, `StlPositions` in `stl.ts`) that keeps every triangle as 9 float32 values in source units, sized once from the record's triangle count. The positions are **transferred** from the worker to the main process (no copy).
- **Window plumbing, not an agent capability** (like the evaluation push, [overview.md § IPC](../architecture/overview.md#ipc)): `window.dfyom.reference.mesh(referenceId)` (IPC `dfyom:reference.mesh`) → `AppHost.referenceMesh(key, referenceId)` resolves the record's asset in the bound project's working folder and runs the task. Electron IPC cannot transfer buffers between processes, so the reply's `Float32Array` is **copied once** (structured clone: 36 bytes per triangle, 1.8 MB for the enclosure, 36 MB at the 1 M warn limit). Agents have no viewport and get placement from `design.reference.list`.
- **Renderer cache** (`state/reference-meshes.ts`): one entry per asset **sha256**, so two references of the same file, undo/redo of a remove, placement edits and visibility toggles never fetch again; a hidden reference is not fetched until shown; an asset no reference uses any more is dropped. A failed read shows in the inspector and the viewport summary.
- **Placement:** the renderer builds the matrix from the record (`ghostMatrix` in `modes/design/reference-view.ts`): scale `scale × unit`, rotate `Rz · Ry · Rx`, then translate so the [placed bounding box](#placement-math-task-r2) min corner lands on `position` – the same box as fit and `exceedsStock`, so the ghost sits where they say. The placed box also widens the viewport's framing bounds.
- **Measured** (R3, Apple M1 Pro, Node 24 with three 0.187, the renderer's work per mesh): face normals 8 ms for the enclosure (49 806 triangles), 20 ms at 300 K, 74 ms at 1 M; feature edges (`EdgesGeometry`, 30°) 107 ms, 0.8 s and 3.1 s. So edges were drawn up to 150 K triangles (~0.4 s once per mesh on the renderer thread). **U3 moved the edges to the worker:** `reference.meshStl` computes them with the mesh (`featureEdges`, 30°, welded at 1e-4; 46 ms for the enclosure, ~0.9 s at 1 M triangles in the geometry lane) and the renderer only builds the line geometry, so every ghost has edges and the limit is gone. Draw cost per frame is one transparent mesh (`frameloop="demand"`: nothing renders while nothing changes). Decimation stays [later](#later).

## Implementation (task R3)

UI rules: [ui.md § Reference ghost](../conventions/ui.md#reference-ghost-v02). Design mode (`src/renderer/src/modes/design/`):

Since dogfood batch 1 (DF2, DF3, DF5–DF8) the rows and the inspector below are one Reference panel (`ReferencePanel.tsx`, [Implementation (Reference panel)](#implementation-reference-panel-df2df8)); the bullets record R3 as built.

- **Import:** the navigator's "Reference" group (`ReferenceRows.tsx`, between the part and the operations; since D45 the body of the Reference dialog with "Import STL…" above the rows, [ui.md § Design sidebar and setup dialogs](../conventions/ui.md#design-sidebar-and-setup-dialogs-v04-d45)) has "Import reference…" (and "Import STL…" while empty). It opens the native dialog (`files.chooseReference()` → `chooseReferenceFile` in `src/main/file-dialogs.ts`, STL filter, remembered folder `reference-import`, B19) and sends `design.reference.import { partId, path }` with the absolute path, exactly as an agent does; the new reference is selected. The import's own warnings (unit guess, open mesh, many triangles) are kept per window (`referenceNotes` in the UI store) for the inspector; an import error shows under the group.
- **Row:** name and triangle count (or "hidden"); the eye is a toggle `IconButton` "Show reference" (`aria-pressed` = shown; a toggle keeps one name, its state is the pressed state), flipping `hiddenReferences` in the window's UI store: no command, no undo step, no unsaved mark; a newly bound or reopened project shows every reference. Remove is `design.reference.remove` with the navigator's undo toast.
- **Inspector** (`ReferenceInspector.tsx`, when a reference is selected): name; "STL · triangles · source size"; source unit (mm / inch segmented control, with the unit guess for the current stock as a note); scale; rotation X/Y/Z angle fields, each with "Turn −90° / +90° about X…" buttons (`update` with `turn`); position X/Y/Z (min corner; formulas on stock faces resolve); "Fit to stock" with the anchor picker (top-face point names) and Top / Centre / Bottom (`update` with `fit`). Each edit is one `design.reference.update` (one undo step), errors at their field; warnings: `exceedsStock` live from the record (core `exceedsStock` on the placed box, as the list query) plus the import's notes.
- **Viewport:** `useDesignScene` passes the visible references with a loaded mesh as `ghosts` (`viewport/ReferenceGhost.tsx`: translucent `--vp-stock` faces at 20 %, `--vp-edge` edges at 45 %, no depth write, drawn after the part, `raycast` disabled, fading in over `--motion-slow` unless motion is reduced). The viewport's text summary names each visible reference ("Reference enclosure-wood-base shown as a ghost.", or loading / could not be shown).

## Implementation (Reference panel, DF2–DF8)

UI rules: [ui.md § Reference panel](../conventions/ui.md#reference-panel-hardening-df2df8). Design mode (`src/renderer/src/modes/design/`):

- **`ReferencePanel.tsx`** replaces `ReferenceRows.tsx` and `ReferenceInspector.tsx`; `DesignInspector` shows it while `referencePanel` (UI store) is set. `PartSetupTools` makes "Reference" a toggle (`openReferencePanel` / `closeReferencePanel`); the store's `select` closes the panel whenever the design selection changes to another id, and opening it asks the shell to show a collapsed inspector (`inspectorRequest`).
- **Replace STL…** sends `design.reference.import` with the new file (fitted centre + top), then `design.reference.remove` of the old record, and selects the new one: two commands, so undo takes two steps (the dispatcher merges only steps of one command).
- **Scale about the anchor** (DF7): `scaleAbout` in `reference-view.ts` computes the position that keeps the anchor point (X, Y) and the top (Z) of the placed box; the panel sends `update { scale, position }` with the position as literals (`lengthSource` rounding, as fit).
- **Fit mode** (`ReferenceFit` in `ReferencePanel.tsx`): local form state; the preview placement (`fitPreview` in `reference-view.ts` over core `fitScale` / `fitPosition`) goes to the UI store's `referencePreview`, which `useDesignScene` uses for that reference's ghost matrix instead of the record's; it is cleared on Apply, Cancel and unmount (closing the panel). Apply sends `update { fit: { anchor, z, margin, scaleTo } }`.
- **See through stock** (DF2): `seeThroughStock` (UI store, on at start) and the panel being open with a visible reference make `useDesignScene` pass `seeThrough` to the viewport; `Scene`'s part mesh then uses `SEE_THROUGH_OPACITY` (0.35) with `transparent` and no depth write, so the ghost (drawn after it) shows inside.

## Testing (tasks R2, R3)

- `stl.test.ts`: binary and ASCII (incl. every chunking), the closed check (open, flipped, −0), the real enclosure fixture (`src/core/design/__fixtures__/enclosure-wood-base.stl`), the evaluated test part written as binary and ASCII STL (closed), malformed files with offsets/lines, limits.
- `reference.test.ts`: unit guess, exact quarter turns, extents, fit, `exceedsStock`.
- `reference-commands.test.ts`: the commands through a dispatcher with an in-memory session and in-process worker (import incl. the enclosure end to end, undo/redo, update/turn/fit, remove, list, refused input leaves no record).
- DF4: `reference.test.ts` (`suggestFacingDepth` per face, limits, rounding down, several references), `mesh-section.test.ts` (`meshBounds` after a matrix, empty mesh), `reference-commands.test.ts` (`facingDepth` in the list), `modes/design/facing-depth.test.ts` (mesh vs. placed box) and `FacingDepth.test.tsx` (the Depth field's recommended value, Add → Facing with a reference, inch rounding); `e2e/facing-depth.e2e.ts` with the enclosure fixture (renders `design/features/renders/df4-facing-depth-{light,dark}.png` with `DFYOM_RENDERS=1`).
- `cli.test.ts`: the bundled CLI imports the enclosure STL into a saved project (real worker thread, real asset copy), and a reopen lists the record with its asset.
- R3: `stl.test.ts` also covers the triangle sink (binary, ASCII, chunking, a wrong size hint) and the `reference.meshStl` task on the enclosure; `app-host.test.ts` reads an imported reference's mesh through `AppHost.referenceMesh`; `modes/design/reference-view.test.ts` checks the ghost matrix against core's placed box (quarter turns, scale, inch, free angles); `modes/design/Reference.test.tsx` drives import (dialog cancelled, unreadable file), the row's eye (no command, no revision, mesh read once), turns, angles, scale, unit, fit, field errors, remove with undo and a failed mesh read against the fake bridge with a real dispatcher; `e2e/reference.e2e.ts` imports the enclosure fixture in the built app through the stubbed dialog, hides and shows it, turns and fits it, saves, closes the app, reopens and finds it placed as saved and drawn from the stored asset.

- Reference panel (DF2–DF8): `reference.test.ts` covers `fitScale` and `fitPosition` with a margin; `reference-commands.test.ts` covers `fit` with `margin` and `scaleTo` (scale written rounded down, refusals `fitWithScale`, `marginTooLarge`, `nonNegative`, `zeroExtent`); `reference-view.test.ts` covers `fitPreview` and `scaleAbout`; `Reference.test.tsx` drives the panel (toolbar toggle and its pressed state, closing on another selection, import, replace, remove, the eye, see-through, size read-out, scale about the anchor, Fit mode's preview, Apply, Cancel, closing cancels) with axe; `e2e/reference.e2e.ts` uses the panel in the built app and, with `DFYOM_RENDERS=1`, writes the review renders `design/reference/renders/df-reference-{panel,fit}-{light,dark}.png`.

## Later

| Item                                      | When  | Notes                                                                                                                                                                                                                                |
| ----------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| STEP import                               | later | `occt-import-js` (LGPL-2.1); tessellated for display, B-rep kept for measure, snap and recreation                                                                                                                                    |
| Measure and snap to the reference         | later | With v0.3 shapes; uses the anchors                                                                                                                                                                                                   |
| Assisted recreation and deviation view    | later | Spike recognition on real parts first; levels and section → shape implemented and holes and compare accepted in [reference-tools.md](reference-tools.md) (DF60); the simulated-cut deviation drafted in [deviation.md](deviation.md) |
| Golden-path reference cycle e2e + UX pass | later | v0.2 has a first version ([plan task X2](../plans/archive/v0.2.md#6-acceptance))                                                                                                                                                     |
