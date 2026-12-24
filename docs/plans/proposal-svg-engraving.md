# Proposal: SVG artwork, engraved or etched

Status: draft (2026-12-23; **parked** 2026-12-24, nothing built). The user meant something smaller: that Mark and Engraved pattern follow a shape, also an SVG's ([DF1362](hardening-log.md), done); [AWQ1–AWQ5](#questions-for-the-user) are closed without an answer · Tracked as hardening [DF1264](hardening.md#intake-user-feedback-goes-here) · Builds on: [shapes.md § SVG import](../architecture/shapes.md#svg-import), [text.md](../modes/text.md) (the model this follows), [engraved-patterns.md](../modes/engraved-patterns.md) (Line, levels), [design-mark.md](../modes/design-mark.md), [laser-passes.md](../modes/laser-passes.md), [import.md § Source record](../modes/import.md#source-record) · Last updated: 2026-12-23

The user (Telegram #1239): "please plan SVG support for engraving and laser-etching".

## Summary

1. Most of it exists: an SVG can be cut or etched today, one shape at a time. What is missing is the **drawing as one thing**: one placement, and its fills, strokes and colours each going to the right tool.
2. A new feature, **Artwork**, built like [Text](../modes/text.md): it holds the drawing and its placement, and owns one ordinary operation per **layer** (Line, pocket or mark).
3. Plan, simulation, G-code and Run then need no new kind of pass. Depth, tool, power and speed per layer come from the operations that exist.
4. First slice: a logo placed once, its areas and its lines each engraved, pocketed or etched.

## What works today

Checked 2026-12-23 at 66e01be0 by running small SVGs through `design.shape.import`, the design commands, a plan with a laser and `exportPlan`, in a throwaway test. "Read" means taken from code or docs only.

| Step               | Today                                                                                                                                                                                                                                                                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Import             | [`importSvg`](../../src/core/import/svg/import.ts): paths and basic shapes, transforms, real size from `width`/`height`/`viewBox`; Béziers kept. One named shape per top-level element, and one per open path                                                                                                                                        |
| Place              | Each shape by itself in a pocket, Line or mark: centre, rotation, mirror, scale. Only an [engraved pattern](../modes/engraved-patterns.md#engraved-pattern-feature) places several shapes together (up to 50), with a width but no mirror                                                                                                            |
| Engraving tool     | A Line follows outlines and open paths; a pocket clears a filled shape with an end mill. Stroke or fill darkness is imported as a level, which a Line can turn into depth                                                                                                                                                                            |
| Laser              | A [mark](../modes/design-mark.md) traces or fills a shape; [`laserLine`](../../src/core/plan/laser-work.ts) also draws a Line or an engraved pattern. One export held a traced and a filled mark, a pattern drawn by the laser, a pocket and a Line; the beam check found no violation. The Line took a flat end mill (no V-bit in the test library) |
| File changed       | [`update`](../../src/core/design/shape-source-update.ts) re-reads the file into the same shapes: the preview named the changed shape and its new size. Applying it and the Imports group (Update, Locate, Forget link): read                                                                                                                         |
| Simulation and Run | As every Line, pocket and mark: read                                                                                                                                                                                                                                                                                                                 |

### Where it stops

| Drawing                                      | What happens                                                                                                                                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Logo of several top-level elements           | Falls apart into shapes, each placed on its own; the user works out the offsets                                                                                                               |
| Line art with more than 50 open strokes      | Refused: a Line takes 50 paths, a pattern 50 shapes, a mark one. 60 strokes gave 60 shapes and no single operation for them                                                                   |
| Two overlapping fills in one group           | The overlap becomes a **hole** (even-odd between elements, right for CAM drawings, wrong for artwork); the report only says "rebuilt" ([DF1265](hardening.md#intake-user-feedback-goes-here)) |
| Fill or no fill                              | Ignored: a closed path is an area even with `fill="none"`. Stroke width and dashes are ignored too, without a word in the report                                                              |
| Colours                                      | Become a depth level only; colours are not stored and cannot pick an operation                                                                                                                |
| `<style>` classes (Illustrator)              | Ignored with a warning; an element hidden by a class is imported ([DF1266](hardening.md#intake-user-feedback-goes-here))                                                                      |
| `<use>`, `<text>`, `<image>`, nested `<svg>` | Skipped and counted. A file with only text is refused as empty                                                                                                                                |
| Clip paths and masks                         | Ignored with a warning                                                                                                                                                                        |
| More than 1,000 loops in one group           | Refused (`svgLimit`)                                                                                                                                                                          |

## Options

| Option                                              | For                                                                           | Against                                                                                                |
| --------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| A. Raise limits, "Add operations" in the SVG import | Smallest                                                                      | Still many shapes and placements; moving a logo means editing each operation                           |
| B. Extend the engraved pattern with fills           | It already places several shapes together                                     | It is a motif of lines with lattices, clipping and folding; areas and several operations do not fit it |
| **C. An Artwork feature like Text** (recommended)   | One placement; ordinary operations below; Text's owned mark (DF835) is shared | A new feature kind                                                                                     |

SVG import into shapes stays as it is, for geometry one wants to edit or cut out.

## Model

A feature of kind `artwork`:

| Field                                    | Meaning                                                                                                               | Default                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `on`                                     | Face target, as Text                                                                                                  | `stock.top`                              |
| `drawing`                                | The drawing as read: outlines in drawing units with fill, stroke, width, group and paint order, plus the file's scale | –                                        |
| `source`                                 | The existing [`ImportSource`](../../src/core/design/import-source.dto.ts) link; absent when the link is forgotten     | linked ([AWQ3](#questions-for-the-user)) |
| `center`, `anchor`, `rotation`, `mirror` | As Text; the box is what the drawing shows, not its page                                                              | centre of the face                       |
| `scale`                                  | Uniform; the inspector shows it as **Width**                                                                          | 1: the file's real size                  |
| `layers`                                 | Per layer: its key, how it is cut, a depth and a tool for the cut kinds                                               | [below](#strokes-and-fills)              |

- **Owned:** per layer that is on, a read-only shape `<id>_<layer>` and one operation: `line`, `pocket` or `mark`. As Text's glyphs, the shape holds a compact record, not thousands of quantities (3,000 strokes as shapes are 1.9 MB of project text today).
- **The project is complete without the file.** The record keeps everything the options need, so changing a layer, the width or the stroke handling reads no file.
- **Headless:** reading stays in the `svg.import` worker task, resolving in `src/core`. No migration: a new optional kind.
- **Detach** as Text's: plain shapes and operations, in one undo step.

## Strokes and fills

A layer is either **areas** (what is filled) or **lines** (what is stroked). An element with both is in both.

| Cut            | Areas                                 | Lines                                                    | Operation    |
| -------------- | ------------------------------------- | -------------------------------------------------------- | ------------ |
| **Engrave**    | Outline, constant depth               | Centreline, open and closed; later depth by stroke width | Line         |
| **Pocket**     | Flat floor, end mill                  | Inside of closed paths                                   | Pocket       |
| **Laser line** | Outline                               | Centreline                                               | Mark         |
| **Laser fill** | Hatched                               | Inside of closed paths; later the stroke at its width    | Mark, `fill` |
| **V-carve**    | Later, [stage 8](#v-carving-and-text) | –                                                        | –            |
| **Off**        | Not made                              | Not made                                                 | –            |

- **Within an element** the fill rule decides the holes (`nonzero`, `evenodd`), as now. **Between elements** the drawing is taken as seen: fills of one layer are joined, and a later fill covers what lies under it, so a white disc on a black square is a hole ([AWQ1](#questions-for-the-user)). White makes no layer of its own.
- **Inside of closed lines** is even-odd. Open paths in such a layer are left out, with a finding.
- **No fill and no stroke:** nothing is drawn, so nothing is made; counted in the report.
- **Thin areas:** the pocket uses Text's [tool for letters](../modes/text.md#tool-for-letters) rule: corners do not stop a tool, places left uncut are shown.
- **Several operations on one area** (a pocket with its floor etched) is already the plan's `laserFill` beside the cut; no layer setting for it.
- **Defaults:** a plan machine is not known in Design, so new layers start as Engrave (lines) and Pocket (areas); the last choice is remembered.

## Layers

- **SV1:** two layers, Areas and Lines.
- **SV2:** **By colour** (default) or **By group** (Inkscape layers, top-level groups). Colour is what laser users expect. A colour gives one areas and one lines layer; near-equal colours are not merged.
- Each layer is its own plan operation, so tool, depth, feeds, laser preset, power, speed and passes are set where they are set today.
- The layer list's order is the order of the operations within one head. The spindle still goes before the laser ([laser-passes.md](../modes/laser-passes.md#model)).
- More than 12 colours: grouped by the user or taken as one; the inspector says so instead of making dozens of operations.

## Reading the file

| In the SVG                                                         | Artwork                                                                                         | Slice |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ----- |
| Units, `viewBox`, transforms                                       | As now. No absolute size: 96 px per inch, a "Size assumed" chip at Width                        | SV1   |
| Attributes, `style`, simple `<style>` rules (tag, `.class`, `#id`) | Fill, stroke, width, `display`, `visibility`; other selectors named in the report               | SV1   |
| Dashes                                                             | Solid, named in the report                                                                      | SV1   |
| Text                                                               | Not read; the report gives the count and says to convert it to paths (or use Text)              | SV1   |
| Images, nested `<svg>`                                             | Not read, named. Raster is out of scope: tracing or greyscale etching is a project of its own   | SV1   |
| Gradients, patterns, opacity                                       | The full area or line, one layer "Other paint"; named                                           | SV2   |
| `<use>` and `<symbol>`                                             | Expanded, within the element limit and without loops                                            | SV2   |
| Clip paths                                                         | A clip that cuts nothing off is ignored silently; others are applied. Masks stay ignored, named | SV4   |

The import reads and reports; it asks nothing. The report is the existing dialog, reachable from the inspector.

## File link

- **Update** (same file changed): the existing change check and preview. Points of the drawing stay where they are on the part, layers are matched by key, and their operations keep ids, depth, tool and plan settings. A new colour is a new layer, off; a gone one is listed before its operation goes.
- **Replace…** (another file): the same matching, but centre and width are kept.
- **Forget link:** the drawing stays; nothing is checked any more.

## In the app

- **Add › Artwork…** opens the file picker and puts the drawing in the middle of the face, selected. Wider than the face: it keeps its real size and shows the existing outside-the-face finding, with **Fit** beside Width.
- **Dropping an SVG** on the window: [AWQ2](#questions-for-the-user).
- **Inspector:** **Drawing** (thumbnail, file name, state, Update / Replace…), **Placement** (Width, centre, anchor, rotation; mirror behind More), **Layers** (one row each: swatch, name, cut choice; the open row has depth and tool). Explanations under (i).
- **3D view:** one line object per layer in its cut's colour, areas lightly tinted (with DF837, the same for marks). While dragging, the drawing is moved, not recomputed.
- **Plan, simulation, Run:** unchanged. The laser's estimated time shows as today; it matters: 400 mm² of ink at a 0.1 mm interval and 300 mm/min is over 13 minutes per pass.

## Agent API

- **`design.artwork.set`**, folded like `design.text.set`: `{ file }` adds, `featureId` updates (`replace: { file }`, `update: { preview? }`, placement, `layers`). The result gives the layers with counts, the operation ids and the report.
- `tools/list` with every classic tool is at 119,945 of 120,000 chars ([llm-api.md](../architecture/llm-api.md)), so the tool is **callable but not listed** there, as `design.text.fonts`; the primer names it. Code mode, the default, finds it through `api_search`.

## Large drawings

Measured on the development machine, whole commands in the test runner:

| Drawing                      | Time or size                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| 15,000 short strokes         | read in 0.14 s                                                                                 |
| 1,000 circles in one shape   | import 0.8 s, plan 0.9 s, export 1.3 s with the circles traced twice (a mark and a laser line) |
| The same export              | 34,442 lines of G-code, about 17 a circle: the beam follows short straight lines, not arcs     |
| 3,000 open strokes as shapes | import 1.1 s                                                                                   |

- **Limits:** the file's stay (10 MB, 20,000 elements). Text's 60,000 lines and arcs a shape replaces 1,000 loops and 50 paths inside an artwork. The laser's 40,000 lines a pass stay, refused before generating.
- **Path order:** nearest next path from either end, as now. The laser's search compares every pair of paths, so SV5 gives it a grid.
- **Arcs for the laser** ([DF1267](hardening.md#intake-user-feedback-goes-here)): curves sent as `G2`/`G3` make programs shorter, most for logos.

## V-carving and Text

- **Shared with DF835:** an operation owned by a feature may be a mark on its shape, open and closed paths together. Text's `cut: 'mark'` and Artwork's laser cuts need the same thing. Build DF835 first; it is small.
- **Shared with stage 8:** a V-carve operation takes an area. Text and Artwork get it as one more cut, with no other change here. Until then sharp-cornered filled logos with a V-bit are not possible: outline, or a pocket with a small end mill.
- **Left out:** inlays, raster images, text on a path, editing the drawing (Detach, then the Shape Editor), DXF as artwork.

## Slices

| Slice   | Content                                                                                                                                                               | Accepted when                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SV1** | A logo end to end: `artwork` with Areas and Lines, placement, all cuts of the table but the "later" ones; paint, simple style sheets; inspector, 3D view; the command | One logo (ring with a counter, two overlapping fills, a white disc on black, 60 open strokes, a class-hidden element) is added once, set to 30 mm wide, turned 30° and mirrored. Its areas are pocketed and its lines engraved with a V-bit in one plan, and etched in another; the areas match the drawing within 0.01 mm. Golden G-code, the beam check without violations, a simulated run in e2e. The project opens and exports without the file |
| **SV2** | Layers by colour or group, order; `<use>`; other paints                                                                                                               | A red, blue and black drawing gives three operations with their own depth or laser preset, in the list's order. An Illustrator, an Inkscape and a Figma export read with the right layers                                                                                                                                                                                                                                                            |
| **SV3** | Update, Replace…, Forget link                                                                                                                                         | A changed file updates in one undo step; depths, tools and laser presets survive; unchanged parts do not move; new and gone colours are named first. Replace keeps centre and width                                                                                                                                                                                                                                                                  |
| **SV4** | Stroke width: laser fill at its width ([`offsetPath`](../../src/core/geometry/2d/port.ts)), V-bit depth from the width; clip paths                                    | Strokes of 0.5 and 1 mm come out at those widths ± 0.02 mm in the simulation with a 60° V-bit, and as hatched areas with the laser; a clipped drawing stops at its clip                                                                                                                                                                                                                                                                              |
| **SV5** | Large drawings: grid for the path order, laser arcs                                                                                                                   | 5,000 paths: a placement edit under 0.2 s, dark travel no longer than today's order; 1,000 circles traced once in under 6,000 lines of G-code (17,000 today), the same burn within 0.01 mm                                                                                                                                                                                                                                                           |

DF835 comes before SV1. SV3 may go before SV2; SV4 and SV5 wait for a drawing that needs them.

## Questions for the user

| Id   | Question                      | Options                                                                                                                                      | Recommendation                                                                                |
| ---- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| AWQ1 | Overlapping fills             | (a) as the drawing looks: later fills cover earlier ones, white makes holes; (b) every colour on its own, covered parts are cut or burnt too | **(a):** what one sees is what is made, and nothing is burnt twice                            |
| AWQ2 | Dropping an SVG on the window | (a) the dialog offers Artwork or Shapes, Artwork first; (b) always shapes, as today, Artwork only from Add                                   | **(a):** both uses are real, and the file does not say which                                  |
| AWQ3 | The link to the file          | (a) linked: a changed file is announced, applied on a click; (b) a plain copy, linked only on request                                        | **(a):** the same as DXF and STEP; the project holds a full copy either way                   |
| AWQ4 | Filled logos with a V-bit     | (a) SV1 without V-carving, which stays stage 8; (b) V-carving first, for Text and Artwork together                                           | **(a):** laser, pockets and line engraving are useful at once; V-carving needs its own design |
| AWQ5 | When                          | (a) DF835, then SV1–SV3 as stage 4a, after what is in work now; (b) after Stock and part (stage 7)                                           | **(a):** small, and it gives the new laser its first real use beyond witness marks            |
