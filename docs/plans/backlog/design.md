# Backlog details: Design

Status: accepted · The list with title, severity and gate: [hardening.md](../hardening.md#design) · Rules: [Add a row](../hardening.md#add-a-row), [Finish a row](../hardening.md#finish-a-row)

Cause, cases and recommendation of each open item, sorted by id: the part and its features, import, Compare. Do not link here from other docs: a finished item leaves this file.

## Items

### DF91

Split parts 4b exit: hand fit of the test coupon, then the 600 × 400 puzzle joint. 4f: laps at crossings and on shape lines

Before: [log](../archive/log-2026-11.md#df91-part).

### DF92

Patterns: grooves, special generators, structure read-out, size gradients; a real cut

Before: [log](../archive/log-2026-11.md#df92-part).

### DF126

Clones mirror M3

Before: [log](../archive/log-2026-11.md#df126-part).

### DF147

Look at the simple Line in the installed app.

Before: [log](../archive/log-2026-11.md#df147-part).

### DF802

Found with DF760: the shape picker's "Used by N" (`ShapePicker.tsx`) counts pockets, profiles and facings, not Lines, so a shape cut only by a Line reads "Not used" there. The Shapes list and the removal refusal do count it

### DF815

Found in the gap research: the help article on formulas gives `tool.diameter` as an example, which design fields refuse on purpose. Recommended: correct the example

### DF874

Left from FR6 ([design-v0.3.md](../../modes/design-v0.3.md#outlines-and-floors-fr6)): a profile of several outlines has `tab[i].top` surfaces for the first `count` tabs only, and its DFM keeps one warning of a code per profile (the first outline's), so a second outline's finding is not marked on its own. Recommended: when an outline's tab top or finding is needed

### DF1264

User TG #1239 (2026-12-23): SVG support for engraving and laser-etching. [Proposal](../proposal-svg-engraving.md): an Artwork feature like Text. **Parked 2026-12-24:** the user meant that Mark and Engraved pattern follow a shape (DF1362, done); AWQ1–AWQ5 closed

### DF1266

Found with DF1264: an SVG element hidden by a class (`<style>` with `display: none`) is imported, since style sheets are not read; the report says the sheet is ignored. Recommended: with SV1, which reads simple rules

### DF1333

Found with DF1286 (2026-12-24): bodies imported as one group keep their places at import and on Update from file, but Fit to stock, Size stock to model, a turn or a move in the Reference panel act on one reference, so a group cannot be fitted or turned again as a whole without importing it anew. Recommended: `design.reference.update` with `fit` or `turn` takes the references of one import together, offered in the panel only for such a group.

Doc: [import.md](../../modes/import.md#bodies-kept-together-df1286)

### DF1371

Out of DF1365 (2026-12-24): tabs for a pattern's Outline cut through, so its cores stay held; until then Through is refused for closed outlines ([rules](../../modes/patterns.md#custom-shapes-df1365))

### DF1409

Agent finding (2026-12-24), mostly done: Compare took more CPU than before DF1398 (enclosure 14–56 %, lid 44 %, small sheets 25–65 %) and more memory. Now ([how](../../modes/reference-tools.md#one-region-per-deviation-df1398)), medians on a quiet machine, all in one process or each in its own: enclosure 5–12 % more (17–20 % with a cavity just over the threshold too deep), film sheet 2 % less, one small sheet 0–5 %, another 31–73 % (0.33 → 0.45–0.55 s), a lid with a large deviating piece 18–27 % (2.0 → 2.4 s). Memory peak: enclosure 83 against 119 MB, film sheet 60 against 73, lid 87 against 73. Left, over the wanted 10 %: making a piece a solid and cutting what the boxes leave of it; told from the triangles too, it would need no kernel

Doc: [reference-tools.md](../../modes/reference-tools.md#one-region-per-deviation-df1398)

### DF1414

Left from DF1294 (2026-12-24): spotting holes that are there already takes a spot plus the same Clones by hand, and a Hole feature's centres are typed again. Wanted: one step that puts a spot on the centre of every selected hole and follows it when the hole moves.

Doc: [design.md § Spot](../../modes/design.md#spot-df1294)

### DF1416

Left from DF1294 (2026-12-24): `src/core/geometry` knows no spot, it reads one as a drill point at depth 0, and `design/spot.ts` carries the tool's fit and drops the geometry's own findings for it. Wanted: a bottom of its own in the geometry, with its fit rule there. No change for the user.

Doc: [design.md § Spot](../../modes/design.md#spot-df1294)

### DF1420

Found with DF1409 (2026-12-25): manifold-3d 3.5.4 can return a wrong solid without an error, where a solid has a film under its tolerance. Compare's regions no longer depend on it (boxes cut from its pieces were up to 36 mm³ off). **A designed part was hit too** (2026-12-26): a pocket across the oblique wall two others share left 5 to 7 mm³, up to 5 mm thick, with no finding (2 of 22 640 designs aimed at such walls, 0 of 21 967 others). Fixed for a part's cuts ([how](../../architecture/geometry.md#building-the-solids)). **Left:** `intersect`, the booleans inside one operation's tool, Compare's own booleans, and a small case for the library.

Doc: [reference-tools.md](../../modes/reference-tools.md#one-region-per-deviation-df1398)

### DF1421

Found with DF1409 (2026-12-25), on made-up parts only: a part with an edge that more than two faces share (a slot that ends in the rim of a counterbore) changes by 1 to 22 mm³ when the solid library reads its mesh back for Compare, and thin regions can then show a volume of 0. An open reference goes to height maps; the part is not checked. Wanted: find out whether an evaluated part can be like that, and then use height maps with a note.

Doc: [reference-tools.md](../../modes/reference-tools.md#3-compare)

### DF1423

Found in the review of DF1409 (2026-12-26), older: a hollow wholly inside the reference's material (166 mm³ in a made-up case) counts as noise in `below`, and Compare reports a match. No operation can cut it, but the user should know that the model has it. Wanted: a note, or a region, for a closed void of the reference.

Doc: [reference-tools.md](../../modes/reference-tools.md#one-region-per-deviation-df1398)

### DF1453

Left from alpha DIR1 (2026-12-26).

Doc: [proposal-stock-and-part.md](../proposal-stock-and-part.md#copies-outside-the-frame-dir1)

### DF1454

Found with alpha DIR1 (2026-12-26): frames and copies are kept as boxes.

Doc: [proposal-stock-and-part.md](../proposal-stock-and-part.md#copies-outside-the-frame-dir1)

### DF1459

Found with alpha SP1 (2026-12-26).

Doc: [split-parts.md](../../modes/split-parts.md#what-cannot-be-split-yet)

### DF1467

Decided with alpha UXD-01 (2026-12-26), so that a sliver does not untick a large step; seen up to 0.41 mm deep on small parts.

Doc: [import.md](../../modes/import.md#cuts-into-the-model)

### DF1472

Found with UXD-05 (2026-12-26). A round, turned or drawn outline that differs from the part frame is not reported as a mismatch.

Doc: [proposal-stock-and-part.md](../proposal-stock-and-part.md#implementation-pf1)

### DF1474

Since the 9 mm margin (UXD-10, 2026-12-26) two parts 40 mm wide no longer fit side by side on a 100 mm stock. The new part then starts in the corner, over the first one, with the overlap warning. Offer the size that fits instead.

Doc: [proposal-stock-and-part.md](../proposal-stock-and-part.md#implementation-pf5)

### DF1493

The margin starts at 9 mm whatever the tool, so with an 8 mm slot a new split starts with the finding `thinFrame` (DF1486). `outlineMargin` already takes a diameter; the split does not give it one.

Doc: [split-parts.md](../../modes/split-parts.md)

### DF1494

Compare reports a reference it cannot measure as an error since PF9 (2026-12-26). An open mesh that lacks only part of its top faces is still measured there as if nothing stood, so a difference at that place can be told too small.

Doc: [reference-tools.md § Compare](../../modes/reference-tools.md#3-compare)

### DF1520

A mesh whose triangles meet in T-junctions (a corner of one in the middle of another's edge) reads as open: its sections do not close, which gives false notch and wall findings in Recreate operations. Found with DIR8 (2026-12-27).

### DF1522

Recreate operations also reports "Sharp inside corner" for corners that lie in the waste, for example where an open slope runs past the outline. Found with DIR8 (2026-12-27).

### DF1524

A DXF whose elements on one layer overlap and leave a hole says nothing about it; SVG does since DF1265. Read in the code, not tested.

### DF1544

Seen while measuring DF1463 (2026-12-27): building the design of `src/core/plan/plan-parts.perf.ts` takes most of its four minutes. Cause not looked for.

### DF1547

Left from alpha stage 4 (2026-12-27): a part split with a frame before the split lines were measured from the part keeps its pieces, with a warning at export and a remake in one step; pieces already detached from it are not marked. Goes into the release notes too.

### DF1554

`aboveStockBottom` takes the material under a whole disc, so a feature near the hinge is refused that would fit. Found 2026-12-27 with the concept table.

### DF1555

Changing a Clones that another Clones mirrors about is followed only at the next command. Found 2026-12-27 with the concept table.

### DF1556

The pieces are made without a facing of an area, and without a mark or surface finish that lies across the split. Design names each, but the export of the pieces does not stop. Wish from the concept table, 2026-12-27.

### DF1610

A 20 mm tray in 12 mm stock: the import says nothing, Recreate says "Covers 100 %" and leaves out the pocket of the bottom, Plan and export say "No machine warnings". Only the comparison in Design shows it. Found 2026-12-28 in the trial run of parts recreated from a model.

### DF1611

The slot moved 3 mm and the holes grew to 6 mm; the update dialog says "every operation using them follows", which is not true of a reference model. Plan shows green checks and exports the old program. Found 2026-12-28 in the trial run of parts recreated from a model.

### DF1612

All suggestions come checked beside the old operations, so both slots would be cut. Offer to replace the old ones, and leave out what is there already. Found 2026-12-28 in the trial run of parts recreated from a model.

### DF1614

A round groove is described as walls "sloped 26.504 deg"; after Add the list is gone, and no check mentions the missing groove or undercut. Found 2026-12-28 in the trial run of parts recreated from a model.

### DF1615

An inch plate is offered as 4.72 x 0.39 x 3.15 mm without a question; the STL dialog has no Orientation, the STEP dialog has one; Recreate then covers 0 % and does not propose to turn the model or change the unit. Found 2026-12-28 in the trial run of parts recreated from a model.

### U8

Grid row end (zigzag-last cell, D46): keep or change after dogfood

v0.4 L2-B

### KI4

Align a named shape to the reference exactly; rotation/fillet handles; point-to-edge measure (v0.3)

Assisted recreation, Shape Editor pass

### KI5

SVG import: quadratic fill repair, `use`/`<style>` (v0.3)

Raise if the user's SVGs fail

### KI11

Engraved patterns E4: Vine at its defaults reports a merge (its last leaf 0.79 mm off the stem). The depth legend, crossings and groove width read-out, merge rings and split pieces carrying the Line were built 2026-11-26 ([E4 follow-ups](../../modes/engraved-patterns.md#e4-follow-ups-depth-legend-crossings-split-pieces)), `dryRun` and `maxWidth` the same day ([dryRun and maxWidth](../../modes/engraved-patterns.md#dryrun-and-maxwidth))

Backlog with DF112
